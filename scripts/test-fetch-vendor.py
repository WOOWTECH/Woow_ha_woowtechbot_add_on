#!/usr/bin/env python3
"""toolchain/scripts/fetch-vendor.py: verified download of the amd64 and aarch64 offline bundles."""
import hashlib
import http.server
import importlib.util
import json
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('fetch_vendor', ROOT / 'toolchain/scripts/fetch-vendor.py')
fv = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fv)

sha = lambda data: hashlib.sha256(data).hexdigest()


class Server:
    def __init__(self, files):
        self.files, self.requests = files, []
        outer = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                outer.requests.append(self.path)
                body = outer.files.get(self.path)
                self.send_response(200 if body is not None else 404)
                self.end_headers()
                if body is not None:
                    self.wfile.write(body)

            def log_message(self, *args):
                pass

        self.httpd = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.url = f'http://127.0.0.1:{self.httpd.server_port}'
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def close(self):
        self.httpd.shutdown()
        self.httpd.server_close()


class FetchVendor(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.tmp = Path(self.temp.name)
        self.files = {'/a.bin': b'alpha', '/dir/b.bin': b'beta'}
        self.server = Server(self.files)
        self.addCleanup(self.server.close)
        (self.tmp / 'toolchain/locks').mkdir(parents=True)
        (self.tmp / 'toolchain/locks/local.json').write_bytes(b'{"x":1}')
        self.manifest = {'a.bin': sha(b'alpha'), 'sub/b.bin': sha(b'beta'), 'local.json': sha(b'{"x":1}')}
        self.sources = {'a.bin': self.server.url + '/a.bin', 'sub/b.bin': self.server.url + '/dir/b.bin',
                        'local.json': 'local:locks/local.json'}
        self.write()

    def write(self):
        (self.tmp / 'SHA256SUMS').write_text(''.join(f'{h}  {p}\n' for p, h in sorted(self.manifest.items())))
        (self.tmp / 'sources.json').write_text(json.dumps(self.sources))

    def run_fetch(self, **kwargs):
        return fv.fetch(self.tmp / 'SHA256SUMS', self.tmp / 'sources.json', self.tmp / 'bundle', self.tmp / 'toolchain', **kwargs)

    def test_downloads_and_verifies_every_file(self):
        self.assertEqual(self.run_fetch(), (3, 2))
        self.assertEqual((self.tmp / 'bundle/sub/b.bin').read_bytes(), b'beta')
        self.assertEqual((self.tmp / 'bundle/SHA256SUMS').read_text(), (self.tmp / 'SHA256SUMS').read_text())
        self.assertEqual(list((self.tmp / 'bundle').rglob('*.part')), [])

    def test_a_second_run_downloads_nothing(self):
        self.run_fetch()
        self.server.requests.clear()
        self.assertEqual(self.run_fetch(), (3, 0))
        self.assertEqual(self.server.requests, [])

    def test_a_changed_source_is_rejected_and_not_kept(self):
        self.files['/a.bin'] = b'tampered'
        with self.assertRaises(SystemExit) as caught:
            self.run_fetch()
        self.assertIn('does not match the manifest', str(caught.exception))
        self.assertFalse((self.tmp / 'bundle/a.bin').exists())
        self.assertEqual(list((self.tmp / 'bundle').rglob('*.part')), [])
        self.assertEqual(self.server.requests.count('/a.bin'), 1, 'a wrong hash must not be retried')

    def test_a_corrupted_existing_file_is_replaced(self):
        (self.tmp / 'bundle').mkdir()
        (self.tmp / 'bundle/a.bin').write_bytes(b'rotten')
        self.run_fetch()
        self.assertEqual((self.tmp / 'bundle/a.bin').read_bytes(), b'alpha')

    def test_manifest_and_sources_must_agree(self):
        del self.sources['a.bin']
        self.write()
        with self.assertRaisesRegex(ValueError, 'differ'):
            self.run_fetch()

    def test_a_local_source_must_match_its_hash(self):
        (self.tmp / 'toolchain/locks/local.json').write_bytes(b'{"x":2}')
        with self.assertRaisesRegex(ValueError, 'does not match the manifest'):
            self.run_fetch()

    def test_a_local_source_cannot_leave_the_toolchain(self):
        (self.tmp / 'outside.txt').write_bytes(b'x')
        self.manifest['local.json'] = sha(b'x')
        self.sources['local.json'] = 'local:../outside.txt'
        self.write()
        with self.assertRaisesRegex(ValueError, 'outside the toolchain'):
            self.run_fetch()

    def test_plain_http_to_another_host_is_refused(self):
        self.sources['a.bin'] = 'http://example.com/a.bin'
        self.write()
        with self.assertRaisesRegex(ValueError, 'non-HTTPS'):
            self.run_fetch()

    def test_an_unlisted_file_in_the_bundle_fails_the_final_check(self):
        (self.tmp / 'bundle').mkdir()
        (self.tmp / 'bundle/extra.bin').write_bytes(b'unlisted')
        with self.assertRaisesRegex(SystemExit, 'extra'):
            self.run_fetch()

    def test_unsafe_manifest_paths_are_rejected(self):
        for name in ('../x', '/x', 'a//b'):
            (self.tmp / 'SHA256SUMS').write_text(f'{sha(b"x")}  {name}\n')
            with self.assertRaises(ValueError, msg=name):
                fv.read_manifest(self.tmp / 'SHA256SUMS')


class RealAarch64Locks(unittest.TestCase):
    """The committed manifest, source map and lock files describe one consistent bundle."""

    locks = ROOT / 'toolchain/aarch64/locks'
    platform = 'linux-aarch64'

    def test_manifest_and_sources_cover_the_same_files(self):
        manifest = fv.read_manifest(self.locks / 'SHA256SUMS')
        sources = json.loads((self.locks / 'sources.json').read_text())
        self.assertEqual(set(manifest), set(sources))

    def test_every_source_is_pinned_https_or_a_repository_file(self):
        sources = json.loads((self.locks / 'sources.json').read_text())
        manifest = fv.read_manifest(self.locks / 'SHA256SUMS')
        for name, source in sources.items():
            if source.startswith('local:'):
                origin = ROOT / 'toolchain' / source[len('local:'):]
                self.assertEqual(fv.sha256_file(origin), manifest[name], name)
            else:
                self.assertTrue(source.startswith('https://'), name)
                self.assertNotIn('/main/', source, f'{name}: pin a commit or release, not a branch')

    def test_requirement_hashes_are_the_hashes_of_the_listed_files(self):
        manifest = fv.read_manifest(self.locks / 'SHA256SUMS')
        files = {p.rsplit('/', 1)[1]: h for p, h in manifest.items() if p.startswith('wheels/')}
        hashes = set(files.values())
        count = 0
        for line in (self.locks / 'requirements-hashed.txt').read_text().splitlines():
            self.assertRegex(line, r'^[A-Za-z0-9_.-]+==[^ ]+( --hash=sha256:[0-9a-f]{64})+$')
            for digest in line.split('--hash=sha256:')[1:]:
                self.assertIn(digest.strip(), hashes, line)
            count += 1
        self.assertEqual(count, len(files), 'one file per requirement')

    def test_conda_lock_is_an_explicit_list_for_the_platform_with_md5(self):
        lines = (self.locks / 'conda-explicit.txt').read_text().splitlines()
        self.assertIn(f'# platform: {self.platform}', lines)
        self.assertIn('@EXPLICIT', lines)
        urls = [line for line in lines if line.startswith('https://')]
        self.assertGreater(len(urls), 300)
        for url in urls:
            self.assertRegex(url, rf'^https://conda\.anaconda\.org/conda-forge/({self.platform}|noarch)/[^#/ ]+#[0-9a-f]{{32}}$')
        self.assertEqual(len(urls), len(set(urls)))

    def test_architecture_independent_files_match_the_amd64_bundle(self):
        amd64 = fv.read_manifest(ROOT / 'toolchain/locks/SHA256SUMS')
        arm = fv.read_manifest(self.locks / 'SHA256SUMS')
        for name in ('sans.ttf', 'serif.ttf', 'package.json', 'package-lock.json', 'OFL-NotoTC.txt', 'OFL-NotoSerifTC.txt'):
            self.assertEqual(arm[name], amd64[name], name)
        for name in [n for n in amd64 if n.startswith('tessdata/')]:
            self.assertEqual(arm[name], amd64[name], name)
        for name in ('micromamba', 'libreoffice.tar.gz', 'requirements-hashed.txt'):
            self.assertNotEqual(arm[name], amd64[name], f'{name} is architecture-specific')


class RealAmd64Locks(RealAarch64Locks):
    """The audited amd64 bundle can be rebuilt from public sources as well (the same checks, with the amd64 platform)."""

    locks = ROOT / 'toolchain/locks'
    platform = 'linux-64'

    def test_requirement_hashes_are_the_hashes_of_the_listed_files(self):
        manifest = fv.read_manifest(self.locks / 'SHA256SUMS')
        files = {digest for name, digest in manifest.items() if name.startswith('wheels/')}
        listed = set()
        for line in (self.locks / 'requirements-hashed.txt').read_text().splitlines():
            self.assertRegex(line, r'^[A-Za-z0-9_.-]+==[^ ]+( --hash=sha256:[0-9a-f]{64})+$')
            listed.update(digest.strip() for digest in line.split('--hash=sha256:')[1:])
        self.assertEqual(listed, files, 'every listed file is a requirement hash, and the other way round')

    def test_architecture_independent_files_match_the_amd64_bundle(self):
        self.skipTest('this is the amd64 bundle itself')

    def test_jieba_comes_from_its_hash_locked_source_archive(self):
        manifest = fv.read_manifest(self.locks / 'SHA256SUMS')
        self.assertIn('wheels/jieba-0.42.1.tar.gz', manifest)
        self.assertEqual([name for name in manifest if 'jieba' in name and name.endswith('.whl')], [],
                         'PyPI has no jieba wheel; a locally built one cannot be rebuilt from public sources')


if __name__ == '__main__':
    unittest.main()
