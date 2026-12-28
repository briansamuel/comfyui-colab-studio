// Cấu hình Studio lưu lại được: prompt + model + tham số (LoRA, seed…) + ảnh đầu vào + batch count.
// Xuất / nhập dạng JSON để dùng lại hoặc chuyển máy.
import { uid } from './util.js';

export const PRESET_KIND = 'storyboard-studio-preset';
const clone = (v) => JSON.parse(JSON.stringify(v ?? {}));
const clampCount = (n) => Math.max(1, Math.min(16, Math.floor(Number(n) || 1)));

function clean(p) {
  return {
    kind: PRESET_KIND,
    version: 1,
    id: typeof p.id === 'string' && p.id ? p.id : uid(),
    name: String(p.name || '').trim() || 'Cấu hình',
    type: p.type === 'video' ? 'video' : 'image',
    model: String(p.model || ''),
    prompt: String(p.prompt || ''),
    negative: String(p.negative || ''),
    params: p.params && typeof p.params === 'object' && !Array.isArray(p.params) ? clone(p.params) : {},
    refs: Array.isArray(p.refs) ? p.refs.filter((x) => typeof x === 'string' && x) : [],
    batchCount: clampCount(p.batchCount),
    createdAt: Number(p.createdAt) || Date.now(),
  };
}

/** Form Studio hiện tại -> cấu hình (chỉ model đang chọn của loại đang chọn). */
export function makePreset(form, name, now = Date.now()) {
  const model = form.model?.[form.type] || '';
  return clean({ name, type: form.type, model, prompt: form.prompt, negative: form.negative, params: form.params?.[model], refs: form.refs, batchCount: form.batchCount, createdAt: now });
}

/** Một task đã chạy trong lịch sử Studio -> cấu hình. */
export function presetFromEntry(e, now = Date.now()) {
  const short = String(e.prompt || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  return clean({ name: [e.modelLabel || e.model, short].filter(Boolean).join(' · '), type: e.type, model: e.model, prompt: e.prompt, negative: e.negative, params: e.params, refs: e.refs, batchCount: 1, createdAt: now });
}

/** Đưa cấu hình vào form: giữ model / tham số của các model khác. */
export function presetToForm(form, p) {
  return {
    ...form,
    type: p.type,
    model: { ...(form.model || {}), [p.type]: p.model },
    prompt: p.prompt,
    negative: p.negative,
    params: { ...(form.params || {}), [p.model]: clone(p.params) },
    refs: [...p.refs],
    batchCount: p.batchCount,
  };
}

export function exportPresets(presets) {
  return JSON.stringify({ kind: `${PRESET_KIND}s`, version: 1, exportedAt: new Date().toISOString(), presets: presets.map(clean) }, null, 2);
}

/** Đọc file JSON: một cấu hình, mảng cấu hình, hoặc file xuất ({ presets: [...] }). */
export function parsePresets(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('File không phải JSON hợp lệ'); }
  const list = Array.isArray(data) ? data : Array.isArray(data?.presets) ? data.presets : [data];
  const ok = list.filter((p) => p && typeof p === 'object' && typeof p.model === 'string' && p.model && (p.type === 'image' || p.type === 'video'));
  if (!ok.length) throw new Error('File không có cấu hình Studio nào (cần type, model)');
  return ok.map(clean);
}
