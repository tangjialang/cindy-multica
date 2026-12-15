const { command, invalid, unexpected, readIssue, selectWorkspace, validateIssue, cliExecutable,
  workspaceChoices } = require('./multica.cjs');

// Each command has fixed arguments and an explicit projection of its public fields.
// Runtime and agent records can also carry configuration that should stay in Multica.
const catalogs = {
  workspace: { scope: 'account', fields: 'id name slug' },
  member: { args: ['workspace', 'member', 'list'], fields: 'user_id name role' },
  'issue-status': { fields: 'id key name category color icon is_system position archived_at' },
  label: { fields: 'id name color resource_type usage_count' },
  property: { fields: 'id name type description archived_at' },
  view: { fields: 'id name title description visibility' },
  workflow: { fields: 'id name description is_default' },
  agent: { fields: 'id name description status model runtime_id runtime_mode visibility archived_at' },
  squad: { fields: 'id name description status leader_id archived_at' },
  skill: { fields: 'id name description display_name version archived_at' },
  'quick-action': { fields: 'id name title description archived_at' },
  autopilot: { fields: 'id name title description mode enabled status updated_at', collection: 'autopilots' },
  project: { fields: 'id title status priority due_date issue_count done_count workflow_id archived_at' },
  repo: { fields: 'id name full_name visibility default_branch provider' },
  doc: { fields: 'id title name folder_id updated_at', collection: 'docs' },
  runtime: { fields: 'id name custom_name status runtime_mode provider visibility last_seen_at' }
};

function projectFields(row, fields) {
  if (!row || typeof row !== 'object' || Array.isArray(row)) throw unexpected();
  return Object.fromEntries(fields.split(' ').filter((key) => Object.hasOwn(row, key) &&
    (row[key] === null || ['string', 'number', 'boolean'].includes(typeof row[key])))
    .map((key) => [key, typeof row[key] === 'string' ? row[key].slice(0, 500) : row[key]]));
}

function summarizeRows(rows, fields, limit) {
  if (!Array.isArray(rows)) throw unexpected();
  return { items: rows.slice(0, limit).map((row) => projectFields(row, fields)), totalReturned: rows.length,
    truncated: rows.length > limit };
}

async function listCatalog({ category, workspaceId, limit = 30 }) {
  if (typeof category !== 'string' || !Object.hasOwn(catalogs, category)) invalid('未知的 Multica 目录类别。');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid('limit 必须为 1 至 100 的整数。');
  const definition = catalogs[category];
  let scope = {};
  if (definition.scope !== 'account') {
    scope = await selectWorkspace(workspaceId);
    if (scope.choices) return workspaceChoices(scope.choices);
  }
  const result = await command(definition.args || [category, 'list'], scope.id);
  const rows = definition.collection ? result?.[definition.collection] : result;
  return { category, workspaceId: scope.id, ...summarizeRows(rows, definition.fields, limit) };
}

async function listIssueRuns({ workspaceId, issue, active = false, limit = 20 }) {
  validateIssue(issue);
  if (typeof active !== 'boolean') invalid('active 必须为布尔值。');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid('limit 必须为 1 至 100 的整数。');
  const scope = await selectWorkspace(workspaceId);
  if (scope.choices) return workspaceChoices(scope.choices);
  const { id } = await readIssue(issue, scope.id);
  const args = ['issue', 'runs', id];
  if (active) args.push('--active');
  const rows = await command(args, scope.id);
  return { workspaceId: scope.id, issueId: id, ...summarizeRows(rows,
    'id status kind agent_id runtime_id started_at completed_at created_at attempt', limit) };
}

async function getInboxCount({ workspaceId }) {
  const scope = await selectWorkspace(workspaceId);
  if (scope.choices) return workspaceChoices(scope.choices);
  const result = await command(['inbox', 'count'], scope.id);
  if (result?.workspace_id !== scope.id || !Number.isSafeInteger(result.unread) || result.unread < 0) throw unexpected();
  return { workspaceId: scope.id, unread: result.unread };
}

async function getCliStatus() {
  return { ...projectFields(await command(['version']), 'version commit os arch date'), cliSource: cliExecutable().source };
}

async function getDaemonStatus() {
  return projectFields(await command(['daemon', 'status']),
    'status cli_version os active_task_count running_task_count uptime resource_wait_task_count');
}

async function getUserProfile() {
  return projectFields(await command(['user', 'profile', 'get']), 'id name language timezone profile_description');
}

module.exports = { list_multica_catalog: listCatalog, list_issue_runs: listIssueRuns,
  get_inbox_count: getInboxCount, get_multica_version: getCliStatus, get_multica_daemon_status: getDaemonStatus,
  get_multica_user_profile: getUserProfile };
