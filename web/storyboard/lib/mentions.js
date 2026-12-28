// Quét @tên trong prompt. Phần nằm trong thẻ <…> (vd <Subject 1>, <d>) giữ nguyên.

const TAG_SPLIT = /(<[^<>]*>)/;
const MENTION = /@([\p{L}\p{N}_-]+)/gu;

/** Khoá so sánh tên: NFC + chữ thường kiểu tiếng Việt. */
export const nameKey = (s) => String(s ?? '').normalize('NFC').toLocaleLowerCase('vi');

/** Thay từng @tên bằng fn(name); fn trả null/undefined thì giữ nguyên. */
export function mapMentions(text, fn) {
  // NFC trước: chữ Việt dạng tổ hợp (Unikey "tổ hợp", văn bản dán) mới khớp nguyên token.
  return String(text ?? '').normalize('NFC')
    .split(TAG_SPLIT)
    .map((part, i) => (i % 2 ? part : part.replace(MENTION, (m, name) => fn(name) ?? m)))
    .join('');
}

/** Danh sách tên được nhắc, theo thứ tự xuất hiện (có thể trùng). */
export function listMentions(text) {
  const out = [];
  mapMentions(text, (name) => { out.push(name); return null; });
  return out;
}
