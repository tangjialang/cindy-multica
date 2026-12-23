// Edge DOM + board bridge + main + verified worker with only synthetic I/O.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs');
const fixture=require('../tests/fixtures/verified-flow.cjs');
const out=path.resolve(__dirname,'../artifacts/verified-flow');fs.mkdirSync(out,{recursive:true});
async function run(browser,theme){
  const f=await fixture(),page=await browser.newPage({viewport:{width:390,height:680},colorScheme:theme});
  page.setDefaultTimeout(5000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  let preparations=0;const counts={};
  await page.exposeFunction('request',data=>{
    counts[data.method]=(counts[data.method]||0)+1;
    if(data.method==='prepareConversationTransfer')preparations++;
    return f.bus.onmessage({data});
  });
  f.emit=m=>page.evaluate(value=>hostBus.postMessage(value),m);
  await page.route('**/*',r=>{
    const url=new URL(r.request().url());if(url.origin!=='https://test.invalid')return r.abort();
    if(url.pathname==='/wake')return r.fulfill({status:204});
    if(url.pathname.startsWith('/board/'))return r.fulfill({path:path.join(__dirname,'../plugin',url.pathname)});
    return r.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><style>body{background:Canvas;color:CanvasText;color-scheme:light dark}</style><link rel="stylesheet" href="/board/board.css"><link rel="stylesheet" href="/board/reader.css"><div id="detail"></div>'+['bridge','target-picker','issue-actions','writeback','agent-relay'].map(x=>'<script src="/board/'+x+'.js"></script>').join('')});
  });
  await page.addInitScript(()=>{
    window.hostBus=new BroadcastChannel('multica-bridge-board');hostBus.onmessage=e=>window.request(e.data);
    document.execCommand=()=>false;window.deny=true;
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{if(deny)throw Error();window.payload=value;}}});
  });
  await page.goto('https://test.invalid/');
  await page.evaluate(async profile=>{
    BoardBridge.selectProfile(profile);const o=await BoardBridge.read('boardOverview');
    BoardBridge.enterWorkspace(o.viewId,o.workspace.id);
    const el=document.querySelector('#detail'),issue=o.first.issues[0],route={workspaceId:o.workspace.id,issueId:issue.id};
    window.dispose=IssueActions.mount(el,o.workspace,{id:issue.id,identifier:issue.identifier});
    MulticaWriteback.mount(el,route);MulticaAgentRelay.mount(el,route);
  },f.profile);
  const button=name=>page.getByRole('button',{name,exact:true});
  await button('关联已有对话').waitFor();
  await button('在当前对话承接').waitFor();
  assert.match(await page.textContent('.claim-status'),/当前未关联 Cindy 对话。可在当前对话承接，或关联已有成果/);
  assert.doesNotMatch(await page.textContent('.ownership-card'),/已有成果可关联原对话/);
  for(let i=0;i<3;i++){
    f.fail=true;
    await button('关联已有对话').evaluate(b=>{b.click();b.click();});
    await page.getByText('读取关联失败',{exact:false}).waitFor();
    await page.waitForFunction(()=>document.querySelectorAll('.claim-controls button:not(:disabled)').length>0);
    assert.equal(await button('重新核对状态').count(),1);
    f.fail=false;await button('重新核对状态').click();await button('重新核对状态').waitFor({state:'detached'});await button('关联已有对话').waitFor();
  }
  assert.equal(preparations,3);
  await button('关联已有对话').click();const field=page.getByLabel('完整交接指令');await field.waitFor();
  const text=await field.inputValue();assert.match(text,/ref:[a-f0-9]{64}/);assert.ok(await field.evaluate(x=>x.selectionEnd===x.value.length));
  await page.evaluate(()=>window.deny=false);await button('关联已有对话').click();await page.waitForFunction(()=>window.payload);
  assert.equal(await page.evaluate(()=>payload),text);assert.doesNotMatch(await page.innerText('body'),/ref:/);
  assert.equal((await f.claim(text)).result.outcome,'bound_session');
  const before=counts.boardClaimState;
  await page.evaluate(()=>{window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));});
  await page.waitForTimeout(150);assert.equal(counts.boardClaimState,before);
  await button('刷新关联').evaluate(b=>{b.click();b.click()});await button('已在当前对话').waitFor();
  assert.equal(counts.boardClaimState,before+1);assert.match(await page.textContent('.claim-destination'),/合成对话 A/);
  assert.ok(await button('已在当前对话').isDisabled());assert.equal(preparations,4);f.prompts=[];
  f.focus='B';await button('刷新关联').click();await button('打开已关联对话').waitFor();
  assert.equal(await button('解除关联').count(),0);assert.equal(await button('转移到其他对话').count(),0);
  assert.match(await page.textContent('.claim-status'),/另一对话/);
  const opener=f.host.taskView;let opens=0;
  f.host.taskView=async p=>p.peek?opener(p):(++opens,{ok:true,sessionId:p.sessionId,focusRequested:true});
  await button('打开已关联对话').evaluate(b=>{b.click();b.click();});await page.getByText(/已请求打开/).waitFor();assert.equal(opens,1);assert.equal(preparations,4);
  f.focus='A';await button('刷新关联').click();await button('已在当前对话').waitFor();
  f.fail=true;await button('刷新关联').click();await page.getByText('读取失败').waitFor();
  assert.equal(await button('关联已有对话').count(),0);assert.equal(await button('解除关联').count(),0);
  f.fail=false;await button('重新查看承接状态').click();await button('解除关联').waitFor();
  await page.locator('.writeback-box summary').click();await button('查看已有运行').click();
  await page.locator('.writeback-box select').selectOption(f.run.id);
  assert.equal(await page.locator('.writeback-box :is(textarea,input,[contenteditable=true]),.agent-relay-box textarea').count(),0);
  await button('AI 生成并预览回写').click();await page.getByText(/等待确认/).first().waitFor();
  assert.equal(await page.textContent('.writeback-box pre'),f.run.result.output);assert.equal(f.writes.length,0);
  await page.screenshot({path:path.join(out,theme+'-preview.png')});
  await button('确认 AI 回写').evaluate(b=>{b.click();b.click();});await page.getByText(/已读回/).waitFor();
  assert.equal(f.writes.length,1);assert.equal(f.prompts.length,1);assert.equal(f.sends.length,0);
  await page.screenshot({path:path.join(out,theme+'-verified.png')});assert.deepEqual(errors,[]);
  await page.locator('.writeback-box summary').click();await button('解除关联').click();await button('关联已有对话').waitFor();
  const reads=counts.boardClaimState;
  await button('派发新任务').click();await page.getByLabel('选择 Cindy 承接目标').waitFor();await page.keyboard.press('Escape');
  await button('派发新任务').click();await page.getByLabel('选择 Cindy 承接目标').waitFor();await button('返回承接摘要').click();
  assert.equal(counts.boardDestinations,1);assert.equal(counts.boardClaimState,reads);assert.equal(f.sends.length,0);
  await button('在当前对话承接').evaluate(b=>{b.click();b.click();});await button('已在当前对话').waitFor();
  assert.equal(counts.boardBindCurrent,1);assert.equal(f.sends.length,0);
  await button('解除关联').click();await button('在当前对话承接').waitFor();
  const sibling={...f.issues[0],identifier:'A-2',id:require('node:crypto').randomUUID()};f.issues.push(sibling);
  assert.equal((await f.claim('请接手 A-2','A',{issue:'A-2'})).result.outcome,'bound_session');
  await button('刷新关联').click();await button('复制普通引用').waitFor();
  assert.match(await page.textContent('.claim-status'),/已绑定 A-2.*A-1.*只读/);
  assert.equal(await button('派发新任务').count(),0);await button('复制普通引用').click();
  assert.match(await page.evaluate(()=>payload),/^\[Multica · a · A-1\] · ref:[a-f0-9]{64}$/);
  assert.equal(f.sends.length+f.mutations.length,0);assert.equal(f.writes.length,1);
  await page.close();console.log(theme,counts,'3 failures / 1 retry, clipboard denial, external binding, AI preview / 1 confirmation / 1 verified comment');
}
(async()=>{const browser=await chromium.launch({channel:'msedge',headless:true});try{for(const theme of ['dark','light'])await run(browser,theme);}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
