// Dựng job cho một cảnh, kiểm tra với server, đối chiếu trạng thái take với Comfy.
import { extractVideoFiles } from './comfy-api.js';
import { MAX_IMAGES, resolutionFor } from './model.js';
import { mergeLoras, parseLoraTags } from './loratags.js';
import { slugify } from './util.js';

export function makeJob(project, scene, resolved, sceneIndex, rand = Math.random) {
  return {
    prompt: resolved.prompt,
    images: resolved.images.map((x) => x.file),
    audios: resolved.audios.map((x) => x.file),
    loras: scene.loras.filter((l) => l.enabled !== false).map((l) => ({ ...l })),
    durationSec: scene.durationSec,
    aspect: scene.aspect,
    seed: scene.seedMode === 'fixed' && Number.isFinite(scene.seed) ? scene.seed : Math.floor(rand() * 1e15),
    lightning: !!scene.lightning,
    refImageSize: scene.refImageSize || project.defaults.refImageSize || 'max',
    megapixels: scene.megapixels ?? project.defaults.megapixels ?? 0.8,
    resolution: scene.plenxResolution || null,
    filenamePrefix: `storyboard/${slugify(project.name)}/scene_${String(sceneIndex + 1).padStart(2, '0')}`,
  };
}

export function validateJob(job, server) {
  const errs = [];
  for (const f of [...job.images, ...job.audios]) {
    if (!server.inputs.has(f)) errs.push({ code: 'FILE_MISSING', message: `Server không có file "${f}" trong thư mục input` });
  }
  for (const l of job.loras) {
    if (!server.loras.has(l.name)) errs.push({ code: 'LORA_MISSING', message: `Server không có LoRA "${l.name}"` });
  }
  return errs;
}

/** Ghép phim: clip đang chọn ("dùng cho phim") của từng cảnh, theo thứ tự storyboard. */
export function makeFilmJob(project, sceneIds) {
  const errors = [];
  const warnings = [];
  const files = [];
  const picked = [];
  const aspects = new Set();
  project.scenes.forEach((s, i) => {
    if (!sceneIds.includes(s.id)) return;
    const t = s.takes.find((x) => x.id === s.selectedTakeId && x.status === 'done' && x.file);
    if (!t) {
      errors.push({ code: 'NO_CLIP', message: `Cảnh #${i + 1} chưa có clip xong để ghép` });
      return;
    }
    // Clip PlenX là URL: background tải về đưa vào Comfy input trước khi ghép.
    files.push(t.file.url || `${t.file.subfolder ? t.file.subfolder + '/' : ''}${t.file.filename} [output]`);
    picked.push(s.id);
    if (t.job?.aspect) aspects.add(t.job.aspect);
  });
  if (!sceneIds.length) errors.push({ code: 'NO_SCENES', message: 'Chưa chọn cảnh nào để ghép' });
  if (aspects.size > 1) warnings.push({ code: 'MIXED_ASPECT', message: `Các clip khác tỉ lệ khung (${[...aspects].map((a) => a.split(' ')[0]).join(', ')}) — phim ghép có thể bị lỗi hoặc méo` });
  return { files, sceneIds: picked, filenamePrefix: `storyboard/${slugify(project.name)}/film`, errors, warnings };
}

const ACTIVE = new Set(['queued', 'running']);

/**
 * Patch runner sẽ ghi cho một take/film, dựa trên trạng thái HIỆN TẠI trong storage.
 * null = bỏ qua: job đã kết thúc/bị huỷ (tin nhắn trễ) hoặc không có gì thay đổi.
 */
export function runnerPatch(current, next, now = Date.now()) {
  if (!current || !ACTIVE.has(current.status)) return null;
  const patch = { status: next.status };
  if ('progress' in next) patch.progress = next.progress;
  if (next.file) Object.assign(patch, { file: next.file, progress: 100 });
  if (next.error) patch.error = next.error;
  if (next.status === 'lost') patch.error = 'Server không còn job này (Colab khởi động lại hoặc đổi link)';
  const changed = Object.entries(patch).some(([k, v]) => JSON.stringify(current[k]) !== JSON.stringify(v));
  if (!changed) return null;
  // Mốc thời gian: bắt đầu render (lần đầu sang running) và kết thúc.
  if (next.status === 'running' && !current.startedAt) patch.startedAt = now;
  if (!ACTIVE.has(next.status)) patch.finishedAt = now;
  return patch;
}

/** 95000 -> "1 phút 35 giây". */
export function fmtElapsed(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} giây`;
  if (s < 3600) return `${Math.floor(s / 60)} phút ${s % 60} giây`;
  return `${Math.floor(s / 3600)} giờ ${Math.floor((s % 3600) / 60)} phút`;
}

/**
 * Thông tin hiển thị của một bản (take): độ phân giải, tổng thời gian (từ lúc gửi), thời gian render,
 * lúc xong, độ dài clip. Chưa có metadata thì ước tính độ phân giải từ thông số đã gửi.
 */
export function takeInfo(take, now = Date.now()) {
  const f = take.file || {};
  const j = take.job || {};
  let resolution = null;
  if (f.width && f.height) resolution = `${f.width}×${f.height}`;
  else if (take.provider !== 'plenx' && j.megapixels && j.aspect) {
    const r = resolutionFor(j.aspect, j.megapixels);
    resolution = `≈${r.w}×${r.h}`;
  } else if (j.resolution) resolution = j.resolution;
  const end = take.finishedAt || (ACTIVE.has(take.status) ? now : null);
  return {
    resolution,
    elapsed: end && take.createdAt != null ? fmtElapsed(end - take.createdAt) : null,
    render: take.startedAt && take.finishedAt ? fmtElapsed(take.finishedAt - take.startedAt) : null,
    finishedAt: take.finishedAt || null,
    duration: f.duration ? `${Math.round(f.duration * 10) / 10} giây` : null,
  };
}

export function reconcileTake(take, { historyEntry, queueIds }) {
  if (historyEntry) {
    const st = historyEntry.status?.status_str;
    if (st === 'error') {
      const err = (historyEntry.status.messages || []).find((m) => m[0] === 'execution_error')?.[1];
      return { status: 'error', error: err ? `${err.node_type || ''}: ${err.exception_message || 'lỗi'}`.trim() : 'Comfy báo lỗi' };
    }
    if (st === 'success' || historyEntry.status?.completed) {
      const [file] = extractVideoFiles(historyEntry);
      return file ? { status: 'done', file } : { status: 'error', error: 'Chạy xong nhưng không thấy file video' };
    }
  }
  if (queueIds.has(take.promptId)) return { status: take.status };
  return { status: 'lost' };
}

/** Đường dẫn clip của một bản cho LoadVideo: file ComfyUI trong output, hoặc URL (PlenX). */
export function clipRef(take) {
  const f = take.file || {};
  if (f.url) return f.url;
  return `${f.subfolder ? f.subfolder + '/' : ''}${f.filename} [output]`;
}

/**
 * Extend: thêm khung cuối của cảnh trước làm ảnh tham chiếu kế tiếp và mở đầu prompt bằng yêu cầu
 * bắt đầu video đúng từ khung đó.
 */
export function extendJob(job, framePath) {
  if (job.images.length >= MAX_IMAGES) throw new Error(`Không còn chỗ cho khung nối tiếp: cảnh đã có ${job.images.length}/${MAX_IMAGES} ảnh tham chiếu`);
  const n = job.images.length + 1;
  const lead = `Start the video exactly from <Picture ${n}> — it is the last frame of the previous shot: the first frame must match it (same camera position, framing, people, poses, lighting and frozen details), then continue seamlessly from there.`;
  return { ...job, images: [...job.images, framePath], prompt: `${lead}
${job.prompt}`, startFrame: framePath };
}

/** LoRA viết trong prompt (<lora:tên:độ_mạnh>): gỡ khỏi chữ, nối vào chuỗi LoRA; tên không có trên server -> lỗi. */
export function applyPromptLoras(job, available) {
  const r = parseLoraTags(job.prompt, available);
  return {
    job: { ...job, prompt: r.text, loras: mergeLoras(job.loras, r.loras) },
    errors: r.unknown.map((n) => ({ code: 'LORA_MISSING', message: `Server không có LoRA "${n}" (viết trong prompt)` })),
  };
}
