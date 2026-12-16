# -*- coding: utf-8 -*-
"""
build_stage.py —— 把 index.html 重构为「单焦点主舞台」外壳。

设计依据（严格取自 Flova 导演选角 Skill 与参考文件）：
  主文 §1 输入支持「简短需求 / 小说片段 / 剧本 / 人物设定文档」
  主文 §2-1 文本读取与分层：AI 复述理解、文本锚点、可设计区域
  主文 §2-2 视觉方针：缺失媒介/画风/基调时提出 2-3 种组合并请求选择
  主文 §3.1 五层定位法：「定位不应做成问卷」
  主文 §3.9 用户共创：「使用户无需填术语表、读长篇内部析」「问一个当下最重要
            的问题，必要时给 2-3 个简洁选项」
  style-exploration §一：「给用户的提问应短」「明确已有答案的项不重复询问」
  style-exploration §七：「不连续抛出多个长问卷」
  casting-variation §一 三栏约束（明确锁定 / 剧情必需 / 可自由开发）
  face-design §二 必备字段「不需要毫米或固定黄金比例」→ 点阵图相对档位
  face-design §三 六组结构方向「每次只取一组主关系再个性化」
  prompt-writing §一 三段装配

职责边界：
  用户 = 给故事 / 做 2-3 选 1 / 五官身材参数化调整
  AI   = 读故事分层、提视觉提案、设计 V1-V5 强差异矩阵
  程序 = 三段装配提示词、固定四视展示块、提交前体检、差异质检
  全程只产出提示词文本，不生成图片、不代替用户确认。

实现策略：保留全部引擎 DOM 与 193 个函数（零回归），新增一个默认可见的
单焦点主舞台；旧 6 Tab 工作台收进「工具」抽屉，按需调出。
"""
import io, os, re, sys, json

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'index.html')

# 初始密钥：只是「首次打开时的预填值」，不是硬编码凭据。
# 用户随时可在页面右上角「连接 AI」里覆盖 / 显示 / 清空；换密钥不需要改代码。
# 用户已确认保留明文预填（不追求零明文）：源码里直接带密钥作为首次打开的初始值即可。
# 若日后想零明文，把下面留空并在界面里粘贴即可；同目录 api-key.local.txt 可覆盖此初始值。
DEFAULT_API_KEY = ''
# 可选：与本脚本同目录放一个 api-key.local.txt（第一行写密钥），会优先作为初始值。
_local = os.path.join(HERE, 'api-key.local.txt')
try:
    if os.path.exists(_local):
        _v = io.open(_local, encoding='utf-8').read().strip().splitlines()
        if _v and _v[0].strip():
            DEFAULT_API_KEY = _v[0].strip()
except Exception:
    pass

HEADER = r'''<!-- STAGE_HEADER_START -->
<header>
  <div class="hd">
    <div class="brand"><span class="s-mark">&#9670;</span><b>导演选角</b><em>角色设定与视觉选角</em></div>
    <div class="s-prog"><span class="s-prog-lbl" id="sProgLbl">01 / 05</span><i class="on"></i><i></i><i></i><i></i><i></i></div>
    <div class="s-act">
      <button class="s-link" id="sBtnApi" onclick="stageApi()"><i class="s-dot" id="sApiDot"></i><span id="sApiLbl">连接 AI</span></button>
      <button class="s-icon" id="sBtnBasis" onclick="stageBasis()">依据</button>
      <button class="s-icon" id="sBtnTools" onclick="stageTools()">工具 <span style="letter-spacing:2px">&#8943;</span></button>
    </div>
  </div>
  <!-- 旧版 6 个 Tab 的 id 保留（引擎 aiNav 会按 id 取元素），但不再呈现 -->
  <div id="legacyTabs" style="display:none">
    <button id="tabWiz" class="on" onclick="aiNav('guide')">工作台</button>
    <button id="tabOut" onclick="aiNav('result')">结果与五版</button>
    <button id="tabAI" onclick="aiNav('ai')">AI 与数据</button>
    <button id="tabFlow" onclick="aiNav('flow')">完整流程</button>
    <button id="tabMet" onclick="aiNav('method')">方法论</button>
    <button id="tabDot" onclick="aiNav('dotmap')">人物点阵图</button>
    <span class="ai-badge" id="aiBadge" onclick="aiNav('ai')">AI</span>
  </div>
</header>
<!-- STAGE_HEADER_END -->

<div id="sDrawerBar">
  <button class="s-btn" onclick="stageCloseDrawer()">&#8592; 回到引导</button>
  <span id="sDrawerTitle" style="font-size:12px;color:var(--s-muted);margin:0 8px">高级工作台</span>
  <button class="s-icon" onclick="aiNav('guide')">7 步向导</button>
  <button class="s-icon" onclick="aiNav('dotmap')">人物点阵图</button>
  <button class="s-icon" onclick="aiNav('result')">结果与五版</button>
  <button class="s-icon" onclick="aiNav('ai')">AI 与数据</button>
  <button class="s-icon" onclick="aiNav('flow')">完整流程</button>
  <button class="s-icon" onclick="aiNav('method')">方法论</button>
</div>

<div id="stage">
  <div class="s-wrap">
    <div class="s-kicker" id="sKicker"></div>
    <h1 class="s-title" id="sTitle"></h1>
    <p class="s-lead" id="sLead"></p>
    <div class="s-rule"></div>
    <div id="sBody"></div>
    <div id="sGlobalState" class="sa-state" hidden></div>
    <div id="sFoot"></div>
  </div>
</div>

<div id="sBasis"></div>
<div id="sTools"></div>
<div id="sApi"></div>
<!-- STAGE_MARKUP_END -->'''

CSS = r'''<style id="stageCss">
/* ============ 单焦点主舞台：视觉层 ============ */
:root{
  --s-bg:#f7f8fa; --s-paper:#fff;
  --s-ink:#16202c; --s-ink2:#465366; --s-muted:#8a95a5; --s-faint:#aeb7c4;
  --s-line:#e3e8ee; --s-line2:#eef1f5;
  --s-brand:#1d3b5c; --s-brand2:#315d8c; --s-warm:#a9522b;
  --s-ok:#1a7a52; --s-ok-bg:#eaf6f0;
}
body{background:var(--s-bg)}
body .chanbar,
body footer,
body #app,
body .tabs,
body .hd-act{display:none!important}
body header{background:rgba(255,255,255,.93);border-bottom:1px solid var(--s-line)}
body .hd{max-width:1180px;padding:15px 32px;gap:22px}
body .brand{gap:11px;align-items:center}
body .brand b{font-size:16px;letter-spacing:.02em}
.s-mark{color:var(--s-warm);font-size:13px;line-height:1}
.brand em{font-style:normal;font-size:11.5px;color:var(--s-muted);border-left:1px solid var(--s-line);padding-left:11px;letter-spacing:.04em}
.s-prog{display:flex;gap:5px;margin-left:auto;align-items:center}
.s-prog i{width:26px;height:2px;background:var(--s-line);display:block;border-radius:2px;transition:background .2s}
.s-prog i.done{background:#aebfd0}
.s-prog i.on{background:var(--s-brand)}
.s-prog-lbl{font-size:10.5px;color:var(--s-muted);margin-right:12px;letter-spacing:.12em;font-variant-numeric:tabular-nums}
.s-act{display:flex;gap:4px}
.s-icon{border:1px solid transparent;background:transparent;color:var(--s-ink2);font-size:12px;padding:6px 11px;border-radius:6px;white-space:nowrap}
.s-icon:hover{background:#eef1f5;color:var(--s-ink)}

/* 抽屉打开 = 显示旧工作台（作为高级模式），隐藏主舞台 */
body.drawer-on #app{display:grid!important}
body.drawer-on footer{display:block!important}
body.drawer-on .chanbar{display:block!important}
body.drawer-on #stage{display:none!important}
#sDrawerBar{position:sticky;top:56px;z-index:35;display:none;background:#fff;border-bottom:1px solid var(--s-line);padding:9px 26px;align-items:center;gap:4px;flex-wrap:wrap}
body.drawer-on #sDrawerBar{display:flex}

/* 主体排版 */
#stage{min-height:calc(100vh - 58px)}
.s-wrap{max-width:790px;margin:0 auto;padding:70px 30px 130px}
.s-kicker{font-size:10.5px;letter-spacing:.16em;color:var(--s-warm);font-weight:700;margin-bottom:20px}
.s-title{font-size:34px;line-height:1.3;letter-spacing:-.025em;margin:0 0 16px;font-weight:700;color:var(--s-ink)}
.s-lead{font-size:14.5px;line-height:1.95;color:var(--s-ink2);margin:0 0 38px;max-width:660px}
.s-rule{height:1px;background:var(--s-line);margin:0 0 40px}
.s-sec{margin:0 0 34px}
.s-sect{font-size:10.5px;letter-spacing:.13em;color:var(--s-muted);font-weight:700;margin:0 0 14px;text-transform:uppercase}
.s-sum{font-size:14px;line-height:2;color:var(--s-ink2);border-left:2px solid var(--s-brand);padding:2px 0 2px 18px;margin:0 0 34px}
.s-empty{padding:26px;border:1px dashed var(--s-line);border-radius:8px;color:var(--s-muted);font-size:13px;line-height:1.9;background:#fff}
.s-note{margin-top:40px;padding-top:20px;border-top:1px solid var(--s-line2);font-size:11.5px;line-height:1.95;color:var(--s-muted)}
.s-note b{color:var(--s-ink2)}
.s-src{font-size:10px;color:var(--s-faint);margin-left:8px;white-space:nowrap}

/* 操作 */
.s-actions{display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:30px}
.s-btn{border:1px solid var(--s-line);background:#fff;color:var(--s-ink2);border-radius:6px;padding:10px 18px;font-size:12.5px;font-weight:600;transition:all .15s}
.s-btn:hover{border-color:var(--s-brand2);color:var(--s-brand)}
.s-btn.pri{background:var(--s-brand);border-color:var(--s-brand);color:#fff}
.s-btn.pri:hover{background:var(--s-brand2);border-color:var(--s-brand2);color:#fff}
.s-btn.ghost{border-color:transparent;background:transparent;color:var(--s-muted);font-weight:500;text-decoration:underline;text-underline-offset:3px}
.s-btn.ghost:hover{color:var(--s-brand)}
.s-btn.sm{padding:7px 12px;font-size:11.5px}
.s-btn[disabled]{opacity:.45;cursor:default}

/* ① 故事输入栏 —— 默认唯一主控件 */
.s-story{width:100%;min-height:200px;border:0;border-bottom:1px solid var(--s-line);background:transparent;resize:vertical;font-size:16px;line-height:2.05;color:var(--s-ink);padding:2px 2px 18px;outline:none;font-family:inherit}
.s-story:focus{border-bottom-color:var(--s-brand)}
.s-story::placeholder{color:#b9c2cd}
.s-fieldhint{font-size:11.5px;color:var(--s-muted);margin-top:14px;line-height:1.9}
.s-fold{margin-top:22px;padding:18px 20px;border:1px solid var(--s-line);border-radius:8px;background:#fff}
.s-fold[hidden]{display:none}
.s-fold h4{margin:0 0 6px;font-size:12.5px}
.s-fold p{margin:0 0 12px;font-size:11.5px;color:var(--s-muted);line-height:1.8}
.s-area{width:100%;min-height:130px;border:1px solid var(--s-line);border-radius:6px;padding:10px 12px;font:11.5px/1.75 ui-monospace,SFMono-Regular,Consolas,monospace;resize:vertical;outline:none;background:#fbfcfd}
.s-area:focus{border-color:var(--s-brand2)}

/* ② 三栏约束 */
.s-abc{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}
.s-col{border:1px solid var(--s-line);border-radius:8px;padding:16px 16px 14px;background:#fff}
.s-col h4{margin:0 0 3px;font-size:12.5px;display:flex;align-items:center;gap:7px}
.s-col .cs{font-size:10.5px;color:var(--s-muted);margin:0 0 12px;line-height:1.65}
.s-col ul{margin:0;padding-left:15px;font-size:11.5px;line-height:1.85;color:var(--s-ink2)}
.s-col li{margin-bottom:7px}
.s-q{display:block;font-size:10px;color:var(--s-faint);line-height:1.6;margin-top:2px}
.s-col details{margin-top:8px;font-size:11px;color:var(--s-brand2);cursor:pointer}
.s-badge-n{display:inline-flex;min-width:17px;height:17px;align-items:center;justify-content:center;border-radius:4px;background:var(--s-line2);color:var(--s-muted);font-size:10px;font-weight:700}
.s-warn{margin:0 0 26px;padding:14px 16px;border-left:2px solid var(--s-warm);background:#fdf7f3;border-radius:0 6px 6px 0;font-size:11.5px;line-height:1.9;color:var(--s-ink2)}
.s-warn b{color:var(--s-ink)}

/* 提案卡 / 特征卡 */
.s-cards{display:grid;gap:10px}
.s-card{border:1px solid var(--s-line);border-radius:8px;padding:16px 18px;background:#fff;cursor:pointer;transition:border-color .15s,box-shadow .15s}
.s-card:hover{border-color:var(--s-brand2)}
.s-card.on{border-color:var(--s-brand);box-shadow:inset 3px 0 0 var(--s-brand)}
.s-card .ct{font-size:13.5px;font-weight:650;display:flex;justify-content:space-between;align-items:flex-start;gap:12px;color:var(--s-ink)}
.s-card .cm{font-size:11.5px;color:var(--s-muted);line-height:1.85;margin-top:8px}
.s-card .cm b{color:var(--s-ink2);font-weight:600}
.s-tag{font-size:10px;border:1px solid var(--s-line);border-radius:4px;padding:2px 7px;color:var(--s-muted);white-space:nowrap;font-weight:500}
.s-card.on .s-tag{border-color:var(--s-brand);color:var(--s-brand)}
.s-grid2{display:grid;grid-template-columns:1fr 1fr;gap:10px}
@media(max-width:720px){.s-abc,.s-grid2{grid-template-columns:1fr}.s-wrap{padding:44px 20px 100px}.s-title{font-size:27px}}

/* 输入行 */
.s-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px}
.s-input{flex:1;min-width:240px;border:0;border-bottom:1px solid var(--s-line);background:transparent;padding:9px 2px;font-size:14px;outline:none;color:var(--s-ink);font-family:inherit}
.s-input:focus{border-bottom-color:var(--s-brand)}
.s-kv{display:grid;grid-template-columns:96px 1fr;gap:6px 14px;font-size:11.5px;line-height:1.9;color:var(--s-ink2);margin:0 0 24px}
.s-kv b{color:var(--s-muted);font-weight:500}

/* ③ 点阵图状态 */
.s-dm{border:1px solid var(--s-line);border-radius:8px;padding:20px;background:#fff;display:flex;justify-content:space-between;align-items:center;gap:20px;flex-wrap:wrap}
.s-dm .dt{font-size:13px;font-weight:600;margin-bottom:5px}
.s-dm .ds{font-size:11.5px;color:var(--s-muted);line-height:1.85;max-width:460px}
.s-state{font-size:10.5px;color:var(--s-ok);background:var(--s-ok-bg);border-radius:4px;padding:2px 8px;display:inline-block;margin-top:7px}
.s-state.off{color:var(--s-muted);background:var(--s-line2)}

/* ④ 五版 */
.s-mtx{width:100%;border-collapse:collapse;font-size:11px;background:#fff;border:1px solid var(--s-line);border-radius:8px;overflow:hidden}
.s-mtx th,.s-mtx td{border-bottom:1px solid var(--s-line2);padding:8px 9px;text-align:left;vertical-align:top;line-height:1.65}
.s-mtx th{background:#fafbfd;color:var(--s-muted);font-weight:600;font-size:10.5px;white-space:nowrap}
.s-mtx td:first-child{color:var(--s-ink2);font-weight:600;white-space:nowrap;width:120px}
.s-vt{border:1px solid var(--s-line);border-radius:8px;padding:15px 17px;background:#fff;cursor:pointer;margin-bottom:9px;transition:border-color .15s}
.s-vt:hover{border-color:var(--s-brand2)}
.s-vt.on{border-color:var(--s-brand);box-shadow:inset 3px 0 0 var(--s-brand)}
.s-vt h4{margin:0 0 7px;font-size:12.5px;display:flex;justify-content:space-between;gap:10px}
.s-vt p{margin:0;font-size:11.5px;color:var(--s-muted);line-height:1.85}
.s-vt p+p{margin-top:5px}
.s-qa{font-size:11.5px;color:var(--s-ink2);background:#fafbfd;border:1px solid var(--s-line);border-radius:6px;padding:11px 14px;margin:0 0 20px;line-height:1.85}

/* ⑤ 提示词 */
.s-pre{background:#fff;border:1px solid var(--s-line);border-radius:8px;padding:20px 22px;white-space:pre-wrap;word-break:break-word;font:12px/2 ui-monospace,SFMono-Regular,Consolas,"Microsoft YaHei",monospace;color:var(--s-ink2);max-height:520px;overflow:auto;margin:0}
.s-chk{display:flex;flex-wrap:wrap;gap:7px;margin:0 0 20px}
.s-chk span{font-size:10.5px;border:1px solid var(--s-line);border-radius:4px;padding:4px 9px;color:var(--s-muted);background:#fff}
.s-chk span.ok{color:var(--s-ok);border-color:#bfe3d0;background:var(--s-ok-bg)}
.s-chk span.bad{color:#b23b2e;border-color:#f0c9c4;background:#fdf0ee}

/* 浮层 */
#sBasis,#sTools{position:fixed;right:26px;top:62px;z-index:60;background:#fff;border:1px solid var(--s-line);border-radius:10px;box-shadow:0 18px 50px rgba(20,35,60,.14);display:none}
#sBasis{width:350px;max-height:72vh;overflow:auto;padding:20px 22px}
#sTools{width:236px;padding:8px}
#sBasis.on,#sTools.on{display:block}
#sBasis h4{margin:0 0 4px;font-size:13px}
#sBasis .sb-sub{font-size:11px;color:var(--s-muted);margin-bottom:14px;line-height:1.7}
.sb-i{border-top:1px solid var(--s-line2);padding:11px 0;font-size:11.5px;line-height:1.85;color:var(--s-ink2)}
.sb-i b{display:block;color:var(--s-ink);font-size:11.5px;margin-bottom:2px}
.sb-i code{font-size:10.5px;color:var(--s-warm);background:#fbf3ef;padding:1px 4px;border-radius:3px}
#sTools .grp{font-size:10px;color:var(--s-muted);padding:9px 11px 4px;letter-spacing:.11em}
#sTools button{display:block;width:100%;text-align:left;border:0;background:transparent;padding:9px 11px;border-radius:6px;font-size:12.5px;color:var(--s-ink2)}
#sTools button:hover{background:#eef1f5;color:var(--s-ink)}
#sTools hr{border:0;border-top:1px solid var(--s-line2);margin:6px 4px}

/* 顶栏连接状态（常驻但极轻：只有状态本身，不占主舞台） */
.s-link{display:inline-flex;align-items:center;gap:7px;border:0;background:transparent;color:var(--s-ink2);font-size:11.5px;padding:6px 10px;border-radius:6px;margin-right:4px}
.s-link:hover{background:#eef1f5;color:var(--s-ink)}
.s-dot{width:6px;height:6px;border-radius:50%;background:#c3ccd6;display:inline-block;flex:none}
.s-dot.on{background:var(--s-ok);box-shadow:0 0 0 3px var(--s-ok-bg)}
.s-dot.err{background:#c0503c;box-shadow:0 0 0 3px #fdf0ee}

/* 连接设置浮层 */
#sApi{position:fixed;right:26px;top:62px;z-index:61;width:392px;max-height:82vh;overflow:auto;background:#fff;border:1px solid var(--s-line);border-radius:10px;box-shadow:0 18px 50px rgba(20,35,60,.14);display:none;padding:20px 22px}
#sApi.on{display:block}
#sApi h4{margin:0 0 4px;font-size:13px}
.sa-sub{font-size:11px;color:var(--s-muted);line-height:1.8;margin:0 0 16px}
.sa-row{display:grid;grid-template-columns:88px 1fr;gap:9px;align-items:center;margin-bottom:11px}
.sa-row>label{font-size:11px;color:var(--s-muted);line-height:1.5}
.sa-in{width:100%;border:1px solid var(--s-line);border-radius:5px;padding:7px 9px;font-size:11.5px;color:var(--s-ink);background:#fbfcfd;outline:none;font-family:inherit}
.sa-in:focus{border-color:var(--s-brand2);background:#fff}
.sa-in.mono{font:11px/1.5 ui-monospace,SFMono-Regular,Consolas,monospace}
.sa-key{display:flex;gap:5px}
.sa-key .sa-in{flex:1;min-width:0}
.sa-mini{border:1px solid var(--s-line);background:#fff;color:var(--s-muted);border-radius:5px;font-size:10.5px;padding:0 8px;white-space:nowrap}
.sa-mini:hover{color:var(--s-brand);border-color:var(--s-brand2)}
.sa-ck{display:flex;align-items:center;gap:6px;font-size:11px;color:var(--s-ink2);grid-column:2;line-height:1.6}
.sa-ck input{margin:0}
.sa-tip{grid-column:2;font-size:10.5px;line-height:1.75;color:var(--s-warm);background:#fdf7f3;border-radius:5px;padding:7px 9px;margin:-2px 0 10px}
.sa-url{grid-column:2;font-size:11px;line-height:1.6;color:var(--s-ink2);background:var(--s-bg);border:1px solid var(--s-line2);border-radius:5px;padding:7px 9px;word-break:break-all}
.sa-adv{margin:4px 0 12px;font-size:11px;color:var(--s-brand2)}
.sa-adv summary{cursor:pointer;outline:none}
.sa-adv .sa-row{margin-top:11px}
.sa-act{display:flex;gap:7px;align-items:center;margin-top:4px;flex-wrap:wrap}
.sa-state{font-size:10.5px;line-height:1.75;color:var(--s-muted);margin-top:12px;padding-top:11px;border-top:1px solid var(--s-line2);min-height:17px}
.sa-state.ok{color:var(--s-ok)}
.sa-state.err{color:#b23b2e}
.sa-state.busy{color:var(--s-brand2)}
.sa-state[hidden]{display:none}

/* 阶段 01 主路径 */
.s-run{display:flex;align-items:center;gap:10px;flex-wrap:wrap;margin-top:26px}
.s-run .s-btn.pri{padding:12px 24px;font-size:13px}
.s-runmeta{font-size:11px;color:var(--s-muted);line-height:1.7}
.s-more{margin-top:18px}
.s-more summary{font-size:11.5px;color:var(--s-muted);cursor:pointer;display:inline-block;padding:4px 0;outline:none}
.s-more summary:hover{color:var(--s-brand)}
.s-more .s-fold{margin-top:12px}
.s-moreacts{display:flex;gap:6px;flex-wrap:wrap;margin-top:10px}
.s-busy{display:inline-flex;align-items:center;gap:8px;font-size:11.5px;color:var(--s-brand2);margin-left:2px}
.s-busy i{width:7px;height:7px;border-radius:50%;background:var(--s-brand2);animation:saPulse 1s infinite}
@keyframes saPulse{0%,100%{opacity:.25}50%{opacity:1}}
@media(max-width:720px){#sApi{right:12px;left:12px;width:auto}}
</style>'''

# ---------------------------------------------------------------- 主舞台 JS
JS = r'''<script id="stageJs">
/* ===================================================================
   单焦点主舞台（Stage）
   职责：用户只做「给故事 / 2-3 选 1 / 五官身材参数化」；其余由 AI 按
   Skill 执行、由引擎装配。旧引擎 193 个函数与 DOM 全部保留，此处只读
   状态、调函数，不改动引擎逻辑，保证零回归。
   =================================================================== */
(function(){
'use strict';
var KEY='flova-stage-v1';
var ST={step:1,story:'',proposal:-1,picked:-1,imported:false,role:'',temper:''};
try{var o=JSON.parse(localStorage.getItem(KEY)||'null');if(o&&typeof o==='object'){for(var k in ST){if(o[k]!==undefined)ST[k]=o[k];}}}catch(e){}
function save(){try{localStorage.setItem(KEY,JSON.stringify(ST));}catch(e){}}

var STAGES=[
 {kicker:'阶段 01 / 05 · 主文 §1 输入 / §2-1 文本读取与分层',
  title:'从一段故事开始',
  lead:'把小说片段、剧本或人物设定放在这里。点一下，模型会带着 6 份「导演选角」Skill 原文来读它：区分哪些是故事写死的事实、哪些是剧情必需、哪些留给你设计，并给出 2–3 套视觉方向与五版差异设计。你不需要填任何术语表。',
  basis:[['主文 §1 · 输入','支持简短需求、小说片段、剧本、人物设定文档、演员列表；优先遵循用户指定的角色名、年龄、身份、外貌、媒介与风格。'],
         ['主文 §2-1 · 文本分层','整合称呼，提取人物、关系、年龄、时代、世界观、外貌与服饰；区分明确特征、定稿参考与可设计空间，简洁复述后引导用户补充。'],
         ['为什么必须由模型做','A/B/C 分层、2–3 套提案、V1–V5 强差异都是语义判断，正则与词库无法替代；Skill 原文作为 system prompt 原样发送。程序只做「字面装配 / 四视展示块 / 提交前体检」，不改写官方字面条款。'],
         ['主文 §3.9 · 用户共创','「使用户无需填术语表、读长篇内部析」，每阶段问一个当下最重要的问题。'],
         ['边界','只产出提示词文本，不生成图片、不创建项目、不代替用户确认、不消耗生成额度；密钥只发给你指定的接口地址。']]},
 {kicker:'阶段 02 / 05 · 主文 §2-1 / §2-2 / §3.1 / style-exploration §一',
  title:'先确认 AI 读懂了什么',
  lead:'下面是 AI 对故事的分层与 2–3 套视觉组合提案。按 Skill 要求，缺失的媒介、画风与基调必须先提案请你选，不能擅自定案；你只需要选一套，并确认三件事。',
  basis:[['casting-variation §一 · 三栏约束','用户明确锁定 / 剧情确实必需 / 可自由开发。不能因「具体描述」把所有未知细节都冻结。'],
         ['主文 §2-2 · 视觉方针','缺失媒介、画风或主题基调时，提出 2–3 种适合文本的组合并请求选择；已有主题风格则保持。'],
         ['主文 §3.1 · 五层定位','「定位不应做成问卷」——由 AI 推断，用户确认，不是逐项下拉。'],
         ['style-exploration §一','「给用户的提问应短」「明确已有答案的项不重复询问」。']]},
 {kicker:'阶段 03 / 05 · face-design §二 / §三 / 主文 §3.2 / §3.3',
  title:'这个角色长什么样',
  lead:'确认核心角色与一组结构方向，再用点阵图对五官与身材做参数化微调。Skill 要求「每次只取一组主关系再个性化」，且面部字段用可观察语言，不需要毫米或固定黄金比例。',
  basis:[['主文 §3.2 · 角色卡','已知身份、年龄感、性别表现、文化时代、立场与气质；脸型与骨架至少 2 种关系；至少 2 个由结构产生的辨识点。'],
         ['face-design §二','七个必备字段「不需要毫米或固定黄金比例」→ 点阵图 40 项采用相对档位 −2 ~ +2。'],
         ['face-design §三','六组结构方向是组合起点，不是模板；每次只取一组主关系再个性化。'],
         ['主文 §3.3','只使用模型可见词汇；自创抽象词不可作为必选条件或身份锚点。']]},
 {kicker:'阶段 04 / 05 · 主文 2.3 / 2.4 / 3.10 / casting-variation §三 / §七',
  title:'核心角色的 5 个方向',
  lead:'导演选角默认对核心 1 人做 5 套独立候选 = 5 张白底四视图表格。它们是同一叙事角色的 5 个不同演员式方案，不是在同一张脸上微调 5 次。请选一版。',
  basis:[['主文 3.10','5 个候选应为 5 个不同演员、5 个独立人物方案；阈值是设计审查列表，非客观审美评分。'],
         ['casting-variation §三','面容六组 + 造型五组；任意两版至少 4 组面容明显不同，其中至少 2 组来自骨相、眼部结构或五官布局。'],
         ['casting-variation §七','生成后看实际差异，指出最相似一对与具体缺口；不给同质结果补文案。'],
         ['style-exploration §二','整体选角允许脸、妆发和搭配协同变化；纯长相、同脸造型才严格控制其他变量。']]},
 {kicker:'阶段 05 / 05 · prompt-writing §一 / §二 / §八',
  title:'完整提示词',
  lead:'三段装配：固定媒介风格词 → 主题材美学词 → 人物设计与四视展示。所有必要信息都在一份完整提示词内，不写「同上」。选定一版后即可复制交付。',
  basis:[['prompt-writing §一','固定媒介风格词 → 主题材美学词 → 人物与四视展示；人物顺序：身份年龄气质 → 脸部结构锚点 → 妆发 → 体型全身衣装 → 展示块。'],
         ['prompt-writing §二','受保护白底四视展示块完整出现一次；左侧正脸头肩近景，右侧全身正面 / 90 度侧面 / 背面，三幅等高。'],
         ['prompt-writing §八','提交前硬性检查：字面、禁词、四视块、辨识点、美学词 ≤3。'],
         ['主文 §3.6','生成可行与审美获批不等同；未实看新图不声称效果已验证。']]}
];

var TEMPER6=[
 {k:'cool',n:'清冷 · 克制',d:'修长但不过度削窄的脸，收敛颧部，舒展眉与横长眼裂，干净鼻梁及明确唇缘。避免人人小尖下巴、下垂冷脸。'},
 {k:'warm',n:'温润 · 亲和',d:'椭圆或短长适中的脸，面颊柔和体积，圆杏／舒展眼型，眉眼松弛，圆钝但清楚的颏部。避免全圆糊、幼态化。'},
 {k:'rich',n:'浓颜 · 明艳',d:'眉眼存在感强，眼眶和鼻唇体积立体，唇形明确，轮廓转折与软组织平衡。避免只加粗眉、黑眼线。'},
 {k:'light',n:'淡颜 · 清透',d:'面部起伏柔和，眉眼疏密有留白，鼻唇线条简练、比例精确。避免淡到不存在、扁平无骨相。'},
 {k:'sharp',n:'英气 · 凌厉',d:'眉线和下颌转角明确，眼尾方向清楚，鼻梁和颏部有力量，保留自然面颊过渡。'},
 {k:'bright',n:'灵动 · 明快',d:'面部比例较紧凑但保持已定年龄，明亮眼型、可辨眉峰和唇峰，脸周发束有节奏。'}
];
var DRAWER_LABEL={guide:'高级工作台 · 7 步向导',dotmap:'人物点阵图 · 五官身材参数化',result:'结果与五版（完整视图）',ai:'AI 与数据 / 任务包',flow:'完整流程',method:'方法论依据'};

function E(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function el(id){return document.getElementById(id);}
function toast2(m){try{if(window.toast)toast(m);}catch(e){}}
function syncStory(v){
  ST.story=v;
  try{S.story=v;}catch(e){}
  ['story','aiStory'].forEach(function(id){var x=el(id);if(x)x.value=v;});
  try{save();}catch(e){}
  try{if(window.aiStoryCount)aiStoryCount(v);}catch(e){}
}
function note(t){return '<div class="s-note">'+t+'</div>';}
function sec(t){return '<div class="s-sect">'+t+'</div>';}
function src(t){return '<span class="s-src">'+E(t)+'</span>';}

/* ---------- 阶段 1 ---------- */
function body1(){
  return '<textarea id="stStory" class="s-story" placeholder="粘贴小说片段、剧本、人物设定，或写一句话梗概…">'+E(ST.story)+'</textarea>'
    +'<div class="s-fieldhint">支持简短需求、小说片段、剧本、人物设定文档、演员列表。'+src('主文 §1 / casting-variation §一')+'</div>'
    +'<div class="s-run">'
      +'<button class="s-btn pri" id="stRunBtn" onclick="stageAnalyze()">AI 按 Skill 分析 &#8594;</button>'
      +'<span class="s-runmeta" id="stRunMeta">模型读 6 份 Skill 原文 &#8594; A/B/C 分层 · 2–3 套视觉提案 · V1–V5 差异矩阵</span>'
    +'</div>'
    +'<details class="s-more" id="stMore"><summary>其他方式 &#8943;</summary>'
      +'<div class="s-moreacts">'
        +'<button class="s-btn sm" onclick="stageToggle(\'stImportWrap\')">粘贴结果 JSON</button>'
        +'<button class="s-btn sm" onclick="stageExportTask()">导出任务包（我帮你跑）</button>'
        +'<button class="s-btn ghost sm" onclick="stageLoadSample()">载入示例</button>'
      +'</div>'
      +'<div id="stImportWrap" class="s-fold" hidden><h4>粘贴 AI 跑完的结果</h4>'
        +'<p>把 <code>flova-ai-result.json</code> 整段粘进来。导入后会自动回填五层定位并展开五版候选。</p>'
        +'<textarea id="stPaste" class="s-area" placeholder="{ &quot;format&quot;: &quot;flova-ai-result/v1&quot;, … }"></textarea>'
        +'<div class="s-actions" style="margin-top:12px"><button class="s-btn pri sm" onclick="stageImport()">导入结果 &#8594;</button></div></div>'
      +'<div id="stTaskWrap" class="s-fold" hidden><h4>任务包已生成</h4>'
        +'<p>复制下面整段发给 WorkBuddy。任务包内嵌 6 份 Skill 原文、官方枚举与两段作业指令。</p>'
        +'<textarea id="stTaskBox" class="s-area" style="min-height:170px" readonly></textarea>'
        +'<div class="s-actions" style="margin-top:12px"><button class="s-btn sm" onclick="stageCopyTask()">复制任务包</button>'
        +'<button class="s-btn sm" onclick="stageDownloadTask()">下载 .json</button></div></div>'
    +'</details>'
    +note('<b>分工 · 谁做什么。</b>你：给故事、在 2–3 套提案里选一套、用点阵图调五官身材。模型：按 6 份 Skill 原文完成 A/B/C 分层、视觉提案与 V1–V5 强差异设计。程序：三段装配、受保护四视展示块、提交前体检与差异质检。'+src('主文 §2-1 / §2-2 / prompt-writing §一')+'<br><b>密钥：</b>默认只留在本页内存、不写入磁盘；随时可在右上角「连接 AI」里更换或清空。只产出提示词文本，不生成图片、不创建项目、不代替你确认。');
}
/* ---------- 阶段 2 ---------- */
function liText(x,field){
  if(x==null)return '';
  if(typeof x==='string')return '<li>'+E(x)+'</li>';
  var t=E(x.text||x.t||'');
  var q=x.quote||x.why||'';
  return '<li>'+t+(q?'<span class="s-q">'+E(q)+'</span>':'')+'</li>';
}
function col(title,sub,arr,extra){
  var a=arr||[],head=a.slice(0,5).map(function(x){return liText(x);}).join('');
  var more=a.length>5?'<details><summary>展开其余 '+(a.length-5)+' 条</summary><ul>'+a.slice(5).map(function(x){return liText(x);}).join('')+'</ul></details>':'';
  return '<div class="s-col"><h4>'+E(title)+'<span class="s-badge-n">'+a.length+'</span></h4><p class="cs">'+E(sub)+'</p><ul>'+(head||'<li>—</li>')+'</ul>'+more+'</div>';
}
function proposalMeta(p){
  var ds=[];
  try{if(p.region&&LEX[p.region])ds.push(LEX[p.region].label);if(p.medium&&LEX[p.region]&&LEX[p.region].medium[p.medium])ds.push(LEX[p.region].medium[p.medium].label);}catch(e){}
  if(p.genre)ds.push(p.genre);
  if(p.tones&&p.tones.length)ds.push(p.tones.slice(0,3).join('／'));
  return ds.join(' · ')||'—';
}
function body2(){
  var a=(typeof AI_ANCHORS!=='undefined')?AI_ANCHORS:null;
  if(!a)return '<div class="s-empty">还没有 AI 分层结果。回到阶段 01，导出任务包交给 AI，再把结果粘贴导入；或直接在工具菜单里用「7 步向导」手动逐项填写。</div>'
    +'<div class="s-actions"><button class="s-btn" onclick="stageGo(1)">&#8592; 回到故事</button><button class="s-btn" onclick="stageOpenDrawer(\'guide\')">打开手动工作台</button></div>'
    +note('<b>Skill 不许模型替你定案的三件事：</b>核心角色假设、地域与媒介、造型假设。原文没写，只能由你确认。'+src('主文 §2-1 / style-exploration §一'));
  var h='';
  if(a.summary)h+='<div class="s-sum">'+E(a.summary)+'</div>';
  h+='<div class="s-sec">'+sec('三栏约束 · 哪些已锁，哪些可以设计')+'<div class="s-abc">'
    +col('A · 文本明确锚点','故事写死的事实，逐条带原文出处；不得改写、不得升格',a.A)
    +col('B · 剧情确实必需','从原文支持的低风险推断，每条写清依据',a.B)
    +col('C · 可自由设计','故事没写、设定稿必须回答的字段',a.C)
    +'</div></div>';
  var props=(typeof AI_PROPOSALS!=='undefined'&&AI_PROPOSALS&&AI_PROPOSALS.length)?AI_PROPOSALS:(a.proposals||[]);
  if(props.length){
    h+='<div class="s-sec">'+sec('视觉组合提案 · 选一套（主文 §2-2 要求先提案再定案）')+'<div class="s-cards">';
    props.slice(0,3).forEach(function(p,i){
      var on=(typeof AI_APPLIED!=='undefined'&&AI_APPLIED===i)||ST.proposal===i;
      h+='<div class="s-card'+(on?' on':'')+'" onclick="stageApplyProposal('+i+')">'
        +'<div class="ct"><span>'+E(p.label||('方案 '+(i+1)))+'</span><span class="s-tag">'+(on?'当前采用':'点此选用')+'</span></div>'
        +'<div class="cm"><b>定位：</b>'+E(proposalMeta(p))+(p.aesthetic?'　<b>美学词：</b>'+E(p.aesthetic):'')
        +(p.note?'<br><b>理由：</b>'+E(p.note):'')+'</div></div>';
    });
    h+='</div></div>';
  }
  var w=a.warnings||[];
  h+='<div class="s-warn"><b>需要你确认的三件事</b><br>'
    +'1 · 核心角色：原文若没有个体主角，AI 给出的是待确认假设，换人则五版需重跑。<br>'
    +'2 · 地域与媒介：跨地域／跨媒介的提案属改编，需你主动切换才应用。<br>'
    +'3 · 造型假设：未写明的衣物与持物都属低风险假设，不是文本锁定的设定。'
    +(w.length?'<br><span style="color:var(--s-muted)">AI 附加提醒：'+E(String(w[0]).slice(0,180))+(String(w[0]).length>180?'…':'')+'</span>':'')
    +'</div>';
  h+='<div class="s-actions"><button class="s-btn pri" onclick="stageGo(3)">确认，继续 &#8594;</button>'
    +'<button class="s-btn ghost" onclick="stageOpenDrawer(\'guide\')">我想逐项核对定位</button></div>';
  h+=note('<b>为什么只有一次选择：</b>style-exploration §一要求「提问应短」「明确已有答案的项不重复询问」；§七要求「不连续抛出多个长问卷」。导入时程序已自动采用与当前地域 × 媒介一致的提案并写满五层定位。'+src('主文 §3.1 / §3.9'));
  return h;
}
/* ---------- 阶段 3 ---------- */
function body3(){
  var role=ST.role||'';
  if(!role){try{role=S.identity||'';}catch(e){}}
  if(!role){var a=(typeof AI_ANCHORS!=='undefined')?AI_ANCHORS:null;var w=a&&a.warnings&&a.warnings[0]?String(a.warnings[0]):'';var m=w.match(/[「『]([^」』]{2,24})[」』]/);role=m?m[1]:'';}
  var cur=ST.temper||'';
  if(!cur){try{cur=S.temper||'';}catch(e){}}
  var h='<div class="s-sec">'+sec('核心角色 · 主文 §2-3 提案并解释 1 名核心角色')
    +'<div class="s-row"><input id="stRole" class="s-input" value="'+E(role)+'" placeholder="例如：成年撤离调度人员 / 电报局译电员" oninput="stageRole(this.value)"></div>'
    +'<div class="s-fieldhint">核心角色应代表本项目的视觉问题，不自动固定为男主或列表首位。若故事没有个体主角，这里填的是待确认假设。'+src('style-exploration §二')+'</div></div>';
  h+='<div class="s-sec">'+sec('人物特征方向 · face-design §三「每次只取一组主关系」')+'<div class="s-grid2">';
  TEMPER6.forEach(function(t){
    h+='<div class="s-card'+(cur===t.k?' on':'')+'" onclick="stageTemper(\''+t.k+'\')">'
      +'<div class="ct"><span>'+E(t.n)+'</span><span class="s-tag">'+(cur===t.k?'当前采用':'选用')+'</span></div>'
      +'<div class="cm">'+E(t.d)+'</div></div>';
  });
  h+='</div><div class="s-fieldhint">这六组是发散起点而非模板；同一气质可由不同骨相与五官关系实现，不绑定圆眼、薄唇、尖下巴或幼态。'+src('face-design §三 / casting-variation §四')+'</div></div>';
  var applied='';
  try{applied=(S.dotmapFace||'').trim();}catch(e){}
  h+='<div class="s-sec">'+sec('五官与身材 · 参数化微调')+'<div class="s-dm">'
    +'<div><div class="dt">人物特征点阵图</div><div class="ds">40 项捏脸参数（头部骨相 9 / 五官布局 19 / 体型姿态 8 / 妆发 4），三视图点线轮廓实时联动。所有参数用相对档位 −2 ~ +2，不用毫米；写回后成为提示词的面部与体型描写。</div>'
    +'<span class="s-state'+(applied?'':' off')+'">'+(applied?'已应用到提示词 · '+applied.length+' 字':'尚未应用')+'</span></div>'
    +'<button class="s-btn pri" onclick="stageOpenDrawer(\'dotmap\')">打开点阵图 &#8594;</button></div></div>';
  h+='<div class="s-actions"><button class="s-btn pri" onclick="stageGo(4)">确认特征，看五版 &#8594;</button>'
    +'<button class="s-btn ghost" onclick="stageOpenDrawer(\'dotmap\')">先调五官身材</button></div>';
  h+=note('<b>面部写法：</b>主文 §3.2 要求至少 2 个由结构产生的辨识点，不能把发色、服色、职业或眼神比喻计作辨识点；face-design §二 明确「不需要毫米或固定黄金比例」。'+src('主文 §3.3 / face-design §二'));
  return h;
}
/* ---------- 阶段 4 ---------- */
function stageVariantsData(){
  try{
    if(typeof VAR_ACTIVE!=='undefined'&&VAR_ACTIVE&&VAR_ACTIVE.ai&&VAR_ACTIVE.data&&VAR_ACTIVE.data.variants)return VAR_ACTIVE.data;
  }catch(e){}
  return null;
}
function body4(){
  var d=stageVariantsData();
  var h='';
  if(d){
    var axes=d.axes||[],mtx=d.matrix||[];
    h+='<div class="s-qa"><b>差异矩阵（生成前核对）：</b>六组面容逐版取不同结构值；任意两版至少 4 组明显不同，其中至少 2 组来自骨相、眼部结构或五官布局。'+src('casting-variation §三')+'</div>';
    if(mtx.length){
      h+='<div class="s-sec"><table class="s-mtx"><tr><th>面部变量</th><th>V1</th><th>V2</th><th>V3</th><th>V4</th><th>V5</th></tr>';
      mtx.forEach(function(row,i){
        h+='<tr><td>'+E(axes[i]||('第 '+(i+1)+' 组'))+'</td>';
        for(var j=0;j<5;j++)h+='<td>'+E((row&&row[j])||'—')+'</td>';
        h+='</tr>';
      });
      h+='</table></div>';
    }
    if(d.keep)h+='<div class="s-fieldhint" style="margin:0 0 26px"><b>五版共用锚点：</b>'+E(String(d.keep).slice(0,300))+(String(d.keep).length>300?'…':'')+'</div>';
    h+='<div class="s-sec">'+sec('5 个独立人物方案 · 选一版')+'<div>';
    (d.variants||[]).forEach(function(v,i){
      h+='<div class="s-vt'+(ST.picked===i?' on':'')+'" onclick="stagePick('+i+')">'
        +'<h4><span>'+E(v.title||('V'+(i+1)))+'</span><span class="s-tag">'+(ST.picked===i?'已选':'选用')+'</span></h4>'
        +(v.claim?'<p>'+E(v.claim)+'</p>':'')
        +(v.contrast?'<p><b>结构差异：</b>'+E(String(v.contrast).slice(0,190))+'</p>':'')
        +(v.decide?'<p><b>需你决定：</b>'+E(String(v.decide).slice(0,150))+'</p>':'')
        +'</div>';
    });
    h+='</div></div>';
    h+='<div class="s-actions"><button class="s-btn pri" onclick="stageGo(5)">生成完整提示词 &#8594;</button>'
      +'<button class="s-btn" onclick="stageOpenDrawer(\'result\')">查看 5 段完整提示词</button>'
      +'<button class="s-btn ghost" onclick="stageRebuildVariants()">改用差异矩阵派生</button></div>';
    h+=note('<b>选角不是定稿：</b>五版是同一叙事角色的 5 个独立人物方案，不是 5 名角色、20 张独立视图或一张五人拼图。casting-variation §七 要求生成后看实际差异，指出最相似一对与具体缺口；矩阵达标不等于实际出图不同。程序只给提示词，生成图片与审美确认仍由你完成。'+src('主文 1 / 3.10 / §3.6'));
  }else{
    h+='<div class="s-empty">还没有五版候选。可以用内置差异矩阵按六组面容自动铺开 5 套草稿，或回到阶段 01 让 AI 按 Skill 设计 V1–V5。</div>'
      +'<div class="s-actions"><button class="s-btn pri" onclick="stageRebuildVariants()">用差异矩阵生成 5 版</button>'
      +'<button class="s-btn" onclick="stageGo(1)">&#8592; 回到故事</button>'
      +'<button class="s-btn ghost" onclick="stageOpenDrawer(\'result\')">打开完整五版工作台</button></div>'
      +note('手动模式下也可用「手动设计五版人物」逐版定义，此时差异矩阵退化为质检层。'+src('casting-variation §二 / §七'));
  }
  return h;
}
/* ---------- 阶段 5 ---------- */
function stagePromptText(){
  var pre=document.querySelectorAll('#variantBox .vt pre');
  if(pre&&pre.length){
    if(ST.picked>=0&&pre[ST.picked])return pre[ST.picked].textContent;
    return pre[0].textContent;
  }
  try{
    if(typeof VAR_CACHE!=='undefined'&&VAR_CACHE&&VAR_CACHE.length){
      var i=ST.picked>=0?ST.picked:0;
      if(VAR_CACHE[i])return VAR_CACHE[i].b.full;
    }
  }catch(e){}
  try{return buildCast().full;}catch(e){return '';}
}
function body5(){
  var t=stagePromptText();
  var chk=[
    ['四视展示块',/四视|四面|90\s*度侧面|背面/.test(t)],
    ['纯白背景',/纯白|白底|white/i.test(t)],
    ['无「同上」',!/同上|按前文|如前所述/.test(t)],
    ['五官结构词',/脸|颧|颌|眉|眼|鼻|唇/.test(t)],
    ['完整独立',t.length>120]
  ];
  var h='<div class="s-sec">'+sec('提交前体检 · prompt-writing §八')
    +'<div class="s-chk">'+chk.map(function(c){return '<span class="'+(c[1]?'ok':'bad')+'">'+(c[1]?'✓ ':'✗ ')+E(c[0])+'</span>';}).join('')+'</div>'
    +'<div class="s-kv"><b>装配顺序</b><span>固定媒介风格词 → 主题材美学词 → 身份年龄气质 → 脸部结构锚点 → 妆发 → 体型全身衣装 → 受保护四视展示块</span>'
    +'<b>长度</b><span>'+t.length+' 字 · '+(ST.picked>=0?'第 '+(ST.picked+1)+' 版':'当前定位单段')+'</span></div>'
    +'<pre class="s-pre" id="stPrompt">'+E(t)+'</pre>'
    +'<div class="s-actions"><button class="s-btn pri" onclick="stageCopy(\'stPrompt\',\'完整提示词\')">复制提示词</button>'
    +'<button class="s-btn" onclick="stageDownloadPrompt()">导出 .txt</button>'
    +'<button class="s-btn" onclick="stageOpenDrawer(\'result\')">查看全部 5 版</button></div></div>';
  h+=note('<b>单段提示词 ≠ 你选的那一版：</b>引擎的单段框用当前向导状态装配；这里取的是你在阶段 04 选中的那一版完整提示词。若想让单段也变成选中的脸，可在完整工作台里点「设为本版」。<br><b>边界：</b>生成可行与审美获批不等同；未实看新图不声称效果已验证。选定 1 版后才有共通标准确立与其余角色展开，本引导器是单人流程，不做全员批量。'+src('主文 §3.6 / §3.9 / 完整流程.md 阶段 6'));
  return h;
}
/* ---------- 渲染 ---------- */
function render(){
  document.body.classList.add('stage-on');
  var s=STAGES[ST.step-1];
  el('sKicker').textContent=s.kicker;
  el('sTitle').textContent=s.title;
  el('sLead').textContent=s.lead;
  el('sProgLbl').textContent=('0'+ST.step).slice(-2)+' / 05';
  var p=el('sProgLbl').parentNode.querySelectorAll('i');
  for(var i=0;i<p.length;i++){p[i].className=(i+1===ST.step?'on':(i+1<ST.step?'done':''));}
  el('sBody').innerHTML=[body1,body2,body3,body4,body5][ST.step-1]();
  el('sFoot').innerHTML=ST.step>1?'<div class="s-note" style="border:0;padding-top:26px;margin-top:0"><button class="s-btn ghost" onclick="stageGo('+(ST.step-1)+')">&#8592; 上一阶段</button></div>':'';
  var ta=el('stStory');
  if(ta)ta.addEventListener('input',function(){syncStory(this.value);});
  save();
  try{apiDot();}catch(e){}
  window.scrollTo({top:0,behavior:'smooth'});
}
window.stageGo=function(n){
  ST.step=Math.max(1,Math.min(5,+n||1));
  try{stateMsg('');}catch(e){}
  render();
};
window.stageToggle=function(id){var e=el(id);if(e)e.hidden=!e.hidden;};
window.stageRole=function(v){ST.role=v;try{S.identity=v;}catch(e){}save();};
window.stageTemper=function(k){
  ST.temper=k;save();
  try{if(window.pickTemper)pickTemper(k);else if(window.pickTemperSilent)pickTemperSilent(k);}catch(e){}
  render();toast2('已采用结构方向，可在点阵图里继续参数化微调');
};
window.stageApplyProposal=function(i){
  try{if(window.aiApplyProposal)aiApplyProposal(i);}catch(e){}
  ST.proposal=i;save();render();toast2('已采用方案 '+(i+1)+'，定位与五版已同步');
};
window.stagePick=function(i){ST.picked=i;save();render();};
window.stageLoadSample=function(){
  var sample='民国三十年的上海，一个在电报局做译电员的年轻女人，白天抄报文，夜里替人递消息。她从不与人争执，做事极有条理，只有一次为了一句话红了眼眶。';
  var e=el('stStory');if(e){e.value=sample;syncStory(sample);}
  toast2('已载入示例故事');
};
window.stageExportTask=function(){
  var e=el('stStory'),v=e?e.value.trim():'';
  if(!v){toast2('先放一段故事进来');if(e)e.focus();return;}
  syncStory(v);
  var txt;
  try{txt=JSON.stringify(aiBuildTask(),null,2);}catch(err){toast2('任务包生成失败：'+err.message);return;}
  var b=el('stTaskBox');if(b)b.value=txt;
  var more=el('stMore');if(more)more.open=true;
  var w=el('stTaskWrap');if(w){w.hidden=false;w.scrollIntoView({behavior:'smooth',block:'nearest'});}
  if(navigator.clipboard&&navigator.clipboard.writeText){
    navigator.clipboard.writeText(txt).then(function(){toast2('任务包已复制，发给 WorkBuddy 即可');},function(){toast2('任务包已生成，请手动复制下方文本');});
  }else toast2('任务包已生成，请复制下方文本');
};
window.stageCopyTask=function(){
  var b=el('stTaskBox');if(!b)return;
  b.focus();b.select();b.setSelectionRange(0,b.value.length);
  var ok=false;try{ok=document.execCommand('copy');}catch(e){}
  if(ok){toast2('任务包已复制');return;}
  if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(b.value).then(function(){toast2('任务包已复制');},function(){toast2('请手动全选复制');});
};
window.stageDownloadTask=function(){
  var b=el('stTaskBox');if(!b||!b.value)return;
  try{aiDownload('flova-ai-task.json',b.value);toast2('已下载任务包');}catch(e){toast2('下载失败，请复制文本');}
};
window.stageImport=function(){
  var e=el('stPaste'),txt=e?e.value.trim():'';
  if(!txt){toast2('先粘贴 AI 跑完的结果 JSON');return;}
  if(/flova-ai-task\/v1/.test(txt)){toast2('这是任务包，不是结果；请先发给 AI 执行');return;}
  try{JSON.parse(txt);}catch(err){toast2('JSON 不合法：'+err.message);return;}
  try{aiImportText(txt,true);}catch(err){toast2('导入出错：'+err.message);return;}
  var ok=false;try{ok=!!(AI_ANCHORS||VAR_ACTIVE);}catch(err){}
  if(!ok){toast2('未识别到 story 或 variants');return;}
  ST.imported=true;ST.step=2;save();render();
  toast2('AI 结果已导入，定位与五版已自动回填');
};
window.stageRebuildVariants=function(){
  try{
    if(typeof aiBuiltinVariants==='function')aiBuiltinVariants();
    else if(window.buildVariants)buildVariants(true);
  }catch(e){try{buildVariants(true);}catch(e2){}}
  ST.picked=-1;save();render();
  toast2('已按内置差异矩阵生成 5 版草稿');
};
window.stageCopy=function(id,label){
  var e=el(id);if(!e)return;
  var t=e.textContent||'';
  if(window.copyText){copyText(t,label||'文本');return;}
  if(navigator.clipboard&&navigator.clipboard.writeText){navigator.clipboard.writeText(t).then(function(){toast2('已复制');});}
};
window.stageDownloadPrompt=function(){
  var e=el('stPrompt');if(!e)return;
  var blob=new Blob([e.textContent||''],{type:'text/plain;charset=utf-8'});
  var a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download='角色提示词_'+((ST.picked>=0)?'V'+(ST.picked+1):'单段')+'.txt';
  document.body.appendChild(a);a.click();setTimeout(function(){URL.revokeObjectURL(a.href);document.body.removeChild(a);},300);
  toast2('已导出 .txt');
};
/* ===================================================================
   连接 AI —— 语义判断交给模型，密钥永远由用户掌握
   依据：主文 §2-1 文本分层 / §2-2 视觉方针 / style-exploration §一 /
        casting-variation §二·§三 / 完整流程.md 阶段 0「三种运行方式」
   API 协议：OpenAI Responses API（POST {base}/v1/responses）。
   请求：model + instructions + input + text.format:json_object
   响应：output[] 里筛 type=output_text 的 content[].text 并拼接
        （官方明确 output[0] 不一定是文本，推理/工具项可能排在前面）。
   默认网关：https://ailab.gbu.edu.cn（用户指定）；端点路径、协议均可手改。
   =================================================================== */
var API_PRESETS=[
 {n:'gpt-6.1-terra · ailab 网关（Responses）',b:'https://ailab.gbu.edu.cn',p:'/v1/responses',m:'gpt-6.1-terra',proto:'responses'},
 {n:'gpt-6.1-terra · OpenAI 官方（Responses）',b:'https://api.openai.com/v1',p:'/responses',m:'gpt-6.1-terra',proto:'responses'},
 {n:'gpt-6.1-terra · Synthorai 网关（Responses）',b:'https://synthorai.io/v1',p:'/responses',m:'gpt-6.1-terra',proto:'responses'},
 {n:'自定义（手填地址、路径与模型）',b:'',p:'/v1/responses',m:'',proto:'responses'},
 {n:'Chat Completions 兼容 · DeepSeek',b:'https://api.deepseek.com/v1',p:'/chat/completions',m:'deepseek-chat',proto:'chat'},
 {n:'Chat Completions 兼容 · 通义千问',b:'https://dashscope.aliyuncs.com/compatible-mode/v1',p:'/chat/completions',m:'qwen-plus',proto:'chat'},
 {n:'Chat Completions 兼容 · 智谱 GLM',b:'https://open.bigmodel.cn/api/paas/v4',p:'/chat/completions',m:'glm-4-flash',proto:'chat'},
 {n:'Chat Completions 兼容 · Moonshot',b:'https://api.moonshot.cn/v1',p:'/chat/completions',m:'moonshot-v1-8k',proto:'chat'},
 {n:'Chat Completions 兼容 · 硅基流动',b:'https://api.siliconflow.cn/v1',p:'/chat/completions',m:'Qwen/Qwen2.5-14B-Instruct',proto:'chat'},
 {n:'Chat Completions 兼容 · Ollama',b:'http://127.0.0.1:11434/v1',p:'/chat/completions',m:'qwen2.5',proto:'chat'}
];
var DEFAULT_KEY=__STAGE_DEFAULT_KEY__;   /* 仅为初始值，用户可在面板随时覆盖 */
var CFG={preset:0,mode:'direct',proto:'responses',base:API_PRESETS[0].b,path:API_PRESETS[0].p,
         model:API_PRESETS[0].m,proxy:'http://127.0.0.1:8765',ctx:'full',json:true,
         jsonStyle:'text',sendTemp:false,stream:true,maxOut:32000,temp:0.4,timeout:180,remember:false};
try{var _c=JSON.parse(localStorage.getItem('flova-stage-api-v1')||'null');
    if(_c&&typeof _c==='object'){for(var _k in CFG){if(_c[_k]!==undefined)CFG[_k]=_c[_k];}}}catch(e){}
function cfgSave(){try{localStorage.setItem('flova-stage-api-v1',JSON.stringify(CFG));}catch(e){}}
var RUNTIME_KEY='';
function curKey(){
  try{if(!RUNTIME_KEY&&sessionStorage.getItem('flova-stage-key-cleared')==='1')return '';}catch(e){}
  return RUNTIME_KEY||(typeof AI_CFG!=='undefined'?AI_CFG.key:'')||DEFAULT_KEY||'';
}
function apiCfgPush(silent){
  try{
    AI_CFG.mode=CFG.mode; AI_CFG.base=CFG.base; AI_CFG.model=CFG.model;
    AI_CFG.proxy=CFG.proxy; AI_CFG.ctx=CFG.ctx; AI_CFG.json=!!CFG.json;
    AI_CFG.temp=CFG.temp; AI_CFG.timeout=CFG.timeout;
    AI_CFG.proto=CFG.proto; AI_CFG.path=CFG.path;
    AI_CFG.key=curKey(); AI_CFG.rememberKey=!!CFG.remember;
    /* 同步旧「AI 与数据」页表单，避免抽屉里看到过期值 */
    var m={aiMode:CFG.mode,aiBase:CFG.base,aiKey:curKey(),aiModel:CFG.model,aiProxy:CFG.proxy,
           aiCtx:CFG.ctx,aiTemp:CFG.temp,aiTimeout:CFG.timeout};
    Object.keys(m).forEach(function(id){var x=el(id);if(x)x.value=m[id];});
    var a=el('aiJson');if(a)a.checked=!!CFG.json;
    var b=el('aiRememberKey');if(b)b.checked=!!CFG.remember;
    if(typeof aiSaveCfg==='function')aiSaveCfg();
    if(typeof aiUpdateBadge==='function')aiUpdateBadge();
  }catch(e){}
  cfgSave(); apiDot();
  if(!silent)toast2('连接设置已保存');
}
function apiDot(){
  var d=el('sApiDot'),l=el('sApiLbl');if(!d||!l)return;
  var ready=CFG.mode!=='bridge'&&(CFG.mode==='proxy'?!!CFG.proxy:!!curKey());
  d.className='s-dot'+(ready?' on':'');
  l.textContent=ready?(CFG.model||'已连接'):'连接 AI';
}
/* ---------- OpenAI Responses API 调用层（主舞台专用） ----------
   不改动引擎 aiChat（抽屉里的旧工作台仍按 Chat Completions 工作）；
   主舞台所有语义判断统一走 stageChat，协议由「连接 AI」面板切换。 */
function apiEndpoint(){
  var proto=CFG.proto||'responses';
  var b=String(CFG.mode==='proxy'?(CFG.proxy||''):(CFG.base||'')).replace(/\/+$/,'');
  var p=String(CFG.path||'').trim()||(proto==='chat'?'/v1/chat/completions':'/v1/responses');
  if(/^https?:\/\//i.test(p))return p;                     /* 允许直接填完整 URL */
  if(p.charAt(0)!=='/')p='/'+p;
  if(/\/v1$/i.test(b)&&/^\/v1\//i.test(p))p=p.slice(3);     /* 去掉重复的 /v1 */
  return b+p;
}
function endpointPreview(){var e=el('stApiUrl');if(e)e.textContent=apiEndpoint();}
/* 流式读取：收到 response.completed 就主动收尾，不等服务端自己断连 */
async function stageReadStream(r){
  if(!r.body||!r.body.getReader)return r.text();
  var reader=r.body.getReader(),dec=new TextDecoder('utf-8'),raw='';
  try{
    for(;;){
      var x=await reader.read();
      if(x.done)break;
      raw+=dec.decode(x.value,{stream:true});
      if(/response\.completed|\[DONE\]/.test(raw)){try{await reader.cancel();}catch(e){}break;}
    }
  }finally{try{reader.releaseLock();}catch(e){}}
  return raw;
}
/* Responses SSE 事件 → 文本。优先用 response.completed 的完整结果，
   否则累加 response.output_text.delta；顺带认 chat 流式 delta。 */
function stageParseStream(raw){
  var lines=String(raw||'').split(/\r?\n/),delta=[],completed=null,err=null;
  for(var i=0;i<lines.length;i++){
    var ln=lines[i].trim();
    if(!ln||ln.charAt(0)===':'||/^event:/i.test(ln))continue;
    if(!/^data:/i.test(ln))continue;
    var s=ln.replace(/^data:\s*/i,'');
    if(!s||s==='[DONE]')continue;
    var ev;try{ev=JSON.parse(s);}catch(e){continue;}
    var t=ev.type||'';
    if(t==='response.output_text.delta'&&typeof ev.delta==='string')delta.push(ev.delta);
    else if(t==='response.completed'&&ev.response)completed=ev.response;
    else if(t==='error'||ev.error)err=(ev.error&&(ev.error.message||ev.error))||ev.message||'流式错误';
    else if(ev.choices&&ev.choices[0]&&ev.choices[0].delta&&typeof ev.choices[0].delta.content==='string')
      delta.push(ev.choices[0].delta.content);
    else if(typeof ev.output_text==='string')delta.push(ev.output_text);
  }
  if(err)throw new Error('流式错误：'+err);
  if(completed){try{return stageExtract(completed);}catch(e){}}
  if(delta.length)return delta.join('');
  throw new Error('SSE 流里没有可识别的文本事件（前 220 字符：'+String(raw).slice(0,220)+'）');
}
function stageExtract(d){
  /* Responses: output 可能含 reasoning / 工具项，文本不一定在 output[0] */
  if(typeof d.output_text==='string'&&d.output_text)return d.output_text;
  if(Array.isArray(d.output)){
    var out=[];
    d.output.forEach(function(it){
      if(!it)return;
      if((it.type==='output_text'||it.type==='text')&&typeof it.text==='string')out.push(it.text);
      if(Array.isArray(it.content))it.content.forEach(function(c){
        if(!c)return;
        if((c.type==='output_text'||c.type==='text')&&typeof c.text==='string')out.push(c.text);
        else if(c.type==='refusal'&&typeof c.refusal==='string')out.push('[拒绝] '+c.refusal);
      });
    });
    if(out.length)return out.join('\n');
  }
  /* 网关若回落成 chat 格式也认，避免用户被协议差异卡住 */
  if(d.choices&&d.choices[0]&&d.choices[0].message&&typeof d.choices[0].message.content==='string')
    return d.choices[0].message.content;
  if(Array.isArray(d.content)){
    var t=d.content.filter(function(c){return c&&typeof c.text==='string';}).map(function(c){return c.text;});
    if(t.length)return t.join('\n');
  }
  var why=d.incomplete_details&&d.incomplete_details.reason;
  throw new Error('响应里没有可读取文本'+(d.status?'（status='+d.status+'）':'')+(why?'（'+why+'）':'')
                  +'：'+JSON.stringify(d).slice(0,220));
}
window.stageChat=async function(messages,opts){
  opts=opts||{};
  var proto=CFG.proto||'responses',msgs=messages||[],body;
  var useStream=(CFG.stream!==false);
  if(proto==='chat'){
    body={model:CFG.model,messages:msgs};
    if(useStream)body.stream=true;
    if(opts.json!==false&&CFG.json){
      body.response_format={type:'json_object'};
      if(!/json/i.test(msgs.map(function(m){return m.content||'';}).join(' '))){
        for(var _c=msgs.length-1;_c>=0;_c--){if(msgs[_c].role==='user'){msgs[_c].content+='\nRespond with a valid JSON object.';break;}}
      }
    }
    if(CFG.maxOut)body.max_tokens=+CFG.maxOut;
  }else{
    var sys=[],inp=[];
    msgs.forEach(function(m){
      if(m.role==='system'||m.role==='developer')sys.push(String(m.content||''));
      else inp.push({role:m.role==='assistant'?'assistant':'user',content:String(m.content||'')});
    });
    /* OpenAI json_object 硬规则：input 必须含 "json" 词（不区分大小写），否则网关 400。
       作业模板通常已含，这里做防御兜底，避免只发故事/测试时踩坑。 */
    if(opts.json!==false&&CFG.json&&!/json/i.test(inp.map(function(m){return m.content||'';}).join(' '))){
      for(var _i=inp.length-1;_i>=0;_i--){if(inp[_i].role==='user'){inp[_i].content+='\nRespond with a valid JSON object.';break;}}
    }
    /* 实测 ailab 网关：input 必须是数组（否则 400 Input must be a list） */
    body={model:CFG.model,input:inp};
    /* 实测 ailab 网关：/v1/responses 强制 stream=true，返回 SSE */
    if(useStream)body.stream=true;
    if(sys.length)body.instructions=sys.join('\n\n');      /* Responses 的顶层指令 */
    if(opts.json!==false&&CFG.json){
      if(CFG.jsonStyle==='response_format')body.response_format={type:'json_object'};
      else body.text={format:{type:'json_object'}};
    }
    if(CFG.maxOut)body.max_output_tokens=+CFG.maxOut;
  }
  /* 部分推理模型不接受 temperature，默认不发送；需要时勾「发送温度」 */
  if(CFG.sendTemp)body.temperature=CFG.temp;
  var headers={'Content-Type':'application/json'};
  if(CFG.mode==='direct'&&curKey())headers.Authorization='Bearer '+curKey();
  /* ailab 网关上游偶发 500 / do_request_failed（与密钥、协议无关），
     此处自动重试以扛过波动，行为对齐 dsh 等稳定客户端。4xx 不重试。 */
  var ATTEMPTS=3,lastErr=null;
  for(var att=0; att<ATTEMPTS; att++){
    if(att>0){stateMsg('上游波动，正在第 '+att+' 次重试（共 '+ATTEMPTS+' 次）…','busy');await new Promise(function(r){setTimeout(r,2500*att);});}
    var ctl=new AbortController();
    var tm=setTimeout(function(){ctl.abort();},(CFG.timeout||180)*1000);
    var r,raw;
    try{
      r=await fetch(apiEndpoint(),{method:'POST',headers:headers,body:JSON.stringify(body),signal:ctl.signal});
      var ct='';try{ct=(r.headers&&r.headers.get)?(r.headers.get('content-type')||''):'';}catch(e2){}
      raw=/text\/event-stream/i.test(ct)?await stageReadStream(r):await r.text();
    }catch(e){
      clearTimeout(tm);
      lastErr=(e.name==='AbortError')?new Error('请求超时（'+CFG.timeout+' 秒），可在「高级」里调大。'):new Error('网络请求失败：'+e.message+'。跨域被拦时请改用本地代理，或确认网关允许浏览器直连。');
      if(att<ATTEMPTS-1)continue;else throw lastErr;          /* 网络/超时 → 重试 */
    }
    clearTimeout(tm);
    /* 网关在 SSE 通道里也可能直接回一个 JSON 错误体（实测 do_request_failed），
       所以先按 JSON 判错，再区分「普通 JSON」与「SSE 事件流」，不看 content-type 下结论 */
    if(!raw||!String(raw).trim()){lastErr=new Error('HTTP '+(r&&r.status)+'：响应为空（上游可能挂起或未返回数据）');if(att<ATTEMPTS-1)continue;else throw lastErr;}
    var parsed=null;try{parsed=JSON.parse(raw);}catch(e){}
    if(!r.ok||(parsed&&parsed.error)){
      var m=(parsed&&parsed.error&&(parsed.error.message||parsed.error))||(parsed&&parsed.message)||String(raw).slice(0,240);
      var st=r&&r.status||0;
      if(st&&st>=400&&st<500)throw new Error('HTTP '+st+'：'+m);   /* 4xx 客户端错误：不重试 */
      lastErr=new Error('HTTP '+st+'：'+m);
      if(att<ATTEMPTS-1)continue;else throw lastErr;              /* 5xx / 上游 error → 重试 */
    }
    if(parsed)return stageExtract(parsed);
    try{return stageParseStream(raw);}catch(e){lastErr=e;if(att<ATTEMPTS-1)continue;else throw e;}
  }
  throw lastErr||new Error('请求失败（未知原因）');
};
/* 只读自检接口：控制台可查当前协议 / 端点；不返回密钥 */
window.stageDebug=function(){
  var c={};for(var k in CFG)c[k]=CFG[k];
  return {cfg:c,endpoint:apiEndpoint(),step:ST.step};
};
function stateMsg(t,cls){
  /* 全局状态条在 #sBody 之外，render() 重绘阶段时不会被冲掉；空内容不占位 */
  var g=el('sGlobalState');
  if(g){g.textContent=t||'';g.className='sa-state'+(cls?' '+cls:'');g.hidden=!t;}
  var a=el('stApiState');
  if(a){a.textContent=t||'';a.className='sa-state'+(cls?' '+cls:'');}
}
function runBusy(on,label){
  var b=el('stRunBtn'),m=el('stRunMeta');
  if(b)b.disabled=!!on;
  if(m)m.innerHTML=on?'<span class="s-busy"><i></i>'+E(label||'模型正在工作…')+'</span>'
                     :'模型读 6 份 Skill 原文 &#8594; A/B/C 分层 · 2–3 套视觉提案 · V1–V5 差异矩阵';
  ['stApiTest','stApiSave'].forEach(function(id){var x=el(id);if(x)x.disabled=!!on;});
  if(on)stateMsg(label||'模型正在工作…','busy');
}
window.stageApi=function(){
  var p=el('sApi'),a=el('sBasis'),b=el('sTools');
  if(a)a.classList.remove('on');if(b)b.classList.remove('on');
  if(p.classList.contains('on')){p.classList.remove('on');return;}
  var opts=API_PRESETS.map(function(x,i){return '<option value="'+i+'"'+(i===CFG.preset?' selected':'')+'>'+E(x.n)+'</option>';}).join('');
  p.innerHTML='<h4>连接 AI</h4>'
   +'<p class="sa-sub">默认走 <b>OpenAI Responses API</b>：6 份 Skill 原文放进 instructions，故事放进 input，JSON 由 text.format 约束。模型负责 A/B/C 分层、2–3 套视觉提案与 V1–V5 强差异设计；程序只做字面装配与体检。只请求文本接口，不生图、不建项目。</p>'
   +'<div class="sa-row"><label>服务商预设</label><select class="sa-in" id="stApiPreset" onchange="stagePreset(this.value)">'+opts+'</select></div>'
   +'<div class="sa-row"><label>运行方式</label><select class="sa-in" id="stApiMode" onchange="stageApiMode(this.value)">'
     +'<option value="direct"'+(CFG.mode==='direct'?' selected':'')+'>浏览器直连 OpenAI 兼容接口</option>'
     +'<option value="proxy"'+(CFG.mode==='proxy'?' selected':'')+'>本地代理（仅 Chat Completions；密钥由 proxy.py 保管）</option>'
     +'<option value="bridge"'+(CFG.mode==='bridge'?' selected':'')+'>任务包（我帮你跑，无需密钥）</option></select></div>'
   +'<div class="sa-row"><label>API 协议</label><select class="sa-in" id="stApiProto" onchange="stageProto(this.value)">'
     +'<option value="responses"'+(CFG.proto!=='chat'?' selected':'')+'>OpenAI Responses（/v1/responses）</option>'
     +'<option value="chat"'+(CFG.proto==='chat'?' selected':'')+'>Chat Completions（兼容旧网关）</option></select></div>'
   +'<div class="sa-row"><label>Base URL</label><input class="sa-in mono" id="stApiBase" oninput="endpointPreview()" value="'+E(CFG.base)+'" placeholder="https://ailab.gbu.edu.cn"></div>'
   +'<div class="sa-row"><label>端点路径</label><input class="sa-in mono" id="stApiPath" oninput="endpointPreview()" value="'+E(CFG.path)+'" placeholder="/v1/responses"></div>'
   +'<div class="sa-row"><label>实际请求</label><div class="sa-url mono" id="stApiUrl">'+E(apiEndpoint())+'</div></div>'
   +'<div class="sa-row"><label>模型</label><input class="sa-in mono" id="stApiModel" value="'+E(CFG.model)+'" placeholder="gpt-6.1-terra"></div>'
   +'<div class="sa-row"><label>API Key</label><div class="sa-key">'
     +'<input class="sa-in mono" type="password" id="stApiKey" value="'+E(curKey())+'" autocomplete="off" placeholder="sk-…">'
     +'<button class="sa-mini" onclick="stageToggleKey()">显示</button>'
     +'<button class="sa-mini" onclick="stageClearKey()">清空</button></div></div>'
   +'<div class="sa-row"><div class="sa-tip">Base URL 已设为 <code>https://ailab.gbu.edu.cn</code>；实际端点 = Base URL + 端点路径，若网关路径不同直接改上方「端点路径」。临时密钥随时在此覆盖即可更换，默认只留在本页内存、不写入磁盘；换密钥无需改代码。返回 401 请检查密钥，返回 404 请检查端点路径。</div></div>'
   +'<div class="sa-row"><label class="sa-ck"><input type="checkbox" id="stApiRemember"'+(CFG.remember?' checked':'')+'> 记住密钥（写入本机 localStorage）</label></div>'
   +'<div class="sa-row"><label>Skill 上下文</label><select class="sa-in" id="stApiCtx">'
     +'<option value="full"'+(CFG.ctx==='full'?' selected':'')+'>完整 6 份原文（最严格）</option>'
     +'<option value="standard"'+(CFG.ctx==='standard'?' selected':'')+'>标准 · 按任务取 3–4 份</option>'
     +'<option value="minimal"'+(CFG.ctx==='minimal'?' selected':'')+'>仅主文</option></select></div>'
   +'<div class="sa-row"><label class="sa-ck"><input type="checkbox" id="stApiJson"'+(CFG.json?' checked':'')+'> 强制 JSON 输出（Responses 用 text.format）</label></div>'
   +'<div class="sa-row"><label class="sa-ck"><input type="checkbox" id="stApiStream"'+(CFG.stream!==false?' checked':'')+'> 流式输出 stream:true（该网关强制，返回 SSE）</label></div>'
   +'<div class="sa-row"><div class="sa-tip">实测记录：密钥有效、CORS 已放行、端点 /v1/responses 存在；网关要求 <code>input</code> 为数组且 <code>stream=true</code>。若长时间无响应或返回「upstream error / do request failed」，属网关上游通道问题，稍后重试或换模型即可，不是页面配置错误。</div></div>'
   +'<details class="sa-adv"><summary>高级 · JSON 写法 / 温度 / 超时</summary>'
     +'<div class="sa-row"><label>JSON 写法</label><select class="sa-in" id="stApiJsonStyle">'
       +'<option value="text"'+(CFG.jsonStyle!=='response_format'?' selected':'')+'>text.format: json_object（官方 Responses）</option>'
       +'<option value="response_format"'+(CFG.jsonStyle==='response_format'?' selected':'')+'>response_format: json_object（部分中转网关）</option></select></div>'
     +'<div class="sa-row"><label>最大输出</label><input class="sa-in" id="stApiMaxOut" type="number" step="1000" min="0" value="'+E(CFG.maxOut)+'"></div>'
     +'<div class="sa-row"><label class="sa-ck"><input type="checkbox" id="stApiSendTemp"'+(CFG.sendTemp?' checked':'')+'> 发送 temperature（推理模型可能拒收，默认不发）</label></div>'
     +'<div class="sa-row"><label>温度</label><input class="sa-in" id="stApiTemp" type="number" step="0.1" min="0" max="1" value="'+E(CFG.temp)+'"></div>'
     +'<div class="sa-row"><label>超时 / 秒</label><input class="sa-in" id="stApiTimeout" type="number" step="10" min="20" value="'+E(CFG.timeout)+'"></div>'
     +'<div class="sa-row"><label>代理地址</label><input class="sa-in mono" id="stApiProxy" value="'+E(CFG.proxy)+'"></div></details>'
   +'<div class="sa-act"><button class="s-btn pri sm" id="stApiSave" onclick="stageSaveApi()">保存</button>'
     +'<button class="s-btn sm" id="stApiTest" onclick="stageTest()">测试连接</button></div>'
   +'<div id="stApiState" class="sa-state">密钥不写进任务包、日志或导出文件；只发给你填写的接口地址。</div>';
  p.classList.add('on');
  endpointPreview();
};
window.stagePreset=function(i){
  var x=API_PRESETS[+i]||API_PRESETS[0];CFG.preset=+i;
  var b=el('stApiBase'),m=el('stApiModel'),p=el('stApiPath'),q=el('stApiProto');
  if(b&&x.b)b.value=x.b;if(m&&x.m)m.value=x.m;
  if(p&&x.p)p.value=x.p;
  if(q)q.value=x.proto||'responses';
  stageSaveApi(true);
  endpointPreview();
  stateMsg('已选中「'+x.n+'」。若网关路径或模型名不同，直接改「端点路径 / 模型」。');
};
window.stageProto=function(v){
  CFG.proto=(v==='chat'?'chat':'responses');
  var p=el('stApiPath');
  if(p)p.value=CFG.proto==='chat'?'/v1/chat/completions':'/v1/responses';
  stageSaveApi(true);
  endpointPreview();
  stateMsg(CFG.proto==='chat'?'已切到 Chat Completions 兼容协议。'
    :'已切到 OpenAI Responses API：instructions + input，JSON 用 text.format 约束。');
};
window.stageApiMode=function(v){CFG.mode=v;apiCfgPush(true);stateMsg(v==='bridge'?'任务包模式不调用 API；可改用「其他方式 → 导出任务包」。':(v==='proxy'?'代理模式：密钥由本机 proxy.py 保管，页面不带密钥。':'直连模式：请确认 Base URL 与密钥匹配。'));};
window.stageToggleKey=function(){
  var k=el('stApiKey');if(!k)return;
  k.type=(k.type==='password'?'text':'password');
  var bs=document.querySelectorAll('#sApi .sa-key .sa-mini');if(bs[0])bs[0].textContent=(k.type==='password'?'显示':'隐藏');
};
window.stageClearKey=function(){
  RUNTIME_KEY='';
  try{AI_CFG.key='';if(typeof aiSaveCfg==='function')aiSaveCfg();}catch(e){}
  var k=el('stApiKey');if(k)k.value='';
  try{sessionStorage.setItem('flova-stage-key-cleared','1');}catch(e){}
  apiDot();stateMsg('密钥已清空。要重新使用，直接把新密钥粘贴进输入框并点「保存」。','ok');
};
window.stageSaveApi=function(silent){
  /* 面板可能从未打开（直接点主按钮）；此时沿用已保存配置，绝不把值读成空 */
  var g=function(id,fb){var x=el(id);return x?String(x.value).trim():(fb===undefined?'':fb);};
  CFG.mode=g('stApiMode',CFG.mode)||CFG.mode;
  CFG.proto=(g('stApiProto',CFG.proto)==='chat')?'chat':'responses';
  CFG.base=g('stApiBase',CFG.base).replace(/\/+$/,'');
  CFG.path=g('stApiPath',CFG.path)||CFG.path;
  CFG.model=g('stApiModel',CFG.model)||CFG.model;
  CFG.proxy=g('stApiProxy',CFG.proxy)||CFG.proxy;
  CFG.ctx=g('stApiCtx',CFG.ctx)||CFG.ctx;
  CFG.jsonStyle=g('stApiJsonStyle',CFG.jsonStyle)||CFG.jsonStyle;
  var cs=el('stApiSendTemp');CFG.sendTemp=cs?!!cs.checked:CFG.sendTemp;
  var cst=el('stApiStream');CFG.stream=cst?!!cst.checked:CFG.stream;
  CFG.maxOut=Math.max(0,parseInt(g('stApiMaxOut',CFG.maxOut),10)||0);
  CFG.temp=Math.max(0,Math.min(1,parseFloat(g('stApiTemp',CFG.temp))||0.4));
  CFG.timeout=Math.max(20,parseInt(g('stApiTimeout',CFG.timeout),10)||180);
  var cj=el('stApiJson');CFG.json=cj?!!cj.checked:CFG.json;
  var cr=el('stApiRemember');CFG.remember=cr?!!cr.checked:CFG.remember;
  var k=el('stApiKey');if(k)RUNTIME_KEY=k.value.trim();
  try{sessionStorage.removeItem('flova-stage-key-cleared');}catch(e){}
  apiCfgPush(true);
  if(!silent)stateMsg('已保存。'+(CFG.mode==='proxy'?'代理模式，页面不带密钥。':(CFG.remember?'密钥已写入本机 localStorage。':'密钥仅存内存，刷新后需重新粘贴。')),'ok');
  return true;
};
window.stageTest=async function(){
  stageSaveApi(true);
  if(CFG.mode==='bridge'){stateMsg('任务包模式不需要测试连接。','err');return;}
  stateMsg('正在测试连接…','busy');
  try{
    var t=await stageChat([{role:'user',content:'请只回复两个字：正常'}],{json:false});
    stateMsg('连接正常 · '+(CFG.proto==='chat'?'Chat':'Responses')+' / '+CFG.model+' · 返回「'+String(t).trim().slice(0,20)+'」','ok');
    apiDot();
  }catch(e){stateMsg('测试失败：'+(e.message||e)+'　｜　'+apiEndpoint()+' · '+(CFG.proto==='chat'?'Chat':'Responses')+' · '+CFG.model,'err');}
};
/* ---------- 主路径：模型按 Skill 读故事并产出完整结果 ---------- */
window.stageAnalyze=async function(){
  var e=el('stStory'),story=e?e.value.trim():'';
  if(!story){stateMsg('先放一段故事进来。','err');if(e)e.focus();return;}
  syncStory(story);
  stageSaveApi(true);
  if(CFG.mode==='bridge'){
    stateMsg('当前是「任务包」模式，不调用 API。请在右上角「连接 AI」切到直连 / 代理，或用「其他方式 → 导出任务包」。','err');
    stageApi();return;
  }
  if(CFG.mode==='direct'&&(!CFG.base||!CFG.model||!curKey())){
    stateMsg('缺少 Base URL / 模型名 / API Key。点右上角「连接 AI」填写。','err');stageApi();return;
  }
  if(CFG.mode==='proxy'&&!CFG.proxy){stateMsg('请填本地代理地址。','err');stageApi();return;}
  runBusy(true,'① / ② 模型正在按 Skill 读故事、做 A/B/C 分层与视觉提案…');
  try{
    var task=aiBuildTask();
    var d1=aiParseJson(await stageChat([
      {role:'system',content:aiSystem('story')},
      {role:'user',content:task.prompts.story}
    ],{json:true}));
    if(!d1||typeof d1!=='object')throw new Error('故事分层未返回 JSON 对象');
    AI_ANCHORS=d1;AI_PROPOSALS=Array.isArray(d1.proposals)?d1.proposals.slice(0,3):[];
    var auto=(typeof aiPickAutoProposal==='function')?aiPickAutoProposal():-1;
    if(auto>=0&&typeof aiApplyProposalData==='function')aiApplyProposalData(auto);
    runBusy(true,'② / ② 模型正在设计 V1–V5 强差异矩阵…');
    var d2=aiParseJson(await stageChat([
      {role:'system',content:aiSystem('variants')},
      {role:'user',content:aiVariantPrompt()}
    ],{json:true}));
    if(!d2||!Array.isArray(d2.variants)||d2.variants.length<5)throw new Error('五版设计未返回 5 个 variants');
    var merged={format:'flova-ai-result/v1',storyText:story,story:d1,variants:d2};
    aiImportText(JSON.stringify(merged),true);
    ST.imported=true;ST.step=2;save();render();
    stateMsg('完成：已按 Skill 完成分层与五版设计，定位与候选已自动回填。','ok');
  }catch(err){
    var m=(err&&err.message)||String(err);
    stateMsg('AI 分析失败：'+m+'　｜　端点 '+apiEndpoint()+' · '+CFG.model+'；若是 upstream error 请稍后重试或换模型，也可改用「其他方式 → 导出任务包」。','err');
    var d=el('sApiDot');if(d)d.className='s-dot err';
  }finally{runBusy(false);}
};

/* ---------- 工具抽屉 / 依据浮层 ---------- */
window.stageOpenDrawer=function(page){
  stageClosePop();
  document.body.classList.add('drawer-on');
  var t=el('sDrawerTitle');if(t)t.textContent=DRAWER_LABEL[page]||'高级工作台';
  try{aiNav(page);}catch(e){}
  window.scrollTo(0,0);
};
window.stageCloseDrawer=function(){
  document.body.classList.remove('drawer-on');
  render();
};
function stageClosePop(){var a=el('sBasis'),b=el('sTools'),c=el('sApi');if(a)a.classList.remove('on');if(b)b.classList.remove('on');if(c)c.classList.remove('on');}
window.stageBasis=function(){
  var a=el('sBasis'),b=el('sTools'),c=el('sApi');if(b)b.classList.remove('on');if(c)c.classList.remove('on');
  if(a.classList.contains('on')){a.classList.remove('on');return;}
  var s=STAGES[ST.step-1];
  a.innerHTML='<h4>这一步的依据</h4><div class="sb-sub">'+E(s.kicker)+'</div>'
    +s.basis.map(function(x){return '<div class="sb-i"><b>'+E(x[0])+'</b>'+E(x[1])+'</div>';}).join('')
    +'<div class="sb-i" style="color:var(--s-muted)">来源：<code>skills/01-导演选角.md</code>、<code>references/正文/01–05</code>、<code>references/原始响应/01–05.json</code>、官方 <code>raw/7f77bd50….json</code>。</div>';
  a.classList.add('on');
};
window.stageTools=function(){
  var b=el('sTools'),a=el('sBasis'),c=el('sApi');if(a)a.classList.remove('on');if(c)c.classList.remove('on');
  if(b.classList.contains('on')){b.classList.remove('on');return;}
  b.innerHTML='<div class="grp">按需展开 · 默认不常驻</div>'
    +'<button onclick="stageClosePop();stageApi()">连接 AI / 更换密钥</button>'
    +'<button onclick="stageOpenDrawer(\'dotmap\')">人物点阵图 · 五官身材</button>'
    +'<button onclick="stageOpenDrawer(\'guide\')">手动逐项调整（7 步向导）</button>'
    +'<button onclick="stageOpenDrawer(\'result\')">结果与五版 · 完整视图</button>'
    +'<hr><div class="grp">数据与依据</div>'
    +'<button onclick="stageOpenDrawer(\'ai\')">AI 与数据 / 任务包</button>'
    +'<button onclick="stageOpenDrawer(\'flow\')">完整流程</button>'
    +'<button onclick="stageOpenDrawer(\'method\')">方法论依据</button>'
    +'<hr><div class="grp">会话</div>'
    +'<button onclick="stageReset()">重置引导进度</button>'
    +'<button onclick="stageLoadExample()">载入示例结果</button>';
  b.classList.add('on');
};
window.stageReset=function(){
  ST={step:1,story:'',proposal:-1,picked:-1,imported:false,role:'',temper:''};
  save();stageClosePop();render();toast2('已重置引导进度');
};
window.stageLoadExample=function(){
  try{if(window.loadExample)loadExample();}catch(e){}
  stageClosePop();toast2('已载入示例');
};
document.addEventListener('click',function(ev){
  var t=ev.target;
  if(t&&t.closest&&t.closest('#sBasis,#sTools,#sApi,#sBtnBasis,#sBtnTools,#sBtnApi'))return;
  stageClosePop();
});
/* 启动：本脚本位于所有引擎脚本之后（aiInit / DM 均已顶层执行完），
   且页面文档末尾 DOM 已解析完毕 —— 立即渲染，避免首屏空白闪烁。 */
function boot(){
  try{if(ST.story)syncStory(ST.story);}catch(e){}
  try{
    var cleared=false;try{cleared=sessionStorage.getItem('flova-stage-key-cleared')==='1';}catch(e2){}
    if(typeof AI_CFG!=='undefined'){
      RUNTIME_KEY=AI_CFG.key||(cleared?'':DEFAULT_KEY)||'';
      AI_CFG.key=RUNTIME_KEY;
    }
    apiCfgPush(true);
  }catch(e){}
  render();
}
if(el('sBody')) boot();
else document.addEventListener('DOMContentLoaded',boot);
})();
</script>'''

BLOCK = CSS + '\n' + JS.replace('__STAGE_DEFAULT_KEY__',
                               json.dumps(DEFAULT_API_KEY, ensure_ascii=False))


def main():
    s = io.open(SRC, encoding='utf-8').read()

    # ---- 0. 静态区里过时的协议说明（不在注入块内，需原地同步）----
    s = s.replace('- 只调用 chat/completions 文本接口；严禁生成图片、创建项目',
                  '- 只调用文本对话接口（OpenAI Responses API）；严禁生成图片、创建项目')

    # ---- 1. header（幂等）----
    if '<!-- STAGE_HEADER_START -->' in s:
        s = re.sub(r'<!-- STAGE_HEADER_START -->[\s\S]*?<!-- STAGE_MARKUP_END -->',
                   lambda m: HEADER, s, count=1)
    else:
        m = re.search(r'<header>[\s\S]*?</header>', s)
        if not m:
            sys.exit('未找到 <header> 块')
        s = s[:m.start()] + HEADER + s[m.end():]

    # ---- 2. 移除旧的注入块（幂等）----
    s = re.sub(r'\n?<!-- STAGE_BLOCK_START -->[\s\S]*?<!-- STAGE_BLOCK_END -->\n?', '\n', s)

    # ---- 3. 在 </body> 前追加 CSS + JS ----
    tag = '<!-- STAGE_BLOCK_START -->\n' + BLOCK + '\n<!-- STAGE_BLOCK_END -->\n'
    idx = s.rfind('</body>')
    if idx < 0:
        sys.exit('未找到 </body>')
    s = s[:idx] + tag + s[idx:]

    io.open(SRC, 'w', encoding='utf-8').write(s)
    print('已重建 %s' % SRC)
    print('  字节: %d' % len(s.encode('utf-8')))
    print('  阶段: 5 / 工具抽屉: 6 个入口 / 旧 6 Tab: 已隐藏')


if __name__ == '__main__':
    main()
