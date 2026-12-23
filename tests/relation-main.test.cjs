const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {randomUUID}=require('node:crypto');
const {createRelationTools}=require('../plugin/node/relation-tools.cjs');

function fixture(readMismatch=false){
  const workspaceId=randomUUID(),parentId=randomUUID(),childId=randomUUID(),siblingId=randomUUID(),accountId=randomUUID();
  const rows=new Map();
  const row=(id,identifier,status='todo',parent_issue_id=null)=>({id,workspace_id:workspaceId,identifier,title:identifier,status,status_category:status==='done'?'done':'started',parent_issue_id,updated_at:'v1'});
  rows.set(parentId,row(parentId,'SYN-1'));rows.set(childId,row(childId,'SYN-2','todo',parentId));rows.set(siblingId,row(siblingId,'SYN-3','done',parentId));
  const writes=[];let confirmAnswer={ok:true,confirmed:true},confirmationBody='';
  const cli=async(args)=>{
    if(args[0]==='workspace')return [{user_id:accountId,role:'member'}];if(args[0]==='user')return {id:accountId};
    if(args[0]==='issue'&&args[1]==='children')return {stages:[{issues:[rows.get(childId),rows.get(siblingId)]}],unstaged:[],total:2};
    if(args[0]==='issue'&&args[1]==='status'){writes.push(args);rows.get(args[2]).status=args[3];rows.get(args[2]).status_category=args[3]==='done'?'done':'started';return {}; }
    throw Error(args.join(' '));
  };
  const read=async id=>readMismatch&&id===childId?{...rows.get(id),status:'todo',status_category:'started'}:rows.get(id);
  const relation=createRelationTools({cli,read,statuses:async()=>[{key:'todo',name:'Todo',category:'started'},{key:'done',name:'Done',category:'done'}]});
  let handler;
  class Bus{}
  const sent=[];
  const cindy={onHostMessage(fn){handler=fn;},send:async value=>sent.push(value),confirm:async spec=>{confirmationBody=spec.body;return confirmAnswer;},node:{request:async({method,params})=>{
    let result;
    if(method==='boardWorkspaces')result=[{id:workspaceId,name:'Synthetic',slug:'synthetic'}];
    else if(method==='get_issue'){const target=rows.get(params.issue)||[...rows.values()].find(row=>row.identifier===params.issue);result=target?{workspaceId,issue:target}:{workspaceId,issue:null};}
    else if(relation[method])result=await relation[method](params);
    else throw Error(method);
    return {ok:true,result:{ok:true,result}};
  }}};
  const context=vm.createContext({cindy,BroadcastChannel:Bus,localStorage:{getItem(){return null;},setItem(){},removeItem(){}},setTimeout,clearTimeout,crypto:require('node:crypto').webcrypto,document:{createElement(){throw Error('no UI');},head:{append(){}}}});
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../plugin/main.js'),'utf8'),context);
  async function call(tool,args){
    sent.length=0;await handler({type:'tool-call',tool,callId:randomUUID(),args});
    return sent.at(-1);
  }
  return {workspaceId,parentId,childId,siblingId,rows,writes,get confirmationBody(){return confirmationBody;},set confirmAnswer(v){confirmAnswer=v;},call};
}

test('manifest schema exposes parent acceptance and main confirm binds the prepared diff',async()=>{
  const manifest=require('../plugin/ghost.json');
  const tool=manifest.tools.find(item=>item.name==='confirm_multica_updates');
  assert.equal(tool.parameters.properties.parentAcceptance.enum[0],'confirmed');
  const f=fixture();
  const base={workspace:'synthetic',issue:'SYN-2',updates:[{issueId:f.childId,status:'done'}],parentStatus:'done',parentAcceptance:'confirmed'};
  const preview=await f.call('preview_multica_updates',base);
  assert.equal(preview.ok,true);assert.equal(preview.result.updates[0].issueId,f.childId);
  const result=await f.call('confirm_multica_updates',{...base,snapshot:preview.result.snapshot,accountHash:preview.result.relation.accountHash});
  assert.match(f.confirmationBody,/SYN-2/);assert.match(f.confirmationBody,/父项/);assert.match(f.confirmationBody,/父验收确认/);
  assert.equal(result.result.results[0].outcome,'verified');
  assert.equal(result.result.parentResult?.outcome,'verified');
  assert.equal(f.writes.filter(args=>args[1]==='status').length,2);
});

test('native cancel does not write, and readback mismatch cannot close parent',async()=>{
  const f=fixture();const base={workspace:'synthetic',issue:'SYN-2',updates:[{issueId:f.childId,status:'done'}],parentStatus:'done',parentAcceptance:'confirmed'};
  const preview=await f.call('preview_multica_updates',base);f.confirmAnswer={ok:true,confirmed:false};
  const cancelled=await f.call('confirm_multica_updates',{...base,snapshot:preview.result.snapshot,accountHash:preview.result.relation.accountHash});
  assert.equal(cancelled.result.outcome,'cancelled');assert.equal(f.writes.length,0);
  const g=fixture(true);
  const gBase={...base,issue:'SYN-2',updates:[{issueId:g.childId,status:'done'}]};
  const p=await g.call('preview_multica_updates',gBase);
  const out=await g.call('confirm_multica_updates',{...gBase,snapshot:p.result.snapshot,accountHash:p.result.relation.accountHash});
  assert.equal(out.result.results[0].outcome,'mismatch');
  assert.equal(out.result.parentResult,null);
});
