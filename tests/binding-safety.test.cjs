const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./fixtures/verified-flow.cjs');
async function setup(){
  const f=await fixture(),a=f.issues[0],b={...a,id:randomUUID(),identifier:'A-2'};
  f.issues.push(b);f.allowed.push(f.spaces[1]);f.issues[1].identifier=a.identifier;
  const input={issue:a.identifier,workspaceId:a.workspace_id};
  const change=(extra={},session='A')=>f.invoke('set_issue_status',{...input,status:'in_progress',...extra},session);
  const release=(session='A')=>f.invoke('revoke_conversation_binding',input,session);
  const bind=async()=>{const r=await f.claim('请处理这张工单');assert.equal(r.result?.outcome,'bound_session',r.errorCode);f.prompts=[];return r.result.cindy;};
  return {f,a,b,input,change,release,bind};
}
test('same-workspace sibling, same identifier in other workspace, wrong ref, unbound, revoked and old caller cannot write',async()=>{
  const {f,a,b,change,bind,input,release}=await setup();
  assert.equal((await change()).ok,false);assert.equal(f.mutations.length,0);
  await bind();
  for(const extra of [{issue:b.id},{issue:b.identifier},{workspaceId:f.spaces[1].id},{referenceHash:'b'.repeat(64)}])
    assert.equal((await change(extra)).ok,false);
  assert.equal((await change({},'other')).ok,false);
  assert.equal((await f.invoke('update_issue',{...input,issue:b.id,status:'in_progress'})).ok,false);
  assert.equal((await release('other')).ok,false);assert.equal(f.prompts.length,0);
  const mismatch=await f.claim('请接手 A-2','A',{issue:b.identifier});assert.equal(mismatch.result.outcome,'conflict');assert.equal(mismatch.result.conversationBinding.currentIssue,'A-1');
  await f.start();assert.equal((await change({issue:b.identifier})).ok,false);
  f.cancel=true;assert.equal((await release()).result.outcome,'cancelled');f.cancel=false;
  assert.equal((await release()).result.outcome,'released');assert.equal((await change()).ok,false);
  assert.equal((await f.invoke('get_dispatch_status',f.query)).result.binding,'unbound');
  assert.equal((await f.claim('请接手 A-2','A',{issue:b.identifier})).result.outcome,'bound_session');
  assert.equal((await change()).ok,false);assert.equal(a.status,'todo');assert.equal(b.status,'todo');
  assert.equal(f.mutations.length+f.writes.length+f.sends.length,0);
});

test('status mutation is single-flight and rechecks full identity and live snapshot after native consent',async()=>{
  for(const mode of ['ok','cancel','session','account','workspace','identifier','status','role','profile','revision','lost','wrongAck','wrongRead']){
    const {f,a,b,bind,change,release}=await setup();await bind();
    f.cancel=mode==='cancel';
    f.during=()=>{
      if(mode==='session')f.focus='other';if(mode==='account')f.user=randomUUID();if(mode==='workspace')f.allowed=[];
      if(mode==='identifier')a.identifier='A-7';if(mode==='status')a.status='done';if(mode==='role')f.role='guest';
      if(mode==='profile')f.profile='other';if(mode==='revision')a.updated_at='later';
    };
    f.afterMutation=ack=>{if(mode==='wrongAck')ack.id=b.id;if(mode==='lost')throw Error('lost');if(mode==='wrongRead')a.identifier='A-55';};
    const results=await Promise.all([change(),change()]);const writes=['ok','wrongAck','wrongRead','lost'].includes(mode);
    assert.equal(f.mutations.length,writes?1:0,mode);
    assert.equal(results.filter(r=>r.result?.confirmed===true).length,mode==='ok'?1:0,mode);
    assert.equal(f.prompts.length,1);assert.match(f.prompts[0].body,/a · A-1.*当前对话 A.*todo → in_progress/s);
    assert.equal(b.status,'todo');
    if(writes){assert.equal(f.mutations[0].id,a.id);assert.equal(f.mutations[0].ws,a.workspace_id);}
    if(mode==='wrongAck'||mode==='lost'){
      await f.start();assert.equal((await change()).ok,false);assert.equal((await release()).ok,false);assert.equal(f.mutations.length,1);
    }
  }
});

test('transfer pauses writes, destination is unique after restart and only it can edit the bound issue',async()=>{
  const {f,change,bind}=await setup();const a=await bind();const route=await f.route();
  const transfer=(await f.call('prepareConversationTransfer',{...(await f.bindingDetail(route)).args,intent:'transfer',sourceVersion:a.handoffVersion},'action')).result;
  assert.equal((await change()).ok,false);assert.equal(f.mutations.length,0);
  const b=await f.claim(transfer.text,'B');assert.equal(b.result.outcome,'bound_session');
  assert.equal((await f.claim(transfer.text,'C')).ok,false);await f.start();
  assert.equal((await change()).ok,false);assert.equal(f.mutations.length,0);
  assert.equal((await change({},'B')).result.confirmed,true);assert.equal(f.mutations.length,1);
  assert.equal((await f.call('boardClaimState',await f.route())).result.handoffSessionId,'B');
});

test('short natural requests require confirmation, cancellation and read-only citations never change ownership',async()=>{
  for(const text of ['请处理这张工单','请接手这张工单','在当前对话承接','看看这张工单','请查询这张工单']){
    const f=await fixture();const query={...f.query,text:'[Multica · a · A-1] '+text};
    f.cancel=true;const result=await f.invoke('consume_conversation_transfer',query);
    const read=/看看|查询/.test(text);
    assert.equal(result.result.outcome,read?'reference_only':'cancelled');assert.equal(f.prompts.length,read?0:1);
    assert.equal(f.journal.size+f.writes.length+f.mutations.length+f.sends.length,0);
  }
});

test('one issue two sessions race and revocation while a transfer is pending',async()=>{
  const {f,release}=await setup();
  const results=await Promise.all([f.claim('请接手','A'),f.claim('请处理这张工单','B')]);
  assert.equal(results.filter(x=>x.result?.outcome==='bound_session').length,1);
  assert.equal(f.journal.size,1);const record=JSON.parse([...f.journal.values()][0]).rows[0];
  f.focus=record.handoffSessionId;
  const route={...await f.route(),sourceVersion:record.handoffVersion};
  const t=await f.call('prepareConversationTransfer',{...(await f.bindingDetail(route)).args,intent:'transfer'},'action');assert.ok(t.result?.text);
  assert.equal((await release(record.handoffSessionId)).ok,false);
  assert.equal((await f.call('boardCancelTransfer',route,'action')).result.outcome,'cancelled_transfer');
  assert.equal((await f.claim(t.result.text,'C')).ok,false);
  assert.equal(f.mutations.length+f.writes.length+f.sends.length,0);
});

test('board opening requires a trusted target, never creates a transfer and rejects late or missing targets',async()=>{
  const {f,bind}=await setup();const owner=await bind();
  const route={...await f.route(),sourceVersion:owner.handoffVersion};
  let detail=await f.bindingDetail(route);
  const open=()=>f.call('boardOpenBinding',detail.args,'action');
  assert.equal((await open()).result.outcome,'current');
  f.focus='B';assert.ok((await open()).error);detail=await f.bindingDetail(route);assert.equal((await open()).result.outcome,'unsupported');
  let calls=0;f.host.taskView=async p=>{if(p.peek)return {ok:true,sessionId:f.focus};calls++;return {ok:true,focusRequested:true,sessionId:p.sessionId};};
  assert.equal((await open()).result.outcome,'requested');assert.equal(calls,1);
  f.targets.resolve=async()=>null;assert.equal((await open()).code,'CINDY_TARGET_MISSING');
  assert.equal(calls,1);assert.equal(JSON.parse([...f.journal.values()][0]).rows[0].pendingTransfer,undefined);
  await f.leave(route);assert.equal((await open()).code,'MULTICA_VIEW_CHANGED');
});
