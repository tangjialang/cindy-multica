const test=require('node:test');
const assert=require('node:assert/strict');
const {createBoardCache}=require('../plugin/node/board-cache.cjs');

test('reads share a flight, respect freshness/expiry and reject an account switch during a read',async()=>{
  let owner='one',now=0,calls=0,finish;
  const cache=createBoardCache(async()=>owner,()=>now);
  const read=(fresh=false)=>cache.read('page',10,()=>++calls,fresh);
  assert.deepEqual(await Promise.all([read(),read(),read()]),[1,1,1]);
  assert.equal(await read(),1);
  assert.equal(await read(true),2);
  now=15;assert.equal(await read(),3);
  cache.clear();assert.equal(await read(),4);
  const pending=cache.read('page',10,()=>new Promise(resolve=>{finish=resolve;}),true);
  await new Promise(setImmediate);owner='two';finish('old');
  await assert.rejects(pending,{code:'MULTICA_ACCOUNT_CHANGED'});
  assert.equal(await read(),5);
  owner=null;await read();assert.equal(await read(),7);
});
