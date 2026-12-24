// Local panel assets, synthetic receipts, no network or system clipboard.
const {chromium} = require('playwright-core');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const out = path.resolve(__dirname, '../artifacts/detail-actions');
fs.mkdirSync(out, {recursive:true});

function fixture() {
  const ws = {id:'example-space', name:'演示工作区', slug:'demo', issuePrefix:'https://example.invalid/demo/issues/'};
  const row = {id:'synthetic', identifier:'EX-24', title:'优化商品详情页的图片切换体验', status:'in_progress',
    statusName:'进行中', category:'started', priority:'high', assignee:'member/example', referenceHash:'a'.repeat(64)};
  const run = {id:'synthetic-run', agentId:'review', agentName:'体验设计助手', canWrite:true, startedAt:'2026-01-01T06:00:00Z'};
  const state = window.fixture = {binding:'bound_current', counts:{}, writes:[], copies:[], outcome:'verified'};
  Object.defineProperty(navigator, 'clipboard', {value:{writeText:async text => state.copies.push(text)}});
  document.execCommand = () => false;
  function claim() {
    const code = state.binding;
    if (code === 'error') throw Error('sensitive failed read');
    const current = code === 'bound_current', other = code === 'bound_other_session';
    const sessionId = current || other ? 'test-session' : undefined;
    const allowedActions = current ? ['continue_current','transfer','revoke'] : other ? ['view_binding','transfer_here'] : code === 'unbound' ? ['associate','dispatch'] : ['read'];
    return {schemaVersion:1, conversationBinding:{state:code, sessionId, revision:'synthetic'}, allowedActions,
      identityVerified:true, issueStatus:row.statusName, identifier:row.identifier, referenceHash:row.referenceHash,
      outcome:sessionId ? 'handoff_bound' : code === 'uncertain' ? 'uncertain' : 'available',
      owner:current?'current':other?'other':'none', canOpen:true, handoffSessionId:sessionId,
      handoffSessionName:sessionId ? '商品页交互优化' : undefined, run:{state:sessionId?'running':'none'}};
  }
  async function request(method, args) {
    state.counts[method] = (state.counts[method] || 0) + 1;
    if (method === state.hold) await new Promise(resolve => { state.resume = resolve; });
    if (method === state.fail) throw Error('sensitive failure');
    switch (method) {
      case 'boardLoginStatus': return {available:true, signedIn:true, version:'0.16.40', supported:true};
      case 'boardRelease': return {latestVersion:'0.16.40', message:'已是最新版本'};
      case 'boardOverview': return {workspace:ws, spaces:[ws], viewId:'view',
        context:{self:row.assignee, names:{[row.assignee]:'示例成员'}, projects:{}, unavailable:[]},
        first:{issues:[row], nextOffset:null}};
      case 'boardDetail': return {...row, description:'切换商品图时保留当前位置，支持键盘浏览。', desktopAvailable:true};
      case 'boardDiscussion': return {comments:[]};
      case 'boardClaimState': return claim();
      case 'boardWritebackOptions': return [run];
      case 'boardWritebackPreview':
        state.writes.push({method,args});
        return {token:'write', target:{workspace:ws.name, issue:row.identifier, text:'图片切换和键盘浏览已通过验证。'}};
      case 'boardWritebackConfirm':
        state.writes.push({method,args});
        return {outcome:state.outcome, message:'已成功'};
      case 'boardAgentOptions': return [{id:run.agentId, name:run.agentName, available:true}];
      case 'boardAgentPreview': return {token:'relay', target:{comment:'[@体验设计助手](mention://agent/review)\n请核对交互。'}};
      case 'boardAgentConfirm': return {outcome:'queued', commentId:'example', requestKey:'test-request'};
      case 'boardAgentStatus': return {outcome:'running'};
      default: throw Error('unexpected method');
    }
  }
  window.bridge = {read:request, act:request, enterWorkspace(){}, leaveWorkspace(){}, release(){}};
}

async function check(browser, width, height, colorScheme) {
  const page = await browser.newPage({viewport:{width,height}, colorScheme, offline:true});
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(4000);
  await page.addInitScript(fixture);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://panel.invalid') { errors.push(url.origin); return route.abort(); }
    if (url.pathname === '/board/bridge.js') return route.fulfill({contentType:'application/javascript',body:'const BoardBridge=window.bridge;'});
    if (!url.pathname.startsWith('/board/') && url.pathname !== '/board-icon.png') return route.abort();
    return route.fulfill({path:path.join(__dirname, '../plugin',url.pathname)});
  });
  const snap = name => page.screenshot({path:path.join(out, colorScheme+'-'+width+'-'+name+'.png')});
  const write = page.locator('.writeback-box'), relay = page.locator('.agent-relay-box');
  const action = name => page.getByRole('button',{name,exact:true});
  const twice = name => action(name).evaluate(button => {button.click();button.click();});
  const badge = (section, label) => section.locator('.claim-badge').filter({hasText:new RegExp('^'+label+'$')}).waitFor();
  const open = async () => {
    await page.locator('.issue-row').first().click();
    await page.locator('.description').waitFor();
    await badge(page.locator('.ownership-card'), '当前对话');
  };
  const fit = async () => assert(await page.locator('#detail').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  const counts = () => page.evaluate(() => fixture.counts);
  await page.goto('https://panel.invalid/board/index.html');
  await open();
  await fit();
  assert.equal(await page.locator('.detail-operations details[open]').count(), 0);
  assert.equal(await page.locator('.detail-operation summary').count(), 2);
  assert.equal(await page.locator('.detail-operation button:visible').count(), 0);
  assert.equal((await counts()).boardWritebackOptions, undefined);
  assert.equal((await counts()).boardAgentOptions, undefined);
  assert.doesNotMatch(await page.locator('#detail').innerText(), /ref:|synthetic-run|test-session/);
  for (const selector of ['.detail-title','.detail-meta .status','.detail-meta .reference-chip','.detail-operation summary']) {
    for (const item of await page.locator(selector).all()) {
      const rect = await item.boundingBox();
      assert(rect.y >= 0 && rect.y + rect.height <= height, selector+' outside first screen');
    }
  }
  assert.match(await page.locator('.claim-facts').innerText(), /商品页交互优化[\s\S]+进行中[\s\S]+运行中/);
  await snap('collapsed');
  await page.locator('.detail-meta .reference-chip').focus();
  await page.keyboard.press('Tab');
  assert(await write.locator('summary').evaluate(el => document.activeElement === el));
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  assert(await action('查看已有运行').evaluate(el => document.activeElement === el));
  await page.evaluate(() => fixture.hold = 'boardWritebackOptions');
  await twice('查看已有运行');
  await badge(write, '读取中');
  await page.evaluate(() => { fixture.hold = null; fixture.resume(); });
  await write.locator('select').selectOption('synthetic-run');
  await twice('AI 生成并预览回写');
  await badge(write, '等待确认');
  assert.equal(await write.locator('pre').innerText(), '图片切换和键盘浏览已通过验证。');
  assert.equal(await write.locator('textarea,input,[contenteditable=true]').count(), 0);
  assert.equal((await counts()).boardWritebackConfirm, undefined);
  await fit();
  await action('确认 AI 回写').scrollIntoViewIfNeeded();
  await snap('preview');
  await twice('确认 AI 回写');
  await badge(write, '已读回');
  assert.equal(await action('确认 AI 回写').count(), 0);
  await relay.locator('summary').press('Space');
  assert.equal(await write.evaluate(el => el.open), false);
  await badge(write, '已读回');
  await twice('读取可用智能体');
  await page.getByLabel('目标智能体').selectOption('review');
  await twice('预览 @评论');
  await badge(relay, '等待确认');
  assert.doesNotMatch(await relay.innerText(),/mention:\/\//);
  await twice('确认发布并触发');
  await badge(relay, '已发布');
  assert.equal(await action('确认发布并触发').count(), 0);
  await twice('核对运行状态');
  await badge(relay, '运行中');
  await fit();
  await relay.scrollIntoViewIfNeeded();
  await snap('running');
  const observed = await counts();
  for (const method of ['boardWritebackOptions','boardWritebackPreview','boardWritebackConfirm','boardAgentOptions',
    'boardAgentPreview','boardAgentConfirm','boardAgentStatus']) assert.equal(observed[method],1,method);
  for (const {args} of await page.evaluate(() => fixture.writes)) assert(!('text' in args));
  await relay.locator('summary').click();
  for (const [state, expected] of [['bound_other_session','其他对话'],['unbound','未关联'],['conflict','关联冲突'],['uncertain','待核对'],['error','读取失败']]) {
    await page.evaluate(value => fixture.binding = value,state);
    await twice('刷新关联');
    await badge(page.locator('.ownership-card'),expected);
    if (state !== 'unbound') assert.equal(await action('派发新任务').count(),0);
    await fit();
  }
  await page.click('#back');
  await page.evaluate(() => { fixture.binding = 'bound_current'; fixture.outcome = 'unknown'; });
  await open();
  await write.locator('summary').click();
  await action('查看已有运行').click();
  await write.locator('select').selectOption('synthetic-run');
  await action('AI 生成并预览回写').click();
  await twice('确认 AI 回写');
  await badge(write,'未确认');
  assert.doesNotMatch(await write.innerText(), /已读回|已成功/);
  await relay.locator('summary').click();
  await page.evaluate(() => fixture.fail = 'boardAgentOptions');
  await twice('读取可用智能体');
  await badge(relay, '操作失败');
  assert.doesNotMatch(await relay.innerText(), /sensitive|已发布/);
  await page.evaluate(() => { fixture.fail = null; fixture.hold = 'boardAgentOptions'; });
  await twice('读取可用智能体');
  await badge(relay, '读取中');
  await relay.locator('summary').click();
  await badge(relay, '待选智能体');
  await page.evaluate(() => { fixture.resume(); });
  await relay.locator('summary').click();
  assert(await action('读取可用智能体').isVisible());
  assert(await page.getByLabel('目标智能体').isHidden());
  assert.deepEqual(await page.evaluate(() => fixture.copies), []);
  await fit();
  assert.deepEqual(errors, []);
  console.log(colorScheme,width,height,'OK',JSON.stringify(observed));
  await page.close();
}
(async () => {
  const browser = await chromium.launch({channel:'msedge', headless:true});
  try {
    for (const theme of ['dark','light']) {
      for (const [width,height] of [[320,300],[420,480],[1120,800]]) await check(browser,width,height,theme);
    }
  } finally { await browser.close(); }
})().catch(error => {console.error(error); process.exitCode=1;});
