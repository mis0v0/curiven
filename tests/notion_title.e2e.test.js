// Notion step 1, W1-N1. REAL server.py + REAL ledger (a temp folder) + a FAKE Notion API on 127.0.0.1 that keeps every page
// it is asked to create. Nothing reaches Notion; AI answers are mocked in the browser.
//   N1 – a page saved under another title is not current: the completion line compares the title the note would be saved
//        under now with the title CURIVEN's ledger says the page was made with (the content key covers the text only).
//   NODE_PATH=<dir>/node_modules CHROME_PATH=<chrome> node --test --test-timeout=180000 tests/notion_title.e2e.test.js
// The harness (world/open/seed/track and the F2 helpers) is the one of tests/notion_snapshot_lock.e2e.test.js.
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
 w.open=async(lessons,{url=w.url,ctx:reuse,ai,ready='text=오늘의 발견을 돌아봐요',viewport={width:1280,height:900},active,init='',clock}={})=>{
  const ctx=reuse||await browser.newContext({viewport,timezoneId:'Asia/Seoul'});
  if(!reuse){if(clock!=null)await ctx.clock.setFixedTime(clock);if(init)await ctx.addInitScript(init);await ctx.addInitScript(`if(!localStorage.getItem('${KEY}')){localStorage.setItem('curiven-profile-v1',${JSON.stringify(JSON.stringify(PROFILE))});localStorage.setItem('${KEY}',${JSON.stringify(JSON.stringify({lessons,active:active||lessons[0].id}))})}`+OBS);
   await ctx.route('**/api/status',r=>r.fulfill({json:{provider:'chatgpt',online:true,status:'connected',sharing:true,model:'m',models:[{slug:'m',displayName:'M'}]}}));
   await ctx.route('**/api/ai',async r=>{if(ai)return ai(r);return r.fulfill({status:500,json:{ok:false,error:'mock'}})});
   await ctx.route('**/api/notion/entry',async r=>{const eid=JSON.parse(r.request().postData()).explorationId,e={eid,state:'pending'};const i=w.entries.push(e);const u=w.entryRule?.(i,eid)||{};
    try{if(u.fail){await u.hold;e.state='failed';return await r.fulfill({status:500,json:{ok:false,error:'x',code:'store_corrupt'}})}
     let x;if(!u.readLate)x=await r.fetch();await u.hold;if(u.readLate)x=await r.fetch();e.state='answered';if(u.rewrite){const j=await x.json();u.rewrite(j);return await r.fulfill({response:x,json:j})}await r.fulfill({response:x})}catch{}})}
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


// ---------- N1: the page title is part of "is the Notion page current?" ----------
// The content key covers the note's text only (the title is sent apart from it). The ledger keeps the title each page was
// made with; the completion line compares it with the title the note would be saved under now.
/** One time per test, decided once at its start: the page's clock (Date.now() and new Date(), timers keep running) stays
    at it, so every time line of the note – the history's 기간 from new Date(), the note's own times from Date.now() – is the
    same before and after an edit; an edit then changes only what the test changes. (W1-N1 review: freezing only
    Date.now() let new Date() cross a minute, 13:23 → 13:24.) */
const testClock=()=>Math.floor(Date.now()/60000)*60000+10000;
const withNote=(page,id='A',title='처음 제목')=>page.evaluate(([i,ti])=>{const l=data.lessons.find(x=>x.id===i),C=CuriConcept,b=C.noteFor(l),t=Date.now();
 l.updatedAt=t;l.conceptNote=C.clean({...b,kind:'ai',title:ti,editedAt:t,basis:C.basisKey(l),generatedBy:{provider:'chatgpt',model:'m'},createdAt:t},l);return persist()},[id,title]);
const pageTitleOf=(page,id='A')=>page.evaluate(i=>pageTitle(data.lessons.find(x=>x.id===i)),id);
/** The learner's own way: the note editor in the save dialog. */
async function editNote(page,{title,lead}={}){await page.click('#notionSaveBtn:not([disabled]), #notionSaveNew:not([disabled])');await page.waitForSelector('#noteDialog[open]');
 await page.click('#conceptEdit');await page.waitForSelector('#cnEditTitle');if(title!==undefined)await page.fill('#cnEditTitle',title);
 if(lead!==undefined)await page.fill('#noteDialog .cn-edit textarea',lead);
 await page.click('#noteDialog button:has-text("고친 내용 저장")');await page.waitForSelector('#cnEditTitle',{state:'detached'});
 await page.keyboard.press('Escape');await page.waitForSelector('#noteDialog',{state:'detached'})}
/** Seed A (connected, nothing saved), open, fix the clock, give it a note, save the first page through the dialog. */
async function savedA(w,lessons=[rec('A')],title='처음 제목'){await w.seed(lessons,{page:false});const t=await w.open(lessons,{clock:testClock()});
 assert.ok(await withNote(t.page,'A',title));await openDlg(t.page);await t.page.click('#noteConfirm');await until(()=>led(w)?.pageId,'first page saved');
 await lineIs(t.page,SAME);w.reset();return t}
/** The Markdown a save would send now (with its save-time line: the clock is fixed). */
const pageText=(page,id='A')=>page.evaluate(i=>notionMarkdown(data.lessons.find(x=>x.id===i)).markdown,id);
const leadOf=page=>page.evaluate(()=>CuriConcept.noteFor(data.lessons.find(x=>x.id==='A')).lead);

test('N1-1 title and text as saved: "no change"; the ledger and the page hold the title the note has',T,async()=>{const w=await world();try{const {page,ctx}=await savedA(w);
 assert.equal(led(w).title,'처음 제목');assert.equal(w.pages.get(led(w).pageId).title,'처음 제목');assert.equal(await pageTitleOf(page),led(w).title);
 await openDlg(page);await page.keyboard.press('Escape');await page.waitForSelector('#noteDialog',{state:'detached'});await lineIs(page,SAME);
 assert.equal(w.posts(),0);assert.deepEqual(w.notionWrites(),[]);await ctx.close()}finally{await w.close()}});

test('N1-2 only the title changed (same minute, same text and key): the page is shown as older; nothing is sent',T,async()=>{const w=await world();try{const {page,ctx}=await savedA(w);
 const key=await keySrc(page),md=await pageText(page);await editNote(page,{title:'완전히 바꾼 제목'});
 assert.equal(await keySrc(page),key,'the text the key is made from did not change');assert.equal(await pageText(page),md,'the whole page text is byte for byte the same: only the title changed');assert.equal(await page.evaluate(()=>CuriConcept.noteFor(data.lessons[0]).title),'완전히 바꾼 제목');
 await lineIs(page,STALE);assert.equal(w.pages.get(led(w).pageId).title,'처음 제목','the Notion page is untouched');
 assert.equal(w.posts(),0);assert.deepEqual(w.notionWrites(),[]);await ctx.close()}finally{await w.close()}});

test('N1-3 only the text changed (title kept): older',T,async()=>{const w=await world();try{const {page,ctx}=await savedA(w);
 await editNote(page,{lead:'핵심 아이디어를 내 말로 다시 썼어요.'});assert.equal(await page.evaluate(()=>CuriConcept.noteFor(data.lessons[0]).title),'처음 제목');
 await lineIs(page,STALE);assert.equal(w.posts(),0);await ctx.close()}finally{await w.close()}});

test('N1-4 title and text changed: older',T,async()=>{const w=await world();try{const {page,ctx}=await savedA(w);
 await editNote(page,{title:'새 제목',lead:'핵심 아이디어를 내 말로 다시 썼어요.'});await lineIs(page,STALE);assert.equal(w.posts(),0);await ctx.close()}finally{await w.close()}});

test('N1-5 the title changed and then put back: older, then "no change" again',T,async()=>{const w=await world();try{const {page,ctx}=await savedA(w);
 await editNote(page,{title:'잠깐 바꾼 제목'});await lineIs(page,STALE);
 await editNote(page,{title:'처음 제목'});await lineIs(page,SAME);assert.equal(w.posts(),0);await ctx.close()}finally{await w.close()}});

test('N1-6 another exploration\'s title changes: this one\'s line stays "no change"; the other one\'s record is not made',T,async()=>{const w=await world();try{
 const {page,ctx}=await savedA(w,[rec('A'),rec('B')]);
 assert.ok(await withNote(page,'B','B의 처음 제목'));assert.ok(await page.evaluate(()=>{const b=data.lessons.find(x=>x.id==='B');b.conceptNote={...b.conceptNote,title:'B의 바뀐 제목'};return persist()}));
 await sleep(400);await lineIs(page,SAME);assert.equal(await page.evaluate(()=>document.getElementById('notionSave').dataset.lesson),'A');
 assert.ok(!(await page.evaluate(()=>window.__lines)).some(x=>STALE.test(x.split('|')[1]||'')),'A was never shown as older');
 assert.equal(led(w,'B'),null);assert.equal(w.posts(),0);await ctx.close()}finally{await w.close()}});

test('N1-7 the title changes while the first save is being prepared: the page has the title of the pressed moment; then older',T,async()=>{const w=await world();try{
 await w.seed([rec('A')],{page:false});const {page,ctx}=await w.open([rec('A')],{clock:testClock()});assert.ok(await withNote(page,'A','누를 때 제목'));
 await holdHash(page);await pressHeld(page);
 assert.ok(await page.evaluate(()=>{const l=data.lessons[0];l.conceptNote={...l.conceptNote,title:'준비 중에 바꾼 제목'};return persist()}));
 await page.evaluate(()=>window.__release());await until(()=>led(w)?.pageId,'saved');await answered(w);
 assert.equal(w.posts(),1);assert.equal(w.pages.get(led(w).pageId).title,'누를 때 제목','the title of the pressed moment');assert.equal(led(w).title,'누를 때 제목','the ledger says the same');
 await lineIs(page,STALE);await ctx.close()}finally{await w.close()}});

test('N1-8 after a reload the line is right: older after a title-only change, "no change" when the title is back',T,async()=>{const w=await world();try{const {page,ctx}=await savedA(w);
 await editNote(page,{title:'새로고침 전에 바꾼 제목'});await lineIs(page,STALE);
 await page.reload();await page.waitForSelector('#notionLine');await lineIs(page,STALE);
 assert.equal(await page.evaluate(()=>notionSaves.get('A').title),'처음 제목','the title comes from CURIVEN\'s record');
 assert.ok(await page.evaluate(()=>{const l=data.lessons[0];l.conceptNote={...l.conceptNote,title:'처음 제목'};return persist()}));await lineIs(page,SAME);
 await page.reload();await page.waitForSelector('#notionLine');await lineIs(page,SAME);assert.equal(w.posts(),0);await ctx.close()}finally{await w.close()}});

test('N1-9 two tabs: the tab that takes over and changes the title shows older; the first tab shows it too once it reads again',T,async()=>{const w=await world();try{const t1=await savedA(w);
 const p2=await t1.ctx.newPage();track(w,p2);await p2.goto(t1.page.url());await p2.waitForSelector('#readerCard');await p2.click('text=이 탭에서 계속하기');await p2.waitForSelector('#notionSave');await closeAtlas(p2);
 await until(()=>t1.page.evaluate(()=>!canWrite()),'tab 1 lost write access');await lineIs(p2,SAME);
 assert.ok(await p2.evaluate(()=>{const l=data.lessons[0];l.conceptNote={...l.conceptNote,title:'다른 탭에서 바꾼 제목'};return persist()}));await lineIs(p2,STALE);
 await t1.page.reload();await t1.page.waitForSelector('#notionSave, #readerCard');await t1.page.click('text=이 탭에서 계속하기').catch(()=>{});await t1.page.waitForSelector('#notionLine');await closeAtlas(t1.page);
 await lineIs(t1.page,STALE);assert.equal(w.posts(),0);await t1.ctx.close()}finally{await w.close()}});

test('N1-10 CURIVEN\'s record cannot be read: never "no change" (also with the title changed); nothing sent',T,async()=>{const w=await world();try{const {page,ctx}=await savedA(w);
 await editNote(page,{title:'읽기 실패 전에 바꾼 제목'});await lineIs(page,STALE);
 w.entryRule=()=>({fail:true});await page.reload();await page.waitForSelector('#notionSave');await closeAtlas(page);await until(()=>w.entries.some(e=>e.state==='failed'),'lookup failed');
 await lineIs(page,FAIL);assert.ok(!SAME.test(await line(page)));
 w.entryRule=null;assert.ok(await page.evaluate(()=>{const l=data.lessons[0];l.conceptNote={...l.conceptNote,title:'처음 제목'};return persist()}));await sleep(300);
 assert.ok(!SAME.test(await line(page)),'a failed lookup is not turned into "no change" by a later edit');assert.equal(w.posts(),0);await ctx.close()}finally{await w.close()}});

test('N1-11 a title the server reshapes (odd spaces, emoji, over 200 characters): compared as stored – "no change", not a false "older"',T,async()=>{const w=await world();try{
 const odd='\u3000 제목\t\n사이\u00a0공백\u2003과 😀 '+'가'.repeat(240)+' ';const {page,ctx}=await savedA(w,[rec('A')],odd);
 const stored=led(w).title;assert.equal(await pageTitleOf(page),stored,'the browser\'s rule gives the stored title');assert.ok([...stored].length<=200);assert.ok(!/^\s|\s$|\s\s/.test(stored));
 await lineIs(page,SAME);await page.reload();await page.waitForSelector('#notionLine');await lineIs(page,SAME);await ctx.close()}finally{await w.close()}});

// ---------- N1 (review correction): a stored title that cannot be read is never "the same title" ----------
const UNTITLED=/· 저장한 제목을 확인할 수 없어 지금 노트와 같은지 확인할 수 없어요$/;
/** Replace CURIVEN's ledger file atomically (temp file + rename), as a restore or another writer would. */
const editLedger=(w,change)=>{const f=path.join(w.dir,'notion-pages.json'),m=JSON.parse(fs.readFileSync(f,'utf8'));change(m);fs.writeFileSync(f+'.tmp',JSON.stringify(m));fs.renameSync(f+'.tmp',f)};
const reread=async page=>{await page.reload();await page.waitForSelector('#notionSave');await closeAtlas(page)};
for(const [what,change] of [['has no title',r=>{delete r.title}],['title is null',r=>{r.title=null}],['title is an empty string',r=>{r.title=''}]])
 test(`N1-U a valid ledger record whose ${what}: text the same → "cannot tell", never "no change"; also after another reload`,T,async()=>{const w=await world();try{const {page,ctx}=await savedA(w);
  editLedger(w,m=>change(m.A));await reread(page);await lineIs(page,UNTITLED);assert.ok(!SAME.test(await line(page)));
  assert.equal(w.entries.at(-1).state,'answered','the record was read: not a failed lookup');
  await reread(page);await lineIs(page,UNTITLED);assert.equal(w.posts(),0);assert.deepEqual(w.notionWrites(),[]);await ctx.close()}finally{await w.close()}});

test('N1-U a lookup answer whose title is null or not text (a number): "cannot tell"; a number in the ledger file itself is a damaged ledger (lookup fails)',T,async()=>{const w=await world();try{const {page,ctx}=await savedA(w);
 // The real server leaves a null title out of its answer (the case above); an answer that does carry null is read the same way.
 for(const bad of [null,42]){w.entryRule=()=>({rewrite:j=>{j.title=bad}});await reread(page);await lineIs(page,UNTITLED);assert.ok(!SAME.test(await line(page)),'title '+bad);
  assert.equal(await page.evaluate(()=>notionSaves.get('A').title),bad)}
 w.entryRule=null;editLedger(w,m=>{m.A.title=42});await reread(page);await lineIs(page,FAIL);assert.ok(!SAME.test(await line(page)),'a damaged ledger is the failed-lookup state, unchanged');
 assert.equal(w.posts(),0);await ctx.close()}finally{await w.close()}});

test('N1-U the title cannot be read but the text changed: older (the text alone already says so)',T,async()=>{const w=await world();try{const {page,ctx}=await savedA(w);
 editLedger(w,m=>{delete m.A.title});await reread(page);await lineIs(page,UNTITLED);
 await editNote(page,{lead:'핵심 아이디어를 내 말로 다시 썼어요.'});await lineIs(page,STALE);assert.equal(w.posts(),0);await ctx.close()}finally{await w.close()}});

test('N1-U another exploration\'s record without a title leaves this one "no change"; that one says "cannot tell"',T,async()=>{const w=await world();try{
 const {page,ctx}=await savedA(w,[rec('A'),rec('B')]);
 await page.evaluate(async()=>{const l=data.lessons.find(x=>x.id==='B'),d=notionMarkdown(l);await post('/api/notion/save',{...d,mode:'update',contentKey:await noteKey(l)})});
 editLedger(w,m=>{delete m.B.title});await reread(page);await lineIs(page,SAME);
 await page.evaluate(()=>{data.active='B';persist();render()});await closeAtlas(page);await lineIs(page,UNTITLED);
 await page.evaluate(()=>{data.active='A';persist();render()});await closeAtlas(page);await lineIs(page,SAME);await ctx.close()}finally{await w.close()}});
