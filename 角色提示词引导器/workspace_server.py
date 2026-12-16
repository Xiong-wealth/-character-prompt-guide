# -*- coding: utf-8 -*-
"""仅监听回环地址的工作区存档服务；不加载连接配置或调用模型。"""
import argparse
import concurrent.futures
import hmac
import json
import math
import os
import re
import secrets
import sqlite3
import stat
import tempfile
import threading
import time
import urllib.error
import urllib.request
from contextlib import closing
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit, urlunsplit

HERE = Path(__file__).resolve().parent
ARCHIVE_ROOT = HERE.parent / "项目存档"
MAX_BYTES = 6 * 1024 * 1024
FORMAT = "prompt-workflow-project/v1"
BJT = timezone(timedelta(hours=8))
ID_RE = re.compile(r"[0-9a-f]{32}\Z")
DIR_RE = re.compile(r"[\w-]{1,48}__([0-9a-f]{32})\Z")
SENSITIVE = re.compile(r"^(?:__proto__|prototype|constructor|api[-_]?key|authorization|access[-_]?token|secret|password|key|token|apiConfig|cfg)$", re.I)
CREDENTIAL = re.compile(r"sk-[a-z0-9_-]{16,}|Bearer\s+[a-z0-9._-]{16,}|[\"']?(?:api[-_]?key|authorization|access[-_]?token|secret|password)[\"']?\s*[:=]\s*[\"']?[^\s\"',}]+", re.I)
STEPS = ("story", "visual", "shots", "connections", "delivery")
TEXT = "text"
STRING = "string"

# ---- 新「统一引导式提示词工作台」项目契约（prompt-workbench-project/v1）----
FORMAT_WORKBENCH = "prompt-workbench-project/v1"
WORKBENCH_VIEWS = ("skills", "step")
WORKBENCH_STEPS = tuple("w%02d" % i for i in range(1, 12))  # w01..w11
WORKBENCH_FIELDS = frozenset({
    "format", "version", "view", "activeStep", "project", "selectedSkills",
    "stepSkillAdd", "stepSkillRemove", "steps", "drafts", "options",
    "analysis", "targetModel", "library", "chat", "finalPrompt",
})
WORKBENCH_CAND_REQUIRED = ("id", "title", "category", "source_url", "adopted")
# 体积/嵌套上限：防止塞超大对象；深度与凭据校验复用 reject_sensitive()。
WB_CHAT_MAX = 60
WB_CANDIDATES_MAX = 50
WB_STEPS_MAX = 11
WB_ARRAY_MAX = 500
WB_DICT_KEYS_MAX = 200
WB_TOTAL_NODES_MAX = 20000
WB_DEPTH_MAX = 40

# 只读提示词库：固定库文件；查询参数绝不映射到任意路径，也不开放任意 CORS。
LIBRARY_DB = HERE.parent / "提示词数据库" / "prompts.sqlite3"
# 本地全量库（907 条，不入公开仓库）优先；仓库内只带 31 条白名单版 prompts.sqlite3，供公开演示。
_FULL_DB = HERE.parent / "提示词数据库" / "prompts.full.sqlite3"
if _FULL_DB.exists():
    LIBRARY_DB = _FULL_DB
LIBRARY_MODELS = ("", "minimax-h3", "seedance-2.5")
LIBRARY_ROUTES = frozenset(("/api/library/search", "/api/library/show"))
QUERY_MAX = 64
LIMIT_DEFAULT = 20
PREVIEW_CHARS = 72
QUERY_RE = re.compile(r"[\w .,\-;!?/、，。：；！？（）「」『』·—…%#@&+=|~]+", re.UNICODE)
CATEGORY_RE = re.compile(r"[A-Za-z0-9_-]{1,48}")
SHOW_ID_RE = re.compile(r"[a-z0-9][a-z0-9._-]{0,127}:[a-z0-9][a-z0-9._-]{0,127}")
LIBRARY_COPYRIGHT = "第三方数据版权及许可未知；公开可读取不等于获准转载、改编或商用，使用前须另行核实。"
LIBRARY_EVIDENCE = {
    "snapshot": "本地快照：数据来自已抓取的公开目录 JSON 与本地 skill 文档，并非实时联网获取的上游数据",
    "copyright": "第三方版权未知；" + LIBRARY_COPYRIGHT,
    "verification": {
        "independently_reproduced": False,
        "source_post_independently_verified": False,
        "original_input_assets_obtained": False,
        "result_media_downloaded": False,
        "result_video_watched_in_full": False,
    },
    "disclaimer": "未独立复现；来源标签是原库声明而非本工具的独立结论，结果视频、封面与素材标签均不等于原始输入。内容仅供参考需用户判断，使用前须自行核实，不据此认定实际生成结果。",
}

def items(schema):
    return [schema]

SCHEMAS = {
    "story": {"summary": TEXT, "facts": items(TEXT), "assumptions": items(TEXT), "characters": items({"id": TEXT, "name": TEXT, "description": TEXT}), "events": items(TEXT), "dialogue": items(TEXT)},
    "visual": {"style": TEXT, "characters": items({"id": TEXT, "name": TEXT, "anchors": items(TEXT), "costume": TEXT, "prompt": TEXT}), "scenes": items({"id": TEXT, "name": TEXT, "description": TEXT, "prompt": TEXT})},
    "shots": {"shots": items({"id": TEXT, "purpose": TEXT, "characters": items(TEXT), "scene": TEXT, "action": TEXT, "camera": TEXT, "startState": TEXT, "endState": TEXT, "duration": "positive", "sound": TEXT})},
    "connections": {"connections": items({"from": TEXT, "to": TEXT, "purpose": TEXT, "method": TEXT, "continuity": TEXT, "sound": TEXT}), "issues": items(TEXT)},
    "delivery": {"prompts": items({"id": TEXT, "type": ("image", "video"), "target": ("qwen-image2.1", "seedream", "Seedance2.5", "minimaxH3FAST"), "title": TEXT, "references": items(TEXT), "prompt": TEXT}), "warnings": items(TEXT)},
}

class StorageError(Exception):
    def __init__(self, status, name, message):
        self.status, self.name, self.message = status, name, message
        super().__init__(message)


def invalid(message="项目结构不符合工作流 schema"):
    raise StorageError(400, "ValidationError", message)


def library_unavailable():
    raise StorageError(503, "LibraryUnavailable", "本地提示词库暂不可用（快照缺失或结构异常），请稍后重试或改用离线索引")


def safe_url(value):
    # 只回传 http(s) 来源；本地 skill 的 file:// 绝对路径不外泄。
    if isinstance(value, str) and (value.startswith("https://") or value.startswith("http://")):
        return value
    return None


def make_preview(prompt):
    # 折叠空白并截断，保证预览永远不是完整原词。
    text = " ".join(prompt.split())
    if len(text) <= PREVIEW_CHARS:
        return (text[:-1] if text else "") + "…"
    return text[:PREVIEW_CHARS] + "…"


def decode_summary(row):
    return {
        "id": row["id"], "model": row["model"], "code": row["code"], "slug": row["slug"],
        "title": json.loads(row["title"]), "category": row["category"], "mode": row["mode"],
        "promptChars": len(row["prompt"]), "promptPreview": make_preview(row["prompt"]),
        "sourceUrl": safe_url(row["source_url"]), "recordKind": row["record_kind"],
    }


def decode_full(row):
    provenance = json.loads(row["provenance_json"])
    for key in ("snapshot_path", "source_id"):
        provenance.pop(key, None)
    return {
        "id": row["id"], "model": row["model"], "record_kind": row["record_kind"],
        "code": row["code"], "slug": row["slug"],
        "title": json.loads(row["title"]), "description": json.loads(row["description"]),
        "category": row["category"], "mode": row["mode"],
        "prompt": row["prompt"], "prompt_chars": len(row["prompt"]),
        "prompt_sha256": row["prompt_sha256"], "hash": row["hash"],
        "source_url": safe_url(row["source_url"]), "detail_url": safe_url(row["detail_url"]),
        "source_file": provenance.get("source_file"),
        "provenance": provenance, "copyright": LIBRARY_COPYRIGHT, "evidence": LIBRARY_EVIDENCE,
    }


def library_fts_available(db):
    return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prompts_fts'").fetchone() is not None


def library_search_rows(db, model, q, category, limit, use_fts):
    clauses, params = ["p.active=1"], []
    if model:
        clauses.append("p.model=?")
        params.append(model)
    if category:
        clauses.append("p.category=?")
        params.append(category)
    if q:
        if use_fts:
            clauses.append("p.rowid IN (SELECT rowid FROM prompts_fts WHERE prompts_fts MATCH ?)")
            params.append('"' + q.replace('"', '""') + '"')
        literal = q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
        clauses.append("p.search_text LIKE ? ESCAPE '\\'")
        params.append("%" + literal + "%")
    params.append(limit)
    sql = "SELECT p.* FROM prompts p WHERE " + " AND ".join(clauses) + " ORDER BY p.model,p.code,p.id LIMIT ?"
    return db.execute(sql, params).fetchall()


def open_library_ro(db_path):
    db_path = Path(db_path)
    if not db_path.is_file():
        library_unavailable()
    db = sqlite3.connect(db_path.as_uri() + "?mode=ro", uri=True)
    db.row_factory = sqlite3.Row
    return db


def parse_library_args(route, query):
    args = parse_qs(query, keep_blank_values=True)
    if route == "/api/library/search":
        if not set(args) <= {"model", "q", "category", "limit"}:
            invalid("检索仅接受 model、q、category、limit 参数")
        for values in args.values():
            if len(values) != 1:
                invalid("检索参数不可重复")
        model = args.get("model", [""])[0]
        if model not in LIBRARY_MODELS:
            invalid("model 仅允许 minimax-h3、seedance-2.5 或留空")
        q = args.get("q", [""])[0]
        if q and (len(q) > QUERY_MAX or "\x00" in q or any(ord(c) < 32 or ord(c) == 127 for c in q) or not QUERY_RE.fullmatch(q)):
            invalid("关键词含非法字符、控制字符或过长")
        category = args.get("category", [""])[0]
        if category and not CATEGORY_RE.fullmatch(category):
            invalid("category 仅允许字母、数字、连字符和下划线")
        limit_raw = args.get("limit", [str(LIMIT_DEFAULT)])[0]
        if not re.fullmatch(r"[0-9]{1,3}", limit_raw):
            invalid("limit 必须为 1 到 50 的整数")
        limit = int(limit_raw)
        if not 1 <= limit <= 50:
            invalid("limit 必须为 1 到 50 的整数")
        return {"kind": "search", "model": model, "q": q, "category": category, "limit": limit}
    if set(args) != {"id"} or len(args.get("id", [])) != 1:
        invalid("show 仅接受单一记录 ID")
    value = args["id"][0]
    if len(value) > 256 or not SHOW_ID_RE.fullmatch(value):
        invalid("记录 ID 格式非法，仅接受库内稳定 ID")
    return {"kind": "show", "id": value}


def shape(value, schema):
    if isinstance(schema, dict):
        if not isinstance(value, dict) or set(value) != set(schema):
            invalid()
        for key, child in schema.items():
            shape(value[key], child)
    elif isinstance(schema, list):
        if not isinstance(value, list) or len(value) > 500:
            invalid()
        for child in value:
            shape(child, schema[0])
    elif isinstance(schema, tuple):
        if not isinstance(value, str) or value not in schema:
            invalid()
    elif schema in (TEXT, STRING):
        if not isinstance(value, str) or (schema == TEXT and not value.strip()):
            invalid()
    elif schema == "bool":
        if type(value) is not bool:
            invalid()
    elif schema in ("positive", "nonnegative"):
        if type(value) not in (int, float) or not math.isfinite(value) or value < 0 or (schema == "positive" and value == 0):
            invalid()


def reject_sensitive(value, depth=0):
    if depth > 40:
        invalid("项目嵌套过深")
    if isinstance(value, dict):
        for key, child in value.items():
            if SENSITIVE.fullmatch(key):
                invalid("项目不允许包含连接配置或凭据字段")
            reject_sensitive(child, depth + 1)
    elif isinstance(value, list):
        for child in value:
            reject_sensitive(child, depth + 1)
    elif isinstance(value, str):
        if CREDENTIAL.search(value):
            invalid("内容疑似包含凭据，请移除后保存")
        if value.lstrip().startswith(("{", "[")):
            try:
                nested = json.loads(value)
            except (ValueError, RecursionError):
                return
            reject_sensitive(nested, depth + 1)


def project_name(project):
    # 按格式分派：新工作台格式取名于 project.project.name，旧工作流格式取名于 inputs.name。
    if isinstance(project, dict) and project.get("format") == FORMAT_WORKBENCH:
        return project["project"]["name"]
    return project["inputs"]["name"]


def _workbench_limits(project):
    # 整体节点数、任意数组/对象规模上限；嵌套深度与凭据由 reject_sensitive() 负责。
    seen = [0]
    def walk(value, depth):
        if depth > WB_DEPTH_MAX:
            invalid("项目嵌套过深")
        seen[0] += 1
        if seen[0] > WB_TOTAL_NODES_MAX:
            invalid("项目对象过大")
        if isinstance(value, dict):
            if len(value) > WB_DICT_KEYS_MAX:
                invalid("项目对象字段过多")
            for child in value.values():
                walk(child, depth + 1)
        elif isinstance(value, list):
            if len(value) > WB_ARRAY_MAX:
                invalid("项目数组过长")
            for child in value:
                walk(child, depth + 1)
    walk(project, 0)


def validate_workbench_project(project):
    # 凭据/敏感字段/深度/字符串内嵌 JSON 校验由分派器统一调用 reject_sensitive() 完成。
    if set(project) != WORKBENCH_FIELDS:
        invalid("工作台项目字段集合不符合 v1 契约")
    if project["format"] != FORMAT_WORKBENCH or type(project["version"]) is not int or project["version"] != 1:
        invalid("工作台项目 format 或 version 无效")
    if project["view"] not in WORKBENCH_VIEWS or project["activeStep"] not in WORKBENCH_STEPS:
        invalid("工作台项目 view 或 activeStep 无效")
    meta = project["project"]
    if (not isinstance(meta, dict) or set(meta) != {"name", "script"}
            or not isinstance(meta["name"], str) or not meta["name"].strip()
            or not isinstance(meta["script"], str)):
        invalid("工作台项目 project.name/script 无效")
    for key in ("selectedSkills", "stepSkillAdd", "stepSkillRemove", "steps", "drafts", "options"):
        if not isinstance(project[key], dict):
            invalid("工作台项目 " + key + " 必须为对象")
    if len(project["steps"]) > WB_STEPS_MAX:
        invalid("工作台项目 steps 数量超限")
    for state in project["steps"].values():
        if not isinstance(state, dict):
            invalid("工作台项目步骤状态必须为对象")
    if project["analysis"] is not None and not isinstance(project["analysis"], dict):
        invalid("工作台项目 analysis 必须为 null 或对象")
    if not isinstance(project["targetModel"], str) or not isinstance(project["finalPrompt"], str):
        invalid("工作台项目 targetModel/finalPrompt 必须为字符串")
    lib = project["library"]
    if not isinstance(lib, dict) or not isinstance(lib.get("candidates"), list):
        invalid("工作台项目 library.candidates 必须为数组")
    for key in ("query", "mode", "note", "aiAdvice"):
        if key in lib and not isinstance(lib[key], str):
            invalid("工作台项目 library." + key + " 必须为字符串")
    candidates = lib["candidates"]
    if len(candidates) > WB_CANDIDATES_MAX:
        invalid("工作台项目候选数量超限")
    for cand in candidates:
        if not isinstance(cand, dict) or any(k not in cand for k in WORKBENCH_CAND_REQUIRED):
            invalid("工作台项目候选字段缺失")
        for key in ("id", "title", "category", "source_url"):
            if not isinstance(cand[key], str):
                invalid("工作台项目候选 " + key + " 必须为字符串")
        if type(cand["adopted"]) is not bool:
            invalid("工作台项目候选 adopted 必须为布尔值")
    chat = project["chat"]
    if not isinstance(chat, list) or len(chat) > WB_CHAT_MAX:
        invalid("工作台项目 chat 必须为数组且不超过 60 条")
    for msg in chat:
        if (not isinstance(msg, dict) or "role" not in msg or "content" not in msg
                or not isinstance(msg["role"], str) or not isinstance(msg["content"], str)):
            invalid("工作台项目 chat 消息 role/content 必须为字符串")
    _workbench_limits(project)
    return project


def validate_project(project):
    reject_sensitive(project)
    # 按 project["format"] 分派：新工作台格式走独立校验，旧工作流格式完全沿用下方原逻辑。
    if isinstance(project, dict) and project.get("format") == FORMAT_WORKBENCH:
        return validate_workbench_project(project)
    if isinstance(project, dict) and project.get("format") not in (None, FORMAT):
        invalid("未知项目格式，仅支持工作流 v1 与工作台 v1")
    if not isinstance(project, dict) or set(project) != {"format", "version", "current", "inputs", "stages", "updatedAt"}:
        invalid()
    if project["format"] != FORMAT or type(project["version"]) is not int or project["version"] != 1 or not isinstance(project["current"], str) or project["current"] not in STEPS:
        invalid("项目 format、version 或当前阶段无效")
    shape(project["updatedAt"], STRING)
    input_schema = {"name": TEXT, "brief": STRING, "materials": STRING, "style": STRING,
                    "imageTarget": ("qwen-image2.1", "seedream"), "videoTarget": ("Seedance2.5", "minimaxH3FAST")}
    if "mediaStyle" in project["inputs"]:
        input_schema["mediaStyle"] = ("真人影视质感", "3D 写实", "3D CG 动画", "2D 动画", "2D 插画 / 绘本", "定格动画 / 实拍模型")
    shape(project["inputs"], input_schema)
    if not isinstance(project["stages"], dict) or set(project["stages"]) != set(STEPS):
        invalid()
    for step in STEPS:
        stage = project["stages"][step]
        fields = {"data", "draft", "dirty", "confirmed", "stale", "basis", "source", "elapsed"}
        if not isinstance(stage, dict) or set(stage) != fields:
            invalid()
        shape({k: v for k, v in stage.items() if k != "data"}, {"draft": STRING, "dirty": "bool", "confirmed": "bool", "stale": "bool", "basis": STRING, "source": STRING, "elapsed": "nonnegative"})
        if stage["data"] is not None:
            data = stage["data"]
            shape(data, SCHEMAS[step])
            required_lists = {"story": ("facts", "characters", "events"), "visual": ("characters", "scenes"), "shots": ("shots",), "connections": (), "delivery": ("prompts",)}
            if any(not data[key] for key in required_lists[step]):
                invalid("阶段必填列表不能为空")
            for key in ("characters", "scenes", "shots", "prompts"):
                if key in data:
                    ids = [item["id"] for item in data[key]]
                    if len(ids) != len(set(ids)):
                        invalid("阶段编号不能重复")
            if step == "visual" and any(not item["anchors"] for item in data["characters"]):
                invalid("角色锚点不能为空")
            if step == "shots" and any(not item["characters"] for item in data["shots"]):
                invalid("镜头角色不能为空")
            if step == "delivery" and not stage["stale"]:
                for item in data["prompts"]:
                    expected = project["inputs"]["imageTarget" if item["type"] == "image" else "videoTarget"]
                    if item["target"] != expected:
                        invalid("交付模型与项目目标不一致")
    return project


def no_links(path):
    # Windows junction 与其他 reparse point 也拒绝；根目录的每个祖先均检查。
    for part in (path, *path.parents):
        try:
            info = part.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode) or getattr(info, "st_file_attributes", 0) & 0x400:
            raise StorageError(403, "UnsafePathError", "存档或静态文件路径含链接，已拒绝访问")


def strict_json(raw):
    def pairs(values):
        result = {}
        for key, value in values:
            if key in result:
                invalid("JSON 不允许重复字段")
            result[key] = value
        return result
    try:
        return json.loads(raw, object_pairs_hook=pairs, parse_constant=lambda _: invalid("JSON 不允许非有限数字"))
    except (ValueError, UnicodeError, RecursionError):
        invalid("JSON 语法或编码无效")


class Archive:
    def __init__(self, root=ARCHIVE_ROOT):
        self.root = Path(root).absolute()
        self.lock = threading.RLock()
        no_links(self.root)
        self.root.mkdir(exist_ok=True)
        no_links(self.root)

    def directory(self, project_id):
        if not isinstance(project_id, str) or not ID_RE.fullmatch(project_id):
            invalid("项目 ID 必须为 32 位小写十六进制字符")
        no_links(self.root)
        for path in self.root.iterdir():
            match = DIR_RE.fullmatch(path.name)
            if match and match[1] == project_id:
                no_links(path)
                if path.is_dir():
                    return path
        raise StorageError(404, "NotFoundError", "未找到该项目存档")

    def read(self, project_id):
        with self.lock:
            target = self.directory(project_id) / "project-latest.json"
            no_links(target)
            with target.open("rb") as stream:
                raw = stream.read(MAX_BYTES + 16385)
            if len(raw) > MAX_BYTES + 16384:
                invalid("存档大小超过限制")
            envelope = strict_json(raw)
            if not isinstance(envelope, dict) or set(envelope) != {"metadata", "project"}:
                invalid("存档信封无效")
            meta = envelope["metadata"]
            if not isinstance(meta, dict) or set(meta) != {"projectId", "createdAt", "updatedAt", "revision", "path"} or meta["projectId"] != project_id:
                invalid("存档元数据无效")
            if type(meta["revision"]) is not int or meta["revision"] < 1:
                invalid("存档版本无效")
            for key in ("createdAt", "updatedAt", "path"):
                shape(meta[key], TEXT)
            validate_project(envelope["project"])
            return envelope

    def recent(self):
        with self.lock:
            no_links(self.root)
            result = []
            for path in self.root.iterdir():
                match = DIR_RE.fullmatch(path.name)
                if not match:
                    continue
                try:
                    envelope = self.read(match[1])
                    result.append({**envelope["metadata"], "name": project_name(envelope["project"])})
                except (StorageError, OSError):
                    continue
            return sorted(result, key=lambda x: x["updatedAt"], reverse=True)[:100]

    def save(self, payload):
        if not isinstance(payload, dict) or set(payload) != {"projectId", "expectedRevision", "project"}:
            invalid("保存请求仅允许 projectId、expectedRevision 和 project")
        project = validate_project(payload["project"])
        revision = payload["expectedRevision"]
        if type(revision) is not int or revision < 0:
            invalid("存档版本无效")
        with self.lock:
            project_id = payload["projectId"]
            if project_id is None:
                if revision != 0:
                    invalid("新项目版本必须为零")
                project_id = secrets.token_hex(16)
                slug = re.sub(r"[^\w-]+", "-", project_name(project), flags=re.UNICODE).strip("_-")[:48] or "project"
                directory = self.root / (slug + "__" + project_id)
                no_links(directory)
                directory.mkdir()
                created = None
            else:
                directory = self.directory(project_id)
                previous = self.read(project_id)["metadata"]
                if previous["revision"] != revision:
                    raise StorageError(409, "ConflictError", "磁盘已有较新版本，未覆盖；请先导出当前内容，再手动恢复存档")
                created = previous["createdAt"]
            now = datetime.now(BJT)
            # 同一时钟微秒内也不覆盖已有快照。
            while True:
                filename = now.strftime("%Y-%m-%d_%H-%M-%S-%f_project.json")
                target = directory / filename
                no_links(target)
                if not target.exists():
                    break
                now += timedelta(microseconds=1)
            timestamp = now.isoformat(timespec="microseconds")
            metadata = {"projectId": project_id, "createdAt": created or timestamp, "updatedAt": timestamp,
                        "revision": revision + 1, "path": target.relative_to(self.root).as_posix()}
            raw = json.dumps({"metadata": metadata, "project": project}, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
            no_links(target)
            with target.open("xb") as stream:
                stream.write(raw)
                stream.flush()
                os.fsync(stream.fileno())
            latest = directory / "project-latest.json"
            no_links(latest)
            fd, temp = tempfile.mkstemp(prefix=".latest-", suffix=".tmp", dir=directory)
            try:
                with os.fdopen(fd, "wb") as stream:
                    stream.write(raw)
                    stream.flush()
                    os.fsync(stream.fileno())
                no_links(directory)
                no_links(latest)
                os.replace(temp, latest)
            finally:
                if os.path.exists(temp):
                    os.unlink(temp)
            return metadata


# =====================================================================
# AI 后台任务执行层（后端队列）
# 浏览器把 AI 请求改为提交到本机服务，任务在线程池里跑完，页面关闭后
# 结果仍可通过 /api/task/* 查回。HTTP 响应只负责回执，不等任务完成。
#
# 安全基线：apiKey 仅存在于本进程内存的任务对象里，绝不进入任何响应、
# 错误、日志、存档或结果文件；结果只写入工作区内的「任务结果」目录，
# 且请求摘要不写 input / instructions 全文，避免把里面的敏感词落盘。
# 进程退出后密钥随内存一起消失。
# =====================================================================
RESULT_ROOT = HERE.parent / "任务结果"
WRITE_ROUTES = ("/api/storage/save", "/api/task/submit", "/api/task/cancel")
TASK_ID_RE = re.compile(r"task_[0-9a-f]{16}")
# 严格字段集合。jsonMode 是已上线前端 task_runtime.js 实际会带的可选字段
# （表示是否强制 JSON 输出）；为不破坏页面把它纳入集合，其余未知字段一律拒绝。
TASK_FIELDS = frozenset({
    "endpoint", "model", "instructions", "input", "apiKey",
    "title", "stepId", "stream", "maxOutputTokens", "jsonMode",
})
TASK_REQUIRED = frozenset({"endpoint", "model", "instructions", "input", "apiKey"})
TASK_STEPS = frozenset(WORKBENCH_STEPS)  # w01..w11
TASK_TITLE_MAX = 120
TASK_ENDPOINT_MAX = 500
TASK_MODEL_MAX = 200
TASK_TEXT_MAX = 200000
TASK_INPUT_MAX = 500
TASK_ATTEMPTS = 3          # 最多 3 次请求（首次 + 最多 2 次重试）
TASK_MAX = 200             # 内存任务对象上限，超出淘汰最旧的已完成任务
TASK_LIST_MAX = 30
TASK_EVIDENCE = "本地执行，结果未经独立复现"


def _now():
    return datetime.now(BJT).isoformat(timespec="microseconds")


def validate_endpoint(value, self_port):
    """endpoint 校验；采用「宽松域名白名单」策略，风险见下。

    宽松策略及风险：按要求不硬性白名单域名（用户会自行更换网关，也会用
    本地 Ollama 等 127.0.0.1 自定义地址），因此任意 http/https 主机都会被
    放行。风险是：恶意或被劫持的 endpoint 可把本服务当作对内网的 SSRF
    跳板。我们唯一能确定拦下的是「指向本机服务自身端口」这一条（否则会
    自调用 /api/task/submit 形成递归放大），其余依赖单机回环监听、启动
    token 与同源调用者自律，不做域名 / IP 白名单，也不做 DNS 解析。
    """
    if not isinstance(value, str) or not value or len(value) > TASK_ENDPOINT_MAX:
        invalid("endpoint 必须为不超过 500 字符的非空字符串")
    if any(ord(c) < 32 or ord(c) == 127 for c in value):
        invalid("endpoint 含控制字符")
    parts = urlsplit(value)
    if parts.scheme not in ("http", "https"):
        invalid("endpoint 仅允许 http/https")
    if parts.username is not None or parts.password is not None:
        invalid("endpoint 不得包含用户名或密码")
    if not parts.hostname:
        invalid("endpoint 缺少主机名")
    try:
        port = parts.port
    except ValueError:
        invalid("endpoint 端口非法")
    host = parts.hostname.lower()
    # 禁止指向本机服务自身端口（127.0.0.1 / localhost / ::1），防自调用死循环。
    # 其它本机端口（如 Ollama 11434）不属于本服务端口，按宽松策略放行。
    if host in ("127.0.0.1", "localhost", "::1") and port == self_port:
        invalid("endpoint 不得指向本机服务自身端口")
    return value


class TaskManager:
    def __init__(self, self_port, result_root=RESULT_ROOT, backoff=2.5, timeout=180):
        self.self_port = self_port
        self.result_root = Path(result_root).absolute()
        self.backoff = backoff          # 退避基准秒数：2.5s * n
        self.timeout = timeout         # 单次请求 socket 超时
        self.lock = threading.RLock()
        self.tasks = {}                # taskId -> 任务对象（含 apiKey，仅内存）
        self.order = []                # 创建顺序，用于列表与淘汰
        # 后台线程池：请求在线程里执行，与 HTTP 连接生命周期完全解耦。
        self.executor = concurrent.futures.ThreadPoolExecutor(max_workers=2)

    def close(self):
        # wait=False：不阻塞关闭；各任务在到达终态后自行结束，密钥随进程退出消失。
        self.executor.shutdown(wait=False)

    # ------------------------- 校验 -------------------------
    def _text(self, value, name, max_len, allow_empty=True, no_control=False):
        if not isinstance(value, str):
            invalid("%s 必须为字符串" % name)
        if not allow_empty and not value.strip():
            invalid("%s 不能为空" % name)
        if len(value) > max_len:
            invalid("%s 过长" % name)
        if no_control and any(ord(c) < 32 for c in value):
            invalid("%s 含控制字符" % name)
        return value

    def _id(self, value):
        if not isinstance(value, str) or not TASK_ID_RE.fullmatch(value):
            invalid("任务 ID 格式非法")
        return value

    def _validate_submit(self, payload):
        if not isinstance(payload, dict):
            invalid("任务请求必须为 JSON 对象")
        if not set(payload) <= TASK_FIELDS:
            invalid("任务请求含未知字段")
        if not TASK_REQUIRED <= set(payload):
            invalid("任务请求缺少必填字段")
        endpoint = validate_endpoint(payload["endpoint"], self.self_port)
        model = self._text(payload["model"], "model", TASK_MODEL_MAX, False, True)
        instructions = self._text(payload["instructions"], "instructions", TASK_TEXT_MAX)
        api_key = self._text(payload["apiKey"], "apiKey", 2000, False, True)
        raw_input = payload["input"]
        if not isinstance(raw_input, list) or not raw_input or len(raw_input) > TASK_INPUT_MAX:
            invalid("input 必须为非空数组且不超过 500 条")
        norm_input = []
        for m in raw_input:
            if not isinstance(m, dict) or set(m) != {"role", "content"}:
                invalid("input 每条必须仅含 role 与 content")
            if not isinstance(m["role"], str) or m["role"] not in ("user", "assistant", "system", "developer"):
                invalid("input.role 非法")
            norm_input.append({"role": m["role"],
                               "content": self._text(m["content"], "input.content", TASK_TEXT_MAX)})
        title = self._text(payload.get("title", ""), "title", TASK_TITLE_MAX, True, True)
        step = payload.get("stepId", "")
        if not isinstance(step, str) or (step != "" and step not in TASK_STEPS):
            invalid("stepId 必须为 w01..w11 或留空")
        stream = payload.get("stream", True)
        if type(stream) is not bool:
            invalid("stream 必须为布尔值")
        json_mode = payload.get("jsonMode", True)
        if type(json_mode) is not bool:
            invalid("jsonMode 必须为布尔值")
        max_out = payload.get("maxOutputTokens", None)
        if max_out is not None and (type(max_out) is not int or max_out <= 0 or max_out > 1000000):
            invalid("maxOutputTokens 必须为正整数")
        return {"endpoint": endpoint, "model": model, "instructions": instructions,
                "apiKey": api_key, "input": norm_input, "title": title, "stepId": step,
                "stream": stream, "jsonMode": json_mode, "maxOutputTokens": max_out}

    # ------------------------- 对外端点 -------------------------
    def submit(self, payload):
        f = self._validate_submit(payload)
        now = _now()
        tid = "task_" + secrets.token_hex(8)
        # apiKey 仅放这里：服务端进程内存，绝不写盘 / 进日志 / 出现在响应。
        task = {
            "taskId": tid, "status": "queued", "phase": "已排队", "attempt": 0,
            "elapsedMs": 0, "bytes": 0, "textLen": 0, "result": "", "error": "",
            "title": f["title"], "stepId": f["stepId"],
            "createdAt": now, "updatedAt": now, "finishedAt": now,
            "endpoint": f["endpoint"], "model": f["model"],
            "instructions": f["instructions"], "input": f["input"],
            "apiKey": f["apiKey"], "stream": f["stream"],
            "jsonMode": f["jsonMode"], "maxOutputTokens": f["maxOutputTokens"],
            "cancel": threading.Event(), "_resp": None, "_start": time.monotonic(),
        }
        with self.lock:
            self._enforce_limit_locked()
            self.tasks[tid] = task
            self.order.append(tid)
        # 立即交给后台线程；本句之后的 HTTP 回执不等待任务完成。
        self.executor.submit(self._run, task)
        return {"taskId": tid, "status": "queued", "createdAt": now}

    def status(self, query):
        args = parse_qs(query, keep_blank_values=True)
        if set(args) != {"id"} or len(args["id"]) != 1:
            invalid("status 仅接受单一任务 ID")
        tid = self._id(args["id"][0])
        with self.lock:
            task = self.tasks.get(tid)
            if task is None:
                raise StorageError(404, "NotFoundError", "未找到该任务")
            return self._status_dict_locked(task)

    def recent(self):
        with self.lock:
            items = []
            for tid in reversed(self.order[-TASK_LIST_MAX:]):
                t = self.tasks.get(tid)
                if t is None:
                    continue
                # 摘要：不含完整 result、不含 apiKey、不含 input / instructions。
                items.append({
                    "taskId": t["taskId"], "status": t["status"], "phase": t["phase"],
                    "attempt": t["attempt"], "title": t["title"], "stepId": t["stepId"],
                    "createdAt": t["createdAt"], "updatedAt": t["updatedAt"],
                    "textLen": t["textLen"],
                })
            return items

    def cancel(self, payload):
        if not isinstance(payload, dict) or set(payload) != {"id"}:
            invalid("取消请求仅允许 id 字段")
        tid = self._id(payload["id"])
        with self.lock:
            task = self.tasks.get(tid)
            if task is None:
                raise StorageError(404, "NotFoundError", "未找到该任务")
            if task["status"] in ("queued", "running"):
                task["cancel"].set()
                task["status"] = "cancelled"
                task["phase"] = "已取消"
                task["elapsedMs"] = self._elapsed_locked(task)
                task["updatedAt"] = _now()
            resp = task["_resp"]
            result = self._status_dict_locked(task)
        # 尽力中断：关闭正在进行的响应 socket。只能停掉本机读取，
        # 不保证网关侧已经停止生成（上游可能仍在计费 / 跑完）。
        if resp is not None:
            try:
                resp.close()
            except OSError:
                pass
        return result

    # ------------------------- 状态视图 -------------------------
    def _status_dict_locked(self, task):
        elapsed = (self._elapsed_locked(task)
                   if task["status"] not in ("done", "error", "cancelled")
                   else task["elapsedMs"])
        return {
            "taskId": task["taskId"], "status": task["status"], "phase": task["phase"],
            "attempt": task["attempt"], "elapsedMs": elapsed, "bytes": task["bytes"],
            "textLen": task["textLen"], "result": task["result"], "error": task["error"],
            "title": task["title"], "stepId": task["stepId"],
            "createdAt": task["createdAt"], "updatedAt": task["updatedAt"],
        }

    def _elapsed_locked(self, task):
        return int((time.monotonic() - task["_start"]) * 1000)

    def _tick_locked(self, task):
        task["elapsedMs"] = self._elapsed_locked(task)
        task["updatedAt"] = _now()

    def _enforce_limit_locked(self):
        # 超过上限时淘汰最旧的「已完成」任务；全部在跑时暂不淘汰，避免丢状态。
        while len(self.order) >= TASK_MAX:
            victim = next((tid for tid in self.order
                           if self.tasks.get(tid)
                           and self.tasks[tid]["status"] in ("done", "error", "cancelled")), None)
            if victim is None:
                break
            self.order.remove(victim)
            self.tasks.pop(victim, None)

    # ------------------------- 后台执行 -------------------------
    def _build_body(self, task):
        # 复制一份，避免改到任务对象里存的 input。
        inp = [{"role": m["role"], "content": m["content"]} for m in task["input"]]
        if task["jsonMode"]:
            # json 词兜底：input 全文不含 json 时，给最后一条 user 追加一句，
            # 否则强制 json_object 会被网关判 400。
            joined = " ".join(m["content"] for m in inp)
            if "json" not in joined.lower():
                for m in reversed(inp):
                    if m["role"] == "user":
                        m["content"] += "\nRespond with a valid JSON object."
                        break
        body = {"model": task["model"], "input": inp, "stream": bool(task["stream"])}
        if task["instructions"]:
            body["instructions"] = task["instructions"]
        if task["jsonMode"]:
            body["text"] = {"format": {"type": "json_object"}}
        if task["maxOutputTokens"] is not None:
            body["max_output_tokens"] = task["maxOutputTokens"]
        return body

    def _run(self, task):
        try:
            self._execute(task)
        except Exception:
            # 任何未预期异常都必须让任务进入终态，避免永远 running；
            # 这里只写错误分类，不含堆栈、绝对路径或密钥。
            with self.lock:
                self._finalize_locked(task, False, "内部执行异常")

    def _execute(self, task):
        if task["cancel"].is_set():
            return
        body = self._build_body(task)
        for attempt in range(1, TASK_ATTEMPTS + 1):
            with self.lock:
                if task["cancel"].is_set():
                    return
                task["attempt"] = attempt
                task["status"] = "running"
                task["phase"] = "正在连接网关"
                self._tick_locked(task)
            outcome, value = self._attempt(task, body)
            if outcome == "cancelled":
                return
            if outcome == "ok":
                with self.lock:
                    if not task["cancel"].is_set():
                        self._finalize_locked(task, True, value)
                return
            if outcome == "4xx":
                with self.lock:
                    if not task["cancel"].is_set():
                        self._finalize_locked(task, False, value)
                return
            # 可重试错误：网络 / 超时 / 5xx / 空响应 / do_request_failed / 无文本
            if attempt == TASK_ATTEMPTS:
                with self.lock:
                    if not task["cancel"].is_set():
                        self._finalize_locked(task, False, value)
                return
            with self.lock:
                if task["cancel"].is_set():
                    return
                task["error"] = value
                task["phase"] = "上游波动，第 %d 次重试" % attempt
                self._tick_locked(task)
            # 退避 2.5s * n，切片休眠以便取消能及时生效。
            if self._sleep_cancel(task, self.backoff * attempt):
                return

    def _sleep_cancel(self, task, seconds):
        deadline = time.monotonic() + seconds
        while True:
            if task["cancel"].is_set():
                return True
            remain = deadline - time.monotonic()
            if remain <= 0:
                return task["cancel"].is_set()
            time.sleep(min(0.05, remain))

    def _attempt(self, task, body):
        resp = None
        try:
            data = json.dumps(body, ensure_ascii=True, allow_nan=False).encode("utf-8")
            req = urllib.request.Request(
                task["endpoint"], data=data,
                headers={"Content-Type": "application/json",
                         "Authorization": "Bearer " + task["apiKey"]},
                method="POST")
            try:
                resp = urllib.request.urlopen(req, timeout=self.timeout)
            except urllib.error.HTTPError as error:
                resp = error  # 4xx/5xx 也要读响应体判错（网关常把错误体塞进 SSE 通道）
            status = getattr(resp, "status", None)
            if status is None:
                status = getattr(resp, "code", None)
            status = int(status or 200)
            with self.lock:
                if task["cancel"].is_set():
                    return ("cancelled", None)
                task["_resp"] = resp
            return self._read_response(task, resp, status)
        except OSError:
            # 网络异常 / 连接超时 / 被 cancel 关闭的 socket
            if task["cancel"].is_set():
                return ("cancelled", None)
            return ("retry", "网络异常或连接超时")
        except ValueError:
            if task["cancel"].is_set():
                return ("cancelled", None)
            return ("retry", "响应解析异常")
        finally:
            with self.lock:
                task["_resp"] = None
            if resp is not None:
                try:
                    resp.close()
                except OSError:
                    pass

    def _read_response(self, task, resp, status):
        delta_parts, completed, sse_error, raw_parts = [], None, None, []
        with self.lock:
            if task["cancel"].is_set():
                return ("cancelled", None)
            task["phase"] = "等待首个响应"
            self._tick_locked(task)
        while True:
            if task["cancel"].is_set():
                return ("cancelled", None)
            line = resp.readline()
            if not line:
                break
            with self.lock:
                if task["cancel"].is_set():
                    return ("cancelled", None)
                task["bytes"] += len(line)
                self._tick_locked(task)
            try:
                decoded = line.decode("utf-8")
            except UnicodeDecodeError:
                decoded = line.decode("utf-8", "replace")
            raw_parts.append(decoded)
            stripped = decoded.strip()
            if not stripped or stripped.startswith(":") or stripped.lower().startswith("event:"):
                continue
            if not stripped.lower().startswith("data:"):
                continue
            s = stripped[5:].strip()
            if not s or s == "[DONE]":
                continue
            try:
                ev = json.loads(s)
            except (ValueError, RecursionError):
                continue
            if not isinstance(ev, dict):
                continue
            # 事件里的 error 字段要判错（含网关塞进 SSE 的 do_request_failed）。
            errval = ev.get("error")
            if errval or ev.get("type") == "error":
                if isinstance(errval, dict):
                    msg = errval.get("message") or "流式错误"
                else:
                    msg = errval or ev.get("message") or "流式错误"
                sse_error = str(msg)[:160]
                continue
            etype = ev.get("type", "")
            if etype == "response.output_text.delta" and isinstance(ev.get("delta"), str):
                self._append_delta(task, delta_parts, ev["delta"])
            elif etype == "response.completed" and isinstance(ev.get("response"), dict):
                completed = ev["response"]
            elif isinstance(ev.get("choices"), list) and ev["choices"]:
                c0 = ev["choices"][0]
                d = c0.get("delta") if isinstance(c0, dict) else None
                if isinstance(d, dict) and isinstance(d.get("content"), str):
                    self._append_delta(task, delta_parts, d["content"])
            elif isinstance(ev.get("output_text"), str):
                self._append_delta(task, delta_parts, ev["output_text"])
        if task["cancel"].is_set():
            return ("cancelled", None)
        raw_text = "".join(raw_parts)
        # ① 先判错：网关会把 500 / do_request_failed 的 JSON 错误体塞进
        #    text/event-stream，必须先按整体 JSON 判错，不能看 content-type 就当流解析。
        parsed = None
        try:
            parsed = json.loads(raw_text)
        except (ValueError, RecursionError):
            parsed = None
        if isinstance(parsed, dict) and (parsed.get("error") or status >= 400):
            if 400 <= status < 500:
                return ("4xx", "上游 HTTP %d（客户端错误，不重试）" % status)
            if status >= 500:
                return ("retry", "上游 HTTP %d（服务端错误）" % status)
            return ("retry", "上游返回错误体（do_request_failed / 流式错误）")
        if "do_request_failed" in raw_text.lower():
            return ("retry", "上游返回错误体（do_request_failed / 流式错误）")
        if isinstance(parsed, dict):
            # 非流式（stream=false）时的普通 JSON 成功响应。
            with self.lock:
                task["phase"] = "整理结果"
                self._tick_locked(task)
            try:
                return ("ok", self._stage_extract(parsed))
            except ValueError:
                return ("retry", "响应里没有可读取文本")
        # ② SSE 分支
        if status >= 400:
            return self._status_error(status)
        if sse_error:
            return ("retry", "上游返回错误体（do_request_failed / 流式错误）")
        with self.lock:
            task["phase"] = "整理结果"
            self._tick_locked(task)
        # 优先用 response.completed 的完整结果，遍历 output[].content[] 取文本。
        if completed is not None:
            try:
                text = self._stage_extract(completed)
                if text:
                    return ("ok", text)
            except ValueError:
                pass
        if delta_parts:
            return ("ok", "".join(delta_parts))
        return ("retry", "响应为空或无可读取文本")

    def _status_error(self, status):
        if 400 <= status < 500:
            return ("4xx", "上游 HTTP %d（客户端错误，不重试）" % status)
        return ("retry", "上游 HTTP %d（服务端错误）" % status)

    def _append_delta(self, task, parts, chunk):
        with self.lock:
            if task["cancel"].is_set():
                return
            parts.append(chunk)
            task["textLen"] += len(chunk)
            task["phase"] = "接收模型输出（已收到 %d 字）" % task["textLen"]
            self._tick_locked(task)

    def _stage_extract(self, d):
        # 等价前端 stageExtract：output 里可能夹 reasoning / 工具项，文本不在 output[0]。
        if not isinstance(d, dict):
            raise ValueError("no text")
        if isinstance(d.get("output_text"), str) and d["output_text"]:
            return d["output_text"]
        out = []
        output = d.get("output")
        if isinstance(output, list):
            for it in output:
                if not isinstance(it, dict):
                    continue
                if it.get("type") in ("output_text", "text") and isinstance(it.get("text"), str):
                    out.append(it["text"])
                content = it.get("content")
                if isinstance(content, list):
                    for c in content:
                        if not isinstance(c, dict):
                            continue
                        if c.get("type") in ("output_text", "text") and isinstance(c.get("text"), str):
                            out.append(c["text"])
                        elif c.get("type") == "refusal" and isinstance(c.get("refusal"), str):
                            out.append("[拒绝] " + c["refusal"])
        if out:
            return "\n".join(out)
        choices = d.get("choices")
        if isinstance(choices, list) and choices and isinstance(choices[0], dict):
            msg = choices[0].get("message")
            if isinstance(msg, dict) and isinstance(msg.get("content"), str):
                return msg["content"]
        content = d.get("content")
        if isinstance(content, list):
            texts = [c["text"] for c in content
                     if isinstance(c, dict) and isinstance(c.get("text"), str)]
            if texts:
                return "\n".join(texts)
        raise ValueError("no readable text")

    # ------------------------- 结果落盘 -------------------------
    def _finalize_locked(self, task, ok, value):
        if task["status"] in ("done", "error", "cancelled"):
            return
        task["elapsedMs"] = self._elapsed_locked(task)
        task["finishedAt"] = _now()
        task["updatedAt"] = task["finishedAt"]
        if ok:
            task["result"] = value
            task["error"] = ""
            task["textLen"] = len(value)
        else:
            task["result"] = ""
            task["error"] = value
        record = self._record_locked(task, ok)
        try:
            self._write_result_file(task, record)
        except Exception:
            # 落盘失败不影响内存结果查回；不把任何异常文本带进状态。
            pass
        task["status"] = "done" if ok else "error"
        task["phase"] = "已完成" if ok else "失败"

    def _record_locked(self, task, ok):
        # 白名单字段：绝不含 apiKey / Authorization / input / instructions。
        meta = {
            "taskId": task["taskId"], "title": task["title"], "stepId": task["stepId"],
            "createdAt": task["createdAt"], "finishedAt": task["finishedAt"],
            "elapsedMs": task["elapsedMs"], "model": task["model"],
            "endpoint": self._safe_endpoint(task["endpoint"]), "attempt": task["attempt"],
        }
        record = {"metadata": meta, "evidence": TASK_EVIDENCE}
        if ok:
            record["result"] = task["result"]
        else:
            # 失败只写错误分类，不含堆栈 / 绝对路径 / 密钥。
            record["error"] = {"category": task["error"]}
        return record

    def _safe_endpoint(self, value):
        # 只保留 scheme://host[:port]/path，丢弃 query/fragment，防止 URL 里夹带的密钥落盘。
        p = urlsplit(value)
        return urlunsplit((p.scheme, p.netloc, p.path, "", ""))

    def _write_result_file(self, task, record):
        root = self.result_root
        no_links(root)
        root.mkdir(parents=True, exist_ok=True)
        no_links(root)
        now = datetime.now(BJT)
        short = task["taskId"][:8]
        raw = json.dumps(record, ensure_ascii=False, allow_nan=False).encode("utf-8", errors="replace")
        # 双保险：即便某字段意外带上了密钥字面值，也不写盘。
        key = task["apiKey"]
        if key:
            raw = raw.replace(key.encode("utf-8", errors="replace"), b"[REDACTED]")
        while True:
            filename = now.strftime("%Y-%m-%d_%H-%M-%S-%f_") + short + ".json"
            target = root / filename
            no_links(target)
            if not target.exists():
                break
            now += timedelta(microseconds=1)
        with target.open("xb") as stream:
            stream.write(raw)
            stream.flush()
            os.fsync(stream.fileno())
        return str(target)


class WorkspaceServer(ThreadingHTTPServer):
    daemon_threads = True
    def __init__(self, port=8766, archive_root=ARCHIVE_ROOT, library_db=None,
                 task_result_root=RESULT_ROOT, task_backoff=2.5, task_timeout=180):
        self.archive = Archive(archive_root)
        self.token = secrets.token_urlsafe(32)
        # 仅测试可覆盖库路径；生产固定为本地快照，绝不取自请求。
        self.library_db = Path(library_db) if library_db is not None else LIBRARY_DB
        super().__init__(("127.0.0.1", port), Handler)
        self.origin = "http://127.0.0.1:" + str(self.server_port)
        # 任务执行器需要自身端口来拦截「指向本服务自身」的 endpoint；绑定后才有端口。
        self.tasks = TaskManager(self.server_port, task_result_root, task_backoff, task_timeout)

    def server_close(self):
        super().server_close()
        if getattr(self, "tasks", None) is not None:
            self.tasks.close()


class Handler(BaseHTTPRequestHandler):
    server_version = "WorkspaceStorage/1"
    def log_message(self, *_):
        pass  # 不记录请求路径、内容或 token。

    def respond(self, status, data, content_type="application/json; charset=utf-8"):
        raw = data if isinstance(data, bytes) else json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()
        self.wfile.write(raw)

    def require_workspace_token(self):
        tokens = self.headers.get_all("X-Workspace-Token") or []
        if len(tokens) != 1:
            raise StorageError(403, "TokenError", "存档授权失效，请重新连接本机服务")
        try:
            ok = hmac.compare_digest(tokens[0], self.server.token)
        except (TypeError, ValueError):
            ok = False
        if not ok:
            raise StorageError(403, "TokenError", "存档授权失效，请重新连接本机服务")

    def handle_library(self, route, query):
        args = parse_library_args(route, query)
        try:
            with closing(open_library_ro(self.server.library_db)) as db:
                if args["kind"] == "search":
                    use_fts = bool(args["q"]) and len(args["q"]) >= 3 and library_fts_available(db)
                    try:
                        rows = library_search_rows(db, args["model"], args["q"], args["category"], args["limit"], use_fts)
                    except sqlite3.OperationalError:
                        if not use_fts:
                            raise
                        # FTS 加速查询异常时回退到纯 LIKE，保证中文子串结果不漏。
                        rows = library_search_rows(db, args["model"], args["q"], args["category"], args["limit"], False)
                    items = [decode_summary(row) for row in rows]
                    return {"count": len(items), "items": items, "evidence": LIBRARY_EVIDENCE}
                # 先查再取：确认 id 为库内已有稳定 id，再取完整记录。
                exists = db.execute("SELECT 1 FROM prompts WHERE id=? AND active=1", (args["id"],)).fetchone()
                if exists is None:
                    raise StorageError(404, "NotFoundError", "未找到该记录")
                row = db.execute("SELECT * FROM prompts WHERE id=? AND active=1", (args["id"],)).fetchone()
                return decode_full(row)
        except StorageError:
            raise
        except (OSError, ValueError, KeyError, TypeError, sqlite3.Error):
            library_unavailable()

    def check_origin(self, write=False):
        if self.headers.get_all("Host") != [self.server.origin.removeprefix("http://")]:
            raise StorageError(403, "OriginError", "Host 非本机服务地址")
        origins = self.headers.get_all("Origin")
        if (write and origins != [self.server.origin]) or (origins is not None and origins != [self.server.origin]):
            raise StorageError(403, "OriginError", "拒绝跨源请求")
        if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none"):
            raise StorageError(403, "OriginError", "拒绝跨源请求")
        if write:
            self.require_workspace_token()

    def handle_request(self, write=False):
        body_read = False
        self.connection.settimeout(10)
        try:
            self.check_origin(write)
            url = urlsplit(self.path)
            route = unquote(url.path, errors="strict")
            if write:
                # do_POST 仍只放行这三条写路由，且 check_origin(write=True) 已强制 token。
                if route not in WRITE_ROUTES or url.query:
                    raise StorageError(404, "NotFoundError", "接口不存在")
                if self.headers.get_all("Content-Type") is None or len(self.headers.get_all("Content-Type")) != 1 or self.headers.get_content_type() != "application/json":
                    raise StorageError(415, "ContentTypeError", "仅接受 application/json")
                lengths = self.headers.get_all("Content-Length")
                if self.headers.get("Transfer-Encoding") or lengths is None or len(lengths) != 1 or not re.fullmatch(r"[0-9]+", lengths[0]):
                    raise StorageError(400, "LengthError", "需要单一有效 Content-Length")
                length = int(lengths[0])
                if length > MAX_BYTES:
                    raise StorageError(413, "SizeError", "请求超过 6 MB")
                self.connection.settimeout(10)
                raw = self.rfile.read(length)
                body_read = True
                if len(raw) != length:
                    invalid("请求正文不完整")
                payload = strict_json(raw)
                if route == "/api/storage/save":
                    return self.respond(200, {"metadata": self.server.archive.save(payload)})
                if route == "/api/task/submit":
                    return self.respond(200, self.server.tasks.submit(payload))
                if route == "/api/task/cancel":
                    return self.respond(200, self.server.tasks.cancel(payload))
                raise StorageError(404, "NotFoundError", "接口不存在")  # 不可达
            if route == "/api/storage/config" and not url.query:
                return self.respond(200, {"token": self.server.token, "maxBytes": MAX_BYTES})
            if route == "/api/storage/list" and not url.query:
                return self.respond(200, {"projects": self.server.archive.recent()})
            if route == "/api/storage/load":
                args = parse_qs(url.query, keep_blank_values=True)
                if set(args) != {"id"} or len(args["id"]) != 1:
                    invalid("load 仅接受单一项目 ID")
                return self.respond(200, self.server.archive.read(args["id"][0]))
            # 只读提示词库检索：沿用启动 token + 严格同源校验，绝不开放任意 CORS。
            if route in LIBRARY_ROUTES:
                self.require_workspace_token()
                return self.respond(200, self.handle_library(route, url.query))
            # AI 后台任务查询：只读，但同样要求启动 token（与库检索一致，绝不放松）。
            if route == "/api/task/status":
                self.require_workspace_token()
                return self.respond(200, self.server.tasks.status(url.query))
            if route == "/api/task/list" and not url.query:
                self.require_workspace_token()
                return self.respond(200, {"tasks": self.server.tasks.recent()})
            # 当前页面的 CSS/JS/资料均内联。仅放行首页，绝不映射任意目录。
            if route not in ("/", "/index.html") or url.query or "%" in url.path or self.path.startswith("//"):
                raise StorageError(404, "NotFoundError", "文件不存在或未获准公开")
            target = HERE / "index.html"
            no_links(target)
            self.respond(200, target.read_bytes(), "text/html; charset=utf-8")
        except StorageError as error:
            # Windows 在未读请求体上关闭连接可能丢失拒绝响应；只消耗有界小请求。
            lengths = self.headers.get_all("Content-Length")
            if write and not body_read and lengths and len(lengths) == 1 and re.fullmatch(r"[0-9]+", lengths[0]) and int(lengths[0]) <= MAX_BYTES and not self.headers.get("Transfer-Encoding"):
                try:
                    self.rfile.read(int(lengths[0]))
                except OSError:
                    pass
            self.close_connection = True
            self.respond(error.status, {"error": {"name": error.name, "message": error.message}})
        except (OSError, ValueError, RecursionError):
            # 客户端提交后立刻断开（页面关闭）时，回执写入可能抛 BrokenPipe；
            # 任务已入队，不受影响。二次回写失败也要吞掉，避免服务端线程报错。
            self.close_connection = True
            try:
                self.respond(500, {"error": {"name": "StorageIOError", "message": "本机文件读写失败；请检查磁盘空间、权限及目录安全状态"}})
            except OSError:
                pass

    def do_GET(self):
        self.handle_request()

    def do_POST(self):
        self.handle_request(True)

    def do_OPTIONS(self):
        self.respond(403, {"error": {"name": "OriginError", "message": "不提供跨源接口"}})


def main():
    parser = argparse.ArgumentParser(description="本机工作区安全存档服务")
    parser.add_argument("--port", type=int, default=8766)
    args = parser.parse_args()
    server = WorkspaceServer(args.port)
    print("工作台：" + server.origin, flush=True)
    print("存档目录：" + str(ARCHIVE_ROOT), flush=True)
    print("任务结果目录：" + str(RESULT_ROOT), flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
