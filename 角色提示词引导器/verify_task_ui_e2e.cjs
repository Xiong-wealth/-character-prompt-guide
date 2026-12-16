'use strict';
/* 真实用户路径验证：在页面点「AI 分析人物角色」→ 中途关掉页面 →
   后端任务仍跑完 → 用同一浏览器配置重开 → 自动提示并回填结果。
   假网关 + 假密钥，绝不联网、绝不调用真实模型 API。
   用法：node verify_task_ui_e2e.cjs */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const SRV_PORT = 8801;
const FAKE_PORT = 8802;
const PROFILE = path.join(require('path').join(__dirname, '..', '.tmp'), 'edge-task-ui');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function getJSON(u, headers) {
  return new Promise((res, rej) => {
    http.get(u, { headers: headers || {} }, r => {
      let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(new Error(b.slice(0, 200))); } });
    }).on('error', rej);
  });
}
async function waitFor(fn, t = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < t) { try { const v = await fn(); if (v) return v; } catch (e) { } await sleep(300); }
  throw new Error('等待超时');
}
class CDP {
  constructor(ws) {
    this.ws = ws; this.seq = 0; this.pending = new Map();
    ws.addEventListener('message', e => {
      let m; try { m = JSON.parse(e.data); } catch (x) { return; }
      if (m.id && this.pending.has(m.id)) { const p = this.pending.get(m.id); this.pending.delete(m.id); m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result); }
    });
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时')); } }, 20000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('页面内异常: ' + (r.exceptionDetails.text || '') + ' ' + JSON.stringify(r.exceptionDetails.exception || {}).slice(0, 300));
    return r.result && r.result.value;
  }
}
async function openPage(port, profile) {
  const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  await waitFor(() => getJSON(`http://127.0.0.1:${port}/json/version`));
  const targets = await getJSON(`http://127.0.0.1:${port}/json/list`);
  const page = targets.find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', () => j(new Error('ws 失败')), { once: true }); });
  return { edge, ws, cdp: new CDP(ws) };
}

async function main() {
  fs.mkdirSync(PROFILE, { recursive: true });
  const checks = [];
  const add = (n, ok, d) => checks.push({ name: n, pass: !!ok, detail: d });

  /* 慢速假网关，保证关页时任务尚未完成 */
  const fake = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const parts = ['人物分析结果：', '中年侦探，', '疲惫但警觉。'];
    let i = 0;
    const timer = setInterval(() => {
      if (i < parts.length) res.write('data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: parts[i++] }) + '\n\n');
      else {
        clearInterval(timer);
        res.write('data: ' + JSON.stringify({
          type: 'response.completed',
          response: { output: [{ content: [{ type: 'output_text', text: '{"characters":[{"name":"中年侦探","note":"疲惫但警觉"}]}' }] }] }
        }) + '\n\n');
        res.write('data: [DONE]\n\n'); res.end();
      }
    }, 700);
  });
  await new Promise(r => fake.listen(FAKE_PORT, '127.0.0.1', r));
  const srv = spawn(process.env.PYTHON || 'python', [path.join(HERE, 'workspace_server.py'), '--port', String(SRV_PORT)],
    { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });
  let p1 = null, p2 = null;
  try {
    const cfg = await waitFor(() => getJSON(`http://127.0.0.1:${SRV_PORT}/api/storage/config`));
    const H = { 'X-Workspace-Token': cfg.token };

    p1 = await openPage(SRV_PORT + 100, PROFILE);
    await p1.cdp.send('Page.enable'); await p1.cdp.send('Runtime.enable');
    await p1.cdp.send('Page.navigate', { url: `http://127.0.0.1:${SRV_PORT}/` });
    await sleep(2200);

    /* 把端点与密钥换成假值，确保不会向外网发任何请求 */
    const prepared = await p1.cdp.eval(`(() => {
      window.stageDebug = function () { return {
        cfg: { model:'fake-model', maxOut:1024, base:'http://127.0.0.1:${FAKE_PORT}', path:'/v1/responses', preset:0 },
        endpoint: 'http://127.0.0.1:${FAKE_PORT}/v1/responses', step:1 }; };
      window.curKey = function () { return 'sk-FAKE-UI-TEST-KEY'; };
      try { localStorage.removeItem('workbench-tasks-v1'); } catch(e){}
      window.appUI.setView('step');
      return { bridge: !!window.taskBridge, available: window.taskBridge.available() };
    })()`);
    add('页面已识别本机服务后端', prepared.bridge && prepared.available === true, JSON.stringify(prepared));

    /* 真实点击「AI 分析人物角色」按钮，随后立刻关页 */
    const clicked = await p1.cdp.eval(`(() => {
      const b = Array.from(document.querySelectorAll('button')).find(x => /AI 分析人物角色/.test(x.textContent || ''));
      if (!b) return { found:false };
      b.click();
      return { found:true };
    })()`);
    add('点击「AI 分析人物角色」触发任务', clicked.found, JSON.stringify(clicked));
    await sleep(900);   /* 让 fetch 把任务提交出去 */

    const tasksAfterClick = await getJSON(`http://127.0.0.1:${SRV_PORT}/api/task/list`, H);
    const list = tasksAfterClick.tasks || tasksAfterClick.items || [];
    const taskId = list.length ? String(list[list.length - 1].taskId || list[list.length - 1].id || '') : '';
    add('任务已进入后端队列', !!taskId, JSON.stringify(list.slice(-1)).slice(0, 160));

    /* 关页：把标签页导航到空白页，页面 JS 停止轮询，但后端线程继续跑。
       同一浏览器 + 同一 profile，localStorage 台账得以保留（贴近「关掉网页后重开」）。 */
    await p1.cdp.send('Page.navigate', { url: 'about:blank' });
    await sleep(400);

    const done = await waitFor(async () => {
      if (!taskId) return null;
      const s = await getJSON(`http://127.0.0.1:${SRV_PORT}/api/task/status?id=${encodeURIComponent(taskId)}`, H);
      return s.status === 'done' ? s : null;
    });
    add('关页后任务由后端独立跑完', done.status === 'done' && String(done.result || '').includes('中年侦探'),
      String(done.result || '').slice(0, 70));

    /* 重新打开同一地址：台账应从 localStorage 恢复并自动接回 */
    p2 = p1; p1 = null;
    await p2.cdp.send('Page.navigate', { url: `http://127.0.0.1:${SRV_PORT}/` });
    await sleep(3000);
    const resumed = await p2.cdp.eval(`(() => {
      const b=document.getElementById('taskBanner');
      const st=window.appUI.getState();
      return { banner: b && !b.hidden ? b.textContent : '',
        analysis: st.analysis ? JSON.stringify(st.analysis) : '',
        tasks: window.taskBridge.readTasks().map(t=>({status:t.status,consumed:t.consumed})) };
    })()`);
    add('重开页面提示上次任务已完成', /已完成|回填/.test(resumed.banner), String(resumed.banner).slice(0, 100));
    add('分析结果自动回填', /中年侦探/.test(resumed.analysis), resumed.analysis.slice(0, 100));
    add('台账标记已消费，不会重复回填', resumed.tasks.some(t => t.consumed === true), JSON.stringify(resumed.tasks));
  } finally {
    if (p1) { try { p1.ws.close(); } catch (e) { } try { p1.edge.kill(); } catch (e) { } }
    if (p2) { try { p2.ws.close(); } catch (e) { } try { p2.edge.kill(); } catch (e) { } }
    try { srv.kill(); } catch (e) { }
    await new Promise(r => fake.close(r));
  }
  const passed = checks.filter(c => c.pass).length;
  checks.forEach(c => console.log((c.pass ? 'PASS ' : 'FAIL ') + c.name + (c.detail ? '  [' + c.detail + ']' : '')));
  console.log('---- ' + passed + '/' + checks.length + ' 通过 ----');
  if (passed !== checks.length) process.exitCode = 1;
}
main().catch(e => { console.error('UI 任务 E2E 失败: ' + (e && e.stack || e)); process.exitCode = 1; });
