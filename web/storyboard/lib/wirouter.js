// WiRouter: cổng AI tương thích OpenAI. LLM viết kịch bản / chuốt prompt, gpt-image-2 tạo ảnh asset.

export const WIROUTER_BASE = 'https://api.wirouter.store/v1';

export class WiRouterClient {
  constructor(key, { fetch = globalThis.fetch, base = WIROUTER_BASE } = {}) {
    this.key = String(key || '').trim();
    this.base = base;
    this._fetch = (url, init) => fetch(url, init); // gọi rời, tránh "Illegal invocation"
  }

  async _req(path, init = {}) {
    if (!this.key) throw new Error('Chưa nhập API key WiRouter (trang Kết nối API)');
    const headers = { Authorization: `Bearer ${this.key}`, ...(init.headers || {}) };
    let res;
    try {
      res = await this._fetch(this.base + path, { ...init, headers });
    } catch (e) {
      throw new Error(`WiRouter: không kết nối được (${e.message})`);
    }
    const text = await res.text();
    let body = null;
    try { body = text ? JSON.parse(text) : null; } catch { /* không phải JSON */ }
    if (!res.ok) {
      const msg = body?.error?.message || body?.message || text.slice(0, 200) || res.statusText;
      throw new Error(`WiRouter ${res.status}: ${msg}`);
    }
    return body;
  }

  _json(path, data) {
    return this._req(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) });
  }

  async listModels() {
    const r = await this._req('/models');
    return (r?.data || []).map((m) => m.id).filter(Boolean).sort();
  }

  /** Trả nội dung text của câu trả lời đầu tiên. json=true yêu cầu model trả JSON. */
  async chat({ model, messages, json = false, temperature }) {
    const body = { model, messages };
    if (json) body.response_format = { type: 'json_object' };
    if (temperature != null) body.temperature = temperature;
    let r;
    try {
      r = await this._json('/chat/completions', body);
    } catch (e) {
      // Một số model qua WiRouter không nhận response_format: gửi lại không có nó.
      if (!json || !/WiRouter 400/.test(e.message)) throw e;
      delete body.response_format;
      r = await this._json('/chat/completions', body);
    }
    const content = r?.choices?.[0]?.message?.content;
    if (typeof content !== 'string') throw new Error('WiRouter: câu trả lời không có nội dung');
    return content;
  }

  /**
   * Tạo ảnh. references (Blob[]) có -> /images/edits (giữ nhân vật theo ảnh mẫu).
   * Trả mảng URL ảnh (http hoặc data:).
   */
  async image({ prompt, model = 'gpt-image-2', n = 1, size = '1024x1024', references = [] }) {
    let r;
    if (references.length) {
      const fd = new FormData();
      fd.append('model', model);
      fd.append('prompt', prompt);
      fd.append('n', String(n));
      fd.append('size', size);
      references.forEach((b, i) => fd.append('image[]', b, `ref${i}.png`));
      r = await this._req('/images/edits', { method: 'POST', body: fd });
    } else {
      r = await this._json('/images/generations', { model, prompt, n, size });
    }
    const out = (r?.data || []).map((d) => d.url || (d.b64_json ? `data:image/png;base64,${d.b64_json}` : null)).filter(Boolean);
    if (!out.length) throw new Error('WiRouter: không nhận được ảnh nào');
    return out;
  }
}
