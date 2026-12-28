# Comfy Studio — dựng workflow (API format) cho một lượt chạy của task.
# Graph theo đúng các workflow của notebook V7 (Cell 5–8) và template chính thức ComfyUI (H3 FL2V / I2V / T2V).
import functools
import json
import os
import re

from .core import CONFIG, H3_FOLDERS, KREA_FOLDERS, QWEN_FOLDERS, ZIMAGE_FOLDERS
from .library import (
    ENHANCERS, H3_SPARSE_DEFAULT, HINT, OFFICIAL, face_detectors, files, first_of, gguf_files, h3_latent_upscalers, h3_profile,
    is_fasth3, krea_checkpoints, node_available, node_options, official_file, prompt_node, qwen_checkpoints, resolve, text_encoders,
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
    "h3mt": "MotionTransfer", "h3swap": "VideoSwap",
}
LABEL = {
    "krea2": "Krea2 Turbo", "krea2c": "Krea2 Checkpoint", "zimg": "Z-Image Turbo", "qwen21": "Qwen Image 2.1",
    "qwenimg": "Qwen-Image", "qwen2511": "Qwen Image Edit 2511", "qwen21e": "Qwen Image 2.1 Edit", "krea2e": "Krea2 Edit",
    "h3r2v": "MiniMax H3 R2V (FastH3 Omni)", "h3fl2v": "MiniMax H3 khung đầu/cuối", "esrgan": "Upscale ảnh", "seedvr2": "SeedVR2",
    "h3face": "Sửa mặt H3 (Face Refine)", "h3mt": "H3 Motion Transfer v2.0 + TARA", "h3swap": "H3 Universal Swap + TARA",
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


def h3_sparse_model(graph, model, sparse):
    # Model H3 thường (không học VSA): INT8 attention + sparse không cần train (spark-attn) — FL2V 15 s nhanh ~2,9×, hình như dense
    method, keep, start = sparse
    model = out(graph.add("ModelAttentionBackend", model=model, attention="comfy kitchen attention"))
    return out(graph.add(
        "BlockSparseAttention", title=f"Sparse attention ({method} {keep:g}%)", model=model,
        start_percent=start, end_percent=1.0, dense_blocks="", min_tokens=12288, extra_tokens=256,
        sink_conditioning="exact_kv_and_rows", verbose=False, **{"selection": method, "selection.keep_percent": keep},
    ))


FACE_SYSTEM = (
    "You write identity notes for a video model that must keep each person's face exactly as in the reference pictures. "
    "The pictures are attached in order as <Picture 1>, <Picture 2>, ... For every picture that shows a person's face, write one "
    "sentence that starts with that tag, e.g. '<Picture 1> keeps her exact face from the reference: ...', listing only stable "
    "identity features you can see: face shape, eye shape and color, eyebrows, eye makeup such as winged eyeliner, nose, lip shape "
    "and color, skin tone, moles or freckles and where they are, hair color, length and parting, earrings, piercings or glasses. "
    "Never describe clothing, pose, expression, lighting or background. Skip pictures without a face (outfits, objects, places). "
    "Plain English sentences only, no preamble, no list markers."
)


def face_description(graph, images, text):
    # Qwen3.5 9B đọc ảnh tham chiếu → nét mặt đặc trưng chèn đầu prompt (A/B V8: giữ kẻ mắt, nốt ruồi, môi, khuyên tai)
    enhancer = first_of(ENHANCERS, text_encoders())
    if not enhancer or not node_available("TextGenerateV2") or not images:
        return text
    clip = out(graph.add("CLIPLoader", title="Qwen3.5 9B (tả mặt)", clip_name=enhancer, type="minimax", device="default"))
    small = [out(graph.add("ImageScaleToTotalPixels", image=image, upscale_method="lanczos", megapixels=0.4, resolution_steps=1))
             for image in images]
    notes = text_generate(graph, clip, "Write the identity notes for the attached pictures.", FACE_SYSTEM, mt_resources(),
                          images=small, max_length=512)
    final = out(graph.add("StringConcatenate", string_a=notes, string_b=text, delimiter="\n"))
    # Hiện prompt cuối trong kết quả task: sửa rồi chạy lại với “Tự tả mặt” tắt
    graph.add("PreviewAny", title="Prompt cuối", source=final)
    return final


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
    # Checkpoint đã gộp turbo (Eros Max, FeiHou Remix): không ghép Turbo LoRA, sampler + sparse theo tác giả
    profile = h3_profile(name)
    model = load_model(graph, name, prefer, "Checkpoint H3", key)
    model = lora_chain(graph, model, task["loras"] if profile.get("baked") else with_turbo(task, task["loras"]), prefer)
    model, text = prompt(graph, task["prompt"], seed, model, prefer)
    if fast and node_available("BlockSparseAttention"):
        model = h3_fast_model(graph, model)
    elif not fast and extra.get("sparse", True) and node_available("BlockSparseAttention"):
        model = h3_sparse_model(graph, model, profile.get("sparse") or H3_SPARSE_DEFAULT)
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
        if extra.get("face_desc"):
            text = face_description(graph, images, text)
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
        scheduler = profile.get("scheduler") or ("beta" if fast else "simple")
        sigmas = graph.add("BasicScheduler", model=model, scheduler=scheduler, steps=task["steps"], denoise=1.0)
        sample = out(graph.add(
            "SamplerCustomAdvanced", noise=out(graph.add("RandomNoise", noise_seed=seed)), guider=out(guider),
            sampler=out(graph.add("KSamplerSelect", sampler_name=profile.get("sampler") or ("euler" if fast else "res_multistep"))),
            sigmas=out(sigmas),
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
    if extra.get("tara") and node_available("TARAH3TemporalAlignment"):
        # Thử nghiệm: đưa chính video mặt đã cắt làm <Video 1>, TARA khoá nhịp từng khung theo nó (giảm nháy mặt giữa các khung)
        refs["ref_videos.ref_video_0"] = out(track, 0)
        model = tara_model(graph, model, {"tara": 1.0, "token_drop": 0}, reference=out(track, 0))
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


# ---------------------------------------------------------
# VIDEO → VIDEO VỚI TARA (Motion Transfer v2.0 · Universal Swap)
# ---------------------------------------------------------

REF2VA = "minimax_h3_ref2va_pruned_int8_convrot.safetensors"
PIKA_FLEX = "pika_h3_flex_ref2va_v1_bf16"
MT_LORA = "minimax_h3_motion_transfer_v2.0_ref2va_fro99"
REPAIR_LORA = "minimax_h3_lms_v1.0_repair_fro99"
SWAP_SIGMAS = "1.0, 0.972973, 0.923077, 0.8, 0.571429, 0.333333, 0.0"


@functools.lru_cache(maxsize=1)
def mt_resources():
    # Prompt hệ thống + tham số của workflow Motion Transfer v2.0 (Alissonerdx), tách sẵn trong resources/
    with open(os.path.join(os.path.dirname(__file__), "resources", "motion_transfer_v2.json"), encoding="utf-8") as fh:
        return json.load(fh)


def combo(class_type, name, want, fallback=None):
    # Giá trị combo theo bản node đang cài (bản cũ thiếu lựa chọn mới thì lấy lựa chọn đầu / fallback)
    options = node_options(class_type, name)
    if not options or want in options:
        return want
    return fallback if fallback in options else options[0]


def probe_video(name):
    # Cỡ khung + có tiếng hay không của video vào (đọc header bằng PyAV của ComfyUI); lỗi thì đoán 16:9 có tiếng
    try:
        import av
        import folder_paths

        with av.open(folder_paths.get_annotated_filepath(name)) as container:
            stream = container.streams.video[0]
            return stream.codec_context.width, stream.codec_context.height, bool(container.streams.audio)
    except Exception:
        return 1920, 1080, True


def fit_megapixels(name, max_side):
    width, height, _ = probe_video(name)
    scale = max_side / max(width, height, 1)
    return round(max(0.05, width * height * scale * scale / 1e6), 3)


def tara_model(graph, model, extra, reference=None, **override):
    # TARA: bám nhịp chuyển động của <Video 1>; strength 0 vẫn giữ đường attention nhanh của TARA (đã đo nhanh hơn ~35%)
    node = "TARAH3TemporalAlignment"
    drop = float(extra.get("token_drop") or 0)
    inputs = dict(
        motion_video_index=1, strength=float(extra.get("tara", 0)), window_seconds=0.2, falloff_seconds=0.25, max_penalty=10.0,
        attention_backend=combo(node, "attention_backend", "auto (fastest)"), structure_guidance=1.0, structure_sigma_min=0.0,
        strength_scale="fixed", bias_preset="full", bias_block_start=0, bias_block_end=99, bias_sigma_min=0.0,
        reference_token_drop=drop, reference_mode=combo(node, "reference_mode", "redistribute (any LoRA)"), reference_mass=0.8,
        # Bỏ token ảnh tham chiếu cần attention dày + kernel Triton của Sage (Cell 2 V8 đã cài)
        sparse_attention=combo(node, "sparse_attention", "off (dense)" if drop > 0 else "auto"),
        temporal_pruning=combo(node, "temporal_pruning", "off"),
    )
    inputs.update(override)
    if reference is not None:
        inputs["reference_frames"] = reference
    return out(graph.add(node, title="TARA", model=model, **inputs))


def h3_av_loaders(graph, key):
    clip = graph.add("CLIPLoader", clip_name=need(["qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors", "qwen3vl_32b_minimax_h3_int8_convrot.safetensors"],
                                                  text_encoders(), "text encoder H3", key), type="minimax", device="default")
    video_vae = graph.add("VAELoader", vae_name=need(["minimax_h3_video_vae_fp16.safetensors", "minimax_h3_video_vae_int8_convrot.safetensors"],
                                                     files("vae"), "VAE video H3", key))
    audio_vae = graph.add("VAELoader", vae_name=need("minimax_h3_audio_vae_fp32.safetensors", files("vae"), "VAE audio H3", key))
    return clip, video_vae, audio_vae


def guide_video(graph, task, max_side, title):
    # Video mẫu → 24 fps, cắt theo số giây → thu về max_side (bội 32) và lưới 17k+5 khung; tiếng gốc (hoặc im lặng)
    extra = task["extra"]
    name = task["inputs"][0]
    cap = max(5, round(extra["seconds"] * 24))
    load = graph.add("VHS_LoadVideoFFmpeg", title=title, video=name, force_rate=24.0, custom_width=0, custom_height=0,
                     frame_load_cap=cap + (5 - cap % 17) % 17, start_time=float(extra.get("start") or 0), format="None")
    fit = graph.add("TARAH3FitVideo", title="Khung video (17k+5)", images=out(load, 0), megapixels=fit_megapixels(name, max_side), multiple=32)
    if probe_video(name)[2]:
        audio = out(load, 2)
    else:
        audio = out(graph.add("EmptyAudio", duration=round(cap / 24, 2), sample_rate=44100, channels=2))
    return fit, audio


def need_nodes(names, hint):
    absent = [name for name in names if not node_available(name)]
    if absent:
        raise BuildError(f"Chưa có node {', '.join(absent)}: {hint}")


def text_generate(graph, clip, prompt_text, system, res, images=(), video=None, max_length=None):
    params = dict(res["generate"])
    if max_length:
        params["max_length"] = max_length
    media = {f"images.image{index}": image for index, image in enumerate(images, start=1)}
    if video is not None:
        media["videos.video1"] = video
    node = graph.add("TextGenerateV2", clip=clip, prompt=prompt_text, system_prompt=system, **params, **media)
    return out(graph.add("RegexReplace", string=out(node), regex_pattern=res["trim_regex"], replace="", case_insensitive=True,
                         multiline=False, dotall=False, count=0))


def motion_prompt(graph, task, refs, video, res):
    # Viết prompt motion_transfer như workflow v2.0: Qwen3.5 9B đọc ảnh (catalog) + video (quan sát chuyển động) → ghép prompt
    extra = task["extra"]
    only = "_motion_only" if extra.get("motion_only") else ""
    enhancer = first_of(ENHANCERS, text_encoders())
    if not extra.get("enhance", True) or not enhancer or not node_available("TextGenerateV2"):
        return task["prompt"]
    clip = out(graph.add("CLIPLoader", title="Qwen3.5 9B (viết prompt)", clip_name=enhancer, type="minimax", device="default"))
    user = task["prompt"]
    catalog = text_generate(graph, clip, res["catalog_prefix"] + user, res["catalog_system"], res, images=refs)
    observed = text_generate(graph, clip, res["observe_prompt"], res["observe_system" + only], res, video=video, max_length=1024)
    concat = lambda a, b, d="": out(graph.add("StringConcatenate", string_a=a, string_b=b, delimiter=d))
    request = concat(concat(concat(res["retarget_prefix"], catalog), observed, res["observations_delimiter"]), user, res["user_delimiter"])
    final = concat(text_generate(graph, clip, request, res["retarget_system" + only], res), res["final_suffix" + only])
    # Hiện prompt cuối trong kết quả task: sửa rồi chạy lại với “Qwen3.5 viết prompt” tắt
    graph.add("PreviewAny", title="Prompt cuối", source=final)
    return final


def motion_transfer(graph, task, seed):
    # MiniMax H3 Motion Transfer v2.0 + TARA: <Video 1> cho chuyển động, <Picture N> cho người / trang phục / cảnh
    extra = task["extra"]
    key = "h3mt"
    prefer = PREFER["h3"]
    if len(task["inputs"]) < 2:
        raise BuildError("Motion Transfer cần 1 video mẫu và ít nhất 1 ảnh nhân vật")
    need_nodes(["TARAH3TemporalAlignment", "TARAH3FitVideo", "VHS_LoadVideoFFmpeg"], "bật H3_MOTION_TRANSFER ở Cell 1, chạy lại Cell 2–3")
    res = mt_resources()

    fit, audio = guide_video(graph, task, int(extra.get("side") or 1024), "Video mẫu (chuyển động)")
    frames = out(fit, 0)
    rmbg = extra.get("rmbg", True) and node_available("BiRefNetRMBG")
    refs = []
    for image in load_images(graph, task["inputs"][1:5], "Picture"):
        if rmbg:
            image = out(graph.add("BiRefNetRMBG", title="Tách nền ảnh", image=image, **res["rmbg"]))
        refs.append(out(graph.add("ResizeImageMaskNode", input=image, scale_method="lanczos",
                                  **{"resize_type": "scale total pixels", "resize_type.megapixels": 0.5})))
    text = motion_prompt(graph, task, refs, frames, res)

    model = load_model(graph, task["ckpt"] or REF2VA, prefer, "Checkpoint H3 (ref2va)", key)
    model = out(graph.add("MiniMaxH3SigmaShift", model=model, shift_video=12.0, shift_audio=3.0))
    model = out(graph.add("ModelAttentionBackend", model=model, attention="comfy kitchen attention"))
    if node_available("BlockSparseAttention"):
        model = out(graph.add("BlockSparseAttention", title="Sparse attention (spark)", model=model, **res["sparse"]))
    if node_available("MiniMaxH3ContextWindows"):
        model = out(graph.add("MiniMaxH3ContextWindows", model=model, **res["context_windows"]))
    model = lora_chain(graph, model, [[PIKA_FLEX, 1.0], [MT_LORA, 1.0]] + task["loras"], prefer)
    base = model
    model = tara_model(graph, model, extra, reference=frames)

    clip, video_vae, audio_vae = h3_av_loaders(graph, key)
    size = {"width": out(fit, 1), "height": out(fit, 2), "length": out(fit, 3)}
    ref_inputs = {f"ref_images.ref_image_{index}": image for index, image in enumerate(refs)}
    cond = graph.add("MiniMaxH3ReferenceToVideo", title="Prompt + Picture + Video", clip=out(clip), vae=out(video_vae), audio_vae=out(audio_vae),
                     prompt=text, ref_image_size="match", **size, **ref_inputs, **{"ref_videos.ref_video_0": frames})
    noise = out(graph.add("RandomNoise", noise_seed=seed))
    sampler = out(graph.add("KSamplerSelect", sampler_name="euler"))
    sample = out(graph.add(
        "SamplerCustomAdvanced", noise=noise, guider=out(graph.add("BasicGuider", model=model, conditioning=out(cond, 0))),
        sampler=sampler, sigmas=out(graph.add("ManualSigmas", sigmas=res["sigmas"])), latent_image=out(cond, 1),
    ))
    video_latent = out(graph.add("LTXVSeparateAVLatent", av_latent=sample), 0)
    decoded = out(graph.add("VAEDecode", samples=video_latent, vae=out(video_vae)))

    if extra.get("repair") and resolve(REPAIR_LORA, files("loras")) and node_available("MiniMaxH3AddGuide"):
        # Lượt sửa LMS (4 sigma): vẽ lại nhẹ trên chính video vừa tạo, khoá theo khung hình đã giải mã
        repair_model = lora_chain(graph, base, [[REPAIR_LORA, 1.0]], prefer)
        prompt2 = out(graph.add("StringConcatenate", string_a=text, string_b=res["repair_suffix"], delimiter=""))
        cond2 = graph.add("MiniMaxH3ReferenceToVideo", title="Prompt sửa", clip=out(clip), vae=out(video_vae), audio_vae=out(audio_vae),
                          prompt=prompt2, ref_image_size="match", **size, **ref_inputs)
        guide = graph.add("MiniMaxH3AddGuide", positive=out(cond2, 0), latent=sample, vae=out(video_vae), audio_vae=out(audio_vae),
                          image=decoded, audio=audio, frame_idx=0)
        sample = out(graph.add(
            "SamplerCustomAdvanced", noise=noise, guider=out(graph.add("BasicGuider", model=repair_model, conditioning=out(guide, 0))),
            sampler=sampler, sigmas=out(graph.add("ManualSigmas", sigmas=res["repair_sigmas"])), latent_image=out(guide, 1),
        ))
        decoded = out(graph.add("VAEDecode", samples=out(graph.add("LTXVSeparateAVLatent", av_latent=sample), 0), vae=out(video_vae)))
    save_video(graph, task, decoded, audio, 24.0)


def video_swap(graph, task, seed):
    # TARA Universal Swap (V-JEPA 2): “Transform A into B.” → OWLv2 + V-JEPA 2 tìm A trong từng khung → chỉ vẽ lại vùng đó,
    # JEPA Guider giữ chuyển động; giữ cảnh, ánh sáng và tiếng gốc
    extra = task["extra"]
    key = "h3swap"
    prefer = PREFER["h3"]
    if len(task["inputs"]) < 2:
        raise BuildError("Swap cần 1 video và 1 ảnh của thứ thay vào (Picture 1)")
    if not task["prompt"].strip():
        raise BuildError("Chưa có câu lệnh swap, vd. “Transform the woman into <Picture 1>.”")
    need_nodes(["TARAH3TemporalAlignment", "TARAH3FitVideo", "LFH3SwapRoles", "LFH3VJepa2WhereMap", "LFH3AutoTimedPrompt",
                "LFH3LocalMassControl", "VHS_LoadVideoFFmpeg"], "bật H3_SWAP ở Cell 1, chạy lại Cell 2–3")

    name = task["inputs"][0]
    width, height, has_audio = probe_video(name)
    cap = max(5, round(extra["seconds"] * 24))
    load = graph.add("VHS_LoadVideoFFmpeg", title="Video gốc", video=name, force_rate=24.0, custom_width=0, custom_height=0,
                     frame_load_cap=cap + (5 - cap % 17) % 17, start_time=float(extra.get("start") or 0), format="None")
    fit = graph.add("TARAH3FitVideo", title="Khung video (17k+5)", images=out(load, 0), megapixels=float(extra.get("mp") or 0.25), multiple=32)
    frames = out(fit, 0)
    audio = out(load, 2) if has_audio else out(graph.add("EmptyAudio", duration=round(cap / 24, 2), sample_rate=44100, channels=2))

    roles = graph.add("LFH3SwapRoles", title="Câu lệnh swap", instruction=task["prompt"], mode=combo("LFH3SwapRoles", "mode", "contextual"),
                      source="", replacement="")
    where = graph.add("LFH3VJepa2WhereMap", title="Tìm vùng cần thay", images=frames, where_prompt=out(roles, 1),
                      owl_threshold=0.25, sim_threshold=0.56, margin=int(extra.get("margin") or 1), frame_level=False,
                      owl_model=combo("LFH3VJepa2WhereMap", "owl_model", "google/owlv2-large-patch14-ensemble"), use_predictor_occlusion=False)
    timed = graph.add("LFH3AutoTimedPrompt", where=out(where), source=out(roles, 1), replacement=out(roles, 2), num_frames=out(fit, 3), fps=24.0)

    model = load_model(graph, task["ckpt"] or REF2VA, prefer, "Checkpoint H3 (ref2va)", key)
    model = lora_chain(graph, model, [[PIKA_FLEX, 1.0]] + task["loras"], prefer)
    model = out(graph.add("MiniMaxH3SigmaShift", model=model, shift_video=12.0, shift_audio=3.0))
    model = tara_model(graph, model, {"tara": extra.get("tara", 2.0), "token_drop": 0}, max_penalty=6.0, reference_mass=1.0)
    if node_available("TARAH3ShotIsolation"):
        model = out(graph.add("TARAH3ShotIsolation", model=model, images=frames, cross=0.3 if extra.get("cuts") else 1.0))
    model = out(graph.add("LFH3LocalMassControl", model=model, where=out(where), inside_mass=float(extra.get("mass") or 0.15), steps="0-3",
                          first_block=0, last_block=49, auto_scale=True, structure_guidance=1.0, sg_sigma_min=0.3, source=out(roles, 1),
                          pic_boost=0.0, adaptive_feedback=True, mask_ref_bg=False))

    clip, video_vae, audio_vae = h3_av_loaders(graph, key)
    refs = {f"ref_images.ref_image_{index}": image for index, image in enumerate(load_images(graph, task["inputs"][1:4], "Picture"))}
    cond = graph.add("MiniMaxH3ReferenceToVideo", title="Prompt + Picture + Video", clip=out(clip), vae=out(video_vae), audio_vae=out(audio_vae),
                     prompt=out(timed), width=out(fit, 1), height=out(fit, 2), length=out(fit, 3), ref_image_size="max",
                     **refs, **{"ref_videos.ref_video_0": frames})
    taeh3 = first_of(["taeh3.safetensors"], files("vae_approx"))
    if extra.get("jepa", True) and taeh3 and node_available("TARAH3JEPAGuider"):
        # JEPA Guider: so đặc trưng V-JEPA 2 của bản nháp (giải mã nhanh bằng taeh3) với video gốc → đẩy chuyển động bám theo
        guider = graph.add("TARAH3JEPAGuider", title="JEPA Guider", model=model, positive=out(cond, 0), negative=out(cond, 0), cfg=1.0,
                           images=frames, enabled=True, stick_threshold=0.62, erase_mass=0.02, steps="0-4", where=out(where),
                           taeh3_name=taeh3, num_guide_frames=16, offload_after_step=False)
    else:
        guider = graph.add("BasicGuider", model=model, conditioning=out(cond, 0))
    sample = out(graph.add(
        "SamplerCustomAdvanced", noise=out(graph.add("RandomNoise", noise_seed=seed)), guider=out(guider),
        sampler=out(graph.add("KSamplerSelect", sampler_name="lcm")), sigmas=out(graph.add("ManualSigmas", sigmas=SWAP_SIGMAS)),
        latent_image=out(cond, 1),
    ))
    decoded = out(graph.add("VAEDecode", samples=out(graph.add("LTXVSeparateAVLatent", av_latent=sample), 0), vae=out(video_vae)))
    save_video(graph, task, decoded, audio, 24.0)


BUILDERS = {
    "krea2": krea_or_zimage, "krea2c": krea_or_zimage, "zimg": krea_or_zimage, "qwenimg": qwen_image,
    "qwen21": lambda g, t, s: qwen21(g, t, s, False), "qwen21e": lambda g, t, s: qwen21(g, t, s, True),
    "qwen2511": qwen_edit_2511, "krea2e": krea2_edit, "h3r2v": h3, "h3fl2v": h3,
    "esrgan": upscale, "seedvr2": video_upscale, "h3face": face_refine,
    "h3mt": motion_transfer, "h3swap": video_swap,
}


def build_graph(task, seed):
    graph = Graph()
    BUILDERS[task["model"]](graph, task, seed)
    return graph.nodes, graph.saves
