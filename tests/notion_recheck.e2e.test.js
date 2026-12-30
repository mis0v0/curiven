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
const saved=(id,contentKey)=>({url:'https://www.notion.so/'+id,savedAt:'2026-12-29T03:00:00+00:00',...(contentKey?{contentKey}:{})});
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
  if(action==='entry'){if(n.gate)await n.gate;if(n.entryFails){n.entryFails--;return {status:500,json:{ok:false,code:'store_corrupt',error:'손상'}}}return {saved:n.ledger[body.explorationId]||null}}
  if(action!=='save')return {status:404,json:{ok:false}};
  if((body.mode||'update')==='update'&&n.ledger[body.explorationId])return {status:409,json:{ok:false,code:'update_disabled',error:'업데이트는 꺼 두었어요.'}};
  n.pages++;return {...(n.ledger[body.explorationId]=saved('p'+n.pages,body.contentKey)),action:'created'}},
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
