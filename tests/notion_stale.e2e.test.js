// Notion step 1: the completion screen says when the saved Notion page is older than the note in CURIVEN.
//   NODE_PATH=<dir>/node_modules node --test --test-timeout=180000 tests/notion_stale.e2e.test.js
// /api/notion/* and /api/ai are MOCKED in the browser: no request reaches Notion, CURIVEN's Notion ledger or a model.
// The mock mirrors notion_link: 'update' makes only the first page (a saved page is refused with update_disabled) and
// /api/notion/entry returns the ledger's {url, savedAt, contentKey}. Nothing here writes to an existing Notion page.
'use strict';
const {isolatedEnv}=require('./isolation.js');
const test=require('node:test');const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const fs=require('node:fs');const path=require('node:path');
const {chromium}=require('playwright-core');

const ROOT=path.resolve(__dirname,'..');
const PORT=String(7800+Math.floor(Math.random()*90));const URL=`http://127.0.0.1:${PORT}/`;
const SQLI=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/scaffold_sqli_lesson.json'),'utf8'));
const KEY='curiven-v01-personal',PKEY='curiven-profile-v1';
const PROFILE={version:1,nickname:'',interests:['독서'],meaning:'',approach:'mixed',depth:'beginner',createdAt:1,updatedAt:1};
const PAGE={id:'1a2b3c4d-5e6f-4071-8293-a4b5c6d7e8f9',title:'CURIVEN 노트',url:'https://www.notion.so/1a2b3c4d5e6f40718293a4b5c6d7e8f9'};
// Synthetic learner writing (not recorded from anyone).
const E1='바인딩을 쓰면 쿼리 구조와 값이 따로 전달돼서 값이 명령으로 해석되지 않아요.';
const FB={schema:2,demonstrated:[],summary:'원인을 정확히 짚었어요.',correct:[{quote:'쿼리 구조와 값이 따로 전달돼서',point:'핵심을 짚었어요.'}],precision:[],misconceptions:[],missing:[],explained:[],uncertainty:''};
const UPDATE_OFF='이미 저장한 Notion 페이지는 CURIVEN이 바꾸지 않아요. Notion에서 고친 내용을 지킬 안전한 방법이 아직 없어서 업데이트를 꺼 두었어요. 원래 페이지는 그대로예요. 필요하면 새 페이지로 저장할 수 있어요.';
const STALE=/^Notion 페이지는 그 전 상태예요\. .*에 저장한 뒤 CURIVEN에서 바뀐 내용이 있어요\.$/;
const SAME=/^Notion에 저장됨 · .* · 저장한 뒤 CURIVEN에서 바뀐 내용 없음$/;

const rec=(id,extra={})=>({id,topic:'SQL Injection '+id,interest:'',level:'beginner',stage:4,maxStage:4,lesson:SQLI,prediction:'',scenarios:[],drafts:[],feedback:null,events:[],createdAt:1700000000000,updatedAt:1700000000000,complete:false,...extra});

let srv,browser;
test.before(async()=>{
 srv=spawn('python3',[path.join(ROOT,'server.py')],{env:isolatedEnv({CURIVEN_PORT:PORT}),stdio:['ignore','pipe','inherit']});
 await new Promise((ok,bad)=>{srv.stdout.once('data',ok);srv.once('exit',c=>bad(Error('server exited '+c)))});
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
});
test.after(async()=>{await browser?.close();srv?.kill()});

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
/** A ledger per exploration id. Every request is recorded in `posts`; `pages` counts pages created. */
function fakeNotion({autoSave=true,saved={}}={}){const n={state:{available:true,connected:true,page:PAGE,autoSave},saved:{...saved},pages:0,posts:[],entryFails:0,failNext:0,
 async handle(action,body){n.posts.push({action,body});
  if(action==='entry'){if(n.entryFails){n.entryFails--;return {status:500,json:{ok:false,code:'store_corrupt',error:STORE_CORRUPT}}}return lookupAnswer(n.saved[body.explorationId])}
  if(action!=='save')return {status:404,json:{ok:false}};
  if(body.mode==='overwrite')return {status:409,json:{ok:false,code:'overwrite_disabled',error:OVERWRITE_OFF}};   // as notion_link.save(): refused first
  if(typeof body.expect==='string'&&basisOf(n.saved[body.explorationId])!==body.expect)return {status:409,json:{ok:false,code:'changed',error:CHANGED}};
  if(body.mode==='new'&&(n.saved[body.explorationId]?.pageId||n.saved[body.explorationId]?.unconfirmed)&&body.confirm!==true)return {status:400,json:{ok:false,code:'confirm_required',error:CONFIRM_NEW}};   // as notion_link.save()
  if((body.mode||'update')==='update'&&n.saved[body.explorationId])return {status:409,json:{ok:false,code:'update_disabled',error:UPDATE_OFF}};
  if(n.failNext){n.failNext--;return {status:400,json:{ok:false,code:'validation_error',error:'Notion이 노트를 받아들이지 않았어요: bad'}}}
  const made=body.mode==='new'?'new':'created';
  n.pages++;const s=created(n.saved[body.explorationId],made,{url:'https://www.notion.so/p'+n.pages,at:'2026-12-29T00:00:00+00:00',title:body.title,contentKey:body.contentKey});n.saved[body.explorationId]=s;return saveAnswer(s,made)}};return n}
/** Pages saved earlier, as the ledger keeps them (C: an older save without a content key). */
const FX={A:()=>({pageId:pageIdOf('a'),url:'https://www.notion.so/a',savedAt:'2026-12-29T00:00:00+00:00',contentKey:'other',title:savedTitleOf(rec('A'))}),
 B:()=>({pageId:pageIdOf('b'),url:'https://www.notion.so/b',savedAt:'2026-12-28T00:00:00+00:00',contentKey:'not-this-note',title:savedTitleOf(rec('B'))}),
 C:()=>({pageId:pageIdOf('c'),url:'https://www.notion.so/c',savedAt:'2026-11-01T00:00:00+00:00',title:savedTitleOf(rec('C'))})};
async function open(lessons,active,n,{ctx}={}){
 ctx=ctx||await browser.newContext({viewport:{width:1280,height:900}});const ai=[];
 await ctx.addInitScript(`if(!localStorage.getItem('${PKEY}'))localStorage.setItem('${PKEY}',${JSON.stringify(JSON.stringify(PROFILE))});if(!localStorage.getItem('${KEY}'))localStorage.setItem('${KEY}',${JSON.stringify(JSON.stringify({lessons,active}))});`);
 await ctx.route('**/api/status',r=>r.fulfill({json:{provider:'chatgpt',online:true,status:'connected',sharing:true,model:'gpt-test',models:[{slug:'gpt-test',displayName:'T'}]}}));
 await ctx.route('**/api/notion/status',r=>r.fulfill({json:{ok:true,...n.state}}));
 await ctx.route('**/api/notion/*',async r=>{const a=r.request().url().split('/').pop();if(a==='status')return r.fallback();const out=await n.handle(a,JSON.parse(r.request().postData()||'{}'));return r.fulfill(out.status?out:{json:{ok:true,...out}})});
 await ctx.route('**/api/ai',async r=>{ai.push(JSON.parse(r.request().postData()));return r.fulfill({json:{ok:true,provider:'chatgpt',model:'gpt-test',data:FB}})});
 const page=await ctx.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 await page.goto(URL);await page.waitForFunction(()=>/ChatGPT 연결/.test(document.querySelector('#status').textContent));return {ctx,page,ai,errors};
}
async function closeAtlas(page){await page.waitForSelector('text=오늘의 발견을 돌아봐요');if(await page.evaluate(()=>!document.getElementById('atlasOverlay').hidden))await page.click('#atlasClose')}
const finish=async page=>{await page.locator('button',{hasText:'학습 마무리하기'}).first().click();await closeAtlas(page)};
const line=page=>page.evaluate(()=>document.getElementById('notionLine')?.textContent||'');
// Waits for the status line to match; on timeout fails with the line actually shown.
const lineIs=async(page,re)=>{try{await page.waitForFunction(s=>new RegExp(s).test(document.getElementById('notionLine')?.textContent||''),re.source,{timeout:5000})}
 catch{assert.fail(`status line ${re} expected, shown: "${await line(page)}"`)}};
const stored=page=>page.evaluate(k=>localStorage.getItem(k),KEY);
const writes=n=>n.posts.filter(p=>p.action!=='entry');
async function backToExplain(page){await page.click('text=내 설명 다시 보기');await page.waitForSelector('#draft')}

test('1–2. finished without an explanation and auto-saved; an explanation with feedback added later → the page is named as older; no write',async()=>{
 const n=fakeNotion();const {ctx,page,ai,errors}=await open([rec('A')],'A',n);
 await finish(page);await page.waitForSelector('#notionOpen');await lineIs(page,SAME);
 assert.match(n.posts.find(p=>p.action==='save').body.markdown,/아직 남긴 설명이 없어요/);
 await backToExplain(page);await page.fill('#draft',E1);await page.click('text=설명 저장하고 피드백 받기');await page.waitForSelector('#draftHistory .feedback');
 await finish(page);await page.waitForSelector('#notionOpen');await lineIs(page,STALE);
 const t=await line(page);assert.doesNotMatch(t,/Notion에 저장됨/,'not shown as saved and current');
 assert.equal(await page.getAttribute('#notionLine','class'),'notion-line msg');
 assert.deepEqual(await page.locator('#notionSave .actions button, #notionSave .actions a').allTextContents(),['Notion에서 보기 ↗','새 페이지로 저장','학습 과정 기록 다운로드'],'no update button: the page is not changed');
 assert.deepEqual(writes(n).map(p=>[p.action,p.body.mode]),[['save','update']],'one save (the first completion) and nothing after');assert.equal(n.pages,1);
 assert.equal(ai.length,1,'only the learner\'s feedback request');assert.deepEqual(errors,[]);await ctx.close();
});

test('3. AI feedback added to an explanation saved without it → older page',async()=>{
 const n=fakeNotion();const {ctx,page,errors}=await open([rec('A',{drafts:[{text:E1,at:1000,feedback:null}]})],'A',n);
 await finish(page);await page.waitForSelector('#notionOpen');await lineIs(page,SAME);
 await backToExplain(page);await page.click('#retryFeedback');await page.waitForSelector('#draftHistory .feedback');
 await finish(page);await page.waitForSelector('#notionOpen');await lineIs(page,STALE);
 assert.deepEqual(writes(n).map(p=>p.action),['save']);assert.equal(n.pages,1);assert.deepEqual(errors,[]);await ctx.close();
});

test('4. unchanged note keeps the saved display; changed → older; back to the saved content → saved display again',async()=>{
 const n=fakeNotion();const {ctx,page,errors}=await open([rec('A')],'A',n);
 await finish(page);await page.waitForSelector('#notionOpen');await lineIs(page,SAME);
 // synthetic change of the note in memory, then its removal (nothing persisted)
 await page.evaluate(t=>{data.lessons[0].drafts.push({text:t,at:5000,feedback:null});render()},E1);await lineIs(page,STALE);
 await page.evaluate(()=>{data.lessons[0].drafts.pop();render()});await lineIs(page,SAME);
 assert.deepEqual(writes(n).map(p=>p.action),['save']);assert.deepEqual(errors,[]);await ctx.close();
});

test('5. no page in the ledger → the unsaved display; never "older"',async()=>{
 const n=fakeNotion({autoSave:false});const {ctx,page,errors}=await open([rec('A',{stage:5,maxStage:5,complete:true})],'A',n);await closeAtlas(page);
 await page.waitForSelector('#notionSaveBtn:not([disabled])');await page.waitForFunction(()=>true);await page.waitForTimeout(300);
 assert.equal(await line(page),'');assert.deepEqual(await page.locator('#notionSave .actions button').allTextContents(),['Notion에 개념 노트 저장','학습 과정 기록 다운로드']);
 assert.ok(n.posts.some(p=>p.action==='entry'));assert.equal(writes(n).length,0);assert.deepEqual(errors,[]);await ctx.close();
});

test('6. the ledger cannot be read → neither "saved" nor "unsaved"; asking again shows the real state',async()=>{
 const n=fakeNotion({autoSave:false,saved:{A:FX.A()}});n.entryFails=1;
 const {ctx,page,errors}=await open([rec('A',{stage:5,maxStage:5,complete:true})],'A',n);await closeAtlas(page);
 await lineIs(page,/저장 기록을 확인하지 못했어요/);const t=await line(page);
 assert.doesNotMatch(t,/Notion에 저장됨|그 전 상태/);assert.equal(await page.locator('#notionSaveBtn, #notionOpen').count(),0,'no save offer and no saved link while unknown');
 await page.click('#notionEntryRetry');await page.waitForSelector('#notionOpen');await lineIs(page,STALE);
 assert.equal(writes(n).length,0);assert.deepEqual(errors,[]);await ctx.close();
});

test('7. a failed save keeps the local record; nothing is shown as saved',async()=>{
 const n=fakeNotion({autoSave:false});n.failNext=1;const {ctx,page,errors}=await open([rec('A',{stage:5,maxStage:5,complete:true,drafts:[{text:E1,at:1000,feedback:null}]})],'A',n);await closeAtlas(page);
 await page.waitForSelector('#notionSaveBtn:not([disabled])');const before=await stored(page);
 await page.click('#notionSaveBtn');await page.waitForSelector('#noteDialog[open]');await page.click('#noteConfirm');
 await lineIs(page,/저장하지 못했어요.*학습 기록은 그대로예요/);assert.equal(await stored(page),before,'local record unchanged');
 assert.doesNotMatch(await line(page),/Notion에 저장됨|그 전 상태/);assert.equal(n.pages,0);assert.deepEqual(errors,[]);await ctx.close();
});

test('8. two explorations keep their own state; 9. a reload shows the same state; legacy save without a key is "cannot tell"',async()=>{
 const n=fakeNotion({autoSave:true,saved:{B:FX.B(),C:FX.C()}});
 const done=id=>rec(id,{stage:5,maxStage:5,complete:true});
 const {ctx,page,errors}=await open([rec('A'),done('B'),done('C')],'A',n);
 await finish(page);await page.waitForSelector('#notionOpen');await lineIs(page,SAME);
 const show=async id=>{await page.evaluate(i=>{data.active=i;persist();render()},id);await page.waitForFunction(i=>document.getElementById('notionSave')?.dataset.lesson===i,id);await closeAtlas(page).catch(()=>{})};
 await show('B');await page.waitForSelector('#notionOpen');await lineIs(page,STALE);
 await show('C');await page.waitForSelector('#notionOpen');await lineIs(page,/^Notion에 저장됨 · .* · 지금 노트와 같은지 확인할 수 없어요$/);
 await show('A');await page.waitForSelector('#notionOpen');await lineIs(page,SAME);
 await show('B');await page.waitForSelector('#notionOpen');await lineIs(page,STALE);
 await page.reload();await closeAtlas(page).catch(()=>{});await page.waitForSelector('#notionOpen');await lineIs(page,STALE);
 assert.deepEqual(writes(n).map(p=>p.action),['save'],'only A\'s first completion saved');assert.equal(n.pages,1);assert.deepEqual(errors,[]);await ctx.close();
});

test('mock answers follow notion_link.py: lookup and save answers, basis value and type, no record, explorations kept apart, a refused create, a failed lookup',async()=>{
 const n=fakeNotion();const {mine,real}=await checkContract(n,[{do:'entry',eid:'A'},{do:'entry',eid:'B'},{do:'save',eid:'A',title:'가',contentKey:'ka'},{do:'entry',eid:'A'},{do:'entry',eid:'B'},
  {do:'save',eid:'B',title:'나',contentKey:'kb'},{do:'entry',eid:'B'},{do:'entry',eid:'A'},{do:'save',eid:'A',title:'가',contentKey:'ka2'},
  {do:'save',eid:'C',title:'다',contentKey:'kc',fail:'refused'},{do:'entry',eid:'C'},{do:'entry',eid:'A'}],{arm:(n,op)=>{if(op.fail==='refused')n.failNext=1},held:n=>({...n.saved}),fixtures:{'fx-a':FX.A(),'fx-b':FX.B(),'fx-c':FX.C()}});
 {const s=[{do:'entry',eid:'A'},{do:'save',eid:'A',title:'첫 저장',contentKey:'k-first'},...staleSteps('A')];   // a run of its own: first save, then the out-of-date confirmation
  const r2=await checkContract(fakeNotion(),s,{held:n=>({...n.saved}),fixtures:{}});for(const [name,x] of [['mock',r2.mine],['notion_link.py',r2.real.steps]])checkStale(name,x,2)}
 const ab=[real.steps[3].basis,real.steps[6].basis];assert.ok(ab.every(b=>/^[0-9a-f]{24}$/.test(b))&&ab[0]!==ab[1],'two explorations: two bases');
 assert.equal(real.steps[4].basis,'none','B is not saved yet: A\'s save gives it no basis');assert.equal(real.steps[7].basis,real.steps[3].basis,'B\'s save leaves A\'s basis');
 assert.deepEqual(real.steps[10],{saved:null,basis:'none'},'a refused create keeps nothing');
 n.entryFails=1;const failed=await n.handle('entry',{explorationId:'A'});assert.equal(failed.json.code,'store_corrupt');assert.ok(!('basis' in failed.json),'a failed lookup carries no basis');
 assert.deepEqual(answerOf(await n.handle('entry',{explorationId:'A'})),real.lookup.A,'and the next lookup gives the record\'s basis again');
});
