// Tiện ích chung, không đụng chrome.* để chạy được trong node --test.

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

/** Chuẩn hoá URL server: thêm https://, bỏ #hash, ?query và / cuối. */
export function normalizeBase(raw) {
  if (!raw) return '';
  let s = String(raw).trim();
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  s = s.replace(/[#?].*$/, '');
  return s.replace(/\/+$/, '');
}

/** Tên an toàn cho thư mục/file: bỏ dấu tiếng Việt, chỉ giữ [a-z0-9_]. */
export function slugify(s) {
  const out = String(s ?? '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
  return out || 'untitled';
}

/** "a/b/c.png" -> { subfolder: "a/b", filename: "c.png" } */
export function splitPath(p) {
  const s = String(p ?? '');
  const i = s.lastIndexOf('/');
  return i < 0 ? { subfolder: '', filename: s } : { subfolder: s.slice(0, i), filename: s.slice(i + 1) };
}

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
