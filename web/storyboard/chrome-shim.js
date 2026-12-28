// Comfy Studio — lớp thay chrome.* để chạy Storyboard Studio (mã của storyboard-extension) ngay trên ComfyUI.
//   storage.local → JSON trên Drive (/studio/api/kv/storyboard); API key nhà cung cấp và phiên Supabase chỉ giữ trong trình duyệt.
//   runtime.sendMessage → background.js chạy ngay trong trang · alarms → setInterval · notifications → thông báo của Comfy Studio.
//   Link ComfyUI luôn là trang hiện tại (link Cloudflare đổi thì không phải dán lại).
(function () {
  'use strict';
  const BASE = new URL('.', location.href).href;
  const ROOT = location.pathname.replace(/\/studio\/storyboard(\/.*)?$/, '');
  const COMFY_BASE = location.origin + ROOT;
  const KV = ROOT + '/studio/api/kv/storyboard';
  const LOCAL_KEYS = ['sync'];
  const SECRET_STORE = 'cs_storyboard_secrets';
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  const local = {
    get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* bộ nhớ trình duyệt bị chặn */ } },
  };

  const notifyParent = (title, message) => {
    try { window.parent.postMessage({ type: 'studio:notify', title, message }, location.origin); } catch { /* không có vỏ Studio */ }
  };
  // Mỗi trình duyệt một clientId riêng (WebSocket tiến độ của ComfyUI gửi theo clientId), không lưu lên Drive
  const CLIENT_ID = local.get('cs_storyboard_client', null) || 'sb-' + Math.random().toString(36).slice(2, 10);
  local.set('cs_storyboard_client', CLIENT_ID);

  // ---------- hộp thông báo phủ trang ----------
  let overlay = null;
  function showOverlay(title, text, buttons = []) {
    const mount = () => {
      overlay?.remove();
      overlay = document.createElement('div');
      overlay.setAttribute('role', 'alertdialog');
      overlay.style.cssText = 'position:fixed;inset:0;z-index:2147483647;display:grid;place-items:center;background:rgba(8,10,14,.84);backdrop-filter:blur(3px);font:14px/1.55 system-ui,sans-serif;color:#e8eaef';
      const box = document.createElement('div');
      box.style.cssText = 'max-width:440px;margin:16px;padding:20px 22px;border-radius:14px;background:#171a21;border:1px solid #2a2f3a;box-shadow:0 20px 60px rgba(0,0,0,.5)';
      const h = document.createElement('b');
      h.textContent = title;
      h.style.cssText = 'display:block;font-size:16px;margin-bottom:6px';
      const p = document.createElement('p');
      p.textContent = text;
      p.style.cssText = 'margin:0 0 16px;color:#aab1bf';
      const row = document.createElement('div');
      row.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;justify-content:flex-end';
      for (const [label, fn, primary] of buttons) {
        const b = document.createElement('button');
        b.textContent = label;
        b.style.cssText = `padding:8px 14px;border-radius:9px;border:1px solid ${primary ? '#5b8cff' : '#2a2f3a'};background:${primary ? '#5b8cff' : 'transparent'};color:${primary ? '#fff' : '#e8eaef'};font:inherit;cursor:pointer`;
        b.onclick = fn;
        row.append(b);
      }
      box.append(h, p, row);
      overlay.append(box);
      document.body.append(overlay);
    };
    if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount, { once: true });
  }
  const hideOverlay = () => { overlay?.remove(); overlay = null; };

  // ---------- storage.local ----------
  let cache = null;
  let loading = null;
  let saveTimer = null;
  let inflight = null;
  let dirty = false;
  let frozen = false; // đã nhường cho tab khác / đang xung đột: không lưu, không chạy alarm
  let rev = null; // rev của bản trên Drive mà tab này đang sửa
  let force = false;
  const changeListeners = [];

  // ---------- một tab duy nhất chạy Storyboard (cùng trình duyệt) ----------
  // Mỗi tab có bản dữ liệu riêng và có background chạy hàng đợi: hai tab cùng chạy sẽ render trùng và ghi đè nhau.
  const LOCK_NAME = 'comfy-studio:storyboard';
  const channel = 'BroadcastChannel' in window ? new BroadcastChannel(LOCK_NAME) : null;
  let holding = false;
  function lostLock() {
    // Tab khác đã ép giành quyền: dừng hẳn (tải lại → trang chỉ hiện thông báo, background không chạy)
    frozen = true;
    location.reload();
  }
  const lockReady = new Promise((resolve) => {
    if (!navigator.locks) return resolve(); // trang http thường (không phải https/localhost): không có Web Locks
    const granted = () => { holding = true; hideOverlay(); resolve(); return new Promise(() => {}); }; // giữ khoá tới khi đóng tab
    const waiting = () => showOverlay('Đang chuyển sang tab này…', 'Tab kia đang lưu nốt dữ liệu rồi nhường lại.', []);
    const takeover = () => {
      channel?.postMessage({ type: 'takeover' });
      waiting();
      const slow = setTimeout(() => showOverlay('Tab kia chưa trả lời',
        'Có thể tab đó đang ngủ hoặc bị treo. Ép dùng ở đây thì tab kia dừng ngay, thay đổi chưa kịp lưu ở tab kia có thể mất.',
        [['Đợi tiếp', waiting], ['Ép dùng ở đây', () => navigator.locks.request(LOCK_NAME, { steal: true }, granted).catch(lostLock), true]]), 6000);
      navigator.locks.request(LOCK_NAME, () => { clearTimeout(slow); return granted(); }).catch(lostLock);
    };
    navigator.locks.request(LOCK_NAME, { ifAvailable: true }, (lock) => {
      if (lock) return granted();
      showOverlay('Storyboard đang mở ở tab khác',
        'Mỗi lúc chỉ một tab được chạy Storyboard, để không render trùng và không ghi đè dữ liệu của nhau.',
        [['Dùng ở tab này', takeover, true]]);
      return null;
    }).catch(lostLock);
  });
  channel?.addEventListener('message', async (e) => {
    if (e.data?.type !== 'takeover' || !holding) return;
    await flushAll();
    frozen = true;
    location.reload(); // nhả khoá; tải lại thì tab này chỉ còn hiện thông báo
  });

  function stripSecrets(data) {
    // Không gửi API key lên Drive: tách settings.providers.*.key ra localStorage
    const out = clone(data) || {};
    const secrets = local.get(SECRET_STORE, {});
    for (const [name, prov] of Object.entries(out.settings?.providers || {})) {
      if (prov && 'key' in prov) { secrets[name] = prov.key || ''; prov.key = ''; }
    }
    for (const key of LOCAL_KEYS) delete out[key];
    if (out.server) delete out.server.clientId;
    local.set(SECRET_STORE, secrets);
    return out;
  }
  function withSecrets(data) {
    const secrets = local.get(SECRET_STORE, {});
    for (const [name, prov] of Object.entries(data.settings?.providers || {})) {
      if (prov && secrets[name]) prov.key = secrets[name];
    }
    for (const key of LOCAL_KEYS) {
      const value = local.get('cs_storyboard_' + key, undefined);
      if (value !== undefined) data[key] = value;
    }
    return data;
  }

  // Đọc lỗi (Drive chập chờn, file hỏng) thì KHÔNG coi là kho trống — nếu không, lần lưu sau sẽ ghi đè mất dữ liệu thật.
  // Chờ và thử lại tới khi đọc được; Storyboard chỉ hiện ra khi đã có dữ liệu thật.
  function ensure() {
    if (cache) return Promise.resolve(cache);
    loading ||= (async () => {
      await lockReady;
      for (let attempt = 0; ; attempt++) {
        try {
          const r = await fetch(KV, { cache: 'no-store' });
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
          const record = await r.json();
          rev = Number.isInteger(record.rev) ? record.rev : 0;
          cache = withSecrets(record.data || {});
          if (attempt) notifyParent('Storyboard', 'Đã đọc lại được dữ liệu trên Drive');
          return cache;
        } catch (e) {
          if (attempt === 0 || attempt % 10 === 9) notifyParent('Storyboard chưa đọc được dữ liệu', `${e.message} · đang thử lại…`);
          console.warn('[Storyboard] chưa đọc được dữ liệu:', e.message);
          await new Promise((res) => setTimeout(res, Math.min(10000, 1000 * 2 ** attempt)));
        }
      }
    })();
    return loading;
  }

  function conflict() {
    frozen = true;
    notifyParent('Storyboard: dữ liệu bị sửa ở nơi khác', 'Chọn tải lại bản mới hoặc ghi đè bằng bản ở tab này');
    showOverlay('Dữ liệu Storyboard vừa được lưu từ nơi khác',
      'Có thể Storyboard đang mở ở máy hoặc trình duyệt khác. Tải lại để dùng bản mới nhất (thay đổi chưa lưu ở đây sẽ mất), hoặc giữ bản ở đây và ghi đè bản kia.',
      [['Ghi đè bằng bản ở đây', () => { frozen = false; force = true; dirty = true; hideOverlay(); flush(); }], ['Tải lại bản mới', () => location.reload(), true]]);
  }

  // Lưu: mỗi lúc một request; có thay đổi trong lúc đang gửi thì gửi tiếp bản mới nhất. Lỗi mạng thì giữ cờ và thử lại.
  // Gửi kèm rev đã đọc: bản trên Drive đã bị nơi khác sửa thì server trả 409, không ghi đè.
  async function flush({ keepalive = false } = {}) {
    clearTimeout(saveTimer); saveTimer = null;
    if (!cache || !dirty || frozen) return;
    if (inflight && !keepalive) return;
    // Trang đang đóng mà còn một request chưa xong: request đó sẽ thành rev + 1
    const base = force ? null : inflight ? rev + 1 : rev;
    dirty = false;
    const body = JSON.stringify({ data: stripSecrets(cache), base_rev: base });
    const send = (async () => {
      try {
        // keepalive giới hạn 64 KB: dữ liệu lớn hơn thì gửi thường (trang đang đóng có thể không kịp)
        const r = await fetch(KV, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: keepalive && body.length < 60000 });
        if (r.status === 409) { dirty = true; conflict(); return; }
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        rev = (await r.json()).rev;
        force = false;
      } catch (e) {
        dirty = true;
        console.warn('[Storyboard] chưa lưu được lên Drive, thử lại sau 3 giây:', e.message);
        if (!frozen) saveTimer = setTimeout(flush, 3000);
      }
    })();
    if (keepalive && inflight) return send;
    inflight = send;
    await send;
    inflight = null;
    if (dirty && !saveTimer && !frozen) saveTimer = setTimeout(flush, 400);
  }
  async function flushAll() {
    // Lưu nốt mọi thay đổi (trước khi nhường cho tab khác)
    for (let i = 0; i < 20 && !frozen && (dirty || inflight); i++) {
      if (inflight) await inflight; else await flush();
    }
  }
  function persist() {
    dirty = true;
    if (frozen) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(flush, 400);
  }
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden' && dirty) flush({ keepalive: true }); });
  window.addEventListener('pagehide', () => { if (dirty) flush({ keepalive: true }); });

  function view(key) {
    const value = clone(cache[key]);
    if (key === 'server') return { ...(value || {}), clientId: CLIENT_ID, base: COMFY_BASE };
    return value;
  }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  function emit(changes) {
    if (!Object.keys(changes).length) return;
    setTimeout(() => changeListeners.forEach((fn) => { try { fn(changes, 'local'); } catch (e) { console.error(e); } }));
  }

  const storageLocal = {
    async get(keys, cb) {
      await ensure();
      const result = {};
      if (keys == null) Object.keys(cache).forEach((k) => { result[k] = view(k); });
      else if (typeof keys === 'string') { const v = view(keys); if (v !== undefined) result[keys] = v; }
      else if (Array.isArray(keys)) keys.forEach((k) => { const v = view(k); if (v !== undefined) result[k] = v; });
      else Object.entries(keys).forEach(([k, d]) => { const v = view(k); result[k] = v === undefined ? d : v; });
      cb?.(result);
      return result;
    },
    async set(items, cb) {
      await ensure();
      const changes = {};
      for (const [k, v] of Object.entries(items || {})) {
        let next = clone(v);
        if (k === 'server' && next && typeof next === 'object') next = { ...next, clientId: CLIENT_ID, base: COMFY_BASE };
        if (same(cache[k], next)) continue;
        changes[k] = { oldValue: clone(cache[k]), newValue: clone(next) };
        cache[k] = next;
        if (LOCAL_KEYS.includes(k)) local.set('cs_storyboard_' + k, next);
      }
      if (Object.keys(changes).length) persist();
      emit(changes);
      cb?.();
    },
    async remove(keys, cb) {
      await ensure();
      const changes = {};
      for (const k of [].concat(keys)) {
        if (LOCAL_KEYS.includes(k)) { try { localStorage.removeItem('cs_storyboard_' + k); } catch { /* bị chặn */ } }
        if (!(k in cache)) continue;
        changes[k] = { oldValue: clone(cache[k]) };
        delete cache[k];
      }
      if (Object.keys(changes).length) persist();
      emit(changes);
      cb?.();
    },
  };

  // ---------- runtime ----------
  const messageListeners = [];
  const runtime = {
    id: 'comfy-studio',
    lastError: undefined,
    onInstalled: { addListener() {} },
    onMessage: { addListener(fn) { messageListeners.push(fn); }, removeListener(fn) { const i = messageListeners.indexOf(fn); if (i >= 0) messageListeners.splice(i, 1); } },
    getURL: (path) => new URL(path, BASE).href,
    getPlatformInfo(cb) { const info = { os: 'web' }; cb?.(info); return Promise.resolve(info); },
    sendMessage(msg, cb) {
      return new Promise((resolve) => {
        let answered = false;
        // Trả bản sao như Chrome (bên nhận sửa object không ảnh hưởng background)
        const reply = (value) => {
          if (answered) return;
          answered = true;
          let copy;
          try { copy = clone(value); } catch { copy = undefined; }
          resolve(copy);
          try { cb?.(copy); } catch (e) { console.error(e); }
        };
        for (const fn of [...messageListeners]) {
          try {
            if (fn(clone(msg), { id: 'comfy-studio' }, reply) === true) return;
          } catch (e) { console.error('[Storyboard] lỗi xử lý message', msg?.type, e); }
          if (answered) return;
        }
        reply(undefined);
      });
    },
  };

  // ---------- alarms ----------
  const alarms = new Map();
  const alarmListeners = [];
  const alarmApi = {
    create(name, info = {}) {
      alarmApi.clear(name);
      const token = {};
      alarms.set(name, token);
      const period = (info.periodInMinutes || 0) * 60000;
      const delay = (info.delayInMinutes || info.periodInMinutes || 0) * 60000;
      const fire = () => {
        if (alarms.get(name) !== token || frozen) return; // alarm đã bị xoá / tạo lại, hoặc tab đã dừng
        alarmListeners.forEach((fn) => { try { fn({ name, scheduledTime: Date.now() }); } catch (e) { console.error(e); } });
      };
      token.timeout = setTimeout(() => {
        if (alarms.get(name) !== token) return;
        // Đăng ký lặp trước khi gọi listener: listener tạo lại / xoá alarm thì không bị ghi đè
        if (period) token.interval = setInterval(fire, Math.max(1000, period));
        else alarms.delete(name);
        if (period) fire();
        else if (!frozen) alarmListeners.forEach((fn) => { try { fn({ name, scheduledTime: Date.now() }); } catch (e) { console.error(e); } });
      }, Math.max(1000, delay));
    },
    clear(name, cb) {
      const t = alarms.get(name);
      if (t) { clearTimeout(t.timeout); clearInterval(t.interval); alarms.delete(name); }
      cb?.(!!t);
      return Promise.resolve(!!t);
    },
    onAlarm: { addListener(fn) { alarmListeners.push(fn); } },
  };

  // ---------- notifications · sidePanel · tabs · identity ----------
  const notifications = {
    create(id, opts, cb) {
      if (typeof id === 'object') { cb = opts; opts = id; id = 'sb-' + Date.now(); }
      notifyParent(opts.title, opts.message);
      cb?.(id);
    },
  };

  window.chrome = {
    storage: { local: storageLocal, onChanged: { addListener(fn) { changeListeners.push(fn); } } },
    runtime,
    alarms: alarmApi,
    notifications,
    sidePanel: { setPanelBehavior: () => Promise.resolve() },
    tabs: { create({ url }) { window.open(url, '_blank', 'noopener'); return Promise.resolve(); } },
    identity: {
      getRedirectURL: () => BASE + 'oauth.html',
      launchWebAuthFlow: () => Promise.reject(new Error('Đăng nhập Supabase chưa hỗ trợ trong Comfy Studio — dự án đã tự lưu trên Drive; dùng Xuất / Nhập (.storyboard.json) để chuyển máy')),
    },
  };
})();
