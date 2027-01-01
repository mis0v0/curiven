// Content-Security-Policy in Chromium against the real server.py (AI and status mocked in the browser, synthetic data).
//   NODE_PATH=<dir>/node_modules node --test tests/csp.e2e.test.js
// 1. The learner's normal journey produces no CSP violation (tests/csp_guard.js also enforces this for every e2e test).
// 2. What the policy exists to stop is blocked and reported: these violations are expected and kept apart.
//    eval is not checked here: code run through Playwright's page.evaluate is exempt from the page's eval rule in
//    Chromium (observed), so tests/test_csp.py checks instead that the policy has no 'unsafe-eval' and the code no eval.
'use strict';
const {isolatedEnv}=require('./isolation.js');
const {expectViolations,violations}=require('./csp_guard.js');
const {openSettings,closeSettings,importFile,confirmRestore}=require('./ui_helpers.js');
const test=require('node:test');const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {chromium}=require('playwright-core');
const B=require('../backup.js');

const ROOT=path.resolve(__dirname,'..');
const PORT=String(9600+Math.floor(Math.random()*90));const URL=`http://127.0.0.1:${PORT}/`;
const SAMPLE=JSON.parse(fs.readFileSync(path.join(ROOT,'sample_cookie_lesson.json'),'utf8'));
const KEY='curiven-v01-personal',PKEY='curiven-profile-v1';
const TMP=fs.mkdtempSync(path.join(os.tmpdir(),'curiven-csp-'));
const POLICY="default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; frame-ancestors 'none'";

let srv,browser;
test.before(async()=>{
 srv=spawn('python3',[path.join(ROOT,'server.py')],{env:isolatedEnv({CURIVEN_PORT:PORT}),stdio:['ignore','pipe','inherit']});
 await new Promise((ok,bad)=>{srv.stdout.once('data',ok);srv.once('exit',c=>bad(Error('server exited '+c)))});
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
});
test.after(async()=>{await browser?.close();srv?.kill()});

async function mock(page,ai){
 await page.route('**/api/status',r=>r.fulfill({json:{online:true,model:'mock-model',installed:[]}}));
 await page.route('**/api/ai',async r=>{const body=JSON.parse(r.request().postData());ai.push(body.mode);
  await r.fulfill({json:{ok:true,data:body.mode==='lesson'?SAMPLE:{summary:'핵심을 잘 짚었어요.',correct:['쿠키는 브라우저가 저장'],misconceptions:[],missing:[],demonstrated:['k1'],uncertainty:''}}})});
}
const ready=page=>page.waitForFunction(()=>/로컬 AI|연결 안 됨/.test(document.querySelector('#status')?.textContent||''));

test('normal journey: onboarding → lesson → explanation and AI feedback → atlas → settings → backup → restore → undo → second tab: no CSP violation',async()=>{
 const ctx=await browser.newContext({viewport:{width:1280,height:900},acceptDownloads:true});
 const page=await ctx.newPage(),errors=[],ai=[];page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
 await mock(page,ai);
 const res=await page.goto(URL);assert.equal(res.headers()['content-security-policy'],POLICY);await ready(page);
 // Onboarding.
 assert.ok(await page.isVisible('#onboarding'));
 await page.fill('#interestInput','등산');await page.press('#interestInput','Enter');await page.fill('#nickname','합성');
 await page.click('text=저장하고 시작하기 →');await page.waitForSelector('#topic');
 // A lesson with prediction, scenarios, explanation and feedback (AI mocked).
 await page.fill('#topic','쿠키와 세션');await page.click('#startExplore');await page.waitForSelector('text=예상 남기고 계속하기 →');
 await page.fill('#prediction','서버가 번호로 기억할 것 같아요.');await page.click('text=예상 남기고 계속하기 →');
 for(let i=0;i<SAMPLE.scenarios.length;i++){const box=page.locator('.concept').nth(i);await box.locator('.opt').first().click();await box.locator('text=예상 확인하기').click()}
 await page.click('text=원리 알아보기 →');await page.click('text=이해한 내용 정리하기 →');
 await page.fill('#draft','브라우저는 서버가 준 세션 ID를 쿠키로 저장하고 매 요청마다 다시 보내요.');
 await page.click('text=설명 저장하고 피드백 받기');await page.waitForSelector('text=내 최신 설명 · 설명 1');
 await page.fill('#draft','고친 설명: 세션 ID는 쿠키로 오가고 내용은 서버에 있어요.');   // edit the explanation
 await page.click('text=학습 마무리하기 →');
 assert.deepEqual(ai.slice(0,2),['lesson','feedback']);
 // Constellation (small map and the full atlas, keyboard close).
 assert.ok(await page.locator('#map *').count()>0,'small map drawn');
 await page.evaluate(()=>openAtlas(data.lessons[0]));await page.waitForSelector('#atlasOverlay:not([hidden])');
 await page.click('[data-atlas-mode=all]');await page.keyboard.press('Tab');await page.keyboard.press('Escape');
 await page.waitForSelector('#atlasOverlay[hidden]',{state:'attached'});
 // Settings: every tab.
 for(const tab of ['profile','ai','notion','data'])await openSettings(page,tab);
 // Backup download.
 const [dl]=await Promise.all([page.waitForEvent('download'),page.click('#exportData')]);
 assert.equal((await B.inspect(fs.readFileSync(await dl.path(),'utf8'))).status,'ok');
 // Restore preview → restore → undo.
 const stored=JSON.parse(await page.evaluate(k=>localStorage.getItem(k),KEY)),before=await page.evaluate(k=>localStorage.getItem(k),KEY);
 const extra={...stored.lessons[0],id:'csp-extra',topic:'파일에만 있는 탐험'};
 const b=await B.buildBackup({data:{lessons:[...stored.lessons,extra],active:stored.active},profile:JSON.parse(await page.evaluate(k=>localStorage.getItem(k),PKEY)),profileVersion:1});
 const f=path.join(TMP,'restore.json');fs.writeFileSync(f,b.text);
 await importFile(page,f);const r=await confirmRestore(page);assert.match(r.preview,/파일에만 있는 탐험 1개/);
 await page.waitForSelector('#undoRestore');await page.click('#undoRestore');
 await page.waitForFunction(()=>document.querySelector('#recoveryState')?.dataset.state==='completed');
 assert.equal(await page.evaluate(k=>localStorage.getItem(k),KEY),before,'undo restored the records exactly');
 await closeSettings(page);
 // A second tab of the same profile, then a reload of the first.
 const p2=await ctx.newPage();p2.on('pageerror',e=>errors.push(e.message));await mock(p2,ai);await p2.goto(URL);await ready(p2);
 await page.reload();await ready(page);
 assert.deepEqual(errors,[]);
 assert.deepEqual(violations(ctx),[],'no CSP violation on the normal journey');
 await ctx.close();
});

test('policy is enforced: inline script, style attribute, inline handler and foreign loads are blocked and reported',async()=>{
 const ctx=await browser.newContext();expectViolations(ctx);
 const page=await ctx.newPage();await mock(page,[]);await page.goto(URL);await ready(page);
 const out=await page.evaluate(async()=>{
  const r={};window.__ran=[];
  const s=document.createElement('script');s.textContent='window.__ran.push("inline")';document.body.append(s);
  const d=document.createElement('div');d.setAttribute('style','width:123px');document.body.append(d);r.styleAttr=getComputedStyle(d).width;
  const st=document.createElement('style');st.textContent='body{outline:7px solid red}';document.head.append(st);r.styleEl=getComputedStyle(document.body).outlineWidth;
  const b=document.createElement('button');b.setAttribute('onclick','window.__ran.push("handler")');document.body.append(b);b.click();
  try{await fetch('http://127.0.0.2:9/x');r.fetch='ran'}catch(e){r.fetch=e.name}
  const ext=document.createElement('script');ext.src='http://127.0.0.2:9/x.js';document.body.append(ext);
  await new Promise(ok=>setTimeout(ok,300));r.ran=window.__ran;
  const pd=d.style;pd.width='45px';r.cssom=getComputedStyle(d).width;   // CSSOM writes stay allowed (the app uses them)
  return r});
 assert.deepEqual(out.ran,[],'no inline script or handler ran');
 assert.notEqual(out.styleAttr,'123px');assert.notEqual(out.styleEl,'7px','inline <style> not applied');
 assert.equal(out.fetch,'TypeError');assert.equal(out.cssom,'45px');
 const v=violations(ctx).join('\n');
 for(const d of ['script-src','style-src','connect-src'])assert.match(v,new RegExp(d),d);
 await ctx.close();
});

test('every served page asset is same-origin and loads under the policy',async()=>{
 const ctx=await browser.newContext();const page=await ctx.newPage();await mock(page,[]);
 const loaded=[];page.on('response',r=>loaded.push([new globalThis.URL(r.url()).pathname,r.status(),r.headers()['content-type']]));
 await page.goto(URL);await ready(page);
 const assets=loaded.filter(([p])=>/\.(js|css)$/.test(p));
 assert.ok(assets.some(a=>a[0]==='/app.js')&&assets.some(a=>a[0]==='/app.css'));
 for(const [p,status,type] of assets){assert.equal(status,200,p);assert.match(type,p.endsWith('.js')?/^text\/javascript/:/^text\/css/,p)}
 assert.ok(loaded.every(([p])=>!/^\/\//.test(p)));assert.deepEqual(violations(ctx),[]);
 await ctx.close();
});
