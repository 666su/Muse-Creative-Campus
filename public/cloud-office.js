import { cameraMatrix, project, layoutOffice, hitPerson, clamp, transitionOffice, fitCameraDistance } from './office-geometry.js';
import {
  aggregateOrgStats, orgCompanyName, orgDeptRowMarkup, orgDepartmentHeads,
  orgMemberRoleLabel, orgPersonName, orgStatsText,
} from './office-org-view.js';
const $=id=>document.getElementById(id), esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const demo=document.body.hasAttribute('data-office-demo');
const standalone=document.body.hasAttribute('data-office-standalone');
function validOfficeParentOrigin(value){
 if(typeof value!=='string')return '';
 const raw=value.trim();
 if(!raw||raw==='*')return '';
 try{
  const url=new URL(raw),host=url.hostname.toLowerCase(),protocol=url.protocol.toLowerCase();
  if(url.username||url.password||url.search||url.hash)return '';
  if(protocol==='tauri:'){
   if(host!=='localhost'||url.port)return '';
   if(url.pathname&&url.pathname!=='/')return '';
   if(raw.replace(/\/$/,'')!=='tauri://localhost')return '';
   return 'tauri://localhost';
  }
  if(protocol!=='http:'&&protocol!=='https:')return '';
  if(host!=='localhost'&&host!=='tauri.localhost')return '';
  if(url.pathname!=='/')return '';
  const origin=url.origin;
  if(!origin||origin==='null'||raw.replace(/\/$/,'')!==origin)return '';
  return origin;
 }catch{return '';}
}
const hashParams=new URLSearchParams(location.hash.slice(1));
const urlToken=hashParams.get('token')||new URLSearchParams(location.search).get('token')||'';
const parentOriginParam=hashParams.get('officeParentOrigin');
const fragmentParentOrigin=validOfficeParentOrigin(parentOriginParam);
// Keep the owner token and validated desktop origin for refreshes of this same
// frame; the URL fragment is cleared immediately so neither lingers in history.
let token=demo?'':urlToken,officeParentOrigin=fragmentParentOrigin;
try{
 if(urlToken)sessionStorage.setItem('mcc.office.token',urlToken);
 else if(!demo)token=sessionStorage.getItem('mcc.office.token')||'';
 if(!demo){
  if(parentOriginParam!==null){
   if(fragmentParentOrigin)sessionStorage.setItem('mcc.office.parentOrigin',fragmentParentOrigin);
   else sessionStorage.removeItem('mcc.office.parentOrigin');
  }else officeParentOrigin=validOfficeParentOrigin(sessionStorage.getItem('mcc.office.parentOrigin')||'');
 }
}catch{}
if(location.hash||location.search)history.replaceState(null,'',location.pathname);
const secureTransport=location.protocol==='https:'||(location.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(location.hostname));
$('back').href=token?'/?token='+encodeURIComponent(token):'/';
const stateLabel={ready:'确认可用',busy:'忙碌',offline:'离线/未知',disabled:'停用',queued:'排队',leased:'已分配',running:'执行中',uncertain:'待核实',succeeded:'完成',failed:'失败',cancelled:'取消',requested:'待审批',active:'借调中',denied:'拒绝',returned:'已归还',expired:'已到期'};
const memberStatus=member=>member.cloudConnector&&member.status==='offline'
 ?'等待连接器领取':stateLabel[member.status]||member.status;
const time=v=>v?new Date(v).toLocaleString():'—';
let motionId=0;
let sceneSignature;
let renderedScopeKey=null;
let snapshot={departments:[],members:[],jobs:[],transfers:[],messages:[],events:[]},selected=null,layout=layoutOffice(snapshot),initialized=false,stale=true,submitting=false,pendingJobRequest=null;
let pendingMeetingRequest=null;
let meetingMarkup='';
const turnLabels={opening:'开场',report:'汇报',discussion:'讨论',minutes:'纪要'};
const meetingStateLabels={active:'进行中',finished:'已结束',interrupted:'已中止'};
const turnStateLabel=value=>value==='succeeded'?'已发言':value==='running'?'发言中':value==='waiting'?'等待':stateLabel[value]??value??'';
let dialogueSignature='',dialogueMeetingId=null,dialogueNodes=new Map(),dialoguePlaceholder=null,dialogueDismissedId=null;
function showOwnerAuth(message=''){
 $('owner-auth').hidden=false;
 $('owner-auth-message').textContent=message;
 document.body.setAttribute('data-office-locked','');
 $('connection').textContent='待授权';
}
async function api(route,body,method){
 if(demo)throw new Error('演示会议仅供查看。');
 if(!secureTransport)throw new Error('云端办公室要求 HTTPS（本机回环 HTTP 仅供测试）。');
 const res=await fetch(route,{method:method||(body===undefined?'GET':'POST'),headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body),cache:'no-store',signal:AbortSignal.timeout(12000)});
 const data=await res.json();
 if(!res.ok){
  if(standalone&&res.status===401){
   token='';
   try{sessionStorage.removeItem('mcc.office.token');}catch{}
   showOwnerAuth('管理令牌未通过验证，请重新输入。');
  }
  throw new Error(res.status===401?'云端未接受当前指挥中心的配对令牌，请检查连接设置。':data.error||'请求失败');
 }
 return data;
}
function notice(message,error=false){$('notice').textContent=message;$('notice').classList.toggle('error',error);}
const memberName=id=>snapshot.members.find(m=>m.id===id)?.name||'—';
const deptName=id=>snapshot.departments.find(d=>d.id===id)?.name||'—';
function memberAccount(member){
 const providerId=String(member?.providerId??'').trim();
 const accountUuid=String(member?.accountUuid??'').trim();
 const legacyUuid=String(member?.museUuid??'').trim();
 const resolvedProvider=providerId||((accountUuid||legacyUuid)?'muse':'');
 const resolvedUuid=accountUuid||(resolvedProvider.toLowerCase()==='muse'?legacyUuid:'');
 return {providerId:resolvedProvider,accountUuid:resolvedUuid};
}
const isHarkMember=member=>memberAccount(member).providerId.toLowerCase()==='hark';
function choices(select,items,placeholder){
 const old=new Set(Array.from(select.selectedOptions,option=>option.value));
 const options=[...(placeholder?[['',placeholder]]:[]),...items];
 if(select.options.length===options.length&&options.every(([value,label],i)=>
  select.options[i].value===value&&select.options[i].textContent===label))return;
 select.replaceChildren(...options.map(([value,label])=>{const el=document.createElement('option');el.value=value;el.textContent=label;return el;}));
 for(const option of select.options)if(old.has(option.value))option.selected=true;
}
function refreshChoices(){
 const deps=snapshot.departments.map(d=>[d.id,d.name]);
 for(const f of ['job-form','member-form'])choices($(f).elements.departmentId,deps,'选择部门');
 choices($('transfer-form').elements.destinationId,deps,'选择目标部门');
 choices($('transfer-form').elements.memberId,snapshot.members.filter(m=>m.role==='employee'&&m.enabled).map(m=>[m.id,m.name]),'选择员工');
 const dept=$('job-form').elements.departmentId.value,planning=$('job-form').elements.mode.value==='manager_plan';
 $('plan-help').hidden=!planning; $('job-form').elements.targetMemberId.required=planning;
 choices($('job-form').elements.targetMemberId,snapshot.members.filter(m=>m.enabled&&!isHarkMember(m)&&m.effectiveDepartmentId===dept&&(!planning||m.role==='manager')).map(m=>[m.id,m.name]),planning?'选择指定经理':'自动分配可用员工');
 const meeting=$('meeting-form').elements;
 choices(meeting.departmentId,deps,'选择部门');
 const attendees=snapshot.members.filter(m=>m.enabled&&!isHarkMember(m)&&m.effectiveDepartmentId===meeting.departmentId.value);
 choices(meeting.chairId,attendees.filter(m=>m.role==='manager').map(m=>[m.id,m.name]),'选择主持经理');
 choices(meeting.participantIds,attendees.filter(m=>m.id!==meeting.chairId.value).map(m=>[m.id,m.name]));
}
function renderMeetings(){
 const status={active:'进行中',finished:'已结束',interrupted:'已中止'};
 const markup=visibleMeetings().slice(0,20).map(meeting=>
  `<div class="entry"><strong>${esc(meeting.title)}</strong><small>${esc(status[meeting.state])} · ${esc(deptName(meeting.departmentId))} · 主持 ${esc(memberName(meeting.chairId))}</small><p>${esc(meeting.agenda)}</p>
  ${meeting.turns.filter(turn=>turn.state!=='waiting').map(turn=>`<div class="meeting-turn"><small>${esc(memberName(turn.memberId))} · ${esc(turnLabels[turn.phase])} · ${esc(stateLabel[turn.state]??turn.state)}</small>${turn.text?`<p>${esc(turn.text)}</p>`:''}</div>`).join('')}</div>`).join('')||'<p>暂无已召开的会议。</p>';
 if(meetingMarkup!==markup){
  $('meetings').innerHTML=markup;
  meetingMarkup=markup;
 }
}
function dialogueMeeting(){
 const meetings=visibleMeetings();
 return meetings.find(m=>m.state==='active')||meetings[0]||null;
}
function visibleMeetings(){
 const meetings=scopedOfficeSnapshot(officeScope()).meetings;
 return Array.isArray(meetings)?meetings:[];
}
function setNodeText(el,value){
 const text=String(value??'');
 if(el.textContent!==text)el.textContent=text;
}
function createDialogueTurnNode(){
 const el=document.createElement('article');
 el.className='dialogue-turn';
 const head=document.createElement('div');
 head.className='dialogue-turn-head';
 const name=document.createElement('strong');
 name.className='dialogue-turn-name';
 const phase=document.createElement('span');
 phase.className='dialogue-turn-phase';
 const state=document.createElement('span');
 state.className='dialogue-turn-state';
 head.append(name,phase,state);
 const text=document.createElement('p');
 text.className='dialogue-turn-text';
 el.append(head,text);
 return {el,name,phase,state,text,current:false,waiting:false};
}
function updateDialogueTurnNode(node,entry){
 setNodeText(node.name,entry.name);
 setNodeText(node.phase,entry.phase);
 if(node.phase.hidden!==!entry.phase)node.phase.hidden=!entry.phase;
 setNodeText(node.state,entry.state);
 setNodeText(node.text,entry.text);
 if(node.current!==entry.current){
  node.current=entry.current;
  node.el.classList.toggle('is-current',entry.current);
  if(entry.current)node.el.setAttribute('aria-current','true');
  else node.el.removeAttribute('aria-current');
 }
 if(node.waiting!==entry.waiting){
  node.waiting=entry.waiting;
  node.text.classList.toggle('is-waiting',entry.waiting);
 }
}
function renderDialogue(){
 const panel=$('stage-dialogue'),log=$('dialogue-log'),meeting=dialogueMeeting(),toggle=$('dialogue-toggle'),cancel=$('dialogue-cancel');
 if(!meeting){
  if(!panel.hidden)panel.hidden=true;
  if(!toggle.hidden)toggle.hidden=true;
  if(!cancel.hidden)cancel.hidden=true;
  if(dialogueMeetingId!==null||dialogueNodes.size){
   log.replaceChildren();
   dialogueNodes.clear();
   dialoguePlaceholder=null;
   dialogueMeetingId=null;
  }
  dialogueSignature='';
  return;
 }
 if(dialogueDismissedId&&dialogueDismissedId!==meeting.id)dialogueDismissedId=null;
 const dismissed=dialogueDismissedId===meeting.id;
 if(panel.hidden!==dismissed)panel.hidden=dismissed;
 if(toggle.hidden!==!dismissed)toggle.hidden=!dismissed;
 const canCancel=!demo&&!stale&&meeting.state==='active'&&snapshot.meetingControls?.cancel===true;
 if(cancel.hidden!==!canCancel)cancel.hidden=!canCancel;
 const turns=Array.isArray(meeting.turns)?meeting.turns:[];
 const title=meeting.title??'';
 const meetingState=meetingStateLabels[meeting.state]??meeting.state??'';
 let liveIndex=-1;
 for(let i=0;i<turns.length;i++)if(turns[i].state==='running'){liveIndex=i;break;}
 if(liveIndex<0)for(let i=0;i<turns.length;i++)if(['queued','leased'].includes(turns[i].state)){liveIndex=i;break;}
 let lastIndex=-1;
 for(let i=turns.length-1;i>=0;i--){
  const turn=turns[i];
  if(String(turn.text??'')!==''||(turn.state&&turn.state!=='waiting')){lastIndex=i;break;}
 }
 const entries=[];
 turns.forEach((turn,index)=>{
  const rawText=String(turn.text??'');
  const state=String(turn.state??'');
  const current=index===liveIndex;
  if(!rawText&&!current&&(!state||state==='waiting'))return;
  const waiting=!rawText;
  let body=rawText;
  if(waiting){
   if(current)body=state==='queued'?'已排队，等待发言结果…':'等待发言结果…';
   else if(state==='failed')body='本轮发言失败，未收到正文。';
   else if(state==='cancelled')body='本轮已取消，未收到正文。';
   else if(state==='interrupted')body='本轮已中止，未收到正文。';
   else body='本轮未收到发言正文。';
  }
  entries.push({
   key:meeting.id+':'+index,
   name:memberName(turn.memberId),
   phase:turnLabels[turn.phase]??String(turn.phase??''),
   state:current&&!rawText?'等待':turnStateLabel(state),
   text:body,
   current,
   waiting,
  });
 });
 let nowLabel='当前',nowName='—',nowPhase='',nowStatus='',nowWaiting=false;
 if(liveIndex>=0){
  const turn=turns[liveIndex],rawText=String(turn.text??'');
  nowName=memberName(turn.memberId);
  nowPhase=turnLabels[turn.phase]??String(turn.phase??'');
  nowStatus=rawText?'发言中':turn.state==='queued'?'已排队，等待发言结果…':'等待发言结果…';
  nowWaiting=!rawText;
 }else if(meeting.state==='active'){
  nowStatus='等待下一位发言…';
  nowWaiting=true;
 }else if(lastIndex>=0){
  const turn=turns[lastIndex];
  nowLabel='最后发言';
  nowName=memberName(turn.memberId);
  nowPhase=turnLabels[turn.phase]??String(turn.phase??'');
  nowStatus=meetingState?meetingState+' · 可回看发言记录':'可回看发言记录';
 }else{
  nowLabel='会议';
  nowName=meetingState||'—';
  nowStatus='可回看发言记录';
 }
 const placeholder=entries.length?'':meeting.state==='active'
  ?'会议已开始，等待首位发言…'
  :meeting.state==='interrupted'?'本场会议已中止，没有可回看的发言正文。'
  :'本场会议没有可回看的发言正文。';
 const signature=JSON.stringify([meeting.id,title,meetingState,nowLabel,nowName,nowPhase,nowStatus,nowWaiting,placeholder,
  entries.map(entry=>[entry.key,entry.name,entry.phase,entry.state,entry.text,entry.current,entry.waiting])]);
 if(signature===dialogueSignature)return;
 const changedMeeting=dialogueMeetingId!==meeting.id;
 const previousTop=log.scrollTop;
 const wasAtBottom=log.scrollHeight-log.scrollTop-log.clientHeight<=16;
 if(changedMeeting){
  log.replaceChildren();
  dialogueNodes.clear();
  dialoguePlaceholder=null;
  dialogueMeetingId=meeting.id;
 }
 setNodeText($('dialogue-title'),title);
 setNodeText($('dialogue-meeting-state'),meetingState);
 $('dialogue-meeting-state').hidden=!meetingState;
 setNodeText($('dialogue-now-label'),nowLabel);
 setNodeText($('dialogue-speaker'),nowName);
 setNodeText($('dialogue-phase'),nowPhase);
 $('dialogue-phase').hidden=!nowPhase;
 setNodeText($('dialogue-status'),nowStatus);
 $('dialogue-now').classList.toggle('is-waiting',nowWaiting);
 const visibleKeys=new Set();
 if(entries.length&&dialoguePlaceholder){
  dialoguePlaceholder.remove();
  dialoguePlaceholder=null;
 }
 entries.forEach((entry,index)=>{
  let node=dialogueNodes.get(entry.key);
  if(!node){
   node=createDialogueTurnNode();
   dialogueNodes.set(entry.key,node);
  }
  visibleKeys.add(entry.key);
  updateDialogueTurnNode(node,entry);
  const current=log.children[index];
  if(current!==node.el)log.insertBefore(node.el,current??null);
 });
 for(const [key,node] of dialogueNodes){
  if(visibleKeys.has(key))continue;
  node.el.remove();
  dialogueNodes.delete(key);
 }
 if(!entries.length){
  if(!dialoguePlaceholder){
   dialoguePlaceholder=document.createElement('p');
   dialoguePlaceholder.className='dialogue-placeholder';
   log.append(dialoguePlaceholder);
  }
  setNodeText(dialoguePlaceholder,placeholder);
 }
 if(changedMeeting||wasAtBottom)log.scrollTop=log.scrollHeight;
 else log.scrollTop=previousTop;
 dialogueSignature=signature;
}
$('dialogue-close').onclick=()=>{
 const meeting=dialogueMeeting();
 if(!meeting)return;
 dialogueDismissedId=meeting.id;
 $('stage-dialogue').hidden=true;
 $('dialogue-toggle').hidden=false;
 $('dialogue-toggle').focus({preventScroll:true});
};
$('dialogue-toggle').onclick=()=>{
 if(!dialogueMeeting())return;
 dialogueDismissedId=null;
 renderDialogue();
 $('dialogue-close').focus({preventScroll:true});
};
$('dialogue-cancel').onclick=()=>{
 const meeting=dialogueMeeting();
 if(demo||stale||!meeting||meeting.state!=='active'||snapshot.meetingControls?.cancel!==true)return;
 if(!confirm('取消后续发言；已领取或正在进行的发言可以继续完成'))return;
 void action(()=>api('/api/office/meetings/'+encodeURIComponent(meeting.id)+'/cancel',{}));
};
function renderSelected(){
 const e=snapshot.members.find(m=>m.id===selected);
 if(!e){$('focus-person').disabled=true;$('selected').innerHTML='<h2>董事长控制台</h2><p>选择员工，查看连接、配属及任务状态。</p>';return;}
 if(demo){
  $('selected').innerHTML=`<h2>${esc(e.name)}</h2><p>${esc(deptName(e.departmentId))}</p><p>${e.status==='busy'?'会议发言中':'会议演示'}</p>`;
  $('focus-person').disabled=false;
  return;
 }
 const jobs=snapshot.jobs.filter(j=>j.assignedMemberId===e.id);
 const latest=jobs[0];
 const account=memberAccount(e);
 $('selected').innerHTML=`<h2>${esc(e.name)}</h2><p>${e.role==='manager'?'部门经理':'员工'} · ${esc(memberStatus(e))}</p><p>所属部门：${esc(deptName(e.departmentId))}<br>当前部门：${esc(deptName(e.effectiveDepartmentId))}<br>最后心跳：${esc(time(e.lastSeen))}</p><p>提供者：${esc(account.providerId||'—')} · 账号 UUID：${esc(account.accountUuid||'—')}</p>${latest?`<h3>最近任务</h3><p>${esc(latest.title)} · ${esc(stateLabel[latest.state])}</p><p>${esc(latest.result||latest.visibleReply||'暂无可见回复')}</p>`:''}<button type="button" data-token-member="${esc(e.id)}">轮换执行令牌</button> <button type="button" data-toggle-member="${esc(e.id)}">${e.enabled?'停用':'启用'}</button>`;
 $('selected').querySelector('[data-token-member]')?.addEventListener('click',()=>{if(confirm('轮换令牌会使旧执行端失效。确定继续？'))void action(async()=>showToken(await api('/api/office/members/'+encodeURIComponent(e.id)+'/token',{})));});
 $('selected').querySelector('[data-toggle-member]')?.addEventListener('click',()=>{if(confirm(e.enabled?'确认停用该账号的云端执行？':'确认启用该账号？'))void action(()=>api('/api/office/members/'+encodeURIComponent(e.id)+'/enabled',{enabled:!e.enabled}));});
 $('focus-person').disabled=!layout.people.some(p=>p.id===selected);
}
function selectEmployee(id){selected=id;renderSelected();renderPeople();const e=snapshot.members.find(m=>m.id===id);if(e){$('job-form').elements.mode.value='task';$('job-form').elements.departmentId.value=e.effectiveDepartmentId;refreshChoices();$('job-form').elements.targetMemberId.value=isHarkMember(e)?'':e.id;}draw();}
function openEmployeeAccount(id){
 const member=snapshot.members.find(m=>m.id===id);
 if(!member)return;
 selectEmployee(id);
 if(demo)return;
 if(!officeParentOrigin||!window.parent||window.parent===window){
  notice('已选择成员详情；当前页面未在已识别的叠号桌面中（独立浏览器或来源不可信），无法打开该成员的绑定账号。',true);
  return;
 }
 const account=memberAccount(member);
 if(!account.providerId||!account.accountUuid){
  notice('已选择成员详情；该成员缺少可识别的提供者或账号绑定，未打开账号。',true);
  return;
 }
 try{
  window.parent.postMessage({type:'mcc:open-account',providerId:account.providerId,accountUuid:account.accountUuid},officeParentOrigin);
  notice('已向叠号桌面请求打开该成员精确绑定的账号。');
 }catch{
  notice('已选择成员详情；无法连接叠号桌面，未打开绑定账号。',true);
 }
}
function renderPeople(){
 const container=$('people');
 const members=scopedOfficeSnapshot(officeScope()).members||[];
 const existing=new Map(Array.from(container.children,b=>[b.dataset.memberId,b]));
 members.forEach((employee,index)=>{
  let button=existing.get(employee.id);
  if(!button){
   button=document.createElement('button');
   button.type='button';
   button.dataset.memberId=employee.id;
   button.onclick=()=>selectEmployee(employee.id);
  }
  existing.delete(employee.id);
  const text=employee.name+' · '+memberStatus(employee);
  if(button.textContent!==text)button.textContent=text;
  button.setAttribute('aria-pressed',String(employee.id===selected));
  const current=container.children[index];
  if(current!==button)container.insertBefore(button,current??null);
 });
 for(const button of existing.values())button.remove();
}
function render(){
 const metrics=demo?[[snapshot.departments.length,'演示部门'],[snapshot.members.length,'演示员工'],
  [snapshot.meetings[0].turns.filter(turn=>turn.state==='succeeded').length,'已记录发言'],
  [snapshot.meetings.filter(m=>m.state==='active').length,'进行中会议']]:
  [[snapshot.departments.length,'部门'],[snapshot.members.length,'已绑定账号'],
   [snapshot.members.filter(m=>m.available).length,'确认可用'],
 [snapshot.jobs.filter(j=>['leased','running','uncertain','queued'].includes(j.state)).length,'未完结任务']];
 $('metrics').innerHTML=metrics.map(([n,label])=>`<div class="metric"><strong>${n}</strong><small>${label}</small></div>`).join('');
 const scope=officeScope(),scopeKey=JSON.stringify(scope),officeSnapshot=scopedOfficeSnapshot(scope);
 if(selected&&!officeSnapshot.members.some(m=>m.id===selected))selected=null;
 renderOrg();
 renderPeople();renderSelected();refreshChoices();
 renderMeetings();
 renderDialogue();
 $('jobs').innerHTML=snapshot.jobs.slice(0,60).map(j=>`<div class="entry"><strong>${esc(j.title)}</strong><small>${esc(deptName(j.departmentId))} · ${esc(stateLabel[j.state])}${j.mode==='manager_plan'?' · 经理规划'+(j.planStatus==='applied'?' / 已执行':j.planStatus==='rejected'?' / 整批拒绝':''):''} · ${esc(memberName(j.assignedMemberId||j.targetMemberId))}</small>${j.result||j.visibleReply?`<p>${esc((j.result||j.visibleReply).slice(0,500))}</p>`:''}${j.state==='queued'?`<button data-job-action="cancel" data-id="${esc(j.id)}">取消排队</button>`:j.state==='uncertain'?`<button class="danger" data-job-action="reconcile" data-id="${esc(j.id)}">核实停止后关闭</button>`:''}</div>`).join('')||'<p>暂无云端任务。</p>';
 $('jobs').querySelectorAll('[data-job-action]').forEach(b=>b.onclick=()=>{if(b.dataset.jobAction==='reconcile'){if(!confirm('仅在线下确认执行端及实际 Muse 任务均已停止后，才可关闭不确定任务。确定已核实？'))return;void action(()=>api('/api/office/jobs/'+encodeURIComponent(b.dataset.id)+'/reconcile',{confirmStopped:true,state:'cancelled'}));}else void action(()=>api('/api/office/jobs/'+encodeURIComponent(b.dataset.id)+'/cancel',{}));});
 $('transfers').innerHTML=snapshot.transfers.map(t=>`<div class="entry"><strong>${esc(memberName(t.member_id))} · ${esc(stateLabel[t.state])}</strong><small>${esc(deptName(t.source_id))} → ${esc(deptName(t.destination_id))} · ${esc(time(t.expires_at))}</small>${t.state==='requested'?`<button data-decision="approve" data-id="${esc(t.id)}">批准</button><button data-decision="deny" data-id="${esc(t.id)}">拒绝</button>`:t.state==='active'?`<button data-decision="return" data-id="${esc(t.id)}">归还</button>`:''}</div>`).join('')||'<p>暂无借调记录。</p>';
 $('transfers').querySelectorAll('[data-decision]').forEach(b=>b.onclick=()=>void action(()=>api('/api/office/transfers/'+encodeURIComponent(b.dataset.id)+'/decision',{decision:b.dataset.decision})));
 $('messages').innerHTML=(snapshot.messages||[]).map(m=>`<div class="entry"><strong>${esc(memberName(m.sender_id))} → ${esc(memberName(m.recipient_id))}</strong><small>${esc(time(m.created_at))}</small><p>${esc(m.content)}</p></div>`).join('')||'<p>暂无实际经理交流。</p>';
 $('events').innerHTML=snapshot.events.slice(0,30).map(e=>`<div class="entry"><small>${esc(time(e.ts))}</small> · ${esc(e.kind)} · ${esc(e.actor==='owner'?'董事长':e.actor==='scheduler'?'调度器':memberName(e.actor))}</div>`).join('');
 const activeMeeting=(officeSnapshot.meetings||[]).find(m=>m.state==='active'&&m.turns.some(t=>t.jobId));
 const includeLobby=!scope||Boolean(activeMeeting)||officeSnapshot.departments.length===0;
 const signature=JSON.stringify([scopeKey,includeLobby,activeMeeting?.id||null,
  officeSnapshot.departments.map(d=>[d.id,d.name]),
  officeSnapshot.members.map(m=>[m.id,m.name,m.role,m.status,m.effectiveDepartmentId]),
  activeMeeting?activeMeeting.turns.map(t=>[t.jobId,t.memberId,t.state,t.phase]):null]);
 if(signature===sceneSignature){draw();return;}
 const scopeChanged=scopeKey!==renderedScopeKey||includeLobby!==layout.includeLobby;
 sceneSignature=signature;
  renderedScopeKey=scopeKey;
 const geometry=layoutOffice(officeSnapshot,{lobby:includeLobby}),previous=layout,animation=++motionId;
 $('focus-meeting').disabled=!includeLobby;
 const oldPositions=new Map(previous.people.map(p=>[p.id,p]));
 const moved=geometry.people.some(p=>{
  const old=oldPositions.get(p.id);
  return old&&((old.avatarX??old.x+.5)!==(p.avatarX??p.x+.5)||(old.avatarZ??old.z+.9)!==(p.avatarZ??p.z+.9));
 });
 if(!initialized||scopeChanged||(cameraAutomatic&&geometry.extent!==layout.extent)){
  fitCamera(geometry);
  initialized=true;
  cameraAutomatic=true;
 }
 if(!moved||reducedMotion.matches){layout=geometry;draw();}
 else {
  const start=performance.now();let last=0;
  const frame=now=>{if(animation!==motionId)return;const progress=Math.min(1,(now-start)/900);
    if(progress===1||now-last>65){layout=transitionOffice(previous,geometry,progress);draw();last=now;}
    if(progress<1)requestAnimationFrame(frame);
  };requestAnimationFrame(frame);
 }
}
let refreshVersion=0;
async function refresh(){
 if(standalone&&!token)return;
 const version=++refreshVersion;
 try{
  const next=await api('/api/office/snapshot');
  if(version!==refreshVersion)return;
  snapshot=next;stale=false;
  if(standalone){
   $('owner-auth').hidden=true;
   document.body.removeAttribute('data-office-locked');
  }
  const online=snapshot.scheduler.running&&snapshot.scheduler.health==='ok';
  $('connection').textContent=online?'云端调度在线':'调度维护异常';
  $('connection').classList.toggle('error',!online);
  render();
 }catch(e){
 if(version!==refreshVersion)return;
 stale=true;
 renderOrg();
 renderDialogue();
 $('connection').textContent=standalone&&!token?'待授权':'连接失败 / 状态过期';
  $('connection').classList.add('error');
  notice(e.message,true);
 }
}
async function action(fn){if(demo||submitting||stale)return;submitting=true;try{await fn();notice('操作已确认');await refresh();}catch(e){notice(e.message,true);}finally{submitting=false;}}
function fields(form){return Object.fromEntries(new FormData(form));}
function showToken(r){$('worker-token').value=r.workerToken;$('token-panel').hidden=false;}
$('clear-token').onclick=()=>{$('worker-token').value='';$('token-panel').hidden=true;};
let orgSelection=null,orgUiReady=false,orgOverviewMarkup='',orgDetailMarkup='';
function officeScope(){
 if(!orgSelection)return null;
 if(orgSelection.type==='company')return {type:'company',id:orgSelection.id};
 if(orgSelection.type==='department')return {type:'department',id:orgSelection.id};
 if(orgSelection.type==='direct')return {type:'direct'};
 // The talent market is shown on its own; it never becomes an office room or desk.
 return null;
}
function scopedOfficeSnapshot(scope){
 if(!scope)return snapshot;
 const model=orgModel(),allowed=new Set();
 if(scope.type==='department'){
  if(model.departments.some(d=>d.id===scope.id))allowed.add(scope.id);
 }else if(scope.type==='company'){
  for(const department of model.departments)if(department.companyId===scope.id)allowed.add(department.id);
 }else if(scope.type==='direct'){
  for(const department of model.departments)if(!department.companyId)allowed.add(department.id);
 }
 const departments=(snapshot.departments||[]).filter(d=>allowed.has(d.id));
 const members=(snapshot.members||[]).filter(m=>allowed.has(m.effectiveDepartmentId));
 const meetings=(snapshot.meetings||[]).filter(m=>allowed.has(m.departmentId));
 return {...snapshot,departments,members,meetings};
}
function orgStats(model,departments){
 if(departments.length&&departments.every(d=>d.stats))return aggregateOrgStats(departments.map(d=>d.stats));
 const ids=new Set(departments.map(d=>d.id));
 const people=model.members.filter(m=>ids.has(m.effectiveDepartmentId)||ids.has(m.departmentId));
 const busy=people.filter(m=>m.status==='busy').length;
 const online=people.filter(m=>['ready','busy'].includes(m.status)).length;
 const connector=people.filter(m=>m.cloudConnector).length;
 const openJobs=(snapshot.jobs||[]).filter(j=>ids.has(j.departmentId)&&['queued','leased','running','uncertain'].includes(j.state)).length;
 const activeMeetings=(snapshot.meetings||[]).filter(m=>m.state==='active'&&ids.has(m.departmentId)).length;
 return {people:people.length,online,busy,connector,openJobs,activeMeetings};
}
function orgModel(){
 const companies=Array.isArray(snapshot.companies)?snapshot.companies.filter(c=>c&&c.id&&c.name):[];
 const departments=Array.isArray(snapshot.departments)?snapshot.departments.filter(d=>d&&d.id):[];
 const members=Array.isArray(snapshot.members)?snapshot.members:[];
 const talentPool=Array.isArray(snapshot.talentPool)?snapshot.talentPool.filter(m=>m&&m.id):[];
 if(demo){
  const demoCompanies=[
   {id:'demo-brand-a',name:'演示品牌 A（虚构）'},
   {id:'demo-brand-b',name:'演示品牌 B（虚构）'},
   {id:'demo-brand-c',name:'演示品牌 C（虚构）'},
  ];
  const demoMap={product:'demo-brand-a',engineering:'demo-brand-b'};
  return {companies:demoCompanies,departments:departments.map(d=>({...d,companyId:demoMap[d.id]??null})),members,talentPool:[]};
 }
 const ids=new Set(companies.map(c=>c.id));
 return {companies,members,talentPool,
  departments:departments.map(d=>{
   const companyId=d.companyId??null;
   return {...d,companyId:companyId&&ids.has(companyId)?companyId:null};
  })};
}
function orgResolve(model){
 if(!orgSelection)return null;
 if(orgSelection.type==='company'){
  const company=model.companies.find(c=>c.id===orgSelection.id);
  return company?{type:'company',company}:null;
 }
 if(orgSelection.type==='department'){
  const department=model.departments.find(d=>d.id===orgSelection.id);
  return department?{type:'department',department}:null;
 }
 if(orgSelection.type==='direct'){
  const departments=model.departments.filter(d=>!d.companyId);
  return departments.length?{type:'direct',departments}:null;
 }
 if(orgSelection.type==='talentPool')return {type:'talentPool'};
 return null;
}
function orgDeptRow(model,department,canManage){
 const heads=orgDepartmentHeads(model,department).map(orgPersonName).filter(Boolean);
 return orgDeptRowMarkup({
  department,
  companyName:orgCompanyName(model,department),
  stats:orgStats(model,[department]),
  canManage,
  companies:model.companies,
  headName:heads.join('、'),
  esc,
 });
}
function orgReturnCandidates(model){
 const live=new Set(['queued','leased','running','uncertain']);
 const inActiveMeeting=new Set();
 for(const meeting of snapshot.meetings||[])if(meeting.state==='active')for(const turn of meeting.turns||[])inActiveMeeting.add(turn.memberId);
 return model.members.filter(m=>{
  if(memberAccount(m).providerId.toLowerCase()!=='muse')return false;
  if((snapshot.jobs||[]).some(j=>live.has(j.state)&&(j.assignedMemberId===m.id||j.targetMemberId===m.id)))return false;
  if((snapshot.transfers||[]).some(t=>t.member_id===m.id&&['requested','active'].includes(t.state)))return false;
  return !inActiveMeeting.has(m.id);
 });
}
function ensureOrgUi(){
 if(orgUiReady)return;
 const metrics=$('metrics');
 if(!metrics||!metrics.parentNode)return;
 const section=document.createElement('section');
 section.id='org';section.className='organization';section.setAttribute('aria-label','集团组织与人才市场');
 section.innerHTML=`<div class="org-head"><div><h2>集团组织</h2><p id="org-summary" class="help"></p></div><button type="button" id="org-home" data-org-home disabled>集团总览</button></div>
<div id="org-overview" class="org-grid"></div>
<div id="org-detail" class="org-detail" hidden>
 <div id="org-detail-head"></div>
 <div id="org-detail-members" class="entries"></div>
 <p id="org-pool-note" class="help" hidden>人才招聘市场只容纳未分配的 Muse。未分配成员不参与普通派单、借调或会议，也不具备普通部门经理权限。</p>
 <form id="org-hire-form" hidden>
  <h3>从人才市场雇佣</h3>
  <label>目标部门<select name="departmentId" required></select></label>
  <label>待聘 Muse<select name="memberId" required></select></label>
  <button type="submit">雇佣到所选部门</button>
  <p class="help">雇佣会原子更新所属部门并保留原 Token 与账号 UUID；不会签发新 Token。</p>
 </form>
</div>
<div id="org-actions" class="org-actions" hidden>
 <article><h3>新建子公司</h3><form id="org-company-form"><label>子公司名称<input name="name" required maxlength="80" placeholder="由您配置的真实品牌名称"></label><button type="submit">创建子公司</button></form></article>
 <article><h3>登记待聘 Muse</h3><form id="org-talent-form"><label>显示名称<input name="name" required maxlength="80"></label><label>Muse 账号 UUID<input name="accountUuid" required maxlength="36" placeholder="真实 Muse 账号 UUID"></label><label>身份<select name="role"><option value="employee">员工</option><option value="manager">经理</option></select></label><button type="submit">登记到人才市场并签发 Worker Token</button><p class="help">仅登记未分配的 Muse；经理身份在被雇佣前没有部门权限。Token 沿用现有的一次显示面板，不写入快照。</p></form></article>
 <article><h3>闲置成员退回人才市场</h3><form id="org-return-form"><label>Muse 成员<select name="memberId" required></select></label><button type="submit">退回人才市场</button><p id="org-return-help" class="help">只列出当前无未完成任务、借调或活跃会议的 Muse 成员。</p></form></article>
</div>`;
 metrics.insertAdjacentElement('afterend',section);
 orgUiReady=true;
 const departmentForm=$('department-form');
 if(departmentForm&&!departmentForm.elements.companyId){
  const label=document.createElement('label');
  label.append('归属公司');
  const select=document.createElement('select');
  select.name='companyId';
  label.append(select);
  const button=departmentForm.querySelector('button');
  if(button)departmentForm.insertBefore(label,button);else departmentForm.append(label);
 }
 $('org-company-form').onsubmit=e=>{
  e.preventDefault();
  const form=e.currentTarget,f=fields(form),name=String(f.name??'').trim();
  if(!name)return;
  void action(async()=>{await api('/api/office/companies',{name});form.reset();});
 };
 $('org-talent-form').onsubmit=e=>{
  e.preventDefault();
  const form=e.currentTarget,f=fields(form),name=String(f.name??'').trim(),accountUuid=String(f.accountUuid??'').trim();
  if(!name||!accountUuid)return;
  void action(async()=>{
   const result=await api('/api/office/talent-pool/members',{name,providerId:'muse',accountUuid,museUuid:accountUuid,role:f.role==='manager'?'manager':'employee'});
   showToken(result);
   form.reset();
  });
 };
 $('org-return-form').onsubmit=e=>{
  e.preventDefault();
  const form=e.currentTarget,f=fields(form);
  if(!f.memberId)return;
  if(!confirm('确认将该成员退回人才市场？其历史任务与审计会保留，原 Token 与账号 UUID 不变。'))return;
  void action(()=>api('/api/office/members/'+encodeURIComponent(f.memberId)+'/return',{}));
 };
 $('org-hire-form').onsubmit=e=>{
  e.preventDefault();
  const form=e.currentTarget,f=fields(form);
  if(!f.memberId||!f.departmentId)return;
  void action(()=>api('/api/office/talent-pool/members/'+encodeURIComponent(f.memberId)+'/hire',{departmentId:f.departmentId}));
 };
 section.addEventListener('click',e=>{
  const memberButton=e.target.closest('[data-org-member]');
  if(memberButton){openEmployeeAccount(memberButton.dataset.orgMember);return;}
  const save=e.target.closest('[data-org-save-owner]');
  if(save){
   const wrap=save.closest('[data-org-owner]'),select=wrap?.querySelector('[data-org-company-select]');
   if(!wrap||!select)return;
   const departmentId=wrap.dataset.orgOwner,companyId=select.value||null;
   void action(()=>api('/api/office/departments/'+encodeURIComponent(departmentId),{companyId},'PATCH'));
   return;
  }
  const open=e.target.closest('#org-home,[data-org-open-department],[data-org-open-company],[data-org-open-direct],[data-org-open-pool]');
  if(!open)return;
  if(open.id==='org-home'||open.hasAttribute('data-org-home'))orgSelection=null;
  else if(open.dataset.orgOpenDepartment)orgSelection={type:'department',id:open.dataset.orgOpenDepartment};
  else if(open.dataset.orgOpenCompany)orgSelection={type:'company',id:open.dataset.orgOpenCompany};
  else if(open.hasAttribute('data-org-open-direct'))orgSelection={type:'direct'};
  else if(open.hasAttribute('data-org-open-pool'))orgSelection={type:'talentPool'};
  render();
 });
}
function refreshOrgChoices(model,selection,{canManageCompanies=false,canManageTalent=false,supportsCompanies=false}={}){
 const companySelect=$('department-form')?.elements?.companyId;
 if(companySelect){
  if(supportsCompanies)choices(companySelect,[['','集团直属（不归属子公司）'],...model.companies.map(c=>[c.id,c.name])],null);
  else choices(companySelect,[['','集团直属']],null);
 }
 const hire=$('org-hire-form');
 if(hire){
  if(canManageTalent){
   const hireable=model.talentPool.filter(m=>m.enabled!==false);
   choices(hire.elements.departmentId,model.departments.map(d=>[d.id,orgCompanyName(model,d)+' / '+d.name]),'选择目标部门');
   choices(hire.elements.memberId,hireable.map(m=>[m.id,m.name+' · '+(stateLabel[m.status]||m.status||'')]),'选择待聘 Muse');
   const submit=hire.querySelector('button[type="submit"]');
   if(submit)submit.disabled=!hireable.length;
  }else{
   choices(hire.elements.departmentId,[],'选择目标部门');
   choices(hire.elements.memberId,[],'选择待聘 Muse');
   const submit=hire.querySelector('button[type="submit"]');
   if(submit)submit.disabled=true;
  }
 }
 const returnForm=$('org-return-form');
 if(returnForm){
  if(canManageTalent){
   const eligible=orgReturnCandidates(model);
   choices(returnForm.elements.memberId,eligible.map(m=>[m.id,m.name+' · '+deptName(m.departmentId)]),'选择闲置 Muse 成员');
   const submit=returnForm.querySelector('button[type="submit"]');
   if(submit)submit.disabled=!eligible.length;
   const help=$('org-return-help');
   if(help)help.textContent=eligible.length?'只列出当前无未完成任务、借调或活跃会议的 Muse 成员。':'当前没有可退回的闲置 Muse（需无未完成任务、借调或活跃会议）。';
  }else{
   choices(returnForm.elements.memberId,[],'选择闲置 Muse 成员');
   const submit=returnForm.querySelector('button[type="submit"]');
   if(submit)submit.disabled=true;
  }
 }
}
function renderOrg(){
 if(!orgUiReady)return;
 const model=orgModel();
 const supportsCompanies=Array.isArray(snapshot.companies);
 const supportsTalentPool=demo||Array.isArray(snapshot.talentPool);
 let selected=orgResolve(model);
 if(orgSelection&&!selected)orgSelection=null;
 if(selected&&selected.type==='talentPool'&&!supportsTalentPool){orgSelection=null;selected=null;}
 const canManage=!demo&&!stale;
 const canManageCompanies=canManage&&supportsCompanies;
 const canManageTalent=canManage&&supportsTalentPool;
 const overview=$('org-overview'),detail=$('org-detail');
 const direct=model.departments.filter(d=>!d.companyId);
 const summary=demo?'演示模式：以下三家品牌与部门均为虚构，仅用于查看。'
  :supportsCompanies
   ?`${model.companies.length} 家子公司 · ${direct.length} 个集团直属部门${supportsTalentPool?` · ${model.talentPool.length} 位待聘 Muse`:''}`
   :`${direct.length} 个集团直属部门${supportsTalentPool?` · ${model.talentPool.length} 位待聘 Muse`:''}`;
 $('org-summary').textContent=summary;
 $('org-home').disabled=!orgSelection;
 const orgSection=$('org');
 if(orgSection)orgSection.dataset.orgScope=!orgSelection?'overview':`${orgSelection.type}${orgSelection.id?':'+orgSelection.id:''}`;
 const actions=$('org-actions');
 if(actions){
  actions.hidden=!(canManageCompanies||canManageTalent);
  $('org-company-form')?.closest('article')?.toggleAttribute('hidden',!canManageCompanies);
  $('org-talent-form')?.closest('article')?.toggleAttribute('hidden',!canManageTalent);
  $('org-return-form')?.closest('article')?.toggleAttribute('hidden',!canManageTalent);
 }
 const companySelect=$('department-form')?.elements?.companyId;
 const companyLabel=companySelect?.closest('label');
 if(companyLabel)companyLabel.hidden=!canManageCompanies;
 if(!selected){
  overview.hidden=false;detail.hidden=true;
  const companyCards=model.companies.map(company=>{
   const departments=model.departments.filter(d=>d.companyId===company.id);
   const stats=orgStats(model,departments);
   const manager=company.manager?.name?`公司经理：${esc(company.manager.name)}`:'公司经理：未指定';
   return `<article class="org-card"><button type="button" class="org-card-title" data-org-open-company="${esc(company.id)}">${esc(company.name)}</button><small class="org-manager">${manager}</small><small>${departments.length} 个部门 · ${orgStatsText(stats)}</small><div class="org-dept-list">${departments.map(d=>orgDeptRow(model,d,canManageCompanies)).join('')||'<p class="help">该子公司暂无部门。</p>'}</div></article>`;
  }).join('');
  const directCard=`<article class="org-card"><button type="button" class="org-card-title" data-org-open-direct ${direct.length?'':'disabled'}>集团直属</button><small>${direct.length} 个部门 · ${orgStatsText(orgStats(model,direct))} · 不归属任何子公司</small><div class="org-dept-list">${direct.map(d=>orgDeptRow(model,d,canManageCompanies)).join('')||'<p class="help">暂无集团直属部门。</p>'}</div></article>`;
  const poolCard=supportsTalentPool?`<article class="org-card org-pool"><button type="button" class="org-card-title" data-org-open-pool>人才招聘市场</button><small>${model.talentPool.length} 位未分配 Muse · 不参与普通派单</small><p class="help">未分配成员不参与普通派单、借调或会议，也不具备部门经理权限。</p></article>`:'';
  const markup=companyCards+directCard+poolCard;
  if(markup!==orgOverviewMarkup){overview.innerHTML=markup;orgOverviewMarkup=markup;}
  detail.hidden=true;
 }else{
  overview.hidden=true;detail.hidden=false;
  let head='',members='';
  if(selected.type==='company'){
   const company=selected.company,departments=model.departments.filter(d=>d.companyId===company.id);
   head=`<h3>${esc(company.name)}</h3><p>品牌子公司 · ${departments.length} 个部门 · ${orgStatsText(orgStats(model,departments))}</p>`;
   members=`<div class="org-dept-list">${departments.map(d=>orgDeptRow(model,d,canManageCompanies)).join('')||'<p class="help">该子公司暂无部门。</p>'}</div>`;
  }else if(selected.type==='direct'){
   head=`<h3>集团直属部门</h3><p>不归属任何子公司 · ${selected.departments.length} 个部门 · ${orgStatsText(orgStats(model,selected.departments))}</p>`;
   members=`<div class="org-dept-list">${selected.departments.map(d=>orgDeptRow(model,d,canManageCompanies)).join('')}</div>`;
  }else if(selected.type==='department'){
   const department=selected.department;
   const people=model.members.filter(m=>m.effectiveDepartmentId===department.id||m.departmentId===department.id);
   const companyManagerId=model.companies.find(c=>c.id===department.companyId)?.manager?.id??null;
   head=`<h3>${esc(department.name)}</h3><p>${esc(orgCompanyName(model,department))} · ${orgStatsText(orgStats(model,[department]))}</p>`;
   members=people.map(m=>{
    const role=orgMemberRoleLabel(m,{departmentId:department.id,companyManagerId});
    const home=m.departmentId===department.id?'':' · 来自 '+esc(deptName(m.departmentId));
    return `<div class="entry org-person"><strong>${esc(m.name)}</strong><small>${role} · ${esc(memberStatus(m))} · ${m.enabled?'已启用':'已停用'}${home}</small><button type="button" data-org-member="${esc(m.id)}">查看成员 / 打开绑定账号</button></div>`;
   }).join('')||'<p class="help">该部门暂无成员。</p>';
  }else if(selected.type==='talentPool'){
   head=`<h3>人才招聘市场</h3><p>未分配 Muse · ${model.talentPool.length} 位 · 不参与普通部门派单</p>`;
   members=model.talentPool.map(m=>{
    const role=m.role==='manager'?'经理身份（未分配无经理权限）':'员工';
    return `<div class="entry org-person"><strong>${esc(m.name)}</strong><small>${role} · ${esc(stateLabel[m.status]||m.status||'未知')} · ${esc(m.providerId||'muse')}${m.enabled===false?' · 已停用（不可雇佣）':''}</small></div>`;
   }).join('')||'<p class="help">暂无未分配的 Muse。</p>';
  }
  const markup=head+'\u0000'+members;
  if(markup!==orgDetailMarkup){
   orgDetailMarkup=markup;
   $('org-detail-head').innerHTML=head;
   $('org-detail-members').innerHTML=members;
  }
  $('org-pool-note').hidden=selected.type!=='talentPool';
  const hire=$('org-hire-form');
  if(hire)hire.hidden=!(canManageTalent&&selected.type==='talentPool');
 }
 refreshOrgChoices(model,selected,{canManageCompanies,canManageTalent,supportsCompanies});
}
ensureOrgUi();
$('department-form').onsubmit=e=>{e.preventDefault();const f=fields(e.currentTarget);void action(async()=>{await api('/api/office/departments',{name:f.name,maxOpenTasks:Number(f.maxOpenTasks),companyId:f.companyId||null});e.target.reset();});};
$('member-form').onsubmit=e=>{
 e.preventDefault();
 const form=e.currentTarget,f=fields(form),providerId=f.providerId==='hark'?'hark':'muse',accountUuid=String(f.accountUuid??'').trim();
 const body={providerId,accountUuid,name:f.name,departmentId:f.departmentId,role:f.role};
 if(providerId==='muse')body.museUuid=accountUuid;
 void action(async()=>{showToken(await api('/api/office/members',body));form.reset();});
};
$('job-form').elements.departmentId.onchange=refreshChoices;
$('job-form').elements.mode.onchange=refreshChoices;
$('job-form').onsubmit=e=>{e.preventDefault();const form=e.currentTarget,f=fields(form),body={...f,priority:Number(f.priority),targetMemberId:f.targetMemberId||null};
 if(body.mode==='manager_plan'&&!confirm('确认授权该经理围绕本次目标派单、申请借调、协商和召开一次部门会议？'))return;
 const signature=JSON.stringify(body);
 if(!pendingJobRequest||pendingJobRequest.signature!==signature)pendingJobRequest={signature,id:crypto.randomUUID()};
 void action(async()=>{await api('/api/office/jobs',{...body,requestId:pendingJobRequest.id});pendingJobRequest=null;form.elements.title.value='';form.elements.prompt.value='';});
};
$('transfer-form').onsubmit=e=>{e.preventDefault();const f=fields(e.currentTarget);void action(()=>api('/api/office/transfers',{...f,durationMinutes:Number(f.durationMinutes)}));};
$('meeting-form').elements.departmentId.onchange=refreshChoices;
$('meeting-form').elements.chairId.onchange=refreshChoices;
$('meeting-form').onsubmit=e=>{
 e.preventDefault();
 const form=e.currentTarget, f=fields(form);
 const participantIds=new FormData(form).getAll('participantIds');
 if(participantIds.length>4){notice('一次会议最多邀请四位同事。',true);return;}
 const body={departmentId:f.departmentId,chairId:f.chairId,title:f.title,agenda:f.agenda,participantIds};
 const signature=JSON.stringify(body);
 if(!pendingMeetingRequest||pendingMeetingRequest.signature!==signature)pendingMeetingRequest={signature,id:crypto.randomUUID()};
 void action(async()=>{
  await api('/api/office/meetings',{...body,requestId:pendingMeetingRequest.id});
  pendingMeetingRequest=null;
  form.elements.title.value='';
  form.elements.agenda.value='';
 });
};
const canvas=$('world'), scene=$('scene'), labels=$('labels');
let officeScene=null,projected=[],projectedRooms=[],animationTimer;
const reducedMotion=matchMedia('(prefers-reduced-motion: reduce)');
const worldLabels=new Map(),worldMarkers=new Map();
let activeLabelKey=null,touchLabelTimer=0;
const camera={yaw:.55,pitch:.60,distance:40,target:[0,0,0]};
let cameraAutomatic=true;
function fitCamera(geometry){
 camera.yaw=.55;
 camera.pitch=geometry.includeLobby===false?.50:.60;
 camera.target=[...geometry.center];
 camera.distance=fitCameraDistance(geometry,{...camera,distance:geometry.extent*2},scene.clientWidth,scene.clientHeight,.88);
}
function resetCamera(){cameraAutomatic=true;fitCamera(layout);draw();}
$('focus-meeting').onclick=()=>{
 if(!layout.includeLobby)return;
 cameraAutomatic=false;
 Object.assign(camera,{target:[0,1,-5.7],yaw:.22,pitch:.48,distance:12});
 draw();
};
$('focus-person').onclick=()=>{
 const person=layout.people.find(p=>p.id===selected);
 if(!person)return;
 cameraAutomatic=false;
 const x=person.avatarX??person.x+.5,z=person.avatarZ??person.z+.9;
 const yaw=person.meeting?Math.atan2(-x,-5.7-z):Math.PI-.7;
 Object.assign(camera,{target:[x,.96,z],yaw,pitch:.30,distance:4.4});
 draw();
};
async function initGL(){
 try{
  const {createOfficeScene}=await import('./office-scene.js');
  officeScene=createOfficeScene(canvas,draw);
  $('fallback').hidden=true;
  draw();
 }catch(error){console.warn('Could not initialize the 3D office',error);$('fallback').hidden=false;}
}
function drawModels(){
 if(!officeScene||document.hidden)return;
 const bounds=scene.getBoundingClientRect();
 if(bounds.bottom<0||bounds.top>window.innerHeight)return;
 officeScene.draw(layout,camera,Math.max(1,scene.clientWidth),Math.max(1,scene.clientHeight),
  Math.min(1.5,window.devicePixelRatio||1),performance.now(),reducedMotion.matches,
  {overview:officeScope()===null,selected,maxAvatars:16,overviewCap:6});
}
function syncAnimation(){
 clearInterval(animationTimer);
 if(!document.hidden&&!reducedMotion.matches)animationTimer=setInterval(drawModels,1000/24);
 draw();
}
function draw(){
 if(!officeScene)return;
 drawModels();
 const width=Math.max(1,scene.clientWidth),height=Math.max(1,scene.clientHeight);
 const matrix=cameraMatrix(camera,width,height);
 projected=[];
 projectedRooms=[];
 const visibleLabels=new Set(),visibleMarkers=new Set();
 const add=(key,point,text,sub,kind,id)=>{
  const p=project(matrix,point,width,height);
  if(!p)return;
  visibleLabels.add(key);
  if(kind==='room'){
   let marker=worldMarkers.get(key);
   if(!marker){
    marker=document.createElement('span');
    marker.className='world-marker';
    marker.setAttribute('aria-hidden','true');
    labels.append(marker);
    worldMarkers.set(key,marker);
   }
   visibleMarkers.add(key);
   marker.style.left=p.x+'px';
   marker.style.top=p.y+'px';
   marker.classList.toggle('is-active',key===activeLabelKey);
   projectedRooms.push({...p,id:key});
  }
  let label=worldLabels.get(key);
  if(!label){
   const el=document.createElement(id?'button':'div');
   if(id){el.type='button';el.onclick=()=>openEmployeeAccount(id);}
   const title=document.createElement('span');
   const speech=document.createTextNode('');
   el.append(title,speech);
   labels.append(el);
   label={el,title,speech};
   worldLabels.set(key,label);
  }
  const {el,title,speech}=label;
  el.className='world-label '+kind+(id===selected?' selected':'');
  el.classList.toggle('is-visible',key===activeLabelKey);
  if(id)el.setAttribute('aria-pressed',String(id===selected));
  el.style.left=p.x+'px';
  el.style.top=p.y+'px';
  if(title.textContent!==text)title.textContent=text;
  if(speech.data!==sub)speech.data=sub;
  if(id)projected.push({...p,id});
 };
 const meeting=scopedOfficeSnapshot(officeScope()).meetings?.find(m=>m.state==='active'&&m.turns.some(t=>t.jobId));
 if(layout.includeLobby!==false)add('lobby',[0,2.8,-7],meeting?.title||'会议室','','room');
 for(const room of layout.rooms)add('room:'+room.id,[room.x,2.6,room.z-room.depth/2],room.name,`${layout.people.filter(p=>p.roomId===room.id).length} 人`,'room');
 for(const m of layout.people){const job=snapshot.jobs.find(j=>j.assignedMemberId===m.id);
  const turn=m.meeting?meeting?.turns.find(t=>t.memberId===m.id&&t.state==='running'):null;
  const speech=turn?turnLabels[turn.phase]+'中':job?.result||job?.visibleReply||memberStatus(m);
  const x=m.avatarX??m.x+.5,z=m.avatarZ??m.z+.9;
  add('employee:'+m.id,[x,1.99,z],m.name,(m.id===selected||turn||['running','leased','uncertain','busy'].includes(m.status))?Array.from(speech).slice(0,45).join(''):'','employee',m.id);
  // Hit a vertical band over the avatar so the torso and legs can be hovered
  // and clicked, not only the point above the head.
  for(const y of [1.62,1.28,.94,.6,.26]){
   const p=project(matrix,[x,y,z],width,height);
   if(p)projected.push({...p,id:m.id});
  }
 }
 for(const [key,label] of worldLabels){
  if(visibleLabels.has(key))continue;
  label.el.remove();
  worldLabels.delete(key);
 }
 for(const [key,marker] of worldMarkers){
  if(visibleMarkers.has(key))continue;
  marker.remove();
  worldMarkers.delete(key);
 }
 if(activeLabelKey&&!worldLabels.has(activeLabelKey))activeLabelKey=null;
}
function setActiveLabel(key){
 const next=key&&worldLabels.has(key)?key:null;
 if(next===activeLabelKey)return;
 if(activeLabelKey){
  worldLabels.get(activeLabelKey)?.el.classList.remove('is-visible');
  worldMarkers.get(activeLabelKey)?.classList.remove('is-active');
 }
 activeLabelKey=next;
 if(activeLabelKey){
  worldLabels.get(activeLabelKey)?.el.classList.add('is-visible');
  worldMarkers.get(activeLabelKey)?.classList.add('is-active');
 }
}
function revealLabel(key,ms=2600){
 if(!worldLabels.has(key))return;
 setActiveLabel(key);
 clearTimeout(touchLabelTimer);
 touchLabelTimer=setTimeout(()=>{if(activeLabelKey===key)setActiveLabel(null);},ms);
}
function employeeLabelIdAt(clientX,clientY){
 if(!activeLabelKey?.startsWith('employee:'))return null;
 const label=worldLabels.get(activeLabelKey);
 if(!label||!label.el.classList.contains('is-visible'))return null;
 const rect=label.el.getBoundingClientRect();
 return clientX>=rect.left&&clientX<=rect.right&&clientY>=rect.top&&clientY<=rect.bottom?activeLabelKey.slice('employee:'.length):null;
}
function hoverAt(x,y){
 if(touchLabelTimer){clearTimeout(touchLabelTimer);touchLabelTimer=0;}
 const rect=canvas.getBoundingClientRect();
 const labelId=employeeLabelIdAt(rect.left+x,rect.top+y);
 if(labelId){
  setActiveLabel('employee:'+labelId);
  canvas.style.cursor='pointer';
  return;
 }
 const person=hitPerson(projected,x,y,55);
 if(person){
  setActiveLabel('employee:'+person.id);
  canvas.style.cursor='pointer';
  return;
 }
 const room=hitPerson(projectedRooms,x,y,30);
 if(room){
  setActiveLabel(room.id);
  canvas.style.cursor='pointer';
  return;
 }
 setActiveLabel(null);
 canvas.style.cursor='';
}
void initGL();
syncAnimation();
reducedMotion.addEventListener('change',syncAnimation);
document.addEventListener('visibilitychange',syncAnimation);
canvas.addEventListener('office-avatar-error',()=>{$('avatar-status').hidden=false;});
let drag=null;
canvas.addEventListener('pointerdown',e=>{
 try{canvas.setPointerCapture(e.pointerId);}catch{}
 clearTimeout(touchLabelTimer);touchLabelTimer=0;
 const activeLabel=activeLabelKey?.startsWith('employee:')?worldLabels.get(activeLabelKey):null;
 const labelRect=activeLabel?.el.classList.contains('is-visible')?activeLabel.el.getBoundingClientRect():null;
 const labelKey=labelRect?activeLabelKey:null;
 setActiveLabel(null);
 canvas.style.cursor='';
 drag={x:e.clientX,y:e.clientY,moved:false,labelKey,labelRect};
});
canvas.addEventListener('pointermove',e=>{
 if(!drag){
  if(e.pointerType==='touch')return;
  const rect=canvas.getBoundingClientRect();
  hoverAt(e.clientX-rect.left,e.clientY-rect.top);
  return;
 }
 const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
 if(!dx&&!dy)return;
 if(Math.abs(dx)+Math.abs(dy)>2)drag.moved=true;
 cameraAutomatic=false;
 if(e.shiftKey){camera.target[0]-=dx*camera.distance/900;camera.target[2]+=dy*camera.distance/900;}
 else{camera.yaw-=dx*.008;camera.pitch=clamp(camera.pitch+dy*.008,.18,1.50);}
 drag.x=e.clientX;drag.y=e.clientY;
 draw();
});
canvas.addEventListener('pointerup',e=>{
 const wasDrag=drag;
 if(wasDrag&&!wasDrag.moved){
  const rect=canvas.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top;
  const person=hitPerson(projected,x,y,55);
  if(person){
   openEmployeeAccount(person.id);
   if(e.pointerType==='touch')revealLabel('employee:'+person.id);
  }else if(wasDrag.labelKey&&wasDrag.labelRect&&e.clientX>=wasDrag.labelRect.left&&e.clientX<=wasDrag.labelRect.right&&e.clientY>=wasDrag.labelRect.top&&e.clientY<=wasDrag.labelRect.bottom){
   openEmployeeAccount(wasDrag.labelKey.slice('employee:'.length));
   if(e.pointerType==='touch')revealLabel(wasDrag.labelKey);
  }else{
   const room=hitPerson(projectedRooms,x,y,30);
   if(room&&e.pointerType==='touch')revealLabel(room.id);
  }
 }
 drag=null;
 if(e.pointerType!=='touch'){
  const rect=canvas.getBoundingClientRect();
  hoverAt(e.clientX-rect.left,e.clientY-rect.top);
 }
});
canvas.addEventListener('pointercancel',()=>{
 drag=null;
 clearTimeout(touchLabelTimer);touchLabelTimer=0;
 setActiveLabel(null);
 canvas.style.cursor='';
});
canvas.addEventListener('pointerleave',e=>{
 if(e.pointerType==='touch'||drag)return;
 setActiveLabel(null);
 canvas.style.cursor='';
});
function zoom(f){cameraAutomatic=false;camera.distance=clamp(camera.distance*f,5,2000);draw();}
canvas.addEventListener('wheel',e=>{e.preventDefault();zoom(e.deltaY>0?1.12:.89);},{passive:false});
$('rotate-left').onclick=()=>{cameraAutomatic=false;camera.yaw-=.3;draw();};$('rotate-right').onclick=()=>{cameraAutomatic=false;camera.yaw+=.3;draw();};$('zoom-in').onclick=()=>zoom(.8);$('zoom-out').onclick=()=>zoom(1.25);$('reset-camera').onclick=resetCamera;
canvas.addEventListener('webglcontextlost',e=>{
 e.preventDefault();officeScene?.dispose();officeScene=null;
 labels.replaceChildren();worldLabels.clear();worldMarkers.clear();
 projected=[];projectedRooms=[];activeLabelKey=null;
 clearTimeout(touchLabelTimer);touchLabelTimer=0;
 $('fallback').hidden=false;
});
canvas.addEventListener('webglcontextrestored',()=>{void initGL();});
new IntersectionObserver(entries=>{if(entries[0].isIntersecting)draw();}).observe(scene);
new ResizeObserver(()=>{if(cameraAutomatic)fitCamera(layout);draw();}).observe(scene);
let refreshing=false;async function tick(){if(refreshing||submitting)return;refreshing=true;try{await refresh();}finally{refreshing=false;}}
if(demo){
 const {officeDemoSnapshot}=await import('./office-demo.js');
 $('connection').textContent='会议演示 · 只读';
 $('back').textContent='打开实时办公室';
 $('back').href='/cloud-office-live.html';
 let start=performance.now(),previousRound=-1;
 const update=()=>{
  const elapsed=performance.now()-start,round=Math.floor(elapsed/7000);
  if(previousRound===round||previousRound>=6)return;
  previousRound=round;
  snapshot=officeDemoSnapshot(elapsed);
  render();
  if(round===0)$('focus-meeting').click();
 };
 $('replay-meeting').hidden=false;
 $('replay-meeting').onclick=()=>{start=performance.now();previousRound=-1;update();};
 update();
 setInterval(update,500);
}else{
 if(standalone){
  showOwnerAuth();
  $('owner-auth').onsubmit=e=>{
   e.preventDefault();
   const input=e.currentTarget.elements.token;
   token=input.value.trim();
   input.value='';
   if(!token)return;
   try{sessionStorage.setItem('mcc.office.token',token);}catch{}
   void refresh();
  };
 }
 void tick();
 setInterval(tick,3000);
}
