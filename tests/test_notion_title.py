"""W1-N1 (Notion step 1): the title a saved page was made with is given to the browser, read-only, so the completion line
can tell a title-only change from "no change". Run: python3 -m unittest tests.test_notion_title

The content key covers the note's text only; the ledger has always kept each page's title (save() stores the title after
its rule: whitespace runs → one space, trimmed, first 200 characters, or the default). lookup() (the browser's
/api/notion/entry) and the save answer now carry that stored title next to what they carried before. entry(), the ledger,
the content key and basis() are unchanged; nothing new is stored. Everything is mocked: a fake Notion on 127.0.0.1."""
import json, sys, tempfile, unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT)); sys.path.insert(0, str(ROOT / 'tests'))
import notion_link  # noqa: E402
from test_notion import FakeNotion, TOKEN, DEST, NOTE  # noqa: E402


class SavedTitle(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.addCleanup(self.tmp.cleanup)
        self.fake = FakeNotion(); self.addCleanup(self.fake.close)
        self.dir = Path(self.tmp.name) / 'notion'
        self.link = notion_link.NotionLink(directory=self.dir, store=notion_link.MemoryStore(), base=self.fake.base, sleep=lambda s: None)
        self.link.connect(TOKEN, f'https://www.notion.so/x/Cafe-{DEST}')
    def ledger_bytes(self):
        f = self.dir / 'notion-pages.json'; return f.read_bytes() if f.exists() else None

    def test_saved_page_title_is_given_with_the_lookup_and_the_save_answer(self):
        r = self.link.save('mem', '  기억의\t원리\n  ', NOTE, content_key='k1')
        self.assertEqual(r['title'], '기억의 원리', 'the title as stored (the server rule applied)')
        self.assertEqual(self.link.mapping()['mem']['title'], r['title'])
        self.assertEqual(self.fake.pages[self.link.mapping()['mem']['pageId']]['title'], r['title'], 'and as the page was made')
        before = self.ledger_bytes(); b = self.link.lookup('mem')
        self.assertEqual(b['title'], '기억의 원리'); self.assertEqual(b['basis'], r['basis'], 'basis unchanged by giving the title')
        self.assertEqual(b['saved'], self.link.entry('mem')); self.assertEqual(set(b['saved']), {'url', 'savedAt', 'contentKey'}, 'entry() unchanged')
        self.assertEqual(self.ledger_bytes(), before, 'reading stores nothing')

    def test_default_and_long_titles_are_given_as_stored(self):
        self.assertEqual(self.link.save('a', ' \u3000 ', NOTE)['title'], 'CURIVEN 학습 노트')
        long = '가' * 250 + ' 끝'; t = self.link.save('b', long, NOTE)['title']
        self.assertEqual(t, '가' * 200); self.assertEqual(self.link.lookup('b')['title'], t)

    def test_no_title_without_a_saved_page(self):
        self.assertEqual(self.link.lookup('none'), {'saved': None, 'basis': 'none'}, 'nothing saved: nothing new in the answer')
        self.fake.fail['POST /v1/pages'] = {'status': 503, 'once': True}
        with self.assertRaises(notion_link.NotionError) as e: self.link.save('lost', '보낸 제목', NOTE)
        self.assertEqual(e.exception.code, 'unconfirmed')
        b = self.link.lookup('lost'); self.assertTrue(b['saved']['unconfirmed']); self.assertNotIn('title', b, 'an unresolved create has no page title')

    def test_trashed_and_reconnected_pages_keep_their_title(self):
        self.link.save('mem', '휴지통 시험', NOTE, content_key='k1'); pid = self.link.mapping()['mem']['pageId']
        self.fake.pages[pid]['in_trash'] = True
        with self.assertRaises(notion_link.NotionError) as e: self.link.check('mem')
        self.assertEqual(e.exception.code, 'archived')
        b = self.link.lookup('mem'); self.assertTrue(b['saved']['archived']); self.assertEqual(b['title'], '휴지통 시험')
        self.fake.pages[pid]['in_trash'] = False
        r = self.link.reconnect('mem'); self.assertEqual(r['title'], '휴지통 시험'); self.assertEqual(r['saved'], self.link.entry('mem'))

    def test_a_new_page_answers_with_its_own_title(self):
        self.link.save('mem', '첫 제목', NOTE, content_key='k1'); seen = self.link.lookup('mem')['basis']
        r = self.link.save('mem', '두 번째 제목', NOTE, mode='new', content_key='k1', confirm=True, expect=seen)
        self.assertEqual(r['title'], '두 번째 제목'); self.assertEqual(self.link.lookup('mem')['title'], '두 번째 제목')
        self.assertEqual(self.link.mapping()['mem']['previous'][0]['title'], '첫 제목', 'the first page\'s title stays in the history')


if __name__ == '__main__':
    unittest.main()
