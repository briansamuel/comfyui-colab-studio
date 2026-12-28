// Upscale trên ComfyUI, giống workflow của notebook V5:
// ảnh = Real-ESRGAN rồi thu về đúng hệ số (Basic_LoRA/Upscale_Image);
// video = SeedVR2 3B một bước, chỉnh màu, giữ tiếng và fps (Basic_LoRA/Video_Upscale_SeedVR2).

export const IMAGE_UPSCALE_MODEL = 'RealESRGAN_x4plus.safetensors';
export const SEEDVR2_MODEL = 'seedvr2_3b_int8_convrot.safetensors';
export const SEEDVR2_VAE = 'seedvr2_ema_vae_fp16.safetensors';

/** Hệ số gốc của model upscale theo tên file (x2 / 4x…), mặc định 4. */
export function nativeScale(model) {
  const m = String(model).match(/(?:^|[^a-z0-9])(?:x(\d)|(\d)x)/i);
  return Number(m?.[1] || m?.[2]) || 4;
}

export function buildImageUpscalePrompt({ image, factor = 2, model = IMAGE_UPSCALE_MODEL, filenamePrefix = 'Upscale/Image' }) {
  const api = {
    1: { class_type: 'LoadImage', inputs: { image }, _meta: { title: 'Ảnh cần upscale' } },
    2: { class_type: 'UpscaleModelLoader', inputs: { model_name: model }, _meta: { title: 'Model upscale' } },
    3: { class_type: 'ImageUpscaleWithModel', inputs: { upscale_model: ['2', 0], image: ['1', 0] }, _meta: { title: 'Upscale' } },
  };
  let out = ['3', 0];
  const scale = Number(factor) / nativeScale(model);
  if (Math.abs(scale - 1) > 1e-6) {
    api[4] = { class_type: 'ImageScaleBy', inputs: { image: out, upscale_method: 'lanczos', scale_by: scale }, _meta: { title: `Thu về ×${factor}` } };
    out = ['4', 0];
  }
  api[5] = { class_type: 'SaveImage', inputs: { images: out, filename_prefix: filenamePrefix }, _meta: { title: 'Ảnh upscale' } };
  return api;
}

export function buildVideoUpscalePrompt({ video, multiplier = 2, color = 'lab', filenamePrefix = 'Upscale/Video' }) {
  const tiles = { tile_size: 512, overlap: 128, temporal_size: 64, temporal_overlap: 8 };
  return {
    1: { class_type: 'LoadVideo', inputs: { file: video }, _meta: { title: 'Video cần upscale' } },
    2: { class_type: 'GetVideoComponents', inputs: { video: ['1', 0] }, _meta: { title: 'Tách khung / tiếng / fps' } },
    3: { class_type: 'UNETLoader', inputs: { unet_name: SEEDVR2_MODEL, weight_dtype: 'default' }, _meta: { title: 'SeedVR2' } },
    4: { class_type: 'VAELoader', inputs: { vae_name: SEEDVR2_VAE }, _meta: { title: 'SeedVR2 VAE' } },
    5: { class_type: 'ResizeImageMaskNode', inputs: { input: ['2', 0], resize_type: 'scale by multiplier', 'resize_type.multiplier': Number(multiplier), scale_method: 'lanczos' }, _meta: { title: `Phóng ×${multiplier}` } },
    6: { class_type: 'SeedVR2Preprocess', inputs: { resized_images: ['5', 0] } },
    7: { class_type: 'VAEEncodeTiled', inputs: { pixels: ['6', 0], vae: ['4', 0], ...tiles } },
    8: { class_type: 'SeedVR2Conditioning', inputs: { model: ['3', 0], vae_conditioning: ['7', 0] } },
    9: { class_type: 'KSampler', inputs: { model: ['3', 0], positive: ['8', 0], negative: ['8', 1], latent_image: ['7', 0], seed: 20261024, steps: 1, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1 } },
    10: { class_type: 'VAEDecodeTiled', inputs: { samples: ['9', 0], vae: ['4', 0], ...tiles } },
    11: { class_type: 'SeedVR2PostProcessing', inputs: { images: ['10', 0], original_resized_images: ['5', 0], color_correction_method: color }, _meta: { title: 'Chỉnh màu khớp video gốc' } },
    12: { class_type: 'CreateVideo', inputs: { images: ['11', 0], fps: ['2', 2], audio: ['2', 1], bit_depth: 'auto', color_space: 'sRGB', codec: 'none' } },
    13: { class_type: 'SaveVideo', inputs: { video: ['12', 0], filename_prefix: filenamePrefix, format: 'auto', 'format.codec': 'auto', codec: 'auto' }, _meta: { title: 'Video upscale' } },
  };
}
