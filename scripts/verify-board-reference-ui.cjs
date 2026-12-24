const {chromium}=require('playwright-core');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');

async function run(browser,width,theme){
  const page=await browser.newPage({viewport:{width,height:820},colorScheme:theme});
  page.setDefaultTimeout(5000);const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.route('**/*',route=>{const url=new URL(route.request().url()),file=url.pathname;if(url.origin!=='https://panel.invalid')return route.abort();if(file==='/board/bridge.js')return route.fulfill({contentType:'application/javascript',body:'const BoardBridge=window.bridge;'});if(!file.startsWith('/board/')&&file!='/board-icon.png')return route.abort();return route.fulfill({path:path.join(__dirname,'../plugin',file)});});
  await page.addInitScript(()=>{
    document.execCommand=()=>false;Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{window.copy=t;}}});
    const workspace={id:'11111111-1111-4111-8111-111111111111',name:'合成工作区',slug:'synthetic',issuePrefix:'https://panel.invalid/issues/'};
    const issue={id:'22222222-2222-4222-8222-222222222222',identifier:'EX-15',title:'合成示例：检查导航和搜索',status:'in_progress',status_category:'started',status_name:'In progress',category:'started',assignee:'member/synthetic',priority:'none',project:null,due:null,updated:'2026-12-23T08:00:00Z',referenceHash:'a'.repeat(64),desktopAvailable:false};
    window.bound=false;window.bridge={enterWorkspace(){},leaveWorkspace(){},release(){},read:async(method,args)=>{
      if(method==='boardLoginStatus')return {available:true,signedIn:true,version:'0.16.34'};
      if(method==='boardRelease')return {};
      if(method==='boardOverview')return {spaces:[workspace],workspace,viewId:'view',context:{self:'member/synthetic',names:{},projects:{},unavailable:[]},first:{issues:[issue],nextOffset:null}};
      if(method==='boardDetail')return {...issue};
      if(method==='boardDiscussion')return {comments:[]};
      if(method==='boardClaimState')return window.bound?{schemaVersion:1,conversationBinding:{state:'bound_current',sessionId:'synthetic-existing-session'},allowedActions:['continue_current','transfer','revoke'],outcome:'handoff_bound',mode:'conversation',owner:'current',identityVerified:true,handoffSessionId:'synthetic-existing-session',handoffStatus:'bound',referenceHash:issue.referenceHash}:{schemaVersion:1,conversationBinding:{state:'unbound'},allowedActions:['associate','dispatch'],outcome:'available',referenceHash:issue.referenceHash};
      if(method==='boardDestinations')return {options:[]};
      throw Error(method);
    },act:async(method,args)=>{if(method==='prepareConversationTransfer')return {mode:'associate_existing',text:'请关联已有成果'};return {outcome:'cancelled'};}};
  });
  await page.goto('https://panel.invalid/board/index.html');
  if(!await page.locator('.issue-row').count())console.log('BOARD_DEBUG',errors,await page.locator('body').innerText().catch(()=>''));
  if(!await page.locator('.issue-row').count()){await page.getByRole('button',{name:'团队管理者'}).click();await page.waitForTimeout(200);await page.locator('.issue-row').first().waitFor();}
  await page.locator('.issue-row').first().waitFor();
  await page.locator('.issue-row').filter({hasText:'EX-15'}).click();
  await page.getByText('Cindy 承接').waitFor();
  await page.getByText('当前未关联 Cindy 对话。可在当前对话承接，或关联已有成果。').waitFor();
  assert.ok(await page.getByRole('button',{name:'关联已有对话'}).count());
  assert.ok(await page.getByRole('button',{name:'派发新任务'}).count());
  assert.equal(await page.locator('.reference-note').count(),0);
  await page.screenshot({path:path.join(__dirname,`../examples/board-reference-${width}-${theme}.png`)});
  await page.click('#back');await page.evaluate(()=>window.bound=true);await page.locator('.issue-row').filter({hasText:'EX-15'}).click();
  await page.getByText(/仅当前对话可申请写入/).waitFor();
  assert.ok(await page.getByRole('button',{name:'继续当前对话'}).count());
  assert.equal(await page.getByRole('button',{name:'关联已有对话'}).count(),0);
  assert.equal(errors.length,0);await page.close();
}
(async()=>{const browser=await chromium.launch({channel:'msedge',headless:true});try{for(const theme of ['dark','light'])for(const width of [320,1120])await run(browser,width,theme);}finally{await browser.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
