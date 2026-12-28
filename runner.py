# Comfy Studio — runner chạy nền trong tiến trình ComfyUI: lần lượt từng task, mỗi task nhiều lượt (batch count).
import http.client
import json
import random
import threading
import time
import traceback
import urllib.error
import urllib.request

from .core import CANCEL, CONFIG, LIVE, LOCK, STATE, add_event, find_task, halt_queue, queued_count, save
from .graphs import BuildError, LABEL, build_graph

WINDOW = 2  # số lượt xếp sẵn trong hàng đợi ComfyUI để GPU không phải chờ


class TransientError(Exception):
    # Lỗi tạm thời khi gọi API ComfyUI (mất kết nối, timeout, HTTP 5xx): thử lại sau
    pass


def comfy_port():
    try:
        from comfy.cli_args import args
        return int(args.port)
    except Exception:
        return int(CONFIG.get("port") or 8188)


def http(method, path, body=None, timeout=30):
    request = urllib.request.Request(
        f"http://127.0.0.1:{comfy_port()}{path}",
        data=None if body is None else json.dumps(body).encode("utf-8"),
        method=method,
        headers={"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        raw = response.read()
    return json.loads(raw) if raw else {}


SCHEMA = {}


def fill_defaults(prompt):
    # Input bắt buộc mà bản ComfyUI mới thêm vào: lấy giá trị mặc định trong /object_info
    for node in prompt.values():
        class_type = node["class_type"]
        if class_type not in SCHEMA:
            try:
                SCHEMA[class_type] = http("GET", f"/object_info/{class_type}").get(class_type)
            except Exception as error:
                # Không ghi nhớ khi gọi lỗi: lần sau hỏi lại
                raise TransientError(f"không đọc được /object_info/{class_type}: {error}")
        info = SCHEMA[class_type]
        if not info:
            hint = " (node pack chưa cài: chạy lại Cell 2–3)" if class_type not in ("UNETLoader", "KSampler") else ""
            raise BuildError(f"ComfyUI chưa có node {class_type}{hint}")
        for name, spec in (info.get("input", {}).get("required") or {}).items():
            if name not in node["inputs"] and len(spec) > 1 and isinstance(spec[1], dict) and "default" in spec[1]:
                node["inputs"][name] = spec[1]["default"]


def prompt_error_text(payload):
    error = payload.get("error") or {}
    parts = [error.get("message", "") if isinstance(error, dict) else str(error)]

    for node in (payload.get("node_errors") or {}).values():
        for item in node.get("errors", []):
            parts.append(f"{node.get('class_type', '')}: {item.get('message', '')} {item.get('details', '')}".strip())

    return " · ".join(part for part in parts if part)[:600] or "ComfyUI từ chối workflow"


def submit(prompt, info):
    # info: thông số task ghi vào PNG (chunk "studio") để PNG Info / "Dùng lại thiết lập" đọc lại đúng
    body = {"prompt": prompt, "client_id": "comfy-studio", "extra_data": {"extra_pnginfo": {"studio": info}}}
    try:
        return http("POST", "/prompt", body)["prompt_id"]
    except urllib.error.HTTPError as error:
        if error.code != 400:
            raise TransientError(f"ComfyUI trả HTTP {error.code} khi xếp job")
        try:
            payload = json.loads(error.read().decode("utf-8", "replace"))
        except ValueError:
            payload = {"error": "HTTP 400"}
        raise BuildError(prompt_error_text(payload))
    except (OSError, ValueError, KeyError, http.client.HTTPException) as error:
        raise TransientError(f"không xếp được job: {error}")


def collect_outputs(entry):
    # Ảnh (SaveImage) và video (SaveVideo) đã lưu vào thư mục output
    found = []
    for output in (entry.get("outputs") or {}).values():
        for key, items in output.items():
            if not isinstance(items, list):
                continue
            for item in items:
                if isinstance(item, dict) and item.get("filename") and item.get("type") == "output":
                    found.append({"filename": item["filename"], "subfolder": item.get("subfolder", ""), "type": "output"})
    unique = {(f["subfolder"], f["filename"]): f for f in found}
    return list(unique.values())


def history_status(prompt_id):
    # → ("pending" | "success" | "error", file đầu ra, thông báo lỗi)
    entry = http("GET", f"/history/{prompt_id}").get(prompt_id)

    if not entry:
        return "pending", [], ""

    status = entry.get("status") or {}
    for kind, data in status.get("messages") or []:
        if kind == "execution_error":
            return "error", [], f"{data.get('node_type', '')}: {data.get('exception_message', '').strip()}"[:600]
        if kind == "execution_interrupted":
            return "error", [], "Đã huỷ"

    if status.get("status_str") == "error":
        return "error", [], "ComfyUI báo lỗi"
    if not status.get("completed"):
        return "pending", [], ""
    # Thành công: “thông báo” là chữ của node PreviewAny (vd. prompt Qwen3.5 viết cho Motion Transfer)
    return "success", collect_outputs(entry), collect_texts(entry)


def collect_texts(entry):
    texts = []
    for output in (entry.get("outputs") or {}).values():
        for item in output.get("text") or []:
            if isinstance(item, str) and item.strip():
                texts.append(item.strip())
    return "\n\n".join(texts)[:20000]


def vanished(prompt_id):
    # Job không còn trong hàng đợi (bị Clear queue / xoá trong ComfyUI) và cũng không có trong /history
    try:
        queue = http("GET", "/queue")
        listed = {item[1] for key in ("queue_running", "queue_pending") for item in queue.get(key, [])}
        return prompt_id not in listed and not http("GET", f"/history/{prompt_id}").get(prompt_id)
    except Exception:
        return False


def cancel_prompts(prompt_ids):
    # Chỉ xoá / dừng job của Comfy Studio, không đụng job khác trong hàng đợi ComfyUI
    if not prompt_ids:
        return
    try:
        queue = http("GET", "/queue")
        running = {item[1] for item in queue.get("queue_running", [])}
        pending = [pid for pid in prompt_ids if pid not in running]
        if pending:
            http("POST", "/queue", {"delete": pending})
        for pid in prompt_ids:
            if pid in running:
                http("POST", "/interrupt", {"prompt_id": pid})
    except Exception as error:
        print("[Comfy Studio] không huỷ được job:", error)


def task_info(task, seed):
    keys = ("kind", "model", "ckpt", "mode", "prompt", "negative", "width", "height", "size", "steps", "cfg",
            "sampler", "hires", "loras", "inputs", "extra", "name")
    info = {key: task[key] for key in keys}
    info.update(seed=seed, label=LABEL.get(task["model"], task["model"]), app="Comfy Studio")
    return info


class Runner(threading.Thread):
    daemon = True

    def run(self):
        self.wait_server()
        while True:
            try:
                if not self.step():
                    time.sleep(0.5)
            except Exception:
                traceback.print_exc()
                time.sleep(3)

    def wait_server(self):
        while True:
            try:
                http("GET", "/system_stats", timeout=5)
                return
            except Exception:
                time.sleep(2)

    def pick(self):
        # Task Studio / "Chạy task này" trước (theo thứ tự bấm), còn lại theo thứ tự danh sách
        runner = STATE["runner"]
        while runner["priority"]:
            task = find_task(runner["priority"].pop(0))
            if task and task["status"] == "queued":
                return task
        if runner["oneshot"]:
            return None
        return next((t for t in STATE["tasks"] if t["status"] == "queued"), None)

    def step(self):
        with LOCK:
            runner = STATE["runner"]
            if not runner["running"]:
                CANCEL["all"] = False
                return False

            task = next((t for t in STATE["tasks"] if t["status"] == "running"), None)
            if task is None:
                task = self.pick()
                if task is not None and CANCEL["task"] == task["id"]:
                    # Cờ huỷ cũ (bấm huỷ đúng lúc task vừa xong) không được huỷ lần chạy mới
                    CANCEL["task"] = None
                if task is None:
                    oneshot = runner["oneshot"]
                    runner["running"] = runner["stop_after"] = runner["oneshot"] = False
                    if not oneshot:
                        done = sum(1 for t in STATE["tasks"] if t["status"] == "done" and t["origin"] == "autotask")
                        errors = sum(1 for t in STATE["tasks"] if t["status"] == "error" and t["origin"] == "autotask")
                        add_event("queue_done", "Hàng đợi đã chạy xong", f"{done} task xong" + (f" · {errors} lỗi" if errors else ""))
                    save()
                    return False
                task["status"] = "running"
                task["error"] = ""
                save()
            task_id = task["id"]

        self.run_task(task_id)
        return True

    def finish(self, task_id, status, message="", gen=None):
        with LOCK:
            task = find_task(task_id)
            runner = STATE["runner"]
            if task is not None and (task["status"] != "running" or (gen is not None and task["gen"] != gen)):
                # Người dùng đã huỷ / chạy lại / sửa task trong lúc lượt cuối đang xong: giữ trạng thái họ chọn
                if task["status"] == "stopped" and task["gen"] == gen:
                    task["finished"] = time.time()
                    add_event("task_stopped", "Đã huỷ task", task["name"], task_id)
                task = None
            if task is not None:
                number = STATE["tasks"].index(task) + 1
                task["status"] = status
                task["error"] = message
                task["finished"] = time.time()
                outputs = len(task["images"])
                what = "video" if task["kind"] in ("video", "vupscale", "vswap") else "ảnh"
                label = f"#{number} {task['name']}" if task["origin"] == "autotask" else f"{LABEL.get(task['model'], '')} · {task['name']}"
                if status == "done":
                    add_event("task_done", "Task hoàn tất", f"{label} · {outputs} {what}", task_id)
                elif status == "error":
                    add_event("task_error", "Task bị lỗi", f"{label}\n{message}", task_id)
                    if not STATE["settings"]["continueOnError"] and runner["running"] and not runner["oneshot"] and task["origin"] == "autotask":
                        halt_queue()
                        add_event("queue_stopped", "Đã dừng hàng đợi", "Gặp lỗi · bật “Gặp lỗi vẫn chạy task tiếp theo” trong Cài đặt để chạy tiếp")
            if runner["stop_after"] and runner["running"]:
                halt_queue()
                add_event("queue_stopped", "Đã dừng sau task này", f"Còn {queued_count()} task chờ")
            LIVE.update(pid=None, value=0, max=0, task_id=None)
            save()

    def stopped(self, task_id, stop_all, reason="", gen=None):
        with LOCK:
            task = find_task(task_id)
            if task is not None and task["status"] in ("running", "stopped") and (gen is None or task["gen"] == gen):
                task["status"] = "stopped"
                task["error"] = reason
                task["finished"] = time.time()
                add_event("task_stopped", "Đã huỷ task", f"{task['name']}" + (f"\n{reason}" if reason else ""), task_id)
            if stop_all:
                add_event("queue_stopped", "Đã dừng hàng đợi", f"Còn {queued_count()} task chờ")
            LIVE.update(pid=None, value=0, max=0, task_id=None)
            save()

    def drop(self, outstanding):
        pids = [job["pid"] for job in outstanding]
        cancel_prompts(pids)
        LIVE["pids"].difference_update(pids)
        outstanding.clear()

    def run_task(self, task_id):
        outstanding = []  # [{pid, seed, checked}] theo thứ tự ComfyUI chạy
        with LOCK:
            task = find_task(task_id)
            if task is None:
                return
            gen = task["gen"]
        try:
            self.run_job(task_id, gen, outstanding)
        except Exception as error:
            # Lỗi bất ngờ: huỷ các lượt đã gửi rồi báo lỗi task, không để runner gửi lại vô hạn
            traceback.print_exc()
            self.drop(outstanding)
            self.finish(task_id, "error", f"Lỗi nội bộ Comfy Studio: {type(error).__name__}: {error}"[:600], gen)

    def run_job(self, task_id, gen, outstanding):
        failures = 0  # số lần liên tiếp gọi API ComfyUI lỗi tạm thời
        history_failures = 0
        started = time.time()

        with LOCK:
            base_elapsed = find_task(task_id)["elapsed"]
            LIVE.update(task_id=task_id, pid=None, value=0, max=0)

        def touch(task):
            task["elapsed"] = round(base_elapsed + time.time() - started, 1)

        while True:
            with LOCK:
                task = find_task(task_id)
                stop_all = CANCEL["all"] or not STATE["runner"]["running"]
                if task is None or task["status"] != "running" or task["gen"] != gen or CANCEL["task"] == task_id or stop_all:
                    CANCEL["task"] = None
                    CANCEL["all"] = False
                    if task is not None:
                        touch(task)
                    snapshot = None
                else:
                    snapshot = json.loads(json.dumps(task))

            if snapshot is None:
                self.drop(outstanding)
                self.stopped(task_id, stop_all, gen=gen)
                return

            try:
                to_submit = snapshot["count"] - snapshot["runs_done"] - len(outstanding)
                while to_submit > 0 and len(outstanding) < WINDOW:
                    run_index = snapshot["runs_done"] + len(outstanding)
                    seed = snapshot["seed"] + run_index if snapshot["seed"] >= 0 else random.randrange(2 ** 50)
                    prompt, _ = build_graph(snapshot, seed)
                    fill_defaults(prompt)
                    pid = submit(prompt, task_info(snapshot, seed))
                    outstanding.append({"pid": pid, "seed": seed, "checked": time.time()})
                    LIVE["pids"].add(pid)
                    to_submit -= 1
                failures = 0
            except BuildError as error:
                self.drop(outstanding)
                self.finish(task_id, "error", str(error), gen)
                return
            except TransientError as error:
                # Giữ các lượt đã gửi, thử lại; lỗi kéo dài (~1 phút) thì báo lỗi task
                failures += 1
                print(f"[Comfy Studio] {error} · thử lại ({failures})")
                if failures >= 20:
                    self.drop(outstanding)
                    self.finish(task_id, "error", f"Không gọi được ComfyUI: {error}", gen)
                    return
                time.sleep(3)
                continue

            if not outstanding:
                with LOCK:
                    task = find_task(task_id)
                    if task is not None:
                        touch(task)
                self.finish(task_id, "done", gen=gen)
                return

            time.sleep(max(0.4, STATE["settings"]["pollMs"] / 1000))

            for job in list(outstanding):
                pid = job["pid"]
                try:
                    status, outputs, message = history_status(pid)
                    history_failures = 0
                except Exception as error:
                    # /history lỗi liên tục (~2 phút): báo lỗi task thay vì chờ mãi
                    history_failures += 1
                    print("[Comfy Studio] không đọc được /history:", error)
                    if history_failures >= 80:
                        self.drop(outstanding)
                        self.finish(task_id, "error", f"Không đọc được kết quả từ ComfyUI: {error}", gen)
                        return
                    break

                if status == "pending":
                    # Mỗi ~10 giây kiểm tra job còn trong hàng đợi ComfyUI không (Clear queue thì job biến mất)
                    if time.time() - job["checked"] > 10:
                        job["checked"] = time.time()
                        if vanished(pid):
                            outstanding.remove(job)
                            LIVE["pids"].discard(pid)
                            self.drop(outstanding)
                            with LOCK:
                                task = find_task(task_id)
                                if task is not None and task["gen"] == gen:
                                    touch(task)
                                    task["status"] = "stopped"
                            self.stopped(task_id, False, "Job bị xoá khỏi hàng đợi ComfyUI (Clear queue?) · bấm Chạy lại để chạy lại task", gen)
                            return
                    break

                seed = job["seed"]
                outstanding.remove(job)
                LIVE["pids"].discard(pid)

                if status == "error":
                    self.drop(outstanding)
                    with LOCK:
                        task = find_task(task_id)
                        if task is not None and task["gen"] == gen:
                            touch(task)
                        user_stop = task is None or task["status"] != "running" or task["gen"] != gen
                    if message == "Đã huỷ" or user_stop:
                        self.stopped(task_id, False, gen=gen)
                    else:
                        self.finish(task_id, "error", message, gen)
                    return

                with LOCK:
                    task = find_task(task_id)
                    # Task đã bị huỷ / chạy lại / sửa: kết quả cũ không được tính vào lần chạy mới
                    if task is not None and task["gen"] == gen and task["status"] == "running":
                        task["runs_done"] += 1
                        task["images"] = (task["images"] + outputs)[-400:]
                        if message:
                            task["texts"] = (task.get("texts", []) + [message])[-10:]
                        task["seeds"] = (task["seeds"] + [seed])[-200:]
                        touch(task)
                        save()


RUNNER = Runner()


def watch_progress():
    # Bắt sự kiện "progress" của ComfyUI để hiện số bước của lượt đang chạy
    from server import PromptServer

    server = PromptServer.instance
    original = server.send_sync

    def send_sync(event, data, sid=None):
        try:
            if event == "progress" and isinstance(data, dict) and data.get("prompt_id") in LIVE["pids"]:
                LIVE.update(pid=data.get("prompt_id"), value=int(data.get("value") or 0), max=int(data.get("max") or 0))
        except Exception:
            pass
        return original(event, data, sid)

    server.send_sync = send_sync
