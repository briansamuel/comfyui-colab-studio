// LoRA viết thẳng trong prompt theo cú pháp A1111: <lora:tên> hoặc <lora:tên:độ_mạnh>.
// Tag được gỡ khỏi chữ gửi cho model; tên khớp với danh sách LoRA trên server (không cần thư mục / đuôi file).

const TAG = /<lora:([^:>]+)(?::\s*(-?\d*\.?\d+))?(?::[^>]*)?>/gi;
const EXT = /\.(safetensors|ckpt|pt|bin)$/i;
const base = (n) => String(n).split('/').pop().replace(EXT, '').toLowerCase();
const full = (n) => String(n).replace(EXT, '').toLowerCase();

/** Tên LoRA trên server ứng với tên gõ trong prompt; null nếu không có. */
export function resolveLoraName(name, available) {
  const want = String(name).trim();
  return available.find((n) => n === want)
    || available.find((n) => n.toLowerCase() === want.toLowerCase())
    || available.find((n) => full(n) === full(want))
    || available.find((n) => base(n) === base(want))
    || null;
}

/**
 * Tách tag LoRA khỏi prompt. available: danh sách LoRA trên server (null = không đối chiếu, giữ tên và thêm .safetensors).
 * Trả { text, loras: [{ name, strength, enabled }], unknown: [tên không có trên server] }.
 */
export function parseLoraTags(text, available = null) {
  const src = String(text ?? '');
  const found = [...src.matchAll(TAG)];
  if (!found.length) return { text: src, loras: [], unknown: [] };
  const loras = [];
  const unknown = [];
  for (const [, rawName, w] of found) {
    const typed = rawName.trim();
    const name = available ? resolveLoraName(typed, available) : (EXT.test(typed) ? typed : `${typed}.safetensors`);
    if (!name) { if (!unknown.includes(typed)) unknown.push(typed); continue; }
    const strength = w === undefined ? 1 : Number(w);
    const at = loras.findIndex((l) => l.name === name);
    const l = { name, strength: Number.isFinite(strength) ? strength : 1, enabled: true };
    if (at >= 0) loras[at] = l;
    else loras.push(l);
  }
  const cleaned = src.replace(TAG, '')
    .replace(/[ \t]+([,.;:!?])/g, '$1')
    .replace(/[ \t]{2,}/g, ' ')
    .split('\n').map((line) => line.trim()).join('\n')
    .trim();
  return { text: cleaned, loras, unknown };
}

/** Gộp LoRA chọn sẵn với LoRA trong prompt: cùng tên thì lấy độ mạnh trong prompt; LoRA mới nối vào sau. */
export function mergeLoras(picked = [], fromPrompt = []) {
  const out = picked.map((l) => ({ ...l }));
  for (const l of fromPrompt) {
    const at = out.findIndex((x) => x.name === l.name);
    if (at >= 0) out[at] = { ...out[at], ...l };
    else out.push({ ...l });
  }
  return out;
}
