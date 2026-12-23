const test=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./fixtures/dispatch-host.cjs');

async function existing() {
  const f=fixture();await f.start();
  const route=await f.open(0);
  const {result}=await f.submit(route);
  const inspect=async()=> (await f.call('boardClaimState',{...route,fresh:true})).result;
  const replace=(args={})=>f.call('boardClaim',{...route,mode:'project',targetId:'next',confirmed:true,
    replaceExecutionId:result.executionId,replaceRequestKey:result.requestKey,...args},'action');
  return {f,route,inspect,replace,first:f.receipts[0]};
}
test('late final pointer after a missing result only recovers by explicit retry, including restart',async()=>{
  const {f,route,first,inspect,replace}=await existing();
  Object.assign(first,{settled:true,result:{outcome:'completed'}});await f.tick();
  const missing=await inspect();assert.equal(missing.resultEvidence,'missing');assert.equal(missing.canReassign,false);
  await f.start();await f.tick();const active=await f.open(0);f.finish(0);
  const read=await f.call('boardClaimState',{...active,fresh:true});
  assert.equal(read.result.resultEvidence,'final');assert.equal(f.comments.length,0);
  const retry=()=>f.call('boardRetryClaim',{...active,confirmed:true,expectedKey:missing.requestKey},'action');
  assert.equal((await retry()).result.outcome,'confirmation_required');await retry();
  assert.equal(f.sends.length,1);assert.equal(f.comments.length,0);
});
test('historical partial output and uncertain write both survive a later empty cancellation',async()=>{
  for(const partial of [true,false]){
    const {f,first,inspect,replace}=await existing();
    if(!partial){const [[k,v]]=f.journal;f.journal.set(k,JSON.stringify({...JSON.parse(v),writeStarted:true}));}
    Object.assign(first,{settled:true,result:{outcome:'interrupted',...(partial?{outputMessageId:'partial'}:{})}});
    const blocked=await inspect();assert.equal(blocked.canReassign,false);
    if(partial)assert.equal(blocked.resultEvidence,'partial');else assert.equal(blocked.writeStarted,true);
    first.result={outcome:'cancelled'};assert.equal((await inspect()).canReassign,false);
    assert.ok((await replace()).error);assert.equal(f.comments.length,0);assert.equal(f.sends.length,1);
  }
});
test('legacy project interruption, two windows, old late output, and restart keep one successor',async()=>{
  const {f,first,inspect,replace}=await existing();
  assert.equal((await inspect()).outcome,'pending');
  Object.assign(first,{settled:true,result:{outcome:'interrupted'}});
  assert.equal((await inspect()).canReassign,true);
  assert.equal((await replace({confirmed:false})).code,'MULTICA_CONFIRM_REQUIRED');
  const secondWindow=await f.open(0);
  const replies=await Promise.all([replace(),replace({...secondWindow,mode:'task',targetId:'other'})]);
  assert.equal(replies.filter(r=>r.result).length,1);
  assert.equal(f.sends.length,2);assert.notEqual(f.sends[1].requestKey,first.requestKey);
  const stored=JSON.parse([...f.journal.values()][0]);
  assert.equal(stored.history[0].executionId,first.executionId);
  const stale=await f.call('boardRetryClaim',{...secondWindow,confirmed:true,expectedKey:first.requestKey},'action');
  assert.equal(stale.code,'CINDY_DELEGATION_TARGET_CONFLICT');
  f.finish(0);await f.tick();assert.equal(f.comments.length,0);
  await f.start();f.finish(1);await f.tick();
  assert.equal(f.comments.length,0);assert.equal(JSON.parse([...f.journal.values()][0]).executionId,f.receipts[1].executionId);
  assert.equal(f.sends.length,2);
});
test('legacy unresolved posts, pending output, and a changed account block replacement',async()=>{
  for (const outcome of ['writeback_unconfirmed','reply_unavailable','written_and_verified']) {
    const {f,first,inspect,replace}=await existing();
    const [[key,raw]]=[...f.journal];f.journal.set(key,JSON.stringify({...JSON.parse(raw),outcome}));
    Object.assign(first,{settled:true,result:{outcome:'cancelled'}});
    assert.ok(!(await inspect()).canReassign);assert.ok((await replace()).error);assert.equal(f.sends.length,1);
  }
  const {f,first,inspect,replace}=await existing();
  Object.assign(first,{settled:true,result:{outcome:'cancelled'}});await inspect();
  f.user='different';assert.ok((await replace()).error);assert.equal(f.sends.length,1);
});
test('uncertain, pending, output-bearing, mismatched and changed terminal receipts cannot unlock',async()=>{
  for(const change of [{status:'cancelled'},{found:false},{settled:true},{settled:true,result:{outcome:'failed',outputMessageId:'partial'}},
    {settled:true,result:{outcome:'completed',outputMessageId:'final'}},{taskId:'other'},{executionId:'wrong'}]) {
    const {f,inspect,first,replace}=await existing();
    Object.assign(first,{settled:true,result:{outcome:'cancelled'}});assert.ok((await inspect()).canReassign);
    delete first.result;Object.assign(first,{settled:false},change);
    assert.ok((await replace()).error);assert.equal(f.sends.length,1);assert.equal(f.comments.length,0);
  }
});
test('a rejected new target preserves the original and an uncertain send never replays on restart',async()=>{
  const {f,first,inspect,replace}=await existing();
  Object.assign(first,{settled:true,result:{outcome:'cancelled'}});await inspect();
  f.targets.send=async()=>{throw Object.assign(Error('rejected'),{code:'TARGET_UNAVAILABLE'});};
  assert.ok((await replace()).error);assert.equal((await inspect()).executionId,first.executionId);
  let attempts=0;
  f.targets.send=async()=>{attempts++;throw Object.assign(Error('lost'),{code:'DELIVERY_UNCERTAIN'});};
  assert.equal((await replace()).result.outcome,'delivery_uncertain');
  assert.ok((await replace()).error);await f.start();await f.tick();assert.equal(attempts,1);
  assert.equal(f.comments.length,0);
});
test('host-listed imported bot is resolved, delegated, restored, and can then hand off to a conversation',async()=>{
  const {f,first,inspect,replace}=await existing();
  const bot={kind:'bot',id:'import_demo',label:'示例伙伴'};
  f.targets.capabilities=async()=>({delegation:{execution:true,settled:true,receiptQuery:true}});
  f.targets.list=async({targetKind})=>({targets:targetKind==='bot'?[bot]:[]});
  Object.assign(first,{settled:true,result:{outcome:'failed'}});await inspect();
  assert.ok((await replace({mode:'partner',teammateId:'import_absent'})).error);
  const sent=await replace({mode:'partner',teammateId:bot.id});
  assert.equal(sent.result.teammateId,bot.id);assert.ok(f.sends[1].delegation);
  await f.start();const route=await f.open(0);
  const directory=(await f.call('boardDestinations',{...route,fresh:true})).result;
  assert.equal(directory.targets[0].id,bot.id);
  Object.assign(f.receipts[1],{settled:true,result:{outcome:'cancelled'}});await f.tick();
  const prev=(await f.call('boardClaimState',{...route,fresh:true})).result;
  assert.ok(prev.canReassign);
  const task=await replace({...route,mode:'task',targetId:'dialog',replaceExecutionId:prev.executionId,replaceRequestKey:prev.requestKey});
  assert.equal(task.result.mode,'task');assert.equal(f.sends.length,3);
  Object.assign(f.receipts[2],{settled:true,result:{outcome:'interrupted'}});await f.tick();
  assert.ok((await f.call('boardClaimState',{...route,fresh:true})).result.canReassign);
  assert.equal(f.comments.length,0);
});
