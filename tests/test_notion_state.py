"""F1 (Notion step 1): the state a confirmed save is checked against is the WHOLE ledger record, not only its page id.
Run: python3 -m unittest tests.test_notion_state

basis() names what the ledger says about an exploration: page id, content key, save time, title, url, archive marks,
earlier pages and unresolved creates. A save confirmed for one state is refused ('changed', before any Notion request)
when the record changed meanwhile, also when only its content key, save time or title changed under the same page id, or
when the file was replaced or restored from another copy. A copy that says the same thing (byte-equal, or re-serialized)
is the same state: meaning is compared, not the file. Everything is mocked: a fake Notion on 127.0.0.1, an in-memory token."""
import json, os, sys, tempfile, threading, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT)); sys.path.insert(0, str(ROOT / 'tests'))
import notion_link  # noqa: E402
from test_notion import FakeNotion, TOKEN, DEST, NOTE  # noqa: E402


class LedgerState(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.fake = FakeNotion(); self.addCleanup(self.fake.close)
        self.dir = Path(self.tmp.name) / 'notion'
        self.link = notion_link.NotionLink(directory=self.dir, store=notion_link.MemoryStore(), base=self.fake.base, sleep=lambda s: None)
        self.link.connect(TOKEN, f'https://www.notion.so/x/Cafe-{DEST}')
    def posts(self): return len(self.fake.writes('POST', '/v1/pages'))
    def ledger_bytes(self): return self.file.read_bytes() if self.file.exists() else None
    def refused(self, fn):
        with self.assertRaises(notion_link.NotionError) as e: fn()
        return e.exception

    @property
    def file(self): return self.dir / 'notion-pages.json'

    def replace(self, change, *, raw=None):
        """Replace the ledger file atomically (temp file + os.replace), as a restore or another writer would."""
        led = json.loads(self.file.read_text('utf-8')); change(led)
        tmp = self.file.with_suffix('.restore.tmp')
        tmp.write_text(raw if raw is not None else json.dumps(led, ensure_ascii=False), 'utf-8'); os.replace(tmp, self.file)

    def stale_refused(self, seen):
        posts, before = self.posts(), self.ledger_bytes()
        e = self.refused(lambda: self.link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=seen))
        self.assertEqual(e.code, 'changed', e)
        self.assertEqual((self.posts(), self.ledger_bytes()), (posts, before), 'refused before any request; ledger untouched')
        self.assertEqual(self.fake.writes('PATCH'), [], 'no existing page is written')

    def saved_page(self):
        self.link.save('mem', '기억', NOTE, content_key='key-old')
        return self.link.lookup('mem')['basis']

    def test_same_page_other_content_key(self):
        seen = self.saved_page()
        self.replace(lambda m: m['mem'].update(contentKey='key-new'))
        self.assertNotEqual(self.link.lookup('mem')['basis'], seen)
        self.stale_refused(seen)

    def test_same_page_other_save_time(self):
        seen = self.saved_page()
        self.replace(lambda m: m['mem'].update(savedAt='2026-01-01T00:00:00+00:00'))
        self.stale_refused(seen)

    def test_same_page_other_title(self):
        seen = self.saved_page()
        self.replace(lambda m: m['mem'].update(title='다른 제목'))
        self.stale_refused(seen)

    def test_replaced_by_a_copy_that_says_the_same_is_the_same_state(self):
        """Not a file-identity check: a byte-equal copy and a re-serialized copy (other key order, indentation) are accepted."""
        seen = self.saved_page(); raw = self.file.read_bytes()
        self.replace(lambda m: None, raw=raw.decode('utf-8'))
        self.assertEqual(self.link.lookup('mem')['basis'], seen, 'byte-equal copy')
        self.replace(lambda m: None, raw=json.dumps({k: dict(reversed(list(v.items()))) for k, v in json.loads(raw).items()}, indent=2, ensure_ascii=False))
        self.assertNotEqual(self.file.read_bytes(), raw)
        self.assertEqual(self.link.lookup('mem')['basis'], seen, 're-serialized copy')
        posts = self.posts()
        self.assertEqual(self.link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=seen)['action'], 'new')
        self.assertEqual(self.posts() - posts, 1)

    def test_deleted_then_restored(self):
        """Deleted: refused (store_missing), nothing sent. Restored from an OLDER copy: the newer state's confirmation is
        refused, and so is the old one's against the newer copy. Restored to the same content: accepted."""
        self.link.save('mem', '기억', NOTE, content_key='k1'); old_raw = self.file.read_text('utf-8'); old = self.link.lookup('mem')['basis']
        self.link.save('mem', '기억', NOTE, mode='new', confirm=True, content_key='k2', expect=old); new = self.link.lookup('mem')['basis']
        new_raw = self.file.read_text('utf-8'); self.assertNotEqual(old, new)
        self.file.unlink(); posts = self.posts()
        e = self.refused(lambda: self.link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=new))
        self.assertEqual(e.code, 'store_missing'); self.assertEqual(self.posts(), posts)
        self.replace(lambda m: None, raw=old_raw) if self.file.exists() else self.file.write_text(old_raw, 'utf-8')
        self.stale_refused(new)                                            # older copy back: the newer state is gone
        self.replace(lambda m: None, raw=new_raw)
        self.stale_refused(old)                                            # newer copy back: the older confirmation is stale
        self.assertEqual(self.link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=new)['action'], 'new')
        self.assertEqual(self.posts() - posts, 1)

    def test_an_old_expect_is_never_used_again(self):
        seen = self.saved_page()
        made = self.link.save('mem', '기억', NOTE, mode='new', confirm=True, content_key='k2', expect=seen)
        self.stale_refused(seen)                                           # the same confirmation sent again
        self.assertEqual(made['basis'], self.link.lookup('mem')['basis'], "the save's answer names the state it made")

    def test_verification_after_create_does_not_make_the_answer_stale(self):
        """baseline/remoteHash are written after the create answered (CURIVEN's read-back). The basis the save returned
        still names the record: a later confirmation with it is not refused falsely."""
        made = self.link.save('mem', '기억', NOTE, content_key='k1')
        stored = self.link.mapping()['mem']; self.assertIn(stored.get('baseline'), ('verified', 'unverified'))
        self.assertEqual(made['basis'], self.link.lookup('mem')['basis'])
        self.assertEqual(self.link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=made['basis'])['action'], 'new')

    def test_archive_and_reconnect_change_the_state(self):
        made = self.link.save('mem', '기억', NOTE); pid = self.link.mapping()['mem']['pageId']
        self.fake.pages[pid]['in_trash'] = True
        self.assertEqual(self.refused(lambda: self.link.check('mem')).code, 'archived')
        self.stale_refused(made['basis'])                                  # the record now says "in the trash"
        archived = self.link.lookup('mem')['basis']
        self.fake.pages[pid]['in_trash'] = False; out = self.link.reconnect('mem')
        self.assertEqual(out['basis'], self.link.lookup('mem')['basis'], 'reconnect answers with the new basis')
        self.stale_refused(archived)
        self.assertEqual(self.link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=out['basis'])['action'], 'new')

    def test_concurrent_presses_with_one_current_state(self):
        """Two presses (tabs, profiles) confirmed against the same current state at once: one new page, never two."""
        seen = self.saved_page(); posts = self.posts(); out = []; go = threading.Barrier(2)
        def press():
            go.wait()
            try: out.append(self.link.save('mem', '기억', NOTE, mode='new', confirm=True, expect=seen)['action'])
            except notion_link.NotionError as e: out.append(e.code)
        ts = [threading.Thread(target=press) for _ in range(2)]
        for t in ts: t.start()
        for t in ts: t.join()
        self.assertEqual(self.posts() - posts, 1, out); self.assertEqual(sorted(out)[-1], 'new'); self.assertIn(sorted(out)[0], ('busy', 'changed'))

    def test_nothing_new_is_stored(self):
        self.saved_page(); stored = self.link.mapping()['mem']
        self.assertFalse({'basis', 'expect', 'version', 'stateId'} & set(stored), 'the ledger format is unchanged')


if __name__ == '__main__':
    unittest.main()
