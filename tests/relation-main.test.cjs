const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./fixtures/verified-flow.cjs');
async function family(){
  const f=await fixture();
  const a=f.issues[0],parent={...a,id:randomUUID(),identifier:'A-3'},b={...a,id:randomUUID(),identifier:'A-2',parent_issue_id:parent.id};
  a.parent_issue_id=parent.id;f.issues.push(parent,b);
  const call=f.request;
  f.request=async req=>{
    if(req.method==='verifyDispatchProfile')return call(req);
    if(req.method==='previewRelationUpdates')f.previewCalls=(f.previewCalls||0)+1;
    return call(req);
  };
  await f.claim('请接手这张工单');f.prompts=[];
  f.base={...f.query,updates:[{issueId:a.id,status:'in_progress'}]};
  f.preview=(args=f.base)=>f.invoke('preview_multica_updates',args);
  f.confirm=(p,session='A')=>f.invoke('confirm_multica_updates',{...f.base,snapshot:p.snapshot,accountHash:p.relation.accountHash},session);
  return f;
}
test('relation view is read only; siblings and parents cannot inherit the current session grant',async()=>{
  const f=await family();
  const r=await f.invoke('preview_multica_relation',f.query);
  assert.equal(r.result.children.length,2);assert.equal(r.result.scopeParent.identifier,'A-3');
  for(const update of [{updates:[{issueId:'A-2',status:'in_progress'}]},{parentStatus:'done',parentAcceptance:'confirmed'}])
    assert.equal((await f.preview({...f.base,...update})).ok,false);
  assert.equal(f.mutations.length,0);
});
test('only one approved bound target can commit, with fresh relation evidence and matching receipt',async()=>{
  for(const scenario of ['ok','cancel','changed','other','restart','mismatch']){
    const f=await family();const p=await f.preview();assert.equal(p.ok,true,p.errorCode);
    if(scenario==='restart')await f.start();
    f.cancel=scenario==='cancel';
    if(scenario==='changed')f.during=()=>f.issues[0].updated_at='v2';
    if(scenario==='mismatch')f.afterMutation=ack=>ack.id=randomUUID();
    const r=await f.confirm(p.result,scenario==='other'?'B':'A');
    assert.equal(f.mutations.length,['ok','mismatch'].includes(scenario)?1:0,scenario);
    assert.equal(r.result?.confirmed===true,scenario==='ok');
    if(scenario==='ok'){
      assert.match(f.prompts[0].body,/A-1.*当前对话 A.*todo → in_progress/s);
      assert.equal(r.result.parentResult,null);assert.equal(r.result.issueId,f.issues[0].id);
      assert.equal((await f.confirm(p.result)).ok,false);assert.equal(f.mutations.length,1);
    }
  }
});
