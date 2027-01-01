/* CURIVEN settings — one dialog for profile, AI connection, Notion and data, opened from one sidebar entry.
   Uses index.html globals at call time (E, button, profile, provider, saveProfile, profileForm, status, post, ...).

   Why a modal dialog instead of a full-page view: the lesson underneath is never re-rendered by opening or using
   settings, so whatever the learner was typing stays exactly where it was, and "back to the lesson" is simply
   closing the dialog (×, Esc, or the footer button). Native <dialog> gives focus containment and Esc for free;
   on a phone it fills the screen. Moving controls here removed nothing: JSON backup/restore, the AI connection
   and the profile work exactly as before. */
'use strict';
const SETTINGS_TABS=[['profile','프로필'],['ai','AI'],['notion','Notion'],['data','데이터']];
let settingsTab='profile',profileReader=null;
const settingsDlg=()=>document.getElementById('settings');
function settingsIsOpen(){return !!settingsDlg()?.open}
/** The sidebar entry is a fixed icon + "설정" (index.html); nothing about it depends on the profile any more. */
function settingsEntry(){}
function openSettings(tab='profile'){const d=settingsDlg();if(!d)return;if(typeof flushDraft==='function')flushDraft();settingsTab=SETTINGS_TABS.some(([k])=>k===tab)?tab:'profile';
 renderSettings();if(!d.open){if(typeof d.showModal==='function')d.showModal();else d.setAttribute('open','')}
 document.querySelector(`#settingsTabs [data-settings-tab="${settingsTab}"]`)?.focus();
 if(settingsTab==='ai')status(false);if(settingsTab==='notion'&&typeof notionRefresh==='function')notionRefresh()}
/** Unsaved profile edits are never dropped silently. `force` skips the question (after a restore). */
function profileUnsaved(){if(settingsTab!=='profile'||!profileReader||!profile)return false;return !P.sameProfile(P.normalizeProfile(profileReader()),profile)}
function closeSettings(force=false){const d=settingsDlg();if(!d?.open)return true;
 if(!force&&profileUnsaved()&&!confirm('저장하지 않은 프로필 변경 사항이 있어요. 저장하지 않고 닫을까요?'))return false;
 profileReader=null;if(typeof d.close==='function')d.close();else d.removeAttribute('open');
 settingsEntry();if(!force)render();document.getElementById('settingsBtn')?.focus({preventScroll:true});return true}
function switchSettings(tab){if(tab===settingsTab)return;if(profileUnsaved()&&!confirm('저장하지 않은 프로필 변경 사항이 있어요. 저장하지 않고 다른 항목으로 갈까요?'))return;
 settingsTab=tab;profileReader=null;renderSettings();document.querySelector(`#settingsTabs [data-settings-tab="${tab}"]`)?.focus();
 if(tab==='ai')status(false);if(tab==='notion'&&typeof notionRefresh==='function')notionRefresh()}
function renderSettings(){const tabs=document.getElementById('settingsTabs'),body=document.getElementById('settingsBody');if(!tabs||!body)return;
 tabs.replaceChildren(...SETTINGS_TABS.filter(([k])=>k!=='notion'||typeof notionTab==='function').map(([k,label])=>{const b=button(label,()=>switchSettings(k),'settings-tab');b.dataset.settingsTab=k;if(k===settingsTab)b.setAttribute('aria-current','page');return b}));
 // Re-rendering the profile form would discard what is typed in it; only the other tabs refresh in place.
 if(settingsTab==='profile'&&profileReader&&body.querySelector('#profileSettings'))return;
 body.replaceChildren();const c=E('section','settings-section');body.append(c);
 if(settingsTab==='profile')profileTab(c);else if(settingsTab==='ai')aiTab(c);else if(settingsTab==='notion'){if(typeof notionTab==='function')notionTab(c)}else dataTab(c);
 const back=document.getElementById('settingsBack');if(back)back.textContent=current()?.lesson?'← 학습으로 돌아가기':'← 돌아가기'}

/* ---------- profile ---------- */
function profileTab(c){c.id='profileSettings';c.append(E('h3','','나의 학습 프로필'),E('p','hint','저장한 뒤 새로 요청하는 이야기·사고 실험·피드백에 반영돼요. 이미 저장된 학습 기록과 별자리는 바뀌지 않아요.'));
 const writable=canWrite();profileReader=profileForm(c,profile||P.normalizeProfile({}));
 const status=E('div','');status.id='profileStatus';status.setAttribute('aria-live','polite');
 const row=E('div','actions');const save=button('변경 사항 저장',()=>{const r=saveProfile(profileReader());
  if(r==='conflict'){status.className='msg';status.textContent='다른 탭에서 프로필이 먼저 바뀌어 저장하지 않았어요. 입력한 내용은 그대로 두었어요. 확인한 뒤 다시 저장하면 이 내용으로 바뀌어요.';return}
  if(r==='readonly'){status.className='msg';status.textContent='이 탭은 읽기 전용이에요.';return}
  profileReader=null;renderSettings();settingsEntry();render();const s=document.getElementById('profileStatus');if(s){s.className=r==='ok'?'saved':'msg';s.textContent=r==='ok'?'저장했어요. 다음 AI 요청부터 새 프로필을 사용해요.':'이 창에는 적용됐지만 브라우저 저장소에 저장하지 못했어요. 데이터 항목에서 백업을 저장해 주세요.'}});
 save.disabled=!writable;row.append(save);c.append(row,status);if(!writable)c.append(E('p','hint','다른 탭에서 학습 중이라 이 탭에서는 프로필을 바꿀 수 없어요.'))}

/* ---------- AI connection (moved unchanged from the old full-page view) ---------- */
function aiTab(c){const p=provider;c.id='aiSettings';c.append(E('h3','','AI 연결'));
 if(p.provider!=='chatgpt'){c.append(E('p','hint',p.provider==='ollama'?'서버가 로컬 Ollama(실험용)를 쓰도록 설정되어 있어요. 이 모델의 학습 자료 정확도는 아직 검증을 통과하지 못했으니 공식 자료와 꼭 비교해 주세요.':'AI 연결은 CURIVEN 서버(server.py)로 실행할 때 쓸 수 있어요.'));return}
 c.append(E('p','hint','ChatGPT Plus·Pro 플랜을 OpenAI 공식 ‘Sign in with ChatGPT’로 연결해 학습 자료와 피드백을 만들어요. API 요금은 따로 들지 않고, 사용량은 ChatGPT 플랜 한도에 포함돼요.'));
 const connected=p.status==='connected',st=E('div','info');st.id='aiState';
 st.textContent=p.status==='sdk_missing'?'공식 SDK가 아직 설치되지 않았어요.':p.status==='connecting'?'열린 브라우저 창에서 ChatGPT 로그인과 권한 동의를 마쳐 주세요. 완료되면 이 화면이 자동으로 바뀌어요.':connected&&p.sharing?`연결됨${p.account?' · '+p.account:''}`:connected?'로그인은 됐지만 ChatGPT 플랜 사용 권한이 허용되지 않았어요. 다시 연결하면서 권한을 허용해 주세요.':p.status==='reauth_required'?'연결을 다시 확인해야 해요. 다시 로그인해 주세요.':'연결되지 않았어요.';c.append(st);
 if(p.error?.message){const e=E('div','msg',p.error.message);e.id='aiError';c.append(e)}
 const act=E('div','actions');
 if(p.status==='connecting')act.append(button('로그인 취소',()=>aiAction('cancel')));
 else if(p.status!=='sdk_missing'&&!(connected&&p.sharing))act.append(button('ChatGPT로 계속하기',()=>aiAction('connect')));
 if(connected)act.append(button('연결 해제',()=>{if(confirm('이 기기에서 ChatGPT 연결을 해제할까요? 저장된 로그인 정보가 삭제되고 원격 연결도 해제를 요청해요.'))aiAction('disconnect')},'btn secondary'));
 if(act.children.length)c.append(act);
 if(connected&&p.sharing){if(p.models?.length){const s=selectOf('aiModel',{...(p.model?{}:{'':'모델을 선택해 주세요'}),...Object.fromEntries(p.models.map(x=>[x.slug,x.displayName+' ('+x.slug+')']))},p.model||'');s.onchange=()=>{if(s.value)aiAction('model',{model:s.value})};inputField(c,'사용할 모델',s,p.model?'선택한 모델은 저장되고, 만든 학습 자료와 피드백에 함께 기록돼요.':'자동으로 고르지 않아요. 학습 자료와 피드백을 만들 모델을 직접 선택해 주세요.')}
  if(p.modelError)c.append(E('div','msg',p.modelError))}
 const note=E('div','note');note.append(E('p','hint','• 로그인 정보는 이 Mac의 키체인 키로 암호화되어 서버 프로세스에만 보관돼요. 브라우저, 학습 기록, 백업 파일에는 들어가지 않아요.'),E('p','hint','• AI 요청에는 주제, 학습 프로필, 학습 자료, 내 설명이 포함되어 ChatGPT로 전송돼요. 응답 저장 안 함(store:false)으로 요청해요.'),E('p','hint','• AI가 만든 자료와 피드백은 틀릴 수 있어요.'));
 const a=E('a','','ChatGPT 사용량 보기 ↗');a.href='https://chatgpt.com/settings/usage';a.target='_blank';a.rel='noopener noreferrer';const pa=E('p','hint');pa.append(a);note.append(pa);c.append(note)}

/* ---------- data ---------- */
/* M2: backup (verified file), restore (preview → explicit confirmation → recovery point → merge) and recovery. File content
   is untrusted: it is only ever shown with textContent, and nothing in it decides what is written without the learner. */
const fmtBytes=n=>n<1024?`${n}B`:n<1048576?`${(n/1024).toFixed(1)}KB`:`${(n/1048576).toFixed(1)}MB`;
const fmtWhen=v=>{const d=new Date(v);return Number.isNaN(d.getTime())?'알 수 없음':d.toLocaleString('ko-KR',{dateStyle:'medium',timeStyle:'short'})};
function lessonName(l){try{return C.identity(l).title.slice(0,80)}catch{return String(l?.topic||l?.id||'이름 없는 탐험').slice(0,80)}}
function lessonFacts(l){const n=Array.isArray(l?.drafts)?l.drafts.length:0;return `설명 ${n}개 · 마지막 수정 ${Number.isFinite(l?.updatedAt)?fmtWhen(l.updatedAt):'기록 없음'}${l?.complete===true?' · 마무리함':''}`}
function dataStatus(text,ok){const st=document.getElementById('dataStatus');if(!st)return;st.className=ok?'saved':'msg';st.textContent=text}
function dataTab(c){c.id='dataSettings';c.append(E('h3','','데이터'));
 // Backup
 let raw=null;try{raw=store()?.getItem(KEY)??null}catch{}
 const last=BK.lastBackup(store());
 c.append(E('h4','data-head','백업'));
 const info=E('p','hint',`이 브라우저의 탐험 ${data.lessons.length}개 · 저장된 크기 ${fmtBytes(raw?BK.byteLength(raw):0)} · 마지막 백업 ${last?fmtWhen(last.at):'아직 없어요'}`);info.id='backupInfo';c.append(info);
 const row=E('div','actions');const ex=button('백업 저장 (.json)',async()=>{ex.disabled=true;const r=await exportData();ex.disabled=false;
  if(r.ok){dataStatus(`백업 파일을 만들었어요. 탐험 ${r.meta.lessonCount}개, ${fmtBytes(r.bytes)}. 파일 내용을 다시 확인했어요. 다운로드한 파일을 안전한 곳에 보관해 주세요.`,true);const i=document.getElementById('backupInfo');if(i)i.textContent=`이 브라우저의 탐험 ${data.lessons.length}개 · 마지막 백업 ${fmtWhen(r.meta.createdAt)}`}
  else dataStatus('백업하지 못했어요: '+r.error,false)},'btn secondary');ex.id='exportData';row.append(ex);c.append(row);
 // Restore
 c.append(E('h4','data-head','복원'),E('p','hint','백업 파일을 불러와도 지금 기록은 지워지지 않아요. 파일에만 있는 탐험을 더하고, 같은 탐험인데 내용이 다르면 어느 쪽을 쓸지 직접 골라요. 복원하기 전에 지금 상태를 복구 지점으로 남겨요.'));
 const lab=E('label','btn secondary settings-file','백업 파일 선택');const inp=E('input');inp.type='file';inp.id='importData';inp.accept='application/json,.json';inp.hidden=true;lab.append(inp);
 const r2=E('div','actions');r2.append(lab);c.append(r2);
 const box=E('div','restore-preview');box.id='restorePreview';box.setAttribute('aria-live','polite');c.append(box);
 const st=E('div','');st.id='dataStatus';st.setAttribute('role','status');c.append(st);
 inp.onchange=async e=>{const file=e.target.files[0];e.target.value='';if(!file)return;box.replaceChildren();st.className='';st.textContent='';
  try{renderRestorePreview(box,await previewRestore(file))}catch(err){dataStatus('복원하지 않았어요: '+err.message,false)}};
 // Recovery
 const rec=E('div','');rec.id='recoverySection';c.append(rec);renderRecovery(rec)}
function renderRestorePreview(box,s){box.replaceChildren();
 box.append(E('p','restore-file','선택한 파일: '+(s.name||'(이름 없음)')));
 if(s.check.status==='blocked'){const m=E('div','msg');m.id='restoreBlocked';m.append(E('strong','','이 파일로는 복원할 수 없어요. '),document.createTextNode(s.check.problems.map(p=>p.message).join(' ')+' 지금 기록은 바뀌지 않았어요.'));box.append(m);return}
 const chk=E('p',s.check.status==='ok'?'saved':'msg',s.check.status==='ok'?`✓ 파일 형식과 무결성(SHA-256)을 확인했어요${s.check.meta?.createdAt?` · ${fmtWhen(s.check.meta.createdAt)}에 만든 백업`:''}.`:'⚠ '+s.check.warnings[0]);chk.id='restoreCheck';box.append(chk);
 for(const w of s.check.warnings.slice(s.check.status==='ok'?0:1))box.append(E('p','hint',w));
 const d=s.diff;if(d.blocked){const m=E('div','msg',d.blocked+' 지금 기록은 바뀌지 않았어요.');m.id='restoreBlocked';box.append(m);return}
 const ul=E('ul','restore-counts');ul.id='restoreCounts';
 for(const [t,id] of [[`파일에만 있는 탐험 ${d.added.length}개 → 추가해요`,'rcAdded'],[`지금 기록에만 있는 탐험 ${d.kept.length}개 → 그대로 둬요`,'rcKept'],[`이미 같은 탐험 ${d.same.length}개 → 바뀌지 않아요`,'rcSame'],[`같은 탐험이지만 내용이 다른 것 ${d.conflicts.length}개 → 하나씩 직접 골라요`,'rcConflicts']]){const li=E('li','',t);li.id=id;ul.append(li)}
 box.append(ul);
 if(d.added.length){const a=E('p','hint','추가될 탐험: '+d.added.slice(0,8).map(lessonName).join(', ')+(d.added.length>8?` 외 ${d.added.length-8}개`:''));box.append(a)}
 const choices={};
 d.conflicts.forEach((x,i)=>{const f=E('fieldset','restore-conflict');f.id='conflict-'+i;f.append(E('legend','',lessonName(x.current)));
  f.append(E('p','hint','지금: '+lessonFacts(x.current)),E('p','hint','파일: '+lessonFacts(x.incoming)));
  for(const [v,t] of [['current','지금 기록 유지'],['backup','파일의 기록으로 바꾸기 (지금 기록은 복구 지점에 남아요)']]){const l=E('label','restore-choice'),r=E('input');r.type='radio';r.name='rc-'+i;r.value=v;r.checked=v==='current';r.onchange=()=>{if(r.checked){if(v==='backup')choices[x.id]='backup';else delete choices[x.id];sum()}};l.append(r,document.createTextNode(' '+t));f.append(l)}
  box.append(f)});
 let take=false;const plan=s.profilePlan;
 if(plan.action==='restore')box.append(E('p','hint','파일에 저장된 개인 프로필도 함께 복원돼요.'));
 else if(plan.action==='overwrite'){const l=E('label','restore-choice'),cb=E('input');cb.type='checkbox';cb.id='restoreProfile';cb.onchange=()=>{take=cb.checked;sum()};l.append(cb,document.createTextNode(` 개인 프로필도 파일의 것으로 바꾸기 (지금: ${P.summary(profile)} · 파일: ${P.summary(plan.incoming)})`));box.append(l)}
 else box.append(E('p','hint','지금 개인 프로필은 그대로 유지돼요.'));
 const out=E('p','restore-result');out.id='restoreResult';box.append(out);
 const act=E('div','actions'),ok=button('복원하기',async()=>{ok.disabled=true;no.disabled=true;const r=await commitRestore({...choices},{takeProfile:take});box.replaceChildren();
  if(r.ok)dataStatus(`복원했어요. 탐험 ${r.added}개를 더했고 ${r.replaced}개를 파일의 기록으로 바꿨어요. 지워진 탐험은 없어요. 지금 탐험은 모두 ${r.total}개예요.${r.profileResult&&r.profileResult!=='ok'?' 프로필은 바꾸지 못했어요.':''}`,true);
  else dataStatus('복원하지 않았어요: '+r.error,false);
  const rec=document.getElementById('recoverySection');if(rec)renderRecovery(rec);const i=document.getElementById('backupInfo');if(i)i.textContent=`이 브라우저의 탐험 ${data.lessons.length}개`});ok.id='restoreConfirm';
 const no=button('취소',()=>{restoreSession=null;box.replaceChildren();dataStatus('복원을 취소했어요. 지금 기록은 바뀌지 않았어요.',true)},'btn secondary');no.id='restoreCancel';
 act.append(ok,no);box.append(act);
 function sum(){const r=Object.keys(choices).length,change=d.added.length+r+(plan.action==='restore'||take?1:0);
  out.textContent=change?`복원하면: 탐험 ${data.lessons.length+d.added.length}개 (추가 ${d.added.length} · 파일의 기록으로 바뀜 ${r} · 지워짐 0)${plan.action==='restore'||take?' · 프로필 복원':''}`:'이 파일에는 지금 기록에 더할 내용이 없어요.';
  ok.disabled=!change}
 sum()}
async function renderRecovery(c){const s=await BK.recoveryState(store(),P.PROFILE_KEY);c.replaceChildren();if(s.state==='none'||s.state==='unavailable')return;
 c.append(E('h4','data-head','복구 지점'));
 if(s.state==='corrupt'){const m=E('p','msg',(s.reason==='unsealed'?'이전 방식으로 만든 복구 지점이라 내용이 온전한지 확인할 수 없어요.':s.reason==='inconsistent'?'복구 지점에 적힌 진행 상태가 실제 저장된 기록과 맞지 않아요.':'복구 지점이 손상됐거나 바뀌어서 내용을 확인할 수 없어요.')+' 그래서 자동으로 되돌리지 않아요. 학습 기록에는 영향이 없어요. 원본을 파일로 받아 둘 수 있어요.');m.id='recoveryState';m.dataset.state='corrupt';m.dataset.reason=s.reason||'';c.append(m)}
 else{const p=s.point;c.append(E('p','hint',`${fmtWhen(p.createdAt)} 복원 직전의 상태예요: 탐험 ${p.lessonsBefore}개.`));
  const dl='복원 전 내용이 필요하면 복구 지점을 파일로 받아 ‘백업 파일 선택’으로 불러오세요.';
  const why={applied:'복원한 뒤로 기록이 바뀌지 않았어요. 복원 전 상태로 정확히 되돌릴 수 있어요.'+(s.keys?.profile==='conflict'||s.keys?.profile==='unverified'?' 프로필은 복원 뒤 바뀌어서 되돌리지 않아요.':''),
   changed:'복원한 뒤 기록이 바뀌어서 자동으로 되돌리지는 않아요. '+dl+' 지금 기록은 지워지지 않아요.',
   not_applied:'지금 기록은 복원 전 상태와 같아요(복원이 적용되지 않았어요).',completed:'복원 전 상태로 되돌렸어요.',
   retry_required:'되돌리기가 끝나지 않았어요. 되돌린 부분은 그대로 두고, 남은 부분만 다시 시도할 수 있어요.',
   partial_conflict:'학습 기록은 복원 전으로 되돌렸어요. 프로필은 그 사이 다른 곳에서 바뀌어 덮어쓰지 않았어요. '+dl,
   conflict:'되돌리는 동안 다른 탭이나 창에서 기록이 바뀌어 멈췄어요. 그 변경은 그대로 두었어요. '+dl}[s.state];
  const m=E('p','hint',why);m.id='recoveryState';m.dataset.state=s.state;c.append(m);
  if(s.keys&&s.state!=='not_applied'&&s.state!=='applied'&&s.state!=='changed'){const K={done:'되돌림',pending:'다시 시도 필요',conflict:'다른 곳에서 바뀜 · 그대로 둠',unverified:'확인할 수 없음 · 그대로 둠',original:'복원 전과 같음'};
   const k=E('p','hint',`학습 기록: ${K[s.keys.records]||s.keys.records}`+(s.keys.profile!=='none'?` · 프로필: ${K[s.keys.profile]||s.keys.profile}`:''));k.id='recoveryKeys';c.append(k)}}
 const act=E('div','actions');
 if(s.state==='applied'||s.state==='retry_required'){const u=button(s.state==='applied'?'복원 전으로 되돌리기':'되돌리기 다시 시도',async()=>{u.disabled=true;const r=await undoRestore();dataStatus(r.message||r.error,r.ok);renderRecovery(c)},'btn secondary');u.id=s.state==='applied'?'undoRestore':'retryUndo';act.append(u)}
 {const dl=button(s.state==='corrupt'?'복구 지점 원본 그대로 받기':'복구 지점 파일로 받기',async()=>{const k=await downloadRecoveryPoint();dataStatus(k==='raw'?'복구 지점 원본을 확인 없이 그대로 받았어요. 이 파일은 백업 파일로 불러올 수 없어요. 복구 지점은 그대로 있어요.':k?'복구 지점을 백업 파일로 받았어요. 복구 지점은 그대로 있어요.':'복구 지점을 읽지 못했어요.',!!k)},'btn secondary');dl.id='downloadRecovery';act.append(dl)}
 const rm=button('복구 지점 지우기',()=>{if(!confirm(s.state==='retry_required'?'되돌리기가 아직 끝나지 않았어요. 복구 지점을 지우면 남은 부분을 되돌릴 수 없어요. 그래도 지울까요? 학습 기록은 바뀌지 않아요.':'복구 지점을 지울까요? 학습 기록은 바뀌지 않지만, 마지막 복원을 되돌릴 수 없게 돼요.'))return;const ok=BK.clearPoint(store(),writeGuard);renderRecovery(c);dataStatus(ok?'복구 지점을 지웠어요.':'이 탭은 지금 기록을 쓸 수 없어 복구 지점을 지우지 않았어요.',ok)},'btn secondary');rm.id='clearRecovery';act.append(rm);
 c.append(act)}

(function wire(){const d=settingsDlg();if(!d)return;
 document.getElementById('settingsBtn')?.addEventListener('click',()=>openSettings(settingsTab));
 document.getElementById('settingsClose')?.addEventListener('click',()=>closeSettings());
 document.getElementById('settingsBack')?.addEventListener('click',()=>closeSettings());
 d.addEventListener('cancel',e=>{e.preventDefault();closeSettings()}); // Esc: same path, so unsaved edits are asked about
 d.addEventListener('keydown',e=>{const tabs=[...document.querySelectorAll('#settingsTabs .settings-tab')],i=tabs.indexOf(document.activeElement);if(i<0)return;
  if(e.key==='ArrowRight'||e.key==='ArrowLeft'){e.preventDefault();tabs[(i+(e.key==='ArrowRight'?1:tabs.length-1))%tabs.length].focus()}})})();
