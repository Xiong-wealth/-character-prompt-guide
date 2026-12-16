# -*- coding: utf-8 -*-
"""标准库真实 HTTP/磁盘回归；仅在临时目录写入测试项目。"""
import copy
import http.client
import json
import os
import re
import subprocess
import tempfile
import threading
import unittest
from datetime import datetime
from pathlib import Path

from workspace_server import FORMAT_WORKBENCH, MAX_BYTES, STEPS, StorageError, WorkspaceServer


def project():
    return {"format": "prompt-workflow-project/v1", "version": 1, "current": "story",
            "inputs": {"name": "测试项目/安全路径", "brief": "修复旧书", "materials": "key、token 是术语", "style": "", "imageTarget": "qwen-image2.1", "videoTarget": "Seedance2.5"},
            "stages": {step: {"data": None, "draft": "", "dirty": False, "confirmed": False, "stale": False, "basis": "wf1-14f0b9dc-195", "source": "", "elapsed": 0} for step in STEPS},
            "updatedAt": datetime.now().astimezone().isoformat()}


APP_UI_TEST = Path(__file__).with_name("app.test.cjs")

# 用 node vm 加载真实新前端 app-ui.js 的 exportProject() 产出。
# 复用 app.test.cjs 的轻量 DOM mock / session()（截掉其顶层 async IIFE 后追加产出脚本）。
# 与旧 workflow.test.cjs 无关：那是重构前的 5 阶段工作台，导出旧格式，且依赖 index.html
# 里已删除的 <script id="workflowSources">，故此处不再使用。
_EXPORT_SCRIPT = r'''const fs=require('fs'),vm=require('vm'),path=require('path');
const p=process.argv[1];
let src=fs.readFileSync(p,'utf8').split('(async () => {')[0];
src+=['',
'(async () => {',
"  const q = session();",
"  q.app.confirmStep('w01', '林禾在旧书店合上一本书，决定修复它。');",
"  q.app.setTargetModel('seedance-2.5');",
"  q.app.pickOption('face', 'oval');",
"  q.app.setView('step');",
"  q.context.stageChat = async () => 'AI 文字建议，仅供参考。';",
"  await q.app.searchLibrary('推');",
"  await q.app.sendChat('请帮我规划一个角色');",
'  console.log(JSON.stringify(q.app.exportProject()));',
'})().catch(e => { console.error(e); process.exit(1); });'
].join('\n');
vm.runInNewContext(src, {
  require, __dirname: path.dirname(p), console,
  Blob, URL, AbortController, TextEncoder, TextDecoder,
  setTimeout, clearTimeout, setInterval, clearInterval, encodeURIComponent, process
});'''

_EXPORT_CACHE = {}


def real_workbench_project():
    """返回真实新前端 snapshot()/exportProject() 的深拷贝。

    来源：app-ui.js 的 exportProject()（经 app.test.cjs 的 DOM mock + vm.runInContext 加载），
    字段与值均为真实工作台状态（已确认 w01、已选目标模型、离线库候选、对话记录），不是空壳。
    """
    if "value" not in _EXPORT_CACHE:
        result = subprocess.run(
            ["node", "-e", _EXPORT_SCRIPT, str(APP_UI_TEST.resolve())],
            capture_output=True, encoding="utf-8", check=True)
        lines = [ln for ln in result.stdout.splitlines() if ln.strip()]
        _EXPORT_CACHE["value"] = json.loads(lines[-1])
    return copy.deepcopy(_EXPORT_CACHE["value"])


class ServerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / "项目存档"
        self.server = WorkspaceServer(0, self.root)
        self.worker = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.worker.start()
        self.origin = self.server.origin
        self.token = self.request("GET", "/api/storage/config")[2]["token"]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.worker.join()
        self.temp.cleanup()

    def request(self, method, path, body=None, headers=None, raw=False):
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        merged = {"Origin": self.origin}
        if method == "POST":
            merged.update({"Content-Type": "application/json", "X-Workspace-Token": getattr(self, "token", "")})
        merged.update(headers or {})
        encoded = body if raw else json.dumps(body, ensure_ascii=False).encode("utf-8") if body is not None else None
        conn.request(method, path, encoded, merged)
        response = conn.getresponse()
        data = response.read()
        result = json.loads(data) if response.getheader("Content-Type", "").startswith("application/json") else data
        answer = response.status, dict(response.getheaders()), result
        conn.close()
        return answer

    def save(self, p=None, project_id=None, revision=0):
        return self.request("POST", "/api/storage/save", {"projectId": project_id, "expectedRevision": revision, "project": p or project()})

    def test_real_roundtrip_snapshots_and_metadata(self):
        before = datetime.now().astimezone()
        status, _, result = self.save()
        self.assertEqual(status, 200)
        first = result["metadata"]
        self.assertRegex(first["projectId"], r"^[0-9a-f]{32}$")
        self.assertRegex(first["path"], r"^[\w-]{1,48}__[0-9a-f]{32}/\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{6}_project.json$")
        self.assertTrue(first["updatedAt"].endswith("+08:00"))
        self.assertGreaterEqual(datetime.fromisoformat(first["updatedAt"]), before)
        envelope = json.loads((self.root / first["path"]).read_text("utf-8"))
        self.assertEqual(set(envelope), {"metadata", "project"})
        self.assertNotIn("projectId", envelope["project"])
        changed = project()
        changed["inputs"]["name"] = "改名不换目录"
        changed["inputs"]["brief"] = "新的原文"
        status, _, result = self.save(changed, first["projectId"], 1)
        self.assertEqual(status, 200)
        second = result["metadata"]
        self.assertEqual(first["createdAt"], second["createdAt"])
        self.assertEqual(second["revision"], 2)
        self.assertNotEqual(first["path"], second["path"])
        self.assertEqual(Path(first["path"]).parent, Path(second["path"]).parent)
        directory = (self.root / first["path"]).parent
        self.assertEqual(len(list(directory.glob("*_project.json"))), 2)
        self.assertEqual(list(directory.glob(".latest-*")), [])
        self.assertEqual(json.loads((self.root / first["path"]).read_text("utf-8")), envelope)
        status, _, loaded = self.request("GET", "/api/storage/load?id=" + first["projectId"])
        self.assertEqual(status, 200)
        self.assertEqual(loaded["project"], changed)
        self.assertEqual(loaded["metadata"], second)
        self.assertEqual(json.loads((directory / "project-latest.json").read_text("utf-8")), loaded)
        self.assertEqual(self.request("GET", "/api/storage/list")[2]["projects"][0]["projectId"], first["projectId"])

    def test_client_demo_export_real_disk_roundtrip(self):
        # 真实新前端 app-ui.js 的 exportProject() 产出（node vm 加载，见 real_workbench_project）。
        # 不再依赖旧 index.html 的 <script id="workflowSources">，也不复用旧 workflow.test.cjs。
        exported = real_workbench_project()
        self.assertEqual(exported["format"], FORMAT_WORKBENCH)
        self.assertTrue(exported["steps"])                    # 非空洞：已确认 w01
        self.assertTrue(exported["library"]["candidates"])   # 非空洞：离线库候选
        self.assertTrue(exported["chat"])                     # 非空洞：对话记录
        status, _, saved = self.save(exported)
        self.assertEqual(status, 200, saved)
        meta = saved["metadata"]
        self.assertRegex(meta["projectId"], r"^[0-9a-f]{32}$")
        # 磁盘上生成带北京时间微秒时间标签的快照文件。
        self.assertRegex(meta["path"], r"^[\w-]{1,48}__[0-9a-f]{32}/\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{6}_project\.json$")
        self.assertTrue(meta["updatedAt"].endswith("+08:00"))
        self.assertTrue((self.root / meta["path"]).is_file())
        loaded = self.request("GET", "/api/storage/load?id=" + meta["projectId"])[2]
        self.assertEqual(loaded["project"], exported)

    def test_independent_ids_and_newest_order(self):
        first = self.save()[2]["metadata"]
        second = self.save()[2]["metadata"]
        self.assertNotEqual(first["projectId"], second["projectId"])
        self.assertEqual(len(list(self.root.iterdir())), 2)
        self.assertEqual(self.request("GET", "/api/storage/list")[2]["projects"][0]["projectId"], second["projectId"])

    def test_conflict_prevents_old_overwrite(self):
        meta = self.save()[2]["metadata"]
        self.assertEqual(self.save(project_id=meta["projectId"], revision=1)[0], 200)
        self.assertEqual(self.save(project_id=meta["projectId"], revision=1)[0], 409)
        loaded = self.request("GET", "/api/storage/load?id=" + meta["projectId"])[2]
        self.assertEqual(loaded["metadata"]["revision"], 2)

    def test_origin_host_token_and_no_cors(self):
        body = {"projectId": None, "expectedRevision": 0, "project": project()}
        for headers in ({"Origin": "https://evil.invalid"}, {"Origin": "null"}, {"Host": "evil.invalid"}, {"X-Workspace-Token": "wrong"}, {"Sec-Fetch-Site": "cross-site"}, {"Origin": ""}):
            status, response_headers, _ = self.request("POST", "/api/storage/save", body, headers)
            self.assertEqual(status, 403)
            self.assertNotIn("Access-Control-Allow-Origin", response_headers)
        self.assertEqual(list(self.root.iterdir()), [])
        self.assertEqual(self.request("OPTIONS", "/api/storage/save")[0], 403)
        for route in ("/api/storage/config", "/api/storage/list", "/"):
            self.assertEqual(self.request("GET", route, headers={"Origin": "https://evil.invalid"})[0], 403)
        # 即使知道启动 token，省略 Origin 也不能写入。
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port)
        conn.request("POST", "/api/storage/save", json.dumps(body), {"Content-Type": "application/json", "X-Workspace-Token": self.token})
        response = conn.getresponse()
        self.assertEqual(response.status, 403)
        response.read()
        conn.close()

    def test_config_is_no_store_and_token_changes_per_start(self):
        status, headers, config = self.request("GET", "/api/storage/config")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Cache-Control"], "no-store")
        self.assertGreater(len(config["token"]), 32)
        other = WorkspaceServer(0, Path(self.temp.name) / "other")
        try:
            self.assertNotEqual(other.token, config["token"])
            self.assertEqual(other.server_address[0], "127.0.0.1")
        finally:
            other.server_close()

    def test_content_type_and_size(self):
        for content_type in ("text/plain", "application/x-www-form-urlencoded", "text/json"):
            self.assertEqual(self.request("POST", "/api/storage/save", {}, {"Content-Type": content_type})[0], 415)
        # 提前按头拒绝超限请求，无需传输超大内容。
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port)
        conn.putrequest("POST", "/api/storage/save")
        for key, value in {"Origin": self.origin, "Content-Type": "application/json", "X-Workspace-Token": self.token, "Content-Length": str(MAX_BYTES + 1)}.items():
            conn.putheader(key, value)
        conn.endheaders()
        response = conn.getresponse()
        self.assertEqual(response.status, 413)
        response.read()
        conn.close()

    def test_static_allowlist_and_traversal(self):
        self.assertEqual(self.request("GET", "/")[0], 200)
        self.assertEqual(self.request("GET", "/index.html")[0], 200)
        for route in ("/workspace_server.py", "/proxy.py", "/index.before-workflow.html", "/.env", "/../index.html", "/%2e%2e/index.html", "/%2e/index.html", "/.git/config", "/workflow.test.cjs", "/api/storage/load?id=../x", "/api/storage/load?id=%2e%2e%2fx", "/api/storage/load?id=" + "a" * 32 + "&id=" + "b" * 32):
            self.assertIn(self.request("GET", route)[0], (400, 404))

    def test_invalid_json_schema_and_paths(self):
        for raw in (b"{", b"null", b"[]", b'{"project":NaN}', b'{"project":1,"project":2}'):
            self.assertEqual(self.request("POST", "/api/storage/save", raw, raw=True)[0], 400)
        for mutation in (lambda p: p.update(format="wrong"), lambda p: p.update(version=True), lambda p: p.update(path="../outside"), lambda p: p["inputs"].update(extra="x"), lambda p: p["stages"]["story"].update(elapsed=-1), lambda p: p["stages"]["story"].update(data={"summary": "缺少字段"})):
            p = project()
            mutation(p)
            self.assertEqual(self.save(p)[0], 400)
        for project_id in ("../outside", "A" * 32, "a" * 31, "/tmp/test", {"id": "bad"}):
            self.assertEqual(self.save(project_id=project_id)[0], 400)
        payload = {"projectId": None, "expectedRevision": 0, "project": project(), "path": "../outside"}
        self.assertEqual(self.request("POST", "/api/storage/save", payload)[0], 400)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_secrets_in_fields_text_and_nested_draft(self):
        for mutation in (lambda p: p.update(apiConfig={"key": "private-value"}), lambda p: p["inputs"].update(brief="sk-" + "x" * 24), lambda p: p["inputs"].update(materials="password=private-value"), lambda p: p["stages"]["story"].update(draft='{"token":"private-value"}')):
            p = project()
            mutation(p)
            status, _, result = self.save(p)
            self.assertEqual(status, 400)
            self.assertNotIn("private-value", json.dumps(result))
        self.assertEqual(list(self.root.iterdir()), [])

    def test_slug_does_not_escape(self):
        p = project()
        p["inputs"]["name"] = "../../.secret/CON:<>" + "超长" * 100
        meta = self.save(p)[2]["metadata"]
        target = self.root / meta["path"]
        self.assertTrue(target.resolve().is_relative_to(self.root.resolve()))
        self.assertLessEqual(len(target.parent.name.split("__")[0]), 48)

    def test_symlinks_or_junctions_are_refused(self):
        outside = Path(self.temp.name) / "outside"
        outside.mkdir()
        linked = self.root / ("linked__" + "a" * 32)
        if os.name == "nt":
            import subprocess
            result = subprocess.run(["cmd", "/c", "mklink", "/J", str(linked), str(outside)], capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
        else:
            linked.symlink_to(outside, target_is_directory=True)
        try:
            with self.assertRaises(StorageError):
                self.server.archive.directory("a" * 32)
            self.assertEqual(self.save(project_id="a" * 32, revision=1)[0], 403)
            self.assertEqual(list(outside.iterdir()), [])
        finally:
            if os.name == "nt":
                os.rmdir(linked)
            else:
                linked.unlink()

    def test_concurrent_revision_conflict(self):
        meta = self.save()[2]["metadata"]
        statuses = []
        def write():
            statuses.append(self.save(project_id=meta["projectId"], revision=1)[0])
        threads = [threading.Thread(target=write) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(sorted(statuses), [200, 409])

    # ---- 新「统一引导式提示词工作台」格式回归 ----
    def test_workbench_full_roundtrip_revision_list(self):
        p = real_workbench_project()
        p["project"]["name"] = "工作台项目甲"
        first = self.save(p)[2]["metadata"]
        changed = real_workbench_project()
        changed["project"]["name"] = "工作台项目甲"
        changed["project"]["script"] = "新的剧情文本"
        second = self.save(changed, first["projectId"], 1)[2]["metadata"]
        self.assertEqual(second["revision"], 2)
        self.assertEqual(first["createdAt"], second["createdAt"])
        self.assertNotEqual(first["path"], second["path"])
        loaded = self.request("GET", "/api/storage/load?id=" + first["projectId"])[2]
        self.assertEqual(loaded["project"], changed)
        self.assertEqual(loaded["metadata"], second)
        self.assertEqual(self.request("GET", "/api/storage/list")[2]["projects"][0]["name"], "工作台项目甲")

    def test_workbench_unknown_format_rejected(self):
        for bad in ("prompt-workbench-project/v999", "totally-unknown/v1", "prompt-workflow-project/v2"):
            p = real_workbench_project()
            p["format"] = bad
            status, _, result = self.save(p)
            self.assertEqual(status, 400, bad)
            self.assertIn("格式", json.dumps(result, ensure_ascii=False))
        self.assertEqual(list(self.root.iterdir()), [])

    def test_workbench_field_set_and_types_rejected(self):
        mutations = [
            lambda p: p.pop("finalPrompt"),                                  # 缺字段
            lambda p: p.update(extra="x"),                                   # 多字段
            lambda p: p.update(version="1"),                                 # version 类型
            lambda p: p.update(view="bogus"),                                # view 取值
            lambda p: p.update(activeStep="w99"),                            # 步骤取值
            lambda p: p.update(project={"name": ""}),                        # 空项目名
            lambda p: p.update(project={"name": "ok"}),                      # 缺 script
            lambda p: p.update(chat=[{"role": "user"}]),                     # chat 缺 content
            lambda p: p["library"]["candidates"][0].update(adopted="yes"),  # adopted 类型
            lambda p: p["library"]["candidates"][0].pop("source_url"),      # 候选缺必备字段
            lambda p: p.update(targetModel=None),                            # targetModel 类型
            lambda p: p.update(steps=["w01"]),                               # steps 非对象
            lambda p: p.update(analysis="text"),                             # analysis 类型
            lambda p: p.update(finalPrompt=123),                             # finalPrompt 类型
        ]
        for mutate in mutations:
            p = real_workbench_project()
            mutate(p)
            self.assertEqual(self.save(p)[0], 400, mutate)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_workbench_credentials_rejected(self):
        mutations = [
            lambda p: p.update(apiKey="private-value"),                                   # 顶层敏感字段
            lambda p: p["project"].update(script="sk-" + "x" * 24),                     # 字符串凭据
            lambda p: p["library"]["candidates"][0].update(authorization="private-value"),  # 候选内敏感字段
            lambda p: p["chat"][0].update(content="password=private-value"),             # chat 内凭据
            lambda p: p["steps"]["w01"].update(data='{"token":"private-value"}'),        # 字符串内嵌 JSON 凭据
        ]
        for mutate in mutations:
            p = real_workbench_project()
            mutate(p)
            status, _, result = self.save(p)
            self.assertEqual(status, 400, mutate)
            self.assertNotIn("private-value", json.dumps(result))
        self.assertEqual(list(self.root.iterdir()), [])

    def test_workbench_size_limits_rejected(self):
        cases = []
        p = real_workbench_project()
        p["chat"] = [{"role": "user", "content": "x"}] * 61                 # chat>60
        cases.append(p)
        p = real_workbench_project()
        base = p["library"]["candidates"][0]
        p["library"]["candidates"] = [copy.deepcopy(base) for _ in range(51)]  # candidates>50
        cases.append(p)
        p = real_workbench_project()
        p["steps"] = {"w%02d" % i: {"data": "x", "confirmed": True, "stale": False} for i in range(1, 13)}  # steps>11
        cases.append(p)
        p = real_workbench_project()
        p["drafts"]["big"] = ["x"] * 501                                     # 通用数组>500
        cases.append(p)
        p = real_workbench_project()
        node = p["options"]                                                  # 嵌套过深
        for _ in range(45):
            node["n"] = {}
            node = node["n"]
        cases.append(p)
        for case in cases:
            self.assertEqual(self.save(case)[0], 400)
        self.assertEqual(list(self.root.iterdir()), [])

    def test_legacy_format_still_saves(self):
        # 零回归：旧 5 阶段格式仍完整支持（其余旧格式测试同样覆盖）。
        p = project()
        p["inputs"]["name"] = "旧格式/项目名"
        status, _, saved = self.save(p)
        self.assertEqual(status, 200, saved)
        meta = saved["metadata"]
        loaded = self.request("GET", "/api/storage/load?id=" + meta["projectId"])[2]
        self.assertEqual(loaded["project"], p)
        self.assertEqual(self.request("GET", "/api/storage/list")[2]["projects"][0]["name"], "旧格式/项目名")

    def test_name_dispatch_both_formats(self):
        old = project()
        old["inputs"]["name"] = "旧格式名称A"
        old_meta = self.save(old)[2]["metadata"]
        new = real_workbench_project()
        new["project"]["name"] = "新格式名称B"
        new_meta = self.save(new)[2]["metadata"]
        self.assertNotEqual(old_meta["projectId"], new_meta["projectId"])
        # slug 清洗逻辑不变，仅项目名来源按格式分派。
        self.assertTrue(Path(old_meta["path"]).parent.name.startswith("旧格式名称A__"))
        self.assertTrue(Path(new_meta["path"]).parent.name.startswith("新格式名称B__"))
        names = {item["projectId"]: item["name"] for item in self.request("GET", "/api/storage/list")[2]["projects"]}
        self.assertEqual(names[old_meta["projectId"]], "旧格式名称A")
        self.assertEqual(names[new_meta["projectId"]], "新格式名称B")

    def test_workbench_independent_ids(self):
        first = self.save(real_workbench_project())[2]["metadata"]
        p2 = real_workbench_project()
        p2["project"]["name"] = "另一个工作台项目"
        p2["project"]["script"] = "另一段剧本"
        second = self.save(p2)[2]["metadata"]
        self.assertNotEqual(first["projectId"], second["projectId"])
        self.assertEqual(len(list(self.root.iterdir())), 2)
        self.assertEqual(self.request("GET", "/api/storage/load?id=" + first["projectId"])[2]["project"], real_workbench_project())
        self.assertEqual(self.request("GET", "/api/storage/load?id=" + second["projectId"])[2]["project"], p2)
        ids = {item["projectId"] for item in self.request("GET", "/api/storage/list")[2]["projects"]}
        self.assertEqual(ids, {first["projectId"], second["projectId"]})

    # ---- AI 后台任务路由：扩充回归（不放宽旧 do_POST 约束）----
    # 这些用例的 body 故意让校验失败，绝不会真正入队 / 联网；
    # 目的是确认新路由已放行、但鉴权与字段校验一点没松。
    def _guard_task_body(self, **overrides):
        body = {
            "endpoint": "ftp://not-http.invalid/v1/responses",  # 默认非法，防止入队联网
            "model": "guard-model", "instructions": "guard",
            "input": [{"role": "user", "content": "guard"}],
            "apiKey": "sk-GUARD-TEST-000000000000",
        }
        body.update(overrides)
        return body

    def test_task_routes_require_token_and_same_origin(self):
        body = self._guard_task_body()
        # POST 新路由与 storage/save 一样：错 token / 跨 Origin / 跨站 Fetch 一律 403
        for headers in ({"X-Workspace-Token": "wrong"},
                        {"Origin": "https://evil.invalid"},
                        {"Sec-Fetch-Site": "cross-site"}):
            self.assertEqual(self.request("POST", "/api/task/submit", body, headers)[0], 403)
            self.assertEqual(self.request("POST", "/api/task/cancel", {"id": "x"}, headers)[0], 403)
        # 彻底不带 token 的 POST 也被拒
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port)
        conn.request("POST", "/api/task/submit", json.dumps(body),
                     {"Origin": self.origin, "Content-Type": "application/json"})
        response = conn.getresponse()
        response.read()
        self.assertEqual(response.status, 403)
        conn.close()
        # GET status / list 同样要求启动 token（与库检索一致）
        self.assertEqual(self.request("GET", "/api/task/list")[0], 403)
        self.assertEqual(self.request("GET", "/api/task/status?id=task_0000000000000000")[0], 403)
        # 带 token 后路由存在且可用
        self.assertEqual(self.request("GET", "/api/task/list",
                                      headers={"X-Workspace-Token": self.token})[0], 200)
        self.assertEqual(self.request("GET", "/api/task/status?id=bogus",
                                      headers={"X-Workspace-Token": self.token})[0], 400)

    def test_task_post_routes_extend_not_relax_do_POST(self):
        # 未知 POST 路由仍 404（旧行为未放宽）
        self.assertEqual(self.request("POST", "/api/task/bogus", self._guard_task_body())[0], 404)
        self.assertEqual(self.request("POST", "/api/storage/save.extra", {})[0], 404)
        # 新路由带合法 token 但字段校验失败 → 400，证明「已放行且仍严格」
        self.assertEqual(self.request("POST", "/api/task/submit", self._guard_task_body())[0], 400)
        self.assertEqual(self.request("POST", "/api/task/submit",
                                      self._guard_task_body(evil=1))[0], 400)
        self.assertEqual(self.request("POST", "/api/task/submit",
                                      self._guard_task_body(title="字" * 121))[0], 400)
        # cancel 缺字段 / 错误 id 被拒
        self.assertEqual(self.request("POST", "/api/task/cancel", {})[0], 400)
        self.assertEqual(self.request("POST", "/api/task/cancel", {"id": "bad"})[0], 400)
        # 旧存档接口行为不变：非法 JSON 仍 400
        self.assertEqual(self.request("POST", "/api/storage/save", b"{", raw=True)[0], 400)
        # 上述被拒请求都不应产生后台任务
        self.assertEqual(self.request("GET", "/api/task/list",
                                      headers={"X-Workspace-Token": self.token})[2]["tasks"], [])


if __name__ == "__main__":
    unittest.main(verbosity=2)
