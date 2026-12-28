// File asset là chuỗi: đường dẫn trong ComfyUI input ("a.png") hoặc URL (https:, data:).
// Mỗi engine cần file ở chỗ của nó; planMaterialize cho biết file nào đã sẵn sàng, file nào phải chuyển.

export const isRemote = (file) => /^(https?:|data:)/i.test(String(file ?? ''));
const isData = (file) => /^data:/i.test(String(file ?? ''));

/**
 * Khoá cache cho một file đã chuyển. File ComfyUI và file đã upload vào ComfyUI gắn với từng server
 * (Colab đổi phiên là mất input), URL công khai dùng thẳng. data: không cache (quá lớn).
 */
export function cacheKey(target, file, base) {
  if (isData(file)) return null;
  if (target === 'comfy') return `${base}|${file}`;
  return isRemote(file) ? file : `${base}|${file}`;
}

/**
 * target 'comfy': cần đường dẫn trong input (URL -> tải về rồi upload).
 * target 'plenx': cần URL công khai https (file ComfyUI / data: -> upload PlenX).
 * inputs (Set, tuỳ chọn): file đang có trên ComfyUI — đường dẫn cache không còn thì upload lại.
 * Trả { resolved: {file: ref}, pending: [file] }.
 */
export function planMaterialize(files, target, cache = {}, { base = '', inputs } = {}) {
  const resolved = {};
  const pending = [];
  const c = cache[target] || {};
  for (const f of [...new Set(files)]) {
    const key = cacheKey(target, f, base);
    const hit = key && c[key];
    if (hit && !(target === 'comfy' && inputs && !inputs.has(hit))) resolved[f] = hit;
    else if (target === 'comfy' && !isRemote(f)) resolved[f] = f;
    else if (target === 'plenx' && isRemote(f) && !isData(f)) resolved[f] = f;
    else pending.push(f);
  }
  return { resolved, pending };
}

const MIME_EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav' };

/** Đuôi file khi lưu: theo đuôi trong URL, rồi theo MIME, cuối cùng fallback (CDN hay trả octet-stream). */
export function extFor(url, mime, fallback = 'png') {
  const s = String(url ?? '');
  if (isData(s)) return MIME_EXT[s.slice(5).split(/[;,]/)[0]] || fallback;
  const m = s.split(/[?#]/)[0].match(/\.([a-z0-9]{2,5})$/i);
  if (m) return m[1].toLowerCase();
  return MIME_EXT[String(mime || '').split(';')[0]] || fallback;
}

/** Tên ngắn để hiển thị. */
export function fileLabel(file) {
  const s = String(file ?? '');
  if (isData(s)) return 'ảnh AI (chưa lưu)';
  if (/^https?:/i.test(s)) {
    try { return decodeURIComponent(new URL(s).pathname.split('/').pop()) || s; } catch { return s; }
  }
  return s;
}
