// Real panel assets rendered in Edge. Only the host bridge and account responses are fixtures.
const {chromium}=require('playwright-core');
const fs=require('fs'), path=require('path'), assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({channel:'msedge',headless:true});
 try{for(const colorScheme of ['light','dark']){
 const p=await browser.newPage({viewport:{width:320,height:720},colorScheme});
 const errors=[];p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(6500);
 await p.route('**/*',r=>{
  const file=new URL(r.request().url()).pathname;
  if(file==='/board/bridge.js')return r.fulfill({contentType:'application/javascript',body:'const BoardBridge=window.bridge;'});
  if(!file.startsWith('/board/')&&file!=='/board-icon.png')return r.abort();
  return r.fulfill({path:path.join(__dirname,'../plugin',file)});
 });
 await p.addInitScript(()=>{
   let available=false,signedIn=false,fail=true;
   const ws={id:'sample',name:'测试团队',slug:'example',issuePrefix:'https://example.org/sample/issues/'};
   const row={identifier:'EX-3',title:'示例项目的任务',id:'fixture',status:'todo',category:'unstarted',assignee:'member/me',priority:'high'};
   window.bridge={enterWorkspace(){},leaveWorkspace(){},release(){},cancelWriteback(){},read:async method=>{
     if(method==='boardLoginStatus')return {available,signedIn,existing:false,arch:'amd64',version:available?'0.15.1':null,cliSource:available?'managed':null,supported:true,targetDir:'example/standalone',loginCommand:'example'};
     if(method==='boardRelease')return {latestVersion:'0.15.1',sha256:'test',message:'已核对官方版本'};
     if(method==='boardOverview')return {spaces:[ws],workspace:ws,context:{names:{'member/me':'测试成员'},self:'member/me',projects:{},unavailable:[]},first:{issues:[row],nextOffset:null}};
     if(method==='boardDetail')return {...row,description:'示例说明',desktopAvailable:true};
     if(method==='boardClaimState')return {outcome:'available'};
     if(method==='boardWritebackOptions')return [{id:'fixture-run',agentId:'agent-fixture',agentName:'演示智能体',status:'completed',canWrite:true}];
     if(method==='boardAgentOptions')return [{id:'agent-fixture',name:'演示智能体',status:'idle',runtimeMode:'local',available:true}];
     throw Error(method);
   },act:async (method,args)=>{
     if(method==='boardWritebackPreview'){
       if(args.runId!=='fixture-run'||args.agentId!=='agent-fixture'||args.text!==undefined)throw Error('wrong source');
       return {token:'fixture-preview',target:{workspace:ws.name,issue:row.identifier,title:row.title,text:'隔离验证结果'}};
     }
     if(method==='boardWritebackConfirm'){if(args.token!=='fixture-preview')throw Error('wrong preview');return {outcome:'verified'};}
     if(method==='boardAgentPreview')return {token:'agent-preview',target:{workspace:ws.name,issue:row.identifier,title:row.title,agent:{name:'演示智能体'},comment:'[@演示智能体](mention://agent/00000000-0000-0000-0000-000000000001)'}};
     if(method==='boardAgentConfirm')return {outcome:'queued',commentId:'00000000-0000-0000-0000-000000000002',requestKey:'fixture-agent'};
     if(method==='boardAgentStatus')return {outcome:'running',status:'running'};
     if(method==='boardInstall'){if(fail){fail=false;throw Error('校验失败')}available=true;return {version:'0.15.1'};}
     if(method==='boardBeginLogin'){setTimeout(()=>{signedIn=true;},100);return {state:'waiting'}}
     throw Error(method);
   }};
 });
 await p.goto('https://panel.invalid/board/index.html');
 const width=async()=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=320&&document.querySelector('#detail').scrollWidth<=320));
 await p.click('#cli-download');assert.match(await p.textContent('#install-result'),/校验失败/);await width();
 await p.click('#cli-download');await p.selectOption('#instance','self');await p.fill('#server','https://example.org');await width();
 await p.click('#cli-login');await p.waitForSelector('.issue-row',{timeout:9500});await p.click('[data-role=team]');await width();
 await p.fill('#search','zzz');await p.click('#empty-action');await p.click('.issue-row');await p.waitForSelector('.description');await width();
 await p.locator('.writeback-box summary').click();await p.getByRole('button',{name:'查看已有运行'}).click();
 await p.getByLabel('Multica 已有运行').selectOption('fixture-run');
 assert.equal(await p.locator('.writeback-box :is(input,textarea,[contenteditable])').count(),0);
 await p.getByRole('button',{name:'AI 生成并预览回写'}).click();
 await p.getByText('隔离验证结果',{exact:true}).waitFor();await width();
 await p.getByRole('button',{name:'确认 AI 回写'}).click();await p.getByText('已读回',{exact:true}).waitFor();
 await p.locator('.agent-relay-box summary').click();await p.getByRole('button',{name:'读取可用智能体'}).click();
 await p.getByLabel('目标智能体').selectOption('agent-fixture');
 const controls=await p.evaluate(()=>{const select=document.querySelector('.agent-relay-box select');const input=document.querySelector('.agent-relay-box [aria-label="复核目的"]');const option=select?.options?.[1];const s=select&&getComputedStyle(select),i=input&&getComputedStyle(input);return {selectColor:s?.color,selectBackground:s?.backgroundColor,inputColor:i?.color,inputBackground:i?.backgroundColor,optionColor:option?getComputedStyle(option).color:null,optionBackground:option?getComputedStyle(option).backgroundColor:null};});
 assert.ok(controls.selectColor&&controls.selectBackground&&controls.inputColor&&controls.inputBackground);
 assert.notEqual(controls.selectBackground,'rgb(255, 255, 255)');assert.notEqual(controls.inputBackground,'rgb(255, 255, 255)');
 await p.click('#back');await p.click('#refresh');await p.waitForSelector('.issue-row');assert.deepEqual(errors,[]);
 console.log(colorScheme,'320px OK');await p.close();
 }}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
