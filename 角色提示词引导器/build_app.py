# -*- coding: utf-8 -*-
"""幂等构建：生成全新干净的 index.html（统一引导式提示词工作台）。

组装顺序（全部内联，无外部 src，file:// 直接打开可用）：
  1) 旧引擎底座 shim（el/E/toast2/AI_CFG/ST，原样复用引擎所需的最小全局）
  2) 数据契约 app-data.js（不存在则用最小占位对象，并在 stdout 明确警告）
  3) 从 index.legacy-多UI版-20261114.html 原样抽取的 Responses API 引擎段
  4) app-ui.js（前端逻辑）
CSS 用 app-ui.css（内含引擎「连接 AI」浮层 .sa-*/.s-* 的兼容样式）。
每次运行都从固定输入重建同一份 index.html；仅当输入文件内容变化，输出才变化。
"""
from pathlib import Path
import re
import sys

HERE = Path(__file__).resolve().parent
LEGACY = HERE / "index.legacy-多UI版-20261114.html"
CSS_FILE = HERE / "app-ui.css"
JS_FILE = HERE / "app-ui.js"
BRIDGE_FILE = HERE / "workspace_bridge.js"
TASK_FILE = HERE / "task_runtime.js"
DATA_FILE = HERE / "app-data.js"
OUT = HERE / "index.html"

BRIDGE_CSS = """
/* 工作区存档面板 */
.ws-panel{background:var(--panel);border:1px solid var(--line);border-radius:10px;
  box-shadow:var(--shadow);padding:12px 14px;margin-bottom:14px}
.ws-panel .hint.err{color:var(--warn)}
.ws-list{margin:10px 0;max-height:260px;overflow:auto}
.ws-row{display:flex;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid var(--line2)}
.ws-row:last-child{border-bottom:0}
.ws-info{flex:1;min-width:0}
.ws-name{font-size:12.5px;font-weight:500;color:var(--ink);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
/* 自动保存状态 */
.save-state{font-size:11px;color:var(--muted);white-space:nowrap;max-width:250px;overflow:hidden;text-overflow:ellipsis}
.save-state.err{color:var(--warm)}
/* 后台任务进度条 */
.task-progress{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:10px 16px;
  margin:10px 22px 0;box-shadow:var(--shadow)}
.tp-top{display:flex;align-items:center;gap:9px;font-size:12px;min-width:0}
.tp-dot{width:7px;height:7px;border-radius:50%;background:var(--muted);flex:none}
.tp-dot.live{background:var(--accent);animation:tpPulse 1.2s infinite}
.tp-dot.ok{background:var(--ok)}
.tp-dot.bad{background:var(--warn)}
@keyframes tpPulse{0%,100%{opacity:.35}50%{opacity:1}}
.tp-title{font-weight:500;color:var(--ink);white-space:nowrap}
.tp-phase{color:var(--accent);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1}
.tp-right{display:flex;gap:8px;margin-left:auto;flex:none}
.tp-metric{font-size:10.5px;color:var(--muted);background:var(--panel2);border:1px solid var(--line2);border-radius:5px;padding:1px 7px}
.tp-metric.warn{color:var(--warn);background:var(--warn-soft);border-color:transparent}
.tp-track{height:5px;background:var(--line2);border-radius:4px;margin-top:9px;overflow:hidden}
.tp-bar{height:100%;background:var(--accent);border-radius:4px;transition:width .4s ease}
.tp-bar.ok{background:var(--ok)}
.tp-bar.bad{background:var(--warn)}
.tp-note{font-size:10.5px;color:var(--muted);margin-top:7px;line-height:1.6}
/* 上次任务恢复提示 */
.task-banner{display:flex;align-items:center;gap:10px;background:var(--accent-soft);border:1px solid #cfdcff;
  border-radius:9px;padding:9px 14px;margin:10px 22px 0;font-size:11.5px;color:var(--ink2)}
.task-banner.ok{background:var(--ok-soft);border-color:#bfe6d1}
.task-banner.warn{background:var(--warn-soft);border-color:#f4cdc8}
.tb-text{flex:1;line-height:1.6}
/* 在线演示降级横幅：本机服务不可用时固定在顶部 */
.offline-banner{position:sticky;top:0;z-index:60;display:flex;align-items:flex-start;gap:10px;
  background:var(--accent-soft);border-bottom:1px solid #cfdcff;padding:9px 16px;
  font-size:11.5px;line-height:1.65;color:var(--ink2)}
.offline-banner .ob-text{flex:1;min-width:0}
.offline-banner code{background:rgba(0,0,0,.06);border-radius:4px;padding:1px 5px;font-size:11px;
  word-break:break-all}
.offline-banner .btn{flex:none}
/* 依赖本机服务的入口：置灰 + 角标，避免点了才报错 */
body.no-backend .ws-panel{opacity:.55;position:relative}
body.no-backend .ws-panel::after{content:'需本地服务';position:absolute;top:8px;right:12px;
  font-size:10px;color:#8a6d00;background:#fff4cc;border-radius:4px;padding:1px 6px}
body.no-backend .ws-panel button{pointer-events:none;opacity:.6}
body.no-backend #hdSave{opacity:.55;filter:grayscale(1);cursor:not-allowed}
@media (max-width:520px){
  .offline-banner{font-size:11px;padding:8px 12px;gap:6px}
  .offline-banner code{font-size:10px}
}
"""

ENGINE_START = "var API_PRESETS=["
ENGINE_END_ANCHOR = "/* ---------- 主路径：模型按 Skill 读故事"

SHIM = r"""/* 引擎底座 shim：为原样复用的旧 stage* 引擎提供其依赖的最小全局。
   引擎段本身不改一行；这里只补齐它在旧页面里用到的全局符号。 */
var AI_CFG={mode:'direct',base:'',key:'',model:'',proxy:'',ctx:'full',json:true,
            temp:0.4,timeout:180,proto:'responses',path:'',rememberKey:false};
var ST={step:1};
function el(id){return document.getElementById(id);}
function E(s){return String(s==null?'':s).replace(/&/g,'&amp;').replace(/</g,'&lt;')
  .replace(/>/g,'&gt;').replace(/"/g,'&quot;');}
function toast2(m){
  try{if(typeof window.toast==='function')window.toast(m);}catch(e){}
  try{var n=document.getElementById('hdState');if(n)n.textContent=String(m||'');}catch(e){}
}"""

PLACEHOLDER_DATA = r"""/* 占位：app-data.js 尚未生成，使用最小占位对象；界面逻辑会回退到内置兜底。
   数据契约（另一个 agent 生成）：window.APP_DATA =
   {meta, skills, characterDims, faceTerms, workflow, models, libraryCatalog} */
window.APP_DATA = {
  meta: { placeholder: true, warning: 'app-data.js 尚未生成，当前为最小占位对象' },
  skills: [], characterDims: [], faceTerms: { categories: [], terms: [] },
  workflow: [], models: [], libraryCatalog: []
};"""

SHELL_HEAD = r"""<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>统一引导式提示词工作台</title>
<style id="appUiCss">
__CSS__
</style>
</head>
<body>
<header class="hd"><div class="hd-in">
  <div class="brand"><b>统一提示词工作台</b><span>引导式 · 全 API · 单一界面</span></div>
  <div class="hd-sp"></div>
  <div class="hd-tools">
    <button class="s-link connection" id="sBtnApi" type="button"><i class="s-dot" id="sApiDot"></i><span id="sApiLbl">连接 AI</span></button>
    <button class="btn sm" id="btnExportJson" type="button">导出 JSON</button>
    <button class="btn sm" id="btnExportTxt" type="button">导出项目 TXT</button>
    <button class="btn sm" id="btnExportPrompt" type="button">导出提示词 TXT</button>
    <button class="btn sm" id="btnImport" type="button">导入 JSON</button>
    <button class="btn sm ghost" id="btnReset" type="button">重置</button>
    <span id="hdState" class="hd-state">就绪</span>
  </div>
</div></header>
<div id="sGlobalState" class="sa-state" hidden></div>
<div class="layout">
  <aside id="nav" class="col col-left" aria-label="左侧导航"></aside>
  <main id="work" class="col col-mid" aria-label="中间工作区"></main>
  <aside id="context" class="col col-right" aria-label="右侧上下文"></aside>
</div>
<div id="importBox" class="card tight" hidden
     style="position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:min(560px,92vw);z-index:70;box-shadow:0 18px 50px rgba(20,35,60,.18)">
  <div class="card-h">导入项目 JSON</div>
  <div class="card-sub">粘贴由「导出 JSON」得到的内容；含密钥/凭据或可疑 HTML 会被拒绝。</div>
  <textarea id="importText" class="in tall" placeholder="粘贴项目 JSON"></textarea>
  <div class="btn-row"><button class="btn pri sm" id="btnImportOk" type="button">导入</button></div>
</div>
<div id="sApi"></div>
"""

SHELL_TAIL = r"""</body>
</html>
"""


def read(path, label):
    if not path.is_file():
        raise SystemExit("缺少必需文件：%s（%s）" % (path.name, label))
    return path.read_text(encoding="utf-8")


def extract_engine(text):
    """按锚点定位并原样切出 API 引擎段（纯函数定义 + 顶层配置），返回 (源码, 起行, 止行)。"""
    lines = text.split("\n")
    start = end = None
    for i, line in enumerate(lines):
        if start is None and line.startswith(ENGINE_START):
            start = i
        if start is not None and ENGINE_END_ANCHOR in line:
            end = i
            break
    if start is None or end is None:
        raise SystemExit("无法在备份中定位 API 引擎段（起止锚点缺失），未生成页面")
    seg = "\n".join(lines[start:end]).rstrip()
    if not seg.startswith(ENGINE_START):
        raise SystemExit("引擎段首行异常，未生成页面")
    if "window.stageTest=async function" not in seg or "window.stageChat=async function" not in seg:
        raise SystemExit("引擎段缺少 stageChat / stageTest，抽取不完整，未生成页面")
    if "window.stageAnalyze" in seg:
        raise SystemExit("引擎段误包含了主舞台业务函数，未生成页面")
    for token in ["input:inp", "max_output_tokens", "AbortController", "instructions",
                  "Respond with a valid JSON object", "do_request_failed", "output_text"]:
        if token not in seg:
            raise SystemExit("引擎段缺少关键实现标记（%s），疑似抽取错误" % token)
    return seg, start + 1, end          # 1-based 起行；(end) 即 1-based 末行号


def guard_inline(name, text, close):
    if re.search(close, text, re.I):
        raise SystemExit("%s 含 %s，会破坏内联容器，未生成页面" % (name, close))


def build():
    # 运行前确认备份存在（任务硬性要求）
    if not LEGACY.is_file():
        raise SystemExit("备份不存在：%s；拒绝在无备份情况下重建 index.html" % LEGACY.name)
    legacy = LEGACY.read_text(encoding="utf-8")
    css = read(CSS_FILE, "三栏样式")
    js = read(JS_FILE, "前端逻辑")
    bridge = read(BRIDGE_FILE, "工作区存档桥接")
    taskjs = read(TASK_FILE, "任务运行时")

    guard_inline("app-ui.css", css, r"</style")
    guard_inline("app-ui.js", js, r"</script")
    guard_inline("workspace_bridge.js", bridge, r"</script")
    guard_inline("task_runtime.js", taskjs, r"</script")
    guard_inline("存档面板样式", BRIDGE_CSS, r"</style")

    engine, line_start, line_end = extract_engine(legacy)

    if DATA_FILE.is_file():
        data = DATA_FILE.read_text(encoding="utf-8")
        guard_inline("app-data.js", data, r"</script")
        data_note = "已内联真实数据 app-data.js（%d 字节）" % len(data.encode("utf-8"))
    else:
        data = PLACEHOLDER_DATA
        data_note = "警告：app-data.js 不存在，已使用最小占位对象（skills/workflow/models 等为空，界面走内置兜底）"
        print("[build_app] " + data_note, file=sys.stdout)

    shim = SHIM
    guard_inline("引擎 shim", shim, r"</script")

    parts = [
        SHELL_HEAD.replace("__CSS__", css.rstrip("\n") + "\n" + BRIDGE_CSS.strip()),
        '<script id="engineShim">\n' + shim + '\n</script>\n',
        '<script id="appData">\n' + data.rstrip("\n") + '\n</script>\n',
        '<script id="apiEngine">\n' + engine + '\n</script>\n',
        '<script id="appUiJs">\n' + js.rstrip("\n") + '\n</script>\n',
        '<script id="workspaceBridgeJs">\n' + bridge.rstrip("\n") + '\n</script>\n',
        '<script id="taskRuntimeJs">\n' + taskjs.rstrip("\n") + '\n</script>\n',
        SHELL_TAIL,
    ]
    result = "".join(parts)

    # 幂等：内容一致则不写盘
    if OUT.is_file() and OUT.read_text(encoding="utf-8") == result:
        changed = False
    else:
        OUT.write_text(result, encoding="utf-8", newline="\n")
        changed = True

    print("[build_app] 生成 %s：%d 字节；%s" % (OUT.name, len(result.encode("utf-8")), "已更新" if changed else "无变化(幂等)"))
    print("[build_app] API 引擎原样抽取：%s 第 %d–%d 行（stageChat/stageApi/stageSaveApi/stageTest 等）" % (LEGACY.name, line_start, line_end))
    print("[build_app] 数据：%s" % data_note)
    print("[build_app] 结构：单一三栏 .layout（#nav / #work / #context）+ 顶栏 + #sApi 浮层；无互斥多套 UI。")
    return result


if __name__ == "__main__":
    build()
