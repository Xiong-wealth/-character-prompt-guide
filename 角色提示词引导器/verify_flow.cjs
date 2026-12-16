'use strict';
/* 主路径验收：用 mock stageChat（不调用真实 API）在真实浏览器里走通
   「导入剧情 → AI 分析人物 → 特征选项 → 点选/自由输入 → 转专业描述词 → 临时加 Skill」。
   用法：node verify_flow.cjs
   只读页面；mock 仅存在于本次浏览器会话，不写盘。 */
const { spawn } = require('child_process');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');

const HERE = __dirname;
const PAGE = path.join(HERE, 'index.html');
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const PORT = 9335;
const PROFILE = path.join(require('path').join(__dirname, '..', '.tmp'), 'edge-flow');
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
      setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP 超时: ' + method)); } }, 20000);
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
    if (r.exceptionDetails) throw new Error('页面内异常: ' + (r.exceptionDetails.text || '') + ' ' + JSON.stringify(r.exceptionDetails.exception || {}).slice(0, 400));
    return r.result && r.result.value;
  }
}

const MOCK = `(() => {
  window.__calls = [];
  window.stageChat = async function (messages, opts) {
    window.__calls.push({ messages: messages, opts: opts || {} });
    const all = (messages || []).map(m => String(m && m.content || '')).join('\\n');
    if (/转写|专业描述|大白话|口语|自由输入|改写/.test(all)) {
      /* json:false 的真实调用返回纯文本，不是 JSON 字符串 */
      if ((opts && opts.json) === false) return '偏长颅型、眉眼间距较宽、鼻背平直、下颌线清晰，皮肤为哑光冷调质感';
      return JSON.stringify({ professional: '偏长颅型、眉眼间距较宽、鼻背平直、下颌线清晰，皮肤为哑光冷调质感' });
    }
    if (/options|特征|选角|人物分析|脚本/.test(all)) {
      return JSON.stringify({ summary: '故事含两名角色：一名中年侦探与一名少年证人', characters: [{ id: 'c1', name: '中年侦探', description: '疲惫但警觉' }, { id: 'c2', name: '少年证人', description: '紧张、回避视线' }], options: [{ dim: 'bone-contour', label: '骨相外轮廓', choices: ['偏长颅型', '短宽颅型'] }, { dim: 'eyes', label: '眼部', choices: ['眼裂偏长', '圆眼'] }] });
    }
    return JSON.stringify({ ok: true, step: 'done' });
  };
  return true;
})()`;

async function main() {
  fs.mkdirSync(PROFILE, { recursive: true });
  const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--disable-extensions', '--disable-background-networking', '--allow-file-access-from-files',
    `--remote-debugging-port=${PORT}`, `--user-data-dir=${PROFILE}`, 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const checks = [];
  const add = (n, ok, d) => checks.push({ name: n, pass: !!ok, detail: d });
  try {
    await waitFor(() => getJSON(`http://127.0.0.1:${PORT}/json/version`));
    const targets = await getJSON(`http://127.0.0.1:${PORT}/json/list`);
    const page = targets.find(t => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', () => rej(new Error('ws 失败')), { once: true }); });
    const cdp = new CDP(ws);
    await cdp.send('Runtime.enable'); await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: pathToFileURL(PAGE).href });
    await sleep(900);
    await cdp.eval(`(() => { try { localStorage.clear(); sessionStorage.clear(); } catch(e){} return true; })()`);
    await cdp.send('Page.reload', { ignoreCache: true });
    await sleep(1800);
    /* 自动保存会在 pagehide 写回内存状态；reload 后显式 reset 保证干净首访 */
    await cdp.eval(`(() => { try { window.appUI.reset(); } catch(e){} return true; })()`);
    await sleep(300);
    await cdp.eval(MOCK);

    /* 1) 导入剧情 */
    const step1 = await cdp.eval(`(() => {
      const U = window.appUI;
      const p = U.getProject();
      p.project.script = '雨夜，中年侦探在废弃车站找到一名少年证人。侦探问：你看见了什么？少年沉默。';
      U.save();
      return { hasScript: U.getProject().project.script.length > 10, view: U.getView() };
    })()`);
    add('可导入剧情文本', step1.hasScript, JSON.stringify(step1));

    /* 2) w03 人物生成：请求必须带 Skill 原文与项目上下文 */
    const step2 = await cdp.eval(`(() => {
      const U = window.appUI;
      U.navigate('w03');
      const req = U.buildRequest('w03', '分析人物并给出需要描写的特征选项');
      return {
        skillIds: req.skillIds,
        hasSkillFullText: /== Skill：/.test(req.instructions) && req.instructions.length > 3000,
        hasScriptInInput: /废弃车站/.test(req.input),
        noStrongBeautyDefault: /不默认强美型/.test(req.instructions),
        noTopModelByDefault: req.skillIds.indexOf('top-model-face') < 0,
        inputIsArrayContext: Array.isArray(req.messages) && req.messages.length === 2
      };
    })()`);
    add('人物步骤按 Skill 组装请求（含原文）', step2.hasSkillFullText, JSON.stringify(step2.skillIds) + ' 长度>3000');
    add('项目剧情进入请求上下文', step2.hasScriptInInput);
    add('默认不套用强美型/顶级建模脸', step2.noStrongBeautyDefault && step2.noTopModelByDefault);

    /* 3) AI 分析人物 */
    const step3 = await cdp.eval(`(async () => { const r = await window.appUI.analyzeScript('分析人物'); return { ok: !!r, calls: window.__calls.length }; })()`);
    add('AI 分析人物实际发起 API 调用', step3.calls >= 1, JSON.stringify(step3));

    /* 4) 特征选项：点选 + 自由输入转专业词 */
    const step4 = await cdp.eval(`(async () => {
      const U = window.appUI;
      const dim = U.dims()[0];
      U.pickOption(dim.id, dim.options[0].value);
      const picked = U.getOption(dim.id);
      const before = window.__calls.length;
      await U.transcribe(dim.id, '这个人脸长长的，看着有点累，鼻子很直');
      const after = U.getOption(dim.id);
      return { dimId: dim.id, optionCount: dim.options.length, picked: picked && picked.value,
               transcribeCalled: window.__calls.length > before,
               professional: (after && after.professional) || '', freeText: (after && after.freeText) || '' };
    })()`);
    add('人物特征选项可点选', !!step4.picked && step4.optionCount >= 4, JSON.stringify({ dim: step4.dimId, n: step4.optionCount, picked: step4.picked }));
    add('自由输入会调用 API 转专业描述词', step4.transcribeCalled, '专业词=' + String(step4.professional).slice(0, 46));
    add('口语原文与专业词分别保留', /脸长长/.test(step4.freeText) && /颅型|鼻背/.test(step4.professional), JSON.stringify({ free: step4.freeText.slice(0, 24), pro: step4.professional.slice(0, 24) }));

    /* 5) 临时加入顶级建模脸 */
    const step5 = await cdp.eval(`(() => {
      const U = window.appUI;
      const before = U.buildRequest('w03', 'x').skillIds.slice();
      U.addTempSkill('w03', 'top-model-face');
      const after = U.buildRequest('w03', 'x').skillIds.slice();
      const req = U.buildRequest('w03', 'x');
      return { before: before, after: after, hasTopFaceText: /顶级建模脸|FACE_/i.test(req.instructions) };
    })()`);
    add('可临时加入顶级建模脸并重做本步', step5.before.indexOf('top-model-face') < 0 && step5.after.indexOf('top-model-face') >= 0, JSON.stringify(step5.after));
    add('加入后其原文进入请求', step5.hasTopFaceText);

    /* 6) 上游修改使下游过期 */
    const step6 = await cdp.eval(`(() => {
      const U = window.appUI;
      let gateError = '';
      try { U.confirmStep('w03', { characters: [] }); } catch (e) { gateError = String(e && e.message || e); }
      U.confirmStep('w01', { summary: '故事合同' });
      U.confirmStep('w02', { style: '冷调写实' });
      U.confirmStep('w03', { characters: [] });
      const before = U.isStale('w03');
      U.editStep('w01', { summary: '故事合同（已改）' });
      return { gateError: gateError, before: before, after: U.isStale('w03'),
               w02Stale: U.isStale('w02'), dataKept: !!(U.getStep('w03') && U.getStep('w03').data) };
    })()`);
    add('上游未确认时禁止确认下游', /请先确认上游/.test(step6.gateError), String(step6.gateError).slice(0, 46));
    add('上游修改使下游标记过期', !step6.before && step6.after, JSON.stringify(step6));
    add('过期时旧内容仍保留供对照', step6.dataKept);

    /* 7) 自由对话也走同一 API */
    const step7 = await cdp.eval(`(async () => { const n = window.__calls.length; await window.appUI.sendChat('把镜头改成低角度'); return { delta: window.__calls.length - n }; })()`);
    add('对话输入走同一 API 引擎', step7.delta >= 1, '新增调用=' + step7.delta);

    /* 8) 导出不含密钥 */
    const step8 = await cdp.eval(`(() => {
      const U = window.appUI;
      const raw = JSON.stringify(U.exportProject());
      return { len: raw.length, noKey: !/sk-[a-z0-9]{16,}|Bearer\\s+[A-Za-z0-9._-]{16,}|api[-_]?key/i.test(raw) };
    })()`);
    add('导出项目不含任何密钥', step8.noKey, '字节=' + step8.len);
    ws.close();
  } finally { try { edge.kill(); } catch (e) { } }
  const passed = checks.filter(c => c.pass).length;
  checks.forEach(c => console.log((c.pass ? 'PASS ' : 'FAIL ') + c.name + (c.detail ? '  [' + c.detail + ']' : '')));
  console.log('---- ' + passed + '/' + checks.length + ' 通过 ----');
  if (passed !== checks.length) process.exitCode = 1;
}
main().catch(e => { console.error('流程验收失败: ' + (e && e.stack || e)); process.exitCode = 1; });
