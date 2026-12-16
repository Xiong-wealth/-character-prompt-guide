/* =====================================================================
   AI 引导模块 · 让「导演选角」Skill 由模型执行，而不是由正则假装理解
   - 只调用文本对话接口（OpenAI Responses API）；严禁生成图片、创建项目
   - Skill 原文内嵌为 SKILL_DOCS，作为 system prompt 的真实来源
   - 语义判断交给模型；字面装配、受保护展示块、禁词检查仍由本程序执行
   - 主交付 index.html 仍是唯一运行所需文件，本文件仅为可维护源码
   ===================================================================== */
var SKILL_DOCS = __SKILL_DOCS__;
var AI_SAMPLE_RESULT = __SAMPLE_RESULT__;
var AI_FLOW_HTML = __FLOW_HTML__;

var AI_PRESETS = [
  {n:'自定义', b:'', m:''},
  {n:'OpenAI', b:'https://api.openai.com/v1', m:'gpt-4o-mini'},
  {n:'DeepSeek', b:'https://api.deepseek.com/v1', m:'deepseek-chat'},
  {n:'通义千问（百炼）', b:'https://dashscope.aliyuncs.com/compatible-mode/v1', m:'qwen-plus'},
  {n:'智谱 GLM', b:'https://open.bigmodel.cn/api/paas/v4', m:'glm-4-flash'},
  {n:'Moonshot Kimi', b:'https://api.moonshot.cn/v1', m:'moonshot-v1-8k'},
  {n:'硅基流动', b:'https://api.siliconflow.cn/v1', m:'Qwen/Qwen2.5-14B-Instruct'},
  {n:'Ollama（本机）', b:'http://127.0.0.1:11434/v1', m:'qwen2.5'}
];
var CTX_MAP = {
  story:      ['main','exploration','variation'],
  style:      ['main','exploration','lexicon'],
  variants:   ['main','variation','face','prompt']
};
var AI_CFG = {mode:'bridge', base:'https://api.openai.com/v1', key:'', model:'gpt-4o-mini',
              proxy:'http://127.0.0.1:8765', ctx:'standard', temp:0.4, timeout:120,
              json:false, rememberKey:false};
var AI_ANCHORS = null, AI_PROPOSALS = [], AI_BUSY = false, AI_LAST_STORY = '';
var VAR_ACTIVE = null;
var AI_APPLIED = -1;          // 已自动／手动采用的提案序号，-1 表示未采用
var AI_HIDE_ENTRY = false;    // 是否隐藏顶栏「AI 与数据」入口

/* ---------- 配置持久化：密钥默认只存内存 ---------- */
function aiLoadCfg(){
  try{
    var x=JSON.parse(localStorage.getItem('flova-ai-cfg-v1')||'null');
    if(x){ Object.keys(AI_CFG).forEach(function(k){ if(x[k]!==undefined)AI_CFG[k]=x[k]; }); }
  }catch(e){}
  if(!AI_CFG.rememberKey)AI_CFG.key='';
}
function aiSaveCfg(){
  try{
    var x={}; Object.keys(AI_CFG).forEach(function(k){x[k]=AI_CFG[k];});
    if(!AI_CFG.rememberKey)x.key='';
    localStorage.setItem('flova-ai-cfg-v1',JSON.stringify(x));
  }catch(e){}
}
function aiUpdateBadge(){
  var el=document.getElementById('aiBadge'); if(!el)return;
  var ready=AI_CFG.mode==='bridge'||AI_CFG.mode==='proxy'||!!AI_CFG.key;
  el.className='ai-badge'+(AI_BUSY?' busy':(ready?' on':''));
  el.textContent=AI_BUSY?'AI 请求中…':(AI_CFG.mode==='bridge'?'AI · 我来跑（任务包）'
    :(AI_CFG.mode==='proxy'?'AI · 本地代理':(AI_CFG.key?'AI 已配置':'AI 未配置 · 点此进设置')));
}

/* =====================================================================
   子页面路由：单文件 + hash，刷新与浏览器前进/后退都能保持
   #/guide 工作台 | #/result 结果与五版 | #/ai AI 与数据 | #/flow 完整流程 | #/method 方法论
   ===================================================================== */
var AI_PAGES = ['guide','result','ai','flow','method','dotmap'];
var AI_PAGE = 'guide';
var AI_TABS = {guide:'tabWiz',result:'tabOut',ai:'tabAI',flow:'tabFlow',method:'tabMet',dotmap:'tabDot'};
var AI_NAV_LOCK = false;

function aiNav(page, noHash){
  if(AI_PAGES.indexOf(page)<0)page = 'guide';
  AI_PAGE = page;
  var inWiz = (page==='guide'||page==='result'||page==='method');
  /* render() 会用 CURVIEW 决定哪一步 .step 显示，这里必须同步 */
  try{ CURVIEW = page==='guide'?'wiz':(page==='result'?'out':'met'); }catch(e){}
  var wiz=document.getElementById('viewWiz'); if(wiz)wiz.classList.toggle('hidden',!inWiz);
  var va=document.getElementById('viewAI');  if(va)va.classList.toggle('hidden',page!=='ai');
  var vf=document.getElementById('viewFlow');if(vf)vf.classList.toggle('hidden',page!=='flow');
  var vd=document.getElementById('viewDot'); if(vd)vd.classList.toggle('hidden',page!=='dotmap');
  var sp=document.getElementById('stepper'); if(sp)sp.classList.toggle('hidden',page!=='guide');
  document.querySelectorAll('.step').forEach(function(el){el.classList.remove('on');});
  if(page==='guide'){
    var cur=document.querySelector('.step[data-step="'+S.step+'"]'); if(cur)cur.classList.add('on');
  }
  var oc=document.getElementById('outCard'); if(oc)oc.classList.toggle('hidden',page!=='result');
  var mc=document.getElementById('metCard'); if(mc)mc.classList.toggle('hidden',page!=='method');
  var ft=document.querySelector('footer');  if(ft)ft.classList.toggle('hidden',page!=='guide');
  var app=document.getElementById('app');    if(app)app.classList.toggle('wide',!inWiz||page==='method'||page==='dotmap');
  Object.keys(AI_TABS).forEach(function(k){
    var e=document.getElementById(AI_TABS[k]); if(e)e.classList.toggle('on',k===page);
  });
  if(!noHash){
    var h='#/'+page;
    if(location.hash!==h){AI_NAV_LOCK=true;location.hash=h;setTimeout(function(){AI_NAV_LOCK=false;},90);}
  }
  try{localStorage.setItem('flova-ai-page',page);}catch(e){}
  window.scrollTo({top:0,behavior:'smooth'});
}
window.addEventListener('hashchange',function(){
  if(AI_NAV_LOCK)return;
  var p=String(location.hash||'').replace(/^#\/?/,'').split(/[?&]/)[0];
  if(AI_PAGES.indexOf(p)>=0)aiNav(p,true);
});
/* 主脚本内的 switchView('wiz'/'out'/'met') 全部映射到子页面，不破坏原调用点 */
var AI_ORIG_switchView = window.switchView;
window.switchView = function(v){
  var p = ({wiz:'guide',out:'result',met:'method'})[v] || v;
  if(AI_PAGES.indexOf(p)>=0){aiNav(p);return;}
  return AI_ORIG_switchView ? AI_ORIG_switchView.apply(this,arguments) : undefined;
};
function aiToggleHideEntry(){
  AI_HIDE_ENTRY=!AI_HIDE_ENTRY;
  try{localStorage.setItem('flova-ai-hide-entry',AI_HIDE_ENTRY?'1':'0');}catch(e){}
  var t=document.getElementById('tabAI'); if(t)t.style.display=AI_HIDE_ENTRY?'none':'';
  var cb=document.getElementById('aiHideEntry'); if(cb)cb.checked=AI_HIDE_ENTRY;
  toast(AI_HIDE_ENTRY?'已隐藏顶栏入口；右上角状态徽标仍可进入':'已恢复顶栏「AI 与数据」入口');
}

/* ---------- 独立子页：完整流程（内容由《完整流程.md》构建时注入） ---------- */
var AI_FLOW_LEAD = ''
+'<div class="pg-lead"><div class="crumb">子页面 · 不占用工作台</div>'
+'<h2>完整流程</h2>'
+'<p>从放故事到拿到五段提示词的全链路，逐阶段写清「在哪操作 / 得到什么 / 对应哪条 Skill 条款」。平时不用看，需要时从顶栏进来即可。</p>'
+'<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">'
+'<button class="mini" onclick="aiNav(\'guide\')">← 回工作台</button>'
+'<button class="mini" onclick="aiNav(\'result\')">看结果与五版 →</button></div></div>';
var AI_FLOW_CARD = ''
+'<section class="card ai-flow" id="aiFlowCard">'
+'<div class="ai-flow-head"><div><h2>从故事到五版提示词 <span class="src">仅本页可见</span></h2>'
+'<p class="sub">按「导演选角」Skill 原文的执行顺序编排：每一步写清在哪操作、得到什么、需要你确认什么，以及本次 Titan Habitat 的实际执行记录。</p></div>'
+'<div class="ai-flow-act"><button type="button" class="mini" onclick="aiCopyFlow()">复制全文</button>'
+'<button type="button" class="mini" id="aiFlowToggle" onclick="aiToggleFlow()">收起正文</button></div></div>'
+'<div class="ai-flow-body" id="aiFlowBody"></div>'
+'</section>';
function aiToggleFlow(){
  var b=document.getElementById('aiFlowBody'); if(!b)return;
  var hidden=b.classList.toggle('hidden');
  var t=document.getElementById('aiFlowToggle'); if(t)t.textContent=hidden?'展开正文':'收起正文';
  try{localStorage.setItem('flova-ai-flow-open',hidden?'0':'1');}catch(e){}
}
function aiCopyFlow(){
  var b=document.getElementById('aiFlowBody'); if(!b)return;
  var t=document.createElement('textarea');
  t.value=b.innerText||b.textContent||'';
  t.style.cssText='position:fixed;left:-9999px;top:0';
  document.body.appendChild(t); t.select();
  var ok=false; try{ok=document.execCommand('copy');}catch(e){}
  document.body.removeChild(t);
  toast(ok?'流程全文已复制':'请展开流程后手动选中复制');
}

/* ---------- 独立子页：AI 连接与数据 ---------- */
var AI_SETUP_LEAD = ''
+'<div class="pg-lead"><div class="crumb">子页面 · 不占用工作台</div>'
+'<h2>AI 与数据</h2>'
+'<p>放故事、导出任务包、导入跑完的结果、配置直连／代理，都只在这一页。默认工作台不再显示这一大块。导入结果后程序会<b>自动填好五层定位并直接展开五版候选</b>，不需要再逐个选标签。</p>'
+'<div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap">'
+'<button class="mini" onclick="aiNav(\'guide\')">← 回工作台</button>'
+'<button class="mini" onclick="aiNav(\'result\')">看结果与五版 →</button>'
+'<button class="mini" onclick="aiNav(\'flow\')">看完整流程</button></div></div>';
var AI_SETUP_HTML = ''
+'<section class="card ai-setup" id="aiSetupCard">'
+'<div class="ai-setup-head"><div><h2>AI 连接设置 <span class="src">独立子页 · 可收起 · 无需密钥也能用</span></h2>'
+'<p class="sub">这个页面本身不会理解故事。把「导演选角」Skill 原文交给模型执行，由模型做故事分层、风格提案与五版候选设计；程序仍只输出提示词，<b>不生成任何图片</b>。</p>'
+'<label class="ck" style="margin-top:6px"><input type="checkbox" id="aiHideEntry" onclick="aiToggleHideEntry()"><span>隐藏顶栏「AI 与数据」入口（右上角状态徽标仍可进入本页）</span></label></div>'
+'<button class="mini" id="aiSetupToggle" onclick="aiToggleSetup()">收起设置</button></div>'
+'<div id="aiSetupBody">'
+'<div class="ai-story" id="aiStoryBox">'
+'<div class="ai-story-hd"><div><b>① 你的故事放这里</b> <span class="ai-must">必填 · 导出任务包会带上</span>'
+'<div class="ai-story-tip">小说片段、剧本、人物设定或一句话梗概都行。这里和下方第 ① 步「把故事放进来」是同一份内容，任意一处填写都会同步。<b>下面那个「结果 JSON」框不是填故事的地方。</b></div></div>'
+'<button type="button" class="mini" onclick="aiGoStory()">去第 ① 步填写 ↓</button></div>'
+'<textarea id="aiStory" placeholder="例：民国三十年的上海，一个在电报局做译电员的年轻女人，白天抄报文，夜里替人递消息……" oninput="aiStoryInput()"></textarea>'
+'<div class="ai-story-ft"><span id="aiStoryCount">0 字</span><span>填好后点「② 导出任务包」，把内容发给我，我按 Skill 原文跑完再给你结果。</span></div>'
+'</div>'
+'<div class="ai-sec"><b>运行边界：</b> Skill 原文里所有「生成图片 / 批量生成 / 消耗额度 / 请求许可」的条款，一律解释为「产出提示词文本」，不执行、不创建 Flova 项目、不代替你确认。你给的 <code>flova_sk_</code> 是 Flova agent 密钥，不能当 LLM API 用。</div>'
+'<details class="ai-diff" id="aiDiffBox"><summary>「我让 AI 跑的 JSON」和「自己逐项填」到底差在哪？<span class="src">点开看对照</span></summary>'
+'<table><tr><th style="width:120px">环节</th><th>自己逐项填（手动模式）</th><th>导入我跑完的 JSON</th></tr>'
+'<tr><td><b>谁做语义判断</b></td><td>没有人。程序只有官方词库与正则线索检出，不会读故事。</td><td>模型按任务包内嵌的 6 份 Skill 原文，做 A/B/C 三栏分层、2–3 套视觉提案、V1–V5 强差异设计。</td></tr>'
+'<tr><td><b>五层定位</b></td><td>你在工作台第 ② 步逐个下拉框点选地域、媒介、题材、基调、气质、立场、剧种。</td><td><b>导入时自动把首选提案写回全部定位字段</b>，下拉框直接有值，不用重选；另 2 套备选可一键切换。</td></tr>'
+'<tr><td><b>面部与五版</b></td><td>第 ④ 步手选结构卡；五版由程序内置规则矩阵生成。</td><td>结果里的 6×5 差异矩阵与每版骨相／眉眼／鼻唇词，导入即展开为 5 段各自完整的提示词，可直接复制。</td></tr>'
+'<tr><td><b>固定风格词 / 四视块 / 禁词体检</b></td><td>程序装配、程序检查。</td><td><b>仍是程序装配</b>。模型只给语义判断，不许改写官方字面条款。</td></tr>'
+'<tr><td><b>生成图片</b></td><td>不生成。</td><td>不生成，也不创建 Flova 项目、不消耗额度。</td></tr>'
+'</table>'
+'<p class="note" style="margin:10px 0 0"><b>之前为什么导入后还要手选标签：</b>旧版只把结果填进了展示区，没有写回向导状态，是我的实现缺陷；现在已修复为自动回填。仍需你确认的只有三件事：核心角色假设、地域与媒介、造型假设——因为原文没写，Skill 禁止模型替你定案。</p>'
+'</details>'
+'<h3>选一种运行方式 <span class="src">点一下切换，对应设置项就在下面</span></h3>'
+'<div class="ai-modes">'
+'<button type="button" class="ai-mode" id="aiMBridge" onclick="aiSetMode(\'bridge\')"><b>① 我帮你跑 · 无需密钥</b><span>填故事 → 导出任务包 → 交给 AI → 导入结果</span></button>'
+'<button type="button" class="ai-mode" id="aiMDirect" onclick="aiSetMode(\'direct\')"><b>② 浏览器直连</b><span>填 API 地址、密钥、模型名，页面直接请求</span></button>'
+'<button type="button" class="ai-mode" id="aiMProxy" onclick="aiSetMode(\'proxy\')"><b>③ 本地代理</b><span>密钥由 proxy.py 保管，不进浏览器</span></button>'
+'</div>'
+'<select id="aiMode" style="display:none"><option value="bridge">bridge</option><option value="direct">direct</option><option value="proxy">proxy</option></select>'
+'<div id="aiBridgeBox" style="display:none">'
+'<div class="ai-sec"><b>不需要任何 API key。四步：</b>① 在最上方「你的故事放这里」填故事 → ② 点「导出任务包」→ ③ 把生成的 JSON 发给我（WorkBuddy 可直接读文件，也可把故事直接贴在对话里）→ ④ 拿到 <code>flova-ai-result.json</code> 后用下面的按钮导入，界面即刻回填。</div>'
+'<div style="display:flex;gap:8px;flex-wrap:wrap">'
+'<button class="btn pri ai-run" onclick="aiExportTask()">② 导出任务包（交给 AI）</button>'
+'<button class="btn ai-run" onclick="aiPickFile()">④ 导入 AI 结果文件…</button>'
+'<button class="btn" onclick="aiLoadSample()" id="aiSampleBtn">载入跑好的结果</button>'
+'</div>'
+'<div class="ai-taskout hidden" id="aiTaskOut">'
+'<div class="ai-taskout-hd"><b>任务包已生成</b><span id="aiTaskMeta"></span><button type="button" class="mini" onclick="aiCopyTask()">复制全部</button></div>'
+'<p class="note" style="margin:4px 0 6px">若浏览器没有弹出下载（预览面板常会拦截），直接全选复制下面内容发给我即可；或干脆把故事原文贴进对话，我按同样流程跑。</p>'
+'<textarea id="aiTaskText" readonly></textarea>'
+'</div>'
+'<p class="note" id="aiSampleNote" style="margin:8px 0 0"></p>'
+'<div class="ai-paste"><label class="ai-fld">④ 粘贴 AI 跑完的结果 JSON <span class="ai-no">这里不是填故事的地方</span></label>'
+'<textarea id="aiPaste" oninput="aiPasteCheck()" placeholder="把 flova-ai-result.json 的内容整段粘贴到这里（以 { 开头，是 JSON，不是故事正文）"></textarea>'
+'<div class="ai-paste-state" id="aiPasteState">把结果 JSON 整段粘进来，下面会先告诉你它是什么、能不能导入；粘完记得点「④ 导入粘贴的结果」。</div>'
+'<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px">'
+'<button class="btn pri ai-run" id="aiPasteBtn" onclick="aiImportPaste()">④ 导入粘贴的结果 →</button>'
+'<button class="btn" onclick="aiPasteAsStory()">把这段当故事填入</button>'
+'<button class="btn" onclick="aiCopyPaste()">复制这段内容</button>'
+'</div>'
+'<div class="ai-story-ft"><span>故事请填最上方 ①；这个框只收我跑完返回的结果。</span></div></div>'
+'<div class="ai-next hidden" id="aiNextCard"></div>'
+'<input type="file" id="aiFile" accept=".json,application/json" style="display:none" onchange="aiFilePicked(event)">'
+'</div>'
+'<div id="aiDirectBox" style="display:none">'
+'<div class="ai-row" style="margin-bottom:10px"><div><label class="ai-fld">常用服务预设</label><select id="aiPreset" onchange="aiApplyPreset()"></select></div><div></div></div>'
+'<div class="ai-row" style="margin-top:10px">'
+'<div><label class="ai-fld">API Base URL（到 /v1 为止）</label><input type="text" id="aiBase" placeholder="https://api.openai.com/v1"></div>'
+'<div><label class="ai-fld">模型名</label><input type="text" id="aiModel" placeholder="gpt-4o-mini"></div>'
+'</div>'
+'<div style="margin-top:10px"><label class="ai-fld">API Key</label><input type="password" id="aiKey" placeholder="sk-…（默认只存内存，刷新即失效）" autocomplete="off"></div>'
+'<label class="ck"><input type="checkbox" id="aiRememberKey"><span>在本机记住密钥（写入浏览器 localStorage；公用电脑请勿勾选）</span></label>'
+'</div>'
+'<div id="aiProxyBox" style="display:none">'
+'<div style="margin-top:10px"><label class="ai-fld">本地代理地址</label><input type="text" id="aiProxy" placeholder="http://127.0.0.1:8765"></div>'
+'<div class="ai-sec warn"><b>代理模式：</b>先运行同目录的 <code>proxy.py</code>，它会从环境变量读取密钥并转发请求。浏览器完全接触不到密钥，也不受跨域限制。模型名与上下文强度仍由本页设置传给代理。</div>'
+'</div>'
+'<h3>生成参数 <span class="src">直连 / 代理模式生效，任务包模式不需要</span></h3>'
+'<div class="ai-row">'
+'<div><label class="ai-fld">Skill 上下文强度</label><select id="aiCtx"><option value="standard">标准 · 按任务只发相关文档（省 token）</option><option value="full">完整 · 6 份原文全发（最贴合，最贵）</option><option value="minimal">精简 · 只发主文（最省）</option></select></div>'
+'<div><label class="ai-fld">温度（0–1）</label><input type="number" id="aiTemp" min="0" max="1" step="0.1" value="0.4"></div>'
+'</div>'
+'<div class="ai-row" style="margin-top:10px">'
+'<div><label class="ai-fld">超时（秒）</label><input type="number" id="aiTimeout" min="20" max="600" step="10" value="120"></div>'
+'<div style="display:flex;align-items:flex-end;padding-bottom:6px"><label class="ck" style="margin:0"><input type="checkbox" id="aiJson"><span>强制 JSON 输出（模型不支持时请关闭）</span></label></div>'
+'</div>'
+'<div class="ai-log" id="aiLog"></div>'
+'<div class="ai-foot">'
+'<button class="btn pri" onclick="aiSaveFromForm()">保存设置</button>'
+'<button class="btn" onclick="aiTest()">测试连接（直连 / 代理）</button>'
+'<button class="btn" onclick="aiClearAI()">清除 AI 结果</button>'
+'<span style="flex:1"></span><span style="font-size:11px;color:var(--faint)">设置保存在本机，密钥默认不落盘</span>'
+'</div>'
+'</div></section>';

function aiOpenSettings(){
  aiNav('ai');
  var card=document.getElementById('aiSetupCard');
  if(card){card.classList.remove('collapsed');var tg=document.getElementById('aiSetupToggle');if(tg)tg.textContent='收起设置';}
  aiFillForm();
}
function aiCloseSettings(){
  var card=document.getElementById('aiSetupCard');
  if(card){card.classList.add('collapsed');var tg=document.getElementById('aiSetupToggle');if(tg)tg.textContent='展开设置';}
}
function aiToggleSetup(){
  var card=document.getElementById('aiSetupCard'); if(!card)return;
  var c=card.classList.toggle('collapsed');
  var tg=document.getElementById('aiSetupToggle');if(tg)tg.textContent=c?'展开设置':'收起设置';
  try{localStorage.setItem('flova-ai-setup-collapsed',c?'1':'0');}catch(e){}
}
function aiSetMode(m){
  AI_CFG.mode=m;
  var sel=document.getElementById('aiMode'); if(sel)sel.value=m;
  aiModeUI(); aiUpdateBadge(); aiSaveCfg();
  aiLog(m==='bridge'
    ? '任务包模式：无需密钥。点「导出任务包」交给 AI，拿到 flova-ai-result.json 后导入即可。'
    : '已切换到'+(m==='direct'?'浏览器直连':'本地代理')+'，填好下方设置后点「保存设置」。');
}
function aiModeUI(){
  var sel=document.getElementById('aiMode');
  var m=(sel&&sel.value)||AI_CFG.mode;
  ['bridge','direct','proxy'].forEach(function(k){
    var K=k.charAt(0).toUpperCase()+k.slice(1);
    var box=document.getElementById('ai'+K+'Box'); if(box)box.style.display=m===k?'':'none';
    var btn=document.getElementById('aiM'+K); if(btn)btn.classList.toggle('on',m===k);
  });
}
function aiFillForm(){
  var p=document.getElementById('aiPreset');
  if(p&&!p.options.length)p.innerHTML=AI_PRESETS.map(function(x,i){return '<option value="'+i+'">'+esc(x.n)+'</option>';}).join('');
  var map={aiMode:AI_CFG.mode,aiBase:AI_CFG.base,aiKey:AI_CFG.key,aiModel:AI_CFG.model,
           aiProxy:AI_CFG.proxy,aiCtx:AI_CFG.ctx,aiTemp:AI_CFG.temp,aiTimeout:AI_CFG.timeout};
  Object.keys(map).forEach(function(id){var e=document.getElementById(id);if(e)e.value=map[id];});
  var j=document.getElementById('aiJson');if(j)j.checked=!!AI_CFG.json;
  var r=document.getElementById('aiRememberKey');if(r)r.checked=!!AI_CFG.rememberKey;
  aiModeUI(); aiLog('');
}
function aiApplyPreset(){
  var x=AI_PRESETS[+document.getElementById('aiPreset').value];
  if(!x||!x.b)return;
  document.getElementById('aiBase').value=x.b;
  document.getElementById('aiModel').value=x.m;
  aiLog('已填入 '+x.n+' 的地址与默认模型；密钥仍需你手动填写。');
}
function aiLog(s,err){ var e=document.getElementById('aiLog'); if(e){e.textContent=s||'';e.className='ai-log'+(err?' err':'');} }
function aiSaveFromForm(){
  AI_CFG.mode=document.getElementById('aiMode').value;
  AI_CFG.base=document.getElementById('aiBase').value.trim().replace(/\/+$/,'');
  AI_CFG.key=document.getElementById('aiKey').value.trim();
  AI_CFG.model=document.getElementById('aiModel').value.trim();
  AI_CFG.proxy=document.getElementById('aiProxy').value.trim().replace(/\/+$/,'');
  AI_CFG.ctx=document.getElementById('aiCtx').value;
  AI_CFG.temp=Math.max(0,Math.min(1,parseFloat(document.getElementById('aiTemp').value)||0.4));
  AI_CFG.timeout=Math.max(20,parseInt(document.getElementById('aiTimeout').value,10)||120);
  AI_CFG.json=document.getElementById('aiJson').checked;
  AI_CFG.rememberKey=document.getElementById('aiRememberKey').checked;
  aiSaveCfg(); aiUpdateBadge();
  aiLog('已保存。'+(AI_CFG.mode==='proxy'?'代理模式，密钥由 proxy.py 持有。':(AI_CFG.rememberKey?'密钥已写入本机 localStorage。':'密钥仅存内存，刷新页面后需重新填写。')));
  toast('AI 设置已保存');
}
function aiReady(){
  if(AI_CFG.mode==='bridge'){ aiOpenSettings(); toast('任务包模式无需API：导出任务包 → 交给AI → 导入结果'); return false; }
  if(AI_CFG.mode==='proxy'){ if(!AI_CFG.proxy){aiOpenSettings();toast('请填本地代理地址');return false;} return true; }
  if(!AI_CFG.base||!AI_CFG.key||!AI_CFG.model){ aiOpenSettings(); toast('请填 Base URL、API Key 与模型名'); return false; }
  return true;
}

/* ---------- 调用层 ---------- */
function aiEndpoint(){
  return (AI_CFG.mode==='proxy'?AI_CFG.proxy:AI_CFG.base)+'/chat/completions';
}
async function aiChat(messages,opts){
  opts=opts||{};
  var headers={'Content-Type':'application/json'};
  if(AI_CFG.mode==='direct')headers['Authorization']='Bearer '+AI_CFG.key;
  var body={model:AI_CFG.model,messages:messages,temperature:AI_CFG.temp};
  if(opts.json&&AI_CFG.json)body.response_format={type:'json_object'};
  var ctl=new AbortController();
  var tm=setTimeout(function(){ctl.abort();},AI_CFG.timeout*1000);
  var r;
  try{
    r=await fetch(aiEndpoint(),{method:'POST',headers:headers,body:JSON.stringify(body),signal:ctl.signal});
  }catch(e){
    clearTimeout(tm);
    if(e.name==='AbortError')throw new Error('请求超时（'+AI_CFG.timeout+' 秒）。可在设置里调大超时，或换更快的模型。');
    throw new Error('网络请求失败：'+e.message+'。若是跨域被拦，请改用「本地代理」模式（运行 proxy.py）。');
  }
  clearTimeout(tm);
  var raw=await r.text();
  if(!r.ok){
    var msg=raw.slice(0,400);
    try{var j=JSON.parse(raw);msg=(j.error&&(j.error.message||j.error))||j.message||msg;}catch(e){}
    throw new Error('HTTP '+r.status+'：'+msg);
  }
  var d; try{d=JSON.parse(raw);}catch(e){throw new Error('返回不是 JSON：'+raw.slice(0,200));}
  if(!d.choices||!d.choices.length||!d.choices[0].message)throw new Error('返回缺少 choices[0].message：'+raw.slice(0,200));
  return d.choices[0].message.content||'';
}
function aiParseJson(t){
  if(!t)throw new Error('模型返回为空');
  var s=String(t).trim().replace(/^```(?:json)?\s*/i,'').replace(/```\s*$/,'').trim();
  try{return JSON.parse(s);}catch(e){}
  var a=s.indexOf('{'),b=s.lastIndexOf('}');
  if(a>=0&&b>a){try{return JSON.parse(s.slice(a,b+1));}catch(e2){}}
  throw new Error('模型未返回合法 JSON，前 200 字：'+s.slice(0,200));
}
function aiBusy(on,label){
  AI_BUSY=on; aiUpdateBadge();
  document.querySelectorAll('.ai-run').forEach(function(b){b.disabled=!!on;});
  if(on&&label)toast(label);
}
function aiFail(e){
  var m=(e&&e.message)||String(e);
  aiLog('调用失败：'+m,true);
  toast('AI 调用失败，可继续用手动模式');
  var p=document.getElementById('aiProposals1');
  if(p)p.innerHTML='<div class="ai-vwarn"><b>AI 调用失败：</b>'+esc(m)+'<br>手动模式不受影响：可继续用「从故事提取锚点」「采用建议方案」和全部点选功能。</div>';
}

/* ---------- Skill 上下文与枚举 ---------- */
function aiDocs(task){
  if(AI_CFG.ctx==='full')return SKILL_DOCS;
  if(AI_CFG.ctx==='minimal')return SKILL_DOCS.filter(function(d){return d.k==='main';});
  var want=CTX_MAP[task]||CTX_MAP.story;
  return SKILL_DOCS.filter(function(d){return want.indexOf(d.k)>=0;});
}
function aiSystem(task){
  var docs=aiDocs(task);
  var body=docs.map(function(d){return '===== '+d.n+' =====\n'+d.t;}).join('\n\n');
  var n=docs.reduce(function(a,d){return a+d.t.length;},0);
  return '你是 Flova「角色设计与选角 / 导演选角」Skill 的执行代理。下面给出该 Skill 的原始文档，请严格按它的术语、禁令、工作流与检查项工作。\n\n'
   +'【运行模式：提示词生成模式（最高优先级）】\n'
   +'1. 本模式严禁生成任何图片、严禁创建 Flova 项目、严禁声称已经出图、严禁代替用户确认、严禁消耗任何生成额度。\n'
   +'2. Skill 原文中「生成候选 / 批量出图 / 获得许可后生成 / 模型规格」等条款，一律解释为「产出可直接用于生图工具的提示词文本」，不执行。\n'
   +'3. 你的唯一产出是结构化 JSON 或提示词文本，供一个本地网页程序回填与装配。不要输出寒暄、过程说明或图片链接。\n'
   +'4. 严格遵守 Skill 的硬规则：不捏造人物履历、不把未明示外貌升格为硬约束、立场不与脸型美丑挂钩、题材气氛不覆盖白底展示、美学词不超过 3 个、缺失风格时先提案 2–3 种组合请求选择、定位不是问卷。\n'
   +'5. 面部描述必须落到可落图的结构词（脸型长宽、额颧比例、下颌角、眉眼间距、眼裂与眼尾、鼻梁鼻翼、唇形下巴），禁止「绝美容颜 / 清隽五官 / 星垂狐眼」之类自造抽象词。\n\n'
   +'【Skill 原文 · 本次任务相关 '+docs.length+' 份 / '+n+' 字】\n'+body;
}
function aiEnums(){
  var L=LEX||{}, out=[];
  out.push('地域 region：'+Object.keys(L).map(function(k){return k+'='+(L[k].label||k);}).join('，'));
  Object.keys(L).forEach(function(k){
    var med=L[k].medium||{};
    out.push('媒介 medium（'+k+'）：'+Object.keys(med).map(function(x){return x+'='+med[x].label;}).join('，'));
    out.push('题材 genre（'+k+'）：'+(L[k].genres||[]).map(function(g){return g[0];}).join('、'));
  });
  out.push('叙事基调 tones（可多选）：'+(TONES||[]).join('、'));
  out.push('气质方向 temper（单选 key=名称）：'+(TEMPER||[]).map(function(t){return t.k+'='+t.t;}).join('；'));
  out.push('剧种 drama（可多选）：'+(DRAMA_ALL||[]).map(function(d){return d[0];}).join('、'));
  out.push('立场 stance（单选）：正派、反派、亦正亦邪、立场模糊 / 灰色、中立 / 旁观、体制内执行者、不适用');
  return out.join('\n');
}

/* ---------- 动作 ①：按 Skill 做故事分层 + 风格提案 ---------- */
function aiStoryPrompt(story){
  return '请按 Skill 主文 2.1「文本读取与分层」与 3.1「五层定位法」处理下面这段故事。\n\n'
  +'【必须返回且只返回一个 JSON 对象，不要 markdown 代码块以外的任何文字】\n'
  +'{\n'
  +' "A":[{"text":"文本明确锁定的锚点","quote":"支撑它的原文片段"}],\n'
  +' "B":[{"text":"剧情必需的低风险推断","why":"为什么这样推断"}],\n'
  +' "C":["故事没写、但角色设定稿必须回答的字段"],\n'
  +' "summary":"用一句话复述你对核心人物的理解与可设计区域",\n'
  +' "locked":["任何用户明确锁定的年龄、身份、外貌、媒介"],\n'
  +' "warnings":["文本里的歧义、冲突或需要用户确认的地方"],\n'
  +' "proposals":[\n'
  +'   {"label":"方案名（例如：写实民国正剧）","region":"地域key","medium":"媒介key","tones":["基调"],'
  +'"genre":"题材名（必须来自下面的枚举）","aesthetic":"题材美学词，最多3个、顿号分隔","temper":"气质key",'
  +'"stance":"立场","drama":["剧种"],"identity":"约27岁的成年译电员","temperKey":"气质key（同 temper）",'
  +'"note":"为什么这套组合适合这段文本，哪些是可自由开发的空间"}\n'
  +' ]\n'
  +'}\n\n'
  +'要求：proposals 必须是 2–3 个彼此有实质差异的组合（不能只换一个词），且每个字段值必须严格取自下面枚举；'
  +'缺失媒介／画风／主题基调时按 style-exploration 提案而不是擅自定案；A 栏每条都要有原文出处；'
  +'B 栏只写低风险推断，不得捏造履历，不得把未明示外貌升格为硬约束。\n\n'
  +'【本程序可用枚举】\n'+aiEnums()+'\n\n【故事原文】\n'+story;
}
async function aiAnalyzeStory(){
  if(AI_BUSY||!aiReady())return;
  var t=document.getElementById('story').value.trim();
  if(!t){toast('先粘贴一段故事');return;}
  S.story=t; S.analyzed=true; AI_LAST_STORY=t;
  aiBusy(true,'AI 正在按 Skill 分层…'); aiLog('');
  try{
    var txt=await aiChat([{role:'system',content:aiSystem('story')},{role:'user',content:aiStoryPrompt(t)}],{json:true});
    var d=aiParseJson(txt);
    if(!d||typeof d!=='object')throw new Error('返回结构不是对象');
    AI_ANCHORS=d; AI_PROPOSALS=Array.isArray(d.proposals)?d.proposals.slice(0,3):[];
    render();
    toast('AI 分层完成：'+AI_PROPOSALS.length+' 套视觉提案待选');
    var a=document.getElementById('anchorArea'); if(a)a.scrollIntoView({behavior:'smooth',block:'start'});
  }catch(e){aiFail(e);}finally{aiBusy(false);}
}
function aiDrawAnchorInto(d){
  var area=document.getElementById('anchorArea'); if(area)area.classList.remove('hidden');
  var A=Array.isArray(d.A)?d.A:[],B=Array.isArray(d.B)?d.B:[],C=Array.isArray(d.C)?d.C:[];
  var ca=document.getElementById('colA'),cb=document.getElementById('colB'),cc=document.getElementById('colC');
  if(ca)ca.innerHTML=A.length?A.map(function(x){
    var o=(typeof x==='string')?{text:x}:x;
    return '<li>'+esc(o.text||'')+(o.quote?'<div class="ai-quote">原文：'+esc(o.quote)+'</div>':'')+'</li>';
  }).join(''):'<div class="empty">未检出明确锚点，设计空间完全开放</div>';
  if(cb)cb.innerHTML=B.length?B.map(function(x){
    var o=(typeof x==='string')?{text:x}:x;
    return '<li>'+esc(o.text||'')+(o.why?'<div class="ai-quote">依据：'+esc(o.why)+'</div>':'')+'</li>';
  }).join(''):'<div class="empty">—</div>';
  if(cc)cc.innerHTML=C.length?C.map(function(x){return '<li>'+esc(typeof x==='string'?x:(x.text||''))+'</li>';}).join(''):'<div class="empty">—</div>';
  var box=document.getElementById('suggestBox');
  if(box){
    box.classList.remove('hidden');
    box.innerHTML='<b>AI 对核心人物的理解：</b>'+esc(d.summary||'（未给出）')
      +((d.warnings&&d.warnings.length)?'<br><b style="color:var(--warn)">需你确认：</b>'+esc(d.warnings.join('；')):'')
      +'<br><span style="color:var(--muted)">A 栏须保留，B 栏是推断需你确认，C 栏由后续步骤填写。以下提案均为<b>建议</b>，未锁定。</span>';
  }
  aiDrawProposals();
}
function aiDrawProposals(){
  var html='';
  if(!AI_PROPOSALS.length){
    html='<div class="hint" style="margin:10px 0 0">尚未生成 AI 提案。点「AI 读故事」后，这里会按 style-exploration 给出 2–3 种视觉组合供你选择，而不是替你定案。<span class="src">主文 2.1 / 3.1</span></div>';
  }else{
    var adopted=AI_APPLIED>=0;
    html='<details class="ai-prop-fold"'+(adopted?'':' open')+'>'
      +'<summary>AI 视觉组合提案 · '+AI_PROPOSALS.length+' 套 '
      +(adopted?'<span class="ai-adopted">已采用方案 '+(AI_APPLIED+1)+'（定位已填满），点开可切换</span>':'<span class="ai-pick">待你选一套</span>')
      +'</summary>'
      +'<p class="sub" style="margin:10px 0 4px">Skill 要求「缺失媒介／画风／主题基调时提出 2–3 种适合文本的组合并请求选择」。导入结果时已自动采用首选并写满五层定位；切换方案会同步改写定位并按新锚点重排五版候选，也可在工作台逐项改回。</p>'
      +AI_PROPOSALS.map(function(p,i){
        var ds=[];
        if(p.region&&LEX[p.region])ds.push(LEX[p.region].label);
        if(p.medium&&LEX[p.region]&&LEX[p.region].medium[p.medium])ds.push(LEX[p.region].medium[p.medium].label);
        if(p.genre)ds.push(p.genre);
        if(p.tones&&p.tones.length)ds.push(p.tones.join('／'));
        var t=(TEMPER||[]).filter(function(x){return x.k===p.temper;})[0];
        return '<div class="ai-prop"><div class="ph">方案 '+(i+1)+' · '+esc(p.label||'未命名')
          +(AI_APPLIED===i?' <span class="ai-adopted">当前采用</span>':'')+'</div>'
          +'<div class="pm"><b>定位：</b>'+esc(ds.join(' · ')||'—')+'<br>'
          +'<b>气质：</b>'+esc(t?t.t:(p.temper||'未指定'))+'　<b>身份：</b>'+esc(p.identity||'未指定')+'　<b>立场：</b>'+esc(p.stance||'未指定')+'<br>'
          +'<b>美学词：</b>'+esc(p.aesthetic||'—')+'　<b>剧种：</b>'+esc((p.drama||[]).join('、')||'—')+'<br>'
          +'<b>理由：</b>'+esc(p.note||'—')+'</div>'
          +'<div class="pb"><button class="btn'+(AI_APPLIED===i?'':' pri ai-run')+'" onclick="aiApplyProposal('+i+')">'
          +(AI_APPLIED===i?'当前采用 ✓':'切换到此方案')+'</button></div></div>';
      }).join('')+'</details>';
  }
  ['aiProposals1','aiProposals2'].forEach(function(id){var e=document.getElementById(id);if(e)e.innerHTML=html;});
}
/* 把提案写回 S 的五层定位；不带提示、不 render，供导入时静默调用 */
function aiApplyProposalData(i){
  var p=AI_PROPOSALS[i]; if(!p)return false;
  if(p.region&&LEX[p.region])S.region=p.region;
  var L=LEX[S.region]||LEX.cn;
  if(p.medium&&L.medium[p.medium])S.medium=p.medium;
  if(Array.isArray(p.tones))S.tones=p.tones.filter(function(x){return (TONES||[]).indexOf(x)>=0;}).slice(0,6);
  if(p.genre){
    var idx=-1; (L.genres||[]).forEach(function(g,j){if(g[0]===p.genre)idx=j;});
    if(idx>=0){S.genre=String(idx);S.genre2='';S.extraGenre='';S.aesthetic=L.genres[idx][1];}
  }
  if(p.aesthetic){
    var w=p.aesthetic.split(/[、,，]/).map(function(x){return x.trim();}).filter(Boolean).slice(0,3);
    if(w.length)S.aesthetic=w.join('、');
  }
  var tk=p.temper||p.temperKey;
  if(tk&&(TEMPER||[]).some(function(x){return x.k===tk;})){
    pickTemperSilent(tk);
    if(!S.m.touched)applyTemperPreset(tk);
    S.m.cfTouched=false;
  }
  if(p.stance)S.stance=p.stance;
  if(p.identity)S.identity=p.identity;
  if(Array.isArray(p.drama))S.drama=p.drama.filter(function(x){return (DRAMA_ALL||[]).some(function(d){return d[0]===x;});});
  S.analyzed=true;
  return true;
}
/* 自动采用「与当前地域 × 媒介一致」的提案：跨地域／跨媒介属改编，Skill 要求确认后才应用 */
function aiPickAutoProposal(){
  if(!AI_PROPOSALS.length)return -1;
  var exact=-1,sameRegion=-1;
  AI_PROPOSALS.forEach(function(p,i){
    if(p.region===S.region&&p.medium===S.medium&&exact<0)exact=i;
    if(p.region===S.region&&sameRegion<0)sameRegion=i;
  });
  return exact>=0?exact:(sameRegion>=0?sameRegion:0);
}
function aiApplyProposal(i){
  if(!aiApplyProposalData(i))return;
  AI_APPLIED=i;
  AI_VARIANT_BACKUP=null;AI_ACTIVE_VARIANT=-1;
  render();
  aiDrawProposals();
  if(VAR_ACTIVE&&VAR_ACTIVE.ai){try{aiRenderVariants(VAR_ACTIVE.data,true);}catch(e){}}
  toast('已采用方案 '+(i+1)+'，定位与五版候选已同步更新');
}
function aiProposeStyles(){
  if(AI_BUSY)return;
  if(AI_PROPOSALS.length&&document.getElementById('story').value.trim()===AI_LAST_STORY){
    aiDrawProposals(); toast('已显示 2–3 种提案；要重算请点「AI 读故事」'); return;
  }
  aiAnalyzeStory();
}

/* ---------- 动作 ③：AI 设计 V1–V5 强差异矩阵 ---------- */
function aiVariantPrompt(){
  var base=buildCast();
  return '请按主文 3.10 与 casting-variation 为下面这个已定位的核心角色设计 V1–V5 五套独立候选。\n\n'
  +'【必须返回且只返回一个 JSON 对象】\n'
  +'{\n'
  +' "axes":["6 组面部变量名，顺序固定为：脸部长宽/额颧比例、颧颌转折、眉形与眉眼距、眼裂与眼尾、鼻部轮廓、唇形与下巴"],\n'
  +' "matrix":[["V1..V5 在第1组变量上的取值"],["第2组"],["第3组"],["第4组"],["第5组"],["第6组"]],\n'
  +' "keep":"五版共用的锚点说明",\n'
  +' "variants":[\n'
  +'   {"title":"V1 · 简短命名","claim":"设计主张：为什么这样一张脸代表这个角色","decide":"需要用户决定的事项",\n'
  +'    "contrast":"本版与其余四版最不像的结构点，须点名最相似的一版并说出相反关系",\n'
  +'    "face":{"shape":["脸型词"],"bone":["额/颧/颌/颏结构词"],"browEye":["眉与眼结构词"],"nose":["鼻部词"],'
  +'"lip":["唇与下巴词"],"skin":["年龄与肌肤词"],"expression":["默认神态词"]},\n'
  +'    "marks":["辨识点1","辨识点2"],\n'
  +'    "styling":{"hair":["发式与脸周体积"],"makeup":["妆容"],"silhouette":["主轮廓与比例"],'
  +'"layers":["剪裁／层次／穿法／鞋履"],"material":["色材与工艺"],"props":["必要持物"]},\n'
  +'    "hair":"发式线索","silhouette":"轮廓线索",'
  +'"prompt":"该版完整中文提示词草案（供对照，程序会以官方装配规则重排）"}\n'
  +' ]\n'
  +'}\n\n'
  +'硬性要求：\n'
  +'1. 五版是同一叙事角色的 5 个独立人物方案，不是在同一张脸上微调，也不是 5 名角色。\n'
  +'2. 任意两版至少 4 组面部变量明显不同，其中至少 2 组来自骨相、眼部结构或五官布局；matrix 为 6 行 5 列，同一行内 5 个取值互不相同。\n'
  +'3. 共用锚点（地域与媒介固定风格词、题材美学词、时代身份与年龄、性别表现、白底四视展示规格、模型规格）五版完全一致；不得改动用户已锁定的外貌锚点。\n'
  +'4. 面部词必须可落图，禁止抽象自造词；不要写「同上」「同前」；每版 prompt 都要是完整独立的一段。\n'
  +'5. 【防同质化】五版必须用结构性对立，不能只用不同形容词描述同一张好看的成年人脸：脸长宽比、颧颌转折、眉眼距离、眼裂走向、鼻根宽度、唇颏关系要有相反取值。'
  +'禁止在五版里重复「自然／温和／放松／精致／成年年龄感／哑光肤质／平视」这类拉平词；肤色、年龄、性别、表情变化不得用于凑差异数量。\n'
  +'6. 【造型五组】styling 必须逐版写全妆发与脸周体积、主轮廓与比例、剪裁层次穿法鞋履、色材工艺、必要持物；五版在同一故事场合内至少 3 组明显不同，'
  +'不能只换发色、配饰或一句「轮廓线索」，也不能改职业、新增履历、能力或剧情。\n'
  +'7. contrast 必须点名「与哪一版最相似」并写出相反的结构关系，供程序做同质化体检。\n'
  +'8. 不生成图片、不创建项目、不请求许可，只输出文本。\n\n'
  +'【当前程序已锁定的设定（五版共用）】\n'
  +'定位：'+(base.posLine||'未完成')+'\n'
  +'气质：'+(base.temperName||'未选')+'　题材美学词：'+(base.aes||'未选')+'　媒介风格词：'+base.styleWords+'\n'
  +'身份与年龄：'+(S.identity||'未填')+'　性别表现：'+(S.gender||'未填')+'　立场：'+(S.stance||'未填')+'\n'
  +'材料：'+(S.material||'未填')+'　持物：'+(S.props||'未填')+'\n'
  +'展示规格：'+(S.show==='four'?'白底四视图设定稿':'纯形象描述')+' / '+S.aspect+' / '+S.resolution+' / '+S.model+'\n\n'
  +'【当前基准提示词（仅供理解已锁定锚点，不要照抄成五版一样的脸）】\n'+base.full;
}
async function aiGenVariants(){
  if(AI_BUSY||!aiReady())return;
  if(S.channel==='model'){toast('特殊通道不生成 5 版候选，请切回一般通道');return;}
  aiBusy(true,'AI 正在设计 V1–V5 强差异矩阵…'); aiLog('');
  try{
    var txt=await aiChat([{role:'system',content:aiSystem('variants')},{role:'user',content:aiVariantPrompt()}],{json:true});
    var d=aiParseJson(txt);
    if(!d||!Array.isArray(d.variants)||d.variants.length<5)throw new Error('返回缺少 5 个 variants');
    aiRenderVariants(d);
    toast('AI 已生成 V1–V5，程序按官方装配规则重排');
    var c=document.getElementById('variantCard'); if(c)c.scrollIntoView({behavior:'smooth',block:'start'});
  }catch(e){aiFail(e);}finally{aiBusy(false);}
}
/* ---------- 实测同质化体检 ----------
   casting-variation §七：矩阵写了不同不等于实际不同；要看真正装配出来的五段人物描述，
   并指出最相似的一对。这里只做文本结构检查，未实看新图不判长相／审美通过。 */
var AI_SIM_LIMIT = 0.34;
var AI_VARIANT_BACKUP = null, AI_ACTIVE_VARIANT = -1;
function aiGram(s){
  var g={}, t=String(s||'').replace(/[\s，。；、：（）()【】\[\]「」]/g,'');
  for(var i=0;i<t.length-1;i++)g[t.substr(i,2)]=1;
  return g;
}
function aiJac(a,b){
  var A=aiGram(a),B=aiGram(b),ka=Object.keys(A),inter=0;
  ka.forEach(function(k){if(B[k])inter++;});
  var u=ka.length+Object.keys(B).length-inter;
  return u?inter/u:1;
}
function aiPersonSeg(full){
  var t=String(full||''), k=t.indexOf('纯白无缝背景');
  if(k>0)t=t.slice(0,k);
  var p=t.indexOf('一名'); if(p>0)t=t.slice(p);
  return t;
}
function aiSimCheck(cache){
  var segs=cache.map(function(x){return aiPersonSeg(x.b.full);});
  var pairs=[];
  for(var i=0;i<segs.length;i++)for(var j=i+1;j<segs.length;j++)
    pairs.push({a:i,b:j,v:aiJac(segs[i],segs[j])});
  pairs.sort(function(x,y){return y.v-x.v;});
  var cnt={};
  cache.forEach(function(x){
    var bag=[];
    Object.keys(x.face||{}).forEach(function(k){bag=bag.concat(x.face[k]||[]);});
    Object.keys(x.style||{}).forEach(function(k){bag=bag.concat(x.style[k]||[]);});
    bag.concat(String(x.material||'').split('，'),String(x.props||'').split('，')).forEach(function(w){
      w=String(w||'').trim(); if(w.length>=2)cnt[w]=(cnt[w]||0)+1;
    });
  });
  var shared=Object.keys(cnt).filter(function(w){return cnt[w]>=3;})
    .sort(function(a,b){return cnt[b]-cnt[a];}).map(function(w){return w+'×'+cnt[w];});
  return {pairs:pairs,max:pairs.length?pairs[0].v:0,shared:shared};
}
function aiSetActiveVariant(i){
  var it=(typeof VAR_CACHE!=='undefined')&&VAR_CACHE&&VAR_CACHE[i]; if(!it)return;
  if(!AI_VARIANT_BACKUP){
    AI_VARIANT_BACKUP={face:JSON.parse(JSON.stringify(S.face)),style:JSON.parse(JSON.stringify(S.style)),
                       material:S.material,props:S.props};
  }
  S.face=JSON.parse(JSON.stringify(it.face));
  S.style=JSON.parse(JSON.stringify(it.style));
  S.material=it.material||''; S.props=it.props||'';
  AI_ACTIVE_VARIANT=i;
  if(typeof save==='function')save();
  render();
  if(typeof aiGoResult==='function')aiGoResult('prompt');
  toast('V'+(i+1)+' 已写入单段「最终提示词」，现在复制到的就是这一版');
}
function aiRestoreVariant(){
  if(!AI_VARIANT_BACKUP)return;
  S.face=AI_VARIANT_BACKUP.face; S.style=AI_VARIANT_BACKUP.style;
  S.material=AI_VARIANT_BACKUP.material; S.props=AI_VARIANT_BACKUP.props;
  AI_VARIANT_BACKUP=null; AI_ACTIVE_VARIANT=-1;
  if(typeof save==='function')save();
  render();
  if(VAR_ACTIVE&&VAR_ACTIVE.ai){try{aiRenderVariants(VAR_ACTIVE.data,true);}catch(e){}}
  toast('已还原到导入时的定位');
}
function aiNormMatrix(m){
  if(!Array.isArray(m))return null;
  if(m.length===5&&m[0]&&m[0].length===6){ // 5 行 6 列 → 转置
    var t=[]; for(var c=0;c<6;c++){t.push([0,1,2,3,4].map(function(r){return (m[r]||[])[c]||'';}));} return t;
  }
  if(m.length===6)return m.map(function(r){return Array.isArray(r)?r.slice(0,5):['','','','',''];});
  return null;
}
function aiRenderVariants(d,silent){
  VAR_OPEN=true;
  var M=aiNormMatrix(d.matrix);
  VAR_ACTIVE={ai:true,matrix:M,data:d};
  VAR_CACHE=[];
  var fkeys=['shape','bone','browEye','nose','lip','skin','expression'];
  for(var i=0;i<5;i++){
    var v=d.variants[i]||{}, nf={};
    fkeys.forEach(function(k){nf[k]=Array.isArray(v.face&&v.face[k])?v.face[k].filter(function(x){return typeof x==='string';}).slice(0,8):[];});
    /* 造型按本版 styling 完整覆盖，不再复制 S.style 后追加——旧做法让五版共用同一套妆发衣装，
       只剩一句线索不同，正是「同一个人只换造型」的来源（casting-variation §三造型五组）。 */
    var sty={}; Object.keys(S.style).forEach(function(k){sty[k]=[];});
    var SG=(v.styling&&typeof v.styling==='object')?v.styling:null;
    var mat='', props='';
    if(SG){
      ['hair','makeup','silhouette','layers'].forEach(function(k){
        if(Array.isArray(SG[k]))sty[k]=SG[k].filter(function(x){return typeof x==='string';}).slice(0,12);
      });
      mat=Array.isArray(SG.material)?SG.material.filter(function(x){return typeof x==='string';}).join('，'):(typeof SG.material==='string'?SG.material:'');
      props=Array.isArray(SG.props)?SG.props.filter(function(x){return typeof x==='string';}).join('，'):(typeof SG.props==='string'?SG.props:'');
    }else{
      Object.keys(S.style).forEach(function(k){sty[k]=(S.style[k]||[]).slice();});
      if(v.hair&&sty.hair.indexOf(v.hair)<0)sty.hair.push(v.hair);
      if(v.silhouette&&sty.silhouette.indexOf(v.silhouette)<0)sty.silhouette.push(v.silhouette);
      mat=S.material||''; props=S.props||'';
    }
    var b=buildCast({face:nf,style:sty,marks:Array.isArray(v.marks)?v.marks.slice(0,4):[],
                     material:mat,props:props});
    VAR_CACHE.push({meta:{t:v.title||('V'+(i+1)),claim:v.claim||'',decide:v.decide||'',contrast:v.contrast||''},
                    b:b,face:nf,style:sty,material:mat,props:props,
                    hair:(SG&&Array.isArray(SG.hair)?SG.hair.join('、'):v.hair)||'',
                    sil:(SG&&Array.isArray(SG.silhouette)?SG.silhouette.join('、'):v.silhouette)||'',
                    draft:v.prompt||''});
  }
  var pairs=0,good=0,structGood=0;
  if(M){
    for(var p=0;p<5;p++)for(var q=p+1;q<5;q++){
      pairs++;var diff=0,sd=0;
      for(var r=0;r<6;r++){
        var a=(M[r]||[])[p]||'',b2=(M[r]||[])[q]||'';
        if(a&&b2&&a!==b2){diff++;if([0,1,2,3,5].indexOf(r)>=0)sd++;}
      }
      if(diff>=4)good++; if(sd>=2)structGood++;
    }
  }
  var axes=Array.isArray(d.axes)&&d.axes.length===6?d.axes:VAR_AXES;
  var realKeep='';
  if(VAR_CACHE.length){
    var rb=VAR_CACHE[0].b;
    realKeep='<br><b>程序当前实际锚点（五版共用）：</b>'+esc(rb.styleWords||'')
      +(rb.aes?'，'+esc(rb.aes):'')+'；身份 '+esc(S.identity||'未填')
      +'；气质 '+esc(rb.temperName||'未选')+'；'+esc(S.aspect||'16:9')+' / '+esc(S.resolution||'2K')+' / '+esc(S.model||'')
      +'。<span style="color:var(--muted)">切换视觉提案后这一行会同步变化，以上方装配出的五段提示词为准。</span>';
  }
  var h='<div class="hint"><b>差异矩阵（AI 设计，生成前核对）：</b><span class="ai-tag">模型判断</span> '
    +'六组面部变量逐版取不同值；任意两版至少 4 组明显不同，其中至少 2 组来自骨相／眼部结构／五官布局。'
    +(M?('本次 <b>'+good+' / '+pairs+'</b> 组候选对达到 4 组差异，<b>'+structGood+' / '+pairs+'</b> 组达到结构差异要求。'):'模型未返回可解析的矩阵，请人工核对下方五段提示词的面部差异。')
    +realKeep
    +'<br><b>模型生成时的共用锚点说明（仅供参考）：</b>'+esc(d.keep||VAR_KEEP)+'。<b>五版完全一致</b>，变化只发生在未锁定的骨相五官、发式与轮廓线索。</div>';
  if(M&&(good<pairs||structGood<pairs))h+='<div class="ai-vwarn"><b>差异未全达标：</b>有 '+(pairs-good)+' 组候选对未达 4 组差异，'+(pairs-structGood)+' 组未达结构差异要求。建议点「AI 按 Skill 生成 V1–V5」重算，或手动改第 ④ 步面部结构卡后再生成。</div>';
  if(M){
    h+='<table class="mtx"><tr><th style="width:150px">面部变量</th>'+[0,1,2,3,4].map(function(i){return '<th>V'+(i+1)+'</th>';}).join('')+'</tr>';
    axes.forEach(function(ax,r){h+='<tr><td><b>'+esc(ax)+'</b></td>'+(M[r]||[]).map(function(v){return '<td>'+esc(v||'—')+'</td>';}).join('')+'</tr>';});
    h+='</table>';
  }
  /* 实测体检：剥离固定风格词与受保护展示块后，比较真正装配出的人物段 */
  var SIM=aiSimCheck(VAR_CACHE);
  var over=SIM.pairs.filter(function(p){return p.v>AI_SIM_LIMIT;});
  h+='<div class="ai-sim'+(over.length?' warn':' ok')+'">'
    +'<div class="ai-sim-hd"><b>实测同质化体检</b><span class="src">casting-variation §七 · 查装配后的文本，不是矩阵声明</span></div>'
    +'<div>最相似候选对：<b>V'+(SIM.pairs[0]?SIM.pairs[0].a+1:1)+'–V'+(SIM.pairs[0]?SIM.pairs[0].b+1:2)
    +'</b>，人物段 2-gram 重合 <b>'+SIM.max.toFixed(3)+'</b>（阈值 '+AI_SIM_LIMIT.toFixed(2)+'）；'
    +'共 '+SIM.pairs.length+' 组候选对，<b>'+over.length+'</b> 组超阈值。'
    +(over.length?'<b class="ai-sim-bad">这几版实际仍像同一人，需按下表返修最相似的对。</b>':'文本结构无明显收敛。')+'</div>'
    +'<div>跨三版以上共有的面部／造型词：'
    +(SIM.shared.length?'<b class="ai-sim-bad">'+esc(SIM.shared.slice(0,12).join('、'))+'</b>　<span style="color:var(--muted)">这类拉平词会把五版拽回同一张脸，建议删掉或改写成具体结构关系。</span>':'无')+'</div>'
    +'<details class="ai-sim-pairs"><summary>展开全部候选对重合度</summary>'
    +SIM.pairs.map(function(p){return 'V'+(p.a+1)+'–V'+(p.b+1)+'：'+p.v.toFixed(3)+(p.v>AI_SIM_LIMIT?'　⚠ 偏相似':'');}).join('<br>')
    +'</details>'
    +'<div class="ai-sim-tip">本项只检程序装配出的文本结构；<b>未实看新图，不判长相、强差异与一致性已经通过</b>。'
    +'若实际出图仍同脸，按 Skill 要求指出最相似的一对与具体缺口，只返修该对，不自动重生成。</div>'
    +(AI_VARIANT_BACKUP?'<div style="margin-top:8px"><button class="btn" onclick="aiRestoreVariant()">还原原始定位</button>'
      +'<span style="font-size:11px;color:var(--muted);margin-left:8px">当前单段提示词已设为 V'+(AI_ACTIVE_VARIANT+1)+'</span></div>':'')
    +'</div>';
  VAR_CACHE.forEach(function(it,i){
    h+='<div class="vt"><h4>'+esc(it.meta.t)+'　<span class="src">第 '+(i+1)+' / 5 张四视图表格</span><span class="ai-tag">AI 设计 · 程序装配</span></h4>'
      +'<div class="vmeta"><b>设计主张：</b>'+esc(it.meta.claim)
      +'<br><b>此版改动：</b>六组面部变量按矩阵第 '+(i+1)+' 列；发式线索「'+esc(it.hair)+'」、轮廓线索「'+esc(it.sil)+'」。'
      +'<br><b>与其余四版的结构区别：</b>'+esc(it.meta.contrast||'—')
      +'<br><b>保持项：</b>'+esc(d.keep||VAR_KEEP)+'。'
      +'<br><b>需你决定：</b>'+esc(it.meta.decide)+'</div>'
      +'<div style="margin:8px 0;display:flex;gap:8px;flex-wrap:wrap">'
      +'<button class="btn pri" onclick="aiSetActiveVariant('+i+')">设为本版 · 写入单段提示词</button>'
      +'<button class="btn" onclick="copyOneVariant('+i+')">复制 V'+(i+1)+' 提示词</button></div>'
      +'<pre>'+esc(it.b.full)+'</pre>'
      +(it.draft?'<details class="ai-draft"><summary>展开模型草案（仅对照；上方为程序按官方规则装配的定稿）</summary>'+esc(it.draft)+'</details>':'')
      +'</div>';
  });
  h+='<div class="kw"><b>为什么以程序装配为准：</b>模型负责语义判断（哪 6 组变量、每版取什么值、设计主张），程序负责字面执行——受保护的白底四视展示块、固定媒介风格词、禁词体检与共用锚点五版一致，避免模型改写官方条款。'
    +'五版各对应 1 张白底四视图表格；选定 1 版后才展开全员。程序不生成图片。<span class="src">主文 1 / 3.10；casting-variation；prompt-writing §一</span></div>';
  var box=document.getElementById('variantBox'); if(box)box.innerHTML=h;
}
async function aiTest(){
  aiSaveFromForm();
  if(AI_CFG.mode==='bridge'){
    aiLog('任务包模式不需要测试连接：导出任务包交给 AI，拿到结果文件后导入即可。');
    toast('任务包模式无需连接测试'); return;
  }
  if(!aiReady())return;
  aiBusy(true,'正在测试连接…');
  aiLog('请求 '+aiEndpoint()+' …');
  try{
    var t=await aiChat([{role:'user',content:'请只回复两个字：正常'}],{json:false});
    aiLog('连接成功，模型回复：'+String(t).slice(0,120));
    toast('连接成功');
  }catch(e){aiLog('连接失败：'+e.message,true);toast('连接失败，请看下方错误');}
  finally{aiBusy(false);}
}

/* ---------- 故事输入：AI 子页故事框 ↔ 工作台第①步 双向同步 ---------- */
function aiStoryCount(v){ var c=document.getElementById('aiStoryCount'); if(c)c.textContent=String(v||'').length+' 字'; }
function aiStoryInput(){
  var a=document.getElementById('aiStory'), b=document.getElementById('story');
  var v=a?a.value:'';
  if(b&&b.value!==v)b.value=v;
  S.story=v; aiStoryCount(v);
}
function aiSyncStoryFromMain(){
  var a=document.getElementById('aiStory'), b=document.getElementById('story');
  var v=(b&&b.value)||'';
  if(a&&a.value!==v)a.value=v;
  aiStoryCount(v);
}
function aiGoStory(){
  if(typeof jump==='function')jump(0); else if(typeof switchView==='function')switchView('wiz');
  var b=document.getElementById('story');
  if(b){b.focus();b.scrollIntoView({behavior:'smooth',block:'center'});b.classList.add('ai-flash');setTimeout(function(){b.classList.remove('ai-flash');},1300);}
}
/* 兜底：若把故事误粘进了「结果 JSON」框，导出前自动搬到故事框 */
function aiRescueStory(){
  var a=document.getElementById('aiStory'), p=document.getElementById('aiPaste'), b=document.getElementById('story');
  if(((b&&b.value)||'').trim())return '';
  var v=p?p.value.trim():'';
  if(!v)return '';
  if(/^[\[{]/.test(v)){ try{ JSON.parse(v); return ''; }catch(e){} }
  if(b)b.value=v; if(a)a.value=v; S.story=v; aiStoryCount(v);
  if(p)p.value='';
  return v;
}
function aiCopyTask(){
  var e=document.getElementById('aiTaskText'); if(!e)return;
  e.focus(); e.select(); e.setSelectionRange(0,e.value.length);
  var ok=false; try{ ok=document.execCommand('copy'); }catch(err){}
  if(ok){toast('任务包已复制，直接发给我即可');return;}
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(e.value).then(function(){toast('任务包已复制');},function(){toast('请手动全选复制');});
  }else toast('请手动全选复制');
}

/* ---------- 零密钥桥接：导出任务包 / 导入 AI 结果 ---------- */
function aiTaskEnums(){
  var L=LEX||{},out={regions:[],mediums:{},genres:{},
    tones:(TONES||[]).slice(),
    tempers:(TEMPER||[]).map(function(t){return {k:t.k,n:t.t};}),
    dramas:(DRAMA_ALL||[]).map(function(d){return d[0];}),
    stances:['正派','反派','亦正亦邪','立场模糊 / 灰色','中立 / 旁观','体制内执行者','不适用']};
  Object.keys(L).forEach(function(k){
    out.regions.push({k:k,n:L[k].label});
    out.mediums[k]=Object.keys(L[k].medium||{}).map(function(x){return {k:x,n:L[k].medium[x].label};});
    out.genres[k]=(L[k].genres||[]).map(function(g){return g[0];});
  });
  return out;
}
function aiBuildTask(){
  var b=buildCast();
  var story=(document.getElementById('story')||{}).value||S.story||'';
  return {
    format:'flova-ai-task/v1',
    created:new Date().toISOString(),
    skill:'导演选角（角色设计与选角）',
    mode:'提示词生成模式：只产出提示词与结构化 JSON；严禁生成图片、创建 Flova 项目、代替用户确认、消耗生成额度',
    story:story,
    state:{region:S.region,medium:S.medium,genre:S.genre,aesthetic:S.aesthetic,tones:S.tones,
      temper:S.temper,identity:S.identity,gender:S.gender,stance:S.stance,drama:S.drama,
      material:S.material,props:S.props,show:S.show,aspect:S.aspect,resolution:S.resolution,model:S.model},
    enums:aiTaskEnums(),
    baselinePrompt:b.full,
    systemRules:'你是 Flova「角色设计与选角」Skill 的执行代理。严格按 skillDocs 原文的术语、禁令、工作流与检查项工作。最高优先级：不生成图片、不创建项目、不代替用户确认、不消耗额度；Skill 中「生成／批量生成／获得许可」一律解释为「产出提示词文本」。不捏造履历、不把未明示外貌升格为硬约束、立场不与脸型美丑挂钩、题材气氛不覆盖白底展示、美学词不超过 3 个、缺失风格时先提案 2–3 种组合、面部词必须可落图、禁止自造抽象词。只输出 JSON，不要寒暄与过程说明。',
    prompts:{story:aiStoryPrompt(story),variants:aiVariantPrompt()},
    skillDocs:SKILL_DOCS.map(function(d){return {k:d.k,name:d.n,text:d.t};}),
    resultFormat:'{"format":"flova-ai-result/v1","story":{按 prompts.story 的 JSON 结构},"variants":{按 prompts.variants 的 JSON 结构}}',
    instruction:'阅读 skillDocs 与 prompts，分别执行 story 与 variants 两段，把两个 JSON 对象合并进一个 flova-ai-result.json。所有枚举值必须严格取自 enums。不要输出图片、不要创建项目、不要写「同上」。'
      +'variants 必须按 prompts.variants 的第 5–7 条做结构性对立与造型五组差异，五版不得复用同一批拉平形容词；每版必须给 styling 与 contrast，否则导入后会被程序判为同质化并提示返修。'
  };
}
function aiDownload(name,text){
  var blob=new Blob([text],{type:'application/json;charset=utf-8'});
  var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;
  document.body.appendChild(a);a.click();
  setTimeout(function(){URL.revokeObjectURL(a.href);document.body.removeChild(a);},300);
}
function aiExportTask(){
  try{
    var rescued=aiRescueStory();
    aiSyncStoryFromMain();
    var t=aiBuildTask();
    if(!String(t.story||'').trim()){
      aiLog('还没有故事：请在最上方「① 你的故事放这里」或第 ① 步填入故事，再导出任务包。',true);
      toast('先填故事，再导出任务包');
      var a=document.getElementById('aiStory');
      if(a){a.focus();a.classList.add('ai-flash');setTimeout(function(){a.classList.remove('ai-flash');},1300);}
      return;
    }
    var txt=JSON.stringify(t,null,2);
    var box=document.getElementById('aiTaskOut'), ta=document.getElementById('aiTaskText'), meta=document.getElementById('aiTaskMeta');
    if(box)box.classList.remove('hidden');
    if(ta)ta.value=txt;
    if(meta)meta.textContent=t.story.length+' 字故事 · '+SKILL_DOCS.length+' 份 Skill 原文 · '+(txt.length/1024).toFixed(1)+' KB';
    var dl=true; try{ aiDownload('flova-ai-task.json',txt); }catch(e){ dl=false; }
    var lead=t.story.replace(/\s+/g,' ').slice(0,36);
    aiLog((rescued?'检测到你把故事粘在了「结果 JSON」框里，已自动移到故事框并清空该框。\n':'')
      +'任务包已生成：故事「'+lead+'…」共 '+t.story.length+' 字，含 '+SKILL_DOCS.length+' 份 Skill 原文、2 段作业指令与全部枚举。\n'
      +(dl?'已尝试下载 flova-ai-task.json。':'下载未能触发。')
      +'若浏览器没有弹出下载（预览面板常会拦截），直接点上方「复制全部」把内容发给我即可。');
    toast('任务包已生成，见下方文本框');
    if(box)box.scrollIntoView({behavior:'smooth',block:'nearest'});
  }catch(e){aiFail(e);}
}
function aiLoadSample(){
  if(!AI_SAMPLE_RESULT){toast('结果未内嵌，请用「导入 AI 结果文件…」');return;}
  aiImportText(JSON.stringify(AI_SAMPLE_RESULT));
  toast('已载入跑好的结果'+(AI_SAMPLE_RESULT.title?' · '+AI_SAMPLE_RESULT.title:''));
}
function aiPickFile(){var f=document.getElementById('aiFile');if(f)f.click();}
function aiFilePicked(ev){
  var f=ev.target.files&&ev.target.files[0];if(!f)return;
  var r=new FileReader();
  r.onload=function(){aiImportText(String(r.result||''));};
  r.onerror=function(){aiLog('文件读取失败',true);};
  r.readAsText(f,'utf-8');
  ev.target.value='';
}
/* ---------- 粘贴框：先识别粘的是什么，再明确告诉用户下一步 ---------- */
function aiPasteState(msg,kind){
  var e=document.getElementById('aiPasteState'); if(!e)return;
  e.className='ai-paste-state'+(kind?' '+kind:''); e.innerHTML=msg;
}
function aiPasteCheck(){
  var e=document.getElementById('aiPaste'), btn=document.getElementById('aiPasteBtn');
  var v=e?e.value.trim():'';
  if(btn)btn.classList.remove('on');
  if(!v){aiPasteState('把结果 JSON 整段粘进来，下面会先告诉你它是什么、能不能导入；粘完记得点「④ 导入粘贴的结果」。');return 'empty';}
  var d=null;
  try{d=JSON.parse(v);}catch(err){
    aiPasteState('<b>这不是合法 JSON，看起来是普通文字。</b>如果这是你的故事，点「把这段当故事填入」；如果是 AI 的回复，请把 <code>{…}</code> 那一段完整复制过来（不要连解释文字一起）。','bad');
    return 'text';
  }
  if(d&&(d.format==='flova-ai-task/v1'||(d.skillDocs&&d.prompts))){
    aiPasteState('<b>这是任务包（发给 AI 的输入），不是跑完的结果。</b>它还没有被 AI 执行。请把这段内容发给我，或直接把故事贴进对话，我按 Skill 原文跑完再给你 <code>flova-ai-result.json</code>。','bad');
    return 'task';
  }
  var isResult=!!(d&&(d.format==='flova-ai-result/v1'||d.proposals||d.A||d.B||(d.variants&&d.matrix)||(d.story&&d.variants)));
  if(isResult){
    aiPasteState('<b>这是可导入的结果 JSON。</b>点下面的「④ 导入粘贴的结果 →」，导入后页面会直接告诉你去哪看三栏分层、视觉提案与 V1–V5 五版候选。','ok');
    if(btn)btn.classList.add('on');
    return 'result';
  }
  aiPasteState('<b>JSON 合法，但没识别到结果字段</b>（需含 story／A／B／proposals／variants＋matrix）。若这是任务包，请发给我执行；若是别处生成的结果，请确认格式。','bad');
  return 'unknown';
}
function aiCopyPaste(){
  var e=document.getElementById('aiPaste'); if(!e||!e.value){toast('框里还没有内容');return;}
  e.focus(); e.select(); e.setSelectionRange(0,e.value.length);
  var ok=false; try{ok=document.execCommand('copy');}catch(err){}
  if(ok){toast('已复制，发给我即可');return;}
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(e.value).then(function(){toast('已复制');},function(){toast('请手动全选复制');});
  }else toast('请手动全选复制');
}
function aiPasteAsStory(){
  var e=document.getElementById('aiPaste'); if(!e||!e.value.trim()){toast('框里还没有内容');return;}
  var v=e.value.trim(),a=document.getElementById('aiStory'),b=document.getElementById('story');
  if(b)b.value=v; if(a)a.value=v; S.story=v; aiStoryCount(v); e.value=''; aiPasteCheck();
  aiLog('已把这段内容填入「① 你的故事放这里」。接下来点「② 导出任务包」发给我，或干脆把故事直接贴进对话。');
  toast('已填入故事框');
  if(a){a.focus();a.classList.add('ai-flash');setTimeout(function(){a.classList.remove('ai-flash');},1300);}
}
function aiShowNext(did,txt){
  var c=document.getElementById('aiNextCard'), b=document.getElementById('aiResultBanner');
  if(!c&&!b)return;
  var d=null; try{d=JSON.parse(txt);}catch(e){}
  var st=(d&&d.storyText)||(d&&d.story&&d.story.storyText)||'';
  var lead=String(st||S.story||'').replace(/\s+/g,' ').slice(0,46);
  var hasA=!!AI_ANCHORS, nAlt=Math.max(0,AI_PROPOSALS.length-1);
  var main='<div class="ai-next"><div class="ai-next-hd"><b>✓ 结果已导入 · 定位与五版候选都就绪</b><span>'+esc(did.join('、'))+'</span></div>'
    +'<p>'+(lead?'对应故事：<b>'+esc(lead)+'…</b>。':'')
    +(AI_APPLIED>=0?'<b>与当前地域 × 媒介一致的方案 '+(AI_APPLIED+1)+' 已自动写满五层定位，不需要再逐个选标签</b>；':'')
    +'下方<b>V1–V5 五段提示词</b>已按官方规则装配完毕，可逐版复制。'
    +'<b>注意：</b>页面最上方的单条「最终提示词」用的是导入时的默认定位，不会随你看哪一版变化；'
    +'想让单段也变成选中的那张脸，请在候选卡片点「设为本版 · 写入单段提示词」。'
    +'差异矩阵下方有「实测同质化体检」，会指出最相似的一对与跨版共有的拉平词。'
    +'跨地域／跨媒介的改编提案没有自动应用（Skill 要求确认后才改原设定），想用请点「切换备选方案」。'
    +'仍需你确认的只有：核心角色假设、地域与媒介、造型假设——原文没写，模型不许替你定案。</p>'
    +'<div class="ai-next-btns">'
    +'<button class="btn pri" onclick="aiGoResult(\'variants\')">↓ 看 V1–V5 五版候选</button>'
    +(hasA?'<button class="btn" onclick="aiGoResult(\'anchors\')">看 A/B/C 三栏分层</button>':'')
    +(nAlt?'<button class="btn" onclick="aiGoResult(\'proposals\')">切换备选方案（'+nAlt+' 套）</button>':'')
    +'<button class="btn" onclick="aiNav(\'ai\')">回 AI 与数据页</button>'
    +'</div>'
    +'<p class="ai-next-tip">五版各对应 1 张白底四视图表格，选定 1 版后才展开全员；程序不生成图片、不创建项目、不消耗额度。</p></div>';
  if(b){b.innerHTML=main;b.classList.remove('hidden');}
  if(c){
    c.classList.remove('hidden');
    c.innerHTML='<div class="ai-next-hd"><b>✓ 导入成功，页面已自动切到「结果与五版」</b><span>'+esc(did.join('、'))+'</span></div>'
      +'<div class="ai-next-btns" style="margin-top:8px"><button class="btn pri" onclick="aiNav(\'result\')">去看五版候选 →</button></div>';
  }
}
function aiGoResult(where){
  if(where==='anchors'){
    aiNav('guide'); if(typeof jump==='function')jump(0);
    setTimeout(function(){var t=document.getElementById('anchorArea');if(t)t.scrollIntoView({behavior:'smooth',block:'center'});},180);
    return;
  }
  if(where==='proposals'){
    aiNav('guide'); if(typeof jump==='function')jump(1);
    setTimeout(function(){
      var box=document.getElementById('aiProposals2');
      if(box){var dt=box.querySelector('details');if(dt)dt.open=true;box.scrollIntoView({behavior:'smooth',block:'center'});}
    },180);
    return;
  }
  aiNav('result');
  setTimeout(function(){
    if(where==='variants'&&VAR_ACTIVE&&VAR_ACTIVE.ai){VAR_OPEN=true;try{aiRenderVariants(VAR_ACTIVE.data,true);}catch(e){}}
    var t=document.getElementById(where==='variants'?'variantCard':'promptBox');
    if(t)t.scrollIntoView({behavior:'smooth',block:'start'});
  },180);
}
function aiImportPaste(){
  var e=document.getElementById('aiPaste');
  if(!e||!e.value.trim()){
    aiPasteState('<b>框还是空的。</b>把 AI 跑完的 <code>flova-ai-result.json</code> 内容整段粘进来，再点这个按钮。','bad');
    toast('先粘贴结果 JSON'); if(e)e.focus(); return;
  }
  var kind=aiPasteCheck();
  if(kind==='task'){
    aiLog('你粘的是任务包（发给 AI 的输入），还没有结果可导入。请把这段内容发给我执行，或直接把故事贴进对话。',true);
    toast('这是任务包，不是结果'); return;
  }
  if(kind==='text'){
    aiLog('导入失败：不是合法 JSON。若这是故事，请点「把这段当故事填入」；若是 AI 回复，请只复制 {…} 部分。',true);
    toast('不是合法 JSON'); return;
  }
  aiImportText(e.value,true);
}
function aiImportText(txt,fromPaste){
  var d;
  try{d=JSON.parse(txt);}catch(e){aiLog('导入失败：不是合法 JSON（'+e.message+'）',true);toast('导入失败：JSON 不合法');return;}
  if(d&&(d.format==='flova-ai-task/v1'||(d.skillDocs&&d.prompts))){
    aiLog('你导入的是任务包（发给 AI 的输入），不是跑完的结果。请把它发给我执行，或直接把故事贴进对话。',true);
    toast('这是任务包，不是结果');
    if(fromPaste)aiPasteCheck();
    return;
  }
  var story=null,vars=null;
  if(d&&d.format==='flova-ai-result/v1'){story=d.story||null;vars=d.variants||null;}
  else if(d&&(d.proposals||d.A||d.B)){story=d;}
  else if(d&&d.variants&&d.matrix){vars=d;}
  if(!story&&!vars){aiLog('导入失败：未识别到 story 或 variants 结果',true);toast('未识别到可导入的结果');return;}
  AI_VARIANT_BACKUP=null;AI_ACTIVE_VARIANT=-1;
  var did=[];
  if(story){
    AI_ANCHORS=story;
    AI_PROPOSALS=Array.isArray(story.proposals)?story.proposals.slice(0,3):[];
    var st=(d&&d.storyText)||story.storyText;
    if(typeof st==='string'&&st)S.story=st;
    S.analyzed=true;AI_LAST_STORY=S.story||'';
    did.push('故事分层 + '+AI_PROPOSALS.length+' 套提案');
    /* 关键：把与当前定位一致的提案写回向导状态，用户不必再逐个选标签 */
    var auto=aiPickAutoProposal();
    if(auto>=0&&aiApplyProposalData(auto)){
      AI_APPLIED=auto;
      did.push('五层定位已自动填满（方案 '+(auto+1)+'）');
    }
  }
  if(vars&&Array.isArray(vars.variants)&&vars.variants.length>=5){
    VAR_ACTIVE={ai:true,matrix:aiNormMatrix(vars.matrix),data:vars};
    VAR_OPEN=true;
    did.push('V1–V5 五版候选');
  }
  render();
  aiDrawProposals();
  /* 立刻把五版装配好，不等用户再点「生成 5 版候选」 */
  if(VAR_ACTIVE&&VAR_ACTIVE.ai){try{aiRenderVariants(VAR_ACTIVE.data,true);}catch(e){}}
  try{if(typeof save==='function')save();}catch(e){}
  aiLog('导入成功：'+did.join('、')+'。定位已自动回填，五版已展开，无需再手选标签。'
    +(S.channel==='model'?'当前是特殊通道，五版候选请切回一般通道查看。':''));
  toast('已导入：'+did.join('、'));
  aiShowNext(did,txt);
  aiNav('result');
}
function aiBuiltinVariants(){VAR_ACTIVE=null;buildVariants();}

/* ---------- 覆盖：让 AI 结果在 render() 后不被正则版本覆盖 ---------- */
var AI_ORIG_drawAnchor=window.drawAnchor;
window.drawAnchor=function(){
  if(AI_ANCHORS){aiDrawAnchorInto(AI_ANCHORS);return;}
  if(AI_ORIG_drawAnchor)return AI_ORIG_drawAnchor.apply(this,arguments);
};
var AI_ORIG_buildVariants=window.buildVariants;
window.buildVariants=function(silent){
  if(S.channel!=='model'&&VAR_ACTIVE&&VAR_ACTIVE.ai){aiRenderVariants(VAR_ACTIVE.data,true);return;}
  return AI_ORIG_buildVariants.apply(this,arguments);
};
function aiClearAI(){
  AI_ANCHORS=null;AI_PROPOSALS=[];VAR_ACTIVE=null;VAR_OPEN=false;VAR_CACHE=null;AI_APPLIED=-1;
  AI_VARIANT_BACKUP=null;AI_ACTIVE_VARIANT=-1;
  var nc=document.getElementById('aiNextCard'); if(nc){nc.classList.add('hidden');nc.innerHTML='';}
  var bn=document.getElementById('aiResultBanner'); if(bn){bn.classList.add('hidden');bn.innerHTML='';}
  render();
  var vb=document.getElementById('variantBox');
  if(vb)vb.innerHTML='<div class="kw" style="margin:0">点「生成 5 版候选」或「AI 按 Skill 生成 V1–V5」后，这里会给出差异矩阵与 5 段完整提示词。</div>';
  aiDrawProposals();
  toast('已清除 AI 结果，回到手动模式（已填的定位保留）');
}

/* ---------- 初始化：把按钮与面板挂到既有界面 ---------- */
function aiInit(){
  /* 设置与流程各自放进独立子页容器，与 #viewWiz 平级，不再挂在工作台每一步上方 */
  var wiz=document.getElementById('viewWiz');
  var pages='<div id="viewAI" class="hidden">'+AI_SETUP_LEAD+AI_SETUP_HTML+'</div>'
           +'<div id="viewFlow" class="hidden">'+AI_FLOW_LEAD+AI_FLOW_CARD+'</div>';
  if(wiz)wiz.insertAdjacentHTML('afterend',pages);
  else document.body.insertAdjacentHTML('beforeend',pages);
  var fb=document.getElementById('aiFlowBody'); if(fb)fb.innerHTML=AI_FLOW_HTML||'';
  try{
    if(localStorage.getItem('flova-ai-flow-open')==='0'&&fb){
      fb.classList.add('hidden');
      var ft=document.getElementById('aiFlowToggle'); if(ft)ft.textContent='展开正文';
    }
  }catch(e){}
  var b0=document.querySelector('[data-step="0"] .btn.pri');
  if(b0)b0.insertAdjacentHTML('afterend','<button class="btn ai-run" onclick="aiAnalyzeStory()">AI 读故事（按 Skill 分层）</button>'
    +'<button class="btn" onclick="aiNav(\'ai\')">AI 与数据页 →</button>');
  var sb=document.getElementById('suggestBox');
  if(sb)sb.insertAdjacentHTML('afterend','<div id="aiProposals1"></div>');
  var card2=document.querySelector('[data-step="1"] .card');
  if(card2)card2.insertAdjacentHTML('afterbegin',
    '<div class="ai-bar"><div class="t"><b>AI 视觉组合提案</b> · 导入结果时首选方案已自动填入下方定位；备选方案收在折叠区里，需要时再展开。</div>'
    +'<button class="btn ai-run" onclick="aiProposeStyles()">AI 提案 2–3 种组合</button></div><div id="aiProposals2"></div>');
  var vb=document.querySelector('#variantCard .btn');
  if(vb){
    vb.setAttribute('onclick','aiBuiltinVariants()');
    vb.insertAdjacentHTML('afterend','<button class="btn ai-run" onclick="aiGenVariants()">AI 按 Skill 生成 V1–V5</button>');
  }
  var p0=document.querySelector('[data-step="0"] .sub');
  if(p0)p0.innerHTML='粘贴小说片段、剧本、人物设定或一句话梗概；<b>「AI 与数据」子页里的故事框与这里是同一份内容</b>，自动同步。手动模式只做线索检出；在子页导出任务包交给 AI 后，由模型按「导演选角」Skill 原文做分层与提案，导入结果时定位会自动填满。';
  var storyEl=document.getElementById('story');
  if(storyEl)storyEl.addEventListener('input',function(){
    S.story=this.value;
    var a=document.getElementById('aiStory'); if(a&&a.value!==this.value)a.value=this.value;
    aiStoryCount(this.value);
  });
  aiLoadCfg();
  try{
    AI_HIDE_ENTRY=localStorage.getItem('flova-ai-hide-entry')==='1';
    if(AI_HIDE_ENTRY){var ta=document.getElementById('tabAI');if(ta)ta.style.display='none';}
    var hcb=document.getElementById('aiHideEntry');if(hcb)hcb.checked=AI_HIDE_ENTRY;
    if(localStorage.getItem('flova-ai-setup-collapsed')==='1'){
      var c=document.getElementById('aiSetupCard');if(c)c.classList.add('collapsed');
      var tg=document.getElementById('aiSetupToggle');if(tg)tg.textContent='展开设置';
    }
  }catch(e){}
  aiFillForm(); aiUpdateBadge(); aiDrawProposals();
  aiSyncStoryFromMain();
  var r=AI_SAMPLE_RESULT||{};
  var sb=document.getElementById('aiSampleBtn');
  if(sb&&r.title)sb.textContent='载入跑好的结果 · '+r.title;
  var sn=document.getElementById('aiSampleNote');
  if(sn){
    var nA=(r.story&&Array.isArray(r.story.A))?r.story.A.length:0;
    var nP=(r.story&&Array.isArray(r.story.proposals))?r.story.proposals.length:0;
    var nV=(r.variants&&Array.isArray(r.variants.variants))?r.variants.variants.length:0;
    sn.innerHTML='已内嵌 WorkBuddy 按 6 份 Skill 原文跑好的结果'+(r.title?'（<b>'+esc(r.title)+'</b>）':'')
      +'：'+nA+' 条文本锚点、'+nP+' 套视觉提案、V1–V'+nV+' 五版候选；点一下即可完整回填，无需任何密钥。'
      +'要换成自己的故事，把故事贴到本页 ① 后导出任务包发我。';
  }
  /* 路由初始化：优先用地址栏 hash，否则回工作台 */
  var init=String(location.hash||'').replace(/^#\/?/,'').split(/[?&]/)[0];
  if(AI_PAGES.indexOf(init)<0)init='guide';
  aiNav(init);
}
/* 主脚本的 render() 会把 S.story 写回 #story，随后同步到子页的故事框 */
var AI_ORIG_render=window.render;
window.render=function(){
  var r=AI_ORIG_render?AI_ORIG_render.apply(this,arguments):undefined;
  aiSyncStoryFromMain();
  return r;
};
aiInit();
