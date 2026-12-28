# Comfy Studio — dựng workflow (API format) cho một lượt chạy của task.
# Graph theo đúng các workflow của notebook V7 (Cell 5–8) và template chính thức ComfyUI (H3 FL2V / I2V / T2V).
import re

from .core import CONFIG, H3_FOLDERS, KREA_FOLDERS, QWEN_FOLDERS, ZIMAGE_FOLDERS
from .library import (
    HINT, OFFICIAL, face_detectors, files, first_of, gguf_files, h3_latent_upscalers, is_fasth3, krea_checkpoints,
    node_available, official_file, prompt_node, qwen_checkpoints, resolve, text_encoders,
)


class BuildError(Exception):
    # Lỗi của task (thiếu model/LoRA, ComfyUI từ chối workflow): chạy lại cũng không khỏi
    pass


class Graph:
    def __init__(self):
        self.nodes = {}
        self.saves = []

    def add(self, class_type, title=None, **inputs):
        node_id = str(len(self.nodes) + 1)
        self.nodes[node_id] = {"class_type": class_type, "inputs": inputs, "_meta": {"title": title or class_type}}
        if class_type in ("SaveImage", "SaveVideo"):
            self.saves.append(node_id)
        return node_id

    @staticmethod
    def out(node_id, slot=0):
        return [node_id, slot]


out = Graph.out

PREFER = {"krea": KREA_FOLDERS, "zimg": ZIMAGE_FOLDERS, "qwen": QWEN_FOLDERS, "h3": H3_FOLDERS}
WORKFLOW = {
    "krea2": "Krea2", "krea2c": "Krea2", "zimg": "ZImage", "qwen21": "Qwen21", "qwenimg": "QwenImage",
    "qwen2511": "QwenEdit", "qwen21e": "Qwen21", "krea2e": "Krea2Edit", "h3r2v": "H3", "h3fl2v": "H3",
    "esrgan": "Upscale", "seedvr2": "Upscale", "h3face": "FaceRefine",
}
LABEL = {
    "krea2": "Krea2 Turbo", "krea2c": "Krea2 Checkpoint", "zimg": "Z-Image Turbo", "qwen21": "Qwen Image 2.1",
    "qwenimg": "Qwen-Image", "qwen2511": "Qwen Image Edit 2511", "qwen21e": "Qwen Image 2.1 Edit", "krea2e": "Krea2 Edit",
    "h3r2v": "MiniMax H3 R2V (FastH3 Omni)", "h3fl2v": "MiniMax H3 khung đầu/cuối", "esrgan": "Upscale ảnh", "seedvr2": "SeedVR2",
    "h3face": "Sửa mặt H3 (Face Refine)",
}
QWEN21_TURBO_SIGMAS = "1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0"
QWEN_EDIT_MODES = {
    "lightning_4": ("Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16", 4, 1.0),
    "lightning_8": ("Qwen-Image-Edit-2511-Lightning-8steps-V1.0-bf16", 8, 1.0),
    "full_40": ("", 40, 4.0),
    "merged": ("", 8, 1.0),
}
TURBO_LORA = {
    "qwen21": "qwen_image_2.1_turbo_lora_avg_rank_178_bf16",
    "qwen21e": "qwen_image_2.1_turbo_lora_avg_rank_178_bf16",
    "h3r2v": "minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16",
    "h3fl2v": "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16",
    "h3face": "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16",
}


def missing(label, model):
    return BuildError(f"Thiếu {label}: bật {HINT.get(model, '')} ở Cell 1, chạy lại Cell 2–3")


def need(names, options, label, model, prefer=()):
    found = first_of(names if isinstance(names, (list, tuple)) else [names], options, prefer)
    if not found:
        raise missing(label, model)
    return found


def slugify(text):
    text = re.sub(r"[^\w\-]+", "_", str(text), flags=re.UNICODE).strip("_")
    return text[:40].strip("_")


def output_prefix(task):
    workflow = "AutoTask" if task["origin"] == "autotask" else WORKFLOW[task["model"]]
    slug = slugify(task["name"]) or f"task{task['id']}"
    template = (task.get("subfolder") or CONFIG.get("output_subfolder") or "").strip().strip("/")

    if not template:
        return f"{workflow}/{slug}"

    folder = (
        template.replace("{date}", "%year%-%month%-%day%")
        .replace("{month}", "%year%-%month%")
        .replace("{workflow}", workflow)
        .replace("{model}", WORKFLOW[task["model"]])
        .replace("{task}", slug)
    )
    # Không cho thoát ra ngoài thư mục output
    folder = "/".join(part for part in folder.replace("\\", "/").split("/") if part not in ("", ".", ".."))
    return f"{folder}/{slug}" if folder else slug


def load_model(graph, name, prefer, title, model_key):
    # .gguf → UnetLoaderGGUF · diffusion model (kể cả checkpoint gộp) → UNETLoader · chỉ có trong checkpoints → CheckpointLoaderSimple
    if name.lower().endswith(".gguf") or (resolve(name, gguf_files(), prefer) and not resolve(name, files("diffusion_models"), prefer)):
        found = resolve(name, gguf_files(), prefer)
        if not found:
            raise BuildError(f"Không có checkpoint {name} (file .gguf cần node ComfyUI-GGUF)")
        return out(graph.add("UnetLoaderGGUF", title=title, unet_name=found))

    found = resolve(name, files("diffusion_models"), prefer)
    if found:
        return out(graph.add("UNETLoader", title=title, unet_name=found, weight_dtype="default"))

    found = resolve(name, files("checkpoints"), prefer)
    if found:
        return out(graph.add("CheckpointLoaderSimple", title=title, ckpt_name=found), 0)

    if name in OFFICIAL.values():
        raise missing(LABEL.get(model_key, name), model_key)
    raise BuildError(f"Không có checkpoint “{name}” trên ComfyUI")


def lora_chain(graph, model, loras, prefer):
    names = files("loras")
    for index, (name, weight) in enumerate(loras, start=1):
        found = resolve(name, names, prefer)
        if not found:
            raise BuildError(f"Không có LoRA “{name}” trên ComfyUI")
        model = out(graph.add("LoraLoaderModelOnly", title=f"LoRA {index}", model=model, lora_name=found, strength_model=weight))
    return model


def with_turbo(task, loras):
    # Turbo LoRA chính thức đứng đầu chuỗi (Qwen 2.1, H3) khi bật Turbo
    turbo = TURBO_LORA.get(task["model"])
    if not turbo or not task["extra"]["turbo"]:
        return loras
    if any(turbo.lower() in name.lower() for name, _ in loras):
        return loras
    if not resolve(turbo, files("loras")):
        raise BuildError(f"Thiếu Turbo LoRA {turbo}: bật {HINT.get(task['model'], '')} ở Cell 1 hoặc tắt Turbo")
    return [[turbo, 1.0]] + loras


def prompt(graph, text, seed, model, prefer):
    # __wildcard__, {a|b}, <lora:tên:0.8> chọn theo seed của lượt này (node prompt của Cell 2)
    if not prompt_node():
        return model, text
    node = graph.add("ColabPromptProcessor", title="Prompt (wildcard + LoRA)", text=text, seed=seed,
                     model=model, lora_prefer=",".join(prefer))
    return out(node, 0), out(node, 1)


def sampler_of(task, default):
    if task.get("sampler"):
        sampler, _, scheduler = task["sampler"].partition("/")
        return sampler, scheduler or "simple"
    return default


def native_scale(model_name):
    match = re.search(r"(?:x(\d)|(\d)x)", model_name.lower())
    return int(next(group for group in match.groups() if group)) if match else 4


def upscale_image(graph, image, model_name, factor):
    upscalers = files("upscale_models")
    upscaler = resolve(model_name, upscalers) or resolve("RealESRGAN_x4plus", upscalers)
    if not upscaler:
        raise BuildError("Chưa có model upscale: bật UPSCALERS / UPSCALER_PACK ở Cell 1")
    loader = graph.add("UpscaleModelLoader", title="Model upscale", model_name=upscaler)
    upscaled = graph.add("ImageUpscaleWithModel", upscale_model=out(loader), image=image)
    return out(graph.add("ImageScaleBy", image=out(upscaled), upscale_method="lanczos",
                         scale_by=round(factor / native_scale(upscaler), 4)))


def hires(graph, task, image, refine):
    # HiRes fix: phóng bằng model upscale rồi vẽ lại nhẹ, VAE chia ô để không tràn VRAM
    settings = task["hires"]
    if not settings["on"]:
        return image
    image = upscale_image(graph, image, settings["model"], settings["factor"])
    if settings["denoise"] <= 0 or not refine:
        return image
    tiles = {"tile_size": settings["tile"], "overlap": 64, "temporal_size": 64, "temporal_overlap": 8}
    encoded = graph.add("VAEEncodeTiled", pixels=image, vae=refine["vae"], **tiles)
    refined = graph.add(
        "KSampler", title="HiRes", model=refine["model"], positive=refine["positive"], negative=refine["negative"],
        latent_image=out(encoded), seed=refine["seed"], steps=task["steps"], cfg=task["cfg"],
        sampler_name=refine["sampler"], scheduler=refine["scheduler"], denoise=settings["denoise"],
    )
    return out(graph.add("VAEDecodeTiled", samples=out(refined), vae=refine["vae"], **tiles))


def load_images(graph, names, title):
    if not names:
        raise BuildError("Chưa có ảnh đầu vào")
    return [out(graph.add("LoadImage", title=f"{title} {index}", image=name)) for index, name in enumerate(names, start=1)]


def batch(graph, latent, size):
    # Latent lấy từ ảnh gốc chỉ có 1 ảnh: nhân lên batch size, mỗi ảnh noise khác nhau
    if size <= 1:
        return latent
    return out(graph.add("RepeatLatentBatch", title=f"Batch size {size}", samples=latent, amount=size))


# ---------------------------------------------------------
# TẠO ẢNH
# ---------------------------------------------------------

def krea_or_zimage(graph, task, seed):
    model_key = task["model"]
    zimage = model_key == "zimg"
    prefer = PREFER["zimg" if zimage else "krea"]

    if model_key == "krea2c":
        checkpoint = task["ckpt"] or next((item["name"] for item in krea_checkpoints() if not item["official"]), "")
        if not checkpoint:
            raise BuildError("Chưa chọn checkpoint Krea2 và SD-Data/Model/Krea chưa có file nào")
        model = load_model(graph, checkpoint, prefer, "Checkpoint Krea2", model_key)
    else:
        model = load_model(graph, task["ckpt"] or OFFICIAL[model_key], prefer, LABEL[model_key], model_key)

    model = lora_chain(graph, model, task["loras"], prefer)
    model, text = prompt(graph, task["prompt"], seed, model, prefer)
    if zimage:
        model = out(graph.add("ModelSamplingAuraFlow", model=model, shift=3.0))

    if zimage:
        clip_name = need("qwen_3_4b_fp8_mixed.safetensors", text_encoders(), "text encoder Z-Image", model_key)
        vae_name = need("ae.safetensors", files("vae"), "VAE Z-Image", model_key)
        clip = graph.add("CLIPLoader", clip_name=clip_name, type="lumina2", device="default")
    else:
        clip_name = need("qwen3vl_4b_fp8_scaled.safetensors", text_encoders(), "text encoder Krea2", model_key)
        vae_name = need("qwen_image_vae.safetensors", files("vae"), "VAE Krea2", model_key)
        clip = graph.add("CLIPLoader", clip_name=clip_name, type="krea2", device="default")
    vae = graph.add("VAELoader", vae_name=vae_name)
    positive = graph.add("CLIPTextEncode", title="Prompt", clip=out(clip), text=text)
    if task["cfg"] > 1:
        negative = graph.add("CLIPTextEncode", title="Negative", clip=out(clip), text=task["negative"])
    else:
        negative = graph.add("ConditioningZeroOut", conditioning=out(positive))

    latent = graph.add("EmptySD3LatentImage" if zimage else "EmptyLatentImage",
                       width=task["width"], height=task["height"], batch_size=task["size"])
    sampler, scheduler = sampler_of(task, ("res_multistep", "simple") if zimage else ("euler", "simple"))
    sample = graph.add(
        "KSampler", model=model, positive=out(positive), negative=out(negative), latent_image=out(latent),
        seed=seed, steps=task["steps"], cfg=task["cfg"], sampler_name=sampler, scheduler=scheduler, denoise=1.0,
    )
    image = out(graph.add("VAEDecode", samples=out(sample), vae=out(vae)))
    image = hires(graph, task, image, {"model": model, "positive": out(positive), "negative": out(negative),
                                       "vae": out(vae), "seed": seed, "sampler": sampler, "scheduler": scheduler})
    graph.add("SaveImage", images=image, filename_prefix=output_prefix(task))


def qwen_image(graph, task, seed):
    # Qwen-Image bản gốc / 2512 từ SD-Data/Model/Qwen (Cell 5): shift 3.1, euler/simple
    prefer = PREFER["qwen"]
    checkpoint = task["ckpt"] or next((item["name"] for item in qwen_checkpoints() if item["qwen"] == "image"), "")
    if not checkpoint:
        raise BuildError("Chưa có checkpoint Qwen-Image trong SD-Data/Model/Qwen (QWEN_MODEL_DIR ở Cell 1)")
    model = load_model(graph, checkpoint, prefer, "Checkpoint Qwen-Image", "qwenimg")
    model = out(graph.add("ModelSamplingAuraFlow", model=model, shift=3.1))
    model = lora_chain(graph, model, task["loras"], prefer)
    model, text = prompt(graph, task["prompt"], seed, model, prefer)
    clip = graph.add("CLIPLoader", clip_name=need("qwen_2.5_vl_7b_fp8_scaled.safetensors", text_encoders(), "text encoder Qwen", "qwenimg"),
                     type="qwen_image", device="default")
    vae = graph.add("VAELoader", vae_name=need("qwen_image_vae.safetensors", files("vae"), "VAE Qwen", "qwenimg"))
    positive = graph.add("CLIPTextEncode", title="Prompt", clip=out(clip), text=text)
    negative = graph.add("CLIPTextEncode", title="Negative", clip=out(clip), text=task["negative"])
    latent = graph.add("EmptySD3LatentImage", width=task["width"], height=task["height"], batch_size=task["size"])
    sampler, scheduler = sampler_of(task, ("euler", "simple"))
    sample = graph.add(
        "KSampler", model=model, positive=out(positive), negative=out(negative), latent_image=out(latent),
        seed=seed, steps=task["steps"], cfg=task["cfg"], sampler_name=sampler, scheduler=scheduler, denoise=1.0,
    )
    image = out(graph.add("VAEDecode", samples=out(sample), vae=out(vae)))
    image = hires(graph, task, image, {"model": model, "positive": out(positive), "negative": out(negative),
                                       "vae": out(vae), "seed": seed, "sampler": sampler, "scheduler": scheduler})
    graph.add("SaveImage", images=image, filename_prefix=output_prefix(task))


def qwen21(graph, task, seed, edit):
    # Qwen Image 2.1: một model cho tạo ảnh và sửa ảnh (tối đa 10 ảnh); Turbo LoRA + lịch 8 bước
    prefer = PREFER["qwen"]
    key = "qwen21e" if edit else "qwen21"
    model = load_model(graph, task["ckpt"] or OFFICIAL["qwen21"], prefer, "Checkpoint Qwen Image 2.1", key)
    model = lora_chain(graph, model, with_turbo(task, task["loras"]), prefer)
    model, text = prompt(graph, task["prompt"], seed, model, prefer)
    cache = graph.add("QwenImage21Cache", model=model, device="auto", dtype="default")
    clip = graph.add("CLIPLoader", clip_name=need("qwen3vl_8b_int8_convrot.safetensors", text_encoders(), "text encoder Qwen 2.1", key),
                     type="qwen_image", device="default")
    vae = graph.add("VAELoader", vae_name=need("qwen_image_2.1_vae_bf16.safetensors", files("vae"), "VAE Qwen 2.1", key))
    inputs = {"clip": out(clip), "prompt": text, "negative_prompt": task["negative"], "resolution": task["extra"]["resolution"]}

    if edit:
        inputs["vae"] = out(vae)
        for index, image in enumerate(load_images(graph, task["inputs"][:10], "Ảnh"), start=1):
            inputs[f"images.image_{index}"] = image

    encode = graph.add("TextEncodeQwenImage21", title="Prompt", **inputs)
    if edit:
        latent = batch(graph, out(encode, 2), task["size"])
    else:
        latent = out(graph.add("EmptyLatentImage", width=task["width"], height=task["height"], batch_size=task["size"]))

    guider = graph.add("CFGGuider", model=out(cache), positive=out(encode, 0), negative=out(encode, 1), cfg=task["cfg"])
    if task["extra"]["turbo"]:
        sigmas = graph.add("ManualSigmas", title="Lịch Turbo 8 bước", sigmas=QWEN21_TURBO_SIGMAS)
    else:
        sigmas = graph.add("BasicScheduler", model=out(cache), scheduler="simple", steps=task["steps"], denoise=1.0)
    sample = graph.add(
        "SamplerCustomAdvanced", noise=out(graph.add("RandomNoise", noise_seed=seed)), guider=out(guider),
        sampler=out(graph.add("KSamplerSelect", sampler_name="euler")), sigmas=out(sigmas), latent_image=latent,
    )
    image = out(graph.add("VAEDecode", samples=out(sample), vae=out(vae)))
    if not edit:
        image = hires(graph, task, image, None)
    graph.add("SaveImage", images=image, filename_prefix=output_prefix(task))


# ---------------------------------------------------------
# SỬA ẢNH
# ---------------------------------------------------------

def qwen_edit_2511(graph, task, seed):
    prefer = PREFER["qwen"]
    model = load_model(graph, task["ckpt"] or OFFICIAL["qwen2511"], prefer, "Checkpoint Qwen Edit 2511", "qwen2511")
    model = out(graph.add("ModelSamplingAuraFlow", model=model, shift=3.1))
    model = out(graph.add("CFGNorm", model=model, strength=1.0))
    speed_lora = QWEN_EDIT_MODES.get(task["mode"] or "lightning_8", QWEN_EDIT_MODES["lightning_8"])[0]
    loras = ([[speed_lora, 1.0]] if speed_lora and not any(speed_lora.lower() in n.lower() for n, _ in task["loras"]) else []) + task["loras"]
    if speed_lora and not resolve(speed_lora, files("loras")):
        raise BuildError(f"Thiếu LoRA {speed_lora}: bật QWEN_EDIT_2511 ở Cell 1 hoặc chọn chế độ full_40")
    model = lora_chain(graph, model, loras, prefer)
    model, text = prompt(graph, task["prompt"], seed, model, prefer)
    clip = graph.add("CLIPLoader", clip_name=need("qwen_2.5_vl_7b_fp8_scaled.safetensors", text_encoders(), "text encoder Qwen", "qwen2511"),
                     type="qwen_image", device="default")
    vae = graph.add("VAELoader", vae_name=need("qwen_image_vae.safetensors", files("vae"), "VAE Qwen", "qwen2511"))
    scaled = [out(graph.add("FluxKontextImageScale", image=image)) for image in load_images(graph, task["inputs"][:3], "Ảnh")]
    images = {f"image{index}": image for index, image in enumerate(scaled, start=1)}
    positive = graph.add("TextEncodeQwenImageEditPlus", title="Prompt sửa ảnh", clip=out(clip), vae=out(vae), prompt=text, **images)
    negative = graph.add("TextEncodeQwenImageEditPlus", title="Negative", clip=out(clip), vae=out(vae), prompt=task["negative"], **images)
    ref_pos = graph.add("FluxKontextMultiReferenceLatentMethod", conditioning=out(positive), reference_latents_method="index_timestep_zero")
    ref_neg = graph.add("FluxKontextMultiReferenceLatentMethod", conditioning=out(negative), reference_latents_method="index_timestep_zero")
    latent = graph.add("VAEEncode", pixels=scaled[0], vae=out(vae))
    sampler, scheduler = sampler_of(task, ("euler", "simple"))
    sample = graph.add(
        "KSampler", model=model, positive=out(ref_pos), negative=out(ref_neg), latent_image=batch(graph, out(latent), task["size"]),
        seed=seed, steps=task["steps"], cfg=task["cfg"], sampler_name=sampler, scheduler=scheduler, denoise=1.0,
    )
    graph.add("SaveImage", images=out(graph.add("VAEDecode", samples=out(sample), vae=out(vae))), filename_prefix=output_prefix(task))


def krea2_edit(graph, task, seed):
    # krea2_general_edit_v2 + node comfyui-krea2edit (Cell 6): turbo 8 bước cfg 1 · raw 20 bước cfg 3
    prefer = PREFER["krea"]
    raw = task["mode"] == "raw"
    model = load_model(graph, OFFICIAL["krea2_raw" if raw else "krea2"], prefer, "Krea2 Raw" if raw else "Krea2 Turbo", "krea2e")
    edit_lora = "krea2_general_edit_v2_r128"
    loras = ([] if any(edit_lora in n for n, _ in task["loras"]) else [[edit_lora, 1.0]]) + task["loras"]
    if not resolve(edit_lora, files("loras"), prefer):
        raise missing("LoRA krea2_general_edit_v2", "krea2e")
    model = lora_chain(graph, model, loras, prefer)
    model, text = prompt(graph, task["prompt"], seed, model, prefer)
    clip = graph.add("CLIPLoader", clip_name=need("qwen3vl_4b_fp8_scaled.safetensors", text_encoders(), "text encoder Krea2", "krea2e"),
                     type="krea2", device="default")
    vae = graph.add("VAELoader", vae_name=need("qwen_image_vae.safetensors", files("vae"), "VAE Krea2", "krea2e"))
    image = load_images(graph, task["inputs"][:1], "Ảnh cần sửa")[0]
    latent = graph.add("EmptySD3LatentImage", width=task["width"], height=task["height"], batch_size=task["size"])
    source = graph.add("VAEEncode", pixels=image, vae=out(vae))
    patched = graph.add(
        "Krea2EditModelPatch", model=model, source_latent=out(source), vae=out(vae), source_image=image,
        target_latent=out(latent), ref_boost=task["extra"]["ref_boost"], fit_mode="fit",
    )
    positive = graph.add("Krea2EditGroundedEncode", title="Câu lệnh sửa", clip=out(clip), prompt=text, image=image, grounding_px=768)
    negative = graph.add("Krea2EditGroundedEncode", title="Negative (để trống)", clip=out(clip), prompt="", image=image, grounding_px=768)
    sampler, scheduler = sampler_of(task, ("euler", "simple"))
    sample = graph.add(
        "KSampler", model=out(patched), positive=out(positive), negative=out(negative), latent_image=out(latent),
        seed=seed, steps=task["steps"], cfg=task["cfg"], sampler_name=sampler, scheduler=scheduler, denoise=1.0,
    )
    graph.add("SaveImage", images=out(graph.add("VAEDecode", samples=out(sample), vae=out(vae))), filename_prefix=output_prefix(task))


# ---------------------------------------------------------
# VIDEO
# ---------------------------------------------------------

def h3_frames(seconds):
    # H3 cần số frame theo lưới 17k + 5 ở 24 fps (124 ≈ 5 giây)
    return 5 + 17 * max(1, round((seconds * 24 - 5) / 17))


def seedvr2(graph, task, frames):
    # Khung hình → resize × hệ số → SeedVR2 (1 bước) → chỉnh màu (Cell 7)
    extra = task["extra"]
    unet = graph.add("UNETLoader", title="SeedVR2",
                     unet_name=need([task["ckpt"] if task["kind"] == "vupscale" and task["ckpt"] else OFFICIAL["seedvr2"], OFFICIAL["seedvr2"]],
                                    files("diffusion_models"), "model SeedVR2", "seedvr2"),
                     weight_dtype="default")
    vae = graph.add("VAELoader", vae_name=need("seedvr2_ema_vae_fp16.safetensors", files("vae"), "VAE SeedVR2", "seedvr2"))
    resized = graph.add("ResizeImageMaskNode", input=frames, scale_method="lanczos",
                        **{"resize_type": "scale by multiplier", "resize_type.multiplier": extra["multiplier"]})
    prepared = graph.add("SeedVR2Preprocess", resized_images=out(resized))
    tiles = {"tile_size": 512, "overlap": 128, "temporal_size": 64, "temporal_overlap": 8}
    latent = out(graph.add("VAEEncodeTiled", pixels=out(prepared), vae=out(vae), **tiles))
    chunk = None
    if extra["split"]:
        chunk = graph.add("SeedVR2TemporalChunk", latent=latent, temporal_overlap=0, chunking_mode="auto")
        latent = out(chunk, 0)
    conditioning = graph.add("SeedVR2Conditioning", model=out(unet), vae_conditioning=latent)
    sample = out(graph.add(
        "KSampler", model=out(unet), positive=out(conditioning, 0), negative=out(conditioning, 1), latent_image=latent,
        seed=20261024, steps=1, cfg=1.0, sampler_name="euler", scheduler="simple", denoise=1.0,
    ))
    if chunk:
        sample = out(graph.add("SeedVR2TemporalMerge", latents=sample, temporal_overlap=out(chunk, 1)))
    decoded = graph.add("VAEDecodeTiled", samples=sample, vae=out(vae), **tiles)
    return out(graph.add("SeedVR2PostProcessing", images=out(decoded), original_resized_images=out(resized),
                         color_correction_method=extra["color"]))


def save_video(graph, task, frames, audio, fps, suffix=""):
    video = graph.add("CreateVideo", images=frames, audio=audio, fps=fps)
    graph.add("SaveVideo", video=out(video), filename_prefix=output_prefix(task) + suffix,
              **{"format": "auto", "format.codec": "auto"})


def h3_fast_model(graph, model):
    # Như workflow FastH3 Omni: attention INT8 (comfy kitchen) khi không sparse + Video Sparse Attention giữ 10% block
    model = out(graph.add("ModelAttentionBackend", model=model, attention="comfy kitchen attention"))
    return out(graph.add(
        "BlockSparseAttention", title="Sparse attention (VSA)", model=model,
        start_percent=0.2, end_percent=1.0, dense_blocks="", min_tokens=12288, extra_tokens=256,
        sink_conditioning="exact_kv_and_rows", verbose=False, **{"selection": "vsa", "selection.keep_percent": 10.0},
    ))


def h3_selflift(graph, task, seed, model, cond, video_vae):
    # SelfLift (comfyui-SelfLift): các bước đầu ở latent nhỏ (lowres) → phóng latent bằng upscaler H3 → các bước cuối ở cỡ thật
    extra = task["extra"]
    steps = task["steps"]
    upscalers = h3_latent_upscalers()
    sigmas = graph.add("BasicScheduler", model=model, scheduler="beta", steps=steps, denoise=1.0)
    return out(graph.add(
        "SelfLiftH3Sampler", title="SelfLift", model=model, positive=out(cond, 0),
        negative=out(graph.add("ConditioningZeroOut", conditioning=out(cond, 0))), vae=out(video_vae), latent_image=out(cond, 1),
        sampler=out(graph.add("KSamplerSelect", sampler_name="euler")), sigmas=out(sigmas), seed=seed, cfg=1.0,
        transition_step=max(1, min(steps - 1, round(steps / 2))), lowres_scale=float(extra.get("lowres") or 0.4),
        # Có upscaler H3: rho 0 (chỉ dùng upscaler) · không có: SelfLift-zero (nearest + chỉnh theo VAE, rho 0,6)
        rho=0.0 if upscalers else 0.6, w_min=0.5 if upscalers else 1.0, w_max=1.0,
        upscaler_model=upscalers[0] if upscalers else "none", highres_tiling=False, upscaler_unload=True,
    ))


def h3(graph, task, seed):
    key = task["model"]
    fl2v = key == "h3fl2v"
    prefer = PREFER["h3"]
    extra = task["extra"]
    # Chưa có FastH3 thì bản ref2va cũ; không có bản nào thì load_model báo thiếu đúng tên FastH3
    name = task["ckpt"] or official_file(key) or OFFICIAL[key]
    fast = not fl2v and is_fasth3(name)
    model = load_model(graph, name, prefer, "Checkpoint H3", key)
    model = lora_chain(graph, model, with_turbo(task, task["loras"]), prefer)
    model, text = prompt(graph, task["prompt"], seed, model, prefer)
    if fast and node_available("BlockSparseAttention"):
        model = h3_fast_model(graph, model)
    clip = graph.add("CLIPLoader", clip_name=need("qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", text_encoders(), "text encoder H3", key),
                     type="minimax", device="default")
    # FastH3 dùng VAE int8 (nhanh, nhẹ) như workflow gốc; bản cũ dùng fp16
    vae_names = ["minimax_h3_video_vae_fp16.safetensors", "minimax_h3_video_vae_int8_convrot.safetensors"]
    video_vae = graph.add("VAELoader", vae_name=need(vae_names[::-1] if fast else vae_names, files("vae"), "VAE video H3", key))
    audio_vae = graph.add("VAELoader", vae_name=need("minimax_h3_audio_vae_fp32.safetensors", files("vae"), "VAE audio H3", key))
    size = {"width": task["width"] // 32 * 32, "height": task["height"] // 32 * 32, "length": h3_frames(extra["seconds"])}

    if fl2v:
        # Khung đầu và/hoặc khung cuối (bỏ cả hai = text → video), template MiniMax H3 Image to Video
        images = {}
        names = list(task["inputs"])
        if extra["first"] and names:
            images["first_frame"] = load_images(graph, [names.pop(0)], "Khung đầu")[0]
        if extra["last"] and names:
            images["last_frame"] = load_images(graph, [names.pop(0)], "Khung cuối")[0]
        cond = graph.add("MiniMaxH3ImageToVideo", title="Prompt", clip=out(clip), vae=out(video_vae), prompt=text, **size, **images)
    else:
        images = load_images(graph, task["inputs"][:9], "Picture")
        if fast:
            # Ảnh tham chiếu về ~1 MP như workflow FastH3 Omni
            images = [out(graph.add("ImageScaleToTotalPixels", image=image, upscale_method="nearest-exact", megapixels=1.0, resolution_steps=1))
                      for image in images]
        refs = {f"ref_images.ref_image_{index}": image for index, image in enumerate(images)}
        cond = graph.add("MiniMaxH3ReferenceToVideo", title="Prompt + Picture", clip=out(clip), vae=out(video_vae),
                         audio_vae=out(audio_vae), prompt=text, ref_image_size="match", **size, **refs)

    if fast and extra.get("selflift", True) and node_available("SelfLiftH3Sampler") and task["steps"] >= 2:
        sample = h3_selflift(graph, task, seed, model, cond, video_vae)
    else:
        guider = graph.add("BasicGuider", model=model, conditioning=out(cond, 0))
        sigmas = graph.add("BasicScheduler", model=model, scheduler="beta" if fast else "simple", steps=task["steps"], denoise=1.0)
        sample = out(graph.add(
            "SamplerCustomAdvanced", noise=out(graph.add("RandomNoise", noise_seed=seed)), guider=out(guider),
            sampler=out(graph.add("KSamplerSelect", sampler_name="euler" if fast else "res_multistep")), sigmas=out(sigmas),
            latent_image=out(cond, 1),
        ))
    frames = out(graph.add("VAEDecode", samples=sample, vae=out(video_vae)))
    audio = out(graph.add("VAEDecodeAudio", samples=sample, vae=out(audio_vae)))
    save_video(graph, task, frames, audio, 24.0)
    if extra["vup"]:
        save_video(graph, task, seedvr2(graph, task, frames), audio, 24.0, "_upscaled")


# ---------------------------------------------------------
# UPSCALE
# ---------------------------------------------------------

def upscale(graph, task, seed):
    image = load_images(graph, task["inputs"][:1], "Ảnh cần upscale")[0]
    image = upscale_image(graph, image, task["extra"]["upscaler"] or CONFIG.get("default_upscaler") or "4x-UltraSharp", task["extra"]["factor"])
    graph.add("SaveImage", images=image, filename_prefix=output_prefix(task))


def video_upscale(graph, task, seed):
    if not task["inputs"]:
        raise BuildError("Chưa chọn video cần upscale")
    video = graph.add("LoadVideo", title="Video cần upscale", file=task["inputs"][0])
    parts = graph.add("GetVideoComponents", video=out(video))
    save_video(graph, task, seedvr2(graph, task, out(parts, 0)), out(parts, 1), out(parts, 2))


def face_refine(graph, task, seed):
    # ComfyUI-H3-FaceRefine (workflow Auto Select): dò + cắt mặt từng khung → nhét vào latent AV của H3 FL2VA →
    # khoá tiếng gốc (giữ khẩu hình) → denoise theo cỡ mặt → vẽ lại 8 bước → dán mặt về video gốc
    extra = task["extra"]
    if not node_available("H3FaceTrackCrop"):
        raise BuildError("Chưa có node Face Refine: bật H3_FACE_REFINE ở Cell 1, chạy lại Cell 2–3")
    if not task["inputs"]:
        raise BuildError("Chưa chọn video cần sửa mặt")
    faces, people = face_detectors()
    if not faces:
        raise BuildError("Thiếu model dò mặt face_yolov8m.pt: bật H3_FACE_REFINE ở Cell 1, chạy lại Cell 2–3")
    lipsync = extra["lipsync"] and node_available("MiniMaxH3NativeAudioLock")
    prefer = PREFER["h3"]

    video = graph.add("LoadVideo", title="Video cần sửa mặt", file=task["inputs"][0])
    parts = graph.add("GetVideoComponents", video=out(video))
    frames, audio, fps = out(parts, 0), out(parts, 1), out(parts, 2)
    canvas = ({"canvas_mode": "manual", "canvas_width": 512, "canvas_height": 512} if extra["canvas"] == 512
              else {"canvas_mode": "auto_capped_768", "canvas_width": 768, "canvas_height": 768})
    track = graph.add(
        "H3FaceTrackCrop", title="Dò + cắt mặt", images=frames, detector=faces[0], confidence=0.35, crop_factor=3.0,
        smooth_window=21, size_smooth_window=51, smooth_method="gaussian", size_mode="per_frame", **canvas,
        select=extra["select"], fallback_detector=people[0] if people else "none",
        cut_detection="auto (pyscenedetect)" if extra["cuts"] else "none",
    )

    model = load_model(graph, task["ckpt"] or official_file("h3fl2v") or OFFICIAL["h3fl2v"], prefer, "Checkpoint H3 (FL2VA)", "h3fl2v")
    model = lora_chain(graph, model, with_turbo(task, task["loras"]), prefer)
    model, text = prompt(graph, task["prompt"], seed, model, prefer)
    clip = graph.add("CLIPLoader", clip_name=need("qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", text_encoders(), "text encoder H3", "h3fl2v"),
                     type="minimax", device="default")
    video_vae = graph.add("VAELoader", vae_name=need(["minimax_h3_video_vae_fp16.safetensors", "minimax_h3_video_vae_int8_convrot.safetensors"],
                                                     files("vae"), "VAE video H3", "h3fl2v"))
    audio_vae = graph.add("VAELoader", vae_name=need("minimax_h3_audio_vae_fp32.safetensors", files("vae"), "VAE audio H3", "h3fl2v"))
    refs = {f"ref_images.ref_image_{index}": image for index, image in enumerate(load_images(graph, task["inputs"][1:5], "Picture"))}         if len(task["inputs"]) > 1 else {}
    if lipsync:
        refs["ref_audios.ref_audio_0"] = audio
    # Cỡ khung và số frame lấy từ node cắt mặt để latent khớp với ảnh cắt
    cond = graph.add("MiniMaxH3ReferenceToVideo", title="Prompt + Picture", clip=out(clip), vae=out(video_vae), audio_vae=out(audio_vae),
                     prompt=text, width=out(track, 4), height=out(track, 5), length=out(track, 6), ref_image_size="match", **refs)
    latent = out(graph.add("H3InjectVideoLatent", av_latent=out(cond, 1), images=out(track, 0), vae=out(video_vae)))
    if lipsync:
        lock = graph.add("MiniMaxH3NativeAudioLock", title="Khoá tiếng gốc", model=model, av_latent=latent, audio_vae=out(audio_vae), audio=audio)
        model, latent = out(lock, 0), out(lock, 1)
    # Mặt nhỏ giữ gần đủ denoise (vẽ lại), mặt to còn ~0,35× (giữ chi tiết sẵn có); model đã vá phải tới guider + scheduler
    per_frame = graph.add("H3PerFrameDenoise", model=model, av_latent=latent, transform=out(track, 1),
                          denoise_multiplier_small_face=1.0, denoise_multiplier_large_face=0.35, scale_mode="absolute_px",
                          face_px_small=30.0, face_px_large=120.0, gamma=1.0, smooth_frames=9)
    model, latent = out(per_frame, 2), out(per_frame, 0)
    sample = out(graph.add(
        "SamplerCustomAdvanced", noise=out(graph.add("RandomNoise", noise_seed=seed)),
        guider=out(graph.add("BasicGuider", model=model, conditioning=out(cond, 0))),
        sampler=out(graph.add("KSamplerSelect", sampler_name="er_sde")),
        sigmas=out(graph.add("BasicScheduler", model=model, scheduler="simple", steps=task["steps"], denoise=extra["denoise"])),
        latent_image=latent,
    ))
    refined = graph.add("VAEDecode", samples=sample, vae=out(video_vae))
    stitched = graph.add("H3FaceStitch", title="Dán mặt về video", base_images=frames, refined_crops=out(refined), transform=out(track, 1),
                         paste_region="face_only", mask_dilation=24, feather=24, colour_match=1.0, blend=1.0,
                         undetected_frames="fade_out", feather_scales_with_crop=False)
    save_video(graph, task, out(stitched), audio, fps)


BUILDERS = {
    "krea2": krea_or_zimage, "krea2c": krea_or_zimage, "zimg": krea_or_zimage, "qwenimg": qwen_image,
    "qwen21": lambda g, t, s: qwen21(g, t, s, False), "qwen21e": lambda g, t, s: qwen21(g, t, s, True),
    "qwen2511": qwen_edit_2511, "krea2e": krea2_edit, "h3r2v": h3, "h3fl2v": h3,
    "esrgan": upscale, "seedvr2": video_upscale, "h3face": face_refine,
}


def build_graph(task, seed):
    graph = Graph()
    BUILDERS[task["model"]](graph, task, seed)
    return graph.nodes, graph.saves
