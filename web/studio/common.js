// Comfy Studio — phần dùng chung: API, định dạng, form, ô ảnh vào, khung kết quả, đọc metadata PNG.

export const ROOT = location.pathname.replace(/\/studio(\/.*)?$/, '');
export const API = ROOT + '/autotask/api';
export const SAPI = ROOT + '/studio/api';
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* bộ nhớ trình duyệt bị chặn */ } },
};

async function request(url, body) {
  const init = body === undefined ? { cache: 'no-store' } : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch(url, init);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || data.error?.message || `HTTP ${res.status}`);
  return data;
}
export const api = (path, body) => request(API + path, body);
export const sapi = (path, body) => request(SAPI + path, body);
export const comfy = (path, body) => request(ROOT + path, body);

export const viewUrl = (f, preview) => `${ROOT}/view?filename=${encodeURIComponent(f.filename)}&subfolder=${encodeURIComponent(f.subfolder || '')}&type=${f.type || 'output'}${preview ? '&preview=webp;75' : ''}`;
export const inputUrl = (name, preview) => viewUrl({ filename: name.split('/').pop(), subfolder: name.includes('/') ? name.split('/').slice(0, -1).join('/') : '', type: 'input' }, preview);
// Ảnh thu nhỏ từ server (webp, cache 1 ngày): 320 cho ô nhỏ, 1280 cho ô xem, 2048 cho xem lớn. Ảnh gốc chỉ khi bấm Tải / Mở ảnh gốc.
export const thumbUrl = (f, w = 320) => `${SAPI}/thumb?filename=${encodeURIComponent(f.filename)}&subfolder=${encodeURIComponent(f.subfolder || '')}&type=${f.type || 'output'}&w=${w}`;
export const inputFile = (name) => ({ filename: name.split('/').pop(), subfolder: name.includes('/') ? name.split('/').slice(0, -1).join('/') : '', type: 'input' });
/** <img> thu nhỏ; server lỗi thì tự quay về ảnh gốc (video: ẩn ảnh, còn biểu tượng phim). */
export const thumbImg = (f, w = 320, attrs = '') => `<img ${attrs} src="${esc(thumbUrl(f, w))}" data-fallback="${isVideo(f.filename) ? '' : esc(viewUrl(f))}" alt="" decoding="async">`;
document.addEventListener('error', (e) => {
  const el = e.target;
  if (el.tagName !== 'IMG' || !('fallback' in el.dataset)) return;
  const next = el.dataset.fallback;
  delete el.dataset.fallback;
  if (next) el.src = next; else el.style.visibility = 'hidden';
}, true);
export const isVideo = (name) => /\.(mp4|webm|mov|mkv|gif)$/i.test(name || '');

export const fmtTime = (sec) => { sec = Math.max(0, Math.round(sec || 0)); const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = sec % 60; return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(2, '0'); };
export const fmtSize = (b) => (b >= 1024 ** 3 ? (b / 1024 ** 3).toFixed(1) + ' GB' : b >= 1024 ** 2 ? (b / 1024 ** 2).toFixed(0) + ' MB' : Math.round(b / 1024) + ' KB');
export const ago = (ts) => { const s = Date.now() / 1000 - ts; if (s < 60) return 'vừa xong'; if (s < 3600) return Math.floor(s / 60) + ' phút trước'; if (s < 86400) return Math.floor(s / 3600) + ' giờ trước'; return new Date(ts * 1000).toLocaleDateString('vi-VN'); };

// ---------- Icon ----------
const P = {
  sparkles: '<path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  bell: '<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  external: '<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  upload: '<path d="M12 16V4M7 9l5-5 5 5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  download: '<path d="M12 4v12M7 11l5 5 5-5"/><path d="M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4"/>',
  play: '<path d="M7 4l13 8-13 8z" fill="currentColor"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" stroke="none"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  alert: '<path d="M12 8v5M12 17h.01"/><circle cx="12" cy="12" r="9"/>',
  info: '<path d="M12 11v6M12 7h.01"/><circle cx="12" cy="12" r="9"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  rotate: '<path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/>',
  trash: '<path d="M4 7h16M10 11v6M14 11v6M5 7l1 13h12l1-13M9 7V4h6v3"/>',
  copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  film: '<rect x="2" y="3" width="20" height="18" rx="2"/><path d="M7 3v18M17 3v18M2 9h5M2 15h5M17 9h5M17 15h5"/>',
  wand: '<path d="m15 4 5 5M4 20l10-10M14 4l1-1M20 10l1-1M18 2v2M22 6h-2"/>',
  zoom: '<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3M11 8v6M8 11h6"/>',
  shuffle: '<path d="M16 3h5v5M4 20L21 3M21 16v5h-5M15 15l6 6M4 4l5 5"/>',
  left: '<path d="M15 6l-6 6 6 6"/>',
  right: '<path d="M9 6l6 6-6 6"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
};
export const icon = (n, size = 18) => `<svg class="ic" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${P[n] || ''}</svg>`;

// ---------- Toast ----------
export function toast(type, title, msg, ms = 3800) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.setAttribute('role', type === 'err' ? 'alert' : 'status');
  el.innerHTML = `<span class="t-ic">${icon(type === 'ok' ? 'check' : type === 'err' ? 'alert' : 'info', 16)}</span><div class="t-tx"><b>${esc(title)}</b>${msg ? `<p>${esc(msg)}</p>` : ''}</div><button aria-label="Đóng thông báo">${icon('x', 16)}</button>`;
  box.appendChild(el);
  while (box.children.length > 4) box.firstElementChild.remove();
  const kill = () => { el.classList.add('out'); setTimeout(() => el.remove(), 200); };
  el.querySelector('button').onclick = kill;
  setTimeout(kill, ms);
}
export async function attempt(fn, okTitle, okMsg) {
  try {
    const r = await fn();
    if (okTitle) toast('ok', okTitle, typeof okMsg === 'function' ? okMsg(r) : okMsg);
    return r;
  } catch (e) {
    toast('err', 'Không thực hiện được', e.message, 7000);
    return null;
  }
}

// ---------- Trạng thái chung (vỏ app.js cập nhật) ----------
export const S = { st: null, opt: null, ok: null, listeners: new Set(), handoff: {} };
export const onState = (fn) => { S.listeners.add(fn); return () => S.listeners.delete(fn); };
export const tasks = () => S.st?.tasks || [];

// Gửi dữ liệu sang tab khác ("Gửi sang Sửa ảnh", "Dùng lại thiết lập"…)
export function handoff(tab, payload) {
  S.handoff[tab] = payload;
  location.hash = '#' + tab;
}
export function takeHandoff(tab) {
  const p = S.handoff[tab];
  delete S.handoff[tab];
  return p;
}

// Ảnh / video ở output → tên file trong input (để LoadImage / LoadVideo đọc)
export async function toInput(f) {
  if (f.type === 'input' && !f.subfolder) return f.filename;
  return (await sapi('/to_input', { filename: f.filename, subfolder: f.subfolder || '', type: f.type || 'output' })).name;
}
export async function uploadFile(file) {
  const form = new FormData();
  form.append('image', file, file.name);
  form.append('overwrite', 'false');
  const res = await fetch(ROOT + '/upload/image', { method: 'POST', body: form });
  if (!res.ok) throw new Error(`Không upload được ${file.name} (HTTP ${res.status})`);
  const data = await res.json();
  return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
}

// ---------- Gửi task ----------
let submitting = false;
export async function submit(list, { quiet } = {}) {
  if (submitting) return [];
  submitting = true;
  let r;
  try { r = await api('/tasks', { tasks: list, run: true, origin: 'studio' }); } finally { setTimeout(() => { submitting = false; }, 600); }
  if (!r.added.length) throw new Error('Không có task hợp lệ (thiếu prompt hoặc ảnh vào)');
  if (!quiet) toast('ok', `Đã xếp ${r.added.length} task`, 'Chạy ngay sau việc đang chạy (nếu có)');
  window.dispatchEvent(new CustomEvent('studio:refresh'));
  return r.added;
}

// ---------- Khối form ----------
export const MODEL_FAMILY = {
  krea2: 'krea', krea2c: 'krea', krea2e: 'krea', zimg: 'zimg', qwen21: 'qwen', qwen21e: 'qwen', qwen2511: 'qwen', qwenimg: 'qwen', h3r2v: 'h3', h3fl2v: 'h3',
};
const FAM_LABEL = { krea: 'Krea2', zimg: 'Z-Image', qwen: 'Qwen', h3: 'MiniMax H3' };

export function modelCards(models, value, key = 'model') {
  return `<div class="models" role="radiogroup">${models.map((m) => `<button class="model ${value === m.id ? 'on' : ''} ${m.missing ? 'missing' : ''}" role="radio" aria-checked="${value === m.id}" data-act="set" data-k="${key}" data-v="${m.id}">
    <b>${esc(m.name)}</b><span>${esc(m.sub)}</span>${m.missing ? '<em>chưa có model</em>' : ''}</button>`).join('')}</div>`;
}
export function seg(key, options, value, cols) {
  return `<div class="seg" style="grid-template-columns:repeat(${cols || options.length},minmax(0,1fr))" role="radiogroup">${options.map(([v, l]) => `<button class="${String(value) === String(v) ? 'on' : ''}" role="radio" aria-checked="${String(value) === String(v)}" data-act="set" data-k="${key}" data-v="${esc(v)}">${esc(l)}</button>`).join('')}</div>`;
}
export function stepper(key, value, lo, hi) {
  return `<div class="stepper"><button data-act="step" data-k="${key}" data-d="-1" data-lo="${lo}" data-hi="${hi}" aria-label="Giảm">−</button><input type="number" data-k="${key}" data-num="${lo},${hi},1" value="${esc(value)}"><button data-act="step" data-k="${key}" data-d="1" data-lo="${lo}" data-hi="${hi}" aria-label="Tăng">+</button></div>`;
}
export function rangeField(key, label, hint, lo, hi, step, value) {
  return `<div class="field"><div class="range-row"><span class="lbl">${label} <small>${hint || ''}</small></span><input type="number" min="${lo}" max="${hi}" step="${step}" value="${esc(value)}" data-k="${key}" data-num="${lo},${hi},${step >= 1 ? 1 : 0}" aria-label="${label}"></div>
    <input type="range" min="${lo}" max="${hi}" step="${step}" value="${esc(value)}" data-k="${key}" data-num="${lo},${hi},${step >= 1 ? 1 : 0}" aria-label="${label}"></div>`;
}
export const switchBtn = (key, on, label) => `<button class="switch ${on ? 'on' : ''}" role="switch" aria-checked="${!!on}" aria-label="${esc(label || key)}" data-act="toggle" data-k="${key}"><i></i></button>`;

export function loraOptions(selected, family) {
  const all = S.opt?.loras || [];
  const groups = [
    [`Hợp với ${FAM_LABEL[family] || 'model này'}`, all.filter((l) => l.family === family)],
    ['Chưa rõ họ model', all.filter((l) => l.family === 'any')],
    ['Model khác', all.filter((l) => l.family !== family && l.family !== 'any')],
  ];
  const known = all.some((l) => l.name === selected);
  return `<option value="">— chọn LoRA —</option>${selected && !known ? `<option value="${esc(selected)}" selected>${esc(selected)} (không có)</option>` : ''}` +
    groups.filter(([, list]) => list.length).map(([label, list]) => `<optgroup label="${esc(label)}">${list.map((l) => `<option value="${esc(l.name)}" ${l.name === selected ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}</optgroup>`).join('');
}
export function loraRows(loras, family, max = 6) {
  const all = S.opt?.loras || [];
  const warn = loras.filter((l) => l.name).map((l) => {
    const info = all.find((x) => x.name === l.name);
    if (!info && S.opt) return `${l.name}: không có trên ComfyUI`;
    if (info && info.family !== 'any' && info.family !== family) return `${l.name}: có vẻ không thuộc ${FAM_LABEL[family]}`;
    return null;
  }).filter(Boolean);
  return `${loras.map((l, i) => `<div class="lora-row"><select class="input" data-k="loras.${i}.name" aria-label="LoRA ${i + 1}">${loraOptions(l.name, family)}</select>
    <input type="range" min="0" max="2" step="0.05" value="${esc(l.w)}" data-k="loras.${i}.w" data-num="-4,4,0" aria-label="Độ mạnh LoRA ${i + 1}"><span class="w">${(+l.w || 0).toFixed(2)}</span>
    <button class="icon-btn sm" data-act="delLora" data-i="${i}" aria-label="Bỏ LoRA ${i + 1}">${icon('x', 16)}</button></div>`).join('')}
    ${loras.length < max ? `<button class="link-btn" data-act="addLora">+ Thêm LoRA</button>` : ''}
    ${warn.length ? `<div class="warn-box">${esc(warn.join(' · '))}</div>` : ''}`;
}

export const SIZE_PRESETS = [
  ['1024x1024', 'Vuông 1024×1024'], ['1152x896', 'Ngang 1152×896'], ['1344x768', 'Ngang 16:9 1344×768'], ['1536x1024', 'Ngang 3:2 1536×1024'],
  ['896x1152', 'Dọc 896×1152'], ['768x1344', 'Dọc 9:16 768×1344'], ['1024x1536', 'Dọc 2:3 1024×1536'], ['1328x1328', 'Vuông 1328×1328 (Qwen)'],
];
export function sizePicker(f, presets = SIZE_PRESETS) {
  const cur = `${f.width}x${f.height}`;
  const known = presets.some(([v]) => v === cur);
  return `<select class="input mono" data-act-change="size" aria-label="Kích thước">${presets.map(([v, l]) => `<option value="${esc(v)}" ${v === cur ? 'selected' : ''}>${l}</option>`).join('')}<option value="custom" ${known ? '' : 'selected'}>Tuỳ chỉnh…</option></select>
    <div class="grid2"><label class="field"><span class="help">Rộng</span><input class="input mono" type="number" min="256" max="2048" step="16" data-k="width" data-num="256,2048,1" value="${esc(f.width)}"></label>
    <label class="field"><span class="help">Cao</span><input class="input mono" type="number" min="256" max="2048" step="16" data-k="height" data-num="256,2048,1" value="${esc(f.height)}"></label></div>`;
}

// Ô ảnh vào: kéo thả / chọn file / lấy từ thư viện input / dán từ Lịch sử
export function imageSlots(names, { max = 1, label = 'Ảnh vào', key = 'inputs', video = false, labels } = {}) {
  const cells = names.map((n, i) => `<figure class="slot"><span class="slot-tag">${esc(labels?.[i] || (max > 1 ? `${i + 1}` : ''))}</span>
      ${thumbImg(inputFile(n), 320, 'loading="lazy"')}
      <figcaption title="${esc(n)}">${esc(n)}</figcaption>
      <div class="slot-btns">${max > 1 && i ? `<button class="icon-btn sm" data-act="slotLeft" data-k="${key}" data-i="${i}" aria-label="Đưa lên trước">${icon('left', 14)}</button>` : ''}
      <button class="icon-btn sm" data-act="slotDel" data-k="${key}" data-i="${i}" aria-label="Bỏ ảnh">${icon('x', 14)}</button></div></figure>`).join('');
  const add = names.length < max ? `<label class="slot add" data-drop="${key}" data-max="${max}"><input type="file" accept="${video ? 'video/*' : 'image/*'}" ${max > 1 ? 'multiple' : ''} data-upload="${key}" data-max="${max}" hidden>
      ${icon('upload', 22)}<b>${video ? 'Chọn hoặc kéo thả video' : 'Chọn hoặc kéo thả ảnh'}</b><span>${max > 1 ? `tối đa ${max}` : ''}</span></label>
      <button class="slot add alt" data-act="pickInput" data-k="${key}" data-max="${max}" data-video="${video ? 1 : ''}">${icon('folder', 20)}<b>Thư viện input</b><span>file đã có trên Drive</span></button>` : '';
  return `<div class="slots" aria-label="${esc(label)}">${cells}${add}</div>`;
}

// ---------- Gắn sự kiện form ----------
export function getPath(obj, path) { return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj); }
export function setPath(obj, path, value) {
  const keys = path.split('.');
  let o = obj;
  keys.slice(0, -1).forEach((k) => { o = o[k]; });
  o[keys.at(-1)] = value;
}
function readNum(el) {
  const [lo, hi, int] = (el.dataset.num || '').split(',').map(Number);
  let n = parseFloat(String(el.value).replace(',', '.'));
  if (!Number.isFinite(n)) return null;
  if (int) n = Math.round(n);
  return clamp(n, Number.isFinite(lo) ? lo : -Infinity, Number.isFinite(hi) ? hi : Infinity);
}

/**
 * Gắn form vào phần tử root: data-k (giá trị), data-num (số), data-act (bấm), ô ảnh (upload / kéo thả / thư viện input).
 * hooks.change(key) sau mỗi thay đổi nhỏ (không vẽ lại); hooks.render() khi cần vẽ lại; hooks.action(act, el) cho thao tác riêng.
 */
export function bindForm(root, getForm, hooks) {
  const changed = (key, redraw) => { hooks.save?.(); redraw ? hooks.render() : hooks.change?.(key); };
  root.addEventListener('input', (e) => {
    const el = e.target, f = getForm();
    if (!el.dataset.k || el.tagName === 'SELECT' || el.type === 'checkbox') return;
    if (el.dataset.num) {
      const n = readNum(el);
      if (n == null) return;
      setPath(f, el.dataset.k, n);
      $$(`[data-k="${el.dataset.k}"]`, root).forEach((x) => { if (x !== el) x.value = n; });
      const w = el.closest('.lora-row')?.querySelector('.w');
      if (w) w.textContent = n.toFixed(2);
    } else setPath(f, el.dataset.k, el.value);
    changed(el.dataset.k, false);
  });
  root.addEventListener('change', async (e) => {
    const el = e.target, f = getForm();
    if (el.dataset.upload) return uploadInto(el.dataset.upload, [...el.files], +el.dataset.max);
    if (el.dataset.actChange === 'size') {
      if (el.value !== 'custom') { const [w, h] = el.value.split('x').map(Number); f.width = w; f.height = h; changed('size', true); }
      return;
    }
    if (!el.dataset.k) return;
    if (el.type === 'checkbox') setPath(f, el.dataset.k, el.checked);
    else if (el.tagName === 'SELECT') setPath(f, el.dataset.k, el.value);
    else if (el.dataset.num) { const n = readNum(el); if (n != null) { setPath(f, el.dataset.k, n); el.value = n; } }
    changed(el.dataset.k, el.tagName === 'SELECT' || el.type === 'checkbox');
  });
  root.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || !root.contains(b)) return;
    const f = getForm(), a = b.dataset.act, k = b.dataset.k, i = +b.dataset.i;
    if (a === 'set') { const cur = getPath(f, k); setPath(f, k, typeof cur === 'number' ? +b.dataset.v : b.dataset.v); hooks.set?.(k, b.dataset.v); return changed(k, true); }
    if (a === 'toggle') { const before = { ...f }; setPath(f, k, !getPath(f, k)); hooks.toggle?.(k, before); return changed(k, true); }
    if (a === 'step') { setPath(f, k, clamp((+getPath(f, k) || 0) + +b.dataset.d, +b.dataset.lo, +b.dataset.hi)); return changed(k, true); }
    if (a === 'addLora') { f.loras.push({ name: '', w: 1 }); return changed('loras', true); }
    if (a === 'delLora') { f.loras.splice(i, 1); return changed('loras', true); }
    if (a === 'slotDel') { getPath(f, k).splice(i, 1); return changed(k, true); }
    if (a === 'slotLeft') { const list = getPath(f, k); [list[i - 1], list[i]] = [list[i], list[i - 1]]; return changed(k, true); }
    if (a === 'pickInput') {
      const picked = await pickInput({ video: !!b.dataset.video, max: +b.dataset.max - getPath(f, k).length });
      if (picked.length) { getPath(f, k).push(...picked); changed(k, true); }
      return;
    }
    hooks.action?.(a, b);
  });
  root.addEventListener('dragover', (e) => { const z = e.target.closest('[data-drop]'); if (z) { e.preventDefault(); z.classList.add('over'); } });
  root.addEventListener('dragleave', (e) => { e.target.closest('[data-drop]')?.classList.remove('over'); });
  root.addEventListener('drop', (e) => {
    const z = e.target.closest('[data-drop]');
    if (!z) return;
    e.preventDefault(); e.stopPropagation();
    z.classList.remove('over');
    const studio = e.dataTransfer.getData('application/x-studio-file');
    if (studio) { addStudioFile(z.dataset.drop, JSON.parse(studio), +z.dataset.max); return; }
    uploadInto(z.dataset.drop, [...e.dataTransfer.files], +z.dataset.max);
  });
  async function uploadInto(key, list, max) {
    const f = getForm();
    const room = max - getPath(f, key).length;
    for (const file of list.slice(0, Math.max(0, room))) {
      const name = await attempt(() => uploadFile(file));
      if (name) getPath(f, key).push(name);
    }
    changed(key, true);
  }
  async function addStudioFile(key, file, max) {
    const f = getForm();
    if (getPath(f, key).length >= max) return;
    const name = await attempt(() => toInput(file));
    if (name) { getPath(f, key).push(name); changed(key, true); }
  }
}

// Hộp chọn file trong thư viện input
export async function pickInput({ video = false, max = 1 } = {}) {
  const opt = await refreshOptions();
  const list = (video ? opt?.input_videos : opt?.input_images) || [];
  return new Promise((resolve) => {
    const dlg = document.createElement('div');
    dlg.className = 'sheet';
    const chosen = new Set();
    dlg.innerHTML = `<div class="scrim" data-x></div><div class="panel"><header class="p-head"><h2>Thư viện input${video ? ' · video' : ''}</h2><button class="icon-btn" data-x aria-label="Đóng">${icon('x')}</button></header>
      <div class="p-body"><input class="input" placeholder="Lọc theo tên file…" data-filter>
      <div class="pick-grid">${list.length ? list.map((n) => `<button class="pick" data-n="${esc(n)}" title="${esc(n)}">${thumbImg(inputFile(n), 320, 'loading="lazy"')}<span>${esc(n)}</span></button>`).join('') : '<p class="note">Thư mục input chưa có file nào.</p>'}</div></div>
      <footer class="p-foot"><span class="note" data-count style="flex:1">Chọn tối đa ${max}</span><button class="btn" data-x>Huỷ</button><button class="btn primary" data-ok>Thêm</button></footer></div>`;
    document.body.appendChild(dlg);
    const close = (val) => { dlg.remove(); resolve(val); };
    dlg.addEventListener('click', (e) => {
      if (e.target.closest('[data-x]')) return close([]);
      if (e.target.closest('[data-ok]')) return close([...chosen]);
      const p = e.target.closest('.pick');
      if (!p) return;
      const n = p.dataset.n;
      if (chosen.has(n)) chosen.delete(n);
      else { if (chosen.size >= max) { if (max === 1) { chosen.clear(); $$('.pick.on', dlg).forEach((x) => x.classList.remove('on')); } else return; } chosen.add(n); }
      p.classList.toggle('on', chosen.has(n));
      $('[data-count]', dlg).textContent = `Đã chọn ${chosen.size}/${max}`;
      if (max === 1 && chosen.size) close([...chosen]);
    });
    $('[data-filter]', dlg).addEventListener('input', (e) => {
      const q = e.target.value.toLowerCase();
      $$('.pick', dlg).forEach((p) => { p.hidden = q && !p.dataset.n.toLowerCase().includes(q); });
    });
  });
}

export async function refreshOptions() {
  try { S.opt = await api('/options'); } catch { /* giữ bản cũ */ }
  return S.opt;
}

// ---------- Khung kết quả: xem lớn + lưới ảnh có cột Prompt / LoRA / Chỉ số ----------
const STATUS = { queued: 'Chờ', running: 'Đang chạy', done: 'Xong', error: 'Lỗi', stopped: 'Đã huỷ' };

export function taskStats(t) {
  const out = [[['video', 'vupscale', 'vswap'].includes(t.kind) ? 'Khung' : 'Kích thước', `${t.width}×${t.height}`]];
  if (t.kind === 'video') out.push(['Thời lượng', `${t.extra.seconds}s`]);
  if (!['upscale', 'vupscale', 'vswap'].includes(t.kind)) out.push(['Steps', t.steps], ['CFG', t.cfg]);
  out.push(['Seed', t.seeds.length ? t.seeds.slice(-2).join(', ') : t.seed < 0 ? 'ngẫu nhiên' : t.seed]);
  if (t.count > 1 || t.size > 1) out.push(['Batch', `${t.size} × ${t.count}`]);
  if (t.hires?.on && t.kind === 't2i') out.push(['HiRes', `${t.hires.model.replace(/\.(pth|safetensors)$/, '')} ${t.hires.factor}x`]);
  if (t.mode) out.push(['Chế độ', t.mode]);
  if (t.elapsed) out.push(['Thời gian', fmtTime(t.elapsed)]);
  return out;
}

/**
 * Khung kết quả cho một tab: lọc task Studio theo kinds, hiện ảnh lớn + danh sách.
 * actions: [{id, label, icon, run(file, task)}] cho nút dưới ảnh lớn.
 */
export function resultsPanel(el, { kinds, label, actions = [], reuse }) {
  const state = { sel: null };
  el.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-r]');
    if (!b) return;
    const r = b.dataset.r;
    const t = tasks().find((x) => x.id === +b.dataset.t);
    if (r === 'pick') { state.sel = { task: +b.dataset.t, index: +b.dataset.i }; render(); el.querySelector('.viewer')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }); return; }
    if (r === 'zoom') { const { task, file } = current(); if (file) lightbox(task.images, task.images.indexOf(file)); return; }
    if (r === 'reuse' && t) return reuse?.(t);
    if (r === 'stop' && t) return attempt(() => api(`/tasks/${t.id}/action`, { action: 'stop' }), 'Đã huỷ task');
    if (r === 'rerun' && t) return attempt(() => api(`/tasks/${t.id}/action`, { action: 'rerun' }), 'Đã chạy lại task');
    if (r === 'del' && t) return attempt(() => api(`/tasks/${t.id}/action`, { action: 'delete' })).then(() => window.dispatchEvent(new CustomEvent('studio:refresh')));
    if (r === 'clear') return attempt(() => api('/bulk', { action: 'clear_finished', origin: 'studio' }), 'Đã dọn danh sách', 'Ảnh/video vẫn ở Drive (tab Lịch sử)');
    if (r === 'act') {
      const { task, file } = current();
      const a = actions.find((x) => x.id === b.dataset.a);
      if (a && file) a.run(file, task);
      else if (b.dataset.a === 'reuse' && task) reuse?.(task);
    }
  });
  el.addEventListener('dragstart', (e) => {
    const th = e.target.closest('[data-file]');
    if (th) e.dataTransfer.setData('application/x-studio-file', th.dataset.file);
  });
  const mine = () => tasks().filter((t) => t.origin === 'studio' && kinds.includes(t.kind)).slice().reverse();
  function current() {
    const list = mine();
    let task = state.sel && list.find((t) => t.id === state.sel.task);
    if (!task) task = list.find((t) => t.images.length);
    if (!task) return {};
    const index = state.sel && task.id === state.sel.task ? clamp(state.sel.index, 0, task.images.length - 1) : task.images.length - 1;
    return { task, file: task.images[index] };
  }
  function render() {
    const list = mine();
    const { task, file } = current();
    const running = list.find((t) => t.status === 'running');
    const r = S.st?.runner || {};
    const viewer = file ? `<div class="viewer">${isVideo(file.filename)
      ? `<video src="${esc(viewUrl(file))}" poster="${esc(thumbUrl(file, 1280))}" controls playsinline preload="none"></video>`
      : `<button class="viewer-img" data-r="zoom" aria-label="Xem cỡ lớn">${thumbImg(file, 1280, `class="tb" style="background-image:url('${esc(thumbUrl(file, 320))}')"`)}</button>`}
      <div class="viewer-bar"><span class="mono" title="${esc(file.subfolder + '/' + file.filename)}">${esc(file.filename)}</span>
      <button class="btn sm" data-r="act" data-a="reuse">${icon('rotate', 15)}Dùng lại thiết lập</button>
      ${actions.map((a) => `<button class="btn sm" data-r="act" data-a="${a.id}">${icon(a.icon, 15)}${esc(a.label)}</button>`).join('')}
      <a class="btn sm" href="${esc(viewUrl(file))}" download="${esc(file.filename)}">${icon('download', 15)}Tải</a></div></div>`
      : `<div class="viewer empty">${running ? `<div class="spinner"></div><b>Đang tạo…</b><span>${esc(running.name)}</span>` : `<b>${esc(label)}</b><span>Kết quả hiện ở đây. Kéo ảnh nhỏ vào ô ảnh vào của tab khác để dùng tiếp.</span>`}</div>`;
    const rows = list.slice(0, 60).map((t) => {
      const tot = ['video', 'vupscale', 'vswap'].includes(t.kind) ? t.count : t.size * t.count;
      const prog = t.status === 'running' ? (r.step_max ? ` · bước ${r.step}/${r.step_max}` : '') : '';
      const thumbs = t.images.map((img, i) => `<button class="th ${task && t.id === task.id && img === file ? 'on' : ''}" data-r="pick" data-t="${t.id}" data-i="${i}" draggable="true" data-file="${esc(JSON.stringify(img))}" aria-label="Xem kết quả ${i + 1}">${thumbImg(img, 320, 'loading="lazy"')}${isVideo(img.filename) ? icon('film', 14) : ''}</button>`).join('');
      const pending = Math.max(0, tot - t.images.length);
      return `<div class="rrow s-${t.status}">
        <div class="rthumbs">${thumbs}${t.status === 'running' || t.status === 'queued' ? Array.from({ length: Math.min(pending, 4) }, () => '<span class="th ph"><span class="spinner sm"></span></span>').join('') : ''}${t.status === 'error' ? `<span class="th err">${icon('alert', 18)}</span>` : ''}</div>
        <div class="rcol"><span class="rk">Prompt</span><p class="rprompt">${esc(t.prompt || (t.inputs || []).join(', ') || '—')}</p>${t.error ? `<p class="rerr">${esc(t.error)}</p>` : ''}</div>
        <div class="rcol"><span class="rk">LoRA</span>${t.loras.length ? t.loras.map(([n, w]) => `<span class="chip">${esc(n.split('/').pop().replace(/\.safetensors$/, ''))} ${esc(w)}</span>`).join('') : '<span class="note">không dùng</span>'}</div>
        <div class="rcol"><span class="rk">Chỉ số</span><div class="rstats"><span class="badge s-${t.status}">${STATUS[t.status]}${prog}</span>${taskStats(t).map(([k, v]) => `<span><b>${k}</b> ${esc(v)}</span>`).join('')}</div>
          <div class="rbtns">${t.status === 'running' || t.status === 'queued' ? `<button class="link-btn" data-r="stop" data-t="${t.id}">Huỷ</button>` : `<button class="link-btn" data-r="rerun" data-t="${t.id}">Chạy lại</button>`}<button class="link-btn" data-r="reuse" data-t="${t.id}">Dùng lại</button>${t.status !== 'running' ? `<button class="link-btn danger" data-r="del" data-t="${t.id}">Bỏ</button>` : ''}</div></div>
      </div>`;
    }).join('');
    const html = `${viewer}<div class="rhead"><b>Kết quả</b><span class="note">${list.length} lượt tạo</span><span style="flex:1"></span>${list.some((t) => !['queued', 'running'].includes(t.status)) ? '<button class="link-btn" data-r="clear">Dọn danh sách</button>' : ''}</div>
      <div class="rlist">${rows || '<p class="note" style="padding:16px">Chưa có lượt tạo nào.</p>'}</div>`;
    if (el.__html !== html) {
      const playing = el.querySelector('.viewer video');
      if (playing && !playing.paused && file && playing.getAttribute('src') === viewUrl(file)) {
        // Đang xem video: chỉ cập nhật danh sách, không vẽ lại video
        el.querySelector('.rlist').outerHTML = `<div class="rlist">${rows || ''}</div>`;
        el.__html = null;
      } else { el.innerHTML = html; el.__html = html; }
    }
  }
  return { render, select: (taskId, index) => { state.sel = { task: taskId, index }; render(); } };
}

// ---------- Xem ảnh lớn ----------
export function lightbox(files, index = 0) {
  const box = document.createElement('div');
  box.className = 'lightbox';
  let i = clamp(index, 0, files.length - 1);
  const draw = () => {
    const f = files[i];
    box.innerHTML = `<div class="lb-head"><span class="mono">${i + 1}/${files.length} · ${esc(f.subfolder ? f.subfolder + '/' : '')}${esc(f.filename)}</span>
      <a href="${esc(viewUrl(f))}" target="_blank" rel="noopener">Mở ảnh gốc</a><button class="icon-btn" data-lb="x" aria-label="Đóng">${icon('x')}</button></div>
      <div class="lb-main"><button class="icon-btn lb-nav" data-lb="-1" ${i ? '' : 'disabled'} aria-label="Ảnh trước">${icon('left', 22)}</button>
      ${isVideo(f.filename) ? `<video src="${esc(viewUrl(f))}" poster="${esc(thumbUrl(f, 1280))}" controls autoplay></video>` : thumbImg(f, 2048, `class="tb" style="background-image:url('${esc(thumbUrl(f, 1280))}')"`)}
      <button class="icon-btn lb-nav" data-lb="1" ${i < files.length - 1 ? '' : 'disabled'} aria-label="Ảnh sau">${icon('right', 22)}</button></div>`;
  };
  const close = () => { box.remove(); document.removeEventListener('keydown', key); };
  const key = (e) => { if (e.key === 'Escape') close(); if (e.key === 'ArrowRight' && i < files.length - 1) { i++; draw(); } if (e.key === 'ArrowLeft' && i) { i--; draw(); } };
  box.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lb]');
    if (!b) { if (e.target.classList.contains('lb-main')) close(); return; }
    if (b.dataset.lb === 'x') return close();
    i = clamp(i + +b.dataset.lb, 0, files.length - 1); draw();
  });
  document.addEventListener('keydown', key);
  draw();
  document.body.appendChild(box);
}

// ---------- Metadata PNG (ComfyUI "prompt"/"studio", WebUI "parameters") ----------
export async function pngText(buffer) {
  const bytes = new Uint8Array(buffer);
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (!sig.every((b, i) => bytes[i] === b)) return null;
  const view = new DataView(buffer);
  const latin = new TextDecoder('latin1'), utf8 = new TextDecoder('utf-8'), strict = new TextDecoder('utf-8', { fatal: true });
  const out = {};
  for (let p = 8; p + 8 <= bytes.length;) {
    const len = view.getUint32(p);
    const type = latin.decode(bytes.subarray(p + 4, p + 8));
    const data = bytes.subarray(p + 8, p + 8 + len);
    if (type === 'tEXt') { const z = data.indexOf(0); const body = data.subarray(z + 1); let v; try { v = strict.decode(body); } catch { v = latin.decode(body); } out[latin.decode(data.subarray(0, z))] = v; }
    else if (type === 'iTXt') {
      const z = data.indexOf(0), key = latin.decode(data.subarray(0, z));
      const compressed = data[z + 1];
      let q = z + 3; q = data.indexOf(0, q) + 1; q = data.indexOf(0, q) + 1;
      const body = data.subarray(q);
      out[key] = compressed ? await inflate(body) : utf8.decode(body);
    } else if (type === 'zTXt') { const z = data.indexOf(0); out[latin.decode(data.subarray(0, z))] = await inflate(data.subarray(z + 2)); }
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  return out;
}
async function inflate(data) {
  try {
    const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'));
    return await new Response(stream).text();
  } catch { return ''; }
}

const num = (v) => (v === '' || v == null || !Number.isFinite(Number(v)) ? undefined : Number(v));
const str = (v) => (typeof v === 'string' ? v : v == null || typeof v === 'object' ? '' : String(v));
const KINDS = ['t2i', 'edit', 'video', 'upscale', 'vupscale', 'vswap'];
/** Làm sạch metadata đọc từ file (có thể do người khác tạo): không để giá trị lạ lọt vào form / HTML. */
export function cleanMeta(m) {
  if (!m || typeof m !== 'object') return null;
  const out = {
    source: str(m.source), kind: KINDS.includes(m.kind) ? m.kind : undefined, model: str(m.model) || undefined, ckpt: str(m.ckpt),
    mode: str(m.mode), prompt: str(m.prompt), negative: str(m.negative), label: str(m.label), sampler: str(m.sampler), name: str(m.name),
    width: num(m.width), height: num(m.height), size: num(m.size), steps: num(m.steps), cfg: num(m.cfg), seed: num(m.seed), raw: str(m.raw),
    loras: (Array.isArray(m.loras) ? m.loras : []).filter((l) => Array.isArray(l) && typeof l[0] === 'string').map((l) => [l[0], num(l[1]) ?? 1]).slice(0, 12),
    inputs: (Array.isArray(m.inputs) ? m.inputs : []).filter((x) => typeof x === 'string').slice(0, 10),
  };
  if (m.hires && typeof m.hires === 'object') out.hires = { on: !!m.hires.on, factor: num(m.hires.factor) ?? 1.5, model: str(m.hires.model), tile: num(m.hires.tile) ?? 512, denoise: num(m.hires.denoise) ?? 0.3 };
  if (m.extra && typeof m.extra === 'object') {
    out.extra = {};
    for (const k of ['resolution', 'ref_boost', 'seconds', 'multiplier', 'factor']) if (num(m.extra[k]) !== undefined) out.extra[k] = num(m.extra[k]);
    for (const k of ['turbo', 'first', 'last', 'vup', 'split']) if (k in m.extra) out.extra[k] = !!m.extra[k];
    for (const k of ['color', 'upscaler']) if (typeof m.extra[k] === 'string') out.extra[k] = m.extra[k];
  }
  return out;
}

/** Đọc thông số từ metadata: chunk "studio" (Comfy Studio), "prompt" (ComfyUI), "parameters" (Stable Diffusion WebUI). */
export function readMeta(text) {
  return cleanMeta(readMetaRaw(text));
}
function readMetaRaw(text) {
  if (!text) return null;
  if (text.studio) {
    try { return { source: 'Comfy Studio', ...JSON.parse(text.studio) }; } catch { /* thử nguồn khác */ }
  }
  if (text.parameters) {
    const body = text.parameters;
    const lines = body.split('\n');
    const ni = lines.findIndex((l) => /^negative prompt:/i.test(l)), pi = lines.findIndex((l) => /^steps:\s*\d/i.test(l));
    const end = [ni, pi].filter((x) => x >= 0).sort((a, b) => a - b)[0] ?? lines.length;
    const meta = { source: 'Stable Diffusion WebUI', prompt: lines.slice(0, end).join('\n').trim(), negative: '', loras: [] };
    if (ni >= 0) meta.negative = [lines[ni].replace(/^negative prompt:\s*/i, ''), ...lines.slice(ni + 1, pi > ni ? pi : lines.length)].join('\n').trim();
    const kv = {};
    if (pi >= 0) for (const part of lines.slice(pi).join(', ').split(/,\s*(?=[A-Za-z][\w ]*:)/)) { const k = part.indexOf(':'); if (k > 0) kv[part.slice(0, k).trim().toLowerCase()] = part.slice(k + 1).trim(); }
    const size = (kv.size || '').match(/(\d+)x(\d+)/);
    Object.assign(meta, { steps: +kv.steps || undefined, cfg: +kv['cfg scale'] || undefined, seed: +kv.seed || undefined, width: size ? +size[1] : undefined, height: size ? +size[2] : undefined, label: kv.model || '', sampler: kv.sampler || '' });
    for (const m of meta.prompt.matchAll(/<lora:([^:>]+):([\d.]+)>/g)) meta.loras.push([m[1], +m[2]]);
    meta.raw = body;
    return meta;
  }
  if (text.prompt) {
    try {
      const graph = JSON.parse(text.prompt);
      const nodes = Object.values(graph);
      const meta = { source: 'ComfyUI', prompt: '', negative: '', loras: [] };
      const proc = nodes.find((n) => n.class_type === 'ColabPromptProcessor');
      const enc = nodes.filter((n) => /TextEncode|ReferenceToVideo|ImageToVideo/.test(n.class_type) && typeof (n.inputs.text ?? n.inputs.prompt) === 'string');
      meta.prompt = proc?.inputs.text || enc[0]?.inputs.text || enc[0]?.inputs.prompt || '';
      for (const n of nodes) {
        if (n.class_type.startsWith('LoraLoader')) meta.loras.push([n.inputs.lora_name, n.inputs.strength_model]);
        if (/UNETLoader|CheckpointLoader|UnetLoaderGGUF/.test(n.class_type)) meta.label ||= n.inputs.unet_name || n.inputs.ckpt_name;
        if (n.class_type === 'KSampler' && meta.steps == null) Object.assign(meta, { steps: n.inputs.steps, cfg: n.inputs.cfg, seed: Array.isArray(n.inputs.seed) ? undefined : n.inputs.seed });
        if (/EmptyLatentImage|EmptySD3LatentImage/.test(n.class_type)) Object.assign(meta, { width: n.inputs.width, height: n.inputs.height });
        if (n.class_type === 'RandomNoise' && meta.seed == null) meta.seed = n.inputs.noise_seed;
      }
      meta.raw = JSON.stringify(graph, null, 1);
      return meta;
    } catch { return null; }
  }
  return null;
}

// ---------- So sánh trước / sau (kéo thanh giữa) ----------
export function compare(beforeUrl, afterUrl, title = 'So sánh trước / sau') {
  const box = document.createElement('div');
  box.className = 'lightbox';
  box.innerHTML = `<div class="lb-head"><span>${esc(title)} · kéo để so sánh</span><button class="icon-btn" data-x aria-label="Đóng">${icon('x')}</button></div>
    <div class="lb-main"><div class="cmp"><img src="${esc(afterUrl)}" alt="Sau"><div class="cmp-before"><img src="${esc(beforeUrl)}" alt="Trước"></div>
    <input type="range" min="0" max="100" value="50" aria-label="Vị trí so sánh"><span class="cmp-l">Trước</span><span class="cmp-r">Sau</span></div></div>`;
  const range = box.querySelector('input');
  const before = box.querySelector('.cmp-before');
  const sync = () => { before.style.clipPath = `inset(0 ${100 - range.value}% 0 0)`; };
  range.addEventListener('input', sync);
  sync();
  const close = () => { box.remove(); document.removeEventListener('keydown', key); };
  const key = (e) => { if (e.key === 'Escape') close(); };
  box.addEventListener('click', (e) => { if (e.target.closest('[data-x]')) close(); });
  document.addEventListener('keydown', key);
  document.body.appendChild(box);
}

// Kích thước theo tỉ lệ ảnh (≤ maxMP, bội số 16)
export function sizeFromImage(url, maxMP = 1.05) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const scale = Math.sqrt((maxMP * 1024 * 1024) / (img.naturalWidth * img.naturalHeight));
      const k = Math.min(1, scale) === 1 && img.naturalWidth * img.naturalHeight < maxMP * 1024 * 1024 ? 1 : scale;
      resolve({ width: Math.max(256, Math.round((img.naturalWidth * k) / 16) * 16), height: Math.max(256, Math.round((img.naturalHeight * k) / 16) * 16), natural: [img.naturalWidth, img.naturalHeight] });
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
