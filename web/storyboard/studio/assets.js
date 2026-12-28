// Màn hình Kho Assets: nhóm, lọc, thẻ asset, chi tiết + biến thể + tạo ảnh bằng AI.
import { isRemote, fileLabel } from '../lib/media.js';
import { nameKey } from '../lib/mentions.js';
import { NAME_RE } from '../lib/model.js';
import { DEFAULT_SHEET_MODELS } from '../lib/charsheet.js';
import { resolveScene } from '../lib/tags.js';
import { defaultRole } from '../lib/template.js';
import {
  esc, groupOf, icon, loadState, mediaUrl, op, openPicker, patch, pickLocal, project, registerActions, registerFields,
  render, send, slots, st, thumb, toast, ui,
} from './core.js';

const LAYOUT = {
  character: { min: '160px', ratio: '3 / 4', hint: 'chân dung · 3:4' },
  background: { min: '240px', ratio: '16 / 9', hint: 'bối cảnh · 16:9' },
  asset: { min: '150px', ratio: '1 / 1', hint: 'đạo cụ, sản phẩm, logo · 1:1' },
  voice: { min: '220px', ratio: '16 / 7', hint: 'giọng tham chiếu · tối đa 3 mỗi cảnh' },
};
const layoutOf = (g) => LAYOUT[g.name.toLowerCase()] || (g.kind === 'audio' ? LAYOUT.voice : LAYOUT.asset);
const sourceOf = (file) => (isRemote(file) || /^sb_/.test(file) ? 'ai' : 'comfy');
const WAVE = [14, 26, 18, 34, 22, 30, 12, 28, 36, 20, 26, 16, 30, 22, 14, 24];

/** Cảnh nào dùng mục này (tick, hoặc nhắc trong prompt chung). */
function usedIn(p, itemId) {
  return p.scenes.map((s, i) => ({ s, i })).filter(({ s }) => {
    if (s.refs.some((r) => r.itemId === itemId)) return true;
    return resolveScene(p, s).autoItemIds.includes(itemId);
  });
}

export function renderAssets(view) {
  const p = project();
  if (!p) {
    view.__key = 'assets-empty';
    patch(view, `<div class="empty-state"><h2>Chưa chọn dự án</h2><p>Kho Assets thuộc về từng dự án.</p><a class="btn btn-cta" href="#projects">Đến Dự án</a></div>`);
    return;
  }
  if (view.__key !== 'assets') {
    view.__key = 'assets';
    view.innerHTML = `<div data-slot="a-head"></div><div data-slot="a-filters"></div>
      <div class="assets"><main class="assets-main" data-slot="a-main"></main><aside class="detail" aria-label="Chi tiết asset" data-slot="a-detail"></aside></div>`;
  }
  const s = slots(view, 'assets', ['a-head', 'a-filters', 'a-main', 'a-detail']);
  if (!p.items.some((i) => i.id === ui.selectedItem)) ui.selectedItem = p.items[0]?.id ?? null;
  const f = ui.filter;

  patch(s['a-head'], `<div class="page-head" style="padding:20px 28px 0;margin:0">
    <div class="grow" style="flex-basis:360px">
      <h1 style="font-size:26px">Kho Assets</h1>
      <p>Nhân vật, bối cảnh, đạo cụ, giọng nói của <b>${esc(p.name)}</b> — gọi bằng <span class="tag">@tên</span> trong mọi cảnh.</p>
    </div>
    <button type="button" class="btn" data-act="group-add">${icon('plus')} Nhóm</button>
  </div>`);

  const counts = Object.fromEntries(p.groups.map((g) => [g.id, p.items.filter((i) => i.groupId === g.id).length]));
  patch(s['a-filters'], `<div class="row" style="padding:16px 28px;border-bottom:1px solid #1B2030">
    <div class="row" role="tablist" aria-label="Nhóm asset">
      <button type="button" role="tab" class="chip" data-act="filter-group" data-v="all" aria-selected="${f.group === 'all'}">Tất cả <span class="mono">${p.items.length}</span></button>
      ${p.groups.map((g) => `<button type="button" role="tab" class="chip" data-act="filter-group" data-v="${esc(g.id)}" aria-selected="${f.group === g.id}">${esc(g.name)} <span class="mono">${counts[g.id]}</span></button>`).join('')}
    </div>
    <span class="grow"></span>
    <label class="search">${icon('search')}<span class="sr-only">Tìm asset</span><input type="search" data-filter="assetQuery" value="${esc(f.assetQuery)}" placeholder="Tìm @tên, ghi chú…" /></label>
    <label class="row" style="gap:6px;font-size:13px;color:var(--muted)">Nguồn
      <select class="input" data-filter="source" style="width:auto">
        <option value="all"${f.source === 'all' ? ' selected' : ''}>Tất cả</option>
        <option value="comfy"${f.source === 'comfy' ? ' selected' : ''}>ComfyUI / tải lên</option>
        <option value="ai"${f.source === 'ai' ? ' selected' : ''}>AI tạo</option>
      </select></label>
  </div>`);

  const q = nameKey(f.assetQuery.trim());
  const sections = p.groups.filter((g) => f.group === 'all' || f.group === g.id).map((g) => {
    const L = layoutOf(g);
    const items = p.items.filter((i) => i.groupId === g.id)
      .filter((i) => !q || nameKey(i.name).includes(q) || nameKey(i.note).includes(q))
      .filter((i) => f.source === 'all' || i.files.some((x) => sourceOf(x) === f.source));
    const cards = items.map((it) => {
      const used = usedIn(p, it.id).length;
      const src = it.files[0] ? (sourceOf(it.files[0]) === 'ai' ? 'AI tạo' : 'ComfyUI') : 'chưa có file';
      const media = g.kind === 'audio'
        ? `<span class="wave" aria-hidden="true">${WAVE.map((h) => `<i style="height:${h}px"></i>`).join('')}</span>`
        : it.files[0] ? thumb(it.files[0]) : `<span>${it.aiStatus === 'generating' ? 'AI đang tạo ảnh…' : 'Chưa có ảnh'}</span>`;
      return `<button type="button" class="acard${it.id === ui.selectedItem ? ' sel' : ''}" data-act="select-item" data-id="${esc(it.id)}" style="--ratio:${L.ratio}">
        <span class="thumb">${media}<span class="ov tl">${it.aiStatus === 'generating' ? 'AI đang tạo…' : it.aiStatus === 'error' ? 'AI lỗi' : src}</span><span class="ov br">${it.files.length} ${g.kind === 'audio' ? 'file' : 'ảnh'}</span></span>
        <span class="meta"><b>@${esc(it.name)}</b><small>${esc(it.note || '—')}</small><span class="used${used ? ' on' : ''}">${used ? `Dùng trong ${used} cảnh` : 'Chưa dùng'}</span></span>
      </button>`;
    }).join('');
    return `<section aria-label="${esc(g.name)}">
      <h2>${esc(g.name)} <small>${L.hint}</small><span class="grow"></span>
        <button type="button" class="icon-btn" data-act="group-rename" data-id="${esc(g.id)}" aria-label="Đổi tên nhóm ${esc(g.name)}">${icon('pencil')}</button>
        <button type="button" class="icon-btn danger" data-act="group-remove" data-id="${esc(g.id)}" aria-label="Xoá nhóm ${esc(g.name)}"${counts[g.id] ? ' disabled' : ''}>${icon('trash')}</button></h2>
      <div class="agrid" style="--min:${L.min}">${cards}
        <button type="button" class="aadd" data-act="item-add" data-group="${esc(g.id)}">${icon('plus', 20)}Thêm ${esc(g.name)}</button>
      </div>
    </section>`;
  }).join('');
  patch(s['a-main'], sections || '<p class="hint">Không có nhóm nào.</p>');
  renderDetail(p, s['a-detail']);
}

function renderDetail(p, el) {
  const it = p.items.find((i) => i.id === ui.selectedItem);
  if (!it) return patch(el, '<p class="hint">Chọn một asset để xem chi tiết, hoặc thêm mục mới.</p>');
  const g = groupOf(p, it);
  const audio = g?.kind === 'audio';
  const vi = Math.min(ui.variantIdx, Math.max(0, it.files.length - 1));
  const file = it.files[vi];
  const big = !file ? `<span>${it.aiStatus === 'generating' ? 'AI đang tạo ảnh…' : 'Chưa có file'}</span>`
    : audio ? `<audio controls preload="none" src="${esc(mediaUrl(file))}" style="width:90%"></audio>`
      : `<a href="${esc(mediaUrl(file))}" target="_blank" rel="noopener" title="Xem ảnh gốc" data-lightbox style="display:contents"><img src="${esc(mediaUrl(file))}" alt="@${esc(it.name)} — ảnh ${vi + 1}" /></a>`;
  const used = usedIn(p, it.id);
  const sameKind = p.groups.filter((x) => x.kind === g.kind);
  const role = st.settings?.roles?.image || 'wirouter';
  patch(el, `
    <div class="row" style="flex-wrap:nowrap"><h2 class="tag grow" style="margin:0;font-size:18px">@${esc(it.name)}</h2><span class="badge">${esc(g.name)}</span></div>
    <div class="big" style="${audio ? 'aspect-ratio:16/7' : ''}">${big}</div>
    ${it.aiStatus === 'error' ? `<div class="msg err">AI lỗi: ${esc(it.aiError || '')}</div>` : ''}
    <div class="field"><span>Biến thể <small>— ảnh đầu là mặc định; từng cảnh chọn được ảnh khác</small></span>
      <div class="variants">
        ${it.files.map((f, i) => `<span class="variant${i === vi ? ' sel' : ''}">
          <button type="button" data-act="variant" data-i="${i}" style="all:unset;cursor:pointer;display:block;width:100%;height:100%" aria-label="Biến thể ${i + 1}${i === 0 ? ', mặc định' : ''}" title="${esc(fileLabel(f))}">${audio ? `<span class="ph" style="height:100%">${icon('music')}</span>` : thumb(f)}</button>
          <button type="button" class="x" data-act="file-remove" data-i="${i}" aria-label="Bỏ biến thể ${i + 1}">×</button></span>`).join('')}
        <button type="button" class="variant" data-act="file-pick" aria-label="Thêm từ thư viện ComfyUI" style="display:grid;place-items:center;color:var(--muted);border-style:dashed">${icon('plus', 18)}</button>
      </div>
      <div class="row">
        <button type="button" class="btn btn-sm" data-act="file-pick">${icon('image')} Thư viện ComfyUI</button>
        <button type="button" class="btn btn-sm" data-act="file-local">${icon('upload')} Tải lên</button>
        ${vi > 0 ? '<button type="button" class="btn btn-sm btn-ghost" data-act="variant-default">Đặt làm mặc định</button>' : ''}
      </div>
    </div>
    <div class="grid2">
      <label class="field"><span>Tên</span><input class="input" data-item-field="name" value="${esc(it.name)}" spellcheck="false" /></label>
      <label class="field"><span>Nhóm</span><select class="input" data-item-field="groupId">${sameKind.map((x) => `<option value="${esc(x.id)}"${x.id === g.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
    </div>
    <label class="field"><span>Ghi chú đặc điểm</span><textarea class="input" rows="2" data-item-field="note">${esc(it.note)}</textarea></label>
    <label class="field"><span>Vai trò khi làm tham chiếu <small>— dùng trong mẫu prompt: "Use &lt;Picture N&gt; as …"</small></span>
      <textarea class="input" rows="2" data-item-field="role" placeholder="${esc(defaultRole(g.name, g.kind))}">${esc(it.role || '')}</textarea></label>
    ${audio ? '' : `<div class="ai-box">
      <span class="label">${icon('sparkles')} Tạo ảnh bằng AI</span>
      <label class="field"><span>Mô tả <small>(tiếng Anh cho kết quả tốt nhất)</small></span><textarea class="input" rows="3" data-item-field="look" placeholder="e.g. young Vietnamese woman, shoulder-length hair, brown apron">${esc(it.look || '')}</textarea></label>
      <div class="row" style="flex-wrap:nowrap">
        <select class="input" id="ai-provider" aria-label="Dịch vụ tạo ảnh" style="flex:1">
          <option value="wirouter"${role === 'wirouter' ? ' selected' : ''}>WiRouter · ${esc(st.settings?.providers?.wirouter?.imageModel || 'gpt-image-2')}</option>
          <option value="plenx"${role === 'plenx' ? ' selected' : ''}>PlenX · ảnh</option>
          <option value="krea2"${role === 'krea2' ? ' selected' : ''}>ComfyUI · Krea2 (tạo mới)</option>
          <option value="qwen21"${role === 'qwen21' ? ' selected' : ''}>ComfyUI · Qwen Image 2.1 (tạo mới / sửa theo ảnh mẫu)</option>
          <option value="qwenedit"${role === 'qwenedit' ? ' selected' : ''}>ComfyUI · Qwen Edit (sửa ảnh mẫu)</option>
        </select>
        <select class="input" id="ai-n" aria-label="Số ảnh" style="width:90px"><option>1</option><option>2</option><option>4</option></select>
      </div>
      <label class="field"><span>Phong cách Krea2 <small>— chỉ dùng với Krea2; trigger word tự thêm</small></span><select class="input" id="ai-style"><option value="">(không)</option>${(ui.lists?.loras || []).filter((l) => /krea2/i.test(l)).map((l) => `<option>${esc(l)}</option>`).join('')}</select></label>
      <label class="field"><span>Lệnh sửa ảnh <small>— dùng với Qwen Edit / Qwen Image 2.1 khi có ảnh mẫu; trống = dùng mô tả ở trên. Thêm LoRA (Krea2 / Qwen): viết &lt;lora:tên:độ_mạnh&gt;</small></span><textarea class="input" rows="2" id="ai-edit" placeholder="vd. Show her full body standing on a pure white background, keep her face, hair and outfit unchanged"></textarea></label>
      <label class="check"><input type="checkbox" id="ai-ref"${it.files[0] ? ' checked' : ' disabled'} /> Gửi ảnh mặc định làm mẫu (giữ khuôn mặt)</label>
      <button type="button" class="btn btn-cta" data-act="ai-image"${it.aiStatus === 'generating' ? ' disabled' : ''}>${it.aiStatus === 'generating' ? 'AI đang tạo…' : `${icon('sparkles')} Tạo ảnh`}</button>
    </div>`}
    ${audio ? '' : renderSheet(it)}
    <div class="field"><span>${used.length ? `Dùng trong ${used.length} cảnh` : 'Chưa dùng trong cảnh nào'}</span>
      <div class="row">${used.map(({ s, i }) => `<button type="button" class="chip mono" data-act="goto-scene" data-id="${esc(s.id)}">#${String(i + 1).padStart(2, '0')}</button>`).join('')}</div></div>
    <div class="row" style="border-top:1px solid #1B2030;padding-top:12px">
      <span class="hint mono grow" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(file ? fileLabel(file) : '')}</span>
      <button type="button" class="btn btn-sm btn-danger" data-act="item-remove">${icon('trash')} Xoá asset</button>
    </div>`);
}

function renderSheet(it) {
  const px = st.settings?.providers?.plenx || {};
  const models = ui.providers.plenx?.sheetModels?.length ? ui.providers.plenx.sheetModels : DEFAULT_SHEET_MODELS;
  const cur = px.sheetModel || models[0].id;
  const busy = it.aiStatus === 'generating';
  const via = st.settings?.roles?.sheet || 'plenx';
  return `<div class="ai-box">
    <span class="label">${icon('image')} Character Sheet <small>— nền trắng · trước mặt · bên hông · phía sau · cận mặt</small></span>
    ${it.sheet ? `<a class="sheet-img" href="${esc(mediaUrl(it.sheet))}" target="_blank" rel="noopener" title="Xem ảnh gốc" data-lightbox>${isRemote(it.sheet) || mediaUrl(it.sheet) ? `<img src="${esc(mediaUrl(it.sheet))}" alt="Character Sheet @${esc(it.name)}" loading="lazy" />` : thumb(it.sheet)}</a>` : '<p class="hint">Chưa có sheet.</p>'}
    <label class="field"><span>Tạo bằng</span><select class="input" id="sheet-via" data-role="sheet">
      <option value="plenx"${via === 'plenx' ? ' selected' : ''}>PlenX · GPT Image / Seedream</option>
      <option value="qwenedit"${via === 'qwenedit' ? ' selected' : ''}>ComfyUI · Qwen Edit (giữ mặt từ ảnh mẫu)</option>
      <option value="krea2"${via === 'krea2' ? ' selected' : ''}>ComfyUI · Krea2 (chỉ theo mô tả, không giữ mặt)</option>
    </select></label>
    ${via === 'qwenedit' ? '<label class="check"><input type="checkbox" id="sheet-lightning" checked /> Lightning 4 bước (nhanh) — bỏ chọn: 40 bước, chi tiết hơn</label>' : ''}
    ${via === 'krea2' ? '<p class="hint">Krea2 vẽ theo mô tả ngoại hình của mục + ô trang phục bên dưới (tiếng Anh); khuôn mặt sẽ không giống ảnh mẫu.</p>' : ''}
    <div class="grid2"${via === 'plenx' ? '' : ' hidden'}>
      <label class="field"><span>Model (PlenX)</span><select class="input" id="sheet-model">${(models.some((m) => m.id === cur) ? models : [{ id: cur, name: cur }, ...models]).map((m) => `<option value="${esc(m.id)}"${m.id === cur ? ' selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
      <label class="field"><span>Độ phân giải</span><select class="input" id="sheet-res">${['1k', '2k', '4k'].map((r) => `<option${r === (px.sheetResolution || '2k') ? ' selected' : ''}>${r}</option>`).join('')}</select></label>
    </div>
    <label class="field"><span>Trang phục cho sheet <small>— để trống = chép từ ảnh mẫu; mô tả tiếng Anh khi ảnh mẫu bị từ chối</small></span>
      <textarea class="input" rows="2" data-item-field="outfit" placeholder="e.g. champagne gold sleeveless mini cheongsam, glossy jacquard, high mandarin collar">${esc(it.outfit || '')}</textarea></label>
    <label class="check"><input type="checkbox" id="sheet-hideface" checked /> Cột 1–2 (trước mặt, bên hông) không có đầu</label>
    <button type="button" class="btn btn-cta" data-act="ai-charsheet"${busy || (via !== 'krea2' && !it.files.length) ? ' disabled' : ''}>${busy ? 'Đang tạo…' : `${icon('sparkles')} ${it.sheet ? 'Tạo lại sheet' : 'Tạo Character Sheet'}`}</button>
    ${via !== 'plenx' || px.key ? '' : '<p class="hint" style="color:var(--accent-fg)">Cần API key PlenX (Kết nối API).</p>'}
  </div>`;
}

const curItem = () => project()?.items.find((i) => i.id === ui.selectedItem);

registerActions({
  'select-item': (el) => { ui.selectedItem = el.dataset.id; ui.variantIdx = 0; render(); },
  'filter-group': (el) => { ui.filter.group = el.dataset.v; render(); },
  variant: (el) => { ui.variantIdx = Number(el.dataset.i); render(); },
  'variant-default': () => {
    const it = curItem();
    const i = ui.variantIdx;
    op({ type: 'item.update', id: it.id, patch: { files: [it.files[i], ...it.files.filter((_, k) => k !== i)] } });
    ui.variantIdx = 0;
  },
  'file-remove': (el) => {
    const it = curItem();
    op({ type: 'item.update', id: it.id, patch: { files: it.files.filter((_, i) => i !== Number(el.dataset.i)) } });
    ui.variantIdx = 0;
  },
  'file-pick': () => openPicker(curItem()),
  'file-local': () => pickLocal(curItem().id),
  'item-add': async (el) => {
    const name = prompt('Tên mục (không dấu cách, vd CoGai, NhaTho):');
    if (!name) return;
    if (!NAME_RE.test(name.normalize('NFC'))) return toast('Tên chỉ gồm chữ, số, _ hoặc -, không có dấu cách', true);
    await op({ type: 'item.add', groupId: el.dataset.group, name });
    await loadState();
    ui.selectedItem = project()?.items.find((i) => nameKey(i.name) === nameKey(name))?.id ?? null;
    render();
  },
  'item-remove': () => {
    const it = curItem();
    if (it && confirm(`Xoá @${it.name}? Mục sẽ bị gỡ khỏi mọi cảnh.`)) op({ type: 'item.remove', id: it.id });
  },
  'group-add': () => {
    const name = prompt('Tên nhóm mới:');
    if (!name) return;
    const kind = confirm('Nhóm này chứa audio (giọng nói)?\nOK = audio, Huỷ = ảnh') ? 'audio' : 'image';
    op({ type: 'group.add', name, kind });
  },
  'group-rename': (el) => {
    const g = project().groups.find((x) => x.id === el.dataset.id);
    const name = prompt('Tên nhóm:', g.name);
    if (name) op({ type: 'group.update', id: g.id, name });
  },
  'group-remove': (el) => op({ type: 'group.remove', id: el.dataset.id }),
  'goto-scene': (el) => { ui.selectedScene = el.dataset.id; location.hash = 'board'; },
  'ai-charsheet': async () => {
    const it = curItem();
    const model = document.getElementById('sheet-model')?.value;
    const resolution = document.getElementById('sheet-res')?.value;
    const hideFrontFace = !!document.getElementById('sheet-hideface')?.checked;
    const provider = document.getElementById('sheet-via')?.value || 'plenx';
    const lightning = document.getElementById('sheet-lightning')?.checked ?? true;
    if (provider === 'plenx') send('settings:set', { providers: { plenx: { sheetModel: model, sheetResolution: resolution } } }).catch(() => {});
    toast(`${{ plenx: 'PlenX', qwenedit: 'Qwen Edit', krea2: 'Krea2' }[provider]} đang tạo Character Sheet cho @${it.name}…`);
    try {
      await send('ai:charsheet', { itemId: it.id, model, resolution, hideFrontFace, provider, lightning });
      toast(`Đã thêm Character Sheet cho @${it.name}`);
    } catch (e) {
      toast(e.message, true);
    }
  },
  'ai-image': async () => {
    const it = curItem();
    const provider = document.getElementById('ai-provider')?.value || 'wirouter';
    const n = Number(document.getElementById('ai-n')?.value) || 1;
    const useRef = !!document.getElementById('ai-ref')?.checked;
    const style = document.getElementById('ai-style')?.value || '';
    const edit = document.getElementById('ai-edit')?.value || '';
    toast(`AI đang tạo ảnh cho @${it.name}…`);
    try {
      const saved = await send('ai:image', { itemId: it.id, prompt: it.look || it.note || it.name, n, provider, useRef: provider === 'qwenedit' ? true : useRef, style, edit });
      toast(`Đã thêm ${saved.length} ảnh cho @${it.name}`);
    } catch (e) {
      toast(e.message, true);
    }
  },
});

registerFields((el) => {
  if (!el.dataset.itemField) return undefined;
  const it = curItem();
  if (!it) return undefined;
  if (el.dataset.itemField === 'name' && !NAME_RE.test(el.value.normalize('NFC'))) {
    el.classList.add('invalid');
    toast('Tên chỉ gồm chữ, số, _ hoặc -, không có dấu cách', true);
    return null;
  }
  el.classList.remove('invalid');
  return op({ type: 'item.update', id: it.id, patch: { [el.dataset.itemField]: el.value } });
});
