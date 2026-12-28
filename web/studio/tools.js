// Tab Wildcards · Tải model: sửa file wildcard trên Drive, thử chọn ngẫu nhiên, tải checkpoint/LoRA/upscaler về Drive.
import { $, attempt, comfy, esc, fmtSize, icon, refreshOptions, sapi, toast } from './common.js';

const T = { list: [], dirs: [], name: '', text: '', filter: '', samples: [], armed: false, targets: [], jobs: [], tokens: {}, timer: null };
let root;

async function loadWildcards() {
  const r = await attempt(() => sapi('/wildcards'));
  if (!r) return;
  T.list = r.items; T.dirs = r.dirs;
  renderWildcards();
}
async function openWildcard(name) {
  const r = await attempt(() => sapi('/wildcard?name=' + encodeURIComponent(name)));
  if (!r) return;
  Object.assign(T, { name, text: r.text, samples: [], armed: false });
  renderWildcards();
}

function renderWildcards() {
  const el = $('#tWild', root);
  const shown = T.list.filter((w) => !T.filter || w.name.toLowerCase().includes(T.filter.toLowerCase()));
  const lines = T.text.split('\n').filter((l) => l.trim() && !l.trim().startsWith('#')).length;
  el.innerHTML = `<div class="grp"><h3>Quản lý wildcard <small>${esc(T.dirs.join('; '))} · dùng trong prompt: __tên__</small></h3>
    <label class="field"><span class="lbl">Tên wildcard <small>không __, không .txt · thư mục con: people/girls</small></span><input class="input mono" data-t="name" value="${esc(T.name)}" placeholder="vd: season"></label>
    <label class="field"><span class="lbl">Nội dung <small>mỗi dòng là một lựa chọn · dòng bắt đầu bằng # là ghi chú · ${lines} lựa chọn</small></span>
      <textarea class="input" rows="12" data-t="text" placeholder="spring&#10;summer&#10;autumn, golden leaves&#10;{snowy|rainy} winter">${esc(T.text)}</textarea></label>
    <div class="row" style="flex-wrap:wrap"><button class="btn primary" data-t="save">${icon('check', 16)}Lưu wildcard</button><button class="btn" data-t="new">Xoá ô nhập</button>
      <button class="btn" data-t="test">${icon('shuffle', 16)}Thử wildcard này</button>
      ${T.list.some((w) => w.name === T.name) ? `<button class="btn danger ${T.armed ? 'armed' : ''}" data-t="delete">${icon('trash', 16)}${T.armed ? 'Bấm lần nữa để xoá file' : 'Xoá'}</button>` : ''}</div>
    ${T.samples.length ? `<div class="field"><span class="lbl">Chọn ngẫu nhiên (5 seed)</span>${T.samples.map((s) => `<p class="rprompt" style="padding:6px 8px;background:var(--soft);border-radius:8px">${esc(s)}</p>`).join('')}</div>` : ''}
  </div>
  <div class="grp"><div class="row"><h3 style="flex:1">Wildcard hiện có <small>${T.list.length} file</small></h3><button class="link-btn" data-t="reload">Làm mới</button></div>
    <input class="input" data-t="filter" placeholder="Lọc theo tên…" value="${esc(T.filter)}">
    <div class="pills" style="max-height:340px;overflow:auto">${shown.map((w) => `<button class="pill ${w.name === T.name ? 'on' : ''}" data-t="open" data-v="${esc(w.name)}" title="${esc(w.sample.join(' · '))}">__${esc(w.name)}__<span>${w.count}</span></button>`).join('') || '<p class="note">Chưa có wildcard nào.</p>'}</div>
    <span class="note">Bấm một wildcard để mở vào ô sửa. Lưu xong, lượt tạo ảnh tiếp theo dùng nội dung mới ngay.</span></div>`;
}

async function loadDownloads() {
  const [r, sys] = await Promise.all([sapi('/downloads').catch(() => null), sapi('/system').catch(() => null)]);
  if (r) { T.targets = r.targets; T.jobs = r.jobs; }
  if (sys) T.tokens = sys.tokens;
  renderDownloads();
  clearTimeout(T.timer);
  if (T.jobs.some((j) => j.status === 'running')) T.timer = setTimeout(loadDownloads, 1500);
}

function renderDownloads() {
  const el = $('#tDown', root);
  const url = $('[data-t="url"]', el)?.value || '';
  const target = $('[data-t="target"]', el)?.value || '';
  el.innerHTML = `<div class="grp"><h3>Tải checkpoint, LoRA, upscaler <small>Civitai · Hugging Face · link trực tiếp</small></h3>
    <label class="field"><span class="lbl">Link tải</span><input class="input mono" data-t="url" value="${esc(url)}" placeholder="https://civitai.com/models/12345 · https://huggingface.co/…/resolve/main/file.safetensors"></label>
    <label class="field"><span class="lbl">Lưu vào thư mục</span><select class="input" data-t="target">${T.targets.map((t) => `<option value="${esc(t.key)}" ${t.key === target ? 'selected' : ''}>${esc(t.label)}${t.exists ? '' : ' · chưa có (cần chạy lại Cell 3)'}</option>`).join('')}</select></label>
    <button class="btn primary" data-t="download">${icon('download', 16)}Tải về Drive</button>
    <span class="note">Token lấy từ Colab Secrets: CIVITAI_TOKEN ${T.tokens.civitai ? '✓ có' : '✗ chưa có'}, HF_TOKEN ${T.tokens.hf ? '✓ có' : '✗ chưa có'}. Không nhập token ở đây. Thêm Secret rồi chạy lại Cell 3.</span></div>
  <div class="grp"><div class="row"><h3 style="flex:1">Đang tải và đã tải</h3><button class="link-btn" data-t="rescan">Quét lại model</button></div>
    ${T.jobs.length ? T.jobs.map((j) => {
      const pct = j.total ? Math.round((j.done / j.total) * 100) : 0;
      return `<div class="field" style="padding:8px 10px;border:1px solid var(--line);border-radius:10px">
        <div class="row"><b style="flex:1;font-size:13px;word-break:break-all">${esc(j.name || j.url)}</b><span class="badge s-${j.status === 'running' ? 'running' : j.status}">${{ running: 'Đang tải', done: 'Xong', error: 'Lỗi' }[j.status]}</span>
        ${j.status === 'running' ? `<button class="link-btn danger" data-t="cancel" data-v="${j.id}">Huỷ</button>` : ''}</div>
        <span class="note">${esc(j.label)}${j.total ? ` · ${fmtSize(j.done)} / ${fmtSize(j.total)}` : j.done ? ` · ${fmtSize(j.done)}` : ''}${j.note ? ' · ' + esc(j.note) : ''}</span>
        ${j.status === 'running' ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}${j.error ? `<span class="rerr">${esc(j.error)}</span>` : ''}
        ${j.status === 'done' && !j.mapped ? '<span class="warn-box">Thư mục này chưa được ComfyUI theo dõi: chạy lại Cell 3 để thấy file.</span>' : ''}</div>`;
    }).join('') : '<p class="note">Chưa tải gì trong phiên này.</p>'}
    <span class="note">Tải xong, bấm Quét lại để thấy file mới trong danh sách checkpoint và LoRA (ComfyUI cũng tự thấy ở lần chạy sau).</span></div>`;
}

export default {
  async mount(view) {
    root = view;
    view.innerHTML = '<div class="work" style="grid-template-columns:minmax(0,1.1fr) minmax(0,1fr)"><div class="results" id="tWild"></div><div class="results" id="tDown"></div></div>';
    view.addEventListener('input', (e) => {
      const k = e.target.dataset.t;
      if (k === 'name') T.name = e.target.value.trim();
      if (k === 'text') T.text = e.target.value;
      if (k === 'filter') { T.filter = e.target.value; const pos = e.target.selectionStart; renderWildcards(); const i = $('[data-t="filter"]', root); i.focus(); i.setSelectionRange(pos, pos); }
    });
    view.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-t]');
      if (!b || b.tagName === 'INPUT' || b.tagName === 'TEXTAREA' || b.tagName === 'SELECT') return;
      const k = b.dataset.t;
      if (k === 'open') return openWildcard(b.dataset.v);
      if (k === 'reload') return loadWildcards();
      if (k === 'new') { Object.assign(T, { name: '', text: '', samples: [] }); return renderWildcards(); }
      if (k === 'save') {
        if (!T.name) return toast('err', 'Chưa đặt tên wildcard');
        if (await attempt(() => sapi('/wildcard', { name: T.name, text: T.text }), 'Đã lưu wildcard', `__${T.name}__`)) loadWildcards();
      }
      if (k === 'delete') {
        if (!T.armed) { T.armed = true; renderWildcards(); setTimeout(() => { T.armed = false; renderWildcards(); }, 3000); return; }
        if (await attempt(() => sapi('/wildcard', { name: T.name, delete: true }), 'Đã xoá wildcard')) { Object.assign(T, { name: '', text: '', armed: false }); loadWildcards(); }
      }
      if (k === 'test') {
        if (!T.name) return toast('info', 'Mở hoặc đặt tên một wildcard trước');
        const out = [];
        for (let i = 0; i < 5; i++) {
          const r = await comfy('/colab/prompt_preview', { text: `__${T.name}__`, seed: Math.floor(Math.random() * 1e9) }).catch((err) => ({ prompt: '⚠ ' + err.message }));
          out.push(r.prompt + (r.missing?.length ? `  (chưa lưu? thiếu __${r.missing.join('__, __')}__)` : ''));
        }
        T.samples = out;
        renderWildcards();
      }
      if (k === 'download') {
        const url = $('[data-t="url"]', root).value.trim();
        const target = $('[data-t="target"]', root).value;
        if (!url) return toast('err', 'Chưa dán link tải');
        if (await attempt(() => sapi('/download', { url, target }), 'Bắt đầu tải', url)) { $('[data-t="url"]', root).value = ''; loadDownloads(); }
      }
      if (k === 'cancel') { await attempt(() => sapi('/download', { cancel: +b.dataset.v })); loadDownloads(); }
      if (k === 'rescan') { await attempt(() => sapi('/models?rescan=1'), 'Đã quét lại thư mục model'); await refreshOptions(); window.dispatchEvent(new CustomEvent('studio:rescan')); window.dispatchEvent(new CustomEvent('studio:options')); }
    });
    await Promise.all([loadWildcards(), loadDownloads()]);
  },
  show() { loadDownloads(); },
};
