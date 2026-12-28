# Comfy Studio — API cho giao diện /studio và /autotask.
import asyncio
import csv
import io
import json
import mimetypes
import time

from .core import CANCEL, HERE, LIVE, LOCK, REV, STATE, VERSION, add_event, clean_task, find_task, halt_queue, queued_count, reset_task, save
from . import library, tools

WEB = HERE / "web"
NO_CACHE = {"Cache-Control": "no-store"}


def server_info():
    info = {"version": VERSION, "queue_remaining": None, "gpu": "", "vram_total": 0, "vram_free": 0, "comfy": ""}
    try:
        from server import PromptServer
        info["queue_remaining"] = PromptServer.instance.prompt_queue.get_tasks_remaining()
    except Exception:
        pass
    try:
        import comfy.model_management as mm
        device = mm.get_torch_device()
        info["gpu"] = mm.get_torch_device_name(device)
        info["vram_total"] = mm.get_total_memory(device)
        info["vram_free"] = mm.get_free_memory(device)
    except Exception:
        pass
    try:
        import comfyui_version
        info["comfy"] = comfyui_version.__version__
    except Exception:
        pass
    return info


def public_state(since, rev=-1):
    # rev = bản danh sách task trình duyệt đang có: không đổi thì không gửi lại (đỡ tốn băng thông tunnel)
    runner = STATE["runner"]
    current = next((t for t in STATE["tasks"] if t["status"] == "running"), None)
    live = current and LIVE["task_id"] == current["id"]
    return {
        "rev": REV[0],
        "tasks": None if rev == REV[0] else STATE["tasks"],
        "settings": STATE["settings"],
        "runner": {
            "running": runner["running"], "stop_after": runner["stop_after"], "oneshot": runner["oneshot"],
            "priority": list(runner["priority"]), "current": current["id"] if current else None,
            "step": LIVE["value"] if live else 0, "step_max": LIVE["max"] if live else 0,
        },
        "events": [event for event in STATE["events"] if event["id"] > since][-50:],
        "last_event": STATE["next_event"] - 1,
        "server": server_info(),
    }


CSV_COLUMNS = ["name", "prompt", "negative_prompt", "model", "checkpoint", "resolution", "batch_size", "batch_count",
               "steps", "cfg", "seed", "hires", "hires_factor", "hires_model", "hires_tile", "hires_denoise",
               "loras", "subfolder", "status"]


def export_rows(tasks):
    for task in tasks:
        yield {
            "name": task["name"], "prompt": task["prompt"], "negative_prompt": task["negative"], "model": task["model"],
            "checkpoint": task["ckpt"], "resolution": f"{task['width']}x{task['height']}", "batch_size": task["size"],
            "batch_count": task["count"], "steps": task["steps"], "cfg": task["cfg"], "seed": task["seed"],
            "hires": 1 if task["hires"]["on"] else 0, "hires_factor": task["hires"]["factor"],
            "hires_model": task["hires"]["model"], "hires_tile": task["hires"]["tile"],
            "hires_denoise": task["hires"]["denoise"], "loras": "; ".join(f"{n}:{w:g}" for n, w in task["loras"]),
            "subfolder": task["subfolder"], "status": task["status"],
        }


def start(task_ids, origin):
    # Studio: chạy ngay sau task đang chạy; runner đang nghỉ thì chỉ chạy các task này rồi dừng (không kéo theo Auto Task)
    runner = STATE["runner"]
    if origin == "studio":
        runner["priority"] = [i for i in runner["priority"] if i not in task_ids] + list(task_ids)
        if not runner["running"]:
            runner["running"] = runner["oneshot"] = True
    else:
        runner["running"] = True
        runner["oneshot"] = False


async def in_thread(fn, *args):
    return await asyncio.get_running_loop().run_in_executor(None, fn, *args)


def register_routes():
    from aiohttp import web
    from server import PromptServer

    routes = PromptServer.instance.routes

    async def body_of(request):
        try:
            return await request.json()
        except Exception:
            return {}

    def task_of(request):
        try:
            return find_task(int(request.match_info["task_id"]))
        except ValueError:
            return None

    def fail(message, status=400):
        return web.json_response({"error": message}, status=status)

    def file_response(path):
        if not path.is_file():
            raise web.HTTPNotFound()
        kind = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        if path.suffix == ".js":
            kind = "text/javascript"
        return web.FileResponse(path, headers={**NO_CACHE, "Content-Type": kind})

    # ---------------- Trang ----------------

    @routes.get("/autotask")
    async def autotask_page(request):
        return file_response(WEB / "autotask.html")

    @routes.get("/autotask/")
    async def autotask_page_slash(request):
        return file_response(WEB / "autotask.html")

    # ---------------- Task (Auto Task + Studio) ----------------

    @routes.get("/autotask/api/state")
    async def state(request):
        try:
            since = int(request.rel_url.query.get("since", "0"))
            rev = int(request.rel_url.query.get("rev", "-1"))
        except ValueError:
            since, rev = 0, -1
        with LOCK:
            return web.json_response(public_state(since, rev), headers=NO_CACHE)

    @routes.get("/autotask/api/options")
    async def options(request):
        # Đọc header safetensors trên Drive có thể chậm: chạy ở luồng phụ, không chặn event loop
        return web.json_response(await in_thread(library.options_payload), headers=NO_CACHE)

    @routes.post("/autotask/api/tasks")
    async def add_tasks(request):
        body = await body_of(request)
        origin = "studio" if body.get("origin") == "studio" else "autotask"
        incoming = []
        for raw in body.get("tasks") or []:
            raw = dict(raw or {}, origin=origin)
            task = clean_task(raw)
            if task["kind"] in ("t2i",) and not task["prompt"]:
                continue
            if task["kind"] in ("edit", "upscale", "vupscale", "vswap") and not task["inputs"]:
                continue
            incoming.append(task)
        with LOCK:
            if body.get("mode") == "replace":
                running = next((t for t in STATE["tasks"] if t["status"] == "running"), None)
                if running and running["origin"] == "autotask":
                    CANCEL["task"] = running["id"]
                STATE["tasks"] = [t for t in STATE["tasks"] if t["status"] == "running" or t["origin"] == "studio"]
            for task in incoming:
                task["id"] = STATE["next_id"]
                STATE["next_id"] += 1
            after = body.get("after")
            index = next((i + 1 for i, t in enumerate(STATE["tasks"]) if t["id"] == after), len(STATE["tasks"]))
            STATE["tasks"][index:index] = incoming
            if body.get("run") and incoming:
                start([t["id"] for t in incoming], origin)
            save()
            return web.json_response({"added": [t["id"] for t in incoming], "rev": REV[0]})

    @routes.post("/autotask/api/tasks/{task_id}")
    async def update_task(request):
        body = await body_of(request)
        with LOCK:
            task = task_of(request)
            if task is None:
                return fail("Không có task", 404)
            if task["status"] == "running":
                return fail("Task đang chạy: huỷ task trước khi sửa", 409)
            updated = clean_task(dict(body, id=task["id"], origin=task["origin"], kind=body.get("kind", task["kind"])))
            fields = ("kind", "name", "model", "ckpt", "mode", "prompt", "negative", "width", "height", "size", "count",
                      "steps", "cfg", "seed", "sampler", "hires", "loras", "inputs", "extra", "subfolder")
            keep_results = all(updated[k] == task[k] for k in fields if k not in ("name", "subfolder"))
            for key in fields:
                task[key] = updated[key]
            if not keep_results:
                reset_task(task)
            if body.get("run"):
                if task["status"] != "queued":
                    reset_task(task)
                start([task["id"]], task["origin"])
            save()
            return web.json_response({"ok": True, "rev": REV[0]})

    @routes.post("/autotask/api/tasks/{task_id}/action")
    async def task_action(request):
        body = await body_of(request)
        action = body.get("action")
        with LOCK:
            task = task_of(request)
            if task is None:
                return fail("Không có task", 404)
            if action in ("run", "rerun"):
                if task["status"] == "running":
                    return web.json_response({"ok": True})
                if action == "rerun" or task["status"] != "queued":
                    reset_task(task)
                # Chạy task này ngay sau task đang chạy (nếu có), không phải task chờ đầu danh sách
                STATE["runner"]["priority"] = [task["id"]] + [i for i in STATE["runner"]["priority"] if i != task["id"]]
                if not STATE["runner"]["running"]:
                    STATE["runner"]["running"] = STATE["runner"]["oneshot"] = True
            elif action == "stop":
                if task["status"] == "running":
                    task["status"] = "stopped"
                    CANCEL["task"] = task["id"]
                elif task["status"] == "queued":
                    task["status"] = "stopped"
            elif action == "dup":
                copy_task = clean_task(dict(task, name=task["name"] + " (bản sao)"))
                copy_task["id"] = STATE["next_id"]
                STATE["next_id"] += 1
                STATE["tasks"].insert(STATE["tasks"].index(task) + 1, copy_task)
            elif action == "delete":
                if task["status"] == "running":
                    CANCEL["task"] = task["id"]
                STATE["tasks"].remove(task)
            else:
                return fail("Không rõ thao tác")
            save()
            return web.json_response({"ok": True, "rev": REV[0]})

    @routes.post("/autotask/api/order")
    async def order(request):
        body = await body_of(request)
        with LOCK:
            position = {task_id: index for index, task_id in enumerate(body.get("ids") or [])}
            STATE["tasks"].sort(key=lambda t: position.get(t["id"], len(position)))
            save()
            return web.json_response({"ok": True, "rev": REV[0]})

    @routes.post("/autotask/api/bulk")
    async def bulk(request):
        body = await body_of(request)
        action = body.get("action")
        origin = body.get("origin") or "autotask"
        mine = lambda t: origin == "all" or t["origin"] == origin
        with LOCK:
            count = 0
            if action == "retry_errors":
                for task in STATE["tasks"]:
                    if mine(task) and task["status"] in ("error", "stopped"):
                        reset_task(task)
                        count += 1
            elif action == "clear_done":
                before = len(STATE["tasks"])
                STATE["tasks"] = [t for t in STATE["tasks"] if not (mine(t) and t["status"] == "done")]
                count = before - len(STATE["tasks"])
            elif action == "clear_finished":
                before = len(STATE["tasks"])
                STATE["tasks"] = [t for t in STATE["tasks"] if not (mine(t) and t["status"] in ("done", "error", "stopped"))]
                count = before - len(STATE["tasks"])
            elif action == "delete_all":
                doomed = [t for t in STATE["tasks"] if mine(t)]
                count = len(doomed)
                running = next((t for t in doomed if t["status"] == "running"), None)
                if running:
                    CANCEL["task"] = running["id"]
                STATE["tasks"] = [t for t in STATE["tasks"] if not mine(t)]
                if origin != "studio":
                    halt_queue()
            elif action == "clear_events":
                STATE["events"] = []
            else:
                return fail("Không rõ thao tác")
            save()
            return web.json_response({"ok": True, "count": count, "rev": REV[0]})

    @routes.post("/autotask/api/runner")
    async def runner_action(request):
        action = (await body_of(request)).get("action")
        with LOCK:
            runner = STATE["runner"]
            if action == "start":
                runner["running"] = True
                runner["stop_after"] = runner["oneshot"] = False
            elif action == "stop_after":
                runner["stop_after"] = not runner["stop_after"]
            elif action == "cancel":
                running = any(t["status"] == "running" for t in STATE["tasks"])
                runner["running"] = runner["stop_after"] = runner["oneshot"] = False
                runner["priority"] = []
                if running:
                    CANCEL["all"] = True
                else:
                    add_event("queue_stopped", "Đã dừng hàng đợi", f"Còn {queued_count()} task chờ")
            else:
                return fail("Không rõ thao tác")
            save()
            return web.json_response({"ok": True, "rev": REV[0]})

    @routes.post("/autotask/api/settings")
    async def settings(request):
        from .core import DEFAULT_SETTINGS, to_int
        body = await body_of(request)
        with LOCK:
            for key, default in DEFAULT_SETTINGS.items():
                if key in body:
                    STATE["settings"][key] = to_int(body[key], default, 400, 10000) if key == "pollMs" else bool(body[key])
            save()
            return web.json_response({"ok": True, "settings": STATE["settings"], "rev": REV[0]})

    @routes.get("/autotask/api/export")
    async def export(request):
        stamp = time.strftime("%Y-%m-%d")
        with LOCK:
            tasks = [t for t in STATE["tasks"] if t["origin"] == "autotask"]
            if request.rel_url.query.get("format") == "csv":
                buffer = io.StringIO()
                writer = csv.DictWriter(buffer, fieldnames=CSV_COLUMNS)
                writer.writeheader()
                writer.writerows(export_rows(tasks))
                return web.Response(
                    body=("﻿" + buffer.getvalue()).encode("utf-8"), content_type="text/csv", charset="utf-8",
                    headers={"Content-Disposition": f'attachment; filename="auto_tasks_{stamp}.csv"'},
                )
            fields = ("kind", "name", "model", "ckpt", "prompt", "negative", "width", "height", "size", "count", "steps",
                      "cfg", "seed", "hires", "loras", "subfolder")
            data = {"version": VERSION, "tasks": [{k: t[k] for k in fields} for t in tasks]}
        return web.Response(
            text=json.dumps(data, ensure_ascii=False, indent=1), content_type="application/json",
            headers={"Content-Disposition": f'attachment; filename="auto_tasks_{stamp}.json"'},
        )

    # ---------------- Studio: lịch sử, file, wildcard, tải model, model, hệ thống ----------------

    @routes.get("/studio/api/history")
    async def history(request):
        q = request.rel_url.query
        try:
            offset, limit = int(q.get("offset", 0)), min(200, int(q.get("limit", 60)))
        except ValueError:
            offset, limit = 0, 60
        if q.get("refresh"):
            tools.SCAN["at"] = 0
        result = await in_thread(tools.history, offset, limit, q.get("q", ""), q.get("kind", ""), q.get("folder", ""))
        return web.json_response(result, headers=NO_CACHE)

    @routes.post("/studio/api/history/delete")
    async def history_delete(request):
        body = await body_of(request)
        try:
            await in_thread(tools.delete_output, body.get("filename", ""), body.get("subfolder", ""))
        except (OSError, ValueError) as error:
            return fail(str(error))
        return web.json_response({"ok": True})

    @routes.post("/studio/api/to_input")
    async def to_input(request):
        body = await body_of(request)
        try:
            name = await in_thread(tools.to_input, body.get("filename", ""), body.get("subfolder", ""), body.get("type", "output"))
        except (OSError, ValueError) as error:
            return fail(f"Không chép được file sang input: {error}")
        return web.json_response({"name": name})

    @routes.post("/studio/api/last_frame")
    async def last_frame(request):
        body = await body_of(request)
        try:
            name = await in_thread(tools.last_frame, body.get("filename", ""), body.get("subfolder", ""), body.get("type", "output"))
        except (OSError, ValueError, RuntimeError) as error:
            return fail(str(error))
        return web.json_response({"name": name})

    @routes.get("/studio/api/thumb")
    async def thumb(request):
        q = request.rel_url.query
        try:
            width = int(q.get("w") or 320)
            path, key = await in_thread(tools.thumbnail, q.get("filename", ""), q.get("subfolder", ""), q.get("type", "output"), width)
        except ValueError as error:
            return fail(str(error), 404)
        except Exception as error:  # ảnh hỏng / ffmpeg lỗi: trang tự dùng ảnh gốc
            return fail(f"Không tạo được ảnh thu nhỏ: {error}", 500)
        etag = f'"{key}"'
        headers = {"Cache-Control": "private, max-age=86400", "ETag": etag}
        if request.headers.get("If-None-Match") == etag:
            return web.Response(status=304, headers=headers)
        return web.FileResponse(path, headers={**headers, "Content-Type": "image/webp"})

    @routes.get("/studio/api/meta")
    async def meta(request):
        q = request.rel_url.query
        try:
            info = await in_thread(tools.image_meta, q.get("filename", ""), q.get("subfolder", ""), q.get("type", "output"))
        except ValueError as error:
            return fail(str(error), 404)
        except Exception as error:
            return fail(f"Không đọc được metadata: {error}", 500)
        return web.json_response(info, headers={"Cache-Control": "private, max-age=86400"})

    @routes.get("/studio/api/wildcards")
    async def wildcards(request):
        return web.json_response(await in_thread(tools.wildcard_list), headers=NO_CACHE)

    @routes.get("/studio/api/wildcard")
    async def wildcard_get(request):
        try:
            return web.json_response(await in_thread(tools.wildcard_read, request.rel_url.query.get("name", "")), headers=NO_CACHE)
        except (OSError, ValueError) as error:
            return fail(str(error), 404)

    @routes.post("/studio/api/wildcard")
    async def wildcard_post(request):
        body = await body_of(request)
        try:
            if body.get("delete"):
                await in_thread(tools.wildcard_delete, body.get("name", ""))
                return web.json_response({"ok": True})
            return web.json_response(await in_thread(tools.wildcard_write, body.get("name", ""), body.get("text", "")))
        except (OSError, ValueError) as error:
            return fail(str(error))

    @routes.get("/studio/api/downloads")
    async def downloads(request):
        return web.json_response({"targets": tools.download_targets(), "jobs": tools.download_list()}, headers=NO_CACHE)

    @routes.post("/studio/api/download")
    async def download(request):
        body = await body_of(request)
        if body.get("cancel"):
            for job in tools.DOWNLOADS:
                if job["id"] == body.get("cancel"):
                    job["cancel"] = True
            return web.json_response({"ok": True})
        try:
            job = await in_thread(tools.download_start, body.get("url", ""), body.get("target", ""))
        except Exception as error:
            return fail(str(error))
        return web.json_response({"job": {k: v for k, v in job.items() if k != "cancel"}})

    @routes.get("/studio/api/models")
    async def models(request):
        if request.rel_url.query.get("rescan"):
            library.rescan()
        return web.json_response({"rows": await in_thread(library.models_detail)}, headers=NO_CACHE)

    @routes.get("/studio/api/system")
    async def system(request):
        return web.json_response(await in_thread(tools.system_info), headers=NO_CACHE)

    @routes.get("/studio/api/kv/{namespace}")
    async def kv_get(request):
        try:
            return web.json_response(await in_thread(tools.kv_read, request.match_info["namespace"]), headers=NO_CACHE)
        except ValueError as error:
            return fail(str(error))
        except OSError as error:
            # Đọc lỗi (Drive chập chờn, file hỏng): báo lỗi, KHÔNG trả dữ liệu rỗng để trang khỏi ghi đè
            return fail(f"Không đọc được dữ liệu trên Drive: {error}", 503)

    @routes.post("/studio/api/kv/{namespace}")
    async def kv_post(request):
        body = await body_of(request)
        if not isinstance(body.get("data"), dict):
            return fail("Thiếu dữ liệu (data phải là object)")
        base_rev = body.get("base_rev")
        if base_rev is not None and not isinstance(base_rev, int):
            return fail("base_rev phải là số")
        try:
            rev = await in_thread(tools.kv_write, request.match_info["namespace"], body["data"], base_rev)
        except tools.KVConflict as error:
            return web.json_response({"error": str(error), "rev": error.rev, "conflict": True}, status=409)
        except ValueError as error:
            return fail(str(error))
        except OSError as error:
            return fail(f"Không lưu được lên Drive: {error}", 503)
        return web.json_response({"ok": True, "rev": rev})

    # ---------------- File tĩnh: /studio (SPA) và /studio/storyboard (Storyboard Studio của extension) ----------------

    def storyboard_html():
        # Trang Storyboard của extension + lớp thay chrome.* + background chạy ngay trong trang
        html = (WEB / "storyboard" / "studio.html").read_text(encoding="utf-8")
        inject = ('<script src="chrome-shim.js"></script>\n  <script type="module" src="background.js"></script>\n  '
                  '<script type="module" src="studio/app.js"></script>')
        html = html.replace('<script type="module" src="studio/app.js"></script>', inject)
        return web.Response(text=html, content_type="text/html", headers=NO_CACHE)

    @routes.get("/studio")
    async def studio_page(request):
        return file_response(WEB / "studio" / "index.html")

    @routes.get("/studio/{path:.*}")
    async def studio_static(request):
        path = request.match_info["path"]
        if path == "":
            # /studio/ → /studio để đường dẫn tương đối (studio/app.js…) đúng
            raise web.HTTPFound(request.path.rstrip("/") + (f"?{request.query_string}" if request.query_string else ""))
        query = f"?{request.query_string}" if request.query_string else ""
        if path == "index.html":
            raise web.HTTPFound(request.path[: -len("/index.html")] + query)
        if path == "storyboard":
            # Không có "/" cuối thì chrome-shim.js… sẽ trỏ nhầm sang /studio/
            raise web.HTTPFound(request.path + "/studio.html" + query)
        if path in ("storyboard/", "storyboard/studio.html"):
            return storyboard_html()
        try:
            if path.startswith("storyboard/"):
                return file_response(tools.safe_join(WEB / "storyboard", path[len("storyboard/"):]))
            return file_response(tools.safe_join(WEB / "studio", path))
        except ValueError:
            raise web.HTTPNotFound()
