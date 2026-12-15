const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {randomUUID} = require('node:crypto');
const {createGroupCli} = require('../plugin/node/cindy-groups.cjs');

test('unconfigured standalone transport stays offline', async () => {
  const cli = createGroupCli({home:path.join(os.tmpdir(),'absent-'+randomUUID())});
  assert.deepEqual(await cli.directory(),{configured:false});
  await assert.rejects(cli.call('send',{group:randomUUID()}),{code:'CINDY_GROUP_CLI_NOT_CONFIGURED'});
});

test('actual MCPorter child process lists, resolves, sends idempotently and reads the original thread', {
  skip:!process.env.MULTICA_TEST_MCPORTER_MODULES && 'Set MULTICA_TEST_MCPORTER_MODULES to the QA node_modules directory',
  timeout:100000
}, async t => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(),'multica-transport-'));
  const root = path.join(home,'.multica-bridge');
  await fs.mkdir(root);
  const stateFile = path.join(root,'fixture.json');
  const configFile = path.join(root,'mcporter.json');
  t.after(async()=>{
    await fs.unlink(configFile);
    await fs.unlink(stateFile);
    await fs.rmdir(root);
    await fs.rmdir(home);
  });
  const state = {group:randomUUID(), actor:randomUUID(), name:'专用测试组', sent:{}};
  await fs.writeFile(stateFile,JSON.stringify(state));
  await fs.writeFile(configFile,JSON.stringify({imports:[],mcpServers:{'cindy-groups':{
    command:process.execPath,args:[path.join(__dirname,'fixtures','group-mcp.cjs'),stateFile]}}}));
  const cli = createGroupCli({home,toolsDirectory:process.env.MULTICA_TEST_MCPORTER_MODULES});
  const catalog = await cli.call('list');
  assert.deepEqual(catalog.groups,[{id:state.group,name:state.name}]);
  assert.equal((await cli.call('resolve',{group:state.name})).self,state.actor);
  const args = {group:state.group,name:state.name,self:state.actor,key:randomUUID(),text:'[QA-1] 中文\n第二行'};
  await assert.rejects(cli.call('send',{...args,self:randomUUID()}), {code:'CINDY_GROUP_CLI_IDENTITY'});
  const sent = await cli.call('send',args);
  assert.deepEqual(await cli.call('send',args),sent);
  const db = JSON.parse(await fs.readFile(stateFile));
  assert.deepEqual(Object.keys(db.sent),[args.key]);
  assert.equal(db.sent[args.key].text,args.text);
  const thread = await cli.call('replies',{...args,root:sent.messageId});
  assert.equal(thread.messages[0].thread_root_id,sent.messageId);
});
