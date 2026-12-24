// Headless Edge runs the shipped HTML, main.js, claim service and worker modules.
// Only the SDK, CLI transport and private storage are synthetic.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const fixture=require('../tests/fixtures/verified-flow.cjs');
const root=path.join(__dirname,'../plugin');
const sdk="export class App{connect(){window.mounts++;window.app=this;this.onhostcontextchanged(this.getHostContext())}getHostContext(){return {cindy:window.ctx}}getHostCapabilities(){return {serverTools:true}}callServerTool({name,arguments:args}){if(name!=='reference_picker')throw Error(name);return window.pick(args,ctx.source.sessionId)}}";
async function lifecycle(f,p,open,wait){
  let projections=0;
  f.host.observeProjection=()=>projections++;
  await f.start((file,src)=>file!=='/ownership.js'?src:src+
    '\nconst originalOwnership=createOwnership; createOwnership=(...args)=>{'+
    'const ledger=originalOwnership(...args),project=ledger.referenceProjection;'+
    'ledger.referenceProjection=(...inputs)=>{cindy.observeProjection();return project(...inputs);};return ledger;};');
  const change=async (what,value)=>p.evaluate(([what,value])=>{
    if(what==='page')dispatchEvent(new PageTransitionEvent(value?'pageshow':'pagehide',{persisted:true}));
    else if(what==='document'){
      Object.defineProperty(document,'hidden',{configurable:true,value:!value});
      document.dispatchEvent(new Event('visibilitychange'));
    }else{
      if(what==='session')ctx.source.sessionId=value;
      else if(what==='draft')ctx.capabilities=value?['draft']:[];
      else ctx.window[what]=value;
      app.onhostcontextchanged();app.onhostcontextchanged();
    }
  },[what,value]);
  const read=async(name,action,lists)=>{
    f.counts={};const before=projections,start=performance.now();
    await action();await wait();
    const keys=['referencePicker','user profile','workspace list','issue list','issue-status list','boardDetail','boardClaimState'];
    const counts=keys.map(k=>f.counts[k]||0);
    console.log(name,+(performance.now()-start).toFixed(1),counts.join('/'),'projection',projections-before);
    assert.equal(projections-before,1);assert.equal(await p.evaluate(()=>mounts),1);
    assert.deepEqual(counts,[1,2,name==='global'?1:0,lists,name==='global'?1:0,0,0]);
    assert.equal(await p.locator('#items button').count(),1);
    assert.equal(await p.locator('footer').isVisible(),false);
  };
  await read('global',()=>open(),1);
  await read('late-A',()=>change('session','A'),1);
  await read('remount-A',()=>open('A'),0);
  for(const kind of ['visible','document','page','focused']){
    await p.click('#items button');f.counts={};
    await change(kind,false);await p.waitForTimeout(60);
    assert.deepEqual(f.counts,{});assert.equal(await p.locator('#items button').count(),0);
    await read(kind,()=>change(kind,true),0);
  }
  const issue=f.issues[0];
  for(const rebind of [false,true]){
    await change('visible',false);
    if(rebind)assert.equal((await f.invoke('revoke_conversation_binding',{workspaceId:issue.workspace_id,issue:issue.identifier},'A')).result.outcome,'released');
    assert.equal((await f.claim('请接手','A')).result.outcome,'bound_session');
    await read(rebind?'revision':'bound',()=>change('visible',true),1);
    assert.match(await p.innerText('#items'),/当前对话/);
  }
  await read('B',()=>change('session','B'),1);
  assert.doesNotMatch(await p.innerText('#items'),/当前对话/);
  await read('A-again',()=>change('session','A'),0);
  await read('grant',()=>change('draft',true),0);
  await p.click('#items button');assert.equal(await p.innerText('#append'),'引用到草稿');
  const selecting=Promise.withResolvers(),release=Promise.withResolvers();
  f.beforeDelivery=async()=>{selecting.resolve();await release.promise;};
  await p.click('#append');await selecting.promise;f.beforeDelivery=null;
  await read('revoke',()=>change('draft',false),0);
  release.resolve();await p.waitForTimeout(60);
  await p.click('#items button');assert.equal(await p.innerText('#append'),'复制引用');
  const blocked=Promise.withResolvers(),started=Promise.withResolvers();
  f.beforeDelivery=async id=>{if(id==='A'){started.resolve();await blocked.promise;}};
  await change('visible',false);await change('visible',true);await started.promise;
  await read('B-before-late-A',()=>change('session','B'),0);
  blocked.resolve();await p.waitForTimeout(80);
  assert.doesNotMatch(await p.innerText('#items'),/当前对话/);
  assert.equal(await p.locator('#items button:enabled').count(),1);
  f.counts={};await p.evaluate(()=>app.onteardown());await change('page',true);
  assert.deepEqual(f.counts,{});assert.equal(await p.locator('#items button').count(),0);
}
async function run(browser){
  const f=await fixture(),files=new Map(),report={},errors=[];
  f.latency=3;
  f.host.fs=async({op,path,content})=>{
    if(op==='write')files.set(path,content);
    return {ok:files.has(path),content:files.get(path)};
  };
  function setup(){
    f.api.boardLoginStatus=()=>({available:true,signedIn:true,profile:f.profile,version:'0.0.1'});
    f.api.cliLocal=()=>{throw Error('offline');};
  }

  setup();
  const p=await browser.newPage({viewport:{width:420,height:300},colorScheme:'dark'});
  p.setDefaultTimeout(5000);
  p.on('pageerror',e=>errors.push(e.message));
  await p.exposeFunction('pick',async(args,id)=>{
    const result=(await f.invoke('reference_picker',args,id)).result;
    await f.beforeDelivery?.(id,result);
    return result;
  });
  await p.exposeFunction('board',async data=>{
    if(data.method)f.counts['bus.'+data.method]=(f.counts['bus.'+data.method]||0)+1;
    if(data.method==='boardReady')await new Promise(resolve=>setTimeout(resolve,1500));
    await f.bus.onmessage({data});
  });
  f.emit=m=>p.evaluate(m=>window.bus?.postMessage(m),m).catch(e=>errors.push(e.message));
  await p.route('**/*',r=>{
    const u=new URL(r.request().url());if(u.origin!=='https://fixture.invalid')return r.abort();
    if(u.pathname==='/sdk')return r.fulfill({contentType:'application/javascript',body:sdk});
    if(u.pathname==='/picker')return r.fulfill({contentType:'text/html',body:fs.readFileSync(path.join(root,'ui/reference.html'),'utf8').replace('@modelcontextprotocol/ext-apps','/sdk')});
    if(u.pathname==='/wake')return r.fulfill({status:204});
    if(u.pathname.startsWith('/board/')||u.pathname==='/board-icon.png')return r.fulfill({path:path.join(root,u.pathname)});
    return r.abort();
  });
  await p.addInitScript(()=>{
    window.mounts=0;window.loads=[];
    window.ctx={source:{sessionId:location.search.slice(1)||null,viewId:'reference'},capabilities:[],window:{visible:true,focused:true}};
    window.bus=new BroadcastChannel('multica-bridge-board');bus.onmessage=e=>window.board(e.data);
    document.execCommand=()=>false;
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async()=>{throw Error('blocked');}}});
    new MutationObserver(()=>{const note=document.querySelector('#note');if(note)loads.push(note.textContent);}).observe(document,{childList:true,subtree:true});
  });
  const measure=async(name,action)=>{
    f.counts={};const start=performance.now();await action();
    const counts=f.counts;
    const keys=['referencePicker','user profile','workspace list','issue list','issue-status list','issue search','issue get','issue comment','boardDetail','bus.boardClaimState'];
    report[name]={ms:+(performance.now()-start).toFixed(1),...Object.fromEntries(keys.map(k=>[k,counts[k]||0]))};
    console.log(name,JSON.stringify(report[name]));
  };
  const wait=()=>p.waitForSelector('#items button:enabled');
  const open=async(id='')=>{await p.goto('https://fixture.invalid/picker?'+id);await wait();assert.equal(await p.evaluate(()=>mounts),1);};
  const double=async sel=>p.locator(sel).first().evaluate(b=>{b.click();b.click();});
  if(process.argv.includes('--lifecycle')){
    await lifecycle(f,p,open,wait);
    assert.deepEqual(errors,[]);
    assert.equal(f.sends.length+f.writes.length+f.mutations.length,0);
    await p.close();return;
  }
  await measure('cold',()=>open());
  await measure('reopen',()=>open());
  assert.equal(await p.evaluate(()=>loads.some(t=>t.includes('正在读取工单'))),false);
  assert.match(await p.innerText('#note'),/缓存数据/);
  for(const key of ['workspace list','issue list','issue-status list']){
    assert.equal(report.cold[key],1);assert.equal(report.reopen[key],0);
  }
  await measure('refresh',async()=>{await double('#refresh');await wait();});
  for(const k of ['referencePicker','workspace list','issue list','issue-status list'])assert.equal(report.refresh[k],1);
  await measure('scope',async()=>{await double('[data-scope=team]');await wait();});
  assert.equal(report.scope.referencePicker,1);
  await measure('search',async()=>{await p.fill('input','test');await double('#find button');await wait();});
  assert.equal(report.search['issue search'],1);
  await measure('searchHit',async()=>{await double('#find button');await wait();});
  assert.equal(report.searchHit.referencePicker,0);
  for(const id of ['A','B','A'])await measure('session'+id+(report.sessionA&&id==='A'?'Again':''),()=>open(id));
  assert.equal(report.sessionA['issue list'],1);assert.equal(report.sessionB['issue list'],1);
  assert.equal(report.sessionAAgain['issue list'],0);
  await p.evaluate(()=>{ctx.window.visible=false;app.onhostcontextchanged();});
  assert.equal(await p.locator('#items button').count(),0);
  await measure('hidden',()=>p.waitForTimeout(800));assert.deepEqual(f.counts,{});
  await measure('shown',async()=>{
    await p.evaluate(()=>{ctx.window.visible=true;app.onhostcontextchanged();app.onhostcontextchanged();});
    await wait();
  });
  assert.equal(report.shown['issue list'],0);assert.equal(report.shown.referencePicker,1);
  await open();await p.click('#items button');await p.click('#append');await p.waitForSelector('#manual');
  assert.equal(await p.inputValue('#manual'),'[Multica · a · A-1] · ref:'+f.referenceHash(0));
  const before=f.counts.referencePicker;
  await p.evaluate(()=>{ctx.source.sessionId='B';ctx.capabilities=['draft'];app.onhostcontextchanged();});await wait();
  assert.equal(f.counts.referencePicker,before+1);
  await p.click('#items button');await p.evaluate(()=>{ctx.capabilities=[];app.onhostcontextchanged();});
  await wait();assert.equal(await p.locator('footer').isVisible(),false);
  assert.equal(await p.textContent('#append'),'复制引用');
  const original=f.issues;
  f.issues=Array.from({length:40},(_,i)=>({...original[0],identifier:'A-'+(i+1),id:randomUUID(),assignee_id:[1,18,23,39].includes(i)?f.account:randomUUID()}));
  const pages=async()=>{
    await open('paged');assert.equal(await p.locator('#items button').count(),4);
    assert.match(await p.locator('#note').innerText(),/4 条/);
    assert.match(await p.locator('#items button').last().innerText(),/A-40/);
  };
  await measure('pages',pages);await measure('pagesReopen',pages);
  assert.equal(report.pages['issue list'],2);assert.equal(report.pagesReopen['issue list'],0);
  f.issues=original;
  const pending=Promise.withResolvers(),started=Promise.withResolvers();
  f.beforeRead=async key=>{if(key==='issue list'){started.resolve();await pending.promise;}};
  await p.goto('https://fixture.invalid/picker?slow');await started.promise;
  await p.evaluate(()=>{ctx.source.sessionId='other';app.onhostcontextchanged();});pending.resolve();
  await wait();assert.equal(await p.locator('#items button').count(),1);
  f.beforeRead=null;
  const board=async()=>{await p.goto('https://fixture.invalid/board/index.html');await p.waitForSelector('.issue-row');};
  const detail=async()=>{await double('.issue-row');await p.getByText('刷新关联',{exact:true}).waitFor();await p.getByText('暂无评论').waitFor();};
  await measure('board',board);await measure('boardReopen',board);
  assert.equal(report.boardReopen['issue list'],0);
  await measure('boardRefresh',async()=>{
    await double('#refresh');await p.waitForSelector('#refresh:enabled');await p.waitForSelector('.issue-row');
  });
  assert.equal(report.boardRefresh['issue list'],1);assert.equal(f.counts['bus.boardOverview'],1);
  await measure('delayedAck',()=>p.evaluate(()=>BoardBridge.read('boardReady')));
  assert.equal(f.counts['bus.boardReady'],1);
  await measure('detail',detail);await p.click('#back');await measure('returnDetail',detail);
  assert.equal(report.detail.boardDetail,1);assert.equal(report.returnDetail.boardDetail,1);
  assert.equal(report.returnDetail['issue get'],1); // the discussion independently validates its source
  assert.equal(report.returnDetail['issue comment'],1);
  await measure('external',async()=>assert.equal((await f.claim('请在当前对话接手此工单')).result.outcome,'bound_session'));
  const refresh=p.getByText('刷新关联',{exact:true});
  await measure('recheck',async()=>{await refresh.evaluate(b=>{b.click();b.click();});await p.getByText('继续当前对话',{exact:true}).waitFor();});
  assert.equal(report.recheck['bus.boardClaimState'],1);assert.equal(report.recheck['issue get'],1);
  for(const fail of [false,true]){
    const row={...f.issues[0],id:require('node:crypto').randomUUID(),identifier:fail?'A-91':'A-90',title:'old'};
    f.issues.push(row);
    const blocked=Promise.withResolvers(),started=Promise.withResolvers();let loads=0;
    f.beforeRead=async(key,args)=>{
      if(key!=='issue get'||!args.includes(row.id))return;
      if(++loads===1){started.resolve();await blocked.promise;if(fail)throw Error('synthetic old failure');}
    };
    await p.evaluate(params=>{
      const output=document.createElement('output');document.body.append(output);
      window.observeDetail=async fresh=>{
        const result=await BoardBridge.read('boardDetail',{...params,fresh});
        output.textContent=result.title;return output.textContent;
      };
      window.late=observeDetail(false).then(()=>false,()=>true);
    },{workspaceId:row.workspace_id,issueId:row.id});
    await started.promise;row.title='fresh';
    const next=await p.evaluate(()=>Promise.all([observeDetail(true),observeDetail(true)]));
    assert.deepEqual(next,['fresh','fresh']);row.title='late';blocked.resolve();
    assert.equal(await p.evaluate(()=>window.late),true);
    assert.equal(await p.evaluate(()=>document.querySelector('output:last-of-type').textContent),'fresh');
    assert.equal(await p.evaluate(()=>observeDetail(false)),'fresh');assert.equal(loads,2);
    console.log('detail fence',fail?'late failure':'late success','2 loads, final DOM and cache fresh');
    f.beforeRead=null;f.issues.pop();
  }
  await p.click('#back');await open();
  f.restartWorker();setup();await f.start();
  f.beforeRead=key=>{if(key==='issue list')throw Object.assign(Error('offline'),{code:'MULTICA_CLI_FAILED'});};
  await measure('offlineRestart',async()=>{await p.reload();await p.getByText(/缓存首批/).waitFor();});
  assert.equal(await p.locator('#items button').count(),0);
  f.beforeRead=null;await measure('retry',async()=>{await double('#retry');await wait();});
  assert.equal(report.retry['issue list'],1);
  f.restartWorker();setup();await f.start();await measure('coldRestart',()=>open());
  assert.equal(report.coldRestart['issue list'],1);
  assert.deepEqual(errors,[]);assert.equal(f.sends.length+f.writes.length+f.mutations.length,0);
  await p.close();
}
(async()=>{const browser=await chromium.launch({channel:'msedge',headless:true});try{await run(browser);}finally{await browser.close();}})().catch(error=>{console.error(error);process.exitCode=1;});
