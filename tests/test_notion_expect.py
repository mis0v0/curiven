"""X1 (Notion step 1): a confirmed save is for the ledger state the learner saw, checked at the final save boundary.
Run: python3 -m unittest tests.test_notion_expect

save(expect=...) is refused ('changed') before any Notion request when the ledger no longer says what the learner was
shown: another tab, browser profile or PROCESS saved in between. The ledger format is unchanged (basis() is computed from
the stored record). Everything is mocked: a fake Notion on 127.0.0.1 and an in-memory token."""
import json, os, subprocess, sys, tempfile, threading, time, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT)); sys.path.insert(0, str(ROOT / 'tests'))
import notion_link  # noqa: E402
from test_notion import FakeNotion, TOKEN, DEST, NOTE  # noqa: E402


class Expect(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.fake = FakeNotion(); self.addCleanup(self.fake.close)
        self.dir = Path(self.tmp.name) / 'notion'; self.store = notion_link.MemoryStore()   # one token, as in one server
        self.link = self.make_link(); self.link.connect(TOKEN, f'https://www.notion.so/x/Cafe-{DEST}')
    def make_link(self):
        return notion_link.NotionLink(directory=self.dir, store=self.store, base=self.fake.base, sleep=lambda s: None)
    def posts(self): return len(self.fake.writes('POST', '/v1/pages'))
    def ledger_bytes(self):
        p = self.dir / 'notion-pages.json'
        return p.read_bytes() if p.exists() else None
    def refused(self, fn):
        with self.assertRaises(notion_link.NotionError) as e: fn()
        return e.exception

    def test_lookup_names_the_state_and_entry_stays_as_it_was(self):
        a = self.link.lookup('mem'); self.assertEqual(a, {'saved': None, 'basis': 'none'})
        r = self.link.save('mem', '기억', NOTE, content_key='k1', expect='none')
        b = self.link.lookup('mem')
        self.assertEqual(b['saved'], self.link.entry('mem'), 'lookup carries exactly what entry() says')
        self.assertEqual(set(self.link.entry('mem')), {'url', 'savedAt', 'contentKey'}, 'entry() unchanged')
        self.assertEqual(r['basis'], b['basis']); self.assertNotEqual(b['basis'], 'none')
        self.assertEqual(self.link.lookup('mem')['basis'], b['basis'], 'stable while nothing changes')
        n = self.link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=b['basis'])
        self.assertNotEqual(n['basis'], b['basis'], 'each page has its own basis')
        stored = self.link.mapping()['mem']
        self.assertFalse({'basis', 'expect'} & set(stored), 'nothing new is stored in the ledger')

    def test_first_save_confirmed_on_no_page_is_refused_after_another_save(self):
        """X1: the learner saw 'no page'; meanwhile another profile saved. The press must not make a second page."""
        seen = self.link.lookup('mem')['basis']
        self.make_link().save('mem', '다른 프로필', NOTE)                      # the other profile (same ledger)
        before, posts = self.ledger_bytes(), self.posts()
        for mode, confirm in (('update', False), ('new', True)):
            e = self.refused(lambda: self.link.save('mem', '기억', NOTE, mode=mode, confirm=confirm, expect=seen))
            self.assertEqual((e.status, e.code), (409, 'changed'), mode)
        self.assertEqual(self.posts(), posts, 'no request reached Notion'); self.assertEqual(self.ledger_bytes(), before, 'ledger untouched')
        self.assertEqual(len(self.fake.pages), 2, 'destination + the other profile\'s page only')

    def test_new_page_confirmed_for_page_a_is_refused_when_the_ledger_moved_on(self):
        self.link.save('mem', '기억', NOTE); seen = self.link.lookup('mem')['basis']
        self.make_link().save('mem', '다른 탭', NOTE, mode='new', confirm=True)
        posts = self.posts(); e = self.refused(lambda: self.link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=seen))
        self.assertEqual(e.code, 'changed'); self.assertEqual(self.posts(), posts)

    def test_unresolved_create_has_its_own_basis(self):
        none = self.link.lookup('mem')['basis']
        self.fake.fail['POST /v1/pages'] = {'status': 502, 'once': True}
        self.assertEqual(self.refused(lambda: self.link.save('mem', '기억', NOTE)).code, 'unconfirmed')
        u = self.link.lookup('mem'); self.assertTrue(u['saved']['unconfirmed']); self.assertNotIn(u['basis'], (none,))
        posts = self.posts()
        self.assertEqual(self.refused(lambda: self.link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=none)).code, 'changed')
        self.assertEqual(self.posts(), posts)
        self.assertEqual(self.link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=u['basis'])['action'], 'new', 'confirmed for what it is')

    def test_without_expect_the_rules_are_unchanged(self):
        self.link.save('mem', '기억', NOTE)
        self.assertEqual(self.refused(lambda: self.link.save('mem', '기억', NOTE)).code, 'update_disabled')
        self.assertEqual(self.refused(lambda: self.link.save('mem', '기억', NOTE, mode='new')).code, 'confirm_required')
        self.assertEqual(self.refused(lambda: self.link.save('mem', '기억', NOTE, mode='overwrite', confirm=True)).code, 'overwrite_disabled')
        self.assertEqual(self.link.save('mem', '기억', NOTE, mode='new', confirm=True)['action'], 'new')
        self.assertEqual(self.fake.writes('PATCH'), [], 'never a write into a page')

    def test_two_confirmed_new_pages_for_the_same_state_make_one_page(self):
        """Same basis pressed twice at once (double press, two tabs): one page; the other is refused or busy, never sent."""
        self.link.save('mem', '기억', NOTE); seen = self.link.lookup('mem')['basis']; posts = self.posts()
        self.fake.before_write.append(lambda m, p: time.sleep(0.4))
        out = []
        def go(link):
            try: out.append(link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=seen)['action'])
            except notion_link.NotionError as e: out.append(e.code)
        ts = [threading.Thread(target=go, args=(l,)) for l in (self.link, self.make_link())]
        for t in ts: t.start()
        for t in ts: t.join()
        self.assertEqual(self.posts() - posts, 1, out); self.assertEqual(sorted(out)[-1], 'new'); self.assertIn(sorted(out)[0], ('busy', 'changed'))

    def test_another_process_saves_first(self):
        """A separate Python process (its own NotionLink, same ledger folder) makes the first page; this one's press is refused."""
        seen = self.link.lookup('mem')['basis']
        code = ('import sys; sys.path.insert(0, sys.argv[1]); import notion_link; from pathlib import Path\n'
                'l = notion_link.NotionLink(directory=Path(sys.argv[2]), store=notion_link.MemoryStore(), base=sys.argv[3], sleep=lambda s: None)\n'
                'l.connect(sys.argv[4], sys.argv[5]); print(l.save("mem", "other process", "# x\\n")["action"])')
        env = {**os.environ, 'CURIVEN_TEST': '1', 'PYTHONDONTWRITEBYTECODE': '1'}
        r = subprocess.run([sys.executable, '-c', code, str(ROOT), str(self.dir), self.fake.base, TOKEN, f'https://www.notion.so/x/Cafe-{DEST}'],
                           capture_output=True, text=True, env=env, timeout=60)
        self.assertEqual(r.stdout.strip(), 'created', r.stderr)
        posts, before = self.posts(), self.ledger_bytes()
        self.assertEqual(self.refused(lambda: self.link.save('mem', '기억', NOTE, expect=seen)).code, 'changed')
        self.assertEqual((self.posts(), self.ledger_bytes()), (posts, before))


if __name__ == '__main__':
    unittest.main()
