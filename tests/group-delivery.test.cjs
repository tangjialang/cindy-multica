const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomUUID } = require('node:crypto');
const { createGroupDelivery } = require('../plugin/group-delivery.js');
const { createGroupRelay } = require('../plugin/group-relay.js');
const { createClaims } = require('../plugin/claim-service.js');
const { createGroupStore } = require('../plugin/group-store.js');

const digest = async (value) => createHash('sha256').update(value).digest('hex');
function memory() {
  const values = new Map();
  return {
    get length() {
      return values.size;
    },
    key: (i) => [...values.keys()][i],
    getItem: (key) => values.get(key) ?? null,
    setItem: (k, v) => values.set(k, v),
    removeItem: (k) => values.delete(k)
  };
}

function setup(durable) {
  const workspaceId = randomUUID(),
    groupId = randomUUID(),
    self = randomUUID(),
    root = randomUUID();
  const issueIds = [randomUUID(), randomUUID()],
    sent = [],
    posts = [],
    storage = memory();
  const titles = new Map(
    issueIds.map((id, i) => [id, { id, identifier: 'EX-' + (i + 1), title: '工单标题 ' + (i + 1) }])
  );
  const group = { group_id: groupId, name: '样例群' };
  const state = { authority: true, account: 'one', receipt: 'verified', messages: [], oldReceipt: false };
  let millis = 1000;
  const results = new Map();
  const worker = async (method, args) => {
    if (method === 'dispatchAccount') return state.account;
    if (method === 'boardWorkspaces') return [{ id: workspaceId, slug: 'example',issuePrefix:'https://example.org/example/issues/' }];
    if (method === 'boardGroupTitles') return args.issueIds.map(id => titles.get(id));
    if (method === 'add_issue_comment') {
      posts.push(args);
      return { confirmed: true, commentId: randomUUID() };
    }
    throw Error('Unexpected ' + method);
  };
  const relay = {
    sameArgs: (a, b) => JSON.stringify(a) === JSON.stringify(b),
    ended: async () => true,
    launch: async (kind, args, ticket, save) => {
      ticket.taskId ??= randomUUID();
      ticket.runId = randomUUID();
      save();
      let result;
      if (kind === 'list_groups') assert.fail('Opening the directory must never launch a task');
      if (kind === 'send_group_message') {
        sent.push({ ...args, group_id:groupId });
        result = { ok: true, group_id: groupId, author_actor_id: self, message_id: root };
      } else {
        result = {
          ok: true,
          group_id: groupId,
          mode: 'thread',
          thread_root_id: root,
          messages: state.messages
        };
      }
      results.set(ticket.operationKey || ticket.key, { kind, args:kind==='send_group_message'?sent.at(-1):args, result,
        selector:args.group_id });
    },
    evidence: async (ticket, kind, verifyArgs, verifyResult) => {
      if (kind === 'list_groups') {
        const result = { ok: true, self_actor_id: self, groups: state.groups || [group] };
        assert.ok(await verifyArgs({}));
        assert.ok(verifyResult(result));
        return { state: 'verified', result, toolUseId: 'native-read' };
      }
      const e = results.get(ticket.operationKey || ticket.key);
      if (kind === 'get_group') {
        const result = {name:group.name,group_id:groupId,self_actor_id:self,members:[{actor_id:self}],...state.resolution};
        const matches = await verifyArgs({group_id:e.selector}) && verifyResult(result);
        return matches ? {state:'verified',result} : {state:'unconfirmed'};
      }
      assert.equal(e.kind, kind);
      assert.equal(await verifyArgs(e.args), true);
      if (!verifyResult({...e.result, ...state.receiptOverrides})) return {state:'unconfirmed'};
      return { state: kind === 'send_group_message' ? state.receipt : 'verified', result: e.result };
    }
  };
  const requireWorkspace = async (id) => {
    if (id !== workspaceId || !state.authority) throw Error('workspace unavailable');
  };
  const direct = {
    directory:async()=>({configured:true,self,groups:(state.groups || [group]).map(g=>({id:g.group_id,name:g.name}))}),
    resolve:async()=>({id:groupId,name:group.name,self}),
    send:async args=>{
      sent.push({group_id:args.group,text:args.text,idempotency_key:args.key});
      if(state.receipt!=='verified')throw Error('uncertain');
      return {messageId:root};
    },
    replies:async()=>({group_id:groupId,thread_root_id:root,mode:'thread',messages:state.messages})
  };
  async function seedLegacy() {
    const id=randomUUID(),key='legacy',text='旧版本确认的原文';
    const record={id,workspaceId,accountId:state.account,self,groupId,groupName:group.name,selector:groupId,
      transport:'native',hash:await digest(text),state:'group_pending',results:{},issues:issueIds.map(id=>titles.get(id)),
      ticket:{key,taskId:'previous-delivery',runId:'previous-run'}};
    storage.setItem('multica-bridge.group-batch.'+id,JSON.stringify(record));
    results.set(key,{kind:'send_group_message',args:{group_id:groupId,text,idempotency_key:id},selector:groupId,
      result:{ok:true,group_id:groupId,author_actor_id:self,message_id:root}});
    return id;
  }
  function load(live=direct, displayAccount) {
    const groups = createGroupDelivery({
      storage: durable ? memory() : storage,
      durable,
      live,
      displayAccount,
      requireWorkspace,
      worker,
      relay,
      fingerprint: digest,
      newId: randomUUID,
      now: () => millis
    });
    return createClaims({
      storage,
      worker,
      requireWorkspace,
      groups,
      host: { targets: { get: async () => ({ found: state.oldReceipt }) } }
    });
  }
  async function prepare(claims, ids = issueIds, dest = groupId) {
    assert.equal((await claims.groups.directory({ workspaceId })).groups.length, 1);
    return claims.groups.preview({ workspaceId, issueIds: ids, groupId: dest });
  }
  return {
    load,
    prepare,
    seedLegacy,
    workspaceId,
    groupId,
    self,
    root,
    issueIds,
    sent,
    posts,
    state,
    titles,
    expire: () => {
      millis += 16 * 60 * 1000;
    }
  };
}

test('an old group preview cannot be reused from another view or workspace', async () => {
  const f=setup(), c=f.load(), viewId=randomUUID();
  const route={viewId, workspaceId:f.workspaceId, issueIds:f.issueIds, groupId:f.groupId};
  const draft=await c.previewGroup(route);
  await assert.rejects(c.sendGroup({...route,...draft,viewId:randomUUID()}),{code:'MULTICA_VIEW_CHANGED'});
  await assert.rejects(c.sendGroup({...route,...draft,workspaceId:randomUUID()}),{code:'MULTICA_VIEW_CHANGED'});
  assert.equal(f.sent.length,0);
  await c.sendGroup({...route,...draft},{verify:async()=>{},current(){}});
  assert.equal(f.sent.length,1);
});

test('one confirmed preview sends exactly one combined message to the selected group; repeat and restart reuse it', async () => {
  const f = setup(),
    c = f.load(),
    d = await f.prepare(c);
  assert.equal(d.count, 2);
  assert.equal(f.sent.length, 0);
  assert.match(d.text, /EX-1/);
  assert.match(d.text, /EX-2/);
  const [a, b] = await Promise.all([c.sendGroup(d), c.sendGroup(d)]);
  assert.equal(a.batchId, b.batchId);
  assert.equal(f.sent.length, 1);
  const s = await c.groups.status({ batchId: a.batchId, workspaceId: f.workspaceId });
  assert.equal(s.rootMessageId, f.root);
  assert.deepEqual(f.sent[0], { group_id: f.groupId, text: d.text, idempotency_key: a.batchId });
  const restored = f.load();
  for (const id of f.issueIds) {
    const v = await restored.inspect({ workspaceId: f.workspaceId, issueId: id });
    assert.equal(v.mode, 'group');
    assert.equal(v.rootMessageId, f.root);
  }
  await assert.rejects(
    restored.accept({ workspaceId: f.workspaceId, issueId: f.issueIds[0], mode: 'isolated' }),
    { code: 'CINDY_DELEGATION_TARGET_CONFLICT' }
  );
});

test('private group state persists across new runtime instances without creating a lookup conversation', async () => {
  const files = new Map(),
    host = {
      fs: async (r) => {
        assert.equal(r.root, 'data');
        if (r.op === 'write') {
          files.set(r.path, r.content);
          return { ok: true };
        }
        if (r.op === 'list')
          return {
            ok: true,
            entries: [...files.keys()].filter((k) => k.startsWith(r.path + '/')).map((path) => ({ path }))
          };
        if (!files.has(r.path)) return { ok: false, errorCode: 'NOT_FOUND' };
        return { ok: true, content: files.get(r.path) };
      }
    };
  const first = createGroupStore(host),
    ws = randomUUID(),
    b = randomUUID();
  assert.equal(await first.read('directories', ws), null);
  await first.write('directories', ws, { proof: { taskId: 'verified-owner-scoped-read' } });
  await first.write('batches', b, { id: b, state: 'group_pending' });
  await first.write('batches', b, { id: b, state: 'group_delivered' });
  const next = createGroupStore(host);
  assert.deepEqual(await next.loadBatches(), [{ id: b, state: 'group_delivered' }]);
  assert.equal((await next.read('directories', ws)).proof.taskId, 'verified-owner-scoped-read');
});

test('reloaded group service restores the batch and verified directory with an empty browser store',async()=>{
  const db=new Map();
  const durable={read:async(k,id)=>db.get(k+id)??null, write:async(k,id,v)=>db.set(k+id,JSON.parse(JSON.stringify(v))),
    loadBatches:async()=>[...db].filter(([k])=>k.startsWith('batches')).map(([,v])=>v)};
  const f=setup(durable),first=f.load();await first.groups.restore();const preview=await f.prepare(first);
  const batch=await first.sendGroup(preview);await first.groups.status({workspaceId:f.workspaceId,batchId:batch.batchId});
  const reloaded=f.load();await reloaded.groups.restore();
  assert.equal((await reloaded.groups.directory({workspaceId:f.workspaceId})).groups[0].id,f.groupId);
  const data=await reloaded.inspect({workspaceId:f.workspaceId,issueId:f.issueIds[0]});
  assert.equal(data.rootMessageId,f.root);assert.equal(f.sent.length,1);
});

test('expired previews, guessed groups, account changes and existing claims cannot send', async () => {
  const f = setup(),
    c = f.load();
  await assert.rejects(f.prepare(c, f.issueIds, randomUUID()));
  const d = await f.prepare(c);
  f.state.account = 'other';
  await assert.rejects(c.sendGroup(d));
  f.state.account = 'one';
  f.state.oldReceipt = true;
  await assert.rejects(c.sendGroup(d), { code: 'CINDY_DELEGATION_TARGET_CONFLICT' });
  f.state.oldReceipt = false;
  f.expire();
  await assert.rejects(c.sendGroup(d));
  assert.equal(f.sent.length, 0);
});

test('no connection disables group dispatch; legacy recipient errors remain inspectable without opening a task',async()=>{
  const f=setup(), batchId=await f.seedLegacy(), c=f.load(null);
  const args={workspaceId:f.workspaceId,issueIds:f.issueIds,groupName:'样例群'};
  assert.equal((await c.groups.directory(args)).source,'unconfigured');
  await assert.rejects(c.previewGroup(args),/直接收发/);
  const route={workspaceId:f.workspaceId,batchId};
  f.state.resolution={archived:true};assert.equal((await c.groups.status(route)).recipientProblem,'archived');
  f.state.resolution={name:'同名旧群'};assert.equal((await c.groups.status(route)).recipientProblem,'identity_changed');
  f.state.resolution={};f.state.receiptOverrides={author_actor_id:randomUUID()};
  assert.equal((await c.groups.status(route)).outcome,'group_unconfirmed');
  f.state.receiptOverrides={};assert.equal((await c.groups.status(route)).rootMessageId,f.root);
  await assert.rejects(c.groups.replies({workspaceId:f.workspaceId,issueId:f.issueIds[0]}),/当前 Cindy 对话/);
  assert.equal(f.sent.length,0);
  f.state.groups=[1,2].map(()=>({group_id:randomUUID(),name:'同名'}));
  await assert.rejects(f.load().previewGroup({...args,groupName:'同名'}),/唯一/);
});

test('configured CLI keeps the same destination and request key across uncertain delivery and returns the selected thread reply',async()=>{
  const f=setup(), attempts=[], replyId=randomUUID();
  const group={id:f.groupId,name:'样例群',self:f.self};
  const live={directory:async()=>({configured:true,self:f.self,groups:[group]}),resolve:async()=>group,
    send:async args=>{attempts.push(args);if(attempts.length===1)throw Error('lost reply');return {messageId:f.root};},
    replies:async args=>({group_id:args.group,mode:'thread',thread_root_id:args.root,messages:[{
      group_id:args.group,thread_root_id:args.root,id:replyId,text:'[EX-1] 已确认'}]})};
  const c=f.load(live), route={workspaceId:f.workspaceId,issueId:f.issueIds[0]};
  const draft=await c.previewGroup({workspaceId:f.workspaceId,issueIds:f.issueIds,groupName:group.name});
  assert.equal((await c.sendGroup(draft)).outcome,'group_unconfirmed');
  assert.equal((await c.sendGroup(draft)).outcome,'group_unconfirmed');
  assert.equal((await c.sendGroup({...draft,retry:true})).rootMessageId,f.root);
  assert.deepEqual(attempts[0],attempts[1]);assert.equal(f.sent.length,0);
  const {token}=await c.groups.replies(route);
  assert.equal((await c.groups.readStatus({token})).replies[0].id,replyId);
  await c.writeGroupReply({...route,token,replyId});
  assert.equal(f.posts[0].issue,route.issueId);
});

test('a read-only preview checks the display owner twice and confirmation still verifies the live account', async()=>{
  const f=setup(); let reads=0;
  const c=f.load(undefined,async()=>{reads++;return 'one';});
  const draft=await c.groups.preview({workspaceId:f.workspaceId,issueIds:f.issueIds,groupName:'样例群'});
  assert.equal(reads,2);
  f.state.account='another';
  await assert.rejects(c.sendGroup(draft),/账号/);
  assert.equal(f.sent.length,0);
  let ownerReads=0;
  const changed=f.load(undefined,async()=>++ownerReads===1?'one':'another');
  await assert.rejects(changed.groups.preview({workspaceId:f.workspaceId,issueIds:f.issueIds,groupName:'样例群'}),/账号/);
});

test('explicit retry uses exact original group, body and idempotency key; overlapping batches are rejected', async () => {
  const f = setup(),
    c = f.load(),
    d = await f.prepare(c);
  f.state.receipt = 'unconfirmed';
  const a = await c.sendGroup(d);
  await c.sendGroup(d);
  assert.equal(f.sent.length, 1);
  await c.sendGroup({ ...d, retry: true });
  assert.equal(f.sent.length, 2);
  assert.deepEqual(f.sent[0], f.sent[1]);
  const subset = await f.prepare(c, [f.issueIds[0]]);
  await assert.rejects(c.sendGroup(subset));
  f.titles.get(f.issueIds[0]).title = '新标题';
  const changed = await f.prepare(c);
  await assert.rejects(c.sendGroup({ ...changed, retry: true }));
  f.state.receipt = 'verified';
  await c.sendGroup({...d,retry:true});
  assert.equal(
    (await c.groups.status({ workspaceId: f.workspaceId, batchId: a.batchId })).outcome,
    'group_delivered'
  );
});

test('writeback requires a manually selected reply from the exact group, batch thread and issue marker', async () => {
  const f = setup(),
    c = f.load(),
    d = await f.prepare(c);
  const b = await c.sendGroup(d);
  const route = { workspaceId: f.workspaceId, issueId: f.issueIds[0] };
  await c.groups.status({ ...route, batchId: b.batchId });
  function row(text, extra = {}) {
    return { group_id: f.groupId, thread_root_id: f.root, id: randomUUID(), text, ...extra };
  }
  const good = row('[EX-1] 通过验收');
  f.state.messages = [
    row('[EX-2] 另一条'),
    row('[EX-1] 外群', { group_id: randomUUID() }),
    row('[EX-1] 其他话题', { thread_root_id: randomUUID() }),
    row('[EX-1] 已删除', { deleted: true }),
    row('[EX-1] 第一项\n[EX-2] 另一项结果'),
    row('普通讨论'),
    good
  ];
  const { token } = await c.groups.replies(route);
  const result = await c.groups.readStatus({ token });
  assert.deepEqual(
    result.replies.map((m) => m.id),
    [good.id]
  );
  await assert.rejects(c.writeGroupReply({ ...route, token, replyId: f.state.messages[0].id }));
  await assert.rejects(c.writeGroupReply({ ...route, issueId: f.issueIds[1], token, replyId: good.id }));
  assert.equal(f.posts.length, 0);
  const w = await c.writeGroupReply({ ...route, token, replyId: good.id });
  assert.equal(w.outcome, 'group_result_written');
  await c.writeGroupReply({ ...route, token, replyId: good.id });
  assert.equal(f.posts.length, 1);
  assert.equal(f.posts[0].text, '通过验收');
  assert.equal(f.posts[0].issue, route.issueId);
});

test('host evidence pairs native calls/results across pages, ignores assistant claims, wrong group and mismatched call IDs', async () => {
  const taskId = 'task',
    id = randomUUID(),
    args = { group_id: id, text: '确认的工单清单', idempotency_key: randomUUID() };
  const call = (toolUseId, input = args) => ({
    sessionId: taskId,
    role: 'tool_use',
    toolUseId,
    content: { toolName: 'mcp:cindy_helper:call_tool', input: { name: 'send_group_message', args: input } }
  });
  const result = (toolUseId, group = id) => ({
    sessionId: taskId,
    role: 'tool_result',
    toolUseId,
    content: { ok: true, group_id: group, message_id: randomUUID() }
  });
  let proof = false;
  const relay = createGroupRelay({
    tasks: { getRun: async () => ({ taskId, runId: 'run', status: 'completed' }) },
    host: {
      call: async (_server, _tool, query) => {
        const page = query.cursor
          ? {
              messages: [
                result('bad'),
                result('unknown'),
                result('good', randomUUID()),
                ...(proof ? [result('good')] : [])
              ],
              nextCursor: null
            }
          : {
              messages: [
                { role: 'assistant', sessionId: taskId, content: '已经发送' },
                call('bad', { ...args, text: '改写的内容' }),
                call('good')
              ],
              nextCursor: 'next'
            };
        return { structuredContent: page };
      }
    }
  });
  const check = () =>
    relay.evidence(
      { taskId, runId: 'run' },
      'send_group_message',
      (a) => relay.sameArgs(a, args),
      (r) => r.group_id === id
    );
  assert.equal((await check()).state, 'unconfirmed');
  proof = true;
  assert.equal((await check()).state, 'verified');
});
