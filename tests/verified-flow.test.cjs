const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./fixtures/verified-flow.cjs');
const preflight='preview_bound_agent_review';
const status='get_dispatch_status';
const short='[Multica · a · A-1]请在当前对话承接这张工单，确认绑定后使用协同开发';
const action=(f,method,params)=>f.call(method,params,'action');

test('actual dashboard + reader guard reject missing account; external association survives restart and transfer',async()=>{
  const f=await fixture(),route=await f.route();
  await assert.rejects(f.api.boardDetail(route),{code:'MULTICA_ACCOUNT_CHANGED'});
  const board=async r=>(await f.call('boardClaimState',r)).result;
  const state=await board(route);assert.equal(state.outcome,'available');
  assert.equal(f.lastDetail.viewId,route.viewId);assert.equal(f.lastDetail.expectedAccount,f.account);
  const list=(await f.api.boardPage(route)).issues[0];
  const detail=await f.api.boardDetail({...route,expectedAccount:f.account});
  const picker=(await f.invoke('reference_picker',{scope:'team'})).result.structuredContent.items[0];
  const get=(await f.invoke('get_issue',{workspaceId:route.workspaceId,issue:f.query.issue})).result.issue;
  for(const item of [list,detail,picker,get])assert.equal(item.referenceHash,state.referenceHash);
  assert.equal((await f.invoke(preflight,f.query)).result.outcome,'unbound');
  const associate=()=>action(f,'prepareConversationTransfer',{...route,intent:'associate'});
  const {text}= (await associate()).result;assert.ok(text.includes(picker.text));assert.doesNotMatch(text,/粘贴|TRANSFER/);
  assert.equal((await f.claim(text,'A',{explicit:false})).result.outcome,'reference_only');assert.equal(f.journal.size,0);
  const take=(await f.claim(text)).result.cindy;
  assert.equal(take.taskId,undefined);assert.equal(take.executionId,undefined);
  assert.equal((await board(route)).handoffSessionName,'合成对话 A');
  assert.equal((await associate()).code,'CINDY_TRANSFER_UNAVAILABLE');
  assert.equal(JSON.parse([...f.journal.values()][0]).rows[0].pendingTransfer,undefined);
  await f.start();const reopened=await f.route();
  for(const collaboration of [true,false])for(const referenceHash of [undefined,state.referenceHash]){
    const q=referenceHash?{...f.query,referenceHash}:f.query;
    assert.equal((await f.invoke(status,q,'A',collaboration)).result.binding,'bound_session');
    assert.equal((await f.invoke(preflight,q,'A',collaboration)).result.cindy.handoffSessionId,'A');
  }
  assert.equal((await f.invoke(preflight,f.query,'member')).result.outcome,'other_session');
  f.focus='A';const transfer=await action(f,'prepareConversationTransfer',{...(await f.bindingDetail(reopened)).args,intent:'transfer',sourceVersion:take.handoffVersion});
  assert.equal((await board(reopened)).handoffSessionId,'A');
  const toB=()=>f.claim(transfer.result.text,'B');assert.equal((await toB()).result.outcome,'bound_session');
  assert.equal((await toB()).result.outcome,'bound_session');assert.equal((await f.claim(transfer.result.text,'C')).ok,false);
  await f.start();await f.tick();assert.equal((await board(await f.route())).handoffSessionId,'B');
  assert.equal((await f.invoke(status,f.query,'B')).result.cindy.handoffSessionId,'B');
  assert.equal((await f.claim(short)).result.outcome,'transfer_required');
  assert.equal(f.sends.length+f.comments.length+f.writes.length,0);
});

test('short reference, rewritten title and explicit ref use verified scope; conflicting targets and read failures never bind',async()=>{
  for(const [text,withHash] of [[short,false],['请将 A-1 关联到当前对话',false],['示例标题',true]]){
    const f=await fixture();const ref=(await f.api.boardPage(await f.route())).issues[0].referenceHash;
    assert.equal((await f.claim(text,'A',withHash?{referenceHash:ref}:{})).result.outcome,'bound_session');
    assert.equal((await f.invoke(preflight,f.query)).result.cindy.referenceHash,ref);
    assert.equal(f.sends.length+f.comments.length,0);
  }
  const f=await fixture();
  for(const text of ['请接手 B-2','[Multica · b · A-1]','工作区：b，工单 A-1',short+short,short+' ref:abc',short+' ref:'+'a'.repeat(65)])
    assert.equal((await f.claim(text)).errorCode,'TRANSFER_INVALID');
  const route=await f.route();assert.equal((await f.call('boardClaimState',{...route,referenceHash:'f'.repeat(64)})).code,'MULTICA_INVALID_REFERENCE');
  f.fail=true;assert.equal((await f.invoke(preflight,f.query)).ok,false);f.fail=false;
  f.user=randomUUID();assert.equal((await action(f,'prepareConversationTransfer',{...route,intent:'associate',expectedAccount:f.user})).code,'MULTICA_ACCOUNT_CHANGED');
  f.leave(route);assert.equal((await f.call('boardClaimState',route)).code,'MULTICA_VIEW_CHANGED');assert.equal(f.journal.size,0);
});

test('bound relay uses native confirmation, reads one member post and uniquely attributable run; transfer during dialog invalidates previews',async()=>{
  const f=await fixture(),route=await f.route(),agentId=f.run.agent_id;
  const bound=(await f.claim(short)).result.cindy;
  const preview=async(prompt='仅复核合成成果')=>(await f.invoke('preview_bound_agent_relay',{...f.query,agentId,prompt})).result;
  const send=p=>f.invoke('confirm_bound_agent_relay',{previewId:p.previewId});
  const p=await preview();assert.equal(p.outcome,'preview');assert.equal(f.writes.length,0);
  const posted=await send(p);assert.equal(posted.result.outcome,'queued');assert.equal(posted.result.executionId,f.runs[1].id);
  assert.ok(f.writes[0].content.includes('mention://agent/'+agentId));assert.equal((await send(p)).ok,false);
  assert.equal((await send(await preview())).result.outcome,'already_requested');
  const second=await preview('第二次复核');
  const tr=await action(f,'prepareConversationTransfer',{...(await f.bindingDetail(route)).args,intent:'transfer',sourceVersion:bound.handoffVersion});
  assert.equal((await f.claim(tr.result.text,'B')).result.outcome,'bound_session');
  assert.equal((await send(second)).ok,false);
  f.during=null;assert.equal((await preview()).outcome,'other_session');assert.equal(f.sends.length,0);assert.equal(f.writes.length,1);
});

test('AI writeback never trusts supplied text; verifies native approval, output, identity, readback and replay',async()=>{
  for(const scenario of ['ok','cancel','changed','guest','author','missing','failed','switch']){
    const f=await fixture(),route={...await f.route(),detailId:'1-2-3-4',runId:f.run.id,agentId:f.run.agent_id};
    const owner=await f.claim(short);assert.equal(owner.result.outcome,'bound_session');f.prompts=[];
    const preview=()=>action(f,'boardWritebackPreview',route);
    assert.equal((await action(f,'boardWritebackPreview',{...route,text:'forged'})).code,'MULTICA_INVALID_ARGUMENT');
    if(scenario==='missing')delete f.run.result.output;
    if(scenario==='failed')f.run.status='failed';
    const p=await preview();
    if(['missing','failed'].includes(scenario)){assert.equal(p.code,'MULTICA_WRITEBACK_RUN');assert.equal(f.writes.length,0);continue;}
    assert.equal(p.result.target.text,f.run.result.output);assert.equal(f.writes.length,0);
    f.cancel=scenario==='cancel';
    f.during=async()=>{
      if(scenario==='changed')f.run.result.output='different';
      if(scenario==='guest')f.role='guest';
      if(scenario==='author')f.author=randomUUID();
      if(scenario==='switch')f.focus='B';
    };
    const confirm=()=>action(f,'boardWritebackConfirm',{...route,token:p.result.token});
    const done=await confirm();assert.equal(f.prompts.length,1);
    if(scenario==='switch')assert.equal(done.code,'CINDY_BINDING_MISMATCH');
    else if(scenario==='guest')assert.equal(done.code,'MULTICA_ROUTE_CHANGED');
    else assert.equal(done.result.outcome,({ok:'verified',cancel:'cancelled',author:'unknown'})[scenario]||'blocked');
    assert.equal((await confirm()).code,'MULTICA_WRITEBACK_EXPIRED');
    if(['ok','author'].includes(scenario)){
      assert.equal(f.writes.length,1);assert.equal(f.writes[0].content,f.run.result.output);
      if(scenario==='ok')assert.equal((await preview()).result.outcome,'verified');
      else assert.equal((await preview()).code,'CINDY_BINDING_MISMATCH');
    }else assert.equal(f.writes.length,0);
    assert.equal(f.runs.length,1);assert.equal(f.issues[0].status,'todo');
  }
});

test('no public free-text comment path, no mixed or partial run output, no stale board view',async()=>{
  assert.equal(require('../plugin/ghost.json').tools.some(t=>t.name==='add_issue_comment'),false);
  const f=await fixture(),route=await f.route();
  await f.claim(short);const initial=f.journal.size;
  const params={...route,detailId:'3-2-1-0',runId:f.run.id,agentId:f.run.agent_id};
  for(const patch of [{agent_id:randomUUID()},{issue_id:randomUUID()},{workspace_id:randomUUID()},
    {result:{output:'@someone'}},{result:{output:'partial',truncated:true}},{completed_at:null}]){
    f.runs=[{...f.run,...patch}];
    assert.equal((await action(f,'boardWritebackPreview',params)).code,'MULTICA_WRITEBACK_RUN');
  }
  f.runs=[f.run];
  let release,started;
  const reading=new Promise(resolve=>started=resolve);
  f.pause=()=>new Promise(resolve=>{release=resolve;started();});
  const pending=action(f,'prepareConversationTransfer',{...route,intent:'associate'});
  await reading;await f.leave(route);release();assert.equal((await pending).code,'MULTICA_VIEW_CHANGED');
  assert.equal(f.journal.size,initial);assert.equal(f.writes.length+f.sends.length,0);
});

test('run attribution requires unique matching issue, comment, member, workspace, agent and terminal output',async()=>{
  const f=await fixture(),route=await f.route();
  const base={...route,expectedAccount:f.account,agentId:f.run.agent_id};
  const p=await f.api.boardAgentPreview({...base,preset:'交接复核'});
  const posted=await f.api.boardAgentCommit(p);
  const check=()=>f.api.boardAgentStatus({...base,...posted,comment:p.target.comment});
  const run=f.runs[1];run.status='completed';
  assert.equal((await check()).outcome,'unknown');
  run.result={output:'合成最终结论'};assert.equal((await check()).outcome,'completed');
  f.runs.push({...run,id:randomUUID()});assert.equal((await check()).outcome,'unknown');f.runs.pop();
  run.issue_id=randomUUID();assert.equal((await check()).outcome,'unknown');
  f.comments[0].author_id=randomUUID();await assert.rejects(check(),{code:'MULTICA_AGENT_COMMENT'});
  assert.equal(f.writes.length,1);
});
