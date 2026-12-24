// Synthetic I/O only. Measures the resident bridge across new Edge documents.
const {chromium}=require('playwright-core');
const {performance}=require('node:perf_hooks');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const source=path.join(__dirname,'../plugin');
const fixture=require('../tests/fixtures/verified-flow.cjs');
async function run(browser){
  const f=await fixture(),page=await browser.newPage({viewport:{width:350,height:500}});
  f.latency=4;page.setDefaultTimeout(5000);
  const report={};
  async function measure(name,action){
    const t=performance.now();f.counts={};await action();
    report[name]={ms:+(performance.now()-t).toFixed(1),...f.counts};
  }
  await page.exposeFunction('pick',async args=>{
    const id=randomUUID();await f.tool({type:'tool-call',tool:'reference_picker',callId:id,args});
    assert.equal(id,f.reply.callId);return f.reply.result;
  });
  await page.exposeFunction('board',m=>{if(m.method)f.counts['bus.'+m.method]=(f.counts['bus.'+m.method]||0)+1;return f.bus.onmessage({data:m});});
  f.emit=m=>page.evaluate(m=>window.hostBus?.postMessage(m),m);
  await page.addInitScript(()=>{
    document.execCommand=()=>false;Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{window.payload=value;}}});
    window.hostBus=new BroadcastChannel('multica-bridge-board');hostBus.onmessage=e=>window.board(e.data);
  });
  const sdk="export class App{connect(){} getHostContext(){return {theme:'dark',cindy:{source:{viewId:'reference',sessionId:null},window:{visible:true,focused:true},capabilities:[]}}} getHostCapabilities(){return {serverTools:true}} callServerTool({arguments:a}){return window.pick(a)}}";
  await page.route('**/*',r=>{
    const u=new URL(r.request().url());if(u.origin!=='https://fixture.invalid')return r.abort();
    if(u.pathname==='/sdk')return r.fulfill({contentType:'application/javascript',body:sdk});
    if(u.pathname==='/picker')return r.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(source,'ui/reference.html'),'utf8').replace('@modelcontextprotocol/ext-apps','/sdk')});
    if(u.pathname==='/wake')return r.fulfill({status:204});
    if(u.pathname.startsWith('/board/'))return r.fulfill({path:path.join(source,u.pathname)});
    return r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><div id="detail"></div>'+['bridge','target-picker','issue-actions'].map(x=>'<script src="/board/'+x+'.js"></script>').join('')});
  });
  const open=async()=>{await page.goto('https://fixture.invalid/picker');await page.waitForSelector('#items button:enabled');};
  await measure('firstOpen',open);await measure('reopen',open);
  await measure('doubleScope',async()=>{
    await page.evaluate(()=>{const b=document.querySelector('[data-scope=team]');b.click();b.click();});await page.waitForSelector('#items button:enabled');
  });
  await measure('search',async()=>{await page.evaluate(()=>{document.querySelector('#find input').value='A-1';document.querySelector('#find').requestSubmit();});await page.waitForSelector('#items button:enabled');});
  await page.goto('https://fixture.invalid/card');
  const button=name=>page.getByRole('button',{name,exact:true});
  await measure('detail',async()=>{
    await page.evaluate(async p=>{
      BoardBridge.selectProfile(p);const o=await BoardBridge.read('boardOverview');BoardBridge.enterWorkspace(o.viewId,o.workspace.id);
      const target=document.querySelector('#detail');window.dispose=IssueActions.mount(target,o.workspace,o.first.issues[0]);
    },f.profile);await button('派发新任务').waitFor();
  });
  for(const name of ['pickerFirst','pickerReopen'])await measure(name,async()=>{
    await button('派发新任务').evaluate(b=>{b.click();b.click()});await button('返回承接摘要').waitFor();await page.waitForSelector('.claim-controls select');await page.keyboard.press('Escape');await button('派发新任务').waitFor();
  });
  await measure('returnFocus',async()=>{await page.evaluate(()=>{window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));});await page.waitForTimeout(120);});
  await measure('externalClaim',async()=>{assert.equal((await f.claim('请接手这张工单')).result.outcome,'bound_session');});
  await measure('doubleRefresh',async()=>{await button('刷新关联').evaluate(b=>{b.click();b.click();});await button('继续当前对话').waitFor();});
  await measure('doubleTransfer',async()=>{await button('转移到其他对话').evaluate(b=>{b.click();b.click();});await page.waitForFunction(()=>!!window.payload);});
  console.log(JSON.stringify(report));assert.equal(f.writes.length+f.sends.length+f.mutations.length,0);
  for(const key of ['workspace list','issue list','issue-status list'])assert.equal(report.reopen[key]||0,0);
  assert.equal(report.doubleTransfer['bus.prepareConversationTransfer'],1);assert.equal(report.doubleRefresh['bus.boardClaimState'],1);
  assert.equal(report.pickerFirst['bus.boardDestinations'],1);assert.equal(report.pickerReopen['bus.boardDestinations']||0,0);assert.equal(report.returnFocus['bus.boardClaimState']||0,0);
}
(async()=>{const browser=await chromium.launch({channel:'msedge',headless:true});try{await run(browser);}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
