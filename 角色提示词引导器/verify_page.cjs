'use strict';
/* 真实无头浏览器验收：加载生成的 index.html，检查运行时是否可用。
   用法：node verify_page.cjs [页面绝对路径]
   所有临时目录落在工作区 .tmp 内，不做全局安装。 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const ROOT = require('path').join(__dirname, '..');
const PAGE = process.argv[2] || path.join(ROOT, '角色提示词引导器', 'index.html');
const PORT = Number(process.env.VERIFY_PORT || 9333);
const PROFILE = path.join(ROOT, '.tmp', 'edge-verify');

const sleep = ms => new Promise(r => setTimeout(r, ms));
function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let b = '';
      res.on('data', d => b += d);
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(new Error(b.slice(0, 200))); } });
    }).on('error', reject);
  });
}
async function waitDevtools(timeout = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    try {
      const v = await getJSON(`http://127.0.0.1:${PORT}/json/version`);
      if (v && v.webSocketDebuggerUrl) return v;
    } catch (e) { /* 尚未启动 */ }
    await sleep(250);
  }
  throw new Error('DevTools 端口未就绪');
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map(); this.events = [];
    ws.addEventListener('message', ev => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      } else if (m.method) this.events.push(m);
    });
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时: ' + method)); }
      }, 20000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression, returnByValue: true, awaitPromise: true, userGesture: true
    });
    if (r.exceptionDetails) throw new Error('页面内断言异常: ' + (r.exceptionDetails.text || '') + ' ' + JSON.stringify(r.exceptionDetails.exception || {}).slice(0, 300));
    return r.result && r.result.value;
  }
}

/* 主动触发真实交互，捕获「页面能开但一点就崩」这类漏抽依赖的问题 */
const INTERACT = `(() => {
  const out = { apiPanel: '', skillToggle: '', stepNav: '', err: [] };
  try {
    if (typeof window.stageApi === 'function') {
      window.stageApi();
      const p = document.querySelector('#sApi');
      out.apiPanel = p && (p.classList.contains('on') || p.offsetParent !== null) ? 'opened' : (p ? 'exists-but-hidden' : 'missing');
      out.apiFields = ['stApiBase','stApiModel','stApiKey','stApiPath','stApiProto','stApiSave','stApiTest','stApiRemember']
        .filter(function(id){ return !document.getElementById(id); });
      if (typeof window.stageApi === 'function') window.stageApi();
    } else out.apiPanel = 'stageApi-missing';
  } catch (e) { out.apiPanel = 'threw'; out.err.push('stageApi: ' + (e && e.message)); }
  try {
    const boxes = Array.prototype.slice.call(document.querySelectorAll('[data-skill-id], .skill-row input[type=checkbox]'));
    if (boxes.length) {
      const b = boxes[0];
      b.click();
      out.skillToggle = 'clicked';
    } else out.skillToggle = 'no-skill-checkbox';
  } catch (e) { out.skillToggle = 'threw'; out.err.push('skillToggle: ' + (e && e.message)); }
  try {
    const steps = Array.prototype.slice.call(document.querySelectorAll('[data-step-id], .step-item'));
    if (steps.length > 1) { steps[1].click(); out.stepNav = 'clicked'; }
    else out.stepNav = 'no-step-node';
  } catch (e) { out.stepNav = 'threw'; out.err.push('stepNav: ' + (e && e.message)); }
  return out;
})()`;

const PROBE = `(() => {
  const D = window.APP_DATA || {};
  const q = s => document.querySelector(s);
  const qa = s => Array.prototype.slice.call(document.querySelectorAll(s));
  const ui = {};
  ['#app','#stage','#workflowRoot','#chatWorkflowRoot','#eac-panel','#sApi'].forEach(function(s){ ui[s] = !!q(s); });
  const clickable = qa('button').filter(function(b){ return b.offsetParent !== null; }).length;
  const inputs = qa('input,textarea,select').filter(function(b){ return b.offsetParent !== null; }).length;
  return {
    title: document.title,
    hasStageChat: typeof window.stageChat === 'function',
    hasStageApi: typeof window.stageApi === 'function',
    hasStageDebug: typeof window.stageDebug === 'function',
    appData: {
      skills: (D.skills || []).length,
      dims: (D.characterDims || []).length,
      terms: ((D.faceTerms || {}).terms || []).length,
      workflow: (D.workflow || []).length,
      models: (D.models || []).length,
      catalog: (D.libraryCatalog || []).length
    },
    ui: ui,
    visibleButtons: clickable,
    visibleInputs: inputs,
    bodyClass: document.body.className,
    scriptCount: document.scripts.length,
    cssVars: (function () {
      try {
        var cs = getComputedStyle(document.documentElement);
        var b = document.querySelector('.start-guide button') || document.querySelector('.btn.pri');
        var bs = b ? getComputedStyle(b) : null;
        return { accent: cs.getPropertyValue('--accent').trim(), bg: cs.getPropertyValue('--bg').trim(),
          rootFound: Array.prototype.slice.call(document.styleSheets[0].cssRules).some(function (x) { return x.selectorText === ':root'; }),
          btnBg: bs ? bs.backgroundColor : null, bodyBg: getComputedStyle(document.body).backgroundColor };
      } catch (e) { return { error: String(e && e.message || e) }; }
    })(),
    hasBridge: typeof window.workspaceBridge === 'object' && typeof window.workspaceBridge.save === 'function',
    bridgeUi: {
      saveBtn: qa('button').filter(function (b) { return /保存到工作区/.test(b.textContent || ''); }).length,
      panel: !!q('.ws-panel'),
      list: !!q('.ws-list')
    },
    skillCheckboxes: qa('[data-skill-id], .skill-row').length,
    stepNodes: qa('[data-step-id], .step-item').length,
    textLength: (document.body.innerText || '').length,
    legacyTabsVisible: qa('#legacyTabs [id^="tab"]').filter(function(e){return e.offsetParent !== null;}).length
  };
})()`;

async function main() {
  if (!fs.existsSync(PAGE)) throw new Error('页面不存在: ' + PAGE);
  if (!fs.existsSync(EDGE)) throw new Error('Edge 不存在: ' + EDGE);
  fs.mkdirSync(PROFILE, { recursive: true });
  const proc = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking',
    '--allow-file-access-from-files', `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  proc.stderr.on('data', d => stderr += String(d).slice(0, 500));

  try {
    const version = await waitDevtools();
    const targets = await getJSON(`http://127.0.0.1:${PORT}/json/list`);
    const page = targets.find(t => t.type === 'page');
    if (!page) throw new Error('没有可用页面目标');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('WebSocket 连接失败')), { once: true });
    });
    const cdp = new CDP(ws);
    await cdp.send('Runtime.enable');
    await cdp.send('Page.enable');
    await cdp.send('Log.enable');
    await cdp.send('Page.navigate', { url: pathToFileURL(PAGE).href });
    await sleep(900);
    /* 清掉上次验收留下的本机状态，保证每次都是「首次打开」的干净视图 */
    await cdp.eval(`(() => { try { localStorage.clear(); sessionStorage.clear(); } catch (e) {} return true; })()`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(1800);
    /* 自动保存会在 pagehide 时把内存状态写回，抵消 clear；
       reload 后显式 reset，保证每次验收都从干净首访状态开始 */
    await cdp.eval(`(() => { try { window.appUI.reset(); } catch (e) {} return true; })()`);
    await sleep(400);
    const probe = await cdp.eval(PROBE);
    const interact = await cdp.eval(INTERACT);

    const errors = cdp.events.filter(m =>
      m.method === 'Runtime.exceptionThrown' ||
      (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') ||
      (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error')
    ).map(m => {
      if (m.method === 'Runtime.exceptionThrown') return 'exception: ' + ((m.params.exceptionDetails.exception || {}).description || m.params.exceptionDetails.text || '').slice(0, 240);
      if (m.method === 'Log.entryAdded') return 'log: ' + String(m.params.entry.text || '').slice(0, 240);
      return 'console: ' + (m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 240);
    });

    const checks = [];
    const add = (name, ok, detail) => checks.push({ name, pass: !!ok, detail });
    add('页面有实质内容', probe.textLength > 400, 'innerText=' + probe.textLength);
    add('API 引擎 stageChat 存在', probe.hasStageChat);
    add('连接 AI 面板 stageApi 存在', probe.hasStageApi);
    add('APP_DATA 已注入', probe.appData.skills > 0, JSON.stringify(probe.appData));
    add('Skill 选型 >= 30 个', probe.appData.skills >= 30, 'skills=' + probe.appData.skills);
    add('工作流 11 步', probe.appData.workflow === 11, 'workflow=' + probe.appData.workflow);
    add('人物特征维度 >= 10', probe.appData.dims >= 10, 'dims=' + probe.appData.dims);
    add('面部词 >= 200', probe.appData.terms >= 200, 'terms=' + probe.appData.terms);
    add('目标模型 4 个', probe.appData.models === 4, 'models=' + probe.appData.models);
    add('提示词库索引 >= 900', probe.appData.catalog >= 900, 'catalog=' + probe.appData.catalog);
    add('Skill 选型可交互', probe.skillCheckboxes >= 30, '[data-skill-id]=' + probe.skillCheckboxes);
    add('工作流步骤可交互', probe.stepNodes >= 11, '[data-step-id]=' + probe.stepNodes);
    add('有可见输入控件', probe.visibleInputs >= 3, 'inputs=' + probe.visibleInputs);
    add('有可见操作按钮', probe.visibleButtons >= 5, 'buttons=' + probe.visibleButtons);
    add('CSS 变量与 :root 规则完整（配色不退化）',
      probe.cssVars && probe.cssVars.accent && probe.cssVars.rootFound && probe.cssVars.btnBg !== 'rgba(0, 0, 0, 0)',
      JSON.stringify(probe.cssVars));
    add('工作区存档桥接已挂载', probe.hasBridge, JSON.stringify(probe.bridgeUi || {}));
    add('顶栏有「保存到工作区」按钮', probe.bridgeUi && probe.bridgeUi.saveBtn >= 1, JSON.stringify(probe.bridgeUi || {}));
    add('不再叠加旧四套 UI', !probe.ui['#workflowRoot'] && !probe.ui['#chatWorkflowRoot'] && !probe.ui['#eac-panel'],
      JSON.stringify(probe.ui));
    add('旧 6 Tab 未显示', probe.legacyTabsVisible === 0, 'visible=' + probe.legacyTabsVisible);
    add('「连接 AI」面板能实际打开', interact.apiPanel === 'opened', JSON.stringify(interact.apiPanel));
    add('连接 AI 面板字段完整（含手动改密钥）', interact.apiFields && interact.apiFields.length === 0,
      '缺失: ' + JSON.stringify(interact.apiFields || []));
    add('Skill 勾选交互不抛错', interact.skillToggle === 'clicked', JSON.stringify(interact.skillToggle));
    add('工作流步骤切换不抛错', interact.stepNav === 'clicked', JSON.stringify(interact.stepNav));
    add('交互过程无异常', (interact.err || []).length === 0, (interact.err || []).join(' | ') || '无');
    add('运行时无 JS 异常', errors.length === 0, errors.slice(0, 4).join(' | ') || '无');

    const passed = checks.filter(c => c.pass).length;
    console.log('页面: ' + PAGE + ' (' + fs.statSync(PAGE).size + ' bytes)');
    checks.forEach(c => console.log((c.pass ? 'PASS ' : 'FAIL ') + c.name + (c.detail ? '  [' + c.detail + ']' : '')));
    console.log('---- ' + passed + '/' + checks.length + ' 通过 ----');
    if (passed !== checks.length) process.exitCode = 1;
    ws.close();
  } finally {
    try { proc.kill(); } catch (e) { /* ignore */ }
  }
}
main().catch(e => { console.error('验收失败: ' + (e && e.stack || e)); if (stderr) console.error('Edge stderr: ' + stderr.slice(0, 400)); process.exitCode = 1; });
