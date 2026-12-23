const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./fixtures/dispatch-host.cjs');
const manifest=require('../plugin/ghost.json');
const multica=require('../plugin/node/multica.cjs');
const preview='preview_cindy_dispatch',confirm='confirm_cindy_dispatch',status='get_dispatch_status';
const query={workspace:'A',issue:'A-1'},dispatch={...query,targetKind:'project',targetName:'Shared project'};
test('the public contract exposes three scoped tools and keeps legacy operations',()=>{
  assert.ok(manifest.sessionContext && manifest.confirm && manifest.agent.targets);
  assert.ok(manifest.manual.items.some(item=>item.name==='dispatch'));
  for(const name of [preview,confirm,status,'get_issue','assign_issue','sync_dispatch']) {
    const entries=manifest.tools.filter(t=>t.name===name);assert.equal(entries.length,1);
    assert.equal(entries[0].parameters.additionalProperties,false);
  }
  assert.deepEqual(Object.keys(manifest.tools.find(t=>t.name===confirm).parameters.properties),['previewId']);
});
async function setup(){
  const f=fixture();let now=Date.now();f.clock=class extends Date {static now(){return now;}};
  f.expire=()=>now+=181000;
  f.profiles=[''];f.prompts=[];f.requests=[];
  f.issues[0].description='private fixture body';
  f.directory=[{kind:'project',id:'shared',label:'Shared project'},{kind:'task',id:'demo-thread',label:'示例对话'},
    {kind:'bot',id:'import_demo',label:'示例伙伴'}];
  f.targets.list=async({targetKind})=>({targets:f.directory.filter(item=>item.kind===targetKind)});
  f.targets.resolve=async({target})=>f.directory.find(t=>t.id===target.id && t.kind===target.kind);
  f.targets.capabilities=async()=>({delegation:{execution:true,receiptQuery:true,settled:true}});
  f.host.confirm=async input=>{f.prompts.push(input);await f.onPrompt?.();return f.answer || {ok:true,confirmed:true};};
  f.request=async req=>{
    const {method,params:p}=req;f.requests.push(req);
    assert.ok(!('session_context' in p));
    const reply=result=>({ok:true,result:{ok:true,result}});
    if (method==='dispatchProfiles') return reply(f.profiles);
    if (method==='list_issue_comments') {
      assert.equal(p.threadId,f.comments[0].id);assert.equal(p.tail,0);
      return reply({workspaceId:p.workspaceId,issueId:p.issue,comments:[{id:'other',content:'unrelated'},...f.comments]});
    }
    if (method==='get_issue') {
      const issue=f.issues.find(row=>row.workspace_id===p.workspaceId && row.identifier===p.issue);
      if (!issue) throw Error('sensitive_cli_diagnostic');
      return reply({workspaceId:p.workspaceId,issue:{...issue,...multica.summarize(issue,p.workspaceId)}});
    }
    if (method==='boardAgentPreview') return reply({target:{issue:'A-1',agent:{id:p.agentId,name:'Fixture agent'},comment:'[Fixture agent](mention://agent/'+p.agentId+')\\n\\n'+p.prompt,requestKey:'cindy-agent-'+('1'.repeat(64))},input:{workspaceId:p.workspaceId,issueId:p.issueId,expectedAccount:p.expectedAccount,agentId:p.agentId,prompt:p.prompt},fingerprint:'fixture'});
    if (method==='boardAgentCommit') return reply({outcome:'verified',commentId:randomUUID(),executionId:randomUUID(),requestKey:'cindy-agent-'+('1'.repeat(64)),status:'queued'});
    return f.defaultRequest(req);
  };
  await f.start();
  const responses=new Map();f.host.send=async msg=>responses.set(msg.callId,msg);
  f.invoke=async(tool,args,session='example-session',readOnly=false)=>{
    const callId=randomUUID();
    await f.tool({type:'tool-call',tool,callId,args:{...args,session_context:{session_id:session,workdir:'private-directory',workdir_is_read_only:readOnly}}});
    const response=responses.get(callId);assert.equal(response.type,'tool-result');return response;
  };
  f.draft=async(args=dispatch)=>{const r=await f.invoke(preview,args);assert.ok(r.result?.previewId,JSON.stringify(r));return {previewId:r.result.previewId};};
  return f;
}

test('Agent, board and CLI use one issue; preview/status cannot post, claim, or expose hidden input',async()=>{
  const f=await setup();const before=await f.invoke(status,query);
  assert.equal(before.result.issue.status,'todo');assert.equal(before.result.cindy.outcome,'available');
  const token=await f.draft();assert.equal(f.sends.length+f.comments.length+f.journal.size+f.prompts.length,0);
  assert.doesNotMatch(JSON.stringify(before),/private fixture|private-directory|demo-thread/);
  const result=await f.invoke(confirm,token);assert.equal(result.result.cindy.outcome,'submitted');
  assert.equal(f.prompts.length,1);assert.match(f.prompts[0].body,/A-1.*Shared project.*评论/s);
  assert.equal(f.sends.length,1);assert.equal(f.sends[0].target.kind,'project');
  assert.doesNotMatch(JSON.stringify(f.sends),/private-directory/);
  assert.equal((await f.invoke(confirm,token)).errorCode,'DISPATCH_STALE');
  f.finish(0);const journal=[...f.journal];const done=await f.invoke(status,query);
  assert.equal(done.result.cindy.execution,'completed');assert.equal(f.comments.length,0);assert.deepEqual([...f.journal],journal);
  assert.ok(!(await f.invoke(preview,dispatch)).result.previewId);assert.equal(f.comments.length,0);
  await f.tick();assert.equal(f.comments.length,1);
  assert.equal((await f.invoke(status,query)).result.cindy.writeback,'verified');
  const resultRead=(await f.invoke(status,{...query,includeResult:true})).result;
  assert.equal(resultRead.resultComment.text,f.comments[0].content);
  assert.equal(f.comments.length,1);
  const route=await f.open(0);assert.equal((await f.call('boardClaimState',route)).result.outcome,'written_and_verified');
});

test('workspace, desktop profiles and duplicate targets require a choice; no internal paths or CLI diagnostics',async()=>{
  const f=await setup();f.profiles=['desktop-demo-a','desktop-demo-b'];
  const a=await f.invoke(status,query);assert.equal(a.result.outcome,'instance_required');assert.doesNotMatch(JSON.stringify(a),/desktop-demo/);
  const instance=a.result.candidates[1].instance;
  const b=await f.invoke(status,{issue:query.issue,instance});assert.equal(b.result.outcome,'workspace_required');
  const c=await f.invoke(status,{...query,workspace:'B',instance});assert.equal(c.ok,false);assert.doesNotMatch(JSON.stringify(c),/sensitive_cli/);
  f.directory.push({kind:'project',id:'private-directory',label:'Shared project'});
  const ambiguous=await f.invoke(preview,{...dispatch,instance});
  assert.equal(ambiguous.result.candidates.length,2);assert.doesNotMatch(JSON.stringify(ambiguous),/private-directory/);
  await f.draft({...dispatch,instance,targetRef:ambiguous.result.candidates[1].targetRef});
  assert.ok(f.requests.some(r=>r.method==='get_issue' && r.params._boardProfile===f.profiles[1]));
  assert.equal(f.sends.length,0);
});

test('confirmation is single-use, bound to host session and unavailable to read-only calls',async()=>{
  const f=await setup();const draft=await f.draft();
  for (const extra of [{confirmed:true},{viewId:'spoof'},{_boardProfile:'other'},{replaceExecutionId:'fake'}]) {
    assert.equal((await f.invoke(confirm,{...draft,...extra})).errorCode,'INVALID_PARAMS');
  }
  assert.equal((await f.invoke(confirm,draft,'elsewhere')).errorCode,'DISPATCH_STALE');
  assert.equal((await f.invoke(confirm,draft,'example-session',true)).errorCode,'SESSION_REQUIRED');
  f.answer={ok:true,confirmed:false};assert.equal((await f.invoke(confirm,draft)).result.outcome,'cancelled');
  assert.equal((await f.invoke(confirm,draft)).errorCode,'DISPATCH_STALE');
  f.answer={ok:false,confirmed:true};assert.equal((await f.invoke(confirm,await f.draft())).errorCode,'CONFIRM_UNAVAILABLE');
  const old=await f.draft();f.expire();assert.equal((await f.invoke(confirm,old)).errorCode,'DISPATCH_STALE');
  assert.equal(f.sends.length+f.comments.length+f.journal.size,0);
});

test('changes during host prompt invalidate delivery; never fall back to another profile or target',async()=>{
  for (const change of [f=>f.user=randomUUID(),f=>f.issues[0].title='edited',f=>f.issues[0].description='new',
    f=>f.issues[0].status='done',f=>f.profiles=['desktop-another'],f=>f.allowed=[],f=>f.directory[0].label='renamed',
    f=>f.directory.push({...f.directory[0],id:'duplicate'}),f=>f.expire()]) {
    const f=await setup();const draft=await f.draft();f.onPrompt=()=>change(f);
    assert.equal((await f.invoke(confirm,draft)).ok,false);assert.equal(f.sends.length+f.comments.length,0);
  }
});

test('board wins the race during confirmation and a duplicate cannot trigger reconciliation',async()=>{
  const f=await setup(),route=await f.open(0),draft=await f.draft();
  f.onPrompt=async()=>{await f.submit(route);f.finish(0);};
  const result=await f.invoke(confirm,draft);assert.equal(result.result.outcome,'already_claimed');
  assert.equal(f.sends.length,1);assert.equal(f.comments.length,0);
  f.user=randomUUID();assert.equal((await f.invoke(status,query)).ok,false);
});
test('missing authorization and an uncertain host acknowledgement never cause an automatic resend',async()=>{
  const f=await setup();const draft=await f.draft();
  f.host.confirm=undefined;assert.equal((await f.invoke(confirm,draft)).errorCode,'CONFIRM_UNAVAILABLE');
  assert.equal(f.sends.length,0);
  f.host.confirm=async()=>({ok:true,confirmed:true});
  f.targets.send=async spec=>{f.sends.push(spec);throw Error('private diagnostic');};
  const token=await f.draft();const response=await f.invoke(confirm,token);
  assert.equal(response.result.cindy.outcome,'delivery_uncertain');
  assert.ok(!(await f.invoke(preview,dispatch)).result.previewId);
  assert.equal((await f.invoke(confirm,token)).errorCode,'DISPATCH_STALE');
  assert.equal(f.sends.length,1);assert.equal(f.comments.length,0);
});
test('original Agent issue tool never forwards session metadata; preview cannot bypass denied partner capability',async()=>{
  const f=await setup();
  const r=await f.invoke('get_issue',{issue:query.issue,workspaceId:f.spaces[0].id});
  assert.equal(r.result.issue.identifier,query.issue);
  assert.doesNotMatch(JSON.stringify(f.requests),/private-directory|example-session/);
  f.targets.capabilities=async()=>({delegation:{execution:false}});
  const denied=await f.invoke(preview,{...query,targetName:'示例伙伴',targetKind:'partner'});
  assert.equal(denied.errorCode,'TARGET_UNAVAILABLE');assert.equal(f.prompts.length+f.sends.length,0);
});
test('bound review accepts only the current host session and never submits a second task',async()=>{
  const f=await setup();
  f.host.targets.list=async()=>({targets:[{kind:'bot',id:'bot_fixture',label:'Fixture agent'}]});
  f.host.targets.resolve=async({target})=>({...target,label:'Fixture agent'});
  const key='multica-'+f.spaces[0].id+'-'+f.issues[0].id;
  f.receipts[0]={taskId:'conversation',executionId:'plugin-target:bound',requestKey:key,status:'accepted',settled:true,target:{kind:'bot',id:'bot_fixture'}};
  f.journal.set('multica-bridge.claim.'+key,JSON.stringify({workspaceId:f.spaces[0].id,issueId:f.issues[0].id,mode:'partner',teammateId:'bot_fixture',accountId:f.account,taskId:'conversation',executionId:'plugin-target:bound',handoffSessionId:'conversation',handoffVersion:'v1',outcome:'submitted',requestKey:key,watch:false}));
  const result=await f.invoke('preview_bound_agent_review',{issue:f.issues[0].identifier,workspace:'A'},'conversation');
  assert.equal(result.ok,true);assert.equal(result.result.outcome,'bound_session');assert.equal(f.sends.length,0);
  const other=await f.invoke('preview_bound_agent_review',{issue:f.issues[0].identifier,workspace:'A'},'other-session');
  assert.equal(other.result.outcome,'session_not_bound');assert.equal(f.sends.length,0);
});

test('a first explicit transfer in a blank ordinary conversation binds without dispatching',async()=>{
  const f=await setup();
  const ref=f.referenceHash(0);
  const text='????????[Multica ? demo ? A-1] ref:'+ref;
  const result=await f.invoke('consume_conversation_transfer',{issue:'A-1',workspace:'A',text,explicit:true},'new-session');
  assert.equal(result.ok,true,JSON.stringify(result));
  assert.equal(result.result.outcome,'bound_session');
  assert.equal(result.result.cindy.mode,'conversation');
  assert.equal(result.result.cindy.handoffSessionId,'new-session');
  assert.equal(result.result.cindy.taskId,undefined);
  assert.equal(result.result.cindy.executionId,undefined);
  assert.equal(f.sends.length,0);
  const duplicate=await f.invoke('consume_conversation_transfer',{issue:'A-1',workspace:'A',text,explicit:true},'new-session');
  assert.equal(duplicate.result.outcome,'bound_session');
  assert.equal(f.sends.length,0);
  const other=await f.invoke('consume_conversation_transfer',{issue:'A-1',workspace:'A',text,explicit:true},'other-session');
  assert.equal(other.ok,true);
  assert.equal(other.result.outcome,'transfer_required');
});

test('short explicit takeover derives canonical ref, while structured/text conflicts fail closed',async()=>{
  const f=await setup(); const ref=f.referenceHash(0);
  const short=await f.invoke('consume_conversation_transfer',{issue:'A-1',workspace:'A',text:'请在当前对话承接这张工单。',explicit:true},'short-session');
  assert.equal(short.result.outcome,'bound_session'); assert.equal(short.result.cindy.referenceHash,ref);
  const g=await setup(); const mismatch=await g.invoke('consume_conversation_transfer',{issue:'A-1',workspace:'A',referenceHash:'a'.repeat(64),text:'请接手',explicit:true},'short-session');
  assert.equal(mismatch.ok,false); assert.equal(mismatch.errorCode,'TRANSFER_INVALID');
  const h=await setup(); const textRef=h.referenceHash(0); const conflict=await h.invoke('consume_conversation_transfer',{issue:'A-1',workspace:'A',referenceHash:textRef,text:'ref:'+'b'.repeat(64)+' 请接手',explicit:true},'short-session');
  assert.equal(conflict.ok,false); assert.equal(conflict.errorCode,'TRANSFER_INVALID');
});

test('ordinary copied references remain read-only and cannot create a binding',async()=>{
  const f=await setup();
  const ref=f.referenceHash(0);
  const result=await f.invoke('consume_conversation_transfer',{issue:'A-1',workspace:'A',text:'[Multica ? demo ? A-1] ref:'+ref},'new-session');
  assert.equal(result.ok,true);
  assert.equal(result.result.outcome,'reference_only');
  assert.equal(f.sends.length,0);
  assert.equal(f.journal.size,0);
});

test('generated references reject tampering and cross-workspace replay before binding',async()=>{
  const f=await setup();
  const ref=f.referenceHash(0);
  const bad=await f.invoke('consume_conversation_transfer',{issue:'A-1',workspace:'A',text:'[Multica / A / A-1] ref:'+'a'.repeat(64),explicit:true},'new-session');
  assert.equal(bad.ok,false); assert.equal(bad.errorCode,'TRANSFER_INVALID');
  const other=await f.invoke('consume_conversation_transfer',{issue:'A-1',workspace:'B',text:'[Multica / B / A-1] ref:'+ref,explicit:true},'new-session');
  assert.equal(other.ok,false); assert.equal(f.journal.size,0); assert.equal(f.sends.length,0);
});

test('bound conversation can preview and confirm one controlled agent relay',async()=>{
  const f=await setup(); const ref=f.referenceHash(0); f.issues[0].referenceHash=ref;
  const handoff='[Multica / demo / A-1] ref:'+ref;
  const take=await f.invoke('consume_conversation_transfer',{issue:'A-1',workspace:'A',text:handoff,explicit:true},'bound-session');
  assert.equal(take.result.outcome,'bound_session');
  const agentId=randomUUID();
  const preview=await f.invoke('preview_bound_agent_relay',{issue:'A-1',workspace:'A',referenceHash:ref,agentId,prompt:'请复核合成工单结果'},'bound-session');
  assert.equal(preview.result.outcome,'preview'); assert.ok(preview.result.previewId);
  const confirmed=await f.invoke('confirm_bound_agent_relay',{previewId:preview.result.previewId},'bound-session');
  assert.equal(confirmed.result.outcome,'verified'); assert.equal(f.sends.length,0); assert.equal(f.comments.length,0);
  const other=await f.invoke('confirm_bound_agent_relay',{previewId:preview.result.previewId},'other-session');
  assert.equal(other.ok,false);
});

test('existing conversation and host-listed imported partner dispatch require confirmed matching target',async()=>{
  for(const [targetKind,targetName,kind] of [['task','示例对话','task'],['partner','示例伙伴','bot']]) {
    const f=await setup();const args=await f.draft({...query,targetKind,targetName});
    const results=await Promise.all([f.invoke(confirm,args),f.invoke(confirm,args)]);
    assert.equal(results.filter(r=>r.ok).length,1);assert.equal(f.prompts.length,1);assert.equal(f.sends.length,1);
    assert.equal(f.sends[0].target.kind,kind);assert.equal(!!f.sends[0].delegation,kind==='bot');
  }
});
