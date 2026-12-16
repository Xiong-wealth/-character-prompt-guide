# -*- coding: utf-8 -*-
"""只读提示词库 API 回归测试。

- 临时启动回环服务（用完即停），只读打开本机真实提示词库快照，绝不写库。
- 不联网、不使用任何用户真实视频、不启动长期服务。
- 覆盖：中文命中 / model 过滤 / 非法输入拒绝 / show 完整原词 / token 与同源 / evidence / 不含原词 / 库不可用降级。
"""
import http.client
import json
import tempfile
import threading
import unittest
from pathlib import Path
from urllib.parse import quote

from workspace_server import WorkspaceServer

# 真实库内已存在且 active=1 的稳定 id。
TOASTER_ID = "minimax-h3:minimax-h3-open-weights-generated-locally-toast-is-done-light-568254"
POTTER_ID = "seedance-2.5:potter-vase"

SUMMARY_KEYS = {"id", "model", "code", "slug", "title", "category", "mode",
                "promptChars", "promptPreview", "sourceUrl", "recordKind"}


def enc(value):
    """把查询值做百分号编码，保证请求行是纯 ASCII。"""
    return quote(str(value), safe="")


class LibraryApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.root = Path(self.temp.name) / "项目存档"
        # library_db 用默认真实库路径；测试只读打开。
        self.server = WorkspaceServer(0, self.root)
        self.worker = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.worker.start()
        self.origin = self.server.origin
        self.token = self.request("/api/storage/config", with_token=False)[2]["token"]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.worker.join()
        self.temp.cleanup()

    def request(self, path, with_token=True, with_origin=True, headers=None):
        merged = {}
        if with_origin:
            merged["Origin"] = self.origin
        if with_token:
            merged["X-Workspace-Token"] = self.token
        merged.update(headers or {})
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        conn.request("GET", path, None, merged)
        response = conn.getresponse()
        data = response.read()
        result = json.loads(data) if response.getheader("Content-Type", "").startswith("application/json") else data
        answer = response.status, dict(response.getheaders()), result
        conn.close()
        return answer

    def raw_request(self, method, path, header_pairs):
        """用于重复请求头等普通 dict 无法表达的场景。"""
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        conn.putrequest(method, path)
        for key, value in header_pairs:
            conn.putheader(key, value)
        conn.endheaders()
        response = conn.getresponse()
        data = response.read()
        result = json.loads(data) if response.getheader("Content-Type", "").startswith("application/json") else data
        answer = response.status, dict(response.getheaders()), result
        conn.close()
        return answer

    def show(self, identifier, **kwargs):
        return self.request("/api/library/show?id=" + enc(identifier), **kwargs)

    # ① 正常中文关键词命中
    def test_chinese_keyword_hits(self):
        # 2 字中文：FTS trigram 对 <3 字无效，走 LIKE 子串，命中多条真实记录。
        status, _, data = self.request("/api/library/search?q=" + enc("情绪") + "&limit=50")
        self.assertEqual(status, 200)
        self.assertGreaterEqual(data["count"], 2)
        self.assertEqual(data["count"], len(data["items"]))
        for item in data["items"]:
            self.assertEqual(set(item), SUMMARY_KEYS)
            self.assertIn(item["model"], ("minimax-h3", "seedance-2.5"))
        # 5 字中文：走 FTS5 trigram + LIKE，命中唯一真实案例。
        status, _, data = self.request("/api/library/search?q=" + enc("烤面包机"))
        self.assertEqual(status, 200)
        self.assertEqual(data["count"], 1)
        self.assertEqual(data["items"][0]["id"], TOASTER_ID)
        self.assertEqual(data["items"][0]["model"], "minimax-h3")

    # ② model 过滤
    def test_model_filter(self):
        for model in ("minimax-h3", "seedance-2.5"):
            status, _, data = self.request("/api/library/search?model=" + model + "&limit=50")
            self.assertEqual(status, 200)
            self.assertTrue(data["items"])
            for item in data["items"]:
                self.assertEqual(item["model"], model)
        # 显式空 model 与不传 model 都代表全部，且受 limit 上限约束。
        for path in ("/api/library/search?limit=50", "/api/library/search?model=&limit=50"):
            status, _, data = self.request(path)
            self.assertEqual(status, 200)
            self.assertEqual(data["count"], 50)
            for item in data["items"]:
                self.assertIn(item["model"], ("minimax-h3", "seedance-2.5"))
        # category 过滤（可选参数，参数绑定）。
        status, _, data = self.request("/api/library/search?category=product-commercial&limit=50")
        self.assertEqual(status, 200)
        self.assertTrue(data["items"])
        for item in data["items"]:
            self.assertEqual(item["category"], "product-commercial")

    # ③ 非法 model / 超长 q / 控制字符 / 路径式 id 被拒
    def test_invalid_inputs_rejected(self):
        bad = [
            "/api/library/search?model=all",                          # 非法 model
            "/api/library/search?model=minimax",                      # 别名不允许
            "/api/library/search?model=*",                            # 通配不允许
            "/api/library/search?q=" + "a" * 200,                     # 超长 q
            "/api/library/search?q=" + enc("ab\x01c"),                # 控制字符
            "/api/library/search?q=" + enc("x") + "&q=" + enc("y"),  # 重复参数
            "/api/library/search?unknown=1",                          # 未知参数
            "/api/library/search?limit=0",                            # 越界
            "/api/library/search?limit=51",
            "/api/library/search?limit=abc",
            "/api/library/search?limit=5.0",
            "/api/library/search?category=" + enc("bad/category"),   # 非法 category
            "/api/library/show?id=" + enc("../etc/passwd"),           # 路径式 id
            "/api/library/show?id=" + enc("seedance-2.5:../../../x"),
            "/api/library/show?id=" + enc("no-colon-slug"),           # 非稳定 id
            "/api/library/show?id=",                                  # 空 id
            "/api/library/show",                                      # 缺 id
            "/api/library/show?id=" + enc("a") + "&id=" + enc("b"),  # 重复 id
        ]
        for path in bad:
            status, _, data = self.request(path)
            self.assertEqual(status, 400, (path, status, data))
            self.assertEqual(data["error"]["name"], "ValidationError")
        # 格式合法但库内不存在 → 404（先查再取）
        status, _, data = self.show("minimax-h3:definitely-not-in-db")
        self.assertEqual(status, 404)
        # LIKE 元字符被当作字面量转义，不报错、不注入
        status, _, _ = self.request("/api/library/search?q=" + enc("100%_"))
        self.assertEqual(status, 200)

    # ④ show 返回完整原词且字段完整
    def test_show_returns_full_prompt_and_fields(self):
        status, _, rec = self.show(POTTER_ID)
        self.assertEqual(status, 200)
        self.assertEqual(rec["id"], POTTER_ID)
        self.assertTrue(rec["prompt"].strip())
        self.assertEqual(len(rec["prompt"]), rec["prompt_chars"])
        for key in ("id", "model", "record_kind", "code", "slug", "title", "description",
                    "category", "mode", "prompt", "prompt_chars", "prompt_sha256", "hash",
                    "source_url", "detail_url", "source_file", "provenance", "copyright", "evidence"):
            self.assertIn(key, rec)
        self.assertIsInstance(rec["provenance"], dict)
        self.assertTrue(rec["copyright"])
        # 本地 skill 的 file:// 绝对路径被脱敏：URL 置空，改用相对 source_file。
        self.assertIsNone(rec["source_url"])
        self.assertIsNone(rec["detail_url"])
        self.assertTrue(rec["source_file"])
        self.assertNotIn("snapshot_path", rec["provenance"])
        self.assertNotIn("source_id", rec["provenance"])
        body = json.dumps(rec, ensure_ascii=False)
        self.assertNotIn("file:///", body)
        self.assertNotIn("D:\\", body)
        self.assertNotIn("D:/", body)
        # 公开案例的 http(s) 来源被保留。
        status, _, pub = self.show(TOASTER_ID)
        self.assertEqual(status, 200)
        self.assertTrue(str(pub["source_url"]).startswith("https://"))

    # ⑤ 缺少 token / 跨 Origin 被拒；无 CORS；GET-only
    def test_token_and_origin_enforced(self):
        path = "/api/library/search?q=" + enc("情绪")
        status, headers, _ = self.request(path, with_token=False)
        self.assertEqual(status, 403)  # 缺少 token
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        status, _, _ = self.request(path, with_token=False, headers={"X-Workspace-Token": "wrong"})
        self.assertEqual(status, 403)  # 错误 token
        status, headers, _ = self.request(path, headers={"Origin": "https://evil.invalid"})
        self.assertEqual(status, 403)  # 跨 Origin
        self.assertNotIn("Access-Control-Allow-Origin", headers)
        status, _, _ = self.request(path, headers={"Origin": "null"})
        self.assertEqual(status, 403)
        status, _, _ = self.request(path, headers={"Sec-Fetch-Site": "cross-site"})
        self.assertEqual(status, 403)  # 跨站 Fetch
        status, _, _ = self.raw_request("GET", path, [
            ("Origin", self.origin),
            ("X-Workspace-Token", self.token),
            ("X-Workspace-Token", self.token),
        ])
        self.assertEqual(status, 403)  # 重复 token 头
        status, _, _ = self.show(TOASTER_ID, with_token=False)
        self.assertEqual(status, 403)  # show 同样要求 token
        status, _, _ = self.raw_request("OPTIONS", "/api/library/search", [])
        self.assertEqual(status, 403)  # 不提供跨源预检
        # POST 不接受 library 路由
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=5)
        conn.request("POST", "/api/library/search", None,
                     {"Origin": self.origin, "X-Workspace-Token": self.token})
        response = conn.getresponse()
        response.read()
        self.assertEqual(response.status, 404)
        conn.close()
        # 合法请求仍可正常返回
        status, _, _ = self.request(path)
        self.assertEqual(status, 200)

    # ⑥ evidence 字段存在；禁止「已验证效果」表述
    def test_evidence_present_and_no_verified_claim(self):
        _, _, search = self.request("/api/library/search?q=" + enc("情绪"))
        _, _, shown = self.show(TOASTER_ID)
        for payload in (search, shown):
            self.assertIn("evidence", payload)
            ev = json.dumps(payload["evidence"], ensure_ascii=False)
            for kw in ("本地快照", "第三方版权未知", "未独立复现", "仅供参考"):
                self.assertIn(kw, ev)
            self.assertIs(payload["evidence"]["verification"]["independently_reproduced"], False)
            self.assertNotIn("已验证效果", json.dumps(payload, ensure_ascii=False))

    # ⑦ search 默认不含 prompt 原词
    def test_search_omits_full_prompt(self):
        status, _, full = self.show(TOASTER_ID)
        self.assertEqual(status, 200)
        prompt = full["prompt"]
        self.assertGreater(len(prompt), 72)  # 明显长于预览上限
        status, _, data = self.request("/api/library/search?q=" + enc("烤面包机"))
        self.assertEqual(status, 200)
        self.assertEqual(data["count"], 1)
        item = data["items"][0]
        self.assertNotIn("prompt", item)                       # 无完整原词字段
        self.assertEqual(item["promptChars"], len(prompt))
        self.assertNotEqual(item["promptPreview"], prompt)
        self.assertLess(len(item["promptPreview"]), len(prompt))
        self.assertNotIn(prompt, json.dumps(data, ensure_ascii=False))  # 序列化响应里不出现完整原词

    # 附加：库缺失 / 异常时结构化错误，不暴露堆栈或绝对路径
    def test_library_db_missing_returns_structured_error(self):
        missing = Path(self.temp.name) / "no-such-library.sqlite3"
        server = WorkspaceServer(0, Path(self.temp.name) / "archive2", library_db=missing)
        worker = threading.Thread(target=server.serve_forever, daemon=True)
        worker.start()
        try:
            conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
            conn.request("GET", "/api/library/search?q=" + enc("情绪"), None,
                         {"Origin": server.origin, "X-Workspace-Token": server.token})
            response = conn.getresponse()
            body = response.read().decode("utf-8")
            conn.close()
            self.assertEqual(response.status, 503)
            self.assertEqual(json.loads(body)["error"]["name"], "LibraryUnavailable")
            self.assertNotIn("Traceback", body)
            self.assertNotIn(str(missing).replace("\\", "/"), body)
            self.assertNotIn("D:\\", body)
            self.assertNotIn("D:/", body)
            conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=5)
            conn.request("GET", "/api/library/show?id=" + enc(TOASTER_ID), None,
                         {"Origin": server.origin, "X-Workspace-Token": server.token})
            response = conn.getresponse()
            response.read()
            self.assertEqual(response.status, 503)
            conn.close()
        finally:
            server.shutdown()
            server.server_close()
            worker.join()


if __name__ == "__main__":
    unittest.main(verbosity=2)
