# -*- coding: utf-8 -*-
"""
可选本地代理：让浏览器完全接触不到 LLM 密钥，同时绕开跨域限制。

用法（Windows PowerShell）：
    $env:LLM_API_KEY   = "sk-你的密钥"
    $env:LLM_BASE_URL  = "https://api.deepseek.com/v1"   # 或任意 OpenAI 兼容地址
    $env:LLM_MODEL     = "deepseek-chat"
    python proxy.py

然后在网页「AI 设置」里选「本地代理」，地址保持 http://127.0.0.1:8765。

只监听 127.0.0.1，不对外网开放；只转发 chat/completions 文本请求，
不会调用任何图像生成接口，也不会把密钥写进日志或响应。
"""
import json
import os
import sys
import urllib.request
import urllib.error
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = os.environ.get('LLM_PROXY_HOST', '127.0.0.1')
PORT = int(os.environ.get('LLM_PROXY_PORT', '8765'))
API_KEY = os.environ.get('LLM_API_KEY', '')
BASE_URL = os.environ.get('LLM_BASE_URL', 'https://api.openai.com/v1').rstrip('/')
MODEL = os.environ.get('LLM_MODEL', '')
ALLOW_MODEL_OVERRIDE = os.environ.get('LLM_ALLOW_MODEL_OVERRIDE', '') == '1'
TIMEOUT = int(os.environ.get('LLM_TIMEOUT', '300'))


class Handler(BaseHTTPRequestHandler):
    server_version = 'FlovaPromptProxy/1.0'

    def _cors(self):
        # file:// 页面的 Origin 为 null；不携带凭据，通配符足够。
        self.send_header('Access-Control-Allow-Origin', '*')
        self.send_header('Access-Control-Allow-Headers', 'Content-Type')
        self.send_header('Access-Control-Allow-Methods', 'POST, OPTIONS')
        self.send_header('Access-Control-Max-Age', '600')

    def _json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        if self.path.rstrip('/') in ('', '/health'):
            self._json(200, {'ok': True, 'proxy': 'flova-prompt',
                             'model_configured': bool(MODEL),
                             'key_configured': bool(API_KEY),
                             'note': 'POST /chat/completions to forward a text request'})
        else:
            self._json(404, {'error': 'not found'})

    def do_POST(self):
        if self.path.rstrip('/') != '/chat/completions':
            self._json(404, {'error': 'only /chat/completions is supported'})
            return
        if not API_KEY:
            self._json(500, {'error': {'message': 'LLM_API_KEY 未设置，请先在启动代理的终端里配置环境变量'}})
            return
        try:
            n = int(self.headers.get('Content-Length', '0'))
            payload = json.loads(self.rfile.read(n).decode('utf-8'))
        except Exception as e:
            self._json(400, {'error': {'message': '请求体不是合法 JSON：%s' % e}})
            return
        if MODEL and not ALLOW_MODEL_OVERRIDE:
            payload['model'] = MODEL
        if not payload.get('model'):
            self._json(400, {'error': {'message': '缺少 model：请设置 LLM_MODEL 或开启 LLM_ALLOW_MODEL_OVERRIDE=1'}})
            return
        req = urllib.request.Request(
            BASE_URL + '/chat/completions',
            data=json.dumps(payload, ensure_ascii=False).encode('utf-8'),
            headers={'Content-Type': 'application/json',
                     'Authorization': 'Bearer ' + API_KEY},
            method='POST')
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                raw = r.read()
                status = r.status
        except urllib.error.HTTPError as e:
            raw, status = e.read(), e.code
        except Exception as e:
            self._json(502, {'error': {'message': '上游请求失败：%s' % e}})
            return
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(raw)))
        self._cors()
        self.end_headers()
        self.wfile.write(raw)
        print('[%s] %s bytes -> model=%s' % (status, len(raw), payload.get('model')), flush=True)

    def log_message(self, fmt, *args):
        # 不记录请求头，避免密钥泄漏到终端日志。
        print('[proxy] ' + (fmt % args), flush=True)


def main():
    if not API_KEY:
        print('警告：LLM_API_KEY 未设置。请先配置后再启动。', file=sys.stderr)
    print('Flova 提示词代理已启动：http://%s:%d' % (HOST, PORT))
    print('上游：%s  模型：%s（由本代理指定）' % (BASE_URL, MODEL or '<前端指定>'))
    print('密钥：%s' % ('已配置（不会传给浏览器）' if API_KEY else '未配置'))
    print('按 Ctrl+C 停止。')
    ThreadingHTTPServer((HOST, PORT), Handler).serve_forever()


if __name__ == '__main__':
    try:
        main()
    except KeyboardInterrupt:
        print('\n已停止。')
