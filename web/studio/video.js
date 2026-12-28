// Tab Video H3: MiniMax H3 R2V (ảnh tham chiếu) · khung đầu / khung cuối (ảnh → video, chữ → video) · SeedVR2.
import {
  $, S, attempt, bindForm, esc, handoff, icon, imageSlots, loraRows, modelCards, onState, rangeField, resultsPanel,
  sapi, seg, stepper, store, submit, switchBtn, takeHandoff, toInput, toast,
} from './common.js';

const KEY = 'cs_form_video';
const MODELS = [
  { id: 'h3r2v', name: 'H3 · ảnh tham chiếu', sub: 'FastH3 Omni 8 bước · <Picture 1>…, tối đa 9 ảnh', file: 'h3r2v' },
  { id: 'h3fl2v', name: 'H3 · khung đầu/cuối', sub: 'ảnh → video · chữ → video', file: 'h3fl2v' },
];
const ASPECTS = { '16:9': 16 / 9, '9:16': 9 / 16, '1:1': 1, '21:9': 21 / 9, '4:3': 4 / 3, '3:4': 3 / 4 };
const TURBO_STEPS = { h3r2v: 4, h3fl2v: 8 };
// FastH3 Omni (FastVideo) đã distill 8 bước: Turbo LoRA chỉ ghép thêm như workflow gốc, số bước luôn 8
const FAST_STEPS = 8;
function isFast() {
  if (f.model !== 'h3r2v') return false;
  const opt = S.opt || {};
  if (f.ckpt) return !!(opt.h3_checkpoints || []).find((c) => c.name === f.ckpt)?.fast;
  return !!opt.models?.h3r2v?.fast;
}
// Checkpoint cộng đồng đã gộp turbo (Eros Max, FeiHou Remix): không ghép Turbo LoRA, 8 bước, sampler theo tác giả
const ckptInfo = () => (f.ckpt ? (S.opt?.h3_checkpoints || []).find((c) => c.name === f.ckpt) : null) || {};
const stepsFor = () => (isFast() || ckptInfo().baked ? FAST_STEPS : f.turbo ? TURBO_STEPS[f.model] : 20);

const blank = () => ({
  model: 'h3r2v', ckpt: '', prompt: '', inputs: [], first: true, last: false, seconds: 5, aspect: '16:9', mp: 0.4,
  steps: 8, turbo: true, seed: -1, count: 1, loras: [], vup: false, multiplier: 2, color: 'lab', selflift: true, lowres: 0.4,
  sparse: true, face_desc: true,
});
let f = { ...blank(), ...store.get(KEY, {}) };
let root, panel;
const save = () => store.set(KEY, f);

function dims() {
  const a = ASPECTS[f.aspect] || 16 / 9;
  const px = f.mp * 1024 * 1024;
  return { width: Math.max(256, Math.round(Math.sqrt(px * a) / 32) * 32), height: Math.max(256, Math.round(Math.sqrt(px / a) / 32) * 32) };
}
const frames = (s) => 5 + 17 * Math.max(1, Math.round((s * 24 - 5) / 17));

function form() {
  const opt = S.opt || {};
  const models = MODELS.map((m) => ({ ...m, missing: S.opt && !opt.models?.[m.file]?.file }));
  const cur = models.find((m) => m.id === f.model);
  const { width, height } = dims();
  const ckpts = (opt.h3_checkpoints || []).filter((c) => c.both || (f.model === 'h3fl2v') === !!c.fl2v);
  const r2v = f.model === 'h3r2v';
  const labels = r2v ? f.inputs.map((_, i) => `Picture ${i + 1}`) : [f.first && 'Khung đầu', f.last && 'Khung cuối'].filter(Boolean);
  const maxImgs = r2v ? 9 : (f.first ? 1 : 0) + (f.last ? 1 : 0);
  const fast = isFast();
  const info = ckptInfo();
  const hf = opt.h3_fast || {};
  const officialName = (ckpts.find((c) => c.official)?.name || (r2v ? 'fasth3_omniref' : 'minimax_h3_fl2va')).replace(/\.safetensors$/, '');
  return `
  <section class="grp"><h3>Model</h3>${modelCards(models, f.model)}
    ${ckpts.length > 1 ? `<label class="field"><span class="lbl">Checkpoint H3 <small>SD-Data/Model/MinimaxH3</small></span><select class="input mono" data-k="ckpt"><option value="">${esc(officialName)} · chính thức</option>${ckpts.filter((c) => !c.official).map((c) => `<option value="${esc(c.name)}" ${c.name === f.ckpt ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select></label>` : ''}
    ${cur?.missing ? `<div class="err-box">Chưa có model ${esc(cur.name)}: bật ${esc(opt.hints?.[f.model] || '')} ở Cell 1.</div>` : ''}
  </section>
  <section class="grp">
    ${r2v ? `<h3>Ảnh tham chiếu <small>bấm tên để chèn vào prompt</small></h3>` : `<h3>Khung hình <small>bỏ cả hai = tạo video từ chữ</small></h3>
      <div class="row"><span class="lbl" style="flex:1">Khung đầu</span>${switchBtn('first', f.first, 'Khung đầu')}<span class="lbl" style="flex:1;text-align:right">Khung cuối</span>${switchBtn('last', f.last, 'Khung cuối')}</div>`}
    ${maxImgs ? imageSlots(f.inputs.slice(0, maxImgs), { max: maxImgs, labels }) : ''}
    ${r2v && f.inputs.length ? `<div class="pills">${f.inputs.map((_, i) => `<button class="pill" data-act="tag" data-v="&lt;Picture ${i + 1}&gt;">&lt;Picture ${i + 1}&gt;</button>`).join('')}</div>` : ''}
  </section>
  <section class="grp">
    <label class="field"><span class="lbl">Mô tả cảnh <small>gửi thẳng cho H3</small></span>
      <textarea class="input prompt-box" rows="5" data-k="prompt" id="vPrompt" placeholder="${r2v ? '<Picture 1> comes to life: gentle camera push-in, natural motion, soft ambient sound, no speech.' : 'Camera slowly dollies forward… mô tả cả âm thanh'}">${esc(f.prompt)}</textarea></label>
    <span class="note">Mô tả cả âm thanh (tiếng sóng, không lời thoại…) vì H3 tạo tiếng cùng video. Wildcard và &lt;lora:…&gt; cũng dùng được.</span>
    ${r2v ? `<div class="row"><span class="lbl" style="flex:1">Tự tả mặt (Qwen) <small>Qwen3.5 đọc ảnh, chèn nét mặt đặc trưng (kẻ mắt, nốt ruồi, môi, khuyên tai…) vào đầu prompt để giữ mặt · thêm ~30 s</small></span>${switchBtn('face_desc', f.face_desc, 'Tả mặt')}</div>
      ${f.face_desc && hf.face_desc === false ? '<div class="warn-box">Chưa có Qwen3.5 9B / node TextGenerateV2: bật H3_MOTION_TRANSFER ở Cell 1, chạy lại Cell 2–3. Tạm chạy với prompt gốc.</div>' : ''}` : ''}
  </section>
  <section class="grp"><h3>Video</h3>
    <span class="lbl">Tỉ lệ khung</span>${seg('aspect', Object.keys(ASPECTS).map((a) => [a, a]), f.aspect, 6)}
    <span class="lbl">Độ phân giải</span>${seg('mp', [[0.4, '0,4 MP'], [0.6, '0,6 MP'], [0.8, '0,8 MP'], [1, '1 MP']], f.mp)}
    ${rangeField('seconds', 'Độ dài (giây)', `${frames(f.seconds)} khung · 24 fps`, 2, 15, 1, f.seconds)}
    <div class="total">${width}×${height} · ${f.seconds}s · ${frames(f.seconds)} khung</div>
    ${info.baked ? `<div class="note">Turbo đã gộp sẵn trong checkpoint: không ghép Turbo LoRA · ${esc(info.profile || '8 bước')}</div>`
      : `<div class="row"><span class="lbl" style="flex:1">Turbo LoRA <small>${fast ? 'ghép thêm như workflow FastH3 · luôn 8 bước' : `${TURBO_STEPS[f.model]} bước · tắt = 20 bước`}</small></span>${switchBtn('turbo', f.turbo, 'Turbo')}</div>`}
    ${!fast && hf.sparse !== false ? `<div class="row"><span class="lbl" style="flex:1">Sparse attention <small>INT8 + ${info.profile?.includes('VSA') ? 'VSA 10%' : 'spark 20%'} · video 15 s nhanh ~2,5–3×, hình gần như dense</small></span>${switchBtn('sparse', f.sparse, 'Sparse')}</div>` : ''}
    ${fast ? `<div class="row"><span class="lbl" style="flex:1">SelfLift <small>nửa số bước ở latent nhỏ, phóng latent rồi làm nét ở cỡ thật</small></span>${switchBtn('selflift', f.selflift, 'SelfLift')}</div>
      ${f.selflift ? `<span class="lbl">Latent nháp <small>so với cỡ thật</small></span>${seg('lowres', [[0.4, '0,4 · nhanh nhất'], [0.5, '0,5'], [0.6, '0,6 · giữ chi tiết']], f.lowres)}
        ${hf.selflift === false ? '<div class="warn-box">ComfyUI chưa có node SelfLift: chạy lại Cell 2–3 (bật H3_FAST_OMNI). Tạm chạy 8 bước thường.</div>' : ''}
        ${hf.selflift && !(hf.upscalers || []).length ? '<div class="warn-box">Chưa có latent upscaler H3: phóng latent kiểu nearest (SelfLift-zero), dễ mờ hơn.</div>' : ''}` : ''}` : ''}
    ${rangeField('steps', 'Steps', '', 1, 40, 1, f.steps)}
    <div class="grid2"><div class="field"><span class="lbl">Số bản mỗi lần <small>batch count</small></span>${stepper('count', f.count, 1, 10)}</div>
    <div class="field"><span class="lbl">Seed <small>−1 = ngẫu nhiên</small></span><input class="input mono" type="number" data-k="seed" data-num="-1,9007199254740991,1" value="${esc(f.seed)}"></div></div>
  </section>
  <details class="grp" ${f.loras.length ? 'open' : ''}><summary><b>LoRA chuyển động</b><span class="hint">ưu tiên Lora/MinimaxH3</span>${icon('chev', 16)}</summary><div class="in">${loraRows(f.loras, 'h3')}</div></details>
  <section class="grp"><div class="row"><span class="lbl" style="flex:1">Phóng to SeedVR2 <small>nét gấp đôi, lâu hơn nhiều</small></span>${switchBtn('vup', f.vup, 'SeedVR2')}</div>
    ${f.vup ? `${seg('multiplier', [[2, `×2 · ${width * 2}×${height * 2}`], [1.5, `×1,5 · ${Math.round(width * 1.5)}×${Math.round(height * 1.5)}`]], f.multiplier)}
      <span class="lbl">Khớp màu</span>${seg('color', [['lab', 'lab (khuyên dùng)'], ['wavelet', 'wavelet'], ['none', 'không']], f.color)}` : ''}
  </section>
  <div class="go"><button class="btn primary big" data-act="run">${icon('film')}Tạo ${f.count} video</button>
    <a class="btn" href="#storyboard" style="width:100%;margin-top:6px">${icon('film', 16)}Mở Storyboard (nhiều cảnh, ghép phim)</a></div>`;
}

function render() {
  const el = $('.form', root);
  const scroll = el.scrollTop;
  el.innerHTML = form();
  el.scrollTop = scroll;
}

function applyParams(p) {
  if (!p) return;
  if (p.inputs?.length) f.inputs = [...p.inputs];
  if (p.model && MODELS.some((m) => m.id === p.model)) {
    Object.assign(f, { model: p.model, ckpt: p.ckpt || '', prompt: p.prompt ?? f.prompt, steps: p.steps || f.steps, seed: p.seed ?? f.seed,
      loras: (p.loras || []).filter(([n]) => !/turbo/i.test(n)).map(([n, w]) => ({ name: n, w })) });
    if (p.extra) Object.assign(f, { seconds: p.extra.seconds ?? f.seconds, turbo: p.extra.turbo ?? f.turbo, first: p.extra.first ?? f.first, last: p.extra.last ?? f.last, vup: p.extra.vup ?? f.vup, multiplier: p.extra.multiplier ?? f.multiplier, color: p.extra.color ?? f.color, selflift: p.extra.selflift ?? f.selflift, lowres: p.extra.lowres ?? f.lowres, sparse: p.extra.sparse ?? f.sparse, face_desc: p.extra.face_desc ?? f.face_desc });
    if (p.width && p.height) {
      // Tỉ lệ + MP gần nhất với kích thước đã chạy
      const ratio = p.width / p.height;
      f.aspect = Object.entries(ASPECTS).sort((a, b) => Math.abs(a[1] - ratio) - Math.abs(b[1] - ratio))[0][0];
      f.mp = [0.4, 0.6, 0.8, 1].sort((a, b) => Math.abs(a - (p.width * p.height) / 1048576) - Math.abs(b - (p.width * p.height) / 1048576))[0];
    }
  }
  save();
  render();
}

async function run() {
  const r2v = f.model === 'h3r2v';
  if (r2v && !f.inputs.length) return toast('err', 'R2V cần ít nhất 1 ảnh tham chiếu', 'Hoặc chọn chế độ khung đầu/cuối để tạo video từ chữ');
  if (!f.prompt.trim()) return toast('err', 'Mô tả cảnh đang trống');
  const used = Math.max(0, ...[...f.prompt.matchAll(/<Picture (\d+)>/g)].map((m) => +m[1]));
  if (r2v && used > f.inputs.length) return toast('err', `Prompt gọi <Picture ${used}> nhưng mới có ${f.inputs.length} ảnh`);
  const { width, height } = dims();
  const inputs = r2v ? f.inputs.slice(0, 9) : f.inputs.slice(0, (f.first ? 1 : 0) + (f.last ? 1 : 0));
  await attempt(() => submit([{
    kind: 'video', model: f.model, ckpt: f.ckpt, prompt: f.prompt, inputs, width, height, count: f.count, size: 1, steps: f.steps, seed: f.seed,
    loras: f.loras.filter((l) => l.name).map((l) => [l.name, l.w]),
    extra: { seconds: f.seconds, turbo: f.turbo, first: f.first, last: f.last, vup: f.vup, multiplier: f.multiplier, color: f.color, selflift: f.selflift, lowres: f.lowres, sparse: f.sparse, face_desc: f.face_desc },
  }]));
}

const ACTIONS = [
  { id: 'last', label: 'Lấy khung cuối làm ảnh', icon: 'image', run: async (file) => {
    const r = await attempt(() => sapi('/last_frame', { filename: file.filename, subfolder: file.subfolder }));
    if (!r) return;
    if (f.model === 'h3fl2v') { const last = f.last ? f.inputs[f.first ? 1 : 0] : null; f.first = true; f.inputs = [r.name, ...(last ? [last] : [])]; } else f.inputs = [r.name, ...f.inputs].slice(0, 9);
    save(); render();
    toast('ok', 'Đã thêm khung cuối vào ảnh vào', r.name);
  } },
  { id: 'vup', label: 'Upscale video', icon: 'zoom', run: (file) => handoff('upscale', { file }) },
  { id: 'swap', label: 'Motion / Swap', icon: 'film', run: (file) => handoff('swap', { file }) },
  // Face Refine: mang theo ảnh nhân vật + prompt của chính video này
  { id: 'face', label: 'Sửa mặt', icon: 'wand', run: async (file, task) => {
    const n = await attempt(() => toInput(file));
    if (n) handoff('upscale', { kind: 'vupscale', model: 'h3face', inputs: [n, ...(task?.inputs || []).slice(0, 4)], prompt: task?.prompt || '' });
  } },
];

export default {
  async mount(view) {
    root = view;
    view.innerHTML = '<div class="work"><div class="form"></div><div class="results"></div></div>';
    bindForm(view, () => f, {
      save, render,
      change(key) { if (['seconds', 'count'].includes(key)) render(); },
      set(key) {
        if (key === 'model') { f.ckpt = ''; f.steps = stepsFor(); if (f.model === 'h3fl2v') f.inputs = f.inputs.slice(0, 2); }
      },
      toggle(key, before) {
        // Tắt khung đầu / khung cuối thì bỏ đúng ảnh của khung đó, ảnh còn lại giữ vai của nó
        if (f.model !== 'h3fl2v') return;
        if (key === 'first' && before.first && f.inputs.length) f.inputs = f.inputs.slice(1);
        if (key === 'last' && before.last && f.inputs.length > (before.first ? 1 : 0)) f.inputs = f.inputs.slice(0, before.first ? 1 : 0);
      },
      action(act, el) {
        if (act === 'run') return run();
        if (act === 'tag') {
          const ta = $('#vPrompt', root);
          const pos = ta.selectionStart ?? ta.value.length;
          ta.value = ta.value.slice(0, pos) + el.textContent + ' ' + ta.value.slice(pos);
          f.prompt = ta.value; save(); ta.focus();
        }
      },
    });
    // Đổi checkpoint (FastH3 ↔ ref2va cũ) thì đổi số bước theo; bindForm đã ghi f.ckpt và vẽ lại trước listener này
    view.addEventListener('change', (e) => { if (e.target.dataset?.k === 'ckpt') { f.steps = stepsFor(); save(); render(); } });
    // Bật/tắt Turbo thì đổi số bước theo
    view.addEventListener('click', (e) => {
      const b = e.target.closest('[data-act="toggle"][data-k="turbo"]');
      if (b) setTimeout(() => { f.steps = stepsFor(); save(); render(); });
    });
    panel = resultsPanel($('.results', view), { kinds: ['video'], label: 'Video tạo ra hiện ở đây', actions: ACTIONS, reuse: (t) => applyParams(t) });
    render();
    panel.render();
    onState(() => panel.render());
    window.addEventListener('studio:options', render);
  },
  show() {
    const p = takeHandoff('video');
    if (p) { applyParams(p); toast('ok', 'Đã đưa ảnh vào Video H3'); }
    panel?.render();
  },
};
