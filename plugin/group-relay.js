// Group tools belong to normal Cindy tasks. Only a correlated native tool
// invocation and its successful result count as evidence; assistant prose does not.
function createGroupRelay(host) {

  function unpack(value) {
    if (typeof value === 'string') {
      try {
        value = JSON.parse(value);
      } catch {
        return null;
      }
    }
    if (!value || typeof value !== 'object' || value.isError) return null;
    if (value.structuredContent) return unpack(value.structuredContent);
    if (Array.isArray(value.content)) {
      const block = value.content.find((item) => item.type === 'text');
      return block ? unpack(block.text) : null;
    }
    return value;
  }

  function sameArgs(actual, expected) {
    if (!actual || Object.keys(actual).length !== Object.keys(expected).length) return false;
    return Object.keys(expected).every((key) => actual[key] === expected[key]);
  }


  async function evidence(ticket, operation, argsMatch, resultMatch) {
    if (!ticket.taskId) return { state: 'unconfirmed' };
    const calls = new Set(),
      cursors = new Set();
    let cursor,
      latest,
      rejected = false;
    do {
      const response = await host.host.call('cindy_helper', 'get_chat_history', {
        session_ids: [ticket.taskId],
        roles: ['tool_use', 'tool_result'],
        order: 'asc',
        limit: 40,
        ...(ticket.from ? { from: ticket.from } : {}),
        ...(ticket.to ? { to: ticket.to } : {}),
        include_rewound: false,
        include_full_history: false,
        ...(cursor ? { cursor } : {})
      });
      const page = unpack(response);
      if (!page || !Array.isArray(page.messages)) throw Error('Cindy 未提供该群聊操作的可核对工具记录。');
      for (const row of page.messages) {
        if (
          row.sessionId !== ticket.taskId ||
          !row.toolUseId ||
          (ticket.toolUseId && row.toolUseId !== ticket.toolUseId)
        )
          continue;
        if (row.role === 'tool_use') {
          const call = row.content;
          if (
            ['mcp:cindy_helper:call_tool', 'mcp__cindy_helper__call_tool'].includes(call?.toolName) &&
            call.input?.name === operation &&
            (await argsMatch(call.input.args ?? {}))
          )
            calls.add(row.toolUseId);
        } else if (row.role === 'tool_result' && calls.has(row.toolUseId)) {
          const result = unpack(row.content);
          if (result?.ok === true && resultMatch(result)) {
            latest = { state: 'verified', result, toolUseId: row.toolUseId };
            if (!ticket.latest) return latest;
          }
          if (result?.ok === false) rejected = true;
        }
      }
      cursor = page.nextCursor;
      if (cursors.has(cursor)) break;
      cursors.add(cursor);
    } while (cursor);
    if (latest) return latest;
    if (rejected) return { state: 'rejected' };
    if (!ticket.runId) return { state: 'unconfirmed' };
    const run = await host.tasks.getRun({ runId: ticket.runId });
    if (run?.taskId !== ticket.taskId || run.runId !== ticket.runId) return { state: 'unconfirmed' };
    return {
      state: ['completed', 'failed', 'interrupted', 'cancelled'].includes(run.status)
        ? 'unconfirmed'
        : 'pending'
    };
  }
  return { evidence, sameArgs };
}

if (typeof module !== 'undefined') module.exports = { createGroupRelay };
