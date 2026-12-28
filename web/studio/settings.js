// Tab Cài đặt: kết nối, thông báo, tuỳ chọn chạy, thư mục lưu / wildcard / model (theo Cell 1), hệ thống.
import { $, API, ROOT, S, api, attempt, comfy, esc, fmtSize, icon, onState, sapi, toast } from './common.js';
import { requestPermission, testNotify } from './app.js';

let root, sys = null;

async function load() {
  sys = await sapi('/system').catch(() => null);
  render();
}

function render() {
  if (!root) return;
  const set = S.st?.settings || {};
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  const sw = (k, label, help) => `<div class="row" style="min-height:44px;border-top:1px solid #F1F3F8"><span style="flex:1">${label}${help ? `<br><span class="note">${help}</span>` : ''}</span><button class="switch ${set[k] ? 'on' : ''}" role="switch" aria-checked="${!!set[k]}" aria-label="${esc(label)}" data-s="${k}"><i></i></button></div>`;
  const p = sys?.paths || {};
  const example = (p.output_subfolder || '').replace('{date}', new Date().toISOString().slice(0, 10)).replace('{month}', new Date().toISOString().slice(0, 7)).replace('{workflow}', 'Krea2') || 'Krea2';
  const dirs = p.model_dirs || {};
  root.innerHTML = `<div class="work" style="grid-template-columns:minmax(0,1fr) minmax(0,1fr)">
  <div class="results">
    <div class="grp"><h3>Kết nối ComfyUI</h3>
      <label class="field"><span class="lbl">Link Cloudflare <small>in ở Cell 3 · đổi mỗi lần chạy lại Cell 3</small></span><div class="row"><input class="input mono" readonly value="${esc(location.origin + ROOT)}"><button class="btn" data-s="copyUrl">${icon('copy', 16)}Sao chép</button><button class="btn" data-s="ping">Kiểm tra</button></div></label>
      <span class="note">Link không có mật khẩu: ai có URL đều dùng được ComfyUI. Không chia sẻ link; dừng runtime sau khi dùng.</span></div>
    <div class="grp"><h3>Thông báo</h3>
      ${sw('notifyTask', 'Thông báo khi mỗi việc xong / lỗi')}${sw('notifyQueue', 'Thông báo khi hàng đợi chạy xong / dừng')}${sw('sound', 'Âm thanh', 'chuông khác nhau cho xong, lỗi, hết hàng đợi')}
      <div class="row" style="min-height:44px;border-top:1px solid #F1F3F8"><span style="flex:1">Thông báo trên màn hình<br><span class="note">${perm === 'granted' ? 'Đã bật · hiện khi bạn đang ở tab hoặc cửa sổ khác' : perm === 'denied' ? 'Đang bị chặn: cho phép trong biểu tượng ổ khoá cạnh địa chỉ trang' : perm === 'unsupported' ? 'Trình duyệt không hỗ trợ' : 'Chưa bật'}</span></span>
        ${perm === 'default' ? '<button class="btn primary sm" data-s="perm">Bật</button>' : ''}<button class="btn sm" data-s="test">Thử</button></div></div>
    <div class="grp"><h3>Chạy</h3>${sw('continueOnError', 'Gặp lỗi vẫn chạy việc tiếp theo (Auto Task)')}${sw('autoResume', 'ComfyUI khởi động lại thì chạy tiếp hàng đợi dở')}
      <label class="field"><span class="lbl">Chu kỳ kiểm tra tiến độ (ms)</span><input class="input mono" type="number" min="400" max="10000" step="100" data-s="poll" value="${esc(set.pollMs || 1500)}"></label></div>
  </div>
  <div class="results">
    <div class="grp"><h3>Lưu ảnh và video</h3><dl class="kv">
      <dt>Thư mục lưu (OUTPUT_DIR)</dt><dd>${esc(p.output || '—')}</dd>
      <dt>Thư mục con (OUTPUT_SUBFOLDER)</dt><dd>${esc(p.output_subfolder || '(trống)')} → ví dụ ${esc(example)}/LoRA_00001_.png</dd>
      <dt>Thư mục input</dt><dd>${esc(p.input || '—')}</dd></dl>
      <span class="note">Chèn được: {date} = ngày, {month} = tháng, {workflow} = Krea2, ZImage, Qwen21, QwenEdit, H3, Upscale, AutoTask. Ảnh lưu PNG kèm metadata (prompt, LoRA, chỉ số) để PNG Info đọc lại. Đổi thư mục: sửa Cell 1, chạy lại Cell 1 → Cell 3.</span></div>
    <div class="grp"><h3>Wildcard và LoRA trong prompt</h3><dl class="kv"><dt>Thư mục wildcard (WILDCARD_DIRS)</dt><dd>${esc((p.wildcards || []).join('; ') || '—')}</dd></dl>
      <span class="note">__tên__ lấy một dòng ngẫu nhiên trong tên.txt · {a|b} chọn ngẫu nhiên · &lt;lora:tên:0.8&gt; tự nạp LoRA. <a href="#tools">Sửa wildcard</a></span></div>
    <div class="grp"><h3>Thư mục model và LoRA <small>theo Cell 1</small></h3><dl class="kv">${Object.entries(dirs).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(Array.isArray(v) ? v.join('; ') : v)}</dd>`).join('') || '<dt>—</dt><dd></dd>'}</dl>
      <span class="note">Đổi thư mục xong: chạy lại Cell 1 → Cell 3 để ComfyUI nhận đường dẫn mới.</span></div>
    <div class="grp"><h3>Hệ thống</h3>${sys ? `<dl class="kv">
      <dt>GPU</dt><dd>${esc((sys.gpu || '').replace(/\s*:\s*cudaMallocAsync/, ''))}</dd>
      <dt>VRAM</dt><dd>${sys.vram_total ? `${fmtSize(sys.vram_total - sys.vram_free)} / ${fmtSize(sys.vram_total)}` : '—'}</dd>
      <dt>RAM</dt><dd>${sys.ram_total ? `${fmtSize(sys.ram_total - sys.ram_free)} / ${fmtSize(sys.ram_total)}` : '—'}</dd>
      ${sys.disks.map((d) => `<dt>${esc(d.label)}</dt><dd>còn ${fmtSize(d.free)} / ${fmtSize(d.total)}</dd>`).join('')}
      <dt>ComfyUI</dt><dd>${esc(sys.comfy || '—')} · Comfy Studio ${esc(S.st?.server?.version || '')}</dd>
      <dt>ffmpeg</dt><dd>${sys.ffmpeg ? 'có' : 'không (cần cho “Lấy khung cuối”)'}</dd>
      <dt>Token (Colab Secrets)</dt><dd>HF_TOKEN ${sys.tokens.hf ? '✓' : '✗'} · CIVITAI_TOKEN ${sys.tokens.civitai ? '✓' : '✗'}</dd>
      <dt>Danh sách task</dt><dd>${esc(p.tasks_file || '—')}</dd></dl>` : '<div class="spinner"></div>'}
      <div class="row" style="flex-wrap:wrap"><button class="btn" data-s="free">Giải phóng VRAM</button><button class="btn" data-s="reload">${icon('rotate', 16)}Làm mới</button>
        <a class="btn" href="${API}/export?format=json" download>${icon('download', 16)}Xuất Auto Task JSON</a><a class="btn" href="./" target="_blank" rel="noopener">${icon('external', 16)}Mở ComfyUI gốc</a></div></div>
  </div></div>`;
}

export default {
  async mount(view) {
    root = view;
    view.addEventListener('click', async (e) => {
      const b = e.target.closest('[data-s]');
      if (!b || b.tagName === 'INPUT') return;
      const k = b.dataset.s;
      if (['notifyTask', 'notifyQueue', 'sound', 'continueOnError', 'autoResume'].includes(k)) {
        const r = await attempt(() => api('/settings', { [k]: !S.st.settings[k] }));
        if (r) { S.st.settings = r.settings; render(); }
      }
      if (k === 'perm') { await requestPermission(); render(); }
      if (k === 'test') testNotify();
      if (k === 'copyUrl') { try { await navigator.clipboard.writeText(location.origin + ROOT); toast('ok', 'Đã sao chép link'); } catch { toast('err', 'Trình duyệt chặn clipboard'); } }
      if (k === 'ping') { const t0 = performance.now(); if (await attempt(() => comfy('/system_stats'))) toast('ok', `ComfyUI phản hồi trong ${Math.round(performance.now() - t0)} ms`); }
      if (k === 'free') attempt(() => comfy('/free', { unload_models: true, free_memory: true }), 'Đã yêu cầu giải phóng VRAM');
      if (k === 'reload') load();
    });
    view.addEventListener('change', async (e) => {
      if (e.target.dataset.s === 'poll') { const r = await attempt(() => api('/settings', { pollMs: +e.target.value }), 'Đã lưu chu kỳ kiểm tra'); if (r) S.st.settings = r.settings; }
    });
    onState((changed) => { if (changed && !root.contains(document.activeElement)) render(); });
    await load();
  },
  show() { load(); },
};
