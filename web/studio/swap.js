// Tab Motion · Swap: video + ảnh → video với TARA-H3.
// Motion Transfer v2.0: chuyển động của <Video 1> sang nhân vật trong ảnh · Universal Swap: thay một người / vật trong video, giữ cảnh.
import {
  $, S, attempt, bindForm, esc, icon, imageSlots, isVideo, loraRows, modelCards, onState, rangeField, resultsPanel,
  seg, stepper, store, submit, switchBtn, takeHandoff, toInput, toast,
} from './common.js';

const KEY = 'cs_form_swap';
const MODELS = [
  { id: 'h3mt', name: 'Motion Transfer v2.0', sub: 'chuyển động của video → người trong ảnh' },
  { id: 'h3swap', name: 'Universal Swap', sub: 'thay người / vật / mặt, giữ cảnh + chuyển động' },
];
const PRESETS = {
  h3mt: [
    ['Giữ trang phục ảnh', 'Replace the person in <Video 1> with <Picture 1>. Keep <Picture 1>\'s face, hair and outfit exactly; follow <Video 1>\'s body motion, timing and camera.'],
    ['Lấy trang phục video', 'Replace only the face, hair and accessories of the person in <Video 1> with those of <Picture 1>. The person keeps wearing the exact outfit from <Video 1> in every frame; do not use <Picture 1>\'s clothing. Keep <Video 1>\'s motion, scene and camera.'],
  ],
  h3swap: [
    ['Thay người', 'Transform the woman into <Picture 1>.'],
    ['Thay mặt', 'Transform the woman\'s face into the face of <Picture 1>.'],
    ['Thay đồ vật', 'Transform the phone into <Picture 1>.'],
  ],
};
const blank = () => ({
  model: 'h3mt', video: [], refs: [], prompt: '', seconds: 5, start: 0, seed: -1, count: 1, loras: [],
  side: 1024, tara: 0, token_drop: 0, enhance: true, motion_only: false, rmbg: true, repair: false,
  mp: 0.25, swapTara: 2, jepa: true, cuts: true, margin: 1, mass: 0.15,
});
let f = { ...blank(), ...store.get(KEY, {}) };
let root, panel;
const save = () => store.set(KEY, f);
const frames = (s) => { const n = Math.max(5, Math.round(s * 24)); return n + ((5 - (n % 17)) % 17); };

function problems() {
  const t = S.opt?.tara;
  if (!S.opt) return [];
  if (!t?.nodes) return ['Chưa có node TARA-H3 / VideoHelperSuite: bật H3_MOTION_TRANSFER hoặc H3_SWAP ở Cell 1, chạy lại Cell 2–3.'];
  const mt = f.model === 'h3mt';
  return [
    !t.ref2va && 'Chưa có model H3 ref2va int8: bật H3_MOTION_TRANSFER / H3_SWAP ở Cell 1, chạy lại Cell 2.',
    !t.pika && 'Chưa có LoRA pika_h3_flex_ref2va: chạy lại Cell 2.',
    mt && !t.mt_lora && 'Chưa có LoRA Motion Transfer v2.0: bật H3_MOTION_TRANSFER ở Cell 1, chạy lại Cell 2.',
    !mt && !t.swap_nodes && 'Bản TARA-H3 đang cài chưa có node Universal Swap: chạy lại Cell 2 (cập nhật TARA-H3).',
  ].filter(Boolean);
}

function mtForm() {
  const t = S.opt?.tara || {};
  return `
  <section class="grp"><h3>Motion Transfer</h3>
    <span class="lbl">Cạnh dài <small>A100 40 GB · clip 15 s: 1024 ≈ 11 phút, 768 ≈ 6 phút (TARA 0)</small></span>${seg('side', [[768, '768 · nhanh'], [1024, '1024 · nét']], f.side)}
    <span class="lbl">TARA <small>0 = nhanh nhất, vẫn giữ dáng; 2 = bám nhịp chặt, chậm ~1,5×</small></span>${seg('tara', [[0, '0 · nhanh'], [1, '1'], [2, '2 · mặc định gốc']], f.tara)}
    <span class="lbl">Bỏ token ảnh <small>token drop: nhanh ngang TARA 0 mà vẫn bật TARA</small></span>${seg('token_drop', [[0, 'tắt'], [0.5, '0,5']], f.token_drop)}
    ${f.token_drop && t.token_drop === false ? '<div class="warn-box">Chưa có kernel Triton của SageAttention: chạy lại Cell 2 V8. Tạm thời ComfyUI sẽ báo lỗi.</div>' : ''}
    <div class="row"><span class="lbl" style="flex:1">Qwen3.5 viết prompt <small>đọc ảnh + video rồi viết prompt motion_transfer đầy đủ</small></span>${switchBtn('enhance', f.enhance, 'Viết prompt')}</div>
    ${f.enhance && S.opt && !t.enhancer ? '<div class="warn-box">Chưa có Qwen3.5 9B: dùng thẳng prompt của bạn (cần ghi rõ &lt;Video 1&gt;, &lt;Picture 1&gt;).</div>' : ''}
    ${f.enhance ? `<div class="row"><span class="lbl" style="flex:1">Chỉ lấy chuyển động <small>bỏ trang phục / cảnh của video, theo hết ảnh</small></span>${switchBtn('motion_only', f.motion_only, 'Chỉ chuyển động')}</div>` : ''}
    <div class="row"><span class="lbl" style="flex:1">Tách nền ảnh <small>BiRefNet, nền trắng: H3 không chép nền ảnh</small></span>${switchBtn('rmbg', f.rmbg, 'Tách nền')}</div>
    <div class="row"><span class="lbl" style="flex:1">Lượt sửa LMS <small>thêm 4 bước sửa lỗi tay / mặt, lâu hơn ~40%</small></span>${switchBtn('repair', f.repair, 'Sửa LMS')}</div>
    ${f.repair && S.opt && !t.repair ? '<div class="warn-box">Chưa có LoRA lms repair: lượt sửa sẽ bị bỏ qua.</div>' : ''}
  </section>`;
}

function swapForm() {
  const t = S.opt?.tara || {};
  return `
  <section class="grp"><h3>Universal Swap</h3>
    <span class="lbl">Độ phân giải <small>theo workflow mẫu 0,25 MP; cao hơn thì lâu hơn nhiều</small></span>${seg('mp', [[0.25, '0,25 MP'], [0.4, '0,4 MP'], [0.6, '0,6 MP']], f.mp)}
    <span class="lbl">TARA <small>bám nhịp video gốc</small></span>${seg('swapTara', [[1, '1'], [2, '2 · mặc định'], [3, '3']], f.swapTara)}
    <div class="row"><span class="lbl" style="flex:1">JEPA Guider <small>V-JEPA 2 so với video gốc, giữ chuyển động vùng thay</small></span>${switchBtn('jepa', f.jepa, 'JEPA Guider')}</div>
    ${f.jepa && S.opt && !t.jepa ? '<div class="warn-box">Chưa có node JEPA Guider hoặc taeh3: chạy thường không JEPA.</div>' : ''}
    <div class="row"><span class="lbl" style="flex:1">Video có cảnh cắt <small>tách từng cảnh, cảnh sau không ăn lẫn cảnh trước</small></span>${switchBtn('cuts', f.cuts, 'Cảnh cắt')}</div>
    <span class="lbl">Lề vùng thay <small>2 = phủ cả tóc xoã, áo rộng</small></span>${seg('margin', [[1, '1 · sát'], [2, '2 · rộng']], f.margin)}
    <span class="note">Câu lệnh dạng “Transform A into B.”: A là thứ trong video (OWLv2 + V-JEPA 2 tự tìm), B là &lt;Picture 1&gt; hoặc mô tả. Lần đầu tải thêm OWLv2 + V-JEPA 2 (~2 GB).</span>
  </section>`;
}

function form() {
  const mt = f.model === 'h3mt';
  const maxRefs = mt ? 4 : 3;
  return `
  <section class="grp"><h3>Chế độ</h3>${modelCards(MODELS, f.model)}
    ${problems().map((p) => `<div class="err-box">${esc(p)}</div>`).join('')}</section>
  <section class="grp"><h3>Video <small>${mt ? '&lt;Video 1&gt; · chuyển động mẫu' : '&lt;Video 1&gt; · video cần thay'}</small></h3>${imageSlots(f.video, { max: 1, key: 'video', video: true })}
    <div class="grid2"><div class="field"><span class="lbl">Bắt đầu từ giây</span><input class="input mono" type="number" min="0" step="0.5" data-k="start" data-num="0,3600,0" value="${esc(f.start)}"></div>
    <div class="field">${rangeField('seconds', 'Độ dài (giây)', `${frames(f.seconds)} khung`, 2, 20, 1, f.seconds)}</div></div></section>
  <section class="grp"><h3>Ảnh <small>${mt ? 'Picture 1 = nhân vật · 2–4: trang phục, góc khác' : 'Picture 1 = thứ thay vào'}</small></h3>
    ${imageSlots(f.refs.slice(0, maxRefs), { max: maxRefs, key: 'refs', labels: f.refs.map((_, i) => `Picture ${i + 1}`) })}</section>
  <section class="grp"><label class="field"><span class="lbl">${mt ? 'Hướng dẫn' : 'Câu lệnh swap'} <small>${mt ? 'tiếng Anh, Qwen3.5 viết lại thành prompt đầy đủ' : '“Transform A into B.”'}</small></span>
    <textarea class="input prompt-box" rows="4" data-k="prompt" placeholder="${esc(PRESETS[f.model][0][1])}">${esc(f.prompt)}</textarea></label>
    <div class="pills">${PRESETS[f.model].map(([l, p]) => `<button class="pill" data-act="preset" data-v="${esc(p)}">${esc(l)}</button>`).join('')}</div></section>
  ${mt ? mtForm() : swapForm()}
  <section class="grp"><div class="grid2"><div class="field"><span class="lbl">Số bản</span>${stepper('count', f.count, 1, 10)}</div>
    <div class="field"><span class="lbl">Seed <small>−1 = ngẫu nhiên</small></span><input class="input mono" type="number" data-k="seed" data-num="-1,9007199254740991,1" value="${esc(f.seed)}"></div></div></section>
  <details class="grp" ${f.loras.length ? 'open' : ''}><summary><b>LoRA thêm</b><span class="hint">ref2va</span>${icon('chev', 16)}</summary><div class="in">${loraRows(f.loras, 'h3')}</div></details>
  <div class="go"><button class="btn primary big" data-act="run">${icon('film')}${mt ? 'Chuyển động sang ảnh' : 'Swap video'}</button></div>`;
}

function render() {
  const el = $('.form', root);
  const scroll = el.scrollTop;
  el.innerHTML = form();
  el.scrollTop = scroll;
}

async function run() {
  const mt = f.model === 'h3mt';
  if (!f.video.length) return toast('err', 'Chưa có video');
  if (!f.refs.length) return toast('err', mt ? 'Chưa có ảnh nhân vật' : 'Chưa có ảnh của thứ thay vào');
  if (!f.prompt.trim()) return toast('err', mt ? 'Hướng dẫn đang trống' : 'Câu lệnh swap đang trống', 'Bấm một mẫu bên dưới ô nhập');
  const side = mt ? f.side : Math.round(Math.sqrt(f.mp * 1e6 * 16 / 9) / 32) * 32;
  const extra = mt
    ? { seconds: f.seconds, start: f.start, side: f.side, tara: f.tara, token_drop: f.token_drop, enhance: f.enhance, motion_only: f.motion_only, rmbg: f.rmbg, repair: f.repair }
    : { seconds: f.seconds, start: f.start, mp: f.mp, tara: f.swapTara, jepa: f.jepa, cuts: f.cuts, margin: f.margin, mass: f.mass };
  await attempt(() => submit([{
    kind: 'vswap', model: f.model, name: `${mt ? 'Motion' : 'Swap'} · ${f.video[0]}`, prompt: f.prompt,
    inputs: [f.video[0], ...f.refs.slice(0, mt ? 4 : 3)], width: side, height: side, count: f.count, size: 1, steps: 6, seed: f.seed,
    loras: f.loras.filter((l) => l.name).map((l) => [l.name, l.w]), extra,
  }]));
}

function applyTask(t) {
  const x = t.extra || {};
  Object.assign(f, { model: t.model, video: t.inputs.slice(0, 1), refs: t.inputs.slice(1), prompt: t.prompt ?? f.prompt, seed: t.seed ?? f.seed,
    seconds: x.seconds ?? f.seconds, start: x.start ?? f.start, loras: (t.loras || []).map(([n, w]) => ({ name: n, w })) });
  if (t.model === 'h3mt') Object.assign(f, { side: x.side ?? f.side, tara: x.tara ?? f.tara, token_drop: x.token_drop ?? f.token_drop, enhance: x.enhance ?? f.enhance, motion_only: x.motion_only ?? f.motion_only, rmbg: x.rmbg ?? f.rmbg, repair: x.repair ?? f.repair });
  else Object.assign(f, { mp: x.mp ?? f.mp, swapTara: x.tara ?? f.swapTara, jepa: x.jepa ?? f.jepa, cuts: x.cuts ?? f.cuts, margin: x.margin ?? f.margin, mass: x.mass ?? f.mass });
  save(); render();
}

const ACTIONS = [
  // Prompt Qwen3.5 đã viết (node “Prompt cuối”): đưa vào ô hướng dẫn, tắt viết lại để sửa tay rồi chạy lại
  { id: 'prompt', label: 'Sửa prompt Qwen đã viết', icon: 'wand', run: (file, task) => {
    const text = task?.texts?.at(-1);
    if (!text) return toast('info', 'Task này không có prompt Qwen viết', 'Chỉ có khi bật “Qwen3.5 viết prompt”');
    applyTask(task); Object.assign(f, { prompt: text, enhance: false }); save(); render();
    toast('ok', 'Đã đưa prompt Qwen viết vào ô Hướng dẫn', 'Đã tắt viết lại: sửa (vd. trang phục) rồi bấm chạy');
  } },
  { id: 'again', label: 'Dùng làm video mẫu', icon: 'film', run: async (file) => { const n = await attempt(() => toInput(file)); if (n) { f.video = [n]; save(); render(); } } },
];

export default {
  async mount(view) {
    root = view;
    view.innerHTML = '<div class="work"><div class="form"></div><div class="results"></div></div>';
    bindForm(view, () => f, {
      save, render,
      change(key) { if (key === 'seconds') render(); },
      action(act, el) {
        if (act === 'run') return run();
        if (act === 'preset') { f.prompt = el.dataset.v; save(); render(); }
      },
    });
    panel = resultsPanel($('.results', view), { kinds: ['vswap'], label: 'Video Motion Transfer / Swap hiện ở đây', actions: ACTIONS, reuse: applyTask });
    render();
    panel.render();
    onState(() => panel.render());
    window.addEventListener('studio:options', render);
  },
  show() {
    const p = takeHandoff('swap');
    if (p?.file) {
      attempt(() => toInput(p.file)).then((n) => { if (!n) return; if (isVideo(n)) f.video = [n]; else f.refs = [...f.refs, n].slice(0, 4); save(); render(); });
    } else if (p?.inputs?.length) applyTask(p);
    panel?.render();
  },
};
