/* CURIVEN learning-data backup, restore and recovery (M2). Browser (window.CuriBackup) and Node tests (module.exports).

   Backup file: the existing 'curiven-v01' JSON (format, profileVersion, profile, lessons, active, rev — read by every
   earlier CURIVEN) plus one additive `backup` object: {version, createdAt, algorithm, sha256, lessonCount}. The SHA-256
   covers the file's content without that object, serialised as JSON.stringify writes it. It detects a file that was
   changed or damaged after it was made. It does NOT show who made the file or that its content is true: anyone who
   edits a file can write a matching checksum. Every file is therefore untrusted input and is validated in full.

   Restore never replaces the record set. It merges by exploration id:
     only in the file             → added (candidate)
     only in this browser         → kept (absence from an older file is never read as a deletion)
     same id, same content        → already here, nothing to do
     same id, different content   → conflict; this browser's version is kept unless the learner picks the file's,
                                    one record at a time. Neither timestamps nor edit counts decide.
   Unknown fields are kept as they are. Nothing in a file is executed or rendered as HTML.

   Commit: a recovery point (the exact stored string before the restore, its SHA-256 and the SHA-256 of the exact string
   about to be written) is saved first under its own key; without it nothing is restored. All records live in ONE
   localStorage value, so the restore itself is a single compare-and-swap write: the stored value is either the old or
   the new string. The result is read back and checked; on any difference the old string is written back.
   Recovery: while the stored value is still exactly what the restore wrote, the old bytes can be put back. Once the
   learner changes anything, the recovery point can still be downloaded as a backup file and merged back in. */
'use strict';
(function(root){
 const R=(typeof module==='object'&&module.exports)?require('./records.js'):root.CuriRecords;
 const FORMAT='curiven-v01',VERSION=2,ALGORITHM='SHA-256';
 const RP_KEY=R.KEY+'.restore-point',LAST_KEY=R.KEY+'.last-backup';
 const PROFILE_KEY='curiven-profile-v1'; // profile.js PROFILE_KEY; callers pass it explicitly, this is only the default
 const LIMITS={fileBytes:25*1024*1024,lessons:10000,idChars:200,depth:200};
 const NOTE='SHA-256은 이 파일이 만들어진 뒤 바뀌거나 손상됐는지 확인하는 값이에요. 누가 만들었는지나 내용이 맞는지는 증명하지 않아요.';

 const isObj=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
 /** Own-property copy without `skip` keys. Object.fromEntries defines properties, so a "__proto__" key stays data. */
 const without=(o,skip)=>Object.fromEntries(Object.entries(o).filter(([k])=>!skip.includes(k)));

 async function sha256Hex(text){
  const subtle=(root.crypto||globalThis.crypto)?.subtle;if(!subtle)throw Error('이 브라우저에서는 무결성 검사(SHA-256)를 할 수 없어요.');
  const h=await subtle.digest('SHA-256',new TextEncoder().encode(String(text)));
  return [...new Uint8Array(h)].map(b=>b.toString(16).padStart(2,'0')).join('');
 }
 function byteLength(text){return new TextEncoder().encode(String(text)).length}

 /** Key-order-independent JSON, used only to decide whether two records have the same content. */
 function canonical(v,d=0){
  if(d>LIMITS.depth)throw new RangeError('too deep');
  if(Array.isArray(v))return '['+v.map(x=>canonical(x===undefined||typeof x==='function'?null:x,d+1)).join(',')+']';
  if(isObj(v))return '{'+Object.keys(v).filter(k=>v[k]!==undefined&&typeof v[k]!=='function').sort().map(k=>JSON.stringify(k)+':'+canonical(v[k],d+1)).join(',')+'}';
  return JSON.stringify(v)??'null';
 }

 /* ---------- backup ---------- */
 /** {text, meta, bytes}: the file to download. `data` is the stored record set, `profile` the stored profile (or null). */
 async function buildBackup({data,profile=null,profileVersion=null,now=new Date()}){
  const d=isObj(data)?data:{lessons:[],active:null};
  // Round trip once so the checksum is computed over exactly what a reader will parse back.
  const body=JSON.parse(JSON.stringify({format:FORMAT,profileVersion,profile,...without(d,['format','backup','profileVersion','profile'])}));
  if(!Array.isArray(body.lessons))body.lessons=[];
  const meta={version:VERSION,createdAt:new Date(now).toISOString(),algorithm:ALGORITHM,sha256:await sha256Hex(JSON.stringify(body)),lessonCount:body.lessons.length,note:NOTE};
  const text=JSON.stringify({format:FORMAT,backup:meta,...without(body,['format'])},null,2);
  return {text,meta,bytes:byteLength(text)};
 }

 /* ---------- inspection ---------- */
 const MSG={
  too_large:'파일이 너무 커요. CURIVEN 백업은 25MB 이하예요.',empty:'빈 파일이에요.',json:'JSON 파일로 읽을 수 없어요. 파일이 손상됐을 수 있어요.',
  shape:'CURIVEN 백업 파일의 형식이 아니에요.',format:'CURIVEN 백업 파일이 아니에요.',version:'이 CURIVEN보다 새 버전에서 만든 백업이라 안전하게 읽을 수 없어요.',
  meta:'백업 정보가 올바르지 않아요.',checksum:'파일 내용이 백업을 만들 때와 달라요. 파일이 바뀌었거나 손상됐을 수 있어요.',count:'파일에 적힌 탐험 수와 실제 탐험 수가 달라요.',
  lessons:'탐험 목록이 없어요.',too_many:'탐험이 너무 많아요(최대 10,000개).',record:'읽을 수 없는 탐험이 있어요.',record_id:'구분할 ID가 없는 탐험이 있어요.',
  duplicate:'같은 ID를 가진 탐험이 파일 안에 두 번 이상 있어요.',record_type:'탐험의 일부 내용이 예상한 형식이 아니에요.',too_deep:'파일 구조가 너무 깊어요.',
  hash_unavailable:'이 브라우저에서는 무결성 검사를 할 수 없어요.'};
 const problem=(code,detail)=>({code,message:MSG[code]+(detail?` (${detail})`:'')});

 /** Validates a backup file's text. Never throws.
     {status:'ok'|'legacy'|'blocked', problems, warnings, meta, incoming:{lessons,active,profile,profileVersion}, checksum:'ok'|'absent'|'mismatch'|null} */
 async function inspect(text){
  const out={status:'blocked',problems:[],warnings:[],meta:null,incoming:null,checksum:null};
  const stop=(code,detail)=>{out.problems.push(problem(code,detail));return out};
  if(typeof text!=='string')return stop('json');
  if(byteLength(text)>LIMITS.fileBytes)return stop('too_large');
  if(!text.trim())return stop('empty');
  let v;try{v=JSON.parse(text)}catch(e){return stop(e instanceof RangeError?'too_deep':'json')}
  if(!isObj(v))return stop('shape');
  if(v.format!==FORMAT)return stop('format');
  if(Object.hasOwn(v,'backup')){
   const m=v.backup;
   if(!isObj(m)||!Number.isInteger(m.version)||m.version<1)return stop('meta');
   if(m.version>VERSION)return stop('version',`백업 버전 ${m.version}`);
   if(typeof m.sha256!=='string'||!/^[0-9a-f]{64}$/.test(m.sha256)||m.algorithm!==ALGORITHM||!Number.isInteger(m.lessonCount))return stop('meta');
   out.meta={version:m.version,createdAt:typeof m.createdAt==='string'?m.createdAt.slice(0,40):null,lessonCount:m.lessonCount};
   let actual;try{actual=await sha256Hex(JSON.stringify(without(v,['backup'])))}catch{return stop('hash_unavailable')}
   if(actual!==m.sha256){out.checksum='mismatch';return stop('checksum')}
   out.checksum='ok';
  }else{out.checksum='absent';out.warnings.push('무결성 정보(SHA-256)가 없는 이전 형식의 백업이에요. 파일이 바뀌었는지는 확인할 수 없어요.')}
  if(!Array.isArray(v.lessons))return stop('lessons');
  if(v.lessons.length>LIMITS.lessons)return stop('too_many');
  if(out.meta&&out.meta.lessonCount!==v.lessons.length)return stop('count');
  const seen=new Set();
  for(let i=0;i<v.lessons.length;i++){
   const l=v.lessons[i],at=`${i+1}번째`;
   if(!isObj(l))return stop('record',at);
   if(typeof l.id!=='string'||!l.id||l.id.length>LIMITS.idChars)return stop('record_id',at);
   if(seen.has(l.id))return stop('duplicate',l.id.slice(0,40));seen.add(l.id);
   for(const k of ['drafts','scenarios'])if(k in l&&!(Array.isArray(l[k])&&l[k].every(isObj)))return stop('record_type',`${at} · ${k}`);
   if('lesson' in l&&l.lesson!==null&&!isObj(l.lesson))return stop('record_type',`${at} · lesson`);
   for(const k of ['topic','question'])if(k in l&&typeof l[k]!=='string')return stop('record_type',`${at} · ${k}`);
   try{canonical(l)}catch{return stop('too_deep',at)}
  }
  const active=typeof v.active==='string'&&seen.has(v.active)?v.active:null;
  if(v.active!=null&&!active)out.warnings.push('파일에 적힌 “현재 탐험”을 찾을 수 없어요. 복원과는 관계없어요.');
  out.incoming={lessons:v.lessons,active,profile:Object.hasOwn(v,'profile')?v.profile:null,profileVersion:v.profileVersion??null};
  out.status=out.checksum==='ok'?'ok':'legacy';
  return out;
 }

 /* ---------- comparison and merge ---------- */
 /** {added, kept, same, conflicts:[{id,current,incoming}], blocked?} by exploration id. */
 function diff(currentLessons,incomingLessons){
  const cur=new Map(),dup=new Set();
  for(const l of (Array.isArray(currentLessons)?currentLessons:[]))if(isObj(l)&&typeof l.id==='string'){if(cur.has(l.id))dup.add(l.id);cur.set(l.id,l)}
  const inc=new Set(incomingLessons.map(l=>l.id)),out={added:[],kept:[],same:[],conflicts:[],blocked:null};
  for(const l of incomingLessons){
   if(dup.has(l.id)){out.blocked=`지금 기록 안에 ID가 같은 탐험이 둘 이상 있어(${l.id.slice(0,40)}) 어느 것과 비교할지 정할 수 없어요.`;continue}
   const c=cur.get(l.id);
   if(!c)out.added.push(l);else if(canonical(c)===canonical(l))out.same.push(l.id);else out.conflicts.push({id:l.id,current:c,incoming:l});
  }
  for(const l of (Array.isArray(currentLessons)?currentLessons:[]))if(!(isObj(l)&&inc.has(l.id)))out.kept.push(l);
  return out;
 }

 /** The record set after a merge. `choices[id]==='backup'` takes the file's version of a conflict; anything else keeps
     this browser's. Current records keep their order; added ones follow in file order. An open exploration stays
     open; only when none is open does the file's one (if it is in the result) become the open one. */
 function merge(currentData,d,choices={},incomingActive=null){
  const base=isObj(currentData)?currentData:{lessons:[],active:null},list=Array.isArray(base.lessons)?base.lessons:[];
  const byId=new Map(d.conflicts.map(c=>[c.id,c])),replaced=[];
  const lessons=list.map(l=>{const c=isObj(l)&&byId.get(l.id);if(c&&choices[c.id]==='backup'){replaced.push(c.id);return c.incoming}return l});
  for(const l of d.added)lessons.push(l);
  const active=base.active??(incomingActive!=null&&lessons.some(l=>isObj(l)&&l.id===incomingActive)?incomingActive:null);
  return {next:{...base,lessons,active},added:d.added.length,replaced,kept:list.length-replaced.length};
 }

 /* ---------- commit, verification and recovery ---------- */
 function fail(reason,extra){return {ok:false,reason,...extra}}

 /** Writes the recovery point, then the merged records (one compare-and-swap), then reads them back.
     `baseRaw` must be the stored string the preview was computed from. `expectIds` are the ids the result must hold.
     On every failure the stored records are exactly `baseRaw` again (or were never changed). */
 async function commit(storage,{baseRaw,next,profileRaw=null,profileChanges=false,now=new Date()}){
  let cur;try{if(!storage)throw 0;cur=storage.getItem(R.KEY)}catch{return fail('unavailable')}
  if(cur!==baseRaw)return fail('changed');
  const {raw:nextRaw}=R.serialize(next,cur);
  const before=R.readRecords({getItem:()=>cur});
  const point={version:1,createdAt:new Date(now).toISOString(),reason:'restore',recordsRaw:cur,
   recordsSha256:await sha256Hex(cur??''),expectedSha256:await sha256Hex(nextRaw),lessonsBefore:before.status==='ok'?before.data.lessons.length:0,
   lessonsAfter:next.lessons.length,profileRaw,profileChanges:!!profileChanges};
  try{storage.setItem(RP_KEY,JSON.stringify(point))}catch{return fail('no_space')}
  const w=R.writeRaw(storage,nextRaw,cur);
  if(!w.ok)return fail(w.reason==='conflict'?'changed':'write_failed',{point});
  // Read back: the stored string must be exactly what was meant, and must parse to the intended records.
  let back;try{back=storage.getItem(R.KEY)}catch{back=undefined}
  const parsed=back===nextRaw?R.readRecords({getItem:()=>back}):null;
  const okContent=parsed&&parsed.status==='ok'&&parsed.data.lessons.length===next.lessons.length&&canonical(parsed.data.lessons)===canonical(next.lessons);
  if(!okContent){const rb=back!==undefined?R.writeRaw(storage,cur,back):{ok:false};return fail('verify_failed',{point,rolledBack:!!rb.ok})}
  return {ok:true,raw:nextRaw,data:parsed.data,point};
 }

 function readPoint(storage){
  let raw;try{raw=storage?.getItem(RP_KEY)}catch{return {status:'unavailable'}}
  if(raw==null)return {status:'none'};
  try{const p=JSON.parse(raw);if(isObj(p)&&p.version===1&&(p.recordsRaw===null||typeof p.recordsRaw==='string')&&typeof p.expectedSha256==='string')return {status:'ok',point:p}}catch{}
  return {status:'corrupt'};
 }
 /* Undo state, decided per stored key from the values actually in storage every time it is asked, so a browser that
    closes between a write and the note about it is re-judged correctly on the next run. `point.undo` only records that
    an undo began and which keys it finished; it never overrides what storage shows.
      records: original (pre-restore bytes, undo not begun) | pending (exactly what the restore wrote) |
               done (pre-restore bytes after an undo began, or changed after being marked done) | conflict (anything else)
      profile: none (restore did not change it) | original | pending (exactly what the restore wrote) | done |
               conflict (changed by someone else) | unverified (restore may have changed it but its result was never noted)
    Overall: not_applied | applied (undo available) | retry_required (undo began, a key is still pending) |
             completed | partial_conflict (records undone, profile changed by someone else: left alone) |
             conflict (records changed by someone else during an undo) | changed (records changed after the restore). */
 async function keyStates(storage,p,profileKey){
  const started=Object.hasOwn(p,'undo'),marks=isObj(p.undo)?p.undo:{};
  let rec,recRaw;
  try{recRaw=storage.getItem(R.KEY)}catch{return null}
  if(recRaw===p.recordsRaw)rec=started?'done':'original';
  else if(recRaw!=null&&await sha256Hex(recRaw)===p.expectedSha256)rec='pending';
  else rec=marks.records==='done'?'done':'conflict';
  let prof='none';
  if(p.profileChanges===true){
   let cur;try{cur=storage.getItem(profileKey)}catch{return null}
   const after=typeof p.profileAfterRaw==='string'?p.profileAfterRaw:undefined;
   if(cur===(p.profileRaw??null))prof=started?'done':'original';
   else if(after!==undefined&&cur===after)prof='pending';
   else prof=marks.profile==='done'?'done':after===undefined?'unverified':'conflict';
  }
  return {started,records:rec,profile:prof,recordsRaw:recRaw};
 }
 function overall(k){
  if(!k.started)return k.records==='original'?'not_applied':k.records==='pending'?'applied':'changed';
  if(k.records==='conflict')return 'conflict';
  if(k.records==='pending'||k.profile==='pending')return 'retry_required';
  if(k.profile==='conflict'||k.profile==='unverified')return 'partial_conflict';
  return 'completed';
 }
 async function recoveryState(storage,profileKey=PROFILE_KEY){
  const r=readPoint(storage);if(r.status!=='ok')return {state:r.status};
  const k=await keyStates(storage,r.point,profileKey);if(!k)return {state:'unavailable',point:r.point};
  return {state:overall(k),keys:{records:k.records,profile:k.profile},point:r.point,raw:k.recordsRaw};
 }
 /** Best-effort progress note; storage stays the source of truth, so a failed note is harmless. */
 function markUndo(storage,patch){const r=readPoint(storage);if(r.status!=='ok')return false;
  try{storage.setItem(RP_KEY,JSON.stringify({...r.point,undo:{...(isObj(r.point.undo)?r.point.undo:{}),...patch}}));return true}catch{return false}}
 /** Undo the last restore, one key at a time; safe to repeat. A key is written only while it still holds exactly what
     the restore wrote; a key already back is not written again; anything changed by someone else is left alone.
     outcome: completed | partial (records back, profile still pending: retry) | partial_conflict | retry (nothing
     changed, retry) | conflict | unavailable. `ok` is true only for completed. The recovery point is never deleted. */
 async function undo(storage,profileKey=PROFILE_KEY,{now=new Date()}={}){
  const s=await recoveryState(storage,profileKey);
  const done=(outcome,extra)=>({ok:outcome==='completed',outcome,...extra});
  if(s.state==='completed')return done('completed',{state:s.state,keys:s.keys,alreadyDone:true});
  if(s.state==='partial_conflict'||s.state==='conflict')return done(s.state,{state:s.state,keys:s.keys});
  if(s.state!=='applied'&&s.state!=='retry_required')return done('unavailable',{state:s.state,keys:s.keys});
  const p=s.point;
  // Note the start first: without it, records put back could not be told apart from a restore that never happened.
  if(!Object.hasOwn(p,'undo')&&!markUndo(storage,{startedAt:new Date(now).toISOString()}))return done('retry',{reason:'no_space',state:s.state,keys:s.keys});
  let wrote={records:false,profile:false};
  if(s.keys.records==='pending'){
   const w=R.writeRaw(storage,p.recordsRaw,s.raw);
   if(!w.ok){const st=await recoveryState(storage,profileKey);return done(w.reason==='conflict'?'conflict':'retry',{reason:w.reason,state:st.state,keys:st.keys,wrote})}
   wrote.records=true;markUndo(storage,{records:'done'});
  }
  if(s.keys.profile==='pending'){
   let cur;try{cur=storage.getItem(profileKey)}catch{cur=undefined}
   if(cur===p.profileAfterRaw){
    try{if(p.profileRaw==null)storage.removeItem(profileKey);else storage.setItem(profileKey,p.profileRaw);wrote.profile=true}catch{}
    let back;try{back=storage.getItem(profileKey)}catch{}
    if(back===(p.profileRaw??null))markUndo(storage,{profile:'done'});
   }
  }
  const st=await recoveryState(storage,profileKey);
  const outcome={completed:'completed',retry_required:wrote.records||st.keys?.records==='done'?'partial':'retry',partial_conflict:'partial_conflict',conflict:'conflict'}[st.state]||'unavailable';
  return done(outcome,{state:st.state,keys:st.keys,wrote});
 }
 /** After the profile write of a restore: the exact stored profile it produced (null = the profile was not changed). */
 function notePointProfile(storage,afterRaw){const r=readPoint(storage);if(r.status!=='ok')return false;
  try{storage.setItem(RP_KEY,JSON.stringify({...r.point,profileChanges:typeof afterRaw==='string',profileAfterRaw:typeof afterRaw==='string'?afterRaw:null}));return true}catch{return false}}
 /** The recovery point as a regular backup file (merge it back in with restore). */
 async function pointBackup(point,profileVersion=null,now=new Date()){
  const r=R.readRecords({getItem:()=>point.recordsRaw});
  let profile=null;try{profile=point.profileRaw!=null?JSON.parse(point.profileRaw):null}catch{}
  return buildBackup({data:r.status==='ok'?r.data:{lessons:[],active:null},profile,profileVersion,now});
 }
 function clearPoint(storage){try{storage.removeItem(RP_KEY);return true}catch{return false}}

 /** When this browser last produced a verified backup file (download start; whether the file was kept is unknown). */
 function noteBackup(storage,meta,bytes){try{storage.setItem(LAST_KEY,JSON.stringify({at:meta.createdAt,bytes,lessonCount:meta.lessonCount}))}catch{}}
 function lastBackup(storage){try{const v=JSON.parse(storage.getItem(LAST_KEY));return isObj(v)&&typeof v.at==='string'?v:null}catch{return null}}

 const api={FORMAT,VERSION,RP_KEY,LAST_KEY,LIMITS,sha256Hex,byteLength,canonical,buildBackup,inspect,diff,merge,commit,readPoint,recoveryState,undo,notePointProfile,pointBackup,clearPoint,noteBackup,lastBackup};
 if(typeof module==='object'&&module.exports)module.exports=api;else root.CuriBackup=api;
})(typeof window!=='undefined'?window:globalThis);
