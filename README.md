# 角色提示词引导器 v1

**在线 Demo：<https://xiong-wealth.github.io/character-prompt-guide/>** —— 打开即用，不需要安装任何东西。

一个在本地运行的**引导式角色提示词工作台**：把「角色设定」拆成一组可选的视觉维度（五官、脸型、发型、体态、风格等），配合 Skill 选型和 907 条提示词库，逐步拼出一段可直接投喂给图像 / 视频模型的角色提示词，并能把整个过程保存为项目、导出 JSON / TXT 复用。

技术形态：**单文件前端 + 零依赖 Python 本地服务**。

- 前端：`index.html` 是一个完全内联的页面（CSS、JS、数据全部内联，约 1.5 MB），双击即可离线打开。
- 后端：`workspace_server.py` 只用 Python 标准库，负责项目存档、后台 AI 任务队列，以及对提示词库 sqlite 的**只读**检索。

## 目录结构

| 路径 | 作用 |
| --- | --- |
| `角色提示词引导器/index.html` | 主界面（构建产物，全部资源内联，离线可用） |
| `角色提示词引导器/app-ui.js`、`app-ui.css` | 界面逻辑与三栏样式（构建输入） |
| `角色提示词引导器/app-data.js` | 数据契约：Skill、角色维度、面部词库、模型清单（构建输入） |
| `角色提示词引导器/workspace_bridge.js`、`task_runtime.js` | 存档面板桥接、后台任务进度 |
| `角色提示词引导器/build_app.py` | 幂等构建脚本，把上述输入重新打包成 `index.html` |
| `角色提示词引导器/index.legacy-多UI版-20261114.html` | 构建所需的旧版底座（`build_app.py` 会从中原样抽取 API 引擎段） |
| `角色提示词引导器/workspace_server.py` | 本地服务：`/api/storage/*` 存档、`/api/task/*` 任务、`/api/library/*` 库检索 |
| `角色提示词引导器/*.test.*`、`verify_*.py`、`verify_*.cjs` | 原项目的测试与端到端验证脚本 |
| `提示词数据库/prompts.sqlite3` | 提示词库：907 条记录 + FTS5 全文索引（30 MB） |
| `提示词数据库/prompt_library.py` | 库维护 CLI：导入、检索、导出 `public/` |
| `提示词数据库/public/` | 对外导出样本（`catalog.json` + 详情 JSON） |
| `人物面部词库补充/face_terms.json` | 面部 / 五官描述词库（生成 `app-data.js` 的来源，运行时已内联） |
| `项目存档/` | 运行时生成：每次「保存项目」的 JSON 快照 |
| `任务结果/` | 运行时生成：后台 AI 任务产物 |

## 运行

环境要求：Python 3.9+（实测 3.13），**无第三方依赖**。

```bash
python 角色提示词引导器/workspace_server.py
```

然后在浏览器打开 <http://127.0.0.1:8766>（换端口：`--port 8788`）。Windows 下也可以直接双击 `启动工作台.bat`。

不启服务也能用：直接双击 `角色提示词引导器/index.html`（`file://`）即可使用界面、角色引导与提示词生成；只有**提示词库检索、项目存档、后台任务**这三类功能需要本地服务。服务只监听回环地址，写入接口要求启动时生成的 token 并做严格同源校验。

在线版（GitHub Pages）就是同一份页面。浏览器访问不到你本机的 `127.0.0.1:8766`，所以线上只有**界面、角色引导、提示词生成**可用；**提示词库检索、项目存档、后台任务**会提示未连接本地服务，这是预期行为——本地启动 `workspace_server.py` 后即恢复。

仓库根目录的 `index.html` 是 GitHub Pages 的入口文件，内容与 `角色提示词引导器/index.html` 完全一致（同一份构建产物，只是放置位置不同）。

**关于密钥：** 仓库里不含任何真实 API Key，`DEFAULT_KEY` 为空。要调用外部模型，打开页面右上角「连接 AI」填入自己的 Key 并勾选记住即可，只保存在你浏览器本地。构建脚本另支持同目录放一个 `api-key.local.txt`（第一行写 Key），该文件已被 `.gitignore` 排除。

## 数据规模

- 提示词 **907 条**：`minimax-h3` 550 条、`seedance-2.5` 357 条，覆盖 34 个分类，带 SQLite FTS5 全文索引。
- 角色设定维度、Skill 选型、面部词库已编译进 `app-data.js`（约 1.3 MB），因此离线打开即有完整数据。

已验证：本地服务可正常启动、首页返回 1.5 MB、带 token 的 `/api/library/search` 检索正常返回结果。

## 本仓库未包含的内容

| 未包含 | 原因 | 需要时怎么办 |
| --- | --- | --- |
| `prompts.json`（15.7 MB）、`prompts.backup-*.sqlite3`（20.6 MB） | sqlite 的全量 JSON 导出与旧备份，体积大且可由数据库再生 | 用 `提示词数据库/prompt_library.py` 从 sqlite 重新导出 |
| `Flova-Skill-知识库/`（约 16 MB、394 个文件） | 原始素材库；已用于生成 `app-data.js` 的内容都已内联进页面 | 若要重跑 `build_ai.py`，需自备该目录 |
| `eac-integration/`（第三方 EAC-design-world 源码快照） | 第三方项目代码，不适合并入本仓库 | `eac_bridge.py` 保留，对接外部 EAC 服务时自行配置 |
| 各类 `__pycache__/`、`.tmp/`、历史版本 `index.before-workflow.html` | 编译缓存、临时文件、过期备份 | — |

仓库总体积约 35 MB，其中 30 MB 是提示词库 sqlite。若不想让二进制进入 git 历史，可先 `git rm --cached 提示词数据库/prompts.sqlite3`，改用 Release 附件或 Git LFS 分发。

## 使用注意

- `项目存档/`、`任务结果/` 是本地运行数据，已在 `.gitignore` 中排除。
- 调用外部 AI 接口时填写的 API Key 由页面保存在浏览器本地；**不要**把含密钥的导出 JSON 提交到仓库。
- `角色提示词引导器/完整流程.md` 记录了产品流程与原设计说明，可作为阅读代码的入口。
