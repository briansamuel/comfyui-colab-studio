// Đánh số tham chiếu cho một cảnh và dựng prompt thực gửi đi.
// Thứ tự: theo danh sách tham chiếu của cảnh (thứ tự tick, sắp lại được); mục chỉ nhắc trong prompt chung đứng sau.
// @tên trong prompt chỉ được thay bằng tag, không quyết định số.
import { MAX_AUDIOS, MAX_IMAGES } from './model.js';
import { listMentions, mapMentions, nameKey } from './mentions.js';
import { checkBeats, expandTemplate, orderRefs } from './template.js';

const RAW_TAG = /<(Picture|Audio) (\d+)>/g;

export function resolveScene(project, scene) {
  const errors = [];
  const warnings = [];
  const byKey = new Map(project.items.map((i) => [nameKey(i.name), i]));
  const groupKind = new Map(project.groups.map((g) => [g.id, g.kind]));

  // 1–2. Mục nhắc trong prompt chung (luôn có mặt) + mục tick, sắp theo thứ tự đánh số.
  const { items: ordered, autoItemIds, unknown } = orderRefs(project, scene);
  for (const n of unknown) errors.push({ code: 'UNKNOWN_NAME', message: `@${n} (trong prompt chung) không có trong kho` });
  const fileIdx = new Map(scene.refs.map((r) => [r.itemId, r.fileIdx]));
  // Mẫu prompt: thân cảnh dựng từ vai trò tham chiếu, luật, khung hình, hành động, diễn biến.
  const tpl = scene.tpl?.enabled ? scene.tpl : null;
  const body = tpl ? expandTemplate(project, scene) : scene.prompt;

  const images = [];
  const audios = [];
  const tagOf = new Map();
  for (const it of ordered) {
    const file = it.files[fileIdx.get(it.id) ?? 0] ?? it.files[0];
    if (!file) errors.push({ code: 'ITEM_NO_FILE', message: `@${it.name} chưa có file nào` });
    const list = groupKind.get(it.groupId) === 'audio' ? audios : images;
    list.push({ itemId: it.id, name: it.name, file: file ?? null });
    tagOf.set(it.id, list === audios ? `<Audio ${audios.length}>` : `<Picture ${images.length}>`);
  }
  if (images.length > MAX_IMAGES) errors.push({ code: 'TOO_MANY_IMAGES', message: `${images.length} ảnh tham chiếu, tối đa ${MAX_IMAGES}` });
  if (audios.length > MAX_AUDIOS) errors.push({ code: 'TOO_MANY_AUDIOS', message: `${audios.length} audio tham chiếu, tối đa ${MAX_AUDIOS}` });

  // 3. Kiểm tra @tên trong prompt cảnh.
  const mentioned = new Set(autoItemIds);
  for (const n of listMentions(body)) {
    const it = byKey.get(nameKey(n));
    if (!it) errors.push({ code: 'UNKNOWN_NAME', message: `@${n} không có trong kho` });
    else if (!tagOf.has(it.id)) errors.push({ code: 'NOT_TICKED', message: `@${it.name} chưa được tick trong cảnh này`, itemId: it.id });
    else mentioned.add(it.id);
  }
  for (const it of ordered) {
    if (!mentioned.has(it.id)) warnings.push({ code: 'TICKED_NOT_MENTIONED', message: `@${it.name} được tick nhưng prompt không nhắc tới` });
  }

  // 4. Tag viết tay.
  if (/<(Picture|Audio) \d+>/.test(mapMentions(project.prefix, () => ''))) {
    warnings.push({ code: 'RAW_TAG_IN_PREFIX', message: 'Prompt chung có <Picture N>/<Audio N> viết tay — số có thể lệch giữa các cảnh, nên đổi sang @tên' });
  }
  for (const text of [project.prefix, body]) {
    for (const [tag, kind, n] of String(text ?? '').matchAll(RAW_TAG)) {
      const max = kind === 'Picture' ? images.length : audios.length;
      if (Number(n) < 1 || Number(n) > max) errors.push({ code: 'RAW_TAG_OUT_OF_RANGE', message: `${tag} vượt quá số ${kind === 'Picture' ? 'ảnh' : 'audio'} tham chiếu (${max})` });
    }
  }

  // 5. Prompt thực gửi đi.
  const sub = (text) => mapMentions(text, (n) => {
    const it = byKey.get(nameKey(n));
    return it ? tagOf.get(it.id) : null;
  });
  if (tpl) {
    for (const e of checkBeats(tpl.beats, Number(scene.durationSec) || 0)) (e.code === 'BEATS_OVER' ? errors : warnings).push(e);
    const isChar = (it) => /char|nhân vật/i.test(project.groups.find((g) => g.id === it.groupId)?.name || '');
    if (!ordered.some(isChar)) warnings.push({ code: 'NO_CHARACTER_REF', message: 'Mẫu prompt: cảnh chưa có ảnh nhân vật nào làm tham chiếu' });
  }
  const prompt = [sub(project.prefix), sub(body)].filter((s) => s.trim()).join('\n\n');
  if (!prompt.trim()) errors.unshift({ code: 'EMPTY_PROMPT', message: 'Prompt đang trống' });

  const table = [...images, ...audios].map((x) => ({ tag: tagOf.get(x.itemId), name: x.name, file: x.file }));
  return { images, audios, prompt, table, autoItemIds, errors, warnings };
}
