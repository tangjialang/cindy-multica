function createGroupDelivery({ storage, durable, live, displayAccount, requireWorkspace, worker, relay, fingerprint, newId, now = Date.now }) {
  const prefix = 'multica-bridge.group-batch.';
  const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
  const ttl = 15 * 60 * 1000;
  const operations = new Map(),
    drafts = new Map();
  const records = new Map(),
    byIssue = new Map();
  const readKey = (ws, id) => ws + ':' + id;
  function fail(message) {
    throw Object.assign(new Error(message), { code: 'MULTICA_GROUP_REQUEST' });
  }
  function valid(id) {
    if (typeof id !== 'string' || !uuid.test(id)) fail('无效的工作区、群聊或工单标识。');
    return id.toLowerCase();
  }
  async function put(record) {
    if (durable) await durable.write('batches',record.id,record);
    storage.setItem(prefix + record.id, JSON.stringify(record));
    records.set(record.id, record);
    for (const item of record.issues) byIssue.set(readKey(record.workspaceId, item.id), record.id);
  }
  async function restore() {
    if (!durable) return;
    for (const record of await durable.loadBatches()) {
      valid(record.id);valid(record.workspaceId);
      if(!Array.isArray(record.issues))fail('本机群聊派单记录无效。');
      records.set(record.id,record);
      for (const item of record.issues) byIssue.set(readKey(record.workspaceId,valid(item.id)),record.id);
    }
  }
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(prefix)) continue;
    const record = JSON.parse(storage.getItem(key));
    if (key !== prefix + valid(record.id) || !Array.isArray(record.issues)) fail('本机群聊派单记录无效。');
    records.set(record.id, record);
    for (const item of record.issues)
      byIssue.set(readKey(valid(record.workspaceId), valid(item.id)), record.id);
  }
  function expire() {
    for (const map of [operations, drafts]) for (const [k, v] of map) if (now() - v.time > ttl) map.delete(k);
  }
  function memberOf(route) {
    return records.get(byIssue.get(readKey(route.workspaceId, route.issueId)));
  }
  function publicRecord(record, issueId) {
    const written = record.results?.[issueId];
    return {
      mode: 'group',
      batchId: record.id,
      groupName: record.groupName,
      recipientProblem: record.recipientProblem,
      count: record.issues.length,
      outcome: written?.commentId ? 'group_result_written' : record.state,
      rootMessageId: record.root,
      commentId: written?.commentId,
      deliveryTaskId: record.ticket?.taskId,
      directReplies: record.transport === 'cli'
    };
  }
  async function checkScope(ws, account, readOnly = false, _boardProfile) {
    await requireWorkspace(ws,false,_boardProfile);
    const current = readOnly && displayAccount ? await displayAccount(false,_boardProfile) : await worker('dispatchAccount', {_boardProfile});
    if (account && current !== account) fail('Multica 账号已变更，请切回原账号。');
    return current;
  }
  const pendingDirectories = new Map();
  function directory({ workspaceId, fresh = false, _boardProfile }) {
    const ws = valid(workspaceId);
    const scope = JSON.stringify([ws,_boardProfile]);
    if (pendingDirectories.has(scope)) return pendingDirectories.get(scope);
    const read = (async () => {
      await requireWorkspace(ws,false,_boardProfile);
      const cli = await live?.directory({fresh});
      if (!cli?.configured) return {groups:[], source:'unconfigured'};
      const accountId = displayAccount ? await displayAccount(fresh,_boardProfile) : await worker('dispatchAccount', {_boardProfile});
      return {...cli, accountId, source:'cli'};
    })().finally(() => pendingDirectories.delete(scope));
    pendingDirectories.set(scope, read);
    return read;
  }

  async function readStatus({ token, viewId, workspaceId }) {
    expire();
    const entry = operations.get(token);
    if (!entry || entry.viewId !== viewId || (viewId && entry.workspaceId !== workspaceId)) fail('本次话题读取已过期，请重新读取。');
    await checkScope(entry.workspaceId, entry.accountId, true,entry._boardProfile);
    if (entry.verified) return entry.verified;
    const got = entry.liveResult ? {state:'verified',result:entry.liveResult} : await relay.evidence(
      entry.ticket,
      'read_group_messages',
      (a) => relay.sameArgs(a, entry.args),
      (r) =>
        r.group_id === entry.groupId &&
        r.mode === 'thread' &&
        r.thread_root_id === entry.root &&
        Array.isArray(r.messages)
    );
    if (got.state !== 'verified') return { state: got.state };
    const marker = '[' + entry.identifier + ']';
    const otherMarkers = records.get(entry.batchId).issues.filter((i) => i.id !== entry.issueId)
      .map((i) => '[' + i.identifier + ']');
    entry.verified = {
      state: 'verified',
      replies: got.result.messages
        .filter(
          (m) =>
            uuid.test(m.id) &&
            !m.deleted &&
            m.id !== entry.root &&
            m.thread_root_id === entry.root &&
            m.group_id === entry.groupId &&
            typeof m.text === 'string' &&
            m.text.trimStart().startsWith(marker) &&
            !m.text.split(/\r?\n/).some((line) => otherMarkers.some((other) => line.trimStart().startsWith(other)))
        )
        .map((m) => ({
          id: m.id,
          text: m.text.trimStart().slice(marker.length).trim(),
          author: m.author_name || '群成员'
        }))
        .filter((m) => m.text)
    };
    return entry.verified;
  }

  function draftIssueIds(ids) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 20) fail('每次请选择 1 至 20 条工单。');
    const unique = new Set(ids.map(valid));
    if (unique.size !== ids.length) fail('工单清单内有重复项。');
    return [...unique];
  }
  async function preview({ workspaceId, issueIds, groupId, groupName, viewId, _boardProfile }) {
    expire();
    const ids = draftIssueIds(issueIds);
    workspaceId = valid(workspaceId);
    if (groupName !== undefined && (groupId !== undefined || typeof groupName !== 'string' || !groupName.trim() ||
        groupName.length > 200 || /[\x00-\x1f\x7f]/.test(groupName))) fail('请填写唯一的完整群名。');
    if (groupName === undefined) groupId = valid(groupId);
    const catalog = await directory({workspaceId,_boardProfile});
    if (catalog.source !== 'cli') fail('此电脑没有可直接收发的群聊服务。');
    const [workspaces,issues] = await Promise.all([
      worker('boardWorkspaces', {_boardProfile}), worker('boardGroupTitles',{workspaceId,issueIds:ids,_boardProfile})
    ]);
    await checkScope(workspaceId, catalog.accountId, true,_boardProfile);
    let group = catalog.groups.find(g => g.id === groupId);
    if (groupName !== undefined) {
      const exact = groupName.trim();
      const matches = catalog.groups.filter(g => g.name === exact);
      if (matches.length !== 1) fail('请从群目录中选择唯一的目标群。');
      group = await live.resolve({group:exact});
      if (group.self !== catalog.self || group.name !== exact || group.id !== matches[0].id) fail('群聊账号或目标已变化，请刷新。');
    }
    if (!group) fail('目标群不在当前目录中，请刷新或按完整群名核对。');
    groupId=group.id;
    const ws = workspaces.find((w) => w.id === workspaceId);
    if (!ws?.issuePrefix || !/^https?:\/\//.test(ws.issuePrefix)) fail('未能核对工作区链接。');
    if (!Array.isArray(issues) || issues.length!==ids.length || issues.some((r,i)=>r.id!==ids[i])) fail('所选工单与读取结果不匹配。');
    const clean = (s) =>
      String(s)
        .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
        .replace(/([\\[\]()*_!<>#@])/g, '\\$1');
    const lines = issues.map(
      (item, index) =>
        index +
        1 +
        '. ' +
        clean(item.identifier) +
        ' · ' +
        clean(item.title) +
        '\n   ' + ws.issuePrefix + item.id
    );
    const text =
      'Multica 工单（' +
      issues.length +
      ' 项）\n\n' +
      lines.join('\n\n') +
      '\n\n请在这条消息的话题中回复。要回写的结果请以 [工单编号] 开头，每条回复对应一项工单。';
    if (text.length > 8000) fail('这条群消息超过 8000 字符，请减少工单数量。');
    const token = newId();
    drafts.set(token, {
      viewId, _boardProfile,
      time: now(),
      workspaceId,
      accountId: catalog.accountId,
      self: catalog.self,
      transport: 'cli',
      groupId,
      groupName: group.name,
      titles: issues.map(i => i.title),
      issues: issues.map(({ id, identifier }) => ({ id, identifier })),
      text,
      hash: await fingerprint(text)
    });
    return { token, groupName: group.name, text, count: issues.length, resolveOnSend: !group.id };
  }
  function draftFor(token) {
    expire();
    const draft = drafts.get(token);
    if (!draft) fail('预览已过期，请重新预览。');
    return draft;
  }
  function covered(draft) {
    const existing = new Set(
      draft.issues.map((i) => byIssue.get(readKey(draft.workspaceId, i.id))).filter(Boolean)
    );
    if (!existing.size) return null;
    const record = records.get([...existing][0]);
    if (
      existing.size !== 1 ||
      (draft.groupId ? record.groupId !== draft.groupId : record.groupName !== draft.groupName) ||
      record.issues.length !== draft.issues.length ||
      !draft.issues.every((i) => record.issues.some((r) => r.id === i.id))
    )
      fail('部分工单已有其他承接批次，请移除后再提交。');
    return record;
  }
  async function send(draft, retry = false, guard) {
    await checkScope(draft.workspaceId, draft.accountId,false,draft._boardProfile);
    let record = covered(draft);
    if (record) {
      if ((record._boardProfile && record._boardProfile !== draft._boardProfile) || record.accountId !== draft.accountId || (record.self && draft.self && record.self !== draft.self) ||
          (record.transport || 'native') !== draft.transport)
        fail('请使用原派单账号核对本批次。');
      const current = await status({ workspaceId: record.workspaceId, batchId: record.id, _boardProfile:draft._boardProfile });
      if (!retry || record.root || current.outcome === 'group_pending') return current;
      if (current.recipientProblem) fail('请先核实原群的身份和可用状态。');
      if (!record.groupId) fail('尚未取得原群的唯一标识，请先核对原派单任务。');
      if (record.hash !== draft.hash) fail('工单内容已变化，无法按原文重试；请先核对原群消息。');
      record.state = 'group_pending';
    } else {
      record = {
        id: newId(),
        workspaceId: draft.workspaceId,
        accountId: draft.accountId,
        _boardProfile:draft._boardProfile,
        self: draft.self,
        groupId: draft.groupId,
        groupName: draft.groupName,
        transport: draft.transport,
        selector: draft.groupId || draft.groupName,
        issues: draft.issues,
        hash: draft.hash,
        time: now(),
        state: 'group_pending',
        ticket: null,
        results: {}
      };
    }
    if (guard) {
      await guard.verify();
      const rows = await worker('boardGroupTitles', {_boardProfile:draft._boardProfile,workspaceId:draft.workspaceId,issueIds:draft.issues.map(i=>i.id),fresh:true});
      if (rows.length !== draft.issues.length || rows.some((row,i)=>row.id !== draft.issues[i].id || row.title !== draft.titles[i] || row.identifier !== draft.issues[i].identifier)) fail('工单已变化，请重新预览。');
      guard.current();
    }
    await put(record);
    try {
      guard?.current();
      const receipt = await live.send({group:record.groupId,name:record.groupName,self:record.self,text:draft.text,key:record.id});
      record.root=valid(receipt.messageId);
      record.state='group_delivered';
      await put(record);
    } catch {
      record.state = 'group_unconfirmed';
      await put(record);
    }
    return publicRecord(record);
  }
  async function status({ batchId, workspaceId, _boardProfile }) {
    const record = records.get(valid(batchId));
    if (!record || record.workspaceId !== valid(workspaceId)) fail('找不到此工作区的派单批次。');
    if (record._boardProfile && record._boardProfile !== _boardProfile) fail('请切回派单时使用的团队实例。');
    await requireWorkspace(record.workspaceId,false,_boardProfile);
    const owner=displayAccount ? await displayAccount(false,_boardProfile) : await worker('dispatchAccount',{_boardProfile});
    if(owner!==record.accountId)fail('Multica 账号已变更，请切回原账号。');
    if (!record.root && record.transport==='cli') return {...publicRecord(record),outcome:'group_unconfirmed'};
    if (!record.root) {
      const selector=record.selector || record.groupId;
      // An explicitly typed group name goes through the native exact-name resolver.
      // Bind its cloud ID and actor before accepting a send result, including on retry.
      if (record.selector && !record.resolved) {
        const found=await relay.evidence({...record.ticket, latest:true},'get_group',a=>relay.sameArgs(a,{group_id:selector}),
          r=>uuid.test(r.group_id) && uuid.test(r.self_actor_id) && typeof r.name==='string' && Array.isArray(r.members));
        if (found.state!=='verified') {
          return updateDelivery(record, found.state);
        }
        const recipient=found.result;
        let problem;
        if (recipient.archived) problem='archived';
        else if (recipient.name!==record.groupName || (record.groupId && record.groupId!==recipient.group_id) ||
                 (record.self && record.self!==recipient.self_actor_id) || !recipient.members.some(m=>m.actor_id===recipient.self_actor_id)) {
          problem='identity_changed';
        }
        if (problem) {
          if (record.recipientProblem!==problem || record.state!=='group_unconfirmed') {
            record.recipientProblem=problem;
            record.state='group_unconfirmed';
            await put(record);
          }
          return publicRecord(record);
        }
        delete record.recipientProblem;
        record.groupId=found.result.group_id;record.self=found.result.self_actor_id;record.resolved=true;await put(record);
      }
      const got = await relay.evidence(
        record.ticket,
        'send_group_message',
        async (args) =>
          Object.keys(args).length === 3 &&
          args.group_id === record.groupId &&
          args.idempotency_key === record.id &&
          typeof args.text === 'string' &&
          (await fingerprint(args.text)) === record.hash,
        (r) => r.group_id === record.groupId && uuid.test(r.message_id) && r.author_actor_id === record.self
      );
      if (!record.root) {
        if (got.state === 'verified') {
          record.root = got.result.message_id;
          record.state = 'group_delivered';
        } else return updateDelivery(record, got.state);
        await put(record);
      }
    }
    return publicRecord(record);
  }
  async function updateDelivery(record, state) {
    const next = {pending:'group_pending', rejected:'group_rejected', unconfirmed:'group_unconfirmed'}[state];
    if (next && record.state !== next) {
      record.state = next;
      await put(record);
    }
    return publicRecord(record);
  }
  async function replies(route, sourceSessionId) {
    if (sourceSessionId !== undefined && (typeof sourceSessionId !== 'string' || !/^[a-zA-Z0-9-]{1,128}$/.test(sourceSessionId))) fail('请提供当前对话的有效标识。');
    const record = memberOf(route),
      item = record?.issues.find((i) => i.id === route.issueId);
    if (record && !record.root) await status({...route, batchId:record.id});
    if (!record?.root || !item) fail('请先核实原群消息回执。');
    if (record._boardProfile && record._boardProfile !== route._boardProfile) fail('请切回派单时使用的团队实例。');
    await checkScope(record.workspaceId, record.accountId,false,route._boardProfile);
    expire();
    const token = newId();
    const entry = {
      viewId:route.viewId, _boardProfile:route._boardProfile,
      time: now(),
      workspaceId: record.workspaceId,
      accountId: record.accountId,
      kind: 'read_group_messages',
      args: { group_id: record.groupId, thread_root_id: record.root, limit: 20 },
      batchId: record.id,
      issueId: item.id,
      identifier: item.identifier,
      groupId: record.groupId,
      root: record.root,
      ticket: sourceSessionId ? {taskId:sourceSessionId, from:new Date(now() - 5*60000).toISOString(), latest:true} : null
    };
    if (!sourceSessionId) {
      if (record.transport !== 'cli') fail('在当前 Cindy 对话读取原群话题，再选择回复写回本单。');
      entry.liveResult = await live.replies({group:record.groupId,name:record.groupName,self:record.self,root:record.root});
    }
    operations.set(token, entry);
    return { token, state: 'pending' };
  }
  async function writeReply({ workspaceId, issueId, token, replyId, viewId, _boardProfile }, guard) {
    expire();
    const record = memberOf({ workspaceId, issueId }),
      entry = operations.get(token);
    if (
      !record ||
      !entry?.verified || entry.viewId !== viewId || entry._boardProfile !== _boardProfile ||
      entry.kind !== 'read_group_messages' ||
      entry.batchId !== record.id ||
      entry.issueId !== issueId ||
      entry.root !== record.root
    )
      fail('请重新读取该工单的群话题。');
    const chosen = entry.verified.replies.find((m) => m.id === valid(replyId));
    if (!chosen) fail('请选择以本工单编号标记的回复。');
    await checkScope(workspaceId, record.accountId,false,_boardProfile);
    const hash = await fingerprint(chosen.text),
      prior = record.results[issueId];
    if (prior && (prior.id !== replyId || prior.hash !== hash)) fail('已有结果正在写回，请核对原回复。');
    if (!prior?.commentId) {
      record.results[issueId] = { id: replyId, hash };
      await put(record);
      guard?.current();
      const result = await worker('add_issue_comment', {
        _boardProfile,
        workspaceId,
        issue: issueId,
        text: chosen.text,
        requestId: 'group-' + record.id + '-' + replyId
      });
      if (!result?.confirmed || !uuid.test(result.commentId))
        fail('评论未确认，请核对原任务后用同一回复重试。');
      record.results[issueId].commentId = result.commentId;
      await put(record);
    }
    return publicRecord(record, issueId);
  }
  return {
    displayAccount,
    restore,
    directory,
    readStatus,
    preview,
    draftFor,
    memberOf,
    covered,
    send,
    status,
    publicRecord,
    replies,
    writeReply
  };
}

if (typeof module !== 'undefined') module.exports = { createGroupDelivery };
