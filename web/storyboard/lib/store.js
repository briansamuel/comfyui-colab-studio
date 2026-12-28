// Xuất / nhập dự án ra file JSON (chỉ chứa tên file trên server, không chứa ảnh/video).
import { uid } from './util.js';

const FORMAT = 'storyboard-project';
const ACTIVE = new Set(['queued', 'running']);

export function exportProject(project) {
  return JSON.stringify({ format: FORMAT, version: 1, project }, null, 2);
}

export function importProject(text, existingIds) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('File không phải JSON hợp lệ');
  }
  if (data?.format !== FORMAT || !data.project) throw new Error('File không phải dự án Storyboard');
  const p = data.project;
  if (existingIds.has(p.id)) p.id = uid();
  // Job đang chạy lúc xuất file thì không theo dõi được nữa.
  for (const s of p.scenes || []) for (const t of s.takes || []) if (ACTIVE.has(t.status)) t.status = 'lost';
  for (const f of p.films || []) if (ACTIVE.has(f.status)) f.status = 'lost';
  p.films ??= [];
  return p;
}
