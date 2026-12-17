const { command, UUID, readIssueRecord, summarize, enrichStatusRows, validateIssue, selectWorkspace, workspaceChoices,
  invalid, MulticaError } = require('./multica.cjs');
const { neutralizeActionMentions } = require('./comment-content.cjs');

function titleValue(title) {
  if (typeof title !== 'string' || !title.trim() || title.length > 250 || /[\r\n\0]/.test(title)) {
    invalid('title 必须为 1 至 250 字符的单行标题。');
  }
  return title.trim();
}

function descriptionValue(description) {
  if (typeof description !== 'string' || description.length > 16000 || description.includes('\0')) {
    invalid('description 必须为不超过 16000 字符的文字。');
  }
  return neutralizeActionMentions(description);
}

const priorities = new Set(['none', 'urgent', 'high', 'medium', 'low']);
function priorityValue(priority) {
  if (typeof priority !== 'string' || !priorities.has(priority)) {
    invalid('priority 必须是 none、urgent、high、medium 或 low。');
  }
  return priority;
}

function details(row, workspaceId) {
  return { ...summarize(row, workspaceId), assigneeId: row.assignee_id ?? null,
    assigneeType: row.assignee_type ?? null, priority: row.priority ?? 'none', description: row.description ?? '',
    descriptionRevision: row.description_revision };
}

async function createIssue({ workspaceId, title, description }) {
  title = titleValue(title);
  const body = description === undefined ? undefined : descriptionValue(description);
  const workspace = await selectWorkspace(workspaceId);
  if (workspace.choices) return workspaceChoices(workspace.choices);
  const args = ['issue', 'create', '--title=' + title, '--status', 'backlog'];
  if (body !== undefined) args.push('--description-stdin');
  let created;
  try {
    created = await command(args, workspace.id, body);
  } catch (error) {
    throw new MulticaError(error.code, '创建未确认，请按标题搜索并检查是否已创建，再决定是否重试。' + error.message);
  }
  const issue = summarize(created, workspace.id);
  return { workspaceId: workspace.id, issue, ...(await verifyIssue(issue.id, workspace.id,
    (row) => row.title === title && (body === undefined || (row.description ?? '') === body))) };
}

async function verifyIssue(id, workspaceId, matches, writeError) {
  let row;
  try {
    row = await readIssueRecord(id, workspaceId);
  } catch {
    return { issueId: id, confirmed: false, outcome: 'readback_failed', writeError };
  }
  row = (await enrichStatusRows([row], workspaceId))[0];
  const confirmed = matches(row);
  return { issue: details(row, workspaceId), confirmed, outcome: confirmed ? 'verified' : 'mismatch', writeError };
}

async function applyAndVerify(args, id, workspaceId, body, matches) {
  let writeError;
  try {
    await command(args, workspaceId, body);
  } catch (error) {
    writeError = { code: error.code, message: error.message };
  }
  return { workspaceId, ...(await verifyIssue(id, workspaceId, matches, writeError)) };
}

async function updateIssue({ workspaceId, issue, title, description, descriptionRevision, status, priority }) {
  validateIssue(issue);
  if (title === undefined && description === undefined && status === undefined && priority === undefined) invalid('请提供 title、description、status 或 priority。');
  if (title !== undefined) title = titleValue(title);
  if (status !== undefined) status = require('./multica.cjs').validateStatus(status);
  if (priority !== undefined) priority = priorityValue(priority);
  const body = description === undefined ? undefined : descriptionValue(description);
  if (body !== undefined && (!Number.isSafeInteger(descriptionRevision) || descriptionRevision < 0)) {
    invalid('编辑描述须提供查看任务时取得的 descriptionRevision。');
  }
  const workspace = await selectWorkspace(workspaceId);
  if (workspace.choices) return workspaceChoices(workspace.choices);
  const row = await readIssueRecord(issue, workspace.id);
  if (body !== undefined && row.description_revision !== descriptionRevision) {
    throw new MulticaError('MULTICA_DESCRIPTION_CHANGED', '任务描述已更新，请读取新版本后重新编辑。');
  }
  const args = ['issue', 'update', row.id, '--no-start'];
  if (title !== undefined) args.push('--title=' + title);
  if (status !== undefined) args.push('--status', status);
  if (priority !== undefined) args.push('--priority', priority);
  if (body !== undefined) args.push('--description-stdin', '--description-base-revision', String(descriptionRevision));
  const matches = (current) => (title === undefined || current.title === title) &&
    (body === undefined || (current.description ?? '') === body) &&
    (status === undefined || current.status === status) &&
    (priority === undefined || (current.priority ?? 'none') === priority);
  return applyAndVerify(args, row.id, workspace.id, body, matches);
}

async function assignIssue({ workspaceId, issue, assigneeId }) {
  validateIssue(issue);
  if (assigneeId !== null && (typeof assigneeId !== 'string' || !UUID.test(assigneeId))) {
    invalid('assigneeId 必须为已核实的负责人 UUID，或在明确要求取消分配时传 null。');
  }
  const workspace = await selectWorkspace(workspaceId);
  if (workspace.choices) return workspaceChoices(workspace.choices);
  const row = await readIssueRecord(issue, workspace.id);
  const target = assigneeId?.toLowerCase() ?? null;
  const matches = (current) => (current.assignee_id ?? null) === target;
  if (matches(row)) return { workspaceId: workspace.id, issue: details(row, workspace.id),
    confirmed: true, outcome: 'already_set' };
  const flags = target === null ? ['--unassign'] : ['--to-id', target, '--no-start'];
  return applyAndVerify(['issue', 'assign', row.id, ...flags], row.id, workspace.id, undefined, matches);
}

module.exports = { create_issue: createIssue, update_issue: updateIssue, assign_issue: assignIssue };
