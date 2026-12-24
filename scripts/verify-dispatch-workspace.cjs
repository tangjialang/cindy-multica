// Real Edge panel + main.js + claim services. No installed plugin or network access.
const {chromium}=require('playwright-core');
const fs=require('node:fs');
const path=require('node:path'), assert=require('node:assert/strict');
const fixture=require('../tests/fixtures/dispatch-host.cjs');
async function verify(browser,colorScheme) {
  const f=fixture();await f.start();
  const p=await browser.newPage({viewport:{width:320,height:740},colorScheme});
  p.setDefaultTimeout(4500);
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.route('**/*',route=>{
    const url=new URL(route.request().url()), file=url.pathname;
    if(url.origin!=='https://panel.invalid')return route.abort();
    if(file==='/wake')return route.fulfill({status:204});
    if(file.startsWith('/board/')||file==='/board-icon.png')return route.fulfill({path:path.join(__dirname,'../plugin',file)});
    errors.push(file);return route.abort();
  });
  await p.exposeFunction('hostRequest',data=>f.bus.onmessage({data}));
  f.emit=m=>p.evaluate(m=>window.hostBus.postMessage(m),m).catch(e=>errors.push(e.message));
  await p.addInitScript(mode=>{
    const bus=window.hostBus=new BroadcastChannel('multica-bridge-board');
    bus.onmessage=e=>window.hostRequest(e.data);
    if(mode==='dark')document.addEventListener('DOMContentLoaded',()=>document.documentElement.style.cssText='color-scheme:dark;--text-primary:#eee;--text-secondary:#ccc;--panel-bg:#222;--surface:#333');
  },colorScheme);
  await p.goto('https://panel.invalid/board/index.html');
  const change=async i=>{await p.selectOption('#workspace',f.spaces[i].id);await p.locator('.issue-row').filter({hasText:f.issues[i].identifier}).waitFor();};
  const open=async()=>{
    await p.click('.issue-row');await p.getByText('派发新任务',{exact:true}).click();
    await p.getByLabel('选择 Cindy 承接目标').selectOption({label:'Shared project'});
    return p.getByText('在项目中新建任务',{exact:true});
  };
  const old=await open();await old.evaluate(e=>window.oldConfirm=e);await p.click('#back');
  await change(1);await p.evaluate(()=>window.oldConfirm.click());await change(0);
  assert.equal(f.sends.length,0);
  const deferred=Promise.withResolvers(),started=Promise.withResolvers();
  f.resolveGate=()=>{started.resolve();return deferred.promise;};
  await (await open()).click();await started.promise;await p.click('#back');await change(1);
  deferred.resolve();await change(0);assert.equal(f.sends.length,0);
  const late=Promise.withResolvers(),accepted=Promise.withResolvers();
  f.receiptGate=r=>{if(r===f.receipts[0]){accepted.resolve();return late.promise;}};
  await (await open()).click();await accepted.promise;await p.click('#back');await change(1);
  await (await open()).click();await p.getByText(/已提交，正在等待/).waitFor();
  assert.equal(f.sends.length,2);assert.notEqual(f.receipts[0].taskId,f.receipts[1].taskId);
  late.resolve();await new Promise(setImmediate);
  f.finish(1);await f.tick();f.finish(0);await f.tick();
  assert.equal(f.comments.length,0);
  assert.equal(await p.inputValue('#workspace'),f.spaces[1].id);
  assert.equal(await p.textContent('.detail-title'),'B test');
  await p.click('#back');await change(0);await p.click('.issue-row');await p.getByText(/不会自动回写/).waitFor();
  assert.equal(await p.textContent('.detail-title'),'A test');
  assert.equal(await p.locator('#dispatch-workspace').count(),0);
  assert.deepEqual(errors,[]);assert.equal(f.sends.length,2);
  const recovery=fixture();
  recovery.targets.capabilities=async()=>({delegation:{execution:true,receiptQuery:true,settled:true}});
  const list=recovery.targets.list;
  let imported=false;
  recovery.targets.list=async args=>args.targetKind==='bot' && imported
    ? {targets:[{kind:'bot',id:'import_fixture',label:'模拟伙伴'}]} : list(args);
  await recovery.start();
  recovery.emit=f.emit;f.bus=recovery.bus;
  await p.reload();await (await open()).click();
  const refresh=p.getByText('重新核对状态',{exact:true});await refresh.waitFor();
  await refresh.click();await p.getByText(/未收到结束回执/).waitFor();
  await p.waitForFunction(()=>document.querySelector('.ownership-card')?.getAttribute('aria-busy')==='false');
  assert.equal(await p.getByText('重新选择承接目标').count(),0);
  const partial=colorScheme==='dark';
  Object.assign(recovery.receipts[0],{settled:true,result:partial?{outcome:'cancelled',outputMessageId:'partial'}:{outcome:'interrupted'}});
  if(partial){
    const [[key,raw]]=recovery.journal;const old=JSON.parse(raw);delete old.writeStarted;
    recovery.journal.set(key,JSON.stringify({...old,outcome:'reply_unavailable',resultEvidence:'partial',executionOutcome:'cancelled',outputPending:true,legacyUncertain:true,completedEvidence:false}));
  }
  await refresh.click();
  await p.getByText('诊断信息',{exact:true}).waitFor({timeout:8500});
  await p.getByText('诊断信息',{exact:true}).click();
  const summary=p.getByLabel('可复制的脱敏摘要');
  await p.waitForFunction(status=>document.querySelector('.dispatch-diagnostic textarea')?.value.includes(status),partial?'cancelled':'interrupted');
  assert.doesNotMatch(await summary.inputValue(),/Shared project|plugin-target|Multica ·|https?:/);
  await p.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{value:undefined,configurable:true});
    document.execCommand=cmd=>{if(cmd==='copy'&&window.permit){window.sink=document.activeElement.value;return true;}return false;};
  });
  await p.getByText('复制摘要',{exact:true}).click();
  assert.ok(await summary.evaluate(el=>el.selectionEnd===el.value.length && el.selectionStart===0));
  assert.equal(recovery.sends.length,1);assert.equal(recovery.comments.length,0);
  await p.evaluate(()=>window.permit=true);await p.getByText('复制摘要',{exact:true}).click();
  assert.equal(await p.evaluate(()=>window.sink),await summary.inputValue());
  if(partial){
    const shot=async label=>{
      const out=process.env.REVIEW_DEMO_DIR;
      if(out){fs.mkdirSync(out,{recursive:true});await p.locator('#detail .claim-box').screenshot({path:path.join(out,label+'.png')});}
    };
    await p.getByText('诊断信息',{exact:true}).click();
    await refresh.click();await p.getByText(/状态未变/).waitFor();await p.waitForFunction(()=>document.querySelector('.ownership-card').getAttribute('aria-busy')==='false');await shot('01-check');
    const original=recovery.targets.get;
    const wait=Promise.withResolvers();let reads=0;
    recovery.targets.get=async args=>{reads++;await wait.promise;return original(args);};
    await p.evaluate(()=>{const timer=window.setTimeout;window.setTimeout=(fn,delay,...args)=>delay===20000?(window.fireTimeout=fn,97):timer(fn,delay,...args);});
    await refresh.evaluate(el=>{el.click();el.click();});await p.getByText('正在核对关联…').waitFor();
    await p.waitForFunction(()=>typeof window.fireTimeout==='function');await p.evaluate(()=>window.fireTimeout());await p.getByText(/核对超时/).waitFor();
    assert.equal(reads,1);wait.resolve();recovery.targets.get=original;
    await p.getByText('重新查看承接状态',{exact:true}).click();await p.getByText(/状态未变/).waitFor();
    const history=recovery.host.host.call;
    recovery.host.host.call=async()=>({structuredContent:{messages:[]}});
    await p.getByText('核对部分结果',{exact:true}).click();await p.getByText(/中断消息无法对应/).waitFor();
    await p.getByText('诊断信息',{exact:true}).click();await p.waitForFunction(()=>document.querySelector('.dispatch-diagnostic textarea')?.value.includes('REVIEW_MESSAGE'));
    await shot('02-protected');recovery.host.host.call=history;
    await p.getByText('核对部分结果',{exact:true}).click();
    const abandon=p.getByText('放弃未完成结果并重新选择',{exact:true});await abandon.waitFor();
    assert.ok(await abandon.isDisabled());await shot('03-confirm');
    await p.getByText('保留原派单',{exact:true}).click();await p.getByText('核对部分结果',{exact:true}).click();
    await p.locator('.claim-controls input[type=checkbox]').check();await abandon.click();
    await p.getByText('取消重新选择',{exact:true}).click();await p.getByText('核对部分结果',{exact:true}).click();
    await p.locator('.claim-controls input[type=checkbox]').check();await abandon.click();
    assert.equal(recovery.sends.length,1);
  }else await p.getByText('重新选择承接目标').click({timeout:8500});
  await p.getByText(/原目标：Shared project/).waitFor();
  imported=true;await p.getByText('刷新可用目标').click();
  await p.getByLabel('选择 Cindy 承接目标').selectOption({label:'模拟伙伴'});
  assert.equal(recovery.sends.length,1);
  await p.getByText('确认重新派单').click();await refresh.waitFor();
  assert.equal(recovery.sends[1].target.id,'import_fixture');
  assert.equal(recovery.comments.length,0);assert.deepEqual(errors,[]);
  console.log(colorScheme,'project interruption, refresh, imported partner and explicit confirmation OK');
  console.log(colorScheme,'320px: cancel, stale confirmation, same project, delayed A receipt, B before A, reopen OK');
  await p.close();
}
(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try {for(const mode of ['light','dark'])await verify(browser,mode);} finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
