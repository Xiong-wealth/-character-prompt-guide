/* ============================================================================
 * 任务运行时：后台任务队列 + 进度条 + 任务台账 + 自动保存
 * 独立于 app-ui.js / workspace_bridge.js，通过事件与公开 API 松耦合。
 *
 * 设计要点：
 *  - 有本机服务时，AI 任务提交到 /api/task/submit，由后端线程继续执行；
 *    页面关闭后任务仍在跑，重开页面读台账接回结果。
 *  - 无本机服务（file://）时降级为浏览器直连，并明确标注「关页会中断」，不撒谎。
 *  - 输入即存 localStorage；有服务时静默落盘到工作区（防抖，不打扰用户）。
 *  - 进度条显示阶段、耗时、重试轮次、已接收字数，以及「关页后仍在运行」状态。
 *  - 密钥只在内存中转交给本机 127.0.0.1 服务，绝不写 localStorage、日志或结果文件。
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
  var SERVE_URL = 'http://127.0.0.1:8766/';
  /* 内置预览、file:// 或其它端口都不是本机服务同源，服务端会拒绝跨源请求。
     这里如实给出原因与正确打开方式，不假装后台能力可用。 */
  function environmentHint() {
    var proto = (typeof location !== 'undefined' && location.protocol) || '';
    if (proto === 'file:') return '当前是 file:// 打开：本地缓存可用，但后台任务与磁盘落盘不可用';
    if (BASE && !/^http:\/\/127\.0\.0\.1:(8766|879[0-9])\/?$/.test(BASE)) {
      return '当前是内置预览/非本机服务地址，后台任务与磁盘落盘不可用（严格同源校验）';
    }
    return '本机服务未启动';
  }
  var TASKS_KEY = 'workbench-tasks-v1';
  var POLL_MS = 700;
  var TOKEN = '';
  var backendOk = null;          /* null=未探测, true/false=已探测 */
  var polling = {};
  var currentProgress = null;
  var lastSaveLabel = '';
  var saveTimer = null;
  var lastSavedJson = '';

  function $(id) { return document.getElementById(id); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  function nowLabel() {
    var d = new Date();
    function p(n) { return String(n).padStart(2, '0'); }
    return p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
  }
  function readTasks() {
    try {
      var r = localStorage.getItem(TASKS_KEY);
      var a = r ? JSON.parse(r) : [];
      return Array.isArray(a) ? a : [];
    } catch (e) { return []; }
  }
  function writeTasks(a) {
    try { localStorage.setItem(TASKS_KEY, JSON.stringify(a.slice(-30))); } catch (e) { }
  }
  function upsertTask(t) {
    var a = readTasks(), found = false;
    for (var i = 0; i < a.length; i++) {
      if (a[i].id === t.id) { a[i] = Object.assign({}, a[i], t); found = true; break; }
    }
    if (!found) a.push(t);
    writeTasks(a);
  }
  function errText(e) {
    var m = String((e && e.message) || e || '');
    if (/Failed to fetch|NetworkError/i.test(m)) return '本机服务未启动；请运行 ' + START_CMD + ' 并从其地址打开页面';
    return m.replace(/sk-[A-Za-z0-9_-]{12,}|Bearer\s+[A-Za-z0-9._-]{12,}/gi, '[已遮蔽]');
  }
  async function token() {
    if (TOKEN) return TOKEN;
    var r = await fetch(BASE + '/api/storage/config', { method: 'GET' });
    if (!r || !r.ok) throw new Error('本机服务未就绪');
    var j = await r.json();
    if (!j || !j.token) throw new Error('本机服务未返回 token');
    TOKEN = String(j.token);
    return TOKEN;
  }
  function hdrs(t) { return { 'Content-Type': 'application/json', 'X-Workspace-Token': t }; }

  /* ---------------- 后端能力探测 ---------------- */
  async function probe(force) {
    if (!BASE) { backendOk = false; return false; }
    if (!force && backendOk !== null) return backendOk;
    try {
      var t = await token();
      var r = await fetch(BASE + '/api/task/list', { method: 'GET', headers: hdrs(t) });
      backendOk = !!(r && r.ok);
    } catch (e) { backendOk = false; }
    return backendOk;
  }
  function available() { return backendOk === true; }

  /* ---------------- 在线演示降级（本机服务不可用时） ----------------
   * 加载时静默探测一次本机服务：3 秒超时，失败不抛异常、不阻塞首屏。
   * 线上 Pages 打开时 127.0.0.1 必然不可达（混合内容被浏览器阻断），
   * 这里提前讲清「哪些功能仍可用」，而不是等用户点了才看到报错。 */
  function quickProbe() {
    return new Promise(function (resolve) {
      if (!BASE || typeof fetch !== 'function') { resolve(false); return; }
      var done = false, ctl = null;
      var timer = setTimeout(function () {
        if (done) return; done = true;
        try { if (ctl) ctl.abort(); } catch (e) { }
        resolve(false);
      }, 3000);
      function fin(v) { if (done) return; done = true; clearTimeout(timer); resolve(v); }
      try {
        if (typeof AbortController === 'function') ctl = new AbortController();
        fetch(String(BASE).replace(/\/+$/, '') + '/api/storage/config', {
          method: 'GET', cache: 'no-store', signal: ctl ? ctl.signal : undefined
        }).then(function (r) { fin(!!(r && r.ok)); }).catch(function () { fin(false); });
      } catch (e) { fin(false); }
    });
  }
  function showOfflineBanner() {
    if ($('onlineDemoBanner')) return;
    var proto = (typeof location !== 'undefined' && location.protocol) || '';
    var head = proto === 'file:' ? '离线打开模式' : '在线演示版';
    var bar = el('div', 'offline-banner', '');
    bar.id = 'onlineDemoBanner';
    var txt = el('div', 'ob-text', '');
    txt.appendChild(el('strong', '', head + '：'));
    txt.appendChild(document.createTextNode('界面、角色维度引导、提示词拼装与导出可正常使用；提示词库检索会降级为离线索引（仅初筛、无原文），项目存档、后台任务需要在本机运行 '));
    txt.appendChild(el('code', '', START_CMD));
    txt.appendChild(document.createTextNode(' 后从 ' + SERVE_URL + ' 打开。'));
    bar.appendChild(txt);
    var x = el('button', 'btn sm ghost', '知道了');
    x.type = 'button';
    /* 只收起横幅：置灰状态反映的是真实能力缺失，不随横幅一起解除 */
    x.addEventListener('click', function () {
      if (bar.parentNode) bar.parentNode.removeChild(bar);
    });
    bar.appendChild(x);
    try { document.body.insertBefore(bar, document.body.firstChild); } catch (e) { return; }
    /* 置灰依赖后端的入口（存档面板等），避免点了才报错 */
    try { document.body.classList.add('no-backend'); } catch (e) { }
    dimBackendEntries();
  }

  /* 把依赖本机服务的入口标记为不可用：页头「保存到工作区」禁用，
     存档面板顶部改成本机服务启动引导，不再显示「已连接」。 */
  function dimBackendEntries() {
    try {
      var s = document.getElementById('hdSave');
      if (s) {
        s.disabled = true;
        s.classList.add('needs-local');
        s.textContent = '保存到工作区 · 需本地服务';
        s.title = '需本地服务：' + START_CMD;
      }
      var ws = document.getElementById('wsState');
      if (ws) {
        ws.textContent = '在线演示版：项目存档需在本机运行 ' + START_CMD + ' 后从 ' + SERVE_URL + ' 打开。';
        ws.className = 'hint err';
      }
    } catch (e) { }
  }
  if (typeof window !== 'undefined') window.__dimBackendEntries = dimBackendEntries;

  /* ---------------- 任务提交与轮询 ---------------- */
  function splitMessages(messages) {
    var instructions = [], input = [];
    (messages || []).forEach(function (m) {
      var role = String((m && m.role) || 'user'), content = String((m && m.content) || '');
      if (role === 'system' || role === 'developer') instructions.push(content);
      else input.push({ role: role === 'assistant' ? 'assistant' : 'user', content: content });
    });
    if (!input.length) input.push({ role: 'user', content: '请继续。' });
    return { instructions: instructions.join('\n\n'), input: input };
  }
  function apiConfig() {
    var cfg = {};
    try { if (typeof window.stageDebug === 'function') cfg = (window.stageDebug() || {}).cfg || {}; } catch (e) { }
    var endpoint = '';
    try { if (typeof window.stageDebug === 'function') endpoint = String((window.stageDebug() || {}).endpoint || ''); } catch (e) { }
    if (!endpoint) {
      var base = String(cfg.base || 'https://ailab.gbu.edu.cn').replace(/\/+$/, '');
      var path = String(cfg.path || '/v1/responses');
      endpoint = base + (path.charAt(0) === '/' ? path : '/' + path);
    }
    var key = '';
    try { if (typeof window.curKey === 'function') key = String(window.curKey() || ''); } catch (e) { }
    if (!key) { var f = $('stApiKey'); if (f && f.value) key = String(f.value); }
    return { endpoint: endpoint, model: String(cfg.model || 'gpt-6.1-terra'), apiKey: key,
      maxOutputTokens: Number(cfg.maxOut || 32000) };
  }
  async function status(id) {
    var t = await token();
    var r = await fetch(BASE + '/api/task/status?id=' + encodeURIComponent(id), { method: 'GET', headers: hdrs(t) });
    var j = await r.json();
    if (!r.ok || !j) throw new Error((j && j.error && j.error.message) || ('查询失败 HTTP ' + r.status));
    return j;
  }
  function normalizeProgress(s, meta) {
    var st = String(s.status || 'queued');
    return {
      status: st === 'done' ? 'done' : (st === 'error' ? 'error' : (st === 'cancelled' ? 'error' : 'running')),
      phase: String(s.phase || (st === 'done' ? '已完成' : '等待后端响应')),
      elapsedMs: Number(s.elapsedMs || 0),
      attempt: Number(s.attempt || 1),
      textLen: Number(s.textLen || 0),
      taskId: s.taskId || (meta && meta.id) || '',
      stepId: (meta && meta.stepId) || s.stepId || '',
      kind: (meta && meta.kind) || 'generate',
      title: (meta && meta.title) || s.title || 'AI 任务',
      detached: !!(meta && meta.detached)
    };
  }
  function emit(p) {
    currentProgress = p;
    drawProgress(p);
    try {
      if (typeof window.CustomEvent === 'function') window.dispatchEvent(new CustomEvent('wbtask:progress', { detail: p }));
    } catch (e) { }
  }
  async function waitTask(id, meta, onProgress) {
    var last = null;
    for (;;) {
      await new Promise(function (r) { setTimeout(r, POLL_MS); });
      var s;
      try { s = await status(id); }
      catch (e) {
        /* 查询暂时失败不判定任务失败：后端仍可能在跑 */
        last = { phase: '状态查询暂时失败，仍在等待…', elapsedMs: last ? last.elapsedMs : 0 };
        if (onProgress) onProgress(normalizeProgress({ status: 'running', phase: last.phase }, meta));
        continue;
      }
      var p = normalizeProgress(s, meta);
      if (onProgress) onProgress(p);
      else emit(p);
      if (s.status === 'done') { upsertTask({ id: id, status: 'done', result: String(s.result || ''), finishedAt: Date.now() }); return String(s.result || ''); }
      if (s.status === 'error' || s.status === 'cancelled') {
        upsertTask({ id: id, status: s.status, error: String(s.error || '') });
        throw new Error(String(s.error || (s.status === 'cancelled' ? '任务已取消' : '任务失败')));
      }
    }
  }
  async function run(messages, opts, meta) {
    meta = meta || {};
    /* 服务可能在页面打开之后才启动：每次提交都重新探测一次，避免被旧的 false 缓存锁死 */
    var ok = await probe(true);
    if (!ok) {
      /* 无后端：交给 app-ui.js 的浏览器直连路径，由它明确标注关页会中断 */
      throw new Error('__NO_BACKEND__');
    }
    var c = apiConfig();
    if (!c.apiKey) throw new Error('未检测到 API 密钥。请在「连接 AI」中填写后再运行任务。');
    var parts = splitMessages(messages);
    var t = await token();
    var body = {
      endpoint: c.endpoint, model: c.model, apiKey: c.apiKey,
      instructions: parts.instructions, input: parts.input,
      title: String(meta.title || 'AI 任务').slice(0, 120),
      stepId: String(meta.stepId || ''), maxOutputTokens: c.maxOutputTokens,
      jsonMode: !(opts && opts.json === false), stream: true
    };
    var r = await fetch(BASE + '/api/task/submit', { method: 'POST', headers: hdrs(t), body: JSON.stringify(body) });
    var j = null;
    try { j = await r.json(); } catch (e) { }
    if (!r.ok || !j || !j.taskId) throw new Error((j && j.error && j.error.message) || ('提交任务失败 HTTP ' + r.status));
    var id = String(j.taskId);
    var taskMeta = { id: id, stepId: meta.stepId, kind: meta.kind, title: meta.title, status: 'running', startedAt: Date.now(), mode: 'backend' };
    upsertTask(taskMeta);
    emit({ status: 'running', phase: '已交给本机服务后台执行（关页也会继续）', elapsedMs: 0, attempt: 1, textLen: 0,
      taskId: id, stepId: meta.stepId, kind: meta.kind, title: meta.title });
    try {
      var result = await waitTask(id, taskMeta, meta.onProgress);
      emit({ status: 'done', phase: '已完成', elapsedMs: 0, taskId: id, stepId: meta.stepId, kind: meta.kind, title: meta.title });
      return result;
    } catch (e) {
      emit({ status: 'error', phase: '失败：' + errText(e), elapsedMs: 0, taskId: id, stepId: meta.stepId, kind: meta.kind, title: meta.title });
      throw e;
    }
  }

  /* ---------------- 进度条 UI ---------------- */
  function drawProgress(p) {
    var host = $('taskProgress');
    if (!host) return;
    host.textContent = '';
    if (!p || p.status === 'idle') { host.hidden = true; return; }
    host.hidden = false;
    var top = el('div', 'tp-top', '');
    var dot = el('span', 'tp-dot' + (p.status === 'running' ? ' live' : (p.status === 'error' ? ' bad' : ' ok')), '');
    app(top, dot);
    app(top, el('span', 'tp-title', String(p.title || 'AI 任务')));
    app(top, el('span', 'tp-phase', String(p.phase || '')));
    var right = el('div', 'tp-right', '');
    var secs = Math.max(0, Math.round((Number(p.elapsedMs) || 0) / 1000));
    app(right, el('span', 'tp-metric', secs + 's'));
    if (p.attempt > 1) app(right, el('span', 'tp-metric warn', '重试 ' + p.attempt));
    if (p.textLen > 0) app(right, el('span', 'tp-metric', p.textLen + ' 字'));
    app(top, right);
    app(host, top);
    var track = el('div', 'tp-track', '');
    var bar = el('div', 'tp-bar' + (p.status === 'error' ? ' bad' : (p.status === 'done' ? ' ok' : '')), '');
    /* 后端不给百分比：用阶段+字数给出有上限的推进感，且明确不是精确百分比 */
    var pct = p.status === 'done' ? 100 : (p.status === 'error' ? 100 : Math.min(88, 8 + Math.log10(1 + (Number(p.textLen) || 0)) * 22 + (Number(p.attempt) - 1) * 6));
    bar.style.width = pct.toFixed(0) + '%';
    app(track, bar);
    app(host, track);
    var hasBackend = available();
    var note = p.detached ? '这是上次未取回的后台任务，正在自动接回进度。'
      : ((p.direct || !hasBackend) ? '浏览器直连模式：关闭页面会中断此任务；启动本机服务即可后台运行。'
        : '任务在本机服务后台执行，关闭或刷新页面不会中断；可随时回来查看。');
    app(host, el('div', 'tp-note', note));
  }
  function app(a, b) { if (a && b) a.append(b); return b; }

  /* ---------------- 自动保存 ---------------- */
  function saveStateHint(text, bad) {
    lastSaveLabel = text;
    var n = $('autoSaveState');
    if (n) {
      n.textContent = text;
      n.title = bad ? (environmentHint() + '。请用 ' + START_CMD + ' 启动，再从 ' + SERVE_URL + ' 打开（普通浏览器）。') : text;
      n.className = 'save-state' + (bad ? ' err' : '');
    }
  }
  function snapshotJson() {
    try { return window.appUI && window.appUI.exportProject ? JSON.stringify(window.appUI.exportProject()) : ''; }
    catch (e) { return ''; }
  }
  async function flushToDisk(silent) {
    if (!BASE || !window.workspaceBridge || typeof window.workspaceBridge.autoSaveSilent !== 'function') {
      if (!silent) saveStateHint('仅本地缓存（未启动本机服务，文件未落盘）', true);
      return false;
    }
    try {
      var m = await window.workspaceBridge.autoSaveSilent();
      saveStateHint('已自动存盘 ' + nowLabel() + (m && m.path ? ' · ' + String(m.path).split('/').pop() : ''));
      return true;
    } catch (e) {
      if (!silent) saveStateHint('自动存盘失败：' + errText(e), true);
      return false;
    }
  }
  function scheduleSave() {
    if (saveTimer) clearTimeout(saveTimer);
    /* 输入即存本地缓存，磁盘落盘防抖 4 秒，避免每敲一个字都写盘 */
    lastSavedJson = snapshotJson();
    saveStateHint('已自动保存 ' + nowLabel());
    saveTimer = setTimeout(function () { saveTimer = null; flushToDisk(true); }, 4000);
  }

  /* ---------------- 任务台账恢复 ---------------- */
  function banner(text, kind, actionLabel, action) {
    var host = $('taskBanner');
    if (!host) return;
    host.textContent = '';
    host.hidden = false;
    host.className = 'task-banner' + (kind ? ' ' + kind : '');
    app(host, el('span', 'tb-text', text));
    if (actionLabel && action) {
      var b = el('button', 'btn sm', actionLabel);
      b.type = 'button';
      b.addEventListener('click', function () { try { action(); host.hidden = true; host.textContent = ''; } catch (e) { } });
      app(host, b);
    }
    var x = el('button', 'btn sm ghost', '关闭');
    x.type = 'button';
    x.addEventListener('click', function () { host.hidden = true; host.textContent = ''; });
    app(host, x);
  }
  async function resumeTasks() {
    var tasks = readTasks();
    if (!tasks || !tasks.length) return;
    var ok = await probe();
    var pending = tasks.filter(function (t) { return t.status === 'running' || t.status === 'queued' || (t.status === 'done' && !t.consumed); });
    if (!pending.length) return;
    if (!ok) {
      banner('上次有 ' + pending.length + ' 个 AI 任务未收尾（浏览器直连模式无法后台续跑）。启动本机服务后可自动接回。', 'warn');
      return;
    }
    pending.forEach(function (t) {
      if (polling[t.id]) return;
      polling[t.id] = true;
      (async function () {
        try {
          var s = await status(t.id);
          if (s.status === 'done') {
            var result = String(s.result || '');
            if (!t.consumed && result) {
              try { window.appUI.applyAiResult(t.stepId || 'w03', result, t.kind || 'generate'); } catch (e) { }
              upsertTask({ id: t.id, status: 'done', consumed: true, result: '' });
              banner('上次关闭页面后，后台任务「' + (t.title || t.id) + '」已完成，结果已自动回填到 ' + (t.stepId || '当前步骤') + '。', 'ok');
            }
            drawProgress({ status: 'done', phase: '后台任务已完成', title: t.title || 'AI 任务' });
          } else if (s.status === 'running' || s.status === 'queued') {
            banner('上次的后台任务「' + (t.title || t.id) + '」仍在运行，正在自动接回进度。', 'info');
            var meta = { id: t.id, stepId: t.stepId, kind: t.kind, title: t.title, detached: true };
            await waitTask(t.id, meta, function (p) { p.detached = true; emit(p); });
            var s2 = await status(t.id);
            if (s2.status === 'done') {
              var r2 = String(s2.result || '');
              try { window.appUI.applyAiResult(t.stepId || 'w03', r2, t.kind || 'generate'); } catch (e) { }
              upsertTask({ id: t.id, status: 'done', consumed: true, result: '' });
              banner('后台任务「' + (t.title || t.id) + '」已完成，结果已回填。', 'ok');
            }
          } else {
            upsertTask({ id: t.id, status: s.status });
            banner('上次的后台任务「' + (t.title || t.id) + '」' + (s.status === 'cancelled' ? '已取消' : '失败') + '，可重新运行本步生成。', 'warn');
          }
        } catch (e) {
          banner('接回后台任务时出错：' + errText(e) + '。任务可能仍在服务端运行，可稍后点「存档」查看。', 'warn');
        } finally { delete polling[t.id]; }
      })();
    });
  }

  /* ---------------- 挂载 ---------------- */
  function mount() {
    var hd = document.querySelector('.hd-in');
    if (hd) {
      var s = el('span', 'save-state', '本地自动保存已开启');
      s.id = 'autoSaveState';
      hd.insertBefore(s, hd.firstChild);
    }
    var layout = document.querySelector('.layout');
    var bar = el('div', 'task-progress', '');
    bar.id = 'taskProgress'; bar.hidden = true;
    var bn = el('div', 'task-banner', '');
    bn.id = 'taskBanner'; bn.hidden = true;
    if (layout) { layout.parentNode.insertBefore(bn, layout); layout.parentNode.insertBefore(bar, layout); }
    else document.body.appendChild(bar);

    window.addEventListener('wbtask:progress', function (e) {
      var d = e && e.detail;
      if (!d) return;
      if (d.status === 'done' || d.status === 'error') {
        /* 保留最后一帧 3 秒，让用户看清结果再收起 */
        drawProgress(d);
        setTimeout(function () { var h = $('taskProgress'); if (h && currentProgress && (currentProgress.status === 'done' || currentProgress.status === 'error')) { h.hidden = true; } }, 3000);
      } else drawProgress(d);
    });

    /* 输入即存：捕获所有输入框的输入事件（含动态渲染出的控件） */
    document.addEventListener('input', function (e) {
      var t = e && e.target;
      if (!t) return;
      if (t.id === 'stApiKey' || t.type === 'password') return;   /* 密钥绝不进自动保存 */
      if (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.isContentEditable) scheduleSave();
    }, true);
    /* 状态变更（点选、确认、切步、生成完成等）由 app-ui.js 的 save() 广播 */
    window.addEventListener('wbtask:changed', function () { scheduleSave(); });
    function flushLocal() {
      /* 同步写浏览器缓存：关页/切后台时最可靠的一道保险 */
      try { if (window.appUI && typeof window.appUI.save === 'function') window.appUI.save(); } catch (e) { }
    }
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') {
        flushLocal();
        if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
        flushToDisk(true);
      }
    });
    window.addEventListener('pagehide', function () {
      flushLocal();
      if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
      flushToDisk(true);
    });

    /* 首次挂载：先写一次缓存基线（避免刚打开就关页时什么都没存），再提示状态并恢复后台任务 */
    flushLocal();
    scheduleSave();
    /* 降级探测：静默、3 秒超时、不 await，失败即挂横幅并置灰后端入口 */
    quickProbe().then(function (ok) {
      if (!ok) { backendOk = false; showOfflineBanner(); }
    }).catch(function () { });
    probe().then(function (ok) {
      if (ok) saveStateHint('自动保存已开启 · 本机服务已连接（输入即存盘）');
      else saveStateHint('本地缓存自动保存已开启 · ' + environmentHint(), true);
      resumeTasks();
    }).catch(function () { saveStateHint('本地缓存自动保存已开启 · ' + environmentHint(), true); resumeTasks(); });
  }

  window.taskBridge = {
    available: available, probe: probe, run: run, status: status,
    readTasks: readTasks, resumeTasks: resumeTasks,
    currentProgress: function () { return currentProgress; },
    base: function () { return BASE; }
  };
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
    else mount();
  }
})();
