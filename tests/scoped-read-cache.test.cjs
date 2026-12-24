const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('./fixtures/verified-flow.cjs');
const {createBoardCache}=require('../plugin/node/board-cache.cjs');
const tick=()=>new Promise(resolve=>setImmediate(resolve));
const picker=async(f,args={},session='A')=>(await f.invoke('reference_picker',args,session)).result;
async function waitForFrame(files,seq){
  const until=Date.now()+3000;
  do {
    const value=files.get('cache/reference-'+(seq%2)+'.json');
    if(value && JSON.parse(value).seq===seq)return JSON.parse(value);
    await tick();
  }while(Date.now()<until);
  assert.fail('missing frame '+seq);
}

function memoryDisk(f){
  const files=new Map();
  f.host.fs=async ({root,path,op,content})=>{
    assert.equal(root,'data');assert.match(path,/^cache\/reference-[01]\.json$/);
    if(op==='read')return {ok:files.has(path),content:files.get(path)};
    assert.equal(op,'write');files.set(path,content);return {ok:true};
  };
  return files;
}

test('read-only index survives cold start, stays bounded and never authorizes offline work',async()=>{
  const f=await fixture(),files=memoryDisk(f);
  Object.assign(f.issues[0],{title:'private-title',description:'private-body',attachments:[{id:randomUUID(),filename:'private-file'}]});
  const first=await picker(f);await tick();
  assert.equal(first.structuredContent.items.length,1);
  await picker(f,{},'B');
  await waitForFrame(files,2);
  assert.equal(files.size,2);
  for(const content of files.values()){
    const frame=JSON.parse(content);
    assert.deepEqual(Object.keys(frame).sort(),['checksum','rows','schema','seq']);
    assert.ok(content.length<=32768);
    for(const row of frame.rows){
      assert.deepEqual(Object.keys(row).sort(),['key','refs','time']);
      assert.match(row.key,/^[a-f0-9]{64}$/);
      assert.deepEqual(row.refs,[first.structuredContent.items[0].referenceHash]);
    }
    for(const value of [f.profile,f.account,f.spaces[0].id,f.issues[0].id,'private-', 'handoff','draft','token','scopeHash'])assert.ok(!content.includes(value));
  }
  files.set('cache/reference-0.json','{torn');
  f.restartWorker();await f.start();
  f.beforeRead=key=>{if(key==='issue list')throw Object.assign(Error('offline'),{code:'MULTICA_CLI_FAILED'});};
  const cached=(await picker(f)).structuredContent;
  assert.equal(cached.offline,true);assert.equal(cached.cachedCount,1);assert.deepEqual([...cached.items],[]);
  assert.equal((await picker(f,{},'B')).structuredContent.cachedCount,undefined);
  f.user=randomUUID();assert.equal((await picker(f)).structuredContent.cachedCount,undefined);
  f.user=f.account;f.revision='other';assert.equal((await picker(f)).structuredContent.cachedCount,undefined);
  f.revision=f.profile;f.allowed=[];assert.ok(!(await picker(f,{fresh:true})).structuredContent.cachedCount);
  assert.equal(f.writes.length+f.sends.length+f.mutations.length,0);
});

test('single-flight, refresh fencing, pending invalidation and LRU',async()=>{
  const cache=createBoardCache(async()=>'fixture',()=>1,2);
  const slow=Promise.withResolvers();let calls=0;
  const read=(k,fresh=false)=>cache.read(k,300,()=>++calls,fresh);
  const old=cache.read('x',300,()=>slow.promise);await tick();
  assert.deepEqual(await Promise.all([read('x',true),read('x',true)]),[1,1]);
  slow.resolve(9);await assert.rejects(old);
  await read('y');await read('x');await read('z');assert.equal(await read('x'),1);assert.equal(await read('y'),4);
  const gate=Promise.withResolvers(),pending=cache.read('z',300,()=>gate.promise,true);
  await tick();cache.clear();gate.resolve(3);await assert.rejects(pending);
});

test('bounded index ignores expired, oversized, invalid and inaccessible frames',async()=>{
  const f=await fixture(),files=memoryDisk(f);
  for(let i=1;i<=18;i++)await picker(f,{},'sample-'+i);
  const latest=await waitForFrame(files,18);
  assert.equal(latest.rows.length,16);
  const offline=async()=>{
    f.restartWorker();await f.start();
    f.beforeRead=key=>{if(key==='issue list')throw Object.assign(Error(),{code:'MULTICA_CLI_FAILED'});};
    const data=(await picker(f,{},'sample-18')).structuredContent;
    assert.equal(data.offline,true);assert.equal(data.cachedCount,undefined);
  };
  f.clock=class extends Date {static now(){return Date.now()+600001;}};
  await offline();
  f.clock=Date;
  files.set('cache/reference-0.json',JSON.stringify({...latest,checksum:'bad'}));
  files.set('cache/reference-1.json',' '.repeat(32769));
  await offline();
  f.host.fs=async()=>{throw Error('permission denied');};
  await offline();
  f.beforeRead=null;
  assert.equal((await picker(f)).structuredContent.items.length,1);
});

test('reopening board rejects an unexpected account and invalidates old context',async()=>{
  const f=await fixture();await f.route();
  f.user=randomUUID();
  const overview=()=>f.call('boardOverview',{selectedId:f.spaces[0].id,_boardProfile:f.profile});
  assert.equal((await overview()).code,'MULTICA_ACCOUNT_CHANGED');
  assert.equal((await overview()).result.context.self,'member/'+f.user);
});

test('a late picker read cannot overwrite an explicit refresh',async()=>{
  const f=await fixture(),gate=Promise.withResolvers(),started=Promise.withResolvers();
  f.beforeRead=async key=>{if(key==='issue list'){started.resolve();await gate.promise;}};
  const stale=picker(f);
  await started.promise;f.beforeRead=null;
  const live=await picker(f,{fresh:true});
  f.issues[0].title='late';gate.resolve();
  assert.equal((await stale).isError,true);
  assert.deepEqual((await picker(f)).structuredContent.items,live.structuredContent.items);
  assert.equal(f.counts['issue list'],2);
});

test('same scope joins concurrent reads, distinct sessions, search, refresh and selection stay isolated',async()=>{
  const f=await fixture();f.latency=2;
  const [a,b]=await Promise.all([picker(f),picker(f)]);
  assert.deepEqual(a,b);assert.equal(f.counts['issue list'],1);
  const {space,instance,items:[item]}=a.structuredContent;
  await picker(f,{},'B');assert.equal(f.counts['issue list'],2);
  await picker(f);assert.equal(f.counts['issue list'],2);
  await Promise.all([picker(f,{fresh:true}),picker(f,{fresh:true})]);assert.equal(f.counts['issue list'],3);
  await picker(f,{query:'test'});await picker(f,{query:'test'});assert.equal(f.counts['issue search'],1);
  const check={space,instance,selected:item.id,query:item.identifier};
  await picker(f,check);await picker(f,check);assert.equal(f.counts['issue get'],2);
  f.allowed=[];assert.equal((await picker(f,check)).isError,true);
});

test('detail is reused only after live checks, actions and membership changes never rely on cached data',async()=>{
  const f=await fixture(),route=await f.route();f.latency=2;f.counts={};
  const detail=()=>f.call('boardDetail',route);
  const [a,b]=await Promise.all([detail(),f.call('boardClaimState',route)]);
  assert.equal(a.result.referenceHash,b.result.referenceHash);
  assert.equal(f.counts.boardDetail,1);assert.equal(f.counts['issue get'],1);
  assert.equal((await detail()).result.id,route.issueId);assert.equal(f.counts['issue get'],1);
  f.issues[0].title='changed';assert.equal((await f.call('boardDetail',{...route,fresh:true})).result.title,'changed');
  assert.equal(f.counts['issue get'],2);
  f.allowed=[];assert.equal((await detail()).code,'MULTICA_WORKSPACE_DENIED');
  f.allowed=f.spaces;f.user=randomUUID();assert.equal((await detail()).code,'MULTICA_ACCOUNT_CHANGED');
  assert.equal(f.mutations.length+f.sends.length+f.comments.length,0);
});


test('schema and plugin upgrades in the resident page miss the same warm worker independently', async()=>{
  const f=await fixture();
  const open=async n=>{
    const item=(await picker(f)).structuredContent.items[0];assert.ok(item.scopeHash);
    assert.equal(f.counts['issue list'],n);return item;
  };
  const initial=await open(1);await open(1);
  await f.start((path,text)=>path==='/main.js'?text.replace(/Cindy-Multica-Bridge\/[\d.]+/,'Cindy-Multica-Bridge/99.0.0'):text);
  await open(2);await open(2);
  await f.start();assert.deepEqual(JSON.parse(JSON.stringify(await open(2))),JSON.parse(JSON.stringify(initial)));
  await f.start((path,text)=>path==='/ownership.js'?text.replace('schemaVersion=1','schemaVersion=2'):text);
  assert.equal((await open(3)).ownership.schemaVersion,2);await open(3);
});

test('same session and list: current binding, observed binding and rebind revisions isolate loads, stale completion and projection',async()=>{
  const f=await fixture(),a=f.issues[0],b={...a,id:randomUUID(),identifier:'A-2'};f.issues.push(b);
  const rows=async n=>{const data=(await picker(f)).structuredContent;assert.equal(f.counts['issue list'],n);return data.items;};
  const claim=async(session,row)=>assert.equal((await f.claim('请接手',session,{issue:row.identifier})).result.outcome,'bound_session');
  const revoke=async(session,row)=>assert.equal((await f.invoke('revoke_conversation_binding',{workspaceId:row.workspace_id,issue:row.identifier},session)).result.outcome,'released');
  const gate=Promise.withResolvers(),started=Promise.withResolvers();
  f.beforeRead=async key=>{if(key==='issue list'){started.resolve();await gate.promise;}};
  const old=picker(f);await started.promise;f.beforeRead=null;await claim('A',a);
  assert.equal((await rows(2))[0].ownership.state,'bound_current');gate.resolve();assert.equal((await old).isError,true);
  await rows(2);await claim('B',b);const conflict=(await rows(3))[1].ownership;
  assert.equal(conflict.state,'conflict');assert.deepEqual([...conflict.allowedActions],['read','copy_reference']);
  await revoke('B',b);await claim('B',b);assert.equal((await rows(4))[1].ownership.state,'conflict');
  await revoke('A',a);await claim('A',a);assert.equal((await rows(5))[0].ownership.state,'bound_current');
  await rows(5);assert.equal(f.mutations.length+f.writes.length+f.sends.length,0);
});

for(const fails of [false,true])test('refresh supersedes old flight, including late rejection='+fails,async()=>{
  const cache=createBoardCache(async()=>'identity'),a=Promise.withResolvers(),b=Promise.withResolvers();let calls=0;
  const read=fresh=>cache.read('same',60000,()=>++calls===1?a.promise:b.promise,fresh);
  const old=read(false);await tick();const newer=Promise.all([read(true),read(true)]);await tick();
  assert.equal(calls,2);b.resolve('new');assert.deepEqual(await newer,['new','new']);
  if(fails)a.reject(Error('late rejection'));else a.resolve('old');
  await assert.rejects(old);assert.equal(await read(false),'new');assert.equal(calls,2);
});
