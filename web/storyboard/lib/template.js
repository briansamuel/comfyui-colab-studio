// Mẫu prompt cảnh: vai trò từng ảnh tham chiếu, luật chung, khung hình, hành động, diễn biến theo mốc giây.
// Trang phục không mô tả bằng chữ — lấy từ ảnh tham chiếu.
import { listMentions, nameKey } from './mentions.js';

export const DEFAULT_RULES = '{aspect} video, {duration} seconds, native stereo audio. One continuous shot, no hard cut. No text or subtitles.';

const ROLES = {
  character: 'the exact face, hair, body, outfit and identity of this character only — ignore the background, location, lighting and pose of that picture. Keep the face unchanged, no face morph, no face mix',
  background: 'the location only — do not copy people from it',
  asset: 'this object only — keep its exact look',
  voice: 'the voice and sound only',
};

/** Vai trò mặc định của một mục theo nhóm. */
export function defaultRole(groupName, kind) {
  const k = String(groupName || '').toLowerCase();
  if (kind === 'audio') return ROLES.voice;
  return ROLES[k] || (k.includes('char') || k.includes('nhân') ? ROLES.character : ROLES.asset);
}

/**
 * Thứ tự các mục tham chiếu của cảnh — đúng thứ tự đánh số <Picture N> / <Audio N>:
 * theo nhóm trong kho; trong nhóm, mục nhắc trong prompt chung trước, rồi mục tick theo thứ tự tick.
 */
export function orderRefs(project, scene) {
  const byKey = new Map(project.items.map((i) => [nameKey(i.name), i]));
  const byId = new Map(project.items.map((i) => [i.id, i]));
  const autoItemIds = [];
  const unknown = [];
  for (const n of listMentions(project.prefix)) {
    const it = byKey.get(nameKey(n));
    if (!it) unknown.push(n);
    else if (!autoItemIds.includes(it.id)) autoItemIds.push(it.id);
  }
  // Thứ tự = thứ tự tham chiếu của cảnh (tick / người dùng sắp lại); mục chỉ có trong prompt chung đứng sau.
  const ids = [];
  for (const r of scene.refs) if (byId.has(r.itemId) && !ids.includes(r.itemId)) ids.push(r.itemId);
  for (const id of autoItemIds) if (!ids.includes(id)) ids.push(id);
  const items = ids.map((id) => byId.get(id));
  return { items, autoItemIds, unknown };
}

/** Văn bản cảnh dựng từ mẫu (vẫn dùng @tên; resolveScene đổi thành tag). */
export function expandTemplate(project, scene) {
  const tpl = scene.tpl || {};
  const { items } = orderRefs(project, scene);
  const roles = items.map((it) => {
    const g = project.groups.find((x) => x.id === it.groupId);
    return `Use @${it.name} as ${String(it.role || '').trim() || defaultRole(g?.name, g?.kind)}.`;
  });
  const rules = String(tpl.rules || project.tplRules || DEFAULT_RULES)
    .replaceAll('{aspect}', String(scene.aspect || '').split(' ')[0])
    .replaceAll('{duration}', String(scene.durationSec));
  const beats = (tpl.beats || []).filter((b) => String(b.text || '').trim())
    .map((b) => `${b.from}–${b.to}s: ${String(b.text).trim()}`);
  return [
    roles.join('\n'),
    rules,
    tpl.framing ? `Framing: ${String(tpl.framing).trim()}` : '',
    String(scene.prompt || '').trim(),
    beats.join('\n'),
  ].filter(Boolean).join('\n');
}

/** Mốc diễn biến: vượt thời lượng (lỗi), hở hoặc chồng nhau (cảnh báo). */
export function checkBeats(beats, durationSec) {
  const list = [...(beats || [])].map((b) => ({ from: Number(b.from) || 0, to: Number(b.to) || 0 })).sort((a, b) => a.from - b.from);
  const out = [];
  const add = (code, message) => { if (!out.some((e) => e.code === code)) out.push({ code, message }); };
  list.forEach((b, i) => {
    if (b.to > durationSec + 0.01) add('BEATS_OVER', `Mốc ${b.from}–${b.to}s vượt thời lượng cảnh (${durationSec}s)`);
    const prev = list[i - 1];
    if (prev && b.from > prev.to + 0.01) add('BEATS_GAP', `Hở giữa ${prev.to}s và ${b.from}s`);
    if (prev && b.from < prev.to - 0.01) add('BEATS_OVERLAP', `Mốc ${prev.from}–${prev.to}s và ${b.from}–${b.to}s chồng nhau`);
  });
  return out;
}
