// Tạo ảnh trên ComfyUI (Colab): Krea2 Turbo (chữ -> ảnh) và Qwen Image Edit 2511 (sửa ảnh theo lệnh).
// Đồ thị theo workflow "Basic_LoRA" trong notebook Comfy_Minimax_V3.

export const KREA2_TRIGGERS = {
  darkbrush: 'monochrome ink wash style',
  dotmatrix: 'monochrome stippling style',
  kidsdrawing: 'naive expressive sketch style',
  neondrip: 'textured abstract style',
  rainywindow: 'rainy window style',
  retroanime: 'purple retro anime style',
  softwatercolor: 'art deco watercolor style',
  sunsetblur: 'ethereal motion blur style',
  vintagetarot: 'vintage tarot style',
};
export const QWEN_LIGHTNING_LORA = 'Qwen-Image-Edit-2511-Lightning-4steps-V1.0-bf16.safetensors';

/** Từ khoá kích hoạt của LoRA phong cách Krea2 (theo tên file), '' nếu không biết. */
export function styleTrigger(loraName) {
  const m = String(loraName || '').match(/krea2_([a-z]+)/i);
  return (m && KREA2_TRIGGERS[m[1].toLowerCase()]) || '';
}

/** Kích thước ~1MP, bội 64, cho Krea2 theo tỉ lệ. */
export function krea2Size(aspect) {
  const [a, b] = String(aspect || '1:1').split(' ')[0].split(':').map(Number);
  const px = 1024 * 1024;
  const r64 = (v) => Math.max(64, Math.round(v / 64) * 64);
  return { width: r64(Math.sqrt((px * a) / b)), height: r64(Math.sqrt((px * b) / a)) };
}

function graph() {
  const nodes = {};
  let n = 0;
  const add = (class_type, inputs, title) => {
    const id = String(++n);
    nodes[id] = { class_type, inputs, _meta: { title: title || class_type } };
    return id;
  };
  return { nodes, add, out: (id, slot = 0) => [id, slot] };
}

function loraChain(g, modelId, loras) {
  let prev = g.out(modelId);
  for (const l of loras || []) {
    if (l.enabled === false) continue;
    prev = g.out(g.add('LoraLoaderModelOnly', { model: prev, lora_name: l.name, strength_model: Number(l.strength ?? 1) }, `LoRA ${l.name}`));
  }
  return prev;
}

export function buildKrea2Prompt({ prompt, width = 1024, height = 1024, seed = 0, n = 1, steps = 8, loras = [], filenamePrefix = 'Krea2/storyboard' }) {
  const g = graph();
  const unet = g.add('UNETLoader', { unet_name: 'krea2_turbo_int8_convrot.safetensors', weight_dtype: 'default' });
  const model = loraChain(g, unet, loras);
  const clip = g.add('CLIPLoader', { clip_name: 'qwen3vl_4b_fp8_scaled.safetensors', type: 'krea2', device: 'default' });
  const vae = g.add('VAELoader', { vae_name: 'qwen_image_vae.safetensors' });
  const triggers = (loras || []).filter((l) => l.enabled !== false).map((l) => styleTrigger(l.name)).filter(Boolean);
  const text = [...triggers, String(prompt || '').trim()].filter(Boolean).join(', ');
  const pos = g.add('CLIPTextEncode', { clip: g.out(clip), text }, 'Prompt');
  const neg = g.add('ConditioningZeroOut', { conditioning: g.out(pos) });
  const latent = g.add('EmptyLatentImage', { width, height, batch_size: Math.max(1, Math.min(8, n)) });
  const ks = g.add('KSampler', {
    model, positive: g.out(pos), negative: g.out(neg), latent_image: g.out(latent),
    seed, steps, cfg: 1, sampler_name: 'euler', scheduler: 'simple', denoise: 1,
  });
  const dec = g.add('VAEDecode', { samples: g.out(ks), vae: g.out(vae) });
  g.add('SaveImage', { images: g.out(dec), filename_prefix: filenamePrefix });
  return g.nodes;
}

/**
 * Sửa ảnh: 1–3 ảnh đầu vào (ảnh 1 quyết định khung và kích thước).
 * width/height: vẽ trên khung trống cỡ đó thay vì khung của ảnh 1 (vd. Character Sheet ngang); ảnh vẫn là tham chiếu.
 * negative: chỉ có tác dụng khi tắt Lightning (cfg 4); với Lightning cfg 1 nên bị bỏ qua.
 */
export function buildQwenEditPrompt({ prompt, negative = '', images = [], seed = 0, lightning = true, loras = [], width, height, n = 1, filenamePrefix = 'QwenEdit/storyboard' }) {
  if (!images.length) throw new Error('Qwen Edit cần ít nhất 1 ảnh để sửa');
  if (images.length > 3) throw new Error('Qwen Edit nhận tối đa 3 ảnh');
  const g = graph();
  const unet = g.add('UNETLoader', { unet_name: 'qwen_image_edit_2511_int8_convrot.safetensors', weight_dtype: 'default' });
  const shift = g.add('ModelSamplingAuraFlow', { model: g.out(unet), shift: 3.1 });
  const norm = g.add('CFGNorm', { model: g.out(shift), strength: 1 });
  const model = loraChain(g, norm, [...(lightning ? [{ name: QWEN_LIGHTNING_LORA, strength: 1 }] : []), ...loras]);
  const clip = g.add('CLIPLoader', { clip_name: 'qwen_2.5_vl_7b_fp8_scaled.safetensors', type: 'qwen_image', device: 'default' });
  const vae = g.add('VAELoader', { vae_name: 'qwen_image_vae.safetensors' });
  const loads = images.map((file, i) => g.add('LoadImage', { image: file }, `Ảnh ${i + 1}`));
  const scaled = g.add('FluxKontextImageScale', { image: g.out(loads[0]) });
  const imgs = { image1: g.out(scaled) };
  loads.slice(1).forEach((id, i) => { imgs[`image${i + 2}`] = g.out(id); });
  const pos = g.add('TextEncodeQwenImageEditPlus', { clip: g.out(clip), vae: g.out(vae), ...imgs, prompt: String(prompt || '') }, 'Lệnh sửa ảnh');
  const neg = g.add('TextEncodeQwenImageEditPlus', { clip: g.out(clip), vae: g.out(vae), ...imgs, prompt: String(negative || '') }, 'Negative');
  const refPos = g.add('FluxKontextMultiReferenceLatentMethod', { conditioning: g.out(pos), reference_latents_method: 'index_timestep_zero' });
  const refNeg = g.add('FluxKontextMultiReferenceLatentMethod', { conditioning: g.out(neg), reference_latents_method: 'index_timestep_zero' });
  const batch = Math.max(1, Math.min(8, Number(n) || 1));
  let latent = width && height
    ? g.add('EmptySD3LatentImage', { width, height, batch_size: 1 })
    : g.add('VAEEncode', { pixels: g.out(scaled), vae: g.out(vae) });
  if (batch > 1) latent = g.add('RepeatLatentBatch', { samples: g.out(latent), amount: batch }, 'Batch size');
  const ks = g.add('KSampler', {
    model, positive: g.out(refPos), negative: g.out(refNeg), latent_image: g.out(latent),
    seed, steps: lightning ? 4 : 40, cfg: lightning ? 1 : 4, sampler_name: 'euler', scheduler: 'simple', denoise: 1,
  });
  const dec = g.add('VAEDecode', { samples: g.out(ks), vae: g.out(vae) });
  g.add('SaveImage', { images: g.out(dec), filename_prefix: filenamePrefix });
  return g.nodes;
}

// ---------- Qwen Image 2.1: một model cho cả tạo ảnh và sửa ảnh (notebook V5, Cell 5b) ----------
export const QWEN21_TURBO_LORA = 'qwen_image_2.1_turbo_lora_avg_rank_178_bf16.safetensors';
// Lịch sigma 8 bước của Qwen-Image-2.1-Turbo (template chính thức)
export const QWEN21_TURBO_SIGMAS = '1.0, 0.978453, 0.95418, 0.926626, 0.89508, 0.845148, 0.704534, 0.414568, 0';

/** images: 0 ảnh = tạo ảnh (width × height); 1–10 ảnh = sửa ảnh (khung theo ảnh). turbo: Turbo LoRA + 8 bước, tắt = 25 bước. */
export function buildQwen21Prompt({ prompt, images = [], width = 1024, height = 1024, seed = 0, n = 1, turbo = true, loras = [], resolution = 1024, filenamePrefix = 'Qwen21/storyboard' }) {
  if (images.length > 10) throw new Error('Qwen Image 2.1 nhận tối đa 10 ảnh');
  const g = graph();
  const unet = g.add('UNETLoader', { unet_name: 'qwen_image_2.1_int8_convrot.safetensors', weight_dtype: 'default' });
  const model = loraChain(g, unet, [...(turbo ? [{ name: QWEN21_TURBO_LORA, strength: 1 }] : []), ...loras]);
  const cache = g.add('QwenImage21Cache', { model, device: 'auto', dtype: 'default' });
  const clip = g.add('CLIPLoader', { clip_name: 'qwen3vl_8b_int8_convrot.safetensors', type: 'qwen_image', device: 'default' });
  const vae = g.add('VAELoader', { vae_name: 'qwen_image_2.1_vae_bf16.safetensors' });
  const enc = { clip: g.out(clip), prompt: String(prompt || ''), negative_prompt: '', resolution };
  if (images.length) {
    enc.vae = g.out(vae);
    images.forEach((file, i) => { enc[`images.image_${i + 1}`] = g.out(g.add('LoadImage', { image: file }, `Ảnh ${i + 1}`)); });
  }
  const encode = g.add('TextEncodeQwenImage21', enc, 'Prompt');
  const batch = Math.max(1, Math.min(8, Number(n) || 1));
  let latent;
  if (images.length) {
    latent = g.out(encode, 2);
    if (batch > 1) latent = g.out(g.add('RepeatLatentBatch', { samples: latent, amount: batch }, 'Batch size'));
  } else {
    latent = g.out(g.add('EmptyLatentImage', { width, height, batch_size: batch }));
  }
  const guider = g.add('CFGGuider', { model: g.out(cache), positive: g.out(encode, 0), negative: g.out(encode, 1), cfg: 1 });
  const sampler = g.add('KSamplerSelect', { sampler_name: 'euler' });
  const sigmas = turbo
    ? g.add('ManualSigmas', { sigmas: QWEN21_TURBO_SIGMAS }, 'Lịch Turbo 8 bước')
    : g.add('BasicScheduler', { model: g.out(cache), scheduler: 'simple', steps: 25, denoise: 1 });
  const noise = g.add('RandomNoise', { noise_seed: seed });
  const sample = g.add('SamplerCustomAdvanced', { noise: g.out(noise), guider: g.out(guider), sampler: g.out(sampler), sigmas: g.out(sigmas), latent_image: latent });
  const dec = g.add('VAEDecode', { samples: g.out(sample), vae: g.out(vae) });
  g.add('SaveImage', { images: g.out(dec), filename_prefix: filenamePrefix });
  return g.nodes;
}
