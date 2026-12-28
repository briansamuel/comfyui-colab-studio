// Tab Sửa ảnh: Qwen Image Edit 2511 · Qwen Image 2.1 (tối đa 10 ảnh) · Krea2 Edit.
import {
  $, MODEL_FAMILY, S, attempt, bindForm, compare, esc, handoff, icon, imageSlots, inputUrl, loraRows, modelCards, onState,
  rangeField, resultsPanel, seg, sizeFromImage, stepper, store, submit, switchBtn, takeHandoff, toInput, toast, viewUrl,
} from './common.js';

const KEY = 'cs_form_edit';
const MODELS = [
  { id: 'qwen2511', name: 'Qwen Edit 2511', sub: 'Lightning 8 bước · 1–3 ảnh', file: 'qwen2511', max: 3 },
  { id: 'qwen21e', name: 'Qwen Image 2.1', sub: 'Turbo 8 bước · tối đa 10 ảnh', file: 'qwen21', max: 10 },
  { id: 'krea2e', name: 'Krea2 Edit', sub: 'sửa theo câu lệnh · 1 ảnh', file: 'krea2', max: 1 },
];
const QWEN_MODES = { lightning_4: [4, 1], lightning_8: [8, 1], full_40: [40, 4], merged: [8, 1] };
const KREA_MODES = { turbo: [8, 1], raw: [20, 3] };

const blank = () => ({
  model: 'qwen2511', ckpt: '', mode: 'lightning_8', prompt: '', negative: '', inputs: [], size: 1, count: 1, steps: 8, cfg: 1, seed: -1,
  loras: [], turbo: true, resolution: 1024, ref_boost: 4, width: 1024, height: 1024, upscale: false,
});
let f = { ...blank(), ...store.get(KEY, {}) };
let root, panel;
const save = () => store.set(KEY, f);
const maxImages = () => MODELS.find((m) => m.id === f.model)?.max || 1;

function checkpoints() {
  const list = S.opt?.qwen_checkpoints || [];
  if (f.model === 'qwen2511') return [['', 'qwen_image_edit_2511 · chính thức'], ...list.filter((c) => c.qwen === 'edit').map((c) => [c.name, c.name])];
  if (f.model === 'qwen21e') return [['', 'qwen_image_2.1 · chính thức'], ...list.filter((c) => c.qwen === '2.1').map((c) => [c.name, c.name])];
  return null;
}

function form() {
  const opt = S.opt || {};
  const models = MODELS.map((m) => ({ ...m, missing: S.opt && !opt.models?.[m.file]?.file }));
  const ckpts = checkpoints();
  const cur = models.find((m) => m.id === f.model);
  const turboQwen = f.model === 'qwen21e' && f.turbo;
  return `
  <section class="grp"><h3>Model sửa</h3>${modelCards(models, f.model)}
    ${ckpts && ckpts.length > 1 ? `<label class="field"><span class="lbl">Checkpoint <small>SD-Data/Model/Qwen</small></span><select class="input mono" data-k="ckpt">${ckpts.map(([v, l]) => `<option value="${esc(v)}" ${v === f.ckpt ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></label>` : ''}
    ${cur?.missing ? `<div class="err-box">Chưa có model ${esc(cur.name)}: bật ${esc(opt.hints?.[f.model] || '')} ở Cell 1.</div>` : ''}
    ${f.model === 'qwen2511' ? `<span class="lbl">Chế độ</span>${seg('mode', [['lightning_4', '4 bước'], ['lightning_8', '8 bước'], ['full_40', '40 bước'], ['merged', 'Gộp sẵn']], f.mode)}
      <span class="note">${{ lightning_4: 'Nhanh nhất, ảnh dễ bệt màu', lightning_8: 'Sạch nhất khi thử thực tế (mặc định)', full_40: 'Không Lightning, cfg 4, ~5 phút/ảnh', merged: 'Checkpoint đã trộn Lightning (AIO/Rapid): không thêm LoRA Lightning' }[f.mode] || ''}</span>` : ''}
    ${f.model === 'krea2e' ? `<span class="lbl">Chế độ</span>${seg('mode', [['turbo', 'Turbo · 8 bước'], ['raw', 'Raw · 20 bước (xoá vật lớn)']], f.mode)}<span class="note">License LoRA krea2_general_edit_v2: dùng cá nhân / phi thương mại.</span>` : ''}
    ${f.model === 'qwen21e' ? `<div class="row"><span class="lbl" style="flex:1">Turbo LoRA + lịch 8 bước</span>${switchBtn('turbo', f.turbo, 'Turbo')}</div>` : ''}
  </section>
  <section class="grp"><h3>Ảnh vào <small>${maxImages() > 1 ? `tối đa ${maxImages()} · ảnh 1 quyết định khung` : '1 ảnh'}</small></h3>
    ${imageSlots(f.inputs, { max: maxImages(), label: 'Ảnh vào' })}
    ${f.model === 'qwen21e' ? '<span class="note">Gọi ảnh trong câu lệnh bằng "Picture 1", "Picture 2"…</span>' : ''}
  </section>
  <section class="grp">
    <label class="field"><span class="lbl">Câu lệnh sửa <small>nhận __wildcard__, {a|b}, &lt;lora:tên:0.8&gt;</small></span>
      <textarea class="input prompt-box" rows="4" data-k="prompt" placeholder="Ví dụ: đổi nền thành bãi biển nắng, giữ nguyên người và trang phục">${esc(f.prompt)}</textarea></label>
    ${f.cfg > 1 ? `<label class="field"><span class="lbl">Prompt phủ định</span><textarea class="input" rows="2" data-k="negative">${esc(f.negative)}</textarea></label>` : ''}
  </section>
  <section class="grp"><h3>Kích thước, số lượng &amp; seed</h3>
    ${f.model === 'krea2e' ? `<div class="row"><span class="lbl" style="flex:1">Kích thước ra <small>≤ 2 MP, nên cùng tỉ lệ ảnh gốc</small></span><button class="link-btn" data-act="fitSize">Theo ảnh gốc</button></div>
      <div class="grid2"><label class="field"><span class="help">Rộng</span><input class="input mono" type="number" data-k="width" data-num="256,2048,1" value="${esc(f.width)}"></label><label class="field"><span class="help">Cao</span><input class="input mono" type="number" data-k="height" data-num="256,2048,1" value="${esc(f.height)}"></label></div>
      ${rangeField('ref_boost', 'Độ bám ảnh gốc', 'đa số kiểu sửa: 4', 0, 8, 0.5, f.ref_boost)}` : ''}
    ${f.model === 'qwen21e' ? rangeField('resolution', 'Cạnh ảnh tham chiếu', '0 = giữ nguyên ảnh gốc', 0, 2048, 64, f.resolution) : ''}
    ${f.model === 'qwen2511' ? '<span class="note">Kích thước ra theo ảnh 1 (tự đưa về ~1 MP).</span>' : ''}
    <div class="grid2"><div class="field"><span class="lbl">Batch size</span>${stepper('size', f.size, 1, 8)}</div><div class="field"><span class="lbl">Batch count</span>${stepper('count', f.count, 1, 50)}</div></div>
    ${turboQwen ? '' : rangeField('steps', 'Steps', '', 1, 60, 1, f.steps)}
    ${rangeField('cfg', 'CFG', '', 1, 10, 0.5, f.cfg)}
    <div class="field"><span class="lbl">Seed <small>−1 = ngẫu nhiên mỗi lượt</small></span><div class="row"><input class="input mono" type="number" data-k="seed" data-num="-1,9007199254740991,1" value="${esc(f.seed)}" style="flex:1"><button class="icon-btn" data-act="seedRandom" title="Ngẫu nhiên" style="border:1.5px solid var(--line2)">${icon('shuffle')}</button></div></div>
  </section>
  ${f.model !== 'krea2e' ? `<details class="grp" ${f.loras.length ? 'open' : ''}><summary><b>LoRA</b><span class="hint">${f.model === 'qwen2511' ? 'LoRA cho Qwen Edit 2509/2511' : 'LoRA cho Qwen Image 2.1'}</span>${icon('chev', 16)}</summary><div class="in">${loraRows(f.loras, MODEL_FAMILY[f.model])}</div></details>` : ''}
  <section class="grp"><div class="row"><span class="lbl" style="flex:1">Phóng to kết quả <small>4x-UltraSharp ×2, chạy sau khi sửa xong</small></span>${switchBtn('upscale', f.upscale, 'Phóng to')}</div></section>
  <div class="go"><button class="btn primary big" data-act="run">${icon('wand')}Sửa ${f.size * f.count} ảnh</button></div>`;
}

function render() {
  const el = $('.form', root);
  const scroll = el.scrollTop;
  el.innerHTML = form();
  el.scrollTop = scroll;
}

function applyParams(p) {
  if (!p) return;
  if (p.model && MODELS.some((m) => m.id === p.model)) f.model = p.model;
  if (p.inputs?.length) f.inputs = p.inputs.slice(0, maxImages());
  if (p.model && MODELS.some((m) => m.id === p.model)) {
    Object.assign(f, { model: p.model, ckpt: p.ckpt || '', mode: p.mode || f.mode, prompt: p.prompt ?? f.prompt, negative: p.negative ?? '',
      size: p.size || f.size, steps: p.steps || f.steps, cfg: p.cfg ?? f.cfg, seed: p.seed ?? f.seed,
      loras: (p.loras || []).map((l) => (Array.isArray(l) ? { name: l[0], w: l[1] } : l)) });
    if (p.extra) Object.assign(f, { turbo: p.extra.turbo ?? f.turbo, resolution: p.extra.resolution ?? f.resolution, ref_boost: p.extra.ref_boost ?? f.ref_boost });
    if (p.width) Object.assign(f, { width: p.width, height: p.height });
  }
  save();
  render();
}

async function run() {
  if (!f.inputs.length) return toast('err', 'Chưa có ảnh vào');
  if (!f.prompt.trim()) return toast('err', 'Câu lệnh sửa đang trống');
  const steps = f.model === 'qwen21e' && f.turbo ? 8 : f.steps;
  const added = await attempt(() => submit([{
    kind: 'edit', model: f.model, ckpt: f.model === 'krea2e' ? '' : f.ckpt, mode: f.model === 'qwen21e' ? '' : f.mode, prompt: f.prompt, negative: f.negative,
    inputs: f.inputs, width: f.width, height: f.height, size: f.size, count: f.count, steps, cfg: f.cfg, seed: f.seed,
    loras: f.model === 'krea2e' ? [] : f.loras.filter((l) => l.name).map((l) => [l.name, l.w]),
    extra: { turbo: f.turbo, resolution: f.resolution, ref_boost: f.ref_boost },
  }]));
  if (added?.length && f.upscale) { pendingUpscale.add(added[0]); pendingSince[added[0]] = Date.now(); }
}

// "Phóng to kết quả": khi task sửa ảnh xong thì xếp thêm task upscale cho từng ảnh
const pendingUpscale = new Set(store.get('cs_edit_upscale', []));
const pendingSince = {};
function chainUpscale() {
  for (const id of [...pendingUpscale]) {
    const t = (S.st?.tasks || []).find((x) => x.id === id);
    // Task chưa có trong danh sách (lượt cập nhật cũ): chờ thêm, chỉ bỏ khi mất hẳn > 2 phút
    if (!t) { if (Date.now() - (pendingSince[id] ||= Date.now()) > 120000) pendingUpscale.delete(id); continue; }
    if (['error', 'stopped'].includes(t.status)) { pendingUpscale.delete(id); continue; }
    if (t.status !== 'done') continue;
    pendingUpscale.delete(id);
    (async () => {
      const inputs = [];
      for (const img of t.images) { const n = await attempt(() => toInput(img)); if (n) inputs.push(n); }
      if (inputs.length) await attempt(() => submit(inputs.map((n) => ({ kind: 'upscale', model: 'esrgan', name: `${t.name} · upscale`, inputs: [n], extra: { upscaler: S.opt?.default_upscaler || '4x-UltraSharp', factor: 2 } })), { quiet: true }), 'Đã xếp upscale cho ảnh vừa sửa');
    })();
  }
  store.set('cs_edit_upscale', [...pendingUpscale]);
}

const ACTIONS = [
  { id: 'again', label: 'Sửa tiếp từ bản này', icon: 'wand', run: async (file) => { const n = await attempt(() => toInput(file)); if (n) { f.inputs = [n]; save(); render(); toast('ok', 'Đã đưa ảnh vào ô ảnh 1'); } } },
  { id: 'compare', label: 'So sánh', icon: 'image', run: (file, task) => { if (task.inputs[0]) compare(inputUrl(task.inputs[0]), viewUrl(file)); } },
  { id: 'video', label: 'Làm video từ ảnh này', icon: 'film', run: async (file) => { const n = await attempt(() => toInput(file)); if (n) handoff('video', { inputs: [n] }); } },
  { id: 'upscale', label: 'Upscale', icon: 'zoom', run: (file) => handoff('upscale', { file }) },
];

export default {
  async mount(view) {
    root = view;
    view.innerHTML = '<div class="work"><div class="form"></div><div class="results"></div></div>';
    bindForm(view, () => f, {
      save, render,
      change(key) { if (key === 'size' || key === 'count') render(); },
      set(key, value) {
        if (key === 'model') {
          f.ckpt = '';
          f.inputs = f.inputs.slice(0, maxImages());
          if (value === 'qwen2511') { f.mode = 'lightning_8'; [f.steps, f.cfg] = QWEN_MODES.lightning_8; }
          if (value === 'krea2e') { f.mode = 'turbo'; [f.steps, f.cfg] = KREA_MODES.turbo; }
          if (value === 'qwen21e') { f.steps = f.turbo ? 8 : 25; f.cfg = 1; }
        }
        if (key === 'mode') [f.steps, f.cfg] = (f.model === 'krea2e' ? KREA_MODES : QWEN_MODES)[value] || [f.steps, f.cfg];
      },
      async action(act) {
        if (act === 'run') return run();
        if (act === 'seedRandom') { f.seed = -1; save(); return render(); }
        if (act === 'fitSize') {
          if (!f.inputs[0]) return toast('info', 'Chưa có ảnh vào');
          const s = await sizeFromImage(inputUrl(f.inputs[0]), 2);
          if (s) { f.width = s.width; f.height = s.height; save(); render(); toast('ok', `Ảnh gốc ${s.natural[0]}×${s.natural[1]} → ${s.width}×${s.height}`); }
        }
      },
    });
    view.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run(); } });
    panel = resultsPanel($('.results', view), { kinds: ['edit'], label: 'Ảnh đã sửa hiện ở đây', actions: ACTIONS, reuse: (t) => applyParams(t) });
    render();
    panel.render();
    onState(() => { panel.render(); chainUpscale(); });
    window.addEventListener('studio:options', render);
  },
  show() {
    const p = takeHandoff('edit');
    if (p) { applyParams(p); toast('ok', 'Đã đưa ảnh vào Sửa ảnh'); }
    panel?.render();
  },
};
