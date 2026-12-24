// The real plugin runs against a private journal, synthetic CLI rows and fake Cindy receipts.
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const {randomUUID,webcrypto} = require('node:crypto');
const source = file => fs.readFileSync(path.join(__dirname,'../../plugin',file),'utf8');
const multica = require('../../plugin/node/multica.cjs');
module.exports = function fixture() {
  const account = randomUUID();
  const spaces = ['A','B'].map(name=>({id:randomUUID(),name,slug:name.toLowerCase()}));
  const issues = spaces.map(w=>({id:randomUUID(),workspace_id:w.id,title:w.name+' test',identifier:w.name+'-1',status:'todo',category:'unstarted',assignee:'member/'+account}));
  const journal = new Map(), timers=[], receipts=[], comments=[], sends=[], messages=[];
  const f = {account, spaces, issues, journal, timers, receipts, comments, sends, messages, allowed:spaces.slice(), user:account};
  f.referenceHash = index => multica.referenceHash(spaces[index].id, issues[index].id, issues[index].identifier);
  function issue(id,ws) {
    const row = issues.find(i=>i.id===id);
    multica.summarize(row,ws);
    return row;
  }
  async function command(args,ws,content) {
    if(args[0]==='user')return {id:f.user};
    const issueId=args[3];issue(issueId,ws);
    if(args[2]==='list')return comments.filter(c=>c.issue_id===issueId);
    if(args[2]!=='add')throw Error(args.join(' '));
    const key=args[args.indexOf('--idempotency-key')+1];
    const row={id:randomUUID(),issue_id:issueId,workspaceId:ws,content,key};
    comments.push(row);return row;
  }
  const mod={exports:{}};
  vm.runInNewContext(source('node/dispatch.cjs'),{module:mod,require:name=>name==='./multica.cjs'?
    {...multica,command,readIssue:async(id,ws)=>issue(id,ws)}:require('../../plugin/node/comment-content.cjs')});
  async function request({method,params:p}) {
    let result;
    if(method==='boardWorkspaces') result=f.allowed;
    else if(method==='boardAccount') result=f.user;
    else if(method==='boardOverview') {
      const w=spaces.find(s=>s.id===p.selectedId)||spaces[0];
      result={spaces,workspace:w,context:{self:'member/'+account,names:{},projects:{},unavailable:[]},first:{issues:issues.filter(i=>i.workspace_id===w.id).map(i=>({...i,...multica.summarize(i,w.id)})),nextOffset:null}};
    } else if(method==='boardDetail')result=multica.summarize(issue(p.issueId,p.workspaceId),p.workspaceId);
    else if(method==='boardLoginStatus')result={available:true,signedIn:true,cliSource:'desktop',version:'0.15.1'};
    else if(method==='cliLocal')throw Error('offline');
    else if(mod.exports[method])result=await mod.exports[method](p);
    else throw Error(method);
    return {ok:true,result:{ok:true,result}};
  }
  const host={confirm:async()=>({ok:true,confirmed:true}),onHostMessage(fn){f.tool=fn;},send:async m=>{f.reply=m;},node:{request:p=>(f.request||request)(p)},fs:async()=>({ok:true,entries:[]}),
    targets:{list:async({targetKind})=>({targets:targetKind==='project'?[{kind:'project',label:'Shared project',id:'shared'}]:[]}),
      get:async({requestKey})=>receipts.find(r=>r.requestKey===requestKey)||{found:false},
      resolve:async({target})=>{await f.resolveGate?.();return {...target,label:'Shared project'};},
      send:async spec=>{
        sends.push(spec);
        const receipt={target:spec.target,requestKey:spec.requestKey,taskId:randomUUID(),executionId:'plugin-target:'+randomUUID(),found:true,status:'accepted',settled:false};
        receipts.push(receipt);await f.receiptGate?.(receipt);return receipt;
      }},host:{call:async(_service,_tool,{session_ids:[id]})=>({structuredContent:{messages:receipts.filter(r=>r.taskId===id&&r.settled).map(r=>({sessionId:id,role:'assistant',id:r.result.outputMessageId,content:'reply '+r.taskId,agentMeta:{replyToClientId:r.executionId}}))}})}};
  f.targets=host.targets;
  f.host=host;f.defaultRequest=request;
  f.finish=i=>Object.assign(receipts[i],{settled:true,result:{outcome:'completed',outputMessageId:randomUUID()}});
  f.tick=async()=>{for(const fn of timers.splice(0))await fn();};
  f.start=async(transform=(_,text)=>text)=>{
    timers.length=0;
    class Bus {constructor(){f.bus=this;} postMessage(m){messages.push(m);f.emit?.(m);}}
    const ctx=vm.createContext({cindy:host,crypto:webcrypto,TextEncoder,AbortController,BroadcastChannel:Bus,Date:f.clock || Date,
      localStorage:{get length(){return journal.size;},key:i=>[...journal.keys()][i],getItem:k=>journal.get(k)??null,setItem:(k,v)=>journal.set(k,v),removeItem:k=>journal.delete(k)},
      fetch:()=>{throw Error('legacy settings must never be read');},
      setTimeout:fn=>{timers.push(fn);return timers.length;},clearTimeout(){}});
    ctx.document={createElement:()=>({}),head:{append(script){vm.runInContext(transform(script.src,source(script.src.slice(1))),ctx);script.onload();}}};
    vm.runInContext(transform('/main.js',source('main.js')),ctx);await vm.runInContext('loadClaims()',ctx);
  };
  f.call=async(method,params,type='read')=>{
    const id=randomUUID();await f.bus.onmessage({data:{method,params,id,type}});
    return messages.find(m=>m.id===id&&m.type==='result');
  };
  f.open=async i=>{const workspaceId=spaces[i].id;const {result}=await f.call('boardOverview',{selectedId:workspaceId});
    return {workspaceId,issueId:issues[i].id,viewId:result.viewId};};
  f.leave=route=>f.bus.onmessage({data:{type:'releaseView',viewId:route.viewId}});
  f.submit=route=>f.call('boardClaim',{...route,confirmed:true,targetId:'shared',mode:'project'},'action');
  return f;
};
