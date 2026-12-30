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

/** A ledger per exploration id. Every request is recorded in `posts`; `pages` counts pages created. */
function fakeNotion({autoSave=true,saved={}}={}){const n={state:{available:true,connected:true,page:PAGE,autoSave},saved:{...saved},pages:0,posts:[],entryFails:0,failNext:0,
 async handle(action,body){n.posts.push({action,body});
  if(action==='entry'){if(n.entryFails){n.entryFails--;return {status:500,json:{ok:false,code:'store_corrupt',error:'CURIVEN의 Notion 저장 기록 파일이 손상돼서 아무것도 저장하지 않았어요.'}}}return {saved:n.saved[body.explorationId]||null}}
  if(action!=='save')return {status:404,json:{ok:false}};
  if((body.mode||'update')==='update'&&n.saved[body.explorationId])return {status:409,json:{ok:false,code:'update_disabled',error:UPDATE_OFF}};
  if(n.failNext){n.failNext--;return {status:400,json:{ok:false,code:'validation_error',error:'Notion이 노트를 받아들이지 않았어요: bad'}}}
  n.pages++;const s={url:'https://www.notion.so/p'+n.pages,savedAt:'2026-12-29T00:00:00+00:00',contentKey:body.contentKey};n.saved[body.explorationId]=s;return {...s,action:'created'}}};return n}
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
 const n=fakeNotion({autoSave:false,saved:{A:{url:'https://www.notion.so/a',savedAt:'2026-12-29T00:00:00+00:00',contentKey:'other'}}});n.entryFails=1;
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
 const n=fakeNotion({autoSave:true,saved:{B:{url:'https://www.notion.so/b',savedAt:'2026-12-28T00:00:00+00:00',contentKey:'not-this-note'},
  C:{url:'https://www.notion.so/c',savedAt:'2026-11-01T00:00:00+00:00'}}});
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
