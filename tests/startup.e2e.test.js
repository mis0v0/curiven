// M2 startup write gate: a tab changes browser storage only after it holds the writer lock AND the write gate.
// Real server.py (isolated), real Chromium tabs, synthetic records only. AI endpoints are never called.
//   NODE_PATH=/some/dir/node_modules CHROME_PATH=... node --test tests/startup.e2e.test.js
'use strict';
const {isolatedEnv}=require('./isolation.js');
const test=require('node:test');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const fs=require('node:fs');const path=require('node:path');
const {chromium}=require('playwright-core');
const B=require('../backup.js');

const ROOT=path.resolve(__dirname,'..');
const PORT=String(8400+Math.floor(Math.random()*90));
const URL=`http://127.0.0.1:${PORT}/`;
const KEY='curiven-v01-personal',PKEY='curiven-profile-v1';
const SAMPLE=JSON.parse(fs.readFileSync(path.join(ROOT,'sample_cookie_lesson.json'),'utf8'));
const PROFILE={version:1,interests:['독서'],createdAt:1,updatedAt:1};
const lesson=(id,extra={})=>({id,topic:'주제 '+id,question:'질문 '+id,stage:5,maxStage:5,lesson:SAMPLE,prediction:'',scenarios:[],drafts:[{text:'설명 '+id,at:1,feedback:null}],feedback:null,events:[],createdAt:1,updatedAt:2,complete:true,...extra});
const GOOD=JSON.stringify({lessons:[lesson('A')],active:'A'});
const poll={polling:100,timeout:20000};

let srv,browser;
test.before(async()=>{
 srv=spawn('python3',[path.join(ROOT,'server.py')],{env:isolatedEnv({CURIVEN_PORT:PORT}),stdio:['ignore','pipe','inherit']});
 await new Promise((ok,bad)=>{srv.stdout.once('data',ok);srv.once('exit',c=>bad(Error('server exited '+c)))});
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH||'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',headless:true});
});
test.after(async()=>{await browser?.close();srv?.kill()});

/** Records every storage write a page makes, with whether it held LOCK (hasLock) and GATE (releaseGate) at that moment. */
const INSTRUMENT=`(()=>{window.__w=[];const st=()=>{let lock=false,gate=false,acc='init';try{lock=hasLock;gate=!!releaseGate;acc=access}catch{}return {lock,gate,acc}};
 for(const m of ['setItem','removeItem','clear']){const o=Storage.prototype[m];Storage.prototype[m]=function(...a){window.__w.push({m,k:a[0],...st()});return o.apply(this,a)}}})();`;
/** A context seeded once (records/profile as raw strings; null = absent), then instrumented. */
async function context({records=GOOD,profile=JSON.stringify(PROFILE),extra=''}={}){
 const ctx=await browser.newContext();
 const seed=[records!=null?`localStorage.setItem('${KEY}',${JSON.stringify(records)});`:'',profile!=null?`localStorage.setItem('${PKEY}',${JSON.stringify(profile)});`:''].join('');
 await ctx.addInitScript(`if(location.pathname==='/'&&!localStorage.getItem('test-seeded')){${seed}localStorage.setItem('test-seeded','1')}`);
 await ctx.addInitScript(extra+INSTRUMENT);
 return ctx;
}
async function app(ctx,errors=[]){const p=await ctx.newPage();p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/api/status',r=>r.fulfill({json:{online:false,model:'',installed:[]}}));await p.route('**/api/ai',r=>r.fulfill({status:500,json:{ok:false}}));
 await p.goto(URL);await p.waitForFunction(()=>{try{return access!=='pending'}catch{return false}},null,poll);return p}
/** A same-origin non-app page holding the writer lock, standing in for "another tab is the writer". */
async function lockHolder(ctx){const h=await ctx.newPage();await h.goto(URL+'records.js');
 await h.evaluate(()=>new Promise(ok=>navigator.locks.request('curiven-writer',()=>{ok();return new Promise(r=>{window.__rel=r})})));return h}
const writes=p=>p.evaluate(()=>window.__w);
const unguarded=w=>w.filter(x=>!(x.lock&&x.gate));
const dump=p=>p.evaluate(()=>Object.fromEntries(Object.keys(localStorage).sort().map(k=>[k,localStorage.getItem(k)])));
const appKeys=o=>Object.fromEntries(Object.entries(o).filter(([k])=>k!=='test-seeded'));

test('1,2,6: unreadable records found while another tab holds the writer lock — diagnosed and shown, nothing written',async()=>{
 const ctx=await context({records:'not json',profile:'{broken'}),errs=[];const h=await lockHolder(ctx);
 const b=await app(ctx,errs);const before=await dump(b);
 assert.equal(await b.evaluate(()=>access),'reader');
 const t=await b.textContent('#main');assert.match(t,/학습 기록을 읽을 수 없어요. 원본은 그대로 두었어요/);assert.match(t,/프로필을 읽을 수 없어요. 원본은 그대로 두었어요/);
 await b.waitForTimeout(500);
 assert.deepEqual(await writes(b),[],'no probe, no quarantine copy, no removal');assert.deepEqual(await dump(b),before);
 assert.ok(!Object.keys(before).some(k=>k.includes('.corrupt-')));
 assert.deepEqual(errs,[]);await h.close();await ctx.close();
});

test('6b: writer lock obtained but the write gate denied — still nothing written',async()=>{
 const deny=`{const q=navigator.locks.request.bind(navigator.locks);navigator.locks.request=(n,...r)=>n==='curiven-write-gate'?Promise.reject(new DOMException('denied','AbortError')):q(n,...r)}`;
 const ctx=await context({records:'not json',extra:deny}),errs=[];const b=await app(ctx,errs);
 await b.waitForSelector('#handoverNote');assert.equal(await b.evaluate(()=>access),'reader');
 assert.deepEqual(await writes(b),[]);assert.equal(await b.evaluate(k=>localStorage.getItem(k),KEY),'not json');
 assert.deepEqual(errs,[]);await ctx.close();
});

test('7: unreadable records, writer rights obtained later — kept aside only then, by the writer',async()=>{
 const ctx=await context({records:'not json'}),errs=[];const h=await lockHolder(ctx);
 const b=await app(ctx,errs);assert.equal(await b.evaluate(()=>access),'reader');assert.deepEqual(await writes(b),[]);
 await h.evaluate(()=>window.__rel());await b.waitForFunction(()=>access==='writer',null,poll);
 const all=await dump(b),copy=Object.keys(all).find(k=>k.startsWith(KEY+'.corrupt-'));
 assert.ok(copy);assert.equal(all[copy],'not json','copy is the original');assert.equal(all[KEY],undefined,'removed only after the copy read back');
 const w=await writes(b);assert.ok(w.length>0);assert.deepEqual(unguarded(w),[],'every write held LOCK and GATE');
 assert.match(await b.textContent('#main'),/원본을 브라우저 저장소의 .* 항목에 보관했어요/);
 assert.deepEqual(errs,[]);await ctx.close();
});

test('3,4: a tab starting while another tab is the writer and keeps saving — no write, no loss, sees the latest',async()=>{
 const ctx=await context(),errs=[];const a=await app(ctx,errs);assert.equal(await a.evaluate(()=>access),'writer');
 const saving=a.evaluate(async()=>{for(let i=0;i<20;i++){data.lessons.push({...data.lessons[0],id:'SAVE-'+i});persist();await new Promise(r=>setTimeout(r,15))}});
 const b=await app(ctx,errs);await saving;
 assert.equal(await b.evaluate(()=>access),'reader');assert.deepEqual(await writes(b),[],'starting tab wrote nothing');
 const fin=JSON.parse(await a.evaluate(k=>localStorage.getItem(k),KEY));assert.equal(fin.lessons.length,21);
 await b.waitForFunction(()=>data.lessons.length===21,null,poll);
 assert.deepEqual(unguarded(await writes(a)),[]);assert.deepEqual(errs,[]);await ctx.close();
});

test('5: two tabs starting at the same time on unreadable records — one writer, one safekeeping copy',async()=>{
 const ctx=await context({records:'not json'}),errs=[];
 const [a,b]=await Promise.all([app(ctx,errs),app(ctx,errs)]);
 await a.waitForFunction(()=>access!=='pending',null,poll);await b.waitForFunction(()=>access!=='pending',null,poll);
 const roles=[await a.evaluate(()=>access),await b.evaluate(()=>access)].sort();assert.deepEqual(roles,['reader','writer']);
 const reader=roles[0]===await a.evaluate(()=>access)?a:b;
 const all=await dump(a);assert.equal(Object.keys(all).filter(k=>k.startsWith(KEY+'.corrupt-')).length,1);
 assert.deepEqual(await writes(reader),[]);assert.deepEqual(unguarded([...await writes(a),...await writes(b)]),[]);
 assert.deepEqual(errs,[]);await ctx.close();
});

test('8: browser without Web Locks — read-only, explained, storage untouched (no probe, no quarantine)',async()=>{
 const nolocks=`Object.defineProperty(Navigator.prototype,'locks',{get:()=>undefined,configurable:true});`;
 const ctx=await context({records:'not json',extra:nolocks}),errs=[];const p=await app(ctx,errs);
 assert.equal(await p.evaluate(()=>access),'reader');await p.waitForSelector('#readerCard[data-reason="no-locks"]');
 assert.match(await p.textContent('#readerCard'),/Web Locks/);
 assert.equal(await p.evaluate(()=>persist()),false);assert.equal(await p.evaluate(()=>saveProfile({version:1,interests:['x']})),'readonly');
 const err=await p.evaluate(async t=>{try{await previewRestore(new File([t],'x.json'));return null}catch(e){return e.message}},(await B.buildBackup({data:{lessons:[lesson('C')]},profile:null})).text);
 assert.ok(err);assert.deepEqual(await writes(p),[]);assert.equal(await p.evaluate(k=>localStorage.getItem(k),KEY),'not json');
 assert.deepEqual(errs,[]);await ctx.close();
});

test('9: a tab closed while starting (waiting for the lock) leaves storage and the writer untouched',async()=>{
 const ctx=await context(),errs=[];const a=await app(ctx,errs);const before=appKeys(await dump(a));
 for(let i=0;i<3;i++){const b=await ctx.newPage();b.on('pageerror',e=>errs.push(e.message));
  await b.goto(URL,{waitUntil:'commit'});await b.waitForTimeout(i*40);await b.close()}
 assert.deepEqual(appKeys(await dump(a)),before);assert.equal(await a.evaluate(()=>access),'writer');
 assert.equal(await a.evaluate(()=>{data.lessons.push({...data.lessons[0],id:'AFTER'});return persist()}),true);
 // Locks were released with the closed tabs: after the writer closes, a new tab becomes the writer.
 await a.close();const c=await app(ctx,errs);await c.waitForFunction(()=>access==='writer',null,poll);
 assert.ok((await c.evaluate(()=>data.lessons.map(l=>l.id))).includes('AFTER'));assert.deepEqual(unguarded(await writes(c)),[]);
 assert.deepEqual(errs,[]);await ctx.close();
});

test('10: reload after startup — writer again, data intact, nothing kept aside twice, no unguarded write',async()=>{
 const ctx=await context({records:'not json'}),errs=[];const a=await app(ctx,errs);await a.waitForFunction(()=>access==='writer',null,poll);
 await a.evaluate(()=>{data.lessons.push({id:'N',topic:'새 탐험',question:'q',stage:0,maxStage:0,lesson:null,drafts:[],scenarios:[],events:[],createdAt:1,updatedAt:1});return persist()});
 const before=appKeys(await dump(a));
 await a.reload();await a.waitForFunction(()=>{try{return access==='writer'}catch{return false}},null,poll);
 const after=appKeys(await dump(a));
 assert.equal(Object.keys(after).filter(k=>k.startsWith(KEY+'.corrupt-')).length,1,'still one copy');
 assert.equal(after[KEY],before[KEY]);assert.deepEqual(unguarded(await writes(a)),[]);
 assert.deepEqual(errs,[]);await ctx.close();
});

test('7b: the safekeeping copy fails (simulated full storage) — originals never replaced, even by an explicit save',async()=>{
 const full=`{const o=Storage.prototype.setItem;Storage.prototype.setItem=function(k,v){if(k.includes('.corrupt-'))throw new DOMException('full','QuotaExceededError');return o.call(this,k,v)}}`;
 const ctx=await context({records:'not json',profile:'{broken',extra:full}),errs=[];const p=await app(ctx,errs);
 assert.equal(await p.evaluate(()=>access),'writer');
 assert.equal(await p.evaluate(()=>saveProfile({version:1,interests:['x']})),'failed');
 assert.equal(await p.evaluate(()=>persist()),false);
 const all=await dump(p);assert.equal(all[KEY],'not json');assert.equal(all[PKEY],'{broken');
 assert.deepEqual(errs,[]);await ctx.close();
});

test('10b: an unreadable profile left in place is copied once, not again on every reload',async()=>{
 const ctx=await context({profile:'{broken'}),errs=[];const p=await app(ctx,errs);
 for(let i=0;i<2;i++){await p.reload();await p.waitForFunction(()=>{try{return access==='writer'}catch{return false}},null,poll)}
 const all=await dump(p);assert.equal(Object.keys(all).filter(k=>k.startsWith(PKEY+'.corrupt-')).length,1);assert.equal(all[PKEY],'{broken');
 assert.equal(await p.evaluate(()=>saveProfile({version:1,interests:['x']})),'ok','replaceable once the copy exists');
 assert.deepEqual(errs,[]);await ctx.close();
});
