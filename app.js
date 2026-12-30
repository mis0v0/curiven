'use strict';
const KEY='curiven-v01-personal';
const C=window.CuriCopy,steps=C.STAGES.map(x=>[x.label]);
const $=s=>document.querySelector(s);
const E=(tag,cls,txt)=>{const el=document.createElement(tag);if(cls)el.className=cls;if(txt!=null)el.textContent=String(txt);return el};
const P=window.CuriProfile,R=window.CuriRecords,L=window.CuriLearning,LOCK='curiven-writer';
let data={lessons:[],active:null},provider={online:false,model:''},busy=false;
// Personal profile lives apart from `data` (learning records) under its own storage key.
let profile=null,view=null,storageOk=true;const loadNotices=[];let diagNotices=[],lockUnsupported=false;
/* Cross-tab safety (D1): exactly one tab may write, enforced with a Web Lock; others are read-only
   until the learner explicitly continues there (which re-reads storage first). Every write is also
   revision-checked (records.js), so a write from any other source is detected, never overwritten.
   access: 'pending' | 'writer' | 'reader' | 'conflict'.
   Without Web Locks there is no way to know that only one tab writes, so such a browser is read-only (no 'solo'
   writing): the revision check alone reads this tab's possibly lagging view and cannot prevent a lost write.
   Startup (M2): 1) load() reads and diagnoses only, never writes; 2) claim() obtains LOCK + GATE and checks the
   handover; 3) writerSetup(), as the writer only: storage probe and safekeeping of unreadable values; 4) normal use.
   A tab that never becomes the writer never changes storage. */
let access='pending',hasLock=false,baseRaw=null,waitingTurn=false; // baseRaw: exact stored records string this tab last read/wrote
const inflight=new Map(),genError=new Map(); // 'gen:<id>'|'fb:<id>' -> AbortController ; lessonId -> message
function store(){try{return window.localStorage}catch{return null}}
function canWrite(){return access==='writer'&&hasLock&&!!releaseGate}
/* A takeover reaches canWrite() only later, as a task (e.g. after a modal confirm box closes). Before a write that leaves the
   browser (a Notion save), holdsLock() asks the lock manager itself whether THIS tab still holds LOCK. The tab's client id is
   learned from a lock only this tab holds. Fails closed: ownership that cannot be confirmed is never assumed.
   writerCheck(): 'ok' | 'lost' (the lock manager says this tab does not hold LOCK, or canWrite() is false) |
   'unsupported' (this browser cannot tell which tab holds it: no query(), or no client ids) | 'error' (query() failed, or
   gave no answer within LOCK_QUERY_TIMEOUT: then the save is not sent and the learner may press again, which asks anew). */
const TAB_LOCK='curiven-tab:'+Date.now().toString(36)+Math.random().toString(36).slice(2);let tabClient=null;
if(navigator.locks)navigator.locks.request(TAB_LOCK,()=>new Promise(()=>{})).catch(()=>{});
const LOCK_QUERY_TIMEOUT=3000;   // ms; the lock manager answers locally, normally at once. Waiting longer never counts as confirmed.
/** query()'s answer, or a failure once LOCK_QUERY_TIMEOUT passed without one. A query cannot be cancelled: its late answer or
    failure settles a promise already settled, so it reaches no later check, and its failure is handled (not unhandled). */
function lockQuery(){return new Promise((ok,bad)=>{const t=setTimeout(()=>bad(Error('lock query timed out')),LOCK_QUERY_TIMEOUT);
 Promise.resolve().then(()=>navigator.locks.query()).then(ok,bad).finally(()=>clearTimeout(t))})}
async function writerCheck(){if(!canWrite())return 'lost';if(typeof navigator.locks?.query!=='function')return 'unsupported';
 let held;try{held=(await lockQuery())?.held}catch{return 'error'}if(!Array.isArray(held))return 'error';
 const h=held.find(x=>x?.name===LOCK);if(!h)return 'lost';
 tabClient??=held.find(x=>x?.name===TAB_LOCK)?.clientId??null;if(!tabClient||!h.clientId)return 'unsupported';
 return h.clientId===tabClient&&canWrite()?'ok':'lost'}
async function holdsLock(){return (await writerCheck())==='ok'}
function persist(){if(!canWrite())return false;const r=R.writeRecords(store(),data,baseRaw);
 if(r.ok){baseRaw=r.raw;data.rev=r.rev;storageOk=true;if(typeof notionNoteChanged==='function')notionNoteChanged();return true}
 if(r.reason==='conflict'){enterConflict();return false}
 if(storageOk&&store())toast('브라우저 저장에 실패했어요. 설정 → 데이터에서 백업을 저장해 주세요.'+(window.CuriBackup?.readPoint(store()).status==='present'?' 복구 지점이 공간을 차지하고 있다면, 백업을 저장한 뒤 복구 지점을 지우면 공간이 생길 수 있어요.':''));storageOk=false;return false}
function abortAll(){for(const c of inflight.values())c.abort();inflight.clear();busy=false}
function enterConflict(){if(access==='conflict')return;abortAll();access='conflict';closeSettings(true);render()}
function reloadFromStorage(){const s=store(),r=R.readRecords(s);if(r.status==='ok'){data=r.data;baseRaw=r.raw}else if(r.status==='empty'){data={lessons:[],active:null};baseRaw=null}const p=P.readProfile(s);if(p.status==='ok')profile=p.profile}
function latestProfile(){const r=P.readProfile(store());if(r.status==='ok')profile=r.profile;return profile}
/* Write gate (M2). LOCK says which tab may write, but it can be taken over (steal) and the previous holder learns that
   only asynchronously, while each tab reads its own, possibly lagging, view of localStorage. So the writing tab also
   holds GATE (never stolen) for as long as it may write. It gives GATE up only after it has stopped writing
   (access is no longer 'writer') and has published, as the name of a briefly held lock, the SHA-256 of the stored
   values as it last saw them. A tab taking over waits for GATE, then until its own view shows those values; if it
   cannot see them in time it opens the conflict card instead of writing. This excludes cooperating CURIVEN tabs only:
   it does not protect against other programs or manual edits of browser storage. */
const GATE='curiven-write-gate',HANDOVER='curiven-handover:';
let releaseGate=null,handing=false,gateProblem='';
function storedValues(){const s=store();try{return JSON.stringify([s.getItem(KEY),s.getItem(P.PROFILE_KEY),s.getItem(window.CuriBackup.RP_KEY)])}catch{return null}}
function takeGate(){return new Promise((ok,bad)=>{navigator.locks.request(GATE,()=>{ok();return new Promise(r=>{releaseGate=r})}).catch(bad)})}
async function handoverSeen(){let q;try{q=await navigator.locks.query()}catch{return false}
 const last=(q.held||[]).map(l=>l.name).filter(n=>n.startsWith(HANDOVER)).sort().at(-1);if(!last)return true;
 const want=last.slice(last.lastIndexOf(':')+1);
 for(let i=0;i<60;i++){const v=storedValues();if(v!=null&&await window.CuriBackup.sha256Hex(v)===want)return true;await new Promise(r=>setTimeout(r,50))}
 return false}
async function handOver(){const rel=releaseGate;if(!rel)return;releaseGate=null;
 try{const v=storedValues();if(v!=null){const name=HANDOVER+String(Date.now()).padStart(15,'0')+':'+await window.CuriBackup.sha256Hex(v);
  await new Promise(ok=>navigator.locks.request(name,{ifAvailable:true},()=>{ok();return new Promise(r=>setTimeout(r,5000))}).catch(ok))}}
 finally{rel()}}
/** Called while holding LOCK: become the writer only after the previous writer handed over GATE. */
async function grantWriter(){hasLock=true;handing=true;gateProblem='';if(access==='writer')access='reader';
 try{if(!releaseGate)await takeGate()}catch{handing=false;gateProblem='탭 사이 잠금을 얻지 못해 이 탭은 읽기 전용으로 열었어요. 새로고침해 보세요.';access='reader';render();return}
 const seen=await handoverSeen();handing=false;
 if(!hasLock){handOver();return}
 if(seen){writerSetup();access='writer'}else{reloadFromStorage();access='conflict'}render()}
// Text typed in this tab but not yet saved when another tab takes over is shown on the read-only card, never silently dropped.
let orphanInputs=[];for(const root of ['#main','#settingsBody'])$(root).addEventListener('input',e=>{if(e.target.matches('textarea,input'))e.target.dataset.dirty='1'});
// Settings are closed when this tab stops being the writer, so the read-only / conflict card is never hidden behind the dialog.
function lostLock(){hasLock=false;abortAll();if(access!=='reader'){orphanInputs=[...document.querySelectorAll('#main [data-dirty], #settingsBody [data-dirty]')].map(el=>el.value.trim()).filter(Boolean);pendingDraft=null;access='reader';closeSettings(true);render()}if(typeof refreshNotionBlock==='function')refreshNotionBlock();handOver();waitTurn()}
function waitTurn(){if(waitingTurn)return;waitingTurn=true;navigator.locks.request(LOCK,()=>{waitingTurn=false;grantWriter();return new Promise(()=>{})}).catch(()=>{waitingTurn=false;lostLock()})}
function claim(steal=false){if(!navigator.locks){lockUnsupported=true;access='reader';return Promise.resolve()}
 return new Promise(ready=>{navigator.locks.request(LOCK,steal?{steal:true}:{ifAvailable:true},lock=>{if(!lock){access='reader';ready();waitTurn();return}grantWriter().then(ready);return new Promise(()=>{})}).catch(()=>{ready();lostLock()})})}
/** Key of an identical safekeeping copy of `raw`, making one if needed; null when no copy reads back identically. */
function safeCopy(s,key,raw){try{for(let i=0;i<s.length;i++){const k=s.key(i);if(k.startsWith(key+'.corrupt-')&&s.getItem(k)===raw)return k}
 const k=P.quarantine(s,key,raw);return k&&s.getItem(k)===raw?k:null}catch{return null}}
function saveProfile(next,{keepTime=false}={}){if(!canWrite())return 'readonly';const s=store(),stored=P.readProfile(s);
 // Never overwrite a profile saved elsewhere since this tab last read it.
 if(stored.status==='ok'&&!(profile&&stored.profile.updatedAt===profile.updatedAt&&P.sameProfile(stored.profile,profile))){profile=stored.profile;return 'conflict'}
 const now=Date.now();profile=P.normalizeProfile({...next,createdAt:keepTime?next.createdAt:(profile?.createdAt||now),updatedAt:keepTime?next.updatedAt:now});// An unreadable stored profile is replaced only once an identical copy exists.
 const ok=(stored.status!=='corrupt'||!!safeCopy(s,P.PROFILE_KEY,stored.raw))&&P.writeProfile(s,profile);storageOk=ok;return ok?'ok':'failed'}
/** Step 1 of startup: read and diagnose only. Unreadable values are reported and left exactly as stored. */
function load(){const s=store();
 try{if(!s)throw 0;s.getItem(KEY);storageOk=true}catch{storageOk=false;return}
 const rec=R.readRecords(s);
 if(rec.status==='ok'){data=rec.data;baseRaw=rec.raw}
 else if(rec.status==='corrupt')diagNotices.push('저장된 학습 기록을 읽을 수 없어요. 원본은 그대로 두었어요. 이 탭이 기록을 맡게 되면 원본을 따로 보관한 뒤 새로 시작해요.');
 const r=P.readProfile(s);if(r.status==='ok')profile=r.profile;
 else if(r.status==='corrupt')diagNotices.push('저장된 프로필을 읽을 수 없어요. 원본은 그대로 두었어요.')}
/** Step 3 of startup, only while holding LOCK and GATE with the handover checked: probe that storage takes writes,
    then keep a copy of any unreadable value before anything can replace it. Re-reads storage first, so a value another
    writer fixed in the meantime is simply used. A copy is only removed from its key once it reads back identically. */
function writerSetup(){const s=store();diagNotices=[];
 storageOk=P.storageAvailable(s);if(!storageOk)return;
 const rec=R.readRecords(s);
 if(rec.status==='corrupt'){const k=safeCopy(s,KEY,rec.raw),kept=!!k&&R.writeRaw(s,null,rec.raw).ok;
  if(!kept)data={lessons:[],active:null},baseRaw=null;
  loadNotices.push(kept?`저장된 학습 기록을 읽을 수 없어 원본을 브라우저 저장소의 "${k}" 항목에 보관했어요.`:'저장된 학습 기록을 읽을 수 없어요. 원본을 지키기 위해 이 탭은 기록을 저장하지 않아요. 브라우저 개발자 도구에서 원본을 백업해 주세요.')}
 const r=P.readProfile(s);if(r.status==='corrupt'){const k=safeCopy(s,P.PROFILE_KEY,r.raw);loadNotices.push(k?`저장된 프로필을 읽을 수 없어 원본을 "${k}" 항목에 보관했어요. 프로필을 다시 설정해 주세요.`:'저장된 프로필을 읽을 수 없고 원본을 따로 보관하지도 못했어요. 원본을 지키기 위해 보관할 수 있을 때까지 새 프로필은 이 창에만 적용돼요.')}
 reloadFromStorage()}
function notices(m){const list=[...loadNotices,...diagNotices];if(!storageOk)list.unshift('브라우저 저장소를 사용할 수 없어 프로필과 학습 기록이 이 창에만 유지돼요. 창을 닫기 전에 설정 → 데이터에서 백업을 저장해 주세요.');for(const t of list){const n=E('div','msg notice',t);n.setAttribute('role','status');m.append(n)}}
function current(){return data.lessons.find(l=>l.id===data.active)||null}
/** Imported records may lack a usable `events` list. Reading never rewrites the record or invents history; the first real
    learner action starts a list, keeping any unreadable original value aside (`eventsUnreadable`) instead of discarding it. */
function eventsOf(l){return Array.isArray(l.events)?l.events.filter(x=>x&&typeof x==='object'&&typeof x.what==='string'):[]}
function eventLog(l){if(!Array.isArray(l.events)){if(l.events!==undefined&&!('eventsUnreadable' in l))l.eventsUnreadable=l.events;l.events=[]}return l.events}
function track(l,what){eventLog(l).push({at:new Date().toISOString(),what});l.updatedAt=Date.now();persist()}
function toast(s){const m=$('#message');if(m)m.textContent=s;else alert(s)}
function button(label,action,cls='btn'){const b=E('button',cls,label);b.addEventListener('click',action);return b}
function area(id,placeholder,val='',rows=5){const t=E('textarea','textarea');t.id=id;t.rows=rows;t.placeholder=placeholder;t.value=val;return t}
/* Unsent self-explanation drafts (D3): debounced into lesson.draftInProgress — never into lesson.drafts,
   which only holds explanations the learner explicitly submitted. Flushed before any re-render and when the page is hidden. */
let pendingDraft=null,draftTimer=0;
function queueDraft(id,text){pendingDraft={id,text};clearTimeout(draftTimer);draftTimer=setTimeout(flushDraft,500)}
function flushDraft(){clearTimeout(draftTimer);const p=pendingDraft;pendingDraft=null;if(!p||!canWrite())return;const l=data.lessons.find(x=>x.id===p.id);if(!l)return;
 const unsent=p.text.trim()&&p.text!==(l.drafts.at(-1)?.text||'');if(unsent)l.draftInProgress={text:p.text,at:Date.now()};else if(l.draftInProgress)delete l.draftInProgress;else return;persist()}
addEventListener('pagehide',flushDraft);document.addEventListener('visibilitychange',()=>{if(document.hidden)flushDraft()});
function readerCard(m){if(lockUnsupported){const c=panel(m,'이 브라우저에서는 학습 기록을 저장할 수 없어요');c.id='readerCard';c.dataset.reason='no-locks';
  c.append(E('p','sub','여러 탭이 같은 기록을 동시에 덮어쓰지 않게 하는 기능(Web Locks)을 이 브라우저가 지원하지 않아요. 기록이 사라지지 않도록 이 탭은 저장된 기록을 보여 주기만 하고 아무것도 바꾸지 않아요.'),E('div','info',`저장된 탐험 기록 ${data.lessons.length}개`),E('p','hint','최신 Chrome, Edge, Firefox 또는 Safari에서 열어 주세요.'));return}
 const c=panel(m,'다른 탭에서 CURIVEN을 사용하고 있어요');c.id='readerCard';if(handing||gateProblem){const h=E('p','msg',gateProblem||'다른 탭이 저장을 마무리하기를 기다리고 있어요. 끝나면 이 탭에서 이어서 할 수 있어요.');h.id='handoverNote';c.append(h)}c.append(E('p','sub','기록이 서로 덮어써 사라지지 않도록, 학습은 한 번에 한 탭에서만 이어갈 수 있어요. 이 탭은 저장된 최신 기록을 보여 주기만 해요.'),E('div','info',`저장된 탐험 기록 ${data.lessons.length}개`));if(profile){const pr=E('p','hint',`프로필: ${P.summary(profile)}`);pr.id='readerProfile';c.append(pr)}
 if(orphanInputs.length){const o=E('div','msg');o.id='orphanInputs';o.append(E('strong','','이 탭에서 저장되지 않은 입력이에요. 필요하면 복사해 두세요.'));for(const v of orphanInputs)o.append(E('div','old',v));c.append(o)}
 const row=E('div','actions');row.append(button('이 탭에서 계속하기',()=>claim(true).then(render)));c.append(row,E('p','hint spaced','이 탭에서 계속하면 다른 탭은 읽기 전용으로 바뀌어요. 다른 탭을 닫으면 이 탭이 자동으로 이어받아요.'))}
function conflictCard(m){const c=panel(m,'다른 곳에서 기록이 바뀌었어요');c.id='conflictCard';c.append(E('p','sub','이 탭이 마지막으로 읽은 뒤 저장된 기록이 바뀌어서, 덮어쓰지 않도록 이 탭의 마지막 변경은 저장하지 않았어요.'),E('div','msg','최신 기록을 불러오기 전에 설정 → 데이터에서 백업을 저장하면 이 탭에 남아 있는 내용을 파일로 보관할 수 있어요.'));
 const row=E('div','actions');row.append(button('최신 기록 불러오기',()=>{if(hasLock&&releaseGate){writerSetup();access='writer'}else{reloadFromStorage();access='reader';if(!hasLock&&!lockUnsupported)waitTurn()}render()}));c.append(row)}
/* Text the learner typed but has not saved survives any re-render of the same screen (status polling, settings,
   a lesson arriving): fields are matched by id, and only when the lesson and stage are unchanged. */
/* A re-render (feedback arriving, status polling) keeps keyboard focus and the caret where the learner left them:
   the same element (by id) is focused again without scrolling. Nothing moves when focus was outside the page body. */
function focusWithin(){const a=document.activeElement;if(!a||!a.id||!$('#main').contains(a))return null;return {id:a.id,sel:'selectionStart' in a&&a.selectionStart!=null?[a.selectionStart,a.selectionEnd]:null}}
function refocus(had){if(!had)return;const el=document.getElementById(had.id);if(!el||el===document.activeElement||!el.closest('#main'))return;if(had.sel&&el.setSelectionRange)try{el.setSelectionRange(...had.sel)}catch{}el.focus({preventScroll:true})} // selection first: setting it on a focused field makes the browser scroll to the caret
/* Explanation versions the learner opened or closed stay that way across a re-render of the same screen. Read from the
   page itself, because the 'toggle' event that records them is delivered later and a re-render can come first. */
function openFolds(){return {active:data.active,stage:current()?.stage,ids:[...document.querySelectorAll('#main details.draft-earlier[id], #main details.xr-round[id]')].map(d=>[d.id,d.open])}}
function restoreFolds(k){if(!k||k.active!==data.active||k.stage!==current()?.stage)return;for(const [id,o] of k.ids){const d=document.getElementById(id);if(d&&d.closest('#main')&&d.open!==o)d.open=o}}
function unsentInputs(){return {active:data.active,stage:current()?.stage,fields:[...document.querySelectorAll('#main [data-dirty][id]')].filter(el=>'value' in el).map(el=>[el.id,el.value])}}
function restoreInputs(k){if(!k||k.active!==data.active||k.stage!==current()?.stage)return;for(const [id,v] of k.fields){const el=document.getElementById(id);if(el&&el.closest('#main')&&!el.dataset.dirty&&el.value!==v){el.value=v;el.dataset.dirty='1';el.dispatchEvent(new Event('input',{bubbles:true}))}}}
function render(){flushDraft();const keep=unsentInputs(),had=focusWithin(),folds=openFolds(),l=current(),stage=l?l.stage:0;$('#nav').replaceChildren(...steps.map(([name,desc],i)=>{const b=button(`${i+1}. ${name}`,()=>{l.stage=i;persist();render()},'navitem'+(l&&stage===i?' active':''));b.disabled=!l||i>l.maxStage;return b}));const m=$('#main');m.replaceChildren();notices(m);layoutFor(l,stage);let broken=null;try{if(access==='reader'||access==='pending')readerCard(m);else if(access==='conflict')conflictCard(m);else if(!profile)onboarding(m);else if(!l)homeHero(m);else if(stage===0)(l.lesson?home(m,l):preparePanel(m,l));else if(stage===1)story(m,l);else if(stage===2)practice(m,l);else if(stage===3)technical(m,l);else if(stage===4)explain(m,l);else if(stage===5)done(m,l);else throw Error('unknown stage');if(l?.material&&l.lesson&&(stage===1||stage===2)&&access!=='reader'&&access!=='conflict'){const card=m.querySelector('section.card');if(card)materialViewer(card,l)}if(l&&l.lesson&&stage>=1&&!view&&profile&&canWrite())mountHelp(m,l)}catch(e){broken=e}if(broken){m.replaceChildren();notices(m);damagedCard(m,l,broken)}restoreInputs(keep);restoreFolds(folds);refocus(had);for(const f of [()=>graph(broken?null:l),()=>journal(l)])try{f()}catch(e){console.error('CURIVEN: render part failed',e)}const viewer=document.getElementById("atlasMiniBtn");if(viewer){viewer.disabled=!(l&&l.lesson)&&!data.lessons.some(x=>x.complete&&x.lesson)}}
/** A record the page cannot show (damaged or from an unknown format): said plainly; the record itself is not changed. */
function damagedCard(m,l,err){console.error('CURIVEN: cannot render exploration',err);const c=panel(m,'이 탐험을 화면에 표시할 수 없어요');c.id='damagedCard';
 c.append(E('p','sub','저장된 기록의 일부가 이 화면에 필요한 형식이 아니에요. 기록은 바꾸거나 지우지 않았어요.'),E('p','hint','설정 → 데이터에서 백업을 저장해 두면 이 기록을 파일로 보관할 수 있어요.'));
 const row=E('div','actions');if(canWrite()&&l)row.append(button('다른 탐험 고르기',()=>{data.active=null;persist();render()}));row.append(button('설정 → 데이터',()=>openSettings('data'),'btn secondary'));c.append(row)}
function panel(m,title,eyebrow=''){const c=E('section','card');if(eyebrow)c.append(E('div','eyebrow',eyebrow));c.append(E('h2','',title));m.append(c);return c}
/** A learning stage: the stable stage label, the exploration it belongs to, and the stage heading (shared copy rules, copy.js). */
function stagePanel(m,l,stage,{heading,sub,context=true}={}){const sc=C.stageCopy(stage,l.lesson),c=E('section','card stage');c.dataset.stage=String(stage);
 const top=E('div','stage-top');top.append(E('span','eyebrow stage-label',sc.label));if(context){const t=E('span','stage-context',C.identity(l).title);t.id='stageContext';top.append(t)}
 c.append(top,E('h2','',heading||sc.heading));const lead=sub??sc.sub;if(lead)c.append(E('p','sub',lead));m.append(c);return c}
function setStage(l,st){l.stage=st;l.maxStage=Math.max(l.maxStage,st);persist();render();if(st===5&&l.complete)openAtlas(l)}
function inputField(c,label,el,note){const f=E('div','field');f.append(E('label','',label),el);if(note)f.append(E('p','hint',note));c.append(f);return el}
function home(m,l){const c=panel(m,'이 탐험을 이어서 할까요?','시작');
 c.append(E('div','info',C.identity(l).title));const row=E('div','actions resume-actions');row.append(button(l.lesson?'이어서 학습하기 →':'학습 자료 준비하기 →',()=>{if(l.lesson)setStage(l,l.stage||1);else prepare(l)}),button('다른 주제로 시작',()=>{data.active=null;persist();render()},'btn secondary'));c.append(row)}
/* Home, onboarding and lesson preparation have nothing to navigate yet: one centred column, no side panels
   (design spec p.3). The single settings entry (gear + 설정) moves to the top bar there and back to the sidebar in a lesson. */
function layoutFor(l,stage){const focus=canWrite()&&(!profile||!l||(!l.lesson&&stage===0));document.body.classList.toggle('focus-mode',focus);
 const btn=document.getElementById('settingsBtn'),slot=focus?document.getElementById('topSettingsSlot'):document.querySelector('.side-actions');if(btn&&slot&&btn.parentElement!==slot)slot.append(btn);
 const u=document.getElementById('universeBtn');if(u)u.hidden=!(focus&&data.lessons.some(x=>x.complete&&x.lesson))}
function interestEditor(c,initial){const list=initial.slice(),f=E('div','field');f.append(E('label','','관심사·취미'));const chips=E('div','chips');chips.id='interestChips';const row=E('div','add-row'),inp=E('input','input');inp.id='interestInput';inp.placeholder='예: 추리 소설, 등산, 홈베이킹';inp.setAttribute('aria-label','관심사 추가');
 const draw=()=>chips.replaceChildren(...list.map((x,i)=>{const ch=E('span','chip',x);const del=button('×',()=>{list.splice(i,1);draw()},'chip-x');del.setAttribute('aria-label',`${x} 삭제`);ch.append(del);return ch}));
 const add=()=>{const next=P.splitInterests([...list,...P.splitInterests(inp.value)]);if(next.length===list.length&&inp.value.trim()&&list.length>=P.LIMITS.interests)toast(`관심사는 ${P.LIMITS.interests}개까지 저장할 수 있어요.`);list.splice(0,list.length,...next);inp.value='';draw()};
 inp.addEventListener('keydown',e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();add()}});row.append(inp,button('추가',add,'btn minor'));f.append(chips,row,E('p','hint','Enter 또는 쉼표로 여러 개를 추가할 수 있어요. 주제와 자연스럽게 이어지는 관심사만 이야기에 쓰여요.'));c.append(f);draw();
 return ()=>P.splitInterests([...list,...P.splitInterests(inp.value)])}
function selectOf(id,options,value){const s=E('select','select');s.id=id;for(const [v,t] of Object.entries(options)){const op=E('option','',t);op.value=v;s.append(op)}s.value=value;return s}
function profileForm(c,p){const interests=interestEditor(c,p.interests);
 const meaning=inputField(c,'그 관심사가 왜 즐겁거나 의미 있나요? (선택)',area('meaning','예: 작은 단서를 모아 범인을 좁혀 가는 과정이 짜릿해요.',p.meaning,3),'이야기의 장면과 질문을 고를 때 참고해요.');
 const approach=inputField(c,'선호하는 학습 방식',selectOf('approach',P.APPROACHES,p.approach));
 const depth=inputField(c,'원하는 설명 깊이',selectOf('depth',P.DEPTHS,p.depth));
 const nick=inputField(c,'불러 드릴 이름 (선택)',E('input','input'));nick.id='nickname';nick.maxLength=P.LIMITS.nickname;nick.placeholder='비워 두어도 괜찮아요';nick.value=p.nickname;
 return ()=>({nickname:nick.value,interests:interests(),meaning:meaning.value,approach:approach.value,depth:depth.value})}
function onboarding(m){const c=panel(m,'처음 오셨네요. 당신을 조금 알려 주세요');c.id='onboarding';c.append(E('p','sub','한 번만 설정하면 다음부터는 배우고 싶은 주제만 입력하면 돼요. 모든 항목은 선택이며 언제든 설정에서 바꿀 수 있어요.'));
 const legacy=P.legacyInterests(data.lessons);if(legacy.length)c.append(E('div','info','이전 탐험 기록에 남아 있던 관심사를 불러왔어요. 확인한 뒤 저장해 주세요.'));
 const read=profileForm(c,P.normalizeProfile({interests:legacy,depth:P.legacyDepth(data.lessons)}));
 c.append(E('p','hint','프로필은 이 브라우저에만 저장되고, AI 요청(연결한 ChatGPT 또는 로컬 Ollama)에만 포함돼요. 학습 기록과는 따로 보관돼요.'));
 const row=E('div','actions');const save=v=>{if(saveProfile(v)==='conflict')toast('다른 탭에서 이미 프로필을 저장했어요. 저장된 프로필을 불러왔어요.');render()};
 row.append(button('저장하고 시작하기 →',()=>save(read())),button('건너뛰기',()=>save({}),'btn secondary'));c.append(row)}
function newRecord(topic,interest,level,question=topic){return {id:(typeof crypto.randomUUID==='function'?crypto.randomUUID():'lesson-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2,10)),topic,interest,level,question:String(question||''),stage:0,maxStage:0,lesson:null,prediction:'',scenarios:[],drafts:[],feedback:null,events:[],createdAt:Date.now(),updatedAt:Date.now(),complete:false}}
function start(topic){if(!topic){toast('학습하고 싶은 주제를 입력해 주세요.');return}if(topic.length>160){toast('주제를 조금 더 짧게 적어 주세요.');return}const l=newRecord(topic,profile.interests.join(', ').slice(0,300),profile.depth);data.lessons.push(l);data.active=l.id;track(l,'새로운 주제: '+topic);prepare(l)}
/* Every state-changing request carries the per-server CSRF token the server embedded in this page. */
const CSRF=document.querySelector('meta[name="curiven-csrf"]')?.content||'';
async function post(path,body,signal){const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json','X-CURIVEN-CSRF':CSRF},body:JSON.stringify(body||{}),signal});let j={};try{j=await r.json()}catch{}if(!r.ok||!j.ok){const e=Error(j.reason==='csrf'?'서버가 다시 시작됐어요. 페이지를 새로고침해 주세요.':(j.error||`오류 ${r.status}`));e.code=j.code||null;e.status=r.status;throw e}return j}
/* After an AI failure, re-read the connection: an expired or revoked sign-in then shows as "reconnect"
   instead of the app still looking online. Quota errors keep the connection and show the usage link. */
function afterAiError(e){if(e?.status===401||e?.status===429||e?.status===403||e?.code==='model_not_selected')status(false)}
async function api(mode,body,signal){const j=await post('/api/ai',{mode,...body},signal);return {data:j.data,provider:j.provider,model:j.model}}
function aiName(){return provider.provider==='chatgpt'?'ChatGPT':provider.provider==='ollama'?'로컬 AI(실험)':'AI'}
function lessonPrompt(l){return `당신은 한국어 호기심 기반 AI 학습 설계자입니다. 다음 학습 주제로 학습 자료 JSON 객체 하나만 생성하세요. 주제: ${l.topic}.\n${P.promptText(latestProfile())}\n관심사 중 주제와 자연스럽게 이어지는 것이 있을 때만 이야기의 배경으로 쓰고, 억지로 연결하지 마세요. 설명 깊이와 학습 방식은 프로필을 따르세요.\n호기심 유발 이야기는 정답을 먼저 알려주지 말고, 정확한 원리 설명에서는 비유를 제거하세요. 실제 조작한 적 없는 활동을 실제 실험으로 표현하지 마세요.\n처음 배우는 학습자도 따라올 수 있게: 아직 모를 수 있는 용어 1~4개를 prerequisites에 쉬운 말과 짧은 예로 먼저 풀고, 사고 실험의 질문·선택지에는 먼저 풀어 둔 용어만 쓰세요. 배우지 않은 용어의 뜻을 맞히는 문제를 만들지 말고, 각 사고 실험에 정답을 말하지 않는 hint를 넣으세요. technical 단락은 주제에 맞을 때만 plain(쉬운 말)·example(예)·steps(원인→결과 단계)·misread(흔한 오해)·conditions(조건과 한계)를 채우세요. 과정·인과 흐름이나 헷갈리기 쉬운 비슷한 개념이 있으면 그 단락 1~2개에 visual을 넣으세요(순수하게 말로 된 개념이면 생략): 과정·인과 흐름은 {"type":"flow","title":"제목","relation":"sequence|cause|possible","steps":[{"label":"단계","detail":"한 문장"}]}, 비슷한 개념의 구별은 {"type":"compare","title":"제목","columns":["A","B"],"rows":[{"aspect":"기준","values":["A","B"]}]}. 숫자·통계를 지어내지 마세요. reading에는 확인해 볼 개념과 검색어만 쓰고 제목·저자·연도·URL은 쓰지 마세요. 반환 형식 (반드시 JSON만): {"title":"학습 제목","hook":"호기심 한 문장","prerequisites":[{"term":"용어","plain":"쉬운 말 설명","example":"짧은 예"}],"story":"짧은 관심사 기반 이야기","prediction":"예측 질문","scenarios":[{"title":"상황을 나타내는 짧은 제목","question":"질문","options":["선택1","선택2","선택3"],"answerIndex":0,"hint":"정답을 말하지 않는 단서","reason":"근거"}],"concepts":[{"id":"k1","name":"개념","description":"정의"},{"id":"k2","name":"개념","description":"정의"},{"id":"k3","name":"개념","description":"정의"}],"connections":[{"from":"k1","to":"k2","why":"연결 이유"}],"technical":[{"heading":"핵심 원리","plain":"쉬운 말","example":"구체적 예","steps":["1단계","2단계"],"misread":"흔한 오해와 실제","conditions":"조건과 한계","text":"비유 없는 정확한 설명","visual":null}],"explainPrompt":"자기 설명 질문","limitations":"한계","reading":[{"claim":"확인할 개념","query":"검색어","kind":"자료 종류"}]}. 사고 실험 2~3개, 개념 4~6개, 정확한 설명 단락 3~5개를 채우세요. 연결 ID를 실제 개념 ID에 맞추세요.`}
function normalizeLesson(v){if(!v||typeof v!=='object'||!v.title||!v.story||!v.prediction||!v.explainPrompt)throw Error('필수 학습 자료 항목이 없어요.');if(!Array.isArray(v.concepts)||!Array.isArray(v.scenarios)||!Array.isArray(v.technical)||v.concepts.length<2||!v.scenarios.length)throw Error('개념·사고 실험·기술 설명이 필요해요.');const ids=new Set(v.concepts.map(c=>c.id));if(!v.concepts.every(c=>typeof c.id==='string'&&typeof c.name==='string'&&typeof c.description==='string')||ids.size!==v.concepts.length)throw Error('개념 자료에 문제가 있어요.');if(!v.scenarios.every(s=>Array.isArray(s.options)&&s.options.length>=2&&Number.isInteger(s.answerIndex)&&s.answerIndex>=0&&s.answerIndex<s.options.length&&s.question&&s.reason))throw Error('선택지 정보가 올바르지 않아요.');v.connections=(Array.isArray(v.connections)?v.connections:[]).filter(e=>ids.has(e.from)&&ids.has(e.to));v.limitations=String(v.limitations||'');return window.CuriTutor.normalizeExtras(v)}
// Answer options are shuffled once at install (answerIndex remapped), removing model answer-position bias.
function installLesson(l,v,source,generator){try{const nv=normalizeLesson(v);if(l.material)CuriMaterial.groundLesson(nv,l.material);else for(const k of ['concepts','technical'])for(const x of nv[k]||[])if(x&&typeof x==='object')delete x.sources;l.lesson=L.shuffleScenarios(nv);l.profileUsed=P.aiPayload(profile);l.generatedBy=generator||{provider:'manual-import'};const c=inflight.get('gen:'+l.id);if(c){inflight.delete('gen:'+l.id);c.abort()}genError.delete(l.id);track(l,`학습 자료 준비 (${source})`);
 l.stage=Math.max(l.stage,1);l.maxStage=Math.max(l.maxStage,1);persist();if(data.active===l.id)render()}catch(e){toast('자료를 불러오지 못했어요: '+e.message)}}
/* One generation per lesson (D4). Results are matched to the request that produced them; cancelled,
   superseded, or already-prepared lessons ignore late responses, and the learner is never navigated away. */
function prepare(l){if(!provider.online||l.lesson||inflight.has('gen:'+l.id)||!canWrite()){render();return}
 const id=l.id,key='gen:'+id,ctl=new AbortController();inflight.set(key,ctl);genError.delete(id);genStart.set(id,Date.now());tickPrepare();render();
 const p=latestProfile(),body={topic:l.topic,level:p.depth,profile:P.aiPayload(p)};if(l.material&&window.CuriMaterial)body.material=window.CuriMaterial.lessonPayload(l.material);
 api('lesson',body,ctl.signal).then(r=>{if(inflight.get(key)!==ctl)return;inflight.delete(key);const cur=data.lessons.find(x=>x.id===id);if(!cur||cur.lesson||!canWrite())return;installLesson(cur,r.data,aiName(),{provider:r.provider,model:r.model,at:Date.now()})})
 .catch(e=>{if(inflight.get(key)!==ctl)return;inflight.delete(key);const net=e instanceof TypeError&&!e.status;genError.set(id,net?'CURIVEN 서버와 연결이 끊겼어요.':e.message);afterAiError(e);if(data.active===id)render()})}
function cancelGeneration(id){const c=inflight.get('gen:'+id);if(c){inflight.delete('gen:'+id);c.abort()}render()}
/* Elapsed time while a lesson is being made (text only; the status line itself is announced once). */
const genStart=new Map();let prepTimer=0;
function tickPrepare(){clearInterval(prepTimer);prepTimer=setInterval(()=>{const el=document.getElementById('prepareElapsed'),l=current();if(!l||!inflight.has('gen:'+l.id)){if(![...inflight.keys()].some(k=>k.startsWith('gen:')))clearInterval(prepTimer);return}if(el){const s=Math.floor((Date.now()-(genStart.get(l.id)||Date.now()))/1000);el.textContent=`${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`}},1000)}
/* The everyday flow: the topic, one status line, cancel / retry. The prompt-copy and JSON-paste fallback is a
   development tool, shown only when the server runs with CURIVEN_DEV_TOOLS=1 — never because generation is slow or failed. */
function preparePanel(m,l){const gen=inflight.has('gen:'+l.id),err=genError.get(l.id);
 // Same quiet frame as home: the motif (its halo breathes only while the lesson is being made), the question, one status.
 const c=E('section','home prepare');c.id='preparePanel';m.append(c);
 c.append(homeMotif(gen),E('p','home-eyebrow',gen?'Preparing your exploration':'Your exploration'),E('h2','',gen?'탐험을 준비하고 있어요':err?'탐험을 준비하지 못했어요':'탐험 준비'));
 const id=C.identity(l),topic=E('p','q prepare-topic',id.question||'수업 자료에서 시작하는 탐험');c.append(topic);
 if(id.file)c.append(E('p','home-sub',`수업 자료: ${id.file.name}`));
 const msg=E('p',err?'home-status msg':'home-status');msg.id='prepareStatus';msg.setAttribute('role','status');
 if(gen){msg.append(E('span','',`${aiName()}로 이야기와 생각 실험을 만들고 있어요. 보통 1~2분 걸려요. `));const t=E('span','tiny prepare-elapsed','0:00');t.id='prepareElapsed';t.setAttribute('aria-hidden','true');msg.append(t)}
 else if(err)msg.textContent=err+' 입력한 주제는 그대로 남아 있어요.';
 else if(provider.online)msg.textContent='아직 이 탐험의 학습 자료가 없어요.';
 else if(provider.provider==='chatgpt'&&provider.needsModel)msg.textContent='ChatGPT는 연결됐어요. 사용할 모델을 먼저 골라 주세요.';
 else msg.textContent='AI가 연결되지 않았어요. 설정에서 ChatGPT를 연결하면 탐험을 만들 수 있어요.';
 c.append(msg);if(gen)c.append(E('p','home-hint','이 창을 닫거나 새로고침하면 준비가 멈춰요.'));
 const act=E('div','actions prepare-actions');
 if(gen)act.append(button('준비 취소',()=>cancelGeneration(l.id),'btn secondary'));
 else if(provider.online)act.append(button(err?'다시 시도':'탐험 만들기',()=>prepare(l)));
 else act.append(button(provider.needsModel?'모델 고르기':'AI 연결하기',()=>openSettings('ai')));
 if(!gen)act.append(button('다른 주제로 시작',()=>{data.active=null;persist();render()},'btn secondary'));c.append(act);
 if(provider.devTools)devLessonTools(c,l)}
function devLessonTools(c,l){const d=E('details','note dev-tools');d.id='devTools';d.append(E('summary','','개발자 도구 · 수동 학습 자료'),E('p','hint','개발 모드(CURIVEN_DEV_TOOLS=1)에서만 보여요.'));
 const row=E('div','actions');row.append(button('AI 생성 프롬프트 복사',async()=>{try{await navigator.clipboard.writeText(lessonPrompt(l));toast('프롬프트를 복사했어요.')}catch{toast('브라우저가 클립보드를 허용하지 않아요.')}},'btn secondary'));d.append(row);
 const t=area('import-lesson','JSON을 붙여 넣으세요','',7);d.append(t);const n=E('div','actions');n.append(button('학습 자료 가져오기',()=>{try{installLesson(l,JSON.parse(t.value),'JSON 가져오기')}catch(e){toast(e.message)}}));d.append(n);c.append(d)}
function story(m,l){const d=l.lesson,c=stagePanel(m,l,1,{heading:C.identity(l).title,sub:d.hook||'',context:false});prereqBlock(c,l);c.append(E('div','story',d.story));const q=E('div','note');q.append(E('p','q',d.prediction));const t=area('prediction','어떤 일이 일어날 것 같나요? 짐작이어도 괜찮아요.',l.prediction,4);q.append(t);const row=E('div','actions');row.append(button('예상 남기고 계속하기 →',()=>{if(t.value.trim().length<3){toast('예상을 한 문장 정도 적어 주세요.');return}l.prediction=t.value.trim();delete l.predictionUnsure;track(l,'나의 예상 기록');setStage(l,2)}),
 // Guessing is never required: the learner may go on without a prediction (no penalty; recorded honestly).
 button('예상 없이 둘러보기',()=>{if(t.value.trim())return toast('적은 예상이 있어요. ‘예상 남기고 계속하기’로 남겨 주세요.');l.prediction='';l.predictionUnsure=true;track(l,'예상 없이 계속함 (잘 모르겠어요)');setStage(l,2)},'btn secondary'));q.append(row,E('p','hint','예상은 채점하지 않아요.'));c.append(q)}
function practice(m,l){const d=l.lesson,c=stagePanel(m,l,2);d.scenarios.forEach((s,i)=>{const rec=l.scenarios.find(x=>x.i===i),box=E('div','concept');box.append(E('div','eyebrow',`생각 실험 ${i+1}`),E('h3','',L.scenarioTitle(s.title)||'생각 실험'),E('p','spaced',s.question));scenarioHelp(box,l,s,i,rec);const choices=E('div');let picked=rec?.choice??null;s.options.forEach((o,j)=>{const opt=button(o,()=>{picked=j;choices.querySelectorAll('button').forEach((b,k)=>{b.className='opt'+(k===j?' selected':'')})},'opt'+(picked===j?' selected':''));if(rec){opt.disabled=true;if(j===s.answerIndex)opt.classList.add('right');else if(j===picked)opt.classList.add('wrong')}choices.append(opt)});box.append(choices);if(!rec){const row=E('div','actions');row.append(button('예상 확인하기',()=>{if(picked===null){toast('하나를 선택해 주세요.');return}l.scenarios.push({i,choice:picked,at:Date.now()});track(l,'사고 실험 '+(i+1)+' 완료');render()}),
  button('잘 모르겠어요 — 해설 보기',()=>{l.scenarios.push({i,choice:null,unsure:true,at:Date.now()});track(l,'사고 실험 '+(i+1)+': 잘 모르겠다고 기록');render()},'btn secondary'));box.append(row)}else{box.append(E('p','info',s.reason));box.append(E('p','hint spaced',rec.unsure?'괜찮아요. 해설을 천천히 읽어 보세요.':rec.choice===s.answerIndex?'예상과 해설이 같았어요.':'예상과 다른 결과예요. 어떤 조건이 달랐는지 살펴보세요.'))}scenarioAsk(box,l,i,rec);c.append(box)});boundarySituations(c,l);if(l.scenarios.length>=d.scenarios.length){
 // Compare the story-stage prediction with what the thought experiments showed; reflection is the learner's own, optional.
 const cmp=E('div','note');cmp.id='predictionCompare';cmp.append(E('h3','','처음 예상과 비교해 보기'),E('div','old','처음의 내 예상: '+(l.prediction||(l.predictionUnsure?'(잘 모르겠다고 하고 넘어감)':'(기록 없음)'))));
 d.scenarios.forEach((s,i)=>{const r=l.scenarios.find(x=>x.i===i);if(r)cmp.append(E('p','hint',r.unsure||r.choice==null?`사고 실험 ${i+1}: 잘 모르겠다고 기록 · 해설의 결과 “${s.options[s.answerIndex]}”`:`사고 실험 ${i+1}: 내 선택 “${s.options[r.choice]??'?'}” · 해설의 결과 “${s.options[s.answerIndex]}” — ${r.choice===s.answerIndex?'일치':'다름'}`))});
 const t=area('reflection','처음 예상에서 바뀐 생각이나 놓쳤던 조건을 내 말로 적어 보세요. (선택)',l.reflection||'',3);t.style.marginTop='12px';cmp.append(t);c.append(cmp);
 c.append(button('원리 알아보기 →',()=>{const r=t.value.trim();if(r&&r!==l.reflection){l.reflection=r.slice(0,2000);eventLog(l).push({at:new Date().toISOString(),what:'처음 예상과 결과를 비교함'})}track(l,'사고 실험을 마침');setStage(l,3)}))}}
function technical(m,l){const d=l.lesson,c=stagePanel(m,l,3);
 // The lesson's concept definitions were never shown in the flow before; they come first here.
 const ks=E('div','key-concepts');ks.id='keyConcepts';ks.append(E('h3','','이 탐험의 핵심 개념'));for(const k of d.concepts){const r=E('p','');r.append(E('strong','',k.name),document.createTextNode(' — '+k.description));if(l.material){const src=CuriMaterial.verify(k.sources,l.material);r.append(E('span','tiny material-tag',src.length?' · 자료 '+[...new Set(src.map(s=>CuriMaterial.label(l.material,s.page)))].join(', '):' · AI 보충'))}ks.append(r)}c.append(ks);
 d.technical.forEach((x,i)=>{const b=E('section','concept tech-section');const hd=E('h3','');hd.append(E('span','tech-num',String(i+1)),document.createTextNode(x.heading));b.append(hd);techLayers(b,x,l.id+'|tech|'+i);materialRefs(b,l,x);if(canWrite())helpLink(b,l,i,x.heading);c.append(b)});materialViewer(c,l);sourcesBlock(c,l);c.append(button('이해한 내용 정리하기 →',()=>{track(l,'개념 설명을 읽음');setStage(l,4)}))}
function explain(m,l){const d=l.lesson,c=stagePanel(m,l,4),inv=C.explainInvite(d);if(inv.question){const q=E('p','q explain-question',inv.question);q.id='explainQuestion';c.append(q)}
 const restored=l.draftInProgress?.text,last=l.drafts.at(-1)?.text||'',t=area('draft','정해진 형식은 없어요. 이해한 만큼, 떠오르는 순서대로 적어 보세요.',restored??last,9);t.setAttribute('aria-label','내가 이해한 내용');t.addEventListener('input',()=>{queueDraft(l.id,t.value);syncEdit(l,t)});c.append(t);
 explainScaffold(c,l,inv,t);
 if(restored!=null){const h=E('p','hint','저장하지 않은 초안을 불러왔어요.');h.id='draftRestored';c.append(h)}
 if(l.drafts.length)c.append(E('p','hint','고쳐 쓰면 새 버전으로 저장돼요. 이전 설명도 그대로 남아요.'));
 // Status only when there is something to know (no AI); no standing disclaimer. "Reviewing" is shown where the
 // feedback will appear (in the latest explanation, below), not here.
 // The explanation is optional (B3): the learner may finish without one. Unsent text stays an unsent draft.
 if(!l.drafts.length){const o=E('p','hint','설명은 쓰지 않아도 마무리할 수 있어요. 적다 만 글은 초안으로 남아요.');o.id='explainOptional';c.append(o)}
 const reviewing=inflight.has('fb:'+l.id);if(!provider.online){const msg=E('div','msg','AI가 연결되지 않았어요. 설명은 저장되고, 연결한 뒤 피드백을 받을 수 있어요.');msg.id='explainStatus';msg.setAttribute('role','status');c.append(msg)}const row=E('div','actions');
 // After saving, keyboard focus goes to the heading of the explanation just saved (right below), never scrolling the page.
 const submit=button(provider.online?'설명 저장하고 피드백 받기':'내 설명 저장하기',()=>{const text=t.value.trim();if(text.length<12){toast('한두 문장만 더 적어 주세요. 모르는 부분은 모른다고 적어도 괜찮아요.');return}if(busy)return;clearTimeout(draftTimer);pendingDraft=null;delete l.draftInProgress;const draft={text,at:Date.now(),feedback:null};l.drafts.push(draft);track(l,'이해한 내용을 설명함');if(provider.online)requestFeedback(l,draft);else render();document.getElementById('currentTitle')?.focus({preventScroll:true})});submit.disabled=reviewing;row.append(submit,button('학습 마무리하기 →',()=>{if(!l.complete){l.complete=true;track(l,'탐험 완료');setStage(l,5);notionAfterComplete(l);return}setStage(l,5)},'btn secondary'));c.append(row);
 if(l.drafts.length)draftHistory(c,l,d,reviewing,t);
 boundaryApply(c,l)}
/* Q4-A: what matters right after writing comes first — the latest SAVED explanation with ITS feedback (or its own
   state: being read, failed, none). Earlier versions follow folded, each with a one-line summary, and open on request
   (or while one of their conversations is still waiting). Older feedback is never shown as the latest explanation's,
   and unsaved edits are named as unsaved. Presentation only: no record is changed, merged or removed. */
const FB_STATE={ok:'AI 피드백 있음',error:'AI 피드백 못 받음',invalid:'AI 피드백 형식 오류',none:'AI 피드백 없음'};
function draftFeedback(draft,ids){if(!draft.feedback)return {state:draft.feedbackError?'error':'none',f:null};try{return {state:'ok',f:L.validateFeedback(draft.feedback,ids,draft.text)}}catch{return {state:'invalid',f:null}}}
function draftHistory(c,l,d,reviewing,t){const ids=d.concepts.map(x=>x.id),N=l.drafts.length,h=E('div','concept');h.id='draftHistory';
 const cur=E('section','current-expl');cur.setAttribute('aria-labelledby','currentTitle');
 const title=E('h3','current-title',`내 최신 설명 · 설명 ${N}`);title.id='currentTitle';title.tabIndex=-1;cur.append(title);
 const edit=E('p','hint edit-state','');edit.id='editState';edit.setAttribute('role','status');cur.append(edit);
 draftVersion(cur,l,l.drafts[N-1],N,ids,d,{current:true,reviewing});h.append(cur);
 if(N>1){const ew=E('section','earlier');ew.id='earlierExplanations';ew.setAttribute('aria-labelledby','earlierTitle');const et=E('h3','earlier-title',`이전 설명 ${N-1}개`);et.id='earlierTitle';ew.append(et);
  const hs=typeof helpState!=='undefined'?helpState.get(l.id):null;
  for(let n=N-1;n>=1;n--){const dr=l.drafts[n-1],k=`${l.id}|old|${dr.at}`,det=E('details','draft-earlier');det.id='draftOld-'+n;
   const talk=(l.dialogue||[]).filter(m=>m?.role==='learner'&&m.ref?.kind==='feedback'&&m.ref.draftAt===dr.at),waiting=talk.some(m=>['pending','failed'].includes(m.status));
   det.open=tutorOpen.has(k)||waiting||!!(hs?.open&&hs.anchor==='draft:'+n);
   det.addEventListener('toggle',()=>{det.open?tutorOpen.add(k):tutorOpen.delete(k)});
   const s=E('summary','');s.append(E('span','earlier-n',`설명 ${n}`),document.createTextNode(` · ${FB_STATE[draftFeedback(dr,ids).state]}${talk.length?` · 대화 ${talk.length}개`:''}`),E('span','earlier-peek',dr.text.length>60?dr.text.slice(0,60)+'…':dr.text));det.append(s);
   draftVersion(det,l,dr,n,ids,d,{current:false,reviewing});ew.append(det)}
  h.append(ew)}
 const lost=T.unlinked(l);if(lost.length){const u=E('details','fb-unplaced');u.id='fbUnlinked';u.append(E('summary','',`어느 설명의 피드백에 대한 대화인지 확인할 수 없어요 (${lost.filter(m=>m.role==='learner').length}개)`));
  for(const m of lost)u.append(E('p','hint '+(m.role==='learner'?'fb-unplaced-mine':'fb-unplaced-ai'),(m.role==='learner'?'나: ':'AI 튜터 (AI): ')+m.text));h.append(u)}
 c.append(h);syncEdit(l,t)}
function draftVersion(box,l,draft,n,ids,d,{current,reviewing}){
 box.append(E('div','old',draft.text));if(canWrite())draftAsk(box,l,draft,n);
 const {state,f}=draftFeedback(draft,ids);
 if(f){renderFeedback(box,f,d.concepts,{l,draft});
  // A clear way back to the learner's own words; nothing is rewritten for them.
  if(current&&canWrite()){const rv=button('내 말로 고쳐 쓰기',()=>{const t=document.getElementById('draft');if(!t)return;t.focus({preventScroll:true});t.scrollIntoView({block:'center',behavior:reduceMotion()?'auto':'smooth'});t.setSelectionRange(t.value.length,t.value.length)},'small-action revise-link');rv.id='reviseDraft';rv.setAttribute('aria-controls','draft');box.append(rv)}
  return}
 if(current&&reviewing){const p=E('p','msg feedback-pending','AI가 이 설명을 읽고 있어요…');p.id='feedbackPending';p.setAttribute('role','status');box.append(p);return}
 box.append(E('p','hint feedback-missing',state==='invalid'?'저장된 AI 피드백의 형식이 올바르지 않아 표시하지 않았어요. 내 설명은 그대로 남아 있어요.':state==='error'?'AI 피드백을 받지 못했어요: '+draft.feedbackError+' (내 설명은 저장됐어요)':current?`설명 ${n}에는 아직 AI 피드백이 없어요.${provider.online?'':' AI를 연결하면 받을 수 있어요.'}`:'AI 피드백 없음'));
 if(current&&provider.online&&!reviewing&&canWrite()){const retry=button(state==='none'?'AI 피드백 받기':'AI 검토 다시 요청',()=>requestFeedback(l,draft),'small-action');retry.id='retryFeedback';box.append(retry)}}
/** Names an unsaved edit as unsaved, so the feedback below is never read as being about it. */
function syncEdit(l,t){const el=document.getElementById('editState'),last=l.drafts.at(-1);if(!el||!last)return;
 const edited=t.value.trim()!==last.text.trim(),msg=edited?`고쳐 쓴 내용은 아직 저장 전이에요. 지금 보이는 피드백은 저장된 설명 ${l.drafts.length}에 대한 거예요.`:'';
 el.hidden=!edited;if(el.textContent!==msg)el.textContent=msg} // changes only when the state flips, so it is not re-announced per keystroke
/** One polite announcement outside the re-rendered page (a status line rebuilt with the page is often not read). */
function announce(msg){let r=document.getElementById('liveNote');if(!r){r=E('p','visually-hidden');r.id='liveNote';r.setAttribute('role','status');document.body.append(r)}r.textContent='';setTimeout(()=>{r.textContent=msg},60)}
/* Optional structure for the self-explanation, shown only on request: sentence starters (inserted at the end of what the
   learner wrote, never replacing it) and, for older lessons, the original fill-in-the-blanks prompt as a guide. */
function explainScaffold(c,l,inv,t){const k=l.id+'|scaffold',d=E('details','explain-scaffold');d.id='explainScaffold';d.open=tutorOpen.has(k);d.addEventListener('toggle',()=>{d.open?tutorOpen.add(k):tutorOpen.delete(k)});
 d.append(E('summary','','어떻게 시작할지 막막하다면'));const row=E('div','scaffold-starters');
 for(const st of inv.starters){const b=button(st,()=>{const v=t.value,add=st.replace(/…$/,' ');t.value=v+(v&&!v.endsWith('\n')?'\n':'')+add;t.dispatchEvent(new Event('input',{bubbles:true}));t.focus();t.setSelectionRange(t.value.length,t.value.length)},'pill scaffold-starter');b.setAttribute('aria-label',`‘${st}’로 문장 시작하기`);row.append(b)}
 d.append(row);if(inv.template){d.append(E('p','hint','자료의 정리 틀이에요. 따라 써도 되고, 무시해도 괜찮아요.'),E('p','explain-template',inv.template))}c.append(d)}
/* Three kinds of comment, kept apart: what is right, what is right but needs precision, and what is wrong.
   Criticisms show the learner's own words they refer to; nothing here is a mastery verdict. */
function renderFeedback(h,f,concepts,ctx,text=ctx?.draft.text){const box=E('div','feedback');box.dataset.schema=String(f.schema);h.append(E('div','new',f.summary));
 const q=s=>{const v=L.verbatimQuote(s,text);return v?`“${v}” — `:''};
 // One focused follow-up question by default: every point stays visible, but only the most important one carries its
 // question and reply box (a misconception first, then precision, then a missing condition). The rest wait behind an
 // explicit "다른 질문도 보기"; an item the learner already answered always keeps its question and thread. Nothing stored changes.
 const items=[...f.misconceptions.map((x,i)=>['misconceptions',i]),...f.precision.map((x,i)=>['precision',i]),...f.missing.map((x,i)=>['missing',i])];
 const answered=(type,i)=>!!ctx&&T.stream(ctx.l,T.itemRef(ctx.l,ctx.draft,type,i)).length>0;
 const moreKey=ctx?`${ctx.l.id}|fbmore|${ctx.draft.at}`:null;let moreLocal=false;
 const fill=()=>{box.replaceChildren();const more=moreKey?tutorOpen.has(moreKey):moreLocal,primary=items[0]?.join(':');
  const asks=(type,i)=>more||`${type}:${i}`===primary||answered(type,i);
  // With a lesson context, a shown question gets a real reply box (an AI conversation scoped to that item).
  const reply=(type,i)=>{if(ctx)feedbackReplies(box,ctx.l,ctx.draft,type,i,'이 질문에 답하기')};
  for(const x of f.correct)box.append(E('p','hint fb-correct','✓ '+q(x.quote)+x.point));
  // A question or guess the coach had called a misconception is listed as a point to refine (x.reclassified stays in the record).
  const point=(type,i,cls,text,question)=>{const on=asks(type,i),el=E('p','hint '+cls,text+(on?' — '+question:''));el.dataset.fb=`${type}:${i}`;box.append(el);if(on)reply(type,i)};
  // A question or guess the validator moved out of misconceptions is labelled as a premise check, as in the journey archive.
  f.precision.forEach((x,i)=>point('precision',i,'fb-precision',(x.reclassified?'질문·가설의 전제 확인: ':'더 정확하게: ')+q(x.quote)+x.issue+' 왜: '+x.why,x.question));
  f.misconceptions.forEach((x,i)=>point('misconceptions',i,'fb-misconception','다시 생각하기: '+q(x.quote)+x.issue+(x.why?' 왜: '+x.why:''),x.question));
  f.missing.forEach((x,i)=>point('missing',i,'fb-missing','빠진 조건: '+x.issue,x.question));
  const hidden=items.filter(([t,i])=>!asks(t,i)).length;
  // Keyboard focus moves to the first newly shown question's reply button, so the learner is not dropped to the page top.
  if(hidden){const first=items.find(([t,i])=>!asks(t,i)).join(':');const b=button(`다른 질문도 보기 (${hidden})`,()=>{if(moreKey)tutorOpen.add(moreKey);else moreLocal=true;fill();
   const el=box.querySelector(`[data-fb="${first}"]`);const to=el?.nextElementSibling?.querySelector('button')||el;if(to){if(to===el)el.tabIndex=-1;to.focus()}},'small-action fb-more');box.append(b)}
  if(f.schema===2&&f.explained.length){const names=new Map(concepts.map(c=>[c.id,c.name]));const evidence=E('div','hint fb-explained');
   evidence.append(E('strong','','AI가 내 설명과 연결한 개념'),E('p','','AI의 연결 의견이에요. 이해를 확인한 시험 결과는 아니에요.'));
   const quotes=E('ul','');for(const e of f.explained)quotes.append(E('li','',`${names.get(e.id)||e.id} — “${L.verbatimQuote(e.quote,text)}”`));
   evidence.append(quotes);box.append(evidence)}
  if(f.uncertainty)box.append(E('p','hint fb-uncertainty','AI가 판단하지 못한 점: '+f.uncertainty));
  box.append(E('p','tiny fb-provenance',(f.schema===2?'AI 피드백':'이전 버전 AI 피드백')+(f.reviewer?.model?' · '+f.reviewer.model:'')+' · 참고 의견이에요'));
  if(ctx)feedbackReplies(box,ctx.l,ctx.draft,'summary',0,'피드백에 대해 말하기');
  if(ctx)unplacedReplies(box,ctx.l,ctx.draft)};
 fill();h.append(box)}
/* Follow-ups on this feedback whose item can no longer be identified (an older record read with newer rules, a
   replaced feedback, two explanations with one timestamp): shown apart, read-only, never under some other item. */
function unplacedReplies(box,l,draft){const msgs=T.unplaced(l,draft);if(!msgs.length)return;
 const d=E('details','fb-unplaced');d.id='fbUnplaced-'+draft.at;d.append(E('summary','',`어느 피드백 항목에 대한 대화인지 확인할 수 없어요 (${msgs.filter(m=>m.role==='learner').length}개)`));
 d.append(E('p','hint','기록은 그대로 있어요. 피드백을 읽는 규칙이 바뀌었거나 피드백이 다시 만들어져서, 어느 항목에 답한 것인지 확실하지 않아요.'));
 for(const m of msgs)d.append(E('p','hint '+(m.role==='learner'?'fb-unplaced-mine':'fb-unplaced-ai'),(m.role==='learner'?'나: ':'AI 튜터 (AI): ')+m.text));box.append(d)}
/* Feedback (D2/D5): only the fields the coach needs are sent; the response is schema-checked before it is
   stored. Failures keep the learner's explanation and record a retryable error. */
async function requestFeedback(l,draft){if(busy||!canWrite())return;busy=true;const id=l.id,key='fb:'+id,ctl=new AbortController();inflight.set(key,ctl);render();
 const find=()=>{const cur=data.lessons.find(x=>x.id===id);return cur?[cur,cur.drafts.find(x=>x.at===draft.at&&x.text===draft.text)]:[]};
 try{const r=await api('feedback',{lesson:L.feedbackPayload(l.lesson),context:L.learningContext(l),text:draft.text,profile:P.aiPayload(latestProfile())},ctl.signal);
  const f=L.validateFeedback({...r.data,reviewer:{provider:r.provider,model:r.model,at:Date.now()}},l.lesson.concepts.map(c=>c.id),draft.text);if(inflight.get(key)!==ctl)return;const [cur,dr]=find();if(!dr||!canWrite())return;
  // First-copy slot only: an unreadable ('invalid') stored feedback is moved to feedbackUnreadable before a new review replaces it,
  // if that field is absent. Not kept: falsy values (false/0/"", classed 'none'), a later value once the slot exists, the lesson copy (cur.feedback).
  if(dr.feedback!=null&&draftFeedback(dr,l.lesson.concepts.map(c=>c.id)).state==='invalid'&&!('feedbackUnreadable' in dr))dr.feedbackUnreadable=dr.feedback;
  const stamped=L.stampFeedback(f);dr.feedback=stamped;delete dr.feedbackError;cur.feedback=stamped;cur.feedbackFor=dr.at;track(cur,'AI 피드백 받음');
  announce(`설명 ${cur.drafts.indexOf(dr)+1}의 AI 피드백이 도착했어요. ‘내 최신 설명’에서 볼 수 있어요.`)}
 catch(e){if(inflight.get(key)!==ctl)return;const [cur,dr]=find();if(dr&&canWrite()){dr.feedbackError=String(e.message||e).slice(0,300);persist();if(e?.name!=='AbortError')announce(`설명 ${cur.drafts.indexOf(dr)+1}의 AI 피드백을 받지 못했어요. 설명은 저장됐어요.`)}afterAiError(e)}
 finally{if(inflight.get(key)===ctl){inflight.delete(key);busy=false}const cur=current();if(cur?.id===id&&cur.stage===4&&!view)render()}}
function done(m,l){const d=l.lesson,c=stagePanel(m,l,5,{sub:l.drafts.length?'이해를 다 끝냈다는 판정은 아니에요. 오늘 질문하고, 예상하고, 설명한 기록이 남았어요.':'이해를 다 끝냈다는 판정은 아니에요. 이번 탐험에서는 내 설명을 남기지 않았어요.'});const stats=E('div');[[String(l.scenarios.length),'생각 실험'],[String(l.drafts.length),'나의 설명'],[String(d.concepts.length),'만난 개념']].forEach(([n,t])=>{const b=E('div','stat');b.append(E('strong','',n),E('span','',t));stats.append(b)});c.append(stats);if(l.draftInProgress?.text){const u=E('p','hint','저장하지 않은 설명 초안이 있어요. 설명 단계로 돌아가면 이어 쓸 수 있어요.');u.id='unsentDraftNote';c.append(u)}const idn=C.identity(l),teaser=E('div','constellation-teaser');teaser.append(E('h3','',idn.short));const go=button('별자리 보기',()=>openAtlas(l),'atlas-launch');go.setAttribute('aria-label',`${idn.short} 별자리 보기`);teaser.append(go);c.append(teaser);c.append(E('hr','divider'),E('h3','','나의 배움 경로'),E('p','sub',idn.question?'처음 궁금했던 것: '+idn.question:'수업 자료에서 시작: '+(idn.file?.name||idn.title)));if(l.prediction)c.append(E('div','old','처음의 내 예상: '+l.prediction));if(l.reflection)c.append(E('div','old','예상과 비교한 내 생각: '+l.reflection));explanationRounds(c,l);boundarySummary(c,l);notionBlock(c,l);const row=E('div','actions');row.append(button('다음 탐험 시작하기 →',()=>{data.active=null;persist();render()}),button('내 설명 다시 보기',()=>setStage(l,4),'btn secondary'));c.append(row)}
/* Growth stage: each explanation together with what the record links to it — its AI feedback, the AI's own rewrite (a
   step shown only when the AI actually wrote one; never made from the feedback, tutor replies or the learner's text),
   the conversation that followed, and the learner's next explanation. The same links as the archive (journey.js chain()). The learner's text is shown exactly, a long text as a
   preview with the full text one click away; AI parts are labelled; nothing here is a verdict. */
function explanationRounds(c,l){const rounds=CuriJourney.chain(l);if(!rounds.length)return;
 const sec=E('section','xr');sec.id='explanationRounds';const h=E('h3','','내 설명과 AI 피드백');h.id='xrTitle';sec.setAttribute('aria-labelledby','xrTitle');
 sec.append(h,E('p','hint','설명마다 AI 피드백과 이어진 대화를 함께 모았어요. AI가 쓴 부분은 참고 의견이고, 맞는지 확인된 판단이 아니에요.'));
 const at=t=>t===null?'':new Date(t).toLocaleString('ko-KR',{dateStyle:'medium',timeStyle:'short'});
 const LIM=220,body=(t,id)=>{const box=E('div','xr-text');if(t.length>LIM){box.append(E('p','xr-preview',t.slice(0,LIM)+'…'));const d=E('details','xr-full');d.append(E('summary','','전체 보기'));const w=E('p','xr-whole',t);if(id)w.id=id;d.append(w);box.append(d)}else{const w=E('p','xr-whole',t);if(id)w.id=id;box.append(w)}return box};
 const step=(cls,label,tag)=>{const li=E('li','xr-step '+cls),p=E('p','xr-label');p.append(E('span','',label));if(tag)p.append(E('span','xr-tag',tag));li.append(p);return li};
 const STATE={ok:'AI 피드백 있음',error:'AI 피드백을 받지 못함',invalid:'AI 피드백 형식 오류',none:'AI 피드백 없음'};
 rounds.forEach((r,i)=>{const d=E('details','xr-round');d.id='xr-'+r.n;
  // Stays as the learner left it across re-renders (and open while the help region sits under this explanation).
  const xk=`${l.id}|xr|${r.at}`,hs=typeof helpState!=='undefined'?helpState.get(l.id):null;
  d.open=tutorOpen.has(xk)?true:tutorOpen.has(xk+'|closed')?false:(i===rounds.length-1||!!(hs?.open&&hs.anchor==='draft:'+r.n));
  d.addEventListener('toggle',()=>{tutorOpen.delete(xk);tutorOpen.delete(xk+'|closed');tutorOpen.add(d.open?xk:xk+'|closed')});
  d.append(E('summary','',[`설명 ${r.n}`,at(r.at),STATE[r.feedback],r.next?'다음 설명 있음':''].filter(Boolean).join(' · ')));const ol=E('ol','xr-steps');
  const mine=step('xr-mine','내가 작성한 설명','내 글');mine.append(body(r.text,`xr-${r.n}-text`));
  // The same contextual question as on the explanation stage (one help region, opened below this explanation), so the
  // learner does not have to go back a stage to ask about it. Only for a record that names exactly one explanation.
  const own=l.drafts.filter(x=>x.at===r.at&&x.text===r.text);if(own.length===1&&canWrite()&&!view)draftAsk(mine,l,own[0],l.drafts.indexOf(own[0])+1);ol.append(mine);
  const fb=step('xr-feedback','AI 피드백',r.feedback==='ok'?['AI',r.model,r.schema===1?'이전 형식':''].filter(Boolean).join(' · '):'');
  if(r.feedback==='ok'){fb.append(E('p','xr-summary',r.summary));
   if(r.items.length){const ul=E('ul','xr-items');for(const y of r.items){const li=E('li','xr-item');li.dataset.kind=y.kind;li.append(E('span','xr-kind',J_KIND[y.kind]+' (AI 분류) '),document.createTextNode((y.quote?`“${y.quote}” — `:'')+y.text+(y.why?' · 왜: '+y.why:'')));ul.append(li)}fb.append(ul)}
   else fb.append(E('p','xr-none','세부 항목 없이 요약만 있어요 (분류 없음).'));
   if(r.uncertainty)fb.append(E('p','xr-none','AI가 판단하지 못한 점: '+r.uncertainty))}
  else fb.append(E('p','xr-none',r.feedback==='error'?'AI 피드백을 받지 못했어요: '+r.error:r.feedback==='invalid'?'저장된 AI 피드백의 형식이 올바르지 않아 표시하지 않았어요. 기록에는 그대로 있어요.':'AI 피드백 없음'));
  ol.append(fb);
  if(r.revision){const rv=step('xr-revision','AI가 제안한 수정 설명','AI가 쓴 글');rv.append(body(r.revision));ol.append(rv)}
  if(r.thread.length){const th=step('xr-thread','피드백에 이어진 대화','');const det=E('details','xr-thread-all');det.append(E('summary','',`대화 ${r.thread.length}개 보기`));
   for(const t of r.thread){det.append(E('p','xr-msg xr-msg-mine',`${t.quick?'버튼: '+t.intent:'내 메시지'+(t.n?' #'+t.n:'')} · ${t.about}에 대해 — ${t.text}`));
    det.append(E('p','xr-msg xr-msg-ai',t.reply?'AI 튜터의 답 (AI): '+t.reply.text:'AI 튜터의 답이 기록되지 않았어요.'))}
   th.append(det);ol.append(th)}
  if(r.next){const nx=step('xr-next','다음에 쓴 설명','내 글');
   // order only: whether the feedback was used is not in the record, so it is not claimed
   if(r.feedback==='ok')nx.append(E('p','xr-none',r.afterFeedback===true?'이 피드백을 받은 뒤에 썼어요. 피드백을 반영했는지는 기록으로 알 수 없어요.':r.afterFeedback===false?'이 피드백이 오기 전에 썼어요.':'이 피드백과의 순서는 기록으로 알 수 없어요.'));
   const go=button(`설명 ${r.next} 보기`,()=>{const t=document.getElementById('xr-'+r.next);if(t){t.open=true;const s=t.querySelector('summary');s.focus();s.scrollIntoView({block:'nearest'})}},'small-action xr-go');nx.append(go);ol.append(nx)}
  d.append(ol);sec.append(d)});
 const lost=CuriJourney.unlinked(l);if(lost.length){const d=E('details','xr-round xr-unlinked');d.id='xrUnlinked';d.append(E('summary','',`어느 설명의 피드백에 대한 대화인지 확인할 수 없어요 (${lost.length}개)`));
  for(const t of lost){d.append(E('p','xr-msg xr-msg-mine',`${t.quick?'버튼: '+t.intent:'내 메시지'+(t.n?' #'+t.n:'')} · ${t.about} — ${t.text}`));d.append(E('p','xr-msg xr-msg-ai',t.reply?'AI 튜터의 답 (AI): '+t.reply.text:'AI 튜터의 답이 기록되지 않았어요.'))}sec.append(d)}
 c.append(sec)}
const J_KIND=CuriJourney.KIND;
function graph(l){paintMiniConstellation(l)}
function journal(l){const jb=$('#exportJourney');if(jb)jb.hidden=!l||l.stage===5; // the completion screen has its own (notion-ui.js)
 const root=$('#journal');root.replaceChildren();$('#journalAll')?.remove();if(!l){root.append(E('li','','첫 질문을 남기면 시작돼요.'));return}
 // Condensed view: repeated activity in a row becomes one line ("AI 튜터에게 물어봄 ×4"); the five most recent lines show,
 // and the full, unmodified history stays one click away. The record itself is never changed.
 const ev=eventsOf(l),runs=[];for(const x of ev){const last=runs.at(-1);if(last&&last.what===x.what){last.n++;last.at=x.at}else runs.push({what:x.what,at:x.at,n:1})}
 const line=r=>E('li','',`${new Date(r.at).toLocaleDateString('ko-KR')} · ${r.what}${r.n>1?` ×${r.n}`:''}`);
 runs.slice().reverse().slice(0,5).forEach(r=>root.append(line(r)));
 if(ev.length>5){const d=E('details','journal-all');d.id='journalAll';d.append(E('summary','',`전체 기록 ${ev.length}개`));const ol=E('ol','journal journal-full');
  d.addEventListener('toggle',()=>{if(d.open&&!ol.childElementCount)ev.slice().reverse().forEach(x=>ol.append(E('li','',`${new Date(x.at).toLocaleString('ko-KR')} · ${x.what}`)))},{});d.append(ol);root.after(d)}}
function setStatus(text,online){const b=$('#status'),dot=E('span','status-dot',text.slice(0,1)),t=E('span','status-text',text.slice(2));dot.setAttribute('aria-hidden','true');b.replaceChildren(dot,document.createTextNode(' '),t);b.classList.toggle('online',!!online);b.setAttribute('aria-label',text.slice(2)+' — AI 연결 설정 열기')}
function statusText(j){if(j.provider==='chatgpt')return j.online?'● ChatGPT 연결 · '+j.model:j.needsModel?'◐ ChatGPT 연결됨 · 모델 선택 필요':j.status==='connecting'?'◌ ChatGPT 로그인 진행 중':'○ AI 연결 안 됨';return j.online?'● 로컬 AI(실험) · '+j.model:'○ AI 연결 안 됨'}
/* Re-render only when asked or when the AI panel is open, so polling never rebuilds a form the learner is typing in. */
let pollTimer=null;
async function status(rerender=true){try{const r=await fetch('/api/status');const j=await r.json();const was=provider.online;provider=j;setStatus(statusText(j),j.online);if(!rerender&&was!==j.online)rerender=true}catch{setStatus('○ AI 연결 안 됨',false)}
 clearTimeout(pollTimer);if(provider.status==='connecting')pollTimer=setTimeout(()=>status(false),2000);
 if(settingsIsOpen()&&settingsTab==='ai')renderSettings();if(rerender)render()}
async function aiAction(path,body,done){try{const j=await post('/api/chatgpt/'+path,body);if(j.warning)toast(j.warning);if(done)done(j)}catch(e){toast(e.message)}await status(true)}
// Same 'curiven-v01' format older versions accept; the extra `profile` field is ignored by them.
/* M2 backup, restore and recovery (backup.js). A backup file is checked again (checksum and content) before it is offered
   for download. A restore only merges: it never removes a record, keeps this browser's version of a conflicting record
   unless the learner picks the file's, and never runs without a recovery point. Nothing here sends data anywhere. */
const BK=window.CuriBackup;let restoreSession=null;
function downloadText(text,name){const b=new Blob([text],{type:'application/json'}),a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),800)}
async function exportData(){flushDraft();let b;
 try{b=await BK.buildBackup({data,profile,profileVersion:P.VERSION});const c=await BK.inspect(b.text);
  if(c.status!=='ok'||BK.canonical(c.incoming.lessons)!==BK.canonical(data.lessons))throw Error('만든 백업 파일을 다시 확인하지 못했어요.')}
 catch(e){return {ok:false,error:(e&&e.message)||'백업 파일을 만들지 못했어요.'}}
 downloadText(b.text,'curiven-learning-backup.json');if(canWrite())BK.noteBackup(store(),b.meta,b.bytes);return {ok:true,meta:b.meta,bytes:b.bytes}}
$('#exportJourney').onclick=()=>{const l=current();if(l)openJourney(l)}; // read-only: no draft flush, nothing saved
$('#atlasMiniBtn').onclick=()=>{const l=current()?.lesson?current():data.lessons.filter(x=>x.complete&&x.lesson).at(-1);if(l)openAtlas(l)};$('#homeLogo').onclick=()=>{data.active=null;persist();render()};$('#newLesson').onclick=()=>{data.active=null;persist();render()};$('#status').onclick=()=>openSettings('ai');$('#universeBtn').onclick=()=>{const l=data.lessons.filter(x=>x.complete&&x.lesson).at(-1);if(l)openAtlas(l)};
/** Step 1 of a restore: read and check the file, compare it with the stored records. Changes nothing. */
async function previewRestore(file){restoreSession=null;
 if(!canWrite())throw Error('이 탭은 읽기 전용이에요. 학습 중인 탭에서 가져오거나 ‘이 탭에서 계속하기’를 눌러 주세요.');
 if(access!=='writer')throw Error('이 브라우저는 탭 사이 잠금(Web Locks)을 지원하지 않아 복원할 수 없어요. 백업 저장은 할 수 있어요. 지금 기록은 바뀌지 않았어요.');
 if(!storageOk||!store())throw Error('브라우저 저장소를 쓸 수 없어 복원 지점을 만들 수 없어요. 지금 기록은 바뀌지 않았어요.');
 // A new restore replaces the recovery point: never while anything in it may still be needed (checked again at commit).
 const prior=await BK.pointReplaceable(store(),P.PROFILE_KEY);if(!prior.ok)throw Error(pointPendingMsg(prior.state));
 const name=String(file?.name||'').slice(0,120);
 if(!(file?.size>=0)||file.size>BK.LIMITS.fileBytes)return restoreSession={name,check:{status:'blocked',problems:[{message:'파일이 너무 커요. CURIVEN 백업은 25MB 이하예요.'}],warnings:[]}};
 flushDraft();const check=await BK.inspect(await file.text());
 const rec=R.readRecords(store());
 if(rec.status==='unavailable'||rec.status==='corrupt')throw Error('지금 저장된 기록을 읽을 수 없어 비교할 수 없어요. 지금 기록은 바뀌지 않았어요.');
 if((rec.raw??null)!==baseRaw){enterConflict();throw Error('다른 탭이나 창에서 기록이 바뀌었어요. 지금 기록은 바뀌지 않았어요.')}
 if(check.status==='blocked')return restoreSession={name,check};
 const d=BK.diff(rec.data.lessons,check.incoming.lessons);
 return restoreSession={name,check,diff:d,baseRaw:rec.raw??null,base:rec.data,profilePlan:P.planImport(profile,check.incoming.profile)}}
const writeGuard=()=>access==='writer'&&hasLock&&!!releaseGate;
function pointPendingMsg(state){return '새 복원을 시작하지 않았어요. '+({
 applied:'마지막 복원 전의 기록이나 프로필 일부가 복구 지점에만 남아 있어요. 새로 복원하면 그 복구 지점이 바뀌어요. 먼저 ‘복원 전으로 되돌리기’를 하거나, 복구 지점을 파일로 받은 뒤 지워 주세요.',
 retry_required:'이전 되돌리기가 끝나지 않았어요. ‘복구 지점’의 ‘되돌리기 다시 시도’로 자동으로 마무리할 수 있어요.',
 partial_conflict:'이전 되돌리기가 다른 곳의 변경 때문에 멈춘 상태라 직접 판단이 필요해요. 복구 지점을 파일로 받아 두고, 필요 없으면 지운 뒤 새로 복원하세요.',
 conflict:'이전 되돌리기가 다른 곳의 변경 때문에 멈춘 상태라 직접 판단이 필요해요. 복구 지점을 파일로 받아 두고, 필요 없으면 지운 뒤 새로 복원하세요.',
 changed:'마지막 복원 뒤 기록이 바뀌어 자동으로 되돌릴 수는 없지만, 복구 지점에 복원 전 기록이 남아 있어요. 복구 지점을 파일로 받아 두고 지운 뒤 새로 복원하세요.',
 corrupt:'복구 지점이 손상됐거나 확인할 수 없어 자동으로는 쓰지 않아요. 원본을 파일로 받아 두고 지운 뒤 새로 복원하세요.'}[state]||'복구 지점을 확인할 수 없어요.')+' 지금 기록은 바뀌지 않았어요.'}
/** Step 2: after the learner's confirmation. choices: {id:'backup'} per conflict; takeProfile for a differing profile. */
async function commitRestore(choices={},{takeProfile=false}={}){const s=restoreSession;restoreSession=null;
 if(!s||!s.diff||s.diff.blocked)return {ok:false,error:'복원할 내용이 없어요. 파일을 다시 선택해 주세요.'};
 if(!writeGuard())return {ok:false,error:'이 탭은 지금 기록을 쓸 수 없어 복원하지 않았어요. 지금 기록은 바뀌지 않았어요.'};
 abortAll();flushDraft();
 const m=BK.merge(s.base,s.diff,choices,s.check.incoming.active),plan=s.profilePlan;
 const nextProfile=plan.action==='restore'||(plan.action==='overwrite'&&takeProfile)?plan.incoming:null;
 let profileRaw=null;try{profileRaw=store().getItem(P.PROFILE_KEY)}catch{}
 const r=await BK.commit(store(),{baseRaw:s.baseRaw,next:m.next,profileRaw,profileChanges:!!nextProfile,profileKey:P.PROFILE_KEY,guard:writeGuard});
 if(!r.ok&&r.reason==='point_pending')return {ok:false,error:pointPendingMsg(r.state),reason:r.reason};
 if(!r.ok){const why={lock_lost:'다른 탭이 이어받아 복원을 멈췄어요.',changed:'준비하는 동안 기록이 바뀌었어요.',no_space:'브라우저 저장 공간이 부족해 복구 지점을 만들 수 없었어요. ‘백업 저장’으로 지금 기록을 파일로 받아 두세요.',
   write_failed:'브라우저가 저장을 거부했어요(저장 공간 부족일 수 있어요).',unavailable:'브라우저 저장소를 쓸 수 없어요.',
   verify_failed:r.rolledBack?'저장한 내용을 확인하지 못해 원래 기록으로 되돌렸어요.':'저장한 내용을 확인하지 못했어요. 아래 복구 지점에서 이전 기록을 받을 수 있어요.'}[r.reason]||'복원하지 못했어요.';
  if(r.reason==='changed')reloadFromStorage();
  return {ok:false,error:why+(r.reason==='verify_failed'&&!r.rolledBack?'':' 지금 기록은 바뀌지 않았어요.'),reason:r.reason}}
 data=r.data;baseRaw=r.raw;storageOk=true;
 const profileResult=nextProfile?saveProfile(nextProfile,{keepTime:true}):null;
 if(nextProfile){let after=null;if(profileResult==='ok')try{after=store().getItem(P.PROFILE_KEY)}catch{}await BK.notePointProfile(store(),after,writeGuard)}
 render();return {ok:true,added:m.added,replaced:m.replaced.length,total:m.next.lessons.length,profileResult}}
/** Undoes the last restore key by key (records, then profile); repeatable. Returns BK.undo's outcome plus a message. */
const UNDO_MSG={completed:'복원 전 상태로 되돌렸어요.',
 partial:'학습 기록은 복원 전으로 되돌렸지만 프로필은 아직 되돌리지 못했어요. 복구 지점은 그대로 있으니 ‘되돌리기 다시 시도’를 눌러 주세요.',
 partial_conflict:'학습 기록은 복원 전으로 되돌렸어요. 프로필은 그 사이 다른 곳에서 바뀌어 덮어쓰지 않고 그대로 두었어요.',
 retry:'되돌리지 못했어요(저장 공간 부족일 수 있어요). 아무것도 바뀌지 않았고 다시 시도할 수 있어요.',
 conflict:'다른 탭이나 창에서 기록이 바뀌어 되돌리기를 멈췄어요. 그 변경은 그대로 두었어요.',
 unavailable:'지금은 되돌릴 수 있는 상태가 아니에요. 지금 기록은 바뀌지 않았어요.',
 lock_lost:'다른 탭이 이어받아 되돌리기를 멈췄어요. 이어서 하려면 그 탭의 설정 → 데이터 → 복구 지점을 확인해 주세요. 복구 지점은 그대로 있어요.'};
async function undoRestore(){if(!writeGuard())return {ok:false,outcome:'unavailable',error:'이 탭은 지금 기록을 쓸 수 없어요(읽기 전용이거나 탭 사이 잠금을 쓸 수 없음). 지금 기록은 바뀌지 않았어요.'};abortAll();flushDraft();
 if((()=>{try{return store().getItem(KEY)}catch{return undefined}})()!==baseRaw){enterConflict();return {ok:false,outcome:'conflict',error:UNDO_MSG.conflict}}
 const r=await BK.undo(store(),P.PROFILE_KEY,{guard:writeGuard});
 if(r.reason==='lock_lost'){if(r.wrote?.records||r.wrote?.profile)reloadFromStorage();render();return {...r,error:UNDO_MSG.lock_lost,message:UNDO_MSG.lock_lost}}
 if(r.wrote?.records||r.wrote?.profile){reloadFromStorage();if(P.readProfile(store()).status==='empty')profile=null;render()}
 return {...r,error:r.ok?null:UNDO_MSG[r.outcome],message:UNDO_MSG[r.outcome]}}
/** A verified point downloads as a backup file; an unverifiable one only as its stored text, unchanged and unchecked. */
async function downloadRecoveryPoint(){const p=await BK.loadPoint(store());
 if(p.status==='ok'){const b=await BK.pointBackup(p.point,P.VERSION);downloadText(b.text,'curiven-recovery-point.json');return 'backup'}
 if(p.status==='corrupt'){downloadText(p.raw,'curiven-recovery-point-unverified.json');return 'raw'}
 return false}
/* Changes made by other tabs (D1/D8). Read-only tabs mirror them. A writing tab should never see its
   records change underneath it; if it does, it stops writing (conflict) instead of overwriting.
   Profile changes are applied without re-rendering an open form, so unsaved input is never replaced. */
addEventListener('storage',e=>{if(e.storageArea!==store())return;
 if(e.key===KEY||e.key===null){if(!canWrite()&&access!=='conflict'){reloadFromStorage();render()}else if(canWrite()){const r=R.readRecords(store());if((r.raw??null)!==baseRaw)enterConflict()}}
 if(e.key===P.PROFILE_KEY||e.key===null){const r=P.readProfile(store());if(r.status!=='ok')return;const changed=!profile||!P.sameProfile(profile,r.profile)||profile.updatedAt!==r.profile.updatedAt;profile=r.profile;if(!changed)return;
  if(!canWrite()){if(access!=='conflict')render()}else if(settingsIsOpen()&&settingsTab==='profile'){const s=$('#profileStatus');if(s){s.className='msg';s.textContent='다른 탭에서 프로필이 바뀌었어요. 지금 입력한 내용은 그대로 두었어요. 저장하면 이 내용으로 바뀌어요.'}}
  else{const pl=$('#profileLine span');if(pl)pl.textContent='내 프로필: '+P.summary(profile);settingsEntry()}}});
load();claim().then(()=>{render();status();notionRefresh()});
