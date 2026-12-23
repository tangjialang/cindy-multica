const test=require('node:test');
const assert=require('node:assert/strict');
const fixture=require('./fixtures/dispatch-host.cjs');
async function legacy(outcome='cancelled'){
  const f=fixture();await f.start();let route=await f.open(0);
  const {result}=await f.submit(route), first=f.receipts[0];
  Object.assign(first,{settled:true,result:{outcome,outputMessageId:'interruption'}});
  const [[key,value]]=f.journal;
  const record={...JSON.parse(value),outcome:'reply_unavailable',executionOutcome:outcome,outputPending:true,resultEvidence:'partial'};
  delete record.writeStarted;delete record.completedEvidence;delete record.legacyUncertain;
  f.journal.set(key,JSON.stringify(record));
  const inspect=async()=> (await f.call('boardClaimState',{...route,fresh:true})).result;
  const review=async()=>f.call('boardClaimState',{...route,reviewPartial:true,expectedKey:result.requestKey,executionId:result.executionId});
  const replace=(proof,override={})=>f.call('boardClaim',{...route,mode:'project',confirmed:true,targetId:'new',abandonPartial:true,
    replaceExecutionId:result.executionId,replaceRequestKey:result.requestKey,reviewToken:proof,...override},'action');
  return {f,first,key,record,inspect,review,replace,route,restart:async()=>{await f.start();route=await f.open(0);}};
}
for(const outcome of ['cancelled','interrupted'])test('0.16.4 project '+outcome+' + partial, omitted writeStarted, manual discard and new attempt',async()=>{
  const {f,first,inspect,review,replace,restart}=await legacy(outcome);
  const state=await inspect();assert.equal(state.writeEvidence,'unknown');assert.equal(state.resultEvidence,'partial');
  assert.equal(state.partialReview,true);assert.equal(state.canReassign,false);
  assert.ok((await replace('fake')).error);
  const token=(await review()).result.reviewToken;assert.ok(token);
  assert.equal(f.sends.length,1);assert.equal(f.comments.length,0);
  assert.ok((await replace(token,{confirmed:false})).error);
  const results=await Promise.all([replace(token),replace(token)]);
  assert.equal(results.filter(r=>r.result).length,1);assert.equal(f.sends.length,2);
  const current=JSON.parse([...f.journal.values()][0]);assert.equal(current.history[0].watch,false);
  assert.equal(current.history[0].abandonedPartial,true);assert.equal(current.attempt,1);
  assert.notEqual(first.requestKey,f.receipts[1].requestKey);assert.ok(!JSON.stringify(current).includes(token));
  f.finish(0);await f.tick();assert.equal(f.comments.length,0);
  await restart();f.finish(1);await f.tick();assert.equal(f.comments.length,0);
  assert.equal(JSON.parse([...f.journal.values()][0]).executionId,f.receipts[1].executionId);
});
test('legacy unavailable + pending is reviewable after repeated starts, typed timestamps and stale lookup errors',async()=>{
  for(const startedAt of [undefined,'2026-01-01T12:00:00Z','1700000000000','invalid']){
    const {f,key,record,inspect,review,replace,restart}=await legacy();
    f.journal.set(key,JSON.stringify({...record,startedAt,legacyUncertain:true,errorCode:'CINDY_RECEIPT_UNAVAILABLE'}));
    await restart();await inspect();await restart();const state=await inspect();
    assert.equal(state.legacyUncertain,true);assert.equal(state.completedEvidence,false);
    assert.equal(state.partialReview,true);assert.equal(state.canReassign,false);
    const checked=await review();assert.ok(checked.result.reviewToken);assert.equal(f.sends.length,1);
    const sent=await replace(checked.result.reviewToken);assert.equal(sent.result.outcome,'submitted');
    assert.equal(f.sends.length,2);assert.equal(f.comments.length,0);
  }
});
test('cancelled delivery alone, mismatched history, final result and writeback remain protected',async()=>{
  for(const reason of ['delivery','mismatch','completed','final','write','unknown']){
    const {f,key,record,first,review}=await legacy();
    const expected={delivery:'REVIEW_RECEIPT',mismatch:'REVIEW_MESSAGE',completed:'REVIEW_FINAL',final:'REVIEW_FINAL',write:'REVIEW_WRITE',unknown:'REVIEW_UNCERTAIN'};
    if(reason==='delivery'){first.status='cancelled';delete first.result;}
    if(reason==='mismatch')f.host.host.call=async()=>({structuredContent:{messages:[{role:'assistant',sessionId:first.taskId,id:'other',agentMeta:{replyToClientId:first.executionId}}]}});
    if(reason==='completed')f.finish(0);
    if(reason==='final')record.completedEvidence=true;
    if(reason==='write')record.writeStarted=true;
    if(reason==='unknown')record.errorCode='UNVERIFIED_FIXTURE';
    f.journal.set(key,JSON.stringify(record));assert.equal((await review()).code,expected[reason]);
    assert.equal(f.sends.length,1);assert.equal(f.comments.length,0);
  }
});
test('review is scoped, non-persistent and invalidated by changed output or original receipt',async()=>{
  for(const change of ['restart','view','final','changed','unsettled','identity','late','comment','expired']){
    const {f,first,route,review,replace,restart}=await legacy();const token=(await review()).result.reviewToken;
    if(change==='restart')await restart();
    if(change==='view')await f.leave(route);
    if(change==='final')f.finish(0);
    if(change==='changed')first.result.outputMessageId='other';
    if(change==='unsettled')first.settled=false;
    if(change==='identity')f.user='different';
    if(change==='late')f.resolveGate=async()=>f.finish(0);
    if(change==='comment')f.comments.push({issue_id:route.issueId,content:'Cindy 伙伴结果\n\nfixture'});
    if(change==='expired'){const real=Date.now;Date.now=()=>real()+181000;try{assert.ok((await replace(token)).error);}finally{Date.now=real;}continue;}
    assert.ok((await replace(token)).error,change);assert.equal(f.sends.length,1);
  }
});
test('write intent, historical completion, missing proof, unknown owner or prior results stay protected',async()=>{
  for(const flags of [{writeStarted:true},{commentId:'written'},{completedEvidence:true},{writeUnknown:true},{accountId:'changed'},{outcome:'writeback_unconfirmed'},{resultEvidence:'final'},{resultEvidence:'missing'}]){
    const {f,key,record,review}=await legacy();f.journal.set(key,JSON.stringify({...record,...flags}));
    assert.ok((await review()).error,JSON.stringify(flags));assert.equal(f.sends.length,1);assert.equal(f.comments.length,0);
  }
  const {f,first,review}=await legacy();
  f.host.host.call=async()=>({structuredContent:{messages:[{sessionId:first.taskId,role:'assistant',agentMeta:{assistantPhase:'final_answer',turnCompleted:true,replyToClientId:first.executionId},content:'final'}]}});
  assert.ok((await review()).error);
  f.host.host.call=async()=>({structuredContent:{messages:[]}});assert.ok((await review()).error);
  f.host.host.call=async()=>({isError:true});assert.ok((await review()).error);
});
