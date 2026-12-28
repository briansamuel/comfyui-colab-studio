// Tab Lịch sử · PNG Info: ảnh/video trong thư mục output (Drive) + đọc prompt, LoRA, chỉ số từ PNG.
import { $, attempt, esc, fmtSize, handoff, icon, isVideo, lightbox, pngText, readMeta, sapi, takeHandoff, thumbImg, thumbUrl, toInput, toast, viewUrl } from './common.js';

const PAGE = 60;
const KIND_TAB = { t2i: 'create', edit: 'edit', video: 'video', upscale: 'upscale', vupscale: 'upscale', vswap: 'swap' };
const H = { items: [], total: 0, folders: {}, dates: [], kind: '', folder: '', q: '', sel: null, meta: null, local: null, armed: false };
let root;
const keyOf = (f) => f && `${f.subfolder || ''}/${f.filename}`;
const same = (a, b) => !!a && !!b && keyOf(a) === keyOf(b);

async function load(more) {
  const offset = more ? H.items.length : 0;
  const params = new URLSearchParams({ offset, limit: PAGE, kind: H.kind, folder: H.folder, q: H.q });
  if (!more) params.set('refresh', '1');
  const r = await attempt(() => sapi('/history?' + params));
  if (!r) return;
  H.items = more ? H.items.concat(r.items) : r.items;
  Object.assign(H, { total: r.total, folders: r.folders, dates: r.dates });
  renderGallery();
}

function renderFilters() {
  const folders = Object.entries(H.folders).sort((a, b) => b[1] - a[1]).slice(0, 14);
  return `<div class="toolbar">
    <div class="pills">${[['', 'Tất cả'], ['image', 'Ảnh'], ['video', 'Video']].map(([k, l]) => `<button class="pill ${H.kind === k ? 'on' : ''}" data-h="kind" data-v="${k}">${l}</button>`).join('')}</div>
    <select class="input" data-h="date" style="width:auto;min-width:150px"><option value="">Mọi ngày</option>${H.dates.map((d) => `<option value="${esc(d)}" ${H.folder === d ? 'selected' : ''}>${d}</option>`).join('')}</select>
    <input class="input" data-h="q" placeholder="Tìm theo tên file / thư mục…" value="${esc(H.q)}" style="flex:1;min-width:180px">
    <button class="btn" data-h="refresh">${icon('rotate', 16)}Làm mới</button></div>
    <div class="pills"><span class="lbl" style="align-self:center">Workflow:</span><button class="pill ${H.folder === '' ? 'on' : ''}" data-h="folder" data-v="">Tất cả</button>${folders.map(([k, n]) => `<button class="pill ${H.folder === k ? 'on' : ''}" data-h="folder" data-v="${esc(k)}">${esc(k)}<span>${n}</span></button>`).join('')}</div>`;
}

function renderGallery() {
  const g = $('#hGallery', root);
  g.innerHTML = `${renderFilters()}
    <p class="note">${H.total} file${H.q || H.kind || H.folder ? ' khớp bộ lọc' : ''} · mới nhất trước · thư mục output trên Drive</p>
    <div class="gallery">${H.items.map((it, i) => `<button class="gitem ${same(H.sel, it) ? 'on' : ''}" data-h="pick" data-i="${i}" draggable="true" data-file="${esc(JSON.stringify({ filename: it.filename, subfolder: it.subfolder, type: 'output' }))}" title="${esc(it.subfolder + '/' + it.filename)}">
      ${thumbImg({ ...it, type: 'output' }, 320, 'loading="lazy"')}${it.kind === 'video' ? icon('film', 16) : ''}
      <span class="cap">${esc(it.subfolder ? it.subfolder.split('/').pop() + '/' : '')}${esc(it.filename)}</span></button>`).join('') || '<p class="note">Chưa có ảnh / video nào.</p>'}</div>
    ${H.items.length < H.total ? `<button class="btn" data-h="more" style="align-self:center">Tải thêm (${H.total - H.items.length})</button>` : ''}`;
}

function metaHtml(meta, file) {
  if (!meta) return `<p class="note">${file && isVideo(file.filename) ? 'Video không có metadata prompt.' : 'Không đọc được metadata (ảnh không có thông tin prompt).'}</p>`;
  const rows = [
    ['Nguồn', meta.source], ['Model', meta.label || meta.model], ['Kích thước', meta.width ? `${meta.width}×${meta.height}` : ''],
    ['Steps', meta.steps], ['CFG', meta.cfg], ['Seed', meta.seed], ['Sampler', meta.sampler], ['Chế độ', meta.mode],
    ['Ảnh vào', (meta.inputs || []).join(', ')],
  ].filter(([, v]) => v !== undefined && v !== null && v !== '');
  return `<div class="field"><span class="rk">Prompt</span><p class="rprompt" style="max-height:none">${esc(meta.prompt || '—')}</p></div>
    ${meta.negative ? `<div class="field"><span class="rk">Phủ định</span><p class="rprompt">${esc(meta.negative)}</p></div>` : ''}
    <div class="field"><span class="rk">LoRA</span><div>${(meta.loras || []).length ? meta.loras.map(([n, w]) => `<span class="chip">${esc(String(n).split('/').pop())} ${esc(w)}</span>`).join('') : '<span class="note">Không dùng LoRA</span>'}</div></div>
    <dl class="meta-list">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
    ${meta.raw ? `<details><summary class="link-btn">Metadata gốc</summary><pre class="raw">${esc(meta.raw.slice(0, 20000))}</pre></details>` : ''}`;
}

function renderSide() {
  const side = $('#hSide', root);
  const file = H.sel;
  const meta = H.meta;
  const local = H.local;
  side.innerHTML = `
    ${file ? `<div class="card" style="overflow:hidden">
      ${isVideo(file.filename) ? `<video src="${esc(viewUrl(file))}" poster="${esc(thumbUrl(file, 1280))}" controls playsinline preload="none" style="width:100%;max-height:50vh;background:#000;display:block"></video>`
        : `<button class="viewer-img" data-h="zoom" style="width:100%;min-height:200px">${thumbImg(file, 1280, `class="tb" style="height:50vh;background-image:url('${esc(thumbUrl(file, 320))}')"`)}</button>`}
      <div class="viewer-bar"><span class="mono" title="${esc(file.subfolder + '/' + file.filename)}">${esc(file.subfolder ? file.subfolder + '/' : '')}${esc(file.filename)} · ${fmtSize(file.size || 0)}</span></div>
      <div style="padding:12px;display:flex;flex-direction:column;gap:10px">${meta === undefined ? '<div class="spinner"></div>' : metaHtml(meta, file)}
      <div class="row" style="flex-wrap:wrap">
        ${meta && (meta.kind || meta.source !== 'Comfy Studio') ? `<button class="btn sm primary" data-h="reuse">${icon('rotate', 15)}${meta.kind ? 'Dùng lại thiết lập' : 'Gửi sang Tạo ảnh'}</button>` : ''}
        ${!isVideo(file.filename) ? `<button class="btn sm" data-h="toEdit">${icon('wand', 15)}Gửi sang Sửa ảnh</button><button class="btn sm" data-h="toVideo">${icon('film', 15)}Làm video</button>` : ''}
        <button class="btn sm" data-h="toUpscale">${icon('zoom', 15)}Upscale</button>
        ${meta?.raw ? `<button class="btn sm" data-h="copy">${icon('copy', 15)}Sao chép metadata</button>` : ''}
        <a class="btn sm" href="${esc(viewUrl(file))}" download="${esc(file.filename)}">${icon('download', 15)}Tải</a>
        <button class="btn sm danger ${H.armed ? 'armed' : ''}" data-h="delete">${icon('trash', 15)}${H.armed ? 'Bấm lần nữa để xoá' : 'Xoá'}</button></div></div></div>` : ''}
    <div class="grp"><h3>PNG Info <small>ảnh từ Comfy Studio, ComfyUI hoặc Stable Diffusion WebUI</small></h3>
      <label class="slot add" data-hdrop style="aspect-ratio:auto;min-height:110px"><input type="file" accept="image/png" data-hfile hidden>${icon('upload', 22)}<b>Chọn hoặc kéo thả ảnh PNG</b><span>đọc prompt, LoRA và chỉ số</span></label>
      ${local ? `<div class="field"><span class="lbl">${esc(local.name)}</span>${metaHtml(local.meta)}</div>
        ${local.meta ? `<div class="row"><button class="btn sm primary" data-h="reuseLocal">${icon('rotate', 15)}Gửi sang Tạo ảnh</button><button class="btn sm" data-h="copyLocal">${icon('copy', 15)}Sao chép metadata</button></div>` : ''}` : ''}
    </div>`;
}

async function select(file) {
  H.sel = file; H.meta = undefined; H.armed = false;
  renderGallery(); renderSide();
  if (isVideo(file.filename)) { H.meta = null; return renderSide(); }
  let meta = null;
  try {
    // Server đọc sẵn chunk chữ của PNG: không tải cả ảnh gốc (vài MB) qua tunnel
    const q = `filename=${encodeURIComponent(file.filename)}&subfolder=${encodeURIComponent(file.subfolder || '')}&type=${file.type || 'output'}`;
    meta = readMeta(await sapi('/meta?' + q));
  } catch { meta = null; }
  if (!same(H.sel, file)) return; // đã chọn ảnh khác trong lúc chờ
  H.meta = meta;
  renderSide();
}

async function readLocal(file) {
  const meta = readMeta(await pngText(await file.arrayBuffer()));
  H.local = { name: file.name, meta };
  renderSide();
}

function reuse(meta) {
  const tab = KIND_TAB[meta.kind] || 'create';
  handoff(tab, { ...meta, model: meta.kind ? meta.model : undefined });
}

export default {
  async mount(view) {
    root = view;
    view.innerHTML = '<div class="work" style="grid-template-columns:minmax(0,1fr) minmax(320px,420px)"><div class="results" id="hGallery"></div><div class="side" id="hSide"></div></div>';
    view.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-h]');
      if (!b) return;
      const h = b.dataset.h;
      if (h === 'kind') { H.kind = b.dataset.v; return load(); }
      if (h === 'folder') { H.folder = b.dataset.v; return load(); }
      if (h === 'refresh') return load();
      if (h === 'more') return load(true);
      if (h === 'pick') return select(H.items[+b.dataset.i]);
      if (h === 'zoom') { const imgs = H.items.filter((x) => x.kind === 'image'); const i = imgs.findIndex((x) => same(x, H.sel)); return i >= 0 ? lightbox(imgs, i) : lightbox([H.sel], 0); }
      if (h === 'reuse' && H.meta) return reuse(H.meta);
      if (h === 'reuseLocal' && H.local?.meta) return reuse(H.local.meta);
      if (h === 'copy' || h === 'copyLocal') { const m = h === 'copy' ? H.meta : H.local?.meta; try { await navigator.clipboard.writeText(m.raw || m.prompt); toast('ok', 'Đã sao chép metadata'); } catch { toast('err', 'Trình duyệt chặn clipboard'); } return; }
      const file = H.sel && { filename: H.sel.filename, subfolder: H.sel.subfolder, type: 'output' };
      if (h === 'toEdit') { const n = await attempt(() => toInput(file)); if (n) handoff('edit', { inputs: [n] }); }
      if (h === 'toVideo') { const n = await attempt(() => toInput(file)); if (n) handoff('video', { inputs: [n] }); }
      if (h === 'toUpscale') handoff('upscale', { file });
      if (h === 'delete') {
        if (!H.armed) { H.armed = true; renderSide(); setTimeout(() => { H.armed = false; renderSide(); }, 3000); return; }
        if (await attempt(() => sapi('/history/delete', { filename: file.filename, subfolder: file.subfolder }), 'Đã chuyển vào output/_trash')) {
          H.items = H.items.filter((x) => !same(x, H.sel)); H.total--; H.sel = null; H.armed = false; renderGallery(); renderSide();
        }
      }
    });
    view.addEventListener('change', (e) => {
      if (e.target.dataset.h === 'date') { H.folder = e.target.value; load(); }
      if (e.target.matches('[data-hfile]') && e.target.files[0]) readLocal(e.target.files[0]);
    });
    let timer;
    view.addEventListener('input', (e) => { if (e.target.dataset.h === 'q') { clearTimeout(timer); timer = setTimeout(() => { H.q = e.target.value; load(); }, 400); } });
    view.addEventListener('dragover', (e) => { if (e.target.closest('[data-hdrop]')) e.preventDefault(); });
    view.addEventListener('drop', (e) => { if (e.target.closest('[data-hdrop]')) { e.preventDefault(); const file = e.dataTransfer.files[0]; if (file) readLocal(file); } });
    view.addEventListener('dragstart', (e) => { const th = e.target.closest('[data-file]'); if (th) e.dataTransfer.setData('application/x-studio-file', th.dataset.file); });
    renderSide();
    await load();
  },
  show() {
    const p = takeHandoff('history');
    if (p?.file) select({ ...p.file, size: 0 });
    else if (root && H.items.length) load();
  },
};
