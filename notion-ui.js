/* CURIVEN → personal Notion (settings tab + save on the completion screen). Server side: notion_link.py.
   The browser never sees or stores the Notion token after the one connect request; saving never changes the
   learning record, and "saved" is shown only after the server reports Notion's confirmation. */
'use strict';
let notionState={loaded:false,available:false,connected:false,page:null,autoSave:false};
const notionSaves=new Map(); // explorationId -> {state:'saving'|'saved'|'error', url, savedAt, error}
async function notionRefresh(){try{const r=await fetch('/api/notion/status');const j=await r.json();if(j.ok)notionState={loaded:true,...j}}catch{notionState={...notionState,loaded:false}}
 if(settingsIsOpen()&&settingsTab==='notion')renderSettings();refreshNotionBlock()}
/** The page: the concept note first (the learner's AI note, or the basic note), the learning history in a toggle. */
function noteTitle(l){return window.CuriConcept.noteFor(l).title||l.lesson?.title||l.topic}
function notionMarkdown(l){return {explorationId:l.id,title:noteTitle(l),markdown:window.CuriConcept.exportNotion(l)}}
/** N1: the page title the server would store for this note now – its rule (notion_link.py save(): Python's \s runs → one
    space, trimmed, the first 200 code points, or the default title). The content key does not cover the title. */
const PY_SPACE=/[\t-\r\x1c-\x20\x85\xa0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]+/g;
function pageTitle(l){const t=Array.from(String(noteTitle(l)||'').replace(PY_SPACE,' ').replace(/^ | $/g,'')).slice(0,200).join('');return t||'CURIVEN 학습 노트'}
function notionTime(iso){const d=new Date(iso);return Number.isFinite(d.getTime())?`${d.toLocaleDateString('ko-KR')} ${String(d.getHours()).padStart(2,'0')}:${String(d.getMinutes()).padStart(2,'0')}`:''}

/* ---------- settings tab ---------- */
function notionTab(c){c.id='notionSettings';const s=notionState;
 c.append(E('h3','','Notion'));if(!s.connected)c.append(E('p','hint','탐험을 마치면 학습 노트를 내 Notion 페이지 아래에 저장할 수 있어요. 연결하고 저장하기 전에는 아무것도 보내지 않아요.'));
 const st=E('div','');st.id='notionStatus';st.setAttribute('aria-live','polite');
 const say=(t,ok)=>{st.className=ok?'saved':'msg';st.textContent=t};
 const call=async(path,body,okText)=>{try{const j=await post('/api/notion/'+path,body||{});notionState={loaded:true,...notionState,...j};renderSettings();if(okText){const n=document.getElementById('notionStatus');if(n){n.className='saved';n.textContent=okText}}refreshNotionBlock();return j}catch(e){say(e.message,false);return null}};
 if(!s.loaded){c.append(E('p','info','Notion 연결 상태를 확인하고 있어요…'));return}
 if(!s.available){c.append(E('div','msg','이 컴퓨터에서는 키체인을 쓸 수 없어 Notion 연결 정보를 안전하게 보관할 수 없어요.'));return}
 if(s.connected){
  const info=E('div','info');info.id='notionState';info.append(E('span','','연결됨 · 저장할 페이지: '));
  if(s.page?.url){const a=E('a','',(s.page.title||'(제목 없음)')+' ↗');a.href=s.page.url;a.target='_blank';a.rel='noopener noreferrer';info.append(a)}else info.append(E('strong','',s.page?.title||''));c.append(info);
  const auto=E('label','notion-auto');const cb=E('input');cb.type='checkbox';cb.id='notionAuto';cb.checked=!!s.autoSave;auto.append(cb,E('span','',' 탐험을 마치면 자동으로 저장하기'));
  cb.onchange=()=>call('auto',{autoSave:cb.checked},cb.checked?'탐험을 마치면 자동으로 저장해요.':'자동 저장을 껐어요. 마무리 화면에서 직접 저장할 수 있어요.');c.append(auto);
  const row=E('div','actions');row.append(button('연결 확인',()=>call('test',{},'Notion 페이지에 접근할 수 있어요.'),'btn secondary'),
   button('페이지 바꾸기',()=>{if(document.getElementById('notionNewPage'))return;const f=E('div','field');const i=E('input','input');i.id='notionNewPage';i.placeholder='https://www.notion.so/...';i.autocomplete='off';
    f.append(E('label','','새로 저장할 페이지 링크'),i);const r2=E('div','actions');r2.append(button('이 페이지로 바꾸기',()=>call('page',{page:i.value},'저장할 페이지를 바꿨어요. 이미 저장한 노트는 원래 자리에 남아요.')));f.append(r2);row.after(f);i.focus()},'btn secondary'),
   button('연결 해제',()=>{if(confirm('이 컴퓨터에서 Notion 연결을 해제할까요? 키체인의 연결 정보가 지워져요. 이미 저장한 Notion 페이지는 그대로 남고, Notion의 통합 자체는 Notion에서 따로 삭제할 수 있어요.'))call('disconnect',{},'연결을 해제했어요.')},'btn secondary'));
  c.append(row,st);return}
 const how=E('details','note notion-how');how.open=true;how.append(E('summary','','연결하는 방법 (한 번만)'));const ol=E('ol','notion-steps');
 const link=E('a','','Notion 개발자 포털 ↗');link.href='https://app.notion.com/developers/connections';link.target='_blank';link.rel='noopener noreferrer';
 const li1=E('li','');li1.append(link,document.createTextNode('에서 ‘내부(Internal)’ 통합을 새로 만들어요. 작업 공간 소유자만 만들 수 있어요.'));
 ol.append(li1,E('li','','기능은 ‘콘텐츠 읽기·업데이트·삽입’만 켜요. 사용자 정보 권한은 필요 없어요.'),E('li','','‘구성(Configuration)’ 탭의 내부 통합 시크릿을 복사해요.'),
  E('li','','노트를 모을 Notion 페이지를 열고 오른쪽 위 ••• → ‘연결 추가’에서 방금 만든 통합을 추가해요. 통합은 이 페이지와 그 아래 페이지에만 접근할 수 있어요.'),E('li','','그 페이지의 링크(공유 → 링크 복사)와 시크릿을 붙여 넣어요.'));
 how.append(ol);c.append(how);
 const tok=E('input','input');tok.id='notionToken';tok.type='password';tok.autocomplete='off';tok.spellcheck=false;tok.placeholder='ntn_…';inputField(c,'내부 통합 시크릿',tok,'이 Mac의 키체인에만 저장돼요. 브라우저, 학습 기록, 백업, 학습 노트에는 들어가지 않아요.');
 const pg=E('input','input');pg.id='notionPage';pg.autocomplete='off';pg.placeholder='https://www.notion.so/...';inputField(c,'저장할 페이지 링크',pg);
 const row=E('div','actions');const go=button('연결 확인하고 저장',async()=>{go.disabled=true;say('Notion에 연결을 확인하고 있어요…',true);const j=await call('connect',{token:tok.value,page:pg.value},'연결했어요. 탐험을 마치면 이 페이지 아래에 노트를 저장할 수 있어요.');if(!j){go.disabled=false}tok.value=''});
 row.append(go);c.append(row,st)}

/* ---------- completion screen: one group of note actions (at most three) ----------
   CURIVEN publishes; it does not sync (2026-11-24 reviews). A page that exists is never written to: the server refuses an
   update before any request (Notion's API has no conditional write, so replacing a page could destroy edits made in
   Notion). A later version is a NEW page, made only after the learner confirms it.
   State model (per exploration, never stored in the learning record):
     no Notion page yet (connected or not) → "Notion에 개념 노트 저장" + "학습 과정 기록 다운로드"
     saving                                → status line + "학습 과정 기록 다운로드"
     saved                                 → "Notion에서 보기 ↗" + "새 페이지로 저장" (the dialog) + "학습 과정 기록 다운로드";
                                             the line says when CURIVEN's note is unchanged since that save (local key only)
     unconfirmed                           → a create may have happened: nothing is retried or guessed; "저장 위치 열기 ↗",
                                             "새 페이지로 저장" (confirm, warns about a possible duplicate)
     archived                              → the page is in Notion's trash: "새 페이지로 저장" (confirm), "다시 연결"
     unavailable                           → the page can't be opened (deleted or no access): "다시 연결" (reads only),
                                             "새 페이지로 저장" (confirm)
     failed                                → the reason + "다시 시도" (same kind of save; a new page asks again)
   The archive download (journey.js) is in every state. "Saved" comes only from the server's mapping or a confirmed save;
   a failure never shows a link. */
const entryAsked=new Map(); // explorationId -> the lookup in progress or answered (an answer to an older one is dropped)
/* Saved state not known, so neither "saved" nor "not saved" is shown and no save is offered (display only). Kept until a
   lookup succeeds: 'failed' – CURIVEN's ledger could not be read; 'exists' – a save was refused because a page exists. */
const entryUnknown=new Map();
/* X1: the basis (server: NotionLink.basis) of the ledger state this tab last read for an exploration – from a lookup or this
   tab's own save. Absent = not known (lookup pending or failed): then no save is offered. A save the learner confirms
   carries the basis of the state they saw; the server refuses it ('changed') if the ledger says something else by then.
   null = the answer had no basis (an older server): the server's other rules alone apply. */
const ledgerBasis=new Map();
/* F3: why the last save of an exploration was not sent although this tab took itself for the writer (app.js writerCheck):
   'unsupported' – this browser cannot confirm which tab holds the write lock; 'error' – asking the lock manager failed;
   'lost' – the lock manager says another tab holds it (the tab turns read-only next). Shown while this tab writes;
   cleared by the next save. */
const saveBlock=new Map();
const SAVE_BLOCK_TEXT={unsupported:'이 브라우저에서는 이 탭이 학습 기록을 쓰는 탭인지 확인할 수 없어서 Notion에 저장하지 않았어요. 학습 기록은 이 기기에 그대로 있어요. 노트는 파일로 받을 수 있어요.',
 error:'이 탭의 저장 권한을 확인하지 못해서 Notion에 저장하지 않았어요. 학습 기록은 그대로예요. 잠시 뒤 다시 시도해 주세요.',
 lost:'이 탭이 학습 기록을 쓰는 탭이 아니어서 Notion에 저장하지 않았어요. 학습 기록은 그대로예요. 쓰기 중인 탭에서 저장해 주세요.'};
const ENTRY_TIMEOUT=8000;   // ms; a lookup that takes longer counts as failed (retry offered), never an endless wait
const UNCONFIRMED_TEXT='Notion에 페이지가 만들어졌는지 확인하지 못했어요. 만들어졌을 수 있어서 다시 만들지 않았어요. 저장 위치를 Notion에서 확인한 뒤, 필요하면 ‘새 페이지로 저장’을 고를 수 있어요.';
function notionBlock(c,l){const box=E('div','note-actions');box.id='notionSave';box.dataset.lesson=l.id;box.setAttribute('role','group');box.setAttribute('aria-label','학습 노트');c.append(box);refreshNotionBlock()}
/** The saved state is looked up once Notion's status is known (it loads after the first render). */
function ensureEntry(l){if(!notionState.connected||notionSaves.has(l.id)||entryAsked.has(l.id))return;lookupEntry(l)}
/** Reads CURIVEN's ledger (never Notion). replace: the answer also replaces a state this tab set itself (after a save error). */
function lookupEntry(l,replace=false){const ask={};entryAsked.set(l.id,ask);const current=()=>entryAsked.get(l.id)===ask;
 const ctl=new AbortController(),timer=setTimeout(()=>ctl.abort(),ENTRY_TIMEOUT);
 post('/api/notion/entry',{explorationId:l.id},ctl.signal).then(j=>{if(!current())return;entryUnknown.delete(l.id);ledgerBasis.set(l.id,typeof j.basis==='string'?j.basis:null);
  if(j.saved&&(replace||!notionSaves.has(l.id)))notionSaves.set(l.id,j.saved.unconfirmed?{state:'unconfirmed',error:UNCONFIRMED_TEXT}:{...j.saved,title:j.title,state:j.saved.archived?'archived':'saved'});
  else if(!j.saved&&replace)notionSaves.delete(l.id);
  refreshNotionBlock()})
 .catch(()=>{if(!current())return;entryAsked.delete(l.id);ledgerBasis.delete(l.id);if(replace)notionSaves.delete(l.id);entryUnknown.set(l.id,'failed');drawEntryBox(l)})
 .finally(()=>clearTimeout(timer))}
/** Redraw only this exploration's block and open dialog (no new entry request: a failed one is retried on the next refresh or on request). */
function drawEntryBox(l){const box=document.getElementById('notionSave');if(box&&box.dataset.lesson===l.id)drawNotionBlock(box,l);
 const d=document.getElementById('noteDialog');if(d?.open&&d.dataset.lesson===l.id)drawNoteDialog(d,l)}
function refreshNotionBlock(){const box=document.getElementById('notionSave');if(box){const l=data.lessons.find(x=>x.id===box.dataset.lesson);if(l){ensureEntry(l);drawNotionBlock(box,l)}}
 const d=document.getElementById('noteDialog');if(d?.open){const l=data.lessons.find(x=>x.id===d.dataset.lesson);if(l)drawNoteDialog(d,l)}}
/** A stable key of the note's content (the save time line excluded), to tell whether the note changed since a save. */
async function sha256(md){const h=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(md));return [...new Uint8Array(h)].map(b=>b.toString(16).padStart(2,'0')).join('')}
async function noteKey(l){try{return await sha256(window.CuriConcept.exportNotion(l,{now:0}))}catch{return null}}
/** F2: the page text and the text its content key is made from, rendered together in one synchronous step (nothing can
    change the note in between). What is sent is this one moment of the note, with its own key – never a key of one state
    with the text of another. A later change of the note shows as "그 전 상태" against this key. */
function noteSnapshot(l){const note=notionMarkdown(l);let keySource=null;try{keySource=window.CuriConcept.exportNotion(l,{now:0})}catch{}return {note,keySource}}
/** tz → (ms → its UTC offset in ms). Read once per minute, the note's precision. */
function zoneOffset(tz){const f=new Intl.DateTimeFormat('en-US',{timeZone:tz,hourCycle:'h23',year:'numeric',month:'numeric',day:'numeric',hour:'numeric',minute:'numeric',second:'numeric'}),seen=new Map();
 return ms=>{const q=Math.floor(ms/60000)*60000;if(!seen.has(q)){const p={};for(const x of f.formatToParts(q))p[x.type]=+x.value;seen.set(q,Date.UTC(p.year,p.month-1,p.day,p.hour,p.minute,p.second)-q)}return seen.get(q)}}
/** The content key covers times as this device's clock shows them, and does not say which zone that was. So when it differs,
    the same instants are written on every other zone's clock: a match means only the zone differs. The key's definition and
    the ledger stay as they are. A zone with this device's 1970 offset (the key's fixed time line) cannot be told from all
    times having really moved by its difference: 'unknown', never 'same'. */
async function inAnotherZone(l,stored){const md=off=>window.CuriNotes.inZone(off,()=>window.CuriConcept.exportNotion(l,{now:0})),times=new Set(),tried=new Set();
 md(ms=>{times.add(ms);return 0});const here=-new Date(0).getTimezoneOffset()*60000;let alike=false,since=performance.now();
 for(const tz of ['UTC',...Intl.supportedValuesOf('timeZone')]){const off=zoneOffset(tz),clock=[...times].map(off).join();if(performance.now()-since>12){await new Promise(r=>setTimeout(r));since=performance.now()}   // keep the page responsive
  if(tried.has(clock))continue;tried.add(clock);
  if(await sha256(md(off))!==stored)continue;if(off(0)!==here)return 'same';alike=true}
 return alike?'unknown':'changed'}
const zoneCompared=new Map(); // current key + stored key -> result of inAnotherZone (once per content)
/** 'same' | 'changed' | 'unknown' | 'untitled': the current note against the content key and title stored with the last save.
    'untitled': the text is the same but the stored title cannot be read, so it cannot be told. 'unknown' when the save
    has no content key (saved before keys existed) or the key cannot be computed — never guessed as up to date. Reads nothing. */
async function noteFreshness(l,sv){if(!sv?.contentKey)return 'unknown';
 try{const now=structuredClone(l),k=await noteKey(now);if(!k)return 'unknown';
  // N1: the page title is part of "current". A stored title that cannot be read (missing, not text, empty) is never taken as
  // the same title: then the text alone may still say "older", but never "no change" ('untitled' = cannot tell).
  const titled=typeof sv.title==='string'&&sv.title!=='';if(titled&&pageTitle(now)!==sv.title)return 'changed';
  let f;if(k===sv.contentKey)f='same';
  else{const id=k+' '+sv.contentKey;if(!zoneCompared.has(id))zoneCompared.set(id,inAnotherZone(now,sv.contentKey));f=await zoneCompared.get(id)}
  return f==='same'&&!titled?'untitled':f}catch{return 'unknown'}}
const freshSeq=new Map(); // explorationId -> number of the latest comparison started for its status line
/** Compares and writes the result into the saved-state line. Only the latest comparison is written; a result equal to the one
    shown changes nothing (the line is a live region). */
function showFreshness(box,line,l,sv){const n=(freshSeq.get(l.id)||0)+1;freshSeq.set(l.id,n);const when=notionTime(sv.savedAt);
 noteFreshness(l,sv).then(f=>{if(freshSeq.get(l.id)!==n||notionSaves.get(l.id)!==sv||!box.isConnected||!line.isConnected||box.dataset.lesson!==l.id||line.freshness===f)return;line.freshness=f;
  line.className='notion-line';delete line.dataset.fresh;
  if(f==='same')line.textContent=`Notion에 저장됨 · ${when} · 저장한 뒤 CURIVEN에서 바뀐 내용 없음`;
  else if(f==='changed'){line.className='notion-line msg';line.dataset.fresh='stale';line.textContent=`Notion 페이지는 그 전 상태예요. ${when}에 저장한 뒤 CURIVEN에서 바뀐 내용이 있어요.`}
  else if(f==='untitled')line.textContent=`Notion에 저장됨 · ${when} · 저장한 제목을 확인할 수 없어 지금 노트와 같은지 확인할 수 없어요`;
  else line.textContent=`Notion에 저장됨 · ${when} · 지금 노트와 같은지 확인할 수 없어요`})}
/** R1: called after the learning record was stored (app.js persist). The note may have changed without a redraw (e.g. AI
    feedback arriving on the completion screen), so the saved-state line and an open new-page dialog compare again. */
let freshQueued=false;
function notionNoteChanged(){if(freshQueued)return;freshQueued=true;setTimeout(()=>{freshQueued=false;
 const box=document.getElementById('notionSave'),line=document.getElementById('notionLine'),l=box&&data.lessons.find(x=>x.id===box.dataset.lesson),sv=l&&notionSaves.get(l.id);
 if(l&&line&&notionState.connected&&sv?.state==='saved')showFreshness(box,line,l,sv);
 const d=document.getElementById('noteDialog'),dl=d?.open&&data.lessons.find(x=>x.id===d.dataset.lesson),same=document.getElementById('noteUnchanged');
 if(dl&&same&&d.intent?.kind==='new')noteFreshness(dl,notionSaves.get(dl.id)).then(f=>{if(same.isConnected&&f!=='same')same.hidden=true})})}
function linkButton(text,url,id){const a=E('a','btn',text);a.href=url;a.target='_blank';a.rel='noopener noreferrer';if(id)a.id=id;return a}
const NEW_PAGE_CONFIRM='Notion에 새 페이지를 만들까요? 원래 페이지는 그대로 둬요.';
function drawNotionBlock(box,l){box.replaceChildren();const s=notionState,sv=notionSaves.get(l.id);
 // F3: without query() no save can be confirmed, so none is offered; a failed or unconfirming answer only says why (retry stays).
 const noQuery=typeof navigator.locks?.query!=='function',why=s.connected&&canWrite()?saveBlock.get(l.id)||(noQuery?'unsupported':null):null,writable=canWrite()&&!noQuery;
 const jb=button('학습 과정 기록 다운로드',()=>openJourney(l),'btn secondary');jb.id='journeyDownload';
 const line=E('p','notion-line');line.id='notionLine';line.setAttribute('role','status');const row=E('div','actions');
 const openSave=(label,cls)=>{const b=button(label,()=>openNoteDialog(l),cls);b.id='notionSaveBtn';b.disabled=!writable||!s.loaded;return b};
 const shown=ledgerBasis.get(l.id);   // the ledger state this button is drawn for: the save is for that state only
 const saveNew=(text=NEW_PAGE_CONFIRM)=>{const b=button('새 페이지로 저장',()=>{if(confirm(text))saveToNotion(l,'new',{basis:shown})},'btn minor');b.id='notionSaveNew';b.disabled=!writable||!ledgerBasis.has(l.id);return b};
 const reconnect=()=>{const r=button('다시 연결',()=>reconnectNotion(l),'btn secondary');r.id='notionReconnect';r.title='Notion에서 페이지를 복원했거나 권한을 다시 줬다면 연결해요(읽기만 해요).';return r};
 const st=s.connected?sv?.state:null;
 if(conceptState.get(l.id)?.state==='working')line.textContent='개념 노트를 만들고 있어요. 대화가 길면 1~3분 걸릴 수 있어요.';
 if(st==='saving'){line.textContent='Notion에 저장하는 중…';row.append(jb)}
 else if(st==='saved'){line.textContent='Notion에 저장한 페이지가 있어요. 지금 노트와 같은지 확인하고 있어요…';if(sv.url)row.append(linkButton('Notion에서 보기 ↗',sv.url,'notionOpen'));row.append(openSave('새 페이지로 저장','btn secondary'),jb);
  // "Saved" is said only once the comparison is done (the line is a live region). The Notion page is never changed by
  // CURIVEN: when the note changed since the save, the page is named as older.
  showFreshness(box,line,l,sv)}
 else if(st==='archived'){line.className='notion-line msg';line.textContent=(sv.error||'Notion 휴지통에 있는 노트예요.')+(!writable?'':ledgerBasis.has(l.id)?' 원래 페이지는 그대로 두고 ‘새 페이지로 저장’으로 새 페이지를 만들 수 있어요.':' CURIVEN의 저장 기록을 다시 확인하고 있어요…');
  if(writable)row.append(saveNew(),reconnect());row.append(jb)}   // N3: a new page is offered only once the ledger state (basis) is known
 else if(st==='unavailable'){line.className='notion-line msg';line.textContent=sv.error;if(writable)row.append(reconnect(),saveNew());row.append(jb)}
 else if(st==='unconfirmed'){line.className='notion-line msg';line.textContent=sv.error||UNCONFIRMED_TEXT;if(s.page?.url)row.append(linkButton('저장 위치 열기 ↗',s.page.url,'notionDest'));
  if(writable)row.append(saveNew('지난번 저장이 Notion에 이미 만들어졌을 수 있어요. 새 페이지를 만들면 같은 노트가 두 개가 될 수 있어요. 저장 위치를 확인했나요? 새 페이지를 만들까요?'));row.append(jb)}
 else if(st==='error'){line.className='notion-line msg';line.textContent='Notion에 저장하지 못했어요: '+sv.error+' 학습 기록은 그대로예요.';
  if(sv.mode==='new'){if(writable)row.append(saveNew())}else{const r=button('다시 시도',()=>saveToNotion(l,'update'),'btn secondary');r.id='notionRetry';r.disabled=!writable;row.append(r)}row.append(jb)}
 else if(s.connected&&entryUnknown.has(l.id)){const asking=entryAsked.has(l.id);line.className='notion-line msg';
  const why=entryUnknown.get(l.id);
  line.textContent=why==='exists'?'Notion에 이미 저장한 페이지가 있어요. CURIVEN의 저장 기록을 다시 확인하고 있어요.':why==='changed'?'Notion 저장 기록이 그사이 바뀌어서 새 페이지를 만들지 않았어요. CURIVEN의 저장 기록을 다시 확인하고 있어요.':'CURIVEN의 Notion 저장 기록을 확인하지 못했어요. 이 노트가 Notion에 저장됐는지 지금은 알 수 없어요.';
  const r=button(asking?'저장 기록 확인하는 중…':'저장 기록 다시 확인',refreshNotionBlock,'btn secondary');r.id='notionEntryRetry';r.disabled=asking;row.append(r,jb)}
 else if(s.connected&&!ledgerBasis.has(l.id)){   // X1: whether a page exists is not known yet → no save (and no dialog) until it is
  if(!line.textContent)line.textContent='CURIVEN의 Notion 저장 기록을 확인하고 있어요…';const b=openSave('Notion에 개념 노트 저장','btn');b.disabled=true;row.append(b,jb)}
 else row.append(openSave('Notion에 개념 노트 저장','btn'),jb);
 if(line.textContent)box.append(line);
 if(why){const p=E('p','notion-line msg',SAVE_BLOCK_TEXT[why]);p.id='notionBlocked';p.setAttribute('role','status');box.append(p)}
 box.append(row)}

/* ---------- the save dialog (first page, or a new page next to a saved one) ---------- */
/* X1/R2: what the dialog offers is fixed when it opens – the kind of save, the ledger state (basis) and saved state it was
   opened for, and for a new page whether the note had changed. A later answer, another save, lost write access or a changed
   note never turns its button into another kind of save: the button is disabled and the learner is asked to look again. */
function saveKind(l){const sv=notionSaves.get(l.id);if(!notionState.connected)return 'connect';if(sv)return sv.state==='saved'?'new':'other';
 return ledgerBasis.has(l.id)&&!entryUnknown.has(l.id)?'first':'unknown'}
function dialogStale(d,l){const it=d.intent;if(!it||it.lesson!==l.id)return true;if(it.kind==='connect')return false;
 return !!it.stale||saveKind(l)!==it.kind||ledgerBasis.get(l.id)!==it.basis||notionSaves.get(l.id)!==it.sv}
function openNoteDialog(l){document.getElementById('noteDialog')?.remove();noteChecks.delete(l.id);
 const d=E('dialog','settings note-dialog');d.id='noteDialog';d.dataset.lesson=l.id;d.setAttribute('aria-labelledby','noteDialogTitle');
 const kind=saveKind(l),sv=notionSaves.get(l.id);d.intent={lesson:l.id,kind,basis:ledgerBasis.get(l.id),sv,fresh:kind==='new'?noteFreshness(l,sv):null};
 d.addEventListener('close',()=>{noteChecks.delete(l.id);d.remove();document.getElementById('notionSaveBtn')?.focus()});document.body.append(d);drawNoteDialog(d,l);
 if(typeof d.showModal==='function')d.showModal();else d.setAttribute('open','')}
function drawNoteDialog(d,l){const s=notionState,sv=notionSaves.get(l.id),writable=canWrite(),it=d.intent||{kind:saveKind(l)},again=it.kind==='new';
 if(!writable&&it.kind!=='connect')it.stale='write';   // lost write access once: this dialog never saves again
 const stale=dialogStale(d,l);
 const keep=d.querySelector('.settings-body')?.scrollTop||0;d.replaceChildren();
 const head=E('div','settings-head'),h=E('h2','',again?'새 Notion 페이지로 저장':'Notion에 개념 노트 저장');h.id='noteDialogTitle';
 const x=button('×',()=>d.close(),'settings-close');x.setAttribute('aria-label','닫기');head.append(h,x);
 const body=E('div','settings-body'),intro=E('p','note-intro');intro.id='noteDialogIntro';
 intro.textContent=it.kind==='connect'?(s.available?'Notion에 저장하려면 먼저 Notion을 연결해야 해요. 개념 노트는 지금 만들고 미리 볼 수 있어요.':'이 컴퓨터에서는 Notion에 연결할 수 없어요. 개념 노트는 파일로 받을 수 있어요.')
  :again?'이미 저장한 Notion 페이지는 CURIVEN이 바꾸지 않아요. Notion에서 고친 내용을 지킬 안전한 방법이 아직 없어서 업데이트는 꺼 두었어요. 저장하면 같은 위치에 새 페이지가 하나 더 생기고, 원래 페이지는 그대로 남아요.'
  :'연결한 Notion 페이지 아래에 이 개념 노트가 새 페이지로 저장돼요. 노트 끝에는 접힌 ‘학습 기록’이 함께 들어가요.';
 body.append(intro);conceptArea(body,l);
 if(!l.conceptNote){const p=E('details','cn-preview');p.append(E('summary','','저장될 기본 노트 미리보기 (AI 종합 없이 정리)'),noteDom(window.CuriConcept.noteFor(l),l));body.append(p)}
 const same=E('p','note-same');same.id='noteUnchanged';same.hidden=true;body.append(same);
 if(again){const rc=E('div','note-remote');body.append(rc);drawRemoteCheck(rc,l,writable)}
 const file=button('Notion 없이 이 노트를 파일로 받기 (.md)',()=>{flushDraft();exportNote(l)},'linkish');file.id='noteFileDownload';const fp=E('p','note-file');fp.append(file);body.append(fp);
 const foot=E('div','settings-foot'),busy=conceptState.get(l.id)?.state==='working'||conceptEditing.has(l.id);
 const go=it.kind==='connect'?button('Notion 연결하기',()=>{d.close();openSettings('notion')},'btn'):button(again?'새 페이지로 저장':'Notion에 저장',()=>confirmDialogSave(d,l),'btn');
 const blocked=it.kind!=='connect'&&(stale||it.kind==='unknown'||it.kind==='other');
 go.id='noteConfirm';go.disabled=!writable||busy||(it.kind==='connect'&&!s.available)||blocked||!!it.sending;
 if(blocked||(!writable&&it.kind!=='connect')){const w=E('p','note-stale msg');w.id='noteStale';w.setAttribute('role','status');
  w.textContent=it.stale==='write'||!writable?'이 탭은 이제 읽기 전용이라 여기서는 저장하지 않아요. 쓰기 중인 탭에서 저장 상태를 확인해 주세요.'
   :it.kind==='unknown'?'CURIVEN의 Notion 저장 기록을 아직 확인하지 못해서 저장할 수 없어요. 창을 닫고 저장 기록을 확인한 뒤 다시 열어 주세요.'
   :'이 창을 연 뒤 Notion 저장 상태나 노트가 바뀌었어요. 이 창에서는 저장하지 않아요. 창을 닫고 지금 상태를 확인한 뒤 다시 열어 주세요.';foot.append(w)}
 foot.append(go,button('취소',()=>d.close(),'btn secondary'));
 d.append(head,body,foot);body.scrollTop=keep;
 if(again&&!busy)noteFreshness(l,sv).then(f=>{if(f!=='same'||!d.isConnected||!same.isConnected)return;same.hidden=false;same.textContent='마지막으로 저장한 뒤 CURIVEN의 노트는 바뀌지 않았어요. 새 페이지로 저장하면 같은 내용의 페이지가 하나 더 생겨요.'})}
/* A read-only look at the saved page, asked for explicitly (opening the dialog requests nothing). Informational only:
   nothing is offered that writes to that page. An answer that arrives after the dialog, the check or the saved state
   changed is dropped. Archived / unavailable answers move to the completion screen's states. */
const noteChecks=new Map(); // explorationId -> {state:'checking'|'done'|'error', remote, error} for the open dialog only
function drawRemoteCheck(rc,l,writable){const c=noteChecks.get(l.id);
 const btn=button(c?.state==='checking'?'Notion 페이지 확인하는 중…':c?'Notion 페이지 다시 확인':'저장한 Notion 페이지가 바뀌었는지 확인',()=>checkRemote(l),'btn secondary');btn.id='noteCheckRemote';btn.disabled=!writable||c?.state==='checking';
 const out=E('div','note-remote-result');out.id='noteRemote';out.setAttribute('role','status');out.hidden=!c||c.state==='checking';
 if(c?.state==='error'){out.className='note-remote-result msg';out.textContent=c.error}
 else if(c?.state==='done'){const r=c.remote,when=notionTime(r.checkedAt);
  if(r.state==='same')out.textContent=`Notion 페이지가 CURIVEN이 저장할 때 확인한 내용과 같아요. (${when} 확인)`;
  else if(r.state==='unreadable'){out.className='note-remote-result msg';out.textContent='Notion 페이지 내용을 모두 읽을 수 없어서 비교하지 못했어요. Notion에서 직접 확인해 주세요.'}
  else{out.append(E('p','msg',(r.state==='changed'?'CURIVEN이 저장한 뒤 Notion에서 이 페이지가 바뀌었어요.':'저장할 때 Notion이 돌려준 내용을 확인하지 못해서 비교할 기준이 없어요.')+` (${when} 확인) Notion의 내용은 CURIVEN이 바꾸지 않아요.`));
   const det=E('details','note-remote-now');det.open=true;det.append(E('summary','','지금 Notion 페이지 내용'));const pre=E('pre','');pre.id='noteRemoteText';pre.textContent=r.markdown+(r.clipped?'\n…(앞부분만 보여 줘요)':'');det.append(pre);out.append(det)}}
 rc.replaceChildren(btn,out)}
async function checkRemote(l){const t={state:'checking'},sv=notionSaves.get(l.id);noteChecks.set(l.id,t);refreshNotionBlock();
 const stale=()=>noteChecks.get(l.id)!==t||notionSaves.get(l.id)!==sv;   // another dialog, check or save since: drop the answer
 try{const j=await post('/api/notion/check',{explorationId:l.id});if(stale())return;noteChecks.set(l.id,{state:'done',remote:j.remote})}
 catch(e){if(stale())return;const prev=notionSaves.get(l.id);
  if(e.code==='archived'||e.code==='unavailable'){noteChecks.delete(l.id);notionSaves.set(l.id,e.code==='archived'?{state:'archived',url:prev?.url,savedAt:prev?.savedAt,contentKey:prev?.contentKey,title:prev?.title}:{state:'unavailable',error:e.message,url:prev?.url});document.getElementById('noteDialog')?.close();
   if(e.code==='archived'){ledgerBasis.delete(l.id);lookupEntry(l,true)}}   // the server marked the record archived: its basis changed
  else noteChecks.set(l.id,{state:'error',error:e instanceof TypeError&&!e.status?'CURIVEN 서버와 연결이 끊겼어요.':e.message})}
 refreshNotionBlock()}
/** The dialog's save button: everything the learner confirmed is checked again at the press (write access, the ledger state,
    for a new page whether the note changed); any difference saves nothing and asks again. */
async function confirmDialogSave(d,l){const it=d.intent;if(!it||it.sending)return;
 if(!canWrite()||dialogStale(d,l)){drawNoteDialog(d,l);return}
 it.sending=true;drawNoteDialog(d,l);
 if(it.kind==='new'){let was,now;try{[was,now]=await Promise.all([it.fresh,noteFreshness(l,notionSaves.get(l.id))])}catch{}if(was!==now)it.stale='note'}
 if(!d.open)return;
 if(it.stale||!canWrite()||dialogStale(d,l)){it.sending=false;drawNoteDialog(d,l);return}
 d.close();saveToNotion(l,it.kind==='new'?'new':'update',{basis:it.basis})}
const sending=new Set(); // explorationIds whose save is being prepared or sent: a second press sends nothing
/** basis: the ledger state the learner confirmed (dialog, "새 페이지로 저장"); sent as `expect`. A new page needs one.
    Auto-save and "다시 시도" send none: the server makes only the FIRST page for them. A tab that cannot write sends nothing. */
async function saveToNotion(l,mode='update',{basis}={}){if(!canWrite()||sending.has(l.id)||notionSaves.get(l.id)?.state==='saving')return;
 if(mode==='new'&&basis===undefined){refreshNotionBlock();return}
 sending.add(l.id);saveBlock.delete(l.id);
 try{flushDraft();const prev=notionSaves.get(l.id),doc=noteSnapshot(l);   // F2: text and key of the same moment
  const contentKey=doc.keySource==null?null:await sha256(doc.keySource).catch(()=>null);
  // Again after the await: write access may be gone (asked of the lock manager: a takeover during a confirm box is not
  // known to canWrite() yet; F3: when ownership cannot be confirmed nothing is sent, and the reason is shown), or an answer
  // may have changed the state the learner confirmed.
  const w=await writerCheck();if(w!=='ok'){saveBlock.set(l.id,w);refreshNotionBlock();return}
  if(basis!==undefined&&ledgerBasis.get(l.id)!==basis){refreshNotionBlock();return}
  const body={...doc.note,mode,contentKey,...(mode==='new'?{confirm:true}:{}),...(typeof basis==='string'?{expect:basis}:{})};
  entryAsked.set(l.id,{});   // an answer to a lookup sent before this save is dropped
  notionSaves.set(l.id,{...prev,state:'saving'});refreshNotionBlock();
  await sendSave(l,mode,body,prev)}
 finally{sending.delete(l.id)}
 refreshNotionBlock()}
async function sendSave(l,mode,body,prev){
 try{const j=await post('/api/notion/save',body);notionSaves.set(l.id,{state:'saved',url:j.url,savedAt:j.savedAt,contentKey:j.contentKey,title:j.title});ledgerBasis.set(l.id,typeof j.basis==='string'?j.basis:null)}
 catch(e){const net=e instanceof TypeError&&!e.status;
  if(e.code==='update_disabled'||e.code==='changed'){notionSaves.delete(l.id);entryAsked.delete(l.id);ledgerBasis.delete(l.id);entryUnknown.set(l.id,e.code==='changed'?'changed':'exists')}   // the ledger is not what this tab showed: read it again, offer nothing meanwhile
  else if(e.code==='archived'){notionSaves.set(l.id,{state:'archived',url:prev?.url,savedAt:prev?.savedAt,contentKey:prev?.contentKey,title:prev?.title});
   ledgerBasis.delete(l.id);lookupEntry(l,true)}   // N3: this save dropped any lookup in flight, and the record may differ from what this tab knew: read it again
  else if(e.code==='unavailable')notionSaves.set(l.id,{state:'unavailable',error:e.message,url:prev?.url});
  else if(e.code==='unconfirmed'){notionSaves.set(l.id,{state:'unconfirmed',error:e.message});lookupEntry(l,true)}   // its basis is the server's new record
  else notionSaves.set(l.id,{state:'error',mode,error:net?'CURIVEN 서버와 연결이 끊겼어요.':e.message,url:prev?.url})}}
/** After the learner restored the page (or its access) in Notion: link it again (the server only reads Notion here). */
async function reconnectNotion(l){const prev=notionSaves.get(l.id);notionSaves.set(l.id,{...prev,state:'saving'});refreshNotionBlock();
 try{const j=await post('/api/notion/reconnect',{explorationId:l.id});notionSaves.set(l.id,{...j.saved,title:j.title,state:'saved'});ledgerBasis.set(l.id,typeof j.basis==='string'?j.basis:null)}
 catch(e){notionSaves.set(l.id,{...prev,state:e.code==='unavailable'?'unavailable':prev?.state==='archived'||e.code==='archived'?'archived':'error',error:e.message})}
 refreshNotionBlock()}
/** Called once when an exploration is completed: auto-save only if the learner turned it on. It sends the default mode,
    which the server turns into the FIRST page only — never a write into a saved page, never a guess after a failure. */
function notionAfterComplete(l){if(notionState.connected&&notionState.autoSave)saveToNotion(l)}
