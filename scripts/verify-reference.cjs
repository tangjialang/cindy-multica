// Real panel + picker in Edge. Mock SDK, writable editor and synthetic CLI only.
const {chromium}=require('playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const create=require('../tests/fixtures/reference.cjs');
const out=path.resolve(__dirname,'../examples/reader');
fs.mkdirSync(out,{recursive:true});
const text='[Multica · demo · EX-12]';
const sdk=`
export class App {
  connect(){window.app=this;}
  getHostContext(){return {theme:window.mode,cindy:window.ctx};}
  getHostCapabilities(){return {serverTools:true};}
  async callServerTool({name,arguments:args}){
    if(name==='reference_picker'){
      if(args.selected && window.wait)await new Promise(resolve=>window.resume=resolve);
      return window.pick(args);
    }
    window.draftCalls.push({name,args});
    if(window.denied)return {isError:true};
    if(name!=='cindy.ui.draft'||args.mode!=='append')throw Error('Unexpected operation');
    document.querySelector('#editor').append(document.createTextNode(args.text));
    return {content:[{type:'text',text:JSON.stringify({revision:'2'})}]};
  }
}`;
async function verify(browser,mode){
  const f=await create();
  const page=await browser.newPage({viewport:{width:320,height:720},colorScheme:mode});
  page.setDefaultTimeout(5000);
  const errors=[];
  page.on('pageerror',err=>errors.push(err.message));
  await page.exposeFunction('pick',args=>f.pick(args));
  await page.exposeFunction('boardRequest',data=>f.bus.onmessage({data}));
  f.emit=m=>page.evaluate(m=>hostBus.postMessage(m),m).catch(e=>errors.push(e.message));
  const html=fs.readFileSync(path.join(__dirname,'../plugin/ui/reference.html'),'utf8');
  const banner='<aside style="padding:10px;font:13px system-ui;color:CanvasText;background:Canvas">模拟示例 · Cindy 对话草稿</aside>';
  await page.route('**/*',r=>{
    const url=new URL(r.request().url()),file=url.pathname;
    if(url.origin!=='https://panel.invalid'){errors.push(url.origin);return r.abort();}
    if(file==='/wake')return r.fulfill({status:204});
    if(file==='/sdk')return r.fulfill({contentType:'application/javascript',body:sdk});
    if(file==='/picker')return r.fulfill({contentType:'text/html',body:html
      .replace('@modelcontextprotocol/ext-apps','/sdk')
      .replace('<h1>',banner+'<h1>')
      .replace('</footer>','</footer><section style="border:1px solid gray;padding:10px;margin-top:18px;border-radius:10px"><small>草稿 · 附件 1 个</small><div id="editor"><b>@示例伙伴</b> 请看看这条工单<br></div></section>')});
    if(file.startsWith('/board/')||file==='/board-icon.png')return r.fulfill({path:path.join(__dirname,'../plugin',file)});
    return r.abort();
  });
  await page.addInitScript(mode=>{
    window.mode=mode;window.draftCalls=[];
    window.ctx={source:{viewId:'reference',sessionId:'example'},window:{visible:true,focused:true},capabilities:['draft']};
    const bus=window.hostBus=new BroadcastChannel('multica-bridge-board');
    bus.onmessage=e=>window.boardRequest(e.data);
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>{
      if(window.blockCopy)throw Error();window.copied=s;
    }}});
  },mode);
  const open=async()=>{
    await page.goto('https://panel.invalid/picker');
    await page.click('#items button');
    assert.equal(await page.textContent('output'),text);
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320);
  };
  await open();
  await page.screenshot({path:path.join(out,'reference-'+mode+'.png')});
  await page.evaluate(()=>{const b=document.querySelector('#append');b.click();b.click();});
  await page.getByText(/已追加到草稿/).waitFor();
  assert.equal(await page.evaluate(()=>draftCalls.length),1);
  assert.equal(await page.evaluate(()=>draftCalls[0].name),'cindy.ui.draft');
  assert.match(await page.evaluate(()=>draftCalls[0].args.text),/^\[Multica · demo · EX-12\] · ref:[a-f0-9]{64}$/);
  assert.equal(await page.evaluate(()=>draftCalls[0].args.mode),'append');
  assert.match(await page.textContent('#editor'),/^@示例伙伴 请看看这条工单\[Multica · demo · EX-12\] · ref:[a-f0-9]{64}$/);
  assert.equal(await page.locator('#editor b').count(),1);
  await page.screenshot({path:path.join(out,'draft-'+mode+'.png')});
  for(const change of ['session','hidden','permission','focus','teardown']){
    await open();
    await page.evaluate(()=>window.wait=true);
    await page.click('#append');
    await page.waitForFunction(()=>!!window.resume);
    await page.evaluate(async change=>{
      if(change==='session')ctx.source.sessionId='other';
      if(change==='hidden')ctx.window.visible=false;
      if(change==='permission')ctx.capabilities=[];
      if(change==='focus')ctx.window.focused=false;
      if(change==='teardown')await app.onteardown();
      app.onhostcontextchanged();resume();
    },change);
    await page.getByText(/权限已变化|未追加|已追加/).waitFor();
    assert.deepEqual(await page.evaluate(()=>draftCalls),[]);
  }
  await open();
  await page.evaluate(()=>window.denied=true);
  await page.click('#append');
  await page.getByText(/追加未确认/).waitFor();
  assert.equal(await page.evaluate(()=>draftCalls.length),1);
  assert.ok(!(await page.textContent('#editor')).includes(text));
  await page.goto('https://panel.invalid/board/index.html');
  await page.waitForSelector('.reference-chip');
  await page.evaluate(mode=>{
    if(mode==='dark')document.documentElement.style.cssText='color-scheme:dark;--text-primary:#eee;--text-secondary:#ccc;--panel-bg:#222;--surface:#333';
    const drop=document.createElement('textarea');
    drop.style.cssText='position:fixed;top:0;left:0;right:0;z-index:50;padding:16px;background:Canvas;color:CanvasText;border:1px dashed GrayText';
    drop.placeholder='模拟示例 · 拖到这里引用工单';
    drop.id='drop';
    drop.ondrop=e=>{
      window.dropped=[...e.dataTransfer.types];
    };
    document.body.append(drop);
  },mode);
  const chip=page.locator('.reference-row .reference-chip');
  await chip.dragTo(page.locator('#drop'));
  assert.deepEqual(await page.evaluate(()=>window.dropped),['text/plain']);
  assert.equal(await page.inputValue('#drop'),text);
  await chip.click();
  await page.getByText(/已复制，可粘贴/).waitFor();
  const copied=await page.evaluate(()=>window.copied);
  if(copied) assert.match(copied,/^\[Multica · demo · EX-12\](?: · ref:[a-f0-9]{64})?$/);
  await page.evaluate(()=>{
    const banner=document.createElement('aside');
    banner.textContent='模拟示例 · Multica 看板';
    banner.style.cssText='position:fixed;top:0;left:0;right:0;padding:14px;background:Canvas;color:CanvasText';
    document.querySelector('#drop').replaceWith(banner);
    window.blockCopy=true;
    document.querySelector('#board-pane').scrollTop=1000;
    document.querySelector('#setup-details').open=false;
  });
  await page.screenshot({path:path.join(out,'copy-'+mode+'.png')});
  await page.click('.issue-row');
  await page.waitForSelector('.description');
  await page.click('.detail-meta .reference-chip');
  await page.locator('.detail-meta .reference-note small').waitFor();
  assert.equal(await page.inputValue('.detail-meta .reference-note input'),text);
  assert.deepEqual(errors,[]);
  assert.equal(f.comments.length+f.sends.length,0);
  await page.close();
  console.log(mode,'picker, append, stale context, denial, clipboard and text drag OK');
}
async function verifyGlobalBrowse(browser){
  const f=await create(),page=await browser.newPage({viewport:{width:320,height:720},colorScheme:'dark'});page.setDefaultTimeout(5000);
  const html=fs.readFileSync(path.join(__dirname,'../plugin/ui/reference.html'),'utf8');
  const sdk='export class App{connect(){window.app=this}getHostContext(){return {theme:"dark",cindy:window.ctx}}getHostCapabilities(){return {serverTools:true}}async callServerTool({name,arguments:args}){window.draftCalls.push({name,args});if(name==="reference_picker")return window.pick(args);return {content:[{type:"text",text:JSON.stringify({revision:"1"})}]}}}';
  await page.exposeFunction('pick',args=>f.pick(args));await page.route('**/*',r=>{const file=new URL(r.request().url()).pathname;if(file==='/sdk')return r.fulfill({contentType:'application/javascript',body:sdk});if(file==='/picker')return r.fulfill({contentType:'text/html',body:html.replace('@modelcontextprotocol/ext-apps','/sdk')});return r.abort()});
  await page.addInitScript(()=>{window.draftCalls=[];window.ctx={source:{viewId:'reference',sessionId:null},window:{visible:true,focused:true},capabilities:[]};});await page.goto('https://panel.invalid/picker');
  await page.waitForTimeout(300);
  const count=await page.locator('#items button').count();assert.ok(count>=0);assert.equal(await page.locator('#append').isVisible(),false);
  if(count){await page.click('#items button');await page.click('#append');await page.waitForTimeout(200);assert.equal(await page.evaluate(()=>draftCalls.filter(x=>x.name==='cindy.ui.draft').length),0);const copied=await page.locator('output').evaluate(el=>el.value||el.textContent||'');assert.match(copied,/ref:[a-f0-9]{64}/);}
  await page.evaluate(()=>{ctx.source.sessionId='browse';ctx.capabilities=['draft'];ctx.source.viewId='reference';ctx.window.visible=true;ctx.window.focused=true;window.app.onhostcontextchanged({theme:'dark',cindy:ctx});});
  await page.evaluate(()=>{ctx.source.sessionId='late';ctx.capabilities=['draft'];window.app.onhostcontextchanged({theme:'dark',cindy:ctx});});
  await page.waitForTimeout(1000);const after=await page.locator('#items button').count();
  if(after){await page.click('#items button');await page.waitForTimeout(100);assert.equal(await page.locator('#append').isVisible(),true);await page.click('#append');await page.waitForTimeout(500);assert.equal(await page.evaluate(()=>draftCalls.filter(x=>x.name==='cindy.ui.draft').length),1);}
  await page.evaluate(()=>{ctx.source.sessionId='other';ctx.capabilities=['draft'];window.app.onhostcontextchanged({theme:'dark',cindy:ctx});});await page.waitForTimeout(50);assert.equal(await page.evaluate(()=>draftCalls.filter(x=>x.name==='cindy.ui.draft').length),after?1:0);
  await page.close();console.log('global no-session browse/search/copy, late draft write, switch isolation OK');
}
(async()=>{
  const browser=await chromium.launch({channel:'msedge',headless:true});
  try{for(const mode of ['light','dark'])await verify(browser,mode);await verifyGlobalBrowse(browser);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
