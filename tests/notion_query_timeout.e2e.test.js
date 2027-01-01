// Notion step 1, W1-N2. REAL server.py + REAL ledger (a temp folder) + a FAKE Notion API on 127.0.0.1 that keeps every
// page it is asked to create. Nothing reaches Notion; AI answers are mocked in the browser.
//   N2 – before a save leaves the browser, the lock manager's query() is asked whether this tab holds the write lock
//        (app.js writerCheck). An answer that never comes must not leave the save stuck: after LOCK_QUERY_TIMEOUT the
//        check counts as failed ('error'), nothing is sent, the reason is shown and the learner can press again, which
//        asks the lock manager anew. A late answer (or failure) of an earlier query never decides a later save.
//   query() here is a stub the test controls: 'real' (the browser's own), 'hold' (settled by the test, or never),
//   'reject', 'throw', 'empty' (nobody holds anything = 'lost').
//   NODE_PATH=<dir>/node_modules CHROME_PATH=<chrome> node --test --test-timeout=180000 tests/notion_query_timeout.e2e.test.js
// The harness (world/open/seed/track) is the one of tests/notion_snapshot_lock.e2e.test.js.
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
const rec=(id,x={})=>({id,topic:'SQL '+id,interest:'',level:'beginner',stage:5,maxStage:5,lesson:LESSON,prediction:'',scenarios:[],drafts:[],feedback:null,events:[],createdAt:T0,updatedAt:T0,complete:true,...x});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(f,what,ms=10000)=>{const e=Date.now()+ms;while(Date.now()<e){const v=await f();if(v)return v;await sleep(20)}throw Error('timeout: '+what)};
const free=()=>new Promise(r=>{const s=http.createServer().listen(0,'127.0.0.1',()=>{const p=s.address().port;s.close(()=>r(p))})});
const SAME=/저장한 뒤 CURIVEN에서 바뀐 내용 없음$/;
/** The lock query's time limit this test expects (app.js LOCK_QUERY_TIMEOUT). */
const QT=3000;

let browser;
test.before(async()=>{browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true})});
test.after(async()=>{await browser?.close()});

/** A fake Notion + a real CURIVEN server. */
async function world(){const pages=new Map(),calls=[];let n=0;
 const w={pages,calls,saves:[],servers:[],external:new Set()};
 const obj=id=>({object:'page',id,url:'https://www.notion.so/'+id.replace(/-/g,''),in_trash:false,archived:false,parent:id===DEST?{type:'workspace'}:{type:'page_id',page_id:DEST},properties:{title:{type:'title',title:[{plain_text:'t'}]}}});
 const api=http.createServer((q,s)=>{let b='';q.on('data',d=>b+=d).on('end',()=>{calls.push(q.method+' '+q.url.split('?')[0]);const p=q.url.split('?')[0].split('/').filter(Boolean);let r=null;
  if(q.method==='GET'&&p[1]==='pages'&&(p[2]===DEST||pages.has(p[2])))r=p[3]?{object:'page_markdown',id:p[2],markdown:pages.get(p[2])?.md||'',truncated:false,unknown_block_ids:[]}:obj(p[2]);
  if(q.method==='POST'&&p.join('/')==='v1/pages'){const id='00000000-0000-4000-8000-'+String(++n).padStart(12,'0');const j=JSON.parse(b);pages.set(id,{md:j.markdown});r=obj(id)}
  s.writeHead(r?200:400,{'Content-Type':'application/json'});s.end(JSON.stringify(r||{object:'error',status:400,code:'validation_error',message:'x'}))})});
 await new Promise(r=>api.listen(0,'127.0.0.1',r));
 const fakeApi='http://127.0.0.1:'+api.address().port;w.dir=isolatedEnv({CURIVEN_NOTION_API:fakeApi}).CURIVEN_NOTION_DIR;
 w.server=async()=>{const port=await free(),srv=spawn('python3',[path.join(ROOT,'server.py')],{env:isolatedEnv({CURIVEN_NOTION_API:fakeApi,CURIVEN_NOTION_DIR:w.dir,CURIVEN_PORT:String(port)}),stdio:['ignore','pipe','inherit']});
  await new Promise((ok,no)=>{srv.stdout.once('data',ok);srv.once('exit',c=>no(Error('server exit '+c)))});w.servers.push(srv);return `http://127.0.0.1:${port}/`};
 w.url=await w.server();
 w.posts=()=>calls.filter(c=>c==='POST /v1/pages').length;
 w.notionWrites=()=>calls.filter(c=>!c.startsWith('GET ')&&c!=='POST /v1/pages');
 w.open=async(lessons)=>{const ctx=await browser.newContext({viewport:{width:1280,height:900},timezoneId:'Asia/Seoul'});
  await ctx.addInitScript(`if(!localStorage.getItem('${KEY}')){localStorage.setItem('curiven-profile-v1',${JSON.stringify(JSON.stringify(PROFILE))});localStorage.setItem('${KEY}',${JSON.stringify(JSON.stringify({lessons,active:lessons[0].id}))})}`);
  await ctx.route('**/api/status',r=>r.fulfill({json:{provider:'chatgpt',online:true,status:'connected',sharing:true,model:'m',models:[{slug:'m',displayName:'M'}]}}));
  await ctx.route('**/api/ai',r=>r.fulfill({status:500,json:{ok:false,error:'mock'}}));
  const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept().catch(()=>{}));track(w,page);
  await page.goto(w.url);await page.waitForFunction(()=>/ChatGPT 연결/.test(document.querySelector('#status').textContent));await page.waitForSelector('text=오늘의 발견을 돌아봐요');await closeAtlas(page);
  return {ctx,page,errors}};
 w.seed=async lessons=>{const t=await w.open(lessons);await t.page.evaluate(async([tok,dest])=>{await post('/api/notion/connect',{token:tok,page:dest})},[TOKEN,DEST]);await t.ctx.close();w.reset()};
 w.reset=()=>{calls.length=0;w.saves.length=0};
 w.close=async()=>{for(const s of w.servers)s.kill();api.close();fs.rmSync(w.dir,{recursive:true,force:true})};
 return w}
function track(w,page){page.on('request',q=>{const h=new URL(q.url()).hostname;if(h!=='127.0.0.1')w.external.add(h);
 if(q.url().endsWith('/api/notion/save')){const b=JSON.parse(q.postData()),s={mode:b.mode};w.saves.push(s);q.response().then(x=>{s.status=x.status()}).catch(()=>{})}})}
async function closeAtlas(page){if(await page.evaluate(()=>!document.getElementById('atlasOverlay').hidden))await page.click('#atlasClose')}
const line=page=>page.evaluate(()=>document.getElementById('notionLine')?.textContent||'');
const lineIs=(page,re,ms=10000)=>page.waitForFunction(s=>new RegExp(s).test(document.getElementById('notionLine')?.textContent||''),re.source,{timeout:ms}).catch(async()=>{throw Error(`line never matched ${re}; shown: "${await line(page)}"`)});
const saveBtn=page=>page.evaluate(()=>{const b=document.getElementById('notionSaveBtn');return b?{text:b.textContent,disabled:b.disabled}:null});
const openDlg=async page=>{await page.click('#notionSaveBtn:not([disabled])');await page.waitForSelector('#noteDialog[open] #noteConfirm')};
const T={timeout:90000};
const led=(w,id='A')=>{const f=path.join(w.dir,'notion-pages.json');return fs.existsSync(f)?JSON.parse(fs.readFileSync(f,'utf8'))[id]||null:null};
const raw=page=>page.evaluate(k=>localStorage.getItem(k),KEY);
const BLOCKED=page=>page.evaluate(()=>document.getElementById('notionBlocked')?.textContent||'');
const ERROR_TEXT=/^이 탭의 저장 권한을 확인하지 못해서 Notion에 저장하지 않았어요\. 학습 기록은 그대로예요\. 잠시 뒤 다시 시도해 주세요\.$/;
const LOST_TEXT=/^이 탭이 학습 기록을 쓰는 탭이 아니어서 Notion에 저장하지 않았어요/;

/** query() under the test's control. Each call takes the next mode from __mode ('real' when none) and is recorded in __q;
    a 'hold' call is settled by __q[i].ok(value) / __q[i].bad(error), or never. __unh collects unhandled rejections. */
const ctlQuery=page=>page.evaluate(()=>{const real=navigator.locks.query.bind(navigator.locks);window.__realQuery=real;window.__q=[];window.__mode=[];window.__unh=[];
 addEventListener('unhandledrejection',e=>__unh.push(String(e.reason?.message||e.reason)));
 navigator.locks.query=function(){const m=__mode.length?__mode.shift():'real',c={m};__q.push(c);
  if(m==='real')return real();if(m==='reject')return Promise.reject(new Error('lock manager failed'));if(m==='throw')throw new Error('lock manager threw');
  if(m==='empty')return Promise.resolve({held:[],pending:[]});
  return c.p=new Promise((ok,bad)=>{c.ok=ok;c.bad=bad})}});
const mode=(page,...m)=>page.evaluate(m=>{__mode.push(...m)},m);
const queries=page=>page.evaluate(()=>__q.length);
/** Settle the i-th query late: with the browser's real answer (this tab holds the lock), with "nobody holds it", or a failure. */
const settle=(page,i,how)=>page.evaluate(async([i,how])=>{const c=__q[i];if(how==='real')c.ok(await __realQuery());else if(how==='empty')c.ok({held:[],pending:[]});else c.bad(new Error('late failure'))},[i,how]);
/** Everything a stuck or released save shows. */
const state=page=>page.evaluate(()=>{const b=document.getElementById('notionSaveBtn');
 return {sending:sending.has('A'),saving:notionSaves.get('A')?.state==='saving',block:saveBlock.get('A')||null,btn:b?!b.disabled:null,line:document.getElementById('notionLine')?.textContent||''}});
const RELEASED={sending:false,saving:false,block:'error',btn:true};
const released=s=>({sending:s.sending,saving:s.saving,block:s.block,btn:s.btn});
/** Until the save under way has ended (sent or not). The reason shown from an earlier press stays until the next redraw, so a
    retry's end is read from the save's own state, not from the reason line. */
const ended=page=>until(()=>state(page).then(s=>!s.sending),'the save ended',QT+3000);
/** Press "Notion에 개념 노트 저장" and confirm in the dialog (the learner's way). */
async function press(page){await until(()=>saveBtn(page).then(b=>b&&!b.disabled),'save button');await openDlg(page);await page.click('#noteConfirm')}
/** After a failed check: the reason is shown, nothing reached the server or Notion, the record and ledger are as they were. */
async function nothingSent(w,page,kept,re=ERROR_TEXT){await until(()=>BLOCKED(page),'reason shown',QT+3000);assert.match(await BLOCKED(page),re);
 await sleep(300);assert.equal(w.saves.length,0,'no save request');assert.equal(w.posts(),0,'no Notion page');assert.deepEqual(w.notionWrites(),[]);
 assert.equal(await raw(page),kept,'the learning record is unchanged');assert.equal(led(w),null,'the ledger is unchanged')}
async function savedOnce(w,page){await until(()=>w.posts()===1&&led(w)?.pageId,'page made');await lineIs(page,SAME);
 assert.equal(await BLOCKED(page),'','the reason is gone with the next save');assert.equal(w.saves.length,1);assert.deepEqual(w.notionWrites(),[])}
async function clean(page,errors){assert.deepEqual(await page.evaluate(()=>__unh),[],'no unhandled rejection');assert.deepEqual(errors,[],'no page error')}

test('N2-01..05 query never answers: the check fails after the time limit; the save is released and offered again; the retry asks anew and saves',T,async()=>{const w=await world();try{await w.seed([rec('A')]);
 const {page,ctx,errors}=await w.open([rec('A')]);const kept=await raw(page);await ctlQuery(page);await mode(page,'hold');
 const t0=Date.now();await press(page);
 await until(()=>BLOCKED(page),'N2-01 the check gives up',QT+3000);const took=Date.now()-t0;   // N2-01
 assert.ok(took>=QT-200,`not before the time limit (${took} ms)`);assert.ok(took<QT+2500,`soon after the time limit (${took} ms)`);
 await nothingSent(w,page,kept);
 assert.deepEqual(released(await state(page)),RELEASED,'N2-02/03 not sending, not saving, the save button usable');
 assert.doesNotMatch((await state(page)).line,/저장하는 중/,'no progress shown');
 assert.equal(await queries(page),1);
 await press(page);   // N2-04: the learner presses again
 await savedOnce(w,page);assert.equal(await queries(page),2,'N2-04 the retry asked the lock manager again');   // N2-05
 await clean(page,errors);await ctx.close()}finally{await w.close()}});

test('N2 time limit boundary: an answer just before the limit confirms; one just after does not (the late "ok" is not used)',T,async()=>{const w=await world();try{await w.seed([rec('A')]);
 const {page,ctx,errors}=await w.open([rec('A')]);await ctlQuery(page);
 const run=at=>page.evaluate(([at,QT])=>{__mode.push('hold');const i=__q.length,t=performance.now();
  setTimeout(()=>__realQuery().then(v=>__q[i].ok(v)),at);
  return Promise.race([writerCheck().then(r=>[r,Math.round(performance.now()-t)]),new Promise(r=>setTimeout(()=>r(['still waiting',-1]),QT+3000))])},[at,QT]);
 const [early]=await run(QT-700);assert.equal(early,'ok','answered in time: confirmed');
 const [late,ms]=await run(QT+700);assert.equal(late,'error','answered too late: not confirmed');assert.ok(ms>=QT-50&&ms<QT+600,`gave up at the limit (${ms} ms)`);
 assert.equal(await page.evaluate(()=>LOCK_QUERY_TIMEOUT),QT,'the limit is the one this test expects');
 await sleep(1000);assert.equal(w.saves.length,0);await clean(page,errors);await ctx.close()}finally{await w.close()}});

test('N2 the time-limit timer is cleared when the lock manager answers or fails, and fires only when it does not',T,async()=>{const w=await world();try{await w.seed([rec('A')]);
 const {page,ctx,errors}=await w.open([rec('A')]);await ctlQuery(page);
 await page.evaluate(QT=>{const st=window.setTimeout,ct=window.clearTimeout;window.__tm={set:[],cleared:[],fired:[]};
  window.setTimeout=function(f,ms,...a){if(ms!==QT)return st.call(window,f,ms,...a);const id=st.call(window,(...x)=>{__tm.fired.push(id);return f(...x)},ms,...a);__tm.set.push(id);return id};
  window.clearTimeout=function(id){if(__tm.set.includes(id))__tm.cleared.push(id);return ct.call(window,id)}},QT);
 const tm=()=>page.evaluate(()=>({set:__tm.set.length,cleared:__tm.cleared.length,fired:__tm.fired.length}));
 assert.equal(await page.evaluate(()=>writerCheck()),'ok');assert.deepEqual(await tm(),{set:1,cleared:1,fired:0},'answered: timer cleared');
 await mode(page,'reject');assert.equal(await page.evaluate(()=>writerCheck()),'error');assert.deepEqual(await tm(),{set:2,cleared:2,fired:0},'failed: timer cleared');
 await mode(page,'throw');assert.equal(await page.evaluate(()=>writerCheck()),'error');assert.deepEqual(await tm(),{set:3,cleared:3,fired:0},'threw: timer cleared');
 await mode(page,'hold');assert.equal(await page.evaluate(()=>writerCheck()),'error');assert.deepEqual(await tm(),{set:4,cleared:3,fired:1},'no answer: the timer fired');
 await settle(page,3,'real');await sleep(200);assert.deepEqual(await tm(),{set:4,cleared:4,fired:1},'the late answer only clears what already fired');
 await clean(page,errors);await ctx.close()}finally{await w.close()}});

for(const how of ['reject','throw'])
test(`N2-06 query fails (${how}): nothing sent, released at once, then the retry saves`,T,async()=>{const w=await world();try{await w.seed([rec('A')]);
 const {page,ctx,errors}=await w.open([rec('A')]);const kept=await raw(page);await ctlQuery(page);await mode(page,how);
 const t0=Date.now();await press(page);await nothingSent(w,page,kept);assert.ok(Date.now()-t0<QT,'no waiting for the time limit');
 assert.deepEqual(released(await state(page)),RELEASED);
 await press(page);await savedOnce(w,page);assert.equal(await queries(page),2);await clean(page,errors);await ctx.close()}finally{await w.close()}});

test('N2-07 no query() at all: no save is offered or sent, also when called directly; not stuck',T,async()=>{const w=await world();try{await w.seed([rec('A')]);
 const {page,ctx,errors}=await w.open([rec('A')]);const kept=await raw(page);await until(()=>saveBtn(page).then(b=>b&&!b.disabled),'save button');
 await page.evaluate(()=>{delete LockManager.prototype.query});
 assert.equal(await page.evaluate(async()=>{await saveToNotion(data.lessons[0],'update');return writerCheck()}),'unsupported');
 await nothingSent(w,page,kept,/확인할 수 없어서 Notion에 저장하지 않았어요/);
 const s=await state(page);assert.equal(s.sending,false);assert.equal(s.saving,false);assert.equal(s.btn,false,'no save offered');
 assert.deepEqual(errors,[]);await ctx.close()}finally{await w.close()}});

for(const [first,second,saves] of [['empty','real',1],['real','empty',0]])
test(`N2-08 a late answer of the timed-out query (${first}) does not decide the retry still waiting; the retry's own answer (${second}) does`,T,async()=>{const w=await world();try{await w.seed([rec('A')]);
 const {page,ctx,errors}=await w.open([rec('A')]);const kept=await raw(page);await ctlQuery(page);await mode(page,'hold','hold');
 await press(page);await nothingSent(w,page,kept);
 await press(page);await until(()=>queries(page).then(n=>n===2),'retry asking');assert.equal((await state(page)).block,null,'the retry cleared the old reason');
 const shown=await BLOCKED(page);await settle(page,0,first);await sleep(500);   // the first query answers late
 const s=await state(page);assert.equal(s.sending,true,'the retry is still waiting for its own answer');assert.equal(s.block,null,'the late answer set no reason');assert.equal(s.saving,false);
 assert.equal(await BLOCKED(page),shown,'the late answer changed nothing shown');assert.equal(w.saves.length,0,'the late answer sent nothing');assert.equal(w.posts(),0);
 await settle(page,1,second);
 if(saves){await savedOnce(w,page)}
 else{await ended(page);await until(()=>BLOCKED(page).then(t=>LOST_TEXT.test(t)),'the retry\'s own reason');await nothingSent(w,page,kept,LOST_TEXT)}
 assert.equal(await queries(page),2);await clean(page,errors);await ctx.close()}finally{await w.close()}});

test('N2-09 a late failure of the timed-out query: no unhandled rejection, nothing changes; the retry saves',T,async()=>{const w=await world();try{await w.seed([rec('A')]);
 const {page,ctx,errors}=await w.open([rec('A')]);const kept=await raw(page);await ctlQuery(page);await mode(page,'hold');
 await press(page);await nothingSent(w,page,kept);const before=await state(page);
 await settle(page,0,'bad');await sleep(500);
 assert.deepEqual(await state(page),before,'nothing changed');assert.equal(w.saves.length,0);await clean(page,errors);
 await press(page);await savedOnce(w,page);await clean(page,errors);await ctx.close()}finally{await w.close()}});

test('N2-10 repeated presses while the check waits ask once and save at most once',T,async()=>{const w=await world();try{await w.seed([rec('A')]);
 const {page,ctx,errors}=await w.open([rec('A')]);const kept=await raw(page);await ctlQuery(page);await mode(page,'hold','hold');
 await press(page);await until(()=>queries(page).then(n=>n===1),'asking');
 await page.evaluate(()=>{saveToNotion(data.lessons[0],'update');saveToNotion(data.lessons[0],'update')});await sleep(200);
 assert.equal(await queries(page),1,'a second press while waiting asks nothing');
 await nothingSent(w,page,kept);
 await press(page);await until(()=>queries(page).then(n=>n===2),'retry asking');
 await page.evaluate(()=>{saveToNotion(data.lessons[0],'update');saveToNotion(data.lessons[0],'update')});await sleep(200);assert.equal(await queries(page),2);
 await settle(page,1,'real');await savedOnce(w,page);await sleep(500);assert.equal(w.posts(),1,'one page');assert.equal(w.saves.length,1,'one save request');
 await clean(page,errors);await ctx.close()}finally{await w.close()}});

test('N2-11 the retry fails too: released again each time; a later retry saves',T,async()=>{const w=await world();try{await w.seed([rec('A')]);
 const {page,ctx,errors}=await w.open([rec('A')]);const kept=await raw(page);await ctlQuery(page);await mode(page,'hold','hold','reject');
 await press(page);await nothingSent(w,page,kept);assert.deepEqual(released(await state(page)),RELEASED);
 await press(page);await until(()=>queries(page).then(n=>n===2),'retry asking');assert.equal((await state(page)).sending,true);await ended(page);await nothingSent(w,page,kept);assert.deepEqual(released(await state(page)),RELEASED,'released after the second time limit');
 await press(page);await until(()=>queries(page).then(n=>n===3),'third asking');await ended(page);await nothingSent(w,page,kept);assert.equal(await queries(page),3);assert.deepEqual(released(await state(page)),RELEASED,'released after a failed retry');
 await press(page);await savedOnce(w,page);assert.equal(await queries(page),4);await clean(page,errors);await ctx.close()}finally{await w.close()}});

test('N2-12 a normal check: confirmed at once, one query, one save, no reason shown',T,async()=>{const w=await world();try{await w.seed([rec('A')]);
 const {page,ctx,errors}=await w.open([rec('A')]);await ctlQuery(page);
 const t0=Date.now();await press(page);await savedOnce(w,page);assert.ok(Date.now()-t0<QT,'no waiting');assert.equal(await queries(page),1);
 assert.equal((await state(page)).sending,false);assert.deepEqual(w.external.size,0);await clean(page,errors);await ctx.close()}finally{await w.close()}});
