# -*- coding: utf-8 -*-
"""幂等把 API 对话入口追加到现有 index.html；不替换旧交互、不读取 Flova 导出目录。"""
from pathlib import Path
import re

HERE = Path(__file__).resolve().parent
SOURCE = HERE / 'index.html'
CSS = HERE / 'chat-workflow.css'
JS = HERE / 'chat-workflow.js'
START = '<!-- CHAT_WORKFLOW_START -->'
END = '<!-- CHAT_WORKFLOW_END -->'


def build():
    if not SOURCE.is_file() or not CSS.is_file() or not JS.is_file():
        raise SystemExit('缺少 index.html、chat-workflow.css 或 chat-workflow.js')
    original = SOURCE.read_text(encoding='utf-8')
    css = CSS.read_text(encoding='utf-8')
    js = JS.read_text(encoding='utf-8')
    if re.search(r'</style', css, re.I) or re.search(r'</script', js, re.I):
        raise SystemExit('对话入口源码不得包含 HTML 容器结束标签')
    if original.count(START) != original.count(END) or original.count(START) > 1:
        raise SystemExit('对话入口标记损坏或重复，未修改页面')
    clean = re.sub(r'<!-- CHAT_WORKFLOW_START -->[\s\S]*?<!-- CHAT_WORKFLOW_END -->\n', '', original)
    position = clean.rfind('</body>')
    if position < 0:
        raise SystemExit('index.html 缺少 </body>，不能追加对话入口')
    block = (
        f'{START}\n'
        '<style id="chatWorkflowCss">\n'
        f'{css}\n'
        '</style>\n'
        '<section id="chatWorkflowRoot" aria-label="API 对话子页"></section>\n'
        '<script id="chatWorkflowJs">\n'
        f'{js}\n'
        '</script>\n'
        f'{END}\n'
    )
    result = clean[:position] + block + clean[position:]
    if result != original:
        SOURCE.write_text(result, encoding='utf-8', newline='\n')
    print(f'API 对话入口构建完成：{len(result.encode("utf-8"))} 字节；旧交互保留；未调用 API。')


if __name__ == '__main__':
    build()
