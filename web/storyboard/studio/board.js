// Màn hình Storyboard: lưới thẻ cảnh + rail Kho + dải thời gian + inspector cảnh đang chọn.
import { ASPECTS, DURATION_MAX, DURATION_MIN, MEGAPIXELS, resolutionFor } from '../lib/model.js';
import { takeInfo } from '../lib/job.js';
import { moveRef } from '../lib/studiogen.js';
import { resolveScene } from '../lib/tags.js';
import { DEFAULT_RULES } from '../lib/template.js';
import { slugify } from '../lib/util.js';
import { findRoles, toApi, typesNeedingNames, withWidgetNames } from '../lib/workflow.js';
import {
  $, ACTIVE, STATUS_LABEL, comfy, esc, groupOf, hydrateIcons, icon, op, openPreview, openRefs, patch, project, registerActions,
  registerFields, render, sceneEngine, send, st, syncList, thumb, toast, ui,
} from './core.js';
import { fmtDur, projectStats } from './projects.js';

const SIZE_MIN = { s: '180px', m: '230px', l: '320px' };
const TL_COLOR = { done: '#2C4A3B', running: '#5A4520', queued: '#273A5C', error: '#5A2A2A', lost: '#5A2A2A', draft: '#252A36' };

const mpOptions = (aspect, current) => {
  const list = MEGAPIXELS.includes(Number(current)) ? MEGAPIXELS : [...MEGAPIXELS, Number(current)].sort((a, b) => a - b);
  return list.map((mp) => {
    const r = resolutionFor(aspect, mp);
    return `<option value="${mp}"${Number(current) === mp ? ' selected' : ''}>${mp} MP · ${r.w}×${r.h}</option>`;
  }).join('');
};
const lastTake = (s) => s.takes[s.takes.length - 1];
const sceneStatus = (s) => lastTake(s)?.status || 'draft';
const selectedDone = (s) => s.takes.find((t) => t.id === s.selectedTakeId && t.status === 'done' && t.file);
const clipUrl = (t) => (t.file?.url ? t.file.url : comfy()?.viewUrl(t.file) || '');
const clock = (ts) => new Date(ts).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
/** "Xong 20:15 · 1 phút 35 giây · 672×1216" / "Đang chạy 0:45" cho một bản. */
function infoLine(t) {
  if (!t) return '';
  const i = takeInfo(t);
  if (t.waiting) return `${t.waiting} · ${i.elapsed || ''}`;
  if (ACTIVE.has(t.status)) return `${t.status === 'queued' ? 'Đang chờ' : 'Đang chạy'} ${i.elapsed || ''}`;
  if (t.status === 'done') return [`Xong ${i.finishedAt ? clock(i.finishedAt) : ''}`.trim(), i.elapsed, i.resolution].filter(Boolean).join(' · ');
  if (t.status === 'error' || t.status === 'lost') return `${t.status === 'lost' ? 'Mất theo dõi' : 'Lỗi'}${i.elapsed ? ` sau ${i.elapsed}` : ''}`;
  return '';
}
const videoAttrs = (s, t) => `data-scene="${esc(s.id)}" data-take="${esc(t.id)}"`;

function ensureShell(view) {
  if (view.__key === 'board') return;
  view.__key = 'board';
  view.innerHTML = `
    <div class="board-top" data-slot="top"></div>
    <div data-slot="settings"></div>
    <div class="board">
      <aside class="rail" aria-label="Kho dự án" data-slot="rail"></aside>
      <section class="shots-wrap" aria-label="Cảnh quay">
        <div data-slot="shots-head"></div>
        <div class="shots" id="shots"></div>
        <div data-slot="timeline"></div>
        <div class="films" data-slot="films"></div>
      </section>
      <aside class="inspector" aria-label="Cảnh đang chọn">
        <div data-slot="i-head"></div>
        <div data-slot="i-preview"></div>
        <div data-slot="i-info"></div>
        <div data-slot="i-prompt"></div>
        <div data-slot="i-msgs"></div>
        <div data-slot="i-params"></div>
        <div data-slot="i-run"></div>
      </aside>
    </div>`;
}
const slot = (name) => document.querySelector(`[data-slot="${name}"]`);

export function renderBoard(view) {
  const p = project();
  if (!p) {
    view.__key = 'board-empty';
    patch(view, `<div class="empty-state"><h2>Chưa chọn dự án</h2><p>Mở một dự án hoặc tạo dự án mới.</p><a class="btn btn-cta" href="#projects">Đến Dự án</a></div>`);
    return;
  }
  ensureShell(view);
  if (!p.scenes.some((s) => s.id === ui.selectedScene)) ui.selectedScene = p.scenes[0]?.id ?? null;
  renderTop(p);
  renderSettings(p);
  renderRail(p);
  renderShots(p);
  renderInspector(p);
}

function renderTop(p) {
  const s = projectStats(p);
  const running = p.scenes.some((x) => x.takes.some((t) => ACTIVE.has(t.status)));
  const missing = p.scenes.filter((x) => !x.takes.some((t) => t.status === 'done' || ACTIVE.has(t.status))).length;
  patch(slot('top'), `
    <div style="flex:1 1 360px;min-width:0">
      <a href="#projects" class="hint">${icon('arrowLeft')} Dự án</a>
      <div><input class="input title-edit" data-proj="name" value="${esc(p.name)}" aria-label="Tên dự án" size="${Math.max(8, p.name.length + 2)}" /></div>
      <p class="hint mono">${esc(p.defaults.aspect.split(' ')[0])} · ${s.total} cảnh · ${fmtDur(s.secs)} · ${s.done}/${s.total} có clip · ${(() => { const r = resolutionFor(p.defaults.aspect, p.defaults.megapixels ?? 0.8); return `${r.w}×${r.h}`; })()} · engine mặc định ${p.defaults.engine === 'plenx' ? 'PlenX' : 'ComfyUI · H3'}</p>
    </div>
    <button type="button" class="btn" data-act="toggle-settings" aria-expanded="${!!ui.boardSettings}">${icon('eye')} Cài đặt dự án</button>
    <button type="button" class="btn" data-act="ai-split-open">${icon('sparkles')} AI tách cảnh</button>
    ${running ? `<button type="button" class="btn btn-danger" data-act="cancel-all">${icon('stop')} Huỷ hàng đợi</button>` : ''}
    <button type="button" class="btn" data-act="run-missing"${missing && !ui.sending ? '' : ' disabled'}>${icon('play')} ${ui.sending ? 'Đang gửi…' : `Chạy ${missing} cảnh chưa có clip`}</button>
    <button type="button" class="btn btn-cta" data-act="film-open">${icon('clapper')} Ghép phim</button>`);
}

function renderSettings(p) {
  if (!ui.boardSettings) return patch(slot('settings'), '');
  const d = p.defaults;
  patch(slot('settings'), `<div class="card" style="margin:16px 28px 0;padding:16px;display:flex;flex-direction:column;gap:12px">
    <label class="field"><span>Prompt chung <small>— ghép vào đầu mọi cảnh; mục @tên nhắc ở đây luôn có mặt trong mọi cảnh</small></span>
      <textarea class="input" rows="3" data-proj="prefix" data-mention spellcheck="false">${esc(p.prefix)}</textarea></label>
    <label class="field"><span>Luật chung của mẫu prompt <small>— dùng cho cảnh bật mẫu; {aspect} {duration} tự thay</small></span>
      <textarea class="input" rows="2" data-proj="tplRules" placeholder="${esc(DEFAULT_RULES)}">${esc(p.tplRules || '')}</textarea></label>
    <div class="row" style="gap:12px;align-items:flex-end">
      <label class="field" style="min-width:180px"><span>Tỉ lệ mặc định</span><select class="input" data-def="aspect">${ASPECTS.map((a) => `<option${a === d.aspect ? ' selected' : ''}>${esc(a)}</option>`).join('')}</select></label>
      <label class="field" style="width:150px"><span>Thời lượng (giây)</span><input class="input" type="number" min="${DURATION_MIN}" max="${DURATION_MAX}" data-def="durationSec" value="${esc(d.durationSec)}" /></label>
      <label class="field" style="min-width:200px"><span>Độ phân giải mặc định (H3)</span><select class="input" data-def="megapixels">${mpOptions(d.aspect, d.megapixels ?? 0.8)}</select></label>
      <label class="field" style="min-width:180px"><span>Engine mặc định</span><select class="input" data-def="engine"><option value="comfy"${d.engine !== 'plenx' ? ' selected' : ''}>ComfyUI · MiniMax H3</option><option value="plenx"${d.engine === 'plenx' ? ' selected' : ''}>PlenX</option></select></label>
      <label class="field" style="min-width:200px"><span>Ảnh tham chiếu (H3)</span><select class="input" data-def="refImageSize"><option value="max"${d.refImageSize === 'max' ? ' selected' : ''}>max — giữ mặt tốt nhất</option><option value="match"${d.refImageSize === 'match' ? ' selected' : ''}>match — nhanh hơn</option></select></label>
      <label class="check" style="min-height:42px"><input type="checkbox" data-def="lightning"${d.lightning ? ' checked' : ''} /> Lightning cho cảnh mới</label>
    </div>
    <div class="row">
      <span class="hint grow">Workflow ComfyUI: ${p.template ? 'workflow riêng đã nhập' : 'MiniMax H3 mặc định (FastH3 Omni nếu server có, không thì ref2va)'}</span>
      <button type="button" class="btn btn-sm" data-act="workflow-import">${icon('upload')} Nhập workflow</button>
      ${p.template ? '<button type="button" class="btn btn-sm btn-ghost" data-act="workflow-reset">Dùng mặc định</button>' : ''}
      <button type="button" class="btn btn-sm" data-act="project-export">${icon('download')} Xuất dự án</button>
      <button type="button" class="btn btn-sm btn-danger" data-act="project-delete">${icon('trash')} Xoá dự án</button>
    </div>
  </div>`);
}

function renderRail(p) {
  const groups = p.groups.map((g) => {
    const items = p.items.filter((i) => i.groupId === g.id);
    return `<section><h2>${esc(g.name)}<span class="mono">${items.length}</span></h2>
      ${items.map((it) => `<button type="button" class="mini" data-act="goto-item" data-id="${esc(it.id)}">
        <span class="av">${thumb(it.files[0], g.kind)}</span>
        <span style="min-width:0"><b class="tag">@${esc(it.name)}</b><small>${esc(it.aiStatus === 'generating' ? 'AI đang tạo ảnh…' : it.note || `${it.files.length} file`)}</small></span>
      </button>`).join('') || '<p class="hint">Trống</p>'}</section>`;
  }).join('');
  patch(slot('rail'), `${groups}<a href="#assets" class="btn btn-sm btn-dash">Quản lý trong Kho Assets</a>`);
}

function frameMedia(p, s) {
  const t = selectedDone(s);
  if (t) {
    if (t.file.thumb) return `<img src="${esc(t.file.thumb)}" alt="" />`;
    return `<video src="${esc(clipUrl(t))}#t=0.5" preload="metadata" muted playsinline ${videoAttrs(s, t)}></video>`;
  }
  const r = s.refs.map((x) => p.items.find((i) => i.id === x.itemId)).find((i) => i?.files[0] && groupOf(p, i)?.kind === 'image');
  return r ? thumb(r.files[0], 'image', 'dim') : '<span>Khung hình</span>';
}

function renderShots(p) {
  patch(slot('shots-head'), `<div class="row" style="margin-bottom:14px">
    <h2 style="margin:0;font-size:15px" class="grow">Cảnh quay</h2>
    <div class="row" role="group" aria-label="Kích thước thẻ" style="gap:0">
      ${['s', 'm', 'l'].map((k, i) => `<button type="button" class="chip" style="border-radius:${i === 0 ? '8px 0 0 8px' : i === 2 ? '0 8px 8px 0' : '0'}" data-act="shot-size" data-v="${k}" aria-pressed="${ui.shotSize === k}">${{ s: 'Nhỏ', m: 'Vừa', l: 'Lớn' }[k]}</button>`).join('')}
    </div>
  </div>`);
  const grid = $('#shots');
  grid.style.setProperty('--shot-min', SIZE_MIN[ui.shotSize] || SIZE_MIN.m);
  const ids = [...p.scenes.map((s) => s.id), '__add'];
  syncList(grid, ids, (id) => {
    const el = document.createElement(id === '__add' ? 'button' : 'article');
    el.dataset.id = id;
    if (id === '__add') {
      el.type = 'button';
      el.className = 'shot-add';
      el.dataset.act = 'scene-add';
      el.innerHTML = `${icon('plus', 22)}<span>Thêm cảnh</span>`;
    } else {
      el.className = 'shot';
      el.tabIndex = 0;
      el.setAttribute('role', 'button');
      el.dataset.act = 'select-scene';
      el.innerHTML = '<div class="frame"><div class="media" style="display:contents"></div><div class="ovs" style="display:contents"></div></div><div class="body"></div>';
    }
    return el;
  });
  p.scenes.forEach((s, i) => {
    const el = grid.children[i];
    const r = resolveScene(p, s);
    const st0 = sceneStatus(s);
    const t = lastTake(s);
    el.classList.toggle('sel', s.id === ui.selectedScene);
    el.setAttribute('aria-label', `Cảnh ${i + 1}: ${s.title || 'chưa đặt tên'}`);
    patch(el.querySelector('.media'), frameMedia(p, s));
    patch(el.querySelector('.ovs'), `
      <span class="ov tl">#${String(i + 1).padStart(2, '0')}${s.extend && i > 0 ? ' ↪' : ''}</span>
      <span class="ov tr badge b-${st0 === 'draft' ? '' : st0}">${st0 === 'draft' ? 'Nháp' : STATUS_LABEL[st0]}${st0 === 'running' && t.progress ? ` ${Number(t.progress) || 0}%` : ''}</span>
      <span class="ov br">0:${esc(String(s.durationSec).padStart(2, '0'))}</span>
      ${st0 === 'running' ? `<span class="prog"><i style="width:${Number(t.progress) || 0}%"></i></span>` : ''}
      ${selectedDone(s) ? `<button type="button" class="play" data-act="play-scene" data-id="${esc(s.id)}" aria-label="Xem lại cảnh ${i + 1}">${icon('play', 22)}</button>` : ''}`);
    const loras = s.loras.filter((l) => l.enabled !== false).length;
    patch(el.querySelector('.body'), `
      <h3>${esc(s.title || 'Cảnh chưa đặt tên')}</h3>
      <p>${esc(s.prompt || 'Chưa có prompt')}</p>
      <div class="refs">${r.table.map((x) => `<span><span class="tag">${x.tag.replace(/<(Picture|Audio) (\d+)>/, (m, k, n) => (k === 'Picture' ? 'P' : 'A') + n)}</span> ${esc(x.name)}</span>`).join('')}</div>
      ${(() => { const line = infoLine(selectedDone(s) || t); return line ? `<div class="meta-line${ACTIVE.has(t?.status) ? ' live' : ''}">${esc(line)}</div>` : ''; })()}
      <div class="foot"><span>${sceneEngine(p, s) === 'plenx' ? 'PlenX' : 'H3'}</span><span aria-hidden="true">·</span><span>${sceneEngine(p, s) === 'plenx' ? 'không LoRA' : loras ? `${loras} LoRA` : 'không LoRA'}</span>
        ${r.errors.length ? `<span class="badge b-error" title="${esc(r.errors.map((e) => e.message).join('\n'))}">${r.errors.length} lỗi</span>` : ''}
        <span class="grow"></span><span class="mono">${s.takes.length ? `${s.takes.length} bản` : '—'}</span></div>`);
  });

  const total = p.scenes.reduce((a, s) => a + (Number(s.durationSec) || 0), 0);
  patch(slot('timeline'), p.scenes.length ? `<div class="timeline" aria-label="Dải thời gian phim">
    <div class="ticks"><span>00:00</span><span>${fmtDur(total / 2)}</span><span>${fmtDur(total)}</span></div>
    <div class="track">${p.scenes.map((s, i) => `<button type="button" class="seg" data-act="select-scene" data-id="${esc(s.id)}" style="flex:${Number(s.durationSec) || 5} 1 0;background:${TL_COLOR[sceneStatus(s)] || TL_COLOR.draft};${s.id === ui.selectedScene ? 'outline:2px solid var(--accent);' : ''}" title="Cảnh ${i + 1} · ${esc(s.durationSec)}s">#${String(i + 1).padStart(2, '0')}</button>`).join('')}</div>
  </div>` : '');

  const films = [...(p.films || [])].reverse();
  patch(slot('films'), films.length ? `<h2 style="margin:0;font-size:15px">Phim đã ghép</h2>${films.map((f) => `<div class="film card">
      <div class="row"><span class="badge b-${f.status}">${STATUS_LABEL[f.status] || esc(f.status)}${f.status === 'running' && f.progress ? ` ${Number(f.progress) || 0}%` : ''}</span>
        <span class="hint">${f.sceneIds.length} cảnh · ${esc(new Date(f.createdAt).toLocaleString('vi-VN'))}</span></div>
      ${f.status === 'done' && f.file ? `<video controls preload="metadata" src="${esc(clipUrl(f))}"></video><a class="hint mono" href="${esc(clipUrl(f))}" target="_blank" rel="noopener">${esc(f.file.filename)}</a>` : ''}
      ${f.error ? `<div class="msg err">${esc(f.error)}</div>` : ''}
    </div>`).join('')}` : '');
}

function renderInspector(p) {
  const i = p.scenes.findIndex((s) => s.id === ui.selectedScene);
  const s = p.scenes[i];
  if (!s) {
    for (const k of ['i-preview', 'i-prompt', 'i-msgs', 'i-params', 'i-run']) patch(slot(k), '');
    patch(slot('i-head'), '<p class="hint">Chưa có cảnh nào — bấm "Thêm cảnh" hoặc "AI tách cảnh".</p>');
    return;
  }
  const engine = sceneEngine(p, s);
  const r = resolveScene(p, s);
  const running = s.takes.find((t) => ACTIVE.has(t.status));
  const st0 = sceneStatus(s);

  patch(slot('i-head'), `<div class="row" style="flex-wrap:nowrap">
    <span class="mono" style="color:var(--accent-fg);font-weight:600">#${String(i + 1).padStart(2, '0')}</span>
    <input class="input" data-field="title" value="${esc(s.title)}" placeholder="Tiêu đề cảnh" aria-label="Tiêu đề cảnh" style="min-height:38px" />
    <span class="badge b-${st0 === 'draft' ? '' : st0}">${st0 === 'draft' ? 'Nháp' : STATUS_LABEL[st0]}${running?.progress ? ` ${Number(running.progress) || 0}%` : ''}</span>
    <button type="button" class="icon-btn" data-act="scene-dup" aria-label="Nhân bản cảnh">${icon('copy')}</button>
    <button type="button" class="icon-btn danger" data-act="scene-remove" aria-label="Xoá cảnh">${icon('trash')}</button>
  </div>`);

  const t = s.takes.find((x) => x.id === s.selectedTakeId);
  patch(slot('i-preview'), `<div class="preview">${t?.status === 'done' && t.file
    ? `<video controls preload="metadata" src="${esc(clipUrl(t))}"${t.file.thumb ? ` poster="${esc(t.file.thumb)}"` : ''} ${videoAttrs(s, t)}></video>`
    : t?.status === 'error' ? `<span class="msg err">${esc(t.error || 'Lỗi')}</span>`
      : t?.status === 'lost' ? '<span class="msg err">Mất theo dõi — hãy tạo lại</span>'
        : `<span>${running ? 'Đang tạo clip…' : 'Xem trước clip'}</span>`}</div>`);
  const shown = t?.status === 'done' ? t : running || t;
  patch(slot('i-info'), shown ? `<div class="row" style="margin-top:8px">
    <span class="meta-line grow${ACTIVE.has(shown.status) ? ' live' : ''}">${esc(infoLine(shown))}</span>
    ${t?.status === 'done' ? `<button type="button" class="btn btn-sm" data-act="play-scene" data-id="${esc(s.id)}">${icon('play')} Mở trình xem</button>` : ''}
  </div>` : '');

  const tpl = s.tpl || {};
  const beats = tpl.beats || [];
  patch(slot('i-prompt'), `${i > 0 ? `<label class="check" style="margin-bottom:6px"><input type="checkbox" data-field="extend"${s.extend ? ' checked' : ''} /> Nối tiếp cảnh trước (Extend) <small class="hint">— khung cuối cảnh #${String(i).padStart(2, '0')} thành khung đầu cảnh này</small></label>` : ''}<label class="check" style="margin-bottom:8px"><input type="checkbox" data-tpl="enabled"${tpl.enabled ? ' checked' : ''} /> Dùng mẫu prompt chuẩn <small class="hint">— vai trò tham chiếu · luật · khung hình · diễn biến</small></label>
    <label class="field"><span>${tpl.enabled ? 'Hành động chính' : 'Prompt'} <small>— gõ @ để chọn từ kho; không mô tả trang phục (lấy từ ảnh tham chiếu)</small></span>
    <textarea class="input" rows="${tpl.enabled ? 3 : 5}" data-field="prompt" data-mention spellcheck="false" placeholder="Mô tả cảnh… gõ @ để chọn nhân vật / bối cảnh">${esc(s.prompt)}</textarea></label>
    ${tpl.enabled ? `<div style="display:flex;flex-direction:column;gap:10px;margin-top:10px">
      <label class="field"><span>Luật chung <small>— để trống = theo dự án; {aspect} {duration} tự thay</small></span>
        <textarea class="input" rows="2" data-tpl="rules" placeholder="${esc(p.tplRules || DEFAULT_RULES)}">${esc(tpl.rules || '')}</textarea></label>
      <label class="field"><span>Khung hình</span><textarea class="input" rows="2" data-tpl="framing" data-mention placeholder="vd. First-person POV at eye level, handheld">${esc(tpl.framing || '')}</textarea></label>
      <div class="field"><span>Diễn biến theo mốc giây <small>— tổng ${esc(s.durationSec)}s</small></span>
        ${beats.map((b, bi) => `<div class="row" data-bi="${bi}" style="flex-wrap:nowrap;align-items:flex-start">
          <input class="input mono" type="number" min="0" max="${esc(s.durationSec)}" step="0.5" data-beat="from" value="${esc(b.from)}" aria-label="Từ giây" style="width:64px;min-height:38px" />
          <input class="input mono" type="number" min="0" max="${esc(s.durationSec)}" step="0.5" data-beat="to" value="${esc(b.to)}" aria-label="Tới giây" style="width:64px;min-height:38px" />
          <textarea class="input" rows="2" data-beat="text" data-mention aria-label="Diễn biến" style="flex:1">${esc(b.text || '')}</textarea>
          <button type="button" class="icon-btn" data-act="beat-remove" aria-label="Bỏ mốc">${icon('x')}</button></div>`).join('')}
        <button type="button" class="btn btn-sm btn-dash" data-act="beat-add">${icon('plus')} Thêm mốc</button>
      </div></div>` : ''}`);

  const msgs = [
    ...r.errors.map((e) => `<div class="msg err">${esc(e.message)}${e.code === 'NOT_TICKED' ? `<button type="button" data-act="tick" data-item="${esc(e.itemId)}">Tick luôn</button>` : ''}</div>`),
    ...(ui.runErrors[s.id] || []).map((e) => `<div class="msg err">${esc(e.message)}</div>`),
    ...r.warnings.map((w) => `<div class="msg warn">${esc(w.message)}</div>`),
  ].join('');
  // Thứ tự ô = số <Picture N> / <Audio N>; đổi chỗ (nút ‹ › hoặc kéo-thả) trong cùng loại.
  const refList = [...r.images.map((y) => ({ ...y, kind: 'image' })), ...r.audios.map((y) => ({ ...y, kind: 'audio' }))];
  const chips = r.table.map((x, i) => {
    const item = refList[i];
    const auto = r.autoItemIds.includes(item?.itemId);
    const kind = groupOf(p, p.items.find((it) => it.id === item?.itemId))?.kind;
    const prev = refList[i - 1]?.kind === item.kind;
    const next = refList[i + 1]?.kind === item.kind;
    return `<span class="ref${auto ? ' auto' : ''}" draggable="true" data-ri="${i}" data-rkind="${item.kind}" data-act="refs-open" role="button" tabindex="0" title="${esc(x.file || '')} — bấm để đổi ảnh / biến thể, kéo để đổi vị trí">${prev ? `<button type="button" class="mv" data-act="ref-move" data-i="${i}" data-d="-1" aria-label="Đưa @${esc(x.name)} lên trước">‹</button>` : ''}${thumb(x.file, kind)}<span class="tag">${x.tag.replace(/<(Picture|Audio) (\d+)>/, (m, k, n) => (k === 'Picture' ? 'P' : 'A') + n)}</span>${esc(x.name)}${auto ? icon('lock') : ''}${next ? `<button type="button" class="mv" data-act="ref-move" data-i="${i}" data-d="1" aria-label="Đưa @${esc(x.name)} ra sau">›</button>` : ''}</span>`;
  }).join('');
  refOrderIds = refList.map((y) => y.itemId);
  refOrderKinds = refList.map((y) => y.kind);
  patch(slot('i-msgs'), `<div style="display:flex;flex-direction:column;gap:10px;margin-top:10px">
    ${msgs ? `<div class="msgs">${msgs}</div>` : ''}
    <div class="chips-refs">${chips || '<span class="hint">Chưa có tham chiếu.</span>'}<button type="button" class="btn btn-sm btn-ghost" data-act="refs-open">${icon('image')} Chọn tham chiếu</button></div>
  </div>`);

  const loraNames = ui.lists?.loras || [];
  const loras = s.loras.map((l, li) => {
    const missing = ui.lists && !loraNames.includes(l.name);
    const opts = (missing ? [l.name] : []).concat(loraNames).map((n) => `<option value="${esc(n)}"${n === l.name ? ' selected' : ''}>${esc(n)}${missing && n === l.name ? ' (không có trên server)' : ''}</option>`).join('');
    return `<div class="lora${missing ? ' missing' : ''}" data-li="${li}">
      <input type="checkbox" data-lora="enabled"${l.enabled !== false ? ' checked' : ''} aria-label="Bật LoRA" style="width:18px;height:18px;accent-color:var(--accent)" />
      <select class="input" data-lora="name" aria-label="Chọn LoRA" style="min-height:38px">${opts || `<option>${esc(l.name)}</option>`}</select>
      <input class="input mono" type="number" min="-100" max="100" step="0.01" data-lora="strength" value="${esc(l.strength)}" aria-label="Strength" style="min-height:38px" />
      <button type="button" class="icon-btn" data-act="lora-remove" aria-label="Bỏ LoRA">${icon('x')}</button>
    </div>`;
  }).join('');
  patch(slot('i-params'), `<div style="display:flex;flex-direction:column;gap:12px;margin-top:12px">
    <div class="grid2">
      <label class="field"><span>Engine</span><select class="input" data-field="engine" title="${engine === 'plenx' ? 'PlenX' : 'ComfyUI · MiniMax H3'}"><option value="comfy"${engine === 'comfy' ? ' selected' : ''}>ComfyUI · H3</option><option value="plenx"${engine === 'plenx' ? ' selected' : ''}>PlenX</option></select></label>
      <label class="field"><span>Thời lượng (giây)</span><input class="input" type="number" min="${DURATION_MIN}" max="${DURATION_MAX}" data-field="durationSec" value="${esc(s.durationSec)}" /></label>
      <label class="field"><span>Tỉ lệ khung</span><select class="input" data-field="aspect">${ASPECTS.map((a) => `<option value="${esc(a)}"${a === s.aspect ? ' selected' : ''}>${esc(a.split(' ')[0])}</option>`).join('')}</select></label>
      <label class="field"><span>Seed</span><select class="input" data-field="seedMode"><option value="random"${s.seedMode !== 'fixed' ? ' selected' : ''}>Ngẫu nhiên</option><option value="fixed"${s.seedMode === 'fixed' ? ' selected' : ''}>Cố định</option></select></label>
    </div>
    ${engine === 'comfy'
    ? `<label class="field"><span>Độ phân giải <small>— megapixel cho ResolutionSelector</small></span><select class="input" data-field="megapixels">${mpOptions(s.aspect, s.megapixels ?? p.defaults.megapixels ?? 0.8)}</select></label>
    <label class="field"><span>Cỡ ảnh tham chiếu <small>— ref_image_size của H3</small></span><select class="input" data-field="refImageSize"><option value=""${!s.refImageSize ? ' selected' : ''}>Theo dự án (${esc(p.defaults.refImageSize || 'max')})</option><option value="max"${s.refImageSize === 'max' ? ' selected' : ''}>max — cạnh ngắn 2048px, giữ mặt tốt nhất, chậm</option><option value="match"${s.refImageSize === 'match' ? ' selected' : ''}>match — theo cỡ video, nhanh hơn</option></select></label>`
    : `<label class="field"><span>Độ phân giải PlenX</span><select class="input" data-field="plenxResolution"><option value=""${!s.plenxResolution ? ' selected' : ''}>Theo cài đặt (${esc(st.settings?.providers?.plenx?.resolution || '720p')})</option>${['720p', '1080p'].map((r) => `<option${s.plenxResolution === r ? ' selected' : ''}>${r}</option>`).join('')}</select></label>`}
    ${s.seedMode === 'fixed' ? `<label class="field"><span>Giá trị seed</span><input class="input mono" type="number" min="0" data-field="seed" value="${esc(s.seed ?? '')}" /></label>` : ''}
    ${engine === 'comfy' ? `<label class="check"><input type="checkbox" data-field="lightning"${s.lightning ? ' checked' : ''} /> Lightning (4 bước, nhanh — để chạy thử)</label>
    <div class="field"><span>LoRA</span>${loras}<button type="button" class="btn btn-sm btn-dash" data-act="lora-add"${ui.lists && !loraNames.length ? ' disabled' : ''}>${icon('plus')} Thêm LoRA</button></div>`
    : '<p class="hint">PlenX: LoRA và Lightning không áp dụng. Model, độ phân giải, âm thanh chỉnh ở Kết nối API.</p>'}
  </div>`);

  const takes = s.takes.map((x, ti) => {
    const cls = x.id === s.selectedTakeId && x.status === 'done' ? ' sel' : ACTIVE.has(x.status) ? ' run' : x.status === 'error' || x.status === 'lost' ? ' err' : '';
    const label = ACTIVE.has(x.status) ? `${Number(x.progress) || 0}%` : x.status === 'done' ? `#${ti + 1}${x.id === s.selectedTakeId ? ' ✓' : ''}` : `#${ti + 1} !`;
    return `<span class="take${cls}" title="${esc(`${x.provider === 'plenx' ? 'PlenX' : 'ComfyUI'} · ${infoLine(x)}${x.provider === 'plenx' ? '' : ` · seed ${x.seed}`}${x.error ? ' · ' + x.error : ''}`)}">
      <button type="button" data-act="take-select" data-take="${esc(x.id)}" style="all:unset;cursor:pointer;width:100%;height:100%;display:grid;place-items:center" aria-label="Bản ${ti + 1}">${label}</button>
      <button type="button" class="x" data-act="take-remove" data-take="${esc(x.id)}" aria-label="Xoá bản ${ti + 1}">×</button></span>`;
  }).join('');
  patch(slot('i-run'), `<div style="display:flex;flex-direction:column;gap:12px;margin-top:12px">
    ${takes ? `<div class="field"><span>Các bản đã tạo <small>— viền xanh = dùng cho phim</small></span><div class="takes">${takes}</div></div>` : ''}
    <div class="row">
      ${running
        ? `<button type="button" class="btn btn-danger grow" data-act="cancel">${icon('stop')} Huỷ</button>`
        : `<button type="button" class="btn btn-cta grow" data-act="run"${r.errors.length || ui.sending ? ' disabled' : ''}>${icon('play')} ${ui.sending ? 'Đang gửi…' : s.takes.length ? 'Tạo lại' : 'Tạo'}</button>`}
      <button type="button" class="btn" data-act="polish"${s.prompt.trim() ? '' : ' disabled'}>${icon('sparkles')} Chuốt prompt</button>
    </div>
    <button type="button" class="btn btn-sm btn-ghost" data-act="preview">${icon('eye')} Xem prompt gửi đi</button>
  </div>`);
}

// ---------- Hành động ----------
const cur = () => project()?.scenes.find((s) => s.id === ui.selectedScene);

async function runScenes(sceneIds) {
  if (ui.sending) return;
  for (const id of sceneIds) delete ui.runErrors[id];
  ui.sending = true;
  render();
  toast(`Đang gửi ${sceneIds.length} cảnh…`);
  try {
    const r = await send('run', { sceneIds });
    for (const sk of r.skipped) ui.runErrors[sk.sceneId] = sk.errors;
    const parts = [];
    if (r.queued.length) parts.push(`Đã gửi ${r.queued.length} cảnh`);
    if (r.skipped.length) parts.push(`Bỏ qua ${r.skipped.length} cảnh có lỗi: ${r.skipped.map((x) => '#' + x.index).join(', ')}`);
    toast(parts.join('\n'), !r.queued.length);
  } catch (e) {
    toast(e.message, true);
  }
  ui.sending = false;
  render();
}

let refOrderIds = [];
let refOrderKinds = [];
/** Đổi chỗ tham chiếu thứ `from` sang vị trí `to` (chỉ trong cùng loại) rồi lưu thứ tự mới cho cảnh. */
function moveSceneRef(from, to) {
  const s = cur();
  if (!s || refOrderKinds[from] !== refOrderKinds[to]) return undefined;
  return op({ type: 'scene.setRefOrder', id: s.id, itemIds: moveRef(refOrderIds, from, to) });
}

// Kéo-thả ô tham chiếu của cảnh.
let dragSceneRef = null;
document.addEventListener('dragstart', (ev) => {
  const el = ev.target.closest?.('.ref[data-ri]');
  if (!el) return;
  dragSceneRef = Number(el.dataset.ri);
  ev.dataTransfer.effectAllowed = 'move';
  ev.dataTransfer.setData('text/plain', String(dragSceneRef));
  el.classList.add('dragging');
});
document.addEventListener('dragover', (ev) => {
  const el = dragSceneRef !== null && ev.target.closest?.('.ref[data-ri]');
  if (!el || el.dataset.rkind !== refOrderKinds[dragSceneRef]) return;
  ev.preventDefault();
  document.querySelectorAll('.ref.drop').forEach((x) => x !== el && x.classList.remove('drop'));
  el.classList.add('drop');
});
document.addEventListener('drop', (ev) => {
  const el = dragSceneRef !== null && ev.target.closest?.('.ref[data-ri]');
  if (!el) return;
  ev.preventDefault();
  const from = dragSceneRef;
  dragSceneRef = null;
  moveSceneRef(from, Number(el.dataset.ri))?.catch?.((e) => toast(e.message, true));
});
document.addEventListener('dragend', () => {
  dragSceneRef = null;
  document.querySelectorAll('.ref.dragging, .ref.drop').forEach((x) => x.classList.remove('dragging', 'drop'));
});

registerActions({
  'ref-move': (el) => moveSceneRef(Number(el.dataset.i), Number(el.dataset.i) + Number(el.dataset.d)),
  'select-scene': (el) => { ui.selectedScene = el.dataset.id; render(); },
  'scene-add': async () => {
    await op({ type: 'scene.add' });
    const p = project();
    ui.selectedScene = p.scenes[p.scenes.length - 1].id;
    render();
  },
  'scene-dup': () => op({ type: 'scene.duplicate', id: ui.selectedScene }),
  'scene-remove': () => {
    const s = cur();
    if (s && (!s.takes.length || confirm('Xoá cảnh này cùng lịch sử clip? File đã lưu không bị xoá.'))) op({ type: 'scene.remove', id: s.id });
  },
  'shot-size': (el) => { ui.shotSize = el.dataset.v; try { localStorage.setItem('sb-shot-size', ui.shotSize); } catch { /* bỏ qua */ } render(); },
  'toggle-settings': () => { ui.boardSettings = !ui.boardSettings; render(); },
  'goto-item': (el) => { ui.selectedItem = el.dataset.id; location.hash = 'assets'; },
  tick: (el) => op({ type: 'scene.toggleRef', id: ui.selectedScene, itemId: el.dataset.item }),
  'refs-open': () => openRefs(ui.selectedScene),
  preview: () => openPreview(cur()),
  'lora-add': () => {
    const s = cur();
    const name = ui.lists?.loras?.[0];
    if (!name) return toast('Chưa lấy được danh sách LoRA — kết nối ComfyUI', true);
    op({ type: 'scene.update', id: s.id, patch: { loras: [...s.loras, { name, strength: 1, enabled: true }] } });
  },
  'lora-remove': (el) => {
    const s = cur();
    const li = Number(el.closest('[data-li]').dataset.li);
    op({ type: 'scene.update', id: s.id, patch: { loras: s.loras.filter((_, i) => i !== li) } });
  },
  run: () => runScenes([ui.selectedScene]),
  cancel: () => send('cancel', { sceneId: ui.selectedScene }).catch((e) => toast(e.message, true)),
  'cancel-all': async () => {
    if (!confirm('Huỷ mọi cảnh đang chờ / đang chạy của dự án này?')) return;
    toast(`Đã huỷ ${await send('cancel:all')} cảnh`);
  },
  'run-missing': () => {
    const ids = project().scenes.filter((s) => !s.takes.some((t) => t.status === 'done' || ACTIVE.has(t.status))).map((s) => s.id);
    if (!ids.length) return toast('Cảnh nào cũng đã có clip');
    runScenes(ids);
  },
  'take-select': (el) => op({ type: 'take.select', sceneId: ui.selectedScene, takeId: el.dataset.take }),
  'take-remove': (el) => op({ type: 'take.remove', sceneId: ui.selectedScene, takeId: el.dataset.take }),
  polish: async (el) => {
    el.disabled = true;
    toast('AI đang chuốt prompt…');
    try {
      await send('ai:polish', { sceneId: ui.selectedScene });
      toast('Đã chuốt prompt — xem lại trước khi chạy');
    } catch (e) {
      toast(e.message, true);
    }
    el.disabled = false;
  },
  'workflow-import': () => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = '.json,application/json';
    inp.onchange = async () => {
      try {
        let json = JSON.parse(await inp.files[0].text());
        const isApi = !Array.isArray(json.nodes) && Object.values(json || {}).some((n) => n?.class_type);
        if (!Array.isArray(json.nodes) && !isApi) throw new Error('Cần file workflow ComfyUI (dạng UI có "nodes" hoặc dạng API)');
        // Workflow lưu từ ComfyUI / notebook chỉ có giá trị theo vị trí: hỏi server tên từng input rồi ghép.
        const types = isApi ? [] : typesNeedingNames(json);
        if (types.length) {
          const c = comfy();
          if (!c) throw new Error('Workflow chưa có tên tham số — cần kết nối ComfyUI để đọc');
          json = withWidgetNames(json, await c.nodeInfo(types));
        }
        findRoles(toApi(json));
        await op({ type: 'project.update', patch: { template: json } });
        toast('Đã dùng workflow mới cho dự án');
      } catch (e) {
        toast(`Workflow không dùng được: ${e.message}`, true);
      }
    };
    inp.click();
  },
  'workflow-reset': () => op({ type: 'project.update', patch: { template: null } }),
  'ai-split-open': () => {
    const wr = st.settings?.providers?.wirouter || {};
    const models = [...new Set([wr.chatModel || 'gemini-3-flash', ...(ui.providers.wirouter?.models || []).filter((m) => !/image/i.test(m))])];
    $('#split-form').innerHTML = `<div class="dlg-body">
      <header class="dlg-head"><h2>${icon('sparkles')} AI tách cảnh</h2><button class="icon-btn" value="cancel" formnovalidate aria-label="Đóng">${icon('x')}</button></header>
      <p class="hint">Cảnh mới được thêm vào cuối storyboard; nhân vật / bối cảnh trùng tên với kho được dùng lại.${wr.key ? '' : ' <b style="color:var(--accent-fg)">Cần API key WiRouter (Kết nối API).</b>'}</p>
      <label class="field"><span>Kịch bản</span><textarea class="input" name="script" rows="9" required placeholder="Dán kịch bản…"></textarea></label>
      <div class="grid2">
        <label class="field"><span>Model viết</span><select class="input" name="model">${models.map((m) => `<option>${esc(m)}</option>`).join('')}</select></label>
        <label class="field"><span>Số cảnh mong muốn</span><input class="input" type="number" name="sceneCount" min="1" max="60" value="8" /></label>
      </div>
      <label class="check"><input type="checkbox" name="makeImages" checked /> Tạo ảnh cho nhân vật / bối cảnh mới bằng AI</label>
      <footer class="dlg-foot"><button class="btn btn-ghost" value="cancel" formnovalidate>Huỷ</button><button class="btn btn-cta" value="ok">Tách cảnh</button></footer>
    </div>`;
    $('#dlg-split').returnValue = '';
    $('#dlg-split').showModal();
  },
  'film-open': () => openFilm(),
  'beat-add': () => {
    const s = cur();
    const beats = s.tpl?.beats || [];
    const from = beats.length ? Number(beats[beats.length - 1].to) || 0 : 0;
    const to = Math.min(Number(s.durationSec) || from + 3, from + 3);
    op({ type: 'scene.update', id: s.id, patch: { tpl: { ...(s.tpl || {}), enabled: true, beats: [...beats, { from, to, text: '' }] } } });
  },
  'beat-remove': (el) => {
    const s = cur();
    const bi = Number(el.closest('[data-bi]').dataset.bi);
    op({ type: 'scene.update', id: s.id, patch: { tpl: { ...(s.tpl || {}), beats: (s.tpl?.beats || []).filter((_, i) => i !== bi) } } });
  },
  'play-scene': (el) => { ui.selectedScene = el.dataset.id; openViewer(el.dataset.id); },
  'viewer-take': (el) => { viewer.takeId = el.dataset.take; drawViewer(); },
  'viewer-use': () => op({ type: 'take.select', sceneId: viewer.sceneId, takeId: viewer.takeId }).then(drawViewer),
  'viewer-nav': (el) => {
    const p = project();
    const doneScenes = p.scenes.filter((x) => x.takes.some((y) => y.status === 'done' && y.file));
    const next = doneScenes[doneScenes.findIndex((x) => x.id === viewer.sceneId) + Number(el.dataset.d)];
    if (!next) return;
    viewer.sceneId = next.id;
    viewer.takeId = null;
    ui.selectedScene = next.id;
    drawViewer();
  },
});

$('#dlg-split').addEventListener('close', async () => {
  if ($('#dlg-split').returnValue !== 'ok') return;
  const fd = new FormData($('#split-form'));
  toast('AI đang đọc kịch bản và tách cảnh…');
  try {
    const r = await send('ai:split', { script: fd.get('script'), sceneCount: Number(fd.get('sceneCount')) || 8, model: fd.get('model'), makeImages: fd.get('makeImages') === 'on' });
    toast(`AI đã thêm ${r.scenes} cảnh và ${r.items} mục kho`);
  } catch (e) {
    toast(e.message, true);
  }
});

// Ô nhập của cảnh / dự án / LoRA
registerFields((el) => {
  const p = project();
  if (!p) return undefined;
  if (el.dataset.proj) return op({ type: 'project.update', patch: { [el.dataset.proj]: el.value } });
  if (el.dataset.def) {
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (el.dataset.def === 'durationSec') v = Math.min(DURATION_MAX, Math.max(DURATION_MIN, Number(v) || 8));
    if (el.dataset.def === 'megapixels') v = Number(v) || 0.8;
    return op({ type: 'project.update', patch: { defaults: { ...p.defaults, [el.dataset.def]: v } } });
  }
  const s = cur();
  if (!s) return undefined;
  if (el.dataset.field) {
    let v = el.type === 'checkbox' ? el.checked : el.value;
    if (el.dataset.field === 'durationSec') v = Math.min(DURATION_MAX, Math.max(DURATION_MIN, Number(v) || s.durationSec));
    if (el.dataset.field === 'seed') v = v === '' ? null : Math.max(0, Math.floor(Number(v)));
    if (el.dataset.field === 'megapixels') v = Number(v) || 0.8;
    if (el.dataset.field === 'plenxResolution' || el.dataset.field === 'refImageSize') v = v || null;
    const patchObj = { [el.dataset.field]: v };
    if (el.dataset.field === 'seedMode' && v === 'fixed' && s.seed == null) patchObj.seed = Math.floor(Math.random() * 1e15);
    return op({ type: 'scene.update', id: s.id, patch: patchObj });
  }
  if (el.dataset.tpl) {
    const v = el.type === 'checkbox' ? el.checked : el.value;
    return op({ type: 'scene.update', id: s.id, patch: { tpl: { ...(s.tpl || {}), [el.dataset.tpl]: v } } });
  }
  if (el.dataset.beat) {
    const bi = Number(el.closest('[data-bi]').dataset.bi);
    const beats = (s.tpl?.beats || []).map((b, i) => (i !== bi ? b : { ...b, [el.dataset.beat]: el.dataset.beat === 'text' ? el.value : Math.max(0, Number(el.value) || 0) }));
    return op({ type: 'scene.update', id: s.id, patch: { tpl: { ...(s.tpl || {}), beats } } });
  }
  if (el.dataset.lora) {
    const li = Number(el.closest('[data-li]').dataset.li);
    const loras = s.loras.map((l, i) => {
      if (i !== li) return l;
      if (el.dataset.lora === 'enabled') return { ...l, enabled: el.checked };
      if (el.dataset.lora === 'strength') return { ...l, strength: Math.min(100, Math.max(-100, Number(el.value) || 0)) };
      return { ...l, name: el.value };
    });
    return op({ type: 'scene.update', id: s.id, patch: { loras } });
  }
  return undefined;
});

// Thẻ cảnh (role=button) bấm được bằng Enter / Space
document.addEventListener('keydown', (ev) => {
  const el = ev.target;
  if (el.matches?.('article.shot') && (ev.key === 'Enter' || ev.key === ' ')) {
    ev.preventDefault();
    el.click();
  }
});

// ---------- Trình xem video từng cảnh ----------
const viewer = { sceneId: null, takeId: null };

function drawViewer() {
  const p = project();
  const i = p?.scenes.findIndex((x) => x.id === viewer.sceneId) ?? -1;
  const s = p?.scenes[i];
  if (!s) return $('#dlg-viewer').open && $('#dlg-viewer').close();
  const done = s.takes.filter((t) => t.status === 'done' && t.file);
  const t = done.find((x) => x.id === viewer.takeId) || done.find((x) => x.id === s.selectedTakeId) || done[done.length - 1];
  viewer.takeId = t?.id ?? null;
  const info = t ? takeInfo(t) : {};
  const doneScenes = p.scenes.filter((x) => x.takes.some((y) => y.status === 'done' && y.file));
  const pos = doneScenes.findIndex((x) => x.id === s.id);
  const row = (k, v) => (v ? `<dt>${k}</dt><dd>${esc(v)}</dd>` : '');
  const url = t ? clipUrl(t) : '';
  const video = $('#viewer-video');
  if (video.dataset.src !== url) {
    video.dataset.src = url;
    video.src = url;
    if (t) { video.dataset.scene = s.id; video.dataset.take = t.id; }
    if (url) video.play().catch(() => {});
  }
  $('#viewer-title').textContent = `#${String(i + 1).padStart(2, '0')} · ${s.title || 'Cảnh chưa đặt tên'}`;
  $('#viewer-side').innerHTML = `
    <div class="takes" role="group" aria-label="Các bản đã tạo">${done.map((x) => `<button type="button" class="chip mono" data-act="viewer-take" data-take="${esc(x.id)}" aria-pressed="${x.id === viewer.takeId}">#${s.takes.indexOf(x) + 1}${x.id === s.selectedTakeId ? ' ✓' : ''}</button>`).join('')}</div>
    <dl class="kv">
      ${row('Độ phân giải', info.resolution)}
      ${row('Độ dài clip', info.duration)}
      ${row('Xong lúc', info.finishedAt ? new Date(info.finishedAt).toLocaleString('vi-VN') : '')}
      ${row('Tổng thời gian', info.elapsed)}
      ${row('Thời gian render', info.render)}
      ${row('Engine', t ? (t.provider === 'plenx' ? 'PlenX' : 'ComfyUI · MiniMax H3') : '')}
      ${row('Seed', t && t.provider !== 'plenx' ? String(t.seed) : '')}
    </dl>
    <p class="hint" style="white-space:pre-wrap;max-height:120px;overflow:auto">${esc(t?.job?.prompt || s.prompt)}</p>
    <div class="row">
      ${t && t.id !== s.selectedTakeId ? '<button type="button" class="btn btn-sm btn-cta" data-act="viewer-use">Dùng bản này cho phim</button>' : t ? '<span class="badge b-done">Đang dùng cho phim</span>' : ''}
      ${url ? `<a class="btn btn-sm btn-ghost" href="${esc(url)}" target="_blank" rel="noopener" download>${icon('download')} Tải về</a>` : ''}
    </div>
    <div class="row" style="margin-top:auto">
      <button type="button" class="btn btn-sm grow" data-act="viewer-nav" data-d="-1"${pos > 0 ? '' : ' disabled'}>← Cảnh trước</button>
      <button type="button" class="btn btn-sm grow" data-act="viewer-nav" data-d="1"${pos >= 0 && pos < doneScenes.length - 1 ? '' : ' disabled'}>Cảnh sau →</button>
    </div>`;
  hydrateIcons($('#viewer-side'));
}

export function openViewer(sceneId) {
  viewer.sceneId = sceneId;
  viewer.takeId = null;
  $('#viewer-video').dataset.src = '';
  drawViewer();
  $('#dlg-viewer').showModal();
}
$('#dlg-viewer').addEventListener('close', () => { const v = $('#viewer-video'); v.pause(); v.removeAttribute('src'); v.dataset.src = ''; v.load(); });

// Clip chưa có kích thước (vd PlenX): đọc từ video khi tải xong rồi lưu vào bản đó.
document.addEventListener('loadedmetadata', (ev) => {
  const v = ev.target;
  if (!(v instanceof HTMLVideoElement) || !v.dataset.take || !v.videoWidth) return;
  const s = project()?.scenes.find((x) => x.id === v.dataset.scene);
  const t = s?.takes.find((x) => x.id === v.dataset.take);
  if (!t?.file || (t.file.width && t.file.duration)) return;
  op({ type: 'take.update', sceneId: s.id, takeId: t.id, patch: { file: { ...t.file, width: v.videoWidth, height: v.videoHeight, duration: Number.isFinite(v.duration) ? v.duration : t.file.duration } } });
}, true);

// ---------- Ghép phim ----------
function openFilm() {
  const p = project();
  if (!p) return;
  const rows = p.scenes.map((s, i) => {
    const t = selectedDone(s);
    return `<label class="ref-opt"><input type="checkbox" data-film-scene="${esc(s.id)}"${t ? ' checked' : ' disabled'} />
      <span class="meta"><b>#${String(i + 1).padStart(2, '0')} ${esc(s.title || s.prompt.slice(0, 50))}</b>
      <small>${t ? `${esc(t.file.filename || '')} · ${t.provider === 'plenx' ? 'PlenX' : 'ComfyUI'} · ${esc(t.job?.durationSec ?? '?')}s` : 'Chưa có clip xong'}</small></span></label>`;
  }).join('');
  $('#film-body').innerHTML = `<div class="refs-body">${rows || '<p class="hint">Chưa có cảnh nào.</p>'}</div>
    <p class="hint">Ghép clip đang chọn của từng cảnh theo thứ tự storyboard bằng ComfyUI. Clip PlenX được tải về ComfyUI trước. File lưu ở output/storyboard/${esc(slugify(p.name))}/.</p>`;
  $('#film-ok').disabled = !p.scenes.some(selectedDone);
  $('#dlg-film').returnValue = '';
  $('#dlg-film').showModal();
}
$('#dlg-film').addEventListener('close', async () => {
  if ($('#dlg-film').returnValue !== 'ok') return;
  const sceneIds = [...document.querySelectorAll('[data-film-scene]:checked')].map((x) => x.dataset.filmScene);
  try {
    let r = await send('film:make', { sceneIds });
    if (r.needConfirm) {
      if (!confirm(r.warnings.map((w) => w.message).join('\n') + '\n\nVẫn ghép?')) return;
      r = await send('film:make', { sceneIds, force: true });
    }
    if (r.errors?.length) return toast(r.errors.map((e) => e.message).join('\n'), true);
    toast(`Đang ghép ${sceneIds.length} cảnh — xem ở cuối lưới cảnh`);
  } catch (e) {
    toast(e.message, true);
  }
});


