# -*- coding: utf-8 -*-
"""
把 Skill 原文 + AI 模块源码注入 index.html，生成最终自包含单文件。

    python build_ai.py

运行所需文件只有 index.html；ai-module.js / ai-module.css / 6 份 md 仅是
可维护源码，重建时才用到。脚本可重复执行（幂等）。
"""
import json
import os
import re
import html as htmlmod

HERE = os.path.dirname(os.path.abspath(__file__))
KB = os.path.abspath(os.path.join(HERE, '..', 'Flova-Skill-知识库'))

DOCS = [
    ('main',        '主文 · 角色设计与选角（导演选角）', '02-Skill正文/skills/01-导演选角.md'),
    ('variation',   '参考 · casting-variation 候选差异', '03-参考资料/references/正文/01-导演选角__casting-variation.md'),
    ('face',        '参考 · face-design 面部设计',       '03-参考资料/references/正文/02-导演选角__face-design.md'),
    ('prompt',      '参考 · prompt-writing 提示词写作',  '03-参考资料/references/正文/03-导演选角__prompt-writing.md'),
    ('exploration', '参考 · style-exploration 风格探索', '03-参考资料/references/正文/04-导演选角__style-exploration.md'),
    ('lexicon',     '参考 · style-lexicon 题材词库',     '03-参考资料/references/正文/05-导演选角__style-lexicon.md'),
]

START = '<!-- AI_BLOCK_START -->'
END = '<!-- AI_BLOCK_END -->'


def read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def md_inline(s):
    s = htmlmod.escape(s, quote=False)
    s = re.sub(r'`([^`]+)`', lambda m: '<code>' + m.group(1) + '</code>', s)
    s = re.sub(r'\*\*([^*]+)\*\*', lambda m: '<b>' + m.group(1) + '</b>', s)
    return s


def md_to_html(md):
    """把《完整流程.md》转成页面里可直接 innerHTML 的片段（标题/表格/列表/引用）。"""
    lines = md.split('\n')
    out, i = [], 0
    sep = re.compile(r'^\|[\s:|\-]+\|$')
    special = re.compile(r'^(#{1,3}\s|\||> |\s*[-*]\s|\s*\d+\.\s|```|---)')
    while i < len(lines):
        ln = lines[i].rstrip()
        if not ln.strip():
            i += 1
            continue
        if ln.startswith('```'):
            i += 1
            buf = []
            while i < len(lines) and not lines[i].startswith('```'):
                buf.append(htmlmod.escape(lines[i]))
                i += 1
            i += 1
            out.append('<pre><code>' + '\n'.join(buf) + '</code></pre>')
            continue
        if ln.startswith('|') and i + 1 < len(lines) and sep.match(lines[i + 1].strip()):
            head = [c.strip() for c in ln.strip().strip('|').split('|')]
            i += 2
            rows = []
            while i < len(lines) and lines[i].strip().startswith('|'):
                rows.append([c.strip() for c in lines[i].strip().strip('|').split('|')])
                i += 1
            t = '<table><thead><tr>' + ''.join('<th>' + md_inline(c) + '</th>' for c in head) + '</tr></thead><tbody>'
            for row in rows:
                t += '<tr>' + ''.join('<td>' + md_inline(c) + '</td>' for c in row) + '</tr>'
            out.append(t + '</tbody></table>')
            continue
        m = re.match(r'^(#{1,3})\s+(.*)$', ln)
        if m:
            lvl = len(m.group(1)) + 2
            out.append('<h%d>%s</h%d>' % (lvl, md_inline(m.group(2)), lvl))
            i += 1
            continue
        if ln.startswith('> '):
            buf = []
            while i < len(lines) and lines[i].startswith('> '):
                buf.append(md_inline(lines[i][2:]))
                i += 1
            out.append('<blockquote>' + '<br>'.join(buf) + '</blockquote>')
            continue
        if ln.strip() == '---':
            out.append('<hr>')
            i += 1
            continue
        ordered = bool(re.match(r'^\s*\d+\.\s+', ln))
        bullet = bool(re.match(r'^\s*[-*]\s+', ln))
        if ordered or bullet:
            tag = 'ol' if ordered else 'ul'
            pat = r'^\s*\d+\.\s+' if ordered else r'^\s*[-*]\s+'
            buf = []
            while i < len(lines) and re.match(pat, lines[i]):
                buf.append('<li>' + md_inline(re.sub(pat, '', lines[i])) + '</li>')
                i += 1
            out.append('<' + tag + '>' + ''.join(buf) + '</' + tag + '>')
            continue
        buf = [md_inline(ln)]
        i += 1
        while i < len(lines) and lines[i].strip() and not special.match(lines[i]):
            buf.append(md_inline(lines[i].rstrip()))
            i += 1
        out.append('<p>' + '<br>'.join(buf) + '</p>')
    return '\n'.join(out)


def main():
    docs = []
    for key, name, rel in DOCS:
        path = os.path.join(KB, rel)
        if not os.path.exists(path):
            raise SystemExit('缺少 Skill 原文：%s' % path)
        docs.append({'k': key, 'n': name, 't': read(path)})

    raw = json.dumps(docs, ensure_ascii=False, separators=(',', ':'))
    # 防止文档内容提前闭合 <script>，以及 U+2028/2029 造成 JS 字面量换行
    raw = (raw.replace('<', '\\u003c')
              .replace('\u2028', '\\u2028')
              .replace('\u2029', '\\u2029'))

    sample_path = os.path.join(HERE, 'flova-ai-result.json')
    if os.path.exists(sample_path):
        sample = json.dumps(json.loads(read(sample_path)), ensure_ascii=False,
                            separators=(',', ':'))
        sample = sample.replace('<', '\\u003c').replace('\u2028', '\\u2028').replace('\u2029', '\\u2029')
    else:
        sample = 'null'
    print('内嵌结果：%s' % ('是' if sample != 'null' else '否（文件不存在）'))

    flow_path = os.path.join(HERE, '完整流程.md')
    if os.path.exists(flow_path):
        flow = json.dumps(md_to_html(read(flow_path)), ensure_ascii=False)
        flow = (flow.replace('<', '\\u003c')
                    .replace('\u2028', '\\u2028').replace('\u2029', '\\u2029'))
    else:
        flow = '""'
    print('内嵌完整流程：%s' % ('是' if flow != '""' else '否（文件不存在）'))

    js = read(os.path.join(HERE, 'ai-module.js'))
    for ph in ('__SKILL_DOCS__', '__SAMPLE_RESULT__', '__FLOW_HTML__'):
        if ph not in js:
            raise SystemExit('ai-module.js 缺少占位符：%s' % ph)
    js = (js.replace('__SKILL_DOCS__', raw)
            .replace('__SAMPLE_RESULT__', sample)
            .replace('__FLOW_HTML__', flow))
    css = read(os.path.join(HERE, 'ai-module.css'))

    # 人物特征点阵图（并入「人物提示词引导器」）：CSS 用真实 <style>，标记用 text/template，
    # JS 模块用独立 <script>。三者均由 gen_dotmap.py 从独立单文件生成，避免字符串转义问题。
    dm_css = read(os.path.join(HERE, 'dotmap.css')) if os.path.exists(os.path.join(HERE, 'dotmap.css')) else ''
    dm_mk = read(os.path.join(HERE, 'dotmap-markup.html')) if os.path.exists(os.path.join(HERE, 'dotmap-markup.html')) else ''
    dm_js = read(os.path.join(HERE, 'dotmap-module.js')) if os.path.exists(os.path.join(HERE, 'dotmap-module.js')) else ''

    block = (START + '\n<style>\n' + css + '\n</style>\n'
             + ('<style id="dmCss">\n' + dm_css + '\n</style>\n' if dm_css else '')
             + ('<script type="text/template" id="dmMarkup">\n' + dm_mk + '\n</script>\n' if dm_mk else '')
             + '<script>\n' + js + '\n</script>\n'
             + ('<script>\n' + dm_js + '\n</script>\n' if dm_js else '')
             + END)

    target = os.path.join(HERE, 'index.html')
    html = read(target)
    pattern = re.escape(START) + r'[\s\S]*?' + re.escape(END) + r'\n?'
    if re.search(pattern, html):
        # 原地替换：AI 模块在旧引擎中有固定位置，移到 </body> 会破坏页面与备份的逐字一致性。
        html = re.sub(pattern, lambda _m: block + '\n', html, count=1)
    else:
        if '</body>' not in html:
            raise SystemExit('index.html 缺少 </body>')
        html = html.replace('</body>', block + '\n</body>')
    # 固定写为 LF：工作流内嵌块与回归测试依赖统一换行，Windows 默认会写成 CRLF。
    with open(target, 'w', encoding='utf-8', newline='\n') as f:
        f.write(html)

    print('已注入 %d 份 Skill 原文（%d 字符）' % (len(docs), sum(len(d['t']) for d in docs)))
    print('index.html：%d 字符 / %d 字节' % (len(html), os.path.getsize(target)))
    print('外部依赖：%d 个 <link> / %d 个 <script src>'
          % (html.count('<link '), html.count('<script src=')))


if __name__ == '__main__':
    main()
