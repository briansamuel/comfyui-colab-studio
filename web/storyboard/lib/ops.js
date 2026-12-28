// Mọi thay đổi dữ liệu dự án đi qua applyOp: trả bản mới, không sửa bản cũ.
import { NAME_RE, makeGroup, makeItem, makeScene } from './model.js';
import { mapMentions, nameKey } from './mentions.js';
import { uid } from './util.js';

const PROJECT_KEYS = ['name', 'prefix', 'defaults', 'template', 'tplRules'];

function need(x, msg) {
  if (!x) throw new Error(msg);
  return x;
}

function moveTo(arr, id, toIndex) {
  const from = arr.findIndex((x) => x.id === id);
  need(from >= 0, 'Không tìm thấy mục cần di chuyển');
  const [el] = arr.splice(from, 1);
  arr.splice(Math.max(0, Math.min(arr.length, toIndex)), 0, el);
}

function checkName(p, name, selfId) {
  need(NAME_RE.test(name || ''), `Tên "${name}" không hợp lệ: chỉ dùng chữ, số, _ hoặc -, không có dấu cách`);
  const k = nameKey(name);
  need(!p.items.some((i) => i.id !== selfId && nameKey(i.name) === k), `Tên "${name}" đã có trong kho`);
}

const isDone = (s, takeId) => s.takes.find((t) => t.id === takeId)?.status === 'done';

const findScene = (p, id) => need(p.scenes.find((s) => s.id === id), 'Không tìm thấy cảnh');
const findTake = (s, id) => need(s.takes.find((t) => t.id === id), 'Không tìm thấy bản clip');

export function applyOp(project, op) {
  const p = structuredClone(project);
  switch (op.type) {
    case 'project.update':
      for (const k of PROJECT_KEYS) if (k in op.patch) p[k] = op.patch[k];
      break;

    case 'group.add':
      p.groups.push(makeGroup(need(op.name?.trim(), 'Nhóm cần có tên'), op.kind === 'audio' ? 'audio' : 'image'));
      break;
    case 'group.update':
      need(p.groups.find((g) => g.id === op.id), 'Không tìm thấy nhóm').name = need(op.name?.trim(), 'Nhóm cần có tên');
      break;
    case 'group.remove':
      need(!p.items.some((i) => i.groupId === op.id), 'Nhóm còn mục, hãy xoá hoặc chuyển mục trước');
      p.groups = p.groups.filter((g) => g.id !== op.id);
      break;
    case 'group.move':
      moveTo(p.groups, op.id, op.toIndex);
      break;

    case 'item.add': {
      need(p.groups.some((g) => g.id === op.groupId), 'Không tìm thấy nhóm');
      const name = String(op.name ?? '').normalize('NFC');
      checkName(p, name);
      const it = makeItem(op.groupId, name);
      it.note = op.note ?? '';
      it.look = op.look ?? ''; // mô tả ngoại hình (tiếng Anh) để AI tạo ảnh
      it.files = [...(op.files ?? [])];
      p.items.push(it);
      break;
    }
    case 'item.update': {
      const it = need(p.items.find((i) => i.id === op.id), 'Không tìm thấy mục');
      const patch = { ...op.patch };
      if ('name' in patch) patch.name = String(patch.name ?? '').normalize('NFC');
      if ('name' in patch && patch.name !== it.name) {
        checkName(p, patch.name, it.id);
        const old = nameKey(it.name);
        const rename = (text) => mapMentions(text, (n) => (nameKey(n) === old ? '@' + patch.name : null));
        p.prefix = rename(p.prefix);
        for (const s of p.scenes) s.prompt = rename(s.prompt);
        it.name = patch.name;
      }
      for (const k of ['note', 'look', 'outfit', 'role', 'files', 'groupId', 'aiStatus', 'aiError', 'aiStartedAt', 'sheet']) if (k in patch) it[k] = patch[k];
      break;
    }
    case 'item.remove':
      p.items = p.items.filter((i) => i.id !== op.id);
      for (const s of p.scenes) s.refs = s.refs.filter((r) => r.itemId !== op.id);
      break;

    case 'scene.add': {
      const s = makeScene(p);
      const at = op.afterId ? p.scenes.findIndex((x) => x.id === op.afterId) + 1 : p.scenes.length;
      p.scenes.splice(at || p.scenes.length, 0, s);
      break;
    }
    case 'scene.update':
      Object.assign(findScene(p, op.id), op.patch);
      break;
    case 'scene.remove':
      p.scenes = p.scenes.filter((s) => s.id !== op.id);
      break;
    case 'scene.move':
      moveTo(p.scenes, op.id, op.toIndex);
      break;
    case 'scene.duplicate': {
      const i = p.scenes.findIndex((s) => s.id === op.id);
      need(i >= 0, 'Không tìm thấy cảnh');
      const copy = { ...structuredClone(p.scenes[i]), id: uid(), takes: [], selectedTakeId: null, pinnedTake: false };
      p.scenes.splice(i + 1, 0, copy);
      break;
    }
    case 'scene.toggleRef': {
      const s = findScene(p, op.id);
      const has = s.refs.some((r) => r.itemId === op.itemId);
      s.refs = has ? s.refs.filter((r) => r.itemId !== op.itemId) : [...s.refs, { itemId: op.itemId, fileIdx: 0 }];
      break;
    }
    case 'scene.setRefOrder': {
      // itemIds: thứ tự mới; giữ biến thể đã chọn; mục chưa có trong refs (vd. từ prompt chung) được thêm vào.
      const s = findScene(p, op.id);
      const old = new Map(s.refs.map((r) => [r.itemId, r]));
      const ids = [...new Set(op.itemIds)].filter((id) => p.items.some((i) => i.id === id));
      s.refs = [...ids.map((id) => old.get(id) || { itemId: id, fileIdx: 0 }), ...s.refs.filter((r) => !ids.includes(r.itemId))];
      break;
    }
    case 'scene.setRefFile': {
      const s = findScene(p, op.id);
      const r = s.refs.find((x) => x.itemId === op.itemId);
      if (r) r.fileIdx = op.fileIdx;
      else s.refs.push({ itemId: op.itemId, fileIdx: op.fileIdx });
      break;
    }

    case 'take.add': {
      const s = findScene(p, op.sceneId);
      s.takes.push(op.take);
      s.pinnedTake = false;
      // Giữ bản đã xong đang dùng cho phim cho tới khi bản mới chạy xong.
      if (!isDone(s, s.selectedTakeId)) s.selectedTakeId = op.take.id;
      break;
    }
    case 'take.update': {
      const s = findScene(p, op.sceneId);
      const t = findTake(s, op.takeId);
      Object.assign(t, op.patch);
      if (op.patch.status === 'done' && !s.pinnedTake) s.selectedTakeId = t.id;
      break;
    }
    case 'take.select':
      findTake(findScene(p, op.sceneId), op.takeId);
      Object.assign(findScene(p, op.sceneId), { selectedTakeId: op.takeId, pinnedTake: true });
      break;
    case 'take.remove': {
      const s = findScene(p, op.sceneId);
      s.takes = s.takes.filter((t) => t.id !== op.takeId);
      if (s.selectedTakeId === op.takeId) {
        const last = [...s.takes].reverse().find((t) => t.status === 'done');
        s.selectedTakeId = last?.id ?? null;
        s.pinnedTake = false;
      }
      break;
    }

    case 'film.add':
      p.films.push(op.film);
      break;
    case 'film.update':
      Object.assign(need(p.films.find((f) => f.id === op.id), 'Không tìm thấy phim'), op.patch);
      break;

    default:
      throw new Error(`Thao tác không hỗ trợ: ${op.type}`);
  }
  p.updatedAt = Date.now();
  return p;
}
