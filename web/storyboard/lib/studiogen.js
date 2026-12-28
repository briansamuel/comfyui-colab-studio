// Studio: sân chơi tạo ảnh / video tự do — danh mục model, tham số, dựng request cho từng nhà cung cấp.
// Không đụng chrome.* để chạy được trong node --test.
//
// Negative prompt (usesNegative) theo bằng chứng trong đồ thị / API, không đoán:
// - Krea2 Turbo: KSampler cfg 1 + ConditioningZeroOut -> negative không có tác dụng -> ẩn.
// - Qwen Edit: Lightning (cfg 1) bỏ qua negative; tắt Lightning (40 bước, cfg 4) thì negative có tác dụng.
// - MiniMax H3: workflow dùng BasicGuider (chỉ một conditioning), MiniMaxH3ReferenceToVideo không có ô negative -> ẩn.
// - WiRouter (OpenAI /images): API không có negative -> ẩn.
// - PlenX: chỉ hiện khi /models của model đó khai báo negative_prompt.
import { buildImageUpscalePrompt, buildVideoUpscalePrompt } from './upscale.js';
import { mergeLoras, parseLoraTags } from './loratags.js';
import { buildKrea2Prompt, buildQwen21Prompt, buildQwenEditPrompt, krea2Size } from './imagegen.js';
import { ASPECTS, DURATION_MAX, DURATION_MIN, MAX_IMAGES, MEGAPIXELS, resolutionFor } from './model.js';
import { buildVideoBody } from './plenx.js';
import { uid } from './util.js';
import { buildScenePrompt } from './workflow.js';

export const STUDIO_HISTORY_MAX = 50;
const SHORT_ASPECTS = ['1:1', '3:4', '4:3', '9:16', '16:9', '2:3', '3:2', '21:9'];
const PLENX_ASPECTS = ['16:9', '9:16', '1:1', '4:3', '3:4', '21:9'];

const opt = (value, label = String(value)) => ({ value: String(value), label });
const select = (key, label, options, def, hint) => ({ key, label, kind: 'select', options: options.map((o) => (typeof o === 'object' ? o : opt(o))), default: def, hint });
const check = (key, label, def, hint) => ({ key, label, kind: 'check', default: def, hint });
const number = (key, label, def, min, max, hint) => ({ key, label, kind: 'number', default: def, min, max, hint });
const REF_SIZES = [
  { value: 'max', label: 'max — cạnh ngắn 2048px, giữ mặt tốt nhất, chậm' },
  { value: 'match', label: 'match — theo cỡ video, nhanh hơn' },
];
const SEED = { key: 'seed', label: 'Seed', kind: 'seed', default: null, hint: 'trống = ngẫu nhiên' };

const COMFY_IMAGE = [
  {
    id: 'krea2', label: 'ComfyUI · Krea2 Turbo', type: 'image', provider: 'comfy', engine: 'krea2', negative: false,
    refs: { min: 0, max: 0 },
    note: 'Chữ → ảnh, 8 bước trên GPU Colab. Không dùng Negative (cfg 1).',
    fields: [
      select('aspect', 'Tỉ lệ', SHORT_ASPECTS, '1:1'),
      number('n', 'Batch size', 1, 1, 8, 'số ảnh trong một lượt'),
      { key: 'style', label: 'Phong cách (LoRA Krea2)', kind: 'lora', match: 'krea2', default: '', hint: 'trigger word tự thêm' },
      { key: 'loras', label: 'LoRA', kind: 'loras', default: [], include: ['krea2'], hint: 'thêm được bằng <lora:tên:độ_mạnh> trong prompt' },
      SEED,
    ],
  },
  {
    id: 'qwen21', label: 'ComfyUI · Qwen Image 2.1', type: 'image', provider: 'comfy', engine: 'qwen21', negative: false,
    refs: { min: 0, max: 10 },
    note: 'Một model cho cả tạo ảnh và sửa ảnh: không có ảnh đầu vào = tạo ảnh theo tỉ lệ; có 1–10 ảnh = sửa ảnh (khung theo ảnh). Turbo 8 bước, cfg 1.',
    fields: [
      select('aspect', 'Tỉ lệ (khi tạo ảnh)', SHORT_ASPECTS, '1:1'),
      number('n', 'Batch size', 1, 1, 8, 'số ảnh trong một lượt'),
      check('turbo', 'Turbo 8 bước (nhanh)', true, 'tắt: 25 bước'),
      { key: 'loras', label: 'LoRA', kind: 'loras', default: [], exclude: ['qwen_image_2.1_turbo'], prefer: ['qwen'], hint: 'thêm được bằng <lora:tên:độ_mạnh>; Turbo LoRA tự gắn khi bật Turbo; LoRA của Qwen Edit 2511 không dùng được cho 2.1' },
      SEED,
    ],
  },
  {
    id: 'qwenedit', label: 'ComfyUI · Qwen Edit 2511', type: 'image', provider: 'comfy', engine: 'qwenedit', negative: 'no-lightning',
    refs: { min: 1, max: 3 },
    note: 'Sửa ảnh theo lệnh: 1–3 ảnh đầu vào, ảnh 1 quyết định khung. Negative chỉ có tác dụng khi tắt Lightning.',
    fields: [
      check('lightning', 'Lightning 4 bước (nhanh)', true, 'tắt: 40 bước, cfg 4, dùng được Negative'),
      number('n', 'Batch size', 1, 1, 8, 'số ảnh trong một lượt'),
      { key: 'loras', label: 'LoRA', kind: 'loras', default: [], exclude: ['qwen-image-edit-2511-lightning'], prefer: ['qwen'], hint: 'thêm được bằng <lora:tên:độ_mạnh>; Lightning LoRA tự gắn khi bật Lightning; LoRA của Qwen Image 2.1 không dùng được cho 2511' },
      SEED,
    ],
  },
];

const COMFY_VIDEO = [
  {
    id: 'h3', label: 'ComfyUI · MiniMax H3', type: 'video', provider: 'comfy', engine: 'h3', negative: false,
    refs: { min: 0, max: MAX_IMAGES },
    note: 'Video tham chiếu ảnh trên GPU Colab. Gọi ảnh bằng <Picture 1>, <Picture 2>… trong prompt.',
    fields: [
      number('durationSec', 'Thời lượng (giây)', 5, DURATION_MIN, DURATION_MAX),
      select('aspect', 'Tỉ lệ', ASPECTS, '16:9 (Widescreen)'),
      select('megapixels', 'Megapixel', MEGAPIXELS, 0.8),
      check('lightning', 'Lightning 4 bước (nhanh)', false),
      select('refImageSize', 'Cỡ ảnh tham chiếu', REF_SIZES, 'max'),
      { key: 'loras', label: 'LoRA', kind: 'loras', default: [], exclude: ['krea2', 'qwen'], hint: 'thêm được bằng <lora:tên:độ_mạnh> trong prompt' },
      SEED,
    ],
  },
];

const hasNegativeKey = (v) => {
  if (!v) return false;
  if (Array.isArray(v)) return v.some((x) => (typeof x === 'string' ? x === 'negative_prompt' : x?.name === 'negative_prompt' || x?.key === 'negative_prompt'));
  if (typeof v === 'object') return 'negative_prompt' in v;
  return false;
};

/** Thông tin một model từ PlenX /models (kind 'image' | 'video'). Negative chỉ khi API khai báo. */
export function plenxModelInfo(m, kind) {
  const usesNegative = m?.supports_negative_prompt === true || m?.negative_prompt === true
    || ['parameters', 'params', 'supported_params', 'supported_parameters', 'inputs', 'fields', 'capabilities'].some((k) => hasNegativeKey(m?.[k]));
  const n = Number(m?.max_references ?? m?.max_reference_images);
  const list = (...keys) => keys.map((k) => m?.[k]).find((v) => Array.isArray(v) && v.length) || null;
  return {
    id: String(m?.id || ''),
    name: m?.name || m?.id || '',
    kind,
    usesNegative,
    maxRefs: Number.isFinite(n) ? n : null,
    resolutions: list('resolutions', 'supported_resolutions'),
    aspects: list('aspect_ratios', 'supported_aspect_ratios'),
  };
}

function plenxImageModel(info) {
  const res = info.resolutions || ['1k', '2k', '4k'];
  return {
    id: `plenx-image:${info.id}`, plenxModel: info.id, label: `PlenX · ${info.name || '(model mặc định)'}`, type: 'image', provider: 'plenx',
    negative: !!info.usesNegative, refs: { min: 0, max: info.maxRefs ?? 8 },
    note: 'Ảnh cloud PlenX (trừ credit).',
    fields: [
      select('aspect', 'Tỉ lệ', info.aspects || SHORT_ASPECTS.slice(0, 5), '1:1'),
      select('resolution', 'Độ phân giải', [opt('', '(mặc định)'), ...res.map((r) => opt(r))], ''),
    ],
  };
}

function plenxVideoModel(info, settings = {}) {
  const res = info.resolutions || ['720p', '1080p'];
  return {
    id: `plenx-video:${info.id}`, plenxModel: info.id, label: `PlenX · ${info.name || info.id}`, type: 'video', provider: 'plenx',
    negative: !!info.usesNegative, refs: { min: 0, max: info.maxRefs ?? MAX_IMAGES },
    note: 'Video cloud PlenX (credit theo giây). Gọi ảnh bằng <Picture 1>… (tự đổi sang <IMAGE_1>).',
    fields: [
      number('durationSec', 'Thời lượng (giây)', 5, 4, 15),
      select('aspect', 'Tỉ lệ', info.aspects || PLENX_ASPECTS, '16:9'),
      select('resolution', 'Độ phân giải', res, res.includes(settings.resolution) ? settings.resolution : res[0]),
      check('generateAudio', 'Tạo âm thanh kèm video', settings.generateAudio !== false),
    ],
  };
}

function wirouterModel(settings = {}) {
  return {
    id: 'wirouter', label: `WiRouter · ${settings.imageModel || 'gpt-image-2'}`, type: 'image', provider: 'wirouter', negative: false,
    wirouterModel: settings.imageModel || 'gpt-image-2',
    refs: { min: 0, max: 4 },
    note: 'OpenAI Images qua WiRouter; có ảnh tham chiếu thì dùng /images/edits. Không có Negative.',
    fields: [
      select('size', 'Kích thước', ['1024x1024', '1024x1536', '1536x1024'], '1024x1024'),
      select('n', 'Số ảnh', [1, 2, 4], 1),
    ],
  };
}

/**
 * Danh mục model theo loại. plenx: {image:[info], video:[info]} từ plenxModelInfo, hoặc null khi chưa tải được —
 * khi đó dùng model PlenX đã lưu ở Kết nối API. settings: st.settings.providers.
 */
export function studioModels({ type, plenx, settings = {} } = {}) {
  const ps = settings.plenx || {};
  const images = plenx?.image?.length ? plenx.image : [plenxModelInfo({ id: ps.imageModel || '', name: ps.imageModel || '' }, 'image')];
  const videos = plenx?.video?.length ? plenx.video : [plenxModelInfo({ id: ps.videoModel || 'seedance-2.0' }, 'video')];
  const all = [
    ...COMFY_IMAGE, wirouterModel(settings.wirouter), ...images.map(plenxImageModel),
    ...COMFY_VIDEO, ...videos.map((i) => plenxVideoModel(i, ps)),
  ];
  return type ? all.filter((m) => m.type === type) : all;
}

export const findModel = (models, id) => models.find((m) => m.id === id) || null;

/** Upscale: không hiện trong danh sách model, chỉ gọi từ nút "Upscale" trên thẻ kết quả. */
export const UPSCALE_MODELS = [
  {
    id: 'upscale-image', label: 'ComfyUI · Upscale ảnh (Real-ESRGAN)', type: 'image', provider: 'comfy', engine: 'upscale-image', negative: false, hidden: true,
    refs: { min: 1, max: 1 },
    fields: [select('factor', 'Hệ số', [1.5, 2, 3, 4], 2)],
  },
  {
    id: 'upscale-video', label: 'ComfyUI · Upscale video (SeedVR2)', type: 'video', provider: 'comfy', engine: 'upscale-video', negative: false, hidden: true,
    refs: { min: 1, max: 1 },
    fields: [select('multiplier', 'Hệ số', [1.5, 2], 2), select('color', 'Chỉnh màu', ['lab', 'wavelet', 'adain', 'none'], 'lab')],
  },
];

/** File thứ i của một kết quả Studio -> yêu cầu upscale (gửi qua studio:gen). viewUrl(out) cho video nằm ở output. */
export function upscaleRequest(entry, i, { factor = 2, viewUrl }) {
  const f = entry?.files?.[i];
  if (!f) return null;
  const video = entry.type === 'video';
  const ref = f.src || (f.out ? viewUrl(f.out) : null);
  if (!ref) return null;
  const name = f.out?.filename || String(f.src).split(/[/?]/).filter(Boolean).pop();
  return {
    type: video ? 'video' : 'image',
    modelId: video ? 'upscale-video' : 'upscale-image',
    prompt: `Upscale ×${factor} · ${name}`,
    params: video ? { multiplier: factor } : { factor },
    refs: [ref],
  };
}

/** PlenX /models -> {image, video} cho Studio. Video chỉ lấy model chạy qua /generate/video-omni (endpoint ta gọi). */
export function plenxStudioInfo(modelsJson) {
  return {
    image: (modelsJson?.image_models || []).filter((m) => m?.id).map((m) => plenxModelInfo(m, 'image')),
    video: (modelsJson?.video_models || [])
      .filter((m) => m?.id && JSON.stringify(m.endpoints || m.endpoint || '').includes('video-omni'))
      .map((m) => plenxModelInfo(m, 'video')),
  };
}

/**
 * Model theo id. Model PlenX không có trong danh sách (chưa tải được /models) vẫn dựng lại được,
 * nhưng không có thông tin negative -> coi như không dùng negative.
 */
export function resolveModel({ type, modelId, plenx = null, settings = {} } = {}) {
  const hit = findModel(studioModels({ type, plenx, settings }), modelId) || UPSCALE_MODELS.find((m) => m.id === modelId && m.type === type);
  if (hit) return hit;
  const m = String(modelId || '').match(/^plenx-(image|video):(.+)$/);
  if (!m || m[1] !== type) return null;
  const info = plenxModelInfo({ id: m[2] }, type);
  return findModel(studioModels({ type, plenx: { image: [info], video: [info] }, settings }), modelId);
}

const toBool = (v) => (typeof v === 'string' ? v === 'true' || v === 'on' : !!v);

/** Tham số đủ: mặc định của model + giá trị người dùng, đúng kiểu. */
export function resolveParams(model, params = {}) {
  const out = {};
  for (const f of model.fields || []) {
    const v = params[f.key];
    const has = v !== undefined && v !== null;
    if (f.kind === 'check') out[f.key] = has ? toBool(v) : f.default;
    else if (f.kind === 'seed') {
      const n = Number(v);
      out.seed = has && String(v).trim() !== '' && Number.isFinite(n) ? Math.max(0, Math.floor(n)) : null;
    } else if (f.kind === 'loras') {
      out.loras = (Array.isArray(v) ? v : [])
        .filter((l) => String(l?.name || '').trim())
        .map((l) => {
          const n = Number(l.strength ?? 1);
          return { name: String(l.name).trim(), strength: Number.isFinite(n) ? Math.min(100, Math.max(-100, n)) : 1, enabled: l.enabled !== false };
        });
    } else if (f.kind === 'number') {
      const n = Number(has ? v : f.default);
      out[f.key] = Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, Number.isFinite(n) ? n : f.default));
    } else {
      const raw = has ? v : f.default;
      // Lựa chọn số (số ảnh, megapixel) giữ kiểu số như mặc định.
      out[f.key] = typeof f.default === 'number' ? Number(raw) : String(raw ?? '');
    }
  }
  return out;
}

/** Model này có dùng negative với các tham số này không. */
export function usesNegative(model, params = {}) {
  if (!model) return false;
  if (model.negative === 'no-lightning') return !resolveParams(model, params).lightning;
  return model.negative === true;
}

/** Lỗi trước khi gửi (chuỗi tiếng Việt). */
export function validateStudio(model, { prompt, refs = [] } = {}, { loras: available = null } = {}) {
  const errs = [];
  if (!model) return ['Chưa chọn model'];
  if (!String(prompt || '').trim()) errs.push('Prompt đang trống');
  const { min, max } = model.refs || { min: 0, max: 0 };
  if (refs.length && max === 0) errs.push(`${model.label} không nhận ảnh đầu vào — bỏ ảnh đã chọn`);
  else if (refs.length < min) errs.push(`${model.label} cần ít nhất ${min} ảnh đầu vào`);
  else if (refs.length > max) errs.push(`${model.label} nhận tối đa ${max} ảnh đầu vào`);
  // <Picture N> / <Audio N> phải có ảnh / audio tương ứng (Studio chưa có audio đầu vào).
  const top = (re) => Math.max(0, ...[...String(prompt || '').matchAll(re)].map((m) => Number(m[1])));
  const pic = top(/<Picture (\d+)>/g);
  if (pic > Math.min(refs.length, max)) errs.push(`Prompt gọi <Picture ${pic}> nhưng mới có ${Math.min(refs.length, max)} ảnh đầu vào — thêm ảnh hoặc sửa prompt`);
  const tags = parseLoraTags(prompt, available);
  if (tags.loras.length + tags.unknown.length && model.provider !== 'comfy') errs.push(`${model.label} không dùng LoRA — bỏ <lora:…> khỏi prompt`);
  else if (available && tags.unknown.length) errs.push(`Server không có LoRA: ${tags.unknown.join(', ')}`);
  const aud = top(/<Audio (\d+)>/g);
  if (aud) errs.push(`Prompt gọi <Audio ${aud}> nhưng Studio chưa nhận audio đầu vào`);
  return errs;
}

/** Cảnh báo (không chặn): chữ trong prompt mâu thuẫn với tỉ lệ / thời lượng đang chọn. */
export function studioWarnings(model, { prompt = '', params = {} } = {}) {
  if (!model) return [];
  const p = resolveParams(model, params);
  const text = String(prompt);
  const out = [];
  const chosen = String(p.aspect || '').split(' ')[0];
  const said = [...new Set([...text.matchAll(/\b(\d{1,2}:\d{1,2})\b/g)].map((m) => m[1]))];
  if (chosen && said.length && !said.includes(chosen)) out.push(`Prompt ghi ${said.join(', ')} nhưng tỉ lệ đang chọn là ${chosen}`);
  if (p.durationSec) {
    const secs = [...text.matchAll(/\b(\d{1,2})[ -]?(?:seconds?|secs?|giây)(?!\p{L})/giu)].map((m) => Number(m[1]));
    const longest = Math.max(0, ...secs);
    if (longest && longest !== p.durationSec) out.push(`Prompt ghi ${longest} giây nhưng thời lượng đang chọn là ${p.durationSec} giây`);
  }
  return out;
}

/** Nơi cần đặt ảnh đầu vào: 'comfy' (input ComfyUI), 'plenx' (URL công khai), 'blob' (gửi file lên WiRouter). */
export const refTarget = (model) => (model.provider === 'comfy' ? 'comfy' : model.provider === 'plenx' ? 'plenx' : 'blob');

/** Độ phân giải dự kiến để hiện khi chưa có file. */
export function expectedSize(model, params = {}) {
  const p = resolveParams(model, params);
  if (model.engine === 'krea2') {
    const s = krea2Size(p.aspect);
    return `${s.width}×${s.height}`;
  }
  if (model.engine === 'h3') {
    const r = resolutionFor(p.aspect, p.megapixels);
    return `≈${r.w}×${r.h}`;
  }
  if (model.provider === 'wirouter') return p.size ? p.size.replace('x', '×') : null;
  if (model.provider === 'plenx') return p.resolution || null;
  return null;
}

/**
 * Form -> việc cần gửi. refs: ảnh đầu vào ĐÃ đặt đúng nơi (refTarget). ctx: { template (workflow H3), rand, prefix }.
 * Trả { kind: 'comfy', api } | { kind: 'plenx-image' | 'plenx-video', body } | { kind: 'wirouter', req }, kèm media, seed.
 */
export function buildStudioJob(model, { prompt, negative = '', params = {}, refs = [] } = {}, { template, rand = Math.random, prefix = 'storyboard/studio/gen', loras: available = null } = {}) {
  const p = resolveParams(model, params);
  // <lora:tên:độ_mạnh> trong prompt: chỉ ComfyUI dùng LoRA; tag luôn được gỡ khỏi chữ gửi đi.
  const tags = parseLoraTags(String(prompt || ''), model.provider === 'comfy' ? available : null);
  if (model.provider === 'comfy' && tags.unknown.length) throw new Error(`Server không có LoRA: ${tags.unknown.join(', ')}`);
  const userLoras = mergeLoras(p.loras || [], model.provider === 'comfy' ? tags.loras : []);
  const text = tags.text.trim();
  const neg = usesNegative(model, p) ? String(negative || '').trim() : '';
  const seed = model.fields?.some((f) => f.kind === 'seed') ? (p.seed ?? Math.floor(rand() * 1e15)) : null;
  const media = model.type;
  if (model.engine === 'upscale-image') {
    return { kind: 'comfy', media, seed, api: buildImageUpscalePrompt({ image: refs[0], factor: Number(p.factor) || 2, filenamePrefix: prefix }) };
  }
  if (model.engine === 'upscale-video') {
    return { kind: 'comfy', media, seed, api: buildVideoUpscalePrompt({ video: refs[0], multiplier: Number(p.multiplier) || 2, color: p.color || 'lab', filenamePrefix: prefix }) };
  }
  if (model.engine === 'krea2') {
    const { width, height } = krea2Size(p.aspect);
    const api = buildKrea2Prompt({ prompt: text, width, height, seed, n: p.n || 1, loras: mergeLoras(p.style ? [{ name: p.style, strength: 1, enabled: true }] : [], userLoras), filenamePrefix: prefix });
    return { kind: 'comfy', media, seed, api };
  }
  if (model.engine === 'qwen21') {
    const { width, height } = krea2Size(p.aspect);
    const api = buildQwen21Prompt({ prompt: text, images: refs, width, height, seed, n: p.n || 1, turbo: p.turbo, loras: userLoras, filenamePrefix: prefix });
    return { kind: 'comfy', media, seed, api };
  }
  if (model.engine === 'qwenedit') {
    const api = buildQwenEditPrompt({ prompt: text, negative: neg, images: refs, seed, lightning: p.lightning, n: p.n || 1, loras: userLoras, filenamePrefix: prefix });
    return { kind: 'comfy', media, seed, api };
  }
  if (model.engine === 'h3') {
    if (!template) throw new Error('Thiếu workflow MiniMax H3');
    const job = {
      prompt: text, images: refs, audios: [], loras: userLoras, durationSec: p.durationSec, aspect: p.aspect, seed,
      lightning: p.lightning, refImageSize: p.refImageSize === 'match' ? 'match' : 'max', megapixels: p.megapixels, filenamePrefix: prefix,
    };
    return { kind: 'comfy', media, seed, api: buildScenePrompt(template, job) };
  }
  if (model.provider === 'wirouter') {
    return { kind: 'wirouter', media, seed, req: { model: model.wirouterModel, prompt: text, n: p.n || 1, size: p.size } };
  }
  if (model.provider === 'plenx' && media === 'image') {
    const body = { prompt: text };
    if (model.plenxModel) body.model = model.plenxModel;
    body.aspect_ratio = p.aspect;
    if (p.resolution) body.resolution = p.resolution;
    if (refs.length) body.references_urls = refs;
    if (neg) body.negative_prompt = neg;
    return { kind: 'plenx-image', media, seed, body };
  }
  if (model.provider === 'plenx') {
    const job = { prompt: text, images: refs, audios: [], durationSec: p.durationSec, aspect: p.aspect, resolution: p.resolution };
    const urls = Object.fromEntries(refs.map((r) => [r, r]));
    const body = buildVideoBody(job, urls, { model: model.plenxModel, generateAudio: p.generateAudio });
    if (neg) body.negative_prompt = neg;
    return { kind: 'plenx-video', media, seed, body };
  }
  throw new Error(`Model không hỗ trợ: ${model.id}`);
}

const ACTIVE = new Set(['queued', 'running']);

/** Mục lịch sử mới (chưa gửi). */
export function makeStudioEntry(model, { prompt, negative = '', params = {}, refs = [] } = {}, now = Date.now()) {
  const p = resolveParams(model, params);
  return {
    id: uid(),
    type: model.type,
    model: model.id,
    modelLabel: model.label,
    provider: model.provider,
    prompt: String(prompt || '').trim(),
    negative: usesNegative(model, p) ? String(negative || '').trim() : '',
    params: p,
    refs: [...refs],
    expected: expectedSize(model, p),
    status: 'queued',
    progress: 0,
    promptId: null,
    files: [],
    error: null,
    createdAt: now,
    startedAt: null,
    finishedAt: null,
  };
}

/** Thêm vào đầu lịch sử, giữ tối đa max mục. */
export const pushHistory = (history, entry, max = STUDIO_HISTORY_MAX) => [entry, ...(history || [])].slice(0, max);

/**
 * Service worker vừa khởi động lại: mục đang chạy chưa có mã job trên server (đang upload, WiRouter chờ trả lời)
 * đã chết theo SW cũ -> lỗi. Mục đã có promptId vẫn theo dõi tiếp được.
 */
export function sweepInterrupted(history, now = Date.now()) {
  return (history || []).map((e) => (ACTIVE.has(e.status) && !e.promptId
    ? { ...e, status: 'error', error: 'Bị gián đoạn (extension khởi động lại) — hãy tạo lại', finishedAt: now }
    : e));
}

/** Thêm ảnh đã chọn vào danh sách ảnh đầu vào: giữ thứ tự chọn, bỏ trùng, dừng ở giới hạn của model. */
export function addRefs(refs, picked, max) {
  const out = [...refs];
  let dropped = 0;
  for (const f of picked) {
    if (out.includes(f)) continue;
    if (out.length >= max) dropped++;
    else out.push(f);
  }
  return { refs: out, dropped };
}

/** Đổi chỗ một ảnh đầu vào (số <Picture N> đi theo thứ tự mới); chỉ số sai thì giữ nguyên. */
export function moveRef(refs, from, to) {
  if (from === to || from < 0 || to < 0 || from >= refs.length || to >= refs.length) return [...refs];
  const out = [...refs];
  const [f] = out.splice(from, 1);
  out.splice(to, 0, f);
  return out;
}

/** Seed cho từng lượt của batch count: seed cố định thì tăng dần, ngẫu nhiên thì mỗi lượt tự chọn (null). */
export function batchSeeds(seed, count) {
  const n = Math.max(1, Math.min(16, Math.floor(Number(count) || 1)));
  return Array.from({ length: n }, (_, i) => (seed == null ? null : seed + i));
}

/** LoRA trên server hợp với một ô LoRA: include / exclude theo chuỗi con (không phân biệt hoa thường), prefer đưa lên đầu. */
export function loraOptions(field, all = []) {
  const has = (n, list) => (list || []).some((x) => n.toLowerCase().includes(x.toLowerCase()));
  const ok = all.filter((n) => (!field.include || has(n, field.include)) && !has(n, field.exclude));
  if (!field.prefer) return ok;
  return [...ok.filter((n) => has(n, field.prefer)), ...ok.filter((n) => !has(n, field.prefer))];
}
