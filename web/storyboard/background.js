import { applySplit, buildSplitMessages, parseSplit } from './lib/ai-split.js';
import { buildQwenSheetPrompt, buildSheetBody, buildSheetPrompt, sheetModels, SHEET_SIZE } from './lib/charsheet.js';
import { buildKrea2Prompt, buildQwen21Prompt, buildQwenEditPrompt, krea2Size } from './lib/imagegen.js';
import { ComfyClient, ComfyError, extractImageFiles, extractVideoFiles } from './lib/comfy-api.js';
import { applyPromptLoras, clipRef, extendJob, makeFilmJob, makeJob, reconcileTake, runnerPatch, validateJob } from './lib/job.js';
import { mergeLoras, parseLoraTags } from './lib/loratags.js';
import { cacheKey, extFor, isRemote, planMaterialize } from './lib/media.js';
import { makeProject, makeTake } from './lib/model.js';
import { applyOp } from './lib/ops.js';
import { buildVideoBody, PlenxClient, plenxFailure, plenxTimeout, reconcilePlenx } from './lib/plenx.js';
import { exportProject, importProject } from './lib/store.js';
import {
  buildStudioJob, makeStudioEntry, plenxStudioInfo, pushHistory, refTarget, resolveModel, sweepInterrupted, validateStudio,
} from './lib/studiogen.js';
import { SupabaseClient, sessionFromRedirect } from './lib/supabase.js';
import { applyPull, collectItems, planPush } from './lib/sync.js';
import { resolveScene } from './lib/tags.js';
import { normalizeBase, slugify, splitPath, uid } from './lib/util.js';
import { WiRouterClient } from './lib/wirouter.js';
import { buildConcatPrompt, buildLastFramePrompt, buildScenePrompt, FAST_H3_NODES, tuneFastTemplate } from './lib/workflow.js';

// ---------- Side panel: bấm icon để bật/tắt panel bên phải ----------
chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// ---------- Storage: background là nơi duy nhất ghi state ----------
const KEYS = ['server', 'projects', 'activeId', 'settings', 'studio'];
const ACTIVE = new Set(['queued', 'running']);
const LOST_RECHECK_MS = 24 * 3600 * 1000;
const DEFAULT_SETTINGS = {
  providers: {
    wirouter: { key: '', chatModel: 'gemini-3-flash', imageModel: 'gpt-image-2' },
    plenx: { key: '', videoModel: 'seedance-2.0', imageModel: '', sheetModel: 'gpt-image-2', sheetResolution: '2k', resolution: '720p', generateAudio: true, allowTunnelAudio: false },
  },
  // Phân vai: dịch vụ tạo ảnh asset, engine video mặc định cho dự án mới.
  roles: { image: 'wirouter', video: 'comfy', sheet: 'plenx' },
  // Cache file đã chuyển giữa các nơi lưu: comfy[url] = đường dẫn input, plenx[file] = URL PlenX.
  media: { comfy: {}, plenx: {} },
};

function withDefaults(s = {}) {
  const d = structuredClone(DEFAULT_SETTINGS);
  return {
    providers: {
      wirouter: { ...d.providers.wirouter, ...(s.providers?.wirouter || {}) },
      plenx: { ...d.providers.plenx, ...(s.providers?.plenx || {}) },
    },
    roles: { ...d.roles, ...(s.roles || {}) },
    media: { comfy: { ...(s.media?.comfy || {}) }, plenx: { ...(s.media?.plenx || {}) } },
  };
}

async function load() {
  const s = await chrome.storage.local.get(KEYS);
  return {
    server: s.server || { base: '', clientId: 'sb-' + uid() },
    projects: s.projects || [],
    activeId: s.activeId || null,
    settings: withDefaults(s.settings),
    studio: {
      history: Array.isArray(s.studio?.history) ? s.studio.history : [],
      presets: Array.isArray(s.studio?.presets) ? s.studio.presets : [],
    },
  };
}

let chain = Promise.resolve();
/** Tuần tự hoá mọi thay đổi state để panel và runner không ghi đè nhau. */
function mutate(fn) {
  const run = chain.then(async () => {
    const st = await load();
    const result = await fn(st);
    await chrome.storage.local.set(st);
    scheduleSync();
    return result;
  });
  chain = run.catch(() => {});
  return run;
}
/** Đọc state sau mọi thay đổi đang chờ (read-after-write). */
const read = () => chain.then(load);

const activeProject = (st) => {
  const p = st.projects.find((x) => x.id === st.activeId);
  if (!p) throw new Error('Chưa chọn dự án');
  return p;
};
const replaceProject = (st, p) => { st.projects = st.projects.map((x) => (x.id === p.id ? p : x)); };
const client = (st) => {
  if (!st.server.base) throw new Error('Chưa nhập link server ComfyUI');
  return new ComfyClient(st.server.base);
};

const wr = (st) => new WiRouterClient(st.settings.providers.wirouter.key);
const px = (st) => new PlenxClient(st.settings.providers.plenx.key);

// ---------- Chuyển file giữa ComfyUI input và PlenX ----------
async function fetchBlob(url, label = url) {
  let r;
  try {
    r = await fetch(url);
  } catch {
    throw new Error(`Không tải được "${String(label).slice(0, 80)}" — kiểm tra kết nối (ComfyUI / mạng)`);
  }
  if (!r.ok) throw new Error(`Không tải được "${String(label).slice(0, 80)}" (HTTP ${r.status})`);
  return r.blob();
}

const AUDIO_RE = /\.(mp3|wav|flac|ogg|m4a|aac|opus)$/i;

/** Giữ service worker sống trong các thao tác dài (AI, upload): Chrome tắt SW rảnh sau ~30 giây. */
async function keepAlive(fn) {
  const t = setInterval(() => chrome.runtime.getPlatformInfo(() => void chrome.runtime.lastError), 20000);
  try {
    return await fn();
  } finally {
    clearInterval(t);
  }
}

/**
 * Đưa các file tham chiếu sang nơi engine cần. target 'comfy' -> đường dẫn input; 'plenx' -> URL https.
 * Trả {file: ref}. Cache theo từng server ComfyUI (settings.media); inputs: file đang có trên ComfyUI.
 */
async function materialize(st, files, target, { inputs, noCache = false, fallbackExt = 'png' } = {}) {
  const base = st.server.base;
  const { resolved, pending } = planMaterialize(files, target, noCache ? {} : st.settings.media, { base, inputs });
  if (!pending.length) return resolved;
  const fresh = {};
  for (const f of pending) {
    if (target === 'comfy') {
      if (!base) throw new Error('Cần kết nối ComfyUI để lưu file vào thư mục input');
      const blob = await fetchBlob(f, isRemote(f) && !f.startsWith('data:') ? f : 'ảnh AI');
      fresh[f] = await client(st).upload(blob, `sb_${uid()}.${extFor(f, blob.type, fallbackExt)}`);
      continue;
    }
    if (!isRemote(f) && !base) throw new Error(`"${f}" chỉ có trên ComfyUI — cần kết nối ComfyUI để gửi sang PlenX`);
    const src = isRemote(f) ? f : client(st).viewUrl({ ...splitPath(f), type: 'input' });
    if (AUDIO_RE.test(f)) {
      // PlenX không nhận upload audio. Gửi link ComfyUI chỉ khi người dùng cho phép (link tunnel lộ cho bên thứ ba).
      if (!isRemote(f) && !st.settings.providers.plenx.allowTunnelAudio) {
        throw new Error(`PlenX không nhận upload audio ("${f}"). Bỏ @giọng khỏi cảnh, hoặc bật "Gửi link ComfyUI cho audio" ở Kết nối API`);
      }
      const ok = await fetch(src, { method: 'HEAD' }).then((r) => r.ok, () => false);
      if (!ok) throw new Error(`Không truy cập được audio "${f}" trên ComfyUI — kiểm tra kết nối`);
      resolved[f] = src;
      continue;
    }
    const blob = await fetchBlob(src, f.startsWith('data:') ? 'ảnh AI' : f);
    const media = blob.type.startsWith('video/') ? 'video' : 'image';
    const name = f.startsWith('data:') || isRemote(f) ? `ai_${uid()}.${extFor(f, blob.type, 'png')}` : splitPath(f).filename;
    fresh[f] = await px(st).uploadDirect(blob, name, media);
  }
  if (!noCache) {
    const entries = Object.entries(fresh).map(([f, ref]) => [cacheKey(target, f, base), ref]).filter(([k]) => k);
    if (entries.length) await mutate((s) => { Object.assign(s.settings.media[target], Object.fromEntries(entries)); });
  }
  return { ...resolved, ...fresh };
}

let bundledTemplate = null;
let fastTemplate = null;
const fastSupport = new Map(); // base → { at, api } (server có FastH3 + SelfLift không; hỏi lại sau 5 phút)
/**
 * Workflow H3 cho cảnh: workflow riêng của dự án, hoặc FastH3 Omni (8 bước + sparse attention + SelfLift)
 * khi server có đủ node và checkpoint, hoặc template ref2va cũ.
 */
async function templateOf(project, st) {
  if (project.template) return project.template;
  bundledTemplate ??= await fetch(chrome.runtime.getURL('templates/minimax_h3_ref2va.json')).then((r) => r.json());
  if (!st?.server?.base) return bundledTemplate;
  const base = st.server.base;
  let hit = fastSupport.get(base);
  if (!hit || Date.now() - hit.at > 300000) {
    let api = null;
    try {
      fastTemplate ??= await fetch(chrome.runtime.getURL('templates/fasth3_omni_ref2va.api.json')).then((r) => r.json());
      api = tuneFastTemplate(fastTemplate, await client(st).nodeInfo(FAST_H3_NODES));
    } catch { /* server không trả object_info: dùng template cũ */ }
    hit = { at: Date.now(), api };
    fastSupport.set(base, hit);
  }
  return hit.api || bundledTemplate;
}

/** Áp op lên đúng dự án theo id (runner dùng, không phụ thuộc dự án đang chọn). */
const opOn = (projectId, op) =>
  mutate((st) => {
    const p = st.projects.find((x) => x.id === projectId);
    if (p) replaceProject(st, applyOp(p, op));
  });

// ---------- Chạy cảnh ----------
let runLock = Promise.resolve();
/** Tuần tự hoá các lần bấm Chạy: lần sau thấy take lần trước vừa thêm, không gửi trùng. */
function runScenes(sceneIds) {
  const run = runLock.then(() => runScenesNow(sceneIds));
  runLock = run.catch(() => {});
  return run;
}

/** Danh sách file/LoRA trên ComfyUI, chỉ hỏi server khi có cảnh dùng ComfyUI. */
async function comfyLists(st) {
  const c = client(st);
  const [inputs, loras] = await Promise.all([c.listInputs(), c.listLoras()]);
  return { inputs: new Set([...inputs.images, ...inputs.audios]), loras: new Set(loras) };
}

async function queueComfy(st, project, job, server) {
  const fromPrompt = applyPromptLoras(job, [...server.loras]);
  if (fromPrompt.errors.length) return { errors: fromPrompt.errors };
  job = fromPrompt.job;
  const refs = await materialize(st, [...job.images, ...job.audios], 'comfy', { inputs: server.inputs });
  // Chỉ file vừa upload mới thêm vào danh sách hợp lệ (đường dẫn cache đã được kiểm với server).
  const fresh = Object.values(refs).filter((r) => !server.inputs.has(r));
  job = { ...job, images: job.images.map((f) => refs[f]), audios: job.audios.map((f) => refs[f]) };
  const errors = validateJob(job, { ...server, inputs: new Set([...server.inputs, ...fresh]) });
  if (errors.length) return { errors };
  const promptId = await client(st).queuePrompt(buildScenePrompt(await templateOf(project, st), job), st.server.clientId);
  return { take: { ...makeTake(job, job.seed), promptId, provider: 'comfy' } };
}

async function queuePlenx(st, job) {
  const p = st.settings.providers.plenx;
  if (!p.key) return { errors: [{ code: 'NO_KEY', message: 'Cảnh dùng PlenX nhưng chưa nhập API key (trang Kết nối API)' }] };
  // LoRA (chọn sẵn hoặc <lora:…> trong prompt) chỉ áp dụng cho ComfyUI
  job = { ...job, prompt: parseLoraTags(job.prompt).text, loras: [] };
  const urls = await materialize(st, [...job.images, ...job.audios], 'plenx');
  const taskId = await px(st).videoOmni(buildVideoBody(job, urls, { model: p.videoModel, resolution: p.resolution, generateAudio: p.generateAudio }));
  return { take: { ...makeTake(job, job.seed), promptId: taskId, provider: 'plenx' } };
}

async function runScenesNow(sceneIds) {
  const st = await read();
  const project = activeProject(st);
  const engineOf = (s) => s.engine || project.defaults.engine || 'comfy';
  const wanted = project.scenes.filter((s) => sceneIds.includes(s.id));
  let server = null;
  let comfyError = null;
  if (wanted.some((s) => engineOf(s) === 'comfy')) {
    try {
      server = await comfyLists(st);
    } catch (e) {
      comfyError = e.message;
    }
  }

  const queued = [];
  const skipped = [];
  const chain = [];
  for (const [idx, scene] of project.scenes.entries()) {
    if (!sceneIds.includes(scene.id)) continue;
    const skip = (errors) => skipped.push({ sceneId: scene.id, index: idx + 1, errors });
    if (scene.takes.some((t) => ACTIVE.has(t.status))) {
      skip([{ code: 'ALREADY_RUNNING', message: 'Cảnh đang chạy — đợi xong hoặc Huỷ trước khi tạo lại' }]);
      continue;
    }
    const resolved = resolveScene(project, scene);
    if (resolved.errors.length) {
      skip(resolved.errors);
      continue;
    }
    if (scene.extend && idx > 0) {
      // Extend: chờ cảnh trước xong, lấy khung cuối rồi mới gửi (processChain).
      const take = { ...makeTake(null, null), provider: engineOf(scene), waiting: 'Chờ cảnh trước xong để lấy khung cuối' };
      await opOn(project.id, { type: 'take.add', sceneId: scene.id, take });
      chain.push({ sceneId: scene.id, takeId: take.id });
      queued.push(scene.id);
      continue;
    }
    const job = makeJob(project, scene, resolved, idx);
    if (engineOf(scene) === 'comfy' && !server) {
      skip([{ code: 'COMFY_DOWN', message: `ComfyUI: ${comfyError || 'chưa kết nối'}` }]);
      continue;
    }
    try {
      const r = engineOf(scene) === 'plenx' ? await queuePlenx(st, job) : await queueComfy(st, project, job, server);
      if (r.errors) {
        skip(r.errors);
        continue;
      }
      await opOn(project.id, { type: 'take.add', sceneId: scene.id, take: r.take });
      queued.push(scene.id);
    } catch (e) {
      skip([{ code: 'QUEUE_FAILED', message: e.message }]);
    }
  }
  if (queued.length) startRunner();
  if (chain.length) keepAlive(() => processChain(project.id, chain)).catch(() => {});
  return { queued, skipped };
}

// ---------- Extend: nối tiếp cảnh trước bằng khung cuối ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Khung cuối của một bản đã xong -> file trong ComfyUI input. */
async function lastFrameOf(st, project, take, sceneNo) {
  if (!st.server.base) throw new Error('Cần kết nối ComfyUI để lấy khung cuối');
  const c = client(st);
  let file = clipRef(take);
  if (isRemote(file)) [file] = Object.values(await materialize(st, [file], 'comfy', { noCache: true, fallbackExt: 'mp4' }));
  const id = await c.queuePrompt(buildLastFramePrompt(file, `storyboard/${slugify(project.name)}/lastframe_${String(sceneNo).padStart(2, '0')}`), st.server.clientId);
  for (let i = 0; i < 90; i++) {
    await sleep(2000);
    const h = await c.history(id);
    if (!h) continue;
    const [img] = extractImageFiles(h);
    if (!img) throw new Error('ComfyUI không trả khung cuối');
    const blob = await fetchBlob(c.viewUrl(img), 'khung cuối');
    return c.upload(blob, `sb_lastframe_${uid()}.png`);
  }
  throw new Error('Lấy khung cuối quá 3 phút');
}

/** Chạy lần lượt các cảnh Extend: chờ cảnh trước, lấy khung cuối, thêm làm ảnh tham chiếu rồi gửi. */
async function processChain(projectId, chain) {
  for (const { sceneId, takeId } of chain) {
    const fail = (error) => opOn(projectId, { type: 'take.update', sceneId, takeId, patch: { status: 'error', error, waiting: null, finishedAt: Date.now() } });
    try {
      let st;
      let project;
      let idx;
      for (let waited = 0; ; waited += 5000) {
        st = await read();
        project = projectById(st, projectId);
        idx = project.scenes.findIndex((s) => s.id === sceneId);
        const mine = project.scenes[idx]?.takes.find((t) => t.id === takeId);
        if (!mine || mine.status !== 'queued' || mine.promptId) break; // đã huỷ / xoá
        const prev = project.scenes[idx - 1];
        if (!prev) throw new Error('Cảnh đầu tiên không có cảnh trước để nối');
        if (!prev.takes.some((t) => ACTIVE.has(t.status))) break;
        if (waited > 90 * 60e3) throw new Error('Chờ cảnh trước quá 90 phút');
        await sleep(5000);
      }
      const scene = project.scenes[idx];
      const mine = scene?.takes.find((t) => t.id === takeId);
      if (!mine || mine.status !== 'queued' || mine.promptId) continue;
      const prev = project.scenes[idx - 1];
      const prevTake = prev.takes.find((t) => t.id === prev.selectedTakeId && t.status === 'done' && t.file);
      if (!prevTake) throw new Error(`Cảnh #${idx} chưa có clip xong để nối tiếp`);
      await opOn(projectId, { type: 'take.update', sceneId, takeId, patch: { waiting: 'Đang lấy khung cuối của cảnh trước' } });
      const frame = await lastFrameOf(st, project, prevTake, idx + 1);
      st = await read();
      project = projectById(st, projectId);
      const resolved = resolveScene(project, scene);
      if (resolved.errors.length) throw new Error(resolved.errors.map((e) => e.message).join('; '));
      const job = extendJob(makeJob(project, scene, resolved, idx), frame);
      const engine = scene.engine || project.defaults.engine || 'comfy';
      const r = engine === 'plenx' ? await queuePlenx(st, job) : await queueComfy(st, project, job, await comfyLists(st));
      if (r.errors) throw new Error(r.errors.map((e) => e.message).join('; '));
      const fresh = (await read());
      const still = projectById(fresh, projectId).scenes.find((s) => s.id === sceneId)?.takes.find((t) => t.id === takeId);
      if (!still || still.status !== 'queued') {
        if (r.take.provider !== 'plenx') await client(fresh).cancel(r.take.promptId).catch(() => {});
        continue; // bị huỷ trong lúc lấy khung
      }
      const { id, ...rest } = r.take;
      await opOn(projectId, { type: 'take.update', sceneId, takeId, patch: { ...rest, waiting: null, startFrame: frame, createdAt: Date.now() } });
      startRunner();
    } catch (e) {
      await fail(String(e.message).slice(0, 300));
    }
  }
}

/** Huỷ các take đang chạy của một cảnh, hoặc của cả dự án khi sceneId rỗng. */
async function cancel(sceneId) {
  const st = await read();
  const project = activeProject(st);
  let n = 0;
  for (const s of project.scenes) {
    if (sceneId && s.id !== sceneId) continue;
    for (const t of s.takes) {
      if (!ACTIVE.has(t.status)) continue;
      // PlenX không có API huỷ: chỉ ngừng theo dõi (credit có thể vẫn bị trừ).
      if (t.promptId && t.provider !== 'plenx' && st.server.base) await client(st).cancel(t.promptId).catch(() => {});
      await opOn(project.id, { type: 'take.update', sceneId: s.id, takeId: t.id, patch: { status: 'error', error: 'Đã huỷ' } });
      n++;
    }
  }
  return n;
}

// ---------- Ghép phim ----------
async function makeFilm(sceneIds, force) {
  const st = await read();
  const project = activeProject(st);
  const f = makeFilmJob(project, sceneIds);
  if (f.errors.length) return { errors: f.errors, warnings: f.warnings };
  if (f.warnings.length && !force) return { needConfirm: true, warnings: f.warnings };
  // Clip PlenX (URL) -> tải về, upload vào ComfyUI input để LoadVideo đọc được.
  const urls = f.files.filter(isRemote);
  const refs = urls.length ? await materialize(st, urls, 'comfy', { noCache: true, fallbackExt: 'mp4' }) : {};
  const files = f.files.map((x) => refs[x] || x);
  const promptId = await client(st).queuePrompt(buildConcatPrompt(files, f.filenamePrefix), st.server.clientId);
  const film = { id: uid(), sceneIds: f.sceneIds, promptId, status: 'queued', progress: 0, file: null, error: null, createdAt: Date.now() };
  await opOn(project.id, { type: 'film.add', film });
  startRunner();
  return { queued: true };
}

// ---------- AI: WiRouter (kịch bản, prompt, ảnh) và PlenX (ảnh) ----------
const IMAGE_SIZE = { character: '1024x1536', background: '1536x1024' };
const IMAGE_ASPECT = { character: '3:4', background: '16:9' };
const projectById = (st, id) => {
  const p = id ? st.projects.find((x) => x.id === id) : st.projects.find((x) => x.id === st.activeId);
  if (!p) throw new Error('Không tìm thấy dự án');
  return p;
};

async function aiSplit({ script, sceneCount = 8, model, makeImages = false, projectId }) {
  if (!String(script || '').trim()) throw new Error('Kịch bản đang trống');
  const st = await read();
  const project = projectById(st, projectId);
  const text = await wr(st).chat({
    model: model || st.settings.providers.wirouter.chatModel,
    messages: buildSplitMessages(script, { sceneCount, aspect: project.defaults.aspect, durationSec: project.defaults.durationSec }),
    json: true,
  });
  const split = parseSplit(text);
  const newItemIds = await mutate((s) => {
    const r = applySplit(projectById(s, project.id), split);
    replaceProject(s, r.project);
    return r.newItemIds;
  });
  if (makeImages && newItemIds.length) {
    // Tạo ảnh lần lượt ở nền (bỏ nhóm audio); mỗi mục tự báo trạng thái (aiStatus) trong kho.
    const after = await read();
    const p2 = projectById(after, project.id);
    const imageIds = newItemIds.filter((id) => p2.groups.find((g) => g.id === p2.items.find((i) => i.id === id)?.groupId)?.kind !== 'audio');
    // mục mới chưa có ảnh nên Qwen Edit (cần ảnh để sửa) được thay bằng Krea2
    const provider = after.settings.roles.image === 'qwenedit' ? 'krea2' : after.settings.roles.image || 'wirouter'; // Qwen 2.1 không có ảnh mẫu thì tự tạo ảnh mới
    keepAlive(async () => {
      for (const id of imageIds) await generateItemImages({ projectId: project.id, itemId: id, provider }).catch(() => {});
    });
  }
  return { scenes: split.scenes.length, items: newItemIds.length };
}

async function waitPlenx(st, taskId, timeoutMs = 5 * 60 * 1000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    await new Promise((r) => setTimeout(r, 4000));
    const r = reconcilePlenx({ status: 'queued' }, await px(st).status(taskId));
    if (r.status === 'done') return r.file.url;
    if (r.status === 'error' || r.status === 'lost') throw new Error(r.error || 'PlenX: task không còn');
  }
  throw new Error('PlenX: tạo ảnh quá 5 phút');
}

/**
 * Chờ một job ComfyUI xong, trả mục history. Chờ theo hàng đợi server: job có thể phải đợi video đang render
 * rất lâu, nên chỉ báo lỗi khi job biến mất khỏi cả hàng đợi lẫn lịch sử (bị huỷ / server khởi động lại),
 * hoặc quá 3 giờ. onTick(state) ('queued' | 'running' | null) trả false để thôi chờ (trả null).
 */
async function waitComfyHistory(st, id, label, onTick) {
  const c = client(st);
  let gone = 0;
  for (const end = Date.now() + 3 * 3600e3; Date.now() < end;) {
    await sleep(3000);
    const h = await c.history(id).catch(() => null);
    if (!h) {
      const q = await c.queueState().catch(() => null);
      gone = q && !q.running.has(id) && !q.pending.has(id) ? gone + 1 : 0;
      if (gone >= 5) throw new Error(`${label}: job đã bị huỷ trên ComfyUI`);
      const state = q?.running.has(id) ? 'running' : q?.pending.has(id) ? 'queued' : null;
      if (onTick && (await onTick(state)) === false) return null;
      continue;
    }
    if (h.status?.status_str === 'error') {
      const err = (h.status.messages || []).find((m) => m[0] === 'execution_error')?.[1];
      throw new Error(`${label}: ${err?.exception_message || 'lỗi'}`.slice(0, 300));
    }
    return h;
  }
  throw new Error(`${label}: quá 3 giờ`);
}

/** Ảnh trong mục history -> chép vào ComfyUI input. Trả đường dẫn input. */
async function copyComfyImages(st, h, label) {
  const c = client(st);
  const files = extractImageFiles(h);
  if (!files.length) throw new Error(`${label}: không có ảnh trả về`);
  const out = [];
  for (const f of files) out.push(await c.upload(await fetchBlob(c.viewUrl(f), f.filename), `sb_${uid()}.png`));
  return out;
}

/** Chạy một đồ thị tạo ảnh trên ComfyUI; ảnh kết quả được chép vào input. Trả đường dẫn input. */
async function runComfyImageJob(st, api, label) {
  if (!st.server.base) throw new Error(`${label} chạy trên ComfyUI — hãy kết nối ComfyUI`);
  const id = await client(st).queuePrompt(api, st.server.clientId);
  return copyComfyImages(st, await waitComfyHistory(st, id, label), label);
}

const KIND_ASPECT = { character: '3:4', background: '16:9' };

async function generateItemImages({ projectId, itemId, prompt, n = 1, provider = 'wirouter', useRef = true, style = '', edit = '' }) {
  const st = await read();
  const project = projectById(st, projectId);
  const item = project.items.find((i) => i.id === itemId);
  if (!item) throw new Error('Không tìm thấy mục trong kho');
  const kind = (project.groups.find((g) => g.id === item.groupId)?.name || '').toLowerCase();
  const text = String(prompt || item.look || item.note || item.name).trim();
  const setStatus = (patch) => opOn(project.id, { type: 'item.update', id: itemId, patch });
  await setStatus({ aiStatus: 'generating', aiError: null, aiStartedAt: Date.now() });
  try {
    const ref = useRef ? item.files[0] : null;
    let urls;
    if (provider === 'krea2' || provider === 'qwenedit' || provider === 'qwen21') {
      const slug = slugify(project.name);
      // <lora:tên:độ_mạnh> viết trong mô tả / lệnh sửa ảnh -> chuỗi LoRA (tên khớp với LoRA trên server).
      const avail = await client(st).listLoras();
      const tagText = parseLoraTags(text, avail);
      const tagEdit = parseLoraTags(edit, avail);
      const missing = [...new Set([...tagText.unknown, ...tagEdit.unknown])];
      if (missing.length) throw new Error(`Server không có LoRA: ${missing.join(', ')}`);
      const loras = mergeLoras(tagText.loras, tagEdit.loras);
      const instr = String(tagEdit.text || tagText.text).trim();
      let api;
      if (provider === 'krea2') {
        const { width, height } = krea2Size(KIND_ASPECT[kind] || '1:1');
        api = buildKrea2Prompt({ prompt: tagText.text, width, height, n, seed: Math.floor(Math.random() * 1e15), loras: mergeLoras(style ? [{ name: style, strength: 1, enabled: true }] : [], loras), filenamePrefix: `storyboard/${slug}/krea2_${slugify(item.name)}` });
      } else if (provider === 'qwen21') {
        // Có ảnh mẫu (và được chọn gửi) -> sửa ảnh theo ảnh mẫu; không có -> tạo ảnh mới theo mô tả.
        const { width, height } = krea2Size(KIND_ASPECT[kind] || '1:1');
        const images = ref ? Object.values(await materialize(st, [ref], 'comfy')) : [];
        api = buildQwen21Prompt({ prompt: instr, images, width, height, n, loras, seed: Math.floor(Math.random() * 1e15), filenamePrefix: `storyboard/${slug}/qwen21_${slugify(item.name)}` });
      } else {
        if (!ref) throw new Error('Qwen Edit cần ảnh mẫu — thêm ảnh cho mục trước');
        const [src] = Object.values(await materialize(st, [ref], 'comfy'));
        api = buildQwenEditPrompt({ prompt: instr, images: [src], loras, seed: Math.floor(Math.random() * 1e15), lightning: true, filenamePrefix: `storyboard/${slug}/qwenedit_${slugify(item.name)}` });
      }
      const saved = await runComfyImageJob(st, api, { krea2: 'Krea2', qwenedit: 'Qwen Edit', qwen21: 'Qwen Image 2.1' }[provider]);
      await mutate((s) => {
        const p = projectById(s, project.id);
        const it = p.items.find((i) => i.id === itemId);
        if (it) replaceProject(s, applyOp(p, { type: 'item.update', id: itemId, patch: { files: [...it.files, ...saved], aiStatus: null } }));
      });
      notify('Ảnh AI xong', `@${item.name}: thêm ${saved.length} ảnh (${{ krea2: 'Krea2', qwenedit: 'Qwen Edit', qwen21: 'Qwen Image 2.1' }[provider]})`);
      return saved;
    }
    if (provider === 'plenx') {
      const refUrls = ref ? Object.values(await materialize(st, [ref], 'plenx')) : [];
      const pm = st.settings.providers.plenx.imageModel;
      const task = await px(st).image({ prompt: text, aspect_ratio: IMAGE_ASPECT[kind] || '1:1', ...(pm ? { model: pm } : {}), ...(refUrls.length ? { references_urls: refUrls } : {}) });
      urls = [await waitPlenx(st, task)];
    } else {
      if (ref && !isRemote(ref) && !st.server.base) throw new Error('Cần kết nối ComfyUI để gửi ảnh mẫu');
      const refs = ref ? [await fetchBlob(isRemote(ref) ? ref : client(st).viewUrl({ ...splitPath(ref), type: 'input' }), ref)] : [];
      urls = await wr(st).image({ model: st.settings.providers.wirouter.imageModel, prompt: text, n, size: IMAGE_SIZE[kind] || '1024x1024', references: refs });
    }
    // Lưu bền: ưu tiên ComfyUI input (dùng được cho MiniMax H3), không có thì PlenX.
    const target = st.server.base ? 'comfy' : st.settings.providers.plenx.key ? 'plenx' : null;
    if (!target && urls.some((u) => u.startsWith('data:'))) throw new Error('Cần kết nối ComfyUI hoặc PlenX để lưu ảnh AI');
    let saved;
    try {
      saved = target ? Object.values(await materialize(st, urls, target)) : urls;
    } catch (e) {
      // Ảnh đã tạo (đã trả tiền): không lưu được vào ComfyUI/PlenX thì giữ URL https nếu có.
      saved = urls.filter((u) => /^https:/i.test(u));
      if (!saved.length) throw e;
    }
    await mutate((s) => {
      const p = projectById(s, project.id);
      const it = p.items.find((i) => i.id === itemId);
      if (it) replaceProject(s, applyOp(p, { type: 'item.update', id: itemId, patch: { files: [...it.files, ...saved], aiStatus: null } }));
    });
    notify('Ảnh AI xong', `@${item.name}: thêm ${saved.length} ảnh`);
    return saved;
  } catch (e) {
    await setStatus({ aiStatus: 'error', aiError: String(e.message).slice(0, 300) });
    throw e;
  }
}

/** Character Sheet 4 cột (trước mặt / bên hông / phía sau / cận mặt) bằng model ảnh PlenX. */
/** Character Sheet: provider 'plenx' (GPT Image / Seedream), 'qwenedit' (giữ mặt từ ảnh mẫu) hoặc 'krea2' (chỉ theo mô tả chữ). */
async function generateCharSheet({ projectId, itemId, model, resolution, hideFrontFace = true, provider = 'plenx', lightning = true }) {
  const st = await read();
  const p = st.settings.providers.plenx;
  if (provider === 'plenx' && !p.key) throw new Error('Character Sheet dùng PlenX — hãy nhập API key PlenX ở Kết nối API');
  if (provider !== 'plenx' && !st.server.base) throw new Error('Qwen Edit / Krea2 chạy trên ComfyUI — hãy kết nối ComfyUI');
  const project = projectById(st, projectId);
  const item = project.items.find((i) => i.id === itemId);
  if (!item) throw new Error('Không tìm thấy mục trong kho');
  const ref = item.files.find((f) => f !== item.sheet);
  if (!ref && provider !== 'krea2') throw new Error(`@${item.name} chưa có ảnh mẫu — thêm ảnh trước khi tạo sheet`);
  if (provider === 'krea2' && !String(item.look || item.note || '').trim()) throw new Error(`Krea2 không nhận ảnh mẫu — hãy viết mô tả ngoại hình cho @${item.name} trước`);
  const setStatus = (patch) => opOn(project.id, { type: 'item.update', id: itemId, patch });
  await setStatus({ aiStatus: 'generating', aiError: null, aiStartedAt: Date.now() });
  try {
    let saved;
    if (provider === 'plenx') {
      const refUrls = Object.values(await materialize(st, [ref], 'plenx'));
      const body = buildSheetBody({
        prompt: buildSheetPrompt({ name: item.name, outfit: item.outfit, hideFrontFace }),
        refUrls,
        model: model || p.sheetModel || 'gpt-image-2',
        resolution: resolution || p.sheetResolution || '2k',
      });
      const url = await waitPlenx(st, await px(st).image(body), 8 * 60 * 1000);
      saved = url;
      try {
        if (st.server.base) [saved] = Object.values(await materialize(st, [url], 'comfy'));
      } catch { /* ComfyUI không lưu được: giữ URL PlenX */ }
    } else {
      const seed = Math.floor(Math.random() * 1e15);
      const prefix = `storyboard/${slugify(project.name)}/sheet_${slugify(item.name)}`;
      let api;
      if (provider === 'qwenedit') {
        const [src] = Object.values(await materialize(st, [ref], 'comfy'));
        api = buildQwenEditPrompt({
          prompt: buildQwenSheetPrompt({ outfit: item.outfit, hideFrontFace }),
          images: [src], seed, lightning, ...SHEET_SIZE, filenamePrefix: prefix,
        });
      } else {
        api = buildKrea2Prompt({
          prompt: buildSheetPrompt({ name: item.name, outfit: item.outfit, hideFrontFace, refLabel: '', look: item.look || item.note }),
          ...SHEET_SIZE, seed, n: 1, filenamePrefix: prefix,
        });
      }
      [saved] = await runComfyImageJob(st, api, provider === 'qwenedit' ? 'Qwen Edit' : 'Krea2');
    }
    await mutate((s) => {
      const pr = projectById(s, project.id);
      const it = pr.items.find((i) => i.id === itemId);
      if (it) replaceProject(s, applyOp(pr, { type: 'item.update', id: itemId, patch: { files: [...it.files, saved], sheet: saved, aiStatus: null } }));
    });
    notify('Character Sheet xong', `@${item.name}`);
    return saved;
  } catch (e) {
    // GPT Image từ chối ảnh mẫu hở hang / khoả thân: gợi ý dùng ảnh mặc đồ làm ảnh mặc định.
    if (/thất bại|failed|moderation|safety/i.test(e.message)) e.message += ' — nếu ảnh mẫu hở hang, hãy đặt một ảnh mặc đồ đầy đủ làm ảnh mặc định rồi thử lại';
    await setStatus({ aiStatus: 'error', aiError: String(e.message).slice(0, 300) });
    throw e;
  }
}

async function aiPolish({ sceneId, model }) {
  const st = await read();
  const project = activeProject(st);
  const scene = project.scenes.find((s) => s.id === sceneId);
  if (!scene?.prompt.trim()) throw new Error('Cảnh chưa có prompt để chuốt');
  const before = new Set(listMentionKeys(scene.prompt));
  const text = (await wr(st).chat({
    model: model || st.settings.providers.wirouter.chatModel,
    messages: [
      { role: 'system', content: 'You rewrite prompts for an AI video model. Make it cinematic and concrete (shot size, camera movement, action, lighting, mood) in ONE English paragraph under 90 words. Keep every @name token EXACTLY as written. Reply with the prompt only.' },
      { role: 'user', content: `Scene: ${scene.title || ''} (${scene.durationSec}s, ${scene.aspect}).\nPrompt: ${scene.prompt}` },
    ],
  })).trim().replace(/^["'`]+|["'`]+$/g, '');
  const lost = [...before].filter((k) => !listMentionKeys(text).includes(k));
  if (lost.length) throw new Error('AI làm mất @tên trong prompt — giữ nguyên prompt cũ');
  await opOn(project.id, { type: 'scene.update', id: sceneId, patch: { prompt: text } });
  return text;
}
const listMentionKeys = (t) => [...String(t).normalize('NFC').matchAll(/@([\p{L}\p{N}_-]+)/gu)].map((m) => m[1].toLocaleLowerCase('vi'));

/** Kiểm tra kết nối nhà cung cấp; trả thông tin để trang Kết nối hiển thị. */
async function providerTest({ name }) {
  const st = await read();
  if (name === 'wirouter') return { ok: true, models: await wr(st).listModels() };
  if (name === 'plenx') {
    await px(st).status('sb-key-check'); // 404 = key hợp lệ, 401 ném lỗi
    let models = null;
    try { models = await px(st).models(); } catch { /* danh sách model là phụ */ }
    const videoModels = (models?.video_models || []).filter((m) => JSON.stringify(m.endpoints || m.endpoint || '').includes('video-omni')).map((m) => m.id);
    const imageModels = (models?.image_models || []).map((m) => m.id);
    if (models) plenxCatalog = { at: Date.now(), info: plenxStudioInfo(models) };
    return { ok: true, videoModels, imageModels, sheetModels: sheetModels(models), studio: models ? plenxStudioInfo(models) : null };
  }
  const stats = await client(st).systemStats();
  return { ok: true, stats };
}

// ---------- Studio: tạo ảnh / video tự do ----------
let plenxCatalog = null; // { at, info: {image, video} } — /models của PlenX (không cần key), cache 10 phút
const studioTracking = new Set(); // id mục đang được theo dõi trong SW này

async function plenxInfo(st) {
  if (plenxCatalog && Date.now() - plenxCatalog.at < 10 * 60e3) return plenxCatalog.info;
  try {
    plenxCatalog = { at: Date.now(), info: plenxStudioInfo(await px(st).models()) };
  } catch {
    return plenxCatalog?.info || null;
  }
  return plenxCatalog.info;
}

const studioEntry = (st, id) => st.studio.history.find((e) => e.id === id) || null;

/** Ghi patch cho một mục còn đang chạy (mục đã xong / đã xoá thì bỏ qua). Trả mục sau khi ghi hoặc null. */
function studioPatch(id, patch) {
  return mutate((st) => {
    const e = studioEntry(st, id);
    if (!e || !ACTIVE.has(e.status)) return null;
    if (patch.status === 'running' && !e.startedAt) e.startedAt = Date.now();
    if (patch.status && !ACTIVE.has(patch.status)) patch = { ...patch, finishedAt: Date.now() };
    Object.assign(e, patch);
    return { ...e };
  });
}

async function studioModelOf(st, type, modelId) {
  const plenx = String(modelId).startsWith('plenx-') ? await plenxInfo(st) : null;
  const model = resolveModel({ type, modelId, plenx, settings: st.settings.providers });
  if (!model) throw new Error(`Không tìm thấy model "${modelId}"`);
  return model;
}

/** Tạo mục lịch sử rồi chạy ở nền; trả ngay {id} — trang Studio theo dõi qua storage. */
async function studioGen({ type, modelId, prompt, negative = '', params = {}, refs = [] }) {
  const st = await read();
  const model = await studioModelOf(st, type, modelId);
  const errs = validateStudio(model, { prompt, refs });
  if (errs.length) throw new Error(errs.join('; '));
  if (model.provider === 'comfy' && !st.server.base) throw new Error(`${model.label} chạy trên ComfyUI — hãy kết nối ComfyUI ở Kết nối API`);
  if (model.provider === 'plenx' && !st.settings.providers.plenx.key) throw new Error('Chưa nhập API key PlenX (trang Kết nối API)');
  if (model.provider === 'wirouter' && !st.settings.providers.wirouter.key) throw new Error('Chưa nhập API key WiRouter (trang Kết nối API)');
  const entry = makeStudioEntry(model, { prompt, negative, params, refs });
  await mutate((s) => { s.studio.history = pushHistory(s.studio.history, entry); });
  keepAlive(() => runStudio(entry.id, model)).catch(() => {});
  return { id: entry.id };
}

/** Ảnh AI (URL / data:) -> nơi lưu bền: ComfyUI input, không có thì PlenX; giữ URL https nếu không lưu được. */
async function persistImages(st, urls) {
  const target = st.server.base ? 'comfy' : st.settings.providers.plenx.key ? 'plenx' : null;
  if (!target) {
    if (urls.some((u) => u.startsWith('data:'))) throw new Error('Cần kết nối ComfyUI hoặc PlenX để lưu ảnh AI');
    return urls;
  }
  try {
    const map = await materialize(st, urls, target);
    return urls.map((u) => map[u]);
  } catch (e) {
    const keep = urls.filter((u) => /^https:/i.test(u));
    if (!keep.length) throw e;
    return keep;
  }
}

async function runStudio(id, model) {
  const label = model.label;
  try {
    const st = await read();
    const e = studioEntry(st, id);
    if (!e || !ACTIVE.has(e.status)) return;
    const target = refTarget(model);
    let refs = e.refs;
    if (refs.length && target !== 'blob') {
      const map = await materialize(st, refs, target);
      refs = refs.map((f) => map[f]);
    }
    const stamp = new Date().toISOString().slice(0, 19).replace(/\D/g, '');
    const prefix = `storyboard/studio/${model.engine || model.provider}_${stamp}`;
    const template = model.engine === 'h3' ? await templateOf({}, st) : undefined;
    const loras = model.provider === 'comfy' ? await client(st).listLoras() : null;
    const job = buildStudioJob(model, { prompt: e.prompt, negative: e.negative, params: e.params, refs }, { template, prefix, loras });
    if (job.kind === 'wirouter') {
      await studioPatch(id, { status: 'running', seed: job.seed });
      if (refs.some((r) => !isRemote(r)) && !st.server.base) throw new Error('Cần kết nối ComfyUI để gửi ảnh đầu vào');
      const blobs = [];
      for (const r of refs) blobs.push(await fetchBlob(isRemote(r) ? r : client(st).viewUrl({ ...splitPath(r), type: 'input' }), r));
      const urls = await wr(st).image({ ...job.req, references: blobs });
      const saved = await persistImages(st, urls);
      const done = await studioPatch(id, { status: 'done', progress: 100, files: saved.map((src) => ({ kind: 'image', src })) });
      if (done) notify('Studio xong', `${label}: ${saved.length} ảnh`);
      return;
    }
    let promptId;
    if (job.kind === 'comfy') promptId = await client(st).queuePrompt(job.api, st.server.clientId);
    else if (job.kind === 'plenx-image') promptId = await px(st).image(job.body);
    else promptId = await px(st).videoOmni(job.body);
    const still = await studioPatch(id, { promptId, seed: job.seed });
    if (!still && job.kind === 'comfy') await client(st).cancel(promptId).catch(() => {}); // bị xoá trong lúc gửi
    if (still) await trackStudio(id);
  } catch (err) {
    const patched = await studioPatch(id, { status: 'error', error: String(err?.message || err).slice(0, 300) });
    if (patched) notify('Studio lỗi', `${label}: ${patched.error}`);
  }
}

/** Theo dõi một mục đã gửi (có promptId) tới khi xong / lỗi. Gọi lại được sau khi SW khởi động lại. */
async function trackStudio(id) {
  if (studioTracking.has(id)) return;
  studioTracking.add(id);
  let label = 'Studio';
  try {
    const st = await read();
    const e = studioEntry(st, id);
    if (!e || !ACTIVE.has(e.status) || !e.promptId) return;
    label = e.modelLabel || label;
    const files = e.provider === 'plenx' ? await waitStudioPlenx(st, e) : await waitStudioComfy(st, e);
    if (!files) return; // mục đã bị xoá
    const done = await studioPatch(id, { status: 'done', progress: 100, files });
    if (done) notify('Studio xong', `${label}: ${files.length} ${e.type === 'video' ? 'video' : 'ảnh'}`);
  } catch (err) {
    const patched = await studioPatch(id, { status: 'error', error: String(err?.message || err).slice(0, 300) });
    if (patched) notify('Studio lỗi', `${label}: ${patched.error}`);
  } finally {
    studioTracking.delete(id);
  }
}

async function waitStudioComfy(st, e) {
  if (!st.server.base) throw new Error('Mất link ComfyUI — không theo dõi được job');
  const label = e.modelLabel || 'ComfyUI';
  const h = await waitComfyHistory(st, e.promptId, label, async (state) => {
    const cur = studioEntry(await read(), e.id);
    if (!cur || !ACTIVE.has(cur.status)) return false;
    if (state && state !== cur.status) await studioPatch(e.id, { status: state });
    return true;
  });
  if (!h || !studioEntry(await read(), e.id)) return null;
  // Ảnh upscale lớn (vài MB): giữ trong output, không chép sang input qua tunnel (dễ quá 100 giây -> 524).
  if (e.model === 'upscale-image') {
    const outs = extractImageFiles(h);
    if (!outs.length) throw new Error(`${label}: chạy xong nhưng không thấy ảnh`);
    return outs.map((out) => ({ kind: 'image', out }));
  }
  if (e.type === 'image') return (await copyComfyImages(st, h, label)).map((src) => ({ kind: 'image', src }));
  const videos = extractVideoFiles(h).filter((f) => f.type === 'output');
  if (!videos.length) throw new Error(`${label}: chạy xong nhưng không thấy file video`);
  return videos.map(({ width, height, duration, ...out }) => ({ kind: 'video', out, width, height, duration }));
}

async function waitStudioPlenx(st, e) {
  const maxMs = e.type === 'video' ? 2 * 3600e3 : 15 * 60e3;
  const c = px(st);
  for (;;) {
    await sleep(5000);
    const cur = studioEntry(await read(), e.id);
    if (!cur || !ACTIVE.has(cur.status)) return null;
    let r;
    try {
      r = reconcilePlenx(cur, await c.status(e.promptId));
    } catch (err) {
      const f = plenxFailure(cur, err); // key hỏng -> dừng; mạng lỗi tạm -> thử lại
      if (f) throw new Error(f.error);
      r = { status: cur.status };
    }
    if (r.status === 'done') {
      return [e.type === 'video'
        ? { kind: 'video', src: r.file.url, thumb: r.file.thumb || null }
        : { kind: 'image', src: r.file.url }];
    }
    if (r.status === 'error' || r.status === 'lost') throw new Error(r.error || 'PlenX: task không còn');
    if (r.status === 'running' && cur.status !== 'running') await studioPatch(e.id, { status: 'running' });
    if (Date.now() - cur.createdAt > maxMs) throw new Error(`PlenX: quá ${e.type === 'video' ? '2 giờ' : '15 phút'} chưa xong, đã ngừng theo dõi`);
  }
}

async function studioDelete({ id }) {
  const removed = await mutate((st) => {
    const e = studioEntry(st, id);
    st.studio.history = st.studio.history.filter((x) => x.id !== id);
    return e;
  });
  // Job ComfyUI còn trong hàng đợi: huỷ luôn. PlenX không có API huỷ.
  if (removed && ACTIVE.has(removed.status) && removed.promptId && removed.provider === 'comfy') {
    const st = await read();
    if (st.server.base) await client(st).cancel(removed.promptId).catch(() => {});
  }
}

// ---------- Runner: theo dõi job qua WebSocket + poll history ----------
let looping = false;
let loopTimer = null;
let closeWs = null;
let wsBase = null;

/** Job theo trạng thái: [{projectId, kind:'take'|'film', sceneId?, id, promptId, status, createdAt}] */
function jobsOf(st, statuses) {
  const out = [];
  for (const p of st.projects) {
    p.scenes.forEach((s, i) => {
      for (const t of s.takes) {
        if (statuses.has(t.status) && t.promptId) out.push({ projectId: p.id, kind: 'take', sceneId: s.id, id: t.id, promptId: t.promptId, status: t.status, createdAt: t.createdAt, sceneNo: i + 1, provider: t.provider || 'comfy' });
      }
    });
    for (const f of p.films || []) {
      if (statuses.has(f.status) && f.promptId) out.push({ projectId: p.id, kind: 'film', id: f.id, promptId: f.promptId, status: f.status, createdAt: f.createdAt });
    }
  }
  return out;
}
const activeJobs = (st) => jobsOf(st, ACTIVE);

/**
 * Ghi kết quả runner cho một job, quyết định trên trạng thái HIỆN TẠI trong storage
 * (job đã xong / đã huỷ thì bỏ qua). Trả patch đã ghi hoặc null.
 */
function applyRunner(j, next, { allowLost = false } = {}) {
  return mutate((st) => {
    const p = st.projects.find((x) => x.id === j.projectId);
    if (!p) return null;
    const cur = j.kind === 'take'
      ? p.scenes.find((s) => s.id === j.sceneId)?.takes.find((t) => t.id === j.id)
      : p.films?.find((f) => f.id === j.id);
    const base = allowLost && cur?.status === 'lost' ? { ...cur, status: 'running' } : cur;
    const patch = runnerPatch(base, next);
    if (!patch) return null;
    replaceProject(st, applyOp(p, j.kind === 'take'
      ? { type: 'take.update', sceneId: j.sceneId, takeId: j.id, patch }
      : { type: 'film.update', id: j.id, patch }));
    return patch;
  });
}

function notify(title, message) {
  chrome.notifications.create({ type: 'basic', iconUrl: 'icons/icon128.png', title, message }, () => void chrome.runtime.lastError);
}
function notifyResult(j, patch) {
  const label = j.kind === 'film' ? 'Phim' : `Cảnh ${j.sceneNo}`;
  if (patch.status === 'done') notify(`${label} xong`, 'Clip đã sẵn sàng trong panel Storyboard');
  else if (patch.status === 'error' || patch.status === 'lost') notify(`${label} lỗi`, patch.error || '');
}

function onWsMessage(msg) {
  const d = msg?.data;
  if (!d?.prompt_id || !['progress', 'executing', 'execution_start'].includes(msg.type)) return;
  // node null = Comfy báo chạy xong; để tick đọc history quyết định.
  if (msg.type === 'executing' && d.node == null) return;
  read().then((st) => {
    const j = activeJobs(st).find((x) => x.promptId === d.prompt_id);
    if (!j) return;
    const next = { status: 'running' };
    if (msg.type === 'progress' && d.max) next.progress = Math.round((d.value / d.max) * 100);
    return applyRunner(j, next);
  }).catch(() => {});
}

/** Ghi nhận server có trả lời không, để panel báo "mất kết nối". */
function setReachable(ok) {
  return mutate((st) => {
    if (ok) delete st.server.unreachableSince;
    else st.server.unreachableSince ??= Date.now();
  });
}

async function tick() {
  const st = await read();
  const jobs = activeJobs(st);
  if (!jobs.length) return false;
  const plenxJobs = jobs.filter((j) => j.provider === 'plenx');
  const comfyJobs = jobs.filter((j) => j.provider !== 'plenx');
  if (plenxJobs.length) await tickPlenx(st, plenxJobs);
  if (comfyJobs.length && st.server.base) await tickComfy(st, comfyJobs);
  return plenxJobs.length > 0 || !!st.server.base;
}

const plenxPolled = new Map(); // promptId -> lần hỏi gần nhất (PlenX khuyên 3–5 giây; ta hỏi ~8 giây)

async function tickPlenx(st, jobs) {
  const c = px(st);
  const now = Date.now();
  for (const j of jobs) {
    if (now - (plenxPolled.get(j.promptId) || 0) < 8000) continue;
    plenxPolled.set(j.promptId, now);
    try {
      let next;
      try {
        next = reconcilePlenx(j, await c.status(j.promptId));
      } catch (e) {
        next = plenxFailure(j, e, now); // key hỏng -> dừng; mạng lỗi tạm -> thử lại
        if (!next) continue;
      }
      if (next.status === j.status) next = plenxTimeout(j, now) || next;
      const patch = await applyRunner(j, next);
      if (patch && patch.status !== 'running') notifyResult(j, patch);
    } catch { /* một job lỗi không chặn các job khác */ }
  }
}

async function tickComfy(st, jobs) {
  const c = client(st);

  if (wsBase !== st.server.base) {
    closeWs?.();
    wsBase = st.server.base;
    try {
      closeWs = c.connectWs(st.server.clientId, onWsMessage, () => { closeWs = null; wsBase = null; });
    } catch {
      closeWs = null;
      wsBase = null;
    }
  }

  let q;
  try {
    q = await c.queueState();
  } catch {
    // Tunnel chết / Colab tắt: giữ nguyên trạng thái, báo cho panel, thử lại lượt sau.
    if (!st.server.unreachableSince) await setReachable(false);
    return true;
  }
  if (st.server.unreachableSince) await setReachable(true);
  const queueIds = new Set([...q.running, ...q.pending]);

  for (const j of jobs) {
    let next;
    if (q.running.has(j.promptId)) next = { status: 'running' };
    else if (q.pending.has(j.promptId)) continue;
    else {
      let entry;
      try {
        entry = await c.history(j.promptId);
      } catch {
        continue;
      }
      try {
        next = reconcileTake(j, { historyEntry: entry, queueIds });
      } catch {
        continue;
      }
    }
    try {
      const patch = await applyRunner(j, next);
      if (patch && patch.status !== 'running') notifyResult(j, patch);
    } catch { /* một job lỗi không chặn các job khác */ }
  }
  return true;
}

/** Khi đổi link: take "Mất theo dõi" gần đây có thể đã chạy xong trên chính Colab đó. */
async function recheckLost() {
  const st = await read();
  if (!st.server.base) return;
  const c = client(st);
  const since = Date.now() - LOST_RECHECK_MS;
  for (const j of jobsOf(st, new Set(['lost'])).filter((x) => x.provider !== 'plenx' && (x.createdAt ?? 0) > since)) {
    let entry;
    try {
      entry = await c.history(j.promptId);
    } catch {
      return; // server mới cũng không trả lời
    }
    const next = entry && reconcileTake(j, { historyEntry: entry, queueIds: new Set() });
    if (!next || (next.status !== 'done' && next.status !== 'error')) continue;
    const patch = await applyRunner(j, next, { allowLost: true });
    if (patch) notifyResult(j, patch);
  }
}

async function loop() {
  let more = false;
  try {
    more = await tick();
  } catch {
    more = true;
  }
  if (more) loopTimer = setTimeout(loop, 3000);
  else stopRunner();
}

function startRunner() {
  if (looping) return;
  looping = true;
  chrome.alarms.create('sb-runner', { periodInMinutes: 0.5 });
  loop();
}

function stopRunner() {
  looping = false;
  clearTimeout(loopTimer);
  loopTimer = null;
  closeWs?.();
  closeWs = null;
  wsBase = null;
  chrome.alarms.clear('sb-runner');
}

// Service worker bị Chrome tắt rồi bật lại: tiếp tục theo dõi job còn dở.
chrome.alarms.onAlarm.addListener((a) => { if (a.name === 'sb-runner') startRunner(); });
load().then((st) => { if (activeJobs(st).length) startRunner(); });
// SW vừa khởi động lại: mọi lần tạo ảnh AI dở dang và chuỗi Extend đang chờ đã chết theo SW cũ.
mutate((st) => {
  for (const p of st.projects) {
    for (const s of p.scenes) {
      for (const t of s.takes) {
        if (t.status === 'queued' && !t.promptId && t.waiting) Object.assign(t, { status: 'error', error: 'Chuỗi nối tiếp bị gián đoạn — hãy tạo lại', waiting: null });
      }
    }
    if (!p.items.some((i) => i.aiStatus === 'generating')) continue;
    replaceProject(st, p.items.filter((i) => i.aiStatus === 'generating').reduce(
      (acc, it) => applyOp(acc, { type: 'item.update', id: it.id, patch: { aiStatus: 'error', aiError: 'Bị gián đoạn — hãy tạo lại' } }), p));
  }
}).catch(() => {});
// Studio: mục chưa có mã job thì đã chết theo SW cũ; mục đã gửi (có promptId) thì theo dõi tiếp.
mutate((st) => { st.studio.history = sweepInterrupted(st.studio.history); })
  .then(read)
  .then((st) => {
    for (const e of st.studio.history) if (ACTIVE.has(e.status) && e.promptId) keepAlive(() => trackStudio(e.id)).catch(() => {});
  })
  .catch(() => {});

// ---------- Lệnh từ panel ----------
// ---------- Đồng bộ Supabase (đăng nhập Google) ----------
// Cấu hình + session lưu riêng ở khoá 'sync' (không nằm trong state đồng bộ).
const SYNC_DEFAULT = {
  url: 'https://ayhmmodrodcehbggkdct.supabase.co',
  key: 'sb_publishable_8Q9bndqa2Lh9vl7NIsOgaA_ugxKJpxK',
  session: null, email: '', synced: {}, lastPull: null, lastSync: 0, error: null, auto: true,
};
const readSync = async () => ({ ...SYNC_DEFAULT, ...((await chrome.storage.local.get('sync')).sync || {}) });
const writeSync = async (patch) => {
  const cur = await readSync();
  const next = { ...cur, ...patch };
  await chrome.storage.local.set({ sync: next });
  return next;
};
const sbClient = (cfg) => new SupabaseClient(cfg.url, cfg.key);

async function syncToken(cfg) {
  if (!cfg.session) throw new Error('Chưa đăng nhập Google');
  if (cfg.session.expiresAt - Date.now() > 60e3) return cfg.session.accessToken;
  const session = await sbClient(cfg).refresh(cfg.session.refreshToken);
  await writeSync({ session });
  return session.accessToken;
}

async function syncLogin() {
  const cfg = await readSync();
  if (!cfg.url || !cfg.key) throw new Error('Thiếu Supabase URL / publishable key');
  const redirect = chrome.identity.getRedirectURL();
  const back = await chrome.identity.launchWebAuthFlow({ url: sbClient(cfg).authorizeUrl(redirect), interactive: true });
  const session = sessionFromRedirect(back);
  const user = await sbClient(cfg).user(session.accessToken).catch(() => null);
  // Tài khoản mới: đồng bộ lại từ đầu (kéo hết về rồi đẩy phần của máy này lên).
  await writeSync({ session, email: user?.email || '', synced: {}, lastPull: null, error: null });
  await syncNow();
  return { email: user?.email || '' };
}

async function syncLogout() {
  const cfg = await readSync();
  if (cfg.session) await sbClient(cfg).logout(cfg.session.accessToken);
  await writeSync({ session: null, email: '', synced: {}, lastPull: null, error: null });
}

let syncing = null;
let syncTimer = null;
let lastSyncRun = 0;
/** Gom thay đổi: chạy đồng bộ vài giây sau lần ghi cuối, tối đa 1 lần / 10 giây. */
function scheduleSync(delay = 5000) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    readSync().then((cfg) => { if (cfg.session && cfg.auto) syncNow().catch(() => {}); });
  }, Math.max(delay, 10000 - (Date.now() - lastSyncRun)));
}

/** Kéo các dòng mới về rồi đẩy thay đổi của máy này lên. */
function syncNow() {
  if (syncing) return syncing;
  syncing = (async () => {
    lastSyncRun = Date.now();
    let cfg = await readSync();
    try {
      const token = await syncToken(cfg);
      cfg = await readSync();
      const c = sbClient(cfg);
      const rows = await c.pull(token, cfg.lastPull);
      let synced = cfg.synced || {};
      let lastPull = cfg.lastPull;
      if (rows.length) {
        lastPull = rows[rows.length - 1].updated_at;
        const st = await read();
        const r = applyPull(st, rows, synced);
        synced = r.synced;
        if (r.changed) {
          await mutate((s) => {
            // Áp lại lên state mới nhất (có thể đã đổi trong lúc chờ mạng).
            const again = applyPull(s, rows, cfg.synced || {});
            Object.assign(s, { projects: again.state.projects, activeId: again.state.activeId, settings: again.state.settings, server: again.state.server, studio: again.state.studio });
          });
        }
      }
      const now = await read();
      const plan = planPush(collectItems(now), synced);
      for (let i = 0; i < plan.rows.length; i += 50) await c.upsert(token, plan.rows.slice(i, i + 50));
      await writeSync({ synced: plan.synced, lastPull, lastSync: Date.now(), error: null });
      return { pulled: rows.length, pushed: plan.rows.length };
    } catch (e) {
      await writeSync({ error: String(e?.message || e).slice(0, 300) });
      throw e;
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

chrome.alarms.create('sb-sync', { periodInMinutes: 1 });
chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'sb-sync') readSync().then((cfg) => { if (cfg.session && cfg.auto) syncNow().catch(() => {}); });
});
readSync().then((cfg) => { if (cfg.session && cfg.auto) syncNow().catch(() => {}); });

const HANDLERS = {
  'server:set': async ({ base }) => {
    await mutate((st) => {
      st.server.base = normalizeBase(base);
      delete st.server.unreachableSince;
    });
    wsBase = null;
    closeWs?.();
    closeWs = null;
    startRunner();
    recheckLost().catch(() => {});
  },

  'project:new': ({ name }) =>
    mutate((st) => {
      const p = makeProject(name?.trim() || 'Phim mới');
      st.projects.push(p);
      st.activeId = p.id;
      return p.id;
    }),

  'project:select': ({ id }) => mutate((st) => { st.activeId = id; }),

  'project:delete': ({ id }) =>
    mutate((st) => {
      st.projects = st.projects.filter((p) => p.id !== id);
      if (st.activeId === id) st.activeId = st.projects[0]?.id ?? null;
    }),

  'project:import': ({ text }) =>
    mutate((st) => {
      const p = importProject(text, new Set(st.projects.map((x) => x.id)));
      st.projects.push(p);
      st.activeId = p.id;
      return p.id;
    }),

  'project:export': async ({ id }) => {
    const st = await read();
    const p = st.projects.find((x) => x.id === id);
    if (!p) throw new Error('Không tìm thấy dự án');
    return exportProject(p);
  },

  op: ({ op }) => mutate((st) => { replaceProject(st, applyOp(activeProject(st), op)); }),

  run: ({ sceneIds }) => keepAlive(() => runScenes(sceneIds)),
  cancel: ({ sceneId }) => cancel(sceneId),
  'cancel:all': () => cancel(null),
  'film:make': ({ sceneIds, force }) => keepAlive(() => makeFilm(sceneIds, force)),

  'settings:set': ({ providers, roles }) =>
    mutate((st) => {
      for (const [name, patch] of Object.entries(providers || {})) {
        if (st.settings.providers[name]) Object.assign(st.settings.providers[name], patch);
      }
      if (roles) Object.assign(st.settings.roles, roles);
    }),
  'provider:test': (msg) => keepAlive(() => providerTest(msg)),
  'ai:split': (msg) => keepAlive(() => aiSplit(msg)),
  'ai:polish': (msg) => keepAlive(() => aiPolish(msg)),
  'ai:image': (msg) => keepAlive(() => generateItemImages(msg)),
  'ai:charsheet': (msg) => keepAlive(() => generateCharSheet(msg)),
  'media:clear': () => mutate((st) => { st.settings.media = { comfy: {}, plenx: {} }; }),
  'studio:gen': (msg) => studioGen(msg),
  'studio:delete': (msg) => studioDelete(msg),
  'studio:clear': () => mutate((st) => { st.studio.history = st.studio.history.filter((e) => ACTIVE.has(e.status)); }),
  // Cấu hình Studio đã lưu (trang Studio quản lý danh sách, đã làm sạch bằng lib/presets.js)
  'studio:presets': ({ presets }) => mutate((st) => { st.studio.presets = Array.isArray(presets) ? presets.slice(0, 200) : []; }),
  'sync:login': () => syncLogin(),
  'sync:logout': () => syncLogout(),
  'sync:now': () => syncNow(),
  'sync:config': ({ url, key, auto }) => writeSync({
    ...(url !== undefined ? { url: String(url).trim().replace(/\/+$/, '') } : {}),
    ...(key !== undefined ? { key: String(key).trim() } : {}),
    ...(auto !== undefined ? { auto: !!auto } : {}),
  }),
  'sync:status': async () => {
    const c = await readSync();
    return { url: c.url, key: c.key, email: c.email, loggedIn: !!c.session, lastSync: c.lastSync, error: c.error, auto: c.auto, redirect: chrome.identity.getRedirectURL() };
  },
  'studio:open': async ({ hash = '' } = {}) => {
    await chrome.tabs.create({ url: chrome.runtime.getURL('studio.html') + (hash ? '#' + hash : '') });
  },
};

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  const h = HANDLERS[msg?.cmd];
  if (!h) return false;
  Promise.resolve()
    .then(() => h(msg))
    .then((data) => reply({ ok: true, data }))
    .catch((e) => reply({ ok: false, error: e instanceof ComfyError || e instanceof Error ? e.message : String(e) }));
  return true;
});
