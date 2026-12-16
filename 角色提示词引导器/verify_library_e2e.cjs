'use strict';
/* 端到端验证「网页 → 本机服务 → 库检索 → 用户裁决」链路。
   启动临时端口的本机服务，用无头 Edge 从该同源地址打开页面，
   调用 window.appUI.searchLibrary / showCandidate，检查候选、证据与采纳默认值。
   用法：node verify_library_e2e.cjs
   只读数据；服务在测试结束后关闭；不改动任何项目文件。 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 8791;
const PROFILE = path.join(require('path').join(__dirname, '..', '.tmp'), 'edge-library-e2e');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(new Error(b.slice(0, 200))); } }); }).on('error', reject);
  });
}
class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map();
    ws.addEventListener('message', ev => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.id && this.pending.has(m.id)) {
        const p = this.pending.get(m.id); this.pending.delete(m.id);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时: ' + method)); } }, 30000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('页面内异常: ' + (r.exceptionDetails.text || '') + ' ' + JSON.stringify(r.exceptionDetails.exception || {}).slice(0, 400));
    return r.result && r.result.value;
  }
}

async function main() {
  if (!fs.existsSync(EDGE)) throw new Error('Edge 不存在');
  fs.mkdirSync(PROFILE, { recursive: true });
  const srv = spawn(process.env.PYTHON || 'python', [path.join(HERE, 'workspace_server.py'), '--port', String(PORT)],
    { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });
  let srvLog = '';
  srv.stdout.on('data', d => srvLog += String(d));
  srv.stderr.on('data', d => srvLog += String(d));
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking',
    `--remote-debugging-port=${PORT + 100}`, `--user-data-dir=${PROFILE}`, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'pipe'] });
  const checks = [];
  const add = (n, ok, d) => checks.push({ name: n, pass: !!ok, detail: d });
  try {
    /* 等服务就绪 */
    let ready = false;
    for (let i = 0; i < 40; i++) {
      try { const c = await getJSON(`http://127.0.0.1:${PORT}/api/storage/config`); if (c.token) { ready = true; break; } } catch (e) { }
      await sleep(250);
    }
    add('本机服务在临时端口就绪', ready, srvLog.slice(0, 160));
    if (!ready) throw new Error('服务未就绪');

    let version = null;
    for (let i = 0; i < 40; i++) {
      try { version = await getJSON(`http://127.0.0.1:${PORT + 100}/json/version`); if (version) break; } catch (e) { }
      await sleep(250);
    }
    const targets = await getJSON(`http://127.0.0.1:${PORT + 100}/json/list`);
    const page = targets.find(t => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('ws 失败')), { once: true }); });
    const cdp = new CDP(ws);
    await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    await sleep(900);
    await cdp.eval(`(() => { try { localStorage.clear(); sessionStorage.clear(); } catch(e){} return true; })()`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(2200);

    const base = await cdp.eval(`(() => ({ origin: location.origin, hasUI: !!(window.appUI && window.appUI.searchLibrary), hasData: (window.APP_DATA||{}).libraryCatalog ? window.APP_DATA.libraryCatalog.length : 0 }))()`);
    add('页面由本机服务同源提供', base.origin === `http://127.0.0.1:${PORT}`, JSON.stringify(base));
    add('前端逻辑与数据已加载', base.hasUI && base.hasData >= 900, JSON.stringify(base));

    /* 选目标模型后检索，模拟 w10 的真实路径 */
    const result = await cdp.eval(`(async () => {
      const U = window.appUI;
      U.setTargetModel('minimax-h3-fast');
      const lib = await U.searchLibrary('耳机');
      const first = lib.candidates[0] || null;
      let shown = null, showErr = '';
      if (first) {
        try { shown = await U.showCandidate(first.id); } catch (e) { showErr = String(e && e.message || e); }
      }
      return {
        mode: lib.mode, note: lib.note, error: lib.error,
        count: lib.candidates.length,
        titles: lib.candidates.slice(0, 3).map(c => c.title),
        objectTitle: lib.candidates.some(c => /\\[object Object\\]/.test(c.title)),
        allAdoptedFalse: lib.candidates.every(c => c.adopted === false),
        hasCopyright: lib.candidates.every(c => !!c.copyright),
        hasRisk: lib.candidates.every(c => !!c.risk),
        shownLen: shown ? shown.length : 0,
        showErr: showErr,
        riskAfterShow: first ? (U.library().candidates.find(c => c.id === first.id) || {}).risk : ''
      };
    })()`);
    add('库检索走本机服务（非离线降级）', result.mode === 'online', 'mode=' + result.mode + ' | error=' + String(result.error || '无'));
    add('检索返回真实候选', result.count > 0, 'count=' + result.count + ' | ' + JSON.stringify(result.titles));
    add('标题不再显示 [object Object]', !result.objectTitle);
    add('候选默认全部不采纳', result.allAdoptedFalse);
    add('每条候选带版权与风险标记', result.hasCopyright && result.hasRisk);
    add('能取到完整原词', result.shownLen > 100, '原词长度=' + result.shownLen + ' | err=' + result.showErr);
    add('原词附带证据边界说明', /版权未知|未独立复现/.test(result.riskAfterShow || ''), String(result.riskAfterShow || '').slice(0, 120));

    const decision = await cdp.eval(`(() => {
      const U = window.appUI;
      const c = U.library().candidates[0];
      U.adoptCandidate(c.id, true);
      const adopted = U.adoptedCandidates().length;
      const req = U.buildRequest('w11', '生成最终提示词');
      return { adopted: adopted, skillIds: req.skillIds, rulesNoBlind: /不默认采信|裁决/.test(req.instructions) };
    })()`);
    add('用户可显式裁决采纳', decision.adopted === 1, '采纳数=' + decision.adopted);
    add('最终编译只带本步 Skill', decision.skillIds.length > 0 && decision.skillIds.length <= 4, JSON.stringify(decision.skillIds));
    add('请求约束含「不盲信」规则', decision.rulesNoBlind);
    ws.close();
  } finally {
    try { edge.kill(); } catch (e) { }
    try { srv.kill(); } catch (e) { }
  }
  const passed = checks.filter(c => c.pass).length;
  checks.forEach(c => console.log((c.pass ? 'PASS ' : 'FAIL ') + c.name + (c.detail ? '  [' + c.detail + ']' : '')));
  console.log('---- ' + passed + '/' + checks.length + ' 通过 ----');
  if (passed !== checks.length) process.exitCode = 1;
}
main().catch(e => { console.error('E2E 失败: ' + (e && e.stack || e)); process.exitCode = 1; });
