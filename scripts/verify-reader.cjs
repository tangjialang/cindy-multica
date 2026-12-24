// Edge renders the actual panel. No auth, live service, or third-party resources.
const {chromium}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {referenceHash}=require('../plugin/node/multica.cjs');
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
  await p.addInitScript(refs=>{
    const ws={id:'sample',name:'示例团队',slug:'demo',issuePrefix:'https://example.org/demo/issues/'};
    const row={id:'demo',title:'优化新用户的首次使用体验 · 模拟示例',identifier:'DEMO-42',status:'in_progress',category:'started',assignee:'member/me',priority:'high',project:'app',due:'2026-12-22',updated:'2026-12-14T08:40:00Z'};
    const second={...row,id:'second',identifier:'DEMO-43',title:'整理体验反馈'};
    row.referenceHash=refs.demo;
    second.referenceHash=refs.second;
    const files=['引导流程.png','PRD_我的护照.md','体验报告.html','统计.csv','加载失败.png','归档.md'].map((name,i)=>({name,id:'11111111-1111-4444-8888-00000000000'+i,type:name.endsWith('png')?'image/png':'text/plain',bytes:i===5?240000:0}));
    const commentFile={name:'PRD_comment_attachment.md',id:'22222222-2222-4444-8888-000000000001',type:'text/plain',bytes:64};
    const url=i=>'https://example.org/api/attachments/'+files[i].id+'/download';
    files.push({...files[0],name:'演示图'.repeat(32)+'.png',id:files[0].id.slice(0,-1)+'6'});
    const attack='<img src="https://tracker.invalid/pixel" onerror="window.pwned=1"><iframe src="https://tracker.invalid/"></iframe><style>body{display:none}</style><a href="javascript:alert(1)">无效链接</a><script>window.pwned=1</script>';
    const desc=['## 首次体验','目标是让新用户在 **三分钟内** 完成第一项任务。设计稿和验收说明见下方附件。','![新手引导 · 三步流程]('+url(0)+')','!file[PRD_我的护照.md]('+url(1)+')','!file[体验报告.html]('+url(2)+')','### 验收清单','- [x] 选择工作区\n  - 保留当前选择\n- [ ] 阅读[帮助文档](https://example.org/help)','> 演示数据，仅用于展示排版。','~~~sh\nexample --name "<strong>demo</strong>"\n~~~','---','<strong>补充说明</strong>','文档：https://example.org/'+('path'.repeat(36)),attack,'[危险](javascript:alert%281%29)'].join('\n\n');
    function image(){
      const c=document.createElement('canvas');c.width=960;c.height=380;
      const ctx=c.getContext('2d');ctx.fillStyle='#163933';ctx.fillRect(0,0,960,380);
      ctx.font='bold 24px Microsoft YaHei';ctx.fillStyle='#bcebd9';ctx.fillText('ONBOARDING   /   模拟示例',46,63);
      ['选择工作区','创建任务','查看进度'].forEach((title,i)=>{
        const x=46+i*298;ctx.fillStyle=['#d0eee1','#fae4be','#cfddf5'][i];ctx.beginPath();ctx.roundRect(x,108,270,215,20);ctx.fill();
        ctx.fillStyle='#173a34';ctx.font='bold 28px Consolas';ctx.fillText('0'+(i+1),x+26,156);ctx.font='bold 33px Microsoft YaHei';ctx.fillText(title,x+26,234);ctx.font='22px Microsoft YaHei';ctx.fillText(['加入你的团队','填写标题和描述','跟进处理结果'][i],x+26,282);
      });return c.toDataURL().split(',')[1];
    }
    const docs=['','# 我的护照\n\n个人资料中心的产品需求文档，供设计和研发评审。\n\n## 信息结构\n\n| 模块 | 展示内容 |\n| --- | --- |\n| 身份 | 昵称、头像 |\n| 足迹 | 最近访问的工作区 |\n\n> 仅展示当前账号的数据。\n\n- [x] 首页入口\n- [ ] 详情页返回','<!doctype html><html><head><title>HTML</title></head><body><h1>首次体验报告</h1><p>对 <strong>20 位</strong> 体验者的演示数据进行汇总。</p><table><tr><th>环节</th><th>完成人数</th></tr><tr><td>创建任务</td><td>18 人</td></tr><tr><td>查看进度</td><td>16 人</td></tr></table><h2>改进建议</h2><ol><li>缩短首次引导流程</li><li>突出任务进度入口</li></ol><p><em>以上均为演示数据。</em></p></body></html>'];
    window.calls=[];window.bridge={enterWorkspace(){},leaveWorkspace(){},release(){},read:async(method,args)=>{
      if(method==='boardLoginStatus')return {available:true,existing:true,signedIn:true,version:'0.16.1',webUrl:'https://example.org'};
      if(method==='boardRelease')return {latestVersion:'0.16.1'};
      if(method==='boardOverview')return {spaces:[ws],workspace:ws,viewId:'v',context:{names:{'agent/demo':'示例助手','member/me':'林晓'},self:'member/me',projects:{app:'新用户体验'},unavailable:[]},first:{issues:[row,second],nextOffset:null}};
      if(method==='boardDetail')return args.issueId==='demo'?{...row,desktopAvailable:true,description:desc+'\n\n!file[PRD_comment_attachment.md](./PRD_comment_attachment.md)',attachments:files}:{...second,description:'第二张工单的正文'};
      if(method==='boardDiscussion')return {comments:args.issueId==='demo'?[
        {id:'comment',author:'agent/demo',authorType:'agent',created:'2026-02-11T10:20:00Z',attachments:[commentFile],content:'[@林晓](mention://member/demo)请核对 <em>窄屏布局</em>。**流程已确认**，本轮只检查阅读体验。\n\n### 验收要点\n\n1. **列表层级**\n   - 窄屏保留完整标题\n   - 桌面端检查左右分栏\n2. 使用 **键盘** 返回，检查 '+String.fromCharCode(96)+'Escape'+String.fromCharCode(96)+' 是否保留位置。',replies:2},
        {id:'next',author:'member/me',authorType:'member',created:'2026-02-11T10:35:00Z',content:'@林晓请复核这段演示文字，@Demo已完成首轮检查。\n\n[@ id="demo" label="示例助手"]收到。'},
        {id:'missing',authorType:'agent',content:'qa@example.invalid https://example.org/@user [@客服](https://example.org/) <code>@林晓</code> @这是一整段不应强调的普通文字。'},
        {id:'sys',authorType:'system',content:'仅供演示。'},
        {id:'unknown',content:'长评论'.repeat(300)}]:[]};
      if(method==='boardDocument'){
        const allFiles=[...files,commentFile];
        const i=allFiles.findIndex(f=>f.id===args.attachmentId);window.calls.push(i);
        if(i===4)throw Error('denied');
        if(i===0||i===6)return {kind:'image/png',content:image()};
        if(window.hold) await new Promise(r=>window.finish=r);
        return {kind:i===files.length?'markdown':(i===1?'markdown':'html'),content:btoa(unescape(encodeURIComponent(i===files.length?'# Comment attachment\n\nComment-owned document':docs[i]+(window.attack?attack:''))))};
      }
      if(method==='boardClaimState'&&args.workspaceId===ws.id){
        const issue=[row,second].find(item=>item.id===args.issueId);
        if(!issue||(args.referenceHash!==undefined&&args.referenceHash!==issue.referenceHash))throw Error('Unknown reader fixture route');
        if(!window.verifiedClaim)return {outcome:'available'};
        return {schemaVersion:1,outcome:'available',identifier:issue.identifier,referenceHash:issue.referenceHash,
          conversationBinding:{state:'unbound'},allowedActions:['read','associate','dispatch']};
      }
      if(method==='boardDestinations')return {options:[{kind:'isolated',name:'新建独立对话'}]};
      throw Error(method);
    },act:async()=>{window.sent=true;throw Error('unexpected action');}};
  },{demo:referenceHash('sample','demo','DEMO-42'),second:referenceHash('sample','second','DEMO-43')});
  await p.goto('https://panel.invalid/board/index.html');
  if(width===460){
    const sample=await p.evaluate(async()=>{
      const icon=document.querySelector('#cli-status img');await icon.decode();
      const canvas=document.createElement('canvas');canvas.width=400;canvas.height=146;
      const ctx=canvas.getContext('2d');
      ctx.fillStyle=getComputedStyle(document.body).backgroundColor;ctx.fillRect(0,0,400,146);
      ctx.fillStyle=getComputedStyle(document.body).color;ctx.font='14px Microsoft YaHei';
      ctx.fillText('Multica 看板  ·  小尺寸图标模拟示例',18,28);
      [16,24,32,64].forEach((s,i)=>{
        const x=i*98+49;ctx.drawImage(icon,x-s/2,76-s/2,s,s);
        ctx.textAlign='center';ctx.fillText(s+' px',x,133);
      });return canvas.toDataURL().split(',')[1];
    });
    fs.writeFileSync(path.join(out,colorScheme+'-icons.png'),Buffer.from(sample,'base64'));
  }
  const shot=async name=>{await p.screenshot({path:path.join(out,colorScheme+'-'+width+'-'+name+'.png')});};
  const check=async()=>{
    assert.ok(await p.evaluate(()=>['#detail','.reader-dialog[open]'].every(s=>{const x=document.querySelector(s);return !x || x.scrollWidth<=x.clientWidth+1})), 'panel overflow');
    assert.deepEqual(await p.locator('.description :is(script,iframe,object,svg,style,[style]:not([style=""]),[onclick],[onerror],a:not([href^="https://"]))').evaluateAll(list=>list.map(el=>el.outerHTML.slice(0,100))),[]);
    assert.deepEqual(remote,[]);assert.deepEqual(errors,[]);assert.ok(await p.evaluate(()=>!window.sent&&!window.pwned));
  };
  await p.fill('#search','DEMO');
  const source=p.locator('.issue-row').filter({hasText:'DEMO-42'});
  await source.scrollIntoViewIfNeeded();
  const listTop=()=>p.locator('#board-pane').evaluate(el=>el.scrollTop);
  const savedTop=await listTop();
  await source.click();
  await p.waitForSelector('.zoom-photo img');await p.waitForSelector('.reader-comment strong');
  await p.waitForSelector('.reader-file');
  assert.equal(await p.locator('.reader-attachment-pending').count(),0);
  assert.equal(await p.locator('.reader-file').filter({hasText:'PRD_comment_attachment.md'}).count(),1);
  await check();await shot('dispatch');
  assert.equal(await p.isVisible('#board-pane'),width>=900);
  if(width>=900){
    const left=await p.locator('#board-pane').boundingBox(),right=await p.locator('#detail').boundingBox();
    assert.ok(left.x+left.width<=right.x);
    await p.click('#expand-detail');assert.equal(await p.isVisible('#cli-status'),false);
    await p.click('#expand-detail');assert.equal(await p.isVisible('#board-pane'),true);
    await p.locator('.issue-row').filter({hasText:'DEMO-43'}).click();
    await p.waitForSelector('.description');assert.equal(await p.textContent('#reading-key'),'DEMO-43');
    await source.click();await p.waitForSelector('.zoom-photo img');
  } else assert.equal((await p.locator('#detail').boundingBox()).width,width);
  for (const selector of ['h2','a[href^="https://example.org/help"]','a[href*="pathpath"]','li li','input:disabled:checked','hr','blockquote','pre code','strong','.reader-comment em']) assert.ok(await p.locator('.description '+selector).count(),selector);
  assert.match(await p.textContent('.description pre code'),/<strong>demo<\/strong>/);
  await p.locator('.description h2').first().evaluate(el=>el.closest('#detail').scrollTop+=el.getBoundingClientRect().top-57);
  await shot('body');
  const detailTop=()=>p.locator('#detail').evaluate(el=>el.scrollTop);
  const top=await detailTop();
  await p.locator('.zoom-photo').first().click();await p.waitForSelector('.full-image');await check();
  assert.equal((await p.locator('.gallery').boundingBox()).width,width);
  await shot('gallery');await p.click('.full-image');await p.waitForSelector('.actual-size');
  assert.ok(await p.locator('.image-scroll').evaluate(el=>el.scrollWidth>el.clientWidth));
  await shot('zoom');
  const offset=()=>p.locator('.image-scroll').evaluate(el=>el.scrollLeft);
  const before=await offset();
  await p.mouse.move(width/2,400);await p.mouse.down();await p.mouse.move(width/2-60,400,{steps:4});await p.mouse.up();
  assert.ok(await offset()>before);await p.keyboard.press('0');assert.equal(await p.locator('.actual-size').count(),0);
  await p.keyboard.press('ArrowRight');await p.waitForSelector('.gallery .reader-tip');
  await p.getByRole('button',{name:'下一张'}).click();await p.waitForSelector('.full-image');await check();
  await p.keyboard.press('ArrowLeft');await p.waitForSelector('.gallery .reader-tip');
  await p.keyboard.press('Escape');assert.equal(await detailTop(),top);
  assert.equal(await p.locator('dialog[open]').count(),0);
  for(const [ext,name] of [['.md','markdown'],['.html','html']]) {
    const fileName=ext==='.md'?'PRD_我的护照.md':'体验报告.html';
    await p.locator('button.reader-file').filter({hasText:fileName}).click();await p.waitForSelector('.reader-sheet table');await check();await shot(name);await p.click('.reader-bar button');
  }
  await p.locator('.reader-photo').last().scrollIntoViewIfNeeded();await p.waitForSelector('.reader-photo .reader-tip');await check();
  const comments=p.locator('.reader-comment');
  assert.deepEqual(await comments.locator('.reader-mention').allTextContents(),['@林晓','@林晓','@Demo','@示例助手']);
  assert.equal(await comments.locator('a .reader-mention,code .reader-mention,.reader-mention a').count(),0);
  assert.deepEqual(await comments.locator('.comment-name').allTextContents(),['示例助手','林晓','未署名代理','系统','作者未知']);
  assert.equal(await comments.locator('.comment-kind').count(),1);
  await comments.first().focus();await comments.first().evaluate(el=>el.scrollIntoView({block:'start'}));
  await check();await shot('comments');
  await p.keyboard.press('Tab');assert.ok(await comments.first().evaluate(el=>document.activeElement!==el));
  assert.ok(!await p.evaluate(()=>window.calls.includes(3)||window.calls.includes(5)));
  const claim=p.locator('.claim-box');
  await claim.getByText('缺少可信承接协议，无法操作。',{exact:true}).waitFor();
  const dispatch=claim.getByRole('button',{name:'派发新任务',exact:true});
  assert.equal(await dispatch.count(),0);
  await p.evaluate(()=>{window.verifiedClaim=true;});
  await claim.getByRole('button',{name:'刷新关联',exact:true}).click();
  await dispatch.click();await p.getByLabel('选择 Cindy 承接目标').waitFor();await check();
  await p.evaluate(()=>window.attack=true);await p.locator('button.reader-file').last().click();await p.waitForSelector('.reader-sheet');await check();await p.click('.reader-bar button');
  await p.evaluate(()=>window.hold=true);await p.locator('button.reader-file').first().click();await p.waitForFunction(()=>window.finish);await p.click('.reader-bar button');await p.click('#back');
  assert.ok(await source.evaluate(el=>document.activeElement===el));assert.equal(await p.inputValue('#search'),'DEMO');
  assert.equal(await listTop(),savedTop);
  await p.locator('.issue-row').filter({hasText:'DEMO-43'}).click();await p.waitForSelector('.description');await p.evaluate(()=>window.finish());await check();
  assert.doesNotMatch(await p.textContent('#detail-body'),/我的护照|新用户引导/);console.log(colorScheme,width,'OK');await p.close();
}
(async()=>{const browser=await chromium.launch({channel:'msedge',headless:true});try{
 for(const theme of ['dark','light']) for(const width of [460,320,520,1120]) await run(browser,width,theme);
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
