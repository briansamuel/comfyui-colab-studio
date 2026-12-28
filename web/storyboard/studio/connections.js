// Màn hình Kết nối API: ComfyUI (Colab) · WiRouter · PlenX + bảng phân vai.
import { PLENX_BASE } from '../lib/plenx.js';
import { WIROUTER_BASE } from '../lib/wirouter.js';
import {
  esc, icon, loadState, patch, refreshComfy, registerActions, registerFields, render, send, slots, st, toast, ui,
} from './core.js';

const statusPill = (state, text) => `<span class="status ${state}"><span class="dot ${state === 'ok' ? 'ok' : state === 'err' ? 'err' : 'warn'}"></span>${esc(text)}</span>`;
const prov = (name) => st.settings?.providers?.[name] || {};

function comfyCard() {
  const c = ui.conn;
  const state = c.status === 'ok' ? statusPill('ok', 'Đã kết nối') : c.status === 'err' ? statusPill('err', 'Lỗi kết nối') : statusPill('warn', 'Chưa kết nối');
  return `<section class="card prov${c.status === 'ok' ? '' : ' need'}" aria-labelledby="pv-comfy">
    <div class="prov-head"><span class="logo" style="background:#1A2420;color:var(--ok-fg)">CU</span>
      <div class="grow"><h2 id="pv-comfy">ComfyUI · Colab</h2><p>Video MiniMax H3 · ghép phim · thư viện input</p></div>${state}</div>
    <label class="field"><span>Link server <small>(đổi mỗi phiên Colab)</small></span>
      <input class="input mono" id="comfy-url" value="${esc(st.server.base || '')}" placeholder="https://xxx.trycloudflare.com" spellcheck="false" style="font-size:12.5px" /></label>
    ${c.status === 'err' ? `<div class="msg err">${esc(c.info)}</div>` : ''}
    <dl class="kv">
      <dt>GPU</dt><dd>${esc(c.gpu || '—')}</dd>
      <dt>ComfyUI</dt><dd>${esc(c.version || '—')}</dd>
      <dt>Thư viện</dt><dd>${esc(c.status === 'ok' ? c.info : '—')}</dd>
    </dl>
    <div class="row" style="margin-top:auto">
      <button type="button" class="btn grow" data-act="comfy-connect">${icon('link')} Kết nối &amp; kiểm tra</button>
      <button type="button" class="btn btn-ghost" data-act="media-clear" title="Quên các file đã chuyển giữa ComfyUI và PlenX; lần chạy sau sẽ tải lại">Xoá cache file</button>
    </div>
  </section>`;
}

function wirouterCard() {
  const p = prov('wirouter');
  const t = ui.providers.wirouter;
  const state = !p.key ? statusPill('warn', 'Chưa có key') : t?.ok ? statusPill('ok', 'Đã kết nối') : t?.error ? statusPill('err', 'Lỗi') : statusPill('warn', 'Chưa kiểm tra');
  const models = t?.models || [];
  const chatOpts = [...new Set([p.chatModel, ...models.filter((m) => !/image/i.test(m))])].filter(Boolean);
  const imgOpts = [...new Set([p.imageModel, ...models.filter((m) => /image/i.test(m))])].filter(Boolean);
  return `<section class="card prov${p.key ? '' : ' need'}" aria-labelledby="pv-wr">
    <div class="prov-head"><span class="logo" style="background:#1C2236;color:var(--tag)">WR</span>
      <div class="grow"><h2 id="pv-wr">WiRouter</h2><p>LLM viết kịch bản, chuốt prompt · ảnh asset</p></div>${state}</div>
    <label class="field"><span>Base URL <small>(tương thích OpenAI)</small></span><input class="input mono" value="${WIROUTER_BASE}" readonly style="font-size:12.5px;color:var(--text-2)" /></label>
    <label class="field"><span>API key <small>— gửi qua Authorization: Bearer</small></span>
      <input class="input mono" type="password" data-prov="wirouter.key" value="${esc(p.key || '')}" placeholder="Dán API key WiRouter" autocomplete="off" spellcheck="false" /></label>
    ${t?.error ? `<div class="msg err">${esc(t.error)}</div>` : ''}
    <div class="grid2">
      <label class="field"><span>Model viết</span><select class="input" data-prov="wirouter.chatModel">${chatOpts.map((m) => `<option${m === p.chatModel ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select></label>
      <label class="field"><span>Model ảnh</span><select class="input" data-prov="wirouter.imageModel">${imgOpts.map((m) => `<option${m === p.imageModel ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select></label>
    </div>
    <p class="hint">${t?.ok ? `${models.length} model khả dụng` : 'Bấm kiểm tra để tải danh sách model'}</p>
    <button type="button" class="btn" data-act="provider-test" data-name="wirouter" style="margin-top:auto"${p.key ? '' : ' disabled'}>Kiểm tra &amp; tải danh sách model</button>
  </section>`;
}

function plenxCard() {
  const p = prov('plenx');
  const t = ui.providers.plenx;
  const state = !p.key ? statusPill('warn', 'Chưa có key') : t?.ok ? statusPill('ok', 'Key hợp lệ') : t?.error ? statusPill('err', 'Lỗi') : statusPill('warn', 'Chưa kiểm tra');
  const vids = [...new Set([p.videoModel, ...(t?.videoModels || [])])].filter(Boolean);
  return `<section class="card prov${p.key ? '' : ' need'}" aria-labelledby="pv-px">
    <div class="prov-head"><span class="logo" style="background:#2A2216;color:var(--accent-fg)">PX</span>
      <div class="grow"><h2 id="pv-px">PlenX AI</h2><p>Video cloud · ảnh · tham chiếu ảnh/audio</p></div>${state}</div>
    <label class="field"><span>Base URL</span><input class="input mono" value="${PLENX_BASE}" readonly style="font-size:12.5px;color:var(--text-2)" /></label>
    <label class="field"><span>API key <small>— gửi qua header X-API-Key</small></span>
      <input class="input mono" type="password" data-prov="plenx.key" value="${esc(p.key || '')}" placeholder="pk_…" autocomplete="off" spellcheck="false" /></label>
    ${t?.error ? `<div class="msg err">${esc(t.error)}</div>` : ''}
    <div class="grid2">
      <label class="field"><span>Model video</span><select class="input" data-prov="plenx.videoModel">${vids.map((m) => `<option${m === p.videoModel ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select></label>
      <label class="field"><span>Độ phân giải</span><select class="input" data-prov="plenx.resolution">${['720p', '1080p'].map((r) => `<option${r === p.resolution ? ' selected' : ''}>${r}</option>`).join('')}</select></label>
    </div>
    <label class="field"><span>Model ảnh <small>— để trống = mặc định của PlenX</small></span><select class="input" data-prov="plenx.imageModel"><option value=""${!p.imageModel ? ' selected' : ''}>(mặc định)</option>${[...new Set([p.imageModel, ...(t?.imageModels || [])])].filter(Boolean).map((m) => `<option${m === p.imageModel ? ' selected' : ''}>${esc(m)}</option>`).join('')}</select></label>
    <label class="check"><input type="checkbox" data-prov="plenx.generateAudio"${p.generateAudio !== false ? ' checked' : ''} /> Tạo âm thanh kèm video</label>
    <label class="check" style="align-items:flex-start"><input type="checkbox" data-prov="plenx.allowTunnelAudio"${p.allowTunnelAudio ? ' checked' : ''} />
      <span>Gửi link ComfyUI cho audio tham chiếu<br /><small class="hint">PlenX không nhận upload audio. Bật thì link tunnel ComfyUI của bạn sẽ được gửi cho PlenX — ai có link đều dùng được ComfyUI của bạn.</small></span></label>
    <div class="row" style="margin-top:auto">
      <button type="button" class="btn grow" data-act="provider-test" data-name="plenx"${p.key ? '' : ' disabled'}>Kiểm tra key</button>
      <a class="btn btn-ghost" href="https://plenxai.com/docs" target="_blank" rel="noopener">Lấy key</a>
    </div>
  </section>`;
}

function rolesTable() {
  const roles = st.settings?.roles || { image: 'wirouter', video: 'comfy' };
  const wr = prov('wirouter');
  const px = prov('plenx');
  const row = (task, hint, provider, model, cost) => `<tr><th scope="row">${task}<small>${hint}</small></th><td>${provider}</td><td class="mono" style="font-size:12.5px;color:var(--text-2)">${esc(model)}</td><td class="muted">${cost}</td></tr>`;
  return `<section class="card" style="padding:18px;margin-top:20px" aria-labelledby="roles-h">
    <div class="row" style="margin-bottom:10px"><h2 id="roles-h" class="grow" style="margin:0;font-size:17px">Phân vai — việc nào dùng dịch vụ nào</h2><span class="hint">Từng cảnh vẫn đổi được engine</span></div>
    <div style="overflow-x:auto"><table class="roles">
      <thead><tr><th scope="col">Việc</th><th scope="col">Dịch vụ</th><th scope="col">Model</th><th scope="col">Chi phí</th></tr></thead>
      <tbody>
        ${row('Viết kịch bản &amp; tách cảnh', 'Tạo dự án / AI tách cảnh', 'WiRouter', wr.chatModel || '—', 'theo token')}
        ${row('Chuốt prompt từng cảnh', 'nút "Chuốt prompt"', 'WiRouter', wr.chatModel || '—', 'theo token')}
        ${row('Ảnh nhân vật, bối cảnh', 'Kho Assets → Tạo ảnh',
    `<select class="input" data-role="image" aria-label="Dịch vụ tạo ảnh" style="min-height:38px">${[['wirouter', 'WiRouter'], ['plenx', 'PlenX'], ['krea2', 'ComfyUI · Krea2'], ['qwen21', 'ComfyUI · Qwen Image 2.1'], ['qwenedit', 'ComfyUI · Qwen Edit']].map(([v, l]) => `<option value="${v}"${(roles.image || 'wirouter') === v ? ' selected' : ''}>${l}</option>`).join('')}</select>`,
    { plenx: 'PlenX image', krea2: 'krea2_turbo (8 bước)', qwen21: 'qwen_image_2.1 (Turbo 8 bước)', qwenedit: 'qwen_image_edit_2511 (Lightning 4 bước)' }[roles.image] || wr.imageModel || 'gpt-image-2',
    ['krea2', 'qwen21', 'qwenedit'].includes(roles.image) ? 'GPU Colab của bạn' : 'theo ảnh')}
        ${row('Video cảnh quay (mặc định dự án mới)', 'đổi được từng cảnh',
    `<select class="input" data-role="video" aria-label="Engine video mặc định" style="min-height:38px"><option value="comfy"${roles.video !== 'plenx' ? ' selected' : ''}>ComfyUI · Colab</option><option value="plenx"${roles.video === 'plenx' ? ' selected' : ''}>PlenX</option></select>`,
    roles.video === 'plenx' ? px.videoModel || 'seedance-2.0' : 'MiniMax H3 ref2va', roles.video === 'plenx' ? 'credit theo giây' : 'GPU Colab của bạn')}
        ${row('Ghép phim', 'nối clip theo thứ tự storyboard', 'ComfyUI · Colab', 'ConcatenateVideo', 'miễn phí')}
      </tbody>
    </table></div>
  </section>`;
}

// ---------- Đồng bộ Supabase ----------
let syncInfo = null;
async function loadSyncInfo() {
  try { syncInfo = await send('sync:status'); } catch (e) { syncInfo = { error: e.message }; }
  render();
}
const ago = (ms) => {
  if (!ms) return 'chưa đồng bộ';
  const s = Math.round((Date.now() - ms) / 1000);
  return s < 60 ? `${s} giây trước` : s < 3600 ? `${Math.round(s / 60)} phút trước` : new Date(ms).toLocaleString('vi-VN');
};

function syncCard() {
  if (!syncInfo) { loadSyncInfo(); return '<section class="card prov"><p class="hint">Đang đọc trạng thái đồng bộ…</p></section>'; }
  const i = syncInfo;
  const state = i.loggedIn ? (i.error ? statusPill('err', 'Lỗi đồng bộ') : statusPill('ok', 'Đang đồng bộ')) : statusPill('warn', 'Chưa đăng nhập');
  return `<section class="card prov${i.loggedIn ? '' : ' need'}" aria-labelledby="pv-sync">
    <div class="prov-head"><span class="logo" style="background:#13261F;color:#3ECF8E">SB</span>
      <div class="grow"><h2 id="pv-sync">Đồng bộ (Supabase)</h2><p>Đăng nhập Google · dự án, task Studio, cấu hình, cài đặt — mọi profile / máy</p></div>${state}</div>
    ${i.loggedIn ? `<p style="margin:0">Tài khoản: <b>${esc(i.email || '(không rõ email)')}</b> · ${esc(ago(i.lastSync))}</p>` : ''}
    ${i.error ? `<div class="msg err">${esc(i.error)}</div>` : ''}
    <label class="field"><span>Project URL</span><input class="input mono" data-sync="url" value="${esc(i.url || '')}" spellcheck="false" style="font-size:12.5px" /></label>
    <label class="field"><span>Publishable key <small>— khoá công khai; KHÔNG dán secret key</small></span><input class="input mono" data-sync="key" value="${esc(i.key || '')}" spellcheck="false" style="font-size:12.5px" /></label>
    <label class="field"><span>Redirect URL của extension <small>— thêm vào Supabase → Authentication → URL Configuration</small></span><input class="input mono" value="${esc(i.redirect || '')}" readonly style="font-size:12.5px;color:var(--text-2)" /></label>
    <label class="check"><input type="checkbox" data-sync="auto"${i.auto !== false ? ' checked' : ''} /> Tự đồng bộ (sau mỗi thay đổi và mỗi phút)</label>
    <p class="hint" style="margin:0">Không đồng bộ API key WiRouter / PlenX. Ảnh, video vẫn ở Drive — chỉ đồng bộ tên file.</p>
    <div class="row" style="margin-top:auto">
      ${i.loggedIn
    ? `<button type="button" class="btn grow" data-act="sync-now">Đồng bộ ngay</button><button type="button" class="btn btn-ghost" data-act="sync-logout">Đăng xuất</button>`
    : `<button type="button" class="btn btn-cta grow" data-act="sync-login">Đăng nhập Google</button>`}
    </div>
  </section>`;
}

export function renderConnections(view) {
  const s = slots(view, 'connections', ['c-head', 'c-cards', 'c-roles'], 'page');
  patch(s['c-head'], `<div class="page-head"><div class="grow"><h1 style="font-size:26px">Kết nối API</h1>
    <p>Key chỉ lưu trong trình duyệt này (chrome.storage của extension) và chỉ gửi tới đúng nhà cung cấp.</p></div></div>`);
  patch(s['c-cards'], `<div class="prov-grid">${comfyCard()}${wirouterCard()}${plenxCard()}${syncCard()}</div>`);
  patch(s['c-roles'], rolesTable());
}

export async function testProvider(name) {
  try {
    const r = await send('provider:test', { name });
    ui.providers[name] = { ok: true, ...r };
  } catch (e) {
    ui.providers[name] = { ok: false, error: e.message };
  }
  render();
  return ui.providers[name];
}

registerActions({
  'sync-login': async () => {
    toast('Đang mở cửa sổ đăng nhập Google…');
    try {
      const r = await send('sync:login');
      toast(`Đã đăng nhập ${r.email || ''} — đã đồng bộ`);
      await loadState();
    } catch (e) {
      toast(e.message, true);
    }
    return loadSyncInfo();
  },
  'sync-logout': async () => {
    if (!confirm('Đăng xuất khỏi đồng bộ? Dữ liệu trên máy này vẫn giữ nguyên.')) return undefined;
    await send('sync:logout');
    return loadSyncInfo();
  },
  'sync-now': async () => {
    try {
      const r = await send('sync:now');
      toast(`Đã đồng bộ: nhận ${r.pulled}, gửi ${r.pushed} mục`);
      await loadState();
    } catch (e) {
      toast(e.message, true);
    }
    return loadSyncInfo();
  },
  'comfy-connect': async () => {
    const base = document.getElementById('comfy-url')?.value.trim();
    if (!base) return toast('Hãy dán link ComfyUI', true);
    await send('server:set', { base });
    await loadState();
    ui.conn = { status: 'idle', info: 'Đang kết nối…' };
    render();
    await refreshComfy();
    toast(ui.conn.status === 'ok' ? 'Đã kết nối ComfyUI' : `ComfyUI: ${ui.conn.info}`, ui.conn.status !== 'ok');
  },
  'media-clear': async () => {
    await send('media:clear');
    toast('Đã xoá cache file — lần chạy sau sẽ tải lại file cần thiết');
  },
  'provider-test': async (el) => {
    const name = el.dataset.name;
    el.disabled = true;
    const r = await testProvider(name);
    toast(r.ok ? `${name === 'plenx' ? 'PlenX' : 'WiRouter'}: kết nối được` : r.error, !r.ok);
  },
});

registerFields((el) => {
  if (el.dataset.sync) {
    const k = el.dataset.sync;
    if (k === 'key' && /^sb_secret_/i.test(el.value.trim())) {
      toast('Đây là SECRET key — không dùng trong extension. Hãy dán publishable key (sb_publishable_…).', true);
      el.value = syncInfo?.key || '';
      return null;
    }
    return send('sync:config', { [k]: el.type === 'checkbox' ? el.checked : el.value }).then(loadSyncInfo).catch((e) => toast(e.message, true));
  }
  if (el.dataset.prov) {
    const [name, key] = el.dataset.prov.split('.');
    const value = el.type === 'checkbox' ? el.checked : el.value.trim();
    ui.providers[name] = undefined; // key/model đổi -> cần kiểm tra lại
    return send('settings:set', { providers: { [name]: { [key]: value } } }).then(async () => {
      await loadState();
      render();
      if (key === 'key' && value) testProvider(name);
    }).catch((e) => toast(e.message, true));
  }
  if (el.dataset.role) {
    return send('settings:set', { roles: { [el.dataset.role]: el.value } }).then(loadState).then(render).catch((e) => toast(e.message, true));
  }
  return undefined;
});
