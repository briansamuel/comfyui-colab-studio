// Client ComfyUI tối giản: REST + WebSocket. fetch/WebSocket tiêm vào được để test.
import { normalizeBase } from './util.js';

const AUDIO_EXT = /\.(mp3|wav|flac|ogg|m4a|opus|aac|mp4)$/i;
const VIDEO_EXT = /\.(mp4|webm|mkv|mov)$/i;
const TURBO_LORA = /_turbo_\d+step/i;

export class ComfyError extends Error {
  constructor(message, details = null) {
    super(message);
    this.name = 'ComfyError';
    this.details = details;
  }
}

/** Gộp lỗi validate của /prompt thành một câu đọc được. */
function describePromptError(body) {
  const parts = [];
  for (const [id, ne] of Object.entries(body?.node_errors || {})) {
    for (const e of ne.errors || []) parts.push(`${ne.class_type} #${id}: ${e.message}${e.details ? ` (${e.details})` : ''}`);
  }
  return parts.join('; ') || body?.error?.message || 'Comfy từ chối workflow';
}

export class ComfyClient {
  constructor(base, { fetch = globalThis.fetch, WebSocket = globalThis.WebSocket } = {}) {
    this.base = normalizeBase(base);
    this._fetch = (url, init) => fetch(url, init); // gọi rời, tránh "Illegal invocation"
    this._WS = WebSocket;
  }

  async _req(path, init) {
    let res;
    try {
      res = await this._fetch(this.base + path, init);
    } catch (e) {
      throw new ComfyError(`Không kết nối được server: ${e.message}`);
    }
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* không phải JSON */ }
    if (!res.ok) {
      if (path === '/api/prompt' && body) throw new ComfyError(describePromptError(body), body);
      throw new ComfyError(`HTTP ${res.status} ${path}`, body);
    }
    if (body === null && text) throw new ComfyError(`Server trả về dữ liệu lạ ở ${path} (link Colab có thể đã chết)`);
    return body;
  }

  _json(path, data) {
    return this._req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  }

  systemStats() {
    return this._req('/api/system_stats');
  }

  /** object_info của các loại node (mỗi loại hỏi một lần); loại server không có thì bỏ qua. */
  async nodeInfo(types) {
    const uniq = [...new Set(types)];
    const all = await Promise.all(uniq.map((t) => this._req(`/api/object_info/${encodeURIComponent(t)}`).catch(() => null)));
    const out = {};
    uniq.forEach((t, i) => { if (all[i]?.[t]) out[t] = all[i][t]; });
    return out;
  }

  async _options(node, field) {
    const info = await this._req(`/api/object_info/${node}`);
    const spec = info?.[node]?.input?.required?.[field] ?? [];
    // Dạng cũ: [[...lựa chọn], {...}]; dạng COMBO mới: ['COMBO', {options: [...]}]
    return Array.isArray(spec[0]) ? spec[0] : spec[1]?.options ?? [];
  }

  async listInputs() {
    const [images, media] = await Promise.all([this._options('LoadImage', 'image'), this._options('LoadAudio', 'audio')]);
    return { images, audios: media.filter((f) => AUDIO_EXT.test(f)) };
  }

  async listLoras() {
    return (await this._options('LoraLoaderModelOnly', 'lora_name')).filter((f) => !TURBO_LORA.test(f));
  }

  async upload(blob, filename, subfolder = '') {
    const fd = new FormData();
    fd.append('image', blob, filename);
    fd.append('type', 'input');
    fd.append('subfolder', subfolder);
    fd.append('overwrite', 'false');
    const r = await this._req('/api/upload/image', { method: 'POST', body: fd });
    return r.subfolder ? `${r.subfolder}/${r.name}` : r.name;
  }

  async queuePrompt(prompt, clientId) {
    return (await this._json('/api/prompt', { prompt, client_id: clientId })).prompt_id;
  }

  async history(promptId) {
    const h = await this._req(`/api/history/${encodeURIComponent(promptId)}`);
    return h?.[promptId] ?? null;
  }

  async _queue() {
    return this._req('/api/queue');
  }

  async queueState() {
    const q = await this._queue();
    return {
      running: new Set((q.queue_running || []).map((x) => x[1])),
      pending: new Set((q.queue_pending || []).map((x) => x[1])),
    };
  }

  async queueIds() {
    const q = await this._queue();
    return new Set([...(q.queue_running || []), ...(q.queue_pending || [])].map((x) => x[1]));
  }

  async cancel(promptId) {
    const q = await this._queue();
    if ((q.queue_running || []).some((x) => x[1] === promptId)) await this._json('/api/interrupt', { prompt_id: promptId });
    else await this._json('/api/queue', { delete: [promptId] });
  }

  viewUrl({ filename, subfolder = '', type = 'output' }, preview) {
    const q = new URLSearchParams({ filename, subfolder, type });
    if (preview) q.set('preview', preview);
    return `${this.base}/api/view?${q}`;
  }

  /** Mở WebSocket theo dõi tiến độ; trả hàm đóng. onMessage nhận {type, data}. */
  connectWs(clientId, onMessage, onClose) {
    const url = this.base.replace(/^http/, 'ws') + `/ws?clientId=${encodeURIComponent(clientId)}`;
    const ws = new this._WS(url);
    ws.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return; // ảnh preview nhị phân
      try { onMessage(JSON.parse(ev.data)); } catch { /* bỏ qua */ }
    };
    ws.onclose = () => onClose?.();
    ws.onerror = () => {};
    return () => { ws.onclose = null; ws.close(); };
  }
}

/**
 * Lấy file video từ một mục history. Comfy 0.42 lưu video của SaveVideo trong
 * outputs[id].images[{filename, subfolder, type:'output', metadata}] kèm animated:[true];
 * LoadVideo cũng xuất hiện ở đây với type 'input' nên file 'output' được xếp trước.
 */
export function extractVideoFiles(historyEntry, saveNodeId) {
  const outs = historyEntry?.outputs || {};
  const nodes = saveNodeId != null && outs[saveNodeId] ? [outs[saveNodeId]] : Object.values(outs);
  const files = [];
  for (const o of nodes) {
    for (const key of ['videos', 'images', 'gifs']) {
      for (const f of o?.[key] || []) {
        if (!f?.filename || !VIDEO_EXT.test(f.filename)) continue;
        const file = { filename: f.filename, subfolder: f.subfolder ?? '', type: f.type ?? 'output' };
        const m = f.metadata;
        if (m?.width && m?.height) Object.assign(file, { width: m.width, height: m.height });
        if (m?.duration) file.duration = m.duration;
        files.push(file);
      }
    }
  }
  return [...files.filter((f) => f.type === 'output'), ...files.filter((f) => f.type !== 'output')];
}

/** Ảnh đã lưu (type 'output') trong một mục history — vd khung cuối do SaveImage tạo. */
export function extractImageFiles(historyEntry) {
  const files = [];
  for (const o of Object.values(historyEntry?.outputs || {})) {
    for (const f of o?.images || []) {
      if (f?.filename && f.type === 'output' && /\.(png|jpe?g|webp)$/i.test(f.filename)) files.push({ filename: f.filename, subfolder: f.subfolder ?? '', type: 'output' });
    }
  }
  return files;
}
