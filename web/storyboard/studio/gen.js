// Màn hình Studio: tạo ảnh / video tự do — loại, model, prompt, Negative (chỉ khi model dùng), tham số, lịch sử kết quả.
import { fmtElapsed } from '../lib/job.js';
import { exportPresets, makePreset, parsePresets, presetFromEntry, presetToForm } from '../lib/presets.js';
import { addRefs, batchSeeds, findModel, loraOptions, moveRef, upscaleRequest, resolveParams, studioModels, studioWarnings, usesNegative, validateStudio } from '../lib/studiogen.js';
import {
  ACTIVE, comfy, download, esc, groupOf, icon, mediaUrl, op, openPicker, patch, project, providerKey, refreshComfy, registerActions, registerFields,
  render, send, STATUS_LABEL, st, syncList, thumb, toast, ui,
} from './core.js';

// ---------- Form (nhớ trong trình duyệt này) ----------
const FORM_KEY = 'sb-studio-form';
const form = (() => {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(FORM_KEY) || '{}') || {}; } catch { /* bộ nhớ trình duyệt bị chặn */ }
  return {
    type: s.type === 'video' ? 'video' : 'image',
    model: s.model && typeof s.model === 'object' ? s.model : {},
    prompt: String(s.prompt || ''),
    negative: String(s.negative || ''),
    params: s.params && typeof s.params === 'object' ? s.params : {},
    refs: Array.isArray(s.refs) ? s.refs.filter((x) => typeof x === 'string') : [],
    target: String(s.target || ''),
    batchCount: Math.max(1, Math.min(16, Number(s.batchCount) || 1)),
    pickOpen: false,
    presetId: '',
    sending: false,
  };
})();
function save() {
  const { type, model, prompt, negative, params, refs, target, batchCount } = form;
  try { localStorage.setItem(FORM_KEY, JSON.stringify({ type, model, prompt, negative, params, refs, target, batchCount })); } catch { /* bỏ qua */ }
}

// ---------- Cấu hình đã lưu ----------
const presets = () => st.studio?.presets || [];
async function savePresets(list) {
  await send('studio:presets', { presets: list });
  st.studio.presets = list;
}
/** Lấy chữ đang gõ trong prompt / negative (chưa kịp lưu) trước khi lưu cấu hình. */
function syncText() {
  for (const k of ['prompt', 'negative']) {
    const el = document.querySelector(`[data-sg="${k}"]`);
    if (el) form[k] = el.value;
  }
  save();
}
function presetsHtml() {
  const list = presets();
  return `<div class="field gen-presets"><span>Cấu hình đã lưu <small>— prompt + model + tham số + ảnh đầu vào; xuất / nhập JSON</small></span>
    <select class="input" data-sg="presetId" aria-label="Cấu hình đã lưu"><option value="">${list.length ? '(chọn cấu hình)' : '(chưa có)'}</option>${list.map((p) => `<option value="${esc(p.id)}"${p.id === form.presetId ? ' selected' : ''}>${esc(p.name)} — ${p.type === 'video' ? 'video' : 'ảnh'}</option>`).join('')}</select>
    <div class="row">
      <button type="button" class="btn btn-sm" data-act="sg-preset-load"${form.presetId ? '' : ' disabled'}>${icon('upload')} Nạp</button>
      <button type="button" class="btn btn-sm" data-act="sg-preset-save">${icon('save')} Lưu form</button>
      <button type="button" class="btn btn-sm btn-ghost" data-act="sg-preset-delete"${form.presetId ? '' : ' disabled'} aria-label="Xoá cấu hình đang chọn">${icon('trash')}</button>
      <span class="grow"></span>
      <button type="button" class="btn btn-sm btn-ghost" data-act="sg-preset-export">${icon('download')} Xuất</button>
      <button type="button" class="btn btn-sm btn-ghost" data-act="sg-preset-import">${icon('upload')} Nhập</button>
    </div>
  </div>`;
}

const models = () => studioModels({ type: form.type, plenx: ui.providers.plenx?.studio || null, settings: st.settings?.providers || {} });
function current() {
  const list = models();
  return findModel(list, form.model[form.type]) || list[0];
}
const paramsOf = (m) => (form.params[m.id] ||= {});
const history = () => st.studio?.history || [];
const byId = (id) => history().find((e) => e.id === id);
export const studioBusy = () => history().some((e) => ACTIVE.has(e.status));

// ---------- Độ phân giải thật: đọc khi ảnh / video tải xong ----------
const dims = new Map(); // src -> "W×H"
function noteDim(el, w, h) {
  const src = el.getAttribute('src');
  if (!src || !w || !h || dims.get(src) === `${w}×${h}`) return;
  dims.set(src, `${w}×${h}`);
  render();
}
document.addEventListener('load', (ev) => {
  const el = ev.target;
  if (el.tagName === 'IMG' && el.hasAttribute('data-dim')) noteDim(el, el.naturalWidth, el.naturalHeight);
}, true);
document.addEventListener('loadedmetadata', (ev) => {
  const el = ev.target;
  if (el.tagName === 'VIDEO' && el.hasAttribute('data-dim')) noteDim(el, el.videoWidth, el.videoHeight);
}, true);

// ---------- Vẽ ----------
export function renderGen(view) {
  if (view.__key !== 'studio') {
    view.__key = 'studio';
    view.__html = undefined;
    view.innerHTML = `<div class="gen">
      <aside class="gen-form" aria-label="Tạo mới" data-slot="g-form"></aside>
      <main class="gen-main"><div data-slot="g-head"></div><div class="gen-grid" data-slot="g-grid"></div></main></div>`;
  }
  const slot = (n) => view.querySelector(`[data-slot="${n}"]`);
  patch(slot('g-form'), formHtml());
  renderHistory(slot('g-head'), slot('g-grid'));
}

function needs(m) {
  if (m.provider === 'comfy') {
    if (!st.server.base) return 'Cần kết nối ComfyUI (Kết nối API) để chạy model này.';
    if (ui.conn.status === 'err') return `ComfyUI đang lỗi kết nối: ${ui.conn.info}`;
  }
  if (m.provider === 'plenx' && !providerKey('plenx')) return 'Cần API key PlenX (Kết nối API).';
  if (m.provider === 'wirouter' && !providerKey('wirouter')) return 'Cần API key WiRouter (Kết nối API).';
  return '';
}

/** LoRA trên server hợp với model (bỏ LoRA của Krea2 / Qwen khi chọn cho H3). */
const loraChoices = (f) => loraOptions(f, ui.lists?.loras || []);
/** Tên ngắn gọn để chèn <lora:tên:1> vào prompt (bỏ thư mục và đuôi file). */
const loraTagName = (n) => n.split('/').pop().replace(/\.(safetensors|ckpt|pt|bin)$/i, '');
const lorasField = () => current()?.fields?.find((f) => f.kind === 'loras');

function lorasHtml(f) {
  const all = loraChoices(f);
  const rows = (paramsOf(current()).loras || []).map((l, li) => {
    const missing = ui.lists && !all.includes(l.name);
    const opts = (missing ? [l.name] : []).concat(all)
      .map((n) => `<option value="${esc(n)}"${n === l.name ? ' selected' : ''}>${esc(n)}${missing && n === l.name ? ' (không có trên server)' : ''}</option>`).join('');
    return `<div class="lora${missing ? ' missing' : ''}" data-sgli="${li}">
      <input type="checkbox" data-sgl="enabled"${l.enabled !== false ? ' checked' : ''} aria-label="Bật LoRA" style="width:18px;height:18px;accent-color:var(--accent)" />
      <select class="input" data-sgl="name" aria-label="Chọn LoRA" title="${esc(l.name)}">${opts}</select>
      <input class="input mono" type="number" min="-100" max="100" step="0.01" data-sgl="strength" value="${esc(l.strength ?? 1)}" aria-label="Strength" />
      <button type="button" class="icon-btn" data-act="sg-lora-remove" data-i="${li}" aria-label="Bỏ LoRA">${icon('x')}</button>
    </div>`;
  }).join('');
  const hint = f.hint ? ` <small>— ${esc(f.hint)}</small>` : '';
  return `<div class="field gen-wide"><span>${esc(f.label)}${hint}</span>${rows}
    <button type="button" class="btn btn-sm btn-dash" data-act="sg-lora-add"${ui.lists && !all.length ? ' disabled' : ''}>${icon('plus')} Thêm LoRA</button></div>`;
}

function fieldHtml(f, p) {
  if (f.kind === 'loras') return lorasHtml(f);
  const v = p[f.key];
  const attr = `data-sgp="${esc(f.key)}"`;
  const hint = f.hint ? ` <small>— ${esc(f.hint)}</small>` : '';
  if (f.kind === 'check') {
    return `<label class="check gen-wide"><input type="checkbox" ${attr}${v ? ' checked' : ''} /> <span>${esc(f.label)}${f.hint ? ` <small class="hint">— ${esc(f.hint)}</small>` : ''}</span></label>`;
  }
  if (f.kind === 'number') {
    return `<label class="field"><span>${esc(f.label)}</span><input class="input" type="number" ${attr} min="${f.min}" max="${f.max}" step="1" value="${esc(v)}" /></label>`;
  }
  if (f.kind === 'seed') {
    return `<label class="field"><span>${esc(f.label)}${hint}</span><input class="input mono" type="number" min="0" step="1" ${attr} value="${v ?? ''}" placeholder="ngẫu nhiên" /></label>`;
  }
  if (f.kind === 'lora') {
    const loras = (ui.lists?.loras || []).filter((l) => l.toLowerCase().includes(f.match));
    const opts = [...new Set([v, ...loras].filter(Boolean))];
    return `<label class="field gen-wide"><span>${esc(f.label)}${hint}</span><select class="input" ${attr}><option value="">(không)</option>${opts.map((l) => `<option${l === v ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  }
  return `<label class="field"><span>${esc(f.label)}${hint}</span><select class="input" ${attr}>${f.options.map((o) => `<option value="${esc(o.value)}"${o.value === String(v) ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select></label>`;
}

function refsHtml(m) {
  const p = project();
  const pool = p ? p.items.filter((it) => groupOf(p, it)?.kind !== 'audio').flatMap((it) => it.files.map((f, i) => ({ f, name: it.name, i }))) : [];
  const range = m.refs.min ? `cần ${m.refs.min}${m.refs.max > m.refs.min ? `–${m.refs.max}` : ''} ảnh` : `tuỳ chọn, tối đa ${m.refs.max}`;
  const picker = !form.pickOpen ? ''
    : pool.length ? `<div class="gen-pick">${pool.map((x) => `<button type="button" class="pick${form.refs.includes(x.f) ? ' on' : ''}" data-act="sg-ref-toggle" data-file="${esc(x.f)}" title="@${esc(x.name)}" aria-pressed="${form.refs.includes(x.f)}">${thumb(x.f)}<span>@${esc(x.name)}${x.i ? ` · ${x.i + 1}` : ''}</span></button>`).join('')}</div>`
      : `<p class="hint">${p ? 'Kho của dự án này chưa có ảnh.' : 'Chưa chọn dự án — chọn ở trang Dự án để lấy ảnh từ Kho.'}</p>`;
  return `<div class="field"><span>Ảnh đầu vào <small>— ${range}${m.engine === 'qwenedit' ? '; ảnh 1 quyết định khung' : ''}</small></span>
    <div class="gen-refs">${form.refs.map((f, i, all) => `<span class="gen-ref${i >= m.refs.max ? ' over' : ''}" draggable="true" data-ri="${i}" data-act="sg-ref-replace" data-i="${i}" role="button" tabindex="0" title="${esc(f)} — bấm để đổi ảnh, kéo để đổi vị trí">${thumb(f)}<b>${i + 1}</b><button type="button" class="x" data-act="sg-ref-remove" data-i="${i}" aria-label="Bỏ ảnh ${i + 1}">×</button>${i > 0 ? `<button type="button" class="mv l" data-act="sg-ref-move" data-i="${i}" data-d="-1" aria-label="Chuyển ảnh ${i + 1} lên trước">‹</button>` : ''}${i < all.length - 1 ? `<button type="button" class="mv r" data-act="sg-ref-move" data-i="${i}" data-d="1" aria-label="Chuyển ảnh ${i + 1} ra sau">›</button>` : ''}</span>`).join('')}
      ${form.refs.length < m.refs.max ? `<button type="button" class="gen-ref add" data-act="sg-upload" aria-label="Tải ảnh lên">${icon('plus', 18)}</button>` : ''}</div>
    ${form.refs.length > m.refs.max ? `<div class="msg warn">Model này nhận tối đa ${m.refs.max} ảnh — ảnh thừa sẽ không được gửi</div>` : ''}
    <div class="row">
      <button type="button" class="btn btn-sm" data-act="sg-pick-toggle" aria-expanded="${form.pickOpen}">${icon('image')} Từ Kho${p ? ` · ${esc(p.name)}` : ''}</button>
      <button type="button" class="btn btn-sm" data-act="sg-comfy-pick">${icon('image')} Thư viện ComfyUI</button>
      <button type="button" class="btn btn-sm" data-act="sg-upload">${icon('upload')} Tải lên</button>
    </div>
    ${picker}
  </div>`;
}

function formHtml() {
  const m = current();
  const p = resolveParams(m, paramsOf(m));
  const neg = usesNegative(m, p);
  const warn = needs(m);
  // Kiểm tra sớm: prompt gọi ảnh chưa có / ghi tỉ lệ, thời lượng khác với thông số.
  const checks = [
    ...validateStudio(m, { prompt: form.prompt, refs: form.refs }, { loras: ui.lists?.loras || null }).filter((e) => /<(Picture|Audio) |LoRA/.test(e)).map((text) => ({ text, err: true })),
    ...studioWarnings(m, { prompt: form.prompt, params: paramsOf(m) }).map((text) => ({ text })),
  ];
  return `<div class="gen-title"><h1>Studio</h1><p class="hint">Tạo ảnh hoặc video tự do, không cần dự án.</p></div>
    ${presetsHtml()}
    <div class="seg" role="group" aria-label="Loại kết quả">
      <button type="button" data-act="sg-type" data-v="video" aria-pressed="${form.type === 'video'}">${icon('film')} Video</button>
      <button type="button" data-act="sg-type" data-v="image" aria-pressed="${form.type === 'image'}">${icon('image')} Ảnh</button>
    </div>
    <label class="field"><span>Model</span><select class="input" data-sg="model">${models().map((x) => `<option value="${esc(x.id)}"${x.id === m.id ? ' selected' : ''}>${esc(x.label)}</option>`).join('')}</select></label>
    ${m.note ? `<p class="hint">${esc(m.note)}</p>` : ''}
    ${warn ? `<div class="msg warn">${esc(warn)}</div>` : ''}
    ${checks.map((c) => `<div class="msg ${c.err ? 'err' : 'warn'}">${esc(c.text)}</div>`).join('')}
    <label class="field"><span>Prompt <small>(tiếng Anh cho kết quả tốt nhất)</small></span>
      <textarea class="input" rows="6" data-sg="prompt" placeholder="${form.type === 'video' ? 'e.g. slow dolly-in on a rain-soaked neon street at night, a woman in a red coat turns to camera' : 'e.g. cinematic portrait of an old fisherman at dawn, soft rim light, 85mm'}">${esc(form.prompt)}</textarea></label>
    ${lorasField() ? `<label class="field"><span>Chèn LoRA vào prompt <small>— viết dạng &lt;lora:tên:độ_mạnh&gt;, được gỡ khỏi chữ gửi đi</small></span><select class="input" data-sg-insert-lora><option value="">(chọn LoRA để chèn)</option>${loraChoices(lorasField()).map((n) => `<option value="${esc(loraTagName(n))}">${esc(n)}</option>`).join('')}</select></label>` : ''}
    ${neg ? `<label class="field"><span>Negative prompt <small>— những thứ không muốn xuất hiện</small></span>
      <textarea class="input" rows="3" data-sg="negative" placeholder="e.g. blurry, lowres, extra fingers, watermark, text">${esc(form.negative)}</textarea></label>` : ''}
    ${m.refs.max ? refsHtml(m) : ''}
    ${m.fields.length ? `<div class="gen-params">${m.fields.map((f) => fieldHtml(f, p)).join('')}</div>` : ''}
    <label class="field gen-batch"><span>Batch count <small>— số lượt chạy nối tiếp (1–16); seed cố định thì tăng dần mỗi lượt</small></span><input class="input" type="number" min="1" max="16" step="1" data-sg="batchCount" value="${form.batchCount}" /></label>
    <button type="button" class="btn btn-cta" data-act="sg-run"${form.sending ? ' disabled' : ''}>${form.sending ? 'Đang gửi…' : `${icon('sparkles')} ${form.type === 'video' ? 'Tạo video' : 'Tạo ảnh'}`}</button>`;
}

function fileUrl(f) {
  if (!f) return '';
  if (f.src) return mediaUrl(f.src);
  const c = comfy();
  return f.out && c ? c.viewUrl(f.out) : '';
}

function ratioOf(e) {
  const p = e.params || {};
  const a = p.aspect || (p.size ? p.size.replace('x', ':') : '');
  const m = String(a).split(' ')[0].match(/^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/);
  return m ? `${m[1]} / ${m[2]}` : e.type === 'video' ? '16 / 9' : '1 / 1';
}

function mediaHtml(e, target) {
  const ratio = ratioOf(e);
  if (e.status === 'done' && e.files?.length) {
    if (e.type === 'video') {
      const f = e.files[0];
      return `<div class="gm" style="--ratio:${ratio}"><video controls playsinline preload="metadata" src="${esc(fileUrl(f))}"${f.thumb ? ` poster="${esc(f.thumb)}"` : ''} data-dim></video></div>`;
    }
    return `<div class="gm${e.files.length > 1 ? ' multi' : ''}" style="--ratio:${ratio}">${e.files.map((f, i) => {
      const u = fileUrl(f);
      return `<span class="gimg"><a href="${esc(u)}" target="_blank" rel="noopener" title="Xem ảnh gốc" data-lightbox><img src="${esc(u)}" alt="Kết quả ${i + 1}" loading="lazy" data-dim /></a>${target && f.src ? `<button type="button" class="gadd" data-act="sg-to-asset" data-id="${esc(e.id)}" data-i="${i}" title="Thêm vào @${esc(target.name)}" aria-label="Thêm ảnh ${i + 1} vào @${esc(target.name)}">${icon('plus')}</button>` : ''}</span>`;
    }).join('')}</div>`;
  }
  const inner = ACTIVE.has(e.status)
    ? `<span class="spin" aria-hidden="true"></span><span>${e.status === 'queued' ? 'Đang chờ…' : e.type === 'video' ? 'Đang tạo video…' : 'Đang tạo ảnh…'}</span>`
    : e.status === 'error' ? `${icon('x', 22)}<span>Không tạo được</span>` : '<span>Không có file</span>';
  return `<div class="gm empty" style="--ratio:${ratio}">${inner}</div>`;
}

function bodyHtml(e) {
  const active = ACTIVE.has(e.status);
  const end = e.finishedAt || (active ? Date.now() : null);
  const elapsed = end && e.createdAt ? fmtElapsed(end - e.createdAt) : null;
  const renderTime = e.startedAt && e.finishedAt ? fmtElapsed(e.finishedAt - e.startedAt) : null;
  const first = e.files?.[0];
  const real = first && (dims.get(fileUrl(first)) || (first.width && first.height ? `${first.width}×${first.height}` : null));
  const meta = [
    elapsed && (active ? elapsed : `Tổng ${elapsed}`),
    renderTime && `chạy ${renderTime}`,
    real || e.expected,
    first?.duration ? `${Math.round(first.duration * 10) / 10} giây` : null,
    e.seed != null ? `seed ${e.seed}` : null,
  ].filter(Boolean).join(' · ');
  const label = active ? 'Huỷ và xoá' : 'Xoá';
  const upscaled = String(e.model).startsWith('upscale-');
  return `<div class="row" style="flex-wrap:nowrap;gap:6px"><span class="badge b-${esc(e.status)}">${esc(STATUS_LABEL[e.status] || e.status)}</span><span class="gmodel">${icon(e.type === 'video' ? 'film' : 'image')}${esc(e.modelLabel || e.model)}</span></div>
    <p class="gprompt" title="${esc(e.prompt)}">${esc(e.prompt)}</p>
    ${e.negative ? `<p class="gneg" title="${esc(e.negative)}"><b>Negative:</b> ${esc(e.negative)}</p>` : ''}
    ${meta ? `<div class="meta-line${active ? ' live' : ''}">${esc(meta)}</div>` : ''}
    ${e.status === 'error' ? `<div class="msg err">${esc(e.error || 'Lỗi không rõ')}</div>` : ''}
    <div class="row gactions">
      ${upscaled ? '' : `<button type="button" class="btn btn-sm btn-ghost" data-act="sg-reuse" data-id="${esc(e.id)}" title="Đưa prompt và tham số lên form">${icon('copy')} Dùng lại</button>`}
      ${e.status === 'done' && e.files?.length && !upscaled ? `<button type="button" class="btn btn-sm btn-ghost" data-act="sg-upscale" data-id="${esc(e.id)}" title="${e.type === 'video' ? 'SeedVR2 ×2 — khoảng 2–2,5 phút cho mỗi giây video' : 'Real-ESRGAN ×2 — vài giây mỗi ảnh'}">${icon('sparkles')} Upscale ×2</button>` : ''}
      ${e.type === 'video' && e.status === 'done' && first ? `<a class="btn btn-sm btn-ghost" href="${esc(fileUrl(first))}" target="_blank" rel="noopener">${icon('download')} Mở file</a>` : ''}
      ${upscaled ? '' : `<button type="button" class="btn btn-sm btn-ghost" data-act="sg-preset-from" data-id="${esc(e.id)}" title="Lưu prompt và cấu hình của task này vào Cấu hình đã lưu">${icon('save')} Lưu cấu hình</button>`}
      <span class="grow"></span>
      <button type="button" class="icon-btn danger" data-act="sg-delete" data-id="${esc(e.id)}" aria-label="${label} mục này" title="${label}">${icon('trash')}</button>
    </div>`;
}

function renderHistory(head, grid) {
  const h = history();
  const p = project();
  const items = p ? p.items.filter((it) => groupOf(p, it)?.kind !== 'audio') : [];
  const target = items.find((i) => i.id === form.target) || null;
  const hasImages = h.some((e) => e.type === 'image' && e.status === 'done');
  patch(head, `<div class="page-head gen-head">
    <div class="grow"><h2>Kết quả</h2><p>${h.length ? `${h.length} mục · mới nhất trước · giữ tối đa 50` : 'Chưa có gì — nhập prompt rồi bấm Tạo.'}</p></div>
    ${items.length && hasImages ? `<label class="row" style="gap:6px;font-size:13px;color:var(--muted)">Thêm ảnh vào Kho
      <select class="input" data-sg="target" style="width:auto"><option value="">(chọn mục)</option>${items.map((it) => `<option value="${esc(it.id)}"${it.id === form.target ? ' selected' : ''}>@${esc(it.name)}</option>`).join('')}</select></label>` : ''}
    ${h.some((e) => !ACTIVE.has(e.status)) ? `<button type="button" class="btn btn-sm btn-ghost" data-act="sg-clear">${icon('trash')} Xoá mục đã xong</button>` : ''}
  </div>`);
  syncList(grid, h.map((e) => e.id), (id) => {
    const el = document.createElement('article');
    el.className = 'gcard';
    el.dataset.id = id;
    el.innerHTML = '<div class="gcard-media"></div><div class="gcard-body"></div>';
    return el;
  });
  const cards = new Map([...grid.children].map((c) => [c.dataset.id, c]));
  for (const e of h) {
    const el = cards.get(e.id);
    if (!el) continue;
    patch(el.firstElementChild, mediaHtml(e, target));
    patch(el.lastElementChild, bodyHtml(e));
  }
}

// ---------- Hành động ----------
async function run() {
  const m = current();
  const dom = (k) => document.querySelector(`[data-sg="${k}"]`);
  if (dom('prompt')) form.prompt = dom('prompt').value;
  if (dom('negative')) form.negative = dom('negative').value;
  save();
  const params = resolveParams(m, paramsOf(m));
  const payload = {
    type: form.type,
    modelId: m.id,
    prompt: form.prompt.trim(),
    negative: usesNegative(m, params) ? form.negative.trim() : '',
    params,
    refs: form.refs.slice(0, m.refs.max),
  };
  const errs = validateStudio(m, payload, { loras: ui.lists?.loras || null });
  if (errs.length) return toast(errs.join('\n'), true);
  const warns = studioWarnings(m, { prompt: payload.prompt, params });
  if (warns.length && !confirm(`${warns.join('\n')}\n\nVẫn gửi?`)) return undefined;
  form.sending = true;
  render();
  try {
    // Batch count: mỗi lượt là một mục kết quả riêng (seed cố định thì +1 mỗi lượt).
    const seeds = batchSeeds(params.seed ?? null, form.batchCount);
    for (const seed of seeds) await send('studio:gen', { ...payload, params: { ...params, seed } });
    toast(seeds.length > 1 ? `Đã gửi ${seeds.length} lượt: ${m.label}` : `Đã gửi: ${m.label}`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    form.sending = false;
    render();
  }
}

registerActions({
  'sg-preset-save': async () => {
    syncText();
    const m = current();
    const name = prompt('Tên cấu hình', `${m.label} · ${form.prompt.replace(/\s+/g, ' ').trim().slice(0, 30)}`);
    if (name === null) return undefined;
    const p = makePreset(form, name);
    await savePresets([p, ...presets()]);
    form.presetId = p.id;
    render();
    return toast(`Đã lưu cấu hình "${p.name}"`);
  },
  'sg-preset-load': () => {
    const p = presets().find((x) => x.id === form.presetId);
    if (!p) return toast('Chọn một cấu hình trong danh sách', true);
    Object.assign(form, presetToForm(form, p));
    save();
    render();
    return toast(`Đã nạp "${p.name}"`);
  },
  'sg-preset-delete': async () => {
    const p = presets().find((x) => x.id === form.presetId);
    if (!p || !confirm(`Xoá cấu hình "${p.name}"?`)) return undefined;
    await savePresets(presets().filter((x) => x.id !== p.id));
    form.presetId = '';
    render();
    return undefined;
  },
  'sg-preset-export': () => {
    const list = presets();
    if (!list.length) return toast('Chưa có cấu hình nào để xuất', true);
    download(`studio-presets-${new Date().toISOString().slice(0, 10)}.json`, exportPresets(list));
    return undefined;
  },
  'sg-preset-import': () => document.getElementById('file-presets').click(),
  'sg-preset-from': async (el) => {
    const e = byId(el.dataset.id);
    if (!e) return undefined;
    const p = presetFromEntry(e);
    await savePresets([p, ...presets()]);
    form.presetId = p.id;
    render();
    return toast(`Đã lưu cấu hình "${p.name}"`);
  },
  'sg-lora-add': () => {
    const f = lorasField();
    const name = f && loraChoices(f)[0];
    if (!name) return toast('ComfyUI chưa có LoRA nào — kiểm tra Kết nối API', true);
    const raw = paramsOf(current());
    raw.loras = [...(raw.loras || []), { name, strength: 1, enabled: true }];
    save();
    render();
  },
  'sg-lora-remove': (el) => {
    const raw = paramsOf(current());
    raw.loras = (raw.loras || []).filter((_, i) => i !== Number(el.dataset.i));
    save();
    render();
  },
  'sg-type': (el) => { form.type = el.dataset.v === 'video' ? 'video' : 'image'; save(); render(); },
  'sg-run': run,
  'sg-pick-toggle': () => { form.pickOpen = !form.pickOpen; render(); },
  'sg-comfy-pick': () => openPicker({
    title: 'Chọn ảnh đầu vào từ thư viện ComfyUI',
    kind: 'image',
    onPick: (files) => {
      const m = current();
      const r = addRefs(form.refs, files, m.refs.max);
      form.refs = r.refs;
      save();
      render();
      if (r.dropped) toast(`${m.label} nhận tối đa ${m.refs.max} ảnh — bỏ ${r.dropped} ảnh`, true);
    },
  }),
  'sg-ref-replace': (el) => {
    const i = Number(el.dataset.i);
    return openPicker({
      title: `Đổi ảnh ${i + 1} (<Picture ${i + 1}>)`,
      kind: 'image',
      onPick: (files) => {
        const f = files.find((x) => x !== form.refs[i]) || files[0];
        if (!f) return;
        // Ảnh đã có ở vị trí khác: đổi chỗ hai ảnh để không bị trùng.
        const other = form.refs.indexOf(f);
        if (other >= 0 && other !== i) form.refs[other] = form.refs[i];
        form.refs[i] = f;
        save();
        render();
        if (files.length > 1) toast('Chỉ dùng ảnh chọn đầu tiên để thay', true);
      },
    });
  },
  'sg-ref-move': (el) => {
    const i = Number(el.dataset.i);
    form.refs = moveRef(form.refs, i, i + Number(el.dataset.d));
    save();
    render();
  },
  'sg-ref-remove': (el) => { form.refs.splice(Number(el.dataset.i), 1); save(); render(); },
  'sg-ref-toggle': (el) => {
    const f = el.dataset.file;
    const m = current();
    if (form.refs.includes(f)) form.refs = form.refs.filter((x) => x !== f);
    else if (form.refs.length >= m.refs.max) return toast(`${m.label} nhận tối đa ${m.refs.max} ảnh`, true);
    else form.refs.push(f);
    save();
    render();
  },
  'sg-upload': () => {
    if (!comfy()) return toast('Cần kết nối ComfyUI để tải ảnh lên — ảnh được lưu trong thư mục input của ComfyUI', true);
    document.getElementById('file-studio').click();
  },
  'sg-upscale': async (el) => {
    const e = byId(el.dataset.id);
    const c = comfy();
    if (!e || !c) return toast('Upscale chạy trên ComfyUI — hãy kết nối ComfyUI', true);
    if (e.type === 'video') {
      const secs = Math.round((e.files[0]?.duration || 0) * 10) / 10;
      if (!confirm(`Upscale video ×2 bằng SeedVR2${secs ? ` (${secs} giây)` : ''}: khoảng 2–2,5 phút cho mỗi giây video, GPU bận suốt thời gian đó. Tiếp tục?`)) return undefined;
    }
    let n = 0;
    for (let i = 0; i < e.files.length; i++) {
      const req = upscaleRequest(e, i, { factor: 2, viewUrl: (out) => c.viewUrl(out) });
      if (req) { await send('studio:gen', req); n++; }
    }
    return toast(n ? `Đã gửi ${n} job upscale` : 'Không có file để upscale', !n);
  },
  'sg-reuse': (el) => {
    const e = byId(el.dataset.id);
    if (!e) return;
    Object.assign(form, { type: e.type, prompt: e.prompt, refs: [...(e.refs || [])] });
    form.model[e.type] = e.model;
    if (e.negative) form.negative = e.negative;
    form.params[e.model] = { ...e.params };
    save();
    document.activeElement?.blur?.();
    render();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  },
  'sg-delete': async (el) => {
    const e = byId(el.dataset.id);
    if (!e) return;
    if (ACTIVE.has(e.status) && !confirm('Mục này đang chạy — huỷ và xoá? (PlenX không huỷ được, credit có thể vẫn bị trừ)')) return;
    await send('studio:delete', { id: e.id });
  },
  'sg-clear': async () => {
    if (!confirm('Xoá mọi mục đã xong / lỗi khỏi lịch sử? File trên ComfyUI / PlenX vẫn còn.')) return;
    await send('studio:clear');
  },
  'sg-to-asset': async (el) => {
    const e = byId(el.dataset.id);
    const f = e?.files?.[Number(el.dataset.i)];
    const it = project()?.items.find((i) => i.id === form.target);
    if (!f?.src || !it) return toast('Chọn mục trong Kho ở ô "Thêm ảnh vào Kho"', true);
    if (it.files.includes(f.src)) return toast(`@${it.name} đã có ảnh này`);
    await op({ type: 'item.update', id: it.id, patch: { files: [...it.files, f.src] } });
    toast(`Đã thêm ảnh vào @${it.name}`);
  },
});

registerFields((el) => {
  const k = el.dataset.sg;
  if (k) {
    if (k === 'model') form.model[form.type] = el.value;
    else if (k === 'presetId') form.presetId = el.value;
    else if (k === 'batchCount') form.batchCount = Math.max(1, Math.min(16, Math.floor(Number(el.value) || 1)));
    else form[k] = el.value; // prompt, negative, target
    save();
    if (k === 'model' || k === 'target') render();
    return null;
  }
  if (el.dataset.sgl) {
    const l = paramsOf(current()).loras?.[Number(el.closest('[data-sgli]')?.dataset.sgli)];
    if (l) {
      const k = el.dataset.sgl;
      l[k] = k === 'enabled' ? el.checked : k === 'strength' ? Number(el.value) : el.value;
      save();
      render();
    }
    return null;
  }
  if (el.dataset.sgp) {
    paramsOf(current())[el.dataset.sgp] = el.type === 'checkbox' ? el.checked : el.value;
    save();
    render();
    return null;
  }
  return undefined;
});

// Giữ chữ đang gõ (bấm Tạo ngay sau khi gõ vẫn dùng bản mới nhất).
document.addEventListener('input', (ev) => {
  const k = ev.target.dataset?.sg;
  if (k === 'prompt' || k === 'negative') { form[k] = ev.target.value; save(); }
});

document.getElementById('file-studio').addEventListener('change', async (ev) => {
  const files = [...ev.target.files];
  ev.target.value = '';
  const c = comfy();
  if (!c || !files.length) return;
  const m = current();
  const room = Math.max(0, m.refs.max - form.refs.length);
  if (!room) return toast(`${m.label} nhận tối đa ${m.refs.max} ảnh`, true);
  toast(`Đang tải lên ${Math.min(room, files.length)} ảnh…`);
  try {
    for (const f of files.slice(0, room)) form.refs.push(await c.upload(f, f.name));
    save();
    render();
    toast(files.length > room ? `Đã tải lên ${room} ảnh (bỏ ${files.length - room} ảnh vượt giới hạn)` : 'Đã tải lên');
    refreshComfy();
  } catch (e) {
    toast(`Tải lên lỗi: ${e.message}`, true);
  }
});

// Kéo-thả ảnh đầu vào để đổi thứ tự (<Picture N> đi theo thứ tự mới).
let dragRef = null;
document.addEventListener('dragstart', (ev) => {
  const el = ev.target.closest?.('.gen-ref[data-ri]');
  if (!el) return;
  dragRef = Number(el.dataset.ri);
  ev.dataTransfer.effectAllowed = 'move';
  ev.dataTransfer.setData('text/plain', String(dragRef));
  el.classList.add('dragging');
});
document.addEventListener('dragover', (ev) => {
  const el = dragRef !== null && ev.target.closest?.('.gen-ref[data-ri]');
  if (!el) return;
  ev.preventDefault();
  document.querySelectorAll('.gen-ref.drop').forEach((x) => x !== el && x.classList.remove('drop'));
  el.classList.add('drop');
});
document.addEventListener('drop', (ev) => {
  const el = dragRef !== null && ev.target.closest?.('.gen-ref[data-ri]');
  if (!el) return;
  ev.preventDefault();
  form.refs = moveRef(form.refs, dragRef, Number(el.dataset.ri));
  dragRef = null;
  save();
  render();
});
document.addEventListener('dragend', () => {
  dragRef = null;
  document.querySelectorAll('.gen-ref.dragging, .gen-ref.drop').forEach((x) => x.classList.remove('dragging', 'drop'));
});

// Chèn <lora:tên:1> vào prompt tại con trỏ.
document.addEventListener('change', (ev) => {
  const sel = ev.target.closest?.('[data-sg-insert-lora]');
  if (!sel || !sel.value) return;
  const ta = document.querySelector('[data-sg="prompt"]');
  const tag = `<lora:${sel.value}:1>`;
  const at = ta ? ta.selectionEnd ?? ta.value.length : form.prompt.length;
  const before = (ta ? ta.value : form.prompt).slice(0, at);
  const after = (ta ? ta.value : form.prompt).slice(at);
  form.prompt = `${before}${before && !/\s$/.test(before) ? ' ' : ''}${tag}${after && !/^\s/.test(after) ? ' ' : ''}${after}`;
  sel.value = '';
  save();
  if (ta) { ta.value = form.prompt; ta.focus(); }
  render();
}, true);

// Nhập file cấu hình JSON (một cấu hình, danh sách, hoặc file đã xuất). Trùng id thì thay bằng bản mới.
document.getElementById('file-presets')?.addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  ev.target.value = '';
  if (!f) return;
  try {
    const incoming = parsePresets(await f.text());
    const ids = new Set(incoming.map((p) => p.id));
    await savePresets([...incoming, ...presets().filter((p) => !ids.has(p.id))]);
    form.presetId = incoming[0].id;
    render();
    toast(`Đã nhập ${incoming.length} cấu hình`);
  } catch (e) {
    toast(e.message, true);
  }
});
