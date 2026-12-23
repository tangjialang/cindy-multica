const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const {webcrypto,randomUUID}=require('node:crypto');

class Element{
  constructor(tag,text=''){this.tag=tag;this.textContent=text;this.children=[];this.parentNode=null;this.hidden=false;this.disabled=false;}
  append(...nodes){for(const node of nodes){this.children.push(node);node.parentNode=this;}}
  add(node){this.append(node);}
  replaceChildren(...nodes){this.children=[];this.append(...nodes);}
  find(predicate){if(predicate(this))return this;for(const child of this.children){const found=child.find?.(predicate);if(found)return found;}}
  setAttribute(key,value){this[key]=value;}
  focus(){}
  scrollIntoView(){}
  querySelector(selector){if(selector==='.claim-controls')return this.find(node=>node.className==='claim-controls');return null;}
}
function setup(state){
  const calls=[],listeners=new Map();const desktopDocument={createElement:tag=>new Element(tag),hidden:false,addEventListener:(name,fn)=>listeners.set(name,fn),removeEventListener:(name)=>listeners.delete(name),dispatchEvent:event=>listeners.get('keydown')?.(event)};class Option extends Element{constructor(text,value){super('option',text);this.value=value;}}const context={crypto:webcrypto,document:desktopDocument,navigator:{clipboard:{writeText:async()=>{calls.push({name:'clipboard'});}}},setTimeout,clearTimeout,Option};
  context.BoardBridge={read:async(method)=>{calls.push({name:method});return state;},act:async(method,args)=>{calls.push({name:method,args});if(method==='prepareConversationTransfer')return {mode:state.transferMode||'associate_existing',text:'请关联已有成果'};if(method==='boardDestinations')return {options:[]};return state;}};
  vm.runInNewContext(fs.readFileSync('plugin/board/target-picker.js','utf8')+fs.readFileSync('plugin/board/issue-actions.js','utf8')+';globalThis.IssueActions=IssueActions;',context);
  const root=new Element('div'),workspace={id:randomUUID(),slug:'synthetic',issuePrefix:'https://example.invalid/issues/'};
  const issue={id:randomUUID(),identifier:'EX-15',referenceHash:'a'.repeat(64),desktopAvailable:false};
  const release=context.IssueActions.mount(root,workspace,issue);
  return {root,calls,release,find:text=>root.find(node=>node.textContent===text),issue,workspace,document:desktopDocument};
}
test('unbound summary separates association from new dispatch and passes intent associate',async()=>{
  const f=setup({schemaVersion:1,conversationBinding:{state:'unbound'},allowedActions:['associate','dispatch'],outcome:'available',referenceHash:'a'.repeat(64)});await new Promise(setImmediate);
  assert.ok(f.find('关联已有对话'));assert.ok(f.find('派发新任务'));assert.equal(f.find('选择承接目标'),undefined);
  await f.find('关联已有对话').onclick();
  const transfer=f.calls.find(call=>call.name==='prepareConversationTransfer');assert.equal(transfer.args.intent,'associate');assert.equal(transfer.args.workspaceId,f.workspace.id);assert.equal(transfer.args.issueId,f.issue.id);assert.equal(transfer.args.referenceHash,f.issue.referenceHash);
  assert.equal(f.calls.some(call=>call.name==='boardClaim'),false);
  f.release();
});
test('bound summary shows conversation binding and only transfer requests a credential',async()=>{
  const f=setup({schemaVersion:1,conversationBinding:{state:'bound_current',sessionId:'existing-session'},allowedActions:['transfer','revoke'],outcome:'handoff_bound',owner:'current',identityVerified:true,handoffSessionId:'existing-session',handoffStatus:'bound',referenceHash:'b'.repeat(64)});await new Promise(setImmediate);
  assert.ok(f.find('转移到其他对话'));assert.equal(f.find('关联已有对话'),undefined);assert.equal(f.find('派发新任务'),undefined);
  await f.find('转移到其他对话').onclick();
  const transfer=f.calls.find(call=>call.name==='prepareConversationTransfer');assert.equal(transfer.args.intent,'transfer');assert.equal(transfer.args.handoffSessionId,undefined);
  f.release();
});
test('uncertain or existing receipt stays in recheck state and never offers fresh dispatch',async()=>{
  for(const state of [{outcome:'existing_receipt',mode:'project',targetName:'合成目标'},{outcome:'delivery_uncertain',mode:'partner',teammateName:'合成伙伴'}]){
    const f=setup(state);await new Promise(setImmediate);
    assert.equal(f.find('关联已有对话'),undefined);assert.equal(f.find('派发新任务'),undefined);assert.ok(f.find('重新核对状态'));
    f.release();
  }
});
test('dispatch picker can return without clearing the summary and Escape cancels it',async()=>{
  const f=setup({schemaVersion:1,conversationBinding:{state:'unbound'},allowedActions:['associate','dispatch'],outcome:'available',referenceHash:'a'.repeat(64),options:[{kind:'task',id:'task-1',name:'已有对话'}]});await new Promise(setImmediate);
  await f.find('派发新任务').onclick();
  assert.ok(f.root.find(node=>node['aria-label']==='选择 Cindy 承接目标'));assert.ok(f.find('返回承接摘要'));
  const before=f.calls.filter(call=>call.name==='boardClaimState').length;
  await f.find('返回承接摘要').onclick();
  await new Promise(setImmediate);
  assert.ok(f.find('关联已有对话'));assert.equal(f.calls.filter(call=>call.name==='boardClaimState').length,before);
  await f.find('派发新任务').onclick();
  const count=f.calls.filter(call=>call.name==='boardClaimState').length;
  f.document.dispatchEvent({key:'Escape',preventDefault(){}});
  await new Promise(setImmediate);
  assert.equal(f.calls.filter(call=>call.name==='boardClaimState').length,count);
  f.release();
});
