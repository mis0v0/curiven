// Notion step 1, W1-N3. REAL server.py + REAL ledger (a temp folder) + a FAKE Notion API on 127.0.0.1 that keeps every
// page it is asked to create and can put pages in its trash. Nothing reaches Notion; AI answers are mocked in the browser.
//   N3 – the exploration's saved page is in Notion's trash (the ledger marks it archived). On completion auto-save sends
//        the default save; the server refuses it ('archived'). That save dropped the completion screen's ledger lookup,
//        so the browser must read the ledger again: only with the server's current record (and its basis) is
//        "새 페이지로 저장" offered – without a reload. A failed or pending lookup offers nothing; a new page is made only
//        after the learner confirms, with the basis they saw (the server refuses an older one: 'changed').
//   NODE_PATH=<dir>/node_modules CHROME_PATH=<chrome> node --test --test-timeout=180000 tests/notion_trash_recheck.e2e.test.js
// The harness (world/open/seed/track, lines below up to `raw`) is the one of tests/notion_snapshot_lock.e2e.test.js.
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

/** What the completion screen offers for exploration A. */
/** A save request whose answer (status AND code) was read: track() sets the code only after reading the body. */
const fin=s=>!!s&&'code' in s;
const ui=page=>page.evaluate(()=>{const n=document.getElementById('notionSaveNew'),sv=notionSaves.get('A');
 return {state:sv?.state||null,line:document.getElementById('notionLine')?.textContent||'',saveNew:n?(n.disabled?'disabled':'enabled'):'absent',
  open:document.getElementById('notionOpen')?.href||null,retry:!!document.getElementById('notionEntryRetry'),hasBasis:ledgerBasis.has('A'),basis:ledgerBasis.get('A')??null}});
/** The server's basis of A now, asked directly (not through the page, so no lookup is counted). */
const serverBasis=async(w,page)=>{const csrf=await page.evaluate(()=>CSRF);const r=await fetch(w.url+'api/notion/entry',{method:'POST',headers:{'Content-Type':'application/json','X-CURIVEN-CSRF':csrf,Origin:w.url.replace(/\/$/,'')},body:JSON.stringify({explorationId:'A'})});const j=await r.json();assert.equal(j.ok,true);return j.basis};
/** Another tab / process saves a new page for A (straight to the server: this page's state is not touched). */
const otherTabSaves=async(w,page)=>{const csrf=await page.evaluate(()=>CSRF);const r=await fetch(w.url+'api/notion/save',{method:'POST',headers:{'Content-Type':'application/json','X-CURIVEN-CSRF':csrf,Origin:w.url.replace(/\/$/,'')},body:JSON.stringify({explorationId:'A',title:'OTHER TAB',markdown:'OTHER TAB PAGE',mode:'new',confirm:true,contentKey:'other-tab'})});const j=await r.json();assert.equal(j.ok,true,'the other tab saved');return j};
const shownBefore=page=>page.evaluate(()=>window.__lines.map(x=>x.split('|').slice(1).join('|')));
const answered1=s=>s.filter(x=>x.title!=='OTHER TAB');
/** A saved page for A, put in Notion's trash and marked archived in the ledger (a read found it there); auto-save on.
    Then the learner completes A: auto-save sends the default save. entryRule decides each ledger lookup after that
    (1 = the completion screen's own, 2 = the one after the refusal, …). Resolves once the refusal arrived. */
/* Every Notion API request the page sends, in order, with its exploration and (once read) its answer: which lookups the page
   sent after a save is read here directly, not inferred from what the screen shows later. */
const CALLS=`(()=>{const f=window.fetch.bind(window);window.__calls=[];window.fetch=(u,o={})=>{const p=new URL(String(u&&u.url||u),location.href).pathname;if(!p.startsWith('/api/notion/'))return f(u,o);
 let eid=null;try{eid=JSON.parse(o.body||'{}').explorationId??null}catch{}const c={path:p,eid,status:null,basis:undefined,code:null,done:false};__calls.push(c);
 const r=f(u,o);r.then(x=>{c.status=x.status;return x.clone().json()}).then(j=>{c.basis=j.basis;c.code=j.code??null;c.done=true},()=>{c.done=true});return r}})();`;
/** The requests sent after the (first) save request. */
const callsAfterSave=page=>page.evaluate(()=>{const i=__calls.findIndex(c=>c.path==='/api/notion/save');return i<0?null:__calls.slice(i+1)});
const lookupsAfterSave=async page=>(await callsAfterSave(page)).filter(c=>c.path==='/api/notion/entry');
/** The save's answer was read and its handling finished (saveToNotion's own in-flight mark is cleared): holds with or without a defect. */
const saveHandled=page=>until(()=>page.evaluate(()=>!sending.has('A')&&__calls.some(c=>c.path==='/api/notion/save'&&c.done)),'the save answer was handled');
async function trashedThenComplete(w,rule){await w.seed([rec('A')]);const first=led(w);w.trash.add(first.pageId);
 const t=await w.open([rec('A',{stage:4,maxStage:4,complete:false})],{ready:'#draft',init:CALLS});
 await t.page.evaluate(async()=>{await post('/api/notion/check',{explorationId:'A'}).catch(()=>{});await post('/api/notion/auto',{autoSave:true});await notionRefresh()});
 assert.ok(led(w).archivedAt,'the ledger marks the page archived');w.reset();
 let navs=0;t.page.on('framenavigated',f=>{if(f===t.page.mainFrame())navs++});t.navs=()=>navs;
 w.entryRule=rule;await t.page.click('text=학습 마무리하기 →');await closeAtlas(t.page);
 await until(()=>fin(w.saves[0]),'auto-save answered');
 assert.deepEqual(w.saves.map(s=>[s.mode,s.confirm,s.status,s.code]),[['update',false,409,'archived']],'auto-save refused: archived');
 await saveHandled(t.page);assert.deepEqual((await lookupsAfterSave(t.page)).map(c=>c.eid),['A'],'archived: the ledger of this exploration is read again, once, after the refusal (lookups sent after the save)');
 return {...t,first}}
const NEW_OK=/휴지통에 있는 노트예요\. 원래 페이지는 그대로 두고 ‘새 페이지로 저장’으로 새 페이지를 만들 수 있어요\.$/;

test('N3-01..04 auto-save refused for a trashed page: the ledger is read again, "새 페이지로 저장" is offered without a reload, and makes one new page',T,async()=>{const w=await world();try{const g=gate();
 const {page,ctx,errors,first,navs}=await trashedThenComplete(w,i=>i===1?{hold:g.p}:{});const firstMd=w.pages.get(first.pageId).md;g.open();
 await until(()=>ui(page).then(u=>u.hasBasis),'N3-02 the ledger read again (basis known)');
 assert.equal(w.entries.length,2,'N3-02 one more lookup after the refusal');assert.equal(w.entries[1].state,'answered');
 const u=await ui(page);assert.equal(u.basis,await serverBasis(w,page),'N3-02 the basis is the server\'s current one');
 assert.equal(u.state,'archived');assert.equal(u.open,null,'N3-01 no link to the trashed page');
 assert.ok(!(await shownBefore(page)).some(x=>/Notion에 저장됨|저장한 페이지가 있어요/.test(x)),'N3-01 never shown as the current saved page');
 assert.equal(u.saveNew,'enabled','N3-03 "새 페이지로 저장" offered');assert.match(u.line,NEW_OK,'N3-03 says the page is in the trash and a new page can be made');
 assert.equal(navs(),0,'no reload');assert.equal(w.posts(),0,'nothing made yet');
 await page.click('#notionSaveNew');await until(()=>w.posts()===1&&fin(w.saves[1]),'N3-04 new page');await lineIs(page,SAME);
 assert.deepEqual(w.saves.map(s=>[s.mode,s.confirm,s.expect,s.status]),[['update',false,false,409],['new',true,true,200]],'N3-04 the new-page way, confirmed, with the basis');
 const now=led(w);assert.notEqual(now.pageId,first.pageId,'a new page');assert.ok((now.previous||[]).some(p=>p.pageId===first.pageId),'the trashed page kept as an earlier page');assert.ok(now.archivedAt==null);
 const made=w.pages.get(now.pageId),want=await page.evaluate(()=>{const l=data.lessons.find(x=>x.id==='A');return {title:window.CuriConcept.noteFor(l).title||l.lesson?.title||l.topic,key:window.CuriConcept.exportNotion(l,{now:0})}});
 assert.equal(made.title,want.title,'saved with the note\'s title');assert.equal(now.contentKey,await page.evaluate(s=>sha256(s),want.key),'saved with the note\'s content');
 assert.equal(w.pages.get(first.pageId).md,firstMd,'the trashed page untouched');assert.ok(w.trash.has(first.pageId),'not restored');assert.deepEqual(w.notionWrites(),[],'nothing else written to Notion');
 assert.equal(navs(),0,'still no reload');assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

test('N3-05 the lookup after the refusal fails: nothing offered (no guess), the reason and a retry shown; the retry offers the new page',T,async()=>{const w=await world();try{const g=gate();
 const {page,ctx,errors}=await trashedThenComplete(w,i=>i===1?{hold:g.p}:i===2?{fail:true}:{});g.open();
 await until(()=>w.entries.length===2&&w.entries[1].state==='failed','the lookup after the refusal failed');await sleep(300);
 const u=await ui(page);assert.match(u.line,/^CURIVEN의 Notion 저장 기록을 확인하지 못했어요\./);assert.equal(u.hasBasis,false);assert.notEqual(u.saveNew,'enabled','no new page offered');assert.equal(u.retry,true);
 await page.evaluate(()=>saveToNotion(data.lessons[0],'new',{basis:ledgerBasis.get('A')}));await sleep(300);assert.equal(w.saves.length,1,'nothing sent');assert.equal(w.posts(),0);
 await page.evaluate(()=>document.getElementById('notionEntryRetry')?.click());   // that call redraws, and a redraw retries a failed lookup by itself (existing design)
 await until(()=>w.entries.length===3,'looked again');await until(()=>ui(page).then(u=>u.saveNew==='enabled'),'offered after a successful look');
 assert.equal((await ui(page)).basis,await serverBasis(w,page));assert.equal(w.posts(),0);assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

test('N3-06 while the lookup after the refusal is pending: nothing offered, presses and redraws ask nothing more',T,async()=>{const w=await world();try{const g=gate(),g2=gate();
 const {page,ctx,errors}=await trashedThenComplete(w,i=>i===1?{hold:g.p}:i===2?{hold:g2.p}:{});g.open();
 await until(()=>w.entries.length===2,'the lookup after the refusal asked');await sleep(300);
 let u=await ui(page);assert.equal(u.saveNew,'disabled','not offered while unknown');assert.match(u.line,/휴지통에 있는 노트예요\. CURIVEN의 저장 기록을 다시 확인하고 있어요…$/);
 await page.evaluate(()=>{for(let i=0;i<3;i++){document.getElementById('notionSaveNew')?.click();refreshNotionBlock()}});await sleep(300);
 assert.equal(w.entries.length,2,'no second lookup');assert.equal(w.saves.length,1,'nothing sent');
 g2.open();await until(()=>ui(page).then(u=>u.saveNew==='enabled'),'offered once known');u=await ui(page);assert.match(u.line,NEW_OK);
 assert.equal(w.entries.length,2);assert.equal(w.posts(),0);assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

test('N3-07 several presses of "새 페이지로 저장": one request, one page',T,async()=>{const w=await world();try{const g=gate();
 const {page,ctx,errors}=await trashedThenComplete(w,i=>i===1?{hold:g.p}:{});g.open();await until(()=>ui(page).then(u=>u.saveNew==='enabled'),'offered');
 await page.evaluate(()=>{const b=document.getElementById('notionSaveNew');b.click();b.click();b.click()});
 await until(()=>w.posts()===1&&fin(w.saves[1]),'page made');await sleep(800);
 assert.equal(w.posts(),1,'one page');assert.deepEqual(w.saves.map(s=>s.mode),['update','new'],'one new-page request');assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

for(const late of [false,true])
test(`N3-08 another tab saves while the lookup after the refusal is pending (the lookup read the ledger ${late?'after':'before'} that): no page from an old state`,T,async()=>{const w=await world();try{const g=gate(),g2=gate();
 const {page,ctx,errors,first}=await trashedThenComplete(w,i=>i===1?{hold:g.p}:i===2?{hold:g2.p,readLate:late}:{});g.open();
 await until(()=>w.entries.length===2,'the lookup after the refusal asked');await sleep(200);
 const other=await otherTabSaves(w,page);const otherId=led(w).pageId;assert.notEqual(otherId,first.pageId);g2.open();
 if(!late){await until(()=>ui(page).then(u=>u.saveNew==='enabled'),'offered for the state that lookup read');
  await page.click('#notionSaveNew');await until(()=>answered1(w.saves).length===2&&fin(answered1(w.saves)[1]),'answered');
  assert.deepEqual(answered1(w.saves).map(s=>[s.mode,s.expect,s.status,s.code]),[['update',false,409,'archived'],['new',true,409,'changed']],'the old state is refused');}
 await until(()=>ui(page).then(u=>u.state==='saved'&&u.open),'the current state (the other tab\'s page) shown');
 const u=await ui(page);assert.equal(u.basis,await serverBasis(w,page));assert.equal(u.open,other.url);
 assert.equal(w.posts(),1,'only the other tab\'s page');assert.equal(led(w).pageId,otherId);assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

test('N3-09 the ledger changes after the new page was offered, just before the press: refused (changed), nothing made, the current state read',T,async()=>{const w=await world();try{const g=gate();
 const {page,ctx,errors}=await trashedThenComplete(w,i=>i===1?{hold:g.p}:{});g.open();await until(()=>ui(page).then(u=>u.saveNew==='enabled'),'offered');
 const shown=(await ui(page)).basis;const other=await otherTabSaves(w,page);assert.notEqual(await serverBasis(w,page),shown);
 await page.click('#notionSaveNew');await until(()=>fin(answered1(w.saves)[1]),'answered');
 assert.deepEqual(answered1(w.saves).map(s=>[s.mode,s.expect,s.status,s.code]),[['update',false,409,'archived'],['new',true,409,'changed']]);
 await until(()=>ui(page).then(u=>u.state==='saved'&&u.open===other.url),'the current state read');assert.equal((await ui(page)).basis,await serverBasis(w,page));
 assert.equal(w.posts(),1,'only the other tab\'s page');assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

test('N3-10 the completion screen\'s own lookup answers late (an older state): the newer state read after the refusal stays',T,async()=>{const w=await world();try{const g=gate(),g2=gate();
 const {page,ctx,errors}=await trashedThenComplete(w,i=>i===1?{hold:g.p}:i===2?{hold:g2.p,readLate:true}:{});
 await until(()=>w.entries.length===2,'the lookup after the refusal asked');
 const other=await otherTabSaves(w,page);g2.open();await until(()=>ui(page).then(u=>u.state==='saved'&&u.open===other.url),'the newer state');
 const now=await ui(page);g.open();await until(()=>w.entries[0].state==='answered','the late answer arrived');await sleep(500);
 assert.deepEqual(await ui(page),now,'the late answer changed nothing');assert.equal(now.basis,await serverBasis(w,page));
 assert.equal(w.posts(),1);assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

test('N3-11 a first auto-save (no page yet) works as before: one page, shown as saved',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});
 const {page,ctx,errors}=await w.open([rec('A',{stage:4,maxStage:4,complete:false})],{ready:'#draft'});await page.evaluate(async()=>{await post('/api/notion/auto',{autoSave:true});await notionRefresh()});w.reset();
 await page.click('text=학습 마무리하기 →');await closeAtlas(page);await until(()=>w.posts()===1&&fin(w.saves[0]),'first page');await lineIs(page,SAME);
 assert.deepEqual(w.saves.map(s=>[s.mode,s.confirm,s.expect,s.status]),[['update',false,false,200]]);
 await until(()=>ui(page).then(u=>u.basis),'basis');assert.equal((await ui(page)).basis,await serverBasis(w,page));assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

test('N3-12 auto-save refused for a page NOT in the trash (update_disabled): handled as before – read again, shown as saved, nothing made',T,async()=>{const w=await world();try{await w.seed([rec('A')]);const first=led(w);
 const {page,ctx,errors}=await w.open([rec('A',{stage:4,maxStage:4,complete:false})],{ready:'#draft'});await page.evaluate(async()=>{await post('/api/notion/auto',{autoSave:true});await notionRefresh()});w.reset();
 await page.click('text=학습 마무리하기 →');await closeAtlas(page);await until(()=>fin(w.saves[0]),'answered');
 assert.deepEqual(w.saves.map(s=>[s.mode,s.status,s.code]),[['update',409,'update_disabled']]);
 await until(()=>ui(page).then(u=>u.state==='saved'&&u.open),'shown as saved');const u=await ui(page);assert.equal(u.basis,await serverBasis(w,page));
 assert.ok(!(await shownBefore(page)).some(x=>/휴지통/.test(x)),'independent: update_disabled never claims the page is trashed');
 assert.equal(w.posts(),0);assert.equal(led(w).pageId,first.pageId);assert.ok(!led(w).archivedAt);assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

test('N3-13 a basis known before the refusal is not reused: the page went to the trash after it was read; the new page uses the current basis',T,async()=>{const w=await world();try{await w.seed([rec('A')]);const first=led(w);
 const {page,ctx,errors}=await w.open([rec('A')]);await until(()=>ui(page).then(u=>u.state==='saved'&&u.hasBasis),'saved state read');const before=(await ui(page)).basis;
 w.trash.add(first.pageId);const csrf=await page.evaluate(()=>CSRF);   // another tab's check finds it in the trash and marks the ledger
 await fetch(w.url+'api/notion/check',{method:'POST',headers:{'Content-Type':'application/json','X-CURIVEN-CSRF':csrf,Origin:w.url.replace(/\/$/,'')},body:JSON.stringify({explorationId:'A'})});
 const now=await serverBasis(w,page);assert.notEqual(now,before,'the ledger changed');assert.ok(led(w).archivedAt);w.reset();
 await page.evaluate(()=>saveToNotion(data.lessons[0],'update'));   // what auto-save sends
 await until(()=>fin(w.saves[0]),'refused');assert.equal(w.saves[0].code,'archived');
 await until(()=>ui(page).then(u=>u.saveNew==='enabled'),'offered');assert.equal((await ui(page)).basis,now,'offered for the current ledger state, not the one read before');
 await page.click('#notionSaveNew');await until(()=>fin(w.saves[1]),'answered');assert.deepEqual(w.saves.map(s=>[s.mode,s.status]),[['update',409],['new',200]]);
 assert.equal(w.posts(),1);assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

/* update_disabled (a page exists and is NOT in the trash): every state the completion screen goes through while the refusal
   is handled is recorded – line, offered actions, link, basis – not only the end state. A frame is one DOM change batch
   (finer than what the browser can paint). */
const FRAMES=`addEventListener('DOMContentLoaded',()=>{window.__frames=[];let last='';new MutationObserver(()=>{const b=document.getElementById('notionSave');if(!b||b.dataset.lesson!=='A'||typeof notionSaves==='undefined')return;
 const g=id=>document.getElementById(id),btn=x=>x?(x.disabled?'disabled':'enabled'):'absent';
 const f={line:g('notionLine')?.textContent||'',state:notionSaves.get('A')?.state||null,saveNew:btn(g('notionSaveNew')),saveBtn:btn(g('notionSaveBtn')),retry:btn(g('notionEntryRetry')),reconnect:btn(g('notionReconnect')),open:g('notionOpen')?.href||null,hasBasis:ledgerBasis.has('A'),dialog:!!g('noteDialog')?.open};
 const v=JSON.stringify(f);if(v!==last){last=v;__frames.push(f)}}).observe(document.documentElement,{subtree:true,childList:true,characterData:true,attributes:true})});`;
const frames=page=>page.evaluate(()=>window.__frames||[]);
const SAVED_END=/^(Notion에 저장됨 · |Notion 페이지는 그 전 상태예요\. )/;   // the saved line once compared (the seeded page holds other content)
const EXISTS='Notion에 이미 저장한 페이지가 있어요. CURIVEN의 저장 기록을 다시 확인하고 있어요.';
/** No frame of fs (from the save on) says trash, shows the trash state, offers a new page, or offers any save without a known ledger state;
    while it says the record is being read again, nothing can be pressed but the (disabled) check. */
function noFalseFrame(fs,what){assert.ok(fs.length>0,what+': frames recorded');fs.forEach((f,i)=>{const at=`${what}: frame ${i} ${JSON.stringify(f)}`;
 assert.ok(!/휴지통/.test(f.line),'trash guidance shown – '+at);assert.notEqual(f.state,'archived','trash state – '+at);
 assert.notEqual(f.saveNew,'enabled','new page offered – '+at);assert.equal(f.reconnect,'absent','reconnect offered – '+at);
 if(f.saveBtn==='enabled')assert.ok(f.hasBasis,'save offered without a known ledger state – '+at);
 if(f.line===EXISTS){assert.equal(f.retry,'disabled','check button while checking – '+at);assert.notEqual(f.saveBtn,'enabled',at);assert.equal(f.open,null,at)}})}
/** Redraws while the record is read again (each path that draws the block), a press on the disabled check and a new-page call
    without a confirmed state: none may send anything. */
const redrawAll=page=>page.evaluate(async()=>{const l=data.lessons[0];refreshNotionBlock();drawEntryBox(l);notionNoteChanged();refreshNotionBlock();
 document.getElementById('notionEntryRetry')?.click();await saveToNotion(l,'new',{basis:ledgerBasis.get('A')});await new Promise(r=>setTimeout(r,300))});
/** The handling state, then the end state, for an update_disabled refusal answered to save #1; g holds every lookup. from: the
    first frame to check (this save on). The frames are checked as soon as the refusal is handled (before any wait on a
    particular text), again after redraws, and once more at the end. */
async function handledThenSaved(w,page,g,first,from,what){const since=async()=>(await frames(page)).slice(from);
 await saveHandled(page);await sleep(300);
 const h=await ui(page),hf=(await since()).at(-1);   // stuck "saving": each of state, line and buttons on its own
 assert.notEqual(h.state,'saving',what+': stuck – the saving state is kept after the update_disabled refusal was handled');
 assert.notEqual(h.line,'Notion에 저장하는 중…',what+': stuck – “저장하는 중” still shown after the refusal was handled');
 assert.equal(hf.retry,'disabled',what+': after the refusal the (disabled) check is shown, not the saving row');
 const looks=await lookupsAfterSave(page);   // the relook itself: sent, for this exploration, once, and not answered yet (held)
 assert.deepEqual(looks.map(c=>c.eid),['A'],what+': update_disabled – the ledger of this exploration is read again, once, after the refusal (lookups sent after the save)');
 assert.equal(looks[0].done,false,what+': the relook is still pending');
 let fs=await since();const s=fs.findIndex(f=>f.state==='saving');assert.ok(s>=0,what+': the saving state was shown');noFalseFrame(fs.slice(s),what+' (refusal handled)');
 const asked=w.entries.length;await redrawAll(page);noFalseFrame((await since()).slice(s),what+' (redrawn)');const mid=await ui(page);
 assert.deepEqual([mid.state,mid.line,mid.saveNew,mid.open,mid.retry,mid.hasBasis],[null,EXISTS,'absent',null,true,false],'while the record is read again');
 assert.equal(w.entries.length,asked,'redraws send no lookup');assert.equal(w.saves.length,1,'nothing else was sent');
 g.open();await until(()=>ui(page).then(u=>u.state==='saved'&&u.open&&u.hasBasis&&SAVED_END.test(u.line)),'read again: shown as saved');
 fs=(await since()).slice(s);noFalseFrame(fs,what+' (to the end)');const e=fs.findIndex(f=>f.line===EXISTS);
 assert.ok(e>0&&fs.slice(e).every(f=>f.state!=='saving'),'saving → read again, in that order; the saving state is not kept');
 const u=await ui(page),lk=(await lookupsAfterSave(page))[0];assert.ok(lk.done&&lk.status===200&&typeof lk.basis==='string',what+': the relook was answered');
 assert.equal(u.basis,lk.basis,what+': the state shown is the one the relook answered (its basis)');
 assert.equal(u.open,'https://www.notion.so/'+first.pageId.replace(/-/g,''),'the link is the saved page');assert.equal(u.basis,await serverBasis(w,page));
 const end=fs.at(-1);assert.deepEqual([end.saveBtn,end.saveNew,end.retry,end.reconnect],['enabled','absent','absent','absent'],'what is offered matches “saved”');
 assert.equal(await page.evaluate(()=>document.getElementById('notionSaveBtn').textContent),'새 페이지로 저장');
 assert.equal(w.saves.length,1);assert.equal(w.posts(),0);assert.deepEqual(w.notionWrites(),[]);assert.equal(led(w).pageId,first.pageId);assert.ok(!led(w).archivedAt);return fs}

test('N3-14 update_disabled on completion: while the refusal is handled and the record read again (redrawn meanwhile) no frame says trash or offers a save; the end state matches what can be done',T,async()=>{const w=await world();try{await w.seed([rec('A')]);const first=led(w);
 const {page,ctx,errors}=await w.open([rec('A',{stage:4,maxStage:4,complete:false})],{ready:'#draft',init:FRAMES+CALLS});await page.evaluate(async()=>{await post('/api/notion/auto',{autoSave:true});await notionRefresh()});w.reset();
 const g=gate();w.entryRule=()=>({hold:g.p});   // every lookup from here waits until released
 await page.click('text=학습 마무리하기 →');await closeAtlas(page);await until(()=>fin(w.saves[0]),'answered');
 assert.deepEqual(w.saves.map(s=>[s.mode,s.confirm,s.expect,s.status,s.code]),[['update',false,false,409,'update_disabled']]);
 await handledThenSaved(w,page,g,first,0,'N3-14');
 noFalseFrame(await frames(page),'N3-14 (whole page)');   // this page was never in the trash: no frame from the start may say so
 assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

test('N3-15 update_disabled after this tab showed the page in the trash (it was restored elsewhere): the old trash state is not kept or shown again while the refusal is handled',T,async()=>{const w=await world();try{await w.seed([rec('A')]);const first=led(w);w.trash.add(first.pageId);
 const {page,ctx,errors}=await w.open([rec('A')],{init:FRAMES+CALLS});
 await page.evaluate(async()=>{await post('/api/notion/check',{explorationId:'A'}).catch(()=>{})});assert.ok(led(w).archivedAt);await relook(page,'A');
 await until(()=>ui(page).then(u=>u.state==='archived'&&u.saveNew==='enabled'&&NEW_OK.test(u.line)),'this tab shows the trash');
 w.trash.delete(first.pageId);const csrf=await page.evaluate(()=>CSRF);   // restored in Notion and linked again by another tab
 const r=await fetch(w.url+'api/notion/reconnect',{method:'POST',headers:{'Content-Type':'application/json','X-CURIVEN-CSRF':csrf,Origin:w.url.replace(/\/$/,'')},body:JSON.stringify({explorationId:'A'})});
 assert.equal((await r.json()).ok,true,'reconnected elsewhere');assert.ok(!led(w).archivedAt);assert.equal((await ui(page)).state,'archived','this tab still shows the old state');
 const n0=(await frames(page)).length;w.reset();const g=gate();w.entryRule=()=>({hold:g.p});
 await page.evaluate(()=>saveToNotion(data.lessons[0],'update'));   // what auto-save sends
 await until(()=>fin(w.saves[0]),'answered');assert.deepEqual(w.saves.map(s=>[s.mode,s.confirm,s.expect,s.status,s.code]),[['update',false,false,409,'update_disabled']]);
 await handledThenSaved(w,page,g,first,n0,'N3-15');assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});
