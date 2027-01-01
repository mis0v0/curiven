"""Content-Security-Policy and static-file checks. Run: python3 -m unittest tests.test_csp

The page must work under a policy without 'unsafe-inline' or 'unsafe-eval': no inline <script> or <style>, no
style="" or on*="" attributes, and every script and stylesheet served by server.py itself with the right MIME type.
tests/csp.e2e.test.js checks the same policy in Chromium (no violation on the learner's normal journey)."""
import re, unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parent.parent
import sys; sys.path.insert(0, str(ROOT))
from tests.test_chatgpt import LiveServer  # noqa: E402
import server  # noqa: E402

EXPECTED = {
    'default-src': ["'none'"], 'script-src': ["'self'"], 'style-src': ["'self'"], 'connect-src': ["'self'"],
    'base-uri': ["'none'"], 'form-action': ["'none'"], 'object-src': ["'none'"], 'frame-ancestors': ["'none'"],
}


def parse(policy):
    out = {}
    for part in policy.split(';'):
        words = part.split()
        if words: out[words[0]] = words[1:]
    return out


class Policy(unittest.TestCase):
    def test_exact_directives(self):
        self.assertEqual(parse(server.CSP), EXPECTED)

    def test_no_unsafe_or_wildcard_sources(self):
        for bad in ["'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", "'wasm-unsafe-eval'", '*', 'http:', 'https:', 'data:', 'blob:', 'filesystem:']:
            self.assertNotIn(bad, server.CSP.split(), bad)


class PageSource(unittest.TestCase):
    """The HTML the policy applies to has nothing inline that the policy would block."""
    def setUp(self):
        self.html = (ROOT / 'index.html').read_text(encoding='utf-8')

    def test_no_inline_script_or_style(self):
        scripts = re.findall(r'<script\b([^>]*)>(.*?)</script>', self.html, re.S | re.I)
        self.assertTrue(scripts)
        for attrs, body in scripts:
            self.assertRegex(attrs, r'^\s+src="/[\w.-]+\.js"$', attrs); self.assertEqual(body, '')
        self.assertNotRegex(self.html, r'(?i)<style\b')
        self.assertNotRegex(self.html, r'(?i)\sstyle\s*=')
        self.assertNotRegex(self.html, r'(?i)\son[a-z]+\s*=')
        self.assertNotRegex(self.html, r'(?i)javascript:')

    def test_every_referenced_asset_is_served(self):
        refs = re.findall(r'<script src="([^"]+)"', self.html) + re.findall(r'<link rel="stylesheet" href="([^"]+)"', self.html)
        self.assertIn('/app.js', refs); self.assertIn('/app.css', refs)
        for r in refs: self.assertIn(r, server.STATIC, r)

    def test_scripts_use_no_string_evaluation(self):
        for f in sorted(ROOT.glob('*.js')):
            src = f.read_text(encoding='utf-8')
            for pat in [r'\beval\s*\(', r'new\s+Function\s*\(', r'set(Timeout|Interval)\s*\(\s*[\'"`]', r'\.innerHTML\s*=', r'insertAdjacentHTML',
                        r'document\.write', r"setAttribute\(\s*['\"](style|on[a-z]+)['\"]", r'\.cssText\s*=']:
                self.assertNotRegex(src, pat, f'{f.name}: {pat}')


class Served(LiveServer):
    def test_policy_on_page_assets_and_api(self):
        for path in ['/', '/index.html', '/app.js', '/app.css', '/api/status']:
            code, headers, _ = self.request(path)
            self.assertEqual(code, 200, path)
            self.assertEqual(headers['Content-Security-Policy'], server.CSP, path)
            self.assertEqual(headers['X-Content-Type-Options'], 'nosniff', path)
            self.assertEqual(headers['X-Frame-Options'], 'DENY', path)
            self.assertEqual(headers['Referrer-Policy'], 'no-referrer', path)
            self.assertEqual(headers['Cross-Origin-Resource-Policy'], 'same-origin', path)
            self.assertEqual(headers['Cache-Control'], 'no-store', path)

    def test_mime_types_and_content(self):
        for path, mime, f in [('/app.js', 'text/javascript; charset=utf-8', 'app.js'), ('/app.css', 'text/css; charset=utf-8', 'app.css'),
                              ('/', 'text/html; charset=utf-8', None)]:
            code, headers, body = self.request(path)
            self.assertEqual(headers['Content-Type'], mime, path)
            if f: self.assertEqual(body, (ROOT / f).read_bytes(), path)

    def test_csrf_token_only_in_the_page(self):
        _, _, page = self.request('/')
        self.assertIn(f'name="curiven-csrf" content="{server.CSRF_TOKEN}"'.encode(), page)
        for path in ['/app.js', '/app.css']:
            self.assertNotIn(server.CSRF_TOKEN.encode(), self.request(path)[2], path)


if __name__ == '__main__':
    unittest.main()
