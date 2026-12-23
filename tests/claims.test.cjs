const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const test = require('node:test');
const { issueLinks, openBoardIssue } = require('../plugin/node/issue-links.cjs');
const { createClaims } = require('../plugin/claim-service.js');

async function fixture() {
  const route = { workspaceId: randomUUID(), issueId: randomUUID(), teammateId: 'bot_sample' };
  const target = { kind: 'bot', id: route.teammateId, label: '测试伙伴' };
  const records = new Map(), timers = new Map(), writes = [], sends = [];
  const storage = { key: (n) => [...records.keys()][n], get length() { return records.size; },
    getItem: (k) => records.get(k) || null, setItem: (k,v) => records.set(k,v), removeItem: (k) => records.delete(k) };
  const api = { found:false }, caps = {delegation:{execution:true, receiptQuery:true, settled:true}};
  const signal = { identifier:'EX-1', title:'题目', description:'任务正文', marked:false };
  const state = { writable:true, uncertain:false, failWrite:false };
  const host = { host:{call:()=>{}}, targets:{capabilities:async()=>caps, list:async()=>({targets:[target]}),
    resolve:async()=>target, get:async()=>api, send:async(input)=>{
      sends.push(input);
      if (state.uncertain) throw Object.assign(new Error('unknown'),{code:'DELIVERY_UNCERTAIN'});
      Object.assign(api,{found:true,requestKey:input.requestKey,target,taskId:'conversation',
        executionId:'plugin-target:example',settled:false,status:'accepted'});
      return api;
    }} };
  const deps = { host, storage, timer:(fn)=>{const id=Symbol();timers.set(id,fn);return id},
    cancelTimer:(id)=>timers.delete(id), requireWorkspace:async(id)=>{
      if(id!==route.workspaceId || !state.writable) throw Object.assign(new Error('workspace rejected'),{code:'MULTICA_WORKSPACE_DENIED'});
    }, worker:async(method,args)=>{
      if(method==='dispatchAccount')return 'original-account';
      if(method==='boardClaimIssue'||method==='dispatchSignal')return signal;
      assert.equal(method,'writeDispatchResult'); assert.equal(args.issueId,route.issueId);
      assert.equal(args.workspaceId,route.workspaceId); assert.equal(args.accountId,'original-account');
      assert.equal(args.text,'匹配该回执的最终回复');assert.equal(args.executionId,api.executionId);
      if(state.failWrite)throw Object.assign(new Error('unavailable'),{code:'MULTICA_CLI_FAILED'});
      writes.push(args); return {commentId:'one-comment'};
    }, readReply:async(task,msg,execution)=>{
      assert.equal(task,api.taskId); assert.equal(msg,'final-message'); assert.equal(execution,api.executionId);
      return '匹配该回执的最终回复';
    } };
  return {route, api, state, sends, writes, service:createClaims(deps), restart:()=>createClaims(deps),
    finish:()=>Object.assign(api,{settled:true,result:{outcome:'completed',outputMessageId:'final-message'}}),
    tick:async()=>{const jobs=[...timers.values()];timers.clear();for(const fn of jobs)await fn();}, storage};
}

test('selection and legacy label reads do not dispatch; manual concurrent claims share a receipt',async()=>{
  const f=await fixture();
  assert.equal((await f.service.inspect(f.route)).outcome,'available');
  assert.equal((await f.service.accept({...f.route,labelId:randomUUID()},{labeled:true})).outcome,'not_marked');
  assert.equal(f.sends.length,0);
  const [one,two]=await Promise.all([f.service.accept(f.route),f.service.accept(f.route)]);
  assert.equal(one.executionId,two.executionId);assert.equal(f.sends.length,1);
  assert.equal(f.sends[0].target.kind,'bot');
  assert.equal(f.storage.getItem(f.storage.key(0)).includes('任务正文'),false);
});

test('explicit conversation transfer binds the current session, stops old watcher and survives restart',async()=>{
  const f=await fixture();const receipt=await f.service.accept(f.route);const ref='a'.repeat(64);
  const credential=await f.service.prepareConversationTransfer(f.route,{sourceVersion:receipt.requestKey,accountId:'original-account',referenceHash:ref});
  const bound=await f.service.bindConversation(f.route,{sessionId:'lead-session-B',referenceHash:ref,explicit:true,accountId:'original-account',transferToken:credential.token});
  assert.equal(bound.handoffSessionId,'lead-session-B');assert.equal(bound.handoffStatus,'bound');
  f.finish();await f.tick();assert.equal(f.writes.length,0);
  const recovered=f.restart().inspect(f.route);assert.equal((await recovered).handoffSessionId,'lead-session-B');
  await assert.rejects(f.service.bindConversation(f.route,{sessionId:'lead-session-C',referenceHash:ref,explicit:true,accountId:'original-account',transferToken:credential.token}),{code:'CINDY_TRANSFER_TOKEN_INVALID'});
});

test('conversation transfer credentials expire and are bound to the reference',async()=>{
  const f=await fixture();const receipt=await f.service.accept(f.route);const ref='f'.repeat(64);
  const credential=await f.service.prepareConversationTransfer(f.route,{sourceVersion:receipt.requestKey,accountId:'original-account',referenceHash:ref});
  await assert.rejects(f.service.bindConversation(f.route,{sessionId:'new-session',referenceHash:'e'.repeat(64),explicit:true,accountId:'original-account',transferToken:credential.token}),{code:'CINDY_TRANSFER_TOKEN_INVALID'});
  const key=f.storage.key(0),record=JSON.parse(f.storage.getItem(key));record.pendingTransfer.expiresAt=Date.now()-1;
  f.storage.setItem(key,JSON.stringify(record));
  await assert.rejects(f.service.bindConversation(f.route,{sessionId:'new-session',referenceHash:ref,explicit:true,accountId:'original-account',transferToken:credential.token}),{code:'CINDY_TRANSFER_TOKEN_EXPIRED'});
});

test('a blank issue can be explicitly claimed by a new conversation without creating a task',async()=>{
  const f=await fixture();const ref='b'.repeat(64);
  const first=await f.service.bindConversation(f.route,{sessionId:'new-conversation-A',referenceHash:ref,explicit:true,accountId:'original-account'});
  assert.equal(first.outcome,'handoff_bound');
  assert.equal(first.mode,'conversation');
  assert.equal(first.handoffSessionId,'new-conversation-A');
  assert.equal(first.taskId,undefined);
  assert.equal(first.executionId,undefined);
  assert.match(first.requestKey,/^multica-/);
  const duplicate=await f.service.bindConversation(f.route,{sessionId:'new-conversation-A',referenceHash:ref,explicit:true,accountId:'original-account'});
  assert.equal(duplicate.handoffSessionId,'new-conversation-A');
  assert.equal(duplicate.taskId,undefined);
  assert.equal(duplicate.executionId,undefined);
  assert.equal(duplicate.requestKey,first.requestKey);
  assert.equal((await f.service.requireCurrentBinding(f.route,{sessionId:'new-conversation-A',accountId:'original-account'})).handoffSessionId,'new-conversation-A');
  assert.throws(()=>f.service.requireCurrentBinding(f.route,{sessionId:'other-conversation',accountId:'original-account'}),{code:'CINDY_BINDING_MISMATCH'});
  const restarted=f.restart();
  assert.equal((await restarted.requireCurrentBinding(f.route,{sessionId:'new-conversation-A',accountId:'original-account'})).handoffSessionId,'new-conversation-A');
});

test('an accepted claim resumes after restart and verifies a single issue comment',async()=>{
  const f=await fixture();await f.service.accept(f.route);f.service.stop();f.finish();
  const recovered=f.restart();recovered.restore();await f.tick();
  const result=await recovered.inspect(f.route);
  assert.equal(result.outcome,'written_and_verified');assert.equal(result.commentId,'one-comment');
  await recovered.accept(f.route);assert.equal(f.writes.length,1);assert.equal(f.sends.length,1);
});

test('uncertain acceptance never resends on a timer; revoked workspace never receives output',async()=>{
  const f=await fixture();f.state.uncertain=true;await f.service.accept(f.route);await f.tick();
  assert.equal(f.sends.length,1);assert.equal(f.writes.length,0);
  assert.equal((await f.service.inspect(f.route)).outcome,'delivery_uncertain');
  const g=await fixture();await g.service.accept(g.route);g.finish();g.state.writable=false;await g.tick();
  assert.equal(g.writes.length,0);assert.equal((await g.service.inspect(g.route)).outcome,'outside_workspace');
});

test('transient write errors retry with the original receipt; unsuccessful runs do not post a reply',async()=>{
  const f=await fixture();await f.service.accept(f.route);f.finish();f.state.failWrite=true;await f.tick();
  assert.equal((await f.service.inspect(f.route)).outcome,'writeback_unconfirmed');
  f.state.failWrite=false;await f.tick();assert.equal(f.writes.length,1);assert.equal(f.sends.length,1);
  const g=await fixture();await g.service.accept(g.route);Object.assign(g.api,{settled:true,result:{outcome:'failed'}});
  await g.tick();assert.equal((await g.service.inspect(g.route)).outcome,'ended_without_result');assert.equal(g.writes.length,0);
});

test('desktop and web routes identify the same issue, including missing or failing application',async()=>{
  const base='https://team.example.org:4443', params={slug:'example-space',issueId:randomUUID()}, links=issueLinks(params.slug,params.issueId,base);
  const open = (p,d,l)=>openBoardIssue(p,d,l,async()=>({slug:params.slug,base}));
  assert.equal(new URL(links.webUrl).origin,base);
  const {appBase}=require('../plugin/node/issue-links.cjs');
  assert.equal(appBase(null,'https://api.multica.ai'),'https://multica.ai');
  assert.equal(appBase('(not set)',base),base);
  assert.equal(appBase(base+'/app/', 'https://api.multica.ai'),base+'/app');
  assert.equal(appBase('javascript:invalid',base),null);
  await assert.rejects(open({...params,expectedUrl:'https://other.example.org'},async()=>null,()=>assert.fail()),{code:'MULTICA_ACCOUNT_CHANGED'});
  assert.equal(new URL(links.desktopUrl).searchParams.get('url'),links.webUrl);
  assert.equal(new URL(links.webUrl).pathname,'/example-space/issues/'+params.issueId);
  assert.throws(()=>issueLinks('example/other?open=1',params.issueId));
  assert.throws(()=>issueLinks(params.slug,'--flag'));
  assert.equal((await open(params,async()=>null,()=>assert.fail())).outcome,'web_fallback');
  assert.equal((await open(params,async()=>'app',async()=>{throw Error('gone')})).webUrl,links.webUrl);
  assert.equal((await open(params,async()=>'app',async(exe,uri)=>{
    assert.equal(exe,'app');assert.equal(uri,links.desktopUrl);
  })).outcome,'desktop_requested');
});
