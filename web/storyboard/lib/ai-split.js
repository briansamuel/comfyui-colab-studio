// AI tách cảnh: dựng prompt cho LLM, đọc JSON trả về, áp vào dự án.
import { DURATION_MAX, DURATION_MIN } from './model.js';
import { listMentions, nameKey } from './mentions.js';
import { applyOp } from './ops.js';

const GROUPS = [
  ['characters', 'Character', 'image'],
  ['backgrounds', 'Background', 'image'],
  ['assets', 'Asset', 'image'],
  ['voices', 'Voice', 'audio'],
];

export function buildSplitMessages(script, { sceneCount = 8, aspect = '16:9', durationSec = 8 } = {}) {
  const system = [
    'You are a film director and storyboard artist. Split the user\'s script into shots for an AI video model.',
    'Reply with ONE JSON object only, no prose, exactly this shape:',
    '{"characters":[{"name","note","look"}],"backgrounds":[{"name","note","look"}],"assets":[{"name","note","look"}],',
    '"scenes":[{"title","prompt","durationSec"}]}',
    'Rules:',
    '- name: short, NO spaces (PascalCase, keep Vietnamese letters), unique across all lists.',
    '- note: short description in Vietnamese. look: detailed English visual description for an image generator.',
    '- scene.title in Vietnamese; scene.prompt in English, cinematic (shot size, camera move, action, light),',
    '  and mention every character/background/asset it uses as @name (exactly the name above).',
    `- durationSec between ${DURATION_MIN} and ${DURATION_MAX}.`,
  ].join('\n');
  const user = `Số cảnh mong muốn: ${sceneCount}. Tỉ lệ khung: ${aspect}. Thời lượng gợi ý mỗi cảnh: ${durationSec} giây.\n\nKịch bản:\n${script}`;
  return [{ role: 'system', content: system }, { role: 'user', content: user }];
}

/** Đoạn {...} cân bằng bắt đầu ở vị trí i (bỏ qua ngoặc trong chuỗi JSON). */
function balancedAt(s, i) {
  let depth = 0;
  let inStr = false;
  for (let k = i; k < s.length; k++) {
    const ch = s[k];
    if (inStr) {
      if (ch === '\\') k++;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return s.slice(i, k + 1);
  }
  return null;
}

function extractJson(text) {
  const s = String(text ?? '');
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  for (const body of fenced ? [fenced[1], s] : [s]) {
    for (let i = body.indexOf('{'); i >= 0; i = body.indexOf('{', i + 1)) {
      const chunk = balancedAt(body, i);
      if (!chunk) continue;
      try {
        const data = JSON.parse(chunk);
        if (data && typeof data === 'object' && !Array.isArray(data)) return data;
      } catch { /* thử dấu { kế tiếp */ }
    }
  }
  throw new Error('AI trả lời nhưng không đọc được JSON danh sách cảnh');
}

/** "Quán Cà Phê" -> "QuánCàPhê": bỏ ký tự không hợp lệ cho @tên. */
const toName = (raw) => String(raw ?? '').normalize('NFC').replace(/[^\p{L}\p{N}_-]+/gu, '') || 'Muc';
const clampDur = (v) => Math.min(DURATION_MAX, Math.max(DURATION_MIN, Math.round(Number(v) || 8)));
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function parseSplit(text) {
  const data = extractJson(text);
  const taken = new Set();
  const rename = []; // [tên gốc có dấu cách, tên cuối]
  const out = {};
  for (const [key] of GROUPS) {
    out[key] = (Array.isArray(data[key]) ? data[key] : []).map((x) => {
      const raw = String(x?.name ?? '').normalize('NFC').trim();
      let name = toName(raw);
      const base = name;
      for (let n = 2; taken.has(nameKey(name)); n++) name = base + n;
      taken.add(nameKey(name));
      if (raw && raw !== name) rename.push([raw, name]);
      return { name, note: String(x?.note ?? ''), look: String(x?.look ?? '') };
    });
  }
  rename.sort((a, b) => b[0].length - a[0].length);
  out.scenes = (Array.isArray(data.scenes) ? data.scenes : []).map((s) => {
    let prompt = String(s?.prompt ?? '').normalize('NFC');
    for (const [raw, name] of rename) prompt = prompt.replace(new RegExp('@' + escRe(raw), 'g'), '@' + name);
    return { title: String(s?.title ?? ''), prompt, durationSec: clampDur(s?.durationSec) };
  });
  return out;
}

/** Áp kết quả tách cảnh vào dự án. Mục trùng tên với kho hiện có thì dùng lại. */
export function applySplit(project, split) {
  let p = project;
  const newItemIds = [];
  for (const [key, groupName, kind] of GROUPS) {
    const list = split[key] || [];
    if (!list.length) continue;
    let g = p.groups.find((x) => nameKey(x.name) === nameKey(groupName));
    if (!g) {
      p = applyOp(p, { type: 'group.add', name: groupName, kind });
      g = p.groups[p.groups.length - 1];
    }
    for (const it of list) {
      if (p.items.some((i) => nameKey(i.name) === nameKey(it.name))) continue;
      p = applyOp(p, { type: 'item.add', groupId: g.id, name: it.name, note: it.note, look: it.look });
      newItemIds.push(p.items[p.items.length - 1].id);
    }
  }
  const byKey = new Map(p.items.map((i) => [nameKey(i.name), i.id]));
  for (const s of split.scenes || []) {
    p = applyOp(p, { type: 'scene.add' });
    const id = p.scenes[p.scenes.length - 1].id;
    p = applyOp(p, { type: 'scene.update', id, patch: { title: s.title, prompt: s.prompt, durationSec: s.durationSec } });
    const ticked = new Set();
    for (const n of listMentions(s.prompt)) {
      const itemId = byKey.get(nameKey(n));
      if (itemId && !ticked.has(itemId)) {
        ticked.add(itemId);
        p = applyOp(p, { type: 'scene.toggleRef', id, itemId });
      }
    }
  }
  return { project: p, newItemIds };
}
