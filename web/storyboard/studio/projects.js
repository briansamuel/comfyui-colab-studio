// Màn hình Dự án (lưới thẻ) + hộp thoại Tạo dự án.
import { ASPECTS, DURATION_MAX, DURATION_MIN, MEGAPIXELS, resolutionFor } from '../lib/model.js';
import { slugify } from '../lib/util.js';
import {
  $, ACTIVE, download, esc, icon, op, patch, project, registerActions, render, send, slots, st, thumb, toast, ui, loadState,
} from './core.js';

const RATIOS = [
  { value: '16:9 (Widescreen)', label: '16:9', use: 'YouTube, TV', w: 72, h: 40 },
  { value: '9:16 (Portrait Widescreen)', label: '9:16', use: 'TikTok, Reels', w: 34, h: 60 },
  { value: '1:1 (Square)', label: '1:1', use: 'Feed vuông', w: 52, h: 52 },
  { value: '4:3 (Standard)', label: '4:3', use: 'Cổ điển', w: 64, h: 48 },
  { value: '21:9 (Ultrawide)', label: '21:9', use: 'Điện ảnh', w: 80, h: 34 },
];
const short = (aspect) => String(aspect || '').split(' ')[0];

export function projectStats(p) {
  const total = p.scenes.length;
  const done = p.scenes.filter((s) => s.takes.some((t) => t.status === 'done')).length;
  const running = p.scenes.some((s) => s.takes.some((t) => ACTIVE.has(t.status)));
  const secs = p.scenes.reduce((a, s) => a + (Number(s.durationSec) || 0), 0);
  const film = (p.films || []).some((f) => f.status === 'done');
  const status = film ? 'film' : total ? 'wip' : 'draft';
  return { total, done, running, secs, status, chars: p.items.filter((i) => p.groups.find((g) => g.id === i.groupId)?.name === 'Character').length };
}
export const fmtDur = (secs) => `${Math.floor(secs / 60)}:${String(Math.round(secs % 60)).padStart(2, '0')}`;

function frameFor(p, s) {
  const t = s.takes.find((x) => x.id === s.selectedTakeId && x.status === 'done');
  if (t?.file?.thumb) return `<img src="${esc(t.file.thumb)}" alt="" />`;
  const ref = s.refs[0] && p.items.find((i) => i.id === s.refs[0].itemId);
  return ref?.files[0] ? thumb(ref.files[0]) : '';
}

export function renderProjects(view) {
  const f = ui.filter;
  const q = f.projectQuery.trim().toLowerCase();
  const list = st.projects
    .map((p) => ({ p, s: projectStats(p) }))
    .filter(({ p, s }) => (!q || p.name.toLowerCase().includes(q)) && (f.projects === 'all' || (f.projects === 'film' ? s.status === 'film' : s.status !== 'film')))
    .sort((a, b) => (b.p.updatedAt || 0) - (a.p.updatedAt || 0));
  const counts = { all: st.projects.length, wip: 0, film: 0 };
  for (const p of st.projects) counts[projectStats(p).status === 'film' ? 'film' : 'wip']++;
  const chip = (key, label) => `<button type="button" class="chip" data-act="filter-projects" data-v="${key}" aria-pressed="${f.projects === key}">${label} · ${counts[key]}</button>`;
  const badge = { film: '<span class="over badge b-done" style="right:16px">Đã ghép phim</span>', wip: '<span class="over badge b-running" style="right:16px">Đang dựng</span>', draft: '<span class="over badge" style="right:16px">Nháp</span>' };

  const cards = list.map(({ p, s }) => {
    const frames = p.scenes.slice(0, 4).map((sc) => `<div class="fr">${frameFor(p, sc)}</div>`).join('') || '<div class="fr"></div>';
    const engines = [...new Set(p.scenes.map((sc) => sc.engine || p.defaults.engine || 'comfy'))];
    const engineLabel = (e) => (e === 'plenx' ? 'PlenX' : 'ComfyUI · H3');
    return `<button type="button" class="proj-card${p.id === st.activeId ? ' active' : ''}" data-act="open-project" data-id="${esc(p.id)}">
      <div class="strip">${frames}
        <span class="over mono" style="left:16px">${esc(short(p.defaults.aspect))}</span>
        ${s.running ? '<span class="over badge b-running" style="right:16px">Đang chạy</span>' : badge[s.status]}
      </div>
      <div class="proj-body">
        <h2>${esc(p.name)}</h2>
        <p class="hint mono">${s.total} cảnh · ${fmtDur(s.secs)} · ${s.chars} nhân vật</p>
        <div class="bar" role="img" aria-label="${s.done} trên ${s.total} cảnh đã có clip"><i style="width:${s.total ? Math.round((s.done / s.total) * 100) : 0}%"></i></div>
        <div class="row">${(engines.length ? engines : [p.defaults.engine || 'comfy']).map((e) => `<span class="badge">${engineLabel(e)}</span>`).join('')}
          <span class="grow"></span><span class="hint">${esc(new Date(p.updatedAt || p.createdAt).toLocaleString('vi-VN', { dateStyle: 'short', timeStyle: 'short' }))}</span></div>
      </div>
    </button>`;
  }).join('');

  const s = slots(view, 'projects', ['head', 'chips', 'grid'], 'page');
  patch(s.head, `<div class="page-head">
      <div class="grow" style="flex-basis:320px">
        <h1>Dự án phim</h1>
        <p>Mỗi dự án là một bộ phim: kho nhân vật dùng chung, lưới cảnh quay, lịch sử clip và bản ghép.</p>
      </div>
      <label class="search">${icon('search')}<span class="sr-only">Tìm dự án</span><input type="search" data-filter="projectQuery" value="${esc(f.projectQuery)}" placeholder="Tìm dự án…" /></label>
      <button type="button" class="btn" data-act="project-import" data-icon="upload">Nhập</button>
      <button type="button" class="btn btn-cta" data-act="new-project" data-icon="plus">Tạo dự án</button>
    </div>`);
  patch(s.chips, `<div class="row" role="group" aria-label="Lọc theo trạng thái" style="margin-bottom:20px">${chip('all', 'Tất cả')}${chip('wip', 'Đang dựng')}${chip('film', 'Đã ghép phim')}</div>`);
  patch(s.grid, `<div class="proj-grid">
      <button type="button" class="proj-new" data-act="new-project">
        <span class="plus">${icon('plus', 26)}</span>
        <b style="color:var(--text)">Tạo dự án mới</b>
        <span class="hint" style="max-width:220px">Bắt đầu trống, hoặc dán kịch bản để AI tách cảnh</span>
      </button>
      ${cards}
    </div>`);
}

// ---------- Tạo dự án ----------
function newProjectForm() {
  const wrModels = ui.providers.wirouter?.models || [];
  const chatModel = st.settings?.providers?.wirouter?.chatModel || 'gemini-3-flash';
  const models = [...new Set([chatModel, ...wrModels.filter((m) => !/image/i.test(m))])];
  const hasPlenx = !!st.settings?.providers?.plenx?.key;
  const hasWr = !!st.settings?.providers?.wirouter?.key;
  const defEngine = st.settings?.roles?.video || 'comfy';
  return `<div class="dlg-body">
    <header class="dlg-head"><h2 id="np-title">Tạo dự án mới</h2><button class="icon-btn" value="cancel" formnovalidate aria-label="Đóng">${icon('x')}</button></header>
    <div class="row" style="align-items:flex-start;gap:24px">
      <div style="flex:999 1 440px;min-width:0;display:flex;flex-direction:column;gap:18px">
        <label class="field"><span>Tên dự án</span><input class="input" name="name" required value="Phim mới" /></label>
        <fieldset style="border:0;margin:0;padding:0"><legend class="label" style="margin-bottom:8px">Tỉ lệ khung</legend>
          <div class="ratio-grid">${RATIOS.map((r, i) => `<label class="ratio"><input type="radio" name="aspect" value="${esc(r.value)}"${i === 0 ? ' checked' : ''} /><span class="box"><i style="width:${r.w}px;height:${r.h}px"></i></span><b class="mono">${r.label}</b><small class="hint">${r.use}</small></label>`).join('')}</div>
        </fieldset>
        <div class="grid2">
          <label class="field"><span>Thời lượng mỗi cảnh <small>(${DURATION_MIN}–${DURATION_MAX} giây)</small></span>
            <input class="input" type="number" name="durationSec" min="${DURATION_MIN}" max="${DURATION_MAX}" value="8" /></label>
          <label class="field"><span>Độ phân giải (ComfyUI · H3)</span>
            <select class="input" name="megapixels">${MEGAPIXELS.map((mp) => `<option value="${mp}"${mp === 0.8 ? ' selected' : ''}>${mp} MP</option>`).join('')}</select>
            <small class="hint" id="np-res">${(() => { const r = resolutionFor(RATIOS[0].value, 0.8); return `${r.w}×${r.h} px`; })()}</small></label>
          <label class="field"><span>Chất lượng mặc định</span>
            <select class="input" name="lightning"><option value="1">Nháp nhanh (Lightning 4 bước)</option><option value="0">Bản đẹp (đủ bước)</option></select></label>
        </div>
        <fieldset style="border:0;margin:0;padding:0"><legend class="label" style="margin-bottom:8px">Engine tạo video mặc định <small>— đổi được từng cảnh</small></legend>
          <div class="grid2">
            <label class="opt"><input type="radio" name="engine" value="comfy"${defEngine !== 'plenx' ? ' checked' : ''} /><span><b>ComfyUI · MiniMax H3</b><small>Colab của bạn · tham chiếu ảnh + audio · LoRA từng cảnh</small><small style="color:${ui.conn.status === 'ok' ? 'var(--ok-fg)' : 'var(--accent-fg)'}">${ui.conn.status === 'ok' ? 'Đã kết nối' : 'Chưa kết nối'}</small></span></label>
            <label class="opt"><input type="radio" name="engine" value="plenx"${defEngine === 'plenx' ? ' checked' : ''} /><span><b>PlenX AI · ${esc(st.settings?.providers?.plenx?.videoModel || 'seedance-2.0')}</b><small>Cloud · tính credit theo giây · có giọng</small><small style="color:${hasPlenx ? 'var(--ok-fg)' : 'var(--accent-fg)'}">${hasPlenx ? 'Đã có API key' : 'Chưa có API key'}</small></span></label>
          </div>
        </fieldset>
      </div>
      <div style="flex:1 1 320px;min-width:0;display:flex;flex-direction:column;gap:12px">
        <span class="label">Bắt đầu từ</span>
        <label class="opt"><input type="radio" name="start" value="empty" checked /><span><b>Dự án trống</b><small>Tự thêm nhân vật và từng cảnh</small></span></label>
        <label class="opt" style="flex-direction:column;gap:10px"><span style="display:flex;gap:12px"><input type="radio" name="start" value="script" /><span><b>${icon('sparkles')} Từ kịch bản — AI tách cảnh</b><small>WiRouter đọc kịch bản, tạo nhân vật, bối cảnh và các cảnh kèm prompt @tên${hasWr ? '' : ' · <span style="color:var(--accent-fg)">cần API key WiRouter</span>'}</small></span></span></label>
        <label class="field"><span>Kịch bản</span><textarea class="input" name="script" rows="7" placeholder="Dán kịch bản hoặc mô tả câu chuyện…"></textarea></label>
        <div class="grid2">
          <label class="field"><span>Model viết</span><select class="input" name="model">${models.map((m) => `<option${m === chatModel ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select></label>
          <label class="field"><span>Số cảnh mong muốn</span><input class="input" type="number" name="sceneCount" min="1" max="60" value="8" /></label>
        </div>
        <label class="check"><input type="checkbox" name="makeImages" checked /> Tạo luôn ảnh nhân vật &amp; bối cảnh bằng AI</label>
      </div>
    </div>
    <footer class="dlg-foot">
      <span class="hint">Chi phí AI tính theo bảng giá của WiRouter / PlenX</span>
      <button class="btn btn-ghost" value="cancel" formnovalidate>Huỷ</button>
      <button class="btn btn-cta" value="ok">Tạo dự án</button>
    </footer>
  </div>`;
}

// Hiện kích thước pixel thật khi đổi tỉ lệ / megapixel
$('#new-form').addEventListener('change', () => {
  const fd = new FormData($('#new-form'));
  const r = resolutionFor(fd.get('aspect'), Number(fd.get('megapixels')) || 0.8);
  const el = document.getElementById('np-res');
  if (el) el.textContent = `${r.w}×${r.h} px`;
});

$('#dlg-new').addEventListener('close', async () => {
  const dlg = $('#dlg-new');
  if (dlg.returnValue !== 'ok') return;
  const fd = new FormData($('#new-form'));
  const name = String(fd.get('name') || '').trim() || 'Phim mới';
  const aspect = ASPECTS.includes(fd.get('aspect')) ? fd.get('aspect') : '16:9 (Widescreen)';
  const durationSec = Math.min(DURATION_MAX, Math.max(DURATION_MIN, Number(fd.get('durationSec')) || 8));
  const megapixels = MEGAPIXELS.includes(Number(fd.get('megapixels'))) ? Number(fd.get('megapixels')) : 0.8;
  const defaults = { aspect, durationSec, megapixels, lightning: fd.get('lightning') === '1', engine: fd.get('engine') === 'plenx' ? 'plenx' : 'comfy', refImageSize: 'max' };
  try {
    await send('project:new', { name });
    await loadState();
    await op({ type: 'project.update', patch: { defaults } });
    if (fd.get('start') === 'script') {
      const script = String(fd.get('script') || '');
      location.hash = 'board';
      toast('AI đang đọc kịch bản và tách cảnh…');
      const r = await send('ai:split', { script, sceneCount: Number(fd.get('sceneCount')) || 8, model: fd.get('model'), makeImages: fd.get('makeImages') === 'on' });
      toast(`AI đã tạo ${r.scenes} cảnh và ${r.items} mục kho${fd.get('makeImages') === 'on' && r.items ? ' — ảnh đang được tạo ở nền' : ''}`);
    } else {
      location.hash = 'board';
    }
  } catch (e) {
    toast(e.message, true);
  }
});

registerActions({
  'new-project': () => {
    $('#new-form').innerHTML = newProjectForm();
    $('#dlg-new').returnValue = '';
    $('#dlg-new').showModal();
    $('#new-form [name="name"]').select();
  },
  'open-project': async (el) => {
    await send('project:select', { id: el.dataset.id });
    st.activeId = el.dataset.id;
    location.hash = 'board';
  },
  'filter-projects': (el) => { ui.filter.projects = el.dataset.v; render(); },
  'project-import': () => $('#file-import').click(),
  'project-export': async () => {
    const p = project();
    if (p) download(`${slugify(p.name)}.storyboard.json`, await send('project:export', { id: p.id }));
  },
  'project-delete': async () => {
    const p = project();
    if (p && confirm(`Xoá dự án "${p.name}"? Clip trên Drive / PlenX không bị xoá.`)) {
      await send('project:delete', { id: p.id });
      location.hash = 'projects';
    }
  },
});

$('#file-import').addEventListener('change', async (ev) => {
  const f = ev.target.files[0];
  ev.target.value = '';
  if (!f) return;
  try {
    await send('project:import', { text: await f.text() });
    toast('Đã nhập dự án');
  } catch (e) {
    toast(e.message, true);
  }
});
