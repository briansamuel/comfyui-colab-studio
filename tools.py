# Comfy Studio — lịch sử output, chép sang input, khung cuối video, wildcard, tải model, kho dữ liệu trang.
import hashlib
import itertools
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import folder_paths

from .core import CONFIG, DATA_DIR, LOCK, add_event, save, write_atomic
from .library import IMAGE_EXTS, VIDEO_EXTS, rescan

MEDIA_EXTS = IMAGE_EXTS + VIDEO_EXTS
SAFE_NAME = re.compile(r"[^\w\-. ()]+", re.UNICODE)


def safe_join(root, *parts):
    # Ghép đường dẫn mà không cho thoát khỏi thư mục gốc
    root = Path(root).resolve()
    path = root.joinpath(*[str(p) for p in parts if p]).resolve()
    if path != root and root not in path.parents:
        raise ValueError("đường dẫn không hợp lệ")
    return path


def media_kind(name):
    return "video" if name.lower().endswith(VIDEO_EXTS) else "image"


# ---------------------------------------------------------
# LỊCH SỬ (QUÉT THƯ MỤC OUTPUT)
# ---------------------------------------------------------

SCAN = {"at": 0.0, "root": "", "items": []}


def scan_output(force=False):
    root = folder_paths.get_output_directory()
    if not force and SCAN["root"] == root and time.time() - SCAN["at"] < 15:
        return SCAN["items"]
    items = []
    for folder, dirs, names in os.walk(root):
        dirs[:] = [d for d in dirs if not d.startswith(".") and d not in ("_trash", "__pycache__")]
        rel = os.path.relpath(folder, root).replace("\\", "/")
        rel = "" if rel == "." else rel
        for name in names:
            if name.lower().endswith(MEDIA_EXTS) and not name.startswith("."):
                try:
                    stat = os.stat(os.path.join(folder, name))
                except OSError:
                    continue
                items.append({"filename": name, "subfolder": rel, "type": "output", "mtime": stat.st_mtime,
                              "size": stat.st_size, "kind": media_kind(name)})
    items.sort(key=lambda item: item["mtime"], reverse=True)
    SCAN.update(at=time.time(), root=root, items=items)
    return items


def history(offset=0, limit=60, query="", kind="", folder=""):
    items = scan_output()
    query = query.strip().lower()
    folder = folder.strip().strip("/")
    selected = [
        item for item in items
        if (not kind or item["kind"] == kind)
        and (not folder or folder in item["subfolder"].split("/") or item["subfolder"].startswith(folder))
        and (not query or query in f"{item['subfolder']}/{item['filename']}".lower())
    ]
    parts = {}
    for item in items:
        for part in item["subfolder"].split("/"):
            if part and not re.fullmatch(r"\d{4}-\d{2}(-\d{2})?", part):
                parts[part] = parts.get(part, 0) + 1
    dates = sorted({p for item in items for p in item["subfolder"].split("/") if re.fullmatch(r"\d{4}-\d{2}-\d{2}", p)}, reverse=True)
    return {"total": len(selected), "items": selected[offset: offset + limit], "folders": parts, "dates": dates[:60]}


def media_file(root, subfolder, filename):
    if not filename or "/" in filename or "\\" in filename or not filename.lower().endswith(MEDIA_EXTS):
        raise ValueError("Chỉ nhận file ảnh / video")
    path = safe_join(root, subfolder, filename)
    if not path.is_file():
        raise ValueError(f"Không có file {filename}")
    return path


def delete_output(filename, subfolder):
    # Chuyển vào output/_trash thay vì xoá hẳn
    root = folder_paths.get_output_directory()
    source = media_file(root, subfolder, filename)
    trash = safe_join(root, "_trash", subfolder)
    trash.mkdir(parents=True, exist_ok=True)
    shutil.move(str(source), str(trash / filename))
    SCAN["at"] = 0


# ---------------------------------------------------------
# CHÉP FILE SANG INPUT · KHUNG CUỐI VIDEO
# ---------------------------------------------------------

def source_path(filename, subfolder, kind):
    getter = {"output": folder_paths.get_output_directory, "input": folder_paths.get_input_directory,
              "temp": folder_paths.get_temp_directory}.get(kind or "output", folder_paths.get_output_directory)
    return media_file(getter(), subfolder, filename)


def to_input(filename, subfolder="", kind="output"):
    # Ảnh/video ở output → thư mục input (LoadImage / LoadVideo chỉ đọc input); trùng tên cùng dung lượng thì dùng lại
    source = source_path(filename, subfolder, kind)
    if kind == "input" and not subfolder:
        return filename
    # Mã băm theo đường dẫn đầy đủ: hai file cùng tên ở hai ngày khác nhau không đè nhau
    tag = hashlib.sha1(f"{kind}/{subfolder}/{filename}".encode("utf-8")).hexdigest()[:8]
    name = SAFE_NAME.sub("_", f"{Path(filename).stem}_{tag}{Path(filename).suffix}")
    target = safe_join(folder_paths.get_input_directory(), name)
    if not (target.is_file() and target.stat().st_size == source.stat().st_size):
        shutil.copy2(source, target)
    return name


def last_frame(filename, subfolder="", kind="output"):
    # Khung cuối của video → ảnh PNG trong input (làm khung đầu cho cảnh tiếp theo)
    if not shutil.which("ffmpeg"):
        raise RuntimeError("Máy chưa có ffmpeg")
    source = source_path(filename, subfolder, kind)
    tag = hashlib.sha1(f"{kind}/{subfolder}/{filename}".encode("utf-8")).hexdigest()[:8]
    name = SAFE_NAME.sub("_", f"{Path(filename).stem}_{tag}_last.png")
    target = safe_join(folder_paths.get_input_directory(), name)
    result = subprocess.run(
        ["ffmpeg", "-y", "-loglevel", "error", "-sseof", "-0.25", "-i", str(source), "-update", "1", "-frames:v", "1", str(target)],
        capture_output=True, text=True, timeout=120,
    )
    if result.returncode != 0 or not target.is_file():
        raise RuntimeError("ffmpeg không lấy được khung cuối: " + (result.stderr or "")[-300:])
    return name


# ---------------------------------------------------------
# ẢNH THU NHỎ (xem qua tunnel chậm: không tải PNG gốc vài MB cho mỗi ô xem trước)
# ---------------------------------------------------------

THUMB_DIR = Path(tempfile.gettempdir()) / "comfy-studio-thumbs"  # SSD Colab, không ghi lên Drive
THUMB_SIZES = (320, 1280, 2048)
THUMB_SLOTS = threading.BoundedSemaphore(3)  # đọc Drive + nén song song vừa phải


def video_frame(source):
    # Khung ở 0,5 giây (video quá ngắn thì khung đầu) → PNG trong bộ nhớ
    if not shutil.which("ffmpeg"):
        raise RuntimeError("Máy chưa có ffmpeg")
    for seek in ("0.5", "0"):
        result = subprocess.run(
            ["ffmpeg", "-loglevel", "error", "-ss", seek, "-i", str(source), "-frames:v", "1", "-f", "image2pipe", "-vcodec", "png", "-"],
            capture_output=True, timeout=60,
        )
        if result.returncode == 0 and result.stdout:
            return result.stdout
    raise RuntimeError("ffmpeg không lấy được khung hình")


def thumbnail(filename, subfolder="", kind="output", width=320):
    # Trả (đường dẫn webp, khoá). Khoá đổi khi file gốc đổi (mtime / dung lượng) → cache trình duyệt không cũ
    import io
    from PIL import Image

    source = source_path(filename, subfolder, kind)
    width = min(THUMB_SIZES, key=lambda size: abs(size - int(width)))
    stat = source.stat()
    key = hashlib.sha1(f"{source}|{stat.st_mtime_ns}|{stat.st_size}|{width}".encode("utf-8")).hexdigest()
    target = THUMB_DIR / key[:2] / f"{key}.webp"
    if target.is_file():
        return target, key
    with THUMB_SLOTS:
        if target.is_file():
            return target, key
        target.parent.mkdir(parents=True, exist_ok=True)
        data = video_frame(source) if source.name.lower().endswith(VIDEO_EXTS) else None
        with Image.open(io.BytesIO(data) if data else source) as image:
            image.seek(0)  # gif: khung đầu
            image.draft("RGB", (width, width))  # jpeg: giải mã thẳng ở cỡ nhỏ
            image = image.convert("RGBA" if image.mode in ("RGBA", "LA", "P") else "RGB")
            image.thumbnail((width, width), Image.LANCZOS)
            temp = target.with_name(f"{key}.{os.getpid()}.{threading.get_ident()}.tmp")
            image.save(temp, "WEBP", quality=80 if width <= 320 else 86, method=4)
        os.replace(temp, target)
    return target, key


def image_meta(filename, subfolder="", kind="output"):
    # Chunk chữ trong PNG (prompt, workflow, studio, parameters): Lịch sử không phải tải cả file gốc chỉ để đọc thông số
    from PIL import Image

    source = source_path(filename, subfolder, kind)
    with Image.open(source) as image:
        return {k: v for k, v in (image.info or {}).items() if isinstance(k, str) and isinstance(v, str)}


# ---------------------------------------------------------
# WILDCARD
# ---------------------------------------------------------

def wildcard_dirs():
    dirs = [Path(d) for d in CONFIG.get("wildcard_dirs") or [] if d]
    return dirs or [DATA_DIR / "wildcards"]


def wildcard_list():
    seen, out = set(), []
    for root in wildcard_dirs():
        if not root.is_dir():
            continue
        for path in sorted(root.rglob("*.txt")):
            key = path.relative_to(root).with_suffix("").as_posix()
            if key in seen:
                continue
            seen.add(key)
            try:
                lines = path.read_text(encoding="utf-8", errors="ignore").splitlines()
            except OSError:
                continue
            options = [line for line in lines if line.strip() and not line.lstrip().startswith("#")]
            out.append({"name": key, "count": len(options), "dir": str(root), "mtime": path.stat().st_mtime,
                        "sample": options[:3]})
    return {"dirs": [str(d) for d in wildcard_dirs()], "items": out}


def wildcard_path(name, create=False):
    name = str(name or "").strip().strip("_").replace("\\", "/")
    name = re.sub(r"\.txt$", "", name, flags=re.IGNORECASE)
    if not name or ".." in name.split("/") or not re.fullmatch(r"[\w\-./ ]+", name, flags=re.UNICODE):
        raise ValueError("Tên wildcard chỉ gồm chữ, số, _, -, / (thư mục con)")
    for root in wildcard_dirs():
        path = safe_join(root, name + ".txt")
        if path.is_file():
            return path
    if not create:
        raise FileNotFoundError(name)
    root = next((d for d in wildcard_dirs() if d.is_dir()), wildcard_dirs()[0])
    path = safe_join(root, name + ".txt")
    path.parent.mkdir(parents=True, exist_ok=True)
    return path


def wildcard_read(name):
    path = wildcard_path(name)
    return {"name": name, "text": path.read_text(encoding="utf-8", errors="ignore"), "path": str(path)}


def wildcard_write(name, text):
    path = wildcard_path(name, create=True)
    path.write_text(str(text or "").replace("\r\n", "\n"), encoding="utf-8")
    return {"name": name, "path": str(path)}


def wildcard_delete(name):
    wildcard_path(name).unlink()


# ---------------------------------------------------------
# TẢI MODEL (HUGGING FACE · CIVITAI · LINK TRỰC TIẾP)
# ---------------------------------------------------------

DOWNLOADS = []
DOWNLOAD_IDS = itertools.count(1)
DOWNLOAD_LOCK = threading.Lock()
TOKEN_HOSTS = {"civitai": ("civitai.com", "civitai.red"), "hf": ("huggingface.co", "hf.co")}
MODEL_SUFFIXES = (".safetensors", ".ckpt", ".pt", ".pth", ".gguf", ".sft", ".bin")


def download_targets():
    targets = CONFIG.get("download_targets") or []
    out = []
    for item in targets:
        path = Path(item.get("path") or "")
        if str(path) in ("", "."):
            continue
        out.append({"key": item.get("key") or str(path), "label": item.get("label") or str(path), "path": str(path),
                    "kind": item.get("kind") or "loras", "exists": path.is_dir()})
    return out


def resolve_url(url):
    url = url.strip()
    hf = re.match(r"https?://huggingface\.co/([^/]+/[^/]+)/(?:resolve|blob)/([^/]+)/(.+?)(?:\?.*)?$", url)
    if hf:
        repo, revision, remote = hf.groups()
        return f"https://huggingface.co/{repo}/resolve/{revision}/{remote}", "hf"
    page = re.match(r"https?://civitai\.(?:com|red)/models/(\d+)", url)
    if page:
        version = urllib.parse.parse_qs(urllib.parse.urlparse(url).query).get("modelVersionId")
        if not version:
            with urllib.request.urlopen(f"https://civitai.com/api/v1/models/{page.group(1)}", timeout=30) as response:
                version = [str(json.load(response)["modelVersions"][0]["id"])]
        return f"https://civitai.com/api/download/models/{version[0]}", "civitai"
    if host_is(url, TOKEN_HOSTS["civitai"]):
        return url, "civitai"
    return url, "http"


def host_is(url, hosts):
    # So host chính xác (hoặc tên miền con) qua https: "evil.tld/?x=civitai.com" không được tính là Civitai
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    return parsed.scheme == "https" and any(host == h or host.endswith("." + h) for h in hosts)


class TokenRedirect(urllib.request.HTTPRedirectHandler):
    # urllib chép cả header Authorization sang trang được chuyển hướng: bỏ token khi sang host khác
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        new = super().redirect_request(req, fp, code, msg, headers, newurl)
        if new is not None and urllib.parse.urlparse(newurl).hostname != urllib.parse.urlparse(req.full_url).hostname:
            new.headers.pop("Authorization", None)
            new.unredirected_hdrs.pop("Authorization", None)
        return new


OPENER = urllib.request.build_opener(TokenRedirect)


def filename_from(response, url):
    disposition = response.headers.get("Content-Disposition") or ""
    match = re.search(r"filename\*=UTF-8''([^;]+)", disposition) or re.search(r'filename="?([^";]+)"?', disposition)
    name = urllib.parse.unquote(match.group(1)) if match else urllib.parse.unquote(Path(urllib.parse.urlparse(response.url or url).path).name)
    return Path(name.strip().strip('"')).name


def download_worker(job):
    try:
        url, source = resolve_url(job["url"])
        headers = {"User-Agent": "Mozilla/5.0"}
        # Token chỉ lấy từ biến môi trường (Colab Secrets, Cell 3 truyền vào ComfyUI), chỉ gửi đúng nơi
        token = {"civitai": os.environ.get("CIVITAI_TOKEN"), "hf": os.environ.get("HF_TOKEN")}.get(source)
        if token and host_is(url, TOKEN_HOSTS[source]):
            headers["Authorization"] = f"Bearer {token}"
        request = urllib.request.Request(url, headers=headers)
        with OPENER.open(request, timeout=60) as response:
            name = job.get("name") or filename_from(response, url)
            if not name.lower().endswith(MODEL_SUFFIXES):
                raise RuntimeError(f"'{name}' không giống file model, kiểm tra lại link")
            total = int(response.headers.get("Content-Length") or 0)
            target_dir = Path(job["dir"])
            target_dir.mkdir(parents=True, exist_ok=True)
            target = target_dir / SAFE_NAME.sub("_", name)
            job.update(name=target.name, total=total, path=str(target))
            if target.is_file() and total and target.stat().st_size == total:
                job.update(status="done", done=total, note="đã có sẵn")
                return
            partial = target.with_name(target.name + ".partial")
            done = 0
            try:
                with partial.open("wb") as handle:
                    while True:
                        if job.get("cancel"):
                            raise RuntimeError("Đã huỷ")
                        chunk = response.read(8 * 1024 * 1024)
                        if not chunk:
                            break
                        handle.write(chunk)
                        done += len(chunk)
                        job["done"] = done
                if total and done != total:
                    raise RuntimeError("tải không đủ dung lượng, thử lại")
                os.replace(partial, target)
            except BaseException:
                # Huỷ / lỗi: không để file .partial chiếm ổ Colab
                partial.unlink(missing_ok=True)
                raise
        job.update(status="done", note="tải mới")
        rescan()
        with LOCK:
            add_event("info", "Tải xong model", f"{job['name']} → {job['dir']}")
            save()
    except urllib.error.HTTPError as error:
        hint = " · link cần đăng nhập: thêm Colab Secret CIVITAI_TOKEN / HF_TOKEN rồi chạy lại Cell 3" if error.code in (401, 403) else ""
        job.update(status="error", error=f"HTTP {error.code}{hint}")
    except Exception as error:
        job.update(status="error", error=str(error)[:300])
    finally:
        job["finished"] = time.time()


def download_start(url, target_key):
    target = next((t for t in download_targets() if t["key"] == target_key), None)
    if not target:
        raise ValueError("Chưa chọn thư mục lưu")
    if not re.match(r"https?://", url.strip()):
        raise ValueError("Link phải bắt đầu bằng http(s)://")
    with DOWNLOAD_LOCK:
        job_id = next(DOWNLOAD_IDS)
    job = {"id": job_id, "url": url.strip(), "dir": target["path"], "label": target["label"],
           "status": "running", "done": 0, "total": 0, "name": "", "error": "", "started": time.time(),
           "mapped": target["exists"]}
    DOWNLOADS.append(job)
    threading.Thread(target=download_worker, args=(job,), daemon=True).start()
    return job


def download_list():
    return [{k: v for k, v in job.items() if k != "cancel"} for job in reversed(DOWNLOADS[-50:])]


# ---------------------------------------------------------
# KHO DỮ LIỆU CỦA TRANG (STORYBOARD, TUỲ CHỌN STUDIO) — JSON TRÊN DRIVE
# ---------------------------------------------------------

def kv_path(namespace):
    if not re.fullmatch(r"[a-z0-9_-]{1,40}", namespace or ""):
        raise ValueError("namespace không hợp lệ")
    return DATA_DIR / "kv" / f"{namespace}.json"


KV_LOCKS = {}


def kv_lock(namespace):
    with DOWNLOAD_LOCK:
        return KV_LOCKS.setdefault(namespace, threading.Lock())


def kv_read(namespace):
    # Chưa có file → kho trống. Đọc lỗi (Drive chập chờn, file hỏng) → OSError để API báo lỗi,
    # không trả dữ liệu rỗng (trang sẽ lưu đè mất dữ liệu thật)
    path = kv_path(namespace)
    try:
        text = path.read_text(encoding="utf-8")
    except FileNotFoundError:
        return {"data": {}, "rev": 0}
    try:
        record = json.loads(text)
    except ValueError as error:
        raise OSError(f"file {path.name} hỏng: {error}")
    if not isinstance(record, dict) or not isinstance(record.get("data"), dict):
        raise OSError(f"file {path.name} sai định dạng")
    return record


class KVConflict(Exception):
    def __init__(self, rev):
        super().__init__(f"dữ liệu đã được lưu từ nơi khác (rev {rev})")
        self.rev = rev


def kv_write(namespace, data, base_rev=None):
    # base_rev: rev trang đã đọc. Khác rev hiện tại = có tab / máy khác vừa lưu → không ghi đè, báo xung đột
    if not isinstance(data, dict):
        raise ValueError("data phải là object")
    path = kv_path(namespace)
    with kv_lock(namespace):
        current = kv_read(namespace)
        if base_rev is not None and int(base_rev) != int(current.get("rev", 0)):
            raise KVConflict(int(current.get("rev", 0)))
        record = {"data": data, "rev": int(current.get("rev", 0)) + 1, "at": time.time()}
        if path.is_file():
            # Giữ bản trước để khôi phục nếu lần ghi này có vấn đề
            shutil.copy2(path, path.with_name(path.name + ".bak"))
        write_atomic(path, json.dumps(record, ensure_ascii=False), strict=True)
    return record["rev"]


# ---------------------------------------------------------
# HỆ THỐNG
# ---------------------------------------------------------

def system_info():
    info = {"gpu": "", "vram_total": 0, "vram_free": 0, "ram_total": 0, "ram_free": 0, "disks": [], "comfy": ""}
    try:
        import comfy.model_management as mm
        device = mm.get_torch_device()
        info.update(gpu=mm.get_torch_device_name(device), vram_total=mm.get_total_memory(device), vram_free=mm.get_free_memory(device))
    except Exception:
        pass
    try:
        import psutil
        memory = psutil.virtual_memory()
        info.update(ram_total=memory.total, ram_free=memory.available)
    except Exception:
        pass
    try:
        import comfyui_version
        info["comfy"] = comfyui_version.__version__
    except Exception:
        pass
    for label, path in (("SSD Colab", "/content"), ("Thư mục output", folder_paths.get_output_directory())):
        try:
            usage = shutil.disk_usage(path)
            info["disks"].append({"label": label, "path": path, "total": usage.total, "free": usage.free})
        except OSError:
            pass
    info["paths"] = {
        "output": folder_paths.get_output_directory(), "input": folder_paths.get_input_directory(),
        "output_subfolder": CONFIG.get("output_subfolder", ""), "wildcards": [str(d) for d in wildcard_dirs()],
        "tasks_file": str(CONFIG.get("tasks_file") or ""), "data": str(DATA_DIR),
        "model_dirs": CONFIG.get("model_dirs") or {},
    }
    info["tokens"] = {"hf": bool(os.environ.get("HF_TOKEN")), "civitai": bool(os.environ.get("CIVITAI_TOKEN"))}
    info["ffmpeg"] = bool(shutil.which("ffmpeg"))
    return info
