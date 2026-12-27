import { invoke } from "@tauri-apps/api/core";
import type { ManagerSnapshot } from "./types";
import { NativeOfficeWorker, nativeOfficeRpcClient } from "./office-native-worker";
import { CampusChatBridge } from "./office-campus-chat-bridge";
const workers=new Map<string,NativeOfficeWorker>();
const bridges=new Map<string,CampusChatBridge>();
const labels:Record<string,string>={connecting:"连接中",idle:"空闲",busy:"本机有任务",offline:"未就绪",running:"执行中",waiting_approval:"待人工授权",uncertain:"待核实，已停止接单",stopped:"已停止",network_error:"连接异常"};
const bridgeLabels:Record<string,string>={idle:"未启动",connecting:"连接中",connected:"已连接",error:"连接异常",stopped:"已停止"};
let error="";
let workerServerDraft:string|undefined;
function museAccountChoices(state:ManagerSnapshot){
  return state.accounts.filter(account=>account.providerId==="muse").map(account=>({
    uuid:account.uuid,
    label:account.alias+" · "+account.uuid,
  }));
}
export function renderNativeWorkerPanel(state:ManagerSnapshot,esc:(s:string)=>string):string {
  const options=museAccountChoices(state).map(({uuid,label})=>`<option value="${esc(uuid)}">${esc(label)}</option>`).join("");
  return `<section id="mcc-native-worker-panel" style="padding:12px;border:1px solid #334155;border-radius:12px">
    <h3>本机 Muse 执行端</h3>
    <p>使用已登录的真实 Muse 单聊。令牌仅保存在本次运行的内存中，不上传 Cookie，不在网页中执行本机工具。Muse Creative Campus 必须持续运行；退出或系统休眠会暂停执行。</p>
    <p>启动执行端时会同时尝试启用园区对话桥：仅使用已校验的本机 Muse 账号与同一 Worker Token，由现有单聊通道发送园区登记的对话请求；账号不匹配或未登录时不会假装发送。</p>
    <p>在园区里点击成员「对话」时，桌面端也可收到「打开云端 Muse 对话页」请求：只切换到这个已校验的 Muse 账号并显示它自己的 muse.ai 云端对话页，不在园区里代发命令。</p>
    <p>先在云端办公室绑定同一个 UUID，复制该账号的独立 Worker Token。请仅在授权的专用账号上开启，关闭电脑控制和 AI 笔记读取。</p>
    <form id="mcc-native-worker-form" style="display:grid;gap:8px">
      <label>调度服务器<input id="mcc-native-worker-server" type="url" required spellcheck="false" autocomplete="off" /></label>
      <label>本机账号<select id="mcc-native-worker-account" required><option value="">选择 Muse</option>${options}</select></label>
      <label>Worker Token<input id="mcc-native-worker-token" type="password" required autocomplete="off" spellcheck="false" minlength="64" maxlength="64" placeholder="单账号令牌" /></label>
      <button type="submit" class="btn primary">授权并启动执行端</button>
    </form><p id="mcc-native-worker-error" role="status">${esc(error)}</p><div id="mcc-native-worker-list"></div>
  </section>`;
}
export function patchNativeWorkerPanel(state:ManagerSnapshot):boolean {
  const select=document.querySelector<HTMLSelectElement>("#mcc-native-worker-account");
  if(!select)return false;

  const choices=museAccountChoices(state);
  const current=Array.from(select.options).slice(1);
  if(choices.length===current.length&&choices.every(({uuid,label},index)=>
    current[index].value===uuid&&current[index].textContent===label))return true;

  const previous=select.value;
  const placeholder=select.options[0];
  const options=choices.map(({uuid,label})=>{
    const option=document.createElement("option");
    option.value=uuid;
    option.textContent=label;
    return option;
  });
  select.replaceChildren(placeholder,...options);
  if(choices.some(({uuid})=>uuid===previous)){
    select.value=previous;
  }else if(previous){
    const token=document.querySelector<HTMLInputElement>("#mcc-native-worker-token");
    if(token)token.value="";
  }
  return true;
}
function updateList(){
  const container=document.getElementById("mcc-native-worker-list");
  if(!container)return;
  const rows=[...workers].map(([uuid,worker])=>{
    const row=document.createElement("div");row.style.cssText="padding:8px 0;display:flex;gap:8px;align-items:center;flex-wrap:wrap";
    const bridge=bridges.get(uuid);
    const text=document.createElement("span");text.textContent=(worker.identity?.name??uuid)+" · "+(labels[worker.status]??worker.status)+(bridge?" · 对话桥 "+(bridgeLabels[bridge.status]??bridge.status):"");row.append(text);
    const b=document.createElement("button");b.type="button";b.className="mini-btn";
    const final=worker.stopped||worker.status==="uncertain";
    b.textContent=final?"移除本机记录":"完成当前任务后停用";
    b.onclick=()=>{if(final){if(worker.status==="uncertain"&&!confirm("请先在云端办公室和 Muse 单聊中核实原任务。仅移除此本机记录，不会关闭云端任务。"))return;workers.delete(uuid);bridges.get(uuid)?.stop();bridges.delete(uuid);}else{worker.stop();bridge?.stop();}updateList();};
    row.append(b);return row;
  });
  container.replaceChildren(...rows);
}
export function bindNativeWorkerPanel(server:string,sendDirectMessage?:(member:{providerId:string;uuid:string},content:string)=>Promise<boolean>,openCloudChat?:(account:{providerId:string;uuid:string})=>Promise<boolean>|boolean){
  const form=document.querySelector<HTMLFormElement>("#mcc-native-worker-form");
  const endpoint=document.querySelector<HTMLInputElement>("#mcc-native-worker-server");
  if(!form||!endpoint)return;
  endpoint.value=workerServerDraft??server;
  endpoint.oninput=()=>{workerServerDraft=endpoint.value;};
  updateList();
  form.onsubmit=e=>{
    e.preventDefault();
    const account=document.querySelector<HTMLSelectElement>("#mcc-native-worker-account");
    const field=document.querySelector<HTMLInputElement>("#mcc-native-worker-token");
    if(!account||!field)return;
    const uuid=account.value.toLowerCase(),token=field.value.trim();
    field.value="";
    try{
      if(workers.has(uuid))throw new Error("该账号已有执行端，请先停止或核实");
      const officeUrl=endpoint.value.trim();
      const client=nativeOfficeRpcClient(officeUrl,token,invoke);
      const officeHost=new URL(officeUrl).host;
      if(!confirm("允许所选 Muse 接收 "+officeHost+" 的云端任务？任务原文将通过已有 Muse 单聊发送，回复将回传该服务器。"))return;
      const worker=new NativeOfficeWorker(uuid,client,invoke,updateList);
      let bridge:CampusChatBridge|undefined;
      if(sendDirectMessage){
        try{bridge=new CampusChatBridge({server:officeUrl,workerToken:token,account:{providerId:"muse",uuid},sendDirectMessage,openCloudChat,onStatus:updateList});}
        catch(e){error=e instanceof Error?e.message:"无法启动园区对话桥";}
      }
      workers.set(uuid,worker);
      if(bridge){bridges.set(uuid,bridge);error="";void bridge.run();}
      updateList();
      void worker.run().finally(()=>{bridges.get(uuid)?.stop();bridges.delete(uuid);updateList();});
    }catch(e){error=e instanceof Error?e.message:"无法启动执行端";}
    const message=document.getElementById("mcc-native-worker-error");
    if(message)message.textContent=error;
  };
}
