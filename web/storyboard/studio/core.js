// Lõi dùng chung của Studio: state, gửi lệnh, vẽ DOM theo khoá, thumbnail, gợi ý @tên, hộp thoại dùng chung.
import { ComfyClient } from '../lib/comfy-api.js';
import { isRemote } from '../lib/media.js';
import { nameKey } from '../lib/mentions.js';
import { applyOp } from '../lib/ops.js';
import { resolveScene } from '../lib/tags.js';
import { splitPath } from '../lib/util.js';

// ---------- Icons (Lucide) ----------
const ICONS = {
  plus: '<path d="M5 12h14"/><path d="M12 5v14"/>',
  save: '<path d="M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"/><path d="M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7"/><path d="M7 3v4a1 1 0 0 0 1 1h7"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  stop: '<rect x="5" y="5" width="14" height="14" rx="2"/>',
  sparkles: '<path d="m12 3-1.9 5.8L4 10l6.1 1.2L12 17l1.9-5.8L20 10l-6.1-1.2Z"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
  image: '<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m17 8-5-5-5 5"/><path d="M12 3v12"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  music: '<path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/>',
  copy: '<rect width="14" height="14" x="8" y="8" rx="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>',
  eye: '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  lock: '<rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  film: '<rect width="18" height="18" x="3" y="3" rx="2"/><path d="M7 3v18"/><path d="M3 7.5h4"/><path d="M3 12h18"/><path d="M3 16.5h4"/><path d="M17 3v18"/><path d="M17 7.5h4"/><path d="M17 16.5h4"/>',
  clapper: '<path d="M20.2 6 3 11l-.9-2.4c-.3-1.1.3-2.2 1.3-2.5l13.5-4c1.1-.3 2.2.3 2.5 1.3Z"/><path d="m6.2 5.3 3.1 3.9"/><path d="m12.4 3.4 3.1 4"/><path d="M3 11h18v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>',
  link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
  grip: '<circle cx="9" cy="12" r="1"/><circle cx="9" cy="5" r="1"/><circle cx="9" cy="19" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="15" cy="5" r="1"/><circle cx="15" cy="19" r="1"/>',
  pencil: '<path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z"/><path d="m15 5 4 4"/>',
  arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
};
export const icon = (name, size) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"${size ? ` style="width:${size}px;height:${size}px"` : ''}>${ICONS[name] || ''}</svg>`;
export const hydrateIcons = (root = document) =>
  root.querySelectorAll('[data-icon]').forEach((el) => {
    if (!el.dataset.iconDone) { el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon)); el.dataset.iconDone = '1'; }
  });

// ---------- Helpers ----------
export const $ = (s, r = document) => r.querySelector(s);
export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const send = (cmd, payload = {}) =>
  chrome.runtime.sendMessage({ cmd, ...payload }).then((r) => {
    if (!r?.ok) throw new Error(r?.error || 'Lỗi không xác định');
    return r.data;
  });

let toastTimer;
export function toast(text, isErr = false) {
  const el = $('#toast');
  el.textContent = text;
  el.classList.toggle('err', isErr);
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, isErr ? 8000 : 4000);
}

export function download(name, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
}

// ---------- State ----------
export const ACTIVE = new Set(['queued', 'running']);
export const STATUS_LABEL = { queued: 'Chờ', running: 'Đang chạy', done: 'Xong', error: 'Lỗi', lost: 'Mất theo dõi' };
export const st = { server: { base: '' }, projects: [], activeId: null, settings: null, studio: { history: [], presets: [] } };
export const ui = {
  route: 'projects',
  conn: { status: 'idle', info: '' }, // ComfyUI
  lists: null, // { images, audios, loras } từ ComfyUI
  providers: {}, // kết quả kiểm tra WiRouter / PlenX
  selectedScene: null,
  selectedItem: null,
  variantIdx: 0,
  runErrors: {},
  sending: false,
  filter: { projects: 'all', projectQuery: '', group: 'all', source: 'all', assetQuery: '' },
  shotSize: localStorage.getItem('sb-shot-size') || 'm',
};

export async function loadState() {
  const s = await chrome.storage.local.get(['server', 'projects', 'activeId', 'settings', 'studio']);
  Object.assign(st, {
    server: s.server || { base: '' }, projects: s.projects || [], activeId: s.activeId || null, settings: s.settings || null,
    studio: {
      history: Array.isArray(s.studio?.history) ? s.studio.history : [],
      presets: Array.isArray(s.studio?.presets) ? s.studio.presets : [],
    },
  });
}
export const project = () => st.projects.find((p) => p.id === st.activeId) || null;
export const comfy = () => (st.server.base ? new ComfyClient(st.server.base) : null);
export const groupOf = (p, item) => p.groups.find((g) => g.id === item?.groupId);
export const providerKey = (name) => st.settings?.providers?.[name]?.key || '';
export const sceneEngine = (p, s) => s.engine || p.defaults.engine || 'comfy';

/** Áp op ngay trên bản trong trang (ô nhập không bị vẽ lại bằng dữ liệu cũ), rồi gửi background. */
export function op(o) {
  const p = project();
  if (p) {
    try {
      const next = applyOp(p, o);
      st.projects = st.projects.map((x) => (x.id === p.id ? next : x));
    } catch (e) {
      toast(e.message, true);
      return Promise.resolve();
    }
  }
  return send('op', { op: o }).catch((e) => { toast(e.message, true); loadState().then(() => render()); });
}

// ---------- Vẽ DOM theo khoá ----------
let renderer = () => {};
export const setRenderer = (fn) => { renderer = fn; };
export function render() { renderer(); }

const isTyping = (a) => a?.matches?.('textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([type="range"])');
let pointerDown = false;
document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
const releasePointer = () => { if (pointerDown) { pointerDown = false; setTimeout(render, 0); } };
document.addEventListener('click', () => setTimeout(releasePointer, 0), true);
document.addEventListener('pointerup', () => setTimeout(releasePointer, 50), true);
document.addEventListener('pointercancel', releasePointer, true);
document.addEventListener('focusout', () => setTimeout(render, 0));

/** Thay nội dung el khi html đổi; hoãn khi đang gõ trong el hoặc đang nhấn chuột (nút dưới con trỏ không bị huỷ). */
export function patch(el, html) {
  if (!el || el.__html === html) return;
  if (el.__html !== undefined && (pointerDown || (el.contains(document.activeElement) && isTyping(document.activeElement)))) return;
  el.innerHTML = html;
  el.__html = html;
  hydrateIcons(el);
  observeThumbs(el);
}

/** Khung màn hình gồm các khu vẽ riêng (ô tìm kiếm đang gõ không chặn lưới cập nhật). */
export function slots(view, key, names, shellClass = '') {
  if (view.__key !== key) {
    view.innerHTML = `<div class="${shellClass}">${names.map((n) => `<div data-slot="${n}"></div>`).join('')}</div>`;
    view.__html = undefined;
    view.__key = key;
  }
  return Object.fromEntries(names.map((n) => [n, view.querySelector(`[data-slot="${n}"]`)]));
}

/** Giữ các phần tử con theo id (thẻ đang phát video không bị dựng lại). */
export function syncList(container, ids, makeShell) {
  const existing = new Map([...container.children].map((c) => [c.dataset.id, c]));
  ids.forEach((id, i) => {
    const el = existing.get(id) || makeShell(id);
    if (container.children[i] !== el) container.insertBefore(el, container.children[i] || null);
    existing.delete(id);
  });
  existing.forEach((el) => el.remove());
}

// ---------- Thumbnail ----------
// ComfyUI chỉ trả ảnh gốc (chậm qua tunnel) -> thu nhỏ một lần, lưu Cache Storage theo tên file.
const THUMB_PX = 400; // nét trên màn hình HiDPI (DPR ~2)
const thumbMem = new Map();
const thumbQueue = [];
let thumbActive = 0;
const thumbKey = (file) => `https://thumb.local/${encodeURIComponent(file)}`;

export const mediaUrl = (file, type = 'input') => {
  if (isRemote(file)) return file;
  const c = comfy();
  return c && file ? c.viewUrl({ ...splitPath(file), type }) : '';
};

async function makeThumb(file) {
  const cache = await caches.open('sb-thumbs-400').catch(() => null);
  const hit = await cache?.match(thumbKey(file));
  if (hit) return URL.createObjectURL(await hit.blob());
  const src = isRemote(file) ? file : comfy()?.viewUrl({ ...splitPath(file), type: 'input' }, 'webp;60');
  if (!src) throw new Error('Chưa kết nối ComfyUI');
  const res = await fetch(src);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bmp = await createImageBitmap(await res.blob());
  const scale = Math.min(1, THUMB_PX / Math.min(bmp.width, bmp.height));
  const canvas = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  const small = await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 });
  if (!file.startsWith('data:')) await cache?.put(thumbKey(file), new Response(small, { headers: { 'content-type': 'image/webp' } }));
  return URL.createObjectURL(small);
}
function pumpThumbs() {
  while (thumbActive < 4 && thumbQueue.length) {
    const { file, resolve, reject } = thumbQueue.shift();
    thumbActive++;
    makeThumb(file).then(resolve, reject).finally(() => { thumbActive--; pumpThumbs(); });
  }
}
function getThumb(file) {
  if (!thumbMem.has(file)) {
    const p = new Promise((resolve, reject) => { thumbQueue.push({ file, resolve, reject }); pumpThumbs(); })
      .then((url) => { thumbMem.set(file, url); return url; })
      .catch((e) => { thumbMem.delete(file); throw e; });
    thumbMem.set(file, p);
  }
  return Promise.resolve(thumbMem.get(file));
}
const thumbObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    thumbObserver.unobserve(e.target);
    const img = e.target;
    getThumb(img.dataset.thumb).then((url) => { img.src = url; }, () => { img.title = 'Không tải được ảnh'; img.style.opacity = '.25'; });
  }
}, { rootMargin: '300px' });
export function observeThumbs(root) {
  root.querySelectorAll('img[data-thumb]:not([src])').forEach((img) => {
    const ready = thumbMem.get(img.dataset.thumb);
    if (typeof ready === 'string') img.src = ready;
    else thumbObserver.observe(img);
  });
}
/** <img> thumbnail cho file ảnh; audio/không có file -> icon. */
export const thumb = (file, kind = 'image', cls = '') =>
  kind === 'audio' || !file
    ? `<span class="ph ${cls}">${icon(kind === 'audio' ? 'music' : 'image')}</span>`
    : `<img class="${cls}" data-thumb="${esc(file)}" alt="" />`;

// ---------- Hành động & ô nhập (đăng ký từ từng màn hình) ----------
const ACTIONS = {};
const FIELD_HANDLERS = [];
export const registerActions = (obj) => Object.assign(ACTIONS, obj);
export const registerFields = (fn) => FIELD_HANDLERS.push(fn);

// Ảnh gốc toàn màn hình: mọi <a data-lightbox href="ảnh gốc">; bấm ảnh / Esc / nền để đóng.
document.addEventListener('click', (ev) => {
  const a = ev.target.closest('a[data-lightbox]');
  if (!a || ev.ctrlKey || ev.metaKey || ev.shiftKey || ev.button !== 0) return;
  ev.preventDefault();
  const dlg = document.getElementById('dlg-lightbox');
  document.getElementById('lightbox-img').src = a.href;
  document.getElementById('lightbox-open').href = a.href;
  dlg.showModal();
});
document.getElementById('dlg-lightbox')?.addEventListener('click', (ev) => {
  if (ev.target.id !== 'lightbox-open') ev.currentTarget.close();
});

document.addEventListener('click', (ev) => {
  const el = ev.target.closest('[data-act]');
  if (!el || el.disabled) return;
  if (el.type === 'checkbox' || el.type === 'radio') return;
  const fn = ACTIONS[el.dataset.act];
  if (!fn) return;
  ev.preventDefault();
  Promise.resolve(fn(el, ev)).catch((e) => toast(e.message, true));
});

const debouncers = new Map();
const commit = (el) => { for (const h of FIELD_HANDLERS) if (h(el) !== undefined) return; };
document.addEventListener('change', (ev) => {
  const el = ev.target;
  if (el.closest('dialog form') && !el.closest('[data-live]')) return; // form hộp thoại tự xử lý
  clearTimeout(debouncers.get(el));
  if (el.dataset.act && (el.type === 'checkbox' || el.type === 'radio')) {
    const fn = ACTIONS[el.dataset.act];
    if (fn) Promise.resolve(fn(el, ev)).catch((e) => toast(e.message, true));
    return;
  }
  commit(el);
});
document.addEventListener('input', (ev) => {
  const el = ev.target;
  if (el.tagName !== 'TEXTAREA' || el.closest('dialog form')) return;
  clearTimeout(debouncers.get(el));
  debouncers.set(el, setTimeout(() => commit(el), 600));
});

// ---------- Gợi ý @tên ----------
const pop = $('#mention-pop');
let mention = null;
function candidates(q) {
  const p = project();
  if (!p) return [];
  const k = nameKey(q);
  const order = new Map(p.groups.map((g, i) => [g.id, i]));
  return p.items
    .filter((i) => nameKey(i.name).includes(k))
    .sort((a, b) => (nameKey(a.name).startsWith(k) ? 0 : 1) - (nameKey(b.name).startsWith(k) ? 0 : 1) || order.get(a.groupId) - order.get(b.groupId))
    .slice(0, 8);
}
function drawMention() {
  const p = project();
  pop.innerHTML = mention.list.map((it, i) =>
    `<button type="button" role="option" aria-selected="${i === mention.idx}" class="${i === mention.idx ? 'on' : ''}" data-i="${i}"><span class="tag">@${esc(it.name)}</span><small>${esc(groupOf(p, it)?.name || '')}</small></button>`).join('');
}
const hideMention = () => { mention = null; pop.hidden = true; };
function updateMention(ta) {
  const pos = ta.selectionStart;
  const m = ta.value.slice(0, pos).match(/@([\p{L}\p{N}_-]*)$/u);
  const list = m ? candidates(m[1]) : [];
  if (!m || !list.length) return hideMention();
  mention = { ta, start: pos - m[0].length, end: pos, list, idx: 0 };
  const r = ta.getBoundingClientRect();
  pop.style.left = `${Math.max(8, Math.min(r.left, window.innerWidth - 220))}px`;
  pop.style.top = `${Math.min(window.innerHeight - 250, r.bottom + 4)}px`;
  drawMention();
  pop.hidden = false;
}
function applyMention(i) {
  const { ta, start, end, list } = mention;
  const ins = '@' + list[i].name + ' ';
  ta.value = ta.value.slice(0, start) + ins + ta.value.slice(end);
  ta.selectionStart = ta.selectionEnd = start + ins.length;
  hideMention();
  ta.focus();
  ta.dispatchEvent(new Event('input', { bubbles: true }));
}
document.addEventListener('input', (ev) => { if (ev.target.matches?.('[data-mention]')) updateMention(ev.target); });
// Phần tử không phải <button> nhưng bấm được (role="button" + data-act): Enter / Space = click.
document.addEventListener('keydown', (ev) => {
  const el = ev.target;
  if ((ev.key === 'Enter' || ev.key === ' ') && el?.getAttribute?.('role') === 'button' && el.dataset.act) {
    ev.preventDefault();
    el.click();
  }
});
document.addEventListener('keydown', (ev) => {
  if (!mention || ev.target !== mention.ta) return;
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault();
    mention.idx = (mention.idx + (ev.key === 'ArrowDown' ? 1 : -1) + mention.list.length) % mention.list.length;
    drawMention();
  } else if (ev.key === 'Enter' || ev.key === 'Tab') {
    ev.preventDefault();
    applyMention(mention.idx);
  } else if (ev.key === 'Escape') hideMention();
});
pop.addEventListener('mousedown', (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  ev.preventDefault();
  applyMention(Number(b.dataset.i));
});
document.addEventListener('focusout', (ev) => { if (mention && ev.target === mention.ta) setTimeout(hideMention, 150); });

// ---------- Kết nối ComfyUI ----------
export async function refreshComfy() {
  const c = comfy();
  if (!c) {
    ui.conn = { status: 'idle', info: 'Chưa nhập link ComfyUI' };
    ui.lists = null;
    return render();
  }
  try {
    const stats = await c.systemStats();
    const [inputs, loras] = await Promise.all([c.listInputs(), c.listLoras()]);
    ui.lists = { ...inputs, loras };
    const d = stats.devices?.[0];
    ui.conn = {
      status: 'ok',
      gpu: d ? `${d.name.replace(/^cuda:\d+\s*/, '').split(':')[0].trim()} · trống ${(d.vram_free / 2 ** 30).toFixed(0)}/${(d.vram_total / 2 ** 30).toFixed(0)} GB` : '',
      version: stats.system?.comfyui_version || '',
      info: `${inputs.images.length} ảnh · ${inputs.audios.length} audio · ${loras.length} LoRA`,
    };
  } catch (e) {
    ui.conn = { status: 'err', info: e.message };
  }
  render();
}

// ---------- Thư viện ComfyUI input (dùng cho Kho) ----------
const PAGE = 60;
let picker = null;
/**
 * Hộp chọn file trong thư mục input của ComfyUI.
 * openPicker(item) thêm vào một mục Kho; openPicker({ title, kind, onPick(files) }) cho nơi khác (Studio).
 */
export async function openPicker(target) {
  if (!ui.lists) await refreshComfy();
  if (!ui.lists) return toast('Chưa kết nối được ComfyUI — vào Kết nối API', true);
  const opts = target.onPick ? target : {
    title: `Thêm file cho @${target.name}`,
    kind: groupOf(project(), target).kind,
    onPick: (files) => {
      const it = project()?.items.find((i) => i.id === target.id);
      if (it) op({ type: 'item.update', id: it.id, patch: { files: [...it.files, ...files.filter((f) => !it.files.includes(f))] } });
    },
  };
  picker = { kind: opts.kind || 'image', onPick: opts.onPick, chosen: new Set(), shown: PAGE };
  $('#picker-title').textContent = opts.title;
  $('#picker-filter').value = '';
  drawPicker();
  $('#dlg-picker').returnValue = '';
  $('#dlg-picker').showModal();
}
function drawPicker() {
  const q = $('#picker-filter').value.trim().toLowerCase();
  const all = (picker.kind === 'audio' ? ui.lists.audios : ui.lists.images).filter((f) => f.toLowerCase().includes(q));
  const files = all.slice(0, picker.shown);
  $('#picker-grid').innerHTML = files.map((f) => picker.kind === 'audio'
    ? `<label class="pick-audio${picker.chosen.has(f) ? ' on' : ''}" data-file="${esc(f)}"><input type="checkbox"${picker.chosen.has(f) ? ' checked' : ''} /><span class="mono" style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis">${esc(f)}</span><audio controls preload="none" src="${esc(mediaUrl(f))}"></audio></label>`
    : `<button type="button" class="pick${picker.chosen.has(f) ? ' on' : ''}" data-file="${esc(f)}" title="${esc(f)}" aria-pressed="${picker.chosen.has(f)}"><img data-thumb="${esc(f)}" alt="" /><span>${esc(f)}</span></button>`).join('')
    + (all.length > files.length ? `<button type="button" class="btn btn-sm btn-ghost" data-more style="grid-column:1/-1">Xem thêm (${all.length - files.length})</button>` : '')
    + (all.length ? '' : '<p class="hint">Không có file nào.</p>');
  $('#picker-count').textContent = `Đã chọn ${picker.chosen.size}`;
  observeThumbs($('#picker-grid'));
}
$('#picker-filter').addEventListener('input', () => { picker.shown = PAGE; drawPicker(); });
$('#picker-grid').addEventListener('click', (ev) => {
  if (ev.target.closest('[data-more]')) { picker.shown += PAGE; return drawPicker(); }
  if (ev.target.closest('audio')) return;
  const el = ev.target.closest('[data-file]');
  if (!el) return;
  ev.preventDefault();
  const f = el.dataset.file;
  picker.chosen.has(f) ? picker.chosen.delete(f) : picker.chosen.add(f);
  drawPicker();
});
$('#dlg-picker').addEventListener('close', () => {
  if ($('#dlg-picker').returnValue !== 'ok' || !picker?.chosen.size) return;
  picker.onPick([...picker.chosen]);
});

// ---------- Upload từ máy ----------
let pendingLocalItem = null;
export function pickLocal(itemId) {
  pendingLocalItem = itemId;
  $('#file-local').click();
}
$('#file-local').addEventListener('change', async (ev) => {
  const files = [...ev.target.files];
  ev.target.value = '';
  const c = comfy();
  if (!c) return toast('Chưa kết nối ComfyUI — file tải lên được lưu trong thư mục input của ComfyUI', true);
  if (!files.length) return;
  toast(`Đang tải lên ${files.length} file…`);
  try {
    const paths = [];
    for (const f of files) paths.push(await c.upload(f, f.name));
    const it = project().items.find((i) => i.id === pendingLocalItem);
    if (it) await op({ type: 'item.update', id: it.id, patch: { files: [...it.files, ...paths] } });
    toast(`Đã tải lên ${paths.length} file`);
    refreshComfy();
  } catch (e) {
    toast(`Tải lên lỗi: ${e.message}`, true);
  }
});

// ---------- Chọn tham chiếu cho cảnh ----------
let refsScene = null;
export function openRefs(sceneId) {
  refsScene = sceneId;
  drawRefs();
  $('#dlg-refs').showModal();
}
export function drawRefs() {
  const p = project();
  const s = p?.scenes.find((x) => x.id === refsScene);
  if (!s) return $('#dlg-refs').open && $('#dlg-refs').close();
  const r = resolveScene(p, s);
  $('#refs-body').innerHTML = p.groups.map((g) => {
    const items = p.items.filter((i) => i.groupId === g.id);
    if (!items.length) return '';
    return `<section><h3>${esc(g.name)}</h3>${items.map((it) => {
      const ref = s.refs.find((x) => x.itemId === it.id);
      const auto = r.autoItemIds.includes(it.id);
      const fileSel = it.files.length > 1 && g.kind === 'image' && !auto
        ? `<select class="input" data-reffile="${esc(it.id)}" style="width:auto;min-height:36px" aria-label="Ảnh dùng cho @${esc(it.name)}">${it.files.map((f, i) => `<option value="${i}"${(ref?.fileIdx ?? 0) === i ? ' selected' : ''}>Ảnh ${i + 1}</option>`).join('')}</select>` : '';
      return `<label class="ref-opt">
        <input type="checkbox" data-refitem="${esc(it.id)}"${ref || auto ? ' checked' : ''}${auto ? ' disabled' : ''} />
        ${thumb(it.files[ref?.fileIdx ?? 0], g.kind)}
        <span class="meta"><b>@${esc(it.name)}</b><small>${auto ? 'Luôn có — nhắc trong prompt chung' : esc(it.note || `${it.files.length} file`)}</small></span>
        ${fileSel}</label>`;
    }).join('')}</section>`;
  }).join('') || '<p class="hint">Kho đang trống — thêm nhân vật, bối cảnh ở Kho Assets.</p>';
  observeThumbs($('#refs-body'));
}
$('#refs-body').addEventListener('change', async (ev) => {
  const el = ev.target;
  if (el.dataset.refitem) await op({ type: 'scene.toggleRef', id: refsScene, itemId: el.dataset.refitem });
  if (el.dataset.reffile) await op({ type: 'scene.setRefFile', id: refsScene, itemId: el.dataset.reffile, fileIdx: Number(el.value) });
  drawRefs();
  render();
});

// ---------- Xem prompt gửi đi ----------
export function openPreview(s) {
  const p = project();
  const r = resolveScene(p, s);
  const plenx = sceneEngine(p, s) === 'plenx';
  const out = plenx ? r.prompt.replace(/<Picture (\d+)>/g, '<IMAGE_$1>').replace(/<Audio (\d+)>/g, '<AUDIO_$1>') : r.prompt;
  $('#preview-body').innerHTML = `
    <p class="hint">${plenx ? 'Gửi tới PlenX (tag đổi sang &lt;IMAGE_N&gt;)' : 'Gửi tới ComfyUI · MiniMax H3'}${s.extend && p.scenes.indexOf(s) > 0 ? ` · Extend: khi chạy, khung cuối cảnh trước được thêm làm &lt;Picture ${r.images.length + 1}&gt; và mở đầu prompt bằng yêu cầu bắt đầu từ khung đó` : ''}</p>
    <pre class="prompt-out">${esc(out) || '(trống)'}</pre>
    <table class="map">${r.table.map((t) => `<tr><td>${esc(plenx ? t.tag.replace(/<Picture (\d+)>/, '<IMAGE_$1>').replace(/<Audio (\d+)>/, '<AUDIO_$1>') : t.tag)}</td><td>@${esc(t.name)}</td><td class="mono hint">${esc(t.file || '—')}</td></tr>`).join('')}</table>
    ${r.errors.map((e) => `<div class="msg err" style="margin-top:6px">${esc(e.message)}</div>`).join('')}`;
  $('#dlg-preview').showModal();
}
