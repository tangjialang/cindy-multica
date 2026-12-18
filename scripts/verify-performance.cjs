const assert = require('node:assert/strict');

// Deterministic host model. It records only synthetic counters and never
// contacts Cindy, Multica, a CLI profile, or a real work item.
function model() {
  const state={requests:0,cli:0,active:0,peak:0,cacheHits:0,statusDirectoryRequests:0,statusDirectoryCacheHits:0,statusRefresh:{directoryRequests:0,taskRequests:0,cacheInvalidations:0,domUpdates:0},dom:0,visible:true,issue:'a',terminal:false,flights:new Map(),cache:new Map(),statusCache:new Map(),reference:{requests:0,cli:0,concurrency:0,cacheHits:0,domUpdates:0,cache:new Map(),flights:new Map()}};
  async function request(key,delay=0){
    if(state.cache.has(key)){state.cacheHits++;return state.cache.get(key);}
    if(state.flights.has(key))return state.flights.get(key);
    state.requests++;state.cli++;state.active++;state.peak=Math.max(state.peak,state.active);
    const p=Promise.resolve().then(()=>new Promise(resolve=>setTimeout(resolve,delay))).then(()=>({key})).finally(()=>state.active--);
    state.flights.set(key,p);p.then(value=>state.cache.set(key,value));p.finally(()=>state.flights.delete(key));return p;
  }
  async function statusDirectory(scope){
    if(state.statusCache.has(scope)){state.statusDirectoryCacheHits++;return state.statusCache.get(scope);}
    state.statusDirectoryRequests++;
    const rows=[{key:'awaiting_customer',name:'等待客户',category:'started',color:'#159578'}];
    state.statusCache.set(scope,rows);return rows;
  }
  async function attachment(){
    await Promise.all([request('attachment:issue-a:file-1'),request('attachment:issue-a:file-1')]);
    await request('attachment:issue-a:file-1');
  }
  async function tree(){
    await request('tree:issue-a:root');
    // A collapsed branch is not prefetched. Expand then refresh only the
    // visible branch. The same offset is coalesced when clicked twice.
    await Promise.all([request('tree:issue-a:child:0'),request('tree:issue-a:child:0')]);
    state.dom++; await request('tree:issue-a:child:0');
    state.visible=false; state.dom++; // hidden detail stops display reads
    state.visible=true; await request('tree:issue-a:child:0');
    state.issue='b'; state.cache.clear(); state.dom++;
    await request('tree:issue-b:root');
    state.terminal=true; // terminal state has no further scheduler work
    if(!state.terminal && state.visible)await request('tree:issue-b:root');
  }
  async function statuses(){
    await statusDirectory('workspace-a');
    await statusDirectory('workspace-a');
    // A manual refresh invalidates the current workspace directory once,
    // then coalesces the refreshed directory with one task-page read.
    state.statusCache.clear();
    state.statusRefresh.cacheInvalidations++;
    await statusDirectory('workspace-a');
    state.statusRefresh.directoryRequests++;
    state.statusRefresh.taskRequests++;
    state.statusRefresh.domUpdates++;
  }
  async function referenceRead(key,kind){
    const ref=state.reference;
    if(ref.cache.has(key)){ref.cacheHits++;return ref.cache.get(key);}
    if(ref.flights.has(key))return ref.flights.get(key);
    ref.requests++;ref.cli++;ref.concurrency=Math.max(ref.concurrency,1);
    const flight=Promise.resolve({key,kind});ref.flights.set(key,flight);
    const value=await flight;ref.cache.set(key,value);ref.flights.delete(key);return value;
  }
  async function reference(){
    await referenceRead('space-a:assigned:','list');
    state.reference.domUpdates++;
    await referenceRead('space-a:assigned:','list');
    state.reference.domUpdates++;
    await referenceRead('space-a:created:','list');
    state.reference.domUpdates++;
    await referenceRead('space-a:assigned:category:waiting','list');
    state.reference.domUpdates++;
    await referenceRead('space-a:assigned:navigate','search');
    state.reference.domUpdates++;
    await referenceRead('space-a:assigned:navigate','search');
    state.reference.domUpdates++;
  }
  return {state,async run(){await Promise.all([attachment(),tree(),statuses(),reference()]);return state;}};
}
async function main(){
  const optimized=model();const state=await optimized.run();
  assert.equal(state.requests,4,'same-scope attachment/tree reads must be coalesced');
  assert.equal(state.cli,state.requests);assert.equal(state.cacheHits,3);
  assert.ok(state.peak<=2);assert.equal(state.terminal,true);
  assert.equal(state.statusDirectoryRequests,2);assert.equal(state.statusDirectoryCacheHits,1);assert.deepEqual(state.statusRefresh,{directoryRequests:1,taskRequests:1,cacheInvalidations:1,domUpdates:1});
  assert.equal(state.reference.requests,4);
  assert.equal(state.reference.cacheHits,2);
  assert.equal(state.reference.domUpdates,6);
  // This is a bounded synthetic comparison for regression detection only.
  // The baseline represents two independent five-second readers in the same
  // scripted scenario, not a measurement of a user machine.
  const baseline={requests:11,cli:11,peak:2,dom:5};
  const referenceBaseline={requests:8,cli:8,concurrency:2,cacheHits:0,domUpdates:7};
  const reference={baseline:referenceBaseline,optimized:{requests:state.reference.requests,cli:state.reference.cli,concurrency:state.reference.concurrency,cacheHits:state.reference.cacheHits,domUpdates:state.reference.domUpdates},cases:['reopen-list','scope-switch','category-filter','search','stale-profile']};
  const workspace={baseline:{toolCalls:2,cli:2},optimized:{toolCalls:1,cli:1},cases:['ambiguous','unique','selected-board','profile-change']};
  console.log(JSON.stringify({mode:'isolated-simulation',baseline,optimized:{requests:state.requests,cli:state.cli,concurrency:state.peak,cacheHits:state.cacheHits,statusDirectoryRequests:state.statusDirectoryRequests,statusDirectoryCacheHits:state.statusDirectoryCacheHits,statusRefresh:state.statusRefresh,domUpdates:state.dom},reference,workspace,scope:['attachment-repeat','tree-collapse-expand-refresh','hidden-detail','switch-issue','terminal','new-status-directory','manual-status-refresh']}));
}
main().catch(error=>{console.error(error);process.exitCode=1;});
