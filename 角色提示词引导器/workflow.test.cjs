/* 零依赖离线 DOM 回归；网络一律禁用，stageChat 仅使用本地桩。 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const crypto = require('node:crypto');
const dir = __dirname;
const htmlPath = path.join(dir, 'index.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const bundle = html.match(/<script id="workflowSources" type="application\/json">([\s\S]*?)<\/script>/)[1];
const source = fs.readFileSync(path.join(dir, 'workflow.js'), 'utf8');
const stages = ['story', 'visual', 'shots', 'connections', 'delivery'];
let passed = 0;
function check(name, action) { action(); passed++; console.log('通过：' + name); }
class Element {
  constructor(tag) { this.tagName = tag.toUpperCase(); this.children = []; this.parentNode = null; this.listeners = {}; this.attrs = {}; this.style = {}; this.value = ''; this._text = ''; this.className = ''; this.disabled = false; }
  set textContent(value) { this._text = String(value); this.children = []; }
  get textContent() { return this._text + this.children.map(c => c.textContent).join(''); }
  set innerHTML(_) { throw Error('测试禁止 innerHTML：必须用安全 DOM'); }
  get classList() { const e = this; return { add(...names) { e.className = [...new Set(e.className.split(' ').concat(names))].filter(Boolean).join(' '); }, remove(...names) { e.className = e.className.split(' ').filter(n => !names.includes(n)).join(' '); }, contains(n) { return e.className.split(' ').includes(n); } }; }
  append(...children) { children.forEach(c => { c.parentNode = this; this.children.push(c); }); }
  replaceChildren(...children) { this.children.forEach(c => c.parentNode = null); this.children = []; this._text = ''; this.append(...children); }
  remove() { if (this.parentNode) this.parentNode.children = this.parentNode.children.filter(c => c !== this); this.parentNode = null; }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(type, cb) { (this.listeners[type] ||= []).push(cb); }
  select() {}
  click() { if (this.disabled) return; for (const cb of this.listeners.click || []) cb({ target: this, stopPropagation() {} }); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    const found = []; const matches = n => selector[0] === '#' ? n.id === selector.slice(1) : selector[0] === '.' ? n.className.split(' ').includes(selector.slice(1)) : n.tagName === selector.toUpperCase();
    const visit = n => { n.children.forEach(c => { if (matches(c)) found.push(c); visit(c); }); }; visit(this); return found;
  }
}
function session(storageSeed, overrides = {}) {
  const body = new Element('body'), wfRoot = new Element('div'); wfRoot.id = 'workflowRoot';
  const data = new Element('script'); data.id = 'workflowSources'; data.textContent = bundle;
  const popup = new Element('div'); popup.id = 'sApi'; body.append(data, wfRoot, popup);
  const document = { body, title: '', createElement: tag => new Element(tag), getElementById: id => body.querySelector('#' + id), querySelector: s => body.querySelector(s), execCommand: () => true };
  const storage = new Map(storageSeed || []); const dialogs = []; let allow = true;
  const context = { document, localStorage: { getItem: k => storage.get(k) || null, setItem: (k, v) => storage.set(k, v) },
    navigator: { clipboard: { writeText: async value => { context.copied = value; } } }, Blob, URL, console, setTimeout, clearTimeout, setInterval, clearInterval,
    fetch() { throw Error('严禁真实网络调用'); }, confirm: text => { dialogs.push(text); return allow; }, addEventListener() {},
    stageApi() { popup.classList.add('on'); }, stageDebug: () => ({ cfg: { mode: 'direct', model: 'text-orchestrator' } }),
    stageChat: async () => { throw Error('测试未配置 AI 桩'); }, AbortController, ...overrides };
  context.window = context; vm.createContext(context); vm.runInContext(source, context, { filename: 'workflow.js' });
  return { app: context.workflowApp, context, storage, root: wfRoot, document, dialogs, setConfirm: v => allow = v };
}
function walk(s, count = 5) {
  s.app.loadDemoProject();
  for (const id of stages.slice(0, count)) { s.app.navigate(id); s.app.loadDemoStage(); s.app.confirmStage(); }
}
(async () => {
  check('构建幂等且旧引擎逐字保留', () => {
    cp.execFileSync('python', [path.join(dir, 'build_workflow.py')]);
    assert.ok(fs.readFileSync(htmlPath, 'utf8') === html, '重复构建不应更改页面');
    assert.equal(html.match(/<script id="workflowJs">\n([\s\S]*?)\n<\/script>\n<!-- WORKFLOW_END -->/)[1], source, '页面必须内嵌当前工作流源码');
    const old = fs.readFileSync(path.join(dir, 'index.before-workflow.html'), 'utf8');
    const strip = text => text.replace(/\r\n/g, '\n')
      .replace(/\n?<!-- WORKFLOW_START -->[\s\S]*?<!-- WORKFLOW_END -->\n?/g, '\n')
      .replace(/\n?<!-- CHAT_WORKFLOW_START -->[\s\S]*?<!-- CHAT_WORKFLOW_END -->\n?/g, '\n')
      .replace(/\n?<!-- EAC_PANEL_START -->[\s\S]*?<!-- EAC_PANEL_END -->\n?/g, '\n').trim();
    assert.ok(strip(html) === strip(old), '除统一换行和新增工作流块外，旧页面应保持不变');
    assert.equal((html.match(/<!-- WORKFLOW_START -->/g) || []).length, 1);
  });
  check('全部内联可执行脚本通过 Node 语法检查', () => {
    let count = 0;
    for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (/type=["'](?:application\/json|text\/template)/i.test(match[1])) continue;
      cp.execFileSync(process.execPath, ['--check', '-'], { input: match[2], stdio: ['pipe', 'pipe', 'pipe'] }); count++;
    }
    assert.ok(count >= 5); console.log('  已检查 ' + count + ' 个脚本');
  });
  check('7份Skill、19份参考逐字对应只读源文件', () => {
    const docs = JSON.parse(bundle).documents; assert.equal(Object.keys(docs).length, 26);
    for (const [id, doc] of Object.entries(docs)) {
      assert.equal(id.slice(1), path.basename(doc.path).slice(0, 2));
      assert.equal(doc.text, fs.readFileSync(path.join(dir, '..', 'Flova-Skill-知识库', doc.path), 'utf8').replace(/\r\n/g, '\n'));
      assert.equal(doc.sha256, crypto.createHash('sha256').update(doc.text, 'utf8').digest('hex'));
    }
  });
  check('构建对重复编号和空正文拒绝，失败不写页面', () => {
    const script = [
      'import runpy, sys',
      'from unittest.mock import patch',
      'm = runpy.run_path(sys.argv[1])',
      'P = m["Path"]',
      'skills = sorted((m["SKILL_ROOT"] / "skills").glob("*.md"))',
      'refs = sorted((m["REFERENCE_ROOT"] / "正文").glob("*.md"))',
      'def expect_failure():',
      '    try: m["build"]()',
      '    except SystemExit: return',
      '    raise AssertionError("构建应拒绝异常资料")',
      'with patch.object(P, "glob", side_effect=[[skills[0]] * 7, refs]), patch.object(P, "write_text", side_effect=AssertionError("失败不得写页面")):',
      '    expect_failure()',
      'read = P.read_text',
      'def empty_skill(p, *a, **k):',
      '    return "" if p == skills[0] else read(p, *a, **k)',
      'with patch.object(P, "read_text", empty_skill), patch.object(P, "write_text", side_effect=AssertionError("失败不得写页面")):',
      '    expect_failure()'
    ].join('\n');
    cp.execFileSync('python', ['-B', '-c', script, path.join(dir, 'build_workflow.py')]);
    assert.equal(fs.readFileSync(htmlPath, 'utf8'), html);
  });
  const s = session();
  check('初始三栏DOM渲染且空项目不能越级生成', () => {
    assert.ok(s.root.querySelector('.wf-nav')); assert.ok(s.root.querySelector('.wf-main')); assert.ok(s.root.querySelector('.wf-overview'));
    assert.throws(() => s.app.requestPackage('visual'), /确认/); assert.throws(() => s.app.confirmStage(), /有效数据/);
  });
  check('离线演示逐阶段保存确认，可完整走到交付', () => {
    walk(s); const p = s.app.getProject(); assert.ok(stages.every(id => p.stages[id].confirmed)); assert.ok(p.stages.delivery.data.prompts.length >= 3);
    assert.match(s.root.textContent, /离线演示/); assert.match(s.app.exportTxt(), /仅提示词文本/);
  });
  check('提示词逐条复制全文而非摘要', () => {
    const cards = s.root.querySelectorAll('.wf-result-card'); const b = cards[0].querySelector('button'); b.click();
    assert.equal(s.context.copied, s.app.getProject().stages.delivery.data.prompts[0].prompt);
  });
  check('项目导出/导入保留确认状态且不携带连接配置', () => {
    const p = s.app.exportProject(); const raw = JSON.stringify(p); assert.doesNotMatch(raw, /Authorization|apiKey|apiConfig|sk-/);
    const t = session(); t.app.importAny(raw); assert.equal(t.app.getProject().stages.delivery.confirmed, true);
    const mutated = JSON.parse(raw); mutated.apiKey = 'secret'; assert.throws(() => t.app.importAny(JSON.stringify(mutated)), /凭据/);
  });
  check('JSON错误、缺字段、未知字段和模型HTML均拒绝', () => {
    const before = JSON.stringify(s.app.getProject().stages.delivery.data);
    for (const bad of ['{', '<div>错误</div>', JSON.stringify({ prompts: [] })]) { s.app.editStage(bad); assert.throws(() => s.app.saveDraft()); }
    const data = s.app.getProject().stages.delivery.data;
    const unknown = JSON.parse(JSON.stringify(data)); unknown.extra = true; assert.throws(() => s.app.validate('delivery', unknown), /未允许字段/);
    data.prompts[0].prompt = '<img src=x onerror=alert(1)>'; assert.throws(() => s.app.validate('delivery', data), /HTML/);
    assert.equal(JSON.stringify(s.app.getProject().stages.delivery.data), before);
    s.app.editStage(before); s.app.saveDraft(); s.app.confirmStage();
  });
  check('编辑上游立刻取消确认、下游过期且旧内容保留', () => {
    s.app.navigate('story'); const p = s.app.getProject(); p.stages.story.data.characters[0].id = 'C02';
    s.app.editStage(JSON.stringify(p.stages.story.data));
    assert.equal(s.app.getProject().stages.story.confirmed, false); assert.equal(s.app.getProject().stages.visual.stale, true);
    assert.throws(() => s.app.navigate('visual'), /保存/); s.app.saveDraft(); s.app.confirmStage(); s.app.navigate('visual');
    assert.throws(() => s.app.confirmStage(), /有效数据/); assert.throws(() => s.app.saveDraft(), /过期/);
    assert.ok(s.app.getProject().stages.visual.data);
  });
  check('新上游编号变化后，过期快照刷新和项目导入仍可恢复', () => {
    const t = session([...s.storage]); assert.equal(t.app.getProject().stages.visual.stale, true); assert.equal(t.app.getProject().stages.visual.data.characters[0].id, 'C01');
    const u = session(); u.app.importAny(JSON.stringify(s.app.exportProject())); assert.equal(u.app.getProject().stages.visual.stale, true);
  });
  const t = session(); walk(t, 1); t.app.navigate('visual');
  check('按阶段选择资料而非拼接全部Skill', () => {
    const req = t.app.requestPackage(); assert.ok(req.sources.length < 26); assert.ok(req.sources.some(x => x.id === 's01')); assert.ok(!req.sources.some(x => x.id === 's05'));
    assert.equal(req.messages.length, 2); assert.doesNotMatch(JSON.stringify(req), /Authorization|apiKey|sk-/);
  });
  check('导入匹配请求结果需确认覆盖，取消后不改变数据', () => {
    const req = t.app.requestPackage(); t.app.loadDemoStage(); const good = t.app.getProject().stages.visual.data;
    const envelope = { format: 'prompt-workflow-result/v1', stage: 'visual', basis: req.basis, data: good };
    t.setConfirm(false); const old = JSON.stringify(t.app.getProject()); t.app.importAny(JSON.stringify(envelope)); assert.equal(JSON.stringify(t.app.getProject()), old);
    t.setConfirm(true); t.app.importAny(JSON.stringify(envelope)); assert.equal(t.app.getProject().stages.visual.source, '离线导入');
    envelope.basis = 'old'; assert.throws(() => t.app.importAny(JSON.stringify(envelope)), /不匹配/);
  });
  check('修改项目输入未保存时冻结生成确认，保存后全链过期', () => {
    t.app.draftInput('brief', '新的故事内容'); assert.throws(() => t.app.requestPackage(), /保存/); assert.throws(() => t.app.confirmStage(), /保存/);
    t.app.saveInputs(); assert.equal(t.app.getProject().stages.story.stale, true); assert.equal(t.app.getProject().stages.visual.stale, true);
  });
  check('衔接问题与错误引用阻止通过', () => {
    const a = session(); walk(a, 3); a.app.navigate('connections'); a.app.loadDemoStage(); const data = a.app.getProject().stages.connections.data;
    data.connections[0].from = 'bad'; assert.throws(() => a.app.validate('connections', data), /不一致/);
    a.app.loadDemoStage(); const issue = a.app.getProject().stages.connections.data; issue.issues = ['道具归属未解决']; a.app.editStage(JSON.stringify(issue)); a.app.saveDraft(); assert.throws(() => a.app.confirmStage(), /未解决/);
  });
  const a = session(); walk(a, 1); const beforeAI = JSON.stringify(a.app.getProject().stages.story.data);
  let resolve; let calls = 0; a.context.stageChat = () => { calls++; return new Promise(r => { resolve = r; }); };
  const running = a.app.generate();
  check('生成期间锁定输入、导航、连接按钮和重复请求', () => {
    assert.equal(a.app.getRuntime().busy, true); assert.throws(() => a.app.navigate('visual'), /正在生成/);
    const brief = a.app.getProject().inputs.brief; a.app.draftInput('brief', '不能生效'); assert.equal(a.app.getProject().inputs.brief, brief);
    assert.ok(a.root.querySelector('.connection').disabled); a.app.generate(); assert.equal(calls, 1); assert.match(a.document.getElementById('wfTime').textContent, /故事合同.*耗时/);
  });
  resolve('<div>模型返回HTML</div>'); await running;
  check('失败不覆盖已有数据，不叠加重试、不自动切换模型', () => {
    assert.equal(JSON.stringify(a.app.getProject().stages.story.data), beforeAI); assert.equal(calls, 1); assert.equal(a.app.getRuntime().busy, false);
    assert.match(a.document.getElementById('wfMessage').textContent, /未切换任何模型/);
  });
  a.context.stageChat = async () => { throw Error('<img src=x onerror=bad()> sk-' + 'x'.repeat(20)); };
  await a.app.generate();
  check('API错误用textContent展示并遮蔽疑似凭据', () => {
    const message = a.document.getElementById('wfMessage'); assert.match(message.textContent, /<img/); assert.equal(message.children.length, 0); assert.doesNotMatch(message.textContent, /sk-/);
  });
  a.context.stageChat = async messages => { calls++; assert.equal(messages[0].role, 'system'); return beforeAI; };
  await a.app.generate();
  check('AI文本JSON成功进入待确认状态，记录当前阶段耗时', () => {
    assert.equal(a.app.getProject().stages.story.source, 'AI 文本编排'); assert.equal(a.app.getProject().stages.story.confirmed, false); assert.ok(a.app.getProject().stages.story.elapsed >= 0);
  });
  check('媒体目标仅改变交付写作，不允许被当作文本API模型调用', () => {
    a.context.stageDebug = () => ({ cfg: { mode: 'direct', model: 'Seedance2.5' } });
  });
  const count = calls; await a.app.generate(); assert.equal(calls, count); assert.match(a.app.getRuntime().error, /媒体目标模型/);
  check('MiniMax方法加载不冒充检索，固定未检索证据和交付声明', () => {
    const q = session(); walk(q); q.app.draftInput('videoTarget', 'minimaxH3FAST'); q.app.saveInputs();
    for (const id of stages.slice(0, 4)) { q.app.navigate(id); q.app.loadDemoStage(); q.app.confirmStage(); }
    q.app.navigate('delivery'); const req = q.app.requestPackage(); assert.ok(req.sources.some(x => x.id === 's05')); assert.ok(req.sources.some(x => x.id === 'r12')); assert.ok(!req.sources.some(x => x.id === 's03'));
    assert.equal(req.caseRetrieval.status, 'not_performed'); assert.equal(req.caseRetrieval.records.length, 0);
    assert.match(req.messages[0].content, /回归样例不是本次查得记录/); assert.match(q.root.textContent, /案例检索未执行/);
    q.app.loadDemoStage(); q.app.confirmStage(); const data = q.app.getProject().stages.delivery.data;
    assert.ok(data.prompts.some(x => x.target === 'minimaxH3FAST'));
    assert.ok(data.warnings.some(x => x.startsWith('MiniMax 案例检索未执行：')));
    data.warnings = []; assert.throws(() => q.app.validate('delivery', data), /检索未执行/);
    data.warnings = q.app.getProject().stages.delivery.data.warnings.concat('已检索 C081 并已选定案例');
    assert.throws(() => q.app.validate('delivery', data), /不能声明/);
    data.warnings = q.app.getProject().stages.delivery.data.warnings;
    for (const field of ['title', 'prompt']) {
      const clean = JSON.parse(JSON.stringify(data)); clean.prompts[0][field] = '案例 C081 的已检索原词';
      assert.throws(() => q.app.validate('delivery', clean), /不能声明/);
    }
  });
  check('Seedance分镜先载分段逻辑，交付补齐转场写作路由', () => {
    const q = session(); walk(q, 2); q.app.navigate('shots');
    const shots = q.app.requestPackage(); assert.ok(shots.sources.some(x => x.id === 's03')); assert.ok(shots.sources.some(x => x.id === 'r08'));
    assert.ok(!shots.sources.some(x => x.id === 's07'));
    q.app.loadDemoStage(); q.app.confirmStage(); q.app.navigate('connections'); q.app.loadDemoStage(); q.app.confirmStage(); q.app.navigate('delivery');
    const req = q.app.requestPackage(); assert.ok(req.sources.some(x => x.id === 'r15')); assert.ok(req.sources.some(x => x.id === 'r02')); assert.ok(req.sources.some(x => x.id === 'r05'));
    for (const rule of [/每阶段一个主要状态变化/, /第二段起写出上段具体结束状态/, /不得反推新的绝对秒数/, /只给片段就只说该片段/, /不从界面语言自动增加普通话/, /所有路径、URL、图片、视频和音频在本页均未读取/, /不编造【未采用素材】编号/]) assert.match(req.messages[0].content, rule);
  });
  check('强美型与PREVIS必须由独立标记启用，交付携带对应写作参考', () => {
    const q = session(); walk(q, 1); q.app.navigate('visual');
    let req = q.app.requestPackage(); assert.ok(!req.sources.some(x => x.id === 's02')); assert.ok(!req.sources.some(x => x.id === 'r07'));
    q.app.draftInput('style', '不要默认启用【启用顶级建模脸】'); q.app.saveInputs(); q.app.navigate('story'); q.app.loadDemoStage(); q.app.confirmStage(); q.app.navigate('visual');
    assert.ok(!q.app.requestPackage().sources.some(x => x.id === 's02'));
    q.app.draftInput('style', '【启用顶级建模脸】\n【启用动作预演】'); q.app.saveInputs();
    for (const id of stages.slice(0, 4)) { q.app.navigate(id); req = q.app.requestPackage(); if (id === 'visual') assert.ok(req.sources.some(x => x.id === 'r07')); if (id === 'shots') assert.ok(req.sources.some(x => x.id === 'r19')); q.app.loadDemoStage(); q.app.confirmStage(); }
    q.app.navigate('delivery'); req = q.app.requestPackage(); for (const id of ['s02', 'r07', 's07', 'r19']) assert.ok(req.sources.some(x => x.id === id));
  });
  check('交付净化拦截包装和输出参数，保留创作时间码及台词原文', () => {
    const q = session(); walk(q); const data = q.app.getProject().stages.delivery.data; const item = data.prompts.find(x => x.type === 'video');
    for (const prompt of ['生成30秒视频，人物合书。', '画幅：16:9；人物合书。', '分辨率为1080p。', '帧率=24。', '声音开关：开', '```text\n人物合书\n```', '优化后提示词：人物合书', 'Seedance2.5：人物合书', 'Endpoint: https://example.invalid/api']) {
      item.prompt = prompt; assert.throws(() => q.app.validate('delivery', data), /输出参数|包装|接口设置/);
    }
    item.prompt = '0-5秒：林禾用英语说：{Keep 16:9.}；5-10秒：合上旧书。<远处传来钟声>';
    assert.doesNotThrow(() => q.app.validate('delivery', data));
    assert.equal(q.app.validate('delivery', data).prompts.find(x => x.type === 'video').prompt, item.prompt);
  });
  check('未知媒体标签拒绝，文字已给标签可保留但不冒充已读', () => {
    const q = session(); walk(q); let data = q.app.getProject().stages.delivery.data;
    const item = data.prompts.find(x => x.type === 'video'); item.prompt = '@图片99定义人物；人物合书。'; assert.throws(() => q.app.validate('delivery', data), /未提供的媒体标签/);
    q.app.draftInput('materials', '<<<image_1>>>，D:/待上传人物.png，仅作人物参考，尚未读取。'); q.app.saveInputs();
    for (const id of stages.slice(0, 4)) { q.app.navigate(id); q.app.loadDemoStage(); q.app.confirmStage(); }
    q.app.navigate('delivery'); q.app.loadDemoStage(); data = q.app.getProject().stages.delivery.data;
    data.prompts.find(x => x.type === 'video').prompt = '<<<image_1>>>用于用户指定的人物外貌，人物合书。<sound of paper rustling>';
    assert.doesNotThrow(() => q.app.validate('delivery', data));
    data.prompts[0].prompt = '<img src=x onerror=alert(1)>'; assert.throws(() => q.app.validate('delivery', data), /HTML/);
  });
  check('审计边界：当前没有生成片段容量校验，镜头预算不冒充片段上限', () => {
    const q = session(); walk(q, 3); const data = q.app.getProject().stages.shots.data;
    data.shots[0].duration = 65;
    assert.doesNotThrow(() => q.app.validate('shots', data));
    assert.equal(q.app.getSchema('shots').properties.segments, undefined);
  });
  check('审计边界：对白保真及每镜交付覆盖仍是软约束，不冒充语义验收', () => {
    const q = session(); walk(q); const data = q.app.getProject().stages.delivery.data;
    const image = data.prompts.find(x => x.type === 'image'), video = data.prompts.find(x => x.type === 'video');
    video.prompt = '林禾说：{这句原文没有提供的台词。}';
    data.prompts = [image, video]; assert.doesNotThrow(() => q.app.validate('delivery', data));
    assert.equal(q.app.getSchema('story').properties.dialogue.items.type, 'string');
  });
  check('新增策略不改变存档schema，无服务实例验证Seedance和MiniMax项目', () => {
    const script = 'import json, runpy, sys; m = runpy.run_path(sys.argv[1]); m["validate_project"](json.load(sys.stdin))';
    for (const target of ['Seedance2.5', 'minimaxH3FAST']) {
      const q = session(); q.app.loadDemoProject(); q.app.draftInput('videoTarget', target); q.app.saveInputs();
      for (const id of stages) { q.app.navigate(id); q.app.loadDemoStage(); q.app.confirmStage(); }
      cp.execFileSync('python', ['-B', '-c', script, path.join(dir, 'workspace_server.py')], { input: JSON.stringify(q.app.exportProject()) });
    }
  });
  check('策略版本变更使旧确认快照过期，旧数据仍保留', () => {
    const q = session(); walk(q); const old = q.app.exportProject(); old.stages.story.basis = 'wf1-old-policy';
    const t = session(); t.app.importAny(JSON.stringify(old)); const p = t.app.getProject();
    assert.equal(p.stages.story.stale, true); assert.equal(p.stages.delivery.confirmed, false); assert.ok(p.stages.delivery.data);
    assert.throws(() => t.app.requestPackage('delivery'), /确认/);
  });
  check('连接按钮沿用旧stageApi且安全DOM事件可触发', () => {
    const q = session(); q.root.querySelector('.connection').click(); assert.equal(q.document.getElementById('sApi').classList.contains('on'), true);
  });
  function cacheFailure(name) {
    return { getItem() { const e = new Error('模拟读取被禁用 password=private-value'); e.name = name; throw e; },
      setItem() { const e = new Error('模拟写入失败 token=private-value'); e.name = name; throw e; } };
  }
  check('缓存读取及写入异常不阻止导出，保留分类且成功消息不能清除保存错误', () => {
    for (const name of ['SecurityError', 'QuotaExceededError']) {
      const q = session(null, { localStorage: cacheFailure(name) }); walk(q);
      assert.match(q.app.getRuntime().error, new RegExp(name)); assert.doesNotMatch(q.app.getRuntime().error, /private-value/);
      assert.equal(q.app.exportProject().stages.delivery.confirmed, true); assert.match(q.app.exportTxt(), /修书/);
      q.root.querySelector('.connection').click(); assert.match(q.app.getRuntime().error, new RegExp(name));
      assert.match(q.document.getElementById('wfStorageStatus').textContent, /未存入工作区|待存入工作区/);
    }
  });
  check('正常basis及请求词不误报，嵌套草稿连接凭据禁止存档', () => {
    const q = session(); walk(q, 1); const p = q.app.exportProject();
    assert.match(p.stages.story.basis, /^wf1-[a-f0-9]+-\d+$/);
    q.app.draftInput('materials', '资料说明：key、token、请求、API 都是术语而非配置。'); q.app.saveInputs();
    assert.equal(q.app.getStorage().error, '');
    q.app.editStage('{"token":"private-value"}'); assert.match(q.app.getStorage().error, /凭据/);
    assert.doesNotMatch(q.app.getStorage().error, /private-value/);
  });
  const localOrigin = 'http://127.0.0.1:8766';
  const delay = () => new Promise(resolve => setImmediate(resolve));
  function storageStub() {
    const records = new Map(), calls = []; let idCounter = 0; let hold = null;
    const fetch = async (url, options = {}) => {
      assert.equal(new URL(url).origin, localOrigin); calls.push({ url, options });
      const route = new URL(url);
      let result;
      if (route.pathname.endsWith('/config')) result = { token: 'startup-random-token' };
      else if (route.pathname.endsWith('/list')) result = { projects: [...records.values()].map(e => ({ ...e.metadata, name: e.project.inputs.name })) };
      else if (route.pathname.endsWith('/load')) result = records.get(route.searchParams.get('id'));
      else if (route.pathname.endsWith('/save')) {
        const body = JSON.parse(options.body); assert.equal(options.headers['X-Workspace-Token'], 'startup-random-token');
        if (hold) { const wait = hold; hold = null; await wait; }
        const id = body.projectId || (++idCounter).toString(16).padStart(32, '0');
        assert.equal(body.expectedRevision, records.get(id)?.metadata.revision || 0);
        const time = new Date().toISOString(); const metadata = { projectId: id, revision: body.expectedRevision + 1, createdAt: records.get(id)?.metadata.createdAt || time, updatedAt: time, path: 'project__' + id + '/' + time + '_project.json' };
        records.set(id, { metadata, project: body.project }); result = { metadata };
      } else throw Error('测试禁止其他网络请求');
      return { ok: true, json: async () => result };
    };
    return { fetch, records, calls, holdNext() { let release; hold = new Promise(r => { release = r; }); return release; } };
  }
  const stub = storageStub();
  const diskSession = session(null, { location: { origin: localOrigin, protocol: 'http:', hostname: '127.0.0.1' }, fetch: stub.fetch, localStorage: cacheFailure('SecurityError') });
  await diskSession.app.listArchives(); walk(diskSession, 1); await diskSession.app.saveWorkspace();
  check('缓存完全禁用时磁盘保存独立成功，显示实际时间路径且不暴露授权', () => {
    assert.equal(stub.records.size, 1); const state = diskSession.app.getStorage(); assert.match(state.state, /已保存到工作区磁盘/);
    assert.ok(state.metadata.updatedAt); assert.match(diskSession.root.textContent, /project__/);
    assert.doesNotMatch(JSON.stringify(state), /startup-random-token/); assert.match(diskSession.app.getRuntime().error, /SecurityError/);
  });
  const firstID = diskSession.app.getStorage().identity.id;
  const release = stub.holdNext(); diskSession.app.draftInput('style', '先发版本'); const oldSave = diskSession.app.saveWorkspace(); await delay();
  diskSession.app.draftInput('style', '较新版本'); const newSave = diskSession.app.saveWorkspace(); release(); await Promise.all([oldSave, newSave]);
  check('自动保存队列串行，旧请求不会晚于新请求覆盖磁盘，输入草稿也存档', () => {
    assert.equal(stub.records.get(firstID).project.inputs.style, '较新版本');
    assert.equal(stub.records.get(firstID).metadata.revision, 3);
    assert.match(diskSession.app.getStorage().state, /已保存/);
  });
  diskSession.app.loadDemoProject(); await diskSession.app.saveWorkspace();
  check('示例项目获得独立ID，不覆盖其他项目', () => {
    assert.equal(stub.records.size, 2); assert.notEqual(diskSession.app.getStorage().identity.id, firstID);
    assert.equal(stub.records.get(firstID).project.inputs.style, '较新版本');
  });
  const writesBeforeRestore = stub.calls.filter(x => x.url.endsWith('/save')).length;
  await diskSession.app.restoreArchive(firstID);
  check('恢复为显式操作，不自动写盘，原项目ID与版本可继续使用', () => {
    assert.equal(diskSession.app.getProject().inputs.style, '较新版本');
    assert.equal(stub.calls.filter(x => x.url.endsWith('/save')).length, writesBeforeRestore);
    assert.equal(diskSession.app.getStorage().identity.id, firstID);
  });
  const reloadStub = storageStub(); const cached = session([...s.storage], { location: { origin: localOrigin, protocol: 'http:', hostname: '127.0.0.1' }, fetch: reloadStub.fetch });
  await cached.app.listArchives();
  check('刷新只读取最近列表，不自动恢复或覆盖页面内容', () => {
    assert.equal(reloadStub.records.size, 0); assert.ok(!reloadStub.calls.some(x => /load|save/.test(x.url)));
    assert.equal(cached.app.getProject().inputs.name, s.app.getProject().inputs.name);
  });
  const debounceStub = storageStub(); const timers = new Map(); let timerID = 0;
  const debounce = session(null, { location: { origin: localOrigin, protocol: 'http:', hostname: '127.0.0.1' }, fetch: debounceStub.fetch,
    setTimeout(fn, ms) { const id = ++timerID; timers.set(id, { fn, ms }); return id; }, clearTimeout(id) { timers.delete(id); } });
  await debounce.app.listArchives(); debounce.app.loadDemoProject(); debounce.app.draftInput('style', '编辑一'); debounce.app.draftInput('style', '最后一次编辑');
  const autoTimers = [...timers.values()].filter(t => t.ms === 650); await autoTimers[0].fn();
  check('自动保存确实debounce，只写入最后一次输入快照', () => {
    assert.equal(autoTimers.length, 1); assert.equal(debounceStub.calls.filter(c => c.url.endsWith('/save')).length, 1);
    assert.equal([...debounceStub.records.values()][0].project.inputs.style, '最后一次编辑');
  });
  const identityStub = storageStub(); const switching = session(null, { location: { origin: localOrigin, protocol: 'http:', hostname: '127.0.0.1' }, fetch: identityStub.fetch });
  await switching.app.listArchives(); switching.app.loadDemoProject(); const finishOld = identityStub.holdNext(); const savingOld = switching.app.saveWorkspace(); await delay();
  switching.app.loadDemoProject(); switching.app.draftInput('style', '新项目独立内容'); const savingNew = switching.app.saveWorkspace(); finishOld(); await Promise.all([savingOld, savingNew]);
  check('切换项目时在途旧请求只完成旧ID，不污染新项目身份', () => {
    assert.equal(identityStub.records.size, 2); const id = switching.app.getStorage().identity.id;
    assert.equal(identityStub.records.get(id).project.inputs.style, '新项目独立内容');
    assert.equal(identityStub.records.get(id).metadata.revision, 1);
  });
  const offline = session(); offline.app.loadDemoProject(); await offline.app.saveWorkspace();
  check('无本机服务明确给出启动命令，不声称已存磁盘，成功通知不能遮盖失败', () => {
    assert.match(offline.app.getRuntime().error, /ServiceUnavailableError/);
    assert.match(offline.app.getRuntime().error, /workspace_server.py/); assert.match(offline.app.getStorage().state, /未存入/);
    offline.root.querySelector('.connection').click(); assert.match(offline.app.getRuntime().error, /磁盘保存失败/);
  });
  const conflictStub = storageStub();
  const conflict = session(null, { location: { origin: localOrigin, protocol: 'http:', hostname: '127.0.0.1' }, fetch: async (url, options) => url.endsWith('/save') ? { ok: false, json: async () => ({ error: { name: 'ConflictError', message: '版本冲突 secret=private-value' } }) } : conflictStub.fetch(url, options) });
  conflict.app.loadDemoProject(); await conflict.app.saveWorkspace(); conflict.root.querySelector('.connection').click();
  check('服务端冲突保留详细分类并遮蔽secret，后续成功提示不覆盖', () => {
    assert.match(conflict.app.getRuntime().error, /ConflictError/); assert.doesNotMatch(conflict.app.getRuntime().error, /private-value/);
  });
  console.log('\n离线回归完成：' + passed + ' 项通过；仅使用本地桩，未访问模型 API，未安装依赖。');
})().catch(error => { console.error(error); process.exitCode = 1; });
