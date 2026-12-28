# Comfy Studio — cấu hình, trạng thái task, lưu Drive, sự kiện thông báo.
import json
import os
import random
import re
import shutil
import threading
import time
from pathlib import Path

VERSION = "2.2.0"
HERE = Path(__file__).parent
LOCK = threading.RLock()


def load_config():
    try:
        return json.loads((HERE / "config.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}


CONFIG = load_config()
DATA_DIR = Path(CONFIG.get("data_dir") or HERE / "data")
TASKS_FILE = Path(CONFIG.get("tasks_file") or DATA_DIR / "tasks.json")
KREA_FOLDERS = tuple(CONFIG.get("krea_folders") or ("Krea", "Krea2"))
QWEN_FOLDERS = tuple(CONFIG.get("qwen_folders") or ("Qwen",))
H3_FOLDERS = tuple(CONFIG.get("h3_folders") or ("MinimaxH3",))
ZIMAGE_FOLDERS = tuple(CONFIG.get("zimage_folders") or ("ZImage", "Z-Image", "ZIT"))

DEFAULT_SETTINGS = {
    "notifyTask": True,
    "notifyQueue": True,
    "sound": True,
    "autoCollapseDone": True,
    "continueOnError": True,
    "autoResume": True,
    "pollMs": 1500,
}
STUDIO_KEEP = 400  # số task Studio đã xong giữ lại trong danh sách (ảnh vẫn ở Drive)

STATE = {
    "tasks": [], "next_id": 1, "settings": dict(DEFAULT_SETTINGS), "events": [], "next_event": 1,
    # priority: task Studio / "Chạy task này" chạy trước; oneshot: chỉ chạy các task đó rồi dừng
    "runner": {"running": False, "stop_after": False, "priority": [], "oneshot": False},
}
LIVE = {"pids": set(), "pid": None, "value": 0, "max": 0, "task_id": None}
CANCEL = {"all": False, "task": None}
# Số phiên bản danh sách task; bắt đầu ngẫu nhiên để sau khi ComfyUI khởi động lại không trùng số trình duyệt đang giữ
REV = [random.randrange(1, 2 ** 31)]


class Saver(threading.Thread):
    # Ghi file trên Drive ở luồng riêng: không giữ khoá, không chặn event loop của ComfyUI;
    # nhiều lần lưu sát nhau chỉ ghi một lần
    daemon = True

    def __init__(self, path):
        super().__init__()
        self.path = Path(path)
        self.pending = None
        self.blocked = False  # True khi file cũ đọc lỗi lúc khởi động: không ghi đè, tránh mất dữ liệu
        self.lock = threading.Lock()
        self.wake = threading.Event()

    def push(self, text):
        with self.lock:
            self.pending = text
            self.wake.set()

    def run(self):
        while True:
            self.wake.wait()
            time.sleep(0.3)
            with self.lock:
                self.wake.clear()
                text, self.pending = self.pending, None
            if text is not None and not self.blocked:
                write_atomic(self.path, text)


def write_atomic(path, text, strict=False):
    # Ghi file tạm (tên riêng cho mỗi lần ghi) rồi đổi tên: không bao giờ để lại file ghi dở
    temp = None
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        temp = path.with_name(f".{path.name}.{os.getpid()}.{threading.get_ident()}.tmp")
        temp.write_text(text, encoding="utf-8")
        os.replace(temp, path)
    except OSError as error:
        if temp is not None:
            try:
                temp.unlink()
            except OSError:
                pass
        if strict:
            raise
        print("[Comfy Studio] không lưu được", path, error)


SAVER = Saver(TASKS_FILE)


def prune():
    # Giữ STUDIO_KEEP task Studio đã kết thúc mới nhất; task Auto Task không tự xoá
    finished = [t for t in STATE["tasks"] if t["origin"] == "studio" and t["status"] in ("done", "error", "stopped")]
    if len(finished) > STUDIO_KEEP:
        drop = {t["id"] for t in finished[: len(finished) - STUDIO_KEEP]}
        STATE["tasks"] = [t for t in STATE["tasks"] if t["id"] not in drop]


def save():
    prune()
    REV[0] += 1
    data = {key: STATE[key] for key in ("tasks", "next_id", "settings", "events", "next_event")}
    data["was_running"] = STATE["runner"]["running"] and not STATE["runner"]["oneshot"]
    data["version"] = VERSION
    SAVER.push(json.dumps(data, ensure_ascii=False, separators=(",", ":")))


def read_json(path, attempts=3):
    # Drive vừa mount có thể đọc lỗi thoáng qua: thử lại vài lần
    for attempt in range(attempts):
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except (OSError, ValueError) as error:
            last = error
            time.sleep(1.5 * (attempt + 1))
    raise last


def load():
    sources = [TASKS_FILE, Path(CONFIG.get("legacy_tasks_file") or "")]
    data = None
    for path in sources:
        if path and str(path) != "." and path.is_file():
            try:
                data = read_json(path)
                if path != TASKS_FILE:
                    print("[Comfy Studio] lấy danh sách task cũ của Auto Task:", path)
                break
            except (OSError, ValueError) as error:
                # Không ghi đè file đọc lỗi: giữ bản sao, chặn lưu cho tới khi ComfyUI khởi động lại
                backup = path.with_name(f"{path.name}.corrupt-{int(time.time())}")
                try:
                    shutil.copy2(path, backup)
                except OSError:
                    pass
                if path == TASKS_FILE:
                    SAVER.blocked = True
                print(f"[Comfy Studio] ⚠ không đọc được {path} ({error}) · đã giữ bản sao {backup.name}, "
                      "không ghi đè file này. Chạy lại Cell 3 khi Drive ổn định.")
                add_event("info", "Không đọc được danh sách việc", f"{path.name}: {error} · danh sách mới sẽ không được lưu cho tới khi chạy lại Cell 3")
                return
    if data is None:
        return

    STATE["tasks"] = [clean_task(task, keep_status=True) for task in data.get("tasks", [])]
    STATE["next_id"] = max([int(data.get("next_id", 1))] + [task["id"] + 1 for task in STATE["tasks"]])
    STATE["settings"].update({k: v for k, v in (data.get("settings") or {}).items() if k in DEFAULT_SETTINGS})
    STATE["events"] = list(data.get("events") or [])[-200:]
    STATE["next_event"] = int(data.get("next_event", len(STATE["events"]) + 1))
    resumed = 0

    for task in STATE["tasks"]:
        if task["status"] == "running":
            # ComfyUI restart giữa chừng: chạy tiếp từ lượt còn thiếu
            task["status"] = "queued"
            resumed += 1

    if data.get("was_running") and STATE["settings"]["autoResume"]:
        STATE["runner"]["running"] = True
        add_event("info", "Chạy tiếp hàng đợi", f"ComfyUI vừa khởi động lại · còn {queued_count()} task chờ")
    elif resumed:
        # Task Studio đang chạy dở lúc restart: chạy nốt rồi dừng
        STATE["runner"]["priority"] = [t["id"] for t in STATE["tasks"] if t["status"] == "queued" and t["origin"] == "studio"]
        if STATE["runner"]["priority"]:
            STATE["runner"]["running"] = STATE["runner"]["oneshot"] = True

    print(f"[Comfy Studio] {len(STATE['tasks'])} task trong {TASKS_FILE}" + (f" · {resumed} task chạy dở" if resumed else ""))


def add_event(kind, title, message="", task_id=None):
    event = {"id": STATE["next_event"], "ts": time.time(), "kind": kind, "title": title,
             "message": message, "task_id": task_id}
    STATE["next_event"] += 1
    STATE["events"] = (STATE["events"] + [event])[-200:]
    print(f"[Comfy Studio] {title}" + (f" · {message}" if message else ""))
    return event


def queued_count():
    return sum(1 for task in STATE["tasks"] if task["status"] == "queued")


def find_task(task_id):
    return next((task for task in STATE["tasks"] if task["id"] == task_id), None)


# ---------------------------------------------------------
# CHUẨN HOÁ TASK
# ---------------------------------------------------------

KINDS = {
    # kind: (model hợp lệ, model mặc định)
    "t2i": (("krea2", "krea2c", "zimg", "qwen21", "qwenimg"), "krea2"),
    "edit": (("qwen2511", "qwen21e", "krea2e"), "qwen2511"),
    "video": (("h3r2v", "h3fl2v"), "h3r2v"),
    "upscale": (("esrgan",), "esrgan"),
    # Video vào → video ra: upscale SeedVR2 · sửa mặt H3 (Face Refine)
    "vupscale": (("seedvr2", "h3face"), "seedvr2"),
    # Video + ảnh → video với TARA: Motion Transfer v2.0 (chuyển động của video sang nhân vật trong ảnh) · Universal Swap (thay người / vật)
    "vswap": (("h3mt", "h3swap"), "h3mt"),
}
FACE_SELECT = ("largest_face", "centre_most", "left_most", "right_most", "smallest_face")
SAMPLERS = ("", "euler/simple", "res_multistep/simple", "dpmpp_2m/karras", "er_sde/simple", "euler_ancestral/simple")


def to_int(value, default, low, high):
    try:
        number = int(float(value))
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


def to_float(value, default, low, high):
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    return max(low, min(high, number))


def parse_size(raw):
    width, height = raw.get("width"), raw.get("height")

    if not width or not height:
        match = re.search(r"(\d{2,5})\s*[x×X*]\s*(\d{2,5})", str(raw.get("res") or raw.get("resolution") or ""))
        width, height = (match.group(1), match.group(2)) if match else (1024, 1024)

    return (to_int(width, 1024, 256, 2048) // 16 * 16, to_int(height, 1024, 256, 2048) // 16 * 16)


def clean_loras(items):
    loras = []
    for item in items or []:
        if isinstance(item, dict):
            name, weight = item.get("name"), item.get("weight", item.get("w", 1))
        elif isinstance(item, (list, tuple)) and item:
            name, weight = item[0], item[1] if len(item) > 1 else 1
        else:
            name, _, weight = str(item).rpartition(":") if ":" in str(item) else (str(item), "", 1)
        name = str(name or "").strip()
        if name:
            loras.append([name, to_float(weight, 1.0, -4, 4)])
    return loras[:8]


def clean_inputs(items, limit):
    # Tên file trong thư mục input của ComfyUI (đã upload); bỏ đường dẫn thoát ra ngoài
    out = []
    for item in items or []:
        name = str(item or "").strip().replace("\\", "/")
        if name and ".." not in name.split("/") and not name.startswith("/"):
            out.append(name)
    return out[:limit]


def clean_task(raw, keep_status=False):
    raw = raw or {}
    kind = raw.get("kind") if raw.get("kind") in KINDS else "t2i"
    models, default_model = KINDS[kind]
    width, height = parse_size(raw)
    hires = raw.get("hires") if isinstance(raw.get("hires"), dict) else {"on": bool(raw.get("hires"))}
    extra = raw.get("extra") if isinstance(raw.get("extra"), dict) else {}

    task = {
        "id": int(raw.get("id") or 0),
        "origin": "studio" if raw.get("origin") == "studio" else "autotask",
        "kind": kind,
        "name": str(raw.get("name") or "").strip()[:120],
        "model": raw.get("model") if raw.get("model") in models else default_model,
        "ckpt": str(raw.get("ckpt") or "").strip(),
        "mode": str(raw.get("mode") or "").strip()[:40],
        "prompt": str(raw.get("prompt") or "").strip(),
        "negative": str(raw.get("negative") or "").strip(),
        "width": width,
        "height": height,
        "size": to_int(raw.get("size"), 1, 1, 8),
        "count": to_int(raw.get("count"), 1, 1, 200),
        "steps": to_int(raw.get("steps"), 8, 1, 100),
        "cfg": to_float(raw.get("cfg"), 1.0, 0, 20),
        "seed": to_int(raw.get("seed"), -1, -1, 2 ** 53),
        "sampler": raw.get("sampler") if raw.get("sampler") in SAMPLERS else "",
        "hires": {
            "on": bool(hires.get("on")),
            "factor": to_float(hires.get("factor"), 1.5, 1, 4),
            "model": str(hires.get("model") or CONFIG.get("default_upscaler") or "4x-UltraSharp"),
            "tile": to_int(hires.get("tile"), 512, 256, 2048),
            "denoise": to_float(hires.get("denoise"), 0.3, 0, 1),
        },
        "loras": clean_loras(raw.get("loras")),
        "inputs": clean_inputs(raw.get("inputs"), 10),
        "extra": {
            # Qwen 2.1: cạnh ảnh tham chiếu · Krea2 Edit: độ bám ảnh gốc · H3: số giây, ảnh cuối, upscale SeedVR2
            "resolution": to_int(extra.get("resolution"), 1024, 0, 2048),
            "ref_boost": to_float(extra.get("ref_boost"), 4.0, 0, 10),
            "seconds": to_int(extra.get("seconds"), 5, 2, 20),
            "turbo": extra.get("turbo") is not False,
            "first": bool(extra.get("first", True)),
            "last": bool(extra.get("last", False)),
            "vup": bool(extra.get("vup")),
            "multiplier": to_float(extra.get("multiplier"), 2.0, 1, 4),
            "color": str(extra.get("color") or "lab") if str(extra.get("color") or "lab") in ("lab", "wavelet", "adain", "none") else "lab",
            "split": bool(extra.get("split")),
            "upscaler": str(extra.get("upscaler") or ""),
            "factor": to_float(extra.get("factor"), 2.0, 1, 8),
            # FastH3 R2V: SelfLift (bước đầu ở latent nhỏ rồi phóng latent) · tỉ lệ latent nhỏ
            "selflift": extra.get("selflift") is not False,
            "lowres": to_float(extra.get("lowres"), 0.4, 0.25, 1.0),
            # H3 không phải FastH3 (FL2VA, Ref2VA, checkpoint cộng đồng): INT8 attention + spark 20% · R2V: Qwen tả mặt chèn đầu prompt
            "sparse": extra.get("sparse") is not False,
            "face_desc": bool(extra.get("face_desc")),
            # Face Refine: denoise gốc (giảm dần theo cỡ mặt) · khung vẽ lại · chọn mặt · tách cảnh · giữ khẩu hình theo tiếng
            "denoise": to_float(extra.get("denoise"), 0.4, 0.1, 0.8),
            "canvas": 512 if str(extra.get("canvas")) == "512" else 768,
            "select": extra.get("select") if extra.get("select") in FACE_SELECT else "largest_face",
            "cuts": bool(extra.get("cuts")),
            "lipsync": extra.get("lipsync") is not False,
            # TARA (Motion Transfer · Swap · Face Refine thử nghiệm): độ bám nhịp · bỏ bớt token ảnh tham chiếu (cần Sage Triton)
            "tara": to_float(extra.get("tara"), 2.0 if raw.get("model") == "h3swap" else 0.0, 0, 4)
            if raw.get("kind") == "vswap" else bool(extra.get("tara")),
            "token_drop": to_float(extra.get("token_drop"), 0, 0, 0.7),
            # Motion Transfer: cạnh dài · tách nền ảnh · Qwen3.5 viết prompt · chỉ chuyển động (giữ trang phục ảnh) · lượt sửa LMS
            "side": to_int(extra.get("side"), 1024, 512, 1280) // 32 * 32,
            "rmbg": extra.get("rmbg") is not False,
            "enhance": extra.get("enhance") is not False,
            "motion_only": bool(extra.get("motion_only")),
            "repair": bool(extra.get("repair")),
            "start": to_float(extra.get("start"), 0, 0, 3600),
            # Swap: diện tích khung (MP) · tách cảnh cắt · JEPA Guider · lề vùng thay · độ giữ vùng cũ
            "mp": to_float(extra.get("mp"), 0.25, 0.1, 1.0),
            "jepa": extra.get("jepa") is not False,
            "margin": to_int(extra.get("margin"), 1, 1, 6),
            "mass": to_float(extra.get("mass"), 0.15, 0, 1),
        },
        "subfolder": str(raw.get("subfolder") or "").strip(),
        "status": "queued", "runs_done": 0, "images": [], "seeds": [], "error": "",
        "elapsed": 0.0, "created": time.time(), "finished": None, "gen": 0,
    }

    if not task["name"]:
        base = task["prompt"] or (task["inputs"][0] if task["inputs"] else "")
        task["name"] = re.split(r"[,\n]", base)[0][:80] or "Task"

    if keep_status:
        for key in ("status", "runs_done", "images", "seeds", "error", "elapsed", "created", "finished", "gen", "texts"):
            if key in raw:
                task[key] = raw[key]
        if task["status"] not in ("queued", "running", "done", "error", "stopped"):
            task["status"] = "queued"

    return task


def reset_task(task):
    task.update(status="queued", runs_done=0, images=[], seeds=[], texts=[], error="", elapsed=0.0, finished=None,
                gen=int(task.get("gen", 0)) + 1)


def halt_queue():
    # Dừng hàng đợi Auto Task nhưng vẫn chạy nốt việc Studio đã xếp (ưu tiên) rồi mới nghỉ
    runner = STATE["runner"]
    runner["stop_after"] = False
    waiting = [i for i in runner["priority"] if (find_task(i) or {}).get("status") == "queued"]
    if waiting and runner["running"]:
        runner["oneshot"] = True
    else:
        runner["running"] = runner["oneshot"] = False
