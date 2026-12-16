# -*- coding: utf-8 -*-
"""AI 后台任务执行层回归：临时端口假网关（SSE / 500 / 4xx / 延迟 / 取消）。

- 不联网、不调用真实模型、不启动长期服务；用完即停。
- 覆盖：提交即回执 / 客户端断开后仍跑完 / 进度可查 / 结果落盘且无密钥 /
  鉴权与字段校验 / 500 重试 / 4xx 不重试 / 超时与 SSE 错误事件 / 取消任务 /
  status 与 list 契约。
- 与既有 workspace_server.test.py(21 项)、library_api.test.py(8 项) 零回归。
"""
import http.client
import json
import re
import secrets
import socket
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from workspace_server import TASK_EVIDENCE, WorkspaceServer

# ---- 假网关的固定响应素材 ----
DELTAS = ['{"scene": "', '旧书店", "', 'character": "林禾", ', '"ok": true}']
FULL_TEXT = "".join(DELTAS)
SLOW_DELTAS = ['{"甲":', '"旧书店",', '"乙":', '"林禾",', '"丙":', '"终章"}']
SLOW_FULL = "".join(SLOW_DELTAS)
# 网关把 500 错误 JSON 塞进 text/event-stream 通道的真实形态
ERROR_JSON = json.dumps({"error": {"message": "do_request_failed", "code": 500}}).encode("utf-8")


def sse_payload(deltas, full):
    lines = []
    for d in deltas:
        lines.append("data: " + json.dumps(
            {"type": "response.output_text.delta", "delta": d}, ensure_ascii=False) + "\n\n")
    # response.completed 的完整结果：output[].content[] 里的 output_text
    completed = {"type": "response.completed", "response": {
        "output": [{"type": "message",
                    "content": [{"type": "output_text", "text": full}]}]}}
    lines.append("data: " + json.dumps(completed, ensure_ascii=False) + "\n\n")
    lines.append("data: [DONE]\n\n")
    return "".join(lines).encode("utf-8")


OK_PAYLOAD = sse_payload(DELTAS, FULL_TEXT)
SLOW_PAYLOAD = sse_payload(SLOW_DELTAS, SLOW_FULL)
SSE_ERROR_PAYLOAD = ("data: " + json.dumps(
    {"type": "error", "error": {"message": "do_request_failed"}}) + "\n\n").encode("utf-8")


# ---- 各用例的 responder(count, body) -> (status, content_type, payload) ----
def ok_responder(count, body):
    return 200, "text/event-stream", OK_PAYLOAD


def slow_responder(count, body):
    return 200, "text/event-stream", SLOW_PAYLOAD


def flaky500_responder(count, body):
    # 前两次把 500 错误 JSON 塞进 SSE 通道，第三次返回正常 SSE
    if count <= 2:
        return 500, "text/event-stream", ERROR_JSON
    return 200, "text/event-stream", OK_PAYLOAD


def always500_responder(count, body):
    return 500, "text/event-stream", ERROR_JSON


def bad4xx_responder(count, body):
    return 400, "application/json", json.dumps({"error": {"message": "bad input"}}).encode("utf-8")


def sse_error_then_ok(count, body):
    if count <= 2:
        return 200, "text/event-stream", SSE_ERROR_PAYLOAD
    return 200, "text/event-stream", OK_PAYLOAD


def delayed_ok(count, body):
    # 第一次故意慢到超过测试里设置的 socket timeout，触发超时重试
    if count == 1:
        time.sleep(1.3)
    return 200, "text/event-stream", OK_PAYLOAD


class FakeGateway:
    """标准库 http.server 假网关；记录每次请求，可按行延迟写 SSE 制造进度。"""

    def __init__(self, responder, delay=0.0):
        self.responder = responder
        self.delay = delay
        self.requests = []
        self.lock = threading.Lock()
        gw = self

        class H(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(length)
                try:
                    body = json.loads(raw.decode("utf-8"))
                except (ValueError, UnicodeError):
                    body = None
                with gw.lock:
                    gw.requests.append({
                        "headers": {k.lower(): v for k, v in self.headers.items()},
                        "body": body,
                    })
                    count = len(gw.requests)
                status, ctype, payload = gw.responder(count, body)
                self.send_response(status)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                try:
                    if gw.delay and payload:
                        for line in payload.splitlines(keepends=True):
                            self.wfile.write(line)
                            self.wfile.flush()
                            if line.strip():  # 只在有 data 的行后停顿
                                time.sleep(gw.delay)
                    else:
                        self.wfile.write(payload)
                        self.wfile.flush()
                except OSError:
                    pass  # 客户端取消 / 超时断开

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), H)
        self.server.daemon_threads = True
        self.port = self.server.server_port
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def endpoint(self):
        return "http://127.0.0.1:%d/v1/responses" % self.port

    def count(self):
        with self.lock:
            return len(self.requests)

    def close(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=3)


class TaskApiTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.archive_root = Path(self.temp.name) / "项目存档"
        self.result_dir = Path(self.temp.name) / "任务结果"
        self.gateways = []
        self.server = WorkspaceServer(0, self.archive_root,
                                      task_result_root=self.result_dir,
                                      task_backoff=0.02, task_timeout=5)
        self.worker = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.worker.start()
        self.origin = self.server.origin
        self.token = self.request("GET", "/api/storage/config", add_token=False)[2]["token"]
        self.api_key = "sk-TESTSECRET-" + secrets.token_hex(8)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.worker.join(timeout=3)
        for gw in self.gateways:
            gw.close()
        self.temp.cleanup()

    # ------------------------- 工具 -------------------------
    def gateway(self, responder, delay=0.0):
        gw = FakeGateway(responder, delay)
        self.gateways.append(gw)
        return gw

    def request(self, method, path, body=None, headers=None, add_token=True,
                add_origin=True, raw=False, timeout=6):
        merged = {}
        if add_origin:
            merged["Origin"] = self.origin
        if method == "POST":
            merged["Content-Type"] = "application/json"
        if add_token:
            merged["X-Workspace-Token"] = self.token
        merged.update(headers or {})
        encoded = body if raw else (json.dumps(body, ensure_ascii=False).encode("utf-8")
                                    if body is not None else None)
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=timeout)
        conn.request(method, path, encoded, merged)
        response = conn.getresponse()
        data = response.read()
        result = (json.loads(data) if response.getheader("Content-Type", "").startswith("application/json")
                  else data)
        answer = response.status, dict(response.getheaders()), result
        conn.close()
        return answer

    def payload(self, endpoint, **overrides):
        p = {
            "endpoint": endpoint, "model": "fake-model",
            "instructions": "你是测试助手，只输出 JSON。",
            "input": [{"role": "user", "content": "请生成结果"}],  # 不含 json，触发兜底
            "apiKey": self.api_key, "title": "后台任务测试", "stepId": "w03",
            "stream": True, "maxOutputTokens": 2048, "jsonMode": True,
        }
        p.update(overrides)
        return p

    def submit(self, endpoint, **overrides):
        return self.request("POST", "/api/task/submit", self.payload(endpoint, **overrides))

    def wait_terminal(self, tid, timeout=8.0):
        deadline = time.monotonic() + timeout
        last = None
        while time.monotonic() < deadline:
            st, _, data = self.request("GET", "/api/task/status?id=" + tid)
            if st == 200:
                last = data
                if data.get("status") in ("done", "error", "cancelled"):
                    return data
            time.sleep(0.03)
        self.fail("任务未在超时内到达终态，最后状态：%r" % (last,))

    # ------------------------- ① 提交即回执 / 断开仍跑完 -------------------------
    def test_submit_returns_immediately_then_completes(self):
        gw = self.gateway(ok_responder)
        st, _, data = self.submit(gw.endpoint())
        self.assertEqual(st, 200)
        self.assertEqual(set(data), {"taskId", "status", "createdAt"})
        self.assertEqual(data["status"], "queued")
        self.assertRegex(data["taskId"], r"^task_[0-9a-f]{16}$")
        self.assertTrue(data["createdAt"].endswith("+08:00"))
        self.assertNotIn(self.api_key, json.dumps(data))
        # request() 每次用独立连接并在读完后关闭——即「客户端断开」。
        # 之后用全新连接查询，任务仍须跑完。
        tid = data["taskId"]
        done = self.wait_terminal(tid)
        self.assertEqual(done["status"], "done", done)
        self.assertEqual(done["result"], FULL_TEXT)

    def test_abrupt_socket_close_still_completes(self):
        """更强证据：POST 字节发出后立即半关闭 socket、不读回执，任务仍完成并落盘。"""
        gw = self.gateway(ok_responder)
        body = json.dumps(self.payload(gw.endpoint()), ensure_ascii=False).encode("utf-8")
        req = (
            "POST /api/task/submit HTTP/1.1\r\n"
            "Host: 127.0.0.1:%d\r\n" % self.server.server_port
            + "Origin: " + self.origin + "\r\n"
            + "Content-Type: application/json\r\n"
            + "X-Workspace-Token: " + self.token + "\r\n"
            + "Content-Length: %d\r\n" % len(body)
            + "Connection: close\r\n\r\n"
        ).encode("utf-8") + body
        s = socket.create_connection(("127.0.0.1", self.server.server_port), timeout=3)
        s.sendall(req)
        s.shutdown(socket.SHUT_WR)  # 不再读取回执，模拟页面关闭 / 客户端消失
        time.sleep(0.1)
        s.close()
        # 客户端已断开：通过台账找到任务，确认它仍被后台跑完
        tid = None
        deadline = time.monotonic() + 4
        while time.monotonic() < deadline:
            st, _, data = self.request("GET", "/api/task/list")
            if st == 200 and data.get("tasks"):
                tid = data["tasks"][0]["taskId"]
                break
            time.sleep(0.03)
        self.assertIsNotNone(tid, "断开后服务端仍应已入队任务")
        done = self.wait_terminal(tid)
        self.assertEqual(done["status"], "done", done)
        self.assertEqual(done["result"], FULL_TEXT)
        self.assertEqual(gw.count(), 1)
        self.assertTrue(list(self.result_dir.glob("*.json")))  # 断开不影响落盘

    # ------------------------- ② 进度可查 -------------------------
    def test_progress_phase_textlen_elapsed(self):
        gw = self.gateway(slow_responder, delay=0.1)
        st, _, data = self.submit(gw.endpoint())
        self.assertEqual(st, 200)
        tid = data["taskId"]
        phases, textlens = [], []
        deadline = time.monotonic() + 8
        final = None
        while time.monotonic() < deadline:
            sst, _, sd = self.request("GET", "/api/task/status?id=" + tid)
            self.assertEqual(sst, 200)
            phases.append(sd["phase"])
            textlens.append(sd["textLen"])
            if sd["status"] in ("done", "error", "cancelled"):
                final = sd
                break
            time.sleep(0.02)
        self.assertIsNotNone(final)
        self.assertEqual(final["status"], "done", final)
        self.assertEqual(final["result"], SLOW_FULL)
        self.assertGreater(final["elapsedMs"], 0)
        self.assertGreater(final["bytes"], 0)
        self.assertEqual(final["textLen"], len(SLOW_FULL))
        self.assertGreaterEqual(len(set(phases)), 2)          # phase 会变化
        self.assertEqual(textlens, sorted(textlens))          # textLen 非递减
        self.assertGreaterEqual(len(set(textlens)), 2)        # 观测到递增中间值

    # ------------------------- ③ 结果落盘 / 无密钥 -------------------------
    def test_result_file_beijing_microseconds_and_no_secret(self):
        gw = self.gateway(ok_responder)
        st, _, data = self.submit(gw.endpoint())
        self.assertEqual(st, 200)
        tid = data["taskId"]
        done = self.wait_terminal(tid)
        self.assertEqual(done["status"], "done", done)
        files = list(self.result_dir.glob("*.json"))
        self.assertEqual(len(files), 1)
        self.assertRegex(files[0].name,
                         r"^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}-\d{6}_"
                         + re.escape(tid[:8]) + r"\.json$")
        content = files[0].read_text("utf-8")
        for secret in (self.api_key, "Authorization", "Bearer", "apiKey"):
            self.assertNotIn(secret, content)
        self.assertNotIn("input", content)
        self.assertNotIn("instructions", content)
        rec = json.loads(content)
        self.assertEqual(set(rec), {"metadata", "result", "evidence"})
        self.assertEqual(rec["result"], FULL_TEXT)
        self.assertEqual(rec["evidence"], TASK_EVIDENCE)
        meta = rec["metadata"]
        self.assertTrue(meta["createdAt"].endswith("+08:00"))
        self.assertTrue(meta["finishedAt"].endswith("+08:00"))
        self.assertEqual(meta["taskId"], tid)
        # 任何响应里都不含密钥
        self.assertNotIn(self.api_key, json.dumps(done))
        self.assertNotIn(self.api_key, json.dumps(self.request("GET", "/api/task/list")[2]))

    def test_request_body_and_json_fallback(self):
        gw = self.gateway(ok_responder)
        st, _, data = self.submit(gw.endpoint())
        self.assertEqual(st, 200)
        self.assertEqual(self.wait_terminal(data["taskId"])["status"], "done")
        req = gw.requests[0]
        body = req["body"]
        self.assertEqual(req["headers"].get("authorization"), "Bearer " + self.api_key)
        self.assertEqual(req["headers"].get("content-type"), "application/json")
        self.assertEqual(body["model"], "fake-model")
        self.assertEqual(body["instructions"], self.payload(gw.endpoint())["instructions"])
        self.assertEqual(body["text"], {"format": {"type": "json_object"}})
        self.assertIs(body["stream"], True)
        self.assertEqual(body["max_output_tokens"], 2048)
        # input 不含 json → 给最后一条 user 追加一句
        self.assertTrue(body["input"][-1]["content"].endswith("\nRespond with a valid JSON object."))
        self.assertNotIn("apiKey", body)
        self.assertNotIn("Authorization", json.dumps(body))
        # input 含 json → 不追加
        st2, _, d2 = self.submit(gw.endpoint(), input=[{"role": "user", "content": "请输出 json 对象"}])
        self.assertEqual(st2, 200)
        self.wait_terminal(d2["taskId"])
        self.assertFalse(gw.requests[1]["body"]["input"][-1]["content"].endswith(
            "\nRespond with a valid JSON object."))

    # ------------------------- ④ 鉴权 / 校验拒绝 -------------------------
    def test_validation_rejects_bad_inputs(self):
        gw = self.gateway(ok_responder)
        good = self.payload(gw.endpoint())
        # 缺 token / 错 token / 跨 Origin / 缺 Origin / 跨站 Fetch / GET 无 token
        blocked = [
            self.request("POST", "/api/task/submit", good, add_token=False)[0],
            self.request("POST", "/api/task/submit", good, add_token=False,
                         headers={"X-Workspace-Token": "wrong"})[0],
            self.request("POST", "/api/task/submit", good,
                         headers={"Origin": "https://evil.invalid"})[0],
            self.request("POST", "/api/task/submit", good, add_origin=False)[0],
            self.request("POST", "/api/task/submit", good,
                         headers={"Sec-Fetch-Site": "cross-site"})[0],
            self.request("GET", "/api/task/status?id=" + "task_" + "0" * 16, add_token=False)[0],
            self.request("GET", "/api/task/list", add_token=False)[0],
        ]
        for st in blocked:
            self.assertEqual(st, 403, blocked)
        # 未知 POST 路由仍 404
        self.assertEqual(self.request("POST", "/api/task/bogus", good)[0], 404)
        self.assertEqual(self.request("POST", "/api/library/search", good)[0], 404)

        bad = []

        def mutate(key, value):
            x = dict(good)
            x[key] = value
            bad.append(x)

        mutate("evil", 1)                                   # 未知字段
        x = dict(good); x.pop("apiKey"); bad.append(x)      # 缺必填字段
        mutate("title", "字" * 121)                         # 超长 title
        mutate("endpoint", "https://x/" + "a" * 600)       # 超长 endpoint
        for ep in ("ftp://x/y",                            # 非 http/https
                   "https://u:p@host/v1/responses",        # 带用户名密码
                   "http://127.0.0.1:%d/api/task/submit" % self.server.server_port,  # 自调用本服务端口
                   "http://localhost:%d/v1/responses" % self.server.server_port,
                   "http://[::1]:%d/v1/responses" % self.server.server_port,
                   "https://x/\x01evil",                   # 控制字符
                   123):                                   # 非字符串
            mutate("endpoint", ep)
        mutate("stream", "yes")
        mutate("maxOutputTokens", -1)
        mutate("jsonMode", "x")
        mutate("stepId", "w99")
        mutate("input", [])
        mutate("input", [{"role": "user"}])
        for p in bad:
            self.assertEqual(self.request("POST", "/api/task/submit", p)[0], 400, p)
        # 错误 id
        self.assertEqual(self.request("GET", "/api/task/status?id=bogus")[0], 400)
        self.assertEqual(self.request("GET", "/api/task/status?id=task_0000000000000000")[0], 404)
        self.assertEqual(self.request("POST", "/api/task/cancel", {"id": "bad"})[0], 400)
        self.assertEqual(self.request("POST", "/api/task/cancel", {"id": "task_0000000000000000"})[0], 404)
        # 被拒请求都不应入队 / 不应触达网关
        self.assertEqual(gw.count(), 0)
        self.assertEqual(self.request("GET", "/api/task/list")[2]["tasks"], [])

    # ------------------------- ⑤ 500 重试 / 4xx 不重试 -------------------------
    def test_500_retry_eventually_succeeds(self):
        gw = self.gateway(flaky500_responder)
        st, _, data = self.submit(gw.endpoint())
        self.assertEqual(st, 200)
        done = self.wait_terminal(data["taskId"])
        self.assertEqual(done["status"], "done", done)
        self.assertEqual(done["result"], FULL_TEXT)
        self.assertEqual(done["attempt"], 3)
        self.assertEqual(gw.count(), 3)

    def test_500_always_fails_with_error_file(self):
        gw = self.gateway(always500_responder)
        st, _, data = self.submit(gw.endpoint())
        self.assertEqual(st, 200)
        err = self.wait_terminal(data["taskId"])
        self.assertEqual(err["status"], "error", err)
        self.assertEqual(err["attempt"], 3)
        self.assertEqual(err["result"], "")
        self.assertTrue(err["error"])
        self.assertEqual(gw.count(), 3)
        files = list(self.result_dir.glob("*.json"))
        self.assertEqual(len(files), 1)
        content = files[0].read_text("utf-8")
        for secret in (self.api_key, "Authorization", "Bearer", "apiKey"):
            self.assertNotIn(secret, content)
        self.assertNotIn("Traceback", content)
        self.assertNotIn("D:\\", content)
        self.assertNotIn("D:/", content)
        rec = json.loads(content)
        self.assertNotIn("result", rec)
        self.assertEqual(set(rec["error"]), {"category"})  # 只含错误分类

    def test_4xx_not_retried(self):
        gw = self.gateway(bad4xx_responder)
        st, _, data = self.submit(gw.endpoint())
        self.assertEqual(st, 200)
        err = self.wait_terminal(data["taskId"])
        self.assertEqual(err["status"], "error", err)
        self.assertEqual(err["attempt"], 1)
        self.assertIn("400", err["error"])
        self.assertEqual(gw.count(), 1)  # 只请求一次，未重试

    def test_timeout_retries(self):
        self.server.tasks.timeout = 0.5
        gw = self.gateway(delayed_ok)
        st, _, data = self.submit(gw.endpoint())
        self.assertEqual(st, 200)
        done = self.wait_terminal(data["taskId"], timeout=10)
        self.assertEqual(done["status"], "done", done)
        self.assertGreaterEqual(done["attempt"], 2)
        self.assertEqual(done["result"], FULL_TEXT)

    def test_sse_error_event_is_judged_and_retried(self):
        gw = self.gateway(sse_error_then_ok)
        st, _, data = self.submit(gw.endpoint())
        self.assertEqual(st, 200)
        done = self.wait_terminal(data["taskId"])
        self.assertEqual(done["status"], "done", done)
        self.assertEqual(done["attempt"], 3)
        self.assertEqual(gw.count(), 3)

    # ------------------------- ⑥ 取消任务 -------------------------
    def test_cancel_task(self):
        gw = self.gateway(slow_responder, delay=0.1)
        st, _, data = self.submit(gw.endpoint())
        self.assertEqual(st, 200)
        tid = data["taskId"]
        # 等到确实在跑且已收到部分输出
        deadline = time.monotonic() + 4
        running = False
        while time.monotonic() < deadline:
            sd = self.request("GET", "/api/task/status?id=" + tid)[2]
            if sd["status"] == "running" and sd["textLen"] > 0:
                running = True
                break
            time.sleep(0.02)
        self.assertTrue(running, "任务应已进入 running 且收到部分输出")
        st, _, res = self.request("POST", "/api/task/cancel", {"id": tid})
        self.assertEqual(st, 200)
        self.assertEqual(res["status"], "cancelled")
        self.assertEqual(res["phase"], "已取消")
        time.sleep(0.25)
        sd = self.request("GET", "/api/task/status?id=" + tid)[2]
        self.assertEqual(sd["status"], "cancelled")
        files = list(self.result_dir.glob("*.json")) if self.result_dir.exists() else []
        self.assertEqual(files, [], "取消不应产生结果文件")

    # ------------------------- status / list 契约 -------------------------
    def test_status_and_list_contract(self):
        gw = self.gateway(ok_responder)
        st, _, data = self.submit(gw.endpoint())
        self.assertEqual(st, 200)
        tid = data["taskId"]
        done = self.wait_terminal(tid)
        self.assertEqual(set(done), {
            "taskId", "status", "phase", "attempt", "elapsedMs", "bytes", "textLen",
            "result", "error", "title", "stepId", "createdAt", "updatedAt",
        })
        self.assertEqual(done["title"], "后台任务测试")
        self.assertEqual(done["stepId"], "w03")
        self.assertEqual(done["phase"], "已完成")
        self.assertGreater(done["elapsedMs"], 0)
        self.assertGreater(done["bytes"], 0)
        self.assertEqual(done["textLen"], len(FULL_TEXT))
        self.assertTrue(done["createdAt"].endswith("+08:00"))
        self.assertTrue(done["updatedAt"].endswith("+08:00"))
        lst = self.request("GET", "/api/task/list")[2]
        self.assertEqual(set(lst), {"tasks"})
        self.assertEqual(len(lst["tasks"]), 1)
        summary = lst["tasks"][0]
        self.assertEqual(summary["taskId"], tid)
        self.assertNotIn("result", summary)
        self.assertNotIn("error", summary)
        self.assertNotIn(self.api_key, json.dumps(lst))


if __name__ == "__main__":
    unittest.main(verbosity=2)
