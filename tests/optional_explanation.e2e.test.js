// B3: the self-explanation is optional. A learner can finish an exploration without a saved explanation (none, empty or
// whitespace only); writing one keeps the existing save-and-feedback flow. Saved explanations, feedback and unsent text
// are kept; finishing without an explanation sends no AI request and the finish screen says no explanation was left.
//   NODE_PATH=<dir>/node_modules node --test --test-timeout=180000 tests/optional_explanation.e2e.test.js
// ALL AI RESPONSES ARE MOCKED (scripted). Nothing here checks the quality of any model's feedback.
'use strict';
const {isolatedEnv}=require('./isolation.js');
const test=require('node:test');const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const fs=require('node:fs');const path=require('node:path');
const {chromium}=require('playwright-core');

const ROOT=path.resolve(__dirname,'..');
const PORT=String(7600+Math.floor(Math.random()*90));const URL=`http://127.0.0.1:${PORT}/`;
const SQLI=JSON.parse(fs.readFileSync(path.join(__dirname,'fixtures/scaffold_sqli_lesson.json'),'utf8'));
const KEY='curiven-v01-personal',PKEY='curiven-profile-v1';
const PROFILE={version:1,nickname:'',interests:['독서'],meaning:'',approach:'mixed',depth:'beginner',createdAt:1,updatedAt:1};
// Synthetic learner writing (not recorded from anyone).
const E1='SQL 인젝션은 입력값이 쿼리 문장에 그대로 이어 붙어서 명령처럼 실행되는 문제예요.';
const E2='바인딩을 쓰면 쿼리 구조와 값이 따로 전달돼서 값이 명령으로 해석되지 않아요.';
const FB={schema:2,demonstrated:[],summary:'원인을 정확히 짚었어요.',correct:[{quote:'쿼리 구조와 값이 따로 전달돼서',point:'핵심을 짚었어요.'}],precision:[],misconceptions:[],missing:[],explained:[],uncertainty:''};
const stamp=(f,at)=>({...f,reviewer:{provider:'chatgpt',model:'gpt-test',at}});
const BLOCK=/먼저 자신의 설명/;

const rec=(drafts=[],extra={})=>({id:'A',topic:'SQL Injection',interest:'',level:'beginner',stage:4,maxStage:4,lesson:SQLI,prediction:'',scenarios:[],drafts,feedback:null,events:[],createdAt:1700000000000,updatedAt:1700000000000,complete:false,...extra});

let srv,browser;
test.before(async()=>{
 srv=spawn('python3',[path.join(ROOT,'server.py')],{env:isolatedEnv({CURIVEN_PORT:PORT}),stdio:['ignore','pipe','inherit']});
 await new Promise((ok,bad)=>{srv.stdout.once('data',ok);srv.once('exit',c=>bad(Error('server exited '+c)))});
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
});
test.after(async()=>{await browser?.close();srv?.kill()});

/** ai(body) → data. Every /api/ai request body is recorded in `calls`. */
async function open(lessons,{ai=()=>FB,viewport={width:1280,height:900}}={}){
 const ctx=await browser.newContext({viewport});const calls=[];
 await ctx.addInitScript(`if(!localStorage.getItem('${PKEY}'))localStorage.setItem('${PKEY}',${JSON.stringify(JSON.stringify(PROFILE))});if(!localStorage.getItem('${KEY}'))localStorage.setItem('${KEY}',${JSON.stringify(JSON.stringify({lessons,active:'A'}))});`);
 await ctx.route('**/api/status',r=>r.fulfill({json:{provider:'chatgpt',online:true,status:'connected',sharing:true,model:'gpt-test',models:[{slug:'gpt-test',displayName:'T'}]}}));
 await ctx.route('**/api/ai',async r=>{const body=JSON.parse(r.request().postData());calls.push(body);return r.fulfill({json:{ok:true,provider:'chatgpt',model:'gpt-test',data:await ai(body)}}).catch(()=>{})});
 const page=await ctx.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>{said(page,d.message());d.accept()});
 await ready(page);return {ctx,page,calls,errors};
}
async function ready(page){await page.goto(URL);await page.waitForFunction(()=>/ChatGPT 연결/.test(document.querySelector('#status').textContent));await page.waitForSelector('#draft, #explanationRounds, .stat')}
const stored=page=>page.evaluate(k=>JSON.parse(localStorage.getItem(k)),KEY);
const lessonA=async page=>(await stored(page)).lessons.find(x=>x.id==='A');
// toast() writes to #message when present, otherwise uses alert(): both are collected.
const dialogs=new WeakMap(),said=(page,t)=>{dialogs.set(page,[...(dialogs.get(page)||[]),t])};
const message=async page=>[...(dialogs.get(page)||[]),await page.evaluate(()=>document.querySelector('#message')?.textContent||'')].join(' | ');
const finish=page=>page.locator('button',{hasText:'학습 마무리하기'}).first().click();
// Click "finish" and check the stored result first, so a refusal shows as a failed assertion naming the message shown.
async function finishAndClose(page){await finish(page);await page.waitForTimeout(300);const l=await lessonA(page),msg=await message(page);
 assert.equal(l.complete,true,`the exploration is finished (message shown: "${msg}")`);assert.doesNotMatch(msg,BLOCK,'no message asking for an explanation first');await closeAtlas(page)}
async function closeAtlas(page){await page.waitForSelector('text=오늘의 발견을 돌아봐요');if(await page.evaluate(()=>!document.getElementById('atlasOverlay').hidden))await page.click('#atlasClose')}
const completions=l=>(l.events||[]).filter(e=>e.what==='탐험 완료').length;

for(const [name,typed] of [['1. nothing written',null],['2. an empty string','']  ,['3. whitespace only','   \n  \t ']]){
 test(`B3 ${name}: the exploration can be finished; no explanation is invented and no AI request is sent`,async()=>{
  const {ctx,page,calls,errors}=await open([rec()]);
  assert.equal(await page.locator('button',{hasText:'학습 마무리하기'}).first().isDisabled(),false);
  const hint=await page.textContent('#main');
  if(typed!==null){await page.fill('#draft',typed);await page.waitForTimeout(700)}
  await finishAndClose(page);
  // Stored result
  const l=await lessonA(page);
  assert.equal(l.complete,true,'finished');assert.equal(l.stage,5);
  assert.deepEqual(l.drafts,[],'no explanation is saved for the learner');assert.equal(l.draftInProgress,undefined,'blank text is not kept as an unsent draft');
  assert.equal(l.feedback,null);assert.equal(completions(l),1);
  // Screen
  assert.doesNotMatch(await message(page),BLOCK,'no message asking for an explanation first');
  assert.match(await page.textContent('#main'),/이번 탐험에서는 내 설명을 남기지 않았어요/,'the finish screen says honestly that no explanation was left');
  assert.equal(await page.locator('#explanationRounds').count(),0,'no explanation or AI feedback is shown');
  assert.equal(await page.locator('.stat',{hasText:'나의 설명'}).locator('strong').textContent(),'0');
  await page.waitForTimeout(400);assert.equal(calls.length,0,'no AI request without an explanation');
  assert.match(hint,/설명은 쓰지 않아도 마무리할 수 있어요/,'the explanation stage says it is optional');
  assert.deepEqual(errors,[]);await ctx.close();
 });
}

test('B3 4–5. with an explanation: it is saved, the existing feedback request runs once for that text, then the exploration finishes',async()=>{
 const {ctx,page,calls,errors}=await open([rec()]);
 await page.fill('#draft',E2);await page.click('text=설명 저장하고 피드백 받기');await page.waitForSelector('#draftHistory .feedback');
 assert.equal(calls.length,1,'one feedback request');assert.equal(calls[0].text,E2,'for the learner\'s own text');
 assert.doesNotMatch(await page.textContent('#main'),/설명은 쓰지 않아도 마무리할 수 있어요/,'the optional note is only shown before any explanation is saved');
 await finishAndClose(page);
 const l=await lessonA(page);
 assert.equal(l.complete,true);assert.equal(l.drafts.length,1);assert.equal(l.drafts[0].text,E2);assert.equal(l.drafts[0].feedback.summary,FB.summary);
 assert.equal(l.feedback.summary,FB.summary);assert.equal(l.feedbackFor,l.drafts[0].at);
 assert.match(await page.textContent('#explanationRounds'),/원인을 정확히 짚었어요/);
 assert.doesNotMatch(await page.textContent('#main'),/설명을 남기지 않았어요/);
 assert.equal(calls.length,1,'finishing sends no further request');assert.deepEqual(errors,[]);await ctx.close();
});

test('B3 7. earlier explanations, their feedback and a kept unreadable copy are unchanged by finishing',async()=>{
 const BAD={schema:2,summary:'',unknownPart:{kept:'원래 저장된 값'}};
 const drafts=[{text:E1,at:1000,feedback:stamp(FB,1100),feedbackUnreadable:BAD},{text:E2,at:2000,feedback:stamp(FB,2100)}];
 const before=rec(drafts,{feedback:stamp(FB,2100),feedbackFor:2000});
 const {ctx,page,calls,errors}=await open([before]);
 await finishAndClose(page);
 const l=await lessonA(page);
 assert.equal(l.complete,true);assert.deepEqual(l.drafts,drafts);assert.deepEqual(l.feedback,before.feedback);assert.equal(l.feedbackFor,2000);
 assert.equal(calls.length,0);assert.deepEqual(errors,[]);await ctx.close();
});

test('B3 8–9. unsent text is kept as an unsent draft (not an explanation); going back and finishing again is safe; a reload keeps it all',async()=>{
 const {ctx,page,calls,errors}=await open([rec()]);
 await page.fill('#draft','쓰다 만 설명');await finishAndClose(page);
 let l=await lessonA(page);
 assert.equal(l.complete,true);assert.deepEqual(l.drafts,[],'unsent text is not counted as an explanation');
 assert.equal(l.draftInProgress?.text,'쓰다 만 설명','unsent text is kept');
 assert.match(await page.textContent('#main'),/저장하지 않은 설명 초안이 있어요/);
 // Back to the explanation stage (the "cancel"), then finish again.
 await page.click('text=내 설명 다시 보기');await page.waitForSelector('#draft');
 assert.equal(await page.inputValue('#draft'),'쓰다 만 설명');assert.ok(await page.isVisible('#draftRestored'));
 await finishAndClose(page);
 l=await lessonA(page);assert.equal(l.complete,true);assert.equal(completions(l),1,'finishing twice records one completion');
 // Reload
 await ready(page);
 l=await lessonA(page);assert.equal(l.complete,true);assert.equal(l.stage,5);assert.deepEqual(l.drafts,[]);assert.equal(l.draftInProgress?.text,'쓰다 만 설명');
 assert.match(await page.textContent('#main'),/이번 탐험에서는 내 설명을 남기지 않았어요/);
 assert.equal(calls.length,0);assert.deepEqual(errors,[]);await ctx.close();
});

test('B3 10. two tabs: a tab that lost the write lock cannot finish; the tab holding it can, without an explanation',async()=>{
 const {ctx,page:a,calls,errors}=await open([rec()]);
 await a.evaluate(()=>{window.__finish=[...document.querySelectorAll('button')].find(b=>/학습 마무리하기/.test(b.textContent))});
 const b=await ctx.newPage();b.on('pageerror',e=>errors.push(e.message));b.on('dialog',d=>{said(b,d.message());d.accept()});await b.goto(URL);
 await b.waitForFunction(()=>typeof access!=='undefined'&&access==='reader');
 await b.evaluate(()=>claim(true));await b.waitForFunction(()=>access==='writer');await a.waitForFunction(()=>access!=='writer');
 await a.evaluate(()=>window.__finish.click());await a.waitForTimeout(300);
 let l=await lessonA(b);assert.equal(l.complete,false,'the tab without the lock wrote nothing');
 await b.waitForSelector('#draft');await finishAndClose(b);
 l=await lessonA(b);assert.equal(l.complete,true);assert.deepEqual(l.drafts,[]);assert.equal(completions(l),1);
 assert.equal(calls.length,0);assert.deepEqual(errors,[]);await ctx.close();
});

test('B3 11. existing data: an older completed lesson (feedback schema 1) and an unfinished lesson both load; finishing changes only the finished lesson',async()=>{
 const OLD={id:'OLD',topic:'HTTP 쿠키',interest:'',level:'beginner',stage:5,maxStage:5,lesson:SQLI,prediction:'예전 예상',scenarios:[],
  drafts:[{text:E1,at:500,feedback:{summary:'예전 형식 피드백',demonstrated:[],correct:[],misconceptions:[],missing:[]}}],
  feedback:{summary:'예전 형식 피드백',demonstrated:[],correct:[],misconceptions:[],missing:[]},feedbackFor:500,events:[],createdAt:1600000000000,updatedAt:1600000000000,complete:true};
 const {ctx,page,calls,errors}=await open([OLD,rec()]);
 await finishAndClose(page);
 const s=await stored(page);
 assert.deepEqual(s.lessons.find(x=>x.id==='OLD'),OLD,'the older lesson is unchanged');
 const l=s.lessons.find(x=>x.id==='A');assert.equal(l.complete,true);assert.deepEqual(l.drafts,[]);
 assert.equal(calls.length,0);assert.deepEqual(errors,[]);await ctx.close();
});

test('B3 mobile and keyboard: the finish button is reachable and works by keyboard on a narrow screen',async()=>{
 const {ctx,page,calls,errors}=await open([rec()],{viewport:{width:375,height:740}});
 const btn=page.locator('button',{hasText:'학습 마무리하기'}).first();await btn.focus();
 assert.equal(await page.evaluate(()=>document.activeElement.textContent),'학습 마무리하기 →');
 await page.keyboard.press('Enter');await page.waitForTimeout(300);
 assert.equal((await lessonA(page)).complete,true,`finished by keyboard (message shown: "${await message(page)}")`);await closeAtlas(page);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth),true,'no horizontal overflow');
 assert.equal(calls.length,0);assert.deepEqual(errors,[]);await ctx.close();
});
