// Edge renders the actual panel. No auth, live service, or third-party resources.
const {chromium}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const out=path.resolve(__dirname,'../examples/reader');
fs.mkdirSync(out,{recursive:true});
async function run(browser,width,colorScheme) {
  const p=await browser.newPage({viewport:{width,height:810},colorScheme});
  const errors=[],remote=[];
  p.on('pageerror',e=>errors.push(e.message));p.setDefaultTimeout(5500);
  await p.route('**/*',r=>{
    const url=new URL(r.request().url()), file=url.pathname;
    if(url.origin!=='https://panel.invalid'){remote.push(url.href);return r.abort();}
    if(file==='/board/bridge.js')return r.fulfill({contentType:'application/javascript',body:'const BoardBridge=window.bridge;'});
    if(!file.startsWith('/board/')&&file!=='/board-icon.png')return r.abort();
    return r.fulfill({path:path.join(__dirname,'../plugin',file),headers:{'Content-Security-Policy':"default-src 'self'; img-src 'self' data: blob: https:; script-src 'self'; style-src 'self'"}});
  });
  await p.addInitScript(()=>{
    const ws={id:'sample',name:'示例团队',slug:'demo',issuePrefix:'https://example.org/demo/issues/'};
    const row={id:'demo',title:'优化新用户的首次使用体验',identifier:'DEMO-42',status:'in_progress',category:'started',assignee:'member/me',priority:'high',project:'app',due:'2026-12-22',updated:'2026-12-14T08:40:00Z'};
    const second={...row,id:'second',identifier:'DEMO-43',title:'另一张工单'};
    const files=['引导流程.png','PRD_我的护照.md','体验报告.html','统计.csv','加载失败.png','归档.md'].map((name,i)=>({name,id:'11111111-1111-4444-8888-00000000000'+i,type:name.endsWith('png')?'image/png':'text/plain',bytes:i===5?240000:0}));
    const url=i=>'https://example.org/api/attachments/'+files[i].id+'/download';
    const attack='<img src="https://tracker.invalid/pixel" onerror="window.pwned=1"><iframe src="https://tracker.invalid/"></iframe><style>body{display:none}</style><a href="javascript:alert(1)">无效链接</a><script>window.pwned=1</script>';
    const desc=['## 首次体验','目标是让新用户在 **三分钟内** 完成第一项任务。设计稿和验收说明见下方附件。','![新手引导 · 三步流程]('+url(0)+')','!file[PRD_我的护照.md]('+url(1)+')','!file[体验报告.html]('+url(2)+')','### 验收清单','- [x] 选择工作区\n  - 保留当前选择\n- [ ] 阅读[帮助文档](https://example.org/help)','> 演示数据，仅用于展示排版。','~~~sh\nexample --name "<strong>demo</strong>"\n~~~','---','<strong>补充说明</strong>','文档：https://example.org/'+('path'.repeat(36)),attack,'[危险](javascript:alert%281%29)'].join('\n\n');
    function image(){
      const c=document.createElement('canvas');c.width=960;c.height=380;
      const ctx=c.getContext('2d');ctx.fillStyle='#163933';ctx.fillRect(0,0,960,380);
      ctx.font='bold 24px Microsoft YaHei';ctx.fillStyle='#bcebd9';ctx.fillText('ONBOARDING   /   新用户引导',46,63);
      ['选择工作区','创建任务','查看进度'].forEach((title,i)=>{
        const x=46+i*298;ctx.fillStyle=['#d0eee1','#fae4be','#cfddf5'][i];ctx.beginPath();ctx.roundRect(x,108,270,215,20);ctx.fill();
        ctx.fillStyle='#173a34';ctx.font='bold 28px Consolas';ctx.fillText('0'+(i+1),x+26,156);ctx.font='bold 33px Microsoft YaHei';ctx.fillText(title,x+26,234);ctx.font='22px Microsoft YaHei';ctx.fillText(['加入你的团队','填写标题和描述','跟进处理结果'][i],x+26,282);
      });return c.toDataURL().split(',')[1];
    }
    const docs=['','# 我的护照\n\n个人资料中心的产品需求文档，供设计和研发评审。\n\n## 信息结构\n\n| 模块 | 展示内容 |\n| --- | --- |\n| 身份 | 昵称、头像 |\n| 足迹 | 最近访问的工作区 |\n\n> 仅展示当前账号的数据。\n\n- [x] 首页入口\n- [ ] 详情页返回','<!doctype html><html><head><title>HTML</title></head><body><h1>首次体验报告</h1><p>对 <strong>20 位</strong> 体验者的演示数据进行汇总。</p><table><tr><th>环节</th><th>完成人数</th></tr><tr><td>创建任务</td><td>18 人</td></tr><tr><td>查看进度</td><td>16 人</td></tr></table><h2>改进建议</h2><ol><li>缩短首次引导流程</li><li>突出任务进度入口</li></ol><p><em>以上均为演示数据。</em></p></body></html>'];
    window.calls=[];window.bridge={enterWorkspace(){},leaveWorkspace(){},release(){},read:async(method,args)=>{
      if(method==='boardLoginStatus')return {available:true,existing:true,signedIn:true,version:'0.16.1',webUrl:'https://example.org'};
      if(method==='boardRelease')return {latestVersion:'0.16.1'};
      if(method==='boardOverview')return {spaces:[ws],workspace:ws,viewId:'v',context:{names:{'member/me':'林晓'},self:'member/me',projects:{app:'新用户体验'},unavailable:[]},first:{issues:[row,second],nextOffset:null}};
      if(method==='boardDetail')return args.issueId==='demo'?{...row,desktopAvailable:true,description:desc,attachments:files}:{...second,description:'第二张工单的正文'};
      if(method==='boardDiscussion')return {comments:args.issueId==='demo'?[{id:'comment',author:'member/me',content:'**流程已确认**，请核对 <em>窄屏布局</em>。',replies:2}]:[]};
      if(method==='boardDocument'){
        const i=files.findIndex(f=>f.id===args.attachmentId);window.calls.push(i);
        if(i===4)throw Error('denied');
        if(i===0)return {kind:'image/png',content:image()};
        if(window.hold) await new Promise(r=>window.finish=r);
        return {kind:i===1?'markdown':'html',content:btoa(unescape(encodeURIComponent(docs[i]+(window.attack?attack:''))))};
      }
      if(method==='boardClaimState')return {outcome:'available'};
      if(method==='boardDestinations')return {options:[{kind:'isolated',name:'新建独立对话'}]};
      throw Error(method);
    },act:async()=>{window.sent=true;throw Error('unexpected action');}};
  });
  await p.goto('https://panel.invalid/board/index.html');
  const shot=async name=>{await p.screenshot({path:path.join(out,colorScheme+'-'+width+'-'+name+'.png')});};
  const check=async()=>{
    assert.ok(await p.evaluate(()=>['#detail','.reader-dialog[open]'].every(s=>{const x=document.querySelector(s);return !x || x.scrollWidth<=x.clientWidth+1})), 'panel overflow');
    assert.deepEqual(await p.locator('.description :is(script,iframe,object,svg,style,[style]:not([style=""]),[onclick],[onerror],a:not([href^="https://"]))').evaluateAll(list=>list.map(el=>el.outerHTML.slice(0,100))),[]);
    assert.deepEqual(remote,[]);assert.deepEqual(errors,[]);assert.ok(await p.evaluate(()=>!window.sent&&!window.pwned));
  };
  await p.locator('.issue-row').filter({hasText:'DEMO-42'}).click();
  await p.waitForSelector('.zoom-photo img');await p.waitForSelector('.reader-comment strong');
  await check();await shot('dispatch');
  for (const selector of ['h2','a[href^="https://example.org/help"]','a[href*="pathpath"]','li li','input:disabled:checked','hr','blockquote','pre code','strong','.reader-comment em']) assert.ok(await p.locator('.description '+selector).count(),selector);
  assert.match(await p.textContent('.description pre code'),/<strong>demo<\/strong>/);
  await p.locator('.description h2').first().evaluate(el=>el.closest('#detail').scrollTop+=el.getBoundingClientRect().top-57);
  await shot('body');await p.click('.zoom-photo');await p.waitForSelector('.full-image');await check();await p.keyboard.press('Escape');
  assert.equal(await p.locator('dialog[open]').count(),0);
  for(const [ext,name] of [['.md','markdown'],['.html','html']]) {
    await p.locator('button.reader-file').filter({hasText:ext}).click();await p.waitForSelector('.reader-sheet table');await check();await shot(name);await p.click('.reader-bar button');
  }
  await p.locator('.reader-discussion').scrollIntoViewIfNeeded();await p.waitForSelector('.reader-photo .reader-tip');await check();
  assert.ok(!await p.evaluate(()=>window.calls.includes(3)||window.calls.includes(5)));
  await p.click('.claim-box .claim-button');await p.waitForSelector('.claim-controls select');await check();
  await p.evaluate(()=>window.attack=true);await p.locator('button.reader-file').last().click();await p.waitForSelector('.reader-sheet table');await check();await p.click('.reader-bar button');
  await p.evaluate(()=>window.hold=true);await p.locator('button.reader-file').first().click();await p.waitForFunction(()=>window.finish);await p.click('.reader-bar button');await p.click('#back');
  await p.locator('.issue-row').filter({hasText:'DEMO-43'}).click();await p.waitForSelector('.description');await p.evaluate(()=>window.finish());await check();
  assert.doesNotMatch(await p.textContent('#detail-body'),/我的护照|新用户引导/);console.log(colorScheme,width,'OK');await p.close();
}
(async()=>{const browser=await chromium.launch({channel:'msedge',headless:true});try{
 for(const theme of ['dark','light']) for(const width of [520,320]) await run(browser,width,theme);
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
