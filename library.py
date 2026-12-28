# Comfy Studio — model / LoRA / upscaler ComfyUI đang thấy, nhận biết họ model theo thư mục và header.
import json
import os
import re
import struct

import folder_paths

from .core import CONFIG, H3_FOLDERS, KREA_FOLDERS, QWEN_FOLDERS, ZIMAGE_FOLDERS

RESOLUTIONS = ["1024x1024", "1152x896", "896x1152", "1344x768", "768x1344", "1024x1536", "1536x1024", "1280x720", "720x1280", "1328x1328"]

# Tên file chính thức của từng model (tải ở Cell 2)
OFFICIAL = {
    "krea2": "krea2_turbo_int8_convrot.safetensors",
    "krea2_raw": "krea2_raw_int8_convrot.safetensors",
    "zimg": "z_image_turbo_int8_convrot.safetensors",
    "qwen21": "qwen_image_2.1_int8_convrot.safetensors",
    "qwen2511": "qwen_image_edit_2511_int8_convrot.safetensors",
    # FastH3 Omni (FastVideo): R2V 8 bước + sparse attention VSA + SelfLift; chưa tải thì dùng ref2va bản cũ
    "h3r2v": "fasth3_omniref_8step_pruned_int8_convrot.safetensors",
    "h3fl2v": "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
    "seedvr2": "seedvr2_3b_int8_convrot.safetensors",
}
OFFICIAL_FALLBACK = {"h3r2v": ["fasth3_omniref_8step_pruned_bf16.safetensors", "minimax_h3_ref2va_pruned_int8_convrot.safetensors"]}
H3_LATENT_UPSCALERS = ["minimax_h3_latent_upscaler_3d_conv_v1_fp16.safetensors", "minimax_h3_latent_upscaler_3d_conv_v1_bf16.safetensors"]
# Cell 1 bật nhóm nào để có model này
HINT = {
    "krea2": "KREA2", "krea2c": "KREA2", "krea2e": "KREA2_EDIT", "zimg": "Z_IMAGE_TURBO", "qwen21": "QWEN_IMAGE_21",
    "qwen21e": "QWEN_IMAGE_21", "qwen2511": "QWEN_EDIT_2511", "qwenimg": "QWEN_EDIT_2511 + QWEN_MODEL_DIR",
    "h3r2v": "H3_FAST_OMNI", "h3fl2v": "H3_FL2V", "seedvr2": "SEEDVR2", "esrgan": "UPSCALERS / UPSCALER_PACK",
    "h3face": "H3_FACE_REFINE", "h3mt": "H3_MOTION_TRANSFER", "h3swap": "H3_SWAP",
}


def files(kind):
    try:
        return list(folder_paths.get_filename_list(kind))
    except Exception:
        return []


def is_fasth3(name):
    # Checkpoint FastH3 (distill 8 bước, trọng số học cho VSA): dùng sparse attention + SelfLift
    return bool(name) and "fasth3" in name.lower().replace("_", "").replace("-", "")


# Checkpoint H3 cộng đồng đã gộp sẵn turbo: sampler + sparse attention theo khuyến nghị tác giả, không ghép Turbo LoRA.
# sparse = (method, keep %, start_percent). fl2v: nằm ở chế độ khung đầu/cuối · both: dùng được cả R2V lẫn khung đầu/cuối.
H3_PROFILES = (
    ("eros", {"label": "Eros Max · LCM + VSA 10%", "sampler": "lcm", "scheduler": "simple", "sparse": ("vsa", 10.0, 0.2),
              "baked": True, "fl2v": True}),
    ("feihou", {"label": "FeiHou Remix · res_multistep + spark 20%", "sampler": "res_multistep", "scheduler": "simple",
                "sparse": ("spark-attn", 20.0, 0.0), "baked": True, "both": True}),
)
# Qwen3.5 9B (TextGenerateV2): viết prompt Motion Transfer, tả mặt cho R2V
ENHANCERS = ["qwen3.5_9b_w4a8_gptq.safetensors", "qwen3.5_9b_int8_convrot.safetensors"]
# Model H3 thường (FL2VA / Ref2VA chính thức): INT8 attention + spark 20% (benchmark V8: FL2V 15 s nhanh ~2,9×, hình như dense)
H3_SPARSE_DEFAULT = ("spark-attn", 20.0, 0.0)


def h3_profile(name):
    lower = (name or "").lower()
    for key, profile in H3_PROFILES:
        if key in lower:
            # Bản Ref2va của cùng dòng (vd. Eros ...ref2va...) thuộc chế độ ảnh tham chiếu
            return dict(profile, fl2v=profile.get("fl2v", False) and "ref2v" not in lower)
    return {}


def node_available(class_type):
    # Studio chạy ngay trong tiến trình ComfyUI: hỏi thẳng danh sách node đã nạp
    try:
        import nodes

        return class_type in nodes.NODE_CLASS_MAPPINGS
    except Exception:
        return False


def node_options(class_type, name):
    # Lựa chọn của một input combo (vd. model dò mặt của Face Refine) theo node đã nạp
    try:
        import nodes

        spec = nodes.NODE_CLASS_MAPPINGS[class_type].INPUT_TYPES()
        for section in ("required", "optional"):
            if name in spec.get(section, {}):
                return [str(item) for item in spec[section][name][0]]
    except Exception:
        pass
    return []


def face_detectors():
    # Model YOLO của Face Refine đang có thật (ultralytics/bbox, segm): (dò mặt, dò người)
    present = set(files("ultralytics")) | set(files("ultralytics_bbox")) | set(files("ultralytics_segm"))
    found = [name for name in node_options("H3FaceTrackCrop", "detector") if name in present]
    person = [name for name in found if "person" in name.lower()]
    return [name for name in found if name not in person], person


def face_refine_status():
    return {"nodes": node_available("H3FaceTrackCrop") and node_available("H3FaceStitch"),
            "lipsync": node_available("MiniMaxH3NativeAudioLock"), "detectors": face_detectors()[0],
            "model": official_file("h3fl2v")}


def official_file(key, unets=None):
    unets = files("diffusion_models") if unets is None else unets
    for name in [OFFICIAL.get(key, "")] + OFFICIAL_FALLBACK.get(key, []):
        found = name and resolve(name, unets)
        if found:
            return found
    return ""


def h3_latent_upscalers():
    names = files("latent_upscale_models")
    preferred = [found for found in (resolve(name, names) for name in H3_LATENT_UPSCALERS) if found]
    return list(dict.fromkeys(preferred + [name for name in names if "h3" in name.lower()]))


def gguf_files():
    return files("unet_gguf") or [name for name in files("diffusion_models") if name.lower().endswith(".gguf")]


def text_encoders():
    return files("text_encoders") or files("clip")


MODEL_EXT = re.compile(r"\.(safetensors|ckpt|pt|pth|gguf|sft|bin)$", re.IGNORECASE)


def stem_of(name):
    # Chỉ bỏ đuôi file model: "…Lightning-8steps-V1.0-bf16" không có đuôi, dấu chấm là một phần của tên
    return MODEL_EXT.sub("", name).lower()


def resolve(name, options, prefer=()):
    # Gõ thiếu thư mục / đuôi file cũng được; trùng tên thì ưu tiên thư mục cùng họ model
    name = str(name or "").strip().replace("\\", "/")

    if not name:
        return None
    if name in options:
        return name

    stem = stem_of(name)
    base = os.path.basename(stem)
    matches = [
        option for option in options
        if stem_of(option) == stem or os.path.basename(stem_of(option)) == base
    ]
    preferred = [option for option in matches if "/" in option and option.split("/")[0] in prefer]
    return (preferred or matches or [None])[0]


def first_of(names, options, prefer=()):
    return next((found for found in (resolve(name, options, prefer) for name in names) if found), None)


def folder_of(name):
    return name.replace("\\", "/").split("/")[0] if "/" in name else ""


def lora_family(name):
    low = name.lower().replace("\\", "/")
    folder = folder_of(low)

    if folder in {f.lower() for f in KREA_FOLDERS} or "krea" in low:
        return "krea"
    if folder in {f.lower() for f in ZIMAGE_FOLDERS} or re.search(r"z[-_ ]?image|\bzit\b|zit_", low):
        return "zimg"
    if folder in {f.lower() for f in H3_FOLDERS} or "minimax" in low or low.startswith("h3_") or "mmh3" in low or "_h3" in low:
        return "h3"
    if folder in {f.lower() for f in QWEN_FOLDERS} or "qwen" in low:
        return "qwen"
    return "any"


HEADER_CACHE = {}


def safetensors_keys(path):
    try:
        stamp = os.stat(path).st_mtime_ns
    except OSError:
        return []

    cached = HEADER_CACHE.get(path)
    if cached and cached[0] == stamp:
        return cached[1]

    keys = []
    try:
        with open(path, "rb") as handle:
            size = struct.unpack("<Q", handle.read(8))[0]
            if size < 100 * 1024 * 1024:
                keys = [key for key in json.loads(handle.read(size)) if key != "__metadata__"]
    except Exception:
        keys = []

    HEADER_CACHE[path] = (stamp, keys)
    return keys


def model_family(name, kind):
    # "lora" / "krea2" / "qwen" / "zimage" / "flux" / "" theo khoá trong header safetensors (giống Cell 4)
    if not name.lower().endswith(".safetensors"):
        return ""

    keys = safetensors_keys(folder_paths.get_full_path(kind, name) or "")
    joined = "\n".join(keys[:4000])

    if any(marker in joined for marker in ("lora_a", "lora_b", "lora_down", "lora_up")):
        return "lora"
    if "txtfusion." in joined:
        return "krea2"
    if "img_mod" in joined or "txt_in." in joined:
        return "qwen"
    if "cap_embedder." in joined:
        return "zimage"
    if "double_blocks." in joined:
        return "flux"
    return ""


def loader_of(name):
    if name.lower().endswith(".gguf"):
        return "gguf"
    return "ckpt" if name in files("checkpoints") and name not in files("diffusion_models") else "unet"


def folder_checkpoints(folders, family):
    # File trong thư mục model riêng (SD-Data/Model/<folder>) đúng họ model, bỏ LoRA để nhầm
    found = []
    for kind in ("diffusion_models", "checkpoints"):
        for name in files(kind):
            if folder_of(name) in folders and model_family(name, kind) in ("", family):
                found.append(name)
    for name in gguf_files():
        if folder_of(name) in folders:
            found.append(name)
    return sorted(dict.fromkeys(found), key=str.lower)


def qwen_kind(name):
    # Đoán bản Qwen từ tên file: Edit 2509/2511, Image 2.1 hoặc Qwen-Image gốc (giống Cell 5)
    lower = os.path.basename(name).lower()
    if re.search(r"2[._-]?1(?!\d)", lower):
        return "2.1"
    if "edit" in lower:
        return "edit"
    return "image"


def krea_checkpoints():
    found = [{"name": name, "loader": loader_of(name), "official": False} for name in folder_checkpoints(KREA_FOLDERS, "krea2")]
    for key in ("krea2", "krea2_raw"):
        official = resolve(OFFICIAL[key], files("diffusion_models"))
        if official:
            found.append({"name": official, "loader": "unet", "official": True})
    return found


def qwen_checkpoints():
    return [{"name": name, "loader": loader_of(name), "qwen": qwen_kind(name)} for name in folder_checkpoints(QWEN_FOLDERS, "qwen")]


def h3_checkpoints():
    # Checkpoint H3 riêng (MinimaxH3/<file>) + bản chính thức R2V / FL2V
    found = []
    for name in folder_checkpoints(H3_FOLDERS, ""):
        profile = h3_profile(name)
        found.append({"name": name, "loader": loader_of(name), "fast": is_fasth3(name),
                      "fl2v": "fl2v" in name.lower() or "flf" in name.lower() or profile.get("fl2v", False),
                      "both": profile.get("both", False), "baked": profile.get("baked", False), "profile": profile.get("label", "")})
    unets = files("diffusion_models")
    for key in ("h3r2v", "h3fl2v"):
        default = official_file(key, unets)
        for name in [OFFICIAL[key]] + OFFICIAL_FALLBACK.get(key, []):
            official = resolve(name, unets)
            if official and all(item["name"] != official for item in found):
                # Bản chính thức đầu tiên tìm thấy là mặc định; các bản còn lại chọn được trong danh sách
                found.append({"name": official, "loader": "unet", "fl2v": key == "h3fl2v", "official": official == default,
                              "fast": is_fasth3(official)})
    return found


def input_files(exts):
    root = folder_paths.get_input_directory()
    out = []
    try:
        for entry in os.scandir(root):
            if entry.is_file() and entry.name.lower().endswith(exts):
                out.append((entry.stat().st_mtime, entry.name))
    except OSError:
        pass
    return [name for _, name in sorted(out, reverse=True)]


IMAGE_EXTS = (".png", ".jpg", ".jpeg", ".webp", ".bmp")
VIDEO_EXTS = (".mp4", ".webm", ".mov", ".mkv", ".gif")


def prompt_node():
    try:
        import nodes
        return "ColabPromptProcessor" in nodes.NODE_CLASS_MAPPINGS
    except Exception:
        return False


def tara_status():
    # Motion Transfer v2.0 + Universal Swap: node TARA-H3 / VHS / RMBG, model ref2va, LoRA, Qwen3.5 viết prompt, taeh3 cho JEPA Guider
    loras = files("loras")
    have = lambda name, names: bool(resolve(name, names))
    return {
        "nodes": node_available("TARAH3TemporalAlignment") and node_available("TARAH3FitVideo") and node_available("VHS_LoadVideoFFmpeg"),
        "swap_nodes": node_available("LFH3SwapRoles") and node_available("LFH3VJepa2WhereMap") and node_available("LFH3LocalMassControl"),
        "jepa": node_available("TARAH3JEPAGuider") and have("taeh3.safetensors", files("vae_approx")),
        "rmbg": node_available("BiRefNetRMBG"),
        "enhancer": first_of(ENHANCERS, text_encoders()) or "",
        "token_drop": sage_triton(),
        "ref2va": have("minimax_h3_ref2va_pruned_int8_convrot.safetensors", files("diffusion_models")),
        "pika": have("pika_h3_flex_ref2va_v1_bf16", loras),
        "mt_lora": have("minimax_h3_motion_transfer_v2.0_ref2va_fro99", loras),
        "repair": have("minimax_h3_lms_v1.0_repair_fro99", loras),
    }


def sage_triton():
    # TARA token drop cần sageattention.triton (Cell 2 V8 chép từ SageAttention 2)
    try:
        import importlib.util

        return importlib.util.find_spec("sageattention.triton") is not None
    except Exception:
        return False


def options_payload():
    unets = files("diffusion_models")
    upscalers = files("upscale_models")
    models = {}
    for key in OFFICIAL:
        found = official_file(key, unets)
        models[key] = {"file": found, "hint": HINT.get(key, ""), "fast": is_fasth3(found)}

    return {
        "models": models,
        "hints": HINT,
        "krea_checkpoints": krea_checkpoints(),
        "qwen_checkpoints": qwen_checkpoints(),
        "h3_checkpoints": h3_checkpoints(),
        "loras": [{"name": name, "family": lora_family(name)} for name in files("loras")],
        "upscalers": upscalers,
        "default_upscaler": resolve(CONFIG.get("default_upscaler") or "4x-UltraSharp", upscalers)
        or resolve("RealESRGAN_x4plus", upscalers) or (upscalers[0] if upscalers else ""),
        "resolutions": RESOLUTIONS,
        "prompt_node": prompt_node(),
        "folders": {"krea": list(KREA_FOLDERS), "qwen": list(QWEN_FOLDERS), "h3": list(H3_FOLDERS)},
        "output_subfolder": CONFIG.get("output_subfolder", ""),
        "tasks_file": str(CONFIG.get("tasks_file") or ""),
        "input_images": input_files(IMAGE_EXTS)[:300],
        "input_videos": input_files(VIDEO_EXTS)[:200],
        # FastH3: node SelfLift (comfyui-SelfLift) + latent upscaler H3 + BlockSparseAttention (ComfyUI gốc)
        "h3_fast": {"selflift": node_available("SelfLiftH3Sampler"), "sparse": node_available("BlockSparseAttention"),
                    "upscalers": h3_latent_upscalers(),
                    # Qwen3.5 9B đọc ảnh tham chiếu → tả nét mặt chèn đầu prompt R2V
                    "face_desc": node_available("TextGenerateV2") and bool(first_of(ENHANCERS, text_encoders()))},
        # Face Refine: node ComfyUI-H3-FaceRefine + khoá tiếng + model dò mặt + model H3 FL2VA
        "face_refine": face_refine_status(),
        "tara": tara_status(),
    }


KIND_FOLDERS = ("diffusion_models", "checkpoints", "loras", "upscale_models", "latent_upscale_models", "text_encoders", "vae")


def models_detail():
    # Bảng Model & LoRA: tên trong ComfyUI, đường dẫn thật (SSD hay Drive), dung lượng, họ model
    ssd = str(CONFIG.get("ssd_models") or "/content/colab_runtime/models")
    rows = []
    for kind in KIND_FOLDERS + ("unet_gguf",):
        names = gguf_files() if kind == "unet_gguf" else files(kind)
        for name in names:
            if kind == "unet_gguf" and not name.lower().endswith(".gguf"):
                continue
            path = folder_paths.get_full_path(kind, name) or ""
            try:
                size = os.path.getsize(path)
            except OSError:
                size = 0
            family = lora_family(name) if kind == "loras" else (model_family(name, kind) or lora_family(name))
            rows.append({
                "kind": "diffusion_models" if kind == "unet_gguf" else kind, "name": name, "size": size,
                "path": path, "ssd": path.startswith(ssd), "family": family, "folder": folder_of(name),
            })
    seen, unique = set(), []
    for row in rows:
        key = (row["kind"], row["name"])
        if key not in seen:
            seen.add(key)
            unique.append(row)
    return unique


def rescan():
    # Xoá cache danh sách file của ComfyUI để thấy file vừa tải / chép
    try:
        folder_paths.filename_list_cache.clear()
    except Exception:
        pass
    HEADER_CACHE.clear()
