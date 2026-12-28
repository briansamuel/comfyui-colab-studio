// Storyboard Studio: điều hướng theo #hash, thanh trạng thái kết nối, khởi động.
import { renderAssets } from './assets.js';
import { renderBoard } from './board.js';
import { renderConnections, testProvider } from './connections.js';
import { renderGen, studioBusy } from './gen.js';
import {
  $, ACTIVE, drawRefs, esc, hydrateIcons, loadState, refreshComfy, registerFields, render, setRenderer, st, ui,
} from './core.js';
import { renderProjects } from './projects.js';

const ROUTES = { projects: renderProjects, board: renderBoard, assets: renderAssets, studio: renderGen, connections: renderConnections };
const routeFromHash = () => (ROUTES[location.hash.slice(1)] ? location.hash.slice(1) : 'projects');

function renderPills() {
  const busy = studioBusy() || st.projects.some((p) => p.scenes.some((s) => s.takes.some((t) => ACTIVE.has(t.status))) || (p.films || []).some((f) => ACTIVE.has(f.status)));
  const lost = st.server.unreachableSince;
  const comfyDot = lost || ui.conn.status === 'err' ? 'err' : busy ? 'busy' : ui.conn.status === 'ok' ? 'ok' : 'warn';
  const comfyText = lost ? 'ComfyUI · mất kết nối' : ui.conn.status === 'ok' ? `ComfyUI · ${ui.conn.gpu?.split(' ·')[0] || 'đã kết nối'}${busy ? ' · đang chạy' : ''}` : 'ComfyUI · chưa kết nối';
  const pill = (dot, text, title) => `<a class="pill" href="#connections" title="${esc(title || text)}"><span class="dot ${dot}"></span>${esc(text)}</a>`;
  const prov = (name, label) => {
    const key = st.settings?.providers?.[name]?.key;
    const t = ui.providers[name];
    if (!key) return pill('warn', `${label} · chưa có key`);
    if (t?.ok === false) return pill('err', `${label} · lỗi`, t.error);
    return pill(t?.ok ? 'ok' : 'warn', label);
  };
  const html = pill(comfyDot, comfyText) + prov('wirouter', 'WiRouter') + prov('plenx', 'PlenX');
  const el = $('#conn-pills');
  if (el.__html !== html) { el.innerHTML = html; el.__html = html; }
}

setRenderer(() => {
  const route = routeFromHash();
  const view = $('#view');
  if (ui.route !== route) {
    ui.route = route;
    view.__key = null;
    view.__html = undefined;
    view.innerHTML = '';
    window.scrollTo(0, 0);
  }
  document.querySelectorAll('.nav-links a').forEach((a) => {
    if (a.dataset.route === route) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  document.title = `${{ projects: 'Dự án', board: 'Storyboard', assets: 'Kho Assets', studio: 'Studio', connections: 'Kết nối API' }[route]} — Storyboard Studio`;
  renderPills();
  ROUTES[route](view);
});

window.addEventListener('hashchange', () => render());

// Ô lọc / tìm kiếm: cập nhật ngay khi gõ
document.addEventListener('input', (ev) => {
  const el = ev.target;
  if (!el.dataset?.filter) return;
  ui.filter[el.dataset.filter] = el.value;
  render();
});
registerFields((el) => {
  if (!el.dataset.filter) return undefined;
  ui.filter[el.dataset.filter] = el.value;
  render();
  return null;
});

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local') return;
  const baseChanged = changes.server && changes.server.newValue?.base !== changes.server.oldValue?.base;
  await loadState();
  if ($('#dlg-refs').open) drawRefs();
  render();
  if (baseChanged) refreshComfy();
});

// Đồng hồ cho cảnh đang chạy: vẽ lại mỗi giây khi có job (patch bỏ qua phần không đổi).
setInterval(() => {
  if (ui.route === 'board' && st.projects.some((p) => p.scenes.some((s) => s.takes.some((t) => ACTIVE.has(t.status))))) render();
  else if (ui.route === 'studio' && studioBusy()) render();
}, 1000);

hydrateIcons();
await loadState();
render();
refreshComfy();
// Kiểm tra lặng lẽ các nhà cung cấp đã có key để có danh sách model.
for (const name of ['wirouter', 'plenx']) if (st.settings?.providers?.[name]?.key) testProvider(name);
