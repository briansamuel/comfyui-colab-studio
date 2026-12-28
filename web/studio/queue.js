// Tab Hàng đợi: việc của Comfy Studio + Auto Task (chạy nền trên server) và hàng đợi gốc của ComfyUI.
import { $, S, api, attempt, comfy, esc, fmtTime, icon, onState, tasks } from './common.js';

const KIND = { t2i: 'Tạo ảnh', edit: 'Sửa ảnh', video: 'Video', upscale: 'Upscale', vupscale: 'Video (upscale / sửa mặt)', vswap: 'Video (motion / swap)' };
const MODEL = { krea2: 'Krea2 Turbo', krea2c: 'Krea2 ckpt', zimg: 'Z-Image', qwen21: 'Qwen 2.1', qwenimg: 'Qwen-Image', qwen2511: 'Qwen Edit 2511', qwen21e: 'Qwen 2.1 Edit', krea2e: 'Krea2 Edit', h3r2v: 'H3 R2V', h3fl2v: 'H3 khung đầu/cuối', esrgan: 'ESRGAN', seedvr2: 'SeedVR2', h3face: 'H3 Face Refine', h3mt: 'H3 Motion Transfer', h3swap: 'H3 Swap' };
const STATUS = { queued: 'Chờ', running: 'Đang chạy', done: 'Xong', error: 'Lỗi', stopped: 'Đã huỷ' };
const Q = { filter: 'active', comfy: null, armed: {}, visible: false };
let root, timer;

async function loadComfy() {
  try { Q.comfy = await comfy('/queue'); } catch (e) { Q.comfy = { error: e.message }; }
  render();
  clearTimeout(timer);
  if (Q.visible) timer = setTimeout(loadComfy, 3000);
}

function arm(key) {
  if (Q.armed[key]) { delete Q.armed[key]; return true; }
  Q.armed[key] = true;
  setTimeout(() => { delete Q.armed[key]; render(); }, 3000);
  render();
  return false;
}

function render() {
  if (!root) return;
  const all = tasks();
  const r = S.st?.runner || {};
  const cur = all.find((t) => t.status === 'running');
  const lists = {
    active: all.filter((t) => t.status === 'queued' || t.status === 'running'),
    done: all.filter((t) => t.status === 'done'), error: all.filter((t) => t.status === 'error' || t.status === 'stopped'), all,
  };
  const shown = lists[Q.filter].slice().sort((a, b) => (a.status === 'running' ? -1 : b.status === 'running' ? 1 : 0));
  const pr = new Map((r.priority || []).map((id, i) => [id, i + 1]));
  const comfyRows = [];
  if (Q.comfy && !Q.comfy.error) {
    for (const item of Q.comfy.queue_running || []) comfyRows.push({ id: item[1], running: true, client: item[3]?.client_id });
    for (const item of (Q.comfy.queue_pending || []).slice().sort((a, b) => a[0] - b[0])) comfyRows.push({ id: item[1], running: false, client: item[3]?.client_id, number: item[0] });
  }
  root.innerHTML = `
  <div class="grp"><div class="row" style="flex-wrap:wrap">
    <div style="flex:1;min-width:220px"><span class="rk">${r.running ? (r.oneshot ? 'Đang chạy việc của Studio' : 'Đang chạy hàng đợi') : 'Đang nghỉ'}</span>
      <div style="font-size:17px;font-weight:700">${cur ? esc(`${KIND[cur.kind]} · ${MODEL[cur.model] || cur.model} · ${cur.name}`) : r.running ? 'Đang chuẩn bị việc tiếp theo…' : `${lists.active.length} việc đang chờ`}</div>
      ${cur ? `<span class="note">${['video', 'vupscale', 'vswap'].includes(cur.kind) ? `${cur.images.length}/${cur.count} video` : `${Math.min(cur.runs_done * cur.size, cur.size * cur.count)}/${cur.size * cur.count} ảnh`}${r.step_max ? ` · bước ${r.step}/${r.step_max}` : ''} · ${fmtTime(cur.elapsed)}</span>` : ''}</div>
    ${r.running ? `<button class="btn ${r.stop_after ? 'primary' : ''}" data-q="stopAfter">${r.stop_after ? 'Sẽ dừng sau việc này ✓' : 'Dừng sau việc này'}</button><button class="btn danger ${Q.armed.cancel ? 'armed' : ''}" data-q="cancel">${Q.armed.cancel ? 'Bấm lần nữa để huỷ' : 'Huỷ ngay'}</button>`
      : `<button class="btn primary" data-q="start" ${lists.active.length ? '' : 'disabled'}>${icon('play', 16)}Chạy ${lists.active.length} việc đang chờ</button>`}
  </div>
  ${cur ? `<div class="bar"><i style="width:${cur.size * cur.count ? Math.min(100, ((cur.runs_done * cur.size + (r.step_max ? (r.step / r.step_max) * cur.size : 0)) / (cur.size * cur.count)) * 100) : 0}%"></i></div>` : ''}
  <span class="note">Việc chạy lần lượt trên ComfyUI. Đóng tab vẫn chạy tiếp và kết quả vẫn lưu vào Drive. Mở lại trang thì tiến độ tự cập nhật. Việc của Studio chạy trước, sau đó tới Auto Task.</span></div>

  <div class="toolbar"><div class="pills">${[['active', 'Đang chờ / chạy'], ['done', 'Xong'], ['error', 'Lỗi / huỷ'], ['all', 'Tất cả']].map(([k, l]) => `<button class="pill ${Q.filter === k ? 'on' : ''}" data-q="filter" data-v="${k}">${l}<span>${lists[k].length}</span></button>`).join('')}</div>
    <span class="grow"></span><button class="btn" data-q="clearDone">Xoá việc đã xong của Studio</button><button class="btn" data-q="retry">${icon('rotate', 16)}Chạy lại việc lỗi</button></div>
  <div class="scroll"><table class="table"><thead><tr><th>Việc</th><th>Prompt</th><th>LoRA</th><th>Tiến độ</th><th></th></tr></thead><tbody>
    ${shown.slice(0, 300).map((t) => `<tr><td><b>${esc(KIND[t.kind])}</b> · ${esc(MODEL[t.model] || t.model)}<div class="note">${t.origin === 'studio' ? 'Studio' : 'Auto Task'}${pr.has(t.id) ? ` · ưu tiên #${pr.get(t.id)}` : ''} · ${esc(t.name)}</div></td>
      <td style="max-width:360px"><p class="rprompt">${esc(t.prompt || t.inputs.join(', ') || '—')}</p>${t.error ? `<p class="rerr">${esc(t.error)}</p>` : ''}</td>
      <td>${t.loras.map(([n, w]) => `<span class="chip">${esc(n.split('/').pop().replace(/\.safetensors$/, ''))} ${esc(w)}</span>`).join('') || '<span class="note">—</span>'}</td>
      <td><span class="badge s-${t.status}">${STATUS[t.status]}</span><div class="note">${['video', 'vupscale', 'vswap'].includes(t.kind) ? `${t.images.length}/${t.count} video` : `${Math.min(t.runs_done * t.size, t.size * t.count)}/${t.size * t.count} ảnh`}${t.elapsed ? ' · ' + fmtTime(t.elapsed) : ''}</div></td>
      <td style="white-space:nowrap">${t.status === 'running' || t.status === 'queued' ? `<button class="link-btn danger" data-q="stop" data-t="${t.id}">Huỷ</button>` : `<button class="link-btn" data-q="rerun" data-t="${t.id}">Chạy lại</button>`}
        ${t.status !== 'running' ? `<button class="link-btn danger" data-q="del" data-t="${t.id}">${Q.armed['del' + t.id] ? 'Bấm lần nữa' : 'Xoá'}</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="note">Không có việc nào ở mục này.</td></tr>'}
  </tbody></table></div>

  <div class="grp"><div class="row"><h3 style="flex:1">Hàng đợi gốc của ComfyUI <small>gồm cả job bạn chạy trong giao diện ComfyUI</small></h3>
    <button class="btn sm" data-q="free">Giải phóng VRAM</button><button class="btn sm" data-q="reload">${icon('rotate', 14)}Làm mới</button></div>
    ${Q.comfy?.error ? `<div class="err-box">Không đọc được /queue: ${esc(Q.comfy.error)}</div>` : comfyRows.length ? `<table class="table"><thead><tr><th>Job</th><th>Nguồn</th><th>Trạng thái</th><th></th></tr></thead><tbody>
      ${comfyRows.map((j) => `<tr><td class="mono">${esc(j.id.slice(0, 8))}…</td><td>${j.client === 'comfy-studio' ? 'Comfy Studio' : j.client === 'colab-autotask' ? 'Auto Task' : 'ComfyUI / khác'}</td>
        <td>${j.running ? '<span class="badge s-running">Đang chạy</span>' : `<span class="badge">Chờ #${j.number}</span>`}</td>
        <td><button class="link-btn danger" data-q="${j.running ? 'interrupt' : 'delete'}" data-v="${esc(j.id)}" data-own="${j.client === 'comfy-studio' ? 1 : ''}">${Q.armed['c' + j.id] ? 'Bấm lần nữa' : j.running ? 'Dừng' : 'Xoá'}</button></td></tr>`).join('')}</tbody></table>`
      : '<p class="note">Hàng đợi ComfyUI đang trống.</p>'}
    <span class="note">Huỷ việc của Studio nên dùng nút Huỷ ở bảng trên. Job không phải của Studio phải bấm hai lần.</span></div>`;
}

export default {
  async mount(view) {
    root = view;
    view.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-q]');
      if (!b) return;
      const q = b.dataset.q, id = +b.dataset.t;
      if (q === 'filter') { Q.filter = b.dataset.v; return render(); }
      if (q === 'start') return attempt(() => api('/runner', { action: 'start' }), 'Đang chạy hàng đợi');
      if (q === 'stopAfter') return attempt(() => api('/runner', { action: 'stop_after' }));
      if (q === 'cancel') { if (arm('cancel')) await attempt(() => api('/runner', { action: 'cancel' }), 'Đã huỷ'); return; }
      if (q === 'stop') return attempt(() => api(`/tasks/${id}/action`, { action: 'stop' }), 'Đã huỷ việc');
      if (q === 'rerun') return attempt(() => api(`/tasks/${id}/action`, { action: 'rerun' }), 'Đã chạy lại');
      if (q === 'del') { if (arm('del' + id)) await attempt(() => api(`/tasks/${id}/action`, { action: 'delete' }), 'Đã xoá việc'); return; }
      if (q === 'clearDone') return attempt(() => api('/bulk', { action: 'clear_finished', origin: 'studio' }), 'Đã dọn', (r) => `${r.count} việc (ảnh vẫn ở Drive)`);
      if (q === 'retry') return attempt(() => api('/bulk', { action: 'retry_errors', origin: 'all' }), 'Đã đưa việc lỗi về hàng chờ', (r) => `${r.count} việc`);
      if (q === 'reload') return loadComfy();
      if (q === 'free') return attempt(() => comfy('/free', { unload_models: true, free_memory: true }), 'Đã yêu cầu giải phóng VRAM', 'Model sẽ nạp lại ở lượt chạy sau');
      if (q === 'delete' || q === 'interrupt') {
        if (!b.dataset.own && !arm('c' + b.dataset.v)) return;
        await attempt(() => (q === 'delete' ? comfy('/queue', { delete: [b.dataset.v] }) : comfy('/interrupt', { prompt_id: b.dataset.v })), q === 'delete' ? 'Đã xoá job' : 'Đã dừng job');
        loadComfy();
      }
    });
    onState(render);
  },
  show() { Q.visible = true; render(); loadComfy(); },
  hide() { Q.visible = false; },
};
