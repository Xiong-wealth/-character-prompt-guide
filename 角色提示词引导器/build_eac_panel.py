# -*- coding: utf-8 -*-
"""生成可嵌入页面的 EAC 面板片段，不修改现有页面。"""
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent


def panel_fragment():
    css = (HERE / 'eac-panel.css').read_text(encoding='utf-8')
    js = (HERE / 'eac-panel.js').read_text(encoding='utf-8')
    if re.search(r'</style', css, re.I) or re.search(r'</script', js, re.I):
        raise ValueError('面板源码包含容器结束标签')
    return ('<style>\n' + css + '\n</style>\n'
            '<section id="eac-panel"></section>\n'
            '<script>\n' + js + '\n</script>')


def document():
    return ('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
            '<meta name="viewport" content="width=device-width,initial-scale=1">'
            '<title>本机 EAC 受限面板</title></head><body>' + panel_fragment() + '</body></html>')


def build_into_index():
    source = HERE / 'index.html'
    start = '<!-- EAC_PANEL_START -->'
    end = '<!-- EAC_PANEL_END -->'
    html = source.read_text(encoding='utf-8')
    if html.count(start) > 1 or html.count(end) > 1 or html.count(start) != html.count(end):
        raise SystemExit('EAC面板标记损坏或重复，未修改页面')
    import re
    clean = re.sub(re.escape(start) + r'[\s\S]*?' + re.escape(end) + r'\n?', '', html)
    position = clean.rfind('</body>')
    if position < 0:
        raise SystemExit('index.html缺少</body>，不能接入EAC面板')
    css = (HERE / 'eac-panel.css').read_text(encoding='utf-8')
    js = (HERE / 'eac-panel.js').read_text(encoding='utf-8')
    if re.search(r'</style', css, re.I) or re.search(r'</script', js, re.I):
        raise SystemExit('EAC面板源码包含容器结束标签')
    block = (start + '\n<style id="eacPanelCss">\n' + css +
             '\n</style>\n<section id="eac-panel"></section>\n<script id="eacPanelJs">\n' +
             js + '\n</script>\n' + end + '\n')
    source.write_text(clean[:position] + block + clean[position:], encoding='utf-8', newline='\n')
    print(f'EAC受限面板已接入：{source.stat().st_size} 字节；未启动剪辑服务。')


if __name__ == '__main__':
    if '--inject-index' in __import__('sys').argv:
        build_into_index()
    else:
        print('本模块提供 panel_fragment() 与 document()；不会修改现有页面。')
