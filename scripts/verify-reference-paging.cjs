const {chromium}=require('playwright-core');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');

const workspaceId=randomUUID(), accountId=randomUUID(), profile='synthetic-profile';
let stamp='synthetic-revision-0';
const rows=[];
for(let i=0;i<24;i++){
  const id=randomUUID(), assigned=i===0||i===1||i===20||i===21;
  rows.push({id,workspace_id:workspaceId,identifier:'EX-'+String(100+i),title:'合成工单 '+i,status:'todo',status_name:'Todo',status_category:'unstarted',
    assignee_id:assigned?accountId:randomUUID(),assignee_type:'member',creator_id:(i===20||i===21)?accountId:randomUUID(),creator_type:'member',updated_at:'v1'});
}
const workspace={id:workspaceId,name:'合成工作区',slug:'synthetic'};
const counters={workspace:0,list:[],search:0,status:0,draft:0};
let mode='normal';
const backendErrors=[];
const backend=async()=>{
  const multica=require('../plugin/node/multica.cjs');
  const mod={exports:{}};
  const command=async args=>{if(args.join(' ')!=='workspace list')throw Error('unexpected command');counters.workspace++;return [workspace];};
  const operations={
    list_issues:async({workspaceId:scope,offset=0})=>{
      assert.equal(scope,workspaceId);counters.list.push(offset);
      if(offset===0)return {issues:rows.slice(0,20),nextOffset:20};
      if(offset===20)return {issues:rows.slice(20),nextOffset:mode==='duplicate'?20:40};
      if(offset===40)return {issues:[],nextOffset:null};
      return {issues:[],nextOffset:null};
    },
    search_issues:async()=>{counters.search++;return {issues:[]};}
  };
  const deps={
    'node:crypto':require('node:crypto'),
    './multica.cjs':{UUID:multica.UUID,referenceHash:multica.referenceHash,validateCategory:multica.validateCategory,selection:()=>({choices:[profile]}),currentProfile:()=>profile,withCliContext:(fn)=>fn(),command,readIssue:async(key,scope)=>rows.find(row=>row.workspace_id===scope&&(row.identifier.toLowerCase()===String(key).toLowerCase()||row.id.toLowerCase()===String(key).toLowerCase())),operations,statusDirectory:async()=>{counters.status++;return [{key:'todo',name:'Todo',category:'unstarted'}];}},
    './dispatch.cjs':{dispatchAccount:async()=>accountId},
    './board-cache.cjs':{profileRevision:async()=>stamp}
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../plugin/node/reference.cjs'),'utf8'),{module:mod,require:key=>deps[key]});
  return args=>mod.exports({...args,readPartition:require('node:crypto').createHash('sha256').update('synthetic-paging-scope').digest('hex')});
};

async function main(){
  const reference=await backend();
  const direct=await reference({scope:'assigned',offset:0});assert.equal(direct.items.length,2);assert.equal(direct.nextOffset,20);stamp='synthetic-ui-0';counters.workspace=0;counters.list.length=0;counters.status=0;
  const browser=await chromium.launch({channel:'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:420,height:760},colorScheme:'dark'});
  page.setDefaultTimeout(6000);
  const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.exposeFunction('referenceBackend',async args=>{try{return {structuredContent:await reference(Object.fromEntries(Object.entries(args).filter(([k])=>k!=='association')))};}catch(error){backendErrors.push(error.stack);return {isError:true,content:[{type:'text',text:error.message}]};}});
  await page.exposeFunction('setBackendMode',value=>{mode=value;stamp='synthetic-revision-'+value;});
  const html=fs.readFileSync(path.join(__dirname,'../plugin/ui/reference.html'),'utf8');
  const sdk=`export class App{connect(){window.app=this}getHostContext(){return {theme:matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light',cindy:window.ctx}}getHostCapabilities(){return {serverTools:true}}async callServerTool({name,arguments:args}){if(name==='reference_picker')return window.referenceBackend(args);if(name==='cindy.ui.draft'){window.draftCalls.push(args);return {structuredContent:{revision:'draft-revision'}}}throw Error(name)}}`;
  await page.route('**/*',route=>{const file=new URL(route.request().url()).pathname;if(file==='/sdk')return route.fulfill({contentType:'application/javascript',body:sdk});if(file==='/picker')return route.fulfill({contentType:'text/html',body:html.replace('@modelcontextprotocol/ext-apps','/sdk')});return route.abort();});
  await page.addInitScript(()=>{document.execCommand=()=>false;Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{if(window.deny)throw Error();window.clip=text;}}});window.ctx={source:{viewId:'reference',sessionId:null},window:{visible:true,focused:true},capabilities:[]};window.draftCalls=[];window.noteHistory=[];new MutationObserver(()=>{const note=document.querySelector('#note');if(note)window.noteHistory.push(note.textContent)}).observe(document,{subtree:true,childList:true,characterData:true});});
  async function open(){await page.goto('https://panel.invalid/picker');await page.locator('#items button').first().waitFor();}
  const dir=path.resolve(__dirname,'../artifacts/compact-synthetic');fs.mkdirSync(dir,{recursive:true});
  for(const theme of ['light','dark'])for(const [width,height] of [[320,300],[420,300],[420,480]]){
    await page.setViewportSize({width,height});await page.emulateMedia({colorScheme:theme});
    await open();await page.evaluate(theme=>app.onhostcontextchanged({theme,cindy:ctx}),theme);
    await page.locator('#items button').last().click();
    const layout=()=>page.evaluate(()=>{
      const rect=q=>document.querySelector(q).getBoundingClientRect();const box=document.querySelector('#items');
      return {height:document.documentElement.scrollHeight,top:rect('#find').top,bottom:rect('#append').bottom,
        scroll:box.scrollHeight>box.clientHeight,list:box.clientHeight,action:rect('#append').height};
    });
    const before=await layout();assert.ok(before.top>=0 && before.bottom<=height && before.action>10 && before.list>=26,JSON.stringify(before));
    if(height===300)assert.equal(before.scroll,true);
    assert.equal(await page.textContent('#append'),'复制引用');await page.click('#append');await page.getByText('已复制完整引用').waitFor();
    const actual=await page.evaluate(()=>window.clip);
    assert.equal(actual,'[Multica · synthetic · EX-121] · ref:'+require('../plugin/node/multica.cjs').referenceHash(workspaceId,rows[21].id,rows[21].identifier));
    assert.doesNotMatch(await page.innerText('body'),/ref:|[a-f0-9]{64}/i);assert.deepEqual(await layout(),before);
    await page.screenshot({path:path.join(dir,theme+'-'+width+'-'+height+'.png')});
    await page.evaluate(()=>window.deny=true);await page.click('#append');
    assert.equal(await page.inputValue('#manual'),actual);assert.ok(await page.evaluate(()=>document.activeElement.id==='manual'&&document.activeElement.selectionEnd===window.clip.length));
    console.log(theme,width,height,before);
  }
  await open();
  assert.equal(await page.locator('#items button').count(),4);
  const identifiers=await page.locator('#items button').evaluateAll(buttons=>buttons.map(button=>button.dataset.issueId));
  assert.equal(new Set(identifiers).size,4);
  assert.deepEqual(counters.list,[0,20,40]);
  const normalRequests=counters.list.slice();
  const last=page.locator('#items button').last();await last.click();
  const output=await page.textContent('output');assert.equal(output,'');
  assert.equal((await page.locator('#items button[aria-pressed=true]').count()),1);
  assert.equal(await page.evaluate(()=>draftCalls.length),0);
  const beforeReload=counters.list.length;await page.reload();await page.locator('#items button').first().waitFor();
  const normalReloadRequests=counters.list.length-beforeReload;
  assert.equal(await page.locator('#items button').count(),4);assert.equal(normalReloadRequests,0);
  assert.equal(await page.evaluate(()=>document.querySelector('#note').textContent.includes('未找到工单')),false);
  await page.evaluate(()=>setBackendMode('duplicate'));counters.list.length=0;await page.reload();await page.locator('#items button').first().waitFor();
  assert.equal(await page.locator('#items button').count(),4);assert.deepEqual(counters.list,[0,20]);
  await page.getByRole('button',{name:'我创建'}).click();await page.locator('#items button').first().waitFor();
  assert.equal(await page.locator('#items button').count(),2);
  await page.reload();await page.locator('#items button').first().waitFor();
  await page.evaluate(()=>{ctx.window.focused=true;app.onhostcontextchanged({cindy:ctx});});
  await page.locator('#items button').last().click();
  assert.equal(await page.textContent('output'),'');
  await page.locator('#append').click();await page.getByText(/已复制完整引用|自动复制不可用/).waitFor();
  assert.equal(await page.evaluate(()=>draftCalls.length),0);
  assert.match(await page.evaluate(()=>window.clip),/EX-121.*ref:[a-f0-9]{64}/);
  await page.evaluate(()=>{ctx.source.sessionId='synthetic';ctx.capabilities=['draft'];app.onhostcontextchanged({cindy:ctx});});
  await page.getByText('引用到草稿').waitFor({state:'attached'});
  await page.locator('#items button').last().click();await page.click('#append');
  await page.waitForFunction(()=>draftCalls.length===1);assert.equal(await page.evaluate(()=>draftCalls[0].text===window.clip),true);
  assert.deepEqual(errors,[]);assert.deepEqual(backendErrors,[]);
  assert.equal(await page.evaluate(()=>noteHistory.some(value=>value.includes('未找到工单'))),false);
  console.log(JSON.stringify({items:4,createdItems:2,normalRequests,requests:counters.list,normalReloadRequests,workspaceRequests:counters.workspace,statusRequests:counters.status,draftCalls:await page.evaluate(()=>draftCalls.length),noteHistory:await page.evaluate(()=>noteHistory.slice(-8)),backendErrors}));
  await browser.close();
}
main().catch(error=>{console.error(error);process.exit(1);});
