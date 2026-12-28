// Tab Tạo ảnh: Krea2 Turbo · Krea2 checkpoint · Z-Image Turbo · Qwen Image 2.1 · Qwen-Image (prompt + thiết lập chung một khung).
import {
  $, MODEL_FAMILY, S, bindForm, esc, handoff, icon, loraRows, modelCards, onState, rangeField, resultsPanel, sapi, seg,
  sizePicker, stepper, store, submit, switchBtn, takeHandoff, toInput, toast, attempt,
} from './common.js';

const KEY = 'cs_form_create';
const MODELS = [
  { id: 'krea2', name: 'Krea2 Turbo', sub: 'chính thức · 8 bước', file: 'krea2' },
  { id: 'krea2c', name: 'Krea2 Checkpoint', sub: 'SD-Data/Model/Krea' },
  { id: 'zimg', name: 'Z-Image Turbo', sub: '8 bước · res_multistep', file: 'zimg' },
  { id: 'qwen21', name: 'Qwen Image 2.1', sub: 'Turbo 8 bước · chữ đẹp', file: 'qwen21' },
  { id: 'qwenimg', name: 'Qwen-Image', sub: 'SD-Data/Model/Qwen · 20 bước' },
];
const DEFAULTS = {
  krea2: { steps: 8, cfg: 1 }, krea2c: { steps: 8, cfg: 1 }, zimg: { steps: 8, cfg: 1 },
  qwen21: { steps: 8, cfg: 1 }, qwenimg: { steps: 20, cfg: 2.5, width: 1328, height: 1328 },
};
const SAMPLERS = [['', 'Theo model'], ['euler/simple', 'euler · simple'], ['res_multistep/simple', 'res_multistep · simple'], ['dpmpp_2m/karras', 'dpmpp_2m · karras'], ['er_sde/simple', 'er_sde · simple'], ['euler_ancestral/simple', 'euler_ancestral · simple']];

const blank = () => ({
  model: 'krea2', ckpt: '', prompt: '', negative: '', width: 1024, height: 1024, size: 1, count: 1, steps: 8, cfg: 1, seed: -1, sampler: '', turbo: true,
  hires: { on: false, factor: 1.5, model: '', tile: 512, denoise: 0.3 }, loras: [],
});
let f = { ...blank(), ...store.get(KEY, {}) };
let root, panel;
const save = () => store.set(KEY, f);

function checkpoints() {
  if (f.model === 'krea2c') return (S.opt?.krea_checkpoints || []).map((c) => [c.name, c.name + (c.loader === 'gguf' ? ' · gguf' : c.official ? ' · chính thức' : '')]);
  if (f.model === 'qwenimg') return (S.opt?.qwen_checkpoints || []).filter((c) => c.qwen === 'image').map((c) => [c.name, c.name]);
  if (f.model === 'qwen21') return [['', 'qwen_image_2.1 · chính thức'], ...(S.opt?.qwen_checkpoints || []).filter((c) => c.qwen === '2.1').map((c) => [c.name, c.name])];
  return null;
}

function form() {
  const opt = S.opt || {};
  const models = MODELS.map((m) => ({ ...m, missing: S.opt && m.file && !opt.models?.[m.file]?.file }));
  const ckpts = checkpoints();
  const family = MODEL_FAMILY[f.model];
  const ksampler = f.model !== 'qwen21';
  const ups = opt.upscalers || [];
  const total = f.size * f.count;
  const cur = models.find((m) => m.id === f.model);
  return `
  <section class="grp"><h3>Model</h3>${modelCards(models, f.model)}
    ${ckpts ? `<label class="field"><span class="lbl">Checkpoint</span><select class="input mono" data-k="ckpt">${ckpts.length ? ckpts.map(([v, l]) => `<option value="${esc(v)}" ${v === f.ckpt ? 'selected' : ''}>${esc(l)}</option>`).join('') : '<option value="">(thư mục chưa có file nào)</option>'}</select></label>` : ''}
    ${cur?.missing ? `<div class="err-box">Chưa có model ${esc(cur.name)}: bật ${esc(opt.hints?.[f.model] || '')} ở Cell 1, chạy lại Cell 2–3.</div>` : ''}
  </section>
  <section class="grp">
    <div class="row"><span class="lbl" style="flex:1">Prompt</span><button class="link-btn" data-act="wildcard">Chèn wildcard</button></div>
    <textarea class="input prompt-box" rows="5" data-k="prompt" id="cPrompt" placeholder="Mô tả ảnh… nhận __wildcard__, {a|b}, <lora:tên:0.8>">${esc(f.prompt)}</textarea>
    <div id="wcList" hidden></div>
    <label class="field"><span class="lbl">Prompt phủ định <small>${f.cfg > 1 ? '' : '(chỉ dùng khi CFG lớn hơn 1)'}</small></span><textarea class="input" rows="2" data-k="negative" placeholder="Những thứ không muốn xuất hiện…">${esc(f.negative)}</textarea></label>
  </section>
  <section class="grp"><h3>Kích thước &amp; số lượng</h3>${sizePicker(f)}
    <div class="grid2"><div class="field"><span class="lbl">Batch size <small>ảnh / lượt</small></span>${stepper('size', f.size, 1, 8)}</div>
    <div class="field"><span class="lbl">Batch count <small>số lượt</small></span>${stepper('count', f.count, 1, 100)}</div></div>
    <div class="total">${f.size} ảnh × ${f.count} lượt = ${total} ảnh</div>
  </section>
  <section class="grp"><h3>Lấy mẫu &amp; seed</h3>
    ${f.model === 'qwen21' ? `<div class="row"><span class="lbl" style="flex:1">Turbo LoRA + lịch 8 bước <small>tắt = 25 bước</small></span>${switchBtn('turbo', f.turbo, 'Turbo')}</div>` : ''}
    ${f.model !== 'qwen21' || !f.turbo ? rangeField('steps', 'Steps', f.model === 'qwenimg' ? 'gốc: 20' : 'turbo: 8', 1, 60, 1, f.steps) : ''}
    ${rangeField('cfg', 'CFG', f.model === 'qwenimg' ? 'gốc: 2,5' : 'turbo: 1', 1, 10, 0.5, f.cfg)}
    ${ksampler ? `<label class="field"><span class="lbl">Sampler</span><select class="input" data-k="sampler">${SAMPLERS.map(([v, l]) => `<option value="${esc(v)}" ${v === f.sampler ? 'selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
    <div class="field"><span class="lbl">Seed <small>−1 = ngẫu nhiên · cố định thì lượt sau +1</small></span><div class="row"><input class="input mono" type="number" data-k="seed" data-num="-1,9007199254740991,1" value="${esc(f.seed)}" style="flex:1"><button class="icon-btn" data-act="seedRandom" title="Ngẫu nhiên" style="border:1.5px solid var(--line2)">${icon('shuffle')}</button></div></div>
  </section>
  <section class="grp"><div class="row"><h3 style="flex:1">Nâng cấp (HiRes)</h3>${switchBtn('hires.on', f.hires.on, 'HiRes')}</div>
    ${f.hires.on ? `<label class="field"><span class="lbl">Model upscale</span><select class="input" data-k="hires.model">${ups.map((u) => `<option value="${esc(u)}" ${u === f.hires.model ? 'selected' : ''}>${esc(u.replace(/\.(pth|safetensors)$/, ''))}</option>`).join('') || '<option value="">(chưa có: bật UPSCALER_PACK)</option>'}</select></label>
      ${seg('hires.factor', [[1.5, '1.5x'], [2, '2x'], [3, '3x'], [4, '4x']], f.hires.factor)}
      ${rangeField('hires.denoise', 'Độ vẽ lại (denoise)', '0 = chỉ phóng to', 0, 0.7, 0.05, f.hires.denoise)}
      ${f.hires.denoise > 0 && ksampler ? rangeField('hires.tile', 'Tile VAE', 'nhỏ = ít VRAM', 256, 1024, 64, f.hires.tile) : ''}` : '<span class="note">Phóng ảnh bằng model upscale rồi vẽ lại nhẹ (giống Hires fix).</span>'}
  </section>
  <details class="grp" ${f.loras.length ? 'open' : ''}><summary><b>LoRA</b><span class="hint">${f.loras.filter((l) => l.name).length || 'chưa chọn'}</span>${icon('chev', 16)}</summary>
    <div class="in">${loraRows(f.loras, family)}</div></details>
  <div class="go"><button class="btn primary big" data-act="run">${icon('play')}Tạo ${total} ảnh</button></div>`;
}

function render() {
  const el = $('.form', root);
  const scroll = el.scrollTop;
  el.innerHTML = form();
  el.scrollTop = scroll;
}

function applyParams(p) {
  if (!p) return;
  const model = MODELS.some((m) => m.id === p.model) ? p.model : f.model;
  f = { ...f, model, ckpt: p.ckpt ?? f.ckpt, prompt: p.prompt ?? f.prompt, negative: p.negative ?? f.negative,
    width: p.width || f.width, height: p.height || f.height, size: p.size || f.size, steps: p.steps || f.steps, cfg: p.cfg ?? f.cfg,
    seed: p.seed ?? f.seed, sampler: p.sampler ?? f.sampler, hires: p.hires ? { ...f.hires, ...p.hires } : f.hires,
    loras: (p.loras || []).map((l) => (Array.isArray(l) ? { name: l[0], w: l[1] } : l)), turbo: p.extra?.turbo ?? f.turbo };
  save();
  render();
  toast('ok', 'Đã nạp thiết lập', p.prompt ? p.prompt.slice(0, 80) : '');
}

async function run() {
  if (!f.prompt.trim()) return toast('err', 'Prompt đang trống');
  if (f.model === 'krea2c' && !f.ckpt && !(S.opt?.krea_checkpoints || []).length) return toast('err', 'Chưa có checkpoint Krea2 trong SD-Data/Model/Krea');
  if (f.model === 'qwenimg' && !f.ckpt) return toast('err', 'Chọn checkpoint Qwen-Image (SD-Data/Model/Qwen)');
  await attempt(() => submit([{
    kind: 't2i', model: f.model, ckpt: f.ckpt, prompt: f.prompt, negative: f.negative, width: f.width, height: f.height, size: f.size, count: f.count,
    steps: f.model === 'qwen21' && f.turbo ? 8 : f.steps, cfg: f.cfg, seed: f.seed, sampler: f.sampler,
    hires: f.hires, loras: f.loras.filter((l) => l.name).map((l) => [l.name, l.w]), extra: { turbo: f.turbo },
  }]));
}

async function insertWildcard() {
  const box = $('#wcList', root);
  if (!box.hidden) { box.hidden = true; return; }
  const data = await attempt(() => sapi('/wildcards'));
  if (!data) return;
  box.hidden = false;
  box.innerHTML = data.items.length ? `<div class="pills">${data.items.map((w) => `<button class="pill" data-act="useWc" data-v="${esc(w.name)}" title="${esc(w.sample.join(' · '))}">__${esc(w.name)}__<span>${w.count}</span></button>`).join('')}</div>`
    : `<p class="note">Chưa có wildcard nào trong ${esc(data.dirs.join('; '))}. Tạo ở tab Wildcards.</p>`;
}

const ACTIONS = [
  { id: 'edit', label: 'Gửi sang Sửa ảnh', icon: 'wand', run: async (file) => { const n = await attempt(() => toInput(file)); if (n) handoff('edit', { inputs: [n] }); } },
  { id: 'video', label: 'Làm video từ ảnh này', icon: 'film', run: async (file) => { const n = await attempt(() => toInput(file)); if (n) handoff('video', { inputs: [n] }); } },
  { id: 'upscale', label: 'Upscale', icon: 'zoom', run: (file) => handoff('upscale', { file }) },
  { id: 'info', label: 'PNG Info', icon: 'info', run: (file) => handoff('history', { file }) },
];

export default {
  async mount(view) {
    root = view;
    view.innerHTML = '<div class="work"><div class="form"></div><div class="results"></div></div>';
    bindForm(view, () => f, {
      save, render,
      change(key) {
        if (key === 'size' || key === 'count') render();
        if (key === 'cfg') { const lbl = $('[data-k="negative"]', root)?.previousElementSibling; if (lbl) lbl.innerHTML = `Prompt phủ định <small>${f.cfg > 1 ? '' : '(chỉ dùng khi CFG lớn hơn 1)'}</small>`; }
      },
      set(key, value) {
        if (key === 'model') {
          Object.assign(f, DEFAULTS[value] || {});
          f.ckpt = (checkpoints() || [])[0]?.[0] || '';
        }
      },
      action(act, el) {
        if (act === 'run') return run();
        if (act === 'seedRandom') { f.seed = -1; save(); return render(); }
        if (act === 'wildcard') return insertWildcard();
        if (act === 'useWc') {
          const ta = $('#cPrompt', root);
          const pos = ta.selectionStart ?? ta.value.length;
          ta.value = ta.value.slice(0, pos) + `__${el.dataset.v}__` + ta.value.slice(pos);
          f.prompt = ta.value; save(); ta.focus();
        }
      },
    });
    view.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); } });
    panel = resultsPanel($('.results', view), { kinds: ['t2i'], label: 'Ảnh tạo ra hiện ở đây', actions: ACTIONS, reuse: (t) => applyParams(t) });
    if (!f.hires.model) f.hires.model = S.opt?.default_upscaler || '';
    render();
    panel.render();
    onState(() => panel.render());
    window.addEventListener('studio:options', () => { if (!f.hires.model) f.hires.model = S.opt?.default_upscaler || ''; render(); });
  },
  show() {
    const p = takeHandoff('create');
    if (p) applyParams(p);
    panel?.render();
  },
};
