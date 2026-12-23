const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID, webcrypto } = require('node:crypto');

const source = (file) => fs.readFileSync(path.join(__dirname, '../plugin', file), 'utf8');

class Element {
  constructor(tag, text = '') { this.tag = tag; this.textContent = text; this.children = []; }
  contains(node) { return Boolean(this.find(e=>e===node)); }
  append(...items) { this.children.push(...items); }
  replaceChildren(...items) { this.children = items; }
  add(item) { this.append(item); }
  setAttribute(key, value) { this[key] = value; }
  find(predicate) {
    if (predicate(this)) return this;
    for (const child of this.children) {
      const match = child.find(predicate);
      if (match) return match;
    }
  }
}

test('panel confirmation through the real bridge finishes the original issue after closing detail', async () => {
  const workspace = { id: randomUUID(), slug:'test-space',issuePrefix:'https://example.org/test-space/issues/' };
  const issue = { id: randomUUID(), identifier:'EX-1',desktopAvailable:false };
  const target = { kind:'bot', id:'bot_fixture', label:'示例伙伴' };
  const receipt = {found:false};
  const journal = new Map();
  const scheduled = [];
  let lists = 0;
  const submitted = [], posted = [], channels = [];
  class Bus {
    constructor() { channels.push(this); }
    postMessage(message) {
      for (const other of channels.filter((c) => c !== this)) queueMicrotask(() => other.onmessage?.({data:message}));
    }
  }
  const host = { onHostMessage() {}, fs:async(req)=>req.op==='list'?{ok:true,entries:[]}:{ok:false,errorCode:'NOT_FOUND'}, targets: {
    list:async()=>{lists++;return {targets:[target]};}, resolve:async()=>target,
    capabilities:async()=>({delegation:{execution:true,receiptQuery:true,settled:true}}),
    get:async()=>({...receipt}), send:async(spec)=>{
      submitted.push(spec);Object.assign(receipt,{found:true,requestKey:spec.requestKey,status:'accepted',
        target,taskId:'conversation',executionId:'plugin-target:fixture',settled:false});return receipt;
    }
  }, host:{call:async()=>({structuredContent:{messages:[
    {role:'assistant',sessionId:'conversation',id:'later',content:'其他轮次',agentMeta:{replyToClientId:'other'}},
    {role:'assistant',sessionId:'conversation',clientId:'answer',content:'本轮结果',agentMeta:{replyToClientId:receipt.executionId}}
  ]}})}, node:{request:async({method,params})=>{
    let result;
    if(method==='boardClaimIssue')result={title:'测试',identifier:'EX-1',description:'测试描述'};
    else if(method==='boardDetail')result={...issue,referenceHash:require('../plugin/node/multica.cjs').referenceHash(workspace.id,issue.id,issue.identifier)};
    else if(method==='boardWorkspaces')result=[workspace];
    else if(method==='boardOverview')result={workspace,context:{self:'member/same-account'}};
    else if(method==='boardAccount'||method==='dispatchAccount')result='same-account';
    else if(method==='writeDispatchResult'){posted.push(params);result={commentId:'comment'};}
    else assert.fail('Unexpected method '+method);
    return {ok:true,result:{ok:true,result}};
  }}};
  const main = vm.createContext({ crypto:webcrypto,TextEncoder,cindy:host, BroadcastChannel:Bus, Date, localStorage:{
    key:(i)=>[...journal.keys()][i], get length(){return journal.size},
    getItem:(k)=>journal.get(k)??null, setItem:(k,v)=>journal.set(k,v), removeItem:(k)=>journal.delete(k)
  }, setTimeout:(fn)=>{scheduled.push(fn);return scheduled.length;},clearTimeout(){},
    fetch:async()=>({ok:true,json:async()=>({dispatch_workspace_id:randomUUID()})}) });
  main.document={createElement:()=>({}),head:{append(script){
     assert.ok(['/ownership.js', '/claim-service.js', '/isolated-task.js'].includes(script.src));
    vm.runInContext(source(script.src.slice(1)),main);script.onload();
  }}};
  vm.runInContext(source('main.js'),main);
  const panel=vm.createContext({BroadcastChannel:Bus,crypto:webcrypto, setInterval,clearInterval,setTimeout,clearTimeout,
    fetch:async()=>({ok:true}), document:{createElement:(tag)=>new Element(tag)},
    Option:class extends Element {constructor(text,value){super('option',text);this.value=value;}} });
  vm.runInContext(source('board/bridge.js')+source('board/target-picker.js')+source('board/issue-actions.js'),panel);
  const bridge = vm.runInContext('BoardBridge',panel);
  const {viewId} = await bridge.read('boardOverview');
  bridge.enterWorkspace(viewId,workspace.id);
  const parent=new Element('div');
  const dispose=vm.runInContext('IssueActions',panel).mount(parent,workspace,issue);
  for(let i=0;i<100&&!parent.find(e=>e.textContent==='派发新任务');i++)await new Promise(r=>setTimeout(r,2));
  assert.equal(submitted.length,0);
  assert.equal(lists,0);
  await parent.find(e=>e.textContent==='派发新任务').onclick();
  assert.ok(lists>0);
  const mode=parent.find((e)=>e['aria-label']==='选择 Cindy 承接目标');
  assert.equal(mode.value,'');
  const option=mode.find((e)=>e.tag==='option' && e.textContent===target.label);mode.value=option.value;mode.onchange();
  dispose.updateLinks({...issue,desktopAvailable:true});
  assert.ok(parent.find(e=>e.textContent==='在桌面版打开'));
  assert.equal(parent.find(e=>e['aria-label']==='选择 Cindy 承接目标'),mode);
  assert.equal(mode.value,option.value);
  const button=parent.find((e)=>e.textContent==='确认交给伙伴');
  assert.ok(!button.disabled);button.onclick();for(let i=0;i<100&&!submitted.length;i++)await new Promise(r=>setTimeout(r,2));
  assert.equal(submitted.length,1);assert.equal(submitted[0].target.id,target.id);
  dispose();Object.assign(receipt,{settled:true,result:{outcome:'completed',outputMessageId:'answer'}});
  for (const fn of scheduled.splice(0)) await fn();
  assert.equal(posted.length,0);assert.equal(JSON.parse([...journal.values()][0]).issueId,issue.id);
  const reopened=new Element('div');const close=vm.runInContext('IssueActions',panel).mount(reopened,workspace,issue);
  for(let i=0;i<100&&!reopened.find(e=>e.textContent.includes('不会自动回写'));i++)await new Promise(r=>setTimeout(r,2));
  assert.ok(reopened.find((e)=>e.textContent.includes('不会自动回写')));close();
  assert.equal(posted.length,0);assert.equal(submitted.length,1);
});
