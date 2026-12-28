// Comfy Studio — vỏ ứng dụng: tab theo #hash, cập nhật trạng thái, thông báo (toast · âm thanh · màn hình · badge · chuông).
import { $, $$, ROOT, S, ago, api, esc, icon, refreshOptions, store, toast } from './common.js';

const TABS = {
  create: { title: 'Tạo ảnh', load: () => import('./create.js') },
  autotask: { title: 'Auto Task', frame: 'autotask?embed=1' },
  edit: { title: 'Sửa ảnh', load: () => import('./edit.js') },
  video: { title: 'Video H3', load: () => import('./video.js') },
  storyboard: { title: 'Storyboard', frame: 'studio/storyboard/studio.html' },
  swap: { title: 'Motion · Swap', load: () => import('./swap.js') },
  upscale: { title: 'Upscale', load: () => import('./upscale.js') },
  history: { title: 'Lịch sử · PNG Info', load: () => import('./history.js') },
  tools: { title: 'Wildcards · Tải model', load: () => import('./tools.js') },
  models: { title: 'Model & LoRA', load: () => import('./models.js') },
  queue: { title: 'Hàng đợi', load: () => import('./queue.js') },
  settings: { title: 'Cài đặt', load: () => import('./settings.js') },
};
const mounted = {};
let current = null;

$('#btnBell .bell-ic').outerHTML = icon('bell', 20);
$('#btnComfy').innerHTML = icon('external', 19);

async function show(tab) {
  if (!TABS[tab]) tab = 'create';
  if (current && current !== tab) mounted[current]?.hide?.();
  current = tab;
  $$('#tabs a').forEach((a) => (a.dataset.tab === tab ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current')));
  $$('.view').forEach((v) => { v.hidden = v.dataset.view !== tab; });
  document.querySelector(`#tabs a[data-tab="${tab}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  const view = $(`.view[data-view="${tab}"]`);
  const def = TABS[tab];
  if (def.frame) {
    // Auto Task và Storyboard giữ nguyên iframe khi đổi tab: runner của Storyboard chạy tiếp trong trang
    if (!view.firstElementChild) view.innerHTML = `<iframe src="${def.frame}" title="${esc(def.title)}" allow="clipboard-write"></iframe>`;
  } else {
    if (!mounted[tab]) {
      try {
        const mod = (await def.load()).default;
        await mod.mount(view);
        mounted[tab] = mod;
      } catch (e) {
        view.innerHTML = `<div class="err-box">Không mở được tab ${esc(def.title)}: ${esc(e.message)}</div>`;
        console.error(e);
        return;
      }
    }
    if (current !== tab) return; // đã chuyển sang tab khác trong lúc tab này đang nạp
    try { mounted[tab].show?.(); } catch (e) { console.error(e); }
  }
  store.set('cs_tab', tab);
  updateTitle();
}
window.addEventListener('hashchange', () => show(location.hash.slice(1)));

// ---------- Cập nhật trạng thái (mỗi lúc một lượt) ----------
let pollTimer = null, polling = false, again = false, firstPoll = true;
async function poll() {
  if (polling) { again = true; return; }
  polling = true;
  clearTimeout(pollTimer);
  try {
    const st = await api(`/state?since=${firstPoll ? 0 : S.st?.last_event || 0}&rev=${S.st ? S.st.rev : -1}`);
    if (st.tasks == null) st.tasks = S.st?.tasks || [];
    const changed = !S.st || st.rev !== S.st.rev;
    S.st = st; S.ok = true;
    handleEvents(st.events, st.last_event);
    if (changed || st.runner.running) for (const fn of S.listeners) { try { fn(changed); } catch (e) { console.error(e); } }
  } catch (e) {
    S.ok = false; S.err = e.message;
  }
  renderTop();
  polling = false;
  if (again) { again = false; return poll(); }
  pollTimer = setTimeout(poll, S.st?.runner?.running ? S.st?.settings?.pollMs || 1500 : Math.max(3000, S.st?.settings?.pollMs || 1500));
}
window.addEventListener('studio:refresh', () => poll());

function renderTop() {
  const pill = $('#gpuPill');
  const srv = S.st?.server || {};
  const tasks = S.st?.tasks || [];
  const busy = S.st?.runner?.running;
  pill.className = 'gpu ' + (S.ok === false ? 'bad' : S.ok ? 'ok' : '') + (busy ? ' busy' : '');
  const gpu = (srv.gpu || '').replace(/^cuda:\d+\s*/, '').replace(/\s*:\s*cudaMallocAsync/, '');
  const vram = srv.vram_total ? ` · VRAM ${((srv.vram_total - srv.vram_free) / 1024 ** 3).toFixed(0)} / ${(srv.vram_total / 1024 ** 3).toFixed(0)} GB` : '';
  pill.innerHTML = `<i class="dot"></i><span>${S.ok === false ? 'Mất kết nối ComfyUI' : esc((gpu || 'ComfyUI') + vram)}</span>`;
  pill.title = S.ok === false ? S.err : `ComfyUI ${srv.comfy || ''}`;
  const waiting = tasks.filter((t) => t.status === 'queued' || t.status === 'running').length;
  $('#queuePill').textContent = waiting ? `Hàng đợi · ${waiting}` : 'Hàng đợi';
  const qa = $('#tabs a[data-tab="queue"]');
  qa.innerHTML = 'Hàng đợi' + (waiting ? `<span class="cnt">${waiting}</span>` : '');
  updateBadge();
}

// ---------- Thông báo ----------
const EVENT_ICON = { task_done: 'check', queue_done: 'check', task_error: 'alert', task_stopped: 'stop', queue_stopped: 'stop', info: 'info' };
const N = { seen: store.get('cs_seen', 0), events: [], unread: 0, bellOpen: false, seenBefore: 0 };

function handleEvents(events, last) {
  if (firstPoll) {
    firstPoll = false;
    N.events = events.slice(-50);
    const missed = N.seen ? events.filter((e) => e.id > N.seen && e.kind !== 'info') : [];
    N.unread = missed.length;
    if (missed.length) {
      const done = missed.filter((e) => e.kind === 'task_done').length;
      const err = missed.filter((e) => e.kind === 'task_error').length;
      toast(err ? 'err' : 'ok', 'Trong lúc bạn vắng mặt', [done && `${done} task hoàn tất`, err && `${err} task lỗi`, missed.some((e) => e.kind === 'queue_done') && 'hàng đợi đã chạy xong'].filter(Boolean).join(' · ') || `${missed.length} thông báo`, 6000);
    }
    if (!N.seen) markSeen(last);
  } else {
    for (const ev of events) { N.events.push(ev); notifyEvent(ev); }
    N.events = N.events.slice(-50);
    if (!N.bellOpen) N.unread += events.filter((e) => e.kind !== 'info').length;
  }
  if (N.bellOpen) { markSeen(last); renderBell(); }
  renderBellDot();
}
function markSeen(last) { N.seen = last; N.unread = 0; store.set('cs_seen', last); renderBellDot(); }

function notifyEvent(ev) {
  const set = S.st?.settings || {};
  const isTask = ev.kind.startsWith('task_'), isQueue = ev.kind.startsWith('queue_');
  if ((isTask && !set.notifyTask) || (isQueue && !set.notifyQueue)) return;
  const type = ev.kind === 'task_error' ? 'err' : ev.kind === 'task_done' || ev.kind === 'queue_done' ? 'ok' : 'info';
  toast(type, ev.title, ev.message, type === 'err' ? 8000 : 4500);
  if (set.sound) chime(ev.kind === 'task_error' ? 'err' : ev.kind === 'queue_done' ? 'done' : ev.kind === 'task_done' ? 'task' : 'info');
  if ((isTask || isQueue) && 'Notification' in window && Notification.permission === 'granted' && (document.hidden || !document.hasFocus())) {
    try {
      const n = new Notification(ev.title, { body: String(ev.message || '').slice(0, 250), tag: 'studio-' + ev.id, icon: faviconUrl(0, false), requireInteraction: ev.kind === 'task_error' });
      n.onclick = () => { window.focus(); n.close(); };
    } catch { /* trình duyệt không cho tạo thông báo */ }
  }
}

let audioCtx;
function chime(kind) {
  try {
    audioCtx ||= new AudioContext();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const notes = kind === 'err' ? [[330, 0], [247, 0.16]] : kind === 'done' ? [[523, 0], [659, 0.12], [784, 0.24]] : kind === 'task' ? [[659, 0], [880, 0.12]] : [[587, 0]];
    for (const [f, at] of notes) {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.type = kind === 'err' ? 'triangle' : 'sine';
      o.frequency.value = f;
      const t0 = audioCtx.currentTime + at;
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.exponentialRampToValueAtTime(0.18, t0 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.28);
      o.connect(g).connect(audioCtx.destination);
      o.start(t0); o.stop(t0 + 0.3);
    }
  } catch { /* trình duyệt không phát âm thanh */ }
}
export { chime };
document.addEventListener('pointerdown', () => { try { audioCtx ||= new AudioContext(); audioCtx.resume(); } catch { /* bỏ qua */ } }, { once: true });

let lastBadge = '';
function updateTitle() {
  const tasks = S.st?.tasks || [];
  const running = S.st?.runner?.running;
  const left = tasks.filter((t) => t.status === 'queued' || t.status === 'running').length;
  const err = tasks.some((t) => t.status === 'error' && Date.now() / 1000 - (t.finished || 0) < 3600);
  const cur = tasks.find((t) => t.status === 'running');
  const tab = TABS[current]?.title || 'Comfy Studio';
  let title = `${tab} · Comfy Studio`;
  if (S.ok === false) title = `⚠ Mất kết nối · ${title}`;
  else if (running && cur) title = `(${left}) ▶ ${cur.name} · Comfy Studio`;
  else if (running) title = `(${left}) ▶ ${title}`;
  else if (err) title = `(!) ${title}`;
  if (document.title !== title) document.title = title;
  return { running, left, err };
}
function updateBadge() {
  const { running, left, err } = updateTitle();
  const key = `${running ? left : ''}|${err}|${S.ok}`;
  if (key === lastBadge) return;
  lastBadge = key;
  $('#favicon').href = faviconUrl(running ? left : 0, err || S.ok === false);
}
function faviconUrl(count, alert) {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 64, 64);
  grad.addColorStop(0, '#C2410C'); grad.addColorStop(1, '#F59E0B');
  g.fillStyle = grad;
  g.beginPath();
  if (g.roundRect) g.roundRect(4, 4, 56, 56, 16); else g.rect(4, 4, 56, 56);
  g.fill();
  g.fillStyle = '#fff';
  g.beginPath();
  [[32, 12], [37, 27], [52, 32], [37, 37], [32, 52], [27, 37], [12, 32], [27, 27]].forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.closePath(); g.fill();
  if (count || alert) {
    g.fillStyle = alert && !count ? '#DC2626' : '#111827';
    g.beginPath(); g.arc(46, 46, 17, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff';
    g.font = 'bold 22px system-ui, sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText(count ? (count > 99 ? '99' : String(count)) : '!', 46, 47);
  }
  return c.toDataURL('image/png');
}

function renderBellDot() {
  const dot = $('#bellDot');
  dot.hidden = !N.unread;
  dot.textContent = N.unread > 9 ? '9+' : N.unread;
}
function renderBell() {
  const el = $('#bellPanel');
  if (!N.bellOpen) { el.hidden = true; return; }
  el.hidden = false;
  const perm = 'Notification' in window ? Notification.permission : 'unsupported';
  const permRow = perm === 'granted' ? '' : `<div class="bell-perm"><span>${perm === 'denied' ? 'Trình duyệt đang chặn thông báo của trang này: mở biểu tượng ổ khoá cạnh địa chỉ để cho phép.' : perm === 'unsupported' ? 'Trình duyệt này không hỗ trợ thông báo màn hình.' : 'Bật thông báo trên màn hình để biết việc xong khi đang ở tab khác.'}</span>${perm === 'default' ? '<button class="btn primary sm" id="btnPerm">Bật</button>' : ''}</div>`;
  const list = [...N.events].reverse();
  el.innerHTML = `<div class="bell-head"><b>Thông báo</b>${list.length ? '<button class="link-btn" id="btnClearEvents">Xoá hết</button>' : ''}<button class="icon-btn sm" id="btnBellClose" aria-label="Đóng">${icon('x', 16)}</button></div>${permRow}
    <div class="bell-list">${list.length ? list.map((ev) => `<div class="ev ${ev.id > N.seenBefore ? 'unread' : ''}"><span class="eic ${ev.kind}">${icon(EVENT_ICON[ev.kind] || 'info', 15)}</span><span class="etx"><b>${esc(ev.title)}</b>${ev.message ? `<span>${esc(ev.message)}</span>` : ''}</span><time>${ago(ev.ts)}</time></div>`).join('') : '<p class="note" style="padding:30px;text-align:center">Chưa có thông báo nào</p>'}</div>`;
  $('#btnBellClose').onclick = toggleBell;
  $('#btnPerm') && ($('#btnPerm').onclick = requestPermission);
  $('#btnClearEvents') && ($('#btnClearEvents').onclick = async () => { await api('/bulk', { action: 'clear_events' }); N.events = []; renderBell(); });
}
function toggleBell() {
  N.bellOpen = !N.bellOpen;
  if (N.bellOpen) { N.seenBefore = N.seen; markSeen(S.st?.last_event || N.seen); }
  renderBell();
}
export async function requestPermission() {
  if (!('Notification' in window)) return toast('err', 'Trình duyệt không hỗ trợ thông báo');
  const p = await Notification.requestPermission();
  toast(p === 'granted' ? 'ok' : 'info', p === 'granted' ? 'Đã bật thông báo màn hình' : 'Chưa được phép hiện thông báo');
  if (N.bellOpen) renderBell();
}
export function testNotify() {
  toast('ok', 'Task hoàn tất', 'Thử thông báo · 4 ảnh');
  if (S.st?.settings?.sound) chime('task');
  if ('Notification' in window && Notification.permission === 'granted') new Notification('Comfy Studio · thử thông báo', { body: 'Thông báo màn hình đang hoạt động', icon: faviconUrl(0, false) });
}
$('#btnBell').onclick = (e) => { e.stopPropagation(); toggleBell(); };
document.addEventListener('click', (e) => { if (N.bellOpen && !e.target.closest('#bellPanel') && !e.target.closest('#btnBell')) toggleBell(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && N.bellOpen) toggleBell(); });

// Storyboard (iframe) gửi thông báo của nó lên vỏ
window.addEventListener('message', (e) => {
  if (e.origin !== location.origin || e.data?.type !== 'studio:notify') return;
  const { title, message } = e.data;
  toast('ok', title, message, 5000);
  if (S.st?.settings?.sound) chime('task');
  if ('Notification' in window && Notification.permission === 'granted' && (document.hidden || !document.hasFocus())) {
    try { new Notification(title, { body: message, icon: faviconUrl(0, false) }); } catch { /* bỏ qua */ }
  }
});

// ---------- Khởi động ----------
refreshOptions().then(() => window.dispatchEvent(new CustomEvent('studio:options')));
show(location.hash.slice(1) || store.get('cs_tab', 'create'));
poll();
