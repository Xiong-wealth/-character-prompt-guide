# -*- coding: utf-8 -*-
"""仅用工作区内临时文件与 mock HTTP 服务验证桥接。"""
import http.client
import json
import os
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

from eac_bridge import BridgeError, BridgeServer, BridgeState, WORKSPACE, check_path, parse_eac


class MockHandler(BaseHTTPRequestHandler):
    calls = []
    def log_message(self, *_):
        pass
    def do_GET(self):
        self.calls.append(self.path)
        data = json.dumps({'ok': True, 'name': 'EAC design world', 'version': 'mock'}).encode()
        self.send_response(200)
        self.send_header('Content-Length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class BridgeTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.mock = ThreadingHTTPServer(('127.0.0.1', 0), MockHandler)
        cls.mock_thread = threading.Thread(target=cls.mock.serve_forever, daemon=True)
        cls.mock_thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.mock.shutdown()
        cls.mock.server_close()
        cls.mock_thread.join()

    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='.eac-test-', dir=WORKSPACE)
        self.workspace = Path(self.temp.name)
        self.media = self.workspace / 'fake.mp4'
        self.media.write_bytes(b'not-a-video')
        self.state = BridgeState(self.workspace, self.mock.server_port)
        self.server = BridgeServer(self.state, 0)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()
        self.origin = self.server.origin
        self.token = self.state.token
        MockHandler.calls.clear()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        self.thread.join()
        self.temp.cleanup()

    def request(self, method, route, body=None, headers=None, use_origin=True):
        conn = http.client.HTTPConnection('127.0.0.1', self.server.server_port, timeout=3)
        values = {'X-EAC-Bridge-Token': self.token}
        if use_origin:
            values['Origin'] = self.origin
        if body is not None:
            values['Content-Type'] = 'application/json'
            body = json.dumps(body).encode()
        values.update(headers or {})
        conn.request(method, route, body, values)
        response = conn.getresponse()
        raw = response.read()
        status, result_headers = response.status, dict(response.getheaders())
        conn.close()
        return status, result_headers, raw

    def test_mock_health_is_only_health_not_execution(self):
        status, _, raw = self.request('GET', '/api/eac/status')
        data = json.loads(raw)
        self.assertEqual(status, 200)
        self.assertEqual(data['eac'], 'health_response_only')
        self.assertEqual(data['execution'], 'blocked_not_ready')
        self.assertFalse(data['capabilities']['render'])
        self.assertEqual(MockHandler.calls, ['/api/health'])

    def test_selection_is_explicit_and_never_imported(self):
        for body in ({'path': str(self.media)}, {'path': str(self.media), 'confirm': False},
                     {'path': str(self.media), 'confirm': True, 'extra': 1}):
            self.assertEqual(self.request('POST', '/api/eac/assets', body)[0], 400)
        status, _, raw = self.request('POST', '/api/eac/assets', {'path': str(self.media), 'confirm': True})
        self.assertEqual(status, 201)
        self.assertFalse(json.loads(raw)['imported'])
        self.assertEqual(json.loads(self.request('GET', '/api/eac/assets')[2])['assets'][0]['path'], 'fake.mp4')
        self.assertEqual(self.media.read_bytes(), b'not-a-video')
        self.assertEqual(MockHandler.calls, [])

    def test_origin_host_token_and_allowlist(self):
        for headers in ({'Origin': 'http://evil.invalid'}, {'Origin': 'null'}, {'Host': 'evil.invalid'},
                        {'X-EAC-Bridge-Token': 'wrong'}, {'Sec-Fetch-Site': 'cross-site'}):
            self.assertEqual(self.request('GET', '/api/eac/status', headers=headers)[0], 403)
        self.assertEqual(self.request('GET', '/api/eac/status', use_origin=False)[0], 403)
        self.assertEqual(self.request('GET', '/api/eac/config', use_origin=False)[0], 403)
        self.assertEqual(self.request('GET', '/api/eac/config', headers={'Sec-Fetch-Site': 'same-origin'}, use_origin=False)[0], 200)
        for path in ('/api/projects', '/api/eac/render', '/api/eac/status?x=1', '/%2e%2e/eac_bridge.py'):
            self.assertEqual(self.request('GET', path)[0], 404)
        self.assertEqual(self.request('POST', '/api/eac/render', {'confirm': True})[0], 404)
        self.assertEqual(MockHandler.calls, [])

    def test_path_boundaries_and_symlink(self):
        for path in (str(self.workspace / '..' / 'fake.mp4'), str(WORKSPACE.parent / 'outside.mp4'), 'fake.mp4'):
            with self.assertRaises(BridgeError):
                check_path(self.state.workspace, path)
        text = self.workspace / 'not-media.txt'
        text.write_text('test')
        with self.assertRaises(BridgeError):
            check_path(self.state.workspace, str(text))
        link = self.workspace / 'link.mp4'
        try:
            link.symlink_to(self.media)
        except OSError:
            with patch('eac_bridge.stat.S_ISLNK', return_value=True):
                with self.assertRaises(BridgeError):
                    check_path(self.state.workspace, str(self.media))
        else:
            with self.assertRaises(BridgeError):
                check_path(self.state.workspace, str(link))
            link.unlink()

    def test_reject_non_loopback_upstream(self):
        for url in ('http://localhost:4173', 'http://127.0.0.1:4173/api', 'http://127.0.0.1:4173?x=1', 'https://127.0.0.1:4173', 'http://example.com:4173'):
            with self.assertRaises(BridgeError):
                parse_eac(url)

    def test_page_and_cross_origin_preflight(self):
        status, _, page = self.request('GET', '/', use_origin=False)
        self.assertEqual(status, 200)
        self.assertIn('eac-panel'.encode(), page)
        status, headers, _ = self.request('OPTIONS', '/api/eac/assets')
        self.assertEqual(status, 204)
        self.assertEqual(headers['Access-Control-Allow-Origin'], self.origin)
        self.assertEqual(self.request('OPTIONS', '/api/eac/render')[0], 404)

    def test_asset_revalidated_and_token_per_server(self):
        self.state.select({'path': str(self.media), 'confirm': True})
        self.media.unlink()
        self.assertEqual(self.state.list_assets()[0]['state'], 'unavailable')
        self.assertNotEqual(self.state.token, BridgeState(self.workspace).token)


if __name__ == '__main__':
    unittest.main(verbosity=2)
