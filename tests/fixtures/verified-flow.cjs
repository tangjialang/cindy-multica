// Production modules run in memory. No process, real profile, clipboard or network.
const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const hostFixture=require('./dispatch-host.cjs');
module.exports=async function verifiedFlow(){
  const f=hostFixture(),w=f.spaces[0],row=f.issues[0];
  f.mutations=[];f.allowed=[w];f.prompts=[];f.role='member';f.profile='desktop-demo';f.writes=[];
  Object.assign(row,{updated_at:'revision',assignee_id:f.account,status_category:'started'});
  const agent={id:randomUUID(),name:'Synthetic QA',status:'online'};
  const run=f.run={id:randomUUID(),issue_id:row.id,workspace_id:w.id,agent_id:agent.id,status:'completed',
    completed_at:'2026-01-02T00:00:00Z',result:{output:'合成复核结果：检查通过'}};
  f.runs=[run];
  f.counts={};
  const cli=async(args,ws)=>{
    const key=args.slice(0,2).join(' ');f.counts[key]=(f.counts[key]||0)+1;
    await f.beforeRead?.(key,args);
    if(f.latency)await new Promise(resolve=>setTimeout(resolve,f.latency));
    const [kind,action,op]=args;
    if(kind==='user')return {id:f.user};
    if(kind==='workspace'&&action==='list')return f.allowed;
    if(!f.allowed.some(x=>x.id===ws))throw Error('wrong scope');
    if(kind==='workspace')return [{user_id:f.user,role:f.role}];
    if(kind==='agent')return [agent];
    if(kind==='issue'&&action==='get'){
      const live=f.issues.find(x=>x.workspace_id===ws&&[x.id,x.identifier].includes(op));
      if(f.fail||!live)throw Error('read unavailable');
      return {...live};
    }
    if(kind==='issue'&&action==='status'){
      const live=f.issues.find(x=>x.workspace_id===ws && x.id===op);
      f.mutations.push({ws,id:op,status:args[3]});live.status=args[3];
      const ack={...live};await f.afterMutation?.(ack);return ack;
    }
    if(kind==='issue'&&action==='children')return {stages:[],unstaged:f.issues.filter(i=>i.parent_issue_id===op)};
    if(kind==='issue'&&action==='list'){
      const all=f.listRows||f.issues.filter(item=>item.workspace_id===ws);
      const offset=Number(args[args.indexOf('--offset')+1]),limit=Number(args[args.indexOf('--limit')+1]);
      return {issues:all.slice(offset,offset+limit),total:all.length,has_more:offset+limit<all.length};
    }
    if(kind==='issue'&&action==='search')return {issues:f.issues.filter(item=>item.workspace_id===ws&&item.title.includes(args.at(-1)))};
    if(kind==='issue'&&action==='runs')return f.runs;
    if(kind==='issue'&&action==='comment'&&op==='list')return f.comments;
    if(kind==='issue-status')return ['todo','in_progress','done'].map(key=>({key,status:key,name:key,category:key}));
    if(['project','squad'].includes(kind))return [];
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
    if(id==='./board-cache.cjs')module.exports.profileRevision=async()=>f.revision||f.profile;
    if(id==='./issue-links.cjs')Object.assign(module.exports,{configuredBase:async()=>null,findDesktop:async()=>null});
    if(id==='./multica-mcp.cjs')module.exports.withWorkspaceMcp=mcp;
    cache.set(id,module.exports);return module.exports;
  }
  function createWorker(){
    cache.clear();
    return {...mod('./dashboard.cjs').reads,boardDiscussion:mod('./reader.cjs').boardDiscussion,...mod('./relation-tools.cjs').createRelationTools(),...mod('./multica.cjs').operations,...mod('./dispatch.cjs'),
    ...mod('./confirmed-writeback.cjs').createWriteback(),...mod('./agent-relay.cjs').createAgentRelay(),
    referencePicker:mod('./reference.cjs'),dispatchProfiles:()=>[f.profile],verifyDispatchProfile:p=>{if(p.expected!==f.profile)throw Error();}};
  }
  f.restartWorker=()=>{f.api=createWorker();};
  f.restartWorker();
  f.request=async({method,params})=>{
    f.counts[method]=(f.counts[method]||0)+1;
    if(method==='boardDetail'){f.lastDetail=params;await f.pause?.();}
    try{return {ok:true,result:{ok:true,result:await f.api[method](params)}};}
    catch(e){return {ok:true,result:{ok:false,errorCode:e.code||'READ_ERROR',message:e.message}};}
  };
  f.focus='A';f.host.taskView=async({peek})=>peek?{ok:!!f.focus,sessionId:f.focus}:{ok:false,errorCode:'UNSUPPORTED'};
  f.host.confirm=async spec=>{f.prompts.push(spec);await f.during?.();return {ok:true,confirmed:!f.cancel};};
  f.targets.resolve=async({target})=>({...target,label:'合成对话 '+target.id});
  const replies=new Map();f.host.send=async m=>{if(m.callId)replies.set(m.callId,m);f.reply=m;};
  f.invoke=async(tool,args={},session='A',collaboration=false)=>{
    const schema=require('../../plugin/ghost.json').tools.find(t=>t.name===tool).parameters;
    if(!(schema.required||[]).every(k=>Object.hasOwn(args,k))||Object.keys(args).some(k=>!schema.properties[k]))throw Error('manifest mismatch');
    const id=randomUUID();f.focus=session;
    await f.tool({type:'tool-call',callId:id,tool,args:{...args,session_context:{session_id:session,workdir_is_read_only:false,collaboration}}});
    return replies.get(id);
  };
  f.query={workspace:w.slug,issue:row.identifier};
  f.claim=(text,session='A',opts={})=>f.invoke('consume_conversation_transfer',{...f.query,text,explicit:true,...opts},session);
  f.route=async()=>({...await f.open(0),_boardProfile:f.profile});
  f.bindingDetail=async route=>{
    const detail={type:'ownershipDetail',viewId:route.viewId,issueId:route.issueId,detailId:randomUUID()};
    await f.bus.onmessage({data:{...detail,open:true}});
    const {result:model,error}=await f.call('boardClaimState',route);
    if(!model)throw Error(error);
    const args={...route,detailId:detail.detailId,referenceHash:model.referenceHash,identifier:model.identifier,bindingSession:model.conversationBinding.sessionId,expectedSession:model.taskView.sessionId,
      currentRevision:model.taskView.bindingRevision,expectedRevision:model.conversationBinding.revision,expectedEpoch:model.ownershipEpoch};
    return {model,args,transfer:(action='transfer_here')=>f.call('boardTransferHere',{...args,action},'action'),
      close:()=>f.bus.onmessage({data:{...detail,open:false}})};
  };
  f.open=async i=>{const r=await f.call('boardOverview',{selectedId:w.id,_boardProfile:f.profile});if(r.error)throw Error(r.error);return {workspaceId:w.id,issueId:row.id,viewId:r.result.viewId};};
  await f.start();return f;
};
