// Supabase tối giản qua REST (không cần thư viện): đăng nhập Google (Auth), đọc / ghi bảng sb_items (PostgREST).
// Chỉ dùng publishable / anon key; quyền đọc ghi do RLS theo auth.uid().

const TABLE = 'sb_items';

/** Session từ URL quay về sau đăng nhập (#access_token=…&refresh_token=…&expires_in=…). */
export function sessionFromRedirect(url, now = Date.now()) {
  const hash = String(url).split('#')[1] || '';
  const q = new URLSearchParams(hash || String(url).split('?')[1] || '');
  if (q.get('error')) throw new Error(`Đăng nhập lỗi: ${q.get('error_description') || q.get('error')}`.replace(/\+/g, ' '));
  const accessToken = q.get('access_token');
  const refreshToken = q.get('refresh_token');
  if (!accessToken || !refreshToken) throw new Error('Đăng nhập không trả về token');
  return { accessToken, refreshToken, expiresAt: now + (Number(q.get('expires_in')) || 3600) * 1000 };
}

export class SupabaseClient {
  constructor(url, key, { fetch = (u, i) => globalThis.fetch(u, i) } = {}) {
    this.url = String(url || '').replace(/\/+$/, '');
    this.key = key;
    this._fetch = fetch;
  }

  authorizeUrl(redirectTo) {
    const u = new URL(`${this.url}/auth/v1/authorize`);
    u.searchParams.set('provider', 'google');
    u.searchParams.set('redirect_to', redirectTo);
    return u.toString();
  }

  async _req(path, { method = 'GET', token, body, headers = {} } = {}) {
    const res = await this._fetch(`${this.url}${path}`, {
      method,
      headers: {
        apikey: this.key,
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    if (!res.ok) {
      const msg = data?.message || data?.msg || data?.error_description || data?.error || text || res.statusText;
      throw new Error(`Supabase ${res.status}: ${String(msg).slice(0, 200)}`);
    }
    return data;
  }

  async refresh(refreshToken, now = Date.now()) {
    const d = await this._req('/auth/v1/token?grant_type=refresh_token', { method: 'POST', body: { refresh_token: refreshToken } });
    return { accessToken: d.access_token, refreshToken: d.refresh_token, expiresAt: now + (Number(d.expires_in) || 3600) * 1000 };
  }

  user(token) {
    return this._req('/auth/v1/user', { token });
  }

  logout(token) {
    return this._req('/auth/v1/logout', { method: 'POST', token }).catch(() => null);
  }

  /** Các dòng đổi sau `since` (ISO), cũ trước; since = null: tất cả. */
  pull(token, since) {
    const q = new URLSearchParams({ select: 'kind,id,data,deleted,updated_at', order: 'updated_at.asc' });
    if (since) q.set('updated_at', `gt.${since}`);
    return this._req(`/rest/v1/${TABLE}?${q}`, { token });
  }

  /** Ghi đè theo khoá (user_id, kind, id); user_id do server điền từ token. */
  upsert(token, rows, at = new Date().toISOString()) {
    if (!rows.length) return Promise.resolve(null);
    const body = rows.map((r) => ({ kind: r.kind, id: r.id, data: r.data, deleted: !!r.deleted, updated_at: at }));
    return this._req(`/rest/v1/${TABLE}?on_conflict=user_id,kind,id`, {
      method: 'POST', token, body, headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    });
  }
}
