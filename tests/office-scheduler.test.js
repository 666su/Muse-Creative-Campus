import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { OfficeScheduler } from '../src/office-scheduler.js';
import { claimConnectorTask, completeConnectorTask } from '../src/office-cloud-connector.js';
import { setVaultKeyFile } from '../src/vault.js';
import { createApp } from '../src/server.js';
import { OfficeWorker, createOfficeClient } from '../scripts/office-worker.mjs';
import { layoutOffice, officeMesh, project, cameraMatrix, hitPerson, transitionOffice, fitCameraDistance } from '../public/office-geometry.js';
function fixture(fn) {
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'office-test-'));setVaultKeyFile(path.join(base,'key'));
 const file=path.join(base,'office.db');let db=new DatabaseSync(file);db.exec('PRAGMA foreign_keys=ON');
 let clock=100000,office=new OfficeScheduler(db,{clock:()=>clock});
 const advance=ms=>{clock+=ms;};
 const reopen=()=>{db.close();db=new DatabaseSync(file);db.exec('PRAGMA foreign_keys=ON');office=new OfficeScheduler(db,{clock:()=>clock});return office;};
 const department=(name,maxOpenTasks=20)=>office.addDepartment({name,maxOpenTasks});
 const member=(departmentId,name,role='employee')=>office.addMember({departmentId,name,role,museUuid:randomUUID()});
 try{return fn({get office(){return office},get db(){return db},get now(){return clock},advance,reopen,department,member});}
 finally{db.close();fs.rmSync(base,{recursive:true,force:true});}
}
const instance='node-a';
function ready(o,m,device=instance){o.heartbeat(m.id,{instanceId:device,presence:'ready'});}
function request(d,title='Task',extra={}){return {departmentId:d.id,title,prompt:'private task instructions',requestId:randomUUID(),...extra};}
function lease(job,device=instance){return {leaseId:job.leaseId,leaseVersion:job.leaseVersion,instanceId:device};}

test('authorized manager meeting advances one recorded turn at a time and resumes after restart',()=>fixture(f=>{
 let o=f.office;
 const d=f.department('Operations'), outside=f.department('Outside');
 const chair=f.member(d.id,'Chair','manager'), employee=f.member(d.id,'Employee');
 const outsider=f.member(outside.id,'Outsider');
 const meeting={title:'Weekly review',agenda:'Release status',participantIds:[employee.id]};
 assert.throws(()=>o.createMeeting('owner',{...meeting,departmentId:d.id,chairId:chair.id,
  requestId:'external',participantIds:[outsider.id]}),/authorized department/);
 const plan=o.submit('owner',request(d,'Coordinate release',{targetMemberId:chair.id,mode:'manager_plan'}));
 ready(o,chair);
 const planning=o.claim(chair.id,{instanceId:instance}).job;
 assert.equal(planning.id,plan.id);
 o.transition(chair.id,planning.id,lease(planning),'start');
 o.transition(chair.id,planning.id,{...lease(planning),state:'succeeded',
  result:JSON.stringify({meetings:[meeting]})},'complete');
 const meetingId=o.snapshot().meetings[0].id;
 const retry={...meeting,departmentId:d.id,chairId:chair.id,requestId:plan.id+':meeting'};
 assert.equal(o.createMeeting(chair.id,retry).id,meetingId);
 assert.throws(()=>o.createMeeting(chair.id,{...retry,agenda:'Altered'}),/already used/);
 const runTurn=(speaker,other,phase,result,previous)=>{
  o.sweep();
  ready(o,speaker);ready(o,other);
  assert.equal(o.claim(other.id,{instanceId:instance}).job,null);
  const view=o.snapshot().meetings[0];
  assert.equal(view.turns.find(t=>t.state==='queued').phase,phase);
  const job=o.claim(speaker.id,{instanceId:instance}).job;
  assert.equal(job.mode,'task');
  if(previous)assert.ok(job.prompt.includes(previous));
  o.transition(speaker.id,job.id,lease(job),'start');
  assert.equal(o.snapshot().meetings[0].turns.find(t=>t.jobId===job.id).state,'running');
  o.transition(speaker.id,job.id,{...lease(job),state:'succeeded',result},'complete');
 };
 runTurn(chair,employee,'opening','Confirm release blockers');
 runTurn(employee,chair,'report','Integration checks passed','Confirm release blockers');
 o=f.reopen();
 runTurn(employee,chair,'discussion','Review recovery procedure','Integration checks passed');
 runTurn(chair,employee,'minutes','Employee will review recovery','Review recovery procedure');
 o.sweep();
 const complete=o.snapshot().meetings[0];
 assert.equal(complete.id,meetingId);
 assert.equal(complete.state,'finished');
 assert.equal(complete.turns.at(-1).text,'Employee will review recovery');
 assert.ok(!f.db.prepare('SELECT agenda FROM office_meetings WHERE id=?').get(meetingId).agenda.includes(meeting.agenda));
}));

test('meeting waits for manual reconciliation of an uncertain turn and never submits the next speaker',()=>fixture(f=>{
 const d=f.department('Operations'), chair=f.member(d.id,'Chair','manager'), employee=f.member(d.id,'Employee');
 let o=f.office;
 o.createMeeting('owner',{departmentId:d.id,chairId:chair.id,participantIds:[employee.id],
  title:'Review',agenda:'Check readiness',requestId:'interrupted'});
 o.sweep();
 ready(o,chair);
 const job=o.claim(chair.id,{instanceId:instance}).job;
 o.transition(chair.id,job.id,lease(job),'start');
 f.advance(91000);
 o=f.reopen();
 ready(o,employee);
 assert.equal(o.snapshot().meetings[0].turns[0].state,'uncertain');
 assert.equal(o.claim(employee.id,{instanceId:instance}).job,null);
 o.resolveUncertain(job.id,{state:'cancelled',confirmStopped:true});
 o.sweep();
 const meeting=o.snapshot().meetings[0];
 assert.equal(meeting.state,'interrupted');
 assert.ok(meeting.turns.slice(1).every(turn=>turn.state==='waiting'&&turn.jobId===null));
}));

test('office shows observed meeting activity and preserves assigned desks',()=>{
 const departments=[{id:'product',name:'Product'}];
 const members=[
  {id:'lead',effectiveDepartmentId:'product',role:'manager',name:'Lead'},
  {id:'staff',effectiveDepartmentId:'product',role:'employee',name:'Staff'},
  {id:'other',effectiveDepartmentId:'product',role:'employee',name:'Other'},
 ];
 const previous=layoutOffice({departments,members});
 const meeting={state:'active',turns:[
  {memberId:'lead',state:'succeeded',jobId:'opening'},
  {memberId:'staff',state:'running',jobId:'report'},
 ]};
 const current=layoutOffice({departments,members,meetings:[meeting]});
 assert.deepEqual(current.people.map(p=>[p.id,p.x,p.z]),previous.people.map(p=>[p.id,p.x,p.z]));
 assert.deepEqual(current.people.filter(p=>p.meeting).map(p=>p.id),['lead','staff']);
 assert.deepEqual(current.people.filter(p=>p.speaking).map(p=>p.id),['staff']);
 const walking=transitionOffice(previous,current,.5).people.find(p=>p.id==='staff');
 assert.equal(walking.walking,true);
 assert.equal(walking.walkZ,current.people.find(p=>p.id==='staff').avatarZ);
 assert.ok(layoutOffice({departments,members,meetings:[{...meeting,state:'finished'}]}).people.every(p=>!p.meeting));
});

test('manager budget, role and team permissions; idempotency rejects modified retries',()=>fixture(f=>{
 const o=f.office,a=f.department('A',1),b=f.department('B'),m=f.member(a.id,'M','manager'),e=f.member(a.id,'E'),other=f.member(b.id,'O');
 assert.throws(()=>o.submit(e.id,request(a)),/manager role/);
 assert.throws(()=>o.submit(m.id,request(b)),/permission/);
 assert.throws(()=>o.submit(m.id,request(a,'x',{targetMemberId:other.id})),/not in department/);
 const input=request(a);const t=o.submit(m.id,input);
 assert.equal(o.submit(m.id,input).id,t.id);
 assert.throws(()=>o.submit(m.id,{...input,prompt:'changed'}),/different task/);
 assert.throws(()=>o.submit(m.id,request(a)),/budget/);
 o.cancelQueued(m.id,t.id);assert.doesNotThrow(()=>o.submit(m.id,request(a)));
 const stored=f.db.prepare('SELECT prompt,title FROM office_jobs WHERE id=?').get(t.id);
 assert.ok(!stored.prompt.includes('private task instructions')&&!stored.title.includes('Task'));
 assert.ok(!JSON.stringify(o.snapshot()).includes(m.workerToken));
}));

test('only confirmed fresh ready employees claim, priority and identity fencing prevent duplicate work',()=>fixture(f=>{
 const o=f.office,a=f.department('A'),b=f.department('B'),e=f.member(a.id,'E'),second=f.member(a.id,'E2'),other=f.member(b.id,'O'),m=f.member(a.id,'M','manager');
 const low=o.submit(m.id,request(a,'low',{priority:1}));
 const high=o.submit(m.id,request(a,'high',{priority:9}));
 assert.equal(o.claim(e.id,{instanceId:instance}).job,null);
 ready(o,m);assert.equal(o.claim(m.id,{instanceId:instance}).job,null);
 ready(o,other);assert.equal(o.claim(other.id,{instanceId:instance}).job,null);
 ready(o,e);ready(o,second);const job=o.claim(e.id,{instanceId:instance}).job;assert.equal(job.id,high.id);
 assert.equal(o.claim(e.id,{instanceId:instance}).job,null);
 assert.equal(o.claim(second.id,{instanceId:instance}).job.id,low.id);
 assert.throws(()=>o.heartbeat(e.id,{instanceId:'other-device',presence:'ready'}),/another device/);
 assert.throws(()=>o.transition(second.id,job.id,lease(job),'start'),/not found/);
 assert.throws(()=>o.transition(e.id,job.id,{...lease(job),leaseVersion:999},'start'),/lease mismatch/);
 o.transition(e.id,job.id,lease(job),'start');
 o.transition(e.id,job.id,{...lease(job),content:'Visible answer'},'progress');
 assert.equal(o.snapshot().jobs.find(j=>j.id===job.id).visibleReply,'Visible answer');
 assert.equal(o.transition(e.id,job.id,{...lease(job),content:'too fast'},'progress').throttled,true);
 const completion={...lease(job),state:'succeeded',result:''};
 assert.equal(o.transition(e.id,job.id,completion,'complete').state,'succeeded');
 assert.equal(o.transition(e.id,job.id,completion,'complete').repeated,true);
 assert.throws(()=>o.transition(e.id,job.id,{...completion,result:'different'},'complete'),/conflicts/);
  assert.equal(o.snapshot().members.find(m=>m.id===e.id).available,false);
  const desktop=f.db.prepare('SELECT presence,last_seen FROM office_members WHERE id=?').get(e.id);
  assert.equal(desktop.presence,'offline');
  assert.equal(desktop.last_seen,null);
}));

test('connector presence stays online between five-minute polls and expires on silence',()=>fixture(f=>{
 const o=f.office,d=f.department('Polling'),e=f.member(d.id,'Poller');
 ready(o,e);
 f.advance(4*60*1000);
 assert.equal(o.snapshot().members.find(m=>m.id===e.id).status,'ready');
 assert.equal(o.available(o.member(e.id)),true);
 f.advance(6*60*1000+1);
 assert.equal(o.snapshot().members.find(m=>m.id===e.id).status,'offline');
 assert.equal(o.available(o.member(e.id)),false);
}));

test('disconnect/restart quarantines ambiguous tasks, no reassignment and stale completion refused',()=>fixture(f=>{
 let o=f.office;const d=f.department('D'),e=f.member(d.id,'A'),b=f.member(d.id,'B');
 const t=o.submit('owner',request(d));ready(o,e);const job=o.claim(e.id,{instanceId:instance}).job;
 o.transition(e.id,job.id,lease(job),'start');f.advance(91000);o=f.reopen();
 assert.equal(o.snapshot().jobs.find(j=>j.id===t.id).state,'uncertain');
 ready(o,b);assert.equal(o.claim(b.id,{instanceId:instance}).job,null);
 assert.throws(()=>o.transition(e.id,job.id,{...lease(job),state:'succeeded',result:'late'},'complete'),/expired/);
 assert.throws(()=>o.rotateToken(e.id),/reconciled/);
 assert.throws(()=>o.resolveUncertain(t.id,{state:'cancelled'}),/confirmation/);
 o.resolveUncertain(t.id,{state:'cancelled',confirmStopped:true});
 assert.equal(o.snapshot().jobs.find(j=>j.id===t.id).state,'cancelled');
 const newToken=o.rotateToken(e.id).workerToken;
 assert.throws(()=>o.authenticate('Bearer '+e.workerToken),/unauthorized/);
 assert.equal(o.authenticate('Bearer '+newToken),e.id);
}));

test('manager negotiation and approval-bound cross-department loan, busy return blocked, expiry returns safely',()=>fixture(f=>{
 let o=f.office;const a=f.department('A'),b=f.department('B'),c=f.department('C');
 const ma=f.member(a.id,'MA','manager'),mb=f.member(b.id,'MB','manager'),mc=f.member(c.id,'MC','manager'),e=f.member(a.id,'E');
 const msg={recipientId:ma.id,content:'Can we borrow E?',requestId:'message-1'};
 const mid=o.sendManagerMessage(mb.id,msg).id;assert.equal(o.sendManagerMessage(mb.id,msg).id,mid);
 assert.equal(o.inbox(mb.id).length,1);assert.equal(o.inbox(ma.id).length,1);assert.equal(o.inbox(mc.id).length,0);
 const input={memberId:e.id,destinationId:b.id,durationMinutes:5,requestId:'loan-one'};
 assert.throws(()=>o.requestTransfer(mc.id,input),/permission/);
 const transfer=o.requestTransfer(mb.id,input);
 assert.equal(o.requestTransfer(mb.id,input).id,transfer.id);
 assert.throws(()=>o.decideTransfer(mb.id,transfer.id,{decision:'approve'}),/permission/);
 assert.throws(()=>o.decideTransfer(ma.id,transfer.id,{decision:'approve'}),/not confirmed/);
 ready(o,e);o.decideTransfer(ma.id,transfer.id,{decision:'approve'});
 assert.equal(o.snapshot().members.find(m=>m.id===e.id).effectiveDepartmentId,b.id);
 assert.throws(()=>o.submit(ma.id,request(a,'wrong',{targetMemberId:e.id})),/not in department/);
 const t=o.submit(mb.id,request(b,'borrowed'));const job=o.claim(e.id,{instanceId:instance}).job;assert.equal(job.id,t.id);
 o.transition(e.id,job.id,lease(job),'start');
 assert.throws(()=>o.decideTransfer(ma.id,transfer.id,{decision:'return'}),/active/);
 o.transition(e.id,job.id,{...lease(job),state:'succeeded',result:'ok'},'complete');
 f.advance(301000);o=f.reopen();assert.equal(o.snapshot().members.find(m=>m.id===e.id).effectiveDepartmentId,a.id);
 assert.equal(o.snapshot().transfers.find(x=>x.id===transfer.id).state,'expired');
}));

test('24-hour simulated runtime maintains leases and persistent state',()=>fixture(f=>{
 let o=f.office;const d=f.department('D'),e=f.member(d.id,'E');
 const task=o.submit('owner',request(d));ready(o,e);const job=o.claim(e.id,{instanceId:instance}).job;o.transition(e.id,job.id,lease(job),'start');
 for(let i=0;i<2880;i++){f.advance(30000);o.heartbeat(e.id,{instanceId:instance,presence:'busy'});o.transition(e.id,job.id,lease(job),'renew');if(i%480===0)o=f.reopen();}
 assert.equal(o.snapshot().jobs.find(j=>j.id===task.id).state,'running');
 assert.equal(o.transition(e.id,task.id,{...lease(job),state:'succeeded',result:'24h simulated'},'complete').state,'succeeded');
}));

test('WebGL world: deterministic room placement, unique avatars, camera transforms and pixel hit test',()=>{
 const departments=[{id:'a',name:'A'},{id:'b',name:'B'},{id:'c',name:'C'}];
 const members=Array.from({length:100},(_,i)=>({id:'m'+i,name:'Muse'+i,role:i%30===0?'manager':'employee',status:'ready',effectiveDepartmentId:departments[i%3].id}));
 const scene=layoutOffice({departments,members});assert.equal(scene.people.length,100);assert.equal(new Set(scene.people.map(p=>p.x+':'+p.z)).size,100);
 const mesh=officeMesh(scene);assert.ok(mesh.length>10000&&mesh.length%18===0);assert.ok(mesh.every(Number.isFinite));
 const cam={yaw:.6,pitch:.73,distance:scene.extent*2,target:scene.center};
 const matrix=cameraMatrix(cam,1200,800);const p=project(matrix,scene.center,1200,800);
 assert.ok(p&&Math.abs(p.x-600)<.01&&Math.abs(p.y-400)<.01);
 const points=scene.people.map(e=>({...project(matrix,[e.x,2,e.z],1200,800),id:e.id})).filter(e=>Number.isFinite(e.x));
 assert.ok(points.length>90);assert.equal(hitPerson(points,points[0].x,points[0].y).id,points[0].id);
});

test('real HTTP end-to-end with simulated authorized worker and manager proposals, route scopes checked',async()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mcc-office-http-'));
 const owner='owner-test-token';const app=await createApp({dataDir:path.join(base,'data'),workspaceRoot:path.join(base,'work'),token:owner});
 try{
  const {port}=await app.listen(0,'127.0.0.1'),url='http://127.0.0.1:'+port;
  const call=async(route,body,token=owner)=>{const res=await fetch(url+route,{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)});return {status:res.status,data:await res.json()};};
  const d=(await call('/api/office/departments',{name:'Tech'})).data;
  const m=(await call('/api/office/members',{departmentId:d.id,name:'Manager',museUuid:randomUUID(),role:'manager'})).data;
  const e=(await call('/api/office/members',{departmentId:d.id,name:'Worker',museUuid:randomUUID()})).data;
  assert.equal((await call('/api/office/snapshot',undefined,e.workerToken)).status,401);
  assert.equal((await call('/api/office/worker/manager',undefined,e.workerToken)).status,403);
  assert.equal((await call('/api/office/worker/heartbeat',{instanceId:'x',presence:'ready'},owner)).status,401);
  assert.equal((await call('/api/office/snapshot',undefined,'bad')).status,401);
  const manager=new OfficeWorker({client:createOfficeClient(url,m.workerToken),instanceId:'manager-node',adapter:{run:async()=>{throw Error('no targeted manager job')},plan:async snap=>({tasks:[{title:'Research',prompt:'Research fixture only',requestId:'plan-1'}]})}});
  assert.equal((await manager.tick()).state,'idle');await manager.plan();await manager.plan();
  const worker=new OfficeWorker({client:createOfficeClient(url,e.workerToken),instanceId:'employee-node',adapter:{run:async job=>{assert.equal(job.prompt,'Research fixture only');await job.reportVisibleReply('Observed test response');return {state:'succeeded',result:'Mock provider terminal output'};}}});
  assert.equal((await worker.tick()).state,'succeeded');
  const snap=(await call('/api/office/snapshot')).data;
  assert.equal(snap.jobs.length,1);assert.equal(snap.jobs[0].state,'succeeded');assert.equal(snap.jobs[0].visibleReply,'Observed test response');
  assert.equal(snap.jobs[0].result,'Mock provider terminal output');assert.ok(!JSON.stringify(snap).includes(e.workerToken));
  const html=await fetch(url+'/cloud-office.html');assert.equal(html.status,200);assert.match(await html.text(),/云端办公室/);
 }finally{await app.close();fs.rmSync(base,{recursive:true,force:true});}
});

test('Muse cloud connector completes an authorized meeting without a desktop worker',async()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mcc-cloud-connector-'));
 const owner='isolated-owner-token';
 const app=await createApp({dataDir:path.join(base,'data'),workspaceRoot:path.join(base,'work'),token:owner});
 try{
  const {port}=await app.listen(0,'127.0.0.1');
  const root='http://127.0.0.1:'+port+'/api/office/';
  const call=async(route,body,token=owner,status=200)=>{
   const response=await fetch(root+route,{method:body===undefined?'GET':'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body)});
   const data=await response.json();
   assert.equal(response.status,status,data.error);
   return data;
  };
  const d=await call('departments',{name:'Connector fixture'});
  const chair=await call('members',{departmentId:d.id,name:'Chair',role:'manager',museUuid:randomUUID()});
  const employee=await call('members',{departmentId:d.id,name:'Employee',museUuid:randomUUID()});
  const claim='worker/connector/claim';
  const finish=(job,body,token,status)=>call('worker/connector/jobs/'+job.id+'/complete',
   {leaseId:job.leaseId,leaseVersion:job.leaseVersion,state:'succeeded',...body},token,status);
  await call(claim,{},owner,401);
  await call('worker/self',undefined,owner,401);
  const identity=await call('worker/self',undefined,employee.workerToken);
  assert.equal(identity.id,employee.id);
  assert.equal(identity.role,'employee');
  assert.equal((await call('snapshot')).members.find(member=>member.id===employee.id).lastSeen,null);
  const plan=await call('jobs',request(d,'Coordinate rollout',{mode:'manager_plan',targetMemberId:chair.id}));
  assert.equal((await call(claim,{},employee.workerToken)).state,'idle');
  const {job}=await call(claim,{},chair.workerToken);
  assert.equal(job.id,plan.id);
  assert.equal(job.planning.department.id,d.id);
  assert.ok(job.leaseUntil-Date.now()>9*60*1000);
  const duplicate=await call(claim,{},chair.workerToken);
  assert.equal(duplicate.activeJobId,job.id);
  assert.equal(duplicate.resumed,true);
  assert.equal(duplicate.job.id,job.id);
  assert.equal(duplicate.job.leaseId,job.leaseId);
  assert.equal(duplicate.job.leaseVersion,job.leaseVersion);
  assert.equal(duplicate.job.planning.department.id,d.id);
  await finish(job,{result:'Unrelated result'},employee.workerToken,404);
  const proposal={result:JSON.stringify({meetings:[{title:'Rollout review',agenda:'Confirm readiness',participantIds:[employee.id]}]})};
  assert.equal((await finish(job,proposal,chair.workerToken)).planStatus,'applied');
  assert.equal((await finish(job,proposal,chair.workerToken)).repeated,true);
  const phases=['opening','report','discussion','minutes'];
  const speakers=[chair,employee,employee,chair];
  const results=['Confirm test readiness','Tests passed','Review rollback','Employee will review rollback'];
  for(let i=0;i<phases.length;i++){
   const view=(await call('snapshot')).meetings[0];
   const {job:turn}=await call(claim,{},speakers[i].workerToken);
   assert.equal(turn.id,view.turns[i].jobId);
   assert.equal(view.turns[i].phase,phases[i]);
   if(i)assert.ok(turn.prompt.includes(results[i-1]));
   await finish(turn,{result:results[i]},speakers[i].workerToken);
  }
  const meeting=(await call('snapshot')).meetings[0];
  assert.equal(meeting.state,'finished');
  assert.deepEqual(meeting.turns.map(turn=>turn.text),results);
  const spec=await fetch('http://127.0.0.1:'+port+'/mcc-office-connector.openapi.json');
  assert.equal(spec.status,200);
  const operations=(await spec.json()).paths;
  assert.equal(operations['/api/office/worker/connector/claim'].post.operationId,'claimOfficeTask');
  assert.equal(operations['/api/office/worker/self'].get.operationId,'checkOfficeConnectorIdentity');
  assert.equal(operations['/api/office/worker/manager'].get.operationId,'getManagerOfficeScope');
  assert.equal(operations['/api/office/worker/manager/jobs'].post.operationId,'createManagedOfficeTask');
  assert.deepEqual(operations['/api/office/worker/manager/jobs'].post.requestBody.content['application/json'].schema.properties.mode.enum,['task']);
  assert.equal(operations['/api/office/worker/manager/jobs/{id}/cancel'].post.operationId,'cancelManagedOfficeTask');
  assert.equal(operations['/api/office/worker/manager/members/{id}/dismiss'].post.operationId,'dismissManagedMember');
 }finally{await app.close();fs.rmSync(base,{recursive:true,force:true});}
});

test('Muse cloud connector honors native device fencing and auto-renews while the member remains employed',()=>fixture(f=>{
 const o=f.office,d=f.department('Connector leasing'),employee=f.member(d.id,'Employee');
 ready(o,employee);
 const task=o.submit('owner',request(d));
 assert.throws(()=>claimConnectorTask(o,employee.id),/another device/);
 f.advance(46000);
 const {job}=claimConnectorTask(o,employee.id);
 assert.equal(job.id,task.id);
 assert.equal(job.leaseUntil,f.now+30*60*1000);
 f.advance(91000);
 assert.equal(o.snapshot().jobs.find(j=>j.id===task.id).state,'running');
 f.advance(job.leaseUntil-f.now+1);
  const still=claimConnectorTask(o,employee.id);
  assert.equal(still.state,'running');
  assert.equal(still.activeJobId,task.id);
  assert.equal(still.resumed,true);
  assert.equal(still.job.id,task.id);
  assert.equal(still.job.prompt,'private task instructions');
  assert.equal(still.job.leaseId,job.leaseId);
 let stored=f.db.prepare('SELECT state,lease_until FROM office_jobs WHERE id=?').get(task.id);
 assert.equal(stored.state,'running');
 assert.ok(stored.lease_until>f.now);
 f.advance(2*60*60*1000);
 assert.equal(o.snapshot().jobs.find(j=>j.id===task.id).state,'running');
 const done=completeConnectorTask(o,employee.id,job.id,{
  leaseId:job.leaseId,leaseVersion:job.leaseVersion,state:'succeeded',result:'Long result',
 });
 assert.equal(done.state,'succeeded');
 assert.equal(o.snapshot().jobs.find(j=>j.id===task.id).result,'Long result');
 const member=o.snapshot().members.find(m=>m.id===employee.id);
 assert.equal(member.status,'ready');
 assert.equal(member.available,true);
}));

test('an already uncertain cloud connector task resumes automatically while the member remains employed',()=>fixture(f=>{
 const o=f.office,d=f.department('Connector resume'),employee=f.member(d.id,'Employee');
 ready(o,employee);
 const task=o.submit('owner',request(d));
 f.advance(46000);
 const {job}=claimConnectorTask(o,employee.id);
 const device='mcc-muse-connector:'+employee.id;
 f.advance(1000);
 o.transition(employee.id,job.id,{instanceId:device,leaseId:job.leaseId,leaseVersion:job.leaseVersion},'uncertain');
 assert.equal(f.db.prepare('SELECT state FROM office_jobs WHERE id=?').get(task.id).state,'uncertain');
 assert.equal(o.snapshot().jobs.find(j=>j.id===task.id).state,'running');
 const stored=f.db.prepare('SELECT state,lease_until FROM office_jobs WHERE id=?').get(task.id);
 assert.equal(stored.state,'running');
 assert.ok(stored.lease_until>f.now);
 assert.ok(o.snapshot().events.some(e=>e.kind==='job.resumed'&&e.target===task.id));
 const done=completeConnectorTask(o,employee.id,job.id,{
  leaseId:job.leaseId,leaseVersion:job.leaseVersion,state:'succeeded',result:'Resumed result',
 });
 assert.equal(done.state,'succeeded');
 assert.equal(o.snapshot().jobs.find(j=>j.id===task.id).result,'Resumed result');
}));

test('disabling or returning a member cancels their active cloud connector task and stops renewal',()=>fixture(f=>{
 const o=f.office,d=f.department('Connector dismissal'),employee=f.member(d.id,'Employee');
 ready(o,employee);
 const first=o.submit('owner',request(d,'First'));
 f.advance(46000);
 const {job}=claimConnectorTask(o,employee.id);
 assert.equal(job.id,first.id);
 f.advance(31*60*1000);
 assert.equal(o.snapshot().jobs.find(j=>j.id===first.id).state,'running');
 o.setMemberEnabled(employee.id,false);
 assert.equal(o.snapshot().jobs.find(j=>j.id===first.id).state,'cancelled');
 assert.equal(o.snapshot().members.find(m=>m.id===employee.id).status,'disabled');
 assert.throws(()=>completeConnectorTask(o,employee.id,job.id,{
  leaseId:job.leaseId,leaseVersion:job.leaseVersion,state:'succeeded',result:'Late result',
 }),/disabled/);
 o.setMemberEnabled(employee.id,true);
 assert.throws(()=>completeConnectorTask(o,employee.id,job.id,{
  leaseId:job.leaseId,leaseVersion:job.leaseVersion,state:'succeeded',result:'Late result',
 }),/lease mismatch/);
 assert.equal(claimConnectorTask(o,employee.id).state,'idle');
 const second=o.submit('owner',request(d,'Second'));
 f.advance(1000);
 const next=claimConnectorTask(o,employee.id).job;
 assert.equal(next.id,second.id);
 const returned=o.returnMemberToTalentPool('owner',employee.id);
 assert.equal(returned.inTalentPool,true);
 assert.equal(o.snapshot().jobs.find(j=>j.id===second.id).state,'cancelled');
 assert.throws(()=>completeConnectorTask(o,employee.id,next.id,{
  leaseId:next.leaseId,leaseVersion:next.leaseVersion,state:'succeeded',result:'Late result',
 }),/lease mismatch/);
 assert.equal(claimConnectorTask(o,employee.id).state,'idle');
}));

test('manager dismisses an employee in their managed department, cancels live tasks and closes transfers',()=>fixture(f=>{
 const o=f.office,a=f.department('Dismiss A'),b=f.department('Dismiss B');
 const ma=f.member(a.id,'MA','manager'),mb=f.member(b.id,'MB','manager');
 const e=f.member(a.id,'E'),outsider=f.member(b.id,'Outsider');
 ready(o,e);
 const live=o.submit(ma.id,request(a,'Live task',{targetMemberId:e.id}));
 f.advance(1); // keep the two same-priority targeted jobs ordered by creation time
 const queued=o.submit(ma.id,request(a,'Queued task',{targetMemberId:e.id}));
 f.advance(1);
 const untargeted=o.submit(ma.id,request(a,'Untargeted task'));
 f.advance(46000);
 const claimed=claimConnectorTask(o,e.id).job;
 assert.equal(claimed.id,live.id);
 const transfer=o.requestTransfer(mb.id,{memberId:e.id,destinationId:b.id,durationMinutes:60,requestId:'loan-dismiss'});
 assert.throws(()=>o.dismissMember(e.id,outsider.id),/manager role required/);
 assert.throws(()=>o.dismissMember(mb.id,e.id),/permission/);
 assert.throws(()=>o.dismissMember(ma.id,ma.id),/only employees/);
 const dismissed=o.dismissMember(ma.id,e.id);
 assert.equal(dismissed.inTalentPool,true);
 assert.equal(dismissed.cancelledJobs,2);
 const snap=o.snapshot();
 assert.equal(snap.jobs.find(j=>j.id===live.id).state,'cancelled');
 assert.equal(snap.jobs.find(j=>j.id===queued.id).state,'cancelled');
 assert.equal(snap.jobs.find(j=>j.id===untargeted.id).state,'queued');
 assert.equal(snap.transfers.find(t=>t.id===transfer.id).state,'returned');
 assert.equal(snap.talentPool.some(m=>m.id===e.id),true);
 assert.equal(snap.members.some(m=>m.id===e.id),false);
 assert.throws(()=>completeConnectorTask(o,e.id,claimed.id,{
  leaseId:claimed.leaseId,leaseVersion:claimed.leaseVersion,state:'succeeded',result:'Late result',
 }),/lease mismatch/);
 assert.equal(claimConnectorTask(o,e.id).state,'idle');
 assert.equal(o.dismissMember(ma.id,e.id).repeated,true);
}));

test('Muse connector success records only its first receipt for the 10-minute window, then the next task is claimable',async()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mcc-cloud-connector-receipt-'));
 const owner='isolated-owner-token';
 let now=1000000;
 const app=await createApp({dataDir:path.join(base,'data'),workspaceRoot:path.join(base,'work'),token:owner,
  officeOptions:{clock:()=>now,tickMs:60000}});
 try{
  const {port}=await app.listen(0,'127.0.0.1'),url='http://127.0.0.1:'+port;
  const call=async(route,body,token=owner,status=200)=>{
   const target=route.startsWith('/api/')?route:'/api/office/'+route;
   const response=await fetch(url+target,{method:body===undefined?'GET':'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body)});
   const data=await response.json();
   assert.equal(response.status,status,data.error);
   return data;
  };
  const d=await call('departments',{name:'Connector receipt fixture'});
  const worker=await call('members',{departmentId:d.id,name:'Worker',museUuid:randomUUID()});
  const other=await call('members',{departmentId:d.id,name:'Other',museUuid:randomUUID()});
  const first=await call('jobs',request(d,'First'));
  now+=1;
  const second=await call('jobs',request(d,'Second'));
  const identity=await call('worker/self',undefined,worker.workerToken);
  const claim=(token=worker.workerToken)=>call('worker/connector/claim',{},token);
  const finish=(job,state,{token=worker.workerToken,status=200,result='synthetic result'}={})=>call(
   'worker/connector/jobs/'+job.id+'/complete',
   {leaseId:job.leaseId,leaseVersion:job.leaseVersion,state,result},token,status);
  const member=async()=> (await call('snapshot')).members.find(row=>row.id===worker.id);
  const listed=async()=> (await call('/api/campus/org/departments/'+d.id+'/members'))
   .items.find(row=>row.memberId===worker.id);
  const claimed=await claim();
  assert.equal(claimed.state,'running');
  assert.equal(claimed.job.id,first.id);
  now+=120000;
  const receivedAt=now;
  assert.equal((await finish(claimed.job,'succeeded',{result:'first result'})).state,'succeeded');
  let view=await call('snapshot'),row=view.members.find(entry=>entry.id===worker.id);
  assert.equal(row.status,'ready');
  assert.equal(row.lastSeen,receivedAt);
  assert.equal(row.available,true);
  assert.equal(row.cloudConnector,true);
  let item=await listed();
  assert.equal(item.status,'ready');
  assert.equal(item.statusUpdatedAt,receivedAt);
  assert.equal(item.available,true);
  let office=await call('/api/campus/org/offices/'+identity.officeKey);
  assert.equal(office.status,'ready');
  assert.equal(office.available,true);
  let overview=await call('/api/campus/org/overview');
  let stats=overview.direct.departments.find(entry=>entry.id===d.id).stats;
  assert.equal(stats.online,1);
  assert.equal(stats.connector,1);

  now+=1;
  assert.equal((await finish(claimed.job,'succeeded',{result:'first result'})).repeated,true);
  row=await member();
  assert.equal(row.status,'ready');
  assert.equal(row.lastSeen,receivedAt);
  now=receivedAt+4*60*1000;
  item=await listed();
  assert.equal(item.status,'ready');
  assert.equal(item.available,true);
  assert.equal(item.statusUpdatedAt,receivedAt);
  now=receivedAt+10*60*1000+1;
  item=await listed();
  assert.equal(item.status,'offline');
  assert.equal(item.available,false);
  office=await call('/api/campus/org/offices/'+identity.officeKey);
  assert.equal(office.status,'offline');
  assert.equal(office.available,false);
  overview=await call('/api/campus/org/overview');
  stats=overview.direct.departments.find(entry=>entry.id===d.id).stats;
  assert.equal(stats.online,0);
  assert.equal((await finish(claimed.job,'succeeded',{result:'first result'})).repeated,true);
  row=await member();
  assert.equal(row.status,'offline');
  assert.equal(row.lastSeen,receivedAt);

  const claimAt=now;
  const next=await claim();
  assert.equal(next.state,'running');
  assert.equal(next.job.id,second.id);
  row=await member();
  assert.equal(row.status,'running');
  assert.equal(row.lastSeen,claimAt);
  let stored=app.office.db.prepare('SELECT presence,last_seen FROM office_members WHERE id=?').get(worker.id);
  assert.equal(stored.presence,'busy');
  assert.equal(stored.last_seen,claimAt);
  await finish(next.job,'succeeded',{token:other.workerToken,status:404});
  row=await member();
  assert.equal(row.lastSeen,claimAt);
  assert.equal((await call('snapshot')).jobs.find(job=>job.id===second.id).state,'running');
  now+=1000;
  assert.equal((await finish(claimed.job,'succeeded',{result:'first result'})).repeated,true);
  row=await member();
  assert.equal(row.status,'running');
  assert.equal(row.lastSeen,claimAt);
  stored=app.office.db.prepare('SELECT presence,last_seen FROM office_members WHERE id=?').get(worker.id);
  assert.equal(stored.presence,'busy');
  assert.equal(stored.last_seen,claimAt);
  assert.equal((await call('snapshot')).jobs.find(job=>job.id===second.id).state,'running');
  now+=30000;
  const secondReceipt=now;
  assert.equal((await finish(next.job,'succeeded',{result:'second result'})).state,'succeeded');
  row=await member();
  assert.equal(row.status,'ready');
  assert.equal(row.lastSeen,secondReceipt);

  const third=await call('jobs',request(d,'Third'));
  now+=1000;
  const failedClaim=await claim();
  assert.equal(failedClaim.job.id,third.id);
  now+=2000;
  assert.equal((await finish(failedClaim.job,'failed',{result:'synthetic failure'})).state,'failed');
  row=await member();
  assert.equal(row.status,'offline');
  assert.equal(row.lastSeen,null);
  assert.equal(row.available,false);

  const rotated=await call('members/'+worker.id+'/token',{},owner);
  assert.ok(rotated.workerToken&&rotated.workerToken!==worker.workerToken);
  row=await member();
  assert.equal(row.status,'offline');
  assert.equal(row.lastSeen,null);
  await finish(claimed.job,'succeeded',{token:worker.workerToken,status:401,result:'first result'});
  assert.equal((await finish(claimed.job,'succeeded',{token:rotated.workerToken,result:'first result'})).repeated,true);
  row=await member();
  assert.equal(row.status,'offline');
  assert.equal(row.lastSeen,null);

  const fourth=await call('jobs',request(d,'Fourth'));
  now+=1000;
  const stalled=await claim(rotated.workerToken);
  assert.equal(stalled.job.id,fourth.id);
  const lastActivity=now;
  now+=30*60*1000+1;
  row=await member();
  assert.equal(row.status,'running');
  assert.equal(row.lastSeen,lastActivity);
  assert.equal(row.available,false);
  assert.equal((await call('snapshot')).jobs.find(job=>job.id===fourth.id).state,'running');
  await call('members/'+worker.id+'/enabled',{enabled:false},owner);
  row=await member();
  assert.equal(row.status,'disabled');
  assert.equal(row.lastSeen,null);
  assert.equal((await call('snapshot')).jobs.find(job=>job.id===fourth.id).state,'cancelled');
  await finish(stalled.job,'succeeded',{token:rotated.workerToken,status:401});
  await call('members/'+worker.id+'/enabled',{enabled:true},owner);
  row=await member();
  assert.equal(row.status,'offline');
  assert.equal(row.lastSeen,null);
  await finish(stalled.job,'succeeded',{token:rotated.workerToken,status:409});
  assert.equal((await finish(claimed.job,'succeeded',{token:rotated.workerToken,result:'first result'})).repeated,true);
  row=await member();
  assert.equal(row.status,'offline');
  assert.equal(row.lastSeen,null);
 }finally{await app.close();fs.rmSync(base,{recursive:true,force:true});}
});

test('native worker cannot enter connector receipt semantics with a connector-shaped instanceId',async()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mcc-native-connector-shaped-'));
 const owner='isolated-owner-token';
 let now=2000000;
 const app=await createApp({dataDir:path.join(base,'data'),workspaceRoot:path.join(base,'work'),token:owner,
  officeOptions:{clock:()=>now,tickMs:60000}});
 try{
  const {port}=await app.listen(0,'127.0.0.1'),url='http://127.0.0.1:'+port;
  const call=async(route,body,token=owner)=>{
   const response=await fetch(url+'/api/office/'+route,{method:body===undefined?'GET':'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body)});
   const text=await response.text();
   assert.equal(response.status,200,text);
   return JSON.parse(text);
  };
  const d=await call('departments',{name:'Native collision fixture'});
  const worker=await call('members',{departmentId:d.id,name:'Worker',museUuid:randomUUID()});
  const task=await call('jobs',request(d,'Native task'));
  const device='mcc-muse-connector:'+worker.id;
  await call('worker/heartbeat',{instanceId:device,presence:'ready'},worker.workerToken);
  const {job}=await call('worker/claim',{instanceId:device},worker.workerToken);
  assert.equal(job.id,task.id);
  const lease={leaseId:job.leaseId,leaseVersion:job.leaseVersion,instanceId:device};
  await call('worker/jobs/'+task.id+'/start',lease,worker.workerToken);
  now+=1000;
  const finished=await call('worker/jobs/'+task.id+'/complete',
   {...lease,state:'succeeded',result:'native result',connectorReceipt:true},worker.workerToken);
  assert.equal(finished.state,'succeeded');
  const row=(await call('snapshot')).members.find(entry=>entry.id===worker.id);
  assert.equal(row.status,'offline');
  assert.equal(row.lastSeen,null);
  assert.equal(row.available,false);
  const stored=app.office.db.prepare('SELECT presence,last_seen FROM office_members WHERE id=?').get(worker.id);
  assert.equal(stored.presence,'offline');
  assert.equal(stored.last_seen,null);
 }finally{await app.close();fs.rmSync(base,{recursive:true,force:true});}
});

test('worker never executes twice on lost completion acknowledgement or ambiguous adapter error',async()=>{
 let executions=0,completions=0;
 const job={id:'job',leaseId:'lease',leaseVersion:1,title:'fixture',prompt:'fixture',leaseUntil:999999};
 const client=async(route)=>{if(route.endsWith('/heartbeat'))return {};if(route.endsWith('/claim'))return {job};if(route.endsWith('/complete')){completions++;if(completions===1)throw Error('lost response');}return {};};
 const worker=new OfficeWorker({client,adapter:{run:async()=>{executions++;return {state:'succeeded',result:'ok'};}}});
 assert.equal((await worker.tick()).state,'succeeded');assert.equal(executions,1);assert.equal(completions,2);
 const uncertain=new OfficeWorker({client,adapter:{run:async()=>{executions++;throw Error('unknown provider state');}}});
 assert.equal((await uncertain.tick()).state,'uncertain');assert.equal((await uncertain.tick()).state,'uncertain');assert.equal(executions,2);
 assert.throws(()=>createOfficeClient('http://example.com','a'.repeat(64)),/HTTPS/);
});

test('rolling daily limit prevents unbounded manager generated jobs even after finishing/cancelling',()=>fixture(f=>{
 const o=f.office,d=f.department('D',2),m=f.member(d.id,'M','manager');
 for(let i=0;i<100;i++){const t=o.submit(m.id,request(d,'Work '+i));o.cancelQueued(m.id,t.id);}
 assert.throws(()=>o.submit(m.id,request(d)),/24-hour task limit/);
 f.advance(86400001);assert.equal(o.submit(m.id,request(d)).state,'queued');
}));

test('simultaneous HTTP claims lease a single task once; owner-token setup is mandatory',async()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mcc-office-race-'));
 const app=await createApp({dataDir:path.join(base,'data'),workspaceRoot:path.join(base,'work'),token:'owner'});
 try{
  const {port}=await app.listen(0,'127.0.0.1'),url='http://127.0.0.1:'+port;
  const d=app.office.addDepartment({name:'A'}),a=app.office.addMember({departmentId:d.id,name:'A',museUuid:randomUUID()}),b=app.office.addMember({departmentId:d.id,name:'B',museUuid:randomUUID()});
  const clients=[createOfficeClient(url,a.workerToken),createOfficeClient(url,b.workerToken)];
  await Promise.all(clients.map((client,i)=>client('/api/office/worker/heartbeat',{instanceId:'node-'+i,presence:'ready'})));
  const task=app.office.submit('owner',request(d));
  const leases=await Promise.all(clients.map((client,i)=>client('/api/office/worker/claim',{instanceId:'node-'+i})));
  assert.equal(leases.filter(x=>x.job!==null).length,1);assert.equal(leases.find(x=>x.job).job.id,task.id);
 }finally{await app.close();fs.rmSync(base,{recursive:true,force:true});}
 const secondBase=fs.mkdtempSync(path.join(os.tmpdir(),'mcc-office-no-token-'));
 const local=await createApp({dataDir:path.join(secondBase,'data'),workspaceRoot:path.join(secondBase,'work')});
 try{const {port}=await local.listen(0,'127.0.0.1');const r=await fetch('http://127.0.0.1:'+port+'/api/office/snapshot');assert.equal(r.status,503);}
 finally{await local.close();fs.rmSync(secondBase,{recursive:true,force:true});}
});

test('owner-authorized manager plan atomically delegates and negotiates; completion cannot replay proposals',()=>fixture(f=>{
 const o=f.office,a=f.department('A'),b=f.department('B'),m=f.member(a.id,'M','manager'),n=f.member(b.id,'N','manager'),e=f.member(a.id,'E'),loan=f.member(b.id,'Loan');
 assert.throws(()=>o.submit(m.id,request(a,'forbidden',{mode:'manager_plan',targetMemberId:m.id})),/only owner/);
 assert.throws(()=>o.submit('owner',request(a,'wrong',{mode:'manager_plan',targetMemberId:e.id})),/only owner/);
 const id=o.submit('owner',request(a,'goal',{mode:'manager_plan',targetMemberId:m.id})).id;
 ready(o,m);const job=o.claim(m.id,{instanceId:instance}).job;assert.equal(job.mode,'manager_plan');
 o.transition(m.id,id,lease(job),'start');
 const result=JSON.stringify({tasks:[{title:'delegated',prompt:'do work',targetMemberId:e.id}],transfers:[{memberId:loan.id,durationMinutes:60}],messages:[{recipientId:n.id,content:'need help'}]});
 const done={...lease(job),state:'succeeded',result};
 assert.equal(o.transition(m.id,id,done,'complete').planStatus,'applied');
 assert.equal(o.transition(m.id,id,done,'complete').repeated,true);
 const view=o.snapshot();assert.equal(view.jobs.filter(j=>j.title==='delegated').length,1);assert.equal(view.transfers.length,1);assert.equal(view.messages.length,1);
 assert.equal(view.jobs.find(j=>j.id===id).planStatus,'applied');
 assert.equal(o.workerSelf(m.id).museUuid,m.museUuid);
}));
test('one invalid proposal rolls back entire manager batch, normal chat cannot trigger plan',()=>fixture(f=>{
 const o=f.office,a=f.department('A'),b=f.department('B'),m=f.member(a.id,'M','manager'),e=f.member(b.id,'E');
 let jobId=o.submit('owner',request(a,'plan',{mode:'manager_plan',targetMemberId:m.id})).id;ready(o,m);
 let job=o.claim(m.id,{instanceId:instance}).job;o.transition(m.id,jobId,lease(job),'start');
 const result=JSON.stringify({tasks:[{title:'first',prompt:'valid'},{title:'bad',prompt:'invalid',targetMemberId:e.id}]});
 assert.equal(o.transition(m.id,jobId,{...lease(job),state:'succeeded',result},'complete').planStatus,'rejected');
 assert.equal(o.snapshot().jobs.length,1);
 jobId=o.submit('owner',request(a,'ordinary',{targetMemberId:m.id})).id;ready(o,m);job=o.claim(m.id,{instanceId:instance}).job;o.transition(m.id,jobId,lease(job),'start');
 assert.equal(o.transition(m.id,jobId,{...lease(job),state:'succeeded',result},'complete').planStatus,null);assert.equal(o.snapshot().jobs.length,2);
}));

test('native worker bridge against real HTTP scheduler: manager delegates and employee sends exactly once (simulated native responses)',async()=>{
 const {NativeOfficeWorker,nativeOfficeClient}=await import('../app/src/office-native-worker.ts');
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mcc-native-http-'));
 const app=await createApp({dataDir:path.join(base,'data'),workspaceRoot:path.join(base,'work'),token:'owner'});
 try{
  const {port}=await app.listen(0,'127.0.0.1'),url='http://127.0.0.1:'+port,o=app.office;
  const d=o.addDepartment({name:'Tech'}),manager=o.addMember({departmentId:d.id,name:'Manager',museUuid:randomUUID(),role:'manager'}),employee=o.addMember({departmentId:d.id,name:'Employee',museUuid:randomUUID()});
  const goal=o.submit('owner',request(d,'Plan',{targetMemberId:manager.id,mode:'manager_plan'}));
  const snapshot=(m)=>({accounts:[{providerId:'muse',uuid:m.museUuid,authState:'authenticated'}],providers:[{id:'muse',enabled:true}],conflicts:[],settings:{},groupChats:[],cueDirectChats:[]});
  function native(m,reply){
   let calls=0,current=snapshot(m),final;
   return {get calls(){return calls;},invoke:async(cmd,args)=>{
    if(cmd==='get_manager_state'){if(final){current=final;final=null;}return current;}
    assert.equal(cmd,'send_direct_message');assert.equal(args.uuid,m.museUuid);assert.equal(args.providerId,'muse');calls++;
    const user={id:randomUUID(),role:'user',status:'done',content:'[MCC-OFFICE:'+args.officeJobId+']\n'+args.content};
    const msg={id:randomUUID(),replyToId:user.id,role:'assistant',sender:{providerId:'muse',uuid:m.museUuid},status:'streaming',content:'正在工作'};
    current={...snapshot(m),cueDirectChats:[{providerId:'muse',accountUuid:m.museUuid,messages:[user,msg]}]};
    final={...snapshot(m),cueDirectChats:[{providerId:'muse',accountUuid:m.museUuid,messages:[user,{...msg,status:'done',content:reply}]}]};
    return current;
   }};
  }
  const mNative=native(manager,JSON.stringify({tasks:[{title:'Delegated',prompt:'approved fixture work',targetMemberId:employee.id}]})),eNative=native(employee,'fixture terminal result');
  const mWorker=new NativeOfficeWorker(manager.museUuid,nativeOfficeClient(url,manager.workerToken),mNative.invoke,()=>{},async()=>{});
  const eWorker=new NativeOfficeWorker(employee.museUuid,nativeOfficeClient(url,employee.workerToken),eNative.invoke,()=>{},async()=>{});
  await mWorker.connect();await eWorker.connect();await mWorker.tick();await eWorker.tick();
  const jobs=o.snapshot().jobs;
  assert.equal(jobs.find(j=>j.id===goal.id).planStatus,'applied');assert.equal(jobs.find(j=>j.title==='Delegated').state,'succeeded');
  assert.equal(jobs.find(j=>j.title==='Delegated').result,'fixture terminal result');
  assert.equal(mNative.calls,1);assert.equal(eNative.calls,1);
 }finally{await app.close();fs.rmSync(base,{recursive:true,force:true});}
});

test('3D transfer interpolates only real member changes with stable desk coordinates',()=>{
 const departments=[{id:'a',name:'A'},{id:'b',name:'B'}];
 const e={id:'e',name:'Muse',role:'employee',status:'ready',effectiveDepartmentId:'a'};
 const before=layoutOffice({departments,members:[e]});
 const after=layoutOffice({departments,members:[{...e,effectiveDepartmentId:'b'}]});
 const mid=transitionOffice(before,after,.5),p=mid.people[0];
 assert.equal(p.walking,true);assert.equal(p.x,after.people[0].x);
 assert.ok(Math.abs(p.avatarX-((before.people[0].x+after.people[0].x)/2+.5))<1e-9);
 assert.equal(transitionOffice(before,after,1).people[0].walking,undefined);
 assert.equal(transitionOffice(before,before,.5).people[0].walking,undefined);
 const resumed=transitionOffice(mid,after,0).people[0];
 assert.equal(resumed.walking,true);
 assert.equal(resumed.avatarX,p.avatarX);
 assert.equal(resumed.avatarZ,p.avatarZ);
 assert.ok(officeMesh(mid).every(Number.isFinite));
});

test('3D camera fit keeps rooms inside wide and portrait viewports',()=>{
 const departments=[{id:'a',name:'A'},{id:'b',name:'B'},{id:'c',name:'C'}];
 const members=[{id:'e1',name:'Muse 1',role:'manager',status:'ready',effectiveDepartmentId:'a'},
   {id:'e2',name:'Muse 2',role:'employee',status:'ready',effectiveDepartmentId:'b'},
   {id:'e3',name:'Muse 3',role:'employee',status:'ready',effectiveDepartmentId:'c'}];
 const layout=layoutOffice({departments,members});
 const base={yaw:.6,pitch:.73,target:[...layout.center],distance:layout.extent*2};
 const distances=[];
 for(const [width,height] of [[1000,530],[390,844]]){
   const distance=fitCameraDistance(layout,base,width,height,.86);
   distances.push(distance);
   const matrix=cameraMatrix({...base,distance},width,height);
   let checked=0;
   for(const r of layout.rooms){
     for(const x of [r.x-r.width/2,r.x+r.width/2])for(const y of [0,3])for(const z of [r.z-r.depth/2,r.z+r.depth/2]){
       const w=matrix[3]*x+matrix[7]*y+matrix[11]*z+matrix[15];
       assert.ok(w>0);
       const nx=Math.abs((matrix[0]*x+matrix[4]*y+matrix[8]*z+matrix[12])/w);
       const ny=Math.abs((matrix[1]*x+matrix[5]*y+matrix[9]*z+matrix[13])/w);
       assert.ok(nx<=.95,`nx ${nx}`);assert.ok(ny<=.95,`ny ${ny}`);checked++;
     }
   }
   assert.ok(checked>0);
 }
 assert.ok(distances[1]>distances[0],'portrait viewport needs a larger distance');
});

test('native worker may immediately quarantine only its own exact lease',()=>fixture(f=>{
 const o=f.office,d=f.department('A'),m=f.member(d.id,'M'),n=f.member(d.id,'Other');
 const t=o.submit('owner',request(d));ready(o,m);const job=o.claim(m.id,{instanceId:instance}).job;
 assert.throws(()=>o.transition(n.id,t.id,lease(job),'uncertain'),/not found/);
 assert.throws(()=>o.transition(m.id,t.id,{...lease(job),leaseVersion:99},'uncertain'),/lease mismatch/);
 o.transition(m.id,t.id,lease(job),'start');
 assert.equal(o.transition(m.id,t.id,lease(job),'uncertain').state,'uncertain');
 assert.equal(o.snapshot().jobs.find(j=>j.id===t.id).state,'uncertain');
 assert.throws(()=>o.transition(m.id,t.id,{...lease(job),state:'succeeded',result:'late'},'complete'),/expired/);
}));

test('manager connector surface exposes scope-limited dispatch and rejects employees',async()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mcc-manager-connector-'));
 const owner='isolated-owner-token';
 const app=await createApp({dataDir:path.join(base,'data'),workspaceRoot:path.join(base,'work'),token:owner});
 try{
  const {port}=await app.listen(0,'127.0.0.1');
  const call=async(method,pathname,{token=owner,body}={})=>{
   const response=await fetch('http://127.0.0.1:'+port+pathname,{
    method,headers:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},
    body:body?JSON.stringify(body):undefined,
   });
   return {status:response.status,data:await response.json()};
  };
  const department=(await call('POST','/api/office/departments',{body:{name:'Manager dispatch fixture'}})).data;
  const manager=(await call('POST','/api/office/members',{body:{departmentId:department.id,name:'Manager',role:'manager',museUuid:randomUUID()}})).data;
  const employee=(await call('POST','/api/office/members',{body:{departmentId:department.id,name:'Employee',museUuid:randomUUID()}})).data;
  const scope=await call('GET','/api/office/worker/manager',{token:manager.workerToken});
  assert.equal(scope.status,200,scope.data.error);
  assert.equal(scope.data.department.id,department.id);
  assert.ok(scope.data.managedDepartmentIds.includes(department.id));
  assert.ok(scope.data.members.some(m=>m.id===employee.id));
  const task={departmentId:department.id,requestId:randomUUID(),title:'Manager-created task',prompt:'Synthetic manager dispatch',priority:1,targetMemberId:employee.id,mode:'task'};
  const created=await call('POST','/api/office/worker/manager/jobs',{token:manager.workerToken,body:task});
  assert.equal(created.status,200,created.data.error);
  assert.equal(created.data.state,'queued');
  const repeated=await call('POST','/api/office/worker/manager/jobs',{token:manager.workerToken,body:task});
  assert.equal(repeated.status,200,repeated.data.error);
  assert.equal(repeated.data.repeated,true);
  const employeeScope=await call('GET','/api/office/worker/manager',{token:employee.workerToken});
  assert.equal(employeeScope.status,403);
  const employeeCreate=await call('POST','/api/office/worker/manager/jobs',{token:employee.workerToken,body:{...task,requestId:randomUUID(),title:'Employee attempt'}});
  assert.equal(employeeCreate.status,403);
  const employeeCancel=await call('POST','/api/office/worker/manager/jobs/'+created.data.id+'/cancel',{token:employee.workerToken});
  assert.equal(employeeCancel.status,403);
  const otherDepartment=(await call('POST','/api/office/departments',{body:{name:'Other manager dispatch fixture'}})).data;
  const otherTask=await call('POST','/api/office/jobs',{body:{departmentId:otherDepartment.id,requestId:randomUUID(),title:'Other department task',prompt:'Synthetic other department task',priority:1}});
  assert.equal(otherTask.status,200,otherTask.data.error);
  const crossDepartmentCancel=await call('POST','/api/office/worker/manager/jobs/'+otherTask.data.id+'/cancel',{token:manager.workerToken});
  assert.equal(crossDepartmentCancel.status,403);
  const cancelled=await call('POST','/api/office/worker/manager/jobs/'+created.data.id+'/cancel',{token:manager.workerToken});
  assert.equal(cancelled.status,200,cancelled.data.error);
  assert.equal(cancelled.data.state,'cancelled');
  const cancelAgain=await call('POST','/api/office/worker/manager/jobs/'+created.data.id+'/cancel',{token:manager.workerToken});
  assert.equal(cancelAgain.status,409);
  const employeeDismiss=await call('POST','/api/office/worker/manager/members/'+employee.id+'/dismiss',{token:employee.workerToken});
  assert.equal(employeeDismiss.status,403);
  const dismissed=await call('POST','/api/office/worker/manager/members/'+employee.id+'/dismiss',{token:manager.workerToken});
  assert.equal(dismissed.status,200,dismissed.data.error);
  assert.equal(dismissed.data.inTalentPool,true);
  assert.equal(dismissed.data.cancelledJobs,0);
  const afterDismiss=await call('GET','/api/office/worker/manager',{token:manager.workerToken});
  assert.ok(!afterDismiss.data.members.some(m=>m.id===employee.id));
  assert.ok(afterDismiss.data.talentPool.some(m=>m.id===employee.id));
  const repeatedDismiss=await call('POST','/api/office/worker/manager/members/'+employee.id+'/dismiss',{token:manager.workerToken});
  assert.equal(repeatedDismiss.status,200,repeatedDismiss.data.error);
  assert.equal(repeatedDismiss.data.repeated,true);
  const ownerOnlyPlan=await call('POST','/api/office/worker/manager/jobs',{token:manager.workerToken,body:{departmentId:department.id,requestId:randomUUID(),title:'Owner-only plan',prompt:'Not available via manager token',targetMemberId:manager.id,mode:'manager_plan'}});
  assert.equal(ownerOnlyPlan.status,403);
 }finally{await app.close();fs.rmSync(base,{recursive:true,force:true});}
});

test('member messages: scoped manager/employee contacts, read receipts, idempotency, loan rule, and running task untouched',()=>fixture(f=>{
 const o=f.office;
 const a=f.department('A'),b=f.department('B');
 const ma=f.member(a.id,'MA','manager'),mb=f.member(b.id,'MB','manager');
 const ea=f.member(a.id,'EA'),ea2=f.member(a.id,'EA2'),eb=f.member(b.id,'EB'),outsider=f.member(b.id,'Outsider');
 // Manager -> managed employee is stored as inboxed, not pushed or read.
 const first=o.sendMemberMessage(ma.id,{recipientId:ea.id,content:'status?',requestId:'m1'});
 assert.equal(first.state,'inboxed');assert.equal(first.readAt,null);assert.equal(first.repeated,false);
 const repeated=o.sendMemberMessage(ma.id,{recipientId:ea.id,content:'status?',requestId:'m1'});
 assert.equal(repeated.id,first.id);assert.equal(repeated.repeated,true);
 assert.throws(()=>o.sendMemberMessage(ma.id,{recipientId:ea.id,content:'changed',requestId:'m1'}),/already used/);
 let inbox=o.listMessages(ea.id);
 assert.equal(inbox.messages.length,1);assert.equal(inbox.unreadCount,1);
 assert.equal(inbox.messages[0].direction,'received');assert.equal(inbox.messages[0].state,'inboxed');
 assert.deepEqual(inbox.contacts,[{id:ma.id,name:'MA',role:'manager'}]);
 // Employee -> own manager is allowed; lateral and cross-scope contacts are not.
 const reply=o.sendMemberMessage(ea.id,{recipientId:ma.id,content:'working',requestId:'r1'});
 assert.equal(reply.senderId,ea.id);assert.equal(reply.state,'inboxed');
 assert.throws(()=>o.sendMemberMessage(ea.id,{recipientId:ea2.id,content:'lateral',requestId:'r2'}),/permission/);
 assert.throws(()=>o.sendMemberMessage(ea.id,{recipientId:mb.id,content:'cross manager',requestId:'r3'}),/permission/);
 assert.throws(()=>o.sendMemberMessage(mb.id,{recipientId:ea.id,content:'cross employee',requestId:'r4'}),/permission/);
 assert.throws(()=>o.sendMemberMessage(ma.id,{recipientId:ma.id,content:'self?',requestId:'r5'}),/yourself/);
 // Only the recipient can mark read; sender/outsider get 403/404; repeat is idempotent.
 assert.throws(()=>o.markMessageRead(ma.id,first.id),/recipient/);
 assert.throws(()=>o.markMessageRead(outsider.id,first.id),/not found/);
 const read=o.markMessageRead(ea.id,first.id);
 assert.equal(read.state,'read');assert.ok(read.readAt!=null);assert.equal(read.repeated,false);
 const readAgain=o.markMessageRead(ea.id,first.id);
 assert.equal(readAgain.repeated,true);assert.equal(readAgain.readAt,read.readAt);
 // Sender re-reads the persistent read receipt; the employee's reply is unread.
 let managerInbox=o.listMessages(ma.id);
 assert.equal(managerInbox.messages.find(m=>m.id===first.id).state,'read');
 assert.equal(managerInbox.unreadCount,1);
 assert.deepEqual(managerInbox.contacts.map(c=>c.id).sort(),[ea.id,ea2.id,mb.id].sort());
 // Existing manager<->manager collaboration (cross-department) stays allowed.
 assert.ok(o.sendManagerMessage(ma.id,{recipientId:mb.id,content:'coordinate',requestId:'c1'}).id);
 assert.ok(o.sendMemberMessage(ma.id,{recipientId:mb.id,content:'coordinate 2',requestId:'c2'}).id);
 assert.throws(()=>o.sendManagerMessage(ea.id,{recipientId:ma.id,content:'not manager route',requestId:'e1'}),/manager role required/);
 // Active loan: the destination manager can message the borrowed employee, the
 // source manager cannot, and the employee can only reply to the destination.
 ready(o,ea);
 const loan=o.requestTransfer(mb.id,{memberId:ea.id,destinationId:b.id,durationMinutes:30,requestId:'loan1'});
 o.decideTransfer(ma.id,loan.id,{decision:'approve'});
 assert.equal(o.effectiveDepartment(ea),b.id);
 assert.ok(o.sendMemberMessage(mb.id,{recipientId:ea.id,content:'loan work',requestId:'l1'}).id);
 assert.throws(()=>o.sendMemberMessage(ma.id,{recipientId:ea.id,content:'old manager',requestId:'l2'}),/permission/);
 assert.ok(o.sendMemberMessage(ea.id,{recipientId:mb.id,content:'loan reply',requestId:'l3'}).id);
 assert.throws(()=>o.sendMemberMessage(ea.id,{recipientId:ma.id,content:'old manager reply',requestId:'l4'}),/permission/);
 assert.deepEqual(o.listMessages(ea.id).contacts,[{id:mb.id,name:'MB',role:'manager'}]);
 // A running job and its lease/presence are never touched by message actions.
 const task=o.submit('owner',request(b,'Running task'));
 ready(o,eb);
 const job=o.claim(eb.id,{instanceId:instance}).job;
 assert.equal(job.id,task.id);
 o.transition(eb.id,job.id,lease(job),'start');
 const jobBefore=o.db.prepare('SELECT * FROM office_jobs WHERE id=?').get(task.id);
 const memberBefore=o.db.prepare('SELECT * FROM office_members WHERE id=?').get(eb.id);
 const ping=o.sendMemberMessage(mb.id,{recipientId:eb.id,content:'ping while running',requestId:'run1'});
 const ebInbox=o.listMessages(eb.id);
 assert.equal(ebInbox.unreadCount,1);assert.equal(ebInbox.messages[0].id,ping.id);
 assert.equal(ebInbox.messages[0].state,'inboxed');
 o.markMessageRead(eb.id,ping.id);
 const pong=o.sendMemberMessage(eb.id,{recipientId:mb.id,content:'pong while running',requestId:'run2'});
 assert.equal(pong.state,'inboxed');
 assert.deepEqual(o.db.prepare('SELECT * FROM office_jobs WHERE id=?').get(task.id),jobBefore);
 assert.deepEqual(o.db.prepare('SELECT * FROM office_members WHERE id=?').get(eb.id),memberBefore);
 assert.equal(o.db.prepare('SELECT COUNT(*) AS n FROM office_jobs').get().n,1);
}));

test('old office_manager_messages database migrates additively, keeps history and read receipts across reopen',()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'office-message-migrate-'));
 setVaultKeyFile(path.join(base,'key'));
 const file=path.join(base,'office.db');
 let db=new DatabaseSync(file);db.exec('PRAGMA foreign_keys=ON');
 try{
  let office=new OfficeScheduler(db,{clock:()=>100000});
  const d=office.addDepartment({name:'Legacy'});
  const m1=office.addMember({departmentId:d.id,name:'M1',role:'manager',museUuid:randomUUID()});
  const m2=office.addMember({departmentId:d.id,name:'M2',role:'manager',museUuid:randomUUID()});
  const sent=office.sendManagerMessage(m1.id,{recipientId:m2.id,content:'legacy message',requestId:'legacy-1'});
  // Rebuild only the message table with the pre-read_at schema, keeping the
  // encrypted content, dedupe key and created_at exactly as an old database.
  db.exec('ALTER TABLE office_manager_messages RENAME TO office_manager_messages_new');
  db.exec(`CREATE TABLE office_manager_messages (
   id TEXT PRIMARY KEY, sender_id TEXT NOT NULL REFERENCES office_members(id),
   recipient_id TEXT NOT NULL REFERENCES office_members(id), dedupe_key TEXT NOT NULL, request_hash TEXT NOT NULL, content TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(sender_id,dedupe_key)
  )`);
  db.exec('INSERT INTO office_manager_messages(id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at) SELECT id,sender_id,recipient_id,dedupe_key,request_hash,content,created_at FROM office_manager_messages_new');
  db.exec('DROP TABLE office_manager_messages_new');
  db.close();
  db=new DatabaseSync(file);db.exec('PRAGMA foreign_keys=ON');
  office=new OfficeScheduler(db,{clock:()=>200000});
  const columns=new Set(db.prepare('PRAGMA table_info(office_manager_messages)').all().map(c=>c.name));
  assert.ok(columns.has('read_at'));
  const indexes=new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index' AND tbl_name='office_manager_messages'").all().map(i=>i.name));
  assert.ok(indexes.has('office_manager_messages_recipient_read'));
  assert.ok(indexes.has('office_manager_messages_sender_created'));
  let inbox=office.listMessages(m2.id);
  assert.equal(inbox.messages.length,1);
  assert.equal(inbox.messages[0].id,sent.id);
  assert.equal(inbox.messages[0].content,'legacy message');
  assert.equal(inbox.messages[0].state,'inboxed');assert.equal(inbox.messages[0].readAt,null);
  const read=office.markMessageRead(m2.id,sent.id);
  assert.equal(read.state,'read');assert.equal(read.readAt,200000);
  db.close();
  db=new DatabaseSync(file);db.exec('PRAGMA foreign_keys=ON');
  office=new OfficeScheduler(db,{clock:()=>300000});
  inbox=office.listMessages(m1.id);
  assert.equal(inbox.messages[0].id,sent.id);
  assert.equal(inbox.messages[0].state,'read');assert.equal(inbox.messages[0].readAt,200000);
  assert.equal(inbox.messages[0].content,'legacy message');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 }finally{try{db.close();}catch{}fs.rmSync(base,{recursive:true,force:true});}
});

test('real HTTP: manager and running employee exchange inboxed/read messages without touching the running task',async()=>{
 const base=fs.mkdtempSync(path.join(os.tmpdir(),'mcc-office-messages-http-'));
 const owner='isolated-owner-token';
 const app=await createApp({dataDir:path.join(base,'data'),workspaceRoot:path.join(base,'work'),token:owner});
 try{
  const {port}=await app.listen(0,'127.0.0.1');
  const url='http://127.0.0.1:'+port;
  const call=async(route,body,token=owner,status=200)=>{
   const response=await fetch(url+route,{method:body===undefined?'GET':'POST',
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:body===undefined?undefined:JSON.stringify(body)});
   const data=await response.json();
   assert.equal(response.status,status,data.error);
   return data;
  };
  const dA=await call('/api/office/departments',{name:'消息部门甲'});
  const dB=await call('/api/office/departments',{name:'消息部门乙'});
  const dC=await call('/api/office/departments',{name:'消息隔离部门'});
  const ma=await call('/api/office/members',{departmentId:dA.id,name:'合成经理甲',role:'manager',museUuid:randomUUID()});
  const mb=await call('/api/office/members',{departmentId:dB.id,name:'合成经理乙',role:'manager',museUuid:randomUUID()});
  const ea=await call('/api/office/members',{departmentId:dA.id,name:'合成下属甲',museUuid:randomUUID()});
  const ea2=await call('/api/office/members',{departmentId:dA.id,name:'合成借调下属',museUuid:randomUUID()});
  const eb=await call('/api/office/members',{departmentId:dB.id,name:'合成下属乙',museUuid:randomUUID()});
  const out=await call('/api/office/members',{departmentId:dC.id,name:'隔离外人',museUuid:randomUUID()});
  // Worker-token isolation: employee tokens cannot use the manager route,
  // owner tokens cannot use worker routes.
  await call('/api/office/worker/manager/messages',{recipientId:ma.id,content:'not allowed',requestId:'emp-mgr-1'},ea.workerToken,403);
  await call('/api/office/worker/messages',undefined,owner,401);
  await call('/api/office/worker/connector/messages',undefined,owner,401);
  // Put the employee into a real running leased task via the connector.
  const job=await call('/api/office/jobs',request(dA,'Running task',{targetMemberId:ea.id}));
  const claimed=await call('/api/office/worker/connector/claim',{},ea.workerToken);
  assert.equal(claimed.state,'running');assert.equal(claimed.job.id,job.id);
  assert.equal(claimed.messaging.available,true);assert.equal(claimed.messaging.pullOnly,true);
  assert.equal(claimed.messaging.unreadCount,0);
  assert.equal(claimed.messaging.read,'GET /api/office/worker/connector/messages');
  const jobBefore=app.office.db.prepare('SELECT * FROM office_jobs WHERE id=?').get(job.id);
  const eaBefore=app.office.db.prepare('SELECT * FROM office_members WHERE id=?').get(ea.id);
  assert.equal(jobBefore.state,'running');assert.equal(eaBefore.presence,'busy');
  // Manager -> managed employee while the employee task is running.
  const m1=await call('/api/office/worker/manager/messages',{recipientId:ea.id,content:'当前进度？',requestId:'http-m1'},ma.workerToken);
  assert.equal(m1.senderId,ma.id);assert.equal(m1.recipientId,ea.id);
  assert.equal(m1.state,'inboxed');assert.equal(m1.readAt,null);assert.equal(m1.repeated,false);
  // Employee pulls from the independent connector tool while still running.
  const eaInbox=await call('/api/office/worker/connector/messages',undefined,ea.workerToken);
  assert.equal(eaInbox.messages.length,1);assert.equal(eaInbox.unreadCount,1);
  assert.equal(eaInbox.messages[0].id,m1.id);assert.equal(eaInbox.messages[0].state,'inboxed');
  assert.equal(eaInbox.messages[0].direction,'received');
  assert.deepEqual(eaInbox.contacts,[{id:ma.id,name:'合成经理甲',role:'manager'}]);
  assert.deepEqual(Object.keys(eaInbox.contacts[0]).sort(),['id','name','role']);
  assert.ok(!JSON.stringify(eaInbox).includes(ea.workerToken));
  assert.ok(!JSON.stringify(eaInbox).includes(ea.museUuid));
  const eaUnread=await call('/api/office/worker/connector/messages?unreadOnly=true',undefined,ea.workerToken);
  assert.deepEqual(eaUnread.messages.map(m=>m.id),[m1.id]);
  assert.equal(eaUnread.messages[0].state,'inboxed');
  // Mark read is explicit, recipient-only and idempotent.
  await call('/api/office/worker/connector/messages/'+m1.id+'/read',{},ma.workerToken,403);
  await call('/api/office/worker/connector/messages/'+m1.id+'/read',{},out.workerToken,404);
  const read=await call('/api/office/worker/connector/messages/'+m1.id+'/read',{},ea.workerToken);
  assert.equal(read.state,'read');assert.ok(read.readAt!=null);assert.equal(read.repeated,false);
  const readAgain=await call('/api/office/worker/connector/messages/'+m1.id+'/read',{},ea.workerToken);
  assert.equal(readAgain.repeated,true);assert.equal(readAgain.readAt,read.readAt);
  // Manager sees the persistent read receipt and only its authorized contacts.
  let managerInbox=await call('/api/office/worker/messages',undefined,ma.workerToken);
  assert.equal(managerInbox.messages.find(m=>m.id===m1.id).state,'read');
  assert.equal(managerInbox.messages.find(m=>m.id===m1.id).readAt,read.readAt);
  assert.equal(managerInbox.unreadCount,0);
  assert.deepEqual(managerInbox.contacts.map(c=>c.id).sort(),[ea.id,ea2.id,mb.id].sort());
  assert.ok(!managerInbox.contacts.some(c=>c.id===eb.id||c.id===out.id));
  // Employee replies through the general org route; manager marks it read.
  const reply=await call('/api/office/worker/messages',{recipientId:ma.id,content:'正在处理，稍后汇报',requestId:'http-r1'},ea.workerToken);
  assert.equal(reply.senderId,ea.id);assert.equal(reply.state,'inboxed');
  managerInbox=await call('/api/office/worker/connector/messages',undefined,ma.workerToken);
  assert.equal(managerInbox.unreadCount,1);
  assert.equal(managerInbox.messages.find(m=>m.id===reply.id).state,'inboxed');
  const replyRead=await call('/api/office/worker/connector/messages/'+reply.id+'/read',{},ma.workerToken);
  assert.equal(replyRead.state,'read');
  const employeeInbox=await call('/api/office/worker/connector/messages',undefined,ea.workerToken);
  assert.equal(employeeInbox.messages.find(m=>m.id===reply.id).state,'read');
  assert.equal(employeeInbox.messages.find(m=>m.id===reply.id).readAt,replyRead.readAt);
  // Retrying the same request is idempotent; changed content with the same id conflicts.
  const m1Again=await call('/api/office/worker/manager/messages',{recipientId:ea.id,content:'当前进度？',requestId:'http-m1'},ma.workerToken);
  assert.equal(m1Again.id,m1.id);assert.equal(m1Again.repeated,true);
  await call('/api/office/worker/manager/messages',{recipientId:ea.id,content:'篡改内容',requestId:'http-m1'},ma.workerToken,409);
  assert.equal(app.office.db.prepare("SELECT COUNT(*) AS n FROM office_manager_messages WHERE sender_id=? AND dedupe_key='http-m1'").get(ma.id).n,1);
  // Isolation: outsider sees nothing and cannot message or read others' mail;
  // cross-department employee contacts and lateral employee messages are denied.
  const outInbox=await call('/api/office/worker/messages',undefined,out.workerToken);
  assert.deepEqual(outInbox.messages,[]);assert.equal(outInbox.unreadCount,0);assert.deepEqual(outInbox.contacts,[]);
  await call('/api/office/worker/messages',{recipientId:ea.id,content:'越权',requestId:'out-1'},out.workerToken,403);
  await call('/api/office/worker/messages',{recipientId:ma.id,content:'越权',requestId:'out-2'},out.workerToken,403);
  await call('/api/office/worker/connector/messages/'+m1.id+'/read',{},eb.workerToken,404);
  const ebInbox=await call('/api/office/worker/messages',undefined,eb.workerToken);
  assert.deepEqual(ebInbox.messages,[]);
  assert.deepEqual(ebInbox.contacts,[{id:mb.id,name:'合成经理乙',role:'manager'}]);
  await call('/api/office/worker/messages',{recipientId:ea.id,content:'横向',requestId:'eb-1'},eb.workerToken,403);
  await call('/api/office/worker/messages',{recipientId:ea.id,content:'跨部门经理',requestId:'mb-1'},mb.workerToken,403);
  await call('/api/office/worker/messages',{recipientId:eb.id,content:'跨部门经理',requestId:'ma-1'},ma.workerToken,403);
  // Existing manager<->manager cross-department collaboration remains intact.
  const cross=await call('/api/office/worker/manager/messages',{recipientId:ma.id,content:'经理协作',requestId:'http-cross-1'},mb.workerToken);
  assert.equal(cross.state,'inboxed');
  // Active loan follows the existing effective-department rule over HTTP.
  await call('/api/office/worker/heartbeat',{instanceId:'loan-node',presence:'ready'},ea2.workerToken);
  const transfer=await call('/api/office/transfers',{memberId:ea2.id,destinationId:dB.id,durationMinutes:30,requestId:'http-loan-1'});
  await call('/api/office/transfers/'+transfer.id+'/decision',{decision:'approve'});
  const loanMsg=await call('/api/office/worker/connector/messages',{recipientId:ea2.id,content:'借调期间联系',requestId:'http-loan-msg'},mb.workerToken);
  assert.equal(loanMsg.state,'inboxed');
  await call('/api/office/worker/connector/messages',{recipientId:ea2.id,content:'原经理越权',requestId:'http-loan-deny'},ma.workerToken,403);
  const loanInbox=await call('/api/office/worker/messages',undefined,ea2.workerToken);
  assert.deepEqual(loanInbox.contacts,[{id:mb.id,name:'合成经理乙',role:'manager'}]);
  assert.equal(loanInbox.messages.find(m=>m.id===loanMsg.id).state,'inboxed');
  // No new task, no lease/version/expiry change, no presence/heartbeat change.
  assert.deepEqual(app.office.db.prepare('SELECT * FROM office_jobs WHERE id=?').get(job.id),jobBefore);
  assert.deepEqual(app.office.db.prepare('SELECT * FROM office_members WHERE id=?').get(ea.id),eaBefore);
  assert.equal(app.office.db.prepare('SELECT COUNT(*) AS n FROM office_jobs').get().n,1);
  // Connector OpenAPI exposes independent message operations and claim hint.
  const spec=await fetch(url+'/mcc-office-connector.openapi.json');
  assert.equal(spec.status,200);
  const document=await spec.json();
  const operations=document.paths;
  assert.equal(operations['/api/office/worker/connector/claim'].post.operationId,'claimOfficeTask');
  assert.equal(operations['/api/office/worker/connector/messages'].get.operationId,'readOfficeMessages');
  assert.equal(operations['/api/office/worker/connector/messages'].post.operationId,'sendOfficeMessage');
  assert.equal(operations['/api/office/worker/connector/messages/{id}/read'].post.operationId,'markOfficeMessageRead');
  assert.ok(operations['/api/office/worker/connector/claim'].post.responses['200'].content['application/json'].schema.properties.messaging);
  assert.ok(operations['/api/office/worker/connector/messages'].get.responses['200'].content['application/json'].schema.properties.contacts);
  assert.match(document.info.description,/pull-based/i);
 }finally{await app.close();fs.rmSync(base,{recursive:true,force:true});}
});

test('unreadOnly drains oldest unread beyond the newest 100 inbox messages',()=>fixture(f=>{
 const o=f.office,d=f.department('D'),m=f.member(d.id,'M','manager'),e=f.member(d.id,'E');
 const unread=[];
 for(let i=0;i<3;i++){f.advance(1);unread.push(o.sendMemberMessage(m.id,{recipientId:e.id,content:'unread '+i,requestId:'u'+i}).id);}
 for(let i=0;i<100;i++){f.advance(1);o.sendMemberMessage(e.id,{recipientId:m.id,content:'reply '+i,requestId:'p'+i});}
 const newest=o.listMessages(e.id);
 assert.equal(newest.messages.length,100);assert.equal(newest.unreadCount,3);
 assert.ok(!newest.messages.some(message=>message.id===unread[0]));
 let pending=o.listMessages(e.id,{unreadOnly:'true'});
 assert.deepEqual(pending.messages.map(message=>message.id),unread);
 assert.ok(pending.messages.every(message=>message.direction==='received'&&message.state==='inboxed'));
 o.markMessageRead(e.id,unread[0]);
 pending=o.listMessages(e.id,{unreadOnly:true});
 assert.deepEqual(pending.messages.map(message=>message.id),unread.slice(1));
 assert.equal(pending.unreadCount,2);
 assert.throws(()=>o.listMessages(e.id,{unreadOnly:'maybe'}),/invalid unreadOnly/);
}));

test('connector OpenAPI 0.7.0 preserves all 7 contract 0.6.0 operations and adds inbox and artifact actions',()=>{
 const testDir=path.dirname(fileURLToPath(import.meta.url));
 const contract=JSON.parse(fs.readFileSync(path.join(testDir,'fixtures','office-connector-contract-v0.6.0.json'),'utf8'));
 const candidate=JSON.parse(fs.readFileSync(path.join(testDir,'..','public','mcc-office-connector.openapi.json'),'utf8'));
 assert.equal(contract.info.version,'0.6.0');
  assert.equal(candidate.info.version,'0.7.0');
 const expectedContract={
  '/api/office/worker/self':{get:'checkOfficeConnectorIdentity'},
  '/api/office/worker/connector/claim':{post:'claimOfficeTask'},
  '/api/office/worker/connector/jobs/{id}/complete':{post:'completeOfficeTask'},
  '/api/office/worker/manager':{get:'getManagerOfficeScope'},
  '/api/office/worker/manager/jobs':{post:'createManagedOfficeTask'},
  '/api/office/worker/manager/jobs/{id}/cancel':{post:'cancelManagedOfficeTask'},
  '/api/office/worker/manager/members/{id}/dismiss':{post:'dismissManagedMember'},
 };
 const contractOps=Object.fromEntries(Object.entries(contract.paths).map(([p,item])=>[p,Object.fromEntries(Object.entries(item).map(([m,op])=>[m,op.operationId]))]));
 assert.deepEqual(contractOps,expectedContract);
 for(const [p,methods] of Object.entries(expectedContract)){
  for(const [m,operationId] of Object.entries(methods)){
   const contractOp=contract.paths[p][m];
   const candidateOp=candidate.paths[p]?.[m];
   assert.ok(candidateOp,`${m.toUpperCase()} ${p} must be preserved`);
   assert.equal(candidateOp.operationId,operationId);
   const normalized=JSON.parse(JSON.stringify(candidateOp));
   if(p==='/api/office/worker/connector/claim'&&m==='post'){
    assert.deepEqual(normalized.responses['200'].content['application/json'].schema.properties.messaging,{$ref:'#/components/schemas/MessagingHint'});
    delete normalized.responses['200'].content['application/json'].schema.properties.messaging;
    assert.ok(normalized.responses['200'].content['application/json'].schema.properties.resumed);
    delete normalized.responses['200'].content['application/json'].schema.properties.resumed;
    normalized.description=contractOp.description;
   }
   assert.deepEqual(normalized,contractOp,`${m.toUpperCase()} ${p} changed beyond the allowlisted additive claim messaging property`);
  }
 }
 const newOps={
  '/api/office/worker/connector/messages':{get:'readOfficeMessages',post:'sendOfficeMessage'},
  '/api/office/worker/connector/messages/{id}/read':{post:'markOfficeMessageRead'},
  '/api/office/worker/connector/artifacts':{get:'listOfficeArtifacts',post:'uploadOfficeArtifact'},
  '/api/office/worker/connector/artifacts/{id}':{get:'downloadOfficeArtifact'},
 };
 for(const [p,methods] of Object.entries(newOps)){
  for(const [m,operationId] of Object.entries(methods)){
   assert.equal(candidate.paths[p]?.[m]?.operationId,operationId);
  }
 }
 assert.equal(Object.keys(candidate.paths).length,11);
 assert.equal(Object.values(candidate.paths).reduce((n,item)=>n+Object.keys(item).length,0),13);
 for(const p of Object.keys(contract.paths))assert.ok(candidate.paths[p],`missing contract path ${p}`);
 assert.match(candidate.info.description,/queued task and is not an inbox message/i);
 assert.match(candidate.info.description,/not migrated or cancelled/i);
});
