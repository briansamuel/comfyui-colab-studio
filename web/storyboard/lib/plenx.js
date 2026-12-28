// PlenX AI: video/ảnh cloud. Job bất đồng bộ -> poll /status/{task_id}.

export const PLENX_BASE = 'https://api.plenxai.com/api/v1/developer';

async function blobToBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/** Lỗi PlenX ngắn gọn. Lỗi validate (422) có trường input chứa nguyên dữ liệu gửi đi (có khi vài MB) — không chép lại. */
function describeError(body, text, fallback) {
  const d = body?.detail;
  let msg;
  if (Array.isArray(d)) msg = d.map((x) => `${(x.loc || []).join('.')}: ${x.msg || x.type || 'lỗi'}`).join('; ');
  else if (typeof d === 'string') msg = d;
  else msg = body?.message || body?.error || String(text || '').slice(0, 200) || fallback;
  return String(msg).slice(0, 300);
}

export class PlenxClient {
  constructor(key, { fetch = globalThis.fetch, base = PLENX_BASE } = {}) {
    this.key = String(key || '').trim();
    this.base = base;
    this._fetch = (url, init) => fetch(url, init); // gọi rời, tránh "Illegal invocation"
  }

  async _req(path, init = {}, { auth = true, allow404 = false, raw = false } = {}) {
    if (auth && !this.key) throw new Error('Chưa nhập API key PlenX (trang Kết nối API)');
    const headers = { ...(auth ? { 'X-API-Key': this.key } : {}), ...(init.headers || {}) };
    let res;
    try {
      res = await this._fetch(this.base + path, { ...init, headers });
    } catch (e) {
      throw new Error(`PlenX: không kết nối được (${e.message})`);
    }
    if (allow404 && res.status === 404) return null;
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* không phải JSON */ }
    if (!res.ok) throw new Error(`PlenX ${res.status}: ${describeError(body, text, res.statusText)}`);
    // Lỗi nghiệp vụ (hết credit, quá số job đồng thời...) vẫn là HTTP 200.
    if (!raw && body && body.success === false) throw new Error(`PlenX: ${body.message || body.error || 'yêu cầu bị từ chối'}`);
    return body;
  }

  _json(path, data) {
    return this._req(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  }

  async _task(path, data) {
    const r = await this._json(path, data);
    if (!r?.task_id) throw new Error('PlenX: không nhận được task_id');
    return r.task_id;
  }

  /** Danh sách model + bảng giá (không cần key). */
  models() {
    return this._req('/models', {}, { auth: false });
  }

  videoOmni(body) {
    return this._task('/generate/video-omni', body);
  }

  image(body) {
    return this._task('/generate/image', body);
  }

  /** Trạng thái task; null khi task không còn (404). */
  status(taskId) {
    // raw: task lỗi có thể trả 200 + success:false — để reconcilePlenx đọc, không ném.
    return this._req(`/status/${encodeURIComponent(taskId)}`, {}, { allow404: true, raw: true });
  }

  async uploadDirect(blob, filename, mediaType = 'image') {
    // Docs ghi "data" nhưng API thật đòi image_data (422 nếu thiếu).
    const r = await this._json('/media-upload/direct', { image_data: await blobToBase64(blob), filename, media_type: mediaType });
    const url = r?.url || r?.cdn_url;
    if (!url) throw new Error('PlenX: upload không trả URL');
    return url;
  }
}

/** Tag tham chiếu của MiniMax H3 -> dạng PlenX dùng trong ví dụ R2V. */
export const plenxTags = (prompt) =>
  String(prompt ?? '').replace(/<Picture (\d+)>/g, '<IMAGE_$1>').replace(/<Audio (\d+)>/g, '<AUDIO_$1>');

/** Job một cảnh (lib/job.js makeJob) -> body /generate/video-omni. urls: file -> URL công khai. */
export function buildVideoBody(job, urls, { model, resolution, generateAudio } = {}) {
  const body = { prompt: plenxTags(job.prompt), model };
  if (job.images.length) body.reference_images = job.images.map((f) => urls[f]);
  if (job.audios.length) body.reference_audios = job.audios.map((f) => urls[f]);
  body.duration = job.durationSec;
  body.aspect_ratio = String(job.aspect || '').split(' ')[0];
  if (job.resolution || resolution) body.resolution = job.resolution || resolution;
  if (generateAudio != null) body.generate_audio = !!generateAudio;
  return body;
}

/** Đối chiếu take PlenX với body /status. */
export function reconcilePlenx(take, body) {
  if (!body) return { status: 'lost' };
  switch (body.status) {
    case 'completed': {
      if (!body.result_url) return { status: 'error', error: 'PlenX: xong nhưng không có result_url' };
      let filename = null;
      try { filename = decodeURIComponent(new URL(body.result_url, 'https://x.invalid/').pathname.split('/').pop()); } catch { /* URL lạ */ }
      return { status: 'done', file: { url: body.result_url, thumb: body.thumbnail_url || null, filename: filename || 'video.mp4' } };
    }
    case 'error':
      return { status: 'error', error: `PlenX: ${body.error_message || body.message || body.error || 'lỗi không rõ'}` };
    case 'processing':
      return { status: 'running' };
    case 'queued':
      return { status: take.status };
    default:
      if (body.success === false) return { status: 'error', error: `PlenX: ${body.message || body.error || 'task lỗi'}` };
      return { status: take.status };
  }
}

const PLENX_MAX_MS = 2 * 3600e3;

/** Lỗi khi hỏi trạng thái: key hỏng -> dừng ngay; mạng lỗi kéo dài quá 2 giờ -> dừng. null = thử lại sau. */
export function plenxFailure(take, err, now = Date.now()) {
  const msg = err?.message || String(err);
  if (/PlenX 40[13]|API key/i.test(msg)) return { status: 'error', error: msg };
  if (now - (take.createdAt || now) > PLENX_MAX_MS) return { status: 'error', error: `PlenX: mất liên lạc quá 2 giờ — ${msg}` };
  return null;
}

/** Task chờ / chạy quá 2 giờ thì coi như hỏng. */
export function plenxTimeout(take, now = Date.now()) {
  return now - (take.createdAt || now) > PLENX_MAX_MS ? { status: 'error', error: 'PlenX: task chờ quá 2 giờ, đã ngừng theo dõi' } : null;
}
