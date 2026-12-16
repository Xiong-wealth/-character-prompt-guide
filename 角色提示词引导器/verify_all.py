# -*- coding: utf-8 -*-
"""一键验收：构建幂等 → 数据契约 → 页面运行时 → 库检索链路 → 引导主路径
            → 工作区存档链路 → 前端离线回归 → 服务端回归。

用法：python verify_all.py
不联网、不调用真实模型 API、不启动长期服务、不修改任何项目数据。
"""
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
PY = sys.executable

STEPS = [
    ("构建幂等（连跑两次）", [PY, "build_app.py"], 2),
    ("数据契约 36 项", ["node", "verify_data.cjs"], 1),
    ("页面运行时 24 项", ["node", "verify_page.cjs"], 1),
    ("库检索端到端 13 项", ["node", "verify_library_e2e.cjs"], 1),
    ("引导主路径 15 项", ["node", "verify_flow.cjs"], 1),
    ("工作区存档端到端 13 项", ["node", "verify_save_e2e.cjs"], 1),
    ("自动保存与进度条 14 项", ["node", "verify_autosave.cjs"], 1),
    ("关页不丢后台任务 E2E 9 项", ["node", "verify_task_e2e.cjs"], 1),
    ("页面按钮→关页→回填 E2E 7 项", ["node", "verify_task_ui_e2e.cjs"], 1),
    ("前端离线回归 30 项", ["node", "app.test.cjs"], 1),
    ("本机服务回归", [PY, "workspace_server.test.py"], 1),
    ("库检索服务单测", [PY, "library_api.test.py"], 1),
    ("后台任务队列单测", [PY, "task_api.test.py"], 1),
]

def main():
    results = []
    for name, cmd, rounds in STEPS:
        ok = True
        out = ""
        for _ in range(rounds):
            p = subprocess.run(cmd, cwd=str(HERE), capture_output=True, text=True,
                               encoding="utf-8", errors="replace", timeout=240)
            out = (p.stdout or "") + (p.stderr or "")
            if p.returncode != 0:
                ok = False
                break
        tail = [ln for ln in out.strip().splitlines() if ln.strip()][-2:]
        results.append((name, ok, " | ".join(tail)))
        print(("PASS " if ok else "FAIL ") + name)
        if tail:
            print("      " + " | ".join(tail))
        if not ok:
            print("      ---- 完整输出 ----")
            print(out[-2500:])
    passed = sum(1 for _, ok, _ in results if ok)
    print("\n==== %d/%d 组通过 ====" % (passed, len(results)))
    if passed != len(results):
        sys.exit(1)

if __name__ == "__main__":
    main()
