const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { createIsolatedTasks } = require('../plugin/isolated-task.js');
const { createClaims } = require('../plugin/claim-service.js');

function setup() {
  const ws = randomUUID(), a = { workspaceId: ws, issueId: randomUUID() }, b = { workspaceId: ws, issueId: randomUUID() };
  const issues = new Map([[a.issueId, { identifier: 'EX-1', title: '第一单', description: '独立输入甲' }],
    [b.issueId, { identifier: 'EX-2', title: '第二单', description: '独立输入乙' }]]);
  const journal = new Map(), creates = new Map(), runs = new Map(), comments = [], sends = [], timers = new Map();
  const state = { accountId: 'account', available: true, lostAck: false, crashBeforeSend: false, legacyReceipt: false };
  const tasks = {
    capabilities: async () => ({ createPermissionMode: state.available, operations: ['create','send','getRun','readMessages'] }),
    create: async (args) => {
      assert.equal(args.isolatedWorkspace, true); assert.equal(args.permissionMode, 'ask');
      state.createRoute=args.route;
      if (!creates.has(args.requestKey)) creates.set(args.requestKey, { taskId: randomUUID(), revision: 0, messages: [] });
      return creates.get(args.requestKey);
    },
    send: async (args) => {
      const task = [...creates.values()].find(t => t.taskId === args.taskId);
      if (state.crashBeforeSend) throw Error('Lost before send');
      assert.equal(task.messages.length, 0); assert.equal(args.expectedRevision, 0);
      const id = randomUUID(), run = { runId: id, taskId: task.taskId, inputMessageId: 'plugin-task:' + id, status: 'running' };
      task.messages.push({ id: run.inputMessageId, role: 'user', content: args.text });
      sends.push(args); runs.set(id, run);
      if (state.lostAck) throw Error('Lost after send');
      return run;
    },
    getRun: async ({runId}) => runs.get(runId),
    readMessages: async ({taskId, limit, after}) => {
      const rows = [...creates.values()].find(t => t.taskId === taskId).messages;
      const start = Number(after || 0), end = start + limit;
      return { items: rows.slice(start, end), nextCursor: end < rows.length ? String(end) : null };
    }
  };
  const worker = async (method, data) => {
    if (method === 'dispatchAccount') return state.accountId;
    if (method === 'boardClaimIssue') return issues.get(data.issueId);
    assert.equal(method, 'writeDispatchResult');
    assert.equal(data.accountId, state.accountId); assert.ok(data.executionId.startsWith('plugin-task:'));
    comments.push(data); return {commentId: 'comment-' + comments.length};
  };
  const requireWorkspace = async id => assert.equal(id, ws);
  const storage = { get length(){return journal.size}, key:n=>[...journal.keys()][n],
    getItem:k=>journal.get(k)??null,setItem:(k,v)=>journal.set(k,v),removeItem:k=>journal.delete(k) };
  const isolated = createIsolatedTasks({tasks, worker, requireWorkspace,
    fingerprint:async (s)=>createHash('sha256').update(s).digest('hex')});
  const make = () => createClaims({ host: {tasks, targets:{
    get:async()=>({found:state.legacyReceipt}), capabilities:async()=>({delegation:{execution:true,receiptQuery:true,settled:true}}),
    list:async()=>({targets:[]}) }, host:{call(){}} }, storage, worker, requireWorkspace, isolated,
    readReply:()=>assert.fail('Partner history must not be read'),
    timer:(fn)=>{const id=Symbol();timers.set(id,fn);return id},cancelTimer:id=>timers.delete(id) });
  function finish(sent, text) {
    const task=[...creates.values()].find(t=>t.taskId===sent.taskId);
    const run=[...runs.values()].find(r=>r.taskId===task.taskId);
    Object.assign(run,{status:'completed',outputMessageId:randomUUID()});
    task.messages.push(...Array.from({length:53},(_,i)=>({id:'progress-'+i,role:'assistant',content:'进展'})),
      {id:run.outputMessageId,role:'assistant',content:text}, {id:'later',role:'assistant',content:'其他轮次'});
  }
  async function tick() {const all=[...timers.values()];timers.clear();for(const fn of all)await fn();}
  return { a,b,ws,journal,creates,runs,comments,sends,state,svc:make(),make,finish,tick,issues };
}

test('two issues create two clean tasks, even with no partners; their final receipts remain isolated and read-only',async()=>{
  const f=setup();const options=await f.svc.destinations(f.a.workspaceId);assert.equal(options.isolatedAvailable,true);assert.equal(options.targets.length,0);
  const [one,repeat,two]=await Promise.all([f.svc.accept(f.a),f.svc.accept({...f.a,mode:'isolated'}),f.svc.accept(f.b)]);
  assert.equal(f.sends.length,2);assert.equal(one.executionId,repeat.executionId);assert.notEqual(one.taskId,two.taskId);
  const [first,second]=[one,two].map(j=>f.sends.find(s=>s.taskId===j.taskId).text);
  assert.ok(first.includes('独立输入甲'));assert.ok(!first.includes('独立输入乙'));assert.ok(!second.includes('独立输入甲'));
  assert.ok(![...f.journal.values()].join('').includes('独立输入甲'));
  f.finish(one,'A reply');f.finish(two,'B reply');f.svc.stop();const restarted=f.make();restarted.restore();await f.tick();
  assert.equal(f.comments.length,0);for(const [r,j] of [[f.a,one],[f.b,two]])assert.equal((await restarted.inspect(r)).executionId,j.executionId);
  await restarted.retry(f.a);assert.equal(f.comments.length,0);assert.equal(f.creates.size,2);
});

test('an isolated task receives the full selected model route and a retry uses the same task',async()=>{
  const f=setup(), modelRoute={agentKind:'codex',providerId:'sample',model:'example-model',effort:'high',fastMode:false,modelGroup:'choice'};
  const job=await f.svc.accept({...f.a,mode:'isolated',modelRoute});
  assert.deepEqual(f.state.createRoute,modelRoute);
  assert.equal((await f.svc.retry(f.a)).taskId,job.taskId);
  assert.equal(f.creates.size,1);
});

test('a lost acknowledgement is recovered from the initial message before retrying; modes cannot double-claim',async()=>{
  const f=setup();f.state.lostAck=true;
  const first=await f.svc.accept(f.a);assert.equal(first.outcome,'task_submit_unconfirmed');
  assert.equal((await f.svc.retry(f.a)).taskId,first.taskId);assert.equal(f.sends.length,1);
  await assert.rejects(f.svc.accept({...f.a,mode:'partner',teammateId:'bot_other'}),{code:'CINDY_DELEGATION_TARGET_CONFLICT'});
  f.state.legacyReceipt=true;await assert.rejects(f.svc.accept(f.b),{code:'CINDY_DELEGATION_TARGET_CONFLICT'});
  assert.equal(f.creates.size,1);
});

test('unknown submission cannot be recovered under a different account, with edited input or using a populated conversation',async()=>{
  const f=setup();f.state.crashBeforeSend=true;await f.svc.accept(f.a);f.state.crashBeforeSend=false;
  const original=f.state.accountId;f.state.accountId='another';
  assert.equal((await f.svc.retry(f.a)).errorCode,'MULTICA_ACCOUNT_CHANGED');f.state.accountId=original;
  f.issues.get(f.a.issueId).description='changed';assert.equal((await f.svc.retry(f.a)).errorCode,'MULTICA_CLAIM_INPUT_CHANGED');
  [...f.creates.values()][0].messages.push({id:'user-other',role:'user',content:'other'});
  assert.equal((await f.svc.retry(f.a)).errorCode,'CINDY_TASK_RECEIPT_CONFLICT');assert.equal(f.sends.length,0);
});

test('missing task capability or group selections cannot fall back to sending to a buddy',async()=>{
  const f=setup();f.state.available=false;assert.equal((await f.svc.destinations(f.a.workspaceId)).isolatedAvailable,false);
  await assert.rejects(f.svc.accept(f.a),{code:'CINDY_TASK_UNAVAILABLE'});
  await assert.rejects(f.svc.accept({...f.a,mode:'group',teammateId:'bot_other'}),{code:'MULTICA_INVALID_DISPATCH_ROUTE'});
  assert.equal(f.sends.length,0);assert.equal(f.creates.size,0);
});
test('isolated task can recover a missing reply on late final receipt, without resending',async()=>{
  const f=setup(),job=await f.svc.accept(f.a),run=[...f.runs.values()][0];
  run.status='completed';await f.tick();assert.equal((await f.svc.inspect({...f.a,fresh:true})).resultEvidence,'missing');
  f.finish(job,'confirmed');const next=await f.svc.inspect({...f.a,fresh:true});assert.equal(next.resultEvidence,'final');
  assert.equal(f.comments.length,0);
  const guard={accountId:f.state.accountId,current(){},async verify(){}};
  const report=await f.svc.retry({...f.a,expectedKey:job.requestKey,confirmed:true},guard);
  assert.equal(report.outcome,'confirmation_required');assert.equal(f.comments.length,0);assert.equal(f.sends.length,1);
});
test('a cancelled isolated run must match the active input before another explicit creation',async()=>{
  const f=setup(),old=await f.svc.accept(f.a),run=[...f.runs.values()][0];
  const guard={accountId:f.state.accountId,current(){},async verify(){}};
  const params={...f.a,viewId:'sample',confirmed:true,replaceExecutionId:old.executionId,replaceRequestKey:old.requestKey};
  run.status='cancelled';assert.ok((await f.svc.inspect({...f.a,fresh:true})).canReassign);
  run.status='running';await assert.rejects(f.svc.accept(params,{guard}));
  run.status='cancelled';const next=await f.svc.accept(params,{guard});
  assert.notEqual(next.taskId,old.taskId);assert.equal(f.sends.length,2);
  f.finish(old,'late');f.finish(next,'current');await f.tick();
  assert.equal(f.comments.length,0);assert.equal((await f.svc.inspect(f.a)).executionId,next.executionId);
});
