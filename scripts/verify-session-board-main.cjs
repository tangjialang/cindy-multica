// Real board, bridge, main, ownership and worker modules. Synthetic host and CLI.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const path=require('node:path');
const fixture=require('../tests/fixtures/verified-flow.cjs');
async function verify(browser){
  const f=await fixture(),a=f.issues[0],c={...a,id:randomUUID(),identifier:'A-3',title:'Synthetic C'};
  const b={...a,id:randomUUID(),identifier:'A-2',title:'Synthetic B'};
  f.issues.push(b,c);f.listRows=[a,b,c];
  const claim=async(session,issue)=>assert.equal((await f.claim('请接手',session,{issue:issue.identifier})).result.outcome,'bound_session');
  await claim('A',a);await claim('B',b);await f.start();f.focus='A';
  const ctx=await browser.newContext({viewport:{width:390,height:700}}),errors=[],counts={},windows=new Set();
  const requests=[];
  await ctx.route('**/*',route=>{
    const u=new URL(route.request().url());if(u.origin!=='https://board.invalid')return route.abort();
    if(u.pathname==='/wake')return route.fulfill({status:204});
    if(!u.pathname.startsWith('/board/'))return route.abort();
    return route.fulfill({path:path.join(__dirname,'../plugin',u.pathname)});
  });
  await ctx.exposeFunction('toHost',data=>{
    if(data.method){counts[data.method]=(counts[data.method]||0)+1;requests.push(data);}
    return f.bus.onmessage({data});
  });
  await ctx.addInitScript(()=>{
    window.copies=[];document.execCommand=()=>false;
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>copies.push(s)}});
  });
  f.emit=m=>[...windows][0]?.evaluate(data=>testBus.postMessage(data),m).catch(()=>{});
  const open=async s=>{
    const page=await ctx.newPage();page.setDefaultTimeout(3500);page.on('pageerror',e=>errors.push(e.message));
    if(!windows.size)await page.addInitScript(()=>{
      const bus=window.testBus=new BroadcastChannel('multica-bridge-board');
      bus.onmessage=e=>{if(e.data.method||e.data.type.startsWith('release'))window.toHost(e.data);};
    });
    windows.add(page);await page.goto('https://board.invalid/board/index.html?session='+s);return page;
  };
  const switchTo=async s=>{f.focus=s;await f.tool({type:'event',name:'did-session-switched',data:{sessionId:s}});};
  const page=await open('A');
  const visible=async(p,row)=>{
    await p.locator('#detail .reference-chip').waitFor();assert.equal(await p.textContent('#reading-key'),row.identifier);
  };
  const copy=async(p,row)=>{
    await p.locator('#detail .reference-chip').click();await p.waitForFunction(()=>copies.length>0);
    const actual=await p.evaluate(()=>copies.pop());
    assert.equal(actual,'[Multica · a · '+row.identifier+'] · ref:'+require('../plugin/node/multica.cjs').referenceHash(a.workspace_id,row.id,row.identifier));
  };
  try{
    await visible(page,a);await copy(page,a);
    const first=requests.find(x=>x.method==='boardDetail');assert.ok(first.scope.revision&&first.scope.navigationId);
    for(const patch of [{windowId:randomUUID()},{generation:0},{revision:randomUUID()},{targetId:c.id},{issueId:c.id},{viewId:randomUUID()}]){
      const id=randomUUID();await f.bus.onmessage({data:{...first,id,scope:{...first.scope,...patch}}});
      assert.ok(f.messages.find(m=>m.id===id&&m.type==='result')?.error);
    }
    await page.click('#back');await page.locator('.issue-row').filter({hasText:c.identifier}).click();
    await page.getByText(/显式查看 · A-3/).first().waitFor();assert.equal(await page.locator('#detail .reference-chip,.ownership-card,.writeback-box').count(),0);
    await page.click('#task-pin');await page.evaluate(()=>document.querySelector('#refresh').click());
    await page.getByText('取消固定',{exact:true}).waitFor();assert.equal(await page.textContent('#reading-key'),c.identifier);
    await page.click('#task-pin');await visible(page,a);
    const pause=Promise.withResolvers(),started=Promise.withResolvers();
    f.pause=()=>{started.resolve();return pause.promise;};
    await page.evaluate(()=>document.querySelector('#refresh').click());await started.promise;
    const delayed=requests.findLast(r=>r.method==='boardDetail');
    for(const patch of [{windowId:randomUUID()},{generation:0},{revision:randomUUID()},{targetId:c.id}]){
      await page.evaluate(data=>testBus.postMessage(data),{id:delayed.id,scope:{...delayed.scope,...patch},type:'result',result:{...c,title:'WRONG'}});
    }
    await page.waitForTimeout(40);assert.doesNotMatch(await page.textContent('#detail-body'),/WRONG/);
    f.pause=null;await switchTo('B');await page.getByText(/承接归属待核对/).waitFor();
    const second=await open('B');await visible(second,b);await copy(second,b);pause.resolve();
    await page.waitForTimeout(75);assert.equal(await page.locator('#detail-body > *').count(),0);
    assert.equal(await page.locator('.reference-chip').count(),0);
    const old=await f.call('boardCheckSession',first.params);assert.ok(old.error);
    await switchTo('none');await second.getByText(/承接归属待核对/).waitFor();
    const before=counts.boardDetail;const empty=await open('none');await empty.getByText(/尚未关联工单/).waitFor();assert.equal(counts.boardDetail,before);
    await switchTo('A');await visible(page,a);await copy(page,a);
    const latest=requests.filter(x=>x.method==='boardDetail'&&x.params.issueId===a.id).at(-1);
    assert.notEqual(latest.params.viewId,first.params.viewId);assert.notEqual(latest.scope.navigationId,first.scope.navigationId);
    assert.equal((await f.invoke('revoke_conversation_binding',{workspaceId:a.workspace_id,issue:a.identifier})).result.outcome,'released');
    await page.getByText(/尚未关联工单/).waitFor();await claim('A',c);await visible(page,c);await copy(page,c);
    await page.getByRole('button',{name:'转移到其他对话'}).click();
    await page.waitForFunction(()=>copies.length===1);
    assert.ok(await page.evaluate(()=>copies.pop().includes('CINDY-MULTICA-TRANSFER/v1/')));
    await page.locator('#detail .reference-chip').click();assert.equal(await page.evaluate(()=>copies.length),0);
    await page.getByRole('button',{name:'取消转移'}).click();await visible(page,c);
    await page.waitForFunction(()=>!!document.querySelector('.ownership-card [data-current]'));
    await copy(page,c);
    assert.equal(f.sends.length+f.mutations.length+f.writes.length,0);assert.deepEqual(errors,[]);
    console.log('real session board OK',counts,'A/B/empty/A/move, manual pin, stale requests, virtual copies, zero business mutations');
  }catch(e){console.error(errors,counts,await page.locator('body').innerText().then(x=>x.slice(0,300)),f.messages.filter(m=>m.error).slice(-2).map(x=>x.code));throw e;}
  finally{await ctx.close();}
}
(async()=>{const browser=await chromium.launch({channel:'msedge',headless:true});try{await verify(browser);}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
