/* 统一引导式提示词工作台 · 零依赖离线回归
 * 不调用真实模型 API、不生图/视频、不启动服务、不写磁盘。
 * 手法对齐 workflow.test.cjs：自建轻量 DOM mock + vm.runInContext + 暴露 window.appUI。
 */
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const cp = require('node:child_process');

const dir = __dirname;
const jsSource = fs.readFileSync(path.join(dir, 'app-ui.js'), 'utf8');
const cssSource = fs.readFileSync(path.join(dir, 'app-ui.css'), 'utf8');
const html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
const legacy = fs.readFileSync(path.join(dir, 'index.legacy-多UI版-20261114.html'), 'utf8');
let passed = 0;
async function check(name, action) { await action(); passed++; console.log('通过：' + name); }

/* ---------------- 测试用数据契约 fixture（与 app-data.js 字段一致） ---------------- */
const WF = [
  ['w01', '故事合同', ['casting-director', 'seedance-assistant']],
  ['w02', '视觉圣经', ['casting-director', 'cinedance']],
  ['w03', '人物生成选角', ['casting-director']],
  ['w04', '环境与道具', ['cinedance']],
  ['w05', '分镜规划', ['cinedance', 'seedance-assistant']],
  ['w06', '关键帧', ['cinedance']],
  ['w07', '动作预演', ['action-previs']],
  ['w08', '转场连戏', ['transition-director']],
  ['w09', '声音设计', ['cinedance']],
  ['w10', '目标模型与库', ['seedance-library', 'minimax-library']],
  ['w11', '最终编译', ['seedance-assistant']]
];
const FIXTURE = {
  meta: { fixture: true },
  skills: [
    { id: 'casting-director', name: '导演选角', group: '人物', summary: '人物选角主文与参考', tags: ['人物', '选角'], source: '02-Skill正文/skills/选角.md', files: ['选角.md', 'references/人物参考.md', 'raw/选角_raw.txt', '补充导出/选角_补充.txt'], fullText: '【选角主文】依据剧本给出人物特征维度与档位。', refTexts: ['参考一：脸型分档', '参考二：气质分档'], hasFullText: true, defaultOn: true },
    { id: 'top-model-face', name: '顶级建模脸', group: '人物', summary: '强美型建模脸（默认不启用）', tags: ['脸', '美型'], source: '02-Skill正文/skills/建模脸.md', files: ['建模脸.md'], fullText: '【建模脸主文】仅在明确启用时使用。', refTexts: [], hasFullText: true, defaultOn: false },
    { id: 'cinedance', name: '镜头舞蹈', group: '镜头', summary: '镜头与动作（仅摘录）', tags: ['镜头'], source: '02-Skill正文/skills/cinedance.md', files: ['cinedance.md', 'references/cinedance_ref.md'], fullText: '【镜头主文·摘录】分镜与动作要点。', refTexts: [], hasFullText: false, defaultOn: true },
    { id: 'seedance-assistant', name: 'Seedance 助手', group: '视频', summary: '片段划分与交付', tags: ['视频'], source: 'x/seedance.md', files: ['seedance.md'], fullText: '【Seedance 主文】片段划分。', refTexts: [], hasFullText: true, defaultOn: true },
    { id: 'seedance-library', name: 'Seedance 提示词库', group: '资料库', summary: '库索引（仅元数据）', tags: ['库'], source: 'x/lib.md', files: ['lib.md'], fullText: '【库说明】只做初筛。', refTexts: [], hasFullText: false, defaultOn: true },
    { id: 'minimax-library', name: 'MiniMax 提示词库', group: '资料库', summary: '库索引', tags: ['库'], source: 'x/lib2.md', files: ['lib2.md'], fullText: '【库说明2】', refTexts: [], hasFullText: false, defaultOn: true },
    { id: 'transition-director', name: '转场导演', group: '剪辑', summary: '转场与连戏', tags: ['转场'], source: 'x/trans.md', files: ['trans.md'], fullText: '【转场主文】', refTexts: [], hasFullText: true, defaultOn: true },
    { id: 'action-previs', name: '动作预演', group: '动作', summary: '动作节拍', tags: ['动作'], source: 'x/previs.md', files: ['previs.md'], fullText: '【预演主文】', refTexts: [], hasFullText: true, defaultOn: true }
  ],
  characterDims: [
    { id: 'face', name: '脸型', hint: '面部轮廓', options: [{ label: '鹅蛋脸', value: 'oval', note: '柔和' }, { label: '方脸', value: 'square', note: '硬朗' }] },
    { id: 'temper', name: '气质', hint: '整体气场', options: [{ label: '清冷', value: 'cold' }, { label: '明艳', value: 'bright' }] }
  ],
  faceTerms: { categories: [], terms: [] },
  workflow: WF.map(function (r, i) { return { id: r[0], name: r[1], aim: '第' + (i + 1) + '步目标', skills: r[2], optionalSkills: r[0] === 'w03' ? ['top-model-face'] : [], inputHint: '', outputHint: '', checklist: [] }; }),
  models: [
    { id: 'minimax-h3', name: 'MiniMax H3', library: 'minimax', note: '' },
    { id: 'seedance-2.5', name: 'Seedance 2.5', library: 'seedance', note: '' }
  ],
  libraryCatalog: [
    { id: 'C001', model: 'seedance', code: 'S-001', slug: 'push-in', title: '缓推镜头', category: '运镜', mode: 'video', description: '镜头缓慢推进', promptPreview: '缓慢推近（仅预览）', promptChars: 12, source_url: 'https://example.invalid/s/001' },
    { id: 'C002', model: 'minimax', code: 'M-002', slug: 'portrait', title: '人像光影', category: '光影', mode: 'image', description: '柔和侧光', promptPreview: '侧光（仅预览）', promptChars: 8, source_url: 'https://example.invalid/m/002' },
    { id: 'C003', model: 'seedance', code: 'S-003', slug: 'orbit', title: '环绕运镜', category: '运镜', mode: 'video', description: '环绕主体', promptPreview: '环绕（仅预览）', promptChars: 10, source_url: 'https://example.invalid/s/003' }
  ]
};

/* ---------------- 轻量 DOM mock（innerHTML 一律抛错） ---------------- */
class Element {
  constructor(tag) {
    this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null;
    this.listeners = {}; this.attrs = {}; this.style = {}; this.className = '';
    this.value = ''; this.checked = false; this.disabled = false; this.hidden = false; this._text = '';
  }
  set id(v) { this.attrs.id = v; }
  get id() { return this.attrs.id || ''; }
  set textContent(v) { this._text = String(v); this.children = []; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set innerHTML(_) { throw Error('测试禁止 innerHTML：模型/界面文本必须用 textContent'); }
  get classList() {
    const e = this;
    return {
      add(...n) { e.className = [...new Set(e.className.split(' ').concat(n))].filter(Boolean).join(' '); },
      remove(...n) { e.className = e.className.split(' ').filter(x => !n.includes(x)).join(' '); },
      contains(n) { return e.className.split(' ').includes(n); }
    };
  }
  append(...c) { c.forEach(x => { x.parentNode = this; this.children.push(x); }); }
  appendChild(x) { this.append(x); return x; }
  removeChild(x) { this.children = this.children.filter(c => c !== x); x.parentNode = null; return x; }
  replaceChildren(...c) { this.children.forEach(x => x.parentNode = null); this.children = []; this._text = ''; this.append(...c); }
  remove() { if (this.parentNode) this.parentNode.removeChild(this); }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k]; }
  addEventListener(t, cb) { (this.listeners[t] ||= []).push(cb); }
  fire(t, ev) { for (const cb of (this.listeners[t] || [])) cb(ev || { target: this, stopPropagation() { }, preventDefault() { } }); }
  click() { if (this.disabled) return; this.fire('click'); }
  querySelector(s) { return this.querySelectorAll(s)[0] || null; }
  querySelectorAll(s) {
    const sels = s.split(',').map(x => x.trim());
    const matches = (n, sel) => {
      if (sel[0] === '#') return n.id === sel.slice(1);
      if (sel[0] === '.') return sel.slice(1).split('.').every(c => n.className.split(' ').includes(c));
      return n.tagName === sel.toUpperCase();
    };
    const found = [];
    const visit = n => n.children.forEach(c => { if (sels.some(sel => matches(c, sel))) found.push(c); visit(c); });
    visit(this); return found;
  }
  get lastChild() { return this.children[this.children.length - 1] || null; }
}

const PRESET_IDS = ['sBtnApi', 'sApiDot', 'sApiLbl', 'hdState', 'sGlobalState', 'nav', 'work', 'context', 'sApi',
  'importBox', 'importText', 'btnExportJson', 'btnExportTxt', 'btnExportPrompt', 'btnImport', 'btnImportOk', 'btnReset'];

function session(overrides = {}) {
  const opts = { ...overrides };
  const sharedStorage = opts.__storage;
  delete opts.__storage;
  const body = new Element('body');
  const created = new Set();
  PRESET_IDS.forEach(id => { const e = new Element('div'); e.id = id; if (id === 'sBtnApi') e.className = 's-link connection'; body.append(e); });
  const document = {
    body, readyState: 'complete',
    createElement(tag) { created.add(tag.toUpperCase()); return new Element(tag); },
    getElementById: id => body.querySelector('#' + id),
    querySelector: s => body.querySelector(s), querySelectorAll: s => body.querySelectorAll(s),
    addEventListener() { }
  };
  const storage = sharedStorage || new Map();
  const context = {
    document, console, setTimeout, clearTimeout, encodeURIComponent,
    Blob: class { constructor(p) { this.parts = p; } },
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() { } },
    navigator: { clipboard: { writeText: async () => { } } },
    localStorage: { getItem: k => (storage.has(k) ? storage.get(k) : null), setItem: (k, v) => storage.set(k, String(v)) },
    sessionStorage: { getItem: () => null, setItem() { }, removeItem() { } },
    APP_DATA: JSON.parse(JSON.stringify(FIXTURE)),
    stageChat: async () => { throw Error('测试未配置 AI 桩'); },
    fetch: async () => { throw Error('模拟本机服务不可用 / file:// CORS 失败'); },
    stageApi() { context.__stageApiCalls = (context.__stageApiCalls || 0) + 1; },
    stageDebug: () => ({ cfg: { mode: 'direct', model: 'text-orchestrator' }, endpoint: 'http://mock/v1/responses', step: 1 }),
    stageSaveApi() { }, apiDot() { },
    ...opts
  };
  context.window = context;
  vm.createContext(context);
  vm.runInContext(jsSource, context, { filename: 'app-ui.js' });
  return { app: context.appUI, context, document, body, storage, created };
}

/* ============================ 回归断言 ============================ */
(async () => {
  /* --- 静态：源码安全 / 结构 / 构建产物 --- */
  await check('源码只用 textContent、复用 stageChat、无 innerHTML、无多套 UI 互斥', () => {
    assert.doesNotMatch(jsSource, /\.innerHTML\b/, '不得使用 .innerHTML 属性（注释里的说明文字不算）');
    assert.match(jsSource, /textContent/);
    assert.match(jsSource, /window\.stageChat/);
    assert.doesNotMatch(jsSource, /document\.body\.class(?:List|Name)/);
    assert.doesNotMatch(jsSource, /\bnew\s+Image\b|<script\b/i);
    assert.match(cssSource, /grid-template-columns:[^;]*minmax\(0,1fr\)/);
  });

  await check('index.html 单一三栏、内联脚本可解析、引擎逐字复用、app-ui.js 逐字内联', () => {
    assert.equal((html.match(/<div class="layout">/g) || []).length, 1);
    assert.equal((html.match(/id="work"/g) || []).length, 1);
    assert.equal((html.match(/id="nav"/g) || []).length, 1);
    assert.equal((html.match(/id="context"/g) || []).length, 1);
    assert.doesNotMatch(html, /body\.workflow-on|body\.chat-page-on/);
    /* 引擎原样复用：抽出备份 5446–5779 段，逐字出现在新页面 */
    const lines = legacy.split('\n');
    const seg = lines.slice(5445, 5779).join('\n').trimEnd();
    assert.ok(seg.startsWith('var API_PRESETS=['));
    assert.ok(html.includes(seg), 'API 引擎段必须逐字内联');
    assert.match(seg, /window\.stageChat=async function/);
    assert.match(seg, /window\.stageTest=async function/);
    /* app-ui.js 逐字内联 */
    assert.equal(html.match(/<script id="appUiJs">\n([\s\S]*?)\n<\/script>/)[1].trimEnd(), jsSource.trimEnd());
    /* 全部内联脚本 node --check */
    let n = 0;
    for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (/type=["'](?:application\/json|text\/template)/i.test(m[1])) continue;
      cp.execFileSync(process.execPath, ['--check', '-'], { input: m[2], stdio: ['pipe', 'pipe', 'pipe'] });
      n++;
    }
    assert.ok(n >= 4);
    console.log('  已检查 ' + n + ' 个内联脚本');
    /* 并行集成的工作区落盘桥接脚本也不得引入 XSS / 明文密钥，且须给出启动命令 */
    const bridgeBlock = html.match(/<script id="workspaceBridgeJs">\n([\s\S]*?)\n<\/script>/);
    if (bridgeBlock) {
      assert.doesNotMatch(bridgeBlock[1], /\.innerHTML\b/);
      assert.doesNotMatch(bridgeBlock[1], /sk-[A-Za-z0-9]{8,}/);
      assert.match(bridgeBlock[1], /workspace_server\.py|启动本机服务/);
    }
  });

  /* --- 交互 1：Skill 聚合展示 + 勾选/取消 --- */
  const s = session();
  await check('Skill 按「选型」聚合：同一选型含多文件，不按文件散开', () => {
    assert.equal(s.app.skills().length, 8, '选型总数应等于逻辑选型数，而非文件数');
    const groups = s.app.skillGroups();
    const person = groups.find(g => g.group === '人物');
    assert.ok(person);
    assert.equal(person.items.length, 2);
    const d = s.app.skillDetail('casting-director');
    assert.equal(d.fileCount, 4, '主文+references+raw+补充导出归为一个选型');
    assert.equal(d.on, true);
    assert.match(d.summary, /人物/);
  });

  await check('Skill 勾选/取消与搜索', () => {
    assert.equal(s.app.isSkillOn('casting-director'), true);
    assert.equal(s.app.toggleSkill('casting-director'), false);
    assert.equal(s.app.isSkillOn('casting-director'), false);
    assert.equal(s.app.toggleSkill('casting-director'), true);
    assert.ok(s.app.searchSkills('建模脸').includes('top-model-face'));
    assert.equal(s.app.searchSkills('不存在的关键词xyz').length, 0);
  });

  await check('第一入口三栏 DOM 渲染：选型卡片、11 步导航、上下文齐全', () => {
    assert.equal(s.app.getView(), 'skills');
    assert.equal(s.body.querySelectorAll('.step-item').length, 11);
    assert.equal(s.body.querySelectorAll('.skill-row').length, 8);
    assert.ok(s.document.getElementById('work').textContent.length > 0);
    assert.ok(s.document.getElementById('context').textContent.length > 0);
    assert.match(s.document.getElementById('nav').textContent, /① 选择 Skill/);
  });

  /* --- 交互 3：临时加 Skill --- */
  await check('临时加 Skill：chips 增删、加入当前步并重做、只影响本步请求', () => {
    assert.ok(s.app.activeSkillIds('w03').includes('casting-director'));
    assert.ok(!s.app.activeSkillIds('w03').includes('top-model-face'));
    s.app.addTempSkill('w03', 'top-model-face');
    const acts = s.app.activeSkills('w03');
    assert.ok(acts.find(a => a.id === 'top-model-face' && a.temp));
    assert.match(s.app.buildRequest('w03').instructions, /建模脸主文/);
    assert.ok(!s.app.activeSkillIds('w01').includes('top-model-face'), '临时加入不应污染其他步骤');
    s.app.removeTempSkill('w03', 'top-model-face');
    assert.ok(!s.app.activeSkillIds('w03').includes('top-model-face'));
    assert.doesNotMatch(s.app.buildRequest('w03').instructions, /建模脸主文/);
  });

  await check('加入当前步骤时已有产物被标记过期但旧内容保留', () => {
    const q = session();
    q.app.confirmStep('w01', '故事合同内容');
    q.app.addTempSkill('w01', 'top-model-face');
    assert.equal(q.app.isStale('w01'), true);
    assert.equal(q.app.getStep('w01').data, '故事合同内容');
  });

  /* --- 请求组装：只发相关 Skill 原文 --- */
  await check('组装请求只发当前步骤相关 Skill 原文，不把全部资料库塞进上下文', () => {
    const req = s.app.buildRequest('w03');
    assert.equal(JSON.stringify(req.skillIds), JSON.stringify(['casting-director']));
    assert.ok(req.skillIds.length < s.app.skills().length);
    assert.match(req.instructions, /选角主文/);
    assert.match(req.instructions, /参考一：脸型分档/);
    assert.doesNotMatch(req.instructions, /建模脸主文/);
    assert.doesNotMatch(req.instructions, /转场主文/);
    assert.equal(req.messages.length, 2);
    assert.equal(req.messages[0].role, 'system');
    assert.equal(req.messages[1].role, 'user');
  });

  await check('请求任务约束齐全，hasFullText=false 的 Skill 发摘录并明示', () => {
    const req = s.app.buildRequest('w02');   /* w02 绑定 cinedance（hasFullText=false） */
    for (const rule of [/不编造模型规格/, /对白与台词逐字/, /不假设看过/, /不默认强美型/, /自动套用提示词库/, /只发送相关 Skill/]) {
      assert.match(req.instructions, rule);
    }
    assert.match(req.instructions, /未提供完整原文/);
    assert.match(req.instructions, /镜头主文·摘录/);
  });

  await check('请求与导出均不携带密钥/凭据', () => {
    const raw = JSON.stringify(s.app.buildRequest('w11'));
    const proj = JSON.stringify(s.app.exportProject());
    for (const text of [raw, proj]) {
      assert.doesNotMatch(text, /sk-[A-Za-z0-9]{8,}/);
      assert.doesNotMatch(text, /Authorization|apiKey|"token"/i);
    }
  });

  /* --- 交互 4：11 步推进 / 上游修改使下游过期 / 保留旧内容 --- */
  await check('11 步工作流逐步推进，越级确认被拒', () => {
    const q = session();
    assert.equal(q.app.workflow().length, 11);
    assert.equal(JSON.stringify(q.app.workflow().map(w => w.id)), JSON.stringify(Array.from({ length: 11 }, (_, i) => 'w' + String(i + 1).padStart(2, '0'))));
    assert.throws(() => q.app.confirmStep('w03', 'x'), /确认上游/);
    q.app.confirmStep('w01', '合同');
    assert.equal(q.app.getStepStatus('w01').confirmed, true);
    q.app.confirmStep('w02', '视觉');
    assert.equal(q.app.getStepStatus('w02').confirmed, true);
    q.app.navigate('w05');
    assert.equal(q.app.currentStep(), 'w05');
    assert.equal(q.app.getView(), 'step');
  });

  await check('上游修改 -> 全部下游过期，旧内容保留', () => {
    const q = session();
    ['w01', 'w02', 'w03', 'w04', 'w05'].forEach((id, i) => q.app.confirmStep(id, '内容-' + id));
    const old = q.app.getStep('w03').data;
    q.app.editStep('w02', '新的视觉圣经');
    for (const id of ['w03', 'w04', 'w05']) {
      assert.equal(q.app.isStale(id), true, id + ' 应过期');
      assert.equal(q.app.getStepStatus(id).confirmed, false);
    }
    assert.equal(q.app.getStep('w03').data, old, '旧内容必须保留');
    assert.equal(q.app.getStep('w02').data, '新的视觉圣经');
    assert.equal(q.app.isStale('w01'), false, '上游不受影响');
  });

  /* --- 交互 2：AI 引导 / 选项 / 自由输入转专业词 --- */
  await check('选项点选与「用自己的话」切换', () => {
    s.app.pickOption('face', 'square');
    assert.equal(s.app.getOption('face').mode, 'option');
    assert.equal(s.app.getOption('face').value, 'square');
    s.app.setFreeText('face', '脸有点圆圆的');
    assert.equal(s.app.getOption('face').mode, 'free');
    assert.equal(s.app.getOption('face').freeText, '脸有点圆圆的');
  });

  await check('AI 引导①：导入剧情 -> 分析人物（走 stageChat，输入含维度结构）', async () => {
    const q = session();
    let got = null;
    q.context.stageChat = async (messages, opts) => { got = { messages, opts }; return '{"characters":[{"name":"林禾"}],"suggested":{"face":"oval"}}'; };
    const a = await q.app.analyzeScript('林禾在旧书店合上一本书。');
    assert.ok(got);
    assert.equal(got.opts.json, true);
    assert.equal(got.messages[0].role, 'system');
    assert.match(got.messages[0].content, /脸型/);
    assert.match(got.messages[0].content, /选角主文/);
    assert.equal(a.characters[0].name, '林禾');
    assert.equal(q.app.getProject().project.script, '林禾在旧书店合上一本书。');
  });

  await check('AI 引导②：自由输入触发 API 转写为专业描述词', async () => {
    const q = session();
    let calls = 0;
    q.context.stageChat = async (messages, opts) => {
      calls++;
      assert.equal(messages[0].role, 'system');
      assert.match(messages[0].content, /选角主文/);
      assert.equal(opts.json, false);
      return '椭圆形面部轮廓，下颌线柔和';
    };
    const out = await q.app.transcribe('face', '脸圆圆的');
    assert.equal(calls, 1);
    assert.equal(out, '椭圆形面部轮廓，下颌线柔和');
    assert.equal(q.app.getOption('face').mode, 'free');
    assert.equal(q.app.getOption('face').professional, out);
  });

  /* --- 交互 6：界面里与 API 自由交流 --- */
  await check('自由对话走 stageChat，旧消息保留', async () => {
    const q = session();
    q.context.stageChat = async () => '这是文字回复，不执行媒体操作。';
    await q.app.sendChat('请规划一个角色');
    const chat = q.app.getState().chat;
    assert.equal(chat.length, 2);
    assert.equal(chat[0].role, 'user');
    assert.equal(chat[1].content, '这是文字回复，不执行媒体操作。');
    await q.app.sendChat('补充：保持服装连续');
    assert.equal(q.app.getState().chat.length, 4);
  });

  await check('对话消息不渲染 HTML：模型返回的标签只作为纯文本', async () => {
    const q = session();
    q.app.setView('step');              /* 进入工作区后对话组件才可见 */
    q.context.stageChat = async () => '<img src=x onerror=alert(1)> <script>bad()</script> 已按纯文本处理';
    await q.app.sendChat('发一段带标签的文本');
    assert.ok(!q.created.has('IMG') && !q.created.has('SCRIPT'), '不得创建任何 HTML 元素节点');
    const work = q.document.getElementById('work');
    assert.match(work.textContent, /<img src=x onerror=alert\(1\)>/);
    const aiMsg = work.querySelectorAll('.msg.ai')[0];
    assert.ok(aiMsg);
    const contentSpan = aiMsg.lastChild;       /* content span */
    assert.equal(contentSpan.children.length, 0, 'HTML 应作为纯文本，不能解析成子节点');
    assert.match(contentSpan.textContent, /<script>bad\(\)<\/script>/);
  });

  await check('连接 AI 顶栏按钮直接调用旧 stageApi()', () => {
    const q = session();
    q.document.getElementById('sBtnApi').click();
    assert.equal(q.context.__stageApiCalls, 1);
  });

  /* --- 交互 5：目标模型必选 / 库检索 / 用户裁决 / 离线降级 --- */
  await check('目标模型必选校验，未知模型拒绝', async () => {
    const q = session();
    assert.equal(q.app.getTargetModel(), '');
    await assert.rejects(() => q.app.compileFinalPrompt(), /选择目标模型/);
    assert.throws(() => q.app.setTargetModel('不存在的模型'), /未知目标模型/);
    q.app.setTargetModel('seedance-2.5');
    assert.equal(q.app.getTargetModel(), 'seedance-2.5');
  });

  await check('服务不可用时离线降级：仅元数据、无原词、带风险标记、默认不采纳', async () => {
    const q = session();          /* 默认 fetch 抛错，模拟服务不可用 / CORS 失败 */
    q.app.setTargetModel('seedance-2.5');
    const lib = await q.app.searchLibrary('推');
    assert.equal(lib.mode, 'offline');
    assert.match(lib.note, /离线索引/);
    assert.match(lib.note, /无原词/);
    assert.ok(lib.candidates.length >= 1);
    for (const c of lib.candidates) {
      assert.equal(c.adopted, false, '默认全不采纳');
      assert.equal(c.hasFullText, false, '不得伪造原词');
      assert.equal(c.fullPrompt, '');
      assert.equal(c.offline, true);
      assert.equal(c.copyright, '版权未知');
      assert.equal(c.verified, '未独立复现');
      assert.match(c.risk, /版权未知/);
      assert.match(c.risk, /未独立复现/);
      assert.match(c.risk, /无原词/);
      assert.ok(c.source_url, '必须显示来源 URL');
      assert.match(c.aiNote, /尚未请求 AI 建议|仅供参考/);
    }
    assert.equal(q.app.adoptedCandidates().length, 0);
  });

  await check('库候选采纳权在用户，可增可减，AI 建议明确仅供参考', async () => {
    const q = session();
    q.app.setTargetModel('seedance-2.5');
    await q.app.searchLibrary('');
    const id = q.app.library().candidates[0].id;
    assert.equal(q.app.adoptCandidate(id, true), true);
    assert.equal(q.app.adoptedCandidates().length, 1);
    q.context.stageChat = async () => '{"advice":"建议只参考运镜结构","perItem":[{"title":"缓推镜头","note":"可借鉴节奏"}]}';
    const advice = await q.app.requestAiAdvice();
    assert.match(advice, /建议只参考运镜结构/);
    assert.match(q.app.library().candidates[0].aiNote, /仅供参考/);
    assert.equal(q.app.adoptCandidate(id, false), false);
    assert.equal(q.app.adoptedCandidates().length, 0);
  });

  await check('本机服务可用时走在线候选，仍默认不采纳；show?id= 才取原词', async () => {
    const q = session();
    q.context.fetch = async (url) => {
      if (url.endsWith('/api/storage/config')) return { ok: true, json: async () => ({ token: 'startup-random-token' }) };
      if (url.includes('/api/library/search?')) return { ok: true, json: async () => [{ id: 'X1', title: '在线候选', category: '运镜', description: '来自服务', source_url: 'https://example.invalid/x1' }] };
      if (url.includes('/api/library/show?')) return { ok: true, json: async () => ({ prompt: '服务返回的完整原词' }) };
      throw Error('未预期请求 ' + url);
    };
    q.app.setTargetModel('seedance-2.5');
    const lib = await q.app.searchLibrary('运镜');
    assert.equal(lib.mode, 'online');
    assert.equal(lib.candidates.length, 1);
    assert.equal(lib.candidates[0].adopted, false);
    assert.equal(lib.candidates[0].hasFullText, false, '未 show 前不展示原词');
    const full = await q.app.showCandidate('X1');
    assert.equal(full, '服务返回的完整原词');
    assert.equal(q.app.library().candidates[0].hasFullText, true);
  });

  await check('离线索引明确拒绝「查看原词」，不伪造命中', async () => {
    const q = session();
    q.app.setTargetModel('seedance-2.5');
    await q.app.searchLibrary('');
    const id = q.app.library().candidates[0].id;
    await assert.rejects(() => q.app.showCandidate(id), /离线索引无原词|workspace_server/);
  });

  await check('最终提示词编译：目标模型已选才调 API，未采纳候选不进入、禁止套用原词', async () => {
    const q = session();
    let captured = null;
    q.context.stageChat = async (messages) => { captured = messages; return '最终视频提示词：林禾合上书。'; };
    q.app.setTargetModel('seedance-2.5');
    await q.app.compileFinalPrompt();
    assert.ok(captured);
    assert.match(captured[0].content, /用户未采纳任何库候选/);
    assert.match(captured[0].content, /不得把提示词库原词直接复制/);
    assert.equal(q.app.getState().finalPrompt, '最终视频提示词：林禾合上书。');
    /* 采纳一条后再编译：只作为参考，仍禁止复制 */
    await q.app.searchLibrary('');
    q.app.adoptCandidate(q.app.library().candidates[0].id, true);
    await q.app.compileFinalPrompt();
    assert.match(captured[0].content, /写作参考/);
    assert.match(captured[0].content, /缓推镜头|C001/);
  });

  /* --- 导出 / 导入 / 错误 / 并发 --- */
  await check('导出不含任何密钥；导入拒绝凭据与可疑 HTML；往返保留状态', () => {
    const q = session();
    q.app.confirmStep('w01', '合同');
    q.app.setTargetModel('minimax-h3');
    q.app.pickOption('face', 'oval');
    const json = JSON.stringify(q.app.exportProject());
    assert.doesNotMatch(json, /sk-[A-Za-z0-9]{8,}|Authorization|apiKey/i);
    const r = session();
    assert.doesNotThrow(() => r.app.importProject(json));
    assert.equal(r.app.getStepStatus('w01').confirmed, true);
    assert.equal(r.app.getTargetModel(), 'minimax-h3');
    assert.equal(r.app.getOption('face').value, 'oval');
    assert.throws(() => r.app.importProject(JSON.stringify({ apiKey: 'secret', version: 1 })), /凭据/);
    assert.throws(() => r.app.importProject(JSON.stringify({ project: { name: '<img src=x onerror=bad()>' } })), /HTML/);
    assert.throws(() => r.app.importProject('{'));
  });

  await check('导出 TXT 明确「浏览器下载 vs 工作区落盘」，不假装已写盘', () => {
    const q = session();
    const t = q.app.exportTxt();
    assert.match(t, /浏览器下载/);
    assert.match(t, /未写入工作区磁盘|不会自动写入工作区磁盘/);
    assert.match(q.app.exportPromptTxt(), /由浏览器下载/);
    assert.match(t, /不含任何密钥/);
  });

  await check('项目状态写入 localStorage 并可恢复', () => {
    const q = session();
    q.app.confirmStep('w01', '持久化内容');
    assert.ok(q.storage.size >= 1, 'save() 应写入 localStorage');
    const r = session({ __storage: q.storage });
    r.app.load();
    assert.equal(r.app.getStep('w01').data, '持久化内容');
  });

  await check('并发防重复：生成中锁定重复提交，只调用一次 stageChat', async () => {
    const q = session();
    let resolve; let calls = 0;
    q.context.stageChat = () => { calls++; return new Promise(r => { resolve = r; }); };
    const p1 = q.app.sendChat('第一条');
    const p2 = q.app.sendChat('第二条');
    assert.equal(calls, 1, '重复提交不得产生第二次请求');
    assert.equal(q.app.getRuntime().busy, true);
    assert.equal(q.app.getState().chat.length, 1, '不得追加孤立用户消息');
    resolve('AI 回复');
    await p1;
    assert.equal(await p2, null);
    assert.equal(q.app.getRuntime().busy, false);
    assert.equal(q.app.getState().chat.length, 2);
  });

  await check('错误分类可见、遮蔽疑似密钥、异常上抛不吞', async () => {
    const q = session();
    q.context.stageChat = async () => { throw Error('网络请求失败 sk-' + 'x'.repeat(24) + ' <img src=x onerror=bad()>'); };
    let threw = false;
    try { await q.app.sendChat('触发错误'); } catch (e) { threw = true; }
    assert.ok(threw, 'callAI 必须 rethrow，不吞异常');
    const err = q.app.getRuntime().error;
    assert.match(err, /\[网络\/CORS\]|\[未知\]/);
    assert.doesNotMatch(err, /sk-x{10,}/, '疑似密钥必须遮蔽');
    assert.equal(q.app.getRuntime().busy, false);
    assert.equal(q.app.getState().chat.length, 1, '失败不追加假的 AI 回复');
  });

  await check('解析非 JSON 模型返回不崩溃，明确标记 parseError', () => {
    const q = session();
    assert.equal(JSON.stringify(q.app.parseJsonLoose('{"a":1}')), JSON.stringify({ a: 1 }));
    assert.equal(JSON.stringify(q.app.parseJsonLoose('```json\n{"b":2}\n```')), JSON.stringify({ b: 2 }));
    assert.equal(JSON.stringify(q.app.parseJsonLoose('前缀 {"c":3} 后缀')), JSON.stringify({ c: 3 }));
    const bad = q.app.parseJsonLoose('这不是 JSON');
    assert.equal(bad.parseError, true);
    assert.match(bad.raw, /这不是 JSON/);
  });

  console.log('\n离线回归完成：' + passed + ' 项通过；全程仅本地桩，未调用真实模型 API、未生图/视频、未启动服务、未安装依赖。');
})().catch(error => { console.error(error); process.exitCode = 1; });
