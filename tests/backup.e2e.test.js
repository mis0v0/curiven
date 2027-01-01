// M2 browser test: backup export, restore preview with conflicts, recovery-point undo, failed and concurrent restores.
// Real server.py on an isolated port and data dir; synthetic records only; AI endpoints are never called.
//   NODE_PATH=/some/dir/node_modules CHROME_PATH=... node --test tests/backup.e2e.test.js
'use strict';
const {isolatedEnv}=require('./isolation.js');
const {openSettings,closeSettings,importFile,clickExport,confirmRestore}=require('./ui_helpers.js');
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const {chromium}=require('playwright-core');
const B=require('../backup.js');

const ROOT=path.resolve(__dirname,'..');
const PORT=String(8600+Math.floor(Math.random()*90));
const URL=`http://127.0.0.1:${PORT}/`;
const LESSONS_KEY='curiven-v01-personal',PROFILE_KEY='curiven-profile-v1';
const TMP=fs.mkdtempSync(path.join(os.tmpdir(),'curiven-backup-e2e-'));
const PROFILE={version:1,interests:['독서'],createdAt:1,updatedAt:1};
const SAMPLE=JSON.parse(fs.readFileSync(path.join(ROOT,'sample_cookie_lesson.json'),'utf8'));
const lesson=(id,draft,extra={})=>({id,topic:'주제 '+id,question:'질문 '+id,stage:5,maxStage:5,lesson:SAMPLE,prediction:'',scenarios:[],drafts:[{text:draft,at:1,feedback:null}],feedback:null,events:[],createdAt:1,updatedAt:2,complete:true,...extra});
const SEED={lessons:[lesson('A','내가 쓴 설명 A'),lesson('B','내가 쓴 설명 B',{myFutureField:{keep:true}})],active:'A'};

let srv,browser;
test.before(async()=>{
 srv=spawn('python3',[path.join(ROOT,'server.py')],{env:isolatedEnv({CURIVEN_PORT:PORT}),stdio:['ignore','pipe','inherit']});
 await new Promise((ok,bad)=>{srv.stdout.once('data',ok);srv.once('exit',c=>bad(Error('server exited '+c)))});
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
});
test.after(async()=>{await browser?.close();srv?.kill()});

async function open(){
 const ctx=await browser.newContext({viewport:{width:1280,height:900},acceptDownloads:true});
 await ctx.addInitScript(`if(!localStorage.getItem('test-seeded')){localStorage.setItem('${LESSONS_KEY}',${JSON.stringify(JSON.stringify(SEED))});localStorage.setItem('${PROFILE_KEY}',${JSON.stringify(JSON.stringify(PROFILE))});localStorage.setItem('test-seeded','1')}`);
 const page=await ctx.newPage(),t={ctx,page,errors:[],dialogs:[],ai:0};
 page.on('pageerror',e=>t.errors.push(e.message));
 page.on('dialog',async d=>{t.dialogs.push(d.message());await d.accept()});
 await page.route('**/api/status',r=>r.fulfill({json:{online:false,model:'',installed:[]}}));
 await page.route('**/api/ai',r=>{t.ai++;return r.fulfill({status:500,json:{ok:false}})});
 await page.goto(URL);await page.waitForFunction(()=>!!window.CuriBackup&&document.querySelector('#status'));
 return t;
}
const raw=page=>page.evaluate(k=>localStorage.getItem(k),LESSONS_KEY);
async function fileOf(name,lessons,extra={}){const b=await B.buildBackup({data:{lessons,active:lessons[0]?.id??null},profile:extra.profile??PROFILE,profileVersion:1});const f=path.join(TMP,name);fs.writeFileSync(f,b.text);return f}
async function preview(page,file){await importFile(page,file);await page.waitForSelector('#restoreConfirm, #restoreBlocked');return page.textContent('#restorePreview')}

test('export: verified backup with checksum metadata; last-backup info shown; file re-verifies',async()=>{
 const t=await open(),{page}=t;
 await openSettings(page,'data');assert.match(await page.textContent('#backupInfo'),/탐험 2개 .* 마지막 백업 아직 없어요/);
 const [dl]=await Promise.all([page.waitForEvent('download'),page.click('#exportData')]);
 const text=fs.readFileSync(await dl.path(),'utf8'),v=JSON.parse(text);
 assert.equal(dl.suggestedFilename(),'curiven-learning-backup.json');
 assert.equal(v.backup.lessonCount,2);assert.equal(v.backup.algorithm,'SHA-256');assert.deepEqual(v.lessons,SEED.lessons,'records verbatim, unknown fields kept');
 assert.equal((await B.inspect(text)).status,'ok','the downloaded file passes the same check a restore runs');
 await page.waitForSelector('#dataStatus.saved');assert.match(await page.textContent('#dataStatus'),/탐험 2개/);
 assert.ok(await page.evaluate(k=>!!localStorage.getItem(k),B.LAST_KEY));
 for(const leak of ['csrf','CSRF','token'])assert.ok(!text.includes(leak),leak);
 assert.deepEqual(t.errors,[]);assert.equal(t.ai,0);await t.ctx.close();
});

test('restore: preview → conflict choice → merge; nothing deleted; undo is byte-exact',async()=>{
 const t=await open(),{page}=t;const before=await raw(page);
 const f=await fileOf('conflict.json',[lesson('A','파일 속 예전 설명 A',{updatedAt:99999}),lesson('C','파일에만 있는 설명 C')]);
 const text=await preview(page,f);
 assert.match(text,/파일에만 있는 탐험 1개/);assert.match(text,/지금 기록에만 있는 탐험 1개/);assert.match(text,/내용이 다른 것 1개/);
 assert.match(await page.textContent('#restoreResult'),/탐험 3개 \(추가 1 · 파일의 기록으로 바뀜 0 · 지워짐 0\)/);
 assert.equal(await page.isChecked('#conflict-0 input[value="current"]'),true,'default keeps this browser’s version (no newest-wins)');
 assert.equal(await raw(page),before,'preview changes nothing');
 const r=await confirmRestore(page,{conflicts:{0:'backup'}});assert.match(r.status,/지워진 탐험은 없어요/);
 const after=JSON.parse(await raw(page));
 assert.deepEqual(after.lessons.map(l=>[l.id,l.drafts[0].text]),[['A','파일 속 예전 설명 A'],['B','내가 쓴 설명 B'],['C','파일에만 있는 설명 C']]);
 assert.deepEqual(after.lessons[1],SEED.lessons[1]);assert.equal(after.active,'A');
 await page.waitForSelector('#undoRestore');assert.equal(await page.getAttribute('#recoveryState','data-state'),'applied');
 await page.click('#undoRestore');await page.waitForFunction(()=>document.querySelector('#recoveryState')?.dataset.state==='completed');
 assert.equal(await raw(page),before,'byte-identical to before the restore');
 await closeSettings(page);assert.deepEqual(t.dialogs,[]);assert.deepEqual(t.errors,[]);await t.ctx.close();
});

test('restore refused for tampered, corrupt, newer-version and duplicate-id files; records byte-identical',async()=>{
 const t=await open(),{page}=t;const before=await raw(page);
 const good=JSON.parse(fs.readFileSync(await fileOf('g.json',[lesson('C','c')]),'utf8'));
 const cases=[['tampered.json',JSON.stringify({...good,lessons:[lesson('C','몰래 바꾼 내용')]}),/백업을 만들 때와 달라요/],
  ['broken.json','{"format":"curiven-v01","lessons":[',/JSON 파일로 읽을 수 없어요/],
  ['newer.json',JSON.stringify({...good,backup:{...good.backup,version:9}}),/새 버전에서 만든 백업/],
  ['dup.json',JSON.stringify({format:'curiven-v01',lessons:[lesson('X','1'),lesson('X','2')]}),/같은 ID를 가진 탐험/],
  ['empty.json','',/빈 파일/]];
 for(const [name,body,msg] of cases){const f=path.join(TMP,name);fs.writeFileSync(f,body);
  await preview(page,f);assert.match(await page.textContent('#restoreBlocked'),msg,name);assert.equal(await page.$('#restoreConfirm'),null,name);
  assert.equal(await raw(page),before,name)}
 assert.equal(await page.evaluate(k=>localStorage.getItem(k),B.RP_KEY),null,'no recovery point for refused files');
 assert.deepEqual(t.errors,[]);await t.ctx.close();
});

test('save failure mid-restore and concurrent change: original records byte-identical, learner told',async()=>{
 const t=await open(),{page}=t;const before=await raw(page);
 const f=await fileOf('add.json',[lesson('C','c')]);
 // 1) The browser refuses the records write (quota): recovery point written, records untouched.
 await preview(page,f);
 await page.evaluate(k=>{const o=Storage.prototype.setItem;window.__restoreSetItem=o;Storage.prototype.setItem=function(key,v){if(key===k){const e=new DOMException('full','QuotaExceededError');throw e}return o.call(this,key,v)}},LESSONS_KEY);
 let r=await confirmRestore(page);assert.match(r.status,/복원하지 않았어요: 브라우저가 저장을 거부했어요.*지금 기록은 바뀌지 않았어요/);
 await page.evaluate(()=>{Storage.prototype.setItem=window.__restoreSetItem});
 assert.equal(await raw(page),before);
 // 2) No room even for the recovery point: nothing is attempted.
 await preview(page,f);
 await page.evaluate(k=>{const o=window.__restoreSetItem;Storage.prototype.setItem=function(key,v){if(key===k)throw new DOMException('full','QuotaExceededError');return o.call(this,key,v)}},B.RP_KEY);
 r=await confirmRestore(page);assert.match(r.status,/복구 지점을 만들 수 없었어요/);
 await page.evaluate(()=>{Storage.prototype.setItem=window.__restoreSetItem});assert.equal(await raw(page),before);
 // 3) Another tab writes between preview and confirm: the other tab's data wins, restore does not run.
 await preview(page,f);
 const other=JSON.stringify({lessons:[...SEED.lessons,lesson('T','다른 탭에서 쓴 설명')],active:'A',rev:9});
 await page.evaluate(([k,v])=>localStorage.setItem(k,v),[LESSONS_KEY,other]);
 r=await confirmRestore(page);assert.match(r.status,/준비하는 동안 기록이 바뀌었어요.*지금 기록은 바뀌지 않았어요/);
 assert.equal(await raw(page),other);
 assert.deepEqual(t.errors,[]);await t.ctx.close();
});

test('browser closed right after a restore: reopening still offers an exact undo',async()=>{
 const t=await open(),{page}=t;const before=await raw(page);
 await preview(page,await fileOf('c.json',[lesson('C','c')]));await confirmRestore(page);
 const p2=await t.ctx.newPage();await page.close();
 await p2.goto(URL);await p2.waitForFunction(()=>!!window.CuriBackup);
 await openSettings(p2,'data');await p2.waitForSelector('#undoRestore');
 assert.match(await p2.textContent('#recoverySection'),/복원 직전의 상태예요: 탐험 2개/);
 await p2.click('#undoRestore');await p2.waitForFunction(()=>document.querySelector('#recoveryState')?.dataset.state==='completed');
 assert.equal(await raw(p2),before);assert.deepEqual(t.errors,[]);await t.ctx.close();
});

test('undo fails half-way (profile write refused): partial state shown, retry finishes, new restore waits',async()=>{
 const t=await open(),{page}=t;const before=await raw(page),prof=()=>page.evaluate(k=>localStorage.getItem(k),PROFILE_KEY);const profBefore=await prof();
 const f=await fileOf('p.json',[lesson('C','c')],{profile:{version:1,interests:['천체 관측'],createdAt:2,updatedAt:2}});
 await preview(page,f);await confirmRestore(page,{takeProfile:true});assert.match(await prof(),/천체 관측/);const profAfter=await prof();
 await page.waitForSelector('#undoRestore');
 await page.evaluate(k=>{const o=Storage.prototype.setItem,r=Storage.prototype.removeItem;window.__o=[o,r];
  Storage.prototype.setItem=function(key,v){if(key===k)throw new DOMException('full','QuotaExceededError');return o.call(this,key,v)};
  Storage.prototype.removeItem=function(key){if(key===k)throw new DOMException('full','QuotaExceededError');return r.call(this,key)}},PROFILE_KEY);
 await page.click('#undoRestore');await page.waitForSelector('#retryUndo');
 assert.equal(await page.getAttribute('#dataStatus','class'),'msg','not shown as success');
 assert.match(await page.textContent('#dataStatus'),/학습 기록은 복원 전으로 되돌렸지만 프로필은 아직 되돌리지 못했어요/);
 assert.equal(await page.getAttribute('#recoveryState','data-state'),'retry_required');
 assert.match(await page.textContent('#recoveryKeys'),/학습 기록: 되돌림 · 프로필: 다시 시도 필요/);
 assert.equal(await raw(page),before);assert.equal(await prof(),profAfter);
 assert.ok(await page.evaluate(k=>!!localStorage.getItem(k),B.RP_KEY),'recovery point kept');
 // A new restore would replace the recovery point: refused until the undo is finished.
 await importFile(page,f);await page.waitForFunction(()=>/새 복원을 시작하지 않았어요. 이전 되돌리기가 끝나지 않았어요/.test(document.querySelector('#dataStatus')?.textContent||''));
 assert.equal(await page.$('#restoreConfirm'),null);assert.equal(await raw(page),before);
 // Still pending after a reload (state comes from storage), then the retry finishes.
 await page.evaluate(()=>{[Storage.prototype.setItem,Storage.prototype.removeItem]=window.__o});
 await page.reload();await page.waitForFunction(()=>!!window.CuriBackup);await openSettings(page,'data');
 await page.waitForSelector('#retryUndo');await page.click('#retryUndo');
 await page.waitForFunction(()=>document.querySelector('#recoveryState')?.dataset.state==='completed');
 assert.match(await page.textContent('#dataStatus'),/복원 전 상태로 되돌렸어요/);
 assert.equal(await raw(page),before);assert.equal(await prof(),profBefore);
 assert.deepEqual(t.errors,[]);await t.ctx.close();
});

/* ---------- Critical corrections in real Chromium tabs (P1-A concurrency, P1-C pending points, P1-D rendering) ---------- */
const poll={polling:100,timeout:20000};
const until=(page,fn,arg)=>page.waitForFunction(fn,arg,poll);
const ids=raw=>JSON.parse(raw).lessons.map(l=>l.id);
/** Tab A (writer) restores C; returns the context, A and the bytes before/after. */
async function restoredTab({profile=null}={}){
 const t=await open(),a=t.page;const before=await raw(a);
 const b=await B.buildBackup({data:{lessons:[lesson('C','c')],active:'C'},profile:profile||PROFILE,profileVersion:1});
 const r=await a.evaluate(async([text,take])=>{await previewRestore(new File([text],'r.json'));return commitRestore({},{takeProfile:take})},[b.text,!!profile]);
 assert.equal(r.ok,true);return {t,a,before,after:await raw(a)};
}
/** Pause tab A's next undo right after it has read and verified storage (4th SHA-256: point ×3, stored records ×1). */
const pauseUndo=a=>a.evaluate(()=>{const d=crypto.subtle.digest.bind(crypto.subtle);let n=0;window.__release=null;
 crypto.subtle.digest=async(...x)=>{const r=await d(...x);if(++n===4)await new Promise(ok=>{window.__release=ok});return r}});
async function takeOver(t){const b=await t.ctx.newPage();await b.goto(URL);await until(b,()=>typeof access!=='undefined'&&access==='reader');
 await b.evaluate(()=>claim(true));await until(b,()=>access==='writer');return b}
const bSaves=b=>b.evaluate(()=>{data.lessons.push({...data.lessons[0],id:'NEW-B',topic:'다른 탭의 새 기록'});return persist()});

test('C1–C2: another tab takes over and saves while an undo is between its check and its write — nothing is lost',async()=>{
 const {t,a,after}=await restoredTab();
 await pauseUndo(a);const undoP=a.evaluate(()=>undoRestore());await until(a,()=>!!window.__release);
 const b=await takeOver(t);   // waits for A's write gate: A has already stopped being the writer
 assert.equal(await a.evaluate(()=>access),'reader');
 assert.equal(await bSaves(b),true);const bRaw=await raw(b);
 await a.evaluate(()=>window.__release());const r=await undoP;
 assert.equal(r.ok,false);assert.equal(r.reason,'lock_lost','A stops instead of writing on its old check');
 assert.equal(await raw(b),bRaw,'B’s save survives');assert.deepEqual(ids(bRaw),['A','B','C','NEW-B']);assert.notEqual(bRaw,after);
 assert.deepEqual(t.errors,[]);await t.ctx.close();
});

test('C2: undo and an ordinary save in another tab, started together (repeated) — never a silent loss',async()=>{
 for(let i=0;i<4;i++){
  const {t,a}=await restoredTab();
  const b=await t.ctx.newPage();await b.goto(URL);await until(b,()=>access==='reader');
  const [r,saved]=await Promise.all([a.evaluate(()=>undoRestore()),b.evaluate(async()=>{await claim(true);data.lessons.push({...data.lessons[0],id:'NEW-B'});return persist()})]);
  const fin=await raw(b);
  assert.equal(saved,true,`run ${i}`);assert.ok(ids(fin).includes('NEW-B'),`run ${i}: B’s save kept`);
  if(r.ok)assert.ok(!ids(fin).includes('C'),`run ${i}: a completed undo is not overwritten afterwards`);
  else assert.ok(ids(fin).includes('C'),`run ${i}: an interrupted undo wrote nothing`);
  assert.deepEqual(t.errors,[]);await t.ctx.close();
 }
});

test('C3: profile changed in another tab while an undo is paused — that profile is kept',async()=>{
 const {t,a,before}=await restoredTab({profile:{version:1,interests:['천체 관측'],createdAt:2,updatedAt:2}});
 await pauseUndo(a);const undoP=a.evaluate(()=>undoRestore());await until(a,()=>!!window.__release);
 const b=await takeOver(t);
 assert.equal(await b.evaluate(()=>saveProfile({...profile,interests:['다른 탭의 관심사']})),'ok');const bProf=await b.evaluate(k=>localStorage.getItem(k),PROFILE_KEY);
 await a.evaluate(()=>window.__release());const r=await undoP;assert.equal(r.reason,'lock_lost');
 // B (now the writer) undoes: records go back, the profile B saved is left alone.
 const u=await b.evaluate(()=>undoRestore());assert.equal(u.outcome,'partial_conflict');
 assert.equal(await raw(b),before);assert.equal(await b.evaluate(k=>localStorage.getItem(k),PROFILE_KEY),bProf);
 assert.deepEqual(t.errors,[]);await t.ctx.close();
});

test('C4: undo from two tabs — the reader is refused, a takeover mid-undo runs it exactly once',async()=>{
 const {t,a,before}=await restoredTab();
 const r0=await t.ctx.newPage();await r0.goto(URL);await until(r0,()=>access==='reader');
 const ro=await r0.evaluate(()=>undoRestore());assert.equal(ro.ok,false);assert.equal(await raw(r0),await raw(a),'reader wrote nothing');await r0.close();
 await pauseUndo(a);const undoP=a.evaluate(()=>undoRestore());await until(a,()=>!!window.__release);
 const b=await takeOver(t);const u=await b.evaluate(()=>undoRestore());assert.equal(u.outcome,'completed');
 await a.evaluate(()=>window.__release());const r=await undoP;assert.equal(r.reason,'lock_lost');
 assert.equal(await raw(b),before);assert.equal(await b.evaluate(()=>CuriBackup.recoveryState(localStorage,'curiven-profile-v1').then(s=>s.state)),'completed');
 assert.deepEqual(t.errors,[]);await t.ctx.close();
});

test('C5: write gate cannot be obtained — the tab stays read-only and refuses to restore',async()=>{
 const ctx=await browser.newContext();
 await ctx.addInitScript(`localStorage.setItem('${LESSONS_KEY}',${JSON.stringify(JSON.stringify(SEED))});localStorage.setItem('${PROFILE_KEY}',${JSON.stringify(JSON.stringify(PROFILE))});
  const req=navigator.locks.request.bind(navigator.locks);navigator.locks.request=(name,...r)=>name==='curiven-write-gate'?Promise.reject(new DOMException('denied','AbortError')):req(name,...r);`);
 const page=await ctx.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/status',r=>r.fulfill({json:{online:false,model:'',installed:[]}}));
 await page.goto(URL);await until(page,()=>!!document.querySelector('#handoverNote'));
 assert.match(await page.textContent('#handoverNote'),/잠금을 얻지 못해/);const before=await raw(page);
 const err=await page.evaluate(async t=>{try{await previewRestore(new File([t],'x.json'));return null}catch(e){return e.message}},(await B.buildBackup({data:{lessons:[lesson('C','c')]},profile:null})).text);
 assert.match(err,/읽기 전용|쓸 수 없|Web Locks/);assert.equal(await page.evaluate(()=>persist()),false);assert.equal(await raw(page),before);
 assert.deepEqual(errors,[]);await ctx.close();
});

test('C6–C7: the writing tab is closed mid-undo; the next tab re-judges and the retry finishes',async()=>{
 const {t,a,before}=await restoredTab();
 await pauseUndo(a);a.evaluate(()=>undoRestore()).catch(()=>{});await until(a,()=>!!window.__release);
 const b=await t.ctx.newPage();await b.goto(URL);await until(b,()=>access==='reader');
 await a.close();   // tab closed while holding both locks (not a whole-browser or OS-level crash)
 await until(b,()=>access==='writer');
 assert.equal(await b.evaluate(()=>CuriBackup.recoveryState(localStorage,'curiven-profile-v1').then(s=>s.state)),'applied');
 const u=await b.evaluate(()=>undoRestore());assert.equal(u.outcome,'completed');assert.equal(await raw(b),before);
 assert.deepEqual(t.errors,[]);await t.ctx.close();
});

test('P1-C: changed, damaged and pending recovery points block a new restore (preview and commit); download keeps the point',async()=>{
 const {t,a}=await restoredTab();await a.evaluate(()=>{data.lessons[0]={...data.lessons[0],topic:'복원 뒤 고친 주제'};return persist()});   // a pre-restore record edited → point not contained
 const pt=await a.evaluate(k=>localStorage.getItem(k),B.RP_KEY);const f=await fileOf('n.json',[lesson('N','n')]);
 await importFile(a,f);await until(a,()=>/새 복원을 시작하지 않았어요/.test(document.querySelector('#dataStatus')?.textContent||''));
 assert.match(await a.textContent('#dataStatus'),/복구 지점에 복원 전 기록이 남아 있어요/);assert.equal(await a.$('#restoreConfirm'),null);
 assert.equal(await a.getAttribute('#recoveryState','data-state'),'changed');
 const [dl]=await Promise.all([a.waitForEvent('download'),a.click('#downloadRecovery')]);assert.equal((await B.inspect(fs.readFileSync(await dl.path(),'utf8'))).status,'ok');
 assert.equal(await a.evaluate(k=>localStorage.getItem(k),B.RP_KEY),pt,'point kept after download');
 // The commit path refuses too, even if a preview was prepared before the point became pending.
 const c=await a.evaluate(async([k,pk])=>{const st=localStorage.getItem('curiven-v01-personal');return CuriBackup.commit(localStorage,{baseRaw:st,next:{lessons:[],active:null},profileKey:pk,guard:()=>true})},[B.RP_KEY,PROFILE_KEY]);
 assert.equal(c.reason,'point_pending');assert.equal(await a.evaluate(k=>localStorage.getItem(k),B.RP_KEY),pt);
 // Damaged point: unverified raw copy offered; still blocks; nothing rewritten.
 await a.evaluate(k=>{const p=JSON.parse(localStorage.getItem(k));p.recordsRaw=null;localStorage.setItem(k,JSON.stringify(p))},B.RP_KEY);const bad=await a.evaluate(k=>localStorage.getItem(k),B.RP_KEY),rec=await raw(a);
 await closeSettings(a);await openSettings(a,'data');await a.waitForSelector('#recoveryState[data-state="corrupt"]');
 assert.match(await a.textContent('#downloadRecovery'),/원본 그대로/);
 await importFile(a,f);await until(a,()=>/손상됐거나 확인할 수 없어/.test(document.querySelector('#dataStatus')?.textContent||''));
 assert.equal(await raw(a),rec);assert.equal(await a.evaluate(k=>localStorage.getItem(k),B.RP_KEY),bad);
 // Removed explicitly → a new restore works again.
 await a.click('#clearRecovery');await a.waitForSelector('#dataStatus.saved');
 await importFile(a,f);await confirmRestore(a);assert.ok(ids(await raw(a)).includes('N'));
 assert.deepEqual(t.errors,[]);await t.ctx.close();
});

test('P1-D: unrenderable records refused; damaged stored record shows a card, not a blank page; valid restore renders after reload',async()=>{
 const t=await open(),{page}=t;const before=await raw(page);
 const b=await B.buildBackup({data:{lessons:[lesson('X','x',{stage:1,lesson:null})],active:'X'},profile:null});const f=path.join(TMP,'unrenderable.json');fs.writeFileSync(f,b.text);
 await importFile(page,f);await page.waitForSelector('#restoreBlocked');assert.match(await page.textContent('#restoreBlocked'),/화면에 표시할 수 없는 탐험/);assert.equal(await raw(page),before);
 // A damaged record already in storage (not via restore): the page explains instead of going blank, and changes nothing.
 const ctx=await browser.newContext();const broken=JSON.stringify({lessons:[lesson('D','d',{stage:1,lesson:null})],active:'D'});
 await ctx.addInitScript(`if(!localStorage.getItem('x')){localStorage.setItem('${LESSONS_KEY}',${JSON.stringify(broken)});localStorage.setItem('${PROFILE_KEY}',${JSON.stringify(JSON.stringify(PROFILE))});localStorage.setItem('x','1')}`);
 const p2=await ctx.newPage(),errs=[];p2.on('pageerror',e=>errs.push(e.message));await p2.route('**/api/status',r=>r.fulfill({json:{online:false,model:'',installed:[]}}));
 await p2.goto(URL);await p2.waitForSelector('#damagedCard');assert.match(await p2.textContent('#damagedCard'),/기록은 바꾸거나 지우지 않았어요/);
 assert.equal(await p2.evaluate(k=>localStorage.getItem(k),LESSONS_KEY),broken);assert.deepEqual(errs,[]);await ctx.close();
 // A valid restore (stage 1 with material) renders, also after a reload.
 await closeSettings(page);await page.evaluate(()=>{data.active=null;return persist()});
 const g=await fileOf('ok.json',[lesson('S','s',{stage:1,maxStage:1})]);await importFile(page,g);await confirmRestore(page);await closeSettings(page);
 await page.evaluate(()=>{data.active='S';persist();render()});await page.waitForSelector('section.card.stage[data-stage="1"]');
 await page.reload();await page.waitForSelector('section.card.stage[data-stage="1"]');assert.equal(await page.$('#damagedCard'),null);
 assert.deepEqual(t.errors,[]);await t.ctx.close();
});
