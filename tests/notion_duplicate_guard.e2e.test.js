// Notion step 1, final fixes. REAL server.py + REAL ledger (a temp folder) + a FAKE Notion API on 127.0.0.1 that counts
// every page it is asked to create. Nothing reaches Notion. Only /api/status and /api/ai are mocked in the browser, and
// /api/notion/entry can be held back or failed per request (the request itself still goes to the real server).
//   X1 – a page is never created for a ledger state the learner did not see: no save while the saved state is unknown;
//        an open dialog never turns into another kind of save; the server refuses a confirmation for an older state.
//   R1 – AI feedback that arrives on the completion screen updates the saved-state line.
//   R2 – a tab that lost write access sends no save, even from a dialog opened before.
//   NODE_PATH=<dir>/node_modules CHROME_PATH=<chrome> node --test --test-timeout=180000 tests/notion_duplicate_guard.e2e.test.js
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
  if(q.method==='POST'&&p.join('/')==='v1/pages'){if(w.postDelay)await sleep(w.postDelay);const id='00000000-0000-4000-8000-'+String(++n).padStart(12,'0');pages.set(id,{md:JSON.parse(b).markdown});r=obj(id)}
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
 w.open=async(lessons,{url=w.url,ctx:reuse,ai,ready='text=오늘의 발견을 돌아봐요',viewport={width:1280,height:900},active}={})=>{
  const ctx=reuse||await browser.newContext({viewport,timezoneId:'Asia/Seoul'});
  if(!reuse){await ctx.addInitScript(`if(!localStorage.getItem('${KEY}')){localStorage.setItem('curiven-profile-v1',${JSON.stringify(JSON.stringify(PROFILE))});localStorage.setItem('${KEY}',${JSON.stringify(JSON.stringify({lessons,active:active||lessons[0].id}))})}`+OBS);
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
 if(q.url().endsWith('/api/notion/save')){const b=JSON.parse(q.postData()),s={mode:b.mode,confirm:!!b.confirm,expect:'expect' in b};w.saves.push(s);q.response().then(async x=>{s.status=x.status();s.code=(await x.json()).code||null}).catch(()=>{})}})}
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

/* ---------------- X1 ---------------- */
test('X1-a lookup pending: no save and no dialog until CURIVEN knows; then the real state, no page made',T,async()=>{const w=await world();try{await w.seed([rec('A')]);const g=gate();w.entryRule=()=>({hold:g.p});
 const {page,ctx,errors}=await w.open([rec('A')]);
 await lineIs(page,PENDING);assert.deepEqual(await saveBtn(page),{text:'Notion에 개념 노트 저장',disabled:true},'nothing to press while the saved state is unknown');
 await page.click('#notionSaveBtn',{force:true,timeout:2000}).catch(()=>{});assert.equal(await page.$('#noteDialog'),null,'a disabled button opens no dialog');
 g.open();await page.waitForSelector('#notionOpen');assert.equal(w.saves.length,0);assert.equal(w.posts(),0);assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

test('X1-b lookup fails: no save offered; retry reads the ledger; no page made',T,async()=>{const w=await world();try{await w.seed([rec('A')]);w.entryRule=i=>i===1?{fail:'http'}:{};
 const {page,ctx}=await w.open([rec('A')]);await lineIs(page,FAIL);assert.equal(await saveBtn(page),null,'no save on a failed lookup');
 await page.click('#notionEntryRetry');await page.waitForSelector('#notionOpen');assert.equal(w.saves.length,0);assert.equal(w.posts(),0);await ctx.close()}finally{await w.close()}});

test('X1-c a lookup that never answers ends as a failure with a retry (no endless wait)',{timeout:120000},async()=>{const w=await world();try{await w.seed([rec('A')]);const g=gate();w.entryRule=i=>i===1?{hold:g.p}:{};
 const {page,ctx}=await w.open([rec('A')]);await lineIs(page,PENDING);await lineIs(page,FAIL,15000);assert.equal(await saveBtn(page),null);
 await page.click('#notionEntryRetry');await page.waitForSelector('#notionOpen');g.open();await sleep(300);assert.ok(await page.$('#notionOpen'),'the late first answer changes nothing');assert.equal(w.posts(),0);await ctx.close()}finally{await w.close()}});

for(const vp of [{width:390,height:664},{width:1280,height:900}])
test(`X1-d an open first-save dialog whose state changes is disabled, not turned into a new page (${vp.width}×${vp.height}, same spot pressed)`,T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});
 const a=await w.open([rec('A')],{viewport:vp});await until(()=>saveBtn(a.page).then(b=>b&&!b.disabled),'button');await openDlg(a.page);const before=await dlg(a.page);assert.equal(before.confirm,'Notion에 저장');
 const b=await w.open([rec('A')]);await until(()=>saveBtn(b.page).then(x=>x&&!x.disabled),'b button');await openDlg(b.page);await b.page.click('#noteConfirm');await answered(w);assert.equal(w.posts(),1,'the other profile saved');
 await relook(a.page,'A');await a.page.waitForFunction(()=>document.getElementById('notionOpen'));await sleep(80);const after=await dlg(a.page);
 assert.equal(after.confirm,'Notion에 저장','the button keeps the action it was opened for');assert.equal(after.disabled,true);assert.match(after.stale,/바뀌었어요/);
 await a.page.mouse.click(before.rect[0]+before.rect[2]/2,before.rect[1]+before.rect[3]/2);await a.page.mouse.click(before.rect[0]+before.rect[2]/2,before.rect[1]+before.rect[3]-3);await answered(w);
 assert.equal(w.saves.length,1,'tab A sent nothing');assert.equal(w.posts(),1);assert.deepEqual(w.ledger(),{pageId:[...w.pages.keys()][0],previous:[],unconfirmed:false});await a.ctx.close();await b.ctx.close()}finally{await w.close()}});

test('X1-e no page at first; another profile saves while this one shows "no page": the press is refused by the server, no second page',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});
 const a=await w.open([rec('A')]);await until(()=>saveBtn(a.page).then(b=>b&&!b.disabled),'button');await openDlg(a.page);
 const b=await w.open([rec('A')]);await until(()=>saveBtn(b.page).then(x=>x&&!x.disabled),'b');await openDlg(b.page);await b.page.click('#noteConfirm');await answered(w);
 await a.page.click('#noteConfirm');await answered(w);
 assert.deepEqual(w.saves.map(s=>s.code),[null,'changed']);assert.equal(w.posts(),1,'one page');await lineIs(a.page,/./);await a.page.waitForSelector('#notionOpen');
 assert.equal(w.ledger().previous.length,0);await a.ctx.close();await b.ctx.close()}finally{await w.close()}});

test('X1-f a late lookup answer of the slow profile after the other saved: shows the saved page, offers no first save',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});const g=gate();w.entryRule=i=>i===1?{hold:g.p,readLate:true}:{};
 const a=await w.open([rec('A')]);await lineIs(a.page,PENDING);const b=await w.open([rec('A')]);await until(()=>saveBtn(b.page).then(x=>x&&!x.disabled),'b');await openDlg(b.page);await b.page.click('#noteConfirm');await answered(w);
 g.open();await a.page.waitForSelector('#notionOpen');assert.equal(w.posts(),1);assert.equal(w.saves.length,1);await a.ctx.close();await b.ctx.close()}finally{await w.close()}});

test('X1-g another PROCESS (second server on the same ledger) saves first: the press here is refused',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});const url2=await w.server();await w.seed([rec('A')],{page:false,url:url2});
 const a=await w.open([rec('A')]);await until(()=>saveBtn(a.page).then(b=>b&&!b.disabled),'button');await openDlg(a.page);
 const b=await w.open([rec('A')],{url:url2});await until(()=>saveBtn(b.page).then(x=>x&&!x.disabled),'b');await openDlg(b.page);await b.page.click('#noteConfirm');await answered(w);
 await a.page.click('#noteConfirm');await answered(w);assert.deepEqual(w.saves.map(s=>s.code),[null,'changed']);assert.equal(w.posts(),1);await a.page.waitForSelector('#notionOpen');await a.ctx.close();await b.ctx.close()}finally{await w.close()}});

test('X1-h page known, two profiles confirm a new page for the same state: one page, the other refused',T,async()=>{const w=await world();try{await w.seed([rec('A')]);w.postDelay=300;
 const t=[await w.open([rec('A')]),await w.open([rec('A')])];for(const x of t){await x.page.waitForSelector('#notionOpen');await openDlg(x.page)}
 await Promise.all(t.map(x=>x.page.click('#noteConfirm')));await sleep(1500);await answered(w);
 assert.equal(w.posts(),1,JSON.stringify(w.saves));assert.deepEqual(w.saves.map(s=>s.code).sort(),[null,(w.saves.find(s=>s.code)||{}).code].sort());assert.ok(['changed','busy'].includes(w.saves.find(s=>s.code)?.code));
 for(const x of t)await x.ctx.close()}finally{await w.close()}});

for(const how of ['dblclick','two-dom-clicks','enter-twice'])
test('X1-i repeated press of the new-page button ('+how+'): one page',T,async()=>{const w=await world();try{await w.seed([rec('A')]);w.postDelay=300;
 const {page,ctx}=await w.open([rec('A')]);await page.waitForSelector('#notionOpen');await openDlg(page);
 if(how==='dblclick')await page.dblclick('#noteConfirm');else if(how==='two-dom-clicks')await page.evaluate(()=>{const b=document.getElementById('noteConfirm');b.click();b.click()});else{await page.focus('#noteConfirm');await page.keyboard.press('Enter');await page.keyboard.press('Enter').catch(()=>{})}
 await sleep(1200);await answered(w);assert.equal(w.saves.length,1,JSON.stringify(w.saves));assert.equal(w.posts(),1);await ctx.close()}finally{await w.close()}});

test('X1-j "새 페이지로 저장" of a trashed page pressed twice: one page',T,async()=>{const w=await world();try{await w.seed([rec('A')]);w.postDelay=300;w.trash.add([...w.pages.keys()][0]);
 const {page,ctx}=await w.open([rec('A')]);await page.waitForSelector('#notionOpen');await openDlg(page);await page.click('#noteCheckRemote');await page.waitForSelector('#notionSaveNew');w.reset();
 await page.evaluate(()=>{const b=document.getElementById('notionSaveNew');b.click();b.click()});await sleep(1200);await answered(w);assert.equal(w.posts(),1,JSON.stringify(w.saves));await ctx.close()}finally{await w.close()}});

test('X1-k exploration switch: A\'s slow answer lands while B is shown; B saves its own first page, A gets none',T,async()=>{const w=await world();try{await w.seed([rec('A'),rec('B')]);const g=gate();w.entryRule=(i,e)=>e==='A'?{hold:g.p}:{};
 const {page,ctx}=await w.open([rec('A'),rec('B')]);await lineIs(page,PENDING);assert.equal((await saveBtn(page)).disabled,true);
 await page.evaluate(()=>{data.active='B';persist();render()});await closeAtlas(page);await until(()=>saveBtn(page).then(b=>b&&!b.disabled),'B button');await openDlg(page);
 g.open();await sleep(400);const d=await dlg(page);assert.equal(d.confirm,'Notion에 저장');assert.equal(d.disabled,false,'A\'s answer does not touch B\'s dialog');
 await page.click('#noteConfirm');await answered(w);assert.equal(w.posts(),1);assert.equal(w.ledger('A').previous.length,0,'A unchanged');assert.ok(w.ledger('B').pageId);await ctx.close()}finally{await w.close()}});

test('X1-l server guard: what a first save / a stale confirmation sends never creates over an existing page',T,async()=>{const w=await world();try{await w.seed([rec('A')]);const {page,ctx}=await w.open([rec('A')]);await page.waitForSelector('#notionOpen');
 const r=await page.evaluate(async()=>{const o={};const b=(await post('/api/notion/entry',{explorationId:'A'})).basis;
  for(const [k,x] of Object.entries({update:{mode:'update'},updateNone:{mode:'update',expect:'none'},newStale:{mode:'new',confirm:true,expect:'none'},newWrongType:{mode:'new',confirm:true,expect:7},overwrite:{mode:'overwrite',confirm:true,expect:b}}))
   o[k]=await post('/api/notion/save',{explorationId:'A',title:'t',markdown:'x',...x}).then(j=>'created:'+j.action).catch(e=>e.code);return o});
 assert.deepEqual(r,{update:'update_disabled',updateNone:'changed',newStale:'changed',newWrongType:'created:new',overwrite:'overwrite_disabled'});
 assert.equal(w.posts(),1,'only the explicit new page without a basis (old client behaviour) was made');assert.deepEqual(w.notionWrites(),[]);await ctx.close()}finally{await w.close()}});

/* ---------------- R1 ---------------- */
async function finishWithLateFeedback(w,g,{lessons=[rec('A',{stage:4,maxStage:4,complete:false})]}={}){
 const o=await w.open(lessons,{ready:'#draft',ai:async r=>{await g.p;return r.fulfill({json:{ok:true,provider:'chatgpt',model:'m',data:FB}}).catch(()=>{})}});const page=o.page;
 await page.fill('#draft','입력값을 그대로 SQL 문장에 붙이면 명령으로 해석될 수 있어요.');await page.click('text=설명 저장하고 피드백 받기');await sleep(300);await page.click('text=학습 마무리하기 →');await closeAtlas(page);
 await until(()=>saveBtn(page).then(b=>b&&!b.disabled),'first-save button');await openDlg(page);await page.click('#noteConfirm');await lineIs(page,SAME);return o}
test('R1-a feedback arriving on the completion screen: "no change" becomes "older"; no extra save; same after reload',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});const g=gate();
 const {page,ctx}=await finishWithLateFeedback(w,g);assert.equal(w.posts(),1);g.open();
 await until(()=>page.evaluate(()=>!!data.lessons[0].drafts[0].feedback),'feedback stored');await lineIs(page,STALE);
 assert.equal(await page.evaluate(async()=>(await noteKey(data.lessons[0]))===notionSaves.get('A').contentKey),false,'the note really changed');
 await page.reload();await page.waitForSelector('text=오늘의 발견을 돌아봐요');await closeAtlas(page);await lineIs(page,STALE);
 assert.equal(w.saves.length,1,'no save was added');assert.equal(w.posts(),1);assert.deepEqual(w.notionWrites(),[]);await ctx.close()}finally{await w.close()}});

test('R1-b late feedback of A while B is shown leaves B\'s line alone; back on A it says "older"',T,async()=>{const w=await world();try{await w.seed([rec('B')]);const g=gate();
 // B: saved with its real key and title (same); A: finished with feedback still on its way.
 const pre=await w.open([rec('B')]);await pre.page.evaluate(async()=>{const l=data.lessons[0];await post('/api/notion/save',{explorationId:'B',title:CuriConcept.noteFor(l).title||l.lesson?.title||l.topic,markdown:'B',mode:'new',confirm:true,contentKey:await noteKey(l)})});await pre.ctx.close();w.reset();
 const {page,ctx}=await finishWithLateFeedback(w,g,{lessons:[rec('A',{stage:4,maxStage:4,complete:false}),rec('B')]});
 await page.evaluate(()=>{data.active='B';persist();render()});await closeAtlas(page);await lineIs(page,SAME);const n=await page.evaluate(()=>__lines.length);
 g.open();await until(()=>page.evaluate(()=>!!data.lessons.find(x=>x.id==='A').drafts[0].feedback),'feedback stored');await sleep(800);
 assert.deepEqual(await page.evaluate(k=>__lines.slice(k),n),[],'B\'s status line did not change');assert.match(await line(page),SAME);
 await page.evaluate(()=>{data.active='A';persist();render()});await closeAtlas(page);await lineIs(page,STALE);assert.equal(w.posts(),1);await ctx.close()}finally{await w.close()}});

test('R1-c storing the record again with the same note changes nothing on screen',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:false});const {page,ctx}=await w.open([rec('A')]);
 await until(()=>saveBtn(page).then(b=>b&&!b.disabled),'button');await openDlg(page);await page.click('#noteConfirm');await lineIs(page,SAME);const n=await page.evaluate(()=>__lines.length);
 for(let i=0;i<5;i++){await page.evaluate(()=>persist());await sleep(60)}await sleep(500);assert.deepEqual(await page.evaluate(k=>__lines.slice(k),n),[]);
 // …but a real change of the note shows up without a redraw
 await page.evaluate(()=>{const l=data.lessons[0];l.drafts.push({text:'새 설명',at:Date.now(),feedback:null});persist()});await lineIs(page,STALE);assert.equal(w.posts(),1);await ctx.close()}finally{await w.close()}});

/* ---------------- R2 ---------------- */
async function secondTab(w,t1,{wait=true}={}){const p=await t1.ctx.newPage();p.on('dialog',d=>d.accept().catch(()=>{}));track(w,p);await p.goto(t1.page.url());await p.waitForSelector('#readerCard');await p.click('text=이 탭에서 계속하기');if(wait){await p.waitForSelector('#notionSave');await closeAtlas(p)}return p}
for(const known of [true,false])
test('R2-a dialog open, another tab takes over: the old dialog cannot save and sends nothing; the writer saves normally ('+(known?'new page':'first page')+')',T,async()=>{const w=await world();try{await w.seed([rec('A')],{page:known});
 const t1=await w.open([rec('A')]);if(known)await t1.page.waitForSelector('#notionOpen');else await until(()=>saveBtn(t1.page).then(b=>b&&!b.disabled),'button');await openDlg(t1.page);
 const p2=await secondTab(w,t1);await until(()=>t1.page.evaluate(()=>!canWrite()),'tab 1 lost write access');await sleep(200);
 const d=await dlg(t1.page);assert.equal(d.disabled,true);assert.match(d.stale,/읽기 전용/);
 await t1.page.evaluate(()=>document.getElementById('noteConfirm').click());await t1.page.evaluate(()=>saveToNotion(data.lessons[0],'new',{basis:'none'}));await sleep(500);assert.equal(w.saves.length,0,'tab 1 sent no save');
 await openDlg(p2);await p2.click('#noteConfirm');await answered(w);assert.equal(w.saves.length,1);assert.equal(w.posts(),1);
 await p2.close();await until(()=>t1.page.evaluate(()=>canWrite()),'tab 1 writes again');await sleep(300);assert.equal((await dlg(t1.page))?.disabled??true,true,'a dialog from before the takeover stays unusable');
 await t1.ctx.close()}finally{await w.close()}});

test('R2-b write access lost while the learner is answering the confirm box: no request',T,async()=>{const w=await world();try{await w.seed([rec('A')]);w.trash.add([...w.pages.keys()][0]);
 const t1=await w.open([rec('A')]);await t1.page.waitForSelector('#notionOpen');await openDlg(t1.page);await t1.page.click('#noteCheckRemote');await t1.page.waitForSelector('#notionSaveNew');w.reset();
 let p2;t1.page.removeAllListeners('dialog');// Tab 1 is blocked by its confirm box: tab 2 takes the lock now (it becomes the writer only after tab 1 hands over).
 t1.page.on('dialog',async d=>{p2=await secondTab(w,t1,{wait:false});await sleep(300);await d.accept().catch(()=>{})});
 await t1.page.click('#notionSaveNew');await until(()=>p2,'takeover');await p2.waitForSelector('#notionSave');await sleep(800);
 assert.equal(await t1.page.evaluate(()=>canWrite()),false);assert.equal(w.saves.length,0,'no save from the tab that lost write access');assert.equal(w.posts(),0);await t1.ctx.close()}finally{await w.close()}});
