const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const create=require('./fixtures/reference.cjs');
const manifest=require('../plugin/ghost.json');
const {summarize,statusFields,validateStatus}=require('../plugin/node/multica.cjs');
test('task-only contribution, app-only picker, no model tool for writing drafts',()=>{
  const {host,ui}=manifest.mcpApps;
  assert.deepEqual(host.capabilities,['draft']);
  assert.equal(host.views[0].scope,'global');
  assert.equal(host.contributions[0].position,'composer.toolbar');
  assert.deepEqual(ui.tools.reference_picker.visibility,['app']);
  assert.equal(manifest.tools.some(t=>t.name==='cindy.ui.draft'),false);
});
test('references bind instance, workspace, account, issue and profile revision',async()=>{
  const f=await create();
  f.profiles=['exampleOne','exampleTwo'];
  const first=(await f.pick({})).structuredContent;
  assert.equal(first.items.length,0);
  assert.equal(first.instances.length,2);
  f.allowed=f.spaces;
  f.spaces[1].name=f.spaces[0].name;
  const instance=first.instances[1].id;
  const choices=(await f.pick({instance})).structuredContent;
  assert.equal(choices.items.length,0);
  assert.notEqual(choices.spaces[0].label,choices.spaces[1].label);
  const space=choices.spaces[0].id;
  const data=(await f.pick({instance,space,query:'导航'})).structuredContent;
  const item=data.items[0];
  assert.match(item.text,/^\[Multica · demo · EX-12\] · ref:[a-f0-9]{64}$/);
  assert.match(item.referenceHash,/^[a-f0-9]{64}$/);
  assert.match(item.workspaceHash,/^[a-f0-9]{64}$/);
  assert.match(item.issueHash,/^[a-f0-9]{64}$/);
  for(const value of [f.user,...f.profiles,f.spaces[0].id,f.issues[0].description]) assert.ok(!JSON.stringify(data).includes(value));
  const args={instance,space,query:item.identifier,selected:item.id};
  assert.deepEqual((await f.pick(args)).structuredContent.items,[item]);
  const reject=async extra=>assert.equal((await f.pick({...args,...extra})).isError,true);
  await reject({instance:first.instances[0].id});
  await reject({space:choices.spaces[1].id});
  await reject({_boardProfile:'other'});
  await reject({query:'EX-12\nextra'});
  f.user=randomUUID();await reject();f.user=f.account;
  f.revision='changed';await reject();f.revision=undefined;
  f.issues[0].id=randomUUID();await reject();
  f.allowed=[];await reject();
  assert.equal(f.sends.length+f.journal.size+f.comments.length,0);
});
test('ambiguous workspace or unsafe IDs never become text or commands',async()=>{
  const f=await create();
  for(const slug of ['bad name','x\n@all','https://example.invalid','abc\u202e','中文']){
    f.spaces[0].slug=slug;
    f.revision='slug-'+slug;
    assert.equal((await f.pick({})).structuredContent.items.length,0);
  }
  f.spaces[0].slug='demo';
  f.revision='duplicate-slug';
  f.allowed=f.spaces;
  f.spaces[1].name='DEMO';
  assert.equal((await f.pick({})).structuredContent.spaces[0].disabled,true);
  f.allowed=f.spaces.slice(0,1);
  f.revision='single-space';
  for(const identifier of ['@all','EX-1\nrun','EX-2]','/clear']){
    f.issues[0].identifier=identifier;
    assert.equal((await f.pick({})).structuredContent.items.length,0);
  }
});
test('reference scopes use explicit CLI assignee and creator fields',async()=>{
  const f=await create();
  f.allowed=f.spaces.slice(0,1);
  f.issues[0].creator='member/'+f.user;
  const initial=(await f.pick({})).structuredContent;
  const args={instance:initial.instance,space:initial.spaces[0].id,query:'EX-12'};
  assert.equal((await f.pick(args)).structuredContent.items.length,1);
  assert.equal((await f.pick({...args,scope:'created'})).structuredContent.items.length,1);
  assert.equal((await f.pick({...args,scope:'team'})).structuredContent.items.length,1);
  assert.equal((await f.pick({...args,scope:'all'})).structuredContent.items.length,1);
  assert.equal((await f.pick({...args,scope:'invalid'})).isError,true);
});
test('issue summaries preserve validated scope identities for the picker',()=>{
  const workspaceId=randomUUID(), id=randomUUID(), creator=randomUUID();
  const row={id,workspace_id:workspaceId,identifier:'EX-22',title:'Scoped task',status:'todo',
    assignee_id:id,assignee_type:'member',creator_id:creator,creator_type:'agent'};
  const summary=summarize(row,workspaceId);
  assert.equal(summary.assignee_id,id.toLowerCase());
  assert.equal(summary.assignee_type,'member');
  assert.equal(summary.creator_id,creator.toLowerCase());
  assert.equal(summary.creator_type,'agent');
  const absent=summarize({...row,assignee_id:'bad',creator_id:randomUUID(),creator_type:'unknown'},workspaceId);
  assert.equal(absent.assignee_id,null);
  assert.equal(absent.assignee_type,null);
  assert.equal(absent.creator_type,null);
});
test('picker scopes accept member identity fields and reject other identity types',async()=>{
  const f=await create();
  f.allowed=f.spaces.slice(0,1);
  const issue=f.issues[0];
  delete issue.assignee; delete issue.creator;
  issue.assignee_id=f.user; issue.assignee_type='member';
  issue.creator_id=randomUUID(); issue.creator_type='member';
  const first=(await f.pick({})).structuredContent;
  const args={instance:first.instance,space:first.spaces[0].id,query:issue.identifier};
  assert.equal((await f.pick(args)).structuredContent.items.length,1);
  assert.equal((await f.pick({...args,scope:'created'})).structuredContent.items.length,0);
  issue.assignee_type='agent';
  assert.equal((await f.pick(args)).structuredContent.items.length,0);
  issue.assignee_type='member'; issue.assignee_id=randomUUID();
  assert.equal((await f.pick(args)).structuredContent.items.length,0);
});
test('new status shapes keep the raw key, name, category and color',()=>{
  const workspaceId=randomUUID(), id=randomUUID();
  const row={id,workspace_id:workspaceId,identifier:'EX-23',title:'New status',
    status:{key:'awaiting_customer',name:'等待客户',category:'waiting',color:'#159578'}};
  const summary=summarize(row,workspaceId);
  assert.equal(summary.status,'awaiting_customer');
  assert.equal(summary.statusKey,'awaiting_customer');
  assert.equal(summary.statusName,'等待客户');
  assert.equal(summary.statusCategory,'waiting');
  assert.equal(summary.statusColor,'#159578');
});
test('flat status aliases from older and newer CLI projections normalize without an enum',()=>{
  assert.deepEqual(statusFields({status_key:'Awaiting_Customer',status_label:'等待客户',status_category:'started',status_color:'#159578'}),
    {key:'Awaiting_Customer',name:'等待客户',category:'started',color:'#159578'});
  assert.equal(validateStatus('Awaiting_Customer'),'Awaiting_Customer');
  assert.throws(()=>validateStatus('status with spaces'));
});
test('reference picker carries the original status name for a new workspace status',async()=>{
  const f=await create();
  f.issues[0].status={key:'awaiting_customer',name:'等待客户',category:'waiting',color:'#159578'};
  f.allowed=f.spaces.slice(0,1);
  const first=(await f.pick({})).structuredContent;
  const result=(await f.pick({instance:first.instance,space:first.spaces[0].id,query:'EX-12'})).structuredContent;
  assert.equal(result.items[0].status,'awaiting_customer');
  assert.equal(result.items[0].statusName,'等待客户');
});
test('picker reports stale instance or workspace without discarding unrelated selection state',async()=>{
  const f=await create();
  f.allowed=f.spaces.slice(0,1);
  const first=(await f.pick({})).structuredContent;
  const staleInstance=await f.pick({instance:'a'.repeat(64)});
  assert.equal(staleInstance.structuredContent.stale,'instance');
  const staleSpace=await f.pick({instance:first.instance,space:'b'.repeat(64)});
  assert.equal(staleSpace.structuredContent.stale,'space');
  assert.equal(staleSpace.structuredContent.instance,first.instance);
});
test('picker result cache coalesces reopen and scope reads without repeating workspace or issue CLI',async()=>{
  const f=await create();
  f.allowed=f.spaces.slice(0,1);
  const first=(await f.pick({})).structuredContent;
  const args={instance:first.instance,space:first.spaces[0].id};
  const one=(await f.pick(args)).structuredContent;
  const two=(await f.pick(args)).structuredContent;
  assert.deepEqual(two.items,one.items);
  assert.equal(f.referenceCounters.workspace,1);
  assert.equal(f.referenceCounters.issues,1);
  await f.pick({...args,scope:'created'});
  assert.equal(f.referenceCounters.workspace,1);
  assert.equal(f.referenceCounters.issues,2);
  await f.pick({...args,query:'导航'});
   assert.equal(f.referenceCounters.search,1);
  f.revision='changed';
  const refreshed=(await f.pick({instance:args.instance})).structuredContent;
  assert.equal(refreshed.stale,'space');
  await f.pick({instance:args.instance,space:refreshed.spaces[0].id});
  assert.equal(f.referenceCounters.workspace,2);
  assert.equal(f.referenceCounters.issues,3);
});
test('picker exposes directory categories and filters unknown-safe status categories',async()=>{
  const f=await create();
  f.allowed=f.spaces.slice(0,1);
  const initial=(await f.pick({})).structuredContent;
  assert.ok(initial.categories.some(row=>row.id==='unstarted'));
  const filtered=(await f.pick({instance:initial.instance,space:initial.spaces[0].id,category:'unstarted'})).structuredContent;
  assert.equal(filtered.items.length,1);
  assert.equal(filtered.category,'unstarted');
  const unknown=(await f.pick({instance:initial.instance,space:initial.spaces[0].id,category:'not_a_real_category'})).structuredContent;
  assert.equal(unknown.items.length,0);
  assert.equal(unknown.category,'not_a_real_category');
});
test('picker preserves page offsets and returns a next offset for loading more',async()=>{
  const f=await create(); f.allowed=f.spaces.slice(0,1);
  for(let i=0;i<24;i++) f.issues.push({...f.issues[0],id:randomUUID(),identifier:'EX-'+(100+i),title:'More '+i});
  const initial=(await f.pick({})).structuredContent;
  const first=(await f.pick({instance:initial.instance,space:initial.spaces[0].id})).structuredContent;
  assert.equal(first.items.length,20); assert.equal(first.nextOffset,20);
  const second=(await f.pick({instance:initial.instance,space:initial.spaces[0].id,offset:first.nextOffset})).structuredContent;
  assert.equal(second.items.length,5); assert.equal(second.nextOffset,null);
  assert.equal(new Set([...first.items,...second.items].map(item=>item.id)).size,25);
  assert.equal(second.items.at(-1).pageOffset,20);
});
test('scope filtering keeps five assigned synthetic issues visible and deduplicates page overlap',async()=>{
  const f=await create(); f.allowed=f.spaces.slice(0,1);
  for(let i=0;i<4;i++) f.issues.push({...f.issues[0],id:randomUUID(),identifier:'EX-'+(20+i),title:'Synthetic '+i});
  const initial=(await f.pick({})).structuredContent;
  const page=(await f.pick({instance:initial.instance,space:initial.spaces[0].id})).structuredContent;
  assert.equal(page.items.length,5);
  const duplicate={...page.items[0],id:page.items[0].id};
  assert.equal(new Set([...page.items,duplicate].map(item=>item.id)).size,5);
});
