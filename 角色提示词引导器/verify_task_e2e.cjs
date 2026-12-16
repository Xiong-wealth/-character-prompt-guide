'use strict';
/* 端到端验证「关掉网页 AI 任务仍在后台跑完，重开页面自动取回结果」。
   用假网关(SSE) + 临时端口本机服务 + 无头 Edge 同源页面。
   不联网、不调用真实模型 API、不写用户项目存档。
   用法：node verify_task_e2e.cjs */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');

const HERE = __dirname;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const SRV_PORT = 8795;
const FAKE_PORT = 8796;
const PROFILE = path.join(require('path').join(__dirname, '..', '.tmp'), 'edge-task-e2e');
const sleep = ms => new Promise(r => setTimeout(r, ms));

function getJSON(u, headers) {
  return new Promise((res, rej) => {
    http.get(u, { headers: headers || {} }, r => {
      let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(new Error(b.slice(0, 200))); } });
    }).on('error', rej);
  });
}
function postJSON(u, headers, obj) {
  return new Promise((res, rej) => {
    const data = JSON.stringify(obj);
    /* 浏览器同源 POST 会带 Origin；服务端 check_origin(write=True) 强制要求它等于本机服务地址 */
    const sameOrigin = { Origin: `http://127.0.0.1:${SRV_PORT}` };
    const req = http.request(u, { method: 'POST', headers: Object.assign({ 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) }, sameOrigin, headers || {}) }, r => {
      let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res({ status: r.statusCode, body: JSON.parse(b) }); } catch (e) { rej(new Error(b.slice(0, 200))); } });
    });
    req.on('error', rej); req.end(data);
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时: ' + method)); } }, 20000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('页面内异常: ' + (r.exceptionDetails.text || '') + ' ' + JSON.stringify(r.exceptionDetails.exception || {}).slice(0, 300));
    return r.result && r.result.value;
  }
}

async function main() {
  fs.mkdirSync(PROFILE, { recursive: true });
  const RESULT_ROOT = '任务结果';
  const before = fs.existsSync(RESULT_ROOT) ? new Set(fs.readdirSync(RESULT_ROOT)) : new Set();

  /* 假网关：慢速 SSE，确保「客户端断开后服务端仍在工作」 */
  const fake = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const chunks = ['这是', '后台任务', '在页面关闭后', '仍然生成的结果文本。'];
    let i = 0;
    const timer = setInterval(() => {
      if (i < chunks.length) {
        res.write('data: ' + JSON.stringify({ type: 'response.output_text.delta', delta: chunks[i++] }) + '\n\n');
      } else {
        clearInterval(timer);
        res.write('data: ' + JSON.stringify({
          type: 'response.completed',
          response: { output: [{ type: 'message', content: [{ type: 'output_text', text: chunks.join('') }] }] }
        }) + '\n\n');
        res.write('data: [DONE]\n\n');
        res.end();
      }
    }, 450);
  });
  await new Promise(r => fake.listen(FAKE_PORT, '127.0.0.1', r));

  const srv = spawn(process.env.PYTHON || 'python', [path.join(HERE, 'workspace_server.py'), '--port', String(SRV_PORT)],
    { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] });
  const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    `--remote-debugging-port=${SRV_PORT + 100}`, `--user-data-dir=${PROFILE}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const checks = [];
  const add = (n, ok, d) => checks.push({ name: n, pass: !!ok, detail: d });

  try {
    const cfg = await waitFor(() => getJSON(`http://127.0.0.1:${SRV_PORT}/api/storage/config`));
    const H = { 'X-Workspace-Token': cfg.token };
    const endpoint = `http://127.0.0.1:${FAKE_PORT}/v1/responses`;

    /* 1) 提交任务，然后立刻「关闭客户端」：Node 侧不再保持连接 */
    const submit = await postJSON(`http://127.0.0.1:${SRV_PORT}/api/task/submit`, H, {
      endpoint: endpoint, model: 'fake-model', apiKey: 'sk-FAKE-TEST-KEY-DO-NOT-LOG',
      instructions: '你是一个测试助手', input: [{ role: 'user', content: '请输出一段测试文本。json' }],
      title: '关页不丢测试', stepId: 'w03', stream: true, maxOutputTokens: 1024, jsonMode: true
    });
    add('任务提交立即返回 taskId', submit.status === 200 && !!submit.body.taskId, JSON.stringify(submit.body).slice(0, 140));
    const taskId = submit.body && submit.body.taskId;
    if (!taskId) throw new Error('无 taskId，无法继续');

    /* 2) 模拟用户关掉网页：销毁浏览器进程，服务端任务应继续 */
    try { edge.kill(); } catch (e) { }
    await sleep(600);

    const running = await getJSON(`http://127.0.0.1:${SRV_PORT}/api/task/status?id=${encodeURIComponent(taskId)}`, H);
    add('关页后任务仍在服务端运行', ['queued', 'running'].includes(running.status), JSON.stringify({ status: running.status, phase: running.phase }));

    /* 3) 等它自己跑完（期间没有任何浏览器连接） */
    const done = await waitFor(async () => {
      const s = await getJSON(`http://127.0.0.1:${SRV_PORT}/api/task/status?id=${encodeURIComponent(taskId)}`, H);
      return s.status === 'done' ? s : null;
    });
    add('无浏览器连接时任务独立跑完', done.status === 'done' && /后台任务/.test(String(done.result || '')),
      String(done.result || '').slice(0, 60));
    add('进度含耗时与字数', Number(done.elapsedMs) > 0 && Number(done.textLen) >= 0,
      'elapsed=' + done.elapsedMs + ' textLen=' + done.textLen);

    /* 4) 结果落盘且不含密钥 */
    const after = fs.existsSync(RESULT_ROOT) ? fs.readdirSync(RESULT_ROOT) : [];
    const fresh = after.filter(f => !before.has(f));
    add('结果写入工作区带时间标签的文件', fresh.some(f => /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{6}_/.test(f)), fresh.slice(0, 2).join(', '));
    const blob = fresh.map(f => fs.readFileSync(path.join(RESULT_ROOT, f), 'utf8')).join('\n');
    add('结果文件不含任何密钥', !/sk-FAKE|sk-[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]{12,}/.test(blob));

    /* 5) 重开页面：预置任务台账，验证自动接回并回填结果 */
    const edge2 = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
      `--remote-debugging-port=${SRV_PORT + 101}`, `--user-data-dir=${PROFILE + '-2'}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
    try {
      await waitFor(() => getJSON(`http://127.0.0.1:${SRV_PORT + 101}/json/version`));
      const targets = await getJSON(`http://127.0.0.1:${SRV_PORT + 101}/json/list`);
      const page = targets.find(t => t.type === 'page');
      const ws = new WebSocket(page.webSocketDebuggerUrl);
      await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', () => j(new Error('ws 失败')), { once: true }); });
      const cdp = new CDP(ws);
      await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
      /* 先访问同源地址以建立 localStorage，再注入台账 */
      await cdp.send('Page.navigate', { url: `http://127.0.0.1:${SRV_PORT}/` });
      await sleep(1800);
      await cdp.eval(`(() => {
        try { localStorage.clear(); } catch(e){}
        localStorage.setItem('workbench-tasks-v1', JSON.stringify([{
          id:${JSON.stringify(taskId)}, stepId:'w03', kind:'generate', title:'关页不丢测试',
          status:'done', consumed:false, result:'', startedAt:Date.now(), mode:'backend' }]));
        return true;
      })()`);
      await cdp.send('Page.reload', { ignoreCache: true });
      await sleep(2600);
      const resumed = await cdp.eval(`(() => {
        const b=document.getElementById('taskBanner');
        return { banner: b && !b.hidden ? b.textContent : '',
          state: JSON.stringify(window.appUI.getProject().steps||{}),
          tasks: window.taskBridge.readTasks().map(t=>({id:t.id,status:t.status,consumed:t.consumed})) };
      })()`);
      add('重开页面自动提示后台任务结果', /已完成|回填|后台任务/.test(resumed.banner), String(resumed.banner).slice(0, 110));
      add('结果自动回填到对应步骤', /后台任务/.test(resumed.state), resumed.state.slice(0, 130));
      add('台账标记为已消费', resumed.tasks.some(t => t.id === taskId && t.consumed === true), JSON.stringify(resumed.tasks));
      ws.close();
    } finally { try { edge2.kill(); } catch (e) { } }
  } finally {
    try { edge.kill(); } catch (e) { }
    try { srv.kill(); } catch (e) { }
    await new Promise(r => fake.close(r));
  }

  const passed = checks.filter(c => c.pass).length;
  checks.forEach(c => console.log((c.pass ? 'PASS ' : 'FAIL ') + c.name + (c.detail ? '  [' + c.detail + ']' : '')));
  console.log('---- ' + passed + '/' + checks.length + ' 通过 ----');
  if (passed !== checks.length) process.exitCode = 1;
}
main().catch(e => { console.error('后台任务 E2E 失败: ' + (e && e.stack || e)); process.exitCode = 1; });
