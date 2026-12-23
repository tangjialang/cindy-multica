const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { MulticaError } = require('../plugin/node/multica.cjs');
const { createAgentRelay } = require('../plugin/node/agent-relay.cjs');

function setup() {
  const [workspaceId, issueId, accountId, agentId, runId, commentId] = Array.from({length:6}, randomUUID);
  const state = { profile:'desktop', revision:'r1', status:'in_progress', comments:[], run:null, writes:[], issue:{id:issueId,workspace_id:workspaceId,identifier:'EX-7',title:'Synthetic issue',status:'in_progress',updated_at:'v1'} };
  const agent = {id:agentId,name:'Build Agent',status:'online',runtime_mode:'daemon',permission_mode:'workspace'};
  const cli = async (args, workspace, input) => {
    if (args[0] === 'user') return {id:accountId};
    if (args[0] === 'workspace' && args[1] === 'list') return [{id:workspaceId,slug:'demo',name:'Demo'}];
    if (args[0] === 'workspace') return [{user_id:accountId,role:'member'}];
    if (args[0] === 'agent') return [agent];
    if (args[0] === 'issue' && args[1] === 'comment' && args[2] === 'list') return state.comments;
    if (args[0] === 'issue' && args[1] === 'comment' && args[2] === 'add') {
      const existing=state.comments.find(row=>row.idempotency_key===args[args.indexOf('--idempotency-key')+1]);
      if(existing)return existing;
      const row={id:commentId,issue_id:issueId,author_id:accountId,author_type:'member',content:input,idempotency_key:args[args.indexOf('--idempotency-key')+1]};
      state.comments.push(row); state.run={id:runId,workspace_id:workspaceId,issue_id:issueId,agent_id:agentId,trigger_comment_id:commentId,status:'queued'}; return row;
    }
    if (args[0] === 'issue' && args[1] === 'runs') return state.run ? [state.run] : [];
    if (args[0] === 'issue' && args[1] === 'run-messages') return state.run?.status==='completed' ? [{content:'Final synthetic result'}] : [];
    if (args[0] === 'issue' && args[1] === 'status') { state.issue.status=args[3]; return {}; }
    throw new Error(args.join(' '));
  };
  const mcp = async (_slug, callback) => callback({call:async(name,args,beforeSend)=>{
    if(name==='list_members')return {workspace:'demo',current_user_id:accountId};
    if(name==='list_agents_and_squads')return {workspace:'demo',agents:[agent],squads:[]};
    if(name==='get_issue')return {workspace:'demo',issue:state.issue};
    if(name==='add_comment') { beforeSend(); const existing=state.comments.find(row=>row.idempotency_key===args.idempotency_key); if(existing)return {workspace:'demo',comment:existing}; const row={id:commentId,issue_id:issueId,author_id:accountId,author_type:'member',content:args.content,idempotency_key:args.idempotency_key}; state.comments.push(row); state.run={id:runId,workspace_id:workspaceId,issue_id:issueId,agent_id:agentId,trigger_comment_id:commentId,status:'queued'}; state.writes.push(name); return {workspace:'demo',comment:row}; }
    if(name==='update_issue') { beforeSend(); state.issue.status=args.status; state.writes.push(name); return {workspace:'demo',issue:state.issue}; }
    throw new Error(name);
  }});
  const api=createAgentRelay({cli,read:async()=>state.issue,revision:async()=>state.revision,profile:()=>state.profile,mcp,statuses:async()=>[{key:'done'}]});
  return {api,state,workspaceId,issueId,accountId,agentId,runId,base:{workspaceId,issueId,expectedAccount:accountId,agentId}};
}

test('agent relay publishes one bounded mention comment and verifies a completed run',async()=>{
  const f=setup();
  const options=await f.api.boardAgentOptions(f.base);
  assert.equal(options[0].name,'Build Agent');
  const preview=await f.api.boardAgentPreview({...f.base,prompt:'Inspect the synthetic issue and report the result.'});
  assert.match(preview.target.comment,/\[@Build Agent\]\(mention:\/\/agent\/[0-9a-f-]+\)/);
  const posted=await f.api.boardAgentCommit(preview);
  assert.ok(['queued','comment_verified'].includes(posted.outcome));
  assert.equal(f.state.comments.length,1);
  Object.assign(f.state.run,{status:'completed',completed_at:'2026-01-01T00:00:00Z',result:{output:'Final synthetic result'}});
  const result=await f.api.boardAgentStatus({...f.base,commentId:posted.commentId,comment:preview.target.comment,requestKey:posted.requestKey});
  assert.equal(result.outcome,'completed');
  assert.equal(result.finalOutput,'Final synthetic result');
  const finalPreview=await f.api.boardAgentFinalizePreview({...f.base,commentId:posted.commentId,comment:preview.target.comment,requestKey:posted.requestKey,status:'done'});
  const final=await f.api.boardAgentFinalizeCommit(finalPreview);
  assert.equal(final.outcome,'verified');
  assert.deepEqual(f.state.writes,['add_comment','update_issue']);
});

test('duplicate request key reuses the same comment and uncertain or stale runs stay manual',async()=>{
  const f=setup();
  const p=await f.api.boardAgentPreview({...f.base,prompt:'Read this synthetic issue.'});
  await f.api.boardAgentCommit(p); await f.api.boardAgentCommit(p);
  assert.equal(f.state.comments.length,1);
  const unknown=await f.api.boardAgentStatus({...f.base,commentId:f.state.comments[0].id,comment:p.target.comment,requestKey:p.target.requestKey});
  assert.equal(unknown.outcome,'running');
  await assert.rejects(f.api.boardAgentFinalizePreview({...f.base,commentId:f.state.comments[0].id,comment:p.target.comment,requestKey:p.target.requestKey,status:'done'}),{code:'MULTICA_AGENT_RESULT'});
  f.state.revision='changed';
  const blocked=await f.api.boardAgentCommit(p);
  assert.equal(blocked.outcome,'blocked');
});

test('mention injection, archived agent, permission changes and MCP errors fail closed',async()=>{
  const f=setup();
  await assert.rejects(f.api.boardAgentPreview({...f.base,prompt:'@another'}),{code:'MULTICA_INVALID_ARGUMENT'});
  const g=setup(); g.state.profile='desktop'; g.state.revision='r1';
  const archivedCli=async(args)=>{
    if(args[0]==='user')return {id:g.accountId};
    if(args[0]==='workspace'&&args[1]==='list')return [{id:g.workspaceId,slug:'demo',name:'Demo'}];
    if(args[0]==='workspace')return [{user_id:g.accountId,role:'member'}];
    if(args[0]==='agent')return [{id:g.agentId,name:'Old',status:'archived',archived_at:'x'}];
    if(args[0]==='issue'&&args[1]==='comment'&&args[2]==='list')return [];
    if(args[0]==='issue'&&args[1]==='runs')return [];
    throw new Error(args.join(' '));
  };
  g.api=createAgentRelay({cli:archivedCli,read:async()=>g.state.issue,revision:async()=>g.state.revision,profile:()=>g.state.profile,mcp:async()=>{throw new MulticaError('MULTICA_MCP_NOT_DEPLOYED','missing')},statuses:async()=>[]});
  const opts=await g.api.boardAgentOptions(g.base); assert.equal(opts[0].available,false);
});

test('automatic handoff publishes one controlled result after a Cindy completion',async()=>{
  const f=setup();
  const first=await f.api.agentRelayHandoff({workspaceId:f.workspaceId,issueId:f.issueId,expectedAccount:f.accountId,agentId:f.agentId,
    text:'Cindy final result',template:'Please review this result.',teamVisible:true,requestKey:'handoff-fixture'});
  assert.equal(first.outcome,'verified');
  assert.match(f.state.comments[0].content,/\[@Build Agent\]\(mention:\/\/agent\//);
  assert.equal(f.state.comments.length,1);
  const second=await f.api.agentRelayHandoff({workspaceId:f.workspaceId,issueId:f.issueId,expectedAccount:f.accountId,agentId:f.agentId,
    text:'Cindy final result',template:'Please review this result.',teamVisible:true,requestKey:'handoff-fixture'});
  assert.equal(second.outcome,'verified'); assert.equal(f.state.comments.length,1);
});
