const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./fixtures/verified-flow.cjs');
const slot='multica-bridge.ownership';
async function setup(){
  const f=await fixture(),a=f.issues[0],b={...a,id:randomUUID(),identifier:'A-2'};
  f.issues.push(b);f.other={...f.query,issue:b.identifier};
  f.status=async(q=f.query,s='A')=>(await f.invoke('get_dispatch_status',q,s)).result;
  f.db=()=>JSON.parse(f.journal.get(slot));
  f.detail=async(session,issue=f.issues[0])=>{
    f.focus=session;
    const route={...await f.route(),issueId:issue.id};
    return f.bindingDetail(route);
  };
  f.move=(card,actionId='move',sessionId='A')=>f.tool({type:'event',name:'card-action',callId:card.callId,sessionId,actionId,clickId:randomUUID(),userActionToken:randomUUID()});
  f.zero=()=>{assert.equal(f.writes.length+f.sends.length+f.mutations.length+f.comments.length,0);assert.equal(f.runs.length,1);};
  f.cards=[];const send=f.host.send;f.host.send=async msg=>{if(msg.type==='card-update')f.cards.push(msg);await send(msg);};
  return f;
}
test('protocol v1 projects separate dimensions, bind CAS is idempotent and ordinary cross-issue references stay read-only',async()=>{
  const f=await setup();const empty=await f.status();
  assert.equal(empty.schemaVersion,1);assert.equal(empty.conversationBinding.state,'unbound');
  assert.deepEqual([...empty.allowedActions],['read','copy_reference','bind','associate','dispatch']);
  const route=await f.route();const r=await f.call('boardBindCurrent',{...route,expectedRevision:null},'action');
  assert.equal(r.result?.outcome,'handoff_bound',r.error);
  const bound=await f.status(),revision=bound.conversationBinding.revision;
  assert.equal(bound.conversationBinding.viewId,route.viewId);assert.equal(bound.conversationBinding.state,'bound_current');
  for(const k of ['run','writeback','statusUpdate','taskDelivery'])assert.equal(bound[k].state,'none');
  assert.ok(bound.allowedActions.includes('preview_status'));assert.ok(!bound.allowedActions.includes('dispatch'));
  assert.equal((await f.claim('请接手')).result.conversationBinding.revision,revision);
  const before=f.journal.get(slot);const read=await f.claim('看看这张工单','A',f.other);
  assert.equal(read.result.outcome,'reference_only');assert.match(read.result.message,/A-1.*A-2.*只读/);
  assert.notEqual(read.result.issueIdentity.referenceHash,bound.issueIdentity.referenceHash);
  for(const text of ['请处理这张工单','请将这张工单关联到当前 Cindy 对话，复用已有成果。']){
    const x=await f.claim(text,'A',f.other);assert.equal(x.result.outcome,'conflict');
    const card=f.cards.at(-1);assert.match(card.html,/保持 A-1.*放弃本次 A-2.*确认转移到 A-2/);
    await f.move(card,'discard');await f.move(card);assert.equal(f.journal.get(slot),before);
  }
  const other=await f.status(f.query,'B');assert.equal(other.conversationBinding.state,'bound_other_session');
  assert.deepEqual([...other.allowedActions],['read','copy_reference','view_binding','transfer_here']);f.zero();
});
test('move consumes a physical action and native consent, atomically exchanges both grants, invalidates old previews across restart',async()=>{
  const f=await setup();await f.claim('请接手');
  const preview=(await f.invoke('preview_bound_agent_relay',{...f.query,agentId:f.run.agent_id,prompt:'合成核对'})).result;
  const before=f.db();await f.claim('请接手','A',f.other);const card=f.cards.at(-1);
  await f.move(card,'move','unrelated');assert.deepEqual(f.db(),before);f.cancel=true;await f.move(card);assert.deepEqual(f.db(),before);
  f.cancel=false;await f.claim('请接手','A',f.other);const next=f.cards.at(-1);
  await Promise.all([f.move(next),f.move(next)]);
  const db=f.db();assert.equal(db.generation,before.generation+1,JSON.stringify(f.cards.at(-1)));
  assert.equal(db.rows.filter(j=>j.handoffSessionId==='A').length,1);
  assert.deepEqual(db.events.slice(-2).map(x=>x.event),['transfer_out','transfer_in']);
  assert.equal((await f.invoke('confirm_bound_agent_relay',{previewId:preview.previewId})).ok,false);
  await f.start();assert.equal((await f.status(f.other)).conversationBinding.state,'bound_current');
  assert.equal((await f.status(f.query,'Z')).conversationBinding.state,'transferred');
  assert.equal((await f.invoke('set_issue_status',{workspaceId:f.spaces[0].id,issue:'A-1',status:'done'})).ok,false);f.zero();
});
test('old conflict card cannot displace a competing owner or use a changed snapshot',async()=>{
  for(const race of ['taken','changed','focus']){
    const f=await setup();await f.claim('请接手');await f.claim('请接手','A',f.other);const card=f.cards.at(-1);
    if(race==='taken')await f.claim('请接手','B',f.other);
    f.focus='A';f.during=()=>{if(race==='changed')f.issues.at(-1).status='done';if(race==='focus')f.focus='elsewhere';};
    const before=f.db();await f.move(card);assert.deepEqual(f.db(),before);f.zero();
  }
});
test('relay, comment and status evidence are scoped to one revision, sibling and parent get zero effects',async()=>{
  const f=await setup();await f.claim('请接手');const route=await f.route(),q=f.query;
  const impact=await f.invoke('preview_bound_agent_relay',{...f.other,agentId:f.run.agent_id,prompt:'只读'});assert.ok(!impact.result.previewId);
  for(const extra of [{updates:[{issueId:'A-2',status:'done'}]},{updates:[],parentStatus:'done'}])assert.equal((await f.invoke('preview_multica_updates',{...q,...extra})).ok,false);
  f.zero();const p=(await f.invoke('preview_bound_agent_relay',{...q,agentId:f.run.agent_id,prompt:'合成复核'})).result;
  await f.invoke('confirm_bound_agent_relay',{previewId:p.previewId});const model=await f.status();
  assert.equal(model.run.runId,f.runs[1].id);assert.equal(model.writeback.commentId,f.comments[0].id);
  assert.equal(model.writeback.state,'writeback_confirmed');assert.equal(f.writes.length,1);
  await f.claim('请处理','A',f.other);assert.equal(f.writes.length,1);
  const change=()=>f.invoke('set_issue_status',{workspaceId:route.workspaceId,issue:q.issue,status:'in_progress'});
  await Promise.all([change(),change()]);assert.equal(f.mutations.length,1);await f.start();
  const m=await f.status();assert.equal(m.statusUpdate.state,'status_confirmed');
  for(const op of [m.run,m.writeback,m.statusUpdate]){
    assert.equal(op.revision,m.conversationBinding.revision);assert.deepEqual(op.issueIdentity,m.issueIdentity);assert.ok(op.actor&&op.source&&op.requestId);
  }
  assert.equal((await f.status(f.other)).run.state,'none');assert.equal(f.sends.length,0);
});
test('unsupported schema, corrupt task on a conversation, duplicated owners and old claim rows block writes without repair',async()=>{
  for(const mutate of [db=>db.schemaVersion=42,db=>db.rows[0].taskId='wrong',db=>db.rows.push(db.rows[0]),db=>db.events=[]]){
    const f=await setup();await f.claim('请接手');const db=f.db();mutate(db);const raw=JSON.stringify(db);f.journal.set(slot,raw);
    await f.start();assert.equal((await f.invoke('get_dispatch_status',f.query)).ok,false);
    assert.equal((await f.invoke('set_issue_status',{workspaceId:f.spaces[0].id,issue:'A-1',status:'done'})).ok,false);
    assert.equal(f.journal.get(slot),raw);f.zero();
  }
  const f=await setup(),route=await f.route();f.journal.set('multica-bridge.claim.multica-'+route.workspaceId+'-'+route.issueId,JSON.stringify({mode:'conversation'}));
  assert.equal((await f.claim('请接手')).ok,false);f.zero();
});

test('native cross-issue move blocks both routes until confirmation and does not turn a draft into authority',async()=>{
  const f=await setup();await f.claim('请接手');await f.claim('请处理这张工单','A',f.other);
  const reached=Promise.withResolvers(),finish=Promise.withResolvers();
  f.during=async()=>{f.during=null;reached.resolve();await finish.promise;};
  const flight=f.move(f.cards.at(-1));await reached.promise;
  for(const q of [f.query,f.other]){
    const model=await f.status(q);assert.equal(model.conversationBinding.state,'transfer_pending');
    assert.deepEqual([...model.allowedActions],['read','copy_reference']);
    assert.equal((await f.invoke('set_issue_status',{workspaceId:f.spaces[0].id,issue:q.issue,status:'done'})).ok,false);
  }
  finish.resolve();await flight;assert.equal((await f.status(f.other)).conversationBinding.state,'bound_current');f.zero();
});
test('lost status receipt stays quarantined after restart and a real task receipt never becomes conversation authority',async()=>{
  const f=await setup();await f.claim('请接手');f.afterMutation=()=>{throw Error('synthetic disconnect');};
  const write=()=>f.invoke('set_issue_status',{workspaceId:f.spaces[0].id,issue:'A-1',status:'in_progress'});
  await write();await f.start();const model=await f.status();assert.equal(model.conversationBinding.state,'uncertain');
  assert.equal(model.statusUpdate.state,'uncertain');assert.ok(f.db().events.some(e=>e.event==='status_pending'));assert.equal((await write()).ok,false);assert.equal(f.mutations.length,1);
  const g=await setup(),route=await g.route();const receipt=await g.submit(route);assert.equal(receipt.result?.outcome,'submitted',receipt.error);
  const record=await g.status();assert.equal(record.taskDelivery.taskId,receipt.result.taskId);assert.equal(record.taskDelivery.executionId,receipt.result.executionId);
  assert.ok(record.taskDelivery.requestKey);assert.equal(record.conversationBinding.sessionId,undefined);
  assert.equal((await g.claim('请接手')).result.outcome,'dispatch_only');assert.equal(g.sends.length,1);assert.equal(g.writes.length,0);
});

test('board transfer needs one native consent, reads back a unique owner, and consumes a double click once',async()=>{
  const f=await setup();await f.claim('请接手');
  const original=f.db(),d=await f.detail('B');assert.ok(d.model.allowedActions.includes('transfer_here'));
  f.prompts.length=0;
  const replies=await Promise.all([d.transfer(),d.transfer()]);
  assert.equal(replies.filter(x=>x.result?.outcome==='handoff_bound').length,1,JSON.stringify(replies));
  assert.equal(replies.filter(x=>x.code==='CINDY_OPERATION_BUSY').length,1);
  assert.equal(f.prompts.length,1);assert.match(f.prompts[0].body,/工作区 a[\s\S]*A-1 · todo[\s\S]*A.*→.*B/);
  const stored=f.db();assert.equal(stored.generation,original.generation+1);assert.equal(stored.rows.length,1);
  assert.equal(stored.rows[0].handoffSessionId,'B');assert.notEqual(stored.rows[0].handoffVersion,original.rows[0].handoffVersion);
  assert.equal(stored.events.at(-1).event,'transfer');assert.ok((await d.transfer()).error);
  await f.start();assert.equal((await f.status(f.query,'B')).conversationBinding.state,'bound_current');
  assert.equal((await f.invoke('set_issue_status',{workspaceId:d.args.workspaceId,issue:f.query.issue,status:'done'},'A')).ok,false);f.zero();
  const change=()=>f.invoke('set_issue_status',{workspaceId:d.args.workspaceId,issue:f.query.issue,status:'done'},'B');
  const confirmed=await Promise.all([change(),change()]);assert.equal(confirmed.filter(x=>x.result?.confirmed).length,1);
  assert.deepEqual(f.mutations,[{ws:d.args.workspaceId,id:d.args.issueId,status:'done'}]);
});

test('cancel, expiry, closed detail, session ABA, unavailable target, account, status and revision reject a late board confirmation',async t=>{
  for(const event of ['cancel','expiry','close','sessionABA','target','account','status','revision'])await t.test(event,async()=>{
    const f=await setup();await f.claim('请接手');const d=await f.detail('B'),original=f.journal.get(slot);
    const entered=Promise.withResolvers(),finish=Promise.withResolvers();f.during=()=>{entered.resolve();return finish.promise;};
    const transfer=d.transfer();await entered.promise;
    for(const session of ['A','B']){
      const state=await f.status(f.query,session);assert.equal(state.conversationBinding.state,'transfer_pending');
      assert.deepEqual([...state.allowedActions],['read','copy_reference']);
      assert.equal((await f.invoke('set_issue_status',{workspaceId:d.args.workspaceId,issue:f.query.issue,status:'done'},session)).ok,false);
    }
    if(event==='cancel')f.cancel=true;
    if(event==='expiry')await f.tick();
    if(event==='close')await d.close();
    if(event==='sessionABA')for(const s of ['A','B']){f.focus=s;await f.tool({type:'event',name:'did-session-switched',data:{sessionId:s}});}
    if(event==='target')f.targets.resolve=async()=>null;
    if(event==='account')f.user=randomUUID();
    if(event==='status')f.issues[0].status='done';
    if(event==='revision'){
      const db=f.db(),next=randomUUID();db.rows[0].handoffVersion=next;db.events.at(-1).revision=next;f.journal.set(slot,JSON.stringify(db));
    }
    const expected=event==='revision'?f.journal.get(slot):original;
    if(['close','sessionABA','expiry'].includes(event)){
      assert.ok((await transfer).error); // Release while the old native dialog is still outstanding.
      f.during=null;const current=await f.detail('B');assert.ok(current.model.allowedActions.includes('transfer_here'));
    }
    finish.resolve();const reply=await transfer;
    if(event==='cancel')assert.equal(reply.result?.outcome,'cancelled');else assert.ok(reply.error);
    assert.equal(f.journal.get(slot),expected);f.zero();
  });
});

test('board cross-issue move consumes both revisions together and never displaces a competing owner',async()=>{
  const f=await setup();await f.claim('请接手');const target=f.issues.at(-1),b=await f.detail('A',target);
  assert.equal(b.model.conversationBinding.state,'conflict');assert.ok(b.model.allowedActions.includes('preview_move'));
  assert.ok((await b.transfer()).error);const before=f.db();
  const moved=await b.transfer('preview_move');assert.equal(moved.result?.outcome,'handoff_bound',moved.error);
  assert.equal(f.db().generation,before.generation+1);assert.deepEqual(f.db().events.slice(-2).map(x=>x.event),['transfer_out','transfer_in']);
  assert.equal(f.db().rows.filter(x=>x.handoffSessionId==='A').length,1);
  await f.claim('请接手','C');const full=await f.detail('C',target);
  assert.equal(full.model.conversationBinding.state,'conflict');assert.ok(full.model.allowedActions.includes('view_binding'));
  const saved=f.journal.get(slot);for(const action of ['preview_move','transfer_here'])assert.ok((await full.transfer(action)).error);
  assert.equal(f.journal.get(slot),saved);f.zero();
});

test('a late native receipt cannot consume or unlock a newer confirmation on the same detail',async()=>{
  const f=await setup();await f.claim('请接手');const d=await f.detail('B'),original=f.journal.get(slot);
  const dialog=()=>{const opened=Promise.withResolvers(),answered=Promise.withResolvers();
    f.during=()=>{opened.resolve();return answered.promise;};return {opened:opened.promise,answer:answered.resolve};};
  const first=dialog(),a=d.transfer();await first.opened;await f.tick();assert.ok((await a).error);
  const second=dialog(),b=d.transfer();await second.opened;first.answer();await new Promise(setImmediate);
  assert.equal(f.journal.get(slot),original);assert.equal((await f.status(f.query,'B')).conversationBinding.state,'transfer_pending');
  assert.equal((await d.transfer()).code,'CINDY_OPERATION_BUSY');second.answer();assert.equal((await b).result?.outcome,'handoff_bound');
  assert.equal(f.db().events.filter(e=>e.event==='transfer').length,1);f.zero();
});
