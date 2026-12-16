'use strict';
/* 端到端验证：网页点「保存到工作区」→ 真实写入 项目存档/ 带时间标签快照 → 列表 → 恢复。
   用临时端口启动服务，测试结束关闭；不改动用户项目存档目录以外的数据。
   用法：node verify_save_e2e.cjs */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 8793;
const PROFILE = path.join(require('path').join(__dirname, '..', '.tmp'), 'edge-save-e2e');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function getJSON(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => { let b = ''; res.on('data', d => b += d); res.on('end', () => { try { resolve(JSON.parse(b)); } catch (e) { reject(new Error(b.slice(0, 200))); } }); }).on('error', reject);
  });
}
async function waitFor(fn, timeout = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { try { const v = await fn(); if (v) return v; } catch (e) { } await sleep(250); }
  throw new Error('等待超时');
}
class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map();
    ws.addEventListener('message', ev => {
      let m; try { m = JSON.parse(ev.data); } catch (e) { return; }
      if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
    });
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params }));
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
  fs.mkdirSync(PROFILE, { recursive: true });
  const srv = spawn(process.env.PYTHON || 'python', [path.join(HERE, 'workspace_server.py'), '--port', String(PORT)],
    { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });
  const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking',
    `--remote-debugging-port=${PORT + 100}`, `--user-data-dir=${PROFILE}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const checks = [];
  const add = (n, ok, d) => checks.push({ name: n, pass: !!ok, detail: d });
  try {
    await waitFor(async () => { const c = await getJSON(`http://127.0.0.1:${PORT}/api/storage/config`); return c.token; });
    await waitFor(() => getJSON(`http://127.0.0.1:${PORT + 100}/json/version`));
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
    await sleep(2000);

    const setup = await cdp.eval(`(() => {
      const U = window.appUI;
      U.getProject().project.name = '验收用临时项目';
      U.getProject().project.script = '雨夜车站，侦探与证人。';
      U.pickOption(U.dims()[0].id, U.dims()[0].options[0].value);
      U.save();
      return { bridge: !!window.workspaceBridge, base: window.workspaceBridge && window.workspaceBridge.base() };
    })()`);
    add('存档桥接在同源页面可用', setup.bridge && /8793/.test(setup.base || ''), JSON.stringify(setup));

    /* 真实点击「保存到工作区」按钮 */
    const clicked = await cdp.eval(`(() => {
      const b = Array.prototype.slice.call(document.querySelectorAll('button')).find(x => /保存到工作区/.test(x.textContent || ''));
      if (!b) return { found: false };
      b.click(); return { found: true };
    })()`);
    add('顶栏「保存到工作区」可点击', clicked.found, JSON.stringify(clicked));
    await sleep(1800);

    const saved = await cdp.eval(`(() => ({
      state: (document.getElementById('hdState') || {}).textContent || '',
      current: window.workspaceBridge && window.workspaceBridge.current()
    }))()`);
    add('页面显示实际保存路径与时间', /项目存档/.test(saved.state) && /20\d\d-/.test(saved.state), String(saved.state).slice(0, 150));
    add('记录项目 ID 与版本号', !!(saved.current && saved.current.projectId && saved.current.revision >= 1), JSON.stringify(saved.current));

    /* 磁盘真实文件检查 */
    const pid = saved.current && saved.current.projectId;
    const root = path.join(require('path').join(__dirname, '..'), '项目存档');
    let dir = null;
    if (pid) {
      dir = (fs.readdirSync(root).find(d => d.endsWith('__' + pid)) || null);
    }
    add('磁盘生成独立项目目录', !!dir, dir || '未找到');
    let snaps = [];
    if (dir) {
      snaps = fs.readdirSync(path.join(root, dir)).filter(f => /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{6}_project\.json$/.test(f));
    }
    add('生成带北京时间微秒标签的快照', snaps.length >= 1, snaps.join(', '));
    add('同时更新 project-latest.json', !!dir && fs.existsSync(path.join(root, dir, 'project-latest.json')));
    if (dir && snaps.length) {
      const env = JSON.parse(fs.readFileSync(path.join(root, dir, snaps[0]), 'utf8'));
      add('存档内容为新工作台项目格式', env.project && env.project.format === 'prompt-workbench-project/v1', String(env.project && env.project.format));
      add('存档内项目名与剧情正确', env.project.project && env.project.project.name === '验收用临时项目' && /雨夜车站/.test(env.project.project.script || ''));
      add('存档不含任何密钥', !/sk-[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}/.test(JSON.stringify(env)));
    }

    /* 列表 + 恢复 */
    const restored = await cdp.eval(`(async () => {
      const B = window.workspaceBridge;
      const list = await B.list();
      const item = list.find(p => p.name === '验收用临时项目');
      if (!item) return { found: false, count: list.length };
      const j = await B.load(item.projectId);
      window.appUI.importProject(j.project);
      return { found: true, count: list.length, name: window.appUI.getProject().project.name,
               script: window.appUI.getProject().project.script };
    })()`);
    add('存档列表可读到该项目', restored.found, JSON.stringify(restored));
    add('恢复后项目名与剧情一致', restored.name === '验收用临时项目' && /雨夜车站/.test(restored.script || ''), JSON.stringify(restored));

    /* 二次保存同一项目应递增版本而非覆盖失败 */
    const second = await cdp.eval(`(async () => {
      try { const m = await window.workspaceBridge.save(); return { ok: true, revision: m.revision }; }
      catch (e) { return { ok: false, err: String(e && e.message || e) }; }
    })()`);
    add('同一项目二次保存递增版本', second.ok && second.revision >= 2, JSON.stringify(second));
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
main().catch(e => { console.error('保存链路验收失败: ' + (e && e.stack || e)); process.exitCode = 1; });
