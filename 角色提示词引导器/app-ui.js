/* ============================================================================
 * 统一引导式提示词工作台 · 前端逻辑（app-ui.js）
 * ----------------------------------------------------------------------------
 * 设计原则：
 *  - 单一三栏界面，无子页面、无 body class 互斥隐藏多套 UI。
 *  - 全部语义工作复用旧引擎 window.stageChat（Responses API），本文件不重造引擎。
 *  - 模型返回的任何文本一律用 textContent 渲染，绝不使用 innerHTML，防 XSS。
 *  - 组装请求时只发「当前步骤生效的 Skill」原文，绝不把整个资料库塞进上下文。
 *  - 提示词库候选默认不采纳、带版权/复现风险标记，采纳权完全在用户。
 *  - 离线回归通过 window.appUI 暴露纯逻辑方法。
 * ==========================================================================*/
(function () {
  'use strict';

  /* ------------------------------------------------------------------ *
   * 0. 数据契约兜底（app-data.js 未就绪时使用，字段名与契约一致）
   * ------------------------------------------------------------------ */
  var FALLBACK_WORKFLOW = [
    { id: 'w01', name: '故事合同', aim: '锁定剧情、人物、对白与不可改动的事实', skills: ['casting-director'], optionalSkills: [], inputHint: '导入剧情/文本', outputHint: '故事合同 JSON', checklist: [] },
    { id: 'w02', name: '视觉圣经·一致性锚点', aim: '确定整体视觉风格与跨镜头一致性锚点', skills: ['casting-director', 'cinedance'], optionalSkills: [], inputHint: '', outputHint: '', checklist: [] },
    { id: 'w03', name: '人物生成选角', aim: '分析人物角色并给出需要描写的人物特征维度与档位', skills: ['casting-director'], optionalSkills: ['top-model-face'], inputHint: '导入剧情/文本', outputHint: '人物特征选项 + 专业描述词', checklist: [] },
    { id: 'w04', name: '环境与道具资产', aim: '场景与道具的文字资产清单', skills: ['cinedance'], optionalSkills: [], inputHint: '', outputHint: '', checklist: [] },
    { id: 'w05', name: '剧本片段划分与分镜规划', aim: '把剧本切成片段并规划分镜', skills: ['cinedance', 'seedance-assistant'], optionalSkills: [], inputHint: '', outputHint: '', checklist: [] },
    { id: 'w06', name: '关键帧：首·尾·中间帧·特别片段', aim: '生成关键帧的画面提示词', skills: ['cinedance'], optionalSkills: [], inputHint: '', outputHint: '', checklist: [] },
    { id: 'w07', name: '动作节拍规划与动作预演图提示词', aim: '动作节拍与动作预演图提示词', skills: ['action-previs'], optionalSkills: [], inputHint: '', outputHint: '', checklist: [] },
    { id: 'w08', name: '转场与连戏检查', aim: '转场设计与连戏一致性检查', skills: ['transition-director'], optionalSkills: [], inputHint: '', outputHint: '', checklist: [] },
    { id: 'w09', name: '声音设计·对白逐字·音色锚点', aim: '声音设计、对白逐字保真与音色锚点', skills: ['cinedance'], optionalSkills: [], inputHint: '', outputHint: '', checklist: [] },
    { id: 'w10', name: '目标模型选择与提示词库参考', aim: '选择目标模型并检索提示词库，由用户裁决是否采纳为参考', skills: ['seedance-library', 'minimax-library'], optionalSkills: [], inputHint: '', outputHint: '', checklist: [] },
    { id: 'w11', name: '最终提示词编译与交付', aim: '编译并交付最终视频提示词', skills: ['seedance-assistant'], optionalSkills: [], inputHint: '', outputHint: '最终提示词', checklist: [] }
  ];
  var FALLBACK_MODELS = [
    { id: 'minimax-h3', name: 'MiniMax H3', library: 'minimax', note: '目标视频模型，仅影响交付写作，不作为文本 API 模型' },
    { id: 'seedance-2.5', name: 'Seedance 2.5', library: 'seedance', note: '目标视频模型，仅影响交付写作，不作为文本 API 模型' }
  ];

  function DATA() { return (window.APP_DATA && typeof window.APP_DATA === 'object') ? window.APP_DATA : {}; }
  function skills() { var a = DATA().skills; return Array.isArray(a) ? a : []; }
  function workflow() { var a = DATA().workflow; return (Array.isArray(a) && a.length === 11) ? a : FALLBACK_WORKFLOW; }
  function dims() { var a = DATA().characterDims; return Array.isArray(a) ? a : []; }
  function models() { var a = DATA().models; return (Array.isArray(a) && a.length) ? a : FALLBACK_MODELS; }
  function catalog() { var a = DATA().libraryCatalog; return Array.isArray(a) ? a : []; }
  function skillById(id) { var r = null; skills().forEach(function (s) { if (s && s.id === id) r = s; }); return r; }
  function stepById(id) { var r = null; workflow().forEach(function (w) { if (w && w.id === id) r = w; }); return r; }
  function indexOfStep(id) { for (var i = 0; i < workflow().length; i++) if (workflow()[i].id === id) return i; return -1; }
  function now() { return Date.now(); }

  /* ------------------------------------------------------------------ *
   * 1. 状态（可序列化项目状态 + 运行时状态）
   * ------------------------------------------------------------------ */
  var STORAGE_KEY = 'prompt-workbench-v1';
  var SECRET_RE = /(key|secret|token|authorization|password|credential)/i;
  /* 库服务地址跟随页面同源：由本机服务打开时用当前 origin（支持 --port 自定义端口）；
     file:// 直接打开时回退默认 8766，此时跨源会被服务端拒绝并自动降级到离线索引。 */
  var LIB_BASE = (function () {
    try {
      if (typeof location !== 'undefined' && /^https?:$/.test(location.protocol) && location.origin) return location.origin;
    } catch (e) { }
    return 'http://127.0.0.1:8766';
  })();

  function freshState() {
    return {
      version: 1,
      view: 'skills',                 /* 第一入口：Skill 选型 */
      activeStep: 'w01',
      project: { name: '未命名项目', script: '' },
      selectedSkills: {},            /* 全局选型：id -> bool */
      stepSkillAdd: {},              /* stepId -> [临时加入的 skillId] */
      stepSkillRemove: {},           /* stepId -> [从本步移除的 skillId] */
      steps: {},                     /* stepId -> {data,confirmed,stale,updatedAt} */
      drafts: {},                    /* stepId -> 当前输入/输出草稿 */
      options: {},                   /* dimId -> {mode,value,freeText,professional} */
      analysis: null,                /* AI 人物分析结果 */
      detailOpen: {},                /* skillId -> 展开详情 */
      groupOpen: {},                 /* group -> 折叠 */
      skillQuery: '',
      targetModel: '',
      library: { query: '', mode: '', candidates: [], note: '', aiAdvice: '', error: '' },
      chat: [],                      /* [{role,content,ts}] */
      finalPrompt: ''
    };
  }
  var STATE = freshState();
  var RT = { busy: false, error: '', lastNotice: '' };

  function getState() { return STATE; }
  function getRuntime() { return { busy: RT.busy, error: RT.error, lastNotice: RT.lastNotice }; }
  function getProject() { return STATE; }
  function reset() { STATE = freshState(); RT.busy = false; RT.error = ''; save(); render(); }

  /* ------------------------------------------------------------------ *
   * 2. DOM 工具（只用 textContent / createElement，绝不 innerHTML）
   * ------------------------------------------------------------------ */
  function $(id) { return typeof document !== 'undefined' && document.getElementById ? document.getElementById(id) : null; }
  function mk(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = String(text);
    return e;
  }
  function clear(e) { if (e) e.textContent = ''; }
  function btn(label, cls, fn) {
    var b = mk('button', cls || 'btn', label);
    if (fn) b.addEventListener('click', fn);
    return b;
  }
  function app(a, b) { if (a && b) a.append(b); return b; }
  function safe(fn) { return function (e) { if (e && e.stopPropagation) e.stopPropagation(); try { fn(e); } catch (err) { render(); } }; }
  function toast2(m) { RT.lastNotice = String(m || ''); try { if (typeof window.toast === 'function') window.toast(m); } catch (e) { } var n = $('hdState'); if (n) n.textContent = RT.lastNotice; }

  /* ------------------------------------------------------------------ *
   * 3. 持久化（导出即序列化，绝不写入密钥；缓存异常不阻止导出）
   * ------------------------------------------------------------------ */
  function scrub(o) {
    if (Array.isArray(o)) return o.map(scrub);
    if (o && typeof o === 'object') {
      var r = {};
      Object.keys(o).forEach(function (k) { if (!SECRET_RE.test(k)) r[k] = scrub(o[k]); });
      return r;
    }
    return o;
  }
  function snapshot() {
    return scrub(JSON.parse(JSON.stringify({
      format: 'prompt-workbench-project/v1', version: 1,
      view: STATE.view, activeStep: STATE.activeStep,
      project: STATE.project, selectedSkills: STATE.selectedSkills,
      stepSkillAdd: STATE.stepSkillAdd, stepSkillRemove: STATE.stepSkillRemove,
      steps: STATE.steps, drafts: STATE.drafts, options: STATE.options,
      analysis: STATE.analysis, targetModel: STATE.targetModel,
      library: { query: STATE.library.query, mode: STATE.library.mode, candidates: STATE.library.candidates, note: STATE.library.note, aiAdvice: STATE.library.aiAdvice },
      chat: STATE.chat, finalPrompt: STATE.finalPrompt
    })));
  }
  function exportProject() { return snapshot(); }
  function save() {
    try { if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot())); } catch (e) { }
    /* 广播给自动保存模块：所有状态变更都会触发落盘防抖，不只是文本输入 */
    try {
      if (typeof window.CustomEvent === 'function' && window.dispatchEvent) {
        window.dispatchEvent(new CustomEvent('wbtask:changed', { detail: { at: Date.now() } }));
      }
    } catch (e) { }
  }
  function hasSecret(o) {
    if (Array.isArray(o)) { for (var i = 0; i < o.length; i++) if (hasSecret(o[i])) return true; return false; }
    if (o && typeof o === 'object') {
      for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) { if (SECRET_RE.test(k) || hasSecret(o[k])) return true; }
    }
    return false;
  }
  function restore(d) {
    var f = freshState();
    ['view', 'activeStep', 'targetModel', 'finalPrompt'].forEach(function (k) { if (typeof d[k] === 'string') f[k] = d[k]; });
    if (d.project && typeof d.project === 'object') f.project = { name: String(d.project.name || f.project.name), script: String(d.project.script || '') };
    ['selectedSkills', 'stepSkillAdd', 'stepSkillRemove', 'steps', 'drafts', 'options', 'detailOpen', 'groupOpen'].forEach(function (k) { if (d[k] && typeof d[k] === 'object' && !Array.isArray(d[k])) f[k] = d[k]; });
    if (d.analysis != null) f.analysis = d.analysis;
    if (d.library && typeof d.library === 'object') {
      f.library.query = String(d.library.query || ''); f.library.mode = String(d.library.mode || '');
      f.library.note = String(d.library.note || ''); f.library.aiAdvice = String(d.library.aiAdvice || '');
      if (Array.isArray(d.library.candidates)) f.library.candidates = d.library.candidates;
    }
    if (Array.isArray(d.chat)) f.chat = d.chat;
    if (typeof d.skillQuery === 'string') f.skillQuery = d.skillQuery;
    STATE = f;
  }
  function importProject(raw) {
    var d = (typeof raw === 'string') ? JSON.parse(raw) : raw;
    if (!d || typeof d !== 'object' || Array.isArray(d)) throw new Error('导入内容不是项目对象');
    if (hasSecret(d)) throw new Error('导入内容包含凭据/密钥字段，已拒绝');
    var s = JSON.stringify(d);
    if (/<\s*(script|img|iframe|svg|object|embed)/i.test(s) || /onerror\s*=/i.test(s)) throw new Error('导入内容含可疑 HTML，已拒绝');
    restore(d); save(); render(); return true;
  }
  function load() { try { var r = localStorage.getItem(STORAGE_KEY); if (r) restore(JSON.parse(r)); } catch (e) { } }

  /* ------------------------------------------------------------------ *
   * 4. Skill 选型（同一 Skill 的所有文件算一个选型，聚合展示）
   * ------------------------------------------------------------------ */
  function isSkillOn(id) {
    if (Object.prototype.hasOwnProperty.call(STATE.selectedSkills, id)) return !!STATE.selectedSkills[id];
    var s = skillById(id); return !!(s && s.defaultOn);
  }
  function toggleSkill(id) { STATE.selectedSkills[id] = !isSkillOn(id); save(); render(); return STATE.selectedSkills[id]; }
  function skillGroups() {
    var map = {}, order = [];
    skills().forEach(function (s) {
      if (!s) return;
      var g = s.group || '未分组';
      if (!map[g]) { map[g] = []; order.push(g); }
      map[g].push(s);
    });
    return order.map(function (g) { return { group: g, items: map[g] }; });
  }
  function skillDetail(id) {
    var s = skillById(id); if (!s) return null;
    var files = Array.isArray(s.files) ? s.files.slice() : [];
    var refs = [];
    if (Array.isArray(s.refTexts)) refs = s.refTexts.slice();
    else if (s.refTexts && typeof s.refTexts === 'object') Object.keys(s.refTexts).forEach(function (k) { refs.push(k); });
    return {
      id: s.id, name: s.name, group: s.group, summary: s.summary, tags: s.tags,
      source: s.source, files: files, fileCount: files.length, refCount: refs.length,
      hasFullText: s.hasFullText !== false, defaultOn: !!s.defaultOn, on: isSkillOn(id)
    };
  }
  function searchSkills(q) {
    q = String(q || '').trim().toLowerCase();
    if (!q) return skills().map(function (s) { return s.id; });
    return skills().filter(function (s) {
      if (!s) return false;
      var hay = [s.id, s.name, s.group, s.summary, (s.tags || []).join(' ')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    }).map(function (s) { return s.id; });
  }

  /* ------------------------------------------------------------------ *
   * 5. 工作流 11 步：逐步推进 / 上游修改使下游过期 / 保留旧内容
   * ------------------------------------------------------------------ */
  function getStep(id) { return STATE.steps[id] || null; }
  function isStale(id) { var s = STATE.steps[id]; return !!(s && s.stale); }
  function getStepStatus(id) {
    var s = STATE.steps[id] || {};
    return { confirmed: !!s.confirmed, stale: !!s.stale, hasData: s.data != null && s.data !== '' };
  }
  function navigate(id) { if (!stepById(id)) throw new Error('未知步骤：' + id); STATE.activeStep = id; STATE.view = 'step'; save(); render(); return id; }
  function currentStep() { return STATE.activeStep; }
  function setView(v) { STATE.view = (v === 'skills' ? 'skills' : 'step'); save(); render(); return STATE.view; }
  function getView() { return STATE.view; }
  function setStepDraft(id, text) { STATE.drafts[id] = String(text == null ? '' : text); save(); render(); return STATE.drafts[id]; }
  function upstreamSnapshot(stepId) {
    var idx = indexOfStep(stepId), o = {};
    if (idx < 0) return o;
    for (var i = 0; i < idx; i++) {
      var w = workflow()[i], s = STATE.steps[w.id];
      o[w.id] = s && s.confirmed ? s.data : null;
    }
    return o;
  }
  function confirmStep(id, data) {
    var idx = indexOfStep(id); if (idx < 0) throw new Error('未知步骤：' + id);
    for (var i = 0; i < idx; i++) {
      var up = STATE.steps[workflow()[i].id];
      if (!up || !up.confirmed) throw new Error('请先确认上游步骤：' + workflow()[i].name + '（' + workflow()[i].id + '）');
    }
    var st = STATE.steps[id] || { data: null, confirmed: false, stale: false };
    if (data !== undefined) st.data = data;
    else if (st.data == null || st.data === '') st.data = STATE.drafts[id] || '';
    st.confirmed = true; st.stale = false; st.updatedAt = now();
    STATE.steps[id] = st; save(); render(); return st;
  }
  /* 修改上游：自身待重确认，所有下游 stale=true 但保留旧 data */
  function editStep(id, data) {
    var idx = indexOfStep(id); if (idx < 0) throw new Error('未知步骤：' + id);
    var st = STATE.steps[id] || { data: null, confirmed: false, stale: false };
    st.data = data; st.confirmed = false; st.stale = false; st.updatedAt = now();
    STATE.steps[id] = st;
    for (var j = idx + 1; j < workflow().length; j++) {
      var d = STATE.steps[workflow()[j].id];
      if (d) { d.stale = true; d.confirmed = false; }   /* 保留 d.data 旧内容 */
    }
    save(); render(); return st;
  }

  /* 当前步骤生效的 Skill chips：本步绑定 ∩ 全局选型 + 临时加入 − 临时移除 */
  function activeSkillIds(stepId) {
    stepId = stepId || STATE.activeStep;
    var wf = stepById(stepId) || {};
    var base = (wf.skills || []).slice();
    if (!base.length) skills().forEach(function (s) { if (s && isSkillOn(s.id)) base.push(s.id); });
    var add = STATE.stepSkillAdd[stepId] || [], rm = STATE.stepSkillRemove[stepId] || [];
    var out = [];
    base.forEach(function (id) { if (rm.indexOf(id) < 0 && isSkillOn(id) && out.indexOf(id) < 0) out.push(id); });
    add.forEach(function (id) { if (rm.indexOf(id) < 0 && out.indexOf(id) < 0) out.push(id); });  /* 临时加入不受全局选型限制 */
    return out;
  }
  function activeSkills(stepId) {
    return activeSkillIds(stepId).map(function (id) {
      var s = skillById(id) || {};
      return { id: id, name: s.name || id, temp: (STATE.stepSkillAdd[stepId] || []).indexOf(id) >= 0 };
    });
  }
  function addTempSkill(stepId, id) {
    stepId = stepId || STATE.activeStep;
    if (!stepById(stepId)) throw new Error('未知步骤');
    if (!skillById(id)) throw new Error('资料库中不存在该 Skill：' + id);
    var add = STATE.stepSkillAdd[stepId] || (STATE.stepSkillAdd[stepId] = []);
    if (add.indexOf(id) < 0) add.push(id);
    var rm = STATE.stepSkillRemove[stepId] || [];
    if (rm.indexOf(id) >= 0) rm.splice(rm.indexOf(id), 1);
    STATE.selectedSkills[id] = true;
    /* 加入当前步骤并重做：该步若已有产物则标记过期，保留旧内容 */
    var st = STATE.steps[stepId];
    if (st) { st.stale = true; st.confirmed = false; }
    save(); render(); return activeSkills(stepId);
  }
  function removeTempSkill(stepId, id) {
    stepId = stepId || STATE.activeStep;
    var add = STATE.stepSkillAdd[stepId] || (STATE.stepSkillAdd[stepId] = []);
    if (add.indexOf(id) >= 0) add.splice(add.indexOf(id), 1);
    else { var rm = STATE.stepSkillRemove[stepId] || (STATE.stepSkillRemove[stepId] = []); if (rm.indexOf(id) < 0) rm.push(id); }
    var st = STATE.steps[stepId];
    if (st) { st.stale = true; st.confirmed = false; }
    save(); render(); return activeSkills(stepId);
  }

  /* ------------------------------------------------------------------ *
   * 6. 请求组装：只发当前步骤相关 Skill 原文 + 任务约束
   * ------------------------------------------------------------------ */
  var TASK_RULES = [
    '1. 只完成当前这一步的任务，不越步、不改写已确认的上游内容。',
    '2. 不编造模型规格、素材、检索结果或提示词库命中；未提供的一律明确说「未提供」。',
    '3. 不默认强美型 / 顶级建模脸，除非本步骤已明确启用对应 Skill。',
    '4. 对白与台词逐字保留，不改写、不翻译、不增删。',
    '5. 不假设看过任何图片、视频、音频或外部素材；只依据本页提供的文字。',
    '6. 不默认采信或自动套用提示词库里的原词；库内容是否作为参考必须由用户裁决。',
    '7. 不假设已经启动本机服务或已完成库检索；检索状态以界面标注为准。'
  ].join('\n');

  function skillText(s) {
    var parts = [];
    if (typeof s.fullText === 'string' && s.fullText) parts.push('【主文】\n' + s.fullText);
    else if (s.fullText && typeof s.fullText === 'object') Object.keys(s.fullText).forEach(function (k) { parts.push('【主文·' + k + '】\n' + String(s.fullText[k])); });
    if (Array.isArray(s.refTexts)) s.refTexts.forEach(function (r, i) {
      parts.push('【参考 ' + (i + 1) + '】\n' + (typeof r === 'string' ? r : ((r && (r.text || r.content)) || JSON.stringify(r))));
    });
    else if (s.refTexts && typeof s.refTexts === 'object') Object.keys(s.refTexts).forEach(function (k) { parts.push('【参考·' + k + '】\n' + String(s.refTexts[k])); });
    if (!parts.length) parts.push('（该 Skill 未提供完整原文，仅有摘要：' + (s.summary || '无') + '）');
    return parts.join('\n\n');
  }
  function buildRequest(stepId, userText) {
    stepId = stepId || STATE.activeStep;
    var wf = stepById(stepId) || {};
    var ids = activeSkillIds(stepId), chunks = [], missing = [];
    ids.forEach(function (id) {
      var s = skillById(id);
      if (!s) { missing.push(id); return; }
      var head = '== Skill：' + (s.name || id) + '（' + id + '）==';
      if (s.hasFullText === false) head += '\n（注意：该 Skill 未提供完整原文，以下为摘录/摘要，请据此谨慎判断，不要臆测缺失的原文。）';
      chunks.push(head + '\n' + skillText(s));
    });
    if (missing.length) chunks.push('（以下 Skill 在资料库中未找到原文，未发送：' + missing.join('、') + '）');
    var instructions = [
      '你在「统一引导式提示词工作台」中工作。当前步骤：' + (wf.name || stepId) + '（' + stepId + '）。',
      '本步目标：' + (wf.aim || '') + '。',
      '以下是本步骤生效的 Skill 原文（只发送相关 Skill，不是整个资料库）：',
      chunks.join('\n\n') || '（本步骤未启用任何 Skill；仅依据下列通用约束与用户输入工作）',
      '',
      '=== 任务约束（必须遵守） ===',
      TASK_RULES
    ].join('\n');
    var input = [
      '=== 项目上下文 ===',
      '项目名称：' + (STATE.project.name || '未命名'),
      '剧情 / 文本：' + (STATE.project.script || '（未提供）'),
      '已确认的上游结果：' + JSON.stringify(upstreamSnapshot(stepId)),
      '目标模型：' + (getTargetModel() || '（未选择）'),
      '',
      '=== 用户当前输入 ===',
      String(userText == null ? '' : userText)
    ].join('\n');
    return { stepId: stepId, skillIds: ids, instructions: instructions, input: input, messages: [{ role: 'system', content: instructions }, { role: 'user', content: input }] };
  }
  function buildMessages(stepId, userText) { return buildRequest(stepId, userText).messages; }

  /* ------------------------------------------------------------------ *
   * 7. AI 调用层：复用 window.stageChat；并发防重复；错误分类；不吞异常
   * ------------------------------------------------------------------ */
  function classifyError(e) {
    var m = String((e && (e.message || e)) || e || '');
    m = m.replace(/sk-[A-Za-z0-9_\-]{8,}/g, 'sk-***').replace(/(Bearer\s+)\S+/gi, '$1***');
    var t = '未知';
    if (/超时|AbortError|timeout/i.test(m)) t = '超时';
    else if (/网络|fetch|Failed to fetch|NetworkError|CORS|跨域/i.test(m)) t = '网络/CORS';
    else if (/HTTP\s*4\d\d|401|403|404/i.test(m)) t = '请求被拒(4xx)';
    else if (/HTTP\s*5\d\d|上游|do_request|500/i.test(m)) t = '上游服务(5xx)';
    else if (/JSON|解析|parse/i.test(m)) t = '解析';
    else if (/stageChat|引擎/i.test(m)) t = '引擎未就绪';
    return '[' + t + '] ' + m;
  }
  function parseJsonLoose(raw) {
    var s = String(raw == null ? '' : raw).trim();
    var fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) s = fence[1].trim();
    try { return JSON.parse(s); } catch (e) { }
    var a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { } }
    return { raw: s, parseError: true };
  }
  /* 进度事件：松耦合广播，供独立进度条模块订阅；不影响离线 vm 回归 */
  function emitProgress(p) {
    try {
      if (typeof window.CustomEvent === 'function' && window.dispatchEvent) {
        window.dispatchEvent(new CustomEvent('wbtask:progress', { detail: p || {} }));
      }
    } catch (e) { }
  }
  async function callAI(messages, opts, meta) {
    if (RT.busy) return null;                 /* 并发防重复：直接忽略，不重复提交 */
    RT.busy = true; RT.error = ''; render();
    var started = Date.now();
    var stepId = (meta && meta.stepId) || STATE.activeStep;
    var kind = (meta && meta.kind) || 'generate';
    var title = (meta && meta.title) || ((stepById(stepId) || {}).name || stepId);
    emitProgress({ status: 'starting', phase: '准备请求', elapsedMs: 0, stepId: stepId, kind: kind, title: title });
    try {
      /* 后端任务队列优先：任务由本机服务后台执行，页面关闭也能跑完 */
      var bridge = window.taskBridge;
      if (bridge && typeof bridge.run === 'function') {
        try {
          var out = await bridge.run(messages, opts || {}, {
            stepId: stepId, kind: kind, title: title,
            onProgress: function (p) { emitProgress(p); }
          });
          return (out == null) ? null : String(out);
        } catch (be) {
          /* 只有「无后端 / 后端不可用」才降级；真实的任务失败必须抛出，不掩盖 */
          var bm = String((be && be.message) || be);
          if (!/__NO_BACKEND__|本机服务|提交任务失败|未检测到 API 密钥|token/i.test(bm)) throw be;
          emitProgress({ status: 'running', phase: '后端不可用，已降级为浏览器直连：' + bm,
            elapsedMs: Date.now() - started, direct: true, stepId: stepId, kind: kind, title: title });
        }
      } else {
        /* 无本机服务时退回浏览器直连：明确告知此模式关页会丢任务 */
        emitProgress({ status: 'running', phase: '浏览器直连网关（关闭页面会中断任务）', elapsedMs: 0, direct: true, stepId: stepId, kind: kind, title: title });
      }
      if (typeof window.stageChat !== 'function') throw new Error('API 引擎未就绪：未找到 stageChat');
      var raw = await window.stageChat(messages, opts || {});
      emitProgress({ status: 'done', phase: '已完成', elapsedMs: Date.now() - started, stepId: stepId, kind: kind, title: title });
      return (raw == null) ? null : String(raw);
    } catch (e) {
      RT.error = classifyError(e);           /* 错误分类可见 */
      emitProgress({ status: 'error', phase: '失败：' + RT.error, elapsedMs: Date.now() - started, stepId: stepId, kind: kind, title: title });
      render();
      throw e;                              /* 不吞异常 */
    } finally {
      RT.busy = false; render();
    }
  }
  /* 后台任务完成后回填结果（供任务台账恢复用）；不改已确认状态 */
  function applyAiResult(stepId, raw, kind) {
    var s = String(raw == null ? '' : raw);
    if (!s) return null;
    if (kind === 'analyze') {
      try { STATE.analysis = parseJsonLoose(s); } catch (e) { STATE.analysis = { raw: s }; }
    } else if (kind === 'chat') {
      pushChat('assistant', s);
    } else if (kind === 'transcribe') {
      /* 转写结果写入当前步骤草稿，用户可自行取用 */
      STATE.drafts[stepId] = s;
    } else if (kind === 'advice') {
      STATE.library.aiAdvice = s;
    } else if (kind === 'final') {
      STATE.finalPrompt = s;
    } else {
      STATE.drafts[stepId] = s;
      var st = STATE.steps[stepId] || { data: null, confirmed: false, stale: false };
      st.data = s; st.confirmed = false; st.stale = false; st.updatedAt = now();
      STATE.steps[stepId] = st;
    }
    save(); render(); return s;
  }
  function pushChat(role, content) {
    STATE.chat.push({ role: role, content: String(content == null ? '' : content), ts: now() });
    if (STATE.chat.length > 60) STATE.chat = STATE.chat.slice(-60);
    save();
  }

  /* AI 引导①：导入剧情 -> 分析人物角色 -> 给出该 Skill 里的结构化特征档位建议 */
  async function analyzeScript(text) {
    STATE.project.script = String(text == null ? '' : text); save();
    var req = buildRequest('w03', STATE.project.script);
    var extra = '\n\n=== 本步附加要求 ===\n请分析剧情中的人物角色，并结合以下「已知人物特征维度」给出每个维度的建议档位。'
      + '\n已知维度（结构化，来自资料库）：\n' + JSON.stringify(dims().map(function (d) { return { id: d.id, name: d.name, hint: d.hint, options: (d.options || []).map(function (o) { return { label: o.label, value: o.value }; }) }; }))
      + '\n只输出 JSON 对象（json），形如 {"characters":[{"name":"...","note":"..."}],"suggested":{"维度id":"建议value"}}。不要臆造维度，不要输出 markdown。';
    req.messages[0].content += extra;
    req.messages[1].content += '\n请输出 JSON 对象（json）。';
    var raw = await callAI(req.messages, { json: true }, { stepId: 'w03', kind: 'analyze', title: 'AI 分析人物角色' });
    if (raw == null) return null;
    STATE.analysis = parseJsonLoose(raw);
    save(); render(); return STATE.analysis;
  }
  /* AI 引导②：把用户的大白话转成专业描述词（切「用自己的话」时触发） */
  function setFreeText(dimId, text) {
    var o = STATE.options[dimId] || (STATE.options[dimId] = {});
    o.mode = 'free'; o.freeText = String(text == null ? '' : text);
    save(); return o;                     /* 输入期间不整页重绘，避免输入框失焦 */
  }
  async function transcribe(dimId, text) {
    var d = null; dims().forEach(function (x) { if (x.id === dimId) d = x; });
    var req = buildRequest(STATE.activeStep, '');
    req.messages[0].content += '\n\n=== 本步附加要求 ===\n把用户的大白话改写成「' + (d ? d.name : dimId) + '」维度的专业描述词/短语；只输出改写结果，不要解释、不要 markdown、不要编造未提供的事实。';
    req.messages[1].content = '用户的大白话：\n' + String(text == null ? '' : text);
    var raw = await callAI(req.messages, { json: false }, { stepId: STATE.activeStep, kind: 'transcribe', title: '大白话转专业描述词：' + (d ? d.name : dimId) });
    if (raw == null) return null;
    var o = STATE.options[dimId] || (STATE.options[dimId] = {});
    o.mode = 'free'; o.freeText = String(text == null ? '' : text); o.professional = String(raw).trim();
    save(); render(); return o.professional;
  }
  /* 选项点选 */
  function pickOption(dimId, value) {
    var o = STATE.options[dimId] || (STATE.options[dimId] = {});
    o.mode = 'option'; o.value = value; save(); render(); return o;
  }
  function getOption(dimId) { return STATE.options[dimId] || null; }

  /* 界面里与 API 自由交流 */
  async function sendChat(text) {
    var t = String(text == null ? '' : text).trim();
    if (!t) return null;
    if (RT.busy) return null;             /* 防重复：生成中不追加孤立消息、不重复请求 */
    pushChat('user', t);
    var req = buildRequest(STATE.activeStep, t);
    var raw = await callAI(req.messages, { json: false }, { stepId: STATE.activeStep, kind: 'chat', title: '对话：' + t.slice(0, 24) });
    if (raw == null) return null;
    pushChat('assistant', raw);
    render(); return raw;
  }
  /* 按当前步骤的 Skill 生成本步结果（待用户确认） */
  async function generate(stepId, userText) {
    stepId = stepId || STATE.activeStep;
    var req = buildRequest(stepId, userText == null ? (STATE.drafts[stepId] || '') : userText);
    var raw = await callAI(req.messages, { json: true }, { stepId: stepId, kind: 'generate', title: (stepById(stepId) || {}).name || stepId });
    if (raw == null) return null;
    STATE.drafts[stepId] = String(raw);
    var st = STATE.steps[stepId] || { data: null, confirmed: false, stale: false };
    st.data = String(raw); st.confirmed = false; st.stale = false; st.updatedAt = now();
    STATE.steps[stepId] = st; save(); render(); return raw;
  }

  /* ------------------------------------------------------------------ *
   * 8. 目标模型 + 提示词库检索 + 用户裁决（默认不采纳，绝不盲信）
   * ------------------------------------------------------------------ */
  function getTargetModel() { return STATE.targetModel; }
  function getTargetModelObj() { var r = null; models().forEach(function (m) { if (m.id === STATE.targetModel) r = m; }); return r; }
  function setTargetModel(id) {
    var m = null; models().forEach(function (x) { if (x.id === id) m = x; });
    if (!m) throw new Error('未知目标模型：' + id);
    if (STATE.targetModel !== id) {
      STATE.targetModel = id;
      STATE.library.candidates = []; STATE.library.mode = ''; STATE.library.note = '目标模型已切换，请重新检索提示词库。';
      STATE.library.aiAdvice = ''; STATE.finalPrompt = '';
    }
    save(); render(); return m;
  }
  /* 本机服务把 title/description 存成 {"en":..,"zh":..}；离线索引为字符串。统一取可读文本。 */
  function readable(v, fallback) {
    if (v == null) return fallback || '';
    if (typeof v === 'string') return v;
    if (typeof v === 'object') {
      var s = v.zh || v['zh-CN'] || v.en || v.text || v.value;
      if (s != null) return String(s);
      var parts = [];
      Object.keys(v).forEach(function (k) { if (typeof v[k] === 'string') parts.push(v[k]); });
      return parts.length ? parts.join(' / ') : (fallback || '');
    }
    return String(v);
  }
  function normalizeCand(x, i, offline) {
    x = x || {};
    return {
      id: String(x.id || x.code || x.slug || ('cand-' + i)),
      title: readable(x.title, String(x.slug || x.code || ('候选 ' + (i + 1)))),
      category: String(x.category || x.mode || ''), mode: String(x.mode || ''), model: String(x.model || ''),
      description: readable(x.description, ''),
      promptPreview: String(x.promptPreview || ''),        /* 仅元数据预览，非原词 */
      source_url: String(x.source_url || x.sourceUrl || x.url || ''),
      hasFullText: !!(x.fullPrompt || x.prompt || x.promptFull),
      fullPrompt: String(x.fullPrompt || x.prompt || x.promptFull || ''),
      copyright: '版权未知', verified: '未独立复现', offline: !!offline,
      risk: offline
        ? '离线索引：仅元数据、无原词；版权未知、未独立复现；请勿当作命中结论或可套用原词，需启动本机服务获取完整原词并自行核对授权。'
        : '本机服务候选：版权未知、未独立复现；原词需经 show?id= 获取；仅可作写作参考，采纳权在用户，默认不采纳。',
      aiNote: '尚未请求 AI 建议（AI 建议仅供参考，不构成采纳或命中结论）',
      adopted: false                                        /* 默认全不采纳 */
    };
  }
  function findCand(id) { var r = null; STATE.library.candidates.forEach(function (c) { if (c.id === id) r = c; }); return r; }
  function library() { return STATE.library; }
  function adoptedCandidates() { return STATE.library.candidates.filter(function (c) { return c.adopted; }); }
  function adoptCandidate(id, val) { var c = findCand(id); if (!c) return false; c.adopted = !!val; save(); render(); return c.adopted; }

  /* 本机服务 token：/api/storage/config 发放；库检索与 show 都要求 X-Workspace-Token。
     仅当页面由 http://127.0.0.1:8766/ 打开时同源校验才通过；file:// 下自动降级。 */
  var LIB_TOKEN = '';
  async function libraryToken(f) {
    if (LIB_TOKEN) return LIB_TOKEN;
    var r = await f(LIB_BASE + '/api/storage/config', { method: 'GET' });
    if (!r || !r.ok) throw new Error('本机服务未启动或未通过同源校验');
    var j = await r.json();
    if (!j || !j.token) throw new Error('本机服务未返回访问 token');
    LIB_TOKEN = String(j.token);
    return LIB_TOKEN;
  }
  function libHeaders(token) { return { 'X-Workspace-Token': token }; }

  /* 优先探测本机服务；不可用 / file:// 跨源被拒 -> 离线内嵌索引初筛 */
  async function searchLibrary(query) {
    STATE.library.query = String(query == null ? '' : query);
    STATE.library.candidates = []; STATE.library.aiAdvice = ''; STATE.library.error = '';
    var model = getTargetModelObj();
    /* 服务端只接受 ''/minimax-h3/seedance-2.5；qwen-image2.1 与 seedream 无对应库，不过滤模型 */
    var rawKey = model ? (model.library || model.id) : '';
    var libKey = (rawKey === 'minimax-h3' || rawKey === 'seedance-2.5') ? rawKey : '';
    var online = null;
    try {
      var f = (typeof window.fetch === 'function') ? window.fetch : null;
      if (!f) throw new Error('fetch 不可用');
      var token = await libraryToken(f);
      var qs = 'model=' + encodeURIComponent(libKey) + '&q=' + encodeURIComponent(STATE.library.query) + '&limit=12';
      var r = await f(LIB_BASE + '/api/library/search?' + qs, { method: 'GET', headers: libHeaders(token) });
      if (!r || !r.ok) throw new Error('本机库服务 search 返回 ' + (r ? r.status : '无响应'));
      var j = await r.json();
      var arr = Array.isArray(j) ? j : (j && (j.results || j.candidates || j.items)) || [];
      online = arr;
    } catch (e) { online = null; STATE.library.error = classifyError(e); }
    if (online) {
      STATE.library.mode = 'online';
      STATE.library.candidates = online.map(function (x, i) { return normalizeCand(x, i, false); });
      STATE.library.note = '本机服务在线：已取得候选元数据；原词需对每条点「查看原词」经 show?id= 获取，未获取前不展示、不套用。';
    } else {
      STATE.library.mode = 'offline';
      var kw = STATE.library.query.trim().toLowerCase();
      var list = catalog().filter(function (x) {
        if (libKey && x.model && String(x.model).toLowerCase() !== String(libKey).toLowerCase() && String(x.model).toLowerCase() !== String(model ? model.id : '').toLowerCase()) return false;
        if (!kw) return true;
        return [x.title, x.category, x.description, x.slug, x.code].some(function (v) { return v && String(v).toLowerCase().indexOf(kw) >= 0; });
      });
      STATE.library.candidates = list.map(function (x, i) { return normalizeCand(x, i, true); });
      STATE.library.note = '离线索引：仅元数据、无原词，需启动本机服务获取完整原词。当前为初筛，不是命中结论，也不构成可套用原词。';
    }
    save(); render(); return STATE.library;
  }
  /* 经 show?id= 取原词（仅在线可用；仍标注版权未知/未独立复现） */
  async function showCandidate(id) {
    var c = findCand(id); if (!c) throw new Error('候选不存在：' + id);
    if (c.hasFullText) return c.fullPrompt;
    if (c.offline) throw new Error('离线索引无原词，请启动本机服务（python workspace_server.py）后重试');
    try {
      var token = await libraryToken(window.fetch);
      var r = await window.fetch(LIB_BASE + '/api/library/show?id=' + encodeURIComponent(c.id),
        { method: 'GET', headers: libHeaders(token) });
      if (!r || !r.ok) throw new Error('show 返回 ' + (r ? r.status : '无响应'));
      var j = await r.json();
      var txt = (j && (j.prompt || j.text || j.fullPrompt || j.content)) || '';
      if (!txt) throw new Error('服务未返回原词');
      c.fullPrompt = String(txt); c.hasFullText = true;
      c.source_url = String(c.source_url || (j && j.source_url) || '');
      var ev = j && j.evidence;
      if (ev) {
        c.risk += '（本机服务证据：' + String(ev.copyright || '版权未知')
          + '；' + String(ev.snapshot || '本地快照') + '；未独立复现。原库 description 中的「已核验」等措辞是原作者声明，不是本站核验结论。）';
      } else {
        c.risk += '（原词已由本机服务返回，版权未知、未独立复现，仍需自行核对授权后再决定是否参考。）';
      }
      save(); render(); return c.fullPrompt;
    } catch (e) { STATE.library.error = classifyError(e); render(); throw e; }
  }
  /* AI 建议：只基于元数据，不臆造原词/命中，明确仅供参考 */
  async function requestAiAdvice() {
    var meta = STATE.library.candidates.map(function (c) { return { title: c.title, category: c.category, description: c.description, source_url: c.source_url, hasFullText: c.hasFullText }; });
    var msgs = [
      { role: 'system', content: '你在提示词工作台中给「是否把库候选采纳为写作参考」提供谨慎建议。只依据下列元数据，不臆造原词、不臆造命中、不建议直接套用；明确说明版权未知与未独立复现。输出 JSON 对象（json），形如 {"advice":"...","perItem":[{"title":"...","note":"..."}]}。' },
      { role: 'user', content: '目标模型：' + (getTargetModel() || '未选择') + '\n候选元数据：\n' + JSON.stringify(meta) + '\n请给出建议（json）。' }
    ];
    var raw = await callAI(msgs, { json: true }, { stepId: 'w10', kind: 'advice', title: '提示词库候选的 AI 建议' });
    if (raw == null) return null;
    var j = parseJsonLoose(raw);
    STATE.library.aiAdvice = (j && j.advice) ? String(j.advice) : String(raw);
    if (j && Array.isArray(j.perItem)) j.perItem.forEach(function (p) {
      var c = null; STATE.library.candidates.forEach(function (x) { if (x.title === (p && p.title)) c = x; });
      if (c) c.aiNote = 'AI 建议（仅供参考，不构成采纳/命中）：' + String((p && p.note) || '');
    });
    save(); render(); return STATE.library.aiAdvice;
  }
  /* 最终提示词编译：目标模型必选；只有用户采纳的候选才作参考，禁止套用原词 */
  async function compileFinalPrompt() {
    if (!getTargetModel()) throw new Error('请先在 w10 选择目标模型，再编译最终提示词');
    var req = buildRequest('w11', compileUserInput());
    var adopted = adoptedCandidates();
    var refNote = adopted.length
      ? '用户已裁决采纳为「写作参考」的候选（仅元数据/预览，非可直接套用原词；不得整段复制，只可参考其结构与写法）：\n'
        + adopted.map(function (c) { return '- ' + c.title + '｜' + c.category + '｜来源：' + (c.source_url || '无') + '｜版权未知 / 未独立复现'; }).join('\n')
      : '用户未采纳任何库候选（默认）。不得引入任何库原词或命中结论。';
    req.messages[0].content += '\n\n=== 库参考裁决 ===\n' + refNote
      + '\n最终提示词必须是本项目已确认内容的原创编译，不得把提示词库原词直接复制进结果，不得声称已检索到某条原词，不得编造模型规格。';
    var raw = await callAI(req.messages, { json: false }, { stepId: 'w11', kind: 'final', title: '最终视频提示词编译' });
    if (raw == null) return null;
    STATE.finalPrompt = String(raw); save(); render(); return STATE.finalPrompt;
  }
  function compileUserInput() {
    var L = ['请编译最终视频提示词，依据以下已确认的项目内容：'];
    workflow().forEach(function (w) {
      var s = STATE.steps[w.id];
      if (s && s.confirmed) L.push('【' + w.id + ' ' + w.name + '】\n' + String(s.data));
    });
    L.push('目标模型：' + (getTargetModel() || '未选择'));
    L.push('人物特征选项：' + JSON.stringify(STATE.options));
    return L.join('\n\n');
  }

  /* ------------------------------------------------------------------ *
   * 9. 导出（明确区分「浏览器下载」与「工作区落盘」，不假装已写盘）
   * ------------------------------------------------------------------ */
  function exportTxt() {
    var L = [];
    L.push('统一引导式提示词工作台 · 项目导出');
    L.push('项目：' + (STATE.project.name || '未命名'));
    L.push('剧情 / 文本：' + (STATE.project.script || '（未提供）'));
    L.push('目标模型：' + (getTargetModel() || '（未选择）'));
    L.push('提示词库：' + (STATE.library.mode === 'online' ? '本机服务在线' : '离线索引') + '；采纳为参考的候选：' + (adoptedCandidates().length || 0) + ' 条');
    L.push('');
    workflow().forEach(function (w) {
      var s = STATE.steps[w.id];
      L.push('=== ' + w.id + ' ' + w.name + ' [' + (s && s.confirmed ? '已确认' : (s && s.stale ? '过期' : '未完成')) + '] ===');
      L.push(s && s.data != null ? String(s.data) : '（无内容）');
      L.push('');
    });
    L.push('=== 最终提示词 ===');
    L.push(STATE.finalPrompt || '（尚未编译）');
    L.push('');
    L.push('[导出说明] 本文件由浏览器下载生成，不会自动写入工作区磁盘；如需落盘请启动本机服务 workspace_server.py。导出内容不含任何密钥。');
    return L.join('\n');
  }
  function exportPromptTxt() {
    return (STATE.finalPrompt || '（尚未编译最终提示词）')
      + '\n\n[导出说明] 由浏览器下载，未写入工作区磁盘；如需落盘请启动本机服务 workspace_server.py。';
  }
  function download(name, text, type) {
    toast2('已触发浏览器下载：' + name + '（未写入工作区磁盘；如需落盘请启动本机服务 workspace_server.py）');
    try {
      if (typeof Blob === 'undefined' || !URL || !URL.createObjectURL) return false;
      var blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob); a.download = name;
      if (document.body && document.body.appendChild) document.body.appendChild(a);
      if (a.click) a.click();
      setTimeout(function () { try { URL.revokeObjectURL(a.href); } catch (e) { } }, 300);
    } catch (e) { }
    return true;
  }
  function downloadJson() { return download('提示词工作台_项目.json', JSON.stringify(exportProject(), null, 2), 'application/json'); }
  function downloadPromptTxt() { return download('最终提示词.txt', exportPromptTxt(), 'text/plain;charset=utf-8'); }
  function downloadProjectTxt() { return download('提示词工作台_项目.txt', exportTxt(), 'text/plain;charset=utf-8'); }

  /* ------------------------------------------------------------------ *
   * 10. 渲染：三栏；所有文本用 textContent；无子页面、无 body class 互斥
   * ------------------------------------------------------------------ */
  function renderHeader() {
    var n = $('hdState'); if (!n) return;
    if (RT.busy) { n.textContent = '模型正在工作…'; n.className = 'hd-state busy'; }
    else if (RT.error) { n.textContent = RT.error; n.className = 'hd-state err'; }
    else if (RT.lastNotice) { n.textContent = RT.lastNotice; n.className = 'hd-state'; }
    else { n.textContent = '就绪 · 当前步骤 ' + STATE.activeStep; n.className = 'hd-state'; }
    var g = $('sGlobalState');
    if (g) { g.textContent = RT.error || (RT.busy ? '模型正在工作…' : ''); g.className = 'sa-state' + (RT.error ? ' err' : (RT.busy ? ' busy' : '')); if (g.hidden !== undefined) g.hidden = !(RT.error || RT.busy); }
  }
  function renderNav() {
    var nav = $('nav'); if (!nav) return; clear(nav);
    /* 第一入口：Skill 选型 */
    var b1 = mk('div', 'sec-title', '① 选择 Skill（第一入口）');
    app(nav, b1);
    var pick = mk('button', 'nav-skill-btn' + (STATE.view === 'skills' ? ' on' : ''), '');
    app(pick, mk('span', '', 'Skill 选型'));
    app(pick, mk('span', '', '已选 ' + skills().filter(function (s) { return isSkillOn(s.id); }).length + ' / ' + skills().length));
    pick.addEventListener('click', function () { setView('skills'); });
    app(nav, pick);
    /* 11 步导航 */
    app(nav, mk('div', 'sec-title', '② 工作流 · 11 步'));
    workflow().forEach(function (w, i) {
      var st = getStepStatus(w.id);
      var it = mk('button', 'step-item' + (STATE.activeStep === w.id && STATE.view === 'step' ? ' on' : ''), '');
      var dot = mk('span', 'step-dot' + (st.stale ? ' stale' : (st.confirmed ? ' ok' : (STATE.activeStep === w.id ? ' cur' : ''))), '');
      app(it, dot);
      app(it, mk('span', 'step-idx', 'w' + String(i + 1).padStart(2, '0')));
      app(it, mk('span', 'step-name', w.name));
      app(it, mk('span', 'mini-badge badge ' + (st.stale ? 'warn' : (st.confirmed ? 'ok' : 'mute')), st.stale ? '过期' : (st.confirmed ? '已确认' : '待办')));
      it.addEventListener('click', function () { navigate(w.id); });
      app(nav, it);
    });
  }
  function renderChips(host, stepId) {
    var acts = activeSkills(stepId);
    var box = mk('div', 'chips', '');
    acts.forEach(function (a) {
      var c = mk('span', 'chip' + (a.temp ? ' on' : ''), a.name + (a.temp ? '（临时加入）' : ''));
      var x = mk('button', 'x', '×'); x.title = '从当前步骤移除';
      x.addEventListener('click', function () { removeTempSkill(stepId, a.id); });
      app(c, x); app(box, c);
    });
    var add = mk('span', 'chip add', '+ 临时加 Skill');
    add.addEventListener('click', function () { setView('skills'); STATE.skillQuery = ''; render(); });
    app(box, add);
    app(host, box);
    app(host, mk('div', 'hint', '当前步骤生效的 Skill 以 chips 显示，可随时从资料库勾进来加入本步并重做；移除本步绑定也走这里。'));
  }
  function renderSkillPicker(host) {
    var card = mk('div', 'card', '');
    var h = mk('div', 'card-h', ''); app(card, h);
    app(h, mk('span', 'num', '①')); app(h, mk('span', '', '选择本次项目要用的 Skill'));
    app(card, mk('div', 'card-sub', '同一 Skill 的主文、references、raw 与补充导出算作一个选型，归到一起；可搜索、按分组折叠、展开看由哪些文件组成与摘要。'));
    app(card, mk('div', 'hint', '勾选 = 全局选型（决定项目启用哪些能力）；「加入当前步」= 把该 Skill 临时加入 ' + STATE.activeStep + ' 并立即重做本步。'));
    /* 首屏行动入口：把「怎么开始」放在最显眼处，避免用户要滚到 41 张卡片末尾才找得到 */
    var guide = mk('div', 'start-guide', '');
    app(guide, mk('div', 'start-title', '怎么用 · 三步'));
    app(guide, mk('div', 'start-line', '① 勾选本次要用的 Skill（已默认选好通用主线，可直接开始）'));
    app(guide, mk('div', 'start-line', '② 进入设计：导入剧情，AI 按 Skill 给出人物特征选项，你点选或用自己的话，API 转成专业描述词'));
    app(guide, mk('div', 'start-line', '③ 逐步推进 11 步；最后选目标模型、检索提示词库，由你决定哪些候选可作为参考'));
    var startRow = mk('div', 'start-row', '');
    app(startRow, btn('完成选型，进入设计 →', 'btn pri', function () { setView('step'); }));
    app(startRow, mk('span', 'start-count', '已选 ' + skills().filter(function (s) { return isSkillOn(s.id); }).length + ' / ' + skills().length + ' 个 Skill'));
    app(guide, startRow);
    app(card, guide);
    var bar = mk('div', 'filter-bar', '');
    var inp = mk('input', 'in', ''); inp.placeholder = '搜索名称 / 分组 / 摘要 / 标签'; inp.value = STATE.skillQuery;
    inp.addEventListener('change', function () { STATE.skillQuery = inp.value; render(); });
    app(bar, inp);
    app(bar, btn('搜索', 'btn sm', function () { STATE.skillQuery = inp.value; render(); }));
    app(bar, btn('全选', 'btn sm', function () { skills().forEach(function (s) { STATE.selectedSkills[s.id] = true; }); save(); render(); }));
    app(bar, btn('全不选', 'btn sm', function () { skills().forEach(function (s) { STATE.selectedSkills[s.id] = false; }); save(); render(); }));
    app(card, bar);
    var ids = searchSkills(STATE.skillQuery);
    skillGroups().forEach(function (g) {
      var items = g.items.filter(function (s) { return ids.indexOf(s.id) >= 0; });
      if (!items.length) return;
      var d = mk('details', 'grp', ''); if (STATE.groupOpen[g.group] !== false) d.open = true;
      var sum = mk('summary', '', ''); app(sum, mk('span', 'caret', '▶')); app(sum, mk('span', '', g.group)); app(sum, mk('span', 'n', items.length + ' 个选型'));
      sum.addEventListener('click', function () { STATE.groupOpen[g.group] = !(STATE.groupOpen[g.group] !== false); });
      app(d, sum);
      var body = mk('div', 'grp-body', '');
      items.forEach(function (s) {
        var row = mk('div', 'skill-row', '');
        var cb = mk('input', '', ''); cb.type = 'checkbox'; cb.checked = isSkillOn(s.id);
        cb.addEventListener('change', function () { toggleSkill(s.id); });
        app(row, cb);
        var main = mk('div', 'skill-main', '');
        var nm = mk('div', 'skill-name', s.name || s.id);
        nm.addEventListener('click', safe(function () { STATE.detailOpen[s.id] = !STATE.detailOpen[s.id]; render(); }));
        app(main, nm);
        app(main, mk('div', 'skill-sum', s.summary || '（无摘要）'));
        var files = Array.isArray(s.files) ? s.files : [];
        app(main, mk('div', 'skill-meta', (s.source || s.group || '') + ' · ' + files.length + ' 个文件 · ' + (s.hasFullText === false ? '无完整原文（仅摘录）' : '含完整原文')));
        (s.tags || []).forEach(function (t) { app(main, mk('span', 'tag', t)); });
        var inStep = activeSkillIds(STATE.activeStep).indexOf(s.id) >= 0;
        var join = btn(inStep ? '✓ 已在本步生效' : '+ 加入当前步（' + STATE.activeStep + '）',
          'btn sm' + (inStep ? ' ghost' : ''), function () {
            if (!inStep) { addTempSkill(STATE.activeStep, s.id); setView('step'); }
          });
        if (inStep) join.disabled = true;
        var joinRow = mk('div', 'btn-row', ''); app(joinRow, join); app(main, joinRow);
        if (STATE.detailOpen[s.id]) {
          var det = mk('div', 'skill-detail', '');
          app(det, mk('div', 'file', '由哪些文件组成（' + files.length + '）：'));
          files.forEach(function (f) { app(det, mk('div', 'file', '· ' + (typeof f === 'string' ? f : (f && (f.name || f.path)) || JSON.stringify(f)))); });
          if (s.hasFullText === false) app(det, mk('div', 'hint warn', '该 Skill 未提供完整原文，组装请求时只发摘录并会明确标注。'));
          if (typeof s.fullText === 'string' && s.fullText) app(det, mk('div', 'more', s.fullText.slice(0, 1200)));
          app(main, det);
        }
        app(row, main);
        app(body, row);
      });
      app(d, body); app(card, d);
    });
    if (!ids.length) app(card, mk('div', 'empty', '没有匹配的 Skill。'));
    var row2 = mk('div', 'btn-row', '');
    app(row2, btn('完成选型，进入设计 →', 'btn pri', function () { setView('step'); }));
    app(card, row2);
    app(host, card);
  }
  function renderDims(host) {
    var ds = dims();
    var card = mk('div', 'card', '');
    var h = mk('div', 'card-h', ''); app(h, mk('span', 'num', '②')); app(h, mk('span', '', 'AI 引导：人物特征选项')); app(card, h);
    app(card, mk('div', 'card-sub', 'AI 依据当前 Skill 与剧情给出需要描写的特征维度；可点选档位，也可切「用自己的话」由 API 把大白话转成专业描述词。'));
    if (!ds.length) app(card, mk('div', 'hint', '资料库未提供人物特征维度（characterDims）；仍可在下方自由输入交由 API 转写。'));
    ds.forEach(function (d) {
      var box = mk('div', 'dim', '');
      var hd = mk('div', 'dim-head', '');
      app(hd, mk('span', 'dim-name', d.name)); app(hd, mk('span', 'dim-hint', d.hint || ''));
      app(box, hd);
      var opts = mk('div', 'opts', '');
      (d.options || []).forEach(function (o) {
        var cur = getOption(d.id);
        var b = mk('button', 'opt' + (cur && cur.mode === 'option' && cur.value === o.value ? ' on' : ''), o.label);
        if (o.note) app(b, mk('span', 'note', o.note));
        b.addEventListener('click', function () { pickOption(d.id, o.value); });
        app(opts, b);
      });
      app(box, opts);
      var cur = getOption(d.id);
      var fw = mk('div', 'free-wrap', '');
      var ta = mk('textarea', 'in', ''); ta.placeholder = '用自己的话描写（大白话），点右侧按钮交给 API 转成专业描述词'; ta.rows = 2;
      ta.value = (cur && cur.freeText) || '';
      ta.addEventListener('input', function () { setFreeText(d.id, ta.value); });
      app(fw, ta);
      app(fw, btn('转成专业词', 'btn sm', function () { transcribe(d.id, ta.value).catch(function () { }); }));
      app(box, fw);
      if (cur && cur.professional) app(box, mk('div', 'pro-out', '专业描述词：' + cur.professional));
      app(card, box);
    });
    app(host, card);
  }
  function renderChat(host) {
    var card = mk('div', 'card', '');
    var h = mk('div', 'card-h', ''); app(h, mk('span', 'num', '✎')); app(h, mk('span', '', '与 API 自由交流')); app(card, h);
    app(card, mk('div', 'card-sub', '中间工作区可直接给模型发消息；模型返回一律以纯文本呈现，不渲染 HTML。'));
    var box = mk('div', 'chat-box', '');
    var log = mk('div', 'chat-log', '');
    if (!STATE.chat.length) app(log, mk('div', 'empty', '还没有对话。输入任意问题直接发给模型。'));
    STATE.chat.forEach(function (m) {
      var b = mk('div', 'msg ' + (m.role === 'user' ? 'user' : 'ai'), '');
      app(b, mk('span', 'who', m.role === 'user' ? '我' : 'AI'));
      app(b, mk('span', 'content', m.content));   /* textContent，HTML 只是纯文本 */
      app(log, b);
    });
    app(box, log);
    var cin = mk('div', 'chat-in', '');
    var ta = mk('textarea', 'in', ''); ta.placeholder = '给模型发消息…'; ta.id = 'chatInput';
    app(cin, ta);
    var send = btn('发送', 'btn pri chat-send', function () { sendChat(ta.value).catch(function () { }); ta.value = ''; });
    if (RT.busy) send.disabled = true;
    app(cin, send);
    app(box, cin); app(card, box); app(host, card);
  }
  function renderLibrary(host) {
    var card = mk('div', 'card', '');
    var h = mk('div', 'card-h', ''); app(h, mk('span', 'num', '③')); app(h, mk('span', '', '目标模型与提示词库参考')); app(card, h);
    app(card, mk('div', 'card-sub', '先选目标模型，再按模型检索对应提示词库；候选仅作参考，默认全部不采纳，采纳权完全在用户。绝不盲目相信或自动套用提示词。'));
    /* 目标模型选择（必选） */
    var mrow = mk('div', 'chips', '');
    models().forEach(function (m) {
      var b = mk('button', 'chip' + (STATE.targetModel === m.id ? ' on' : ''), m.name);
      b.addEventListener('click', function () { setTargetModel(m.id); });
      app(mrow, b);
    });
    app(card, mrow);
    if (!getTargetModel()) app(card, mk('div', 'hint warn', '尚未选择目标模型：w11 编译最终提示词前必须先选择。'));
    else app(card, mk('div', 'hint ok', '当前目标模型：' + (getTargetModelObj() ? getTargetModelObj().name : STATE.targetModel) + '（仅影响交付写作，不会替换文本 API 模型）'));
    /* 检索 */
    var bar = mk('div', 'filter-bar', '');
    var q = mk('input', 'in', ''); q.placeholder = '检索关键词（按模型过滤库索引）'; q.value = STATE.library.query;
    q.addEventListener('input', function () { STATE.library.query = q.value; });
    app(bar, q);
    app(bar, btn('检索提示词库', 'btn sm', function () { searchLibrary(q.value).catch(function () { }); }));
    app(bar, btn('让 AI 给建议', 'btn sm', function () { requestAiAdvice().catch(function () { }); }));
    app(card, bar);
    app(card, mk('div', 'hint ' + (STATE.library.mode === 'offline' ? 'risk' : 'info'), STATE.library.note || '尚未检索。'));
    if (STATE.library.aiAdvice) app(card, mk('div', 'cand-ai', 'AI 建议（仅供参考，不构成采纳/命中）：' + STATE.library.aiAdvice));
    if (!STATE.library.candidates.length) app(card, mk('div', 'empty', '没有候选。检索后在此逐条判断「是否采纳为参考」。'));
    STATE.library.candidates.forEach(function (c) {
      var d = mk('div', 'cand' + (c.adopted ? ' adopted' : ''), '');
      var top = mk('div', 'cand-top', '');
      app(top, mk('div', 'cand-title', c.title));
      app(top, mk('span', 'badge ' + (c.offline ? 'warn' : 'acc'), c.offline ? '离线索引' : '本机服务'));
      app(d, top);
      app(d, mk('div', 'cand-meta', [c.category, c.mode, c.model].filter(Boolean).join(' · ')));
      if (c.source_url) app(d, mk('div', 'cand-src', '来源：' + c.source_url));
      else app(d, mk('div', 'cand-src', '来源 URL：未提供'));
      if (c.description) app(d, mk('div', 'cand-desc', '原库说明（原作者声明，非本站核验）：' + c.description));
      if (c.promptPreview) app(d, mk('div', 'hint', '预览（元数据，非原词，不可直接套用）：' + c.promptPreview));
      var flags = mk('div', 'cand-flags', '');
      app(flags, mk('span', 'badge warn', c.copyright)); app(flags, mk('span', 'badge warn', c.verified));
      app(flags, mk('span', 'badge mute', c.hasFullText ? '已获取原词' : '无原词'));
      app(d, flags);
      app(d, mk('div', 'cand-risk', '风险提示：' + c.risk));
      app(d, mk('div', 'cand-ai', c.aiNote));
      var act = mk('div', 'cand-act', '');
      app(act, btn(c.adopted ? '✓ 已采纳为参考' : '采纳为参考', 'btn sm' + (c.adopted ? ' pri' : ''), function () { adoptCandidate(c.id, !c.adopted); }));
      app(act, btn('查看原词', 'btn sm', function () { showCandidate(c.id).catch(function () { }); }));
      app(act, mk('span', 'sp', ''));
      app(act, mk('span', 'hint', '默认不采纳；是否采纳由你判断'));
      app(d, act); app(card, d);
    });
    app(host, card);
  }
  function renderFinal(host) {
    var card = mk('div', 'card', '');
    var h = mk('div', 'card-h', ''); app(h, mk('span', 'num', '④')); app(h, mk('span', '', '最终提示词编译与交付')); app(card, h);
    if (!getTargetModel()) app(card, mk('div', 'hint warn', '必须先在 w10 选择目标模型，才能编译最终提示词。'));
    var row = mk('div', 'btn-row', '');
    var compileBtn = btn('编译最终提示词', 'btn pri gen-btn', function () { compileFinalPrompt().catch(function () { }); });
    if (RT.busy) compileBtn.disabled = true;
    app(row, compileBtn);
    app(row, btn('导出提示词 TXT', 'btn sm', function () { downloadPromptTxt(); }));
    app(card, row);
    app(card, mk('div', 'hint', '采纳为参考的候选：' + adoptedCandidates().length + ' 条；未采纳的候选不会进入最终提示词；禁止把库原词直接复制进结果。'));
    var out = mk('div', 'pro-out', STATE.finalPrompt || '（尚未编译）');
    app(card, out); app(host, card);
  }
  function renderStepWork(host) {
    var wf = stepById(STATE.activeStep) || workflow()[0];
    var card = mk('div', 'card', '');
    var hd = mk('div', 'step-head', '');
    app(hd, mk('span', 'badge acc', wf.id)); app(hd, mk('h2', '', wf.name));
    var st = getStepStatus(wf.id);
    app(hd, mk('span', 'badge ' + (st.stale ? 'warn' : (st.confirmed ? 'ok' : 'mute')), st.stale ? '下游已过期，需重做' : (st.confirmed ? '已确认' : '待确认')));
    app(card, hd);
    app(card, mk('div', 'step-aim', wf.aim || ''));
    renderChips(card, wf.id);
    /* 剧情导入（w01 / w03 通用） */
    if (wf.id === 'w01' || wf.id === 'w03') {
      app(card, mk('div', 'card-h', '导入剧情 / 文本'));
      var ta = mk('textarea', 'in tall', ''); ta.placeholder = wf.inputHint || '把剧情、人物小传或任意文本粘贴到这里'; ta.value = STATE.project.script;
      ta.addEventListener('input', function () { STATE.project.script = ta.value; save(); });
      app(card, ta);
      var r1 = mk('div', 'btn-row', '');
      app(r1, btn('AI 分析人物角色', 'btn sm', function () { analyzeScript(ta.value).catch(function () { }); }));
      app(card, r1);
      if (STATE.analysis) app(card, mk('div', 'state info', 'AI 人物分析：' + JSON.stringify(STATE.analysis)));
    }
    /* 通用：本步输入 + 用 AI 生成 */
    app(card, mk('div', 'card-h', '本步输入 / 生成'));
    var ta2 = mk('textarea', 'in', ''); ta2.placeholder = wf.inputHint || '补充本步要求，或留空让模型依据上下文生成'; ta2.value = STATE.drafts[wf.id] || '';
    ta2.addEventListener('input', function () { STATE.drafts[wf.id] = ta2.value; save(); });
    app(card, ta2);
    var r2 = mk('div', 'btn-row', '');
    var gen = btn('用当前 Skill 生成 / 重做本步', 'btn pri gen-btn', function () { generate(wf.id, ta2.value).catch(function () { }); });
    if (RT.busy) gen.disabled = true;
    app(r2, gen);
    app(r2, btn('确认本步', 'btn sm', function () { try { confirmStep(wf.id, ta2.value); } catch (e) { RT.error = classifyError(e); render(); } }));
    app(card, r2);
    if (getStep(wf.id) && getStep(wf.id).data != null && !st.confirmed) app(card, mk('div', 'hint', '已有生成结果（待确认）；上游改动会使其过期但旧内容保留。'));
    app(host, card);
    if (wf.id === 'w03') renderDims(host);
    if (wf.id === 'w10') renderLibrary(host);
    if (wf.id === 'w11') renderFinal(host);
    renderChat(host);
  }
  function renderWork() {
    var host = $('work'); if (!host) return; clear(host);
    if (RT.error) app(host, mk('div', 'state err', '错误：' + RT.error));
    if (RT.busy) app(host, mk('div', 'state busy', '模型正在工作，已锁定重复提交…'));
    if (STATE.view === 'skills') renderSkillPicker(host); else renderStepWork(host);
  }
  function renderContext() {
    var host = $('context'); if (!host) return; clear(host);
    app(host, mk('div', 'ctx-title', '项目上下文'));
    function kv(k, v) { var l = mk('div', 'ctx-kv', ''); app(l, mk('span', '', k)); app(l, mk('span', '', String(v))); app(host, l); }
    kv('项目', STATE.project.name || '未命名'); kv('当前步骤', STATE.activeStep + ' ' + ((stepById(STATE.activeStep) || {}).name || ''));
    kv('已选 Skill', skills().filter(function (s) { return isSkillOn(s.id); }).length + ' / ' + skills().length);
    kv('已确认步骤', workflow().filter(function (w) { return getStepStatus(w.id).confirmed; }).length + ' / 11');
    kv('目标模型', getTargetModel() || '未选择');
    kv('库模式', STATE.library.mode === 'online' ? '本机服务在线' : (STATE.library.mode === 'offline' ? '离线索引' : '未检索'));
    kv('采纳参考', adoptedCandidates().length + ' 条');
    app(host, mk('div', 'ctx-title', '剧情摘要'));
    app(host, mk('div', 'ctx-line', (STATE.project.script || '（未提供）').slice(0, 220)));
    app(host, mk('div', 'ctx-title', '当前步骤生效 Skill'));
    activeSkills(STATE.activeStep).forEach(function (a) { app(host, mk('div', 'ctx-line', '· ' + a.name + (a.temp ? '（临时）' : ''))); });
    if (!activeSkills(STATE.activeStep).length) app(host, mk('div', 'hint', '本步未启用 Skill。'));
    app(host, mk('div', 'ctx-title', '最近对话'));
    var recent = STATE.chat.slice(-4);
    if (!recent.length) app(host, mk('div', 'hint', '暂无对话。'));
    recent.forEach(function (m) { var b = mk('div', 'mini-msg', ''); app(b, mk('span', 'who', (m.role === 'user' ? '我：' : 'AI：'))); app(b, mk('span', '', m.content)); app(host, b); });
    app(host, mk('div', 'ctx-title', '状态'));
    app(host, mk('div', 'hint', RT.busy ? '生成中（防重复提交已开启）' : '就绪；错误会在此分类显示，异常不静默。'));
    app(host, mk('div', 'hint', '本机服务未启动 / file:// 下 CORS 失败时，提示词库自动降级为离线元数据索引（仅初筛、无原词）。'));
  }
  /* 引擎面板的说明文案沿用旧语境（「6 份 Skill 原文 / V1–V5 差异矩阵」），
     与新工作台「按当前步骤只发相关 Skill」矛盾。这里不改动引擎源码、不包装 stageApi，
     只在用户点开面板后用 textContent 修正这一句说明，避免误导。 */
  function fixApiPanelCopy() {
    try {
      if (!document.querySelector) return;
      var sub = document.querySelector('#sApi .sa-sub');
      if (sub) sub.textContent = '沿用旧文本 Responses API 引擎（源码未改动）。本工作台按「当前步骤生效的 Skill」组装 instructions，只发相关原文，不把整个资料库塞进上下文；不生图、不建项目、不改连接配置。密钥只发给你填写的接口地址，不写进导出文件。';
    } catch (e) { }
  }
  function render() {
    renderHeader(); renderNav(); renderWork(); renderContext();
    var gb = $('sBtnApi');
    if (gb && !gb.__bound) {
      gb.__bound = true;
      gb.addEventListener('click', function () {
        if (typeof window.stageApi === 'function') window.stageApi();
        fixApiPanelCopy();
      });
    }
  }

  /* ------------------------------------------------------------------ *
   * 11. 启动：绑定顶栏工具，加载本地状态，渲染
   * ------------------------------------------------------------------ */
  function init() {
    function bind(id, fn) { var e = $(id); if (e && !e.__bound) { e.__bound = true; e.addEventListener('click', fn); } }
    bind('btnExportJson', function () { downloadJson(); });
    bind('btnExportTxt', function () { downloadProjectTxt(); });
    bind('btnExportPrompt', function () { downloadPromptTxt(); });
    bind('btnImport', function () { var box = $('importBox'); if (box) box.hidden = !box.hidden; });
    bind('btnImportOk', function () {
      var ta = $('importText');
      try { importProject(ta ? ta.value : ''); toast2('项目已导入。'); var b = $('importBox'); if (b) b.hidden = true; }
      catch (e) { RT.error = classifyError(e); render(); }
    });
    bind('btnReset', function () { reset(); toast2('已重置项目。'); });
    try { load(); } catch (e) { }
    render();
    if (typeof window.stageSaveApi === 'function') { try { window.stageSaveApi(true); } catch (e) { } }
    if (typeof window.apiDot === 'function') { try { window.apiDot(); } catch (e) { } }
    return true;
  }

  /* ------------------------------------------------------------------ *
   * 12. 暴露给离线回归与界面调用的公共 API
   * ------------------------------------------------------------------ */
  window.appUI = {
    init: init, render: render,
    getState: getState, getRuntime: getRuntime, getProject: getProject, reset: reset,
    skills: skills, skillGroups: skillGroups, skillDetail: skillDetail, searchSkills: searchSkills,
    isSkillOn: isSkillOn, toggleSkill: toggleSkill,
    activeSkillIds: activeSkillIds, activeSkills: activeSkills, addTempSkill: addTempSkill, removeTempSkill: removeTempSkill,
    workflow: workflow, stepById: stepById, navigate: navigate, currentStep: currentStep,
    setView: setView, getView: getView, confirmStep: confirmStep, editStep: editStep,
    setStepDraft: setStepDraft, getStep: getStep, isStale: isStale, getStepStatus: getStepStatus,
    dims: dims, pickOption: pickOption, getOption: getOption, setFreeText: setFreeText,
    buildRequest: buildRequest, buildMessages: buildMessages, TASK_RULES: TASK_RULES,
    callAI: callAI, classifyError: classifyError, parseJsonLoose: parseJsonLoose,
    analyzeScript: analyzeScript, transcribe: transcribe, sendChat: sendChat, generate: generate,
    models: models, setTargetModel: setTargetModel, getTargetModel: getTargetModel, getTargetModelObj: getTargetModelObj,
    searchLibrary: searchLibrary, showCandidate: showCandidate, requestAiAdvice: requestAiAdvice,
    adoptCandidate: adoptCandidate, adoptedCandidates: adoptedCandidates, library: library,
    compileFinalPrompt: compileFinalPrompt,
    exportProject: exportProject, exportTxt: exportTxt, exportPromptTxt: exportPromptTxt,
    importProject: importProject, save: save, load: load, applyAiResult: applyAiResult,
    emitProgress: emitProgress,
    downloadJson: downloadJson, downloadPromptTxt: downloadPromptTxt, downloadProjectTxt: downloadProjectTxt
  };

  /* 自动启动（file:// 直接打开可用；就绪或测试环境立即 boot） */
  function boot() {
    try { init(); }
    catch (e) { RT.error = classifyError(e); try { renderHeader(); } catch (_) { } }
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading' && document.addEventListener) document.addEventListener('DOMContentLoaded', boot);
    else boot();
  }
})();
