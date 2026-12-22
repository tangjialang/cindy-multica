const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {randomUUID,createHash}=require('node:crypto');
const fixture=require('./dispatch-host.cjs');

module.exports=async function create(){
  const f=fixture();
  await f.start();
  f.revision='revision-'+randomUUID();
  f.referenceCounters={workspace:0,issues:0,search:0,status:0};
  f.profiles=['demo'];
  f.allowed=f.spaces.slice(0,1);
  const [space]=f.spaces;
  Object.assign(space,{name:'示例工作区',slug:'demo'});
  Object.assign(f.issues[0],{identifier:'EX-12',title:'检查移动端导航布局',description:'private sample'});
  let profile;
  const rows=workspaceId=>f.issues.filter(i=>i.workspace_id===workspaceId);
  const mod={exports:{}};
  const deps={
    'node:crypto':require('node:crypto'),
    './multica.cjs':{
      UUID:require('../../plugin/node/multica.cjs').UUID,
      referenceHash:(workspaceId,issueId,identifier)=>createHash('sha256').update(JSON.stringify(['reference',workspaceId,issueId,identifier])).digest('hex'),
      validateCategory:require('../../plugin/node/multica.cjs').validateCategory,
      selection:()=>({choices:f.profiles}),currentProfile:()=>profile,
      withCliContext:(fn,p)=>{profile=p;return fn();},
      command:async args=>{if(args.join(' ')!=='workspace list')throw Error();f.referenceCounters.workspace++;return f.allowed;},
      readIssue:async(key,w)=>rows(w).find(i=>i.identifier===key),
      operations:{
        list_issues:async({workspaceId,offset=0,limit=20})=>{f.referenceCounters.issues++;const all=rows(workspaceId);return {issues:all.slice(offset,offset+limit),nextOffset:offset+limit<all.length?offset+limit:null};},
        search_issues:async({workspaceId,query})=>{f.referenceCounters.search++;return {issues:rows(workspaceId).filter(i=>i.title.includes(query))};}
      },
      statusDirectory:async()=>{f.referenceCounters.status++;return [{key:'todo',name:'Todo',category:'unstarted',color:'#159578'}];}
    },
    './dispatch.cjs':{dispatchAccount:async()=>f.user},
    './board-cache.cjs':{profileRevision:async()=>f.revision}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../../plugin/node/reference.cjs'),'utf8'),
    {module:mod,require:key=>deps[key]});
  f.request=async spec=>{
    if(spec.method==='dispatchProfiles')return {ok:true,result:{ok:true,result:f.profiles}};
    if(spec.method==='dispatchAccount')return {ok:true,result:{ok:true,result:f.account}};
    if(spec.method==='boardWorkspaces')return {ok:true,result:{ok:true,result:f.spaces}};
    if(spec.method==='get_issue'){
      const row=f.issues.find(item=>item.workspace_id===spec.params.workspaceId && item.identifier===spec.params.issue);
      return {ok:true,result:{ok:true,result:{workspaceId:spec.params.workspaceId,issue:require('../../plugin/node/multica.cjs').summarize(row,spec.params.workspaceId)}}};
    }
    if(spec.method!=='referencePicker')return f.defaultRequest(spec);
    return {ok:true,result:{ok:true,result:await mod.exports(spec.params)}};
  };
  f.pick=async args=>{
    await f.tool({type:'tool-call',tool:'reference_picker',args,callId:randomUUID()});
    return JSON.parse(JSON.stringify(f.reply.result));
  };
  return f;
};
