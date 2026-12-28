// Tab Model & LoRA: mọi file ComfyUI đang thấy (tên, thư mục, họ model, dung lượng, SSD hay Drive), ghép model ↔ LoRA.
import { $, S, attempt, esc, fmtSize, icon, sapi } from './common.js';

const KINDS = [['', 'Tất cả'], ['diffusion_models', 'Checkpoint'], ['checkpoints', 'Checkpoint gộp'], ['loras', 'LoRA'], ['upscale_models', 'Upscale'], ['text_encoders', 'Text encoder'], ['vae', 'VAE']];
const FAMILY = { krea: 'Krea2', krea2: 'Krea2', zimg: 'Z-Image', zimage: 'Z-Image', qwen: 'Qwen', h3: 'MiniMax H3', flux: 'Flux', lora: 'LoRA (để nhầm)', any: '—', '': '—' };
const TRIGGERS = [
  ['krea2_darkbrush', 'monochrome ink wash style'], ['krea2_dotmatrix', 'monochrome stippling style'], ['krea2_kidsdrawing', 'naive expressive sketch style'],
  ['krea2_neondrip', 'textured abstract style'], ['krea2_rainywindow', 'rainy window style'], ['krea2_retroanime', 'purple retro anime style'],
  ['krea2_softwatercolor', 'art deco watercolor style'], ['krea2_sunsetblur', 'ethereal motion blur style'], ['krea2_vintagetarot', 'vintage tarot style'],
];
const M = { rows: [], kind: '', family: '', q: '', loading: false };
let root;

async function load(rescan) {
  M.loading = true; render();
  const r = await attempt(() => sapi('/models' + (rescan ? '?rescan=1' : '')));
  M.loading = false;
  if (r) M.rows = r.rows;
  render();
}

function render() {
  const rows = M.rows.filter((r) => (!M.kind || r.kind === M.kind) && (!M.family || (FAMILY[r.family] || '—') === M.family)
    && (!M.q || `${r.name} ${r.path}`.toLowerCase().includes(M.q.toLowerCase())));
  const total = M.rows.reduce((a, r) => a + r.size, 0);
  const ssd = M.rows.filter((r) => r.ssd);
  const families = [...new Set(M.rows.map((r) => FAMILY[r.family] || '—'))].filter((x) => x !== '—');
  const folders = S.opt?.folders || {};
  const loraFolders = new Set(M.rows.filter((r) => r.kind === 'loras' && r.folder).map((r) => r.folder));
  const modelFolders = new Set(M.rows.filter((r) => r.kind !== 'loras' && r.folder).map((r) => r.folder));
  const pairs = [['Krea2', folders.krea || ['Krea', 'Krea2']], ['Qwen', folders.qwen || ['Qwen']], ['MiniMax H3', folders.h3 || ['MinimaxH3']]];
  $('#mBody', root).innerHTML = `
  <div class="work" style="grid-template-columns:minmax(0,1fr) minmax(280px,360px)">
    <div class="results">
      <div class="toolbar"><div class="pills">${KINDS.map(([k, l]) => `<button class="pill ${M.kind === k ? 'on' : ''}" data-m="kind" data-v="${k}">${l}<span>${k ? M.rows.filter((r) => r.kind === k).length : M.rows.length}</span></button>`).join('')}</div>
        <span class="grow"></span><button class="btn" data-m="rescan">${icon('rotate', 16)}${M.loading ? 'Đang quét…' : 'Quét lại thư mục'}</button></div>
      <div class="toolbar"><select class="input" data-m="family" style="width:auto"><option value="">Mọi họ model</option>${families.map((f) => `<option ${M.family === f ? 'selected' : ''}>${f}</option>`).join('')}</select>
        <input class="input" data-m="q" placeholder="Tìm file…" value="${esc(M.q)}" style="flex:1;min-width:180px"></div>
      <div class="scroll"><table class="table"><thead><tr><th>Tên trong ComfyUI</th><th>Loại</th><th>Dùng cho</th><th>Dung lượng</th><th>Trạng thái</th></tr></thead><tbody>
        ${rows.slice(0, 800).map((r) => `<tr><td class="mono" style="word-break:break-all">${esc(r.name)}<div class="note" style="font-family:inherit">${esc(r.path)}</div></td>
          <td>${esc(KINDS.find(([k]) => k === r.kind)?.[1] || r.kind)}</td><td>${esc(FAMILY[r.family] || '—')}</td><td class="mono">${fmtSize(r.size)}</td>
          <td>${r.ssd ? '<span class="badge s-done">SSD</span>' : '<span class="badge">Drive</span>'}${r.family === 'lora' && r.kind !== 'loras' ? ' <span class="badge s-error">LoRA để nhầm</span>' : ''}</td></tr>`).join('') || `<tr><td colspan="5" class="note">${M.loading ? 'Đang đọc…' : 'Không có file khớp bộ lọc.'}</td></tr>`}
      </tbody></table></div>
      <p class="note">${rows.length} file${rows.length > 800 ? ' (hiện 800 đầu)' : ''} · tổng ${fmtSize(total)} · ${ssd.length}/${M.rows.length} file đã chép sang SSD Colab (nạp nhanh hơn đọc từ Drive)</p>
    </div>
    <div class="side">
      <div class="grp"><h3>Model ↔ LoRA đi cặp theo thư mục</h3>
        ${pairs.map(([name, list]) => `<div class="field"><b style="font-size:13px">${name}</b><span class="note">Model/${list.join(', Model/')} → Lora/${list.join(', Lora/')}</span>
          <span class="note">${list.map((x) => `${x}: ${modelFolders.has(x) ? M.rows.filter((r) => r.kind !== 'loras' && r.folder === x).length + ' model' : 'chưa có model'} · ${loraFolders.has(x) ? M.rows.filter((r) => r.kind === 'loras' && r.folder === x).length + ' LoRA' : 'chưa có LoRA'}`).join(' · ')}</span></div>`).join('')}
        <span class="note">Gõ tên LoRA thiếu thư mục thì ưu tiên thư mục cùng họ với model. Thư mục đặt ở Cell 1 (KREA_MODEL_DIR, QWEN_MODEL_DIR, EXTRA_LORA_DIRS…).</span></div>
      <div class="grp"><h3>Trigger word LoRA Krea2</h3><table class="table"><tbody>${TRIGGERS.map(([n, w]) => `<tr><td class="mono">${n.replace('krea2_', '')}</td><td>${esc(w)}</td></tr>`).join('')}</tbody></table>
        <span class="note">Đặt trigger word ở đầu prompt.</span></div>
    </div>
  </div>`;
}

export default {
  async mount(view) {
    root = view;
    view.innerHTML = '<div id="mBody"></div>';
    view.addEventListener('click', (e) => {
      const b = e.target.closest('[data-m]');
      if (!b || b.tagName === 'SELECT' || b.tagName === 'INPUT') return;
      if (b.dataset.m === 'kind') { M.kind = b.dataset.v; render(); }
      if (b.dataset.m === 'rescan') load(true);
    });
    view.addEventListener('change', (e) => { if (e.target.dataset.m === 'family') { M.family = e.target.value; render(); } });
    let timer;
    view.addEventListener('input', (e) => {
      if (e.target.dataset.m !== 'q') return;
      clearTimeout(timer);
      timer = setTimeout(() => { M.q = e.target.value; render(); const i = $('[data-m="q"]', root); i.focus(); i.setSelectionRange(M.q.length, M.q.length); }, 250);
    });
    window.addEventListener('studio:rescan', () => load());
    await load();
  },
  show() {},
};
