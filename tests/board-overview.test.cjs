const test = require('node:test');
const assert = require('node:assert/strict');
const {randomUUID} = require('node:crypto');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const multica = require('../plugin/node/multica.cjs');
const boardSource = fs.readFileSync(path.join(__dirname,'../plugin/board/board.js'),'utf8');
const dashboardSource = fs.readFileSync(path.join(__dirname,'../plugin/node/dashboard.cjs'),'utf8');

function fixture(onCommand, options = {}) {
  const mod = {exports:{}};
  const owner = {revision:'original'};
  const load = name => {
    if (name.startsWith('node:')) return require(name);
    if (name==='./issue-links.cjs') return {...require('../plugin/node/issue-links.cjs'),configuredBase:async()=> 'https://example.org'};
    if (name==='./multica.cjs') return {...multica, command:onCommand,
      clearStatusCache: options.clearStatusCache || multica.clearStatusCache,
      enrichStatusRows: options.enrichStatusRows || multica.enrichStatusRows};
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


test('fresh workspace refresh invalidates one status directory and exposes a newly added category', async()=>{
  const workspaceId=randomUUID(), actor=randomUUID();
  let directoryVersion=1, directoryReads=0, issueReads=0;
  const invalidations=[];
  const row=()=>({id:randomUUID(),workspace_id:workspaceId,identifier:'EX-NEW',title:'New status task',status:'connectable',status_name:'\u53ef\u5bf9\u63a5',status_category:directoryVersion===1?'legacy':'connectable',status_color:'#159578'});
  const setup=fixture(async(args,scope)=>{
    if(args.join(' ')==='workspace list')return [{id:workspaceId,name:'Workspace',slug:'workspace'}];
    if(args[0]==='issue'){issueReads++;assert.equal(scope,workspaceId);return {issues:[row()],has_more:false,total:1};}
    if(args[0]==='user')return {id:actor};
    return [];
  },{
    clearStatusCache:id=>invalidations.push(id),
    enrichStatusRows:async rows=>{directoryReads++;return rows.map(value=>({...value,status_category:directoryVersion===1?'legacy':'connectable'}));}
  });
  const old=await setup.overview({selectedId:workspaceId});
  assert.equal(old.first.issues[0].status_category,'legacy');
  directoryVersion=2;
  const fresh=await setup.overview({selectedId:workspaceId,fresh:true});
  assert.equal(fresh.first.issues[0].status_category,'connectable');
  assert.deepEqual(invalidations,[workspaceId]);
  assert.equal(directoryReads,2);
  assert.equal(issueReads,2);
});


test('category and workspace changes force a scoped fresh board read',()=>{
  assert.match(boardSource,/key\.startsWith\('category:'\).*refresh\(state\.workspace\.id, true\)/s);
  assert.match(boardSource,/refresh\(\$\('workspace'\)\.value, true\)/);
});


test('dashboard requests only fields supported by the current CLI',()=>{
  assert.match(dashboardSource,/status_category/);
  assert.doesNotMatch(dashboardSource,/status_category[^\n]*status_color/);
});
