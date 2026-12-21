// M2 backup / restore / recovery (backup.js). Synthetic records and an in-memory storage only.
// Run: node --test tests/backup.test.js
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const R=require('../records.js');
const B=require('../backup.js');

/** localStorage stand-in. `fail(key)` → that key's next setItem throws (quota / crash); `onSet` runs before each write. */
class Mem{
 constructor(i={}){this.m=new Map(Object.entries(i));this.failing=new Set();this.onSet=null}
 getItem(k){return this.m.has(k)?this.m.get(k):null}
 setItem(k,v){if(this.onSet)this.onSet(k,v);if(this.failing.has(k)){const e=new Error('QuotaExceededError');e.name='QuotaExceededError';throw e}this.m.set(k,String(v))}
 removeItem(k){this.m.delete(k)}
 fail(k){this.failing.add(k);return this}
}
const lesson=(id,extra={})=>({id,topic:'주제 '+id,question:'질문 '+id,stage:5,maxStage:5,lesson:null,prediction:'',scenarios:[],drafts:[{text:'내 설명 '+id,at:1,feedback:null}],feedback:null,events:[],createdAt:1,updatedAt:2,complete:true,...extra});
const PROFILE={version:1,interests:['독서'],nickname:'',meaning:'',approach:'mixed',depth:'beginner',createdAt:1,updatedAt:1};
function seeded(lessons,active=null){const s=new Mem(),w=R.writeRecords(s,{lessons,active},null);assert.ok(w.ok);return s}
async function fileOf(lessons,{active=null,profile=PROFILE}={}){return (await B.buildBackup({data:{lessons,active,rev:7},profile,profileVersion:1,now:new Date('2026-12-21T00:00:00Z')})).text}
/** Full restore pipeline as the page runs it: inspect → diff → merge → commit. */
async function restore(s,text,choices={}){
 const check=await B.inspect(text);if(check.status==='blocked')return {check};
 const rec=R.readRecords(s),d=B.diff(rec.data.lessons,check.incoming.lessons);
 if(d.blocked)return {check,diff:d};
 const m=B.merge(rec.data,d,choices,check.incoming.active);
 return {check,diff:d,merge:m,result:await B.commit(s,{baseRaw:rec.raw??null,next:m.next})};
}

test('1 backup: checksum, version, count and timestamp; content round-trips; no extra secrets',async()=>{
 const b=await B.buildBackup({data:{lessons:[lesson('a'),lesson('b')],active:'a',rev:3},profile:PROFILE,profileVersion:1,now:new Date('2026-12-21T01:02:03Z')});
 const v=JSON.parse(b.text);
 assert.deepEqual(Object.keys(v),['format','backup','profileVersion','profile','lessons','active','rev'],'old readers still find format/lessons/active');
 assert.equal(v.format,'curiven-v01');assert.equal(v.backup.version,2);assert.equal(v.backup.algorithm,'SHA-256');
 assert.equal(v.backup.lessonCount,2);assert.equal(v.backup.createdAt,'2026-12-21T01:02:03.000Z');assert.match(v.backup.sha256,/^[0-9a-f]{64}$/);
 assert.match(v.backup.note,/누가 만들었는지나 내용이 맞는지는 증명하지 않아요/,'the file itself says what a checksum does not prove');
 assert.equal(b.bytes,Buffer.byteLength(b.text));
 const c=await B.inspect(b.text);assert.equal(c.status,'ok');assert.equal(c.checksum,'ok');
 assert.deepEqual(c.incoming.lessons,[lesson('a'),lesson('b')]);assert.equal(c.incoming.active,'a');assert.deepEqual(c.incoming.profile,PROFILE);
 for(const k of ['token','csrf','apiKey','Authorization'])assert.ok(!b.text.includes(k),k);
});

test('2 restore into empty storage adds everything, verified, with a recovery point',async()=>{
 const s=new Mem(),r=await restore(s,await fileOf([lesson('a'),lesson('b')],{active:'b'}));
 assert.equal(r.result.ok,true);assert.equal(r.merge.added,2);
 const after=R.readRecords(s);assert.deepEqual(after.data.lessons,[lesson('a'),lesson('b')]);
 assert.equal(after.data.active,'b','nothing was open → the file’s open exploration opens');
 const st=await B.recoveryState(s);assert.equal(st.state,'applied');assert.equal(st.point.recordsRaw,null);assert.equal(st.point.lessonsBefore,0);
});

test('3 checksum mismatch: blocked, storage byte-identical',async()=>{
 const s=seeded([lesson('a')]),before=s.getItem(R.KEY);
 const v=JSON.parse(await fileOf([lesson('a'),lesson('b')]));v.lessons[1].drafts[0].text='바뀐 설명';
 const r=await restore(s,JSON.stringify(v));
 assert.equal(r.check.status,'blocked');assert.equal(r.check.checksum,'mismatch');assert.match(r.check.problems[0].message,/백업을 만들 때와 달라요/);
 assert.equal(s.getItem(R.KEY),before);assert.equal(s.getItem(B.RP_KEY),null);
 // Editing the metadata instead (count) is caught too.
 const w=JSON.parse(await fileOf([lesson('a')]));w.backup.lessonCount=5;assert.equal((await B.inspect(JSON.stringify(w))).problems[0].code,'count');
});

test('4 damaged JSON / not a backup: blocked without touching storage',async()=>{
 const s=seeded([lesson('a')]),before=s.getItem(R.KEY);
 const good=await fileOf([lesson('a')]);
 for(const [text,code] of [[good.slice(0,good.length/2),'json'],['[1,2]','shape'],['{"format":"other","lessons":[]}','format'],['{"format":"curiven-v01"}','lessons'],['"text"','shape']]){
  const c=await B.inspect(text);assert.equal(c.status,'blocked');assert.equal(c.problems[0].code,code,text.slice(0,30))}
 assert.equal(s.getItem(R.KEY),before);
});

test('5 unsupported (newer) backup version and malformed metadata are refused',async()=>{
 const v=JSON.parse(await fileOf([lesson('a')]));
 assert.equal((await B.inspect(JSON.stringify({...v,backup:{...v.backup,version:3}}))).problems[0].code,'version');
 assert.equal((await B.inspect(JSON.stringify({...v,backup:{...v.backup,version:'2'}}))).problems[0].code,'meta');
 assert.equal((await B.inspect(JSON.stringify({...v,backup:{...v.backup,sha256:'abc'}}))).problems[0].code,'meta');
 assert.equal((await B.inspect(JSON.stringify({...v,backup:null}))).problems[0].code,'meta');
});

test('6 duplicate ids inside the file, or ambiguous ids in this browser: blocked',async()=>{
 const c=await B.inspect(await fileOf([lesson('a'),lesson('a',{topic:'다른'})]));
 assert.equal(c.status,'blocked');assert.equal(c.problems[0].code,'duplicate');
 for(const bad of [[{topic:'x'}],[{id:''}],[{id:42}],['text'],[null],[{id:'x'.repeat(201)}]])
  assert.equal((await B.inspect(JSON.stringify({format:'curiven-v01',lessons:bad}))).status,'blocked',JSON.stringify(bad).slice(0,30));
 const s=new Mem({[R.KEY]:JSON.stringify({lessons:[lesson('a'),lesson('a',{topic:'둘째'})],active:null})}),before=s.getItem(R.KEY);
 const r=await restore(s,await fileOf([lesson('a',{topic:'파일'})]));
 assert.match(r.diff.blocked,/ID가 같은 탐험이 둘 이상/);assert.equal(s.getItem(R.KEY),before);
});

test('7 same id, different content: conflict; current kept by default; file version only when chosen',async()=>{
 const mine=lesson('a',{drafts:[{text:'최근에 고쳐 쓴 내 설명',at:5,feedback:null}],updatedAt:1});   // older timestamp on purpose
 const theirs=lesson('a',{updatedAt:999});
 let s=seeded([mine]);let r=await restore(s,await fileOf([theirs]));
 assert.equal(r.diff.conflicts.length,1);assert.equal(r.merge.added,0);assert.deepEqual(r.merge.replaced,[]);
 assert.deepEqual(R.readRecords(s).data.lessons,[mine],'a newer timestamp in the file does not win by itself');
 s=seeded([mine]);r=await restore(s,await fileOf([theirs]),{a:'backup'});
 assert.deepEqual(r.merge.replaced,['a']);assert.deepEqual(R.readRecords(s).data.lessons,[theirs]);
 const st=await B.recoveryState(s);assert.equal(st.state,'applied');assert.deepEqual(JSON.parse(st.point.recordsRaw).lessons,[mine],'replaced version is in the recovery point');
});

test('8 records only in this browser are kept; unknown fields survive untouched',async()=>{
 const own=lesson('mine',{futureField:{nested:[1,'two']}});const s=seeded([own]);
 const r=await restore(s,await fileOf([lesson('a',{fromLaterVersion:true})]));
 assert.equal(r.result.ok,true);const ls=R.readRecords(s).data.lessons;
 assert.deepEqual(ls.map(l=>l.id),['mine','a']);assert.deepEqual(ls[0],own);assert.equal(ls[1].fromLaterVersion,true);
});

test('9 an older backup never deletes newer work',async()=>{
 const old=[lesson('a')];const now=[lesson('a'),lesson('b'),lesson('c')];
 const s=seeded(now);const r=await restore(s,await fileOf(old));
 assert.equal(r.diff.same.length,1);assert.equal(r.diff.kept.length,2);assert.equal(r.merge.added,0);
 assert.deepEqual(R.readRecords(s).data.lessons,now,'nothing removed');
 const o=seeded([lesson('x')],'x');await restore(o,await fileOf([lesson('y')],{active:'y'}));assert.equal(R.readRecords(o).data.active,'x','an open exploration stays open');
});

test('10 write fails during restore (quota): current data byte-identical, reported',async()=>{
 const s=seeded([lesson('a')]),before=s.getItem(R.KEY);s.fail(R.KEY);
 const r=await restore(s,await fileOf([lesson('b')]));
 assert.equal(r.result.ok,false);assert.equal(r.result.reason,'write_failed');assert.equal(s.getItem(R.KEY),before);
 assert.equal((await B.recoveryState(s)).state,'not_applied','the recovery point shows the restore did not happen');
 // No room for the recovery point → nothing is written at all.
 const t=seeded([lesson('a')]),tb=t.getItem(R.KEY);t.fail(B.RP_KEY);
 const q=await restore(t,await fileOf([lesson('b')]));assert.equal(q.result.reason,'no_space');assert.equal(t.getItem(R.KEY),tb);
});

test('11 browser closed mid-restore (state after the recovery point, before/after the write) is recoverable',async()=>{
 // Closed before the records write: same stored state as a failed write.
 const s=seeded([lesson('a')]),before=s.getItem(R.KEY);
 const crash=Object.assign(Object.create(Mem.prototype),s);crash.m=s.m;crash.failing=new Set([R.KEY]);crash.onSet=null;
 await restore(crash,await fileOf([lesson('b')]));
 assert.equal(s.getItem(R.KEY),before);assert.equal((await B.recoveryState(s)).state,'not_applied');
 // Closed right after the write (before anything else ran): undo puts the exact old bytes back.
 const t=seeded([lesson('a')]),tb=t.getItem(R.KEY);await restore(t,await fileOf([lesson('b')]));
 assert.equal((await B.recoveryState(t)).state,'applied');
 const u=await B.undo(t,'profile-key');assert.equal(u.ok,true);assert.equal(t.getItem(R.KEY),tb,'byte-identical');
});

test('12 concurrent save between preview and commit: nothing written',async()=>{
 const s=seeded([lesson('a')]);const check=await B.inspect(await fileOf([lesson('b')]));
 const rec=R.readRecords(s),d=B.diff(rec.data.lessons,check.incoming.lessons),m=B.merge(rec.data,d);
 const other=R.writeRecords(s,{lessons:[lesson('a'),lesson('typed-meanwhile')],active:null},rec.raw);assert.ok(other.ok);
 const r=await B.commit(s,{baseRaw:rec.raw,next:m.next});
 assert.equal(r.ok,false);assert.equal(r.reason,'changed');assert.equal(s.getItem(R.KEY),other.raw,'the other save survives');assert.equal(s.getItem(B.RP_KEY),null);
 // A write landing between the recovery point and the records write is caught by the compare-and-swap.
 const t=seeded([lesson('a')]),tr=R.readRecords(t),tm=B.merge(tr.data,B.diff(tr.data.lessons,check.incoming.lessons));
 t.onSet=k=>{if(k===B.RP_KEY){t.onSet=null;t.m.set(R.KEY,JSON.stringify({lessons:[lesson('x')],active:null}))}};
 const q=await B.commit(t,{baseRaw:tr.raw,next:tm.next});assert.equal(q.reason,'changed');assert.deepEqual(JSON.parse(t.getItem(R.KEY)).lessons,[lesson('x')]);
});

test('13 empty file and empty backup',async()=>{
 for(const t of ['','   \n'])assert.equal((await B.inspect(t)).problems[0].code,'empty');
 const s=seeded([lesson('a')]),before=s.getItem(R.KEY);
 const r=await restore(s,await fileOf([]));assert.equal(r.check.status,'ok');assert.equal(r.merge.added,0);
 assert.deepEqual(R.readRecords(s).data.lessons,[lesson('a')]);assert.notEqual(s.getItem(R.KEY),undefined);
 assert.deepEqual(JSON.parse(before).lessons,R.readRecords(s).data.lessons);
});

test('14 large backup (3,000 explorations) round-trips; limits are enforced',async()=>{
 const many=Array.from({length:3000},(_,i)=>lesson('L'+i,{drafts:[{text:'설명 '.repeat(40)+i,at:i,feedback:null}]}));
 const t0=Date.now(),text=await fileOf(many),s=new Mem(),r=await restore(s,text);
 assert.equal(r.result.ok,true);assert.equal(R.readRecords(s).data.lessons.length,3000);assert.ok(Date.now()-t0<20000,'fast enough');
 assert.equal((await B.inspect(JSON.stringify({format:'curiven-v01',lessons:Array.from({length:B.LIMITS.lessons+1},(_,i)=>({id:'x'+i}))}))).problems[0].code,'too_many');
 assert.equal((await B.inspect(' '.repeat(B.LIMITS.fileBytes+1))).problems[0].code,'too_large');
 const deep='{"format":"curiven-v01","lessons":[{"id":"d","x":'+'['.repeat(400)+']'.repeat(400)+'}]}';
 assert.equal((await B.inspect(deep)).problems[0].code,'too_deep');
});

test('15 after restore: count and content verified; undo is exact; changed-since blocks undo',async()=>{
 const mine=[lesson('a'),lesson('b')];const s=seeded(mine),before=s.getItem(R.KEY);
 const r=await restore(s,await fileOf([lesson('b',{topic:'파일 버전'}),lesson('c')]),{b:'backup'});
 assert.equal(r.result.ok,true);const ls=R.readRecords(s).data.lessons;
 assert.deepEqual(ls.map(l=>[l.id,l.topic]),[['a','주제 a'],['b','파일 버전'],['c','주제 c']]);
 assert.equal(r.result.point.lessonsBefore,2);assert.equal(r.result.point.lessonsAfter,3);
 // The learner keeps working → undo must refuse (it would drop that work); the point can still be downloaded.
 const w=R.writeRecords(s,{...R.readRecords(s).data,lessons:[...ls,lesson('d')]},s.getItem(R.KEY));assert.ok(w.ok);
 assert.equal((await B.recoveryState(s)).state,'changed');assert.equal((await B.undo(s,'p')).ok,false);assert.equal(s.getItem(R.KEY),w.raw);
 const file=await B.pointBackup(B.readPoint(s).point,1);const c=await B.inspect(file.text);
 assert.equal(c.status,'ok');assert.deepEqual(c.incoming.lessons,mine,'recovery point = the pre-restore records');
 // Merging the recovery point back in keeps the later work and adds nothing destructive.
 const back=await restore(s,file.text);assert.equal(back.merge.added,0);assert.ok(R.readRecords(s).data.lessons.some(l=>l.id==='d'));
 assert.notEqual(s.getItem(R.KEY),before);
});

test('verification failure after the write rolls the old bytes back',async()=>{
 const s=seeded([lesson('a')]),before=s.getItem(R.KEY);
 const rec=R.readRecords(s),d=B.diff(rec.data.lessons,[lesson('b')]),m=B.merge(rec.data,d);
 // A storage that silently stores something else (truncation) for the records key.
 const real=s.setItem.bind(s);let first=true;s.setItem=(k,v)=>{if(k===R.KEY&&first){first=false;return real(k,String(v).slice(0,20))}return real(k,v)};
 const r=await B.commit(s,{baseRaw:rec.raw,next:m.next});
 assert.equal(r.ok,false);assert.equal(r.reason,'verify_failed');assert.equal(r.rolledBack,true);assert.equal(s.getItem(R.KEY),before);
});

test('legacy backups without a checksum are accepted with a warning; undo restores the old profile only if unchanged since',async()=>{
 const legacy=JSON.stringify({format:'curiven-v01',profileVersion:1,profile:PROFILE,lessons:[lesson('a')],active:'a',rev:4});
 const c=await B.inspect(legacy);assert.equal(c.status,'legacy');assert.equal(c.checksum,'absent');assert.match(c.warnings[0],/무결성 정보/);
 const s=seeded([lesson('z')]);s.setItem('profile-key','{"old":true}');
 const rec=R.readRecords(s),m=B.merge(rec.data,B.diff(rec.data.lessons,c.incoming.lessons));
 const r=await B.commit(s,{baseRaw:rec.raw,next:m.next,profileRaw:s.getItem('profile-key'),profileChanges:true});assert.ok(r.ok);
 s.setItem('profile-key','{"new":true}');assert.ok(B.notePointProfile(s,'{"new":true}'));
 const u=await B.undo(s,'profile-key');assert.equal(u.ok,true);assert.equal(u.outcome,'completed');assert.equal(s.getItem('profile-key'),'{"old":true}');
 // Same again, but the learner edits the profile after the restore: undo returns the records and keeps that edit.
 const t=seeded([lesson('z')]);t.setItem('profile-key','{"old":true}');const tr=R.readRecords(t),tb=tr.raw;
 assert.ok((await B.commit(t,{baseRaw:tb,next:B.merge(tr.data,B.diff(tr.data.lessons,c.incoming.lessons)).next,profileRaw:'{"old":true}',profileChanges:true})).ok);
 t.setItem('profile-key','{"new":true}');B.notePointProfile(t,'{"new":true}');t.setItem('profile-key','{"edited later":true}');
 const v=await B.undo(t,'profile-key');assert.equal(v.ok,false,'a partial undo is not reported as success');assert.equal(v.outcome,'partial_conflict');
 assert.equal(t.getItem('profile-key'),'{"edited later":true}');assert.equal(t.getItem(R.KEY),tb);
});

test('hostile content: __proto__ keys stay data, scripts stay text, no prototype pollution',async()=>{
 const text='{"format":"curiven-v01","__proto__":{"polluted":1},"lessons":[{"id":"p","__proto__":{"polluted":2},"topic":"<img src=x onerror=alert(1)>","constructor":{"prototype":{"polluted":3}}}]}';
 const c=await B.inspect(text);assert.equal(c.status,'legacy');
 const s=new Mem(),rec=R.readRecords(s),m=B.merge(rec.data,B.diff(rec.data.lessons,c.incoming.lessons));
 assert.ok((await B.commit(s,{baseRaw:null,next:m.next})).ok);
 assert.equal(({}).polluted,undefined);assert.equal(Object.prototype.polluted,undefined);
 const stored=R.readRecords(s).data.lessons[0];assert.equal(stored.topic,'<img src=x onerror=alert(1)>','kept verbatim as text');
 assert.ok(Object.hasOwn(stored,'__proto__'),'own data property, not a prototype');
 // Checksummed files keep the same guarantee.
 const b=await B.buildBackup({data:{lessons:[stored],active:null},profile:null});assert.equal((await B.inspect(b.text)).status,'ok');
});

test('records.js: serialize matches writeRecords; writeRaw is compare-and-swap',()=>{
 const s=seeded([lesson('a')]),base=s.getItem(R.KEY),data={lessons:[lesson('a'),lesson('b')],active:null};
 const pre=R.serialize(data,base),w=R.writeRecords(new Mem({[R.KEY]:base}),data,base);assert.equal(pre.raw,w.raw);assert.equal(pre.rev,w.rev);
 assert.equal(R.writeRaw(s,'x',base+'stale').reason,'conflict');assert.equal(s.getItem(R.KEY),base);
 assert.ok(R.writeRaw(s,null,base).ok);assert.equal(s.getItem(R.KEY),null);
});

test('last-backup note is stored separately and tolerates garbage',async()=>{
 const s=new Mem(),b=await B.buildBackup({data:{lessons:[lesson('a')],active:null},profile:null});
 B.noteBackup(s,b.meta,b.bytes);assert.deepEqual(B.lastBackup(s),{at:b.meta.createdAt,bytes:b.bytes,lessonCount:1});
 s.setItem(B.LAST_KEY,'{oops');assert.equal(B.lastBackup(s),null);assert.equal(s.getItem(R.KEY),null,'learning records untouched');
});

/* ---------- Undo partial-failure recovery (M2 correction) ---------- */
const PK='profile-key',OLD='{"version":1,"interests":["독서"]}',NEW='{"version":1,"interests":["천체 관측"]}',OTHER='{"version":1,"interests":["다른 탭"]}';
/** Storage that counts writes per key; `crashAfter` = key whose successful write "closes the browser" (every later write throws). */
class Disk extends Mem{
 constructor(){super();this.writes=new Map();this.crashAfter=null;this.dead=false}
 setItem(k,v){if(this.dead)throw Error('browser closed');super.setItem(k,v);this.writes.set(k,(this.writes.get(k)||0)+1);if(k===this.crashAfter)this.dead=true}
 removeItem(k){if(this.dead)throw Error('browser closed');if(this.failing.has(k))throw Error('QuotaExceededError');super.removeItem(k);this.writes.set(k,(this.writes.get(k)||0)+1)}
 count(k){return this.writes.get(k)||0}
}
/** A completed restore that added a record and replaced the profile (OLD → NEW). */
async function restoredWithProfile(){
 const s=new Disk();assert.ok(R.writeRecords(s,{lessons:[lesson('a')],active:'a'},null).ok);s.setItem(PK,OLD);const before=s.getItem(R.KEY);
 const rec=R.readRecords(s),m=B.merge(rec.data,B.diff(rec.data.lessons,[lesson('b')]));
 const r=await B.commit(s,{baseRaw:rec.raw,next:m.next,profileRaw:OLD,profileChanges:true});assert.ok(r.ok);
 s.setItem(PK,NEW);assert.ok(B.notePointProfile(s,NEW));
 assert.equal((await B.recoveryState(s,PK)).state,'applied');
 return {s,before,after:r.raw};
}
const state=async s=>(await B.recoveryState(s,PK));

test('U1 records undone + profile write fails: partial, not success; point kept; retry offered',async()=>{
 const {s,before}=await restoredWithProfile();s.fail(PK);
 const u=await B.undo(s,PK);
 assert.equal(u.ok,false);assert.equal(u.outcome,'partial');assert.deepEqual(u.keys,{records:'done',profile:'pending'});
 assert.equal(s.getItem(R.KEY),before,'records are back');assert.equal(s.getItem(PK),NEW,'profile unchanged, not half-written');
 assert.notEqual(s.getItem(B.RP_KEY),null,'recovery point kept');
 const st=await state(s);assert.equal(st.state,'retry_required');assert.deepEqual(st.keys,{records:'done',profile:'pending'});
});

test('U2 retry after a partial undo restores the profile',async()=>{
 const {s,before}=await restoredWithProfile();s.fail(PK);await B.undo(s,PK);s.failing.delete(PK);
 const u=await B.undo(s,PK);
 assert.equal(u.ok,true);assert.equal(u.outcome,'completed');assert.equal(s.getItem(PK),OLD);assert.equal(s.getItem(R.KEY),before);
 assert.equal((await state(s)).state,'completed');
});

test('U3 a retry never rewrites records that are already back',async()=>{
 const {s,before}=await restoredWithProfile();s.fail(PK);await B.undo(s,PK);
 const n=s.count(R.KEY);s.failing.delete(PK);const u=await B.undo(s,PK);
 assert.equal(u.wrote.records,false);assert.equal(s.count(R.KEY),n,'no records write during the retry');assert.equal(s.getItem(R.KEY),before);
});

test('U4 browser closed right after the records write: next run re-judges from storage and finishes',async()=>{
 const {s,before}=await restoredWithProfile();s.crashAfter=R.KEY;
 const u=await B.undo(s,PK);assert.equal(u.ok,false);
 s.dead=false;s.crashAfter=null;                      // reopen
 const p=B.readPoint(s).point;assert.equal(p.undo.records,undefined,'the "records done" note never got written');
 const st=await state(s);assert.equal(st.state,'retry_required');assert.deepEqual(st.keys,{records:'done',profile:'pending'});
 const n=s.count(R.KEY),v=await B.undo(s,PK);
 assert.equal(v.outcome,'completed');assert.equal(s.count(R.KEY),n);assert.equal(s.getItem(R.KEY),before);assert.equal(s.getItem(PK),OLD);
});

test('U5 profile restored but the progress note fails: still judged complete from storage',async()=>{
 const {s,before}=await restoredWithProfile();s.crashAfter=PK;
 const u=await B.undo(s,PK);assert.equal(u.outcome,'completed');assert.equal(u.ok,true);
 s.dead=false;s.crashAfter=null;
 assert.equal(B.readPoint(s).point.undo.profile,undefined,'note missing');
 assert.equal((await state(s)).state,'completed');
 const n=[s.count(R.KEY),s.count(PK)],v=await B.undo(s,PK);
 assert.equal(v.alreadyDone,true);assert.deepEqual([s.count(R.KEY),s.count(PK)],n,'nothing rewritten');
 assert.equal(s.getItem(R.KEY),before);assert.equal(s.getItem(PK),OLD);
});

test('U6 another tab changes the profile: never overwritten (between attempts and mid-undo)',async()=>{
 // Between the partial undo and the retry.
 let {s,before}=await restoredWithProfile();s.fail(PK);await B.undo(s,PK);s.failing.delete(PK);
 s.setItem(PK,OTHER);
 let u=await B.undo(s,PK);
 assert.equal(u.ok,false);assert.equal(u.outcome,'partial_conflict');assert.equal(u.keys.profile,'conflict');
 assert.equal(s.getItem(PK),OTHER);assert.equal(s.getItem(R.KEY),before);assert.notEqual(s.getItem(B.RP_KEY),null);
 assert.equal((await state(s)).state,'partial_conflict');
 assert.equal((await B.undo(s,PK)).outcome,'partial_conflict','repeat: still no overwrite');assert.equal(s.getItem(PK),OTHER);
 // During one undo, after the records write.
 ({s,before}=await restoredWithProfile());
 const real=Disk.prototype.setItem;let hooked=false;
 s.setItem=function(k,v){real.call(this,k,v);if(k===R.KEY&&!hooked){hooked=true;real.call(this,PK,OTHER)}};
 u=await B.undo(s,PK);assert.equal(u.outcome,'partial_conflict');assert.equal(s.getItem(PK),OTHER);assert.equal(s.getItem(R.KEY),before);
});

test('U7 another tab changes records: never overwritten; conflict reported',async()=>{
 // a) Mid-undo, before the records write → compare-and-swap refuses; profile not touched either.
 let {s,after}=await restoredWithProfile();const otherRaw=JSON.stringify({lessons:[lesson('a'),lesson('b'),lesson('typed-in-other-tab')],active:'a',rev:99});
 s.onSet=k=>{if(k===B.RP_KEY){s.onSet=null;s.m.set(R.KEY,otherRaw)}};
 let u=await B.undo(s,PK);
 assert.equal(u.ok,false);assert.equal(u.outcome,'conflict');assert.equal(s.getItem(R.KEY),otherRaw);assert.equal(s.getItem(PK),NEW);
 assert.equal((await state(s)).state,'conflict');assert.equal((await B.undo(s,PK)).outcome,'conflict');assert.equal(s.getItem(R.KEY),otherRaw);
 // b) After a partial undo, the learner keeps working in another tab; the profile retry leaves those records alone.
 let before;({s,before}=await restoredWithProfile());s.fail(PK);await B.undo(s,PK);s.failing.delete(PK);
 const w=R.writeRecords(s,{lessons:[lesson('a'),lesson('new-work')],active:'a'},before);assert.ok(w.ok);
 u=await B.undo(s,PK);assert.equal(u.outcome,'completed');assert.equal(u.wrote.records,false);
 assert.equal(s.getItem(R.KEY),w.raw,'new work kept');assert.equal(s.getItem(PK),OLD);
 // c) Same, but the "records done" note was lost in a crash: cannot prove whose change it is → conflict, no writes.
 ({s,before}=await restoredWithProfile());s.crashAfter=R.KEY;await B.undo(s,PK);s.dead=false;s.crashAfter=null;
 const w2=R.writeRecords(s,{lessons:[lesson('a'),lesson('x')],active:'a'},before);assert.ok(w2.ok);
 const n=s.count(PK);u=await B.undo(s,PK);assert.equal(u.outcome,'conflict');assert.equal(s.count(PK),n);assert.equal(s.getItem(R.KEY),w2.raw);assert.equal(s.getItem(PK),NEW);
});

test('U8 repeated retries: records written once, no duplicates, no loss',async()=>{
 const {s,before}=await restoredWithProfile();s.fail(PK);
 for(let i=0;i<4;i++){const u=await B.undo(s,PK);assert.equal(u.outcome,'partial',`attempt ${i+1}`);assert.equal(s.getItem(PK),NEW)}
 assert.equal(s.count(R.KEY),3,'seed + restore + exactly one undo write, whatever the retries');
 s.failing.delete(PK);assert.equal((await B.undo(s,PK)).outcome,'completed');
 for(let i=0;i<3;i++)assert.equal((await B.undo(s,PK)).alreadyDone,true);
 assert.equal(s.count(R.KEY),3);assert.equal(s.getItem(R.KEY),before);assert.deepEqual(R.readRecords(s).data.lessons.map(l=>l.id),['a']);assert.equal(s.getItem(PK),OLD);
});

test('U9 undo again after it completed: no writes, reported as already complete',async()=>{
 const {s,before}=await restoredWithProfile();assert.equal((await B.undo(s,PK)).outcome,'completed');
 const snap=JSON.stringify([...s.m]),n=[...s.writes.values()].reduce((a,b)=>a+b,0);
 const u=await B.undo(s,PK);assert.equal(u.ok,true);assert.equal(u.alreadyDone,true);
 assert.equal(JSON.stringify([...s.m]),snap);assert.equal([...s.writes.values()].reduce((a,b)=>a+b,0),n);assert.equal(s.getItem(R.KEY),before);
});

test('U10 damaged recovery state: never guessed into a write',async()=>{
 // a) Unreadable recovery point.
 let {s,after}=await restoredWithProfile();s.setItem(B.RP_KEY,'{"version":1,"recordsRaw":');
 let u=await B.undo(s,PK);assert.equal(u.outcome,'unavailable');assert.equal(s.getItem(R.KEY),after);assert.equal(s.getItem(PK),NEW);
 assert.equal((await state(s)).state,'corrupt');
 // b) Damaged progress note: treated as "undo began"; storage decides what is left.
 let before;({s,before}=await restoredWithProfile());s.fail(PK);await B.undo(s,PK);s.failing.delete(PK);
 s.setItem(B.RP_KEY,JSON.stringify({...B.readPoint(s).point,undo:'garbage'}));
 assert.equal((await state(s)).state,'retry_required');u=await B.undo(s,PK);assert.equal(u.outcome,'completed');assert.equal(s.getItem(PK),OLD);assert.equal(s.getItem(R.KEY),before);
 // c) Profile result never noted (closed between the profile save and the note): not provable → left alone.
 ({s,before}=await restoredWithProfile());s.setItem(B.RP_KEY,JSON.stringify({...B.readPoint(s).point,profileAfterRaw:undefined}));
 assert.equal((await state(s)).keys.profile,'unverified');
 u=await B.undo(s,PK);assert.equal(u.outcome,'partial_conflict');assert.equal(s.getItem(R.KEY),before);assert.equal(s.getItem(PK),NEW);
 // d) No storage for the start note: nothing written at all.
 ({s,after}=await restoredWithProfile());s.fail(B.RP_KEY);u=await B.undo(s,PK);
 assert.equal(u.outcome,'retry');assert.equal(s.getItem(R.KEY),after);assert.equal(s.getItem(PK),NEW);
});
