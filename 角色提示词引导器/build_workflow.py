# -*- coding: utf-8 -*-
"""在现有引擎之后幂等注入工作流。构建顺序：旧构建（如需）→ 本脚本。"""
import hashlib
import json
import re
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCE = HERE / "index.html"
LIBRARY = HERE.parent / "Flova-Skill-知识库"
SKILL_ROOT = LIBRARY / "02-Skill正文"
REFERENCE_ROOT = LIBRARY / "03-参考资料" / "references"
START = "<!-- WORKFLOW_START -->"
END = "<!-- WORKFLOW_END -->"


def build():
    if not HERE.is_dir() or not SOURCE.is_file():
        raise SystemExit("工作目录或 index.html 不存在")
    original = SOURCE.read_text(encoding="utf-8")
    # 备份只创建一次；不改动旧脚本、配置或其凭据。
    backup = HERE / "index.before-workflow.html"
    if not backup.exists():
        import shutil
        shutil.copy2(SOURCE, backup)
    skills = sorted((SKILL_ROOT / "skills").glob("*.md"))
    refs = sorted((REFERENCE_ROOT / "正文").glob("*.md"))
    if len(skills) != 7 or len(refs) != 19:
        raise SystemExit("原文数量不符：需要 7 份 Skill 和 19 份参考正文")
    documents = {}
    for prefix, paths in (("s", skills), ("r", refs)):
        expected = {f"{prefix}{n:02d}" for n in range(1, len(paths) + 1)}
        for path in paths:
            match = re.match(r"^(\d{2})-", path.name)
            key = prefix + match[1] if match else ""
            if key not in expected or key in documents:
                raise SystemExit(f"资料编号缺失、重复或越界：{path.name}")
            text = path.read_text(encoding="utf-8")
            if not text.strip():
                raise SystemExit(f"资料正文为空：{path.name}")
            documents[key] = {
                "name": path.stem,
                "path": path.relative_to(LIBRARY).as_posix(),
                "text": text,
                "sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
            }
    bundle = json.dumps({"version": 1, "documents": documents}, ensure_ascii=False,
                        separators=(",", ":"))
    # 防止原文里的结束标签逃逸 JSON 脚本容器，解析后仍为逐字原文。
    bundle = bundle.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    css = (HERE / "workflow.css").read_text(encoding="utf-8")
    js = (HERE / "workflow.js").read_text(encoding="utf-8")
    if re.search(r"</script", js, re.I) or re.search(r"</style", css, re.I):
        raise SystemExit("工作流源码不得包含 HTML 容器结束标签")
    clean = re.sub(r"\n?<!-- WORKFLOW_START -->[\s\S]*?<!-- WORKFLOW_END -->\n?",
                   "\n", original)
    body_position = clean.rfind("</body>")
    if body_position < 0 or 'window.stageChat=' not in clean or 'window.stageApi=' not in clean:
        raise SystemExit("请先完成旧引擎和 build_stage.py 构建，再构建工作流")
    # 与后续入口保持稳定顺序：工作流始终位于对话/EAC扩展之前，重复构建不移动页面块。
    extension_positions = [p for marker in ('<!-- CHAT_WORKFLOW_START -->', '<!-- EAC_PANEL_START -->')
                           for p in [clean.find(marker)] if p >= 0]
    position = min(extension_positions) if extension_positions else body_position
    block = (f'{START}\n<style id="workflowCss">\n{css}\n</style>\n'
             '<div id="workflowRoot"></div>\n'
             f'<script id="workflowSources" type="application/json">{bundle}</script>\n'
             f'<script id="workflowJs">\n{js}\n</script>\n{END}\n')
    result = clean[:position] + block + clean[position:]
    if result != original:
        SOURCE.write_text(result, encoding="utf-8", newline="\n")
    print(f"工作流构建完成：7 份 Skill / 19 份参考正文 / {len(result.encode('utf-8'))} 字节")


if __name__ == "__main__":
    build()
