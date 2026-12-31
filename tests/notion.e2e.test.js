// Notion settings and saving from the completion screen, in the real UI with /api/notion/* MOCKED in the browser.
//   NODE_PATH=<dir>/node_modules node --test --test-timeout=180000 tests/notion.e2e.test.js
// No request reaches Notion. Server-side behaviour (Keychain, page mapping, duplicates) is tested in tests/test_notion.py.
'use strict';
const {isolatedEnv}=require('./isolation.js');
const test=require('node:test');const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const fs=require('node:fs');const path=require('node:path');
const {chromium}=require('playwright-core');
const {openSettings}=require('./ui_helpers.js');

const ROOT=path.resolve(__dirname,'..');
const PORT=String(8800+Math.floor(Math.random()*90));const URL=`http://127.0.0.1:${PORT}/`;
const MEM=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/memory_session.json'),'utf8')).record;
const KEY='curiven-v01-personal',PKEY='curiven-profile-v1';
const PROFILE={version:1,nickname:'지우',interests:['독서'],meaning:'',approach:'mixed',depth:'beginner',createdAt:1,updatedAt:1};
const TOKEN='ntn_'+'A1b2C3d4'.repeat(6);
const PAGE={id:'1a2b3c4d-5e6f-4071-8293-a4b5c6d7e8f9',title:'CURIVEN 노트',url:'https://www.notion.so/1a2b3c4d5e6f40718293a4b5c6d7e8f9'};
const SHOTS=process.env.SCREEN_DIR;
const shot=async(page,name,full=false)=>{if(SHOTS){fs.mkdirSync(SHOTS,{recursive:true});await page.screenshot({path:path.join(SHOTS,name+'.png'),fullPage:full})}};
const clone=x=>JSON.parse(JSON.stringify(x));

let srv,browser;
test.before(async()=>{
 srv=spawn('python3',[path.join(ROOT,'server.py')],{env:isolatedEnv({CURIVEN_PORT:PORT}),stdio:['ignore','pipe','inherit']});
 await new Promise((ok,bad)=>{srv.stdout.once('data',ok);srv.once('exit',c=>bad(Error('server exited '+c)))});
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
});
test.after(async()=>{await browser?.close();srv?.kill()});
async function open(lessons,active,notion){
 const ctx=await browser.newContext({viewport:{width:1280,height:900}});const posts=[],dialogs=[];
 await ctx.addInitScript(`if(!localStorage.getItem('${PKEY}'))localStorage.setItem('${PKEY}',${JSON.stringify(JSON.stringify(PROFILE))});if(!localStorage.getItem('${KEY}'))localStorage.setItem('${KEY}',${JSON.stringify(JSON.stringify({lessons,active}))});`);
 await ctx.route('**/api/status',r=>r.fulfill({json:{provider:'chatgpt',online:true,status:'connected',sharing:true,model:'gpt-test',models:[{slug:'gpt-test',displayName:'T'}]}}));
 await ctx.route('**/api/notion/status',r=>r.fulfill({json:{ok:true,...notion.state}}));
 await ctx.route('**/api/notion/*',async r=>{const action=r.request().url().split('/').pop();if(action==='status')return r.fallback();const body=JSON.parse(r.request().postData()||'{}');posts.push({action,body});
  const out=await notion.handle(action,body);return r.fulfill(out.status?out:{json:{ok:true,...out}})});
 const page=await ctx.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>{dialogs.push(d.message());d.accept()});
 await page.goto(URL);await page.waitForFunction(()=>/ChatGPT 연결/.test(document.querySelector('#status').textContent));
 return {ctx,page,posts,errors,dialogs};
}
/** Mirrors notion_link.save() since 2026-11-24: CURIVEN publishes, it does not sync. 'update' (also auto-save) makes only
    the FIRST page; with a page saved it is refused (update_disabled), after an unresolved create too (unconfirmed);
    'new' needs confirm once a page exists or a create is unresolved; 'overwrite' is refused. */
const MSG={archived:'이 노트의 Notion 페이지가 휴지통에 있어요. 새 페이지는 만들지 않았어요.',unavailable:'이 노트의 Notion 페이지를 열 수 없어요. 삭제됐거나 접근 권한이 없을 수 있어요. 새 페이지는 만들지 않았어요.',
 unconfirmed:'Notion에 페이지가 만들어졌는지 확인하지 못했어요. 만들어졌을 수 있어서 다시 만들지 않았어요. 저장 위치를 Notion에서 확인한 뒤, 필요하면 ‘새 페이지로 저장’을 고를 수 있어요.',
 update_disabled:'이미 저장한 Notion 페이지는 CURIVEN이 바꾸지 않아요. Notion에서 고친 내용을 지킬 안전한 방법이 아직 없어서 업데이트를 꺼 두었어요. 원래 페이지는 그대로예요. 필요하면 새 페이지로 저장할 수 있어요.'};
const refuse=(status,code)=>({status,json:{ok:false,code,error:MSG[code]||code}});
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
function fakeNotion({connected=false,autoSave=false,saved=null}={}){const n={state:{available:true,connected,page:connected?PAGE:null,autoSave},saved,ops:0,entryFails:0,failNext:0,unconfirmedNext:0,trash:false,unavailable:false,pages:0,created:[],
 async handle(action,body){
  if(action==='connect'){if(body.token!==TOKEN)return {status:401,json:{ok:false,error:'Notion 토큰이 올바르지 않거나 취소됐어요.'}};n.state={...n.state,connected:true,page:PAGE};return n.state}
  if(action==='auto'){n.state={...n.state,autoSave:!!body.autoSave};return n.state}
  if(action==='test')return {...n.state,checkedAt:'2026-11-22T12:00:00+00:00'};
  if(action==='disconnect'){n.state={available:true,connected:false,page:null,autoSave:false};return n.state}
  if(action==='entry'){if(n.entryFails){n.entryFails--;return {status:500,json:{ok:false,code:'store_corrupt',error:STORE_CORRUPT}}}   // a damaged ledger file
   return lookupAnswer(n.saved)}   // an unresolved create is the stored record itself (unconfirmed)
  if(action==='reconnect'){if(n.trash)return {status:409,json:{ok:false,code:'archived',error:'Notion 휴지통에 아직 있어요. Notion에서 복원한 뒤 다시 연결해 주세요.'}};if(n.unavailable)return refuse(409,'unavailable');
   const {archivedAt,archivedBy,...rest}=n.saved;n.saved=archivedAt?{...rest,restoredAt:'2026-11-24T06:00:00+00:00'}:rest;return lookupAnswer(n.saved)}
  if(action==='check'){if(n.checkGate)await n.checkGate.shift();if(n.trash){if(!n.saved.archivedAt)n.saved={...n.saved,archivedAt:'2026-11-24T00:00:00+00:00',archivedBy:'notion-trash'};return refuse(409,'archived')}
   if(n.unavailable)return refuse(409,'unavailable');
   if(n.checkError)return {status:503,json:{ok:false,code:'network',error:'Notion에 연결할 수 없어요. 인터넷 연결을 확인해 주세요.'}};
   return {remote:{checkedAt:'2026-11-24T12:00:00+00:00',...n.remote}}}
  if(action!=='save')return {status:404,json:{ok:false}};
  const mode=body.mode||'update';
  if(mode==='overwrite')return {status:409,json:{ok:false,code:'overwrite_disabled',error:OVERWRITE_OFF}};
  if(typeof body.expect==='string'&&basisOf(n.saved)!==body.expect)return refuse(409,'changed');   // the ledger changed since the learner saw it
  if(mode==='new'){if(n.saved&&body.confirm!==true)return {status:400,json:{ok:false,code:'confirm_required',error:'새 페이지로 저장하려면 확인이 필요해요.'}}}
  else{if(n.saved?.unconfirmed)return refuse(409,'unconfirmed');
   if(n.saved)return n.saved.archivedAt?refuse(409,'archived'):refuse(409,'update_disabled')}
  if(n.failNext){n.failNext--;return {status:400,json:{ok:false,code:'validation_error',error:'Notion이 노트를 받아들이지 않았어요: bad'}}}
  const made=mode==='new'?'new':'created';
  if(n.unconfirmedNext){n.unconfirmedNext--;n.saved=unresolvedCreate(n.saved,made,{at:'2026-11-24T00:00:00+00:00',title:body.title,opId:'op'+(++n.ops),reason:'server_error'});return refuse(503,'unconfirmed')}
  n.pages++;n.saved=created(n.saved,made,{url:`https://www.notion.so/0000000000004000800000000000000${n.pages}`,at:`2026-11-22T12:${String(n.pages).padStart(2,'0')}:00+00:00`,title:body.title,contentKey:body.contentKey});
  n.created.push({...n.saved,markdown:body.markdown,title:body.title});   // every page this fake Notion really made (T1: a success is checked against it)
  return saveAnswer(n.saved,made)}};return n}
function done(){const l=clone(MEM);l.stage=5;l.maxStage=5;l.complete=true;return l}
const raw=page=>page.evaluate(k=>localStorage.getItem(k),KEY);
/** The note line that carries the save time: the only line a later render of the same note may change. */
const STAMP=/^_CURIVEN에서 .*에 저장한 노트예요\..*_$/m;
const stampOut=md=>{assert.equal((md.match(new RegExp(STAMP.source,'gm'))||[]).length,1,'one save-time line');return md.replace(STAMP,'_STAMP_')};
// W1-T1: the save-time line itself, checked before it is set aside: the exact sentence, a real date and minute, and a
// minute the save really happened in – from just before the press to just after the answer, on the browser's own zone.
// The expected minutes are written out here with Intl, not with the note module's formatter, so a wrong formatter is not
// trusted twice. A save is far shorter than two minutes, so at most three minutes are accepted (within Codex's ±2).
const STAMP_LINE=/^_CURIVEN에서 (\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})에 저장한 노트예요\. 모든 원본 기록은 CURIVEN과 백업 파일\(JSON\)에 있어요\._$/;
const browserClock=page=>page.evaluate(()=>({at:Date.now(),zone:Intl.DateTimeFormat().resolvedOptions().timeZone}));
const wallMinute=(ms,zone)=>{const p={};for(const x of new Intl.DateTimeFormat('en-US',{timeZone:zone,hourCycle:'h23',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).formatToParts(ms))p[x.type]=x.value;
 return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`};
const saveMinutes=(from,to)=>{assert.equal(to.zone,from.zone,'one browser zone');assert.ok(to.at>=from.at,'the browser clock did not go back');
 assert.ok(to.at-from.at<=120000,'the save took under two minutes (so the accepted minutes stay within ±2 minutes of it)');
 const out=[];for(let m=from.at-from.at%60000;m<=to.at;m+=60000)out.push(wallMinute(m,from.zone));return out};
const checkStampLine=(md,from,to)=>{const lines=md.split('\n').filter(x=>x.startsWith('_CURIVEN에서 '));
 assert.equal(lines.length,1,'exactly one save-time line');const m=lines[0].match(STAMP_LINE);
 assert.ok(m,'the save-time line is exactly “_CURIVEN에서 YYYY-MM-DD HH:MM에 저장한 노트예요. 모든 원본 기록은 CURIVEN과 백업 파일(JSON)에 있어요._”: '+lines[0]);
 const [y,mo,d,h,mi]=m.slice(1).map(Number),u=new Date(Date.UTC(y,mo-1,d,h,mi));
 assert.ok(h<24&&mi<60&&u.getUTCFullYear()===y&&u.getUTCMonth()===mo-1&&u.getUTCDate()===d,'a real date and minute: '+lines[0]);
 const ok=saveMinutes(from,to),at=`${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`;
 assert.ok(ok.includes(at),`the save time is a minute of the save on the browser's clock (${from.zone}): ${at} not in ${ok.join(', ')}`)};
// end W1-T1 save-time helpers
/** The save dialog: open it from the completion screen's Notion button. */
async function noteDialog(page){await page.click('#notionSaveBtn');await page.waitForSelector('#noteDialog[open]')}
async function confirmSave(page){await noteDialog(page);await page.click('#noteConfirm')}
const ACTIONS='#notionSave .actions button, #notionSave .actions a';
const saves=posts=>posts.filter(p=>p.action==='save');
const lineHas=(page,re)=>page.waitForFunction(s=>new RegExp(s).test(document.getElementById('notionLine')?.textContent||''),re.source);
async function closeAtlas(page){await page.waitForSelector('text=오늘의 발견을 돌아봐요');if(await page.evaluate(()=>!document.getElementById('atlasOverlay').hidden))await page.click('#atlasClose')}
MSG.changed=CHANGED;
/** A page saved from this exploration earlier, as the ledger keeps it: its title, an older text; and the same page in the trash. */
const SAVED=()=>({pageId:pageIdOf('saved'),url:'https://www.notion.so/saved',savedAt:'2026-11-22T12:00:00+00:00',contentKey:'pending',title:savedTitleOf(done())});
const TRASHED=()=>({...SAVED(),url:'https://www.notion.so/trashed',contentKey:null,archivedAt:'2026-11-24T00:00:00+00:00',archivedBy:'notion-trash'});

test('settings → Notion: guided connect; the token is a password field, sent once, never stored in the browser',async()=>{
 const n=fakeNotion();const {ctx,page,posts,errors}=await open([done()],'mem',n);
 await openSettings(page,'notion');
 assert.match(await page.textContent('#notionSettings'),/연결하고 저장하기 전에는 아무것도 보내지 않아요/);
 assert.match(await page.textContent('.notion-steps'),/콘텐츠 읽기·업데이트·삽입/);assert.match(await page.textContent('.notion-steps'),/연결 추가/);
 assert.equal(await page.getAttribute('#notionToken','type'),'password');
 await shot(page,'c-notion-connect-desktop');
 await page.fill('#notionToken','ntn_wrong_wrong_wrong_wrong');await page.fill('#notionPage',PAGE.url);await page.click('text=연결 확인하고 저장');
 await page.waitForSelector('#notionStatus.msg');assert.match(await page.textContent('#notionStatus'),/토큰이 올바르지 않거나/);
 await page.fill('#notionToken',TOKEN);await page.click('text=연결 확인하고 저장');await page.waitForSelector('#notionState');
 assert.match(await page.textContent('#notionState'),/CURIVEN 노트/);assert.equal(await page.locator('#notionToken').count(),0);
 await shot(page,'c-notion-connected-desktop');
 const everything=await page.evaluate(()=>JSON.stringify({...localStorage})+JSON.stringify({...sessionStorage})+document.documentElement.outerHTML);
 assert.ok(!everything.includes(TOKEN),'token not in storage or DOM');
 assert.equal(posts.filter(p=>JSON.stringify(p.body).includes(TOKEN)).length,1,'token sent only in the connect request');
 await page.check('#notionAuto');await page.waitForFunction(()=>/자동으로 저장해요/.test(document.getElementById('notionStatus')?.textContent||''));
 assert.deepEqual(posts.at(-1),{action:'auto',body:{autoSave:true}});
 assert.equal(posts.filter(p=>p.action==='save').length,0,'connecting sends no learning data');
 assert.deepEqual(errors,[]);await ctx.close();
});

test('completion: first save through the dialog; afterwards view, a NEW page, download — nothing offers to update',async()=>{
 const n=fakeNotion({connected:true});const {ctx,page,posts,dialogs,errors}=await open([done()],'mem',n);await closeAtlas(page);
 const before=await raw(page);
 await page.waitForSelector('#notionSaveBtn:not([disabled])');assert.deepEqual(await page.locator(ACTIONS).allTextContents(),['Notion에 개념 노트 저장','학습 과정 기록 다운로드']);
 assert.equal(await page.locator('#main >> text=학습 노트 저장').count(),0,'no ambiguous “save” label');assert.equal(await page.locator('#noteDownload, #conceptMake').count(),0,'no second download, no note making on the screen');
 assert.equal(await page.locator('.right .card button.small-action:visible').count(),1,'on the completion screen the sidebar keeps only “크게 보기”');
 await shot(page,'d-completion-unsaved-desktop',true);
 await noteDialog(page);assert.equal(await page.textContent('#noteDialogTitle'),'Notion에 개념 노트 저장');
 assert.match(await page.textContent('#noteDialogIntro'),/새 페이지로 저장돼요/);assert.ok(await page.isVisible('#noteDialog .cn-preview'),'what will be saved can be previewed');
 assert.ok(await page.isVisible('#conceptMake'),'note making lives in the dialog');assert.ok(await page.isVisible('#noteFileDownload'));assert.equal(await page.locator('#noteCheckRemote').count(),0,'nothing to check before a page exists');
 assert.deepEqual(await page.$$eval('#noteDialog button.btn:not(.secondary):not(.minor)',b=>b.map(x=>x.textContent)),['Notion에 저장'],'one primary action in the dialog');
 await shot(page,'d-save-dialog-desktop');
 await page.click('#noteDialog .settings-foot .btn.secondary');await page.waitForSelector('#noteDialog',{state:'detached'});assert.equal(saves(posts).length,0,'cancel sends nothing');
 await confirmSave(page);await page.waitForSelector('#notionOpen');
 await lineHas(page,/Notion에 저장됨/);assert.equal(await page.getAttribute('#notionOpen','target'),'_blank');
 const s=saves(posts)[0].body;
 assert.equal(s.explorationId,'mem');assert.equal(s.title,MEM.lesson.title);assert.equal(s.mode,'update','the first save: the default mode, which only ever creates the first page');
 assert.ok(s.markdown.includes(window_esc(MEM.drafts[0].text.split('\n')[0].slice(0,20))),'learner explanation present');
 assert.ok(!/^# /m.test(s.markdown),'no duplicate H1 — the page title is the title');
 const order=['처음 궁금했던 것','AI 종합 없이','## 핵심 개념','## 출처와 신뢰도','<toggle>\n학습 기록','### 처음 생각','### 사고 실험에서 발견한 것','### 내 설명과 생각의 변화','### 내가 던진 질문','### 다시 볼 점과 남은 질문','### 원래 기록','</toggle>'].map(h=>h==='</toggle>'?s.markdown.lastIndexOf(h):s.markdown.indexOf(h));
 assert.ok(order.every(i=>i>=0)&&order.every((v,i)=>!i||v>order[i-1]),'concept note, then history: '+order);
 assert.deepEqual(await page.locator(ACTIONS).allTextContents(),['Notion에서 보기 ↗','새 페이지로 저장','학습 과정 기록 다운로드']);
 await lineHas(page,/바뀐 내용 없음/);assert.match(await page.textContent('#notionLine'),/저장한 뒤 CURIVEN에서 바뀐 내용 없음$/);
 await noteDialog(page);assert.equal(await page.textContent('#noteDialogTitle'),'새 Notion 페이지로 저장');
 assert.match(await page.textContent('#noteDialogIntro'),/이미 저장한 Notion 페이지는 CURIVEN이 바꾸지 않아요.*업데이트는 꺼 두었어요.*새 페이지가 하나 더 생기고, 원래 페이지는 그대로 남아요/);
 await page.waitForSelector('#noteUnchanged:not([hidden])');assert.match(await page.textContent('#noteUnchanged'),/같은 내용의 페이지가 하나 더 생겨요/);
 assert.equal(await page.textContent('#noteConfirm'),'새 페이지로 저장');assert.ok(await page.isEnabled('#noteConfirm'),'the learner may still keep a copy');
 await shot(page,'d-new-page-dialog-desktop');
 await page.keyboard.press('Escape');await page.waitForSelector('#noteDialog',{state:'detached'});assert.equal(saves(posts).length,1,'closing sends nothing');
 const pressed=await browserClock(page);   // W1-T1 save window: from just before the press …
 await confirmSave(page);
 // "저장됨" is already on screen from the first save: wait until the press was checked again and its request sent (X1), then look.
 await page.waitForSelector('#noteDialog',{state:'detached'});for(let i=0;i<400&&saves(posts).length<2;i++)await new Promise(r=>setTimeout(r,25));
 const replied=await browserClock(page);   // … to just after the request was sent (the text, its time included, was made before)
 await lineHas(page,/저장됨/);await page.waitForSelector('#notionOpen');
 assert.deepEqual(saves(posts).map(p=>[p.body.mode,p.body.confirm]),[['update',undefined],['new',true]],'the dialog’s confirm is the explicit choice of a new page');
 // T1: the request is not the result. A second page was really made, the screen links IT, and the first page is as it was.
 assert.equal(n.created.length,2,'the new-page save really made a second page');
 assert.notEqual(n.created[1].url,n.created[0].url,'a new page has its own address');assert.notEqual(n.created[1].savedAt,n.created[0].savedAt,'and its own save time');
 await page.waitForFunction(u=>document.getElementById('notionOpen')?.getAttribute('href')===u,n.created[1].url,{timeout:10000}).catch(()=>{});
 assert.equal(await page.getAttribute('#notionOpen','href'),n.created[1].url,'“Notion에서 보기” opens the NEW page');
 assert.equal(await page.evaluate(()=>notionSaves.get('mem').url),n.created[1].url,'the saved state is the new page');
 assert.equal(n.created[0].markdown,s.markdown,'the first page keeps what it was saved with');assert.equal(n.created[0].url,'https://www.notion.so/00000000000040008000000000000001');
 // T1 content (Codex F123 review §7): the second page holds exactly the second request's text – this note, whole – under its title.
 const s2=saves(posts)[1].body,want=await page.evaluate(()=>{const l=data.lessons.find(x=>x.id==='mem'),C=window.CuriConcept;
  return {title:C.noteFor(l).title||l.lesson?.title||l.topic,markdown:C.exportNotion(l),keySource:C.exportNotion(l,{now:0})}});
 assert.equal(n.created[1].markdown,s2.markdown,'the second page holds exactly the text of the new-page request');assert.equal(n.created[1].title,s2.title);
 assert.equal(n.created[1].title,want.title,'under this exploration\'s note title');assert.equal(want.title,MEM.lesson.title);
 checkStampLine(n.created[1].markdown,pressed,replied);   // W1-T1: the one line set aside below is itself right
 assert.equal(stampOut(n.created[1].markdown),stampOut(want.markdown),'the second page is this exploration\'s whole note (only the save-time line may differ)');
 assert.equal(await page.evaluate(x=>sha256(x),n.created[1].markdown.replace(STAMP,()=>want.keySource.match(STAMP)[0])),n.created[1].contentKey,'its key is the key of the text on the page');
 assert.equal(await page.evaluate(()=>notionSaves.get('mem').contentKey),n.created[1].contentKey,'and the key the screen keeps');
 assert.ok(['처음 궁금했던 것','## 핵심 개념','## 출처와 신뢰도','<toggle>\n학습 기록','### 원래 기록','</toggle>'].every(h=>n.created[1].markdown.includes(h)),'every block of the note is on the second page');
 assert.equal(await raw(page),before,'saving to Notion never changes the learning record');assert.deepEqual(dialogs,[]);
 await shot(page,'d-completion-saved-desktop',true);assert.deepEqual(errors,[]);await ctx.close();
});
function window_esc(s){return s.replace(/[\\`*_{}\[\]()#+\-.!|<>~]/g,m=>'\\'+m)}

test('a refused first save says so, keeps the record, and can be retried',async()=>{
 const n=fakeNotion({connected:true});n.failNext=1;const {ctx,page,errors}=await open([done()],'mem',n);await closeAtlas(page);
 const before=await raw(page);
 await confirmSave(page);await page.waitForSelector('#notionSave .msg');
 assert.match(await page.textContent('#notionSave'),/저장하지 못했어요: Notion이 노트를 받아들이지 않았어요.*학습 기록은 그대로예요/);
 assert.equal(await page.locator('#notionSave a').count(),0,'no link, no success state');assert.equal(await raw(page),before);
 assert.deepEqual(await page.locator(ACTIONS).allTextContents(),['다시 시도','학습 과정 기록 다운로드']);await page.click('#notionRetry');await page.waitForSelector('#notionOpen');
 assert.deepEqual(errors,[]);await ctx.close();
});

test('auto-save runs once on completion; it never reaches a saved page; nothing is sent when Notion is not connected',async()=>{
 const l=clone(MEM);l.stage=4;l.maxStage=4;l.complete=false;
 const n=fakeNotion({connected:true,autoSave:true});const {ctx,page,posts,errors}=await open([l],'mem',n);
 await page.click('text=학습 마무리하기 →');await closeAtlas(page);await page.waitForSelector('#notionOpen');
 assert.equal(saves(posts).length,1);
 await page.click('text=내 설명 다시 보기');await page.click('text=학습 마무리하기 →');await closeAtlas(page);await page.waitForTimeout(200);
 assert.equal(saves(posts).length,1,'re-opening the completion screen does not save again');await ctx.close();
 // an exploration that already has a page (e.g. records restored) completes with auto-save on: refused, real state shown
 const m=fakeNotion({connected:true,autoSave:true,saved:SAVED()});const t2=await open([clone(l)],'mem',m);
 await t2.page.click('text=학습 마무리하기 →');await closeAtlas(t2.page);await t2.page.waitForSelector('#notionOpen');
 // SAVED() holds a content key that is not this note's, so the real state is an older page (never 'saved and current').
 await lineHas(t2.page,/^Notion 페이지는 그 전 상태예요\./);
 assert.deepEqual(saves(t2.posts).map(p=>p.body.mode),['update']);assert.equal(m.pages,0,'nothing created, nothing replaced');
 assert.equal(await t2.page.getAttribute('#notionOpen','href'),'https://www.notion.so/saved');
 assert.deepEqual(await t2.page.locator(ACTIONS).allTextContents(),['Notion에서 보기 ↗','새 페이지로 저장','학습 과정 기록 다운로드']);
 assert.deepEqual(t2.errors,[]);await t2.ctx.close();
 const off=fakeNotion();const t=await open([clone(l)],'mem',off);
 await t.page.click('text=학습 마무리하기 →');await closeAtlas(t.page);
 assert.equal(saves(t.posts).length,0);
 await t.page.waitForSelector('#notionSaveBtn:not([disabled])');assert.deepEqual(await t.page.locator('#notionSave button, #notionSave a').allTextContents(),['Notion에 개념 노트 저장','학습 과정 기록 다운로드']);
 await noteDialog(t.page);assert.match(await t.page.textContent('#noteDialogIntro'),/먼저 Notion을 연결해야 해요/);assert.equal(await t.page.textContent('#noteConfirm'),'Notion 연결하기');
 await shot(t.page,'d-save-dialog-disconnected-desktop');
 await t.page.click('#noteConfirm');await t.page.waitForSelector('#notionSettings');assert.equal(saves(t.posts).length,0);
 assert.deepEqual([...errors,...t.errors],[]);await t.ctx.close();
});

test('saved earlier: viewing asks only for CURIVEN’s record; a stale client’s update is refused and the real state shown',async()=>{
 const n=fakeNotion({connected:true,saved:SAVED()});const {ctx,page,posts,errors}=await open([done()],'mem',n);await closeAtlas(page);await page.waitForSelector('#notionOpen');
 assert.deepEqual(await page.locator(ACTIONS).allTextContents(),['Notion에서 보기 ↗','새 페이지로 저장','학습 과정 기록 다운로드']);
 await noteDialog(page);await page.waitForTimeout(200);assert.deepEqual([...new Set(posts.map(p=>p.action))],['entry'],'viewing and opening the dialog ask Notion nothing');
 await page.keyboard.press('Escape');
 await page.evaluate(()=>saveToNotion(data.lessons[0],'update'));await page.waitForSelector('#notionOpen');await lineHas(page,/^Notion 페이지는 그 전 상태예요\./);   // SAVED(): another content key
 await page.evaluate(()=>post('/api/notion/save',{explorationId:'mem',title:'t',markdown:'x',mode:'overwrite',confirm:true}).catch(e=>e.code)).then(c=>assert.equal(c,'overwrite_disabled'));
 assert.equal(n.pages,0,'nothing created or replaced');assert.deepEqual(saves(posts).map(p=>p.body.mode),['update','overwrite']);
 assert.equal(posts.filter(p=>p.action==='entry').length,2,'after the refusal the saved state is read again');assert.deepEqual(errors,[]);await ctx.close();
});

test('archived: no link and no save on reload or revisit, even with auto-save on; a new page only after confirming',async()=>{
 const n=fakeNotion({connected:true,autoSave:true,saved:TRASHED()});n.trash=true;
 const {ctx,page,posts,dialogs,errors}=await open([done()],'mem',n);await closeAtlas(page);await page.waitForSelector('#notionReconnect');
 assert.match(await page.textContent('#notionLine'),/휴지통/);
 assert.equal(await page.locator('#notionOpen').count(),0,'no link to the trashed page');assert.equal(await page.locator('#notionSaveBtn').count(),0);
 assert.deepEqual(await page.locator(ACTIONS).allTextContents(),['새 페이지로 저장','다시 연결','학습 과정 기록 다운로드']);
 await shot(page,'d-archived-desktop',true);
 await page.reload();await closeAtlas(page);await page.waitForSelector('#notionReconnect');
 await page.click('text=내 설명 다시 보기');await page.click('text=학습 마무리하기 →');await closeAtlas(page);await page.waitForSelector('#notionReconnect');await page.waitForTimeout(200);
 assert.equal(saves(posts).length,0,'reloading and returning to the completion screen send nothing');
 await page.click('#notionReconnect');await lineHas(page,/아직 있어요/);assert.ok(await page.isVisible('#notionReconnect'),'still archived: reconnect stays available');
 await page.evaluate(()=>{window.__c=window.confirm;window.confirm=()=>false});await page.click('#notionSaveNew');await page.waitForTimeout(200);
 assert.equal(saves(posts).length,0,'cancelled: nothing sent');await page.evaluate(()=>{window.confirm=window.__c});
 await page.click('#notionSaveNew');await page.waitForSelector('#notionOpen');assert.match(dialogs.at(-1),/새 페이지를 만들까요\? 원래 페이지는 그대로 둬요/);
 assert.deepEqual(saves(posts).map(p=>[p.body.mode,p.body.confirm]),[['new',true]]);
 assert.deepEqual(errors,[]);await ctx.close();
});

test('an unresolved first save: nothing is retried or guessed; the destination to check; a new page only after a duplicate warning',async()=>{
 const n=fakeNotion({connected:true});n.unconfirmedNext=1;const {ctx,page,posts,dialogs,errors}=await open([done()],'mem',n);await closeAtlas(page);
 await confirmSave(page);await lineHas(page,/만들어졌는지 확인하지 못했어요/);
 assert.deepEqual(await page.locator(ACTIONS).allTextContents(),['저장 위치 열기 ↗','새 페이지로 저장','학습 과정 기록 다운로드'],'no “다시 시도”');
 assert.equal(await page.getAttribute('#notionDest','href'),PAGE.url);assert.equal(await page.locator('#notionOpen, #notionRetry').count(),0,'no link to an unconfirmed page');
 await shot(page,'d-unconfirmed-desktop',true);
 await page.reload();await closeAtlas(page);await lineHas(page,/만들어졌는지 확인하지 못했어요/);assert.equal(await page.locator('#notionSaveBtn').count(),0,'the unresolved state survives a reload');
 await page.evaluate(()=>saveToNotion(data.lessons[0],'update'));await lineHas(page,/만들어졌는지 확인하지 못했어요/);   // a stale retry
 await page.evaluate(()=>{window.__c=window.confirm;window.confirm=m=>(window.__m=m,false)});await page.click('#notionSaveNew');await page.waitForTimeout(150);
 assert.match(await page.evaluate(()=>window.__m),/이미 만들어졌을 수 있어요.*같은 노트가 두 개가 될 수 있어요/);await page.evaluate(()=>{window.confirm=window.__c});
 assert.deepEqual(saves(posts).map(p=>p.body.mode),['update','update'],'one send, then one refused stale retry; the cancelled confirm sent nothing');assert.equal(n.pages,0);
 await page.click('#notionSaveNew');await page.waitForSelector('#notionOpen');assert.deepEqual(saves(posts).at(-1).body.mode,'new');assert.equal(saves(posts).at(-1).body.confirm,true);
 assert.equal(n.pages,1);assert.deepEqual(errors,[]);await ctx.close();
});

// The dialog's read-only check of a saved page: informational; nothing in it writes to that page.
const REMOTE='## 핵심 개념\n\nNotion에서 직접 적은 메모 <b>태그도 글자로</b>\n';
async function openSaved(n){const t=await open([done()],'mem',n);await closeAtlas(t.page);await t.page.waitForSelector('#notionOpen');await noteDialog(t.page);await t.page.waitForSelector('#noteCheckRemote');return t}
const gate=()=>{let open;const p=new Promise(r=>open=r);p.open=open;return p};

test('check of a saved page: explicit, read-only, shows the live content; the only write is the dialog’s new page',async()=>{
 for(const [remote,re,text] of [[{state:'changed',markdown:REMOTE,clipped:false},/CURIVEN이 저장한 뒤 Notion에서 이 페이지가 바뀌었어요.*CURIVEN이 바꾸지 않아요/,REMOTE],
                                 [{state:'same'},/저장할 때 확인한 내용과 같아요/,null],[{state:'unreadable'},/모두 읽을 수 없어서 비교하지 못했어요/,null],
                                 [{state:'unknown',markdown:REMOTE,clipped:true},/비교할 기준이 없어요/,REMOTE+'\n…(앞부분만 보여 줘요)']]){
  const n=fakeNotion({connected:true,saved:SAVED()});n.remote=remote;const {ctx,page,posts,errors}=await openSaved(n);
  assert.deepEqual([...new Set(posts.map(p=>p.action))],['entry'],'opening the dialog asks Notion nothing');assert.ok(await page.isHidden('#noteRemote'));
  await page.click('#noteCheckRemote');await page.waitForSelector('#noteRemote:not([hidden])');assert.match(await page.textContent('#noteRemote'),re);
  if(text){assert.equal(await page.textContent('#noteRemoteText'),text);assert.equal(await page.locator('#noteRemoteText b').count(),0,'shown as text')}
  assert.equal(await page.locator('#noteDialog button').filter({hasText:/되돌리기|덮어쓰기|업데이트/}).count(),0);
  if(remote.state==='changed')await shot(page,'d-new-page-dialog-remote-changed-desktop');
  assert.equal(saves(posts).length,0);assert.deepEqual(errors,[]);await ctx.close()}
});

test('stale check answers are dropped: a closed/reopened dialog, a newer check, or a save in between',async()=>{
 const n=fakeNotion({connected:true,saved:SAVED()});n.remote={state:'changed',markdown:REMOTE,clipped:false};const {ctx,page,posts,errors}=await openSaved(n);
 const answered=()=>page.waitForResponse(r=>r.url().endsWith('/api/notion/check'));
 const g1=gate();n.checkGate=[g1];await page.click('#noteCheckRemote');await page.waitForFunction(()=>/확인하는 중/.test(document.getElementById('noteCheckRemote')?.textContent||''));
 await page.keyboard.press('Escape');await page.waitForSelector('#noteDialog',{state:'detached'});await noteDialog(page);await page.waitForSelector('#noteCheckRemote');
 let r=answered();g1.open();await r;await page.waitForTimeout(200);
 assert.ok(await page.isHidden('#noteRemote'),'the first dialog’s answer does not appear in the new one');
 const g2=gate(),g3=gate();n.checkGate=[g2,g3];await page.click('#noteCheckRemote');
 await page.evaluate(()=>{checkRemote(data.lessons[0])});   // a second check while the first is pending (the button is disabled; called directly)
 n.remote={state:'same'};r=answered();g3.open();await r;await page.waitForFunction(()=>/같아요/.test(document.getElementById('noteRemote')?.textContent||''));
 n.remote={state:'changed',markdown:REMOTE,clipped:false};r=answered();g2.open();await r;await page.waitForTimeout(200);
 assert.match(await page.textContent('#noteRemote'),/같아요/,'the older answer is ignored');
 const g4=gate();n.checkGate=[g4];await page.click('#noteCheckRemote');
 await page.evaluate(()=>{const id=data.lessons[0].id;notionSaves.set(id,{...notionSaves.get(id)})});
 r=answered();g4.open();await r;await page.waitForTimeout(200);
 assert.equal(await page.locator('#noteRemoteText').count(),0,'an answer about an older saved state is not shown');
 assert.equal(saves(posts).length,0);assert.deepEqual(errors,[]);await ctx.close();
});

test('check finds a trashed, deleted or unreachable page: archived / unavailable states, or the reason; nothing written',async()=>{
 for(const flag of ['trash','unavailable']){const n=fakeNotion({connected:true,saved:SAVED()});const {ctx,page,posts,errors}=await openSaved(n);n[flag]=true;
  await page.click('#noteCheckRemote');await page.waitForSelector('#noteDialog',{state:'detached'});
  if(flag==='trash'){await page.waitForSelector('#notionReconnect');assert.deepEqual(await page.locator(ACTIONS).allTextContents(),['새 페이지로 저장','다시 연결','학습 과정 기록 다운로드'])}
  else{await lineHas(page,/열 수 없어요/);assert.deepEqual(await page.locator(ACTIONS).allTextContents(),['다시 연결','새 페이지로 저장','학습 과정 기록 다운로드']);
   await page.click('#notionReconnect');await lineHas(page,/열 수 없어요/);n.unavailable=false;await page.click('#notionReconnect');await page.waitForSelector('#notionOpen')}
  assert.equal(saves(posts).length,0);assert.equal(n.pages,0);assert.deepEqual(errors,[]);await ctx.close()}
 const n=fakeNotion({connected:true,saved:SAVED()});n.checkError=true;const {ctx,page,posts,errors}=await openSaved(n);
 await page.click('#noteCheckRemote');await page.waitForSelector('#noteRemote.msg');assert.match(await page.textContent('#noteRemote'),/연결할 수 없어요/);
 assert.ok(await page.isEnabled('#noteCheckRemote'),'the learner can check again');
 n.checkError=false;n.remote={state:'same'};await page.click('#noteCheckRemote');await page.waitForFunction(()=>/같아요/.test(document.getElementById('noteRemote')?.textContent||''));
 assert.equal(posts.filter(p=>p.action==='check').length,2,'one request per click, no automatic retry');
 await page.keyboard.press('Escape');await page.waitForSelector('#noteDialog',{state:'detached'});await noteDialog(page);await page.waitForSelector('#noteCheckRemote');
 assert.ok(await page.isHidden('#noteRemote'),'a closed dialog forgets the check');assert.equal(posts.filter(p=>p.action==='check').length,2,'reopening sends nothing');
 assert.equal(saves(posts).length,0);assert.deepEqual(errors,[]);await ctx.close();
});

test('static: auto-save is called only from the first completion; the UI never builds an overwrite',()=>{
 const html=['index.html','app.js'].map(f=>fs.readFileSync(path.join(ROOT,f),'utf8')).join('\n'),ui=fs.readFileSync(path.join(ROOT,'notion-ui.js'),'utf8');
 assert.doesNotMatch(ui,/'overwrite'|expectedRemote/,'no request with mode "overwrite" can be built by the UI');
 assert.doesNotMatch(ui,/노트 업데이트|덮어쓰기/,'no update or overwrite action is offered');
 const calls=[...html.matchAll(/notionAfterComplete\(/g)];assert.equal(calls.length,1);
 assert.match(html,/if\(!l\.complete\)\{l\.complete=true;track\(l,'탐험 완료'\);setStage\(l,5\);notionAfterComplete\(l\);return\}/);
 assert.match(ui,/function notionAfterComplete\(l\)\{if\(notionState\.connected&&notionState\.autoSave\)saveToNotion\(l\)\}/,'auto-save uses the default mode (the server makes only a first page with it)');
});

test('mock answers follow notion_link.py: lookup and save answers, basis value and type, no record, pending create, trash and restore',async()=>{
 const n=fakeNotion({connected:true});const {mine,real}=await checkContract(n,[{do:'entry',eid:'mem'},{do:'save',eid:'mem',title:'  기억의\t원리 ',contentKey:'k1'},{do:'entry',eid:'mem'},
  {do:'save',eid:'mem',title:'다시',contentKey:'k2'},{do:'save',eid:'mem',title:'새로',mode:'new',contentKey:'k2'},
  {do:'save',eid:'mem',title:'새로',mode:'new',confirm:true,contentKey:'k2',expect:'first'},
  {do:'save',eid:'mem',title:'새로',mode:'new',confirm:true,contentKey:'k2',expect:'seen'},{do:'entry',eid:'mem'},
  {do:'save',eid:'mem',title:'못 만든 페이지',mode:'new',confirm:true,contentKey:'k3',expect:'seen',fail:'unconfirmed'},{do:'entry',eid:'mem'},
  {do:'save',eid:'mem',title:'업데이트',contentKey:'k3'},{do:'save',eid:'mem',title:'세 번째',mode:'new',confirm:true,contentKey:'k3',expect:'seen'},
  {do:'entry',eid:'mem'},{do:'check',eid:'mem'},{do:'entry',eid:'mem'},{do:'save',eid:'mem',title:'휴지통',contentKey:'k3'},
  {do:'reconnect',eid:'mem'},{do:'entry',eid:'mem'}],{arm:(n,op)=>{if(op.fail==='unconfirmed')n.unconfirmedNext=1;if(op.do==='check')n.trash=true;if(op.do==='reconnect')n.trash=false},held:n=>n.saved?{mem:n.saved}:{},fixtures:{'fx-saved':SAVED(),'fx-trashed':TRASHED()}});
 assert.equal(real.steps[0].basis,'none','no record: basis "none"');assert.equal(real.steps[0].saved,null);assert.ok(!('title' in real.steps[0]));
 assert.deepEqual(mine.map(r=>r.error).filter(Boolean),['update_disabled','confirm_required','changed','unconfirmed','unconfirmed','archived','archived'],'the refusals this run is about');
 assert.ok(real.steps.every(r=>r.error||/^(none|[0-9a-f]{24})$/.test(r.basis)),'every answer but a refusal carries a basis');
 {const s=[{do:'entry',eid:'mem'},{do:'save',eid:'mem',title:'첫 저장',contentKey:'k-first'},...staleSteps('mem')];   // a run of its own: first save, then the out-of-date confirmation
  const r2=await checkContract(fakeNotion({connected:true}),s,{held:n=>n.saved?{mem:n.saved}:{},fixtures:{}});for(const [name,x] of [['mock',r2.mine],['notion_link.py',r2.real.steps]])checkStale(name,x,2)}
 assert.notEqual(real.steps[14].basis,real.steps[12].basis,'archiving changes the basis');assert.notEqual(real.steps[17].basis,real.steps[14].basis,'restoring changes it again');
});
