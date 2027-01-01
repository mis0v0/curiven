// Notion step 1 corrections: what the completion screen says WHILE it is still finding out.
//   D1 – re-reading CURIVEN's ledger never looks like "not saved yet" and never offers a save.
//   C1 – "saved" is not written to the live status line before the note was compared with the saved content key.
//   B7 – the same instants written in another time zone are not a changed note; changed instants are.
//   NODE_PATH=<dir>/node_modules node --test --test-timeout=180000 tests/notion_recheck.e2e.test.js
// /api/notion/* is MOCKED in the browser (a ledger per exploration, answers can be held back): nothing reaches Notion.
'use strict';
const {isolatedEnv}=require('./isolation.js');
const test=require('node:test');const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const fs=require('node:fs');const path=require('node:path');
const {chromium}=require('playwright-core');

const ROOT=path.resolve(__dirname,'..');
const PORT=String(7900+Math.floor(Math.random()*90));const URL=`http://127.0.0.1:${PORT}/`;
const SQLI=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/scaffold_sqli_lesson.json'),'utf8'));
const KEY='curiven-v01-personal',PKEY='curiven-profile-v1';
const PROFILE={version:1,nickname:'',interests:['독서'],meaning:'',approach:'mixed',depth:'beginner',createdAt:1,updatedAt:1};
const PAGE={id:'1a2b3c4d-5e6f-4071-8293-a4b5c6d7e8f9',title:'CURIVEN 노트',url:'https://www.notion.so/1a2b3c4d5e6f40718293a4b5c6d7e8f9'};
const FAIL=/^CURIVEN의 Notion 저장 기록을 확인하지 못했어요\./,STALE=/^Notion 페이지는 그 전 상태예요\./,CHECKING=/^Notion에 저장한 페이지가 있어요\. 지금 노트와 같은지 확인하고 있어요…$/;
const SAME=/^Notion에 저장됨 · .* · 저장한 뒤 CURIVEN에서 바뀐 내용 없음$/,CANNOT=/^Notion에 저장됨 · .* · 지금 노트와 같은지 확인할 수 없어요$/;
const T0=Date.parse('2026-12-29T03:00:00Z');   // 12:00 in Seoul, 03:00 UTC: the same calendar day
const rec=(id,x={})=>({id,topic:'SQL Injection '+id,interest:'',level:'beginner',stage:5,maxStage:5,lesson:SQLI,prediction:'',scenarios:[],drafts:[],feedback:null,events:[],createdAt:T0,updatedAt:T0,complete:true,...x});
/** W1-N1 – the real server's answer contract (notion_link.py), mock data only. The mock keeps each exploration's record the
    way notion_link.py stores it in notion-pages.json, and builds every answer from that record by the server's own rules:
    serverTitle: save()'s title rule (Python \\s runs → one space, trimmed, first 200 code points, or the default title);
    savedTitleOf: the title a page of this exploration got when its note was as it is (from the note module, not notion-ui.js);
    basisOf: NotionLink.basis() – 'none' without a page or unresolved create, else the first 24 hex digits of the SHA-256 of
      the canonical JSON (sorted keys, ',' and ':' separators, non-ASCII as is) of the WHOLE record but baseline/remoteHash,
      its page id in canonical form;
    lookupAnswer: lookup() – {saved: _entry_of(record), basis}, and the stored title beside them only for a page with a text title;
    created/unresolvedCreate/saveAnswer: what save() stores for a page it made (an earlier page → previous, an unresolved
      create → unresolved) or for a create it could not confirm, and what it answers.
    The test "mock answers follow notion_link.py" runs notion_link.py itself on the same records and the same requests. */
const crypto=require('node:crypto');
const serverTitle=t=>Array.from(String(t||'').replace(/[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g,' ').replace(/^ | $/g,'')).slice(0,200).join('')||'CURIVEN 학습 노트';
const savedTitleOf=l=>{const C=require('../concept-note.js');return serverTitle(C.noteFor(l).title||l.lesson?.title||l.topic)};
const canonId=v=>{const s=String(v??'').trim().toLowerCase().replace(/-/g,'');return /^[0-9a-f]{32}$/.test(s)?[s.slice(0,8),s.slice(8,12),s.slice(12,16),s.slice(16,20),s.slice(20)].join('-'):null};
const pageIdOf=seed=>canonId(crypto.createHash('sha256').update(String(seed)).digest('hex').slice(0,32));
const pyJson=v=>v===null||typeof v!=='object'?JSON.stringify(v):Array.isArray(v)?`[${v.map(pyJson).join(',')}]`:`{${Object.keys(v).filter(k=>v[k]!==undefined).sort().map(k=>JSON.stringify(k)+':'+pyJson(v[k])).join(',')}}`;
const basisOf=m=>{if(!(m&&(m.unconfirmed||m.pageId)))return 'none';const {baseline,remoteHash,...r}=m;if(r.pageId)r.pageId=canonId(r.pageId)||r.pageId;
 return crypto.createHash('sha256').update(pyJson(r),'utf8').digest('hex').slice(0,24)};
const entryOf=m=>{if(m&&m.unconfirmed)return {unconfirmed:true,at:m.at??null};if(!(m&&m.pageId))return null;
 const out={url:m.url??null,savedAt:m.savedAt??null,contentKey:m.contentKey??null};return m.archivedAt?{...out,archived:true,archivedAt:m.archivedAt}:out};
const lookupAnswer=m=>{const saved=entryOf(m),out={saved,basis:basisOf(m)};if(saved&&!saved.unconfirmed&&typeof m.title==='string')out.title=m.title;return out};
const pick=(m,keys)=>Object.fromEntries(keys.filter(k=>m[k]).map(k=>[k,m[k]]));
const kept=(prev,action)=>{prev=prev||{};const hist=[...(prev.previous||[])],older=[...(prev.unresolved||[])];
 if(action==='new'&&prev.pageId)hist.push({pageId:prev.pageId,url:prev.url??'',...pick(prev,['title','savedAt','archivedAt','archivedBy'])});
 if(prev.unconfirmed)older.push(pick(prev,['at','title','reason','reportedPageId','opId']));
 return {...(hist.length?{previous:hist}:{}),...(older.length?{unresolved:older}:{})}};
const created=(prev,action,{url,at,title,contentKey})=>({...kept(prev,action),pageId:canonId(url.slice(-32))||pageIdOf(url),url,savedAt:at,createdAt:at,
 title:serverTitle(title),contentKey:contentKey??null,baseline:'unknown'});
const unresolvedCreate=(prev,action,{at,title,opId,reason})=>({...kept(prev,action),unconfirmed:true,at,title:serverTitle(title),reason,opId});
const saveAnswer=(r,action)=>({url:r.url,savedAt:r.savedAt,action,contentKey:r.contentKey,basis:basisOf(r),title:r.title});
const CHANGED='이 탐험의 Notion 저장 기록이 그사이 바뀌었어요. 새 페이지는 만들지 않았어요. 지금 저장 상태를 확인한 뒤 다시 골라 주세요.';
const STORE_CORRUPT='CURIVEN의 Notion 저장 기록 파일이 손상돼서 아무것도 저장하지 않았어요. 원래 파일은 그대로 두고 복사본을 남겼어요.';
const UPDATE_DISABLED='이미 저장한 Notion 페이지는 CURIVEN이 바꾸지 않아요. Notion에서 고친 내용을 지킬 안전한 방법이 아직 없어서 업데이트를 꺼 두었어요. 원래 페이지는 그대로예요. 필요하면 새 페이지로 저장할 수 있어요.';
const OVERWRITE_OFF='Notion에서 바뀐 페이지를 덮어쓰는 기능은 꺼 두었어요. Notion의 내용은 그대로예요. 이 노트는 새 페이지로 저장할 수 있어요.',CONFIRM_NEW='새 페이지로 저장하려면 확인이 필요해요.';
/** The out-of-date confirmation: after a first save (and the lookup marked keep:'old'), another page is saved; a save confirmed
    against the state from before is refused ('changed'), carries no basis, and leaves the ledger as it was; then the two other
    refusals notion_link.py gives before anything is sent: a new page without confirm, and overwrite. */
const staleSteps=e=>[{do:'entry',eid:e,keep:'old'},{do:'save',eid:e,title:'다른 탭의 새 페이지',mode:'new',confirm:true,contentKey:'k-other',expect:'seen'},
 {do:'save',eid:e,title:'예전 상태에서 확인한 저장',mode:'new',confirm:true,contentKey:'k-late',expect:'@old'},{do:'entry',eid:e},
 {do:'save',eid:e,title:'확인 없이',mode:'new',contentKey:'k-x'},{do:'save',eid:e,title:'덮어쓰기',mode:'overwrite',contentKey:'k-x'},{do:'entry',eid:e},
 {do:'entry',eid:e,corrupt:true},{do:'entry',eid:e}];
/** The checks on staleSteps' answers (`at` = index of its first step), for the mock's run and notion_link.py's run alike. */
function checkStale(name,steps,at){const [old,other,late,after,noConfirm,overwrite,last]=steps.slice(at,at+7);
 assert.match(old.basis,/^[0-9a-f]{24}$/,name+': the first save has a basis');assert.equal(other.action,'new',name+': the ledger changed');assert.notEqual(other.basis,old.basis,name+': with another basis');
 assert.equal(late.error,'changed',name+': the out-of-date confirmation is refused');assert.equal(late.status,409);
 assert.deepEqual(late.fields,['code','error','ok'],name+': the refusal carries no basis');assert.ok(!('basis' in late),name+': no basis in the refusal');
 assert.equal(after.basis,other.basis,name+': the refusal left the ledger as it was');assert.equal(after.saved.contentKey,'k-other');
 assert.deepEqual([noConfirm.error,noConfirm.status,overwrite.error,overwrite.status],['confirm_required',400,'overwrite_disabled',409],name+': refused before anything is sent');
 for(const r of [noConfirm,overwrite])assert.deepEqual(r.fields,['code','error','ok'],name+': no basis in '+r.error);
 assert.equal(last.basis,other.basis,name+': and these refusals change nothing either');
 const [failed,again]=steps.slice(at+7,at+9);assert.deepEqual([failed.error,failed.status,failed.fields],['store_corrupt',500,['code','error','ok']],name+': a failed lookup, without a basis');
 assert.ok(!('basis' in failed)&&!('saved' in failed),name+': nothing about the record in a failed lookup');assert.equal(again.basis,other.basis,name+': read again: the record as it was');
 for(const r of [late,noConfirm,overwrite,failed])assert.ok(r.body.ok===false&&typeof r.body.error==='string'&&r.body.error.length>0&&r.body.code===r.error,name+': '+r.error+': a whole refusal')}

/** notion_link.py itself, for the contract test: (1) lookup() and basis() of the records the mock holds, written as a ledger
    file in a temporary folder; (2) the same requests against a real NotionLink talking to tests/test_notion.py's local fake
    Notion (127.0.0.1). Nothing reaches Notion. A step's expect is the basis this side last saw ('seen'), first saw ('first'),
    or saw at the lookup step marked keep:'name' ('@name'). A lookup step with corrupt:true is made while the ledger file is
    damaged (the mock: entryFails). */
const ORACLE=String.raw`
import json, sys, tempfile
from pathlib import Path
R = sys.argv[1]; sys.path[:0] = [R, R + '/tests']
import notion_link as N
from test_notion import FakeNotion, TOKEN, DEST, NOTE
# server.py notion_action answers a NotionError {'ok': False, 'error': message, 'code': code} with its status; the refusals
# below are built so. That line is checked here: if server.py answers otherwise, the contract fails instead of passing unseen.
assert "except notion_link.NotionError as e: self.reply(e.status, {'ok': False, 'error': e.message, 'code': e.code})" in Path(R, 'server.py').read_text('utf-8'), 'server.py answers NotionError differently'
q = json.load(sys.stdin); out = {}; f = FakeNotion()
try:
    with tempfile.TemporaryDirectory() as t:
        d = Path(t) / 'held'; d.mkdir(); (d / 'notion-pages.json').write_text(json.dumps(q['ledger'], ensure_ascii=False), 'utf-8')
        L = N.NotionLink(directory=d, store=N.MemoryStore(), base=f.base, sleep=lambda s: None)
        out['lookup'] = {e: L.lookup(e) for e in q['ledger']}; out['basis'] = {e: N.NotionLink.basis(r) for e, r in q['ledger'].items()}
        L = N.NotionLink(directory=Path(t) / 'live', store=N.MemoryStore(), base=f.base, sleep=lambda s: None)
        L.connect(TOKEN, f'https://www.notion.so/x/Cafe-{DEST}'); seen = {}; first = {}; kept = {}; steps = []
        for op in q['steps']:
            e = op['eid']; a = op['do']
            try:
                if a == 'entry' and op.get('corrupt'):
                    p = L.dir / 'notion-pages.json'; was = p.read_bytes() if p.exists() else None; p.write_bytes(b'{damaged')
                    try: r = L.lookup(e)
                    finally:
                        if was is None: p.unlink()
                        else: p.write_bytes(was)
                elif a == 'entry':
                    r = L.lookup(e); seen[e] = r['basis']; first.setdefault(e, r['basis'])
                    if op.get('keep'): kept[op['keep']] = r['basis']
                elif a == 'save':
                    if op.get('fail') == 'unconfirmed': f.fail['POST /v1/pages'] = {'status': 503}
                    if op.get('fail') == 'refused': f.fail['POST /v1/pages'] = {'status': 400, 'json': {'object': 'error', 'code': 'validation_error', 'message': 'bad'}}
                    w = str(op.get('expect') or ''); x = kept.get(w[1:]) if w.startswith('@') else {'seen': seen, 'first': first}.get(w, {}).get(e)
                    try: r = L.save(e, op['title'], NOTE, mode=op.get('mode', 'update'), content_key=op.get('contentKey'), confirm=op.get('confirm', False), expect=x)
                    finally: f.fail.pop('POST /v1/pages', None)
                    seen[e] = r['basis']
                elif a == 'check':
                    f.pages[L.mapping()[e]['pageId']]['in_trash'] = True; r = L.check(e)
                elif a == 'reconnect':
                    f.pages[L.mapping()[e]['pageId']]['in_trash'] = False; r = L.reconnect(e); seen[e] = r['basis']
            except N.NotionError as x:
                body = {'ok': False, 'error': x.message, 'code': x.code}; r = {'error': x.code, 'status': x.status, 'fields': sorted(body), 'body': body}
            steps.append(r)
        out['steps'] = steps
finally: f.close()
print(json.dumps(out, ensure_ascii=False))
`;
const oracle=q=>{const r=require('node:child_process').spawnSync('python3',['-c',ORACLE,ROOT],{input:JSON.stringify(q),encoding:'utf8',env:isolatedEnv({}),timeout:60000});
 assert.equal(r.status,0,'notion_link.py ran: '+r.stderr);return JSON.parse(r.stdout)};
/** An answer as the browser gets it from the mock. A refusal is kept whole: `body` is its JSON as it goes over the wire (ok,
    the error message, code, and any other field such as a basis; a missing field stays missing, null stays null) and is
    compared value for value; `status` is its HTTP status. For reading, its code is also given as `error`, every field but
    ok/error/code beside it, and the sorted names of its fields as `fields`. */
const answerOf=r=>{if(!(r&&r.status&&r.json&&r.json.ok===false))return r;const body=JSON.parse(JSON.stringify(r.json)),{ok,error,code,...rest}=body;
 return {...rest,error:code,status:r.status,fields:Object.keys(body).sort(),body}};
/** The same requests through the mock; arm(n, op) makes the mock fail the way op.fail asks. */
async function mockSteps(n,steps,arm=()=>{}){const seen={},first={},kept={},out=[];
 for(const op of steps){const e=op.eid,body={explorationId:e};let r;
  if(op.do==='entry'){if(op.corrupt)n.entryFails=1;r=answerOf(await n.handle('entry',body));if(r.basis){seen[e]=r.basis;if(!(e in first))first[e]=r.basis;if(op.keep)kept[op.keep]=r.basis}}
  else if(op.do==='save'){arm(n,op);const w=String(op.expect||''),x=w.startsWith('@')?kept[w.slice(1)]:{seen,first}[w]?.[e];
   r=answerOf(await n.handle('save',{...body,title:op.title,markdown:'노트',mode:op.mode||'update',contentKey:op.contentKey,...(op.confirm?{confirm:true}:{}),...(typeof x==='string'?{expect:x}:{})}));if(r.basis)seen[e]=r.basis}
  else if(op.do==='check'){arm(n,op);r=answerOf(await n.handle('check',body))}
  else if(op.do==='reconnect'){arm(n,op);r=answerOf(await n.handle('reconnect',body));if(r.basis)seen[e]=r.basis}
  out.push(r)}
 return out}
/** What must agree between two runs of the same requests: keys and value types everywhere; the values of action, title,
    contentKey, archived, unconfirmed, error, and a refusal's status, field names and whole body (message included); and which answers carry the same basis (each basis named by the order in which
    it first appeared; 'none' as it is). Page ids, addresses and times differ between the runs. */
function contractOf(steps){const names=new Map();
 const f=(v,k)=>k==='basis'?(typeof v==='string'&&v!=='none'?(names.has(v)||names.set(v,'basis#'+names.size),names.get(v)):v)
  :['action','title','contentKey','archived','unconfirmed','error','status','fields','body'].includes(k)?v
  :v===null?null:Array.isArray(v)?v.map(x=>f(x)):typeof v==='object'?Object.fromEntries(Object.keys(v).sort().map(j=>[j,f(v[j],j)])):typeof v;
 return steps.map(s=>f(s))}
/** The contract test: the mock's answers to `steps` agree with notion_link.py's answers to the same requests, and every record
    the mock then holds – and each record in `fixtures` – is read by notion_link.py exactly as the mock answers it (lookup and
    basis value for value). Returns notion_link.py's answers for further checks. */
async function checkContract(n,steps,{arm,held,fixtures={}}){
 const mine=await mockSteps(n,steps,arm),ledger=held(n),real=oracle({ledger:{...ledger,...fixtures},steps});
 assert.deepEqual(contractOf(mine),contractOf(real.steps),'the mock answers these requests as notion_link.py does');
 for(const [e,r] of Object.entries({...ledger,...fixtures})){
  assert.equal(basisOf(r),real.basis[e],e+': basis value as notion_link.py computes it');
  assert.deepEqual(lookupAnswer(r),real.lookup[e],e+': lookup answer as notion_link.py gives it')}
 for(const [e,r] of Object.entries(ledger))assert.deepEqual(answerOf(await n.handle('entry',{explorationId:e})),real.lookup[e],e+': the mock\'s own entry answer');
 return {mine,real}}
/** A page saved from one of these explorations (all have the SQLI lesson): its title as stored, and a content key. */
const saved=(id,contentKey,title=savedTitleOf(rec('A')))=>({pageId:pageIdOf(id),url:'https://www.notion.so/'+id,savedAt:'2026-12-29T03:00:00+00:00',...(contentKey?{contentKey}:{}),title});
const D=(text,at)=>({text,at,feedback:null});

let srv,browser;
test.before(async()=>{
 srv=spawn('python3',[path.join(ROOT,'server.py')],{env:isolatedEnv({CURIVEN_PORT:PORT}),stdio:['ignore','pipe','inherit']});
 await new Promise((ok,bad)=>{srv.stdout.once('data',ok);srv.once('exit',c=>bad(Error('server exited '+c)))});
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
});
test.after(async()=>{await browser?.close();srv?.kill()});

/** `entryFails`: lookups that fail (Infinity: all). `hold()`: the next lookups wait until the returned function is called. */
function fakeNotion(ledger={},{autoSave=false}={}){const n={ledger:{...ledger},posts:[],pages:0,entryFails:0,gate:null,
 hold(){let go;const p=new Promise(r=>go=r);n.gate=p;return()=>{if(n.gate===p)n.gate=null;go()}},
 entries:()=>n.posts.filter(p=>p.action==='entry').length,writes:()=>n.posts.filter(p=>p.action!=='entry'),
 async handle(action,body){n.posts.push({action,body});
  if(action==='entry'){if(n.gate)await n.gate;if(n.entryFails){n.entryFails--;return {status:500,json:{ok:false,code:'store_corrupt',error:STORE_CORRUPT}}}return lookupAnswer(n.ledger[body.explorationId])}
  if(action!=='save')return {status:404,json:{ok:false}};
  if(body.mode==='overwrite')return {status:409,json:{ok:false,code:'overwrite_disabled',error:OVERWRITE_OFF}};   // as notion_link.save(): refused first
  if(typeof body.expect==='string'&&basisOf(n.ledger[body.explorationId])!==body.expect)return {status:409,json:{ok:false,code:'changed',error:CHANGED}};
  if(body.mode==='new'&&(n.ledger[body.explorationId]?.pageId||n.ledger[body.explorationId]?.unconfirmed)&&body.confirm!==true)return {status:400,json:{ok:false,code:'confirm_required',error:CONFIRM_NEW}};   // as notion_link.save()
  if((body.mode||'update')==='update'&&n.ledger[body.explorationId])return {status:409,json:{ok:false,code:'update_disabled',error:UPDATE_DISABLED}};
  const made=body.mode==='new'?'new':'created';
  n.pages++;return saveAnswer(n.ledger[body.explorationId]=created(n.ledger[body.explorationId],made,{url:'https://www.notion.so/p'+n.pages,at:'2026-12-29T03:00:00+00:00',title:body.title,contentKey:body.contentKey}),made)},
 status:{ok:true,available:true,connected:true,page:PAGE,autoSave}};return n}
// Every state the block goes through, in DOM order (line + buttons), from the first render on.
const OBS=`window.__seen=[];new MutationObserver(()=>{const b=document.getElementById('notionSave');if(!b)return;const el=document.getElementById('notionLine');
 const s={id:b.dataset.lesson,role:el?el.getAttribute('role'):null,line:el?el.textContent:'',save:!!b.querySelector('#notionSaveBtn'),open:!!b.querySelector('#notionOpen')};
 if(JSON.stringify(s)!==JSON.stringify(window.__seen.at(-1)))window.__seen.push(s)}).observe(document,{subtree:true,childList:true,characterData:true,attributes:true});
const digest=crypto.subtle.digest.bind(crypto.subtle);window.__holdDigest=null;crypto.subtle.digest=async(...a)=>{if(window.__holdDigest)await window.__holdDigest;return digest(...a)};`;
async function open(lessons,n,{tz='Asia/Seoul',init='',active}={}){
 const ctx=await browser.newContext({viewport:{width:1280,height:900},timezoneId:tz});
 await ctx.addInitScript(`if(!localStorage.getItem('${KEY}')){localStorage.setItem('${PKEY}',${JSON.stringify(JSON.stringify(PROFILE))});localStorage.setItem('${KEY}',${JSON.stringify(JSON.stringify({lessons,active:active||lessons[0].id}))})}`);
 await ctx.addInitScript(OBS+init);
 await ctx.route('**/api/status',r=>r.fulfill({json:{provider:'chatgpt',online:true,status:'connected',sharing:true,model:'gpt-test',models:[{slug:'gpt-test',displayName:'T'}]}}));
 await ctx.route('**/api/notion/*',async r=>{const a=r.request().url().split('/').pop();if(a==='status')return r.fulfill({json:n.status});const out=await n.handle(a,JSON.parse(r.request().postData()||'{}'));return r.fulfill(out.status?out:{json:{ok:true,...out}}).catch(()=>{})});
 const page=await ctx.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 await page.goto(URL);await page.waitForFunction(()=>/ChatGPT 연결/.test(document.querySelector('#status').textContent));await closeAtlas(page);
 return {ctx,page,errors,async done(){assert.deepEqual(errors,[]);await ctx.close()}};
}
async function closeAtlas(page){await page.waitForSelector('text=오늘의 발견을 돌아봐요');if(await page.evaluate(()=>!document.getElementById('atlasOverlay').hidden))await page.click('#atlasClose')}
const ui=page=>page.evaluate(()=>({line:document.getElementById('notionLine')?.textContent||'',save:document.querySelectorAll('#notionSaveBtn').length,open:document.querySelectorAll('#notionOpen').length}));
const seen=page=>page.evaluate(()=>window.__seen);const forget=page=>page.evaluate(()=>{window.__seen.length=0});
const lineIs=async(page,re)=>{try{await page.waitForFunction(s=>new RegExp(s).test(document.getElementById('notionLine')?.textContent||''),re.source,{timeout:8000})}
 catch{assert.fail(`status line ${re} expected, shown: "${(await ui(page)).line}"`)}};
const until=async(f,what)=>{for(let i=0;i<200;i++){if(await f())return;await new Promise(r=>setTimeout(r,20))}assert.fail('timed out: '+what)};
const show=(page,id)=>page.evaluate(i=>{data.active=i;persist();render()},id);
const stillFailed=async(page,when)=>{const s=await ui(page);assert.match(s.line,FAIL,when);assert.deepEqual([s.save,s.open],[0,0],when+': no save offer, no link')};

/* ---------- D1 ---------- */
test('D1 asking again: the failure stays, with no save offer, until the answer; success then shows the real state',async()=>{
 const n=fakeNotion({A:saved('a','other')});n.entryFails=1;const t=await open([rec('A')],n);const {page}=t;
 await lineIs(page,FAIL);await stillFailed(page,'before asking');assert.equal(n.entries(),1);
 const go=n.hold();await forget(page);await page.click('#notionEntryRetry');await until(()=>n.entries()===2,'second lookup');
 for(const ms of [0,300,700]){await page.waitForTimeout(ms);await stillFailed(page,`pending +${ms}`)}
 assert.ok(await page.isDisabled('#notionEntryRetry'),'one lookup at a time');
 await page.evaluate(()=>{for(let i=0;i<5;i++){document.getElementById('notionEntryRetry')?.click();refreshNotionBlock()}});await page.waitForTimeout(150);
 assert.equal(n.entries(),2,'clicks and redraws while pending ask nothing more');
 go();await lineIs(page,STALE);assert.equal(n.entries(),2);
 assert.ok((await seen(page)).every(s=>s.open||(FAIL.test(s.line)&&!s.save)),'never the unsaved look: '+JSON.stringify(await seen(page)));
 assert.equal(n.writes().length,0);await t.done();
});

test('D1 repeated failures keep the failure display; one press is one lookup; then "no page" is the only way to the save offer',async()=>{
 const n=fakeNotion();n.entryFails=4;const t=await open([rec('A')],n);const {page}=t;await lineIs(page,FAIL);await forget(page);
 for(let i=2;i<=4;i++){const go=n.hold();await page.click('#notionEntryRetry:not([disabled])');await until(()=>n.entries()===i,'lookup '+i);await stillFailed(page,'pending '+i);go();
  await page.waitForSelector('#notionEntryRetry:not([disabled])');await stillFailed(page,'failed '+i);await page.waitForTimeout(150);assert.equal(n.entries(),i,'no lookup without a press')}
 assert.ok((await seen(page)).every(s=>FAIL.test(s.line)&&!s.save),JSON.stringify(await seen(page)));
 await page.click('#notionEntryRetry');await page.waitForSelector('#notionSaveBtn:not([disabled])');assert.equal((await ui(page)).line,'');
 assert.equal(n.entries(),5);assert.equal(n.writes().length,0);await t.done();
});

for(const outcome of ['success','failure'])test(`D1 switching explorations while asking again (${outcome}): the answer stays with its own exploration`,async()=>{
 const n=fakeNotion({A:saved('a','other')});n.entryFails=1;const t=await open([rec('A'),rec('B')],n);const {page}=t;await lineIs(page,FAIL);
 const go=n.hold();await page.click('#notionEntryRetry');await until(()=>n.entries()===2,'A again');if(outcome==='failure')n.entryFails=1;
 await show(page,'B');await until(()=>n.entries()===3,'B');await show(page,'A');await stillFailed(page,'back on A, still pending');await show(page,'B');
 assert.equal(n.entries(),3,'switching repeats no pending lookup');await forget(page);go();
 await page.waitForTimeout(400);const b=(await seen(page)).filter(s=>s.id==='B');
 // One of the two held answers fails in the failure case (A's, the first in line); B has no page.
 assert.ok(b.every(s=>!FAIL.test(s.line)&&!STALE.test(s.line)&&!s.open),'nothing of A on B: '+JSON.stringify(b));
 await show(page,'A');await lineIs(page,STALE);assert.equal(n.entries(),outcome==='success'?3:4);assert.equal(n.writes().length,0);await t.done();
});

test('D1 a refused save (a page exists) reads the ledger again without the unsaved look; a late older answer is ignored',async()=>{
 const n=fakeNotion();const go1=n.hold();const t=await open([rec('A')],n);const {page}=t;await until(()=>n.entries()===1,'first lookup');
 // Another window saved A meanwhile: this window's default save is refused.
 n.ledger.A=saved('a','other');n.gate=null;const go2=n.hold();await forget(page);await page.evaluate(()=>saveToNotion(data.lessons[0],'update'));await until(()=>n.entries()===2,'read again');
 await page.waitForTimeout(200);let s=await ui(page);assert.deepEqual([s.save,s.open],[0,0],'no save offer while reading again');assert.match(s.line,/^Notion에 이미 저장한 페이지가 있어요\./);
 delete n.ledger.A;go1();await page.waitForTimeout(200);n.ledger.A=saved('a','other');   // the first lookup's answer predates the page
 s=await ui(page);assert.equal(s.save,0,'the older answer does not bring the save offer back');
 go2();await lineIs(page,STALE);assert.ok((await seen(page)).every(x=>!x.save||x.open),JSON.stringify(await seen(page)));
 assert.deepEqual(n.writes().map(p=>p.body.mode),['update']);assert.equal(n.pages,0);await t.done();
});

/* ---------- C1 ---------- */
const HOLD='window.__holdDigest=new Promise(r=>window.__release=()=>{window.__holdDigest=null;r()});';
const premature=s=>/^Notion에 저장됨/.test(s.line)&&!SAME.test(s.line)&&!CANNOT.test(s.line);
test('C1 order of the live status line: an older page is never announced as saved; an unchanged one only after the comparison',async()=>{
 let k;{const t=await open([rec('A')],fakeNotion());k=await t.page.evaluate(()=>noteKey(data.lessons[0]));await t.done()}
 for(const [name,key,final] of [['older','other',STALE],['same',k,SAME],['no key',null,CANNOT]]){
  const n=fakeNotion({A:saved('a',key)}),go=n.hold();const t=await open([rec('A')],n,{init:HOLD});const {page}=t;
  await until(()=>n.entries()===1,'lookup');assert.equal((await ui(page)).open,0,name+': nothing claimed before the ledger answers');go();
  if(key){await lineIs(page,CHECKING);await page.waitForTimeout(200);assert.match((await ui(page)).line,CHECKING,name+': held comparison')}
  await page.evaluate(()=>window.__release());await lineIs(page,final);
  for(let i=0;i<20;i++)await page.evaluate(()=>{refreshNotionBlock();return new Promise(r=>setTimeout(r,5))});await lineIs(page,final);
  await page.reload();await closeAtlas(page);await page.evaluate(()=>window.__release());await lineIs(page,final);
  const all=await seen(page);assert.ok(!all.some(premature),name+': '+JSON.stringify(all));
  if(final===STALE)assert.ok(!all.some(s=>/저장됨/.test(s.line)),JSON.stringify(all));
  const states=all.filter(s=>s.open);assert.ok(states.every(s=>s.role==='status'));assert.deepEqual(states.map(s=>s.line).filter((x,i,a)=>x!==a[i-1]).length,key?2:states.length?new Set(states.map(s=>s.line)).size:0,name+': '+JSON.stringify(states));
  assert.equal(n.writes().length,0);await t.done()}
});

test('C1 right after a save, and a comparison that ends after switching explorations',async()=>{
 const n=fakeNotion({B:saved('b','other')});const t=await open([rec('A'),rec('B')],n);const {page}=t;
 await page.waitForSelector('#notionSaveBtn:not([disabled])');await forget(page);await page.click('#notionSaveBtn');await page.click('#noteConfirm');await lineIs(page,SAME);
 assert.ok(!(await seen(page)).some(premature),JSON.stringify(await seen(page)));
 await page.evaluate(HOLD+'refreshNotionBlock()');await lineIs(page,CHECKING);await show(page,'B');await lineIs(page,CHECKING);await page.evaluate(()=>window.__release());
 await lineIs(page,STALE);const b=(await seen(page)).filter(s=>s.id==='B');assert.ok(!b.some(s=>/저장됨/.test(s.line)),'A\'s result is not written on B: '+JSON.stringify(b));
 assert.deepEqual(n.writes().map(p=>p.action),['save']);assert.equal(n.pages,1);await t.done();
});

/* ---------- B7 ---------- */
const NOTE=()=>rec('A',{updatedAt:T0+3600e3,drafts:[D('같은 설명이에요.',T0+600e3)],dialogue:[{id:'m1',role:'learner',text:'왜 그런가요?',at:T0+900e3,status:'noted'}],events:[{at:new Date(T0+1200e3).toISOString(),what:'x'}]});
const keyIn=async(l,tz)=>{const t=await open([l],fakeNotion(),{tz});const k=await t.page.evaluate(()=>noteKey(data.lessons[0]));await t.done();return k};
/** What the completion screen and the save dialog say for note `l` in zone `tz` when the ledger holds `key`. */
async function view(l,tz,key,after){const n=fakeNotion({A:saved('a',key)});const t=await open([l],n,{tz});const {page}=t;
 const settled=async()=>{await page.waitForFunction(()=>{const x=document.getElementById('notionLine')?.textContent||'';return x&&!/확인하고 있어요…$/.test(x)},null,{timeout:15000});const x=(await ui(page)).line;return SAME.test(x)?'same':STALE.test(x)?'changed':CANNOT.test(x)?'unknown':x};
 const r=await settled();const extra=after?await after(page,settled):undefined;
 assert.equal(n.writes().length,0,'comparing writes nothing');assert.equal(n.ledger.A.contentKey,key,'the stored key is left as it is');await t.done();return after?[r,extra]:r}

test('B7 the same instants in another time zone are the same note, on the screen and in the dialog',async()=>{
 const k=await keyIn(NOTE(),'Asia/Seoul');assert.notEqual(await keyIn(NOTE(),'UTC'),k,'the key itself still depends on the zone (its definition is unchanged)');
 for(const tz of ['Asia/Seoul','Asia/Tokyo','UTC','America/Los_Angeles','Asia/Kolkata'])assert.equal(await view(NOTE(),tz,k),'same',tz);
 assert.equal(await view(NOTE(),'Asia/Seoul',await keyIn(NOTE(),'UTC')),'same','saved in UTC, seen in Seoul');
 // records on both sides of a daylight-saving change, saved in a zone that has one
 const dst=rec('A',{createdAt:Date.parse('2026-03-07T18:00:00Z'),drafts:[D('같은 설명이에요.',Date.parse('2026-03-09T18:00:00Z'))]});
 assert.equal(await view(dst,'Asia/Seoul',await keyIn(dst,'America/New_York')),'same','DST');
 const [,dialog]=await view(NOTE(),'UTC',k,async page=>{await page.click('#notionSaveBtn');await page.waitForSelector('#noteUnchanged:not([hidden])');return page.textContent('#noteUnchanged')});assert.match(dialog,/바뀌지 않았어요/);
});

test('B7 an instant written with another offset is the same; another instant, or an edit, is a changed note',async()=>{
 const at=s=>rec('A',{events:[{at:s,what:'x'}]});const k=await keyIn(at('2026-12-29T05:00:00Z'),'Asia/Seoul');
 for(const s of ['2026-12-29T14:00:00+09:00','2026-12-29T05:00:00.000Z','2026-12-28T21:00:00-08:00'])for(const tz of ['Asia/Seoul','UTC'])assert.equal(await view(at(s),tz,k),'same',s+' '+tz);
 for(const s of ['2026-12-29T14:00:00Z','2026-12-29T05:01:00Z'])for(const tz of ['Asia/Seoul','UTC'])assert.equal(await view(at(s),tz,k),'changed',s+' '+tz);
 const k2=await keyIn(NOTE(),'Asia/Seoul');
 const sameDay=NOTE();sameDay.drafts[0].at+=60e3;const shifted=NOTE();for(const x of [shifted,...shifted.drafts,...shifted.dialogue])for(const f of ['at','createdAt','updatedAt'])if(x[f])x[f]+=9*3600e3;shifted.events=[];
 const text=NOTE();text.drafts[0].text='고친 설명이에요.';
 for(const [name,l] of Object.entries({sameDay,shifted,text}))for(const tz of ['Asia/Seoul','UTC'])assert.equal(await view(l,tz,k2),'changed',name+' '+tz);
});

test('B7 a time without a zone is read as written on the clock, never as UTC',async()=>{
 const at=s=>rec('A',{events:[{at:s,what:'x'}]});const k=await keyIn(at('2026-12-29T14:00:00'),'Asia/Seoul');
 assert.equal(await view(at('2026-12-29T14:00:00'),'Asia/Seoul',k),'same');assert.equal(await view(at('2026-12-29T14:00:00'),'UTC',k),'same');
 assert.equal(await view(at('2026-12-29T14:00:00Z'),'Asia/Seoul',k),'changed','not taken for UTC');assert.equal(await view(at('2026-12-29T15:00:00'),'UTC',k),'changed');
});

test('B7 keys stored by earlier versions still match; edit and restore in another zone; a coincidence is "cannot tell"',async()=>{
 // Content keys of NOTE() computed by the code before this change (commit b51c4f1): the definition must not move.
 assert.deepEqual([await keyIn(NOTE(),'Asia/Seoul'),await keyIn(NOTE(),'UTC')],GOLDEN);
 const [first,rest]=await view(NOTE(),'UTC',GOLDEN[0],async(page,settled)=>{const out=[];
  await page.evaluate(()=>{data.lessons[0].drafts[0].text='고친 설명이에요.';render()});await lineIs(page,STALE);out.push(await settled());
  await page.evaluate(()=>{data.lessons[0].drafts[0].text='같은 설명이에요.';render()});await lineIs(page,SAME);out.push(await settled());return out});
 assert.deepEqual([first,...rest],['same','changed','same']);
 // Ust-Nera's clock: UTC+9 in 1970 like Seoul, UTC+10 now. Seen in Seoul, a key from there cannot be told from every time
 // in the note having moved by one hour, so it is neither "same" nor "changed".
 assert.equal(await view(NOTE(),'Asia/Seoul',await keyIn(NOTE(),'Asia/Ust-Nera')),'unknown');
});
const GOLDEN=['86368b2526b2dd84dc4504dc9b0064c7b906f948c2ccd1908c9cc89c3062fc36','f1f7b7968c9cae777f3bfce0295daefbc8fe947b13f031ce168c919a87491418'];

test('mock answers follow notion_link.py: lookup and save answers, basis value and type, no record, a page saved without a content key',async()=>{
 const n=fakeNotion();const {mine,real}=await checkContract(n,[{do:'entry',eid:'A'},{do:'save',eid:'A',title:'SQL Injection A',contentKey:'ka'},{do:'entry',eid:'A'},{do:'entry',eid:'B'},
  {do:'save',eid:'B',title:'SQL Injection B',contentKey:'kb'},{do:'entry',eid:'B'},{do:'entry',eid:'A'},{do:'save',eid:'A',title:'SQL Injection A',contentKey:'ka2'}],{held:n=>({...n.ledger}),fixtures:{'fx-a':saved('a','other'),'fx-nokey':saved('a',null),'fx-b':saved('b','other')}});
 assert.equal(real.lookup['fx-nokey'].saved.contentKey,null,'no content key: null, as the server gives it');
 {const s=[{do:'entry',eid:'A'},{do:'save',eid:'A',title:'첫 저장',contentKey:'k-first'},...staleSteps('A')];   // a run of its own: first save, then the out-of-date confirmation
  const r2=await checkContract(fakeNotion(),s,{held:n=>({...n.ledger}),fixtures:{}});for(const [name,x] of [['mock',r2.mine],['notion_link.py',r2.real.steps]])checkStale(name,x,2)}
 n.entryFails=1;const failed=await n.handle('entry',{explorationId:'A'});assert.equal(failed.json.code,'store_corrupt');assert.ok(!('basis' in failed.json),'a failed lookup carries no basis');
 assert.deepEqual(answerOf(await n.handle('entry',{explorationId:'A'})),real.lookup.A,'and the next lookup gives the record\'s basis again');
 assert.notEqual(real.steps[5].basis,real.steps[6].basis,'two explorations: two bases');assert.equal(real.steps[6].basis,real.steps[2].basis,'B\'s save leaves A\'s basis');
});
