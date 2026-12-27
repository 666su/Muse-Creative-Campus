import test from "node:test";
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {NativeOfficeWorker,accountPresence,findOfficeReply,nativeOfficeClient,nativeOfficeRpcClient} from "../src/office-native-worker.ts";
const uuid=randomUUID(),other=randomUUID(),task=randomUUID(),token="a".repeat(64);
const identity={id:randomUUID(),museUuid:uuid,name:"Muse 7",role:"employee",departmentId:"D"};
const job={id:task,title:"Work",prompt:"Answer",mode:"task",leaseId:"lease",leaseVersion:1};
const base=()=>({accounts:[{providerId:"muse",uuid,authState:"authenticated",cookieExpiresAtMs:null}],providers:[{id:"muse",enabled:true}],conflicts:[],settings:{},groupChats:[],cueDirectChats:[]});
const turn=(status="sending",content="",overrides={})=>({...base(),cueDirectChats:[{providerId:"muse",accountUuid:uuid,messages:[
 {id:"user-1",role:"user",content:"[MCC-OFFICE:"+task+"]\nWork\nAnswer",status:"done"},
 {id:"assistant-1",role:"assistant",sender:{providerId:"muse",uuid},replyToId:"user-1",status,content,...overrides}
]}]});
function mock({snapshots=[base(),base(),base(),turn("streaming","partial"),turn("done","answer")],initial=turn(),member=identity,completeFails=false,progressFails=false}={}){
 const events=[],native=[];
 const client=async(route,body)=>{events.push({route,body});if(route.endsWith("/self"))return member;if(route.endsWith("/heartbeat"))return {activeJobId:null};if(route.endsWith("/claim"))return {job};if(route.endsWith("/complete")&&completeFails)throw Error("lost");if(route.endsWith("/progress")&&progressFails)throw Error("progress unavailable");return {ok:true};};
 const invoke=async(cmd,args)=>{native.push({cmd,args});if(cmd==="get_manager_state"){const s=snapshots.shift();if(!s)throw Error("no snapshot");return s;}if(cmd==="send_direct_message")return initial;throw Error("unexpected");};
 const worker=new NativeOfficeWorker(uuid,client,invoke,()=>{},async()=>{},100000,100000);
 return {worker,events,native};
}
test("strict token-to-real-account binding and readiness",async()=>{
 const {worker,events,native}=mock({member:{...identity,museUuid:other}});
 await assert.rejects(worker.connect(),/不匹配/);assert.equal(events.length,1);assert.equal(native.length,0);
 assert.equal(accountPresence(base(),uuid),"ready");assert.equal(accountPresence(base(),other),"offline");
 let s=base();s.settings.computerUse={enabled:true};assert.equal(accountPresence(s,uuid),"offline");
 s=turn("waiting_approval","partial");assert.equal(accountPresence(s,uuid),"busy");
 s=base();s.groupChats=[{messages:[{role:"assistant",sender:{providerId:"muse",uuid},status:"streaming"}]}];assert.equal(accountPresence(s,uuid),"busy");
});
test("idle heartbeats only notify the panel when worker status changes",async()=>{
 const statuses=[];
 const client=async route=>{
  if(route.endsWith("/self"))return identity;
  if(route.endsWith("/heartbeat"))return {activeJobId:null};
  if(route.endsWith("/claim"))return {job:null};
  throw Error("unexpected worker route");
 };
 const worker=new NativeOfficeWorker(uuid,client,async()=>base(),status=>statuses.push(status));
 await worker.connect();
 await worker.tick();
 await worker.tick();
 assert.deepEqual(statuses,["idle"]);
});
test("native conversation send once, correlated live cloud reply and confirmed completion",async()=>{
 const {worker,events,native}=mock();await worker.connect();await worker.tick();
 assert.equal(worker.status,"idle");const calls=native.filter(x=>x.cmd==="send_direct_message");
 assert.equal(calls.length,1);assert.equal(calls[0].args.uuid,uuid);assert.equal(calls[0].args.officeJobId,task);
 assert.ok(events.some(x=>x.route.endsWith("/progress")&&x.body.content==="partial"));
 assert.equal(events.filter(x=>x.route.endsWith("/complete")).length,1);
 assert.equal(events.find(x=>x.route.endsWith("/complete")).body.result,"answer");
 assert.ok(events.findIndex(x=>x.route.endsWith("/start"))<events.findIndex(x=>x.route.endsWith("/complete")));
});
test("authorization waits for actual native approval and never sends approval commands",async()=>{
 const {worker,events,native}=mock({snapshots:[base(),base(),base(),turn("waiting_approval","review"),turn("done","approved result")]});
 await worker.connect();await worker.tick();
 assert.ok(events.some(x=>x.route.endsWith("/progress")&&x.body.content.startsWith("等待人工授权")));
 assert.ok(native.every(x=>["get_manager_state","send_direct_message"].includes(x.cmd)));
});
test("native error/cancel or conflicting receipt produces uncertainty without sending again",async()=>{
 const {worker,events,native}=mock({snapshots:[base(),base(),base(),turn("error","partial")]});
 await worker.connect();await worker.tick();await worker.tick();
 assert.equal(worker.status,"uncertain");assert.equal(native.filter(x=>x.cmd==="send_direct_message").length,1);assert.ok(!events.some(x=>x.route.endsWith("/complete")));
 const wrong=turn("done","bad",{sender:{providerId:"muse",uuid:other}});
 assert.throws(()=>findOfficeReply(wrong,uuid,task),/回复/);
});
test("lost completion retries only identical acknowledgement, never native send",async()=>{
 const {worker,events,native}=mock({completeFails:true});await worker.connect();await worker.tick();
 assert.equal(worker.status,"uncertain");assert.equal(native.filter(x=>x.cmd==="send_direct_message").length,1);
 const complete=events.filter(x=>x.route.endsWith("/complete"));assert.equal(complete.length,2);assert.deepEqual(complete[0],complete[1]);
});
test("a transient progress failure preserves the native turn and fenced completion",async()=>{
 const {worker,events,native}=mock({progressFails:true});
 await worker.connect();
 await worker.tick();
 assert.equal(worker.status,"idle");
 assert.equal(native.filter(x=>x.cmd==="send_direct_message").length,1);
 assert.equal(events.find(x=>x.route.endsWith("/complete")).body.result,"answer");
 assert.ok(!events.some(x=>x.route.endsWith("/uncertain")));
});
test("native RPC uses only explicit server and token, rejects unsafe URLs",async()=>{
 assert.throws(()=>nativeOfficeRpcClient("http://remote.example",token,async()=>{}));
 assert.throws(()=>nativeOfficeClient("https://example.org/office",token));
 const requests=[];const client=nativeOfficeRpcClient("https://office.example/",token,async(cmd,args)=>{requests.push({cmd,args});return identity;});
 await client("/api/office/worker/self");assert.equal(requests[0].cmd,"office_worker_request");assert.equal(requests[0].args.workerToken,token);
 assert.equal(requests[0].args.body,null);
});
