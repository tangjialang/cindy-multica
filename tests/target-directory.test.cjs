const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createClaims } = require('../plugin/claim-service.js');

function fixture(directory, capabilities) {
  const workspaceId=randomUUID(), calls=[], writes=[], data=new Map(), receipts=new Map();
  const project={kind:'project',id:'sample-project',label:'样例项目'};
  const dialog={kind:'task',id:'example-dialog',label:'已有会话'};
  const bot={kind:'bot',id:'bot_example',label:'工作伙伴'};
  const group={id:randomUUID(),name:'协作示例'};
  const host={host:{call(){}},targets:{
    capabilities:capabilities || (async()=>({delegation:{execution:true,receiptQuery:true,settled:true}})),
    list:async({targetKind})=>({targets:[project,dialog,bot].filter(t=>t.kind===targetKind)}),
    resolve:async({target})=>[project,dialog,bot].find(t=>t.kind===target.kind && t.id===target.id),
    get:async({requestKey})=>receipts.get(requestKey)??{found:false},
    send:async(spec)=>{
      calls.push(spec);
      const taskId=spec.target.kind==='task'?spec.target.id:randomUUID();
      receipts.set(spec.requestKey,{found:true,requestKey:spec.requestKey,taskId,target:spec.target,
        executionId:'plugin-target:'+randomUUID(),settled:false,status:'accepted'});
      return {taskId,accepted:true,delivery:'queue'};
    }
  }};
  const outputs=new Map();
  const service=createClaims({host,storage:{get length(){return data.size},getItem:k=>data.get(k)??null,
    setItem:(k,v)=>data.set(k,v),key:i=>[...data.keys()][i]},isolated:{available:async()=>true},
    groups:{directory:directory || (async()=>({groups:[group],syncedAt:1})),memberOf:()=>null},
    requireWorkspace:async w=>assert.equal(w,workspaceId),
    worker:async (m,p)=>{
      if(m==='dispatchAccount')return 'account';
      if(m==='boardClaimIssue')return {identifier:'EX-1',title:'样例',description:'测试说明'};
      assert.equal(m,'writeDispatchResult');writes.push(p);return {commentId:randomUUID()};
    },readReply:async(t,msg,exec)=>outputs.get(t+exec)??null,timer:()=>1,cancelTimer:()=>{}});
  return {workspaceId,service,calls,writes,receipts,outputs,project,dialog};
}

test('a single directory provides five target kinds without creating tasks or sending inputs', async()=>{
  const f=fixture();
  assert.deepEqual((await f.service.destinations(f.workspaceId)).options.map(e=>e.kind),['isolated','partner','project','task','group']);
  assert.equal(f.calls.length,0);
  assert.equal(f.receipts.size,0);
});

test('slow group directory and absent delegation do not block project or conversation routing',async()=>{
  let complete;
  const pending=new Promise(resolve=>{complete=resolve;});
  const f=fixture(()=>pending,async()=>{throw Error('no partner service');});
  const partial=await f.service.destinations(f.workspaceId,false,true);
  assert.equal(partial.groupSource,'loading');
  assert.deepEqual(partial.options.map(r=>r.kind),['isolated','project','task']);
  complete({groups:[],source:'native'});
  assert.equal((await f.service.destinations(f.workspaceId)).allowNamedGroup,false);
  const result=await f.service.accept({workspaceId:f.workspaceId,issueId:randomUUID(),mode:'task',targetId:f.dialog.id});
  assert.equal(result.taskId,f.dialog.id);
});

test('project creates and queues a task, existing dialogue reuses its ID; exact receipts own the result',async()=>{
  const f=fixture();
  for(const [mode,target] of [['project',f.project],['task',f.dialog]]) {
    const route={workspaceId:f.workspaceId,issueId:randomUUID(),mode,targetId:target.id};
    const submitted=await f.service.accept(route),spec=f.calls.at(-1);
    assert.deepEqual(spec.target,{kind:mode,id:target.id});assert.equal(spec.delivery,'queue');assert.equal(spec.delegation,undefined);
    assert.equal(spec.permissionMode,mode==='project'?'ask':undefined);
    if(mode==='task')assert.equal(submitted.taskId,target.id);
    const before=f.writes.length;
    assert.equal((await f.service.retry(route)).outcome,'pending');assert.equal(f.writes.length,before);
    f.outputs.set(submitted.taskId+submitted.executionId,'该投递的终态回复');
    const written=await f.service.retry(route);assert.equal(written.outcome,'written_and_verified');
    assert.equal(f.writes.at(-1).issueId,route.issueId);assert.equal(f.writes.at(-1).executionId,submitted.executionId);
    assert.equal((await f.service.accept(route)).commentId,written.commentId);
    assert.equal(f.writes.length,before+1);
  }
  assert.equal(f.calls.length,2);
});

test('batch project creation forwards the model while an existing conversation rejects an override',async()=>{
  const f=fixture(), modelRoute={agentKind:'codex',providerId:'fixture',model:'example',effort:'high',fastMode:false};
  const input={workspaceId:f.workspaceId,issueIds:[randomUUID(),randomUUID()],mode:'project',targetId:f.project.id,modelRoute};
  const {token}=await f.service.batchAccept(input);
  await new Promise(setImmediate);
  assert.equal((await f.service.batchProgress({token})).done,true);
  assert.deepEqual(f.calls.map(c=>c.route),[modelRoute,modelRoute]);
  await assert.rejects(f.service.accept({workspaceId:f.workspaceId,issueId:randomUUID(),mode:'task',targetId:f.dialog.id,modelRoute}),{code:'MULTICA_INVALID_MODEL_ROUTE'});
  assert.equal(f.calls.length,2);
});

test('project dispatch only grants explicitly selected status and priority edits',async()=>{
  const f=fixture();
  const route={workspaceId:f.workspaceId,issueId:randomUUID(),mode:'project',targetId:f.project.id,
    editPolicy:{status:true,priority:false}};
  await f.service.accept(route);
  const sent=f.calls.at(-1);
  assert.match(sent.text,/允许项目组修改原工单状态/);
  assert.match(sent.text,/不要修改标题、描述、负责人、项目、标签/);
  await assert.rejects(f.service.accept({...route,issueId:randomUUID(),mode:'task',targetId:f.dialog.id,
    editPolicy:{status:true,priority:false}}),{code:'MULTICA_INVALID_EDIT_POLICY'});
});
