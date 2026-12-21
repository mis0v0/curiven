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
 await importFile(page,f);await page.waitForFunction(()=>/되돌리기가 아직 끝나지 않았어요/.test(document.querySelector('#dataStatus')?.textContent||''));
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
