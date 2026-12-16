"""离线单元测试及本地真实快照完整性回归；不下载媒体、不调用模型。"""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

SPEC = importlib.util.spec_from_file_location('prompt_library', Path(__file__).with_name('prompt_library.py'))
lib = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(lib)
REAL_ROOT = lib.ROOT


class LibraryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.patch = mock.patch.object(lib, 'ROOT', self.root)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        self.db = lib.connect(self.root / 'test.sqlite3')
        self.addCleanup(self.db.close)
        lib.init_schema(self.db)
        self.raw = {
            'slug': 'unit-product', 'code': 'TEST001', 'title': {'zh': '陶艺师的耳机展示'},
            'description': {'en': 'Literal 100% and under_score and quoted "word"'},
            'category': 'product-demo', 'mode': 'text-to-video',
            'prompt': '陶艺师观察白色耳机。\nOriginal English prompt.\n' + '完整原词不截断。' * 2000,
            'video': 'https://invalid.example/result.webm',
            'unknown_future_field': {'nested': ['preserve', '原字段']},
        }
        self.data = {'sourceCommit': 'a' * 40, 'capturedOn': '2026-11-05', 'items': [self.raw],
                     'future_top_level': {'retained': True}}
        self.meta = {'requested_url': lib.CATALOG_URLS[0], 'fetched_at': '2026-11-12T00:00:00+00:00'}
        self.body = json.dumps(self.data, ensure_ascii=False, indent=3).encode('utf-8')
        self.import_fixture()

    def import_fixture(self, data=None):
        data = self.data if data is None else data
        body = self.body if data is self.data else json.dumps(data, ensure_ascii=False).encode()
        return lib.import_minimax(self.db, body, data, self.meta)

    def test_snapshot_exact_bytes_and_unknown_fields(self):
        source = self.db.execute('SELECT * FROM sources').fetchone()
        self.assertEqual((self.root / source['snapshot_path']).read_bytes(), self.body)
        self.assertEqual(source['sha256'], lib.sha(self.body))
        self.assertTrue(json.loads(source['original_json'])['future_top_level']['retained'])
        item = lib.show(self.db, 'TEST001')
        self.assertEqual(item['original_json']['unknown_future_field'], self.raw['unknown_future_field'])
        self.assertEqual(item['prompt'], self.raw['prompt'])
        self.assertEqual(item['prompt_sha256'], lib.sha(self.raw['prompt']))

    def test_chinese_trigram_and_two_character_fallback(self):
        long = lib.search(self.db, '陶艺师')
        self.assertEqual(long['count'], 1)
        expected = 'fts5-trigram+literal-like' if lib.fts_available(self.db) else 'like-fallback'
        self.assertEqual(long['backend'], expected)
        self.assertEqual(lib.search(self.db, '耳机')['backend'], 'like-fallback')
        self.assertEqual(lib.search(self.db, '耳机')['count'], 1)

    def test_no_fts_fallback(self):
        db = lib.connect(self.root / 'nofts.sqlite3')
        self.addCleanup(db.close)
        lib.init_schema(db, enable_fts=False)
        lib.import_minimax(db, self.body, self.data, self.meta)
        result = lib.search(db, '陶艺师')
        self.assertEqual(result['backend'], 'like-fallback')
        self.assertEqual(result['count'], 1)

    def test_literal_wildcards_quotes_and_sql_injection(self):
        for query in ('100%', 'under_score', '"word"'):
            self.assertEqual(lib.search(self.db, query)['count'], 1, query)
        self.assertEqual(lib.search(self.db, "' OR 1=1 --")['count'], 0)
        self.assertEqual(lib.search(self.db, category="product-demo' OR 1=1 --")['count'], 0)
        self.assertEqual(lib.search(self.db, model="' OR 1=1 --")['count'], 0)
        self.assertEqual(self.db.execute('SELECT count(*) FROM prompts').fetchone()[0], 1)

    def test_index_presence_and_query_filters(self):
        names = {x['name'] for x in lib.stats(self.db)['indexes']}
        self.assertTrue({'idx_prompts_model', 'idx_prompts_category', 'idx_prompts_code',
                         'idx_prompts_slug', 'ux_prompts_model_slug'}.issubset(names))
        self.assertEqual(lib.search(self.db, '耳机', 'MiniMax H3', 'product-demo', 1)['count'], 1)
        self.assertEqual(lib.search(self.db, '耳机', 'seedance')['count'], 0)
        self.assertEqual(lib.search(self.db, '耳机', category='other')['count'], 0)
        with self.assertRaises(ValueError):
            lib.search(self.db, limit=0)
        with self.assertRaises(ValueError):
            lib.search(self.db, '\x00')

    def test_show_identifiers_and_no_truncation(self):
        for identifier in ('TEST001', 'unit-product', 'minimax-h3:unit-product'):
            self.assertEqual(lib.show(self.db, identifier)['prompt'], self.raw['prompt'])
        with self.assertRaises(ValueError):
            lib.show(self.db, 'missing')
        with contextlib.redirect_stdout(io.StringIO()) as output:
            self.assertEqual(lib.main(['--db', str(self.root / 'test.sqlite3'), 'show', 'TEST001', '--prompt-only']), 0)
        self.assertEqual(output.getvalue(), self.raw['prompt'])

    def test_stable_id_upsert_and_fts_update(self):
        before = lib.show(self.db, 'TEST001')['id']
        self.import_fixture()
        self.assertEqual(self.db.execute('SELECT count(*) FROM prompts').fetchone()[0], 1)
        self.assertEqual(self.db.execute('SELECT count(*) FROM sources').fetchone()[0], 1)
        updated = json.loads(self.body)
        updated['items'][0]['title'] = {'zh': '全新标题'}
        updated['items'][0]['prompt'] = '修复旧木椅'
        self.import_fixture(updated)
        self.assertEqual(lib.show(self.db, 'TEST001')['id'], before)
        self.assertEqual(lib.search(self.db, '修复旧木椅')['count'], 1)
        self.assertEqual(lib.search(self.db, '陶艺师')['count'], 0)
        self.assertEqual(self.db.execute('SELECT count(*) FROM sources').fetchone()[0], 2)

    def test_refresh_removed_records_inactive_but_retrievable_by_id(self):
        changed = {'items': [dict(self.raw, slug='new-product', code='TEST002')]}
        self.import_fixture(changed)
        self.assertEqual(lib.search(self.db)['count'], 1)
        self.assertEqual(lib.show(self.db, 'minimax-h3:unit-product')['active'], 0)
        self.assertEqual(lib.show(self.db, 'TEST002')['active'], 1)

    def test_validation_skips_missing_and_duplicate_records(self):
        data = {'items': [self.raw, dict(self.raw), dict(self.raw, slug='duplicate-code'),
                          {'slug': 'missing-prompt'}, 'not-object', dict(self.raw, slug='empty', code='T2', prompt=' ')]}
        valid, rejected, upstream = lib.validate_catalog(data)
        self.assertEqual(len(valid), 1)
        self.assertEqual(len(rejected), 5)
        self.assertFalse(upstream)
        with self.assertRaises(ValueError):
            self.import_fixture({'items': [{'slug': 'missing'}]})
        self.assertEqual(lib.search(self.db)['count'], 1)

    def test_upstream_has_no_fabricated_code(self):
        raw = {k: v for k, v in self.raw.items() if k != 'code'}
        data = {'version': 1, 'model': 'MiniMax H3', 'prompts': [raw]}
        metadata = dict(self.meta, requested_url=lib.CATALOG_URLS[-1], resolved_commit='b' * 40,
                        commit_status='resolved-via-github-api-and-fetch-pinned')
        lib.import_minimax(self.db, json.dumps(data).encode(), data, metadata)
        record = lib.show(self.db, 'unit-product')
        self.assertIsNone(record['code'])
        self.assertIn('/blob/' + 'b' * 40 + '/prompts/', record['detail_url'])

    def test_seedance_curated_complete_blocks_and_hashes(self):
        report = lib.import_seedance(self.db)
        self.assertEqual(report['examples'], 9)
        self.assertEqual(report['templates'], 18)
        source_bytes = lib.SKILL.read_bytes()
        lines = source_bytes.decode('utf-8-sig').splitlines(keepends=True)
        for row in self.db.execute("SELECT * FROM prompts WHERE model='seedance-2.5'"):
            record = lib.decode_record(row, True)
            provenance = record['provenance']
            expected = ''.join(lines[provenance['line_start'] - 1:provenance['line_end']])
            self.assertEqual(record['prompt'], expected)
            self.assertEqual(provenance['file_sha256'], lib.sha(source_bytes))
            self.assertFalse(provenance['external_seedance_search'])
        self.assertEqual(lib.search(self.db, '用户明确指定 > Prompt')['count'], 0)
        self.assertIn('用户输入：', lib.show(self.db, 'SD25-E009')['original_json']['source_user_input'])

    def test_seedance_source_drift_is_not_silently_imported(self):
        path = self.root / 'changed-skill.txt'
        path.write_text('unexpected content', encoding='utf-8')
        with self.assertRaises(ValueError):
            lib.import_seedance(self.db, path)
        self.assertEqual(lib.search(self.db, model='seedance')['count'], 0)

    def test_public_export_allowlist_no_raw_or_local_absolute_paths(self):
        lib.import_seedance(self.db)
        policy = self.root / 'policy.json'
        policy.write_text(json.dumps({
            'allowed_ids': ['minimax-h3:unit-product', 'seedance-2.5:potter-vase'],
            'reviewed_minimax_record_hashes': {'minimax-h3:unit-product': lib.sha(lib.dumps(self.raw))},
            'reviewed_seedance_file_sha256': lib.sha(lib.SKILL.read_bytes()),
        }), encoding='utf-8')
        report = lib.export_public(self.db, policy_path=policy)
        self.assertEqual(report['public_records'], 2)
        catalog_path = self.root / 'public/catalog.json'
        catalog = json.loads(catalog_path.read_text(encoding='utf-8'))
        for item in catalog['items']:
            self.assertNotIn('prompt', item)
            detail_text = (catalog_path.parent / item['detail_path']).read_text(encoding='utf-8')
            detail = json.loads(detail_text)
            self.assertIn('prompt', detail)
            for denied in ('unknown_future_field', 'media_metadata', 'file:///', 'invalid.example', 'original_json'):
                self.assertNotIn(denied, detail_text)
        self.assertEqual(lib.search(self.db, public_ids={'seedance-2.5:potter-vase'})['count'], 1)

    def test_public_export_rejects_changed_reviewed_content(self):
        policy = self.root / 'policy.json'
        policy.write_text(json.dumps({
            'allowed_ids': ['minimax-h3:unit-product'],
            'reviewed_minimax_record_hashes': {'minimax-h3:unit-product': '0' * 64},
        }), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '公开白名单内容变更'):
            lib.export_public(self.db, policy_path=policy)

    def test_upstream_fallback_pins_commit_and_only_fetches_json(self):
        commit = 'c' * 40
        upstream_data = {'prompts': [{k: v for k, v in self.raw.items() if k != 'code'}]}
        with mock.patch.object(lib, 'fetch_json', side_effect=[
            OSError('pages unavailable'), OSError('raw unavailable'),
            (b'{}', {'sha': commit}, {}),
            (b'{}', upstream_data, self.meta),
        ]) as fetch:
            _, _, metadata = lib.fetch_catalog()
        self.assertEqual(metadata['resolved_commit'], commit)
        self.assertIn('/' + commit + '/prompts/catalog.json', fetch.call_args_list[-1].args[0])
        self.assertEqual(len(fetch.call_args_list), 4)

    def test_network_fallback_order(self):
        with mock.patch.object(lib, 'fetch_json', side_effect=[OSError('first unavailable'), (self.body, self.data, self.meta)]) as fetch:
            body, _, meta = lib.fetch_catalog()
        self.assertEqual(body, self.body)
        self.assertEqual(fetch.call_args_list[0].args[0], lib.CATALOG_URLS[0])
        self.assertEqual(fetch.call_args_list[1].args[0], lib.CATALOG_URLS[1])
        self.assertEqual(len(meta['fallback_errors']), 1)

    def test_network_failure_keeps_existing_cache_and_local_examples(self):
        with mock.patch.object(lib, 'fetch_json', side_effect=OSError('offline')):
            body, data, metadata = lib.fetch_catalog()
        self.assertIsNone(body)
        self.assertIsNone(data)
        self.assertEqual(metadata['status'], 'network-unavailable-or-invalid-json')
        policy = self.root / 'public_export_policy.json'
        policy.write_text('{"allowed_ids":[]}', encoding='utf-8')
        with mock.patch.object(lib, 'fetch_catalog', return_value=(None, None, metadata)), \
                mock.patch.object(lib, 'fetch_seedance_catalog', return_value=(None, None, metadata)):
            report = lib.refresh(self.db)
        self.assertEqual(report['seedance']['accepted'], 27)
        self.assertEqual(lib.search(self.db, model='minimax')['count'], 1)
        self.assertEqual(lib.stats(self.db)['total_active'], 28)

    def seedance_fixture(self, raw=None):
        raw = dict(self.raw, slug='external-coffee', code='E041') if raw is None else raw
        data = {'model': 'Seedance-2.5', 'sourceCommit': 'f' * 40,
                'categories': [{'key': raw['category'], 'count': 1}], 'items': [raw]}
        body = json.dumps(data, ensure_ascii=False).encode()
        meta = dict(self.meta, requested_url=lib.SEEDANCE_CATALOG_URLS[0])
        return body, data, meta

    def test_seedance_catalog_idempotent_and_local_source_isolated(self):
        lib.import_seedance(self.db)
        args = self.seedance_fixture()
        lib.import_seedance_catalog(self.db, *args)
        lib.import_seedance_catalog(self.db, *args)
        lib.import_seedance(self.db)
        self.assertEqual(lib.stats(self.db)['total_active'], 29)
        self.assertEqual(self.db.execute('SELECT count(*) FROM prompts').fetchone()[0], 29)
        self.assertEqual(self.db.execute('SELECT count(*) FROM sources').fetchone()[0], 3)
        self.assertEqual(lib.search(self.db, model='seedance', record_kind='case')['count'], 1)
        self.assertEqual(lib.search(self.db, model='seedance', source_kind='local-skill', limit=1000)['count'], 27)
        record = lib.show(self.db, 'seedance-2.5:external-coffee')
        self.assertEqual(record['prompt'], args[1]['items'][0]['prompt'])
        self.assertEqual(record['provenance']['snapshot_sha256'], lib.sha(args[0]))
        self.assertEqual(record['provenance']['commit_status'], 'catalog-declared-not-independently-verified')
        self.assertEqual(lib.search(self.db, source_id=record['source_id'])['count'], 1)
        self.assertEqual(lib.search(self.db, '陶艺师', 'seedance', record_kind='case')['count'], 1)
        changed = self.seedance_fixture(dict(self.raw, slug='new-coffee', code='E041'))
        lib.import_seedance_catalog(self.db, *changed)
        self.assertEqual(lib.show(self.db, record['id'])['active'], 0)
        self.assertEqual(lib.search(self.db, source_kind='local-skill', limit=1000)['count'], 27)
        self.assertEqual(lib.search(self.db, model='minimax')['count'], 1)

    def test_seedance_catalog_fail_closed_on_incomplete_or_conflicting_data(self):
        lib.import_seedance(self.db)
        body, data, meta = self.seedance_fixture()
        for changed in (dict(data, categories=[{'key': self.raw['category'], 'count': 2}]),
                        dict(data, items=data['items'] + [{'slug': 'missing'}])):
            with self.assertRaises(ValueError):
                lib.import_seedance_catalog(self.db, json.dumps(changed).encode(), changed, meta)
        with self.assertRaises(ValueError):
            lib.import_seedance_catalog(self.db, b'{}', data, meta)
        with self.assertRaisesRegex(ValueError, '跨来源稳定 ID 冲突'):
            lib.import_seedance_catalog(self.db, *self.seedance_fixture(
                dict(self.raw, slug='potter-vase', code='X001')))
        self.assertEqual(lib.stats(self.db)['total_active'], 28)
        self.assertEqual(lib.show(self.db, 'SD25-E001')['active'], 1)

    def test_seedance_public_cases_require_review_hash_and_hide_media(self):
        args = self.seedance_fixture()
        lib.import_seedance_catalog(self.db, *args)
        identifier = 'seedance-2.5:external-coffee'
        policy = self.root / 'policy.json'
        policy.write_text(json.dumps({'allowed_ids': [identifier], 'reviewed_record_hashes': {
            identifier: lib.sha(lib.dumps(args[1]['items'][0]))}}), encoding='utf-8')
        result = lib.export_public(self.db, policy_path=policy)
        self.assertEqual(result['public_records'], 1)
        catalog = json.loads((self.root / 'public/catalog.json').read_text(encoding='utf-8'))
        detail_text = (self.root / 'public' / catalog['items'][0]['detail_path']).read_text(encoding='utf-8')
        detail = json.loads(detail_text)
        self.assertEqual(detail['prompt'], self.raw['prompt'])
        self.assertIn('seedance-2-5-prompts', detail['detail_url'])
        for denied in ('unknown_future_field', 'invalid.example', 'original_json', 'file:///'):
            self.assertNotIn(denied, detail_text)
        policy.write_text(json.dumps({'allowed_ids': [identifier]}), encoding='utf-8')
        with self.assertRaisesRegex(ValueError, '缺少审核哈希'):
            lib.public_ids(policy, self.db)

    def test_seedance_json_failure_preserves_existing_cache(self):
        lib.import_seedance_catalog(self.db, *self.seedance_fixture())
        with mock.patch.object(lib, 'fetch_json', side_effect=OSError('offline')):
            body, data, metadata = lib.fetch_seedance_catalog()
        self.assertIsNone(body)
        self.assertIsNone(data)
        self.assertEqual(metadata['status'], 'network-unavailable-or-invalid-json')
        self.assertEqual(lib.search(self.db, model='seedance')['count'], 1)


class RealSnapshotRegression(unittest.TestCase):
    @unittest.skipUnless((REAL_ROOT / 'prompts.sqlite3').exists(), '尚无真实数据库')
    def test_real_snapshot_full_prompt_integrity_and_counts(self):
        with contextlib.closing(lib.connect(REAL_ROOT / 'prompts.sqlite3')) as db:
            rows = db.execute("SELECT p.*,s.snapshot_path,s.sha256 AS snapshot_hash FROM prompts p JOIN sources s "
                              "ON p.source_id=s.id WHERE p.model='minimax-h3' AND p.active=1").fetchall()
            self.assertTrue(rows)
            snapshot_path = REAL_ROOT / rows[0]['snapshot_path']
            body = snapshot_path.read_bytes()
            self.assertEqual(lib.sha(body), rows[0]['snapshot_hash'])
            data = json.loads(body)
            valid, _, _ = lib.validate_catalog(data)
            originals = {x['slug']: x for x in valid}
            self.assertEqual(len(rows), len(valid))
            for row in rows:
                self.assertEqual(row['prompt'], originals[row['slug']]['prompt'])
                self.assertEqual(json.loads(row['original_json']), originals[row['slug']])
            self.assertEqual(db.execute("SELECT count(*) FROM prompts WHERE model='seedance-2.5' AND active=1 "
                                        "AND record_kind IN ('example','template')").fetchone()[0], 27)
            self.assertEqual(db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            for query, expected in [('耳机', 'Q001'), ('香水', 'C081')]:
                self.assertIn(expected, [x['code'] for x in lib.search(db, query, 'minimax', limit=1000)['items']])
            self.assertIn('SD25-E001', [x['code'] for x in lib.search(db, '陶艺师', 'seedance')['items']])

    @unittest.skipUnless((REAL_ROOT / 'prompts.sqlite3').exists(), '尚无真实数据库')
    def test_real_seedance_full_catalog_provenance_and_search(self):
        with contextlib.closing(lib.connect(REAL_ROOT / 'prompts.sqlite3')) as db:
            rows = db.execute("SELECT * FROM prompts WHERE model='seedance-2.5' AND record_kind='case' AND active=1").fetchall()
            self.assertEqual(len(rows), 330)
            source = db.execute('SELECT * FROM sources WHERE id=?', (rows[0]['source_id'],)).fetchone()
            body = (REAL_ROOT / source['snapshot_path']).read_bytes()
            self.assertEqual(source['sha256'], lib.sha(body))
            self.assertEqual(source['sha256'], '579bbdd244e89773804985d429334abbc8726e8534d8ae9f8e26106bd8a0b75a')
            data = json.loads(body)
            originals = {x['slug']: x for x in data['items']}
            self.assertEqual(len(rows), len(originals))
            self.assertEqual(sum(x['count'] for x in data['categories']), 330)
            self.assertEqual(source['source_commit'], data['sourceCommit'])
            self.assertEqual(source['source_updated_at'], '2026-09-07')
            self.assertEqual(source['captured_on'], '2026-11-05')
            self.assertEqual(source['commit_status'], 'catalog-declared-not-independently-verified')
            metadata = json.loads(source['metadata_json'])
            self.assertEqual(source['fetched_at'], metadata['fetched_at'])
            self.assertIn('ETag', metadata['headers'])
            self.assertTrue(metadata['headers']['Last-Modified'])
            for row in rows:
                self.assertEqual(row['prompt'], originals[row['slug']]['prompt'])
                self.assertEqual(row['prompt_sha256'], lib.sha(row['prompt']))
                self.assertEqual(json.loads(row['original_json']), originals[row['slug']])
                self.assertEqual(row['hash'], lib.sha(lib.dumps(originals[row['slug']])))
                self.assertEqual(json.loads(row['provenance_json'])['snapshot_sha256'], source['sha256'])
            self.assertEqual(lib.search(db, model='seedance', record_kind='case', limit=1000)['count'], 330)
            self.assertEqual(lib.search(db, model='seedance', source_kind='local-skill', limit=1000)['count'], 27)
            self.assertEqual(lib.search(db, model='minimax', limit=1000)['count'], 550)
            for query, code in (('晨间咖啡', 'E041'), ('月球咖啡馆', 'M001')):
                self.assertIn(code, [x['code'] for x in lib.search(db, query, 'seedance', record_kind='case')['items']])
            indexes = {x['name'] for x in lib.stats(db)['indexes']}
            self.assertTrue({'idx_sources_model_kind', 'idx_prompts_model_kind_active',
                             'idx_prompts_source_id'}.issubset(indexes))
            self.assertEqual(lib.stats(db)['total_active'], 907)
            self.assertEqual(len(json.loads((REAL_ROOT / 'prompts.json').read_text(encoding='utf-8'))['items']), 907)
            if lib.fts_available(db):
                # SQLite 的外部内容一致性校验同时核对 FTS 索引与原表。
                db.execute("INSERT INTO prompts_fts(prompts_fts,rank) VALUES('integrity-check',1)")
                db.rollback()

    @unittest.skipUnless((REAL_ROOT / 'prompts.sqlite3').exists(), '尚无真实数据库')
    def test_real_full_reimport_is_idempotent_and_preserves_original_records(self):
        with tempfile.TemporaryDirectory() as directory, \
                contextlib.closing(lib.connect(REAL_ROOT / 'prompts.sqlite3')) as original, \
                contextlib.closing(lib.connect(Path(directory) / 'copy.sqlite3')) as db:
            original.backup(db)
            before = db.execute('SELECT id,record_kind,hash,prompt_sha256,active FROM prompts ORDER BY id').fetchall()
            source = db.execute("SELECT * FROM sources WHERE model='seedance-2.5' AND source_kind='public-json'").fetchone()
            body = (REAL_ROOT / source['snapshot_path']).read_bytes()
            source_count = db.execute('SELECT count(*) FROM sources').fetchone()[0]
            with mock.patch.object(lib, 'ROOT', Path(directory)):
                lib.import_seedance_catalog(db, body, json.loads(body), json.loads(source['metadata_json']))
                lib.import_seedance_catalog(db, body, json.loads(body), json.loads(source['metadata_json']))
                lib.import_seedance(db)
            after = db.execute('SELECT id,record_kind,hash,prompt_sha256,active FROM prompts ORDER BY id').fetchall()
            self.assertEqual([tuple(x) for x in before], [tuple(x) for x in after])
            self.assertEqual(db.execute('SELECT count(*) FROM sources').fetchone()[0], source_count)
            self.assertEqual(db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
            self.assertEqual(db.execute('PRAGMA foreign_key_check').fetchall(), [])
            backup_path = REAL_ROOT / 'prompts.backup-20261112T135351Z.sqlite3'
            if backup_path.exists():
                with contextlib.closing(lib.connect(backup_path)) as backup:
                    preserved = backup.execute('SELECT id,record_kind,hash,prompt_sha256,active FROM prompts ORDER BY id').fetchall()
                    actual = {row['id']: tuple(row) for row in after}
                    self.assertEqual(len(preserved), 577)
                    for row in preserved:
                        self.assertEqual(tuple(row), actual[row['id']])

    def test_real_public_export_stays_reviewed_subset(self):
        catalog_path = REAL_ROOT / 'public/catalog.json'
        catalog = json.loads(catalog_path.read_text(encoding='utf-8'))
        self.assertEqual(catalog['counts']['total_active_library_records'], 907)
        self.assertEqual(catalog['counts']['public_records'], 31)
        cases = [x for x in catalog['items'] if x['model'] == 'seedance-2.5' and x['record_kind'] == 'case']
        self.assertEqual({x['code'] for x in cases}, {'E041', 'M001'})
        with contextlib.closing(lib.connect(REAL_ROOT / 'prompts.sqlite3')) as db:
            for summary in catalog['items']:
                detail_text = (catalog_path.parent / summary['detail_path']).read_text(encoding='utf-8')
                detail = json.loads(detail_text)
                self.assertEqual(detail['prompt'], lib.show(db, detail['id'])['prompt'])
                for denied in ('original_json', 'media_metadata', 'file:///', 'local_input_file', 'snapshot_path'):
                    self.assertNotIn(denied, detail_text)

    def test_cli_seedance_case_filter(self):
        result = subprocess.run([sys.executable, str(REAL_ROOT / 'prompt_library.py'), 'search',
                                 '--model', 'seedance', '--kind', 'case', '--source-kind', 'public-json',
                                 '--query', '晨间咖啡', '--full'], capture_output=True, encoding='utf-8', check=False)
        self.assertEqual(result.returncode, 0, result.stderr)
        data = json.loads(result.stdout)
        self.assertIn('E041', [x['code'] for x in data['items']])
        self.assertTrue(data['items'][0]['prompt'])

    def test_cli_help_and_no_server_start(self):
        result = subprocess.run([sys.executable, str(REAL_ROOT / 'prompt_library.py'), '--help'],
                                capture_output=True, encoding='utf-8', check=False)
        self.assertEqual(result.returncode, 0)
        self.assertIn('search', result.stdout)


if __name__ == '__main__':
    unittest.main(verbosity=2)
