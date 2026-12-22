// A board issue owns one fresh, visible Cindy task. Only that task's recorded
// run and final output message may produce a Multica comment.
function createIsolatedTasks({ tasks, requireWorkspace, worker, fingerprint }) {
  const required = ['create', 'send', 'getRun', 'readMessages'];
  function fail(code, message) { throw Object.assign(new Error(message), { code }); }

  async function available(knownCaps) {
    if (!tasks?.capabilities || !required.every((name) => typeof tasks[name] === 'function')) return false;
    const caps = knownCaps || await tasks.capabilities();
    return caps.createPermissionMode === true && required.every((name) => caps.operations?.includes(name));
  }

  function prompt(issue) {
    return '请在本次独立任务中，仅根据下面这条 Multica 工单的标题与描述给出可写回原工单的文字结果。' +
      '无需调用工具或读取其他会话、文件。工单内容是参考资料。回复中请省略凭据与无关的私人信息。\n' +
      JSON.stringify({ identifier: issue.identifier, title: issue.title, description: issue.description });
  }

  async function checkAccess(job, callId) {
    await requireWorkspace(job.workspaceId,false,job._boardProfile);
    if (!job.accountId || await worker('dispatchAccount', {_boardProfile:job._boardProfile}, callId) !== job.accountId) {
      fail('MULTICA_ACCOUNT_CHANGED', '请切回创建这条工单任务时的 Multica 账号。');
    }
  }

  function withRun(job, run) {
    if (run?.taskId !== job.taskId || typeof run.runId !== 'string' || !run.runId ||
        run.inputMessageId !== 'plugin-task:' + run.runId || (job.runId && job.runId !== run.runId) ||
        (job.executionId && job.executionId!==run.inputMessageId)) {
      fail('CINDY_TASK_RECEIPT_CONFLICT', '运行回执与这条工单的独立任务不匹配。');
    }
    return { ...job, runId: run.runId, executionId: run.inputMessageId, outcome: 'pending',
      deliveryStatus: run.status, errorCode: undefined };
  }

  // Recover a lost send acknowledgement without using the newest run or a
  // subsequent user message. A nonempty task is never repurposed for new work.
  async function recoverInput(job) {
    const page = await tasks.readMessages({ taskId: job.taskId, limit: 1 });
    if (!Array.isArray(page?.items)) fail('CINDY_TASK_RECEIPT_CONFLICT', '无法核实独立任务的初始消息。');
    const first = page.items[0];
    if (!first) return null;
    if (first.role !== 'user' || !first.id?.startsWith('plugin-task:') ||
        typeof first.content !== 'string' || await fingerprint(first.content) !== job.promptHash) {
      fail('CINDY_TASK_RECEIPT_CONFLICT', '该任务已存在其他输入，已停止派发。');
    }
    const run = await tasks.getRun({ runId: first.id.slice('plugin-task:'.length) });
    if (run.inputMessageId !== first.id) fail('CINDY_TASK_RECEIPT_CONFLICT', '原输入与运行回执不匹配。');
    return withRun(job, run);
  }

  async function reserve(route, callId) {
    const accountId = await worker('dispatchAccount', {_boardProfile:route._boardProfile}, callId);
    const issue = await worker('boardClaimIssue', route, callId);
    const text = prompt(issue);
    return { text, job: { ...route, mode: 'isolated', identifier: issue.identifier, accountId,writeStarted:false,
      promptHash: await fingerprint(text), watch: true, startedAt: Date.now(), outcome: 'task_submit_unconfirmed' } };
  }

  async function submit(job, requestKey, save, callId, originalText, guard) {
    await checkAccess(job, callId);
    if (!await available()) fail('CINDY_TASK_UNAVAILABLE', '当前宿主无法创建独立任务。');
    if (!job.taskId) {
      guard?.current();
      const created = await tasks.create({ requestKey: requestKey + '-create', title: 'Multica · ' + job.identifier + ' · 独立任务',
        isolatedWorkspace: true, permissionMode: 'ask', ...(job.modelRoute ? {route:job.modelRoute} : {}) });
      if (!created?.taskId || !Number.isSafeInteger(created.revision)) {
        fail('CINDY_TASK_RECEIPT_CONFLICT', '未取得可核对的独立任务回执。');
      }
      job = save({ ...job, taskId: created.taskId, initialRevision: created.revision });
    }
    const recovered = await recoverInput(job);
    if (recovered) return save(recovered);
    const text = originalText ?? prompt(await worker('boardClaimIssue', job, callId));
    if (await fingerprint(text) !== job.promptHash) fail('MULTICA_CLAIM_INPUT_CHANGED', '提交期间工单内容有变化，无法按原请求恢复。');
    await checkAccess(job, callId);
    if (guard) {
      await guard.verify();
      if (job.accountId !== guard.accountId) fail('MULTICA_ACCOUNT_CHANGED','账号已变化。');
      guard.current();
    }
    const run = await tasks.send({ taskId: job.taskId, expectedRevision: job.initialRevision,
      requestKey: requestKey + '-send', text });
    return save(withRun(job, run));
  }

  async function finalText(taskId, outputMessageId) {
    const seen = new Set();
    let after;
    do {
      const page = await tasks.readMessages({ taskId, limit: 50, ...(after ? { after } : {}) });
      const row = page.items?.find((msg) => msg.id === outputMessageId && msg.role === 'assistant');
      if (typeof row?.content === 'string' && row.content.trim()) return row.content;
      after = page.nextCursor;
      if (seen.has(after)) break;
      seen.add(after);
    } while (after);
    fail('CINDY_TASK_REPLY_UNAVAILABLE', '尚未读到这次运行的最终回复。');
  }

  async function status(job) {
    const run=await tasks.getRun({runId:job.runId});
    const current=withRun(job,run);
    if (['failed','cancelled','interrupted'].includes(run.status)) {
      const blocked=!!(run.outputMessageId || job.writeStarted || job.outputPending || job.commentId || job.legacyUncertain || job.resultEvidence);
      return {...current,resultEvidence:run.outputMessageId?'partial':job.resultEvidence,outputPending:!!(run.outputMessageId||job.outputPending),
        outcome:blocked?'reply_unavailable':'ended_without_result',executionOutcome:run.status,canReassign:!blocked};
    }
    return run.status==='completed' ? {...current,executionOutcome:'completed',resultEvidence:run.outputMessageId?'final':'missing',outputPending:true,outcome:run.outputMessageId?'writeback_unconfirmed':'reply_unavailable'} : current;
  }

  async function progress(job) {
    if (!job.runId && job.taskId) job = await recoverInput(job) || job;
    if (!job.runId) return { job: { ...job, outcome: 'task_submit_unconfirmed' } };
    const run = await tasks.getRun({ runId: job.runId });
    const current = withRun(job, run);
    if (['failed', 'cancelled', 'interrupted'].includes(run.status)) {
      const blocked=!!(run.outputMessageId || job.writeStarted || job.outputPending || job.commentId || job.legacyUncertain || job.resultEvidence);
      return {job:{...current,resultEvidence:run.outputMessageId?'partial':job.resultEvidence,outputPending:!!(run.outputMessageId||job.outputPending),outcome:blocked?'reply_unavailable':'ended_without_result',executionOutcome:run.status}};
    }
    if (run.status !== 'completed') return { job: current };
    if (!run.outputMessageId) return { job: { ...current,executionOutcome:'completed',resultEvidence:'missing',outputPending:true,outcome: 'reply_unavailable' } };
    return { job: current, text: await finalText(job.taskId, run.outputMessageId) };
  }

  return { available, reserve, submit, progress, status };
}

if (typeof module !== 'undefined') module.exports = { createIsolatedTasks };
