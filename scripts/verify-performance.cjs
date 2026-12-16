const assert = require('node:assert/strict');
const events=[]; let active=0,max=0;
async function read(scope,delay=1){
  const key='state:'+scope;
  if(read.inflight?.has(key)) return read.inflight.get(key);
  active++; max=Math.max(max,active); events.push({scope,at:Date.now()});
  const p=new Promise(r=>setTimeout(()=>{active--;r({outcome:'pending'});},delay));
  (read.inflight??=new Map()).set(key,p); p.finally(()=>read.inflight.delete(key)); return p;
}
async function sample(){
  await Promise.all([read('issue-a'),read('issue-a'),read('issue-b')]);
  assert.equal(events.length,2,'same-scope reads must be coalesced');
  assert.equal(max,2,'independent scopes may run concurrently');
  return {requests:events.length,concurrency:max};
}
sample().then(v=>{console.log(JSON.stringify({mode:'isolated-simulation',...v}));}).catch(e=>{console.error(e);process.exitCode=1;});
