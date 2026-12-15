const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const multica = require('../plugin/node/multica.cjs');

function fixture(onCommand) {
  const mod = {exports:{}};
  const owner = {revision:'original'};
  const load = name => {
    if (name==='./issue-links.cjs') return {...require('../plugin/node/issue-links.cjs'),configuredBase:async()=> 'https://example.org'};
    if (name==='./multica.cjs') return {...multica, command:onCommand};
    if (name==='./board-cache.cjs') return {profileRevision:async()=>owner.revision,
      createBoardCache:()=>({clear(){},read:(_key,_ttl,read)=>read()})};
    return require('../plugin/node/'+name.slice(2));
  };
  const filename=path.join(__dirname,'../plugin/node/dashboard.cjs');
  vm.runInNewContext(fs.readFileSync(filename,'utf8'),{module:mod,require:load});
  return {overview:mod.exports.reads.boardOverview,owner};
}

test('known workspace starts loading before membership resolves, and a missing workspace cannot supply the board', async()=>{
  const removed=randomUUID(),current=randomUUID(),actor=randomUUID();
  let release; const pages=[];
  const setup=fixture(async(args,scope)=>{
    if(args.join(' ')==='workspace list') return new Promise(resolve=>{release=resolve;});
    if(args[0]==='issue'){pages.push(scope);return {issues:[],has_more:false};}
    if(args[0]==='user')return {id:actor};
    return [];
  });
  const pending=setup.overview({selectedId:removed,fresh:true});
  await new Promise(setImmediate);
  assert.deepEqual(pages,[removed]);
  release([{id:current,name:'当前工作区'}]);
  const result=await pending;
  assert.equal(result.workspace.id,current);
  assert.deepEqual(pages,[removed,current]);
  assert.equal(result.context.self,'member/'+actor);
  assert.equal(result.first.nextOffset,null);
});

test('an account change between workspace discovery and display rejects the combined response',async()=>{
  const selected=randomUUID(),actor=randomUUID();let release;
  const setup=fixture(async args=>{
    if(args.join(' ')==='workspace list')return new Promise(resolve=>{release=resolve;});
    if(args[0]==='issue')return {issues:[],has_more:false};
    if(args[0]==='user')return {id:actor};
    return [];
  });
  const pending=setup.overview({selectedId:selected});await new Promise(setImmediate);
  setup.owner.revision='other';release([{id:selected}]);
  await assert.rejects(pending,{code:'MULTICA_ACCOUNT_CHANGED'});
});
