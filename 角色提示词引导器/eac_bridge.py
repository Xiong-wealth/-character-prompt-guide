# -*- coding: utf-8 -*-
"""本机 EAC 受限预检桥接：不启动 EAC、不导入或渲染媒体。"""
import argparse
import hmac
import http.client
import json
import os
import secrets
import stat
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlsplit

HERE = Path(__file__).resolve().parent
WORKSPACE = HERE.parent
MEDIA_EXTENSIONS = frozenset({'.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi', '.wmv',
                              '.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg',
                              '.png', '.jpg', '.jpeg', '.webp', '.bmp'})
MAX_BODY = 16384


class BridgeError(Exception):
    def __init__(self, status, message):
        self.status, self.message = status, message
        super().__init__(message)


def no_links(path):
    path = Path(path).absolute()
    for part in (path, *path.parents):
        try:
            info = part.lstat()
        except FileNotFoundError:
            continue
        if stat.S_ISLNK(info.st_mode) or getattr(info, 'st_file_attributes', 0) & 0x400:
            raise BridgeError(403, '路径包含符号链接或 junction')


def check_path(workspace, raw):
    if not isinstance(raw, str) or not raw or len(raw) > 32768:
        raise BridgeError(400, '请输入工作区内素材的绝对路径')
    path = Path(raw)
    if not path.is_absolute() or '..' in path.parts:
        raise BridgeError(403, '仅接受工作区内绝对路径，禁止路径穿越')
    no_links(workspace)
    no_links(path)
    real = Path(os.path.realpath(path))
    try:
        real.relative_to(workspace)
    except ValueError:
        raise BridgeError(403, '素材不在工作区内')
    no_links(real)
    try:
        info = real.stat()
    except OSError:
        raise BridgeError(404, '素材不存在或无法访问')
    if not stat.S_ISREG(info.st_mode) or real.suffix.lower() not in MEDIA_EXTENSIONS:
        raise BridgeError(400, '仅允许选择工作区内的普通媒体文件')
    return real


def parse_origin(value):
    try:
        parsed = urlsplit(value)
        port = parsed.port
    except ValueError:
        raise BridgeError(400, 'Origin 格式无效')
    if (parsed.scheme != 'http' or parsed.hostname != '127.0.0.1' or not port
            or parsed.netloc != f'127.0.0.1:{port}' or parsed.path or parsed.query or parsed.fragment):
        raise BridgeError(400, 'Origin 必须是 http://127.0.0.1:端口')
    return value


def parse_eac(value):
    value = parse_origin(value)
    return int(urlsplit(value).port)


def strict_json(data):
    def pairs(items):
        result = {}
        for key, value in items:
            if key in result:
                raise BridgeError(400, 'JSON 含重复字段')
            result[key] = value
        return result
    try:
        return json.loads(data.decode('utf-8'), object_pairs_hook=pairs,
                          parse_constant=lambda _: (_ for _ in ()).throw(ValueError()))
    except (ValueError, UnicodeError, RecursionError):
        raise BridgeError(400, 'JSON 语法或编码无效')


class BridgeState:
    def __init__(self, workspace=WORKSPACE, eac_port=4173):
        raw_workspace = Path(workspace).absolute()
        no_links(raw_workspace)
        self.workspace = Path(os.path.realpath(raw_workspace))
        if not self.workspace.is_dir():
            raise BridgeError(400, '工作区不存在')
        self.eac_port = eac_port
        self.token = secrets.token_urlsafe(32)
        self.assets = {}
        self.lock = threading.RLock()

    def select(self, payload):
        if not isinstance(payload, dict) or set(payload) != {'path', 'confirm'} or payload['confirm'] is not True:
            raise BridgeError(400, '必须明确确认素材路径')
        path = check_path(self.workspace, payload['path'])
        with self.lock:
            if len(self.assets) >= 128:
                raise BridgeError(429, '素材登记数量已达上限')
            asset_id = secrets.token_urlsafe(24)
            self.assets[asset_id] = path
        return {'id': asset_id, 'name': path.name, 'path': str(path.relative_to(self.workspace)),
                'state': 'selected_only', 'imported': False}

    def list_assets(self):
        with self.lock:
            items = list(self.assets.items())
        result = []
        for asset_id, path in items:
            try:
                valid = check_path(self.workspace, str(path)) == path
            except BridgeError:
                valid = False
            result.append({'id': asset_id, 'name': path.name, 'path': str(path.relative_to(self.workspace)),
                           'state': 'selected_only' if valid else 'unavailable', 'imported': False})
        return result

    def status(self):
        # 只读取固定的 EAC 健康接口，不信任健康响应作为隔离或执行能力证明。
        result = {'bridge': 'ready', 'eac': 'unavailable', 'execution': 'blocked_not_ready',
                  'capabilities': {'selectWorkspaceAssets': True, 'import': False, 'project': False,
                                   'timeline': False, 'render': False, 'export': False,
                                   'startEac': False, 'stopEac': False},
                  'reason': '尚未验证 EAC 进程隔离、依赖缓存与时间线路径安全；不启动服务或执行剪辑。'}
        conn = http.client.HTTPConnection('127.0.0.1', self.eac_port, timeout=2)
        try:
            conn.request('GET', '/api/health', headers={'Accept': 'application/json', 'Connection': 'close'})
            response = conn.getresponse()
            body = response.read(16385)
            if response.status == 200 and len(body) <= 16384:
                health = strict_json(body)
                if isinstance(health, dict) and health.get('ok') is True and health.get('name') == 'EAC design world':
                    result['eac'] = 'health_response_only'
                    version = health.get('version')
                    if isinstance(version, str) and len(version) <= 80:
                        result['eacVersion'] = version
                else:
                    result['eac'] = 'unrecognized_service'
            else:
                result['eac'] = 'unrecognized_service'
        except (OSError, http.client.HTTPException, BridgeError, ValueError):
            pass
        finally:
            conn.close()
        return result


class BridgeServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False

    def __init__(self, state, port=0, ui_origins=()):
        self.state = state
        super().__init__(('127.0.0.1', port), Handler)
        self.origin = f'http://127.0.0.1:{self.server_port}'
        self.allowed_origins = {self.origin, *(parse_origin(origin) for origin in ui_origins)}


class Handler(BaseHTTPRequestHandler):
    server_version = 'EACBridge/1'

    def log_message(self, *_):
        pass

    def respond(self, status, value, origin=None, content_type='application/json; charset=utf-8'):
        raw = value if isinstance(value, bytes) else json.dumps(value, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(raw)))
        self.send_header('Cache-Control', 'no-store')
        self.send_header('X-Content-Type-Options', 'nosniff')
        self.send_header('X-Frame-Options', 'DENY')
        self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
        if origin in self.server.allowed_origins:
            self.send_header('Access-Control-Allow-Origin', origin)
            self.send_header('Vary', 'Origin')
        self.end_headers()
        self.wfile.write(raw)

    def check(self, require_token=True):
        if self.headers.get_all('Host') != [f'127.0.0.1:{self.server.server_port}']:
            raise BridgeError(403, 'Host 不匹配')
        origins = self.headers.get_all('Origin')
        if origins is None and self.command == 'GET' and self.headers.get('Sec-Fetch-Site') == 'same-origin':
            origins = [self.server.origin]
        if origins is None or len(origins) != 1 or origins[0] not in self.server.allowed_origins:
            raise BridgeError(403, 'Origin 不被允许')
        if self.headers.get('Sec-Fetch-Site') not in (None, 'same-origin', 'same-site', 'none'):
            raise BridgeError(403, '拒绝跨站请求')
        if require_token:
            tokens = self.headers.get_all('X-EAC-Bridge-Token')
            if tokens is None or len(tokens) != 1 or not hmac.compare_digest(tokens[0], self.server.state.token):
                raise BridgeError(403, '桥接鉴权失败')
        return origins[0]

    def read_body(self):
        if self.headers.get_all('Content-Type') != ['application/json']:
            raise BridgeError(415, '仅接受 application/json')
        lengths = self.headers.get_all('Content-Length')
        if self.headers.get_all('Transfer-Encoding') or not lengths or len(lengths) != 1 or not lengths[0].isascii() or not lengths[0].isdigit():
            raise BridgeError(400, '需要单一 Content-Length')
        size = int(lengths[0])
        if size > MAX_BODY:
            raise BridgeError(413, '请求体过大')
        data = self.rfile.read(size)
        if len(data) != size:
            raise BridgeError(400, '请求体不完整')
        return strict_json(data)

    def dispatch(self):
        origin = None
        self.connection.settimeout(5)
        try:
            # 仅白名单首页，不将文件系统映射为静态站点。
            if self.command == 'GET' and self.path == '/':
                if self.headers.get_all('Host') != [f'127.0.0.1:{self.server.server_port}']:
                    raise BridgeError(403, 'Host 不匹配')
                from build_eac_panel import document
                return self.respond(200, document().encode('utf-8'), content_type='text/html; charset=utf-8')
            config = self.command == 'GET' and self.path == '/api/eac/config'
            origin = self.check(require_token=not (config or self.command == 'OPTIONS'))
            if self.command == 'OPTIONS':
                if self.path not in ('/api/eac/config', '/api/eac/status', '/api/eac/assets'):
                    raise BridgeError(404, '接口不存在')
                self.send_response(204)
                self.send_header('Access-Control-Allow-Origin', origin)
                self.send_header('Access-Control-Allow-Methods', 'GET, POST')
                self.send_header('Access-Control-Allow-Headers', 'Content-Type, X-EAC-Bridge-Token')
                self.send_header('Vary', 'Origin')
                self.end_headers()
                return
            if config:
                return self.respond(200, {'token': self.server.state.token, 'apiVersion': 1}, origin)
            if self.path == '/api/eac/status' and self.command == 'GET':
                return self.respond(200, self.server.state.status(), origin)
            if self.path == '/api/eac/assets' and self.command == 'GET':
                return self.respond(200, {'assets': self.server.state.list_assets()}, origin)
            if self.path == '/api/eac/assets' and self.command == 'POST':
                return self.respond(201, self.server.state.select(self.read_body()), origin)
            raise BridgeError(404, '接口不存在或未获授权')
        except BridgeError as error:
            self.close_connection = True
            self.respond(error.status, {'error': error.message}, origin)
        except (OSError, ValueError, TypeError, http.client.HTTPException):
            self.close_connection = True
            self.respond(500, {'error': '本机桥接处理失败'}, origin)

    def do_GET(self):
        self.dispatch()

    def do_POST(self):
        self.dispatch()

    def do_OPTIONS(self):
        self.dispatch()


def main():
    parser = argparse.ArgumentParser(description='只读 EAC 健康检查与工作区素材登记桥接')
    parser.add_argument('--port', type=int, default=8777)
    parser.add_argument('--eac-url', default='http://127.0.0.1:4173')
    parser.add_argument('--ui-origin', action='append', default=[])
    args = parser.parse_args()
    state = BridgeState(WORKSPACE, parse_eac(args.eac_url))
    server = BridgeServer(state, args.port, args.ui_origin)
    print('桥接面板：' + server.origin, flush=True)
    print('仅状态与素材登记；不会启动 EAC 或执行剪辑。', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()
