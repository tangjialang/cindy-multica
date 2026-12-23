// Production modules run in memory. No process, real profile, clipboard or network.
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const hostFixture=require('./dispatch-host.cjs');
module.exports=async function verifiedFlow(){
  const f=hostFixture(),w=f.spaces[0],row=f.issues[0];
  f.allowed=[w];f.prompts=[];f.role='member';f.profile='desktop-demo';f.writes=[];
  Object.assign(row,{updated_at:'revision',assignee_id:f.account,status_category:'started'});
  const agent={id:randomUUID(),name:'Synthetic QA',status:'online'};
  const run=f.run={id:randomUUID(),issue_id:row.id,workspace_id:w.id,agent_id:agent.id,status:'completed',
    completed_at:'2026-01-02T00:00:00Z',result:{output:'合成复核结果：检查通过'}};
  f.runs=[run];
  const cli=async(args,ws)=>{
    const [kind,action,op]=args;
    if(kind==='user')return {id:f.user};
    if(kind==='workspace'&&action==='list')return f.allowed;
    if(ws!==w.id)throw Error('wrong scope');
    if(kind==='workspace')return [{user_id:f.user,role:f.role}];
    if(kind==='agent')return [agent];
    if(kind==='issue'&&action==='get'){
      if(f.fail||![row.id,row.identifier].includes(op))throw Error('read unavailable');
      return {...row};
    }
    if(kind==='issue'&&action==='list')return {issues:[row],total:1,has_more:false};
    if(kind==='issue'&&action==='runs')return f.runs;
    if(kind==='issue'&&action==='comment'&&op==='list')return f.comments;
    if(['issue-status','project','squad'].includes(kind))return [];
    throw Error('unexpected CLI operation');
  };
  const mcp=async(slug,callback)=>callback({call:async(name,args,before)=>{
    if(name==='list_members')return {workspace:slug,current_user_id:f.user};
    if(name==='list_agents_and_squads')return {workspace:slug,agents:[agent]};
    if(name==='get_issue')return {workspace:slug,issue:row};
    if(name!=='add_comment'||args.issue!==row.id)throw Error('unexpected write');
    before();f.writes.push(args);
    const comment={id:randomUUID(),issue_id:row.id,content:args.content,author_id:f.author||f.user,
      author_type:'member',parent_id:args.parent_comment_id};
    f.comments.push(comment);
    if(args.content.includes('mention://agent/'))f.runs.push({...run,id:randomUUID(),trigger_comment_id:comment.id,status:'queued',result:null});
    return {workspace:slug,comment};
  }});
  const cache=new Map();
  function mod(id){
    if(id.startsWith('node:'))return require(id);
    if(cache.has(id))return cache.get(id);
    const module={exports:{}};cache.set(id,module.exports);
    const source=fs.readFileSync(path.join(__dirname,'../../plugin/node',id),'utf8');
    vm.runInNewContext(source+(id==='./multica.cjs'?'\nrunCli=async(a,w)=>({stdout:JSON.stringify(await cli(a,w))});':''),
      {module,require:mod,cli,process:{env:{MULTICA_PROFILE:f.profile}},URL,TextEncoder,Buffer,setTimeout,clearTimeout},{filename:id});
    if(id==='./board-cache.cjs')module.exports.profileRevision=async()=>f.profile;
    if(id==='./issue-links.cjs')Object.assign(module.exports,{configuredBase:async()=>null,findDesktop:async()=>null});
    if(id==='./multica-mcp.cjs')module.exports.withWorkspaceMcp=mcp;
    cache.set(id,module.exports);return module.exports;
  }
  const api=f.api={...mod('./dashboard.cjs').reads,...mod('./multica.cjs').operations,...mod('./dispatch.cjs'),
    ...mod('./confirmed-writeback.cjs').createWriteback(),...mod('./agent-relay.cjs').createAgentRelay(),
    referencePicker:mod('./reference.cjs'),dispatchProfiles:()=>[f.profile],verifyDispatchProfile:p=>{if(p.expected!==f.profile)throw Error();}};
  f.request=async({method,params})=>{
    if(method==='boardDetail'){f.lastDetail=params;await f.pause?.();}
    try{return {ok:true,result:{ok:true,result:await api[method](params)}};}
    catch(e){return {ok:true,result:{ok:false,errorCode:e.code||'READ_ERROR',message:e.message}};}
  };
  f.host.confirm=async spec=>{f.prompts.push(spec);await f.during?.();return {ok:true,confirmed:!f.cancel};};
  f.targets.resolve=async({target})=>({...target,label:'合成对话 '+target.id});
  f.invoke=async(tool,args={},session='A',collaboration=false)=>{
    const schema=require('../../plugin/ghost.json').tools.find(t=>t.name===tool).parameters;
    if(!schema.required.every(k=>Object.hasOwn(args,k))||Object.keys(args).some(k=>!schema.properties[k]))throw Error('manifest mismatch');
    await f.tool({type:'tool-call',callId:randomUUID(),tool,args:{...args,session_context:{session_id:session,workdir_is_read_only:false,collaboration}}});
    return f.reply;
  };
  f.query={workspace:w.slug,issue:row.identifier};
  f.claim=(text,session='A',opts={})=>f.invoke('consume_conversation_transfer',{...f.query,text,explicit:true,...opts},session);
  f.route=async()=>({...await f.open(0),_boardProfile:f.profile});
  f.open=async i=>{const r=await f.call('boardOverview',{selectedId:w.id,_boardProfile:f.profile});if(r.error)throw Error(r.error);return {workspaceId:w.id,issueId:row.id,viewId:r.result.viewId};};
  await f.start();return f;
};
