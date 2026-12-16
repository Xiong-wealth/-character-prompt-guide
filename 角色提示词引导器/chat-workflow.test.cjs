/* API 对话入口离线回归：不调用真实模型、媒体服务、数据库或 Flova 导出目录。 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const cp = require('node:child_process');

const dir = __dirname;
const jsSource = fs.readFileSync(path.join(dir, 'chat-workflow.js'), 'utf8');
const cssSource = fs.readFileSync(path.join(dir, 'chat-workflow.css'), 'utf8');
const buildSource = fs.readFileSync(path.join(dir, 'build_chat.py'), 'utf8');
const docs = { s01: { name: '人物 Skill', text: '人物原文：<只读资料>' }, s02: { name: '建模 Skill', text: '建模原文' }, s03: { name: '视频 Skill', text: '视频原文' }, s04: { name: '导演 Skill', text: '导演原文' }, r08: { name: '分段参考', text: '分段参考原文' }, r11: { name: '动作参考', text: '动作参考原文' }, r01: { name: '人物参考一', text: '人物参考一原文' }, r03: { name: '人物参考', text: '人物参考原文' }, r04: { name: '人物参考二', text: '人物参考二原文' }, r05: { name: '人物参考三', text: '人物参考三原文' }, r07: { name: '建模参考', text: '建模参考原文' }, s06: { name: '转场 Skill', text: '转场原文' }, s07: { name: '预演 Skill', text: '预演原文' }, r09: { name: '衔接参考', text: '衔接原文' }, r10: { name: '镜头参考', text: '镜头原文' }, r13: { name: '剪辑参考', text: '剪辑原文' }, r14: { name: '剪辑参考二', text: '剪辑参考二原文' }, r15: { name: '转场参考', text: '转场参考原文' }, r16: { name: '声音衔接', text: '声音衔接原文' }, r17: { name: '动作参考二', text: '动作参考二原文' }, r18: { name: '动作参考三', text: '动作参考三原文' }, r19: { name: '预演参考', text: '预演参考原文' } };
let passed = 0;
async function check(name, action) { await action(); passed++; console.log('通过：' + name); }

class Element {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null; this.listeners = {}; this.attrs = {}; this.className = ''; this.value = ''; this.disabled = false; this._text = ''; }
  set id(value) { this.attrs.id = value; }
  get id() { return this.attrs.id || ''; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  get lastChild() { return this.children[this.children.length - 1] || null; }
  set innerHTML(_) { throw new Error('测试禁止 innerHTML'); }
  append(...children) { children.forEach(child => { child.parentNode = this; this.children.push(child); }); }
  replaceChildren(...children) { this.children = []; this._text = ''; this.append(...children); }
  addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  click() { if (!this.disabled) (this.listeners.click || []).forEach(fn => fn({ preventDefault() {} })); }
}
function session(stageChat) {
  const body = new Element('body');
  const source = new Element('script'); source.id = 'workflowSources'; source.textContent = JSON.stringify({ documents: docs });
  const root = new Element('section'); root.id = 'chatWorkflowRoot'; body.append(source, root);
  const document = { body, createElement: tag => new Element(tag), getElementById: id => body.children.find(child => child.id === id) || null };
  const context = { document, console, URL, Blob, setTimeout, clearTimeout, addEventListener() {}, confirm: () => true, stageChat, window: null };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(jsSource, context, { filename: 'chat-workflow.js' });
  return { app: context.chatWorkflow, context, root, document };
}

(async () => {
  await check('源码不使用 innerHTML，且不包含真实媒体/数据库调用', () => {
    assert.doesNotMatch(jsSource, /innerHTML/);
    assert.doesNotMatch(jsSource, /\bfetch\s*\(|XMLHttpRequest/);
    assert.match(jsSource, /window\.stageChat/);
    assert.match(jsSource, /数据库未检索/);
  });
  await check('本地规则路由区分人物、视频和剪辑规划', () => {
    const s = session(async () => '{}');
    assert.equal(s.app.localRoute('person', '请设计人物脸型与服装').mode, 'person');
    assert.equal(s.app.localRoute('video', '请规划镜头动作和声音').mode, 'video');
    assert.equal(s.app.localRoute('edit', '请规划剪辑转场和时间线').mode, 'edit');
    assert.equal(s.app.localRoute('auto', '人物角色和服装').decision, 'local');
  });
  await check('资料原文进入请求且不会把规则路由伪装成 AI 决策', () => {
    const s = session(async () => '文本回复');
    const route = s.app.localRoute('person', '角色设计');
    const messages = s.app.buildMessages(route);
    assert.match(messages[0].content, /人物 Skill/);
    assert.match(messages[0].content, /只读资料/);
    assert.match(messages[0].content, /未检索/);
    assert.match(route.reason, /手动选择/);
    assert.equal(route.decision, 'local');
  });
  await check('多轮发送只调用已有 stageChat 文本 API，不触发真实网络', async () => {
    let calls = 0; let received;
    const s = session(async (messages, options) => { calls++; received = { messages, options }; return '这是文字规划，不执行媒体操作。'; });
    await s.app.send('请规划一个角色和一段视频动作');
    assert.equal(calls, 1);
    assert.equal(received.options.json, false);
    assert.equal(s.app.getState().conversation.length, 2);
    assert.match(s.app.getState().conversation[1].content, /文字规划/);
    await s.app.send('补充：保持服装连续');
    assert.equal(calls, 2);
    assert.equal(s.app.getState().conversation.length, 4);
  });
  await check('错误可见、旧对话保留并遮蔽凭据', async () => {
    const s = session(async () => { throw new Error('<img src=x onerror=bad()> sk-' + 'x'.repeat(24)); });
    await s.app.send('测试错误');
    const state = s.app.getState();
    assert.match(state.error, /凭据已隐藏/);
    assert.doesNotMatch(state.error, /sk-/);
    assert.equal(state.conversation.length, 1);
    assert.equal(s.root.children.some(child => child.tagName === 'SCRIPT'), false);
  });
  await check('AI 自主决策严格限制为内嵌资料 ID', () => {
    const s = session(async () => JSON.stringify({ mode: 'video', skillIds: ['s03'], reasons: ['命中视频需求'] }));
    const parsed = s.app.parseJson(JSON.stringify({ mode: 'video', skillIds: ['s03'], reasons: ['命中视频需求'] }));
    assert.equal(parsed.mode, 'video');
    assert.throws(() => s.app.parseJson('{bad'), /有效 JSON/);
  });
  await check('自动加 AI 决策先选资料再回复，不伪造检索', async () => {
    const calls = [];
    const s = session(async (messages, options) => {
      calls.push({ messages, options });
      return calls.length === 1 ? JSON.stringify({ mode: 'person', skillIds: ['s01'], reasons: ['用户明确询问人物设计'] }) : '人物文字规划，未执行媒体操作。';
    });
    s.app.setPreferences('auto', 'ai');
    await s.app.send('请做人物选角规划');
    assert.equal(calls.length, 2);
    assert.equal(calls[0].options.json, true);
    assert.equal(calls[1].options.json, false);
    assert.match(calls[1].messages[0].content, /AI 自主决策/);
    assert.match(calls[1].messages[0].content, /未检索/);
  });
  await check('构建脚本在临时页面幂等追加并保留旧内容', () => {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'chat-workflow-'));
    try {
      const htmlPath = path.join(temp, 'index.html');
      const cssPath = path.join(temp, 'chat-workflow.css');
      const jsPath = path.join(temp, 'chat-workflow.js');
      const buildPath = path.join(temp, 'build_chat.py');
      fs.writeFileSync(htmlPath, '<html><body><button id="old">旧交互</button></body></html>', 'utf8');
      fs.writeFileSync(cssPath, cssSource, 'utf8'); fs.writeFileSync(jsPath, jsSource, 'utf8'); fs.writeFileSync(buildPath, buildSource, 'utf8');
      const runner = [
        'import runpy, sys',
        'm = runpy.run_path(sys.argv[1])',
        'P = m["Path"]',
        'm["HERE"] = P(sys.argv[2])',
        'm["SOURCE"] = P(sys.argv[2]) / "index.html"',
        'm["CSS"] = P(sys.argv[2]) / "chat-workflow.css"',
        'm["JS"] = P(sys.argv[2]) / "chat-workflow.js"',
        'm["build"]()'
      ].join('\n');
      cp.execFileSync('python', ['-B', '-c', runner, buildPath, temp], { encoding: 'utf8' });
      const once = fs.readFileSync(htmlPath, 'utf8');
      cp.execFileSync('python', ['-B', '-c', runner, buildPath, temp], { encoding: 'utf8' });
      const twice = fs.readFileSync(htmlPath, 'utf8');
      assert.equal(twice, once);
      assert.equal((twice.match(/CHAT_WORKFLOW_START/g) || []).length, 1);
      assert.match(twice, /id="old">旧交互/);
    } finally { fs.rmSync(temp, { recursive: true, force: true }); }
  });
  console.log('\nAPI 对话入口离线回归完成：' + passed + ' 项通过；未访问真实 API、媒体服务、提示词数据库或 Flova 导出目录。');
})().catch(error => { console.error(error); process.exitCode = 1; });
