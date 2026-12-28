// Đồng bộ state với Supabase theo từng mục: dự án, cấu hình Studio, task Studio đã xong / lỗi, cài đặt chung.
// Không gửi API key, cache media, clientId. Mục máy này đang sửa (chưa đẩy) thắng bản kéo về rồi được đẩy lên.

const FINAL = new Set(['done', 'error']);
const STUDIO_MAX = 50;
const clone = (v) => JSON.parse(JSON.stringify(v));

/** JSON có thứ tự khoá cố định -> băm FNV-1a (so khớp thay đổi). */
function stable(v) {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}
export function hashOf(v) {
  const s = stable(v);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(36)}:${s.length}`;
}

/** Cài đặt dùng chung giữa các máy (bỏ API key, cache media, clientId). */
export function publicSettings(settings, server) {
  const s = clone(settings || {});
  for (const p of Object.values(s.providers || {})) delete p.key;
  delete s.media;
  s.server = { base: server?.base || '' };
  return s;
}

/** state -> Map 'kind:id' -> { kind, id, data }. */
export function collectItems(st) {
  const m = new Map();
  const put = (kind, id, data) => m.set(`${kind}:${id}`, { kind, id: String(id), data });
  for (const p of st.projects || []) put('project', p.id, p);
  for (const p of st.studio?.presets || []) put('preset', p.id, p);
  for (const t of st.studio?.history || []) if (FINAL.has(t.status)) put('studio_task', t.id, t);
  put('settings', 'main', publicSettings(st.settings, st.server));
  return m;
}

/** Mục đổi so với lần đồng bộ trước -> dòng cần upsert; mục đã mất -> dòng deleted. synced: { 'kind:id': hash }. */
export function planPush(items, synced = {}) {
  const rows = [];
  const next = { ...synced };
  for (const [key, it] of items) {
    const h = hashOf(it.data);
    if (synced[key] === h) continue;
    rows.push({ kind: it.kind, id: it.id, data: it.data, deleted: false });
    next[key] = h;
  }
  for (const key of Object.keys(synced)) {
    if (items.has(key)) continue;
    const [kind, ...rest] = key.split(':');
    rows.push({ kind, id: rest.join(':'), data: {}, deleted: true });
    delete next[key];
  }
  return { rows, synced: next };
}

/** Áp các dòng kéo về lên state (bản sao). Trả { state, synced, changed }. */
export function applyPull(st, rows, synced = {}) {
  const s = clone(st);
  s.studio = s.studio || { history: [], presets: [] };
  const local = collectItems(st);
  const next = { ...synced };
  let changed = false;
  const listOf = { project: () => s.projects, preset: () => s.studio.presets, studio_task: () => s.studio.history };
  for (const r of rows) {
    const key = `${r.kind}:${r.id}`;
    const mine = local.get(key);
    // Dòng của chính máy này vừa đẩy (hoặc không đổi gì): bỏ qua.
    if (!r.deleted && synced[key] !== undefined && synced[key] === hashOf(r.data) && mine && hashOf(mine.data) === synced[key]) continue;
    // Máy này đã sửa mục này mà chưa đẩy lên: giữ bản máy này (sẽ đẩy lên ở lượt sau).
    if (mine && synced[key] !== undefined && hashOf(mine.data) !== synced[key]) continue;
    if (r.kind === 'settings') {
      if (r.deleted) continue;
      const remote = r.data || {};
      const keep = s.settings || {};
      const providers = { ...(keep.providers || {}) };
      for (const [name, p] of Object.entries(remote.providers || {})) providers[name] = { ...(providers[name] || {}), ...p, key: providers[name]?.key || '' };
      s.settings = { ...keep, ...remote, providers, media: keep.media };
      delete s.settings.server;
      if (remote.server?.base !== undefined) s.server = { ...(s.server || {}), base: remote.server.base };
      next[key] = hashOf(publicSettings(s.settings, s.server));
      changed = true;
      continue;
    }
    const get = listOf[r.kind];
    if (!get) continue;
    const list = get();
    const at = list.findIndex((x) => String(x.id) === String(r.id));
    if (r.deleted) {
      if (at >= 0) { list.splice(at, 1); changed = true; }
      delete next[key];
      continue;
    }
    if (at >= 0) list[at] = clone(r.data);
    else list.unshift(clone(r.data));
    next[key] = hashOf(r.data);
    changed = true;
  }
  s.studio.history.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  s.studio.history = s.studio.history.slice(0, STUDIO_MAX);
  if (s.activeId && !s.projects.some((p) => p.id === s.activeId)) s.activeId = s.projects[0]?.id || null;
  return { state: s, synced: next, changed };
}
