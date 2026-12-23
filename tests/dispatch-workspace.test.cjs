const test = require('node:test');
const assert = require('node:assert/strict');
const fixture = require('./fixtures/dispatch-host.cjs');
const {randomUUID} = require('node:crypto');
const next = () => new Promise(setImmediate);

for (const restart of [false,true]) test('project A and B, delayed A receipt, B finishes first, restart='+restart, async()=>{
  const f=fixture();await f.start();
  const a=await f.open(0), delayed=Promise.withResolvers();
  f.receiptGate = r=>r===f.receipts[0]?delayed.promise:null;
  const pending=f.submit(a);for(let i=0;i<100&&!f.sends.length;i++)await new Promise(r=>setTimeout(r,2));
  assert.equal(f.sends.length,1);
  await f.leave(a);
  const b=await f.open(1);
  const sent=await f.submit(b);
  assert.equal(sent.result.outcome,'submitted');
  assert.equal(f.receipts.length,2);
  assert.notEqual(f.receipts[0].taskId,f.receipts[1].taskId);
  assert.notEqual(f.receipts[0].executionId,f.receipts[1].executionId);
  assert.deepEqual(f.sends.map(x=>x.target.id),['shared','shared']);
  delayed.resolve();await pending;
  assert.equal(f.journal.size,2);
  if(restart)await f.start();
  const current=restart?await f.open(1):b;
  f.finish(1);await f.tick();
  assert.equal(f.comments.length,0);
  f.finish(0);await f.tick();await f.tick();
  assert.equal(f.comments.length,0);
  for (const [route,i] of [[current,1],[await f.open(0),0]]) {
    const {result}=await f.call('boardClaimState',route);
    assert.equal(result.outcome,'confirmation_required');assert.equal(result.taskId,f.receipts[i].taskId);assert.equal(result.taskDelivery.executionId,f.receipts[i].executionId);assert.equal(result.issueIdentity.workspaceId,f.spaces[i].id);
  }
  assert.equal(f.comments.length,0);assert.equal(f.sends.length,2);
});

test('legacy paused receipt stays manual, retries do not deliver or comment twice',async()=>{
  const f=fixture();await f.start();const a=await f.open(0);await f.submit(a);f.finish(0);
  const [[key,raw]]=f.journal.entries();
  f.journal.set(key,JSON.stringify({...JSON.parse(raw),outcome:'writeback_unconfirmed',errorCode:'MULTICA_DISPATCH_TEST_WORKSPACE_ONLY'}));
  await f.start();await f.tick();assert.equal(f.comments.length,0);
  const route=await f.open(0);
  for(let i=0;i<2;i++)assert.equal((await f.call('boardRetryClaim',{...route,confirmed:true},'action')).result.outcome,'confirmation_required');
  assert.equal(f.sends.length,1);assert.equal(f.comments.length,0);
});

test('closed view, missing confirmation, membership, ownership and account checks fail closed',async()=>{
  const f=fixture();await f.start();const a=await f.open(0), b=await f.open(1);
  assert.equal((await f.call('boardClaim',a,'action')).code,'MULTICA_CONFIRM_REQUIRED');
  assert.equal((await f.submit({...a,workspaceId:b.workspaceId})).code,'MULTICA_VIEW_CHANGED');
  assert.ok((await f.submit({...a,issueId:b.issueId})).error);
  f.allowed=[f.spaces[1]];assert.equal((await f.submit(a)).code,'MULTICA_WORKSPACE_DENIED');
  f.allowed=f.spaces;f.user=randomUUID();assert.equal((await f.submit(b)).code,'MULTICA_ACCOUNT_CHANGED');f.user=f.account;
  const wait=Promise.withResolvers();f.resolveGate=()=>wait.promise;
  const sending=f.submit(a);await next();await f.leave(a);wait.resolve();
  assert.equal((await sending).code,'MULTICA_VIEW_CHANGED');
  assert.equal((await f.submit(a)).code,'MULTICA_VIEW_CHANGED');assert.equal(f.sends.length,0);
  assert.equal((await f.submit(b)).result.outcome,'submitted');
});

test('background write checks original membership, issue and account even without a panel',async()=>{
  for(const change of [f=>f.allowed=[],f=>f.user=randomUUID(),f=>f.issues[0].workspace_id=f.spaces[1].id]){
    const f=fixture();await f.start();const a=await f.open(0);await f.submit(a);await f.leave(a);
    change(f);f.finish(0);await f.tick();assert.equal(f.comments.length,0);
  }
});
