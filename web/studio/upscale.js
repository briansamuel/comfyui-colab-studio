// Tab Upscale: ảnh bằng model ESRGAN/SwinIR… (12 model của UPSCALER_PACK) · video bằng SeedVR2 · sửa mặt video H3 (Face Refine).
import {
  $, S, attempt, bindForm, compare, esc, handoff, icon, imageSlots, inputUrl, isVideo, onState, resultsPanel, seg,
  store, submit, switchBtn, takeHandoff, toInput, toast, viewUrl,
} from './common.js';

const KEY = 'cs_form_upscale';
const blank = () => ({
  mode: 'image', images: [], video: [], upscaler: '', factor: 2, multiplier: 2, color: 'lab', split: false, ckpt: '',
  refs: [], fprompt: '', denoise: 0.4, canvas: 768, select: 'largest_face', cuts: false, lipsync: true,
});
let f = { ...blank(), ...store.get(KEY, {}) };
let root, panel;
const save = () => store.set(KEY, f);
const FACE_SELECT = [['largest_face', 'Mặt to nhất'], ['centre_most', 'Giữa khung'], ['left_most', 'Bên trái'], ['right_most', 'Bên phải']];
const native = (name) => { const m = name.toLowerCase().match(/(?:x(\d)|(\d)x)/); return m ? +(m[1] || m[2]) : 4; };

function faceForm() {
  const fr = S.opt?.face_refine || {};
  const problems = !S.opt ? [] : !fr.nodes ? ['Chưa có node Face Refine: bật H3_FACE_REFINE ở Cell 1, chạy lại Cell 2–3.']
    : [!(fr.detectors || []).length && 'Chưa có model dò mặt face_yolov8m.pt: bật H3_FACE_REFINE ở Cell 1, chạy lại Cell 2.',
      !fr.model && 'Chưa có model H3 FL2VA: bật H3_FL2V ở Cell 1, chạy lại Cell 2.'].filter(Boolean);
  return `
  <section class="grp"><h3>Video vào <small>video H3 có mặt nhỏ, mờ, méo</small></h3>${imageSlots(f.video, { max: 1, key: 'video', video: true })}</section>
  <section class="grp"><h3>Ảnh nhân vật <small>ảnh đã dùng tạo video · tối đa 4</small></h3>${imageSlots(f.refs, { max: 4, key: 'refs', labels: f.refs.map((_, i) => `Picture ${i + 1}`) })}
    <span class="note">Picture 1 là người cần giữ mặt; ảnh 2–4 cho trang phục / góc khác (không bắt buộc).</span></section>
  <section class="grp"><label class="field"><span class="lbl">Prompt của video <small>dán đúng prompt đã tạo video</small></span>
    <textarea class="input prompt-box" rows="4" data-k="fprompt" placeholder="<Picture 1> walks along the beach, waves, soft wind, no speech.">${esc(f.fprompt)}</textarea></label></section>
  <section class="grp"><h3>Face Refine</h3>
    ${problems.map((p) => `<div class="err-box">${esc(p)}</div>`).join('')}
    <span class="lbl">Độ vẽ lại <small>mặt nhỏ dùng đủ mức này, mặt to giảm còn ~⅓</small></span>${seg('denoise', [[0.3, '0,3 · nhẹ'], [0.4, '0,4 · khuyên dùng'], [0.5, '0,5 · mạnh']], f.denoise)}
    <span class="lbl">Khung vẽ lại mặt</span>${seg('canvas', [[768, '≤ 768 · nét'], [512, '512 · nhanh, đỡ VRAM']], f.canvas)}
    <span class="lbl">Sửa mặt nào <small>chọn một lần cho mỗi cảnh, rồi bám theo người đó</small></span>${seg('select', FACE_SELECT, f.select, 2)}
    <div class="row"><span class="lbl" style="flex:1">Tách cảnh <small>video có cảnh cắt: chọn mặt lại ở mỗi cảnh</small></span>${switchBtn('cuts', f.cuts, 'Tách cảnh')}</div>
    <div class="row"><span class="lbl" style="flex:1">Giữ khẩu hình theo tiếng <small>tắt nếu video không có tiếng</small></span>${switchBtn('lipsync', f.lipsync, 'Giữ khẩu hình')}</div>
    ${f.lipsync && fr.nodes && fr.lipsync === false ? '<div class="warn-box">Chưa có node MiniMaxH3NativeAudioLock: chạy lại Cell 2–3. Tạm chạy không khoá tiếng.</div>' : ''}
    <span class="note">Dò mặt từng khung, cắt cho mặt to đầy khung, H3 FL2VA vẽ lại 8 bước rồi dán về đúng chỗ, khớp màu, giữ tiếng và fps gốc. Vẽ lại mạnh quá thì đầu dễ lệch khỏi thân; mặt anime cần model dò mặt anime.</span></section>
  <div class="go"><button class="btn primary big" data-act="run">${icon('wand')}Sửa mặt video</button></div>`;
}

function form() {
  const ups = S.opt?.upscalers || [];
  if (!f.upscaler) f.upscaler = S.opt?.default_upscaler || ups[0] || '';
  const seedvr = S.opt?.models?.seedvr2?.file;
  return `
  <section class="grp">${seg('mode', [['image', 'Ảnh'], ['video', 'Video (SeedVR2)'], ['face', 'Sửa mặt (H3)']], f.mode)}</section>
  ${f.mode === 'face' ? faceForm() : f.mode === 'image' ? `
  <section class="grp"><h3>Ảnh vào <small>mỗi ảnh một lượt · tối đa 20</small></h3>${imageSlots(f.images, { max: 20, key: 'images' })}
    <span class="note">Kéo thả từ máy, kéo ảnh nhỏ ở kết quả các tab khác vào đây, hoặc lấy từ Lịch sử.</span></section>
  <section class="grp"><h3>Model phóng to</h3>
    <select class="input" data-k="upscaler">${ups.map((u) => `<option value="${esc(u)}" ${u === f.upscaler ? 'selected' : ''}>${esc(u.replace(/\.(pth|safetensors)$/, ''))} · ×${native(u)}</option>`).join('') || '<option value="">(chưa có model upscale: bật UPSCALER_PACK ở Cell 1)</option>'}</select>
    <span class="lbl">Hệ số cuối <small>so với ảnh gốc</small></span>${seg('factor', [[1.5, '×1,5'], [2, '×2'], [3, '×3'], [4, '×4'], [8, '×8']], f.factor)}
    ${f.factor > native(f.upscaler || '') ? `<div class="warn-box">Hệ số lớn hơn hệ số gốc của model (×${native(f.upscaler || '')}): phần còn lại phóng bằng lanczos, kém nét hơn. Nên chọn model ×8.</div>` : ''}
    <span class="note">Muốn vẽ thêm chi tiết bằng model sinh ảnh: bật HiRes ở tab Tạo ảnh. Tile tự động, không cần chỉnh.</span></section>
  <div class="go"><button class="btn primary big" data-act="run">${icon('zoom')}Phóng to ${f.images.length || ''} ảnh</button></div>`
  : `
  <section class="grp"><h3>Video vào</h3>${imageSlots(f.video, { max: 1, key: 'video', video: true })}</section>
  <section class="grp"><h3>SeedVR2</h3>
    ${seedvr ? '' : '<div class="err-box">Chưa có SeedVR2 3B: bật SEEDVR2 ở Cell 1, chạy lại Cell 2–3.</div>'}
    <label class="field"><span class="lbl">Model</span><select class="input mono" data-k="ckpt"><option value="">seedvr2_3b_int8 · có sẵn</option><option value="seedvr2_7b_sharp_int8_convrot.safetensors" ${f.ckpt ? 'selected' : ''}>seedvr2_7b_sharp · nét hơn (tải thêm qua tab Tải model)</option></select></label>
    <span class="lbl">Hệ số</span>${seg('multiplier', [[2, '×2'], [1.5, '×1,5']], f.multiplier)}
    <span class="lbl">Khớp màu</span>${seg('color', [['lab', 'lab · khuyên dùng'], ['wavelet', 'wavelet'], ['none', 'không']], f.color)}
    <div class="row"><span class="lbl" style="flex:1">Chia đoạn <small>video dài / độ phân giải cao, đỡ VRAM</small></span>${switchBtn('split', f.split, 'Chia đoạn')}</div>
    <span class="note">Giữ nguyên tiếng và fps. VAE chạy theo tile nên 864×480 → 1728×960 vừa A100.</span></section>
  <div class="go"><button class="btn primary big" data-act="run">${icon('film')}Phóng to video</button></div>`}`;
}

function render() {
  const el = $('.form', root);
  const scroll = el.scrollTop;
  el.innerHTML = form();
  el.scrollTop = scroll;
}

async function run() {
  if (f.mode === 'image') {
    if (!f.images.length) return toast('err', 'Chưa có ảnh vào');
    await attempt(() => submit(f.images.map((n) => ({ kind: 'upscale', model: 'esrgan', name: `Upscale · ${n}`, inputs: [n], extra: { upscaler: f.upscaler, factor: f.factor } }))));
  } else if (f.mode === 'face') {
    if (!f.video.length) return toast('err', 'Chưa có video vào');
    await attempt(() => submit([{ kind: 'vupscale', model: 'h3face', name: `Sửa mặt · ${f.video[0]}`, prompt: f.fprompt, inputs: [f.video[0], ...f.refs.slice(0, 4)],
      steps: 8, extra: { denoise: f.denoise, canvas: f.canvas, select: f.select, cuts: f.cuts, lipsync: f.lipsync, turbo: true } }]));
  } else {
    if (!f.video.length) return toast('err', 'Chưa có video vào');
    await attempt(() => submit([{ kind: 'vupscale', model: 'seedvr2', name: `SeedVR2 · ${f.video[0]}`, ckpt: f.ckpt, inputs: f.video, extra: { multiplier: f.multiplier, color: f.color, split: f.split } }]));
  }
}

async function takeFile(file) {
  const name = await attempt(() => toInput(file));
  if (!name) return;
  if (isVideo(name)) { if (f.mode !== 'face') f.mode = 'video'; f.video = [name]; } else { f.mode = 'image'; if (!f.images.includes(name)) f.images.push(name); }
  save(); render();
  toast('ok', 'Đã đưa file vào Upscale', name);
}

// Task / handoff sửa mặt: inputs = [video, ảnh nhân vật…]
function applyFace(t) {
  const x = t.extra || {};
  Object.assign(f, { mode: 'face', video: t.inputs.slice(0, 1), refs: t.inputs.slice(1, 5), fprompt: t.prompt ?? f.fprompt, denoise: x.denoise ?? f.denoise,
    canvas: x.canvas ?? f.canvas, select: x.select ?? f.select, cuts: x.cuts ?? f.cuts, lipsync: x.lipsync ?? f.lipsync });
}

const ACTIONS = [
  { id: 'compare', label: 'So sánh', icon: 'image', run: (file, task) => { if (task.inputs[0] && !isVideo(file.filename)) compare(inputUrl(task.inputs[0]), viewUrl(file)); else toast('info', 'So sánh chỉ dùng cho ảnh'); } },
  { id: 'face', label: 'Sửa mặt (Face Refine)', icon: 'wand', run: async (file) => { if (!isVideo(file.filename)) return toast('info', 'Sửa mặt chỉ dùng cho video'); const n = await attempt(() => toInput(file)); if (n) { f.mode = 'face'; f.video = [n]; save(); render(); } } },
  { id: 'edit', label: 'Gửi sang Sửa ảnh', icon: 'wand', run: async (file) => { const n = await attempt(() => toInput(file)); if (n) handoff('edit', { inputs: [n] }); } },
];

export default {
  async mount(view) {
    root = view;
    view.innerHTML = '<div class="work"><div class="form"></div><div class="results"></div></div>';
    bindForm(view, () => f, { save, render, change(key) { if (key === 'upscaler') render(); }, action(act) { if (act === 'run') run(); } });
    panel = resultsPanel($('.results', view), { kinds: ['upscale', 'vupscale'], label: 'Ảnh / video đã phóng to, đã sửa mặt hiện ở đây', actions: ACTIONS,
      reuse: (t) => { if (t.model === 'h3face') applyFace(t); else if (t.kind === 'upscale') Object.assign(f, { mode: 'image', images: [...t.inputs], upscaler: t.extra.upscaler, factor: t.extra.factor }); else Object.assign(f, { mode: 'video', video: [...t.inputs], multiplier: t.extra.multiplier, color: t.extra.color, split: t.extra.split, ckpt: t.ckpt }); save(); render(); } });
    render();
    panel.render();
    onState(() => panel.render());
    window.addEventListener('studio:options', render);
  },
  show() {
    const p = takeHandoff('upscale');
    if (p?.file) takeFile(p.file);
    else if (p?.inputs?.length) {
      if (p.model === 'h3face') applyFace(p);
      else if (p.kind === 'vupscale') Object.assign(f, { mode: 'video', video: p.inputs.slice(0, 1), multiplier: p.extra?.multiplier ?? f.multiplier, color: p.extra?.color ?? f.color, split: p.extra?.split ?? f.split, ckpt: p.ckpt || '' });
      else Object.assign(f, { mode: 'image', images: [...p.inputs], upscaler: p.extra?.upscaler || f.upscaler, factor: p.extra?.factor ?? f.factor });
      save(); render();
    }
    panel?.render();
  },
};
