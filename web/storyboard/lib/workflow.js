// Workflow ComfyUI: chuyển định dạng UI -> API, tìm node chủ chốt, dựng prompt cho một cảnh / cho ghép phim.

const NOTE_TYPES = new Set(['MarkdownNote', 'Note']);
// Khoá chỉ có trên giao diện, server không nhận.
const UI_ONLY_KEYS = new Set(['control_after_generate', 'upload']);

export function uiToApi(ui) {
  const keep = new Map();
  for (const n of ui.nodes) {
    if (NOTE_TYPES.has(n.type) || n.mode === 2 || n.mode === 4) continue;
    keep.set(n.id, n);
  }
  const links = new Map((ui.links || []).map((l) => [l[0], l]));
  const api = {};
  for (const n of keep.values()) {
    const inputs = {};
    for (const [k, v] of Object.entries(n.widgets_values_named || {})) if (!UI_ONLY_KEYS.has(k)) inputs[k] = v;
    for (const inp of n.inputs || []) {
      if (inp.link == null) continue;
      const l = links.get(inp.link);
      if (!l || !keep.has(l[1])) {
        delete inputs[inp.name];
        continue;
      }
      inputs[inp.name] = [String(l[1]), l[2]];
    }
    api[String(n.id)] = { class_type: n.type, inputs, _meta: { title: n.title || n.type } };
  }
  return api;
}

const isLink = (v) => Array.isArray(v) && v.length === 2 && typeof v[0] === 'string';

/** Template dạng UI (nodes + links) hoặc dạng API ({id: {class_type, inputs}}) → bản API mới (không sửa template gốc). */
export const toApi = (tpl) => (Array.isArray(tpl?.nodes) ? uiToApi(tpl) : structuredClone(tpl));

export function findRoles(api) {
  const entries = Object.entries(api);
  const find = (type, titleRe) => entries.find(([, n]) => n.class_type === type && (!titleRe || titleRe.test(n._meta?.title || '')))?.[0];
  const one = (type, titleRe) => {
    const hit = find(type, titleRe);
    if (!hit) throw new Error(`Workflow thiếu node ${type}${titleRe ? ` (${titleRe.source})` : ''}`);
    return hit;
  };
  const ref = one('MiniMaxH3ReferenceToVideo');
  const promptLink = api[ref].inputs.prompt;
  if (!isLink(promptLink)) throw new Error('Workflow thiếu node nhập prompt nối vào MiniMaxH3ReferenceToVideo');
  // Điểm nối chuỗi LoRA của cảnh: BasicGuider (sampler thường) hoặc ModelAttentionBackend (FastH3: LoRA → attention → SelfLift)
  const guider = find('BasicGuider') || find('ModelAttentionBackend');
  if (!guider) throw new Error('Workflow thiếu node BasicGuider');
  // Seed: RandomNoise (sampler thường) hoặc chính SelfLiftH3Sampler
  const noise = find('RandomNoise') || find('SelfLiftH3Sampler');
  if (!noise) throw new Error('Workflow thiếu node RandomNoise');

  // Đi ngược từ guider qua chuỗi LoRA người dùng tới node gốc (Switch Lightning).
  const userLoras = [];
  let cur = api[guider].inputs.model;
  if (!isLink(cur)) throw new Error(`Workflow: ${api[guider].class_type} chưa nối model`);
  while (api[cur[0]]?.class_type === 'LoraLoaderModelOnly') {
    userLoras.unshift(cur[0]);
    cur = api[cur[0]].inputs.model;
    if (!isLink(cur)) throw new Error('Workflow: LoRA chưa nối model');
  }

  const loadImages = Object.entries(api[ref].inputs)
    .filter(([k, v]) => k.startsWith('ref_images.') && isLink(v))
    .map(([, v]) => v[0]);

  return {
    ref,
    prompt: promptLink[0],
    duration: one('PrimitiveFloat', /Duration/i),
    resolution: one('ResolutionSelector'),
    noise,
    seedKey: api[noise].class_type === 'RandomNoise' ? 'noise_seed' : 'seed',
    lightning: one('PrimitiveBoolean', /Lightning/i),
    save: one('SaveVideo'),
    guider,
    chainBase: cur[0],
    userLoras,
    loadImages,
  };
}

function idMaker(api) {
  let next = Math.max(0, ...Object.keys(api).map(Number).filter(Number.isFinite)) + 1;
  return () => String(next++);
}

export function buildScenePrompt(ui, job) {
  const api = toApi(ui);
  const r = findRoles(api);
  const newId = idMaker(api);
  const ref = api[r.ref].inputs;

  // Ảnh / audio tham chiếu: xoá cái cũ, sinh lại theo đúng thứ tự.
  for (const id of r.loadImages) delete api[id];
  for (const k of Object.keys(ref)) if (k.startsWith('ref_images.') || k.startsWith('ref_audios.')) delete ref[k];
  job.images.forEach((file, k) => {
    const id = newId();
    api[id] = { class_type: 'LoadImage', inputs: { image: file }, _meta: { title: `Ref Picture ${k + 1}` } };
    ref[`ref_images.ref_image_${k}`] = [id, 0];
  });
  job.audios.forEach((file, k) => {
    const id = newId();
    api[id] = { class_type: 'LoadAudio', inputs: { audio: file }, _meta: { title: `Ref Audio ${k + 1}` } };
    ref[`ref_audios.ref_audio_${k}`] = [id, 0];
  });

  // Chuỗi LoRA của cảnh, chèn giữa Switch Lightning và BasicGuider.
  for (const id of r.userLoras) delete api[id];
  let prev = [r.chainBase, 0];
  for (const l of job.loras.filter((x) => x.enabled !== false)) {
    const id = newId();
    api[id] = {
      class_type: 'LoraLoaderModelOnly',
      inputs: { model: prev, lora_name: l.name, strength_model: l.strength },
      _meta: { title: `LoRA ${l.name}` },
    };
    prev = [id, 0];
  }
  api[r.guider].inputs.model = prev;

  api[r.prompt].inputs.value = job.prompt;
  api[r.duration].inputs.value = job.durationSec;
  api[r.resolution].inputs.aspect_ratio = job.aspect;
  if (job.megapixels != null) api[r.resolution].inputs.megapixels = job.megapixels;
  api[r.noise].inputs[r.seedKey] = job.seed;
  api[r.lightning].inputs.value = job.lightning;
  ref.ref_image_size = job.refImageSize;
  api[r.save].inputs.filename_prefix = job.filenamePrefix;
  return api;
}

export function buildConcatPrompt(files, filenamePrefix) {
  const api = {};
  let n = 1;
  const concat = { class_type: 'ConcatenateVideo', inputs: { codec: 'auto' }, _meta: { title: 'Ghép phim' } };
  files.forEach((file, k) => {
    const id = String(n++);
    api[id] = { class_type: 'LoadVideo', inputs: { file }, _meta: { title: `Cảnh ${k + 1}` } };
    concat.inputs[`videos.video${k}`] = [id, 0];
  });
  const cid = String(n++);
  api[cid] = concat;
  api[String(n++)] = {
    class_type: 'SaveVideo',
    inputs: { video: [cid, 0], filename_prefix: filenamePrefix, format: 'auto', 'format.codec': 'auto', codec: 'auto' },
    _meta: { title: 'Lưu phim' },
  };
  return api;
}

// ---------- FastH3 Omni (FastVideo) + SelfLift ----------
export const FAST_H3_NODES = ['SelfLiftH3Sampler', 'BlockSparseAttention', 'ModelAttentionBackend', 'UNETLoader', 'VAELoader'];
const optionsOf = (info, type, field) => {
  const def = info?.[type]?.input?.required?.[field] || info?.[type]?.input?.optional?.[field] || [];
  return Array.isArray(def[0]) ? def[0] : def[1]?.options || [];
};

/**
 * Template FastH3 khớp với server: chọn checkpoint FastH3, VAE video, latent upscaler đang có.
 * info: object_info của FAST_H3_NODES. Server thiếu node SelfLift / sparse attention / checkpoint FastH3 → null (dùng template cũ).
 */
export function tuneFastTemplate(tpl, info) {
  if (!FAST_H3_NODES.slice(0, 3).every((t) => info?.[t])) return null;
  const unets = optionsOf(info, 'UNETLoader', 'unet_name');
  const want = 'fasth3_omniref_8step_pruned_int8_convrot.safetensors';
  const unet = unets.find((n) => n === want) || unets.find((n) => n.split('/').pop() === want)
    || unets.find((n) => /fast_?h3/i.test(n) && /omni|ref/i.test(n));
  if (!unet) return null;
  const api = toApi(tpl);
  const vaes = optionsOf(info, 'VAELoader', 'vae_name');
  const lifters = optionsOf(info, 'SelfLiftH3Sampler', 'upscaler_model').filter((n) => /h3/i.test(n));
  const lifter = lifters.find((n) => /fp16/i.test(n)) || lifters[0];
  for (const n of Object.values(api)) {
    if (n.class_type === 'UNETLoader') n.inputs.unet_name = unet;
    if (n.class_type === 'VAELoader' && /video/i.test(n.inputs.vae_name)) {
      n.inputs.vae_name = ['minimax_h3_video_vae_int8_convrot.safetensors', 'minimax_h3_video_vae_fp16.safetensors'].find((v) => vaes.includes(v)) || n.inputs.vae_name;
    }
    if (n.class_type === 'SelfLiftH3Sampler') {
      // Không có upscaler H3: SelfLift-zero (phóng nearest + chỉnh theo VAE), thông số tác giả khuyên
      Object.assign(n.inputs, lifter ? { upscaler_model: lifter, rho: 0, w_min: 0.5 } : { upscaler_model: 'none', rho: 0.6, w_min: 1 });
    }
  }
  return api;
}

/** Lấy khung hình cuối của một video (để cảnh sau nối tiếp): ImageFromBatch nhận chỉ số âm, -1 = khung cuối. */
export function buildLastFramePrompt(file, filenamePrefix) {
  return {
    1: { class_type: 'LoadVideo', inputs: { file }, _meta: { title: 'Clip cảnh trước' } },
    2: { class_type: 'GetVideoComponents', inputs: { video: ['1', 0] }, _meta: { title: 'Tách khung hình' } },
    3: { class_type: 'ImageFromBatch', inputs: { image: ['2', 0], batch_index: -1, length: 1 }, _meta: { title: 'Khung cuối' } },
    4: { class_type: 'SaveImage', inputs: { images: ['3', 0], filename_prefix: filenamePrefix }, _meta: { title: 'Lưu khung cuối' } },
  };
}

// ---------- Workflow không có widgets_values_named (lưu từ ComfyUI / notebook) ----------
const WIDGET_TYPES = new Set(['INT', 'FLOAT', 'STRING', 'BOOLEAN', 'COMBO', 'COMFY_DYNAMICCOMBO_V3']);
const CONTROL = new Set(['fixed', 'increment', 'decrement', 'randomize']);
const isWidget = (def) => Array.isArray(def) && (Array.isArray(def[0]) || WIDGET_TYPES.has(def[0])) && !def[1]?.forceInput;
const orderOf = (spec) => [
  ...(spec.input_order?.required || Object.keys(spec.input?.required || {})),
  ...(spec.input_order?.optional || Object.keys(spec.input?.optional || {})),
];
const defOf = (spec, name) => spec.input?.required?.[name] || spec.input?.optional?.[name];
const subOrder = (opt) => [...Object.keys(opt?.inputs?.required || {}), ...Object.keys(opt?.inputs?.optional || {})];
const subDef = (opt, name) => opt?.inputs?.required?.[name] || opt?.inputs?.optional?.[name];

/** Mức "lệch kiểu" của một giá trị so với khai báo input (0 = hợp). */
function mismatch(def, v) {
  const t = def[0];
  if (t === 'INT' || t === 'FLOAT') return typeof v === 'number' ? 0 : 1;
  if (t === 'BOOLEAN') return typeof v === 'boolean' ? 0 : 1;
  if (t === 'STRING') return typeof v === 'string' ? 0 : 1;
  const list = Array.isArray(t) ? t : def[1]?.options;
  if (Array.isArray(list) && list.length && typeof list[0] !== 'object') return list.includes(v) ? 0 : 0.5;
  if (t === 'COMFY_DYNAMICCOMBO_V3') return def[1]?.options?.some((o) => o.key === v) ? 0 : 1;
  return 0;
}

/** Ghép giá trị theo vị trí với tên input; skipLinked: bỏ qua input đã nối dây (không có giá trị trong danh sách). */
function mapPositional(node, spec, skipLinked) {
  const vals = [...(node.widgets_values || [])];
  const linked = new Set((node.inputs || []).filter((i) => i.link != null && i.widget).map((i) => i.widget.name || i.name));
  const named = {};
  let i = 0;
  let bad = 0;
  const take = (name, def) => {
    if (i >= vals.length) return;
    const v = vals[i++];
    bad += mismatch(def, v);
    named[name] = v;
    const opts = def[1] || {};
    if ((def[0] === 'INT' || def[0] === 'FLOAT') && (opts.control_after_generate || /seed/i.test(name)) && CONTROL.has(vals[i])) named.control_after_generate = vals[i++];
    if ((opts.image_upload || opts.video_upload || opts.audio_upload) && typeof vals[i] === 'string' && /^(image|video|audio)$/.test(vals[i])) named.upload = vals[i++];
    if (def[0] === 'COMFY_DYNAMICCOMBO_V3') {
      const opt = opts.options?.find((o) => o.key === v);
      for (const sub of subOrder(opt)) if (isWidget(subDef(opt, sub))) take(`${name}.${sub}`, subDef(opt, sub));
    }
  };
  for (const name of orderOf(spec)) {
    const def = defOf(spec, name);
    if (!isWidget(def)) continue;
    if (skipLinked && linked.has(name)) continue;
    take(name, def);
  }
  return { named, score: bad + (vals.length - i) };
}

/**
 * Thêm widgets_values_named cho node chỉ có widgets_values (theo vị trí), dùng object_info của server.
 * info: { [class_type]: { input, input_order } }. Trả bản sao, không sửa workflow gốc.
 */
export function withWidgetNames(ui, info) {
  return {
    ...ui,
    nodes: ui.nodes.map((n) => {
      const spec = info[n.type];
      if (n.widgets_values_named || !spec || !Array.isArray(n.widgets_values) || !n.widgets_values.length) return n;
      const a = mapPositional(n, spec, false);
      const b = mapPositional(n, spec, true);
      return { ...n, widgets_values_named: (b.score < a.score ? b : a).named };
    }),
  };
}

/** Loại node cần tra object_info để đặt tên giá trị. */
export const typesNeedingNames = (ui) => [...new Set(ui.nodes
  .filter((n) => !n.widgets_values_named && Array.isArray(n.widgets_values) && n.widgets_values.length && !NOTE_TYPES.has(n.type))
  .map((n) => n.type))];
