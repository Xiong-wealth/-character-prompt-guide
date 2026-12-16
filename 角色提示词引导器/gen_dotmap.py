# -*- coding: utf-8 -*-
"""把独立单文件《人物特征点阵图.html》拆成 3 份可并入《角色提示词引导器》的素材：
  - dotmap.css        : 点阵图样式，选择器已统一加 #viewDot 前缀（:root/body 自定义属性挂到 #viewDot），
                       避免与引导器全局样式冲突
  - dotmap-markup.html: 点阵图 UI 标记（含「应用到引导器」工具条），作为 #viewDot 的内容
  - dotmap-module.js  : 点阵图原 <script> 整体包进 IIFE（var S/OPT/TOPIC/SHOW/MODE/P/PRESETS/MEDIUM
                       变为局部，不污染引导器全局 S），并通过 window.DM 暴露 refresh/applyToGuide 等；
                       applyToGuide 把点阵图生成的「面部/体型/妆发」描写写入引导器 S.dotmapFace，
                       驱动最终提示词（buildCast 据此分支）
注入方式（见 build_ai.py）：CSS 用真实 <style>，标记用 <script type="text/template">，
彻底绕开字符串转义问题。
"""
import io, re, os

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, '人物特征点阵图.html')
OUT_CSS = os.path.join(HERE, 'dotmap.css')
OUT_MK = os.path.join(HERE, 'dotmap-markup.html')
OUT_JS = os.path.join(HERE, 'dotmap-module.js')

t = io.open(SRC, encoding='utf-8').read()


def between(tag):
    m = re.search(r'<%s[^>]*>([\s\S]*?)</%s>' % (tag, tag), t)
    return m.group(1) if m else ''


css = between('style')
js = between('script')

# ---- 标记：去掉 </head> 与 <body ...> 包裹，插入「应用到引导器」工具条 ----
hpos = t.rfind('</head>')
spos = t.find('<script')
markup = t[hpos:spos].strip()
markup = re.sub(r'^</head>\s*', '', markup)
markup = re.sub(r'<body[^>]*>', '', markup, count=1)

applybar = (
    '</header>\n'
    '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;'
    'margin:10px 0;padding:10px 12px;border:1px solid var(--line);'
    'border-radius:10px;background:var(--card)">\n'
    '  <div id="dmApplied" style="display:none;color:var(--ok);'
    'font-weight:600;margin-right:auto">✓ 已写入引导器：最终提示词的人物描写由点阵图参数驱动'
    '（见「结果与五版」）</div>\n'
    '  <button class="primary" onclick="DM.applyToGuide()">应用到引导器'
    '（写入面部/体型/妆发描写）</button>\n'
    '  <button class="ghost" onclick="DM.clearFromGuide()">从引导器清除</button>\n'
    '</div>\n'
)
markup = markup.replace('</header>', applybar, 1)

# ---- CSS：选择器加 #viewDot 前缀 ----
css = re.sub(r'/\*.*?\*/', '', css, flags=re.S)


def prefix_selector(head):
    res = []
    for p in head.split(','):
        p = p.strip()
        if not p:
            continue
        if p in (':root', 'body'):
            res.append('#viewDot')
        elif p == '*':
            res.append('#viewDot *')
        else:
            res.append('#viewDot ' + p)
    return ', '.join(res)


def prefix_css(css):
    out = []
    i, n = 0, len(css)
    while i < n:
        if css[i].isspace():
            i += 1
            continue
        j = css.find('{', i)
        if j < 0:
            out.append(css[i:])
            break
        head = css[i:j].strip()
        depth = 0
        k = j
        while k < n:
            if css[k] == '{':
                depth += 1
            elif css[k] == '}':
                depth -= 1
                if depth == 0:
                    break
            k += 1
        body = css[j + 1:k]
        if head.startswith('@media') or head.startswith('@supports'):
            out.append(head + ' {\n' + prefix_css(body) + '}\n')
        elif head.startswith('@'):
            out.append(head + ' {' + body + '}\n')
        else:
            out.append(prefix_selector(head) + ' {' + body + '}\n')
        i = k + 1
    return ''.join(out)


css_prefixed = prefix_css(css)

# ---- 点阵图原脚本 + 暴露 API + 引导器联动 ----
apply_funcs = r'''
  function dmPersonText(){
    var o = MODE; MODE='brief';
    var t = buildPrompt(); MODE = o;
    return t;
  }
  function applyToGuide(){
    var txt = (dmPersonText()||'').trim();
    if(!txt){ flash('请先调整点阵图参数'); return; }
    if(window.S) window.S.dotmapFace = txt;
    try{ if(window.save) window.save(); }catch(e){}
    try{ if(window.render) window.render(); }catch(e){}
    var b=document.getElementById('dmApplied'); if(b)b.style.display='';
    flash('已写入引导器：最终提示词的人物描写由点阵图参数驱动');
    if(window.aiNav) setTimeout(function(){ try{window.aiNav('result');}catch(e){} },320);
  }
  function clearFromGuide(){
    if(window.S) window.S.dotmapFace='';
    try{ if(window.save) window.save(); }catch(e){}
    try{ if(window.render) window.render(); }catch(e){}
    var b=document.getElementById('dmApplied'); if(b)b.style.display='none';
    flash('已清除点阵图写入');
  }
'''

module = (
    '/* ===== 人物特征点阵图（并入角色提示词引导器，IIFE 隔离 + #viewDot 样式作用域） ===== */\n'
    '(function(){\n'
    '  var host=document.getElementById("viewDot");\n'
    '  var tpl=document.getElementById("dmMarkup");\n'
    '  if(host && tpl){ host.innerHTML = tpl.innerHTML; }\n'
    '  (function(){\n'
    + js + '\n'
    + '    window.DM = {\n'
    '      refresh: refresh, randomize: randomize, reset: reset,\n'
    '      importJSON: importJSON, exportJSON: exportJSON, focusParam: focusParam,\n'
    '      applyPreset: applyPreset, personText: dmPersonText,\n'
    '      applyToGuide: applyToGuide, clearFromGuide: clearFromGuide\n'
    '    };\n'
    + apply_funcs
    + '  })();\n'
    '})();\n'
)

io.open(OUT_CSS, 'w', encoding='utf-8').write(css_prefixed)
io.open(OUT_MK, 'w', encoding='utf-8').write(markup)
io.open(OUT_JS, 'w', encoding='utf-8').write(module)

# 安全校验：模板/样式/脚本里不得出现会破坏注入标签的字面量
bad = []
if '</style' in css_prefixed: bad.append('css has </style')
if '</script' in markup: bad.append('markup has </script')
if '</script' in js: bad.append('js has </script')
print('written:', OUT_CSS, OUT_MK, OUT_JS)
print('css chars', len(css_prefixed), '| markup chars', len(markup), '| js chars', len(module))
print('SAFETY:', 'OK' if not bad else ('BAD: ' + '; '.join(bad)))
