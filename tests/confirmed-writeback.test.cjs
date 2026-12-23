const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { PassThrough, Writable } = require('node:stream');
const { MulticaError } = require('../plugin/node/multica.cjs');
const { createWriteback } = require('../plugin/node/confirmed-writeback.cjs');
const { withWorkspaceMcp } = require('../plugin/node/multica-mcp.cjs');
const hostFixture = require('./fixtures/dispatch-host.cjs');

function setup() {
  const [workspaceId,issueId,expectedAccount,agentId,runId,sourceCommentId,commentId] = Array.from({length:7},randomUUID);
  const input = {workspaceId,issueId,expectedAccount,agentId,runId};
  const issue = {id:issueId,workspace_id:workspaceId,identifier:'EX-1',title:'Synthetic',updated_at:'revision'};
  const run = {id:runId,agent_id:agentId,issue_id:issueId,workspace_id:workspaceId,completed_at:'2026-01-01T00:00:00Z',result:{output:'Reviewed synthetic result'},status:'completed',trigger_comment_id:sourceCommentId};
  const source = {id:sourceCommentId,issue_id:issueId,author_id:expectedAccount,author_type:'member',content:'Synthetic source'};
  const f = {input,issue,run,source,profile:'one',role:'member',currentAccount:expectedAccount, writes:[], injected:null};
  const add = (transport,args,content) => {
    f.writes.push({transport,args,content});
    if (f.ambiguous) throw new MulticaError('MULTICA_MCP_NOT_DEPLOYED','simulated ambiguity');
    f.comment={id:commentId,issue_id:issueId,author_id:expectedAccount,author_type:'member',parent_id:sourceCommentId,content};
    return f.comment;
  };
  f.api=createWriteback({revision:async()=>f.profile,profile:()=>f.profile,
    help:async()=>({stdout:'--idempotency-key --content-stdin'}),read:async()=>issue,
    cli:async(args,workspace,text)=>{
      if (args[0]==='user') return {id:f.currentAccount};
      if (args[0]==='workspace' && args[1]==='list') return [{id:workspaceId,slug:'demo',name:'Demo'}];
      assert.equal(workspace,workspaceId);
      if (args[0]==='workspace') return [{user_id:expectedAccount,role:f.role}];
      if (args[0]==='agent') return [{id:agentId,name:'Example'}];
      if (args[1]==='runs') return [run];
      if (args[2]==='add') return add('CLI',args,text);
      if (args[2]==='list') return [source,...(f.comment&&!f.hideWrite?[f.comment]:[])];
      assert.fail('unexpected CLI call');
    },mcp:async(slug,callback)=>{
      assert.equal(slug,'demo');
      if (f.injected) throw new MulticaError(f.injected,'simulated discovery');
      return callback({call:async(name,args,beforeSend)=>{
        if (name==='list_members') return {workspace:'demo',current_user_id:f.mcpAccount||expectedAccount};
        if (name==='get_issue') return {workspace:'demo',issue};
        assert.equal(name,'add_comment'); beforeSend();
        return {workspace:'demo',comment:add('MCP',args,args.content)};
      }});
    }});
  return f;
}

test('existing successful run binds source, account, and one operation key across transports',async()=>{
  const primary=setup();
  assert.equal((await primary.api.boardWritebackOptions(primary.input))[0].agentName,'Example');
  const p=await primary.api.boardWritebackPreview(primary.input);
  assert.equal(p.target.sourceCommentId,primary.source.id);
  assert.equal((await primary.api.boardWritebackCommit(p)).outcome,'verified');
  const [m]=(primary.writes);
  assert.equal(m.transport,'MCP');
  assert.equal(m.args.idempotency_key,p.key);
  assert.equal(m.args.parent_comment_id,primary.source.id);
  const fallback=setup();
  fallback.injected='MULTICA_MCP_NOT_DEPLOYED';
  const q=await fallback.api.boardWritebackPreview(fallback.input);
  await assert.rejects(fallback.api.boardWritebackPreview({...fallback.input,text:'edited'}));
  assert.equal(q.target.text,fallback.run.result.output);
  assert.equal((await fallback.api.boardWritebackCommit(q)).outcome,'verified');
  assert.deepEqual(fallback.writes.map(x=>x.transport),['CLI']);
  assert.equal(fallback.writes[0].args[fallback.writes[0].args.indexOf('--idempotency-key')+1],q.key);
});

test('stale selections, wrong identity, guest, mention, and unverified run fail closed',async()=>{
  for(const mutate of [f=>f.run.status='cancelled', f=>f.role='guest', f=>f.currentAccount=randomUUID(),
    f=>f.mcpAccount=randomUUID(), f=>f.issue.updated_at='changed',f=>f.source.content='changed',f=>f.profile='two',
    f=>f.injected='MULTICA_MCP_TOOL_UNAVAILABLE']) {
    const f=setup(); const p=await f.api.boardWritebackPreview(f.input); mutate(f);
    assert.equal((await f.api.boardWritebackCommit(p)).outcome,'blocked'); assert.equal(f.writes.length,0);
  }
  const f=setup();
  await assert.rejects(f.api.boardWritebackPreview({...f.input,text:'[@Example](mention://agent/example)'}),{code:'MULTICA_INVALID_ARGUMENT'});
});

test('post timeout or unreadable receipt is unknown and cannot fall through to a second transport',async()=>{
  for (const key of ['ambiguous','hideWrite']) {
    const f=setup(); f[key]=true;
    const p=await f.api.boardWritebackPreview(f.input);
    assert.equal((await f.api.boardWritebackCommit(p)).outcome,'unknown');
    assert.deepEqual(f.writes.map(x=>x.transport),['MCP']);
  }
});

test('stdio discovery sends only allowlisted compatible calls and binds a workspace slug',async()=>{
  const seen=[];
  const fake={ protocolVersion:'2025-03-26', capabilities:{tools:{}} };
  const launch=(_exe,args)=>{
    assert.deepEqual(args,['--profile','demo','mcp','--workspace','example']);
    const proc=new EventEmitter(); proc.stdout=new PassThrough(); proc.kill=()=>proc.stdout.end();
    proc.stdin=new Writable({write(buf,_encoding,done){
      const req=JSON.parse(buf.toString()); seen.push(req.method);
      const result=req.method==='initialize'?fake:req.method==='tools/list'?{tools:[
        {name:'run_agent',inputSchema:{type:'object'}}, {name:'list_members',inputSchema:{type:'object'}}
      ]}:{content:[{type:'text',text:'{"ok":true}'}]};
      if (req.id) queueMicrotask(()=>proc.stdout.write(JSON.stringify({jsonrpc:'2.0',id:req.id,result})+'\n'));
      done();
    }});
    return proc;
  };
  await withWorkspaceMcp('example',async client=>{
    assert.deepEqual(await client.call('list_members',{}),{ok:true});
    await assert.rejects(client.call('run_agent',{}),{code:'MULTICA_MCP_TOOL_UNAVAILABLE'});
    await assert.rejects(client.call('add_comment',{},()=>assert.fail('must not start')),{code:'MULTICA_MCP_TOOL_UNAVAILABLE'});
  },{launch,readProfile:()=> 'demo',executable:()=>process.execPath});
  assert.deepEqual(seen,['initialize','notifications/initialized','tools/list','tools/call']);
});

test('host native confirmation is mandatory and an uncertain write stays reserved across restart',async()=>{
  const f=hostFixture();
  let confirmations=0, commits=0, dialog='cancel';
  f.host.confirm=async()=>{
    confirmations++;
    if (dialog==='invalidate') await f.bus.onmessage({data:{type:'cancelWriteback',viewId:route.viewId,detailId:route.detailId}});
    return {ok:true,confirmed:dialog!=='cancel'};
  };
  f.request=async req=>{
    const {method,params}=req;
    if (!['boardWritebackPreview','boardWritebackCommit'].includes(method)) return f.defaultRequest(req);
    let result;
    if (method==='boardWritebackPreview') result={key:'fixture-key',input:{issueId:params.issueId},target:{workspace:'Example',issue:'EX-1',text:'result'}};
    else { commits++; result={outcome:'unknown'}; }
    return {ok:true,result:{ok:true,result}};
  };
  await f.start();
  let route={...await f.open(0),detailId:'1-2-3-4'};
  const preview=()=>f.call('boardWritebackPreview',route,'action');
  const confirm=token=>f.call('boardWritebackConfirm',{...route,token,confirmed:true},'action');
  assert.equal((await confirm('fake')).code,'MULTICA_WRITEBACK_EXPIRED');
  assert.equal((await confirm((await preview()).result.token)).result.outcome,'cancelled');
  dialog='invalidate';
  assert.equal((await confirm((await preview()).result.token)).code,'MULTICA_WRITEBACK_EXPIRED');
  assert.equal(commits,0);
  dialog='accept';
  assert.equal((await confirm((await preview()).result.token)).result.outcome,'unknown');
  assert.equal(commits,1);
  await f.start();
  route={...await f.open(0),detailId:'1-2-3-4'};
  assert.equal((await preview()).result.outcome,'unknown');
  assert.equal(confirmations,3);
});
