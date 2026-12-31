// Notion step 1, F2 · F3 · T1 (Codex review V2). REAL server.py + REAL ledger (a temp folder) + a FAKE Notion API on
// 127.0.0.1 that keeps every page it is asked to create. Nothing reaches Notion; AI answers are mocked in the browser.
//   F2 – what is sent is ONE moment of the note: the Markdown and its content key always describe the same note, even when
//        the note changes while the save is being prepared (key hashing / lock check held back on purpose).
//   F3 – a save leaves the browser only when the lock manager confirms this tab holds the write lock; when it cannot say
//        (no LockManager, no query(), no client ids, a failed query) nothing is sent and the reason is shown.
//   T1 – a confirmed new page is checked against what the fake Notion really made, not against the request or the answer.
//   NODE_PATH=<dir>/node_modules CHROME_PATH=<chrome> node --test --test-timeout=180000 tests/notion_snapshot_lock.e2e.test.js
// The harness (world/open/seed/track) is the one of tests/notion_duplicate_guard.e2e.test.js, plus an init script option.
'use strict';
const {isolatedEnv}=require('./isolation.js');
const test=require('node:test');const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const fs=require('node:fs');const path=require('node:path');const http=require('node:http');
const {chromium}=require('playwright-core');

const ROOT=path.resolve(__dirname,'..');
const LESSON=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/scaffold_sqli_lesson.json'),'utf8'));
const DEST='1a2b3c4d-5e6f-4071-8293-a4b5c6d7e8f9',TOKEN='ntn_'+'Zz9Yy8Xx'.repeat(6),KEY='curiven-v01-personal';
const PROFILE={version:1,nickname:'',interests:['독서'],meaning:'',approach:'mixed',depth:'beginner',createdAt:1,updatedAt:1};
const T0=Date.parse('2026-12-29T03:00:00Z');
const FB={schema:2,demonstrated:[],summary:'원인을 정확히 짚었어요.',correct:[],precision:[],misconceptions:[],missing:[],explained:[],uncertainty:''};
const rec=(id,x={})=>({id,topic:'SQL '+id,interest:'',level:'beginner',stage:5,maxStage:5,lesson:LESSON,prediction:'',scenarios:[],drafts:[],feedback:null,events:[],createdAt:T0,updatedAt:T0,complete:true,...x});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const gate=()=>{let open;const p=new Promise(r=>open=r);return {p,open}};
const until=async(f,what,ms=10000)=>{const e=Date.now()+ms;while(Date.now()<e){const v=await f();if(v)return v;await sleep(20)}throw Error('timeout: '+what)};
const free=()=>new Promise(r=>{const s=http.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))})});
const PENDING=/^CURIVEN의 Notion 저장 기록을 확인하고 있어요…$/,FAIL=/^CURIVEN의 Notion 저장 기록을 확인하지 못했어요\./,CHANGED=/^Notion 저장 기록이 그사이 바뀌어서/;
const SAME=/저장한 뒤 CURIVEN에서 바뀐 내용 없음$/,STALE=/^Notion 페이지는 그 전 상태예요\./;
// Every change of the completion screen's status line, per exploration (for "no needless change").
const OBS=`addEventListener('DOMContentLoaded',()=>{window.__lines=[];let last='';new MutationObserver(()=>{const b=document.getElementById('notionSave'),l=document.getElementById('notionLine'),v=b?b.dataset.lesson+'|'+(l?l.textContent:''):'';if(v!==last){last=v;__lines.push(v)}}).observe(document.documentElement,{subtree:true,childList:true,characterData:true})});`;

let browser;
test.before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true})});
test.after(async()=>{await browser?.close()});

/** A fake Notion + a real CURIVEN server (more servers on the same ledger folder = other processes). */
async function world(){const pages=new Map(),calls=[];let n=0;
 const w={pages,calls,postDelay:0,trash:new Set(),entryRule:null,entries:[],saves:[],servers:[],external:new Set()};
 const obj=id=>({object:'page',id,url:'https://www.notion.so/'+id.replace(/-/g,''),in_trash:w.trash.has(id),archived:w.trash.has(id),parent:id===DEST?{type:'workspace'}:{type:'page_id',page_id:DEST},properties:{title:{type:'title',title:[{plain_text:'t'}]}}});
 const api=http.createServer((q,s)=>{let b='';q.on('data',d=>b+=d).on('end',async()=>{calls.push(q.method+' '+q.url.split('?')[0]);const p=q.url.split('?')[0].split('/').filter(Boolean);let r=null;
  if(q.method==='GET'&&p[1]==='pages'&&(p[2]===DEST||pages.has(p[2])))r=p[3]?{object:'page_markdown',id:p[2],markdown:pages.get(p[2])?.md||'',truncated:false,unknown_block_ids:[]}:obj(p[2]);
  if(q.method==='POST'&&p.join('/')==='v1/pages'){if(w.postDelay)await sleep(w.postDelay);const id='00000000-0000-4000-8000-'+String(++n).padStart(12,'0');const j=JSON.parse(b);pages.set(id,{md:j.markdown,title:(j.properties?.title?.title||[]).map(x=>x?.text?.content??'').join(''),parent:j.parent?.page_id});r=obj(id)}
  s.writeHead(r?200:400,{'Content-Type':'application/json'});s.end(JSON.stringify(r||{object:'error',status:400,code:'validation_error',message:'x'}))})});
 await new Promise(r=>api.listen(0,'127.0.0.1',r));
 const fakeApi='http://127.0.0.1:'+api.address().port;w.dir=isolatedEnv({CURIVEN_NOTION_API:fakeApi}).CURIVEN_NOTION_DIR;   // one ledger folder for every server (= process)
 w.server=async()=>{const port=await free(),srv=spawn('python3',[path.join(ROOT,'server.py')],{env:isolatedEnv({CURIVEN_NOTION_API:fakeApi,CURIVEN_NOTION_DIR:w.dir,CURIVEN_PORT:String(port)}),stdio:['ignore','pipe','inherit']});
  await new Promise((ok,no)=>{srv.stdout.once('data',ok);srv.once('exit',c=>no(Error('server exit '+c)))});w.servers.push(srv);return `http://127.0.0.1:${port}/`};
 w.url=await w.server();
 w.posts=()=>calls.filter(c=>c==='POST /v1/pages').length;
 w.notionWrites=()=>calls.filter(c=>!c.startsWith('GET ')&&c!=='POST /v1/pages');   // anything else that writes (PATCH, DELETE…)
 w.ledger=(id='A')=>{const f=path.join(w.dir,'notion-pages.json');if(!fs.existsSync(f))return null;const m=JSON.parse(fs.readFileSync(f,'utf8'))[id];return m?{pageId:m.pageId||null,previous:(m.previous||[]).map(x=>x.pageId),unconfirmed:!!m.unconfirmed}:null};
 /** A browser profile (context) on one of the servers, seeded with lessons once. */
 w.open=async(lessons,{url=w.url,ctx:reuse,ai,ready='text=오늘의 발견을 돌아봐요',viewport={width:1280,height:900},active,init=''}={})=>{
  const ctx=reuse||await browser.newContext({viewport,timezoneId:'Asia/Seoul'});
  if(!reuse){if(init)await ctx.addInitScript(init);await ctx.addInitScript(`if(!localStorage.getItem('${KEY}')){localStorage.setItem('curiven-profile-v1',${JSON.stringify(JSON.stringify(PROFILE))});localStorage.setItem('${KEY}',${JSON.stringify(JSON.stringify({lessons,active:active||lessons[0].id}))})}`+OBS);
   await ctx.route('**/api/status',r=>r.fulfill({json:{provider:'chatgpt',online:true,status:'connected',sharing:true,model:'m',models:[{slug:'m',displayName:'M'}]}}));
   await ctx.route('**/api/ai',async r=>{if(ai)return ai(r);return r.fulfill({status:500,json:{ok:false,error:'mock'}})});
   await ctx.route('**/api/notion/entry',async r=>{const eid=JSON.parse(r.request().postData()).explorationId,e={eid,state:'pending'};const i=w.entries.push(e);const u=w.entryRule?.(i,eid)||{};
    try{if(u.fail){await u.hold;e.state='failed';return await r.fulfill({status:500,json:{ok:false,error:'x',code:'store_corrupt'}})}
     let x;if(!u.readLate)x=await r.fetch();await u.hold;if(u.readLate)x=await r.fetch();e.state='answered';await r.fulfill({response:x})}catch{}})}
  const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept().catch(()=>{}));track(w,page);
  await page.goto(url);await page.waitForFunction(()=>/ChatGPT 연결/.test(document.querySelector('#status').textContent));await page.waitForSelector(ready);await closeAtlas(page);
  return {ctx,page,errors}};
 /** Connects (each server keeps its token in memory) and, unless page:false, makes the original page for lessons[0]. */
 w.seed=async(lessons,{page:make=true,url=w.url}={})=>{const t=await w.open(lessons,{url});await t.page.evaluate(async([tok,dest,make])=>{await post('/api/notion/connect',{token:tok,page:dest});if(make)await post('/api/notion/save',{explorationId:data.lessons[0].id,title:'original',markdown:'ORIGINAL',mode:'update',contentKey:'other'})},[TOKEN,DEST,make]);await t.ctx.close();w.reset()};
 w.reset=()=>{calls.length=0;w.entries.length=0;w.saves.length=0};
 w.close=async()=>{for(const s of w.servers)s.kill();api.close();fs.rmSync(w.dir,{recursive:true,force:true})};
 return w}
function track(w,page){page.on('request',q=>{const h=new URL(q.url()).hostname;if(h!=='127.0.0.1')w.external.add(h);
 if(q.url().endsWith('/api/notion/save')){const b=JSON.parse(q.postData()),s={mode:b.mode,confirm:!!b.confirm,expect:'expect' in b,title:b.title,markdown:b.markdown,contentKey:b.contentKey};w.saves.push(s);q.response().then(async x=>{s.status=x.status();s.code=(await x.json()).code||null}).catch(()=>{})}})}
async function closeAtlas(page){if(await page.evaluate(()=>!document.getElementById('atlasOverlay').hidden))await page.click('#atlasClose')}
const line=page=>page.evaluate(()=>document.getElementById('notionLine')?.textContent||'');
const lineIs=(page,re,ms=10000)=>page.waitForFunction(s=>new RegExp(s).test(document.getElementById('notionLine')?.textContent||''),re.source,{timeout:ms}).catch(async()=>{throw Error(`line never matched ${re}; shown: "${await line(page)}"`)});
const saveBtn=page=>page.evaluate(()=>{const b=document.getElementById('notionSaveBtn');return b?{text:b.textContent,disabled:b.disabled}:null});
const dlg=page=>page.evaluate(()=>{const b=document.getElementById('noteConfirm');if(!b)return null;const r=b.getBoundingClientRect();return {title:document.getElementById('noteDialogTitle').textContent,confirm:b.textContent,disabled:b.disabled,stale:document.getElementById('noteStale')?.textContent||'',rect:[r.x,r.y,r.width,r.height]}});
const openDlg=async page=>{await page.click('#notionSaveBtn:not([disabled])');await page.waitForSelector('#noteDialog[open] #noteConfirm')};
const answered=async w=>{await sleep(300);await until(()=>w.saves.every(s=>s.status),'save answers').catch(()=>{});await sleep(300)};
/** Read the ledger again as a late answer would (the same calls exist before and after the fix). */
const relook=(page,id)=>page.evaluate(i=>{notionSaves.delete(i);entryAsked.delete(i);refreshNotionBlock()},id);
const T={timeout:90000};


const led=(w,id='A')=>{const f=path.join(w.dir,'notion-pages.json');return fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8'))[id]||null:null};
const raw=page=>page.evaluate(k=>localStorage.getItem(k),KEY);
const MARK='F2-늦게 들어온 생각: 따옴표 하나로 조건이 바뀌어요';
/** The note of an exploration as its key is made (no time line), and its key – computed with the page's own, un-held hash. */
const keySrc=(page,id='A')=>page.evaluate(i=>window.CuriConcept.exportNotion(data.lessons.find(x=>x.id===i),{now:0}),id);
const keyOf=(page,id='A')=>page.evaluate(i=>(window.__sha||sha256)(window.CuriConcept.exportNotion(data.lessons.find(x=>x.id===i),{now:0})),id);
/** Hold the next call (once armed) of the note hashing, or of the lock manager's query, until __release(). Both are on the
    save's way before and after the fix; nothing else calls them while the test arms them. */
const holdHash=page=>page.evaluate(()=>{const f=sha256;window.__sha=f;window.sha256=async s=>{if(window.__arm){window.__arm=false;await new Promise(r=>window.__release=r)}return f(s)}});
const holdQuery=page=>page.evaluate(()=>{const q=navigator.locks.query.bind(navigator.locks);navigator.locks.query=async()=>{if(window.__arm){window.__arm=false;await new Promise(r=>window.__release=r)}return q()}});
/** Press "Notion에 저장" with the hold armed; resolves once the save is held. */
async function pressHeld(page){await until(()=>saveBtn(page).then(b=>b&&!b.disabled),'first-save button');await openDlg(page);
 await page.evaluate(()=>{window.__release=null;window.__arm=true});await page.click('#noteConfirm');await until(()=>page.evaluate(()=>!!window.__release),'save held')}
/** The page text and the key that were stored for it describe ONE note: either the note before the change (old text, old
    key) or after it (new text, new key) – never one's key with the other's text. Returns which. */
async function oneMoment(w,page,before,after,beforeKey,afterKey){
 const r=led(w),made=[...w.pages.values()].at(-1).md,lines=s=>new Set(s.split('\n').filter(x=>x.trim().length>3));
 const pre=lines(before),added=[...lines(after)].filter(x=>!pre.has(x));assert.ok(added.length>0,'the note really changed');
 const has=added.filter(x=>made.includes(x)).length;assert.ok(has===0||has===added.length,'the page text is one moment of the note: '+has+'/'+added.length);
 assert.equal(r.contentKey,has?afterKey:beforeKey,'the stored content key is the key of the text that was sent');
 await lineIs(page,has?SAME:STALE);return has?'after':'before'}
const writePrediction=(page,text=MARK)=>page.evaluate(m=>{const l=data.lessons.find(x=>x.id==='A');l.prediction=m;l.updatedAt=Date.now();return persist()&&window.CuriConcept.exportNotion(l).includes(m)},text);

for(const [what,hold] of [['the key is being computed',holdHash],['write access is being checked',holdQuery]])
test(`F2 the note changes while ${what}: text and key of one moment; then "older"; same after reload`,T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});
 const {page,ctx}=await w.open([rec('A')]);await hold(page);const before=await keySrc(page),beforeKey=await keyOf(page);
 await pressHeld(page);assert.equal(await writePrediction(page),true,'the change is in the note');
 const after=await keySrc(page),afterKey=await keyOf(page);assert.notEqual(afterKey,beforeKey);
 await page.evaluate(()=>window.__release());await until(()=>w.posts()===1&&led(w)?.pageId,'page made');await answered(w);
 const m=await oneMoment(w,page,before,after,beforeKey,afterKey);assert.equal(m,'before','the note as it was at the press');
 assert.equal(w.saves.length,1);assert.deepEqual(w.notionWrites(),[]);
 const kept=await raw(page);await page.reload();await page.waitForSelector('text=오늘의 발견을 돌아봐요');await closeAtlas(page);await lineIs(page,STALE);
 assert.equal(await raw(page),kept,'the learning record is kept as it was');assert.equal(await page.evaluate(()=>data.lessons[0].prediction),MARK);await ctx.close()}finally{await w.close()}});

test('F2 AI feedback arrives while the save is being prepared: text and key of one moment, then "older"',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});const g=gate();
 const {page,ctx}=await w.open([rec('A',{stage:4,maxStage:4,complete:false})],{ready:'#draft',ai:async r=>{await g.p;return r.fulfill({json:{ok:true,provider:'chatgpt',model:'m',data:FB}}).catch(()=>{})}});
 await page.fill('#draft','입력값을 그대로 SQL 문장에 붙이면 명령으로 해석될 수 있어요.');await page.click('text=설명 저장하고 피드백 받기');await sleep(300);await page.click('text=학습 마무리하기 →');await closeAtlas(page);
 await holdHash(page);await until(()=>saveBtn(page).then(b=>b&&!b.disabled),'first-save button');const before=await keySrc(page),beforeKey=await keyOf(page);
 await pressHeld(page);g.open();await until(()=>page.evaluate(()=>!!data.lessons[0].drafts[0].feedback),'feedback stored');await sleep(200);
 const after=await keySrc(page),afterKey=await keyOf(page);assert.notEqual(afterKey,beforeKey,'the feedback is in the note');
 await page.evaluate(()=>window.__release());await until(()=>w.posts()===1&&led(w)?.pageId,'page made');await answered(w);
 assert.equal(await oneMoment(w,page,before,after,beforeKey,afterKey),'before');
 await page.reload();await page.waitForSelector('text=오늘의 발견을 돌아봐요');await closeAtlas(page);await lineIs(page,STALE);assert.equal(w.posts(),1);await ctx.close()}finally{await w.close()}});

test('F2 the learner switches to another exploration while the save is prepared: A\'s note with A\'s key; B gets nothing',T,async()=>{const w=await world();try{await w.seed([rec('A'),rec('B')],{page:false});
 const {page,ctx}=await w.open([rec('A'),rec('B',{prediction:'B만의 생각'})]);await holdHash(page);const aKey=await keyOf(page,'A'),bKey=await keyOf(page,'B');
 await pressHeld(page);await page.evaluate(()=>{data.active='B';persist();render()});await closeAtlas(page);
 await page.evaluate(()=>window.__release());await until(()=>w.posts()===1&&led(w)?.pageId,'page made');await answered(w);
 assert.equal(led(w,'A').contentKey,aKey,'A\'s key');assert.equal(led(w,'B'),null,'nothing for B');assert.ok(!w.pages.get(led(w).pageId).md.includes('B만의 생각'),'A\'s text');assert.notEqual(aKey,bKey);
 await until(()=>saveBtn(page).then(b=>b&&!b.disabled&&b.text==='Notion에 개념 노트 저장'),'B still offers its own first save');
 await page.evaluate(()=>{data.active='A';persist();render()});await closeAtlas(page);await lineIs(page,SAME);await ctx.close()}finally{await w.close()}});

// ---------- F3: ownership that cannot be confirmed is never assumed ----------
const BLOCKED=page=>page.evaluate(()=>document.getElementById('notionBlocked')?.textContent||'');
const NO_LOCKS=`Object.defineProperty(Navigator.prototype,'locks',{get(){return undefined},configurable:true});`;
const NO_QUERY=`delete LockManager.prototype.query;`;
test('F3 no LockManager at all: read-only from the start, no save, the record kept',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});
 const {page,ctx}=await w.open([rec('A')],{init:NO_LOCKS,ready:'#readerCard'});const kept=await raw(page);
 assert.equal(await page.getAttribute('#readerCard','data-reason'),'no-locks');assert.match(await page.textContent('#readerCard'),/저장할 수 없어요/);
 assert.equal(await page.evaluate(async()=>{await saveToNotion(data.lessons[0],'update');return writerCheck()}),'lost');await sleep(300);
 assert.equal(w.saves.length,0);assert.equal(w.posts(),0);assert.equal(await raw(page),kept);await ctx.close()}finally{await w.close()}});

test('F3 LockManager without query() from the start: the app opens without write access (no handover check), no save',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});
 const {page,ctx}=await w.open([rec('A')],{init:NO_QUERY,ready:'#conflictCard'});const kept=await raw(page);
 assert.equal(await page.evaluate(()=>canWrite()),false);assert.equal(await page.evaluate(async()=>{await saveToNotion(data.lessons[0],'update');return writerCheck()}),'lost');
 await sleep(300);assert.equal(w.saves.length,0);assert.equal(w.posts(),0);assert.equal(await raw(page),kept);await ctx.close()}finally{await w.close()}});

test('F3 query() gone while this tab writes: saving is off and says why; nothing is sent, also when called directly; the record kept',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});
 const {page,ctx}=await w.open([rec('A')]);const kept=await raw(page);await until(()=>saveBtn(page).then(b=>b&&!b.disabled),'first-save button');await openDlg(page);
 await page.evaluate(()=>{delete LockManager.prototype.query});await page.click('#noteConfirm');
 await until(()=>BLOCKED(page),'reason shown');assert.match(await BLOCKED(page),/이 브라우저에서는 이 탭이 학습 기록을 쓰는 탭인지 확인할 수 없어서 Notion에 저장하지 않았어요\. 학습 기록은 이 기기에 그대로 있어요/);
 assert.equal((await saveBtn(page))?.disabled,true,'no save offered');
 assert.equal(await page.evaluate(async()=>{await saveToNotion(data.lessons[0],'update');await saveToNotion(data.lessons[0],'new',{basis:ledgerBasis.get('A')});return writerCheck()}),'unsupported');
 await sleep(300);assert.equal(w.saves.length,0);assert.equal(w.posts(),0);assert.equal(await raw(page),kept);assert.equal(await page.evaluate(()=>canWrite()),true,'learning itself still writes');
 await page.evaluate(()=>render());await closeAtlas(page);assert.match(await BLOCKED(page),/확인할 수 없어서/,'still said after a redraw');assert.equal((await saveBtn(page))?.disabled,true);await ctx.close()}finally{await w.close()}});

/** A lock manager whose query() fails / says nobody holds anything / names locks without saying which tab holds them. */
const fakeQuery=(page,kind)=>page.evaluate(k=>{navigator.locks.query=k==='reject'?()=>Promise.reject(new Error('lock manager failed'))
 :k==='empty'?async()=>({held:[],pending:[]}):async()=>({held:[{name:'curiven-writer',mode:'exclusive'},{name:'curiven-tab:x',mode:'exclusive'}],pending:[]})},kind);
const WHY={reject:['error',/저장 권한을 확인하지 못해서 Notion에 저장하지 않았어요\. 학습 기록은 그대로예요\. 잠시 뒤 다시 시도해 주세요/],
 empty:['lost',/이 탭이 학습 기록을 쓰는 탭이 아니어서 Notion에 저장하지 않았어요/],noIds:['unsupported',/확인할 수 없어서 Notion에 저장하지 않았어요/]};
for(const kind of ['reject','empty','noIds'])
test(`F3 the lock manager's answer cannot confirm this tab (${kind}): nothing sent, reason shown; once it confirms again, the save goes`,T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});
 const {page,ctx}=await w.open([rec('A')]);const kept=await raw(page);await until(()=>saveBtn(page).then(b=>b&&!b.disabled),'first-save button');
 assert.equal(await page.evaluate(()=>writerCheck()),'ok','a normal writer is confirmed');
 await fakeQuery(page,kind);
 await openDlg(page);await page.click('#noteConfirm');await until(()=>BLOCKED(page),'reason shown');
 assert.equal(await page.evaluate(()=>writerCheck()),WHY[kind][0]);assert.match(await BLOCKED(page),WHY[kind][1]);
 await sleep(300);assert.equal(w.saves.length,0,'no save request');assert.equal(w.posts(),0);assert.equal(await raw(page),kept);
 await page.evaluate(()=>{delete navigator.locks.query});assert.equal(await page.evaluate(()=>writerCheck()),'ok');   // asked again: confirmed
 await openDlg(page);await page.click('#noteConfirm');await until(()=>w.posts()===1&&led(w)?.pageId,'page made');await lineIs(page,SAME);
 assert.equal(await BLOCKED(page),'','the reason is gone with the next save');assert.equal(w.saves.length,1);await ctx.close()}finally{await w.close()}});

test('F3 another tab takes over: the lock manager says "lost" here and "ok" there; only the writer saves',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});
 const t1=await w.open([rec('A')]);assert.equal(await t1.page.evaluate(()=>writerCheck()),'ok');
 const p2=await t1.ctx.newPage();track(w,p2);await p2.goto(t1.page.url());await p2.waitForSelector('#readerCard');await p2.click('text=이 탭에서 계속하기');await p2.waitForSelector('#notionSave');await closeAtlas(p2);
 await until(()=>t1.page.evaluate(()=>!canWrite()),'tab 1 lost write access');assert.equal(await t1.page.evaluate(()=>writerCheck()),'lost');assert.equal(await p2.evaluate(()=>writerCheck()),'ok');
 await t1.page.evaluate(()=>saveToNotion(data.lessons[0],'update'));await sleep(300);assert.equal(w.saves.length,0);
 await openDlg(p2);await p2.click('#noteConfirm');await until(()=>w.posts()===1,'writer saved');await answered(w);assert.equal(w.saves.length,1);await t1.ctx.close()}finally{await w.close()}});

// ---------- T1: a new page is checked against what Notion really made ----------
/** The note line that carries the save time (the only line that may differ between the sent text and a later render). */
const STAMP=/^_CURIVEN에서 .*에 저장한 노트예요\..*_$/m;
const stamp=md=>{assert.equal((md.match(new RegExp(STAMP.source,'gm'))||[]).length,1,'one save-time line');return md.replace(STAMP,'_STAMP_')};
/** A text with its save-time line replaced by the key source's (the key's fixed time) – what the content key is computed from. */
const keyed=(md,src)=>md.replace(STAMP,()=>src.match(STAMP)[0]);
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
/** What the note of an exploration is now, rendered by the note module itself (title rule written out here, not borrowed). */
const expectedNote=(page,id)=>page.evaluate(i=>{const l=data.lessons.find(x=>x.id===i),C=window.CuriConcept;
 return {title:C.noteFor(l).title||l.lesson?.title||l.topic,markdown:C.exportNotion(l),keySource:C.exportNotion(l,{now:0})}},id);
test('T1 a confirmed new page is really new: its own page, address and time; shown and recorded; the first page untouched',T,async()=>{const w=await world();try{await w.seed([rec('A')]);const seeded=Date.now();
 const first=led(w),firstMd=w.pages.get(first.pageId).md;assert.equal(w.pages.size,1);
 const {page,ctx}=await w.open([rec('A')]);await page.waitForSelector('#notionOpen');while(Date.now()-seeded<1100)await sleep(50);   // another second: a new save time can be told apart
 const pressed=await browserClock(page);   // W1-T1 save window: from just before the press …
 await page.click('#notionSaveBtn:not([disabled])');await page.waitForSelector('#noteDialog[open] #noteConfirm');await page.click('#noteConfirm');
 await until(()=>w.saves.length===1&&w.saves[0].status,'answered');const replied=await browserClock(page);await sleep(300);   // … to just after the answer
 assert.deepEqual(w.saves.map(s=>[s.mode,s.confirm,s.status]),[['new',true,200]]);
 const now=led(w),made=[...w.pages.keys()].filter(id=>id!==first.pageId);
 assert.equal(w.posts(),1,'one page creation reached Notion');assert.equal(made.length,1,'Notion has exactly one more page');
 assert.equal(now.pageId,made[0],'the ledger names the page Notion made');assert.notEqual(now.pageId,first.pageId);assert.notEqual(now.url,first.url);assert.notEqual(now.savedAt,first.savedAt);
 assert.deepEqual(now.previous.map(p=>p.pageId),[first.pageId],'the first page is kept in the history');
 assert.equal(w.pages.get(first.pageId).md,firstMd,'the first page is as it was');assert.deepEqual(w.notionWrites(),[],'nothing else written');
 // T1 content (Codex F123 review §7): the second page's own text is exactly this exploration's note, whole, under this title.
 const second=w.pages.get(now.pageId),want=await expectedNote(page,'A');
 assert.ok(second&&typeof second.md==='string','Notion has the second page\'s text');assert.equal(second.parent,DEST,'under the chosen page');
 assert.equal(second.title,want.title,'the second page\'s title is this exploration\'s note title');assert.equal(w.saves[0].title,want.title,'and was asked for');
 assert.equal(second.md,w.saves[0].markdown,'the second page holds exactly the requested text');
 checkStampLine(second.md,pressed,replied);   // W1-T1: the one line set aside below is itself right
 assert.equal(stamp(second.md),stamp(want.markdown),'the second page\'s text is this exploration\'s whole note (only the save-time line may differ)');
 assert.notEqual(second.md,firstMd,'not the first page\'s text');
 assert.equal(await page.evaluate(s=>(window.__sha||sha256)(s),keyed(second.md,want.keySource)),now.contentKey,'the key on record is the key of the text on the page');
 assert.equal(now.contentKey,w.saves[0].contentKey,'and the key that was sent');
 for(const h of ['## 핵심 개념','## 출처와 신뢰도','<toggle>','</toggle>'])assert.ok(second.md.includes(h),'the note\'s block '+h);
 assert.ok(second.md.includes(LESSON.concepts[0].name),'the lesson\'s first concept is on the page');
 await page.waitForFunction(u=>document.getElementById('notionOpen')?.getAttribute('href')===u,now.url,{timeout:10000}).catch(()=>{});
 assert.equal(await page.getAttribute('#notionOpen','href'),now.url,'“Notion에서 보기” opens the new page');
 assert.equal(await page.evaluate(()=>notionSaves.get('A').url),now.url);assert.equal(await page.evaluate(()=>notionSaves.get('A').savedAt),now.savedAt);await ctx.close()}finally{await w.close()}});
