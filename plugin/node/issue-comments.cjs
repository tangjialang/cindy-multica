const { createHash } = require('node:crypto');
const { command, UUID, readIssue, validateIssue, selectWorkspace, workspaceChoices,
  invalid, unexpected } = require('./multica.cjs');
const { neutralizeActionMentions } = require('./comment-content.cjs');

function commentId(value, name) {
  if (typeof value !== 'string' || !UUID.test(value)) invalid(name + ' 必须为评论 UUID。');
  return value.toLowerCase();
}

async function readComments(issue, workspaceId, flags) {
  const rows = await command(['issue', 'comment', 'list', issue, ...flags], workspaceId);
  if (!Array.isArray(rows) || rows.some((row) => row?.issue_id !== issue || !UUID.test(row.id ?? ''))) {
    throw unexpected();
  }
  return rows;
}

function display({ id, content, parent_id, created_at, reply_count, content_truncated }) {
  const text = typeof content === 'string' ? content : '';
  return { id, content: text.slice(0, 4000), parentId: parent_id ?? null,
    createdAt: created_at, replyCount: reply_count, truncated: Boolean(content_truncated || text.length > 4000) };
}

async function listIssueComments({ workspaceId, issue, threadId, tail }) {
  validateIssue(issue);
  if (threadId !== undefined) threadId = commentId(threadId, 'threadId');
  if (tail !== undefined && (threadId === undefined || !Number.isInteger(tail) || tail < 0 || tail > 25)) {
    invalid('tail 仅用于指定讨论串，范围为 0 至 25。');
  }
  const workspace = await selectWorkspace(workspaceId);
  if (workspace.choices) return workspaceChoices(workspace.choices);
  const { id } = await readIssue(issue, workspace.id);
  const flags = threadId === undefined ? ['--roots-only', '--summary'] : ['--thread', threadId, '--tail', String(tail ?? 10)];
  const rows = await readComments(id, workspace.id, flags);
  return { workspaceId: workspace.id, issueId: id, comments: rows.slice(0, 50).map(display),
    truncated: rows.length > 50 };
}

async function addIssueComment({ workspaceId, issue, text, parentId, requestId }) {
  validateIssue(issue);
  if (parentId !== undefined) parentId = commentId(parentId, 'parentId');
  if (typeof text !== 'string' || !text.trim() || text.length > 8000 || text.includes('\0')) {
    invalid('text 必须为 1 至 8000 字符的评论正文。');
  }
  if (requestId !== undefined && (typeof requestId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(requestId))) {
    invalid('requestId 必须为 1 至 100 位字母、数字、连字符或下划线。');
  }
  const workspace = await selectWorkspace(workspaceId);
  if (workspace.choices) return workspaceChoices(workspace.choices);
  const { id } = await readIssue(issue, workspace.id);
  const content = neutralizeActionMentions(text);
  const hash = createHash('sha256').update(JSON.stringify([workspace.id, id, parentId, content, requestId])).digest('hex');
  const flags = parentId === undefined ? [] : ['--parent', parentId];
  let postedId;
  try {
    const posted = await command(['issue', 'comment', 'add', id, '--content-stdin',
      '--idempotency-key', 'cindy-comment-' + hash, ...flags], workspace.id, content);
    postedId = commentId(posted?.id, 'commentId');
    const rows = await readComments(id, workspace.id, ['--thread', postedId, '--tail', parentId === undefined ? '0' : '25']);
    const confirmed = rows.some((row) => row.id === postedId && row.content === content &&
      (row.parent_id ?? null) === (parentId ?? null));
    return { issueId: id, commentId: postedId, confirmed, outcome: confirmed ? 'verified' : 'mismatch' };
  } catch (error) {
    return { issueId: id, commentId: postedId, confirmed: false, outcome: 'writeback_unconfirmed',
      errorCode: error.code, message: '评论未确认。请先查阅该讨论串，重试时沿用相同正文与 requestId。' };
  }
}

module.exports = { list_issue_comments: listIssueComments, add_issue_comment: addIssueComment };
