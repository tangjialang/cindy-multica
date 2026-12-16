const { command, UUID, readIssue, MulticaError } = require('./multica.cjs');
const { neutralizeActionMentions } = require('./comment-content.cjs');

function requireUUID(value) {
  if (typeof value !== 'string' || !UUID.test(value)) {
    throw new MulticaError('MULTICA_INVALID_ARGUMENT', '工作区、任务和派单标签必须使用完整 UUID。');
  }
  return value.toLowerCase();
}

async function dispatchSignal({ workspaceId, issueId, labelId }) {
  workspaceId = requireUUID(workspaceId);
  issueId = requireUUID(issueId);
  labelId = requireUUID(labelId);
  const issue = await readIssue(issueId, workspaceId, true);
  const labels = await command(['issue', 'label', 'list', issueId], workspaceId);
  if (!Array.isArray(labels)) {
    throw new MulticaError('MULTICA_UNEXPECTED_RESPONSE', '无法识别 Multica 任务标签列表。');
  }
  if (!labels.some((label) => label?.id === labelId)) return { marked: false };
  return { marked: true, identifier: issue.identifier, title: issue.title,
    description: issue.description };
}

async function boardClaimIssue({ workspaceId, issueId }) {
  const { identifier, title, description } = await readIssue(requireUUID(issueId), requireUUID(workspaceId), true);
  return { identifier, title, description };
}

async function dispatchAccount() {
  const profile = await command(['user', 'profile', 'get']);
  return requireUUID(profile?.id);
}

async function writeDispatchResult({ workspaceId, issueId, executionId, text, accountId }) {
  workspaceId = requireUUID(workspaceId);
  issueId = requireUUID(issueId);
  if (typeof executionId !== 'string' || !/^plugin-(target|task):[A-Za-z0-9_-]{1,100}$/.test(executionId) ||
      typeof text !== 'string' || !text.trim() || text.length > 8000) {
    throw new MulticaError('MULTICA_INVALID_ARGUMENT', '缺少有效的委派执行 ID 或结果正文。');
  }
  await readIssue(issueId, workspaceId);
  if (accountId && await dispatchAccount() !== requireUUID(accountId)) {
    throw new MulticaError('MULTICA_ACCOUNT_CHANGED', '请切回承接时使用的 Multica 账号，再核对回写。');
  }
  const content = 'Cindy 伙伴结果\n\n' + neutralizeActionMentions(text);
  const posted = await command(['issue', 'comment', 'add', issueId, '--idempotency-key',
    'cindy-dispatch-' + executionId.replace(':', '-'), '--content-stdin'], workspaceId, content);
  if (!UUID.test(posted?.id ?? '')) {
    throw new MulticaError('MULTICA_WRITEBACK_UNCONFIRMED', '未取得评论 ID。可用原派单配置重新检查。');
  }
  const comments = await command(['issue', 'comment', 'list', issueId, '--thread', posted.id,
    '--tail', '0'], workspaceId);
  if (!Array.isArray(comments) || !comments.some((comment) => comment.id === posted.id &&
      comment.content === content && comment.issue_id === issueId)) {
    throw new MulticaError('MULTICA_WRITEBACK_UNCONFIRMED', '未能从原任务读回结果评论。可用原派单配置重新检查。');
  }
  return { commentId: posted.id };
}

// Legacy writes use a fixed prefix and an execution-derived idempotency key.
// A negative scan is not proof of absence. The user must also review the original conversation and issue.
async function reviewStoppedIssue({workspaceId,issueId,executionId,accountId,startedAt}) {
  workspaceId=requireUUID(workspaceId);issueId=requireUUID(issueId);
  if(!Number.isSafeInteger(startedAt) || startedAt<=0 || await dispatchAccount()!==accountId)throw unexpected();
  await readIssue(issueId,workspaceId);
  const rows=await command(['issue','comment','list',issueId,'--full'],workspaceId);
  if(!Array.isArray(rows) || await dispatchAccount()!==accountId)throw unexpected();
  const key='cindy-dispatch-'+executionId.replace(':','-');
  for(const row of rows){
    if(row.issue_id!==issueId || row.content_truncated || typeof row.content!=='string' || row.folded_count)throw unexpected();
    if(row.idempotency_key===key)return {possibleWrite:true};
    const time=Date.parse(row.created_at);
    if(row.content.startsWith('Cindy 伙伴结果') && (!Number.isFinite(time)||time>=startedAt-60000))return {possibleWrite:true};
  }
  return {possibleWrite:false};
}
module.exports = { dispatchSignal, boardClaimIssue, dispatchAccount, writeDispatchResult, reviewStoppedIssue };
