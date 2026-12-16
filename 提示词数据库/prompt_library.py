#!/usr/bin/env python3
"""本地提示词数据归档与只读检索；仅抓取公开 JSON，不执行语料或下载媒体。"""
from __future__ import annotations

import argparse
from contextlib import closing
import hashlib
import json
import re
import sqlite3
import sys
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote, urlparse

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent
SKILL = PROJECT / 'Flova-Skill-知识库/02-Skill正文/skills/03-Seedance 2.5 提示词助手.md'
# 已入库记录的稳定来源标识：知识库可按功能重排物理目录，但不得改变既有记录哈希与快照身份。
SEEDANCE_SOURCE_LABEL = 'Flova-Skill-知识库/02-Skill正文/skills/03-Seedance 2.5 提示词助手.md'
DEFAULT_DB = ROOT / 'prompts.sqlite3'
# 本地全量库（907 条，不入公开仓库）优先；仓库内只带 31 条白名单版 prompts.sqlite3。
_FULL_DB = ROOT / 'prompts.full.sqlite3'
if _FULL_DB.exists():
    DEFAULT_DB = _FULL_DB
CATALOG_URLS = (
    'https://liyichao0215-pixel.github.io/minimax-h3-prompts/data/catalog.json',
    'https://raw.githubusercontent.com/liyichao0215-pixel/minimax-h3-prompts/main/dist/data/catalog.json',
    'https://raw.githubusercontent.com/BeatAPI/awesome-minimax-h3-prompts/main/prompts/catalog.json',
)
SEEDANCE_SITE = 'https://liyichao0215-pixel.github.io/seedance-2-5-prompts/'
SEEDANCE_CATALOG_URLS = (SEEDANCE_SITE + 'data/catalog.json',)
SITE = 'https://liyichao0215-pixel.github.io/minimax-h3-prompts/'
UPSTREAM = 'https://github.com/BeatAPI/awesome-minimax-h3-prompts'
LICENSE_NOTE = '第三方数据版权及许可未知；公开可读取不等于获准转载、改编或商用，使用前须另行核实。'
EVIDENCE = {
    'catalog_text_obtained': True,
    'source_post_independently_verified': False,
    'original_input_assets_obtained': False,
    'result_media_downloaded': False,
    'result_video_watched_in_full': False,
    'independently_reproduced': False,
    'note': '来源标签是原库声明，不是本工具的独立验证；结果视频、封面、素材标签均不等于原始输入。',
}
# 仅收录已经人工核对的明确填写示例与模板；不扫描并收录任意代码围栏。
# 行号用于源文件变更检测，首行核对失败即停止，不把变更后的规则块误当案例。
SEED_BLOCKS = (
    ('example', 'SD25-E001', 'potter-vase', '基础生成：陶艺师拉坯', 'generation', 271, 274, '一名年轻陶艺师'),
    ('example', 'SD25-E002', 'wood-chair-repair', '参考素材生成：修复旧木椅', 'generation', 309, 324, '【生成目标】'),
    ('example', 'SD25-E003', 'observatory-data-handoff', '多素材：观测站数据交接', 'multi-reference', 396, 420, '【人物】'),
    ('example', 'SD25-E004', 'patrol-vehicle-edit', '视频编辑：巡逻车替换运动槽位', 'editing', 511, 524, '【编辑目标】'),
    ('example', 'SD25-E005', 'gardener-basket-extension', '向后延长：园丁放置花篮', 'extension', 593, 602, '@视频1是需要向后延长的原视频。'),
    ('example', 'SD25-E006', 'cake-keyframes', '首尾帧：蛋糕装饰', 'keyframes', 665, 673, '@图片1作为首帧。'),
    ('example', 'SD25-E007', 'returned-letter-emotion', '情绪：退信后的强装平静', 'emotion', 769, 772, '整体情绪从克制的期待'),
    ('example', 'SD25-E008', 'humidifier-process', '产品流程：桌面加湿器', 'product-process', 825, 827, '阶段一：开始时桌面加湿器'),
    ('example', 'SD25-E009', 'barista-pourover-handoff', '完整输入到输出：咖啡师手冲交接', 'generation', 873, 884, '【生成目标】'),
    ('template', 'SD25-T001', 'basic-generation', '基础生成模板', 'generation', 260, 263, '<主体>在'),
    ('template', 'SD25-T002', 'reference-generation', '带参考素材生成模板', 'generation', 280, 301, '【生成目标】'),
    ('template', 'SD25-T003', 'reference-type-groups', '多素材类型分组模块模板', 'multi-reference', 342, 357, '【人物】'),
    ('template', 'SD25-T004', 'subject-scene-activation', '主体设定与分场景调用模块模板', 'multi-reference', 363, 378, '【主体设定：人物A】'),
    ('template', 'SD25-T005', 'long-video-phases', '长视频阶段模块模板', 'timeline', 434, 446, '【阶段一】'),
    ('template', 'SD25-T006', 'explicit-time-ranges', '显式数字时间段模块模板', 'timeline', 462, 464, '0-5秒：'),
    ('template', 'SD25-T007', 'video-editing', '视频编辑模板', 'editing', 488, 503, '【编辑目标】'),
    ('template', 'SD25-T008', 'audio-editing', '声音编辑模板', 'audio-editing', 547, 560, '【编辑目标】'),
    ('template', 'SD25-T009', 'extend-backward', '向后延长模板', 'extension', 580, 587, '@视频1是需要向后延长的原视频。'),
    ('template', 'SD25-T010', 'extend-forward', '向前延长模板', 'extension', 612, 620, '@视频1是需要向前延长的原视频。'),
    ('template', 'SD25-T011', 'first-frame', '首帧加其他参考模板', 'keyframes', 638, 644, '@图片1作为首帧。'),
    ('template', 'SD25-T012', 'first-last-frames', '首尾帧加其他参考模板', 'keyframes', 650, 659, '@图片1作为首帧。'),
    ('template', 'SD25-T013', 'ordered-keyframes', '多关键帧顺序控制模板', 'keyframes', 683, 693, '以@图片1至@图片N'),
    ('template', 'SD25-T014', 'grid-storyboard', '宫格分镜与故事板模板', 'storyboard', 701, 710, '@图片1提供'),
    ('template', 'SD25-T015', 'coarse-blockout', '粗粒度白模模板', 'blockout', 725, 733, '@视频1是粗粒度白模参考'),
    ('template', 'SD25-T016', 'detailed-blockout', '细粒度白模模板', 'blockout', 739, 744, '@视频1是细粒度白模参考'),
    ('template', 'SD25-T017', 'observable-emotion', '情绪可观察表现模块模板', 'emotion', 760, 763, '整体情绪从<'),
    ('template', 'SD25-T018', 'product-process', '产品实体流程模块模板', 'product-process', 817, 819, '阶段一：开始时<'),
)


def now():
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def dumps(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def sha(value):
    return hashlib.sha256(value.encode('utf-8') if isinstance(value, str) else value).hexdigest()


def write_json(path, value):
    path = Path(path)
    if not path.parent.is_dir():
        raise ValueError(f'输出父目录不存在：{path.parent}')
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def child_dir(parent, name):
    parent = Path(parent)
    if not parent.is_dir():
        raise ValueError(f'父目录不存在：{parent}')
    result = parent / name
    result.mkdir(exist_ok=True)
    return result


def connect(path=DEFAULT_DB):
    path = Path(path)
    if not path.parent.is_dir():
        raise ValueError(f'数据库父目录不存在：{path.parent}')
    db = sqlite3.connect(path)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA foreign_keys=ON')
    return db


def init_schema(db, enable_fts=True):
    db.executescript('''
    CREATE TABLE IF NOT EXISTS sources (
        id TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        source_kind TEXT NOT NULL,
        source_url TEXT NOT NULL,
        fetched_at TEXT NOT NULL,
        last_fetched_at TEXT NOT NULL,
        source_commit TEXT,
        commit_status TEXT NOT NULL,
        source_updated_at TEXT,
        captured_on TEXT,
        snapshot_path TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        original_json TEXT NOT NULL,
        metadata_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS prompts (
        id TEXT PRIMARY KEY,
        model TEXT NOT NULL,
        record_kind TEXT NOT NULL CHECK(record_kind IN ('case','example','template')),
        source_id TEXT NOT NULL REFERENCES sources(id),
        code TEXT,
        slug TEXT NOT NULL,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        category TEXT NOT NULL,
        mode TEXT NOT NULL,
        prompt TEXT NOT NULL CHECK(length(trim(prompt))>0),
        original_json TEXT NOT NULL,
        source_url TEXT NOT NULL,
        detail_url TEXT NOT NULL,
        media_metadata_json TEXT NOT NULL,
        hash TEXT NOT NULL,
        prompt_sha256 TEXT NOT NULL,
        provenance_json TEXT NOT NULL,
        search_text TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 1
    );
    CREATE INDEX IF NOT EXISTS idx_sources_model ON sources(model);
    CREATE INDEX IF NOT EXISTS idx_sources_model_kind ON sources(model,source_kind);
    CREATE INDEX IF NOT EXISTS idx_prompts_model_kind_active ON prompts(model,record_kind,active);
    CREATE INDEX IF NOT EXISTS idx_prompts_model ON prompts(model);
    CREATE INDEX IF NOT EXISTS idx_prompts_category ON prompts(category);
    CREATE INDEX IF NOT EXISTS idx_prompts_code ON prompts(code);
    CREATE INDEX IF NOT EXISTS idx_prompts_slug ON prompts(slug);
    CREATE INDEX IF NOT EXISTS idx_prompts_source_id ON prompts(source_id);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_prompts_model_slug ON prompts(model,slug);
    CREATE UNIQUE INDEX IF NOT EXISTS ux_prompts_active_model_code
        ON prompts(model,code) WHERE active=1 AND code IS NOT NULL AND code!='';
    ''')
    if not enable_fts or fts_available(db):
        return
    try:
        db.execute("CREATE VIRTUAL TABLE prompts_fts USING fts5(search_text,content='prompts',content_rowid='rowid',tokenize='trigram')")
    except sqlite3.OperationalError as exc:
        if 'no such module' in str(exc) or 'tokenizer' in str(exc):
            return
        raise
    db.executescript('''
    CREATE TRIGGER prompts_ai AFTER INSERT ON prompts BEGIN
      INSERT INTO prompts_fts(rowid,search_text) VALUES(new.rowid,new.search_text);
    END;
    CREATE TRIGGER prompts_ad AFTER DELETE ON prompts BEGIN
      INSERT INTO prompts_fts(prompts_fts,rowid,search_text) VALUES('delete',old.rowid,old.search_text);
    END;
    CREATE TRIGGER prompts_au AFTER UPDATE ON prompts BEGIN
      INSERT INTO prompts_fts(prompts_fts,rowid,search_text) VALUES('delete',old.rowid,old.search_text);
      INSERT INTO prompts_fts(rowid,search_text) VALUES(new.rowid,new.search_text);
    END;
    INSERT INTO prompts_fts(prompts_fts) VALUES('rebuild');
    ''')


def fts_available(db):
    return db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='prompts_fts'").fetchone() is not None


def model_name(value):
    aliases = {'minimax': 'minimax-h3', 'h3': 'minimax-h3', 'minimax h3': 'minimax-h3',
               'seedance': 'seedance-2.5', 'seedance 2.5': 'seedance-2.5', 'seedance2.5': 'seedance-2.5'}
    return aliases.get(value.lower(), value.lower())


def flatten(value):
    if isinstance(value, dict):
        return '\n'.join(flatten(x) for x in value.values())
    if isinstance(value, list):
        return '\n'.join(flatten(x) for x in value)
    return '' if value is None else str(value)


def make_record(model, kind, source, raw, provenance, detail_url=None):
    slug = raw['slug']
    title = raw.get('title', slug)
    description = raw.get('description', '')
    post = raw.get('source', {})
    post_url = post.get('url') if isinstance(post, dict) else None
    return {
        'id': f'{model}:{slug}', 'model': model, 'record_kind': kind, 'source_id': source['id'],
        'code': raw.get('code'), 'slug': slug, 'title': dumps(title), 'description': dumps(description),
        'category': raw.get('category') or 'uncategorized', 'mode': raw.get('mode') or 'unspecified',
        'prompt': raw['prompt'], 'original_json': dumps(raw),
        'source_url': post_url or source['source_url'], 'detail_url': detail_url or source['source_url'],
        'media_metadata_json': dumps({k: raw[k] for k in (
            'video', 'thumbnail', 'duration', 'aspectRatio', 'ingredients', 'outputStatus',
            'promptVisibility', 'promptSourceUrls') if k in raw}),
        'hash': sha(dumps(raw)), 'prompt_sha256': sha(raw['prompt']),
        'provenance_json': dumps(provenance),
        'search_text': '\n'.join((raw.get('code') or '', slug, flatten(title), flatten(description),
                                  raw.get('category') or '', flatten(raw.get('ingredients')), raw['prompt'])),
        'active': 1,
    }


def save_records(db, source, records):
    if not records:
        raise ValueError('没有有效记录，不替换现有模型数据')
    with db:
        keys = tuple(source)
        db.execute(f"INSERT INTO sources ({','.join(keys)}) VALUES ({','.join('?' for _ in keys)}) "
                   'ON CONFLICT(id) DO UPDATE SET last_fetched_at=excluded.last_fetched_at', tuple(source.values()))
        # 同一模型的公开案例和本地模板独立刷新，历史来源及原词仍可追溯。
        db.execute('UPDATE prompts SET active=0 WHERE model=? AND source_id IN '
                   '(SELECT id FROM sources WHERE model=? AND source_kind=?)',
                   (source['model'], source['model'], source['source_kind']))
        for record in records:
            collision = db.execute('SELECT s.source_kind FROM prompts p JOIN sources s ON s.id=p.source_id '
                                   'WHERE p.id=?', (record['id'],)).fetchone()
            if collision and collision['source_kind'] != source['source_kind']:
                raise ValueError(f"跨来源稳定 ID 冲突，不覆盖旧记录：{record['id']}")
        for record in records:
            keys = tuple(record)
            update = ','.join(f'{k}=excluded.{k}' for k in keys if k != 'id')
            db.execute(f"INSERT INTO prompts ({','.join(keys)}) VALUES ({','.join('?' for _ in keys)}) "
                       f'ON CONFLICT(id) DO UPDATE SET {update}', tuple(record.values()))


def validate_catalog(data):
    if not isinstance(data, dict):
        raise ValueError('目录顶层必须为对象')
    upstream = 'items' not in data
    items = data.get('prompts' if upstream else 'items')
    if not isinstance(items, list) or not items:
        raise ValueError('缺少非空 items/prompts 数组')
    valid, rejected, slugs, codes = [], [], set(), set()
    for i, raw in enumerate(items):
        reason = None
        if not isinstance(raw, dict):
            reason = '记录不是对象'
        elif not isinstance(raw.get('slug'), str) or not raw['slug'].strip():
            reason = 'slug 缺失'
        elif not isinstance(raw.get('prompt'), str) or not raw['prompt'].strip():
            reason = '完整 prompt 缺失'
        elif raw['slug'] in slugs:
            reason = 'slug 重复'
        elif raw.get('code') is not None and not isinstance(raw['code'], str):
            reason = 'code 类型异常'
        elif raw.get('code') and raw['code'] in codes:
            reason = 'code 重复'
        elif any(raw.get(k) is not None and not isinstance(raw[k], str) for k in ('category', 'mode')):
            reason = '分类或模式类型异常'
        if reason:
            rejected.append({'index': i, 'reason': reason})
            continue
        slugs.add(raw['slug'])
        if raw.get('code'):
            codes.add(raw['code'])
        valid.append(raw)
    if not valid:
        raise ValueError('目录没有有效的完整 prompt')
    return valid, rejected, upstream


def fetch_json(url, timeout=45):
    request = urllib.request.Request(url, headers={'Accept': 'application/json', 'User-Agent': 'LocalPromptLibrary/1.0'})
    with urllib.request.urlopen(request, timeout=timeout) as response:
        if urlparse(response.url).scheme != 'https':
            raise ValueError('拒绝非 HTTPS 响应')
        body = response.read(32 * 1024 * 1024 + 1)
        if len(body) > 32 * 1024 * 1024:
            raise ValueError('JSON 超过 32MiB 限制')
        data = json.loads(body)
        headers = {k: response.headers.get(k) for k in ('Content-Type', 'ETag', 'Last-Modified')}
        return body, data, {'requested_url': url, 'resolved_url': response.url, 'headers': headers, 'fetched_at': now()}


def fetch_catalog():
    errors = []
    for url in CATALOG_URLS:
        try:
            commit = None
            commit_status = 'catalog-declared-not-independently-verified'
            target = url
            if url == CATALOG_URLS[-1]:
                try:
                    _, revision, _ = fetch_json('https://api.github.com/repos/BeatAPI/awesome-minimax-h3-prompts/commits/main')
                    commit = revision['sha']
                    if not re.fullmatch('[0-9a-f]{40}', commit):
                        raise ValueError('上游 commit 非法')
                    target = f'https://raw.githubusercontent.com/BeatAPI/awesome-minimax-h3-prompts/{commit}/prompts/catalog.json'
                    commit_status = 'resolved-via-github-api-and-fetch-pinned'
                except (OSError, ValueError, KeyError, TypeError) as exc:
                    commit = None
                    commit_status = 'unavailable-unpinned-main'
                    errors.append({'stage': 'resolve-upstream-commit', 'error': str(exc)})
            body, data, metadata = fetch_json(target)
            validate_catalog(data)
            metadata.update({'fallback_errors': errors, 'resolved_commit': commit, 'commit_status': commit_status})
            return body, data, metadata
        except (OSError, ValueError, TypeError) as exc:
            errors.append({'url': url, 'error': str(exc)})
    return None, None, {'fetched_at': now(), 'fallback_errors': errors, 'status': 'network-unavailable-or-invalid-json'}


def fetch_seedance_catalog():
    url = SEEDANCE_CATALOG_URLS[0]
    try:
        body, data, metadata = fetch_json(url)
        validate_catalog(data)
        metadata['commit_status'] = 'catalog-declared-not-independently-verified'
        return body, data, metadata
    except (OSError, ValueError, TypeError) as exc:
        return None, None, {'fetched_at': now(), 'status': 'network-unavailable-or-invalid-json',
                            'fallback_errors': [{'url': url, 'error': str(exc)}]}


def import_minimax(db, body, data, metadata):
    return import_public_catalog(db, body, data, metadata)


def import_seedance_catalog(db, body, data, metadata):
    return import_public_catalog(db, body, data, metadata, 'seedance-2.5')


def import_public_catalog(db, body, data, metadata, model='minimax-h3'):
    if model not in ('minimax-h3', 'seedance-2.5'):
        raise ValueError('不支持的公开目录模型')
    if json.loads(body) != data:
        raise ValueError('原始快照与解析数据不一致')
    valid, rejected, upstream = validate_catalog(data)
    if model == 'seedance-2.5':
        if rejected:
            raise ValueError('Seedance 全量目录存在无效或重复记录，不停用现有案例')
        categories = data.get('categories', [])
        declared = {x['key']: x['count'] for x in categories if 'count' in x}
        actual = {key: sum(x.get('category') == key for x in valid) for key in declared}
        if declared and (declared != actual or sum(declared.values()) != len(valid)):
            raise ValueError('Seedance 目录分类声明数量与实际完整记录不一致')
    site = SEEDANCE_SITE if model == 'seedance-2.5' else SITE
    upstream_url = data.get('sourceRepository') if model == 'seedance-2.5' else UPSTREAM
    prefix = 'seedance-public' if model == 'seedance-2.5' else 'minimax'
    digest = sha(body)
    snapshots = child_dir(ROOT, 'snapshots')
    snapshot = snapshots / f'{prefix}-{digest}.json'
    if not snapshot.exists():
        snapshot.write_bytes(body)
    origin = metadata['requested_url']
    source_id = 'source:' + sha(origin + '\n' + digest)
    timestamp = metadata.get('fetched_at', now())
    commit = data.get('sourceCommit') or metadata.get('resolved_commit')
    source_meta = dict(metadata, validation={'accepted': len(valid), 'rejected': rejected},
                       declared_metadata={k: v for k, v in data.items() if k not in ('items', 'prompts')})
    source = {
        'id': source_id, 'model': model, 'source_kind': 'public-json', 'source_url': origin,
        'fetched_at': timestamp, 'last_fetched_at': timestamp, 'source_commit': commit,
        'commit_status': metadata.get('commit_status', 'catalog-declared-not-independently-verified') if commit else 'unavailable',
        'source_updated_at': data.get('sourceUpdatedAt') or data.get('updatedAt'),
        'captured_on': data.get('capturedOn'), 'snapshot_path': snapshot.relative_to(ROOT).as_posix(),
        'sha256': digest, 'original_json': dumps(data), 'metadata_json': dumps(source_meta),
    }
    records = []
    for raw in valid:
        slug, code = raw['slug'], raw.get('code')
        if code and not upstream:
            detail = site + '?lang=zh#' + quote(code, safe='')
        else:
            revision = commit or 'main'
            detail = upstream_url + '/blob/' + quote(revision, safe='') + '/prompts/' + quote(slug, safe='') + '.json'
        provenance = {
            'type': 'public-catalog', 'catalog_url': origin, 'source_id': source_id,
            'source_commit': commit, 'commit_status': source['commit_status'],
            'catalog_captured_on': source['captured_on'], 'source_updated_at': source['source_updated_at'],
            'fetched_at': timestamp, 'snapshot_sha256': digest,
            'snapshot_path': source['snapshot_path'],
            'record_locator': {'array': 'prompts' if upstream else 'items', 'slug': slug, 'code': code},
            'evidence': EVIDENCE, 'copyright': LICENSE_NOTE,
        }
        records.append(make_record(model, 'case', source, raw, provenance, detail))
    save_records(db, source, records)
    write_json(snapshots / f'{prefix}-{digest}.metadata.json', dict(source_meta, source_id=source_id, sha256=digest))
    return {'accepted': len(records), 'rejected': rejected, 'source_id': source_id,
            'model': model, 'source_url': origin, 'fetched_at': timestamp,
            'source_commit': commit, 'commit_status': source['commit_status'],
            'source_updated_at': source['source_updated_at'], 'captured_on': source['captured_on'],
            'snapshot_path': source['snapshot_path'], 'sha256': digest,
            'categories': {key: sum(r['category'] == key for r in records)
                           for key in sorted({r['category'] for r in records})}}


def import_seedance(db, path=SKILL):
    path = Path(path).resolve()
    body = path.read_bytes()
    text = body.decode('utf-8-sig')
    lines = text.splitlines(keepends=True)
    digest = sha(body)
    if path == SKILL.resolve():
        relative = SEEDANCE_SOURCE_LABEL
    elif path.is_relative_to(PROJECT):
        relative = path.relative_to(PROJECT).as_posix()
    else:
        relative = path.name
    snapshot_data = {'source_file': relative, 'sha256': digest, 'encoding': 'utf-8-sig', 'content': text}
    snapshots = child_dir(ROOT, 'snapshots')
    snapshot = snapshots / f'seedance-skill-{digest}.json'
    if not snapshot.exists():
        write_json(snapshot, snapshot_data)
    timestamp = now()
    source_id = 'source:' + sha(relative + '\n' + digest)
    source = {
        'id': source_id, 'model': 'seedance-2.5', 'source_kind': 'local-skill', 'source_url': path.as_uri(),
        'fetched_at': timestamp, 'last_fetched_at': timestamp, 'source_commit': None,
        'commit_status': 'local-file-sha256-only', 'source_updated_at': None, 'captured_on': None,
        'snapshot_path': snapshot.relative_to(ROOT).as_posix(), 'sha256': digest,
        'original_json': dumps(snapshot_data),
        'metadata_json': dumps({'source_file': relative, 'mtime_is_not_content_publication_date': True,
                                'extraction': 'explicit-reviewed-fenced-block-allowlist', 'external_seedance_search': False}),
    }
    records = []
    for kind, code, slug, title, category, start, end, prefix in SEED_BLOCKS:
        if end >= len(lines) or not lines[start - 1].startswith(prefix):
            raise ValueError(f'Seedance 源文件已变更，请人工核对 {code} 的第 {start} 行')
        if lines[start - 2].strip() != '```' or lines[end].strip() != '```':
            raise ValueError(f'{code} 未覆盖完整代码围栏正文')
        prompt = ''.join(lines[start - 1:end])
        if kind == 'example' and re.search(r'<[^<>\n]+>', prompt):
            raise ValueError(f'{code} 仍包含占位符，不应标成完整示例')
        scope = 'module' if '模块模板' in title else 'task'
        raw = {
            'slug': slug, 'code': code, 'title': {'zh': title},
            'description': {'zh': '本地 skill 的明确填写示例；非外部检索案例、非生成结果。' if kind == 'example'
                            else '本地 skill 原始模板，含未填占位符；模块模板不等于完整任务提示词。'},
            'category': category, 'mode': 'local-example' if kind == 'example' else 'local-template',
            'prompt': prompt, 'record_kind': kind, 'template_scope': scope if kind == 'template' else None,
            'local_source': {'file': relative, 'line_start': start, 'line_end': end, 'file_sha256': digest},
        }
        if code == 'SD25-E009':
            raw['source_user_input'] = lines[867].rstrip('\r\n')
            raw['source_user_input_line'] = 868
            raw['source_observation_claim_is_example_only'] = True
        provenance = {
            'type': 'local-skill', 'source_file': relative, 'line_start': start, 'line_end': end,
            'file_sha256': digest, 'prompt_sha256': sha(prompt), 'source_id': source_id,
            'extracted_at': timestamp, 'external_seedance_search': False,
            'extraction': 'explicit-reviewed-complete-fenced-block', 'template_scope': raw['template_scope'],
            'evidence': dict(EVIDENCE, catalog_text_obtained=False, local_skill_text_obtained=True,
                             note='仅提取本地文档文字；文档中的查看素材叙述是示例情境，本次未取得或查看该素材。'),
            'copyright': LICENSE_NOTE,
        }
        records.append(make_record('seedance-2.5', kind, source, raw, provenance, path.as_uri() + f'#L{start}-L{end}'))
    save_records(db, source, records)
    return {'accepted': len(records), 'examples': sum(r['record_kind'] == 'example' for r in records),
            'templates': sum(r['record_kind'] == 'template' for r in records), 'source_id': source_id, 'sha256': digest}


def decode_record(row, full=False):
    record = dict(row)
    for key in ('title', 'description'):
        record[key] = json.loads(record[key])
    record['provenance'] = json.loads(record.pop('provenance_json'))
    record['prompt_chars'] = len(record['prompt'])
    record.pop('search_text', None)
    if full:
        record['original_json'] = json.loads(record['original_json'])
        record['media_metadata'] = json.loads(record.pop('media_metadata_json'))
    else:
        for key in ('prompt', 'original_json', 'media_metadata_json'):
            record.pop(key, None)
    return record


def search(db, query='', model=None, category=None, limit=20, full=False, public_ids=None,
           record_kind=None, source_kind=None, source_id=None):
    if not 1 <= limit <= 1000:
        raise ValueError('limit 必须在 1 到 1000 之间')
    clauses, params = ['p.active=1'], []
    backend = 'none'
    if model:
        clauses.append('p.model=?')
        params.append(model_name(model))
    if category:
        clauses.append('p.category=?')
        params.append(category)
    for column, value in (('record_kind', record_kind), ('source_id', source_id)):
        if value:
            clauses.append(f'p.{column}=?')
            params.append(value)
    if source_kind:
        clauses.append('p.source_id IN (SELECT id FROM sources WHERE source_kind=?)')
        params.append(source_kind)
    if public_ids is not None:
        if not public_ids:
            return {'query': query, 'backend': 'none', 'count': 0, 'items': []}
        clauses.append('p.id IN (' + ','.join('?' for _ in public_ids) + ')')
        params.extend(sorted(public_ids))
    if query:
        if '\x00' in query:
            raise ValueError('query 不允许 NUL 字符')
        if len(query) >= 3 and fts_available(db):
            clauses.append('p.rowid IN (SELECT rowid FROM prompts_fts WHERE prompts_fts MATCH ?)')
            params.append('"' + query.replace('"', '""') + '"')
            backend = 'fts5-trigram+literal-like'
        else:
            backend = 'like-fallback'
        literal = query.replace('\\', '\\\\').replace('%', '\\%').replace('_', '\\_')
        clauses.append("p.search_text LIKE ? ESCAPE '\\'")
        params.append('%' + literal + '%')
    params.append(limit)
    rows = db.execute('SELECT p.* FROM prompts p WHERE ' + ' AND '.join(clauses)
                      + ' ORDER BY p.model,p.code,p.id LIMIT ?', params).fetchall()
    return {'query': query, 'backend': backend, 'count': len(rows),
            'items': [decode_record(row, full) for row in rows]}


def show(db, identifier):
    row = db.execute('SELECT * FROM prompts WHERE id=?', (identifier,)).fetchone()
    if row is None:
        rows = db.execute('SELECT * FROM prompts WHERE active=1 AND (code=? OR slug=?)',
                          (identifier, identifier)).fetchall()
        if len(rows) > 1:
            raise ValueError('编号或 slug 不唯一，请使用稳定 id')
        row = rows[0] if rows else None
    if row is None:
        raise ValueError('未找到该记录')
    return decode_record(row, True)


def public_ids(policy_path=None, db=None):
    policy = json.loads(Path(policy_path or ROOT / 'public_export_policy.json').read_text(encoding='utf-8'))
    allowed = set(policy['allowed_ids'])
    if db is not None:
        for identifier in allowed:
            row = db.execute('SELECT model,record_kind,hash,provenance_json FROM prompts WHERE id=? AND active=1',
                             (identifier,)).fetchone()
            if row is None:
                continue
            if row['record_kind'] == 'case':
                expected = policy.get('reviewed_record_hashes', {}).get(identifier)
                if expected is None and row['model'] == 'minimax-h3':
                    expected = policy.get('reviewed_minimax_record_hashes', {}).get(identifier)
                actual = row['hash']
            else:
                expected = policy.get('reviewed_seedance_file_sha256')
                actual = json.loads(row['provenance_json']).get('file_sha256')
            if not expected or actual != expected:
                raise ValueError(f'公开白名单内容变更或缺少审核哈希，请重新人工核对：{identifier}')
    return allowed


def export_public(db, out_dir=None, policy_path=None):
    output = Path(out_dir or ROOT / 'public')
    if not output.exists():
        child_dir(output.parent, output.name)
    details = child_dir(output, 'details')
    allowed = public_ids(policy_path, db)
    catalog_items = []
    for row in db.execute('SELECT * FROM prompts WHERE active=1 ORDER BY model,code,id'):
        if row['id'] not in allowed:
            continue
        record = decode_record(row, True)
        # 静态文件只复制已审核字段；不导出未知字段、完整原库、宿主机绝对路径或媒体 URL。
        detail = {key: record[key] for key in ('id', 'model', 'record_kind', 'code', 'slug', 'title',
                  'description', 'category', 'mode', 'prompt', 'prompt_chars', 'prompt_sha256', 'hash')}
        provenance = record['provenance']
        detail['provenance'] = {k: v for k, v in provenance.items() if k not in ('snapshot_path', 'source_id')}
        if provenance['type'] == 'public-catalog':
            detail.update(source_url=record['source_url'], detail_url=record['detail_url'])
        else:
            detail['source_file'] = provenance['source_file']
            detail['source_lines'] = [provenance['line_start'], provenance['line_end']]
        detail['copyright'] = LICENSE_NOTE
        filename = sha(record['id'])[:24] + '.json'
        write_json(details / filename, detail)
        summary = {key: value for key, value in detail.items() if key not in ('prompt', 'provenance')}
        summary['detail_path'] = 'details/' + filename
        summary['source'] = {key: detail['provenance'][key] for key in (
            'type', 'source_file', 'line_start', 'line_end', 'file_sha256', 'catalog_url', 'source_commit')
            if key in detail['provenance']}
        catalog_items.append(summary)
    counts = {'total_active_library_records': db.execute('SELECT count(*) FROM prompts WHERE active=1').fetchone()[0],
              'public_records': len(catalog_items), 'public_by_model': {}}
    counts['library_by_model_kind'] = [dict(row) for row in db.execute(
        'SELECT model,record_kind,count(*) AS count FROM prompts WHERE active=1 GROUP BY model,record_kind')]
    counts['public_by_kind'] = {}
    for item in catalog_items:
        counts['public_by_model'][item['model']] = counts['public_by_model'].get(item['model'], 0) + 1
        counts['public_by_kind'][item['record_kind']] = counts['public_by_kind'].get(item['record_kind'], 0) + 1
    catalog = {'schema_version': 1, 'generated_at': now(), 'selection': 'explicit-reviewed-allowlist-not-entire-library',
               'copyright': LICENSE_NOTE, 'evidence_policy': EVIDENCE, 'counts': counts,
               'categories': sorted({x['category'] for x in catalog_items}), 'items': catalog_items}
    write_json(output / 'catalog.json', catalog)
    # 已撤销的公开条目不再残留在导出目录。
    expected = {item['detail_path'].split('/')[-1] for item in catalog_items}
    stale = [p.name for p in details.glob('*.json') if p.name not in expected]
    if stale:
        raise ValueError('存在旧公开详情文件，请人工确认后移出导出目录：' + ', '.join(stale))
    return {'catalog_path': str(output / 'catalog.json'), **counts}


def stats(db):
    grouped = [dict(row) for row in db.execute('SELECT model,record_kind,count(*) AS count FROM prompts '
                                             'WHERE active=1 GROUP BY model,record_kind ORDER BY model,record_kind')]
    indexes = [dict(row) for row in db.execute("SELECT name,tbl_name,sql FROM sqlite_master WHERE type='index' "
                                             "AND tbl_name IN ('sources','prompts') ORDER BY name")]
    sources = [dict(row) for row in db.execute('SELECT id,model,source_kind,source_url,fetched_at,last_fetched_at,'
                                             'source_commit,commit_status,source_updated_at,captured_on,snapshot_path,sha256 FROM sources')]
    return {'sqlite_version': sqlite3.sqlite_version, 'fts5_trigram': fts_available(db), 'records': grouped,
            'total_active': sum(x['count'] for x in grouped), 'indexes': indexes, 'sources': sources,
            'fts_schema': [dict(r) for r in db.execute("SELECT name,sql FROM sqlite_master WHERE name='prompts_fts'")]}


def export_local_json(db):
    write_json(ROOT / 'prompts.json', {'schema_version': 1, 'generated_at': now(), 'copyright': LICENSE_NOTE,
               'visibility': 'local-full-library-not-for-static-publication',
               'sources': [dict(row) for row in db.execute('SELECT * FROM sources')],
               'items': [decode_record(row, True) for row in db.execute('SELECT * FROM prompts WHERE active=1 ORDER BY model,code,id')]})


def refresh(db, offline=False):
    report = {'started_at': now(), 'seedance': import_seedance(db), 'minimax': None, 'seedance_catalog': None}
    if offline:
        report['minimax'] = {'status': 'offline-not-refreshed-existing-cache-preserved'}
        report['seedance_catalog'] = {'status': 'offline-not-refreshed-existing-cache-preserved'}
    else:
        for key, fetcher, importer in (('minimax', fetch_catalog, import_minimax),
                                       ('seedance_catalog', fetch_seedance_catalog, import_seedance_catalog)):
            body, data, metadata = fetcher()
            if body is None:
                report[key] = metadata
            else:
                report[key] = importer(db, body, data, metadata)
    export_local_json(db)
    report['public_export'] = export_public(db)
    report['finished_at'] = now()
    write_json(ROOT / 'import_report.json', report)
    return report


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db', type=Path, default=DEFAULT_DB, help='SQLite 数据库路径')
    sub = parser.add_subparsers(dest='command', required=True)
    refresh_parser = sub.add_parser('refresh', help='刷新 MiniMax 与 Seedance 公开案例并提取本地示例和模板')
    refresh_parser.add_argument('--offline', action='store_true', help='仅提取本地 skill，保留两个模型的公开案例缓存')
    import_parser = sub.add_parser('import', help='从完整目录 JSON 导入指定模型案例；不执行文件')
    import_parser.add_argument('file', type=Path)
    import_parser.add_argument('--model', type=model_name, choices=('minimax-h3', 'seedance-2.5'), default='minimax-h3')
    import_parser.add_argument('--source-url', choices=CATALOG_URLS + SEEDANCE_CATALOG_URLS)
    import_parser.add_argument('--fetch-metadata', type=Path, help='原始抓取元数据 JSON；校验 URL 及快照哈希')
    search_parser = sub.add_parser('search', help='返回 JSON 检索摘要；query 按原文连续子串匹配')
    search_parser.add_argument('--model', type=model_name)
    search_parser.add_argument('--query', default='')
    search_parser.add_argument('--category')
    search_parser.add_argument('--kind', choices=('case', 'example', 'template'))
    search_parser.add_argument('--source-kind', choices=('public-json', 'local-skill'))
    search_parser.add_argument('--source-id')
    search_parser.add_argument('--limit', type=int, default=20)
    search_parser.add_argument('--full', action='store_true', help='同时输出完整原词与原始字段')
    search_parser.add_argument('--public-only', action='store_true', help='仅查询静态公开白名单')
    show_parser = sub.add_parser('show', help='按稳定 ID、编号或 slug 返回完整原词 JSON')
    show_parser.add_argument('id')
    show_parser.add_argument('--prompt-only', action='store_true', help='仅输出原始 prompt，不补换行')
    sub.add_parser('stats', help='显示真实数量、来源和索引')
    export_parser = sub.add_parser('export', help='导出本地完整 JSON 与白名单静态 JSON')
    export_parser.add_argument('--public-dir', type=Path)
    args = parser.parse_args(argv)
    if args.command in ('search', 'show', 'stats', 'export') and not args.db.is_file():
        parser.error('数据库尚不存在，请先运行 refresh')
    try:
        with closing(connect(args.db)) as db:
            if args.command in ('refresh', 'import'):
                init_schema(db)
            if args.command == 'refresh':
                result = refresh(db, args.offline)
            elif args.command == 'import':
                body = args.file.read_bytes()
                urls = SEEDANCE_CATALOG_URLS if args.model == 'seedance-2.5' else CATALOG_URLS
                origin = args.source_url or urls[0]
                if origin not in urls:
                    raise ValueError('目录 URL 与导入模型不匹配')
                metadata = {'requested_url': origin, 'fetched_at': now(), 'transport': 'local-json-import',
                            'original_fetch_time_unknown': True, 'local_input_file': str(args.file.resolve()),
                            'commit_status': 'catalog-declared-not-independently-verified'}
                if args.fetch_metadata:
                    captured = json.loads(args.fetch_metadata.read_text(encoding='utf-8'))
                    if captured.get('sha256') != sha(body) or captured.get('requested_url') != origin:
                        raise ValueError('抓取元数据与目录 URL 或快照哈希不一致')
                    metadata.update(captured, transport='local-captured-public-json', original_fetch_time_unknown=False)
                result = import_public_catalog(db, body, json.loads(body), metadata, args.model)
                export_local_json(db)
                result['public_export'] = export_public(db)
                write_json(ROOT / 'import_report.json', {'finished_at': now(), 'operation': 'import',
                           'import': result, 'library': stats(db)})
            elif args.command == 'search':
                result = search(db, args.query, args.model, args.category, args.limit, args.full,
                                public_ids(db=db) if args.public_only else None,
                                args.kind, args.source_kind, args.source_id)
            elif args.command == 'show':
                result = show(db, args.id)
                if args.prompt_only:
                    sys.stdout.write(result['prompt'])
                    return 0
            elif args.command == 'stats':
                result = stats(db)
            else:
                export_local_json(db)
                result = export_public(db, args.public_dir)
        sys.stdout.write(json.dumps(result, ensure_ascii=False, indent=2) + '\n')
        return 0
    except (OSError, ValueError, sqlite3.Error) as exc:
        sys.stderr.write(json.dumps({'error': str(exc)}, ensure_ascii=False) + '\n')
        return 1


if __name__ == '__main__':
    if hasattr(sys.stdout, 'reconfigure'):
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    raise SystemExit(main())
