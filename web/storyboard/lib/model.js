// Mô hình dữ liệu dự án phim: hằng số + factory.
import { uid } from './util.js';

export const MAX_IMAGES = 9;
export const MAX_AUDIOS = 3;
export const DURATION_MIN = 5;
export const DURATION_MAX = 15;
export const ASPECTS = [
  '1:1 (Square)',
  '2:3 (Portrait Photo)',
  '3:2 (Photo)',
  '3:4 (Portrait Standard)',
  '4:3 (Standard)',
  '9:16 (Portrait Widescreen)',
  '16:9 (Widescreen)',
  '21:9 (Ultrawide)',
];
/** Tên mục kho: dùng làm @tên trong prompt nên không có dấu cách. */
export const NAME_RE = /^[\p{L}\p{N}_-]+$/u;
/** Megapixel cho ResolutionSelector của MiniMax H3 (1.0 MP ≈ 1024×1024). */
export const MEGAPIXELS = [0.4, 0.6, 0.8, 1, 1.2, 1.5, 2];

/** Kích thước khung mà ResolutionSelector sẽ tạo (làm tròn bội 32). */
export function resolutionFor(aspect, megapixels, multiple = 32) {
  const [a, b] = String(aspect || '1:1').split(' ')[0].split(':').map(Number);
  const px = (Number(megapixels) || 0.8) * 1024 * 1024;
  const round = (v) => Math.max(multiple, Math.round(v / multiple) * multiple);
  return { w: round(Math.sqrt((px * a) / b)), h: round(Math.sqrt((px * b) / a)) };
}

export const DEFAULT_GROUPS = [
  ['Character', 'image'],
  ['Background', 'image'],
  ['Asset', 'image'],
  ['Voice', 'audio'],
];

export const makeGroup = (name, kind = 'image') => ({ id: uid(), name, kind });

export const makeItem = (groupId, name) => ({ id: uid(), groupId, name, note: '', files: [] });

export function makeProject(name) {
  const now = Date.now();
  return {
    id: uid(),
    name,
    version: 1,
    groups: DEFAULT_GROUPS.map(([n, k]) => makeGroup(n, k)),
    items: [],
    prefix: '',
    defaults: { aspect: '9:16 (Portrait Widescreen)', durationSec: 12, refImageSize: 'max', lightning: false, engine: 'comfy', megapixels: 0.8 },
    template: null,
    scenes: [],
    films: [],
    createdAt: now,
    updatedAt: now,
  };
}

export function makeScene(project) {
  const d = project.defaults;
  return {
    id: uid(),
    title: '',
    prompt: '',
    refs: [],
    loras: [],
    durationSec: d.durationSec,
    aspect: d.aspect,
    seedMode: 'random',
    seed: null,
    lightning: d.lightning,
    engine: d.engine || 'comfy', // 'comfy' (MiniMax H3 trên Colab) | 'plenx'
    megapixels: d.megapixels ?? 0.8, // độ phân giải H3
    plenxResolution: null, // '720p' | '1080p'; null = theo cài đặt PlenX
    refImageSize: null, // 'max' | 'match'; null = theo dự án
    takes: [],
    selectedTakeId: null,
    pinnedTake: false,
  };
}

export const makeTake = (job, seed) => ({
  id: uid(),
  promptId: null,
  status: 'queued',
  progress: 0,
  seed,
  job,
  file: null,
  error: null,
  createdAt: Date.now(),
});
