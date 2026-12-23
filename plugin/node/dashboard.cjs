const { command, invalid, readIssueRecord, summarize, referenceHash, enrichStatusRows, clearStatusCache, unexpected, UUID, MulticaError } = require('./multica.cjs');
const { findDesktop, openBoardIssue, configuredBase, issuePrefix, appBase } = require('./issue-links.cjs');
const { createBoardCache, profileRevision } = require('./board-cache.cjs');
const cache = createBoardCache(profileRevision);

const pageSize = 100;
const issueFields = [
  'id', 'workspace_id', 'identifier', 'title', 'status', 'status_name', 'status_category', 'priority',
  'assignee_id', 'assignee_type', 'creator_id', 'creator_type', 'due_date', 'blocked_count', 'project_id'
].join(',');

function checkedId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) invalid('请选择有效的工作区或任务。');
  return value.toLowerCase();
}

function boardIssue(row, workspaceId) {
  return { ...summarize(row, workspaceId), category: row.status_category || null,
    priority: row.priority || 'none', due: row.due_date?.slice(0, 10) || null,
    assignee: row.assignee_id ? (row.assignee_type || 'member') + '/' + row.assignee_id : null,
    creator: row.creator_id ? (row.creator_type || 'member') + '/' + row.creator_id : null,
    project: row.project_id || null, blockers: row.blocked_count || 0,
    referenceHash: referenceHash(workspaceId,row.id,row.identifier) };
}

async function readWorkspaces() {
  const [rows, base] = await Promise.all([command(['workspace', 'list']), configuredBase().catch(()=>null)]);
  if (!Array.isArray(rows)) throw unexpected();
  return rows.map((row) => ({ id: checkedId(row.id), name: row.name || row.slug, slug: row.slug, issuePrefix:issuePrefix(appBase(row.app_url, base), row.slug) }));
}

async function readPage({ workspaceId, offset = 0 }) {
  const scope = checkedId(workspaceId);
  if (!Number.isSafeInteger(offset) || offset < 0) invalid('任务分页位置无效。');
  const page = await command(['issue', 'list', '--fields', issueFields, '--limit', String(pageSize),
    '--offset', String(offset)], scope);
  if (!page || !Object.hasOwn(page, 'issues') || typeof page.has_more !== 'boolean') throw unexpected();
  const rows = page.issues ?? [];
  if (!Array.isArray(rows) || (page.has_more && !rows.length)) throw unexpected();
  const enriched = await enrichStatusRows(rows, scope);
  return { issues: enriched.map((row) => boardIssue(row, scope)), nextOffset: page.has_more ? offset + rows.length : null };
}

async function readContext({ workspaceId, fresh }) {
  const scope = checkedId(workspaceId);
  const sources = [
    ['account', ['user', 'profile', 'get']], ['member', ['workspace', 'member', 'list']],
    ['agent', ['agent', 'list']], ['squad', ['squad', 'list']], ['project', ['project', 'list']]
  ];
  const results = await Promise.allSettled(sources.map(([key, args]) => key === 'account'
    ? boardAccount({fresh}).then(id => ({ id })) : command(args, scope)));
  const context = { self: null, names: {}, projects: {}, unavailable: [] };
  for (const [index, result] of results.entries()) {
    const key = sources[index][0];
    if (result.status !== 'fulfilled') {
      context.unavailable.push(key);
      continue;
    }
    if (key === 'account') {
      if (UUID.test(result.value?.id ?? '')) context.self = 'member/' + result.value.id;
      else context.unavailable.push(key);
      continue;
    }
    if (!Array.isArray(result.value)) {
      context.unavailable.push(key);
      continue;
    }
    for (const row of result.value) {
      const id = key === 'member' ? row.user_id : row.id;
      if (!UUID.test(id ?? '')) continue;
      if (key === 'project') context.projects[id] = row.title;
      else if (row.name) context.names[key + '/' + id] = row.name;
    }
  }
  return context;
}

async function readDetail({ workspaceId, issueId }) {
  const scope = checkedId(workspaceId);
  const [raw, desktop] = await Promise.all([readIssueRecord(checkedId(issueId), scope), findDesktop()]);
  const row = (await enrichStatusRows([raw], scope))[0];
  const description = typeof row.description === 'string' ? row.description : '';
  return { ...boardIssue(row, scope), parent:UUID.test(row.parent_issue_id||'')?row.parent_issue_id:null, stage:row.stage,
    description: description.slice(0, 64000), attachments:require('./reader.cjs').documents(row),
    descriptionTruncated: description.length > 64000, updated: row.updated_at || null, desktopAvailable: Boolean(desktop) };
}

async function boardGroupIssue({workspaceId,issueId}) {
  const row=await boardDetail({workspaceId,issueId});
  return { identifier:row.identifier,title:row.title };
}

async function boardGroupTitles({workspaceId,issueIds,fresh=false}) {
  const scope=checkedId(workspaceId);
  if (!Array.isArray(issueIds) || !issueIds.length || issueIds.length>20) invalid('请选择 1 至 20 条工单。');
  const ids=issueIds.map(checkedId);
  const page=await boardPage({workspaceId:scope,fresh});
  const known=new Map(page.issues.map(issue=>[issue.id,issue]));
  const rows=[];
  for(let i=0;i<ids.length;i+=4) {
    rows.push(...await Promise.all(ids.slice(i,i+4).map(async id=>{
      const issue=known.get(id) || await boardDetail({workspaceId:scope,issueId:id,fresh});
      return {id,identifier:issue.identifier,title:issue.title};
    })));
  }
  return rows;
}

function boardWorkspaces({ fresh = false } = {}) {
  return cache.read('spaces', 20000, readWorkspaces, fresh);
}
function boardAccount({ fresh = false } = {}) {
  return cache.read('account', 20000, async () => checkedId((await command(['user', 'profile', 'get'])).id), fresh);
}
function boardPage({workspaceId, readPartition, offset = 0, fresh = false}) {
  const scope = checkedId(workspaceId);
  if (!Number.isSafeInteger(offset) || offset < 0) invalid('任务分页位置无效。');
  return cache.read('page/'+(readPartition||'')+'/'+scope+'/'+offset, 10000, () => readPage({workspaceId:scope, offset}), fresh);
}
function boardContext({workspaceId, readPartition, fresh = false}) {
  const scope = checkedId(workspaceId);
  return cache.read('context/'+(readPartition||'')+'/'+scope, 30000, () => readContext({workspaceId:scope, fresh}), fresh);
}
function boardDetail({workspaceId, issueId, expectedAccount, readPartition, fresh = false}) {
  const scope = checkedId(workspaceId), id = checkedId(issueId);
  return cache.read('detail/'+(readPartition||'')+'/'+scope+'/'+id+'/'+(expectedAccount||''), 12000, () => readDetail({workspaceId:scope,issueId:id}), fresh,
    row=>!row.attachments?.length);
}

async function boardOverview({selectedId, readPartition, fresh = false} = {}) {
  if (fresh) cache.clear();
  const selected = selectedId ? checkedId(selectedId) : null;
  if (fresh && selected) clearStatusCache(selected);
  const owner = await profileRevision();
  // Reopening a board may reuse the list, never the identity behind a view.
  const live = owner && !fresh ? boardAccount({fresh:true}).catch(()=>null) : null;
  const list = boardWorkspaces({fresh});
  const load = workspaceId => Promise.all([boardContext({workspaceId,readPartition,fresh}),boardPage({workspaceId,readPartition,fresh})]);
  // A known workspace can load alongside discovery. Only return its data after
  // discovery verifies membership and the original desktop profile still owns it.
  const pending = selected && owner ? load(selected).then(rows=>({rows}),error=>({error})) : null;
  const spaces = await list;
  const workspace = spaces.find(w=>w.id===selected) || (spaces.length===1 ? spaces[0] : null);
  if (fresh && workspace && workspace.id !== selected) clearStatusCache(workspace.id);
  let rows;
  if (workspace && workspace.id===selected && pending) {
    const result = await pending;
    if (result.error) throw result.error;
    rows=result.rows;
  } else if (workspace) rows=await load(workspace.id);
  const actor=await live;
  if (owner && (await profileRevision()!==owner || (live && (!actor || (workspace && rows?.[0]?.self!=='member/'+actor))))) {
    cache.clear();
    clearStatusCache();
    throw new MulticaError('MULTICA_ACCOUNT_CHANGED','账号或配置已变化，请刷新看板。');
  }
  return {spaces, workspace, context:rows?.[0], first:rows?.[1]};
}

module.exports = { reads:{ boardOverview, boardWorkspaces, boardAccount, boardPage, boardContext,
    boardDetail: params=>require('./reader.cjs').verified(params,()=>boardDetail(params)), boardGroupIssue, boardGroupTitles, openBoardIssue }, boardIssue,
  invalidate:()=>{ cache.clear(); clearStatusCache(); } };
