/* ============================================================================
 * 工作区存档桥接：把新工作台的项目真正写入 项目存档/
 * 独立于 app-ui.js，不改动主逻辑；只调用 window.appUI 的 exportProject / importProject。
 * 所有写盘经本机 workspace_server.py 的 /api/storage/* 接口，带启动 token、严格同源。
 * 不由本机服务打开（file://）时明确提示，绝不假装已保存。
 * ==========================================================================*/
(function () {
  'use strict';

  var BASE = (function () {
    try {
      if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol) && location.origin) return location.origin;
    } catch (e) { }
    return '';
  })();
  var START_CMD = 'python 角色提示词引导器/workspace_server.py';
  var TOKEN = '';
  var CURRENT = null;          /* {projectId, revision} */

  function notice(msg, isError) {
    var n = document.getElementById('hdState');
    if (n) { n.textContent = String(msg || ''); n.className = 'hd-state' + (isError ? ' err' : ''); }
    var box = document.getElementById('wsState');
    if (box) { box.textContent = String(msg || ''); box.className = 'hint' + (isError ? ' err' : ''); }
  }
  function errText(e) {
    var m = String((e && e.message) || e || '');
    if (/Failed to fetch|NetworkError|TypeError/i.test(m)) return '无法连接本机服务。请用 ' + START_CMD + ' 启动，再从其提供的地址打开页面。';
    return m.replace(/sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}/gi, '[已遮蔽]');
  }
  async function token() {
    if (TOKEN) return TOKEN;
    var r = await fetch(BASE + '/api/storage/config', { method: 'GET' });
    if (!r || !r.ok) throw new Error('本机服务未就绪（HTTP ' + (r ? r.status : '无响应') + '）');
    var j = await r.json();
    if (!j || !j.token) throw new Error('本机服务未返回访问 token');
    TOKEN = String(j.token);
    return TOKEN;
  }
  function headers(t) { return { 'Content-Type': 'application/json', 'X-Workspace-Token': t }; }

  async function saveToWorkspace(opts) {
    var silent = !!(opts && opts.silent);
    if (!BASE) throw new Error('当前是 file:// 直接打开，无法写入工作区。请启动本机服务：' + START_CMD + '，再从 http://127.0.0.1:8766/ 打开本页。');
    if (!window.appUI || typeof window.appUI.exportProject !== 'function') throw new Error('工作台尚未就绪');
    var t = await token();
    var payload = {
      projectId: CURRENT ? CURRENT.projectId : null,
      expectedRevision: CURRENT ? CURRENT.revision : 0,
      project: window.appUI.exportProject()
    };
    var r = await fetch(BASE + '/api/storage/save', { method: 'POST', headers: headers(t), body: JSON.stringify(payload) });
    var j = null;
    try { j = await r.json(); } catch (e) { }
    if (!r.ok || !j || !j.metadata) throw new Error((j && j.error && j.error.message) || ('保存失败 HTTP ' + r.status));
    CURRENT = { projectId: j.metadata.projectId, revision: j.metadata.revision };
    var where = '项目存档/' + String(j.metadata.path || '');
    if (!silent) { notice('已保存到工作区：' + where + '（' + j.metadata.updatedAt + '）'); renderList(); }
    return j.metadata;
  }

  /* 静默自动保存：复用同一项目 ID 递增版本，不刷新列表、不覆盖顶栏状态。
     服务端每次都会生成带北京时间微秒标签的快照并更新 project-latest.json。 */
  var autoSaveBusy = null;
  function autoSaveSilent() {
    if (autoSaveBusy) return autoSaveBusy;      /* 串行，避免并发 409 */
    autoSaveBusy = (async function () {
      try {
        return await saveToWorkspace({ silent: true });
      } catch (e) {
        /* 409 = 磁盘已有新版本；重新取一次最新 revision 再试一次 */
        if (/409|较新版本|Conflict/i.test(String((e && e.message) || e))) {
          try {
            var list = await listProjects();
            var cur = CURRENT && list.find(function (p) { return p.projectId === CURRENT.projectId; });
            if (cur) CURRENT.revision = cur.revision;
            return await saveToWorkspace({ silent: true });
          } catch (e2) { CURRENT = null; return await saveToWorkspace({ silent: true }); }
        }
        throw e;
      } finally { autoSaveBusy = null; }
    })();
    return autoSaveBusy;
  }

  async function listProjects() {
    var t = await token();
    var r = await fetch(BASE + '/api/storage/list', { method: 'GET', headers: headers(t) });
    if (!r.ok) throw new Error('读取存档列表失败 HTTP ' + r.status);
    var j = await r.json();
    return (j && Array.isArray(j.projects)) ? j.projects : [];
  }
  async function loadProject(id) {
    var t = await token();
    var r = await fetch(BASE + '/api/storage/load?id=' + encodeURIComponent(id), { method: 'GET', headers: headers(t) });
    var j = await r.json();
    if (!r.ok || !j || !j.project) throw new Error((j && j.error && j.error.message) || ('读取失败 HTTP ' + r.status));
    return j;
  }

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  var listHost = null;

  async function renderList() {
    if (!listHost) return;
    listHost.textContent = '';
    if (!BASE) { listHost.appendChild(el('div', 'hint', '需启动本机服务后才能读取工作区存档。')); return; }
    var items;
    try { items = await listProjects(); }
    catch (e) {
      var off = false;
      try { off = document.body.classList.contains('no-backend'); } catch (e2) { }
      listHost.appendChild(el('div', 'hint err', off ? '在线演示版读不到存档列表：本机服务未运行。' : errText(e)));
      return;
    }
    if (!items.length) { listHost.appendChild(el('div', 'hint', '当前工作区还没有存档。')); return; }
    items.slice(0, 12).forEach(function (p) {
      var row = el('div', 'ws-row', '');
      var info = el('div', 'ws-info', '');
      info.appendChild(el('div', 'ws-name', p.name || p.projectId));
      info.appendChild(el('div', 'hint', String(p.updatedAt || '') + ' · ' + String(p.projectId || '').slice(0, 12)));
      row.appendChild(info);
      var b = el('button', 'btn sm', '恢复');
      b.type = 'button';
      b.addEventListener('click', async function () {
        if (!window.confirm('恢复该存档会替换当前页面里的项目内容，确定继续？')) return;
        try {
          var j = await loadProject(p.projectId);
          window.appUI.importProject(j.project);
          CURRENT = { projectId: p.projectId, revision: p.revision };
          notice('已恢复存档：' + (p.name || p.projectId));
        } catch (e) { notice('恢复失败：' + errText(e), true); }
      });
      row.appendChild(b);
      listHost.appendChild(row);
    });
  }

  /* 旧引擎 apiDot() 在密钥就绪时会把「连接 AI」标签替换成裸模型名，
     用户会看不出这是接 API 的入口。这里在最后加载的脚本里包装它：
     保留状态灯与当前模型信息，但标签恒带「连接 AI」前缀。 */
  function fixApiLabel() {
    var original = window.apiDot;
    if (typeof original !== 'function' || original.__wrapped) return;
    var wrapped = function () {
      try { original(); } catch (e) { }
      var l = document.getElementById('sApiLbl');
      if (!l) return;
      var t = String(l.textContent || '').trim();
      if (!t) l.textContent = '连接 AI';
      else if (!/^连接 AI/.test(t)) l.textContent = '连接 AI · ' + t;
    };
    wrapped.__wrapped = true;
    window.apiDot = wrapped;
    try { wrapped(); } catch (e) { }
  }

  function mount() {
    fixApiLabel();
    var tools = document.querySelector('.hd-tools');
    if (!tools) return;
    var save = el('button', 'btn sm pri', '保存到工作区');
    save.type = 'button';
    save.id = 'hdSave';
    save.addEventListener('click', function () {
      save.disabled = true;
      notice('正在保存到工作区…');
      saveToWorkspace().catch(function (e) { notice('保存失败：' + errText(e), true); })
        .finally(function () { save.disabled = false; });
    });
    tools.insertBefore(save, tools.firstChild);

    var toggle = el('button', 'btn sm', '存档');
    toggle.type = 'button';
    var panel = el('div', 'ws-panel', '');
    panel.hidden = true;
    panel.appendChild(el('div', 'card-h', '工作区存档'));
    var offlineNow = false;
    try { offlineNow = document.body.classList.contains('no-backend'); } catch (e) { }
    var state = el('div', 'hint', (BASE && !offlineNow) ? '本机服务已连接，可保存与恢复。' : '未连接本机服务：' + START_CMD);
    if (offlineNow) state.className = 'hint err';
    state.id = 'wsState';
    panel.appendChild(state);
    listHost = el('div', 'ws-list', '');
    panel.appendChild(listHost);
    panel.appendChild(el('div', 'hint', '每次保存生成带北京时间微秒标签的快照，另更新 project-latest.json；不同项目独立 ID，不会互相覆盖。恢复需你主动确认。'));
    toggle.addEventListener('click', function () {
      panel.hidden = !panel.hidden;
      if (!panel.hidden) renderList();
    });
    var layout = document.querySelector('.layout') || document.body;
    var right = document.getElementById('context');
    if (right) right.insertBefore(panel, right.firstChild);
    else layout.appendChild(panel);
    tools.insertBefore(toggle, tools.firstChild);
    /* 探测已判为离线时（在线演示版），页头保存入口从一开始就置灰 */
    if (offlineNow && typeof window.__dimBackendEntries === 'function') {
      try { window.__dimBackendEntries(); } catch (e) { }
    }
  }

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
    else mount();
  }
  window.workspaceBridge = {
    save: saveToWorkspace, autoSaveSilent: autoSaveSilent,
    list: listProjects, load: loadProject,
    current: function () { return CURRENT; }, base: function () { return BASE; }
  };
})();
