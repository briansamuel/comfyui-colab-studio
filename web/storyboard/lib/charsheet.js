// Character Sheet: một ảnh nền trắng 4 cột (trước mặt, bên hông, phía sau, cận mặt),
// tạo bằng model ảnh của PlenX, hoặc Qwen Edit / Krea2 trên ComfyUI.

/** Khung sheet cho ComfyUI (~16:9, bội 16 — cỡ gốc 16:9 của Qwen-Image). */
export const SHEET_SIZE = { width: 1664, height: 928 };

/** Dùng khi chưa tải được danh sách model từ PlenX (thứ tự = ưu tiên). */
export const DEFAULT_SHEET_MODELS = [
  { id: 'gpt-image-2', name: 'GPT Image 2' },
  { id: 'gpt-image-2.5-flare', name: 'GPT Image 2.5 Flare' },
  { id: 'gpt-image-2.5-sunburst', name: 'GPT Image 2.5 Sunburst' },
];

/** Model ảnh của PlenX hợp cho sheet: GPT Image / Seedream có nhận ảnh tham chiếu (để giữ mặt). */
export function sheetModels(modelsJson) {
  const list = (modelsJson?.image_models || [])
    .filter((m) => m?.id && /gpt-image|seedream/i.test(m.id) && Number(m.max_references) > 0)
    .map((m) => ({ id: m.id, name: m.name || m.id }));
  if (!list.length) return DEFAULT_SHEET_MODELS;
  const rank = (id) => (/^gpt-image-2$/i.test(id) ? 0 : /gpt-image/i.test(id) ? 1 : 2);
  return list.sort((a, b) => rank(a.id) - rank(b.id) || a.id.localeCompare(b.id));
}

/**
 * hideFrontFace: cột 1 (trước mặt) và cột 2 (bên hông) là người KHÔNG ĐẦU — cả thân từ cổ tới chân, cùng cỡ
 * với cột 3, không phải ảnh bị cắt khung. Trang phục chép từ ảnh tham chiếu, trừ khi có `outfit`.
 * refLabel: tên ảnh tham chiếu trong prompt ('Picture 1' cho Qwen Edit); '' = không có ảnh (Krea2) —
 * khi đó nhân vật được tả bằng `look` và trang phục bằng `outfit`.
 */
export function buildSheetPrompt({ name, outfit, hideFrontFace = true, refLabel = 'the reference image', look = '' }) {
  const ref = refLabel;
  const wear = String(outfit || '').trim();
  const headless = (view) => `full-body ${view} view of the whole figure from the neck down to the feet, headless like a dress form — no head and no face, empty white space above the neck; the body is complete and not cropped by the frame`;
  const col1 = hideFrontFace
    ? `Column 1: ${headless('FRONT')}.`
    : 'Column 1: full-body FRONT view, standing straight, head to toe, including the head and face.';
  const col2 = hideFrontFace
    ? `Column 2: ${headless('SIDE (left profile)')}.`
    : 'Column 2: full-body SIDE view (left profile), standing straight, head to toe.';
  const who = name ? `the character "${name}", ` : '';
  const intro = ref
    ? `Professional character design reference sheet of ${who}the same person as in ${ref}; keep the identity, face and hairstyle exactly consistent.`
    : `Professional character design reference sheet of ${who}${String(look || '').trim() || 'one person'}; the same face and hairstyle in every column.`;
  let dress;
  if (wear) dress = `Outfit in every column: ${wear} — identical in all four columns${ref ? `; use ${ref} only for the face, hairstyle and body proportions` : ''}.`;
  else if (ref) dress = `The outfit must exactly copy ${ref}: the same garments, colors, patterns, fabric, fit, shoes and accessories — do not change, add or remove any clothing.`;
  else dress = 'The same outfit in all four columns.';
  return [
    intro,
    dress,
    'Layout: one wide image split into four columns side by side on a pure white background, even soft studio lighting, no shadows on the background.',
    'Column widths: columns 1–3 are narrow full-body panels, each about 20% of the image width; column 4 is about 40% of the image width — the face close-up is the largest panel, the face fills most of it.',
    col1,
    col2,
    hideFrontFace
      ? 'Column 3: full-body BACK view, standing straight, head to toe — unlike columns 1 and 2, this figure HAS its head: the back of the head and the hairstyle are clearly visible.'
      : 'Column 3: full-body BACK view, standing straight, head to toe.',
    'Column 4: large CLOSE-UP of the face, front view, from the top of the head to the collarbones, the face filling the panel width, neutral expression, sharp skin and eye detail.',
    'Columns 1–3 use the same scale and baseline: the neck and shoulders at the same height, feet aligned on the same line. Fully clothed, neutral relaxed pose, clean thin gaps between columns.',
    'No text, no labels, no watermark, no props, no other people.',
  ].join(' ');
}

/** Body cho POST /generate/image của PlenX. */
export function buildSheetBody({ prompt, refUrls = [], model, resolution = '2k' }) {
  const body = { prompt, model, aspect_ratio: '16:9', resolution };
  if (refUrls.length) body.references_urls = refUrls;
  return body;
}

/**
 * Prompt sheet cho Qwen Edit: ngắn, đánh số panel — Qwen bỏ qua prompt dài kiểu GPT Image (ra 5 cột, còn đầu).
 * "headless mannequin-style ... neck ends in a flat cut" là cách tả cho ra cột 1–2 không đầu ổn định nhất khi thử.
 */
export function buildQwenSheetPrompt({ outfit, hideFrontFace = true }) {
  const wear = String(outfit || '').trim();
  const panel1 = hideFrontFace
    ? 'Panel 1 (narrow): headless mannequin-style front view of her body, from the neck down to the bare feet, no head at all, blank white above the neck.'
    : 'Panel 1 (narrow): front view of her full body, head to bare feet.';
  const panel2 = hideFrontFace
    ? 'Panel 2 (narrow): headless mannequin-style side view of her body facing left, the neck ends in a flat cut exactly like panel 1, no head and no hair, blank white above the neck, neck to bare feet.'
    : 'Panel 2 (narrow): side view of her full body facing left, head to bare feet.';
  return [
    'Character turnaround sheet of the woman in Picture 1 on a pure white background, exactly four panels from left to right, no more.',
    panel1,
    panel2,
    'Panel 3 (narrow): back view of her full body with her head and hair.',
    'Panel 4 (wide, 40% of the image): large close-up portrait of her face.',
    wear ? `Outfit in every panel: ${wear}; use Picture 1 only for the face, hair and body.` : 'Same outfit, face and hair as Picture 1.',
    'Feet aligned on one baseline. No text.',
  ].join(' ');
}
