const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const source=fs.readFileSync('plugin/main.js','utf8');
const start=source.indexOf('const referenceSelectionPath');
const end=source.indexOf('function dispatchError',start);
function make(initial=null,available=true){
  let raw=initial;
  const calls=[];
  const context=vm.createContext({cindy:{send:async req=>{
    calls.push(req);
    if(!available)return null;
    if(req.op==='open')return {ok:true};
    if(req.op==='read')return raw?{ok:true,content:JSON.stringify(raw)}:{ok:false,errorCode:'NOT_FOUND'};
    if(req.op==='write'){raw=JSON.parse(req.content);return {ok:true};}
    return {ok:false};
  }},console});
  vm.runInContext(source.slice(start,end)+'\nglobalThis.api={prepareReferencePickerArgs,reconcileReferenceSelection};',context);
  return {context,calls,get value(){return raw;}};
}
test('host library selection survives a fresh picker WebView and stores only opaque hashes',async()=>{
  const one=make();
  const instance='a'.repeat(64),space='b'.repeat(64);
  await one.context.api.reconcileReferenceSelection({},{instance,space});
  assert.deepEqual(one.value,{version:3,selections:[{instance,space}]});
  const two=make(one.value);
  const prepared=await two.context.api.prepareReferencePickerArgs({query:'EX-1'});
  assert.deepEqual(JSON.parse(JSON.stringify(prepared)),{query:'EX-1',instance,space});
  assert.equal(JSON.stringify(two.value).includes('account'),false);
});
test('stale space removes only the matching pair and unavailable storage falls back safely',async()=>{
  const a='a'.repeat(64),b='b'.repeat(64),c='c'.repeat(64);
  const f=make({version:3,selections:[{instance:a,space:b},{instance:a,space:c}]});
  await f.context.api.reconcileReferenceSelection({instance:a,space:b},{stale:'space'});
  assert.deepEqual(f.value,{version:3,selections:[{instance:a,space:c}]});
  const unavailable=make(null,false);
  assert.deepEqual(JSON.parse(JSON.stringify(await unavailable.context.api.prepareReferencePickerArgs({query:'x'}))),{query:'x'});
});
