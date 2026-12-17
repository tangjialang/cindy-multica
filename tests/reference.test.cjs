const test=require('node:test'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const create=require('./fixtures/reference.cjs');
const manifest=require('../plugin/ghost.json');
test('task-only contribution, app-only picker, no model tool for writing drafts',()=>{
  const {host,ui}=manifest.mcpApps;
  assert.deepEqual(host.capabilities,['draft']);
  assert.equal(host.views[0].scope,'task');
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
  assert.equal(item.text,'[Multica · demo · EX-12]');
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
    assert.equal((await f.pick({})).structuredContent.items.length,0);
  }
  f.spaces[0].slug='demo';
  f.allowed=f.spaces;
  f.spaces[1].name='DEMO';
  assert.equal((await f.pick({})).structuredContent.spaces[0].disabled,true);
  f.allowed=f.spaces.slice(0,1);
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
