import { randomUUID } from 'node:crypto';
import { pathToFileURL, fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

// This runner accepts an explicitly configured, operator-controlled adapter.
// An adapter must implement a supported execution channel; no browser spoofing,
// account secrets, unofficial endpoints, or automatic shell execution is built in.
export function createOfficeClient(base, token, fetcher=fetch) {
  const endpoint=new URL(base);
  if(endpoint.username||endpoint.password||endpoint.search||endpoint.hash)throw new Error('invalid office URL');
  if(endpoint.protocol!=='https:'&&!(endpoint.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname)))throw new Error('office worker requires HTTPS except loopback');
  if(!/^[a-f0-9]{64}$/.test(token))throw new Error('invalid worker token');
  return async (route,body) => {
    if(!route.startsWith('/api/office/worker/'))throw new Error('invalid worker route');
    const res=await fetcher(new URL(route,endpoint),{method:body===undefined?'GET':'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body),signal:AbortSignal.timeout(12000),redirect:'error'});
    if(!res.ok){const error=new Error('office request failed: '+res.status);error.status=res.status;throw error;}
    return res.json();
  };
}
const ROOT='/api/office/worker';
export class OfficeWorker {
 constructor({client,adapter,instanceId=randomUUID(),renewMs=20000,maxRunMs=1800000}){
   if(!adapter||typeof adapter.run!=='function')throw new Error('authorized adapter.run required');
   this.client=client;this.adapter=adapter;this.instanceId=instanceId;this.renewMs=renewMs;this.maxRunMs=maxRunMs;
 }
 async tick(){
   if(this.busy||this.uncertain)return {state:this.uncertain?'uncertain':'busy'};
   this.busy=true;
   try{
     const hb=await this.client(ROOT+'/heartbeat',{instanceId:this.instanceId,presence:'ready'});
     if(hb.activeJobId){this.uncertain=true;return {state:'uncertain',jobId:hb.activeJobId};}
     const {job}=await this.client(ROOT+'/claim',{instanceId:this.instanceId});
     if(!job)return {state:'idle'};
     const base=ROOT+'/jobs/'+encodeURIComponent(job.id),lease={instanceId:this.instanceId,leaseId:job.leaseId,leaseVersion:job.leaseVersion};
     // Never execute before the server has acknowledged the running state.
     try{await this.client(base+'/start',lease);}catch{this.uncertain=true;return {state:'uncertain',jobId:job.id};}
     const abort=new AbortController();
     let renewPromise=null,leaseLost=false,stopped=false;
     const renew=()=>{
       if(stopped||leaseLost||renewPromise)return;
       renewPromise=this.client(base+'/renew',lease).catch(()=>{leaseLost=true;abort.abort();}).finally(()=>{renewPromise=null;});
     };
     const timer=setInterval(renew,this.renewMs);
     const deadline=setTimeout(()=>{leaseLost=true;abort.abort();},this.maxRunMs);
     let result,executionFailed=false;
     try{
       // Adapter is responsible for returning only after it has observed a terminal
       // provider result. A thrown exception is ambiguous, not proof of failure.
       result=await this.adapter.run({taskId:job.id,leaseVersion:job.leaseVersion,title:job.title,prompt:job.prompt,signal:abort.signal,reportVisibleReply:async content=>{if(!abort.signal.aborted)await this.client(base+"/progress",{...lease,content});}});
     }catch{executionFailed=true;}
     finally{stopped=true;clearInterval(timer);clearTimeout(deadline);if(renewPromise)await renewPromise;}
     if(leaseLost||executionFailed||!result||!['succeeded','failed'].includes(result.state)||typeof result.result!=='string'){
       this.uncertain=true;return {state:'uncertain',jobId:job.id};
     }
     const completion={...lease,state:result.state,result:result.result.slice(0,50000)};
     try{await this.client(base+'/complete',completion);}
     catch{
       // Only replay the completion, never the external execution.
       try{await this.client(base+'/complete',completion);}
       catch{this.uncertain=true;return {state:'uncertain',jobId:job.id};}
     }
     return {state:result.state,jobId:job.id};
   }finally{this.busy=false;}
 }
 async plan(){
   if(this.uncertain||this.busy||typeof this.adapter.plan!=='function')return;
   const snapshot=await this.client(ROOT+'/manager');
   const proposals=await this.adapter.plan(snapshot);
   const batch=Array.isArray(proposals)?{tasks:proposals}:proposals;
   if(!batch||typeof batch!=='object')throw new Error('invalid manager proposals');
   const tasks=batch.tasks??[],transfers=batch.transfers??[],messages=batch.messages??[],decisions=batch.decisions??[];
   if(![tasks,transfers,messages,decisions].every(Array.isArray)||tasks.length+transfers.length+messages.length+decisions.length>10)throw new Error('invalid manager proposal batch');
   // Scope and admission are independently enforced by the cloud server.
   for(const proposal of tasks){
      await this.client(ROOT+'/manager/jobs',{departmentId:snapshot.department.id,
        requestId:proposal.requestId,title:proposal.title,prompt:proposal.prompt,
        priority:proposal.priority??0,targetMemberId:proposal.targetMemberId??null});
   }
   for(const proposal of transfers)await this.client(ROOT+'/manager/transfers',{requestId:proposal.requestId,memberId:proposal.memberId,destinationId:snapshot.department.id,durationMinutes:proposal.durationMinutes??60});
   for(const proposal of messages)await this.client(ROOT+'/manager/messages',{requestId:proposal.requestId,recipientId:proposal.recipientId,content:proposal.content});
   for(const proposal of decisions)await this.client(ROOT+'/manager/transfers/'+encodeURIComponent(proposal.transferId)+'/decision',{decision:proposal.decision});
 }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const adapterPath=process.env.MCC_OFFICE_ADAPTER;
 if(!adapterPath||!process.env.MCC_OFFICE_URL||!process.env.MCC_OFFICE_WORKER_TOKEN)throw new Error('configure MCC_OFFICE_ADAPTER, MCC_OFFICE_URL and MCC_OFFICE_WORKER_TOKEN');
 const adapter=(await import(pathToFileURL(path.resolve(adapterPath)).href)).default;
 const statePath=path.resolve(process.env.MCC_OFFICE_INSTANCE_FILE||'.mcc-office-instance');
 let instanceId;
 try{instanceId=fs.readFileSync(statePath,'utf8').trim();}
 catch(e){if(e.code!=='ENOENT')throw e;instanceId=randomUUID();fs.writeFileSync(statePath,instanceId,{mode:0o600,flag:'wx'});}
 const worker=new OfficeWorker({client:createOfficeClient(process.env.MCC_OFFICE_URL,process.env.MCC_OFFICE_WORKER_TOKEN),adapter,instanceId});
 let stopping=false;for(const sig of ['SIGINT','SIGTERM'])process.on(sig,()=>{stopping=true;});
 while(!stopping&&!worker.uncertain){
    try{const result=await worker.tick();if(result.state==='idle')await worker.plan();}
    catch(e){console.error('Office worker cycle error:',e.status??'connection or adapter failure');}
    if(!stopping&&!worker.uncertain)await delay(5000);
 }
 if(worker.uncertain){console.error('Worker stopped: uncertain task; owner must reconcile provider execution.');process.exitCode=2;}
}
