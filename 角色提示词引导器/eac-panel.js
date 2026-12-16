(() => {
  'use strict';
  const root = document.getElementById('eac-panel');
  if (!root) return;
  const state = { base: 'http://127.0.0.1:8777', token: '', connected: false };
  root.innerHTML = `
    <div class="eac-head"><div><div class="eac-title">本机 EAC 受限接入</div><div class="eac-sub">仅状态检查与工作区素材登记；不会启动 EAC、修改原片或调用外部模型。</div></div><span class="eac-badge" data-role="badge">未连接</span></div>
    <div class="eac-grid">
      <div class="eac-field full"><label for="eac-url">桥接地址</label><input id="eac-url" value="http://127.0.0.1:8777" autocomplete="off" spellcheck="false"></div>
      <div class="eac-field full"><label for="eac-path">工作区内素材绝对路径</label><input id="eac-path" placeholder="例如 D:/素材/clip.mp4" autocomplete="off" spellcheck="false"></div>
    </div>
    <div class="eac-actions"><button class="primary" data-action="connect">连接并读取状态</button><button data-action="add">明确选择并登记素材</button><button data-action="refresh">刷新状态</button></div>
    <div class="eac-note">当前实际能力：可验证桥接健康状态，可登记工作区内普通媒体文件。EAC 项目、任意 timeline、render、export、剪映草稿均保持禁用，直到主 agent 完成隔离与路径审计。</div>
    <ul class="eac-list" data-role="assets"></ul><div class="eac-status" data-role="status">尚未连接。</div>`;
  const $ = (selector) => root.querySelector(selector);
  const badge = $('[data-role="badge"]');
  const status = $('[data-role="status"]');
  const assets = $('[data-role="assets"]');
  const setBadge = (text, kind) => { badge.textContent = text; badge.className = `eac-badge ${kind || ''}`; };
  const setStatus = (value) => { status.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2); };
  const baseUrl = () => {
    const value = $('#eac-url').value.trim().replace(/\/$/, '');
    const parsed = new URL(value);
    if (parsed.protocol !== 'http:' || parsed.hostname !== '127.0.0.1' || parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error('桥接地址必须是 http://127.0.0.1:端口');
    return value;
  };
  async function request(path, options = {}, auth = true) {
    const headers = { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(auth ? { 'X-EAC-Bridge-Token': state.token } : {}) };
    const response = await fetch(`${state.base}${path}`, { ...options, headers });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || `HTTP ${response.status}`);
    return body;
  }
  function renderAssets(items) {
    assets.innerHTML = '';
    for (const item of items || []) {
      const li = document.createElement('li');
      const code = document.createElement('code'); code.textContent = item.path;
      const label = document.createElement('span'); label.textContent = `${item.name} · ${item.state}`;
      li.append(label, code); assets.appendChild(li);
    }
  }
  async function connect() {
    state.base = baseUrl();
    const config = await request('/api/eac/config', {}, false);
    if (!config || typeof config.token !== 'string' || !config.token) throw new Error('桥接配置无效');
    state.token = config.token;
    const result = await request('/api/eac/status');
    state.connected = true; setBadge(result.eac === 'health_response_only' ? '已连接·仅预检' : '已连接·受限', 'ok');
    setStatus(result); await refreshAssets();
  }
  async function refreshAssets() { renderAssets((await request('/api/eac/assets')).assets); }
  async function addAsset() {
    if (!state.connected) await connect();
    const path = $('#eac-path').value.trim();
    if (!path || !window.confirm('确认仅登记这个工作区内素材？桥接不会复制、修改或渲染原片。')) return;
    const result = await request('/api/eac/assets', { method: 'POST', body: JSON.stringify({ path, confirm: true }) });
    setStatus(result); await refreshAssets();
  }
  $('[data-action="connect"]').addEventListener('click', () => connect().catch(error => { state.connected = false; setBadge('连接失败', 'bad'); setStatus(error.message); }));
  $('[data-action="add"]').addEventListener('click', () => addAsset().catch(error => setStatus(error.message)));
  $('[data-action="refresh"]').addEventListener('click', () => (state.connected ? request('/api/eac/status').then(setStatus).catch(error => setStatus(error.message)) : connect()).catch(error => setStatus(error.message)));
  window.eacPanel = { connect, addAsset, refreshAssets };
})();
