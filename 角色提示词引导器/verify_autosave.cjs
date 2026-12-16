'use strict';
/* 验证：输入即存、关页/刷新恢复、自动保存状态可见、进度条 DOM 与事件、
   任务台账写入、file:// 下明确不谎称落盘。
   用法：node verify_autosave.cjs */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const HERE = __dirname;
const PAGE = path.join(HERE, 'index.html');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9361;
const PROFILE = path.join(require('path').join(__dirname, '..', '.tmp'), 'edge-autosave');
const sleep = ms => new Promise(r => setTimeout(r, ms));
function getJSON(u) {
  return new Promise((res, rej) => http.get(u, r => { let b = ''; r.on('data', d => b += d); r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } }); }).on('error', rej));
}
async function waitFor(fn, t = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < t) { try { const v = await fn(); if (v) return v; } catch (e) { } await sleep(250); }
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
  const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-background-networking',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const checks = [];
  const add = (n, ok, d) => checks.push({ name: n, pass: !!ok, detail: d });
  try {
    await waitFor(() => getJSON(`http://127.0.0.1:${PORT}/json/version`));
    const t = await getJSON(`http://127.0.0.1:${PORT}/json/list`);
    const page = t.find(x => x.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.addEventListener('open', r, { once: true }); ws.addEventListener('error', () => j(new Error('ws 失败')), { once: true }); });
    const cdp = new CDP(ws);
    await cdp.send('Page.enable'); await cdp.send('Runtime.enable');
    await cdp.send('Page.navigate', { url: pathToFileURL(PAGE).href });
    await sleep(1000);
    await cdp.eval(`(() => { try { localStorage.clear(); sessionStorage.clear(); } catch(e){} return true; })()`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(2200);

    const base = await cdp.eval(`(() => ({
      bridge: !!window.taskBridge, progress: !!document.getElementById('taskProgress'),
      banner: !!document.getElementById('taskBanner'),
      saveState: (document.getElementById('autoSaveState')||{}).textContent || '',
      cached: !!localStorage.getItem('prompt-workbench-v1'),
      available: window.taskBridge ? window.taskBridge.available() : null
    }))()`);
    add('任务运行时模块已挂载', base.bridge && base.progress && base.banner, JSON.stringify(base));
    add('首屏即写入本地缓存基线', base.cached);
    add('file:// 下明确标注后台任务与落盘不可用（不撒谎）',
      /不可用|不会落盘|未连接本机服务/.test(base.saveState), base.saveState);
    add('无后端时 available=false', base.available === false, String(base.available));

    const typed = await cdp.eval(`(() => {
      window.appUI.setView('step');
      const ta = document.querySelector('#work textarea');
      if (!ta) return { ok:false };
      ta.value = '自动保存回归：雨夜车站，侦探与少年证人。';
      ta.dispatchEvent(new Event('input', {bubbles:true}));
      return { ok:true, cached:(localStorage.getItem('prompt-workbench-v1')||'').includes('自动保存回归'),
        hint:(document.getElementById('autoSaveState')||{}).textContent || '' };
    })()`);
    add('输入即写入本地缓存', typed.ok && typed.cached, JSON.stringify(typed));
    add('顶栏显示自动保存时间', /已自动保存\s+\d{2}:\d{2}:\d{2}/.test(typed.hint), typed.hint);

    /* 进度条：模拟后端进度事件 */
    const prog = await cdp.eval(`(() => {
      window.dispatchEvent(new CustomEvent('wbtask:progress', { detail: {
        status:'running', phase:'接收模型输出（已收到 128 字）', elapsedMs: 4200,
        attempt:2, textLen:128, title:'AI 分析人物角色', stepId:'w03', kind:'analyze' }}));
      const h=document.getElementById('taskProgress');
      const bar=h.querySelector('.tp-bar');
      return { visible: !h.hidden, text:h.textContent, width:bar?bar.style.width:'' };
    })()`);
    add('进度条可见并显示阶段', prog.visible && /接收模型输出/.test(prog.text), prog.text.slice(0, 90));
    add('进度条显示耗时与重试轮次', /4s/.test(prog.text) && /重试 2/.test(prog.text), prog.text.slice(0, 90));
    add('进度条有实际宽度', /%$/.test(prog.width) && parseFloat(prog.width) > 0, prog.width);

    const done = await cdp.eval(`(() => {
      window.dispatchEvent(new CustomEvent('wbtask:progress', { detail: {
        status:'done', phase:'已完成', elapsedMs: 5000, attempt:1, textLen:512,
        title:'AI 分析人物角色', stepId:'w03', kind:'analyze' }}));
      const h=document.getElementById('taskProgress');
      return { width:h.querySelector('.tp-bar').style.width, text:h.textContent };
    })()`);
    add('完成时进度条到 100%', done.width === '100%', done.width);

    /* 任务台账：手工写入一条已完成任务，重载验证自动回填 */
    const ledger = await cdp.eval(`(() => {
      localStorage.setItem('workbench-tasks-v1', JSON.stringify([{
        id:'task_localtest', stepId:'w03', kind:'generate', title:'测试后台任务',
        status:'done', consumed:false, result:'', startedAt:Date.now(), mode:'backend' }]));
      return window.taskBridge.readTasks().length;
    })()`);
    add('任务台账可持久化', ledger === 1, 'count=' + ledger);

    /* 刷新恢复：文本仍在 */
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(2000);
    const restored = await cdp.eval(`(() => {
      window.appUI.setView('step');
      const ta = document.querySelector('#work textarea');
      return { value: ta ? ta.value : '', state: window.appUI.getProject().project.script,
        ledger: window.taskBridge.readTasks().length };
    })()`);
    add('刷新后剧情完整恢复', /自动保存回归/.test(restored.state), JSON.stringify(restored.state.slice(0, 44)));
    add('刷新后任务台账保留', restored.ledger === 1, 'count=' + restored.ledger);

    /* 密钥不进本地缓存/台账 */
    const secret = await cdp.eval(`(() => {
      const raw = (localStorage.getItem('prompt-workbench-v1')||'') + (localStorage.getItem('workbench-tasks-v1')||'');
      return { leak: /sk-[A-Za-z0-9]{16,}|Bearer\s+[A-Za-z0-9._-]{16,}/.test(raw) };
    })()`);
    add('本地缓存与台账不含密钥', !secret.leak);
    ws.close();
  } finally { try { edge.kill(); } catch (e) { } }
  const passed = checks.filter(c => c.pass).length;
  checks.forEach(c => console.log((c.pass ? 'PASS ' : 'FAIL ') + c.name + (c.detail ? '  [' + c.detail + ']' : '')));
  console.log('---- ' + passed + '/' + checks.length + ' 通过 ----');
  if (passed !== checks.length) process.exitCode = 1;
}
main().catch(e => { console.error('自动保存验收失败: ' + (e && e.stack || e)); process.exitCode = 1; });
