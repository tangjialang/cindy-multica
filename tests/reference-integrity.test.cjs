const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const createFixture=require('./fixtures/reference.cjs');
const dashboard=require('../plugin/node/dashboard.cjs');
const dispatchFixture=require('./fixtures/dispatch-host.cjs');

function textReference(fixture,workspace,issue){
  const writes=[];
  const make=()=>({append(){},replaceChildren(){},remove(){},setAttribute(){},focus(){},select(){},closest(selector){return selector==='[hidden]'?null:{querySelector(){return null},append(){}}},scrollIntoView(){},isConnected:true});
  const context={document:{createElement:make,hidden:false,execCommand(){return false}},navigator:{clipboard:{writeText:async value=>writes.push(value)}},window:{}};
  vm.runInNewContext(fs.readFileSync('plugin/board/reference.js','utf8')+';globalThis.issueReference=issueReference;',context);
  const button=context.issueReference(workspace,[workspace],issue.identifier,issue.referenceHash);
  return {button,writes};
}

test('dashboard, detail, picker and get_issue share one generated ref and explicit takeover persists',async()=>{
  const f=await createFixture();
  f.host.taskView=async()=>({ok:true,sessionId:'session-A'});
  f.profiles=['demo'];
  f.allowed=f.spaces.slice(0,1);
  const workspace=f.spaces[0], row=f.issues[0];
  const board=dashboard.boardIssue(row,workspace.id);
  const detail=(await f.request({method:'get_issue',params:{workspaceId:workspace.id,issue:row.identifier}})).result.result.issue;
  const picked=(await f.pick({instance:(await f.pick({})).structuredContent.instance,space:(await f.pick({})).structuredContent.spaces[0].id,query:row.identifier})).structuredContent.items[0];
  assert.equal(board.referenceHash,detail.referenceHash);
  assert.equal(board.referenceHash,picked.referenceHash);
  const copied=textReference(f,workspace,{...row,referenceHash:board.referenceHash});
  await copied.button.onclick();
  assert.match(copied.writes[0],new RegExp(board.referenceHash));
  await f.tool({type:'tool-call',tool:'consume_conversation_transfer',callId:'takeover-a',args:{issue:row.identifier,workspace:workspace.name,text:copied.writes[0],explicit:true,session_context:{session_id:'session-A',workdir:'fixture',workdir_is_read_only:false}}});
  const takeover=f.reply;
  const takeoverResult=takeover.result?.result||takeover.result;
  assert.equal(takeoverResult.outcome,'bound_session',JSON.stringify(takeover));
  assert.equal(takeoverResult.cindy.mode,'conversation');
  await f.tool({type:'tool-call',tool:'preview_bound_agent_review',callId:'review-a',args:{issue:row.identifier,workspace:workspace.name,referenceHash:board.referenceHash,session_context:{session_id:'session-A',workdir:'fixture',workdir_is_read_only:false}}});
  const review=f.reply; const reviewResult=review.result?.result||review.result;
  assert.equal(reviewResult.outcome,'bound_session',JSON.stringify(review));
  assert.equal(f.sends.length,0); assert.equal(f.comments.length,0);
});

test('board prepare association returns an explicit no-redispatch first message for an unbound issue',async()=>{
  const f=dispatchFixture(); await f.start();
  const workspaceId=f.spaces[0].id, issueId=f.issues[0].id, referenceHash=f.referenceHash(0);
  const view=await f.open(0);
  const response=await f.call('prepareConversationTransfer',{workspaceId,issueId,referenceHash,intent:'associate',viewId:view.viewId},'action');
  assert.equal(response.error,undefined,JSON.stringify(response));
  assert.equal(response.result.mode,'associate_existing');
  assert.match(response.result.text,/不要重新派发/);
  assert.match(response.result.text,new RegExp(referenceHash));
  assert.equal(f.sends.length,0); assert.equal(f.comments.length,0);
});
