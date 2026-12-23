const { execFile } = require('node:child_process');
const { existsSync, readdirSync, statSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');

const run = promisify(execFile);
const { AsyncLocalStorage } = require('node:async_hooks');
const context = new AsyncLocalStorage();
const referenceHash = (workspaceId, issueId, identifier) => createHash('sha256')
  .update(JSON.stringify(['reference', workspaceId, issueId, identifier])).digest('hex');
const profileName = /^[a-z0-9_][a-z0-9_.-]{0,119}$/i;
function profileState(env=process.env,home=os.homedir(),choice='') {
  if (env.MULTICA_PROFILE) {
    if (!profileName.test(env.MULTICA_PROFILE)) invalid('MULTICA_PROFILE 配置无效，请指定有效的 CLI profile 名称。');
    return {profile:env.MULTICA_PROFILE,choices:[],explicit:true};
  }
  if (env.MULTICA_HOME || env.MULTICA_SERVER_URL || env.MULTICA_TOKEN) return {profile:'',choices:[],explicit:true};
  const root=path.join(home,'.multica','profiles');
  let entries=[];
  try {entries=readdirSync(root,{withFileTypes:true});}
  catch(e){if(e.code!=='ENOENT')throw new MulticaError('MULTICA_PROFILE_UNAVAILABLE','无法检查 CLI 配置目录，请核对本机读取权限。');}
  const choices=entries.filter(e=>e.isDirectory() && /^desktop-/i.test(e.name) && profileName.test(e.name) &&
    existsSync(path.join(root,e.name,'.desktop-user-id'))).map(e=>e.name).sort();
  if(choice && !choices.includes(choice))return {profile:null,choices,stale:true};
  return {profile:choice || (choices.length>1?null:choices[0]||''),choices};
}
function discoverProfile(env=process.env,home=os.homedir(),choice='') {
  const state=profileState(env,home,choice);
  if(state.profile===null)throw new MulticaError('MULTICA_PROFILE_REQUIRED',state.stale?
    '所选桌面配置已不可用，请在看板重新选择。':'检测到多个桌面配置，请在看板选择团队实例后重试。');
  return state.profile;
}
function withCliContext(fn,choice='') {return context.run({choice},fn);}
function selection(){return profileState(process.env,os.homedir(),context.getStore()?.choice);}
function currentProfile(){
  const local=context.getStore();
  const profile=discoverProfile(process.env,os.homedir(),local?.choice);
  if(local?.choice && local.choice!==profile) throw new MulticaError('MULTICA_ACCOUNT_CHANGED','当前 CLI 配置与所选实例不一致，请重新检测并核对团队实例。');
  if(local && local.profile!==undefined && local.profile!==profile) throw new MulticaError('MULTICA_ACCOUNT_CHANGED','配置已变化，请刷新看板。');
  if(local)local.profile=profile;
  return profile;
}
function loginCommands(profile, executable = cliExecutable()) {
  const literal = value => "'" + value.replaceAll("'", "''") + "'";
  const cmd = '& ' + literal(executable.path) + (profile ? ' --profile ' + literal(profile) : '');
  return { cliSource: executable.source, shell: 'PowerShell', loginCommand: cmd + ' login',
    statusCommand: cmd + ' auth status', workspaceCommand: cmd + ' workspace list' };
}
function loginHelp(profile) {
  return '桌面或网页登录不代表 CLI 已认证。请先核对团队服务器，在 PowerShell 执行下列命令并在浏览器中授权。\n' +
    loginCommands(profile).loginCommand;
}
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const ISSUE_KEY = /^[a-z][a-z0-9]{0,31}-[0-9]{1,12}$/i;
const STATUS_KEY = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;

class MulticaError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function invalid(message) {
  throw new MulticaError('MULTICA_INVALID_ARGUMENT', message);
}

function unexpected() {
  return new MulticaError('MULTICA_UNEXPECTED_RESPONSE', 'Multica 返回了无法识别的数据，请检查 CLI 版本。');
}

function replyFailure(error, profile = '') {
  if (error.code === 'ENOENT') {
    return new MulticaError('MULTICA_CLI_MISSING', '未找到 Multica CLI。请检查 MULTICA_CLI_PATH、PATH 中的独立 CLI 或桌面版内置 CLI。');
  }
  // CLI diagnostics may contain private values. Only surface classified messages.
  const stderr = String(error.stderr ?? '') + '\n' + String(error.stdout ?? '');
  if (/MULTICA_DAEMON_PORT not set|inside a daemon task/i.test(stderr)) {
    return new MulticaError('MULTICA_DAEMON_TASK_REQUIRED', '此命令需要由 Multica Daemon 启动的任务上下文。');
  }
  if (/no server configured|please (?:run .*login|log in)|authentication required|not signed in|not logged in|not authenticated|unauthorized|401 unauthorized|invalid.*token/i.test(stderr)) {
    return new MulticaError('MULTICA_LOGIN_REQUIRED', '当前 Multica CLI 未认证。' + loginHelp(profile));
  }
  if (/issue[^\n]*not found|issue[^\n]*does not exist/i.test(stderr)) {
    return new MulticaError('MULTICA_ISSUE_NOT_FOUND', '当前工作区找不到该任务，请核对工作区和任务编号。');
  }
  if (/forbidden|permission denied|do not have permission/i.test(stderr)) {
    return new MulticaError('MULTICA_FORBIDDEN', 'Multica 拒绝了操作，请核对当前账号的工作区权限。');
  }
  if (/unknown status|invalid status/i.test(stderr)) {
    return new MulticaError('MULTICA_UNKNOWN_STATUS', '工作区不接受该状态键，请到 Multica 的工作区状态设置核对。');
  }
  return new MulticaError('MULTICA_CLI_FAILED', 'Multica CLI 请求失败，请检查 CLI 配置与服务连接。');
}

function desktopDirectory() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(localAppData, 'Programs', '@multicadesktop');
}

function existingFile(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return null;
  try {
    if (!statSync(file).isFile()) return null;
    // Windows filenames ignore case. Exclude the Electron app, even on PATH.
    if (/^multica\.exe$/i.test(path.basename(file)) &&
        (/^@multicadesktop$/i.test(path.basename(path.dirname(file))) ||
         existsSync(path.join(path.dirname(file), 'resources', 'app.asar')))) return null;
    return file;
  } catch { return null; }
}

function managedFile(env=process.env) {
  return path.join(env.USERPROFILE || env.HOME || os.homedir(), '.multica','cindy-cli','multica.exe');
}

function resolveCliExecutable({ env = process.env, platform = process.platform, pathEntries, independentPaths, desktopPath } = {}) {
  const explicit = existingFile(env.MULTICA_CLI_PATH);
  if (explicit) return { path: explicit, source: 'configured' };
  const managed=existingFile(managedFile(env));
  if (managed) return {path:managed,source:'managed'};
  const desktopBin = desktopPath || path.join(desktopDirectory(), 'resources', 'app.asar.unpacked', 'resources', 'bin', platform === 'win32' ? 'multica.exe' : 'multica');
  const entries = pathEntries || String(env.Path || env.PATH || '').split(path.delimiter);
  for (const entry of entries) {
    const clean = String(entry || '').trim().replace(/^"|"$/g, '');
    if (!path.isAbsolute(clean)) continue;
    const candidate = existingFile(path.join(clean, platform === 'win32' ? 'multica.exe' : 'multica'));
    if (candidate && path.normalize(candidate).toLowerCase() !== path.normalize(desktopBin).toLowerCase()) return { path: candidate, source: 'path' };
  }
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const local = env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const binary = platform === 'win32' ? 'multica.exe' : 'multica';
  const roots = [env.MULTICA_HOME, path.join(home, '.multica'), path.join(home, '.config', 'multica'),
    env.APPDATA && path.join(env.APPDATA, 'Multica'), path.join(local, 'Multica')];
  const candidates = independentPaths || [
    ...roots.filter(root => root && path.isAbsolute(root)).flatMap(root => [
      path.join(root, 'bin', binary), path.join(root, binary)
    ]),
    path.join(home, '.local', 'bin', binary),
    path.join(local, 'Programs', 'multica', platform === 'win32' ? 'multica.exe' : 'multica'),
  ];
  for (const candidate of candidates) {
    const found = existingFile(candidate);
    if (found) return { path: found, source: 'independent' };
  }
  const fallback = existingFile(desktopBin);
  if (fallback) return { path: fallback, source: 'desktop' };
  return null;
}

function cliExecutable() {
  const local = context.getStore();
  if (local?.executable) return local.executable;
  const executable = resolveCliExecutable();
  if (!executable) {
    throw replyFailure({ code: 'ENOENT' });
  }
  if (local) local.executable = executable;
  return executable;
}

async function runCli(args, workspaceId, input, jsonOutput) {
  const executable = cliExecutable().path;
  const profile = args[0] === 'version' ? '' : currentProfile();
  const scope = workspaceId ? ['--workspace-id', workspaceId] : [];
  const cliArgs = [...args];
  const positionalMarker = cliArgs.indexOf('--');
  if (jsonOutput) cliArgs.splice(positionalMarker < 0 ? cliArgs.length : positionalMarker, 0, '--output', 'json');
  try {
    const request = run(executable, [...(profile ? ['--profile', profile] : []), ...scope, ...cliArgs], {
      windowsHide: true,
      cwd: path.dirname(executable),
      encoding: 'utf8',
      maxBuffer: 2 * 1024 * 1024,
      timeout: 12000
    });
    if (input !== undefined && request.child.stdin) {
      request.child.stdin.on('error', () => {});
      request.child.stdin.end(input, 'utf8');
    }
    return await request;
  } catch (error) {
    throw replyFailure(error, profile);
  }
}

async function command(args, workspaceId, input) {
  const { stdout } = await runCli(args, workspaceId, input, true);
  try {
    return JSON.parse(stdout);
  } catch {
    throw unexpected();
  }
}

function commandText(args, workspaceId) {
  return runCli(args, workspaceId, undefined, false);
}

const workspaceCache = new Map();
const workspaceFlights = new Map();
const WORKSPACE_TTL = 20000;
async function workspaceList() {
  const profile = currentProfile() || '';
  const key = profile;
  const hit = workspaceCache.get(key);
  if (hit && hit.until > Date.now()) return hit.rows;
  if (workspaceFlights.has(key)) return workspaceFlights.get(key);
  const flight = command(['workspace', 'list']).then(rows => {
    if (!Array.isArray(rows) || rows.some((row) => typeof row?.id !== 'string' || !UUID.test(row.id))) throw unexpected();
    const normalized = rows.map(row => ({ id:row.id.toLowerCase(), name:typeof row.name==='string'?row.name.slice(0,120):'', slug:typeof row.slug==='string'?row.slug.slice(0,80):'' }));
    workspaceCache.set(key,{rows:normalized,until:Date.now()+WORKSPACE_TTL});
    return normalized;
  }).finally(()=>workspaceFlights.delete(key));
  workspaceFlights.set(key,flight);
  return flight;
}
function clearWorkspaceCache() { workspaceCache.clear(); workspaceFlights.clear(); }
async function selectWorkspace(workspaceId) {
  if (workspaceId !== undefined) {
    if (typeof workspaceId !== 'string' || !workspaceId.trim() || workspaceId.length>160) invalid('workspaceId 必须是工作区 UUID、完整名称或短名。');
    const value=workspaceId.trim();
    if (UUID.test(value)) return { id:value.toLowerCase() };
    const rows=await workspaceList();
    const needle=value.toLowerCase();
    const matches=rows.filter(row=>[row.name,row.slug].some(candidate=>candidate && candidate.toLowerCase()===needle));
    if(matches.length===1)return {id:matches[0].id};
    if(matches.length>1)return {choices:matches};
    throw new MulticaError('MULTICA_WORKSPACE_NOT_FOUND','找不到指定的 Multica 工作区，请选择候选。');
  }
  const rows = await workspaceList();
  if (rows.length === 1) return { id: rows[0].id.toLowerCase() };
  if (rows.length === 0) throw new MulticaError('MULTICA_NO_WORKSPACE', '当前账号没有可用的 Multica 工作区。');
  return { choices: rows.map(({ id, name, slug }) => ({ id, name, slug })) };
}

function workspaceChoices(choices) {
  return { outcome: 'workspace_required', message: '请选择工作区后重试。', workspaces: choices.map(({id,name,slug})=>({id,name,slug})).slice(0,32) };
}

function validateIssue(issue) {
  if (typeof issue !== 'string' || !(UUID.test(issue) || ISSUE_KEY.test(issue))) {
    invalid('issue 必须是任务编号（如 ABC-123）或完整 UUID。');
  }
  return issue;
}

function validateStatus(status) {
  if (typeof status !== 'string' || !STATUS_KEY.test(status)) {
    invalid('status 必须是 Multica 状态键，例如 in_review 或 done。');
  }
  return status;
}

function validateCategory(category) {
  if (category === undefined) return undefined;
  if (typeof category !== 'string' || !STATUS_KEY.test(category)) {
    invalid('category 必须是 Multica 状态目录中的分类键。');
  }
  return category;
}

function statusFields(row) {
  const nested = row?.status && typeof row.status === 'object' && !Array.isArray(row.status) ? row.status : null;
  const key = typeof row?.status === 'string' ? row.status :
    (typeof row?.status_key === 'string' ? row.status_key : nested?.key);
  const name = typeof row?.status_name === 'string' ? row.status_name :
    (typeof row?.status_label === 'string' ? row.status_label :
      (typeof nested?.name === 'string' ? nested.name : key));
  const category = typeof row?.status_category === 'string' ? row.status_category :
    (typeof nested?.category === 'string' ? nested.category : null);
  const color = typeof row?.status_color === 'string' ? row.status_color :
    (typeof row?.color === 'string' ? row.color :
      (typeof nested?.color === 'string' ? nested.color : null));
  return {
    key: typeof key === 'string' ? key.slice(0, 80) : '',
    name: typeof name === 'string' ? name.slice(0, 160) : '',
    category: category ? category.slice(0, 80) : null,
    color: color ? color.slice(0, 80) : null
  };
}

const statusCache = new Map();
const statusFlights = new Map();
const statusGenerations = new Map();
const STATUS_TTL = 20000;
function clearStatusCache(workspaceId) {
  if (workspaceId === undefined || workspaceId === null) {
    statusCache.clear();
    statusFlights.clear();
    for (const key of statusGenerations.keys()) statusGenerations.set(key, (statusGenerations.get(key) || 0) + 1);
    return;
  }
  const suffix = ':' + String(workspaceId).toLowerCase();
  for (const key of statusCache.keys()) if (key.toLowerCase().endsWith(suffix)) statusCache.delete(key);
  for (const key of statusFlights.keys()) if (key.toLowerCase().endsWith(suffix)) statusFlights.delete(key);
  for (const key of statusGenerations.keys()) if (key.toLowerCase().endsWith(suffix)) statusGenerations.set(key, (statusGenerations.get(key) || 0) + 1);
}
async function statusDirectory(workspaceId) {
  const profile = currentProfile() || '';
  const key = profile + ':' + workspaceId;
  const hit = statusCache.get(key);
  if (hit && hit.until > Date.now()) {
    if (hit.unavailable) throw unexpected();
    return hit.rows;
  }
  if (statusFlights.has(key)) return statusFlights.get(key);
  const generation = statusGenerations.get(key) || 0;
  statusGenerations.set(key,generation);
  const flight = command(['issue-status', 'list'], workspaceId).then(result => {
    const rows = Array.isArray(result) ? result : result?.statuses || result?.issue_statuses || result?.items;
    if (!Array.isArray(rows)) throw unexpected();
    const normalized = rows.map(row => {
      const value = statusFields({ ...row, status: row.status ?? row.key });
      return {
        key: value.key, name: value.name, category: value.category, color: value.color
      };
    }).filter(row => row.key);
    if ((statusGenerations.get(key) || 0) === generation) statusCache.set(key, { rows: normalized, until: Date.now() + STATUS_TTL });
    return normalized;
  }).finally(() => { if (statusFlights.get(key) === flight) statusFlights.delete(key); });
  statusFlights.set(key, flight);
  return flight;
}
async function enrichStatusRows(rows, workspaceId) {
  if (!Array.isArray(rows)) throw unexpected();
  const needDirectory = rows.some(row => {
    const value = statusFields(row);
    return !value.category || !value.name || !value.color;
  });
  let directory = [];
  let available = true;
  if (needDirectory) {
    try { directory = await statusDirectory(workspaceId); }
    catch {
      available = false;
      let profile = '';
      try { profile = currentProfile() || ''; } catch {}
      statusCache.set(profile + ':' + workspaceId, { rows: [], unavailable: true, until: Date.now() + STATUS_TTL });
    }
  }
  const byKey = new Map(directory.map(row => [row.key.toLowerCase(), row]));
  return rows.map(row => {
    const value = statusFields(row);
    const known = byKey.get(value.key.toLowerCase());
    const merged = {
      ...row,
      status: value.key || row.status,
      status_name: value.name || known?.name || value.key,
      status_category: value.category || known?.category || null,
      status_color: value.color || known?.color || null,
      _status_source: value.category || value.color ? 'inline' : known ? 'directory' : 'raw',
      _status_directory_available: available && (!needDirectory || Boolean(known) || Boolean(value.category) || Boolean(value.color))
    };
    return merged;
  });
}

function summarize(row, workspaceId) {
  const status = statusFields(row);
  if (!row || typeof row.id !== 'string' || !UUID.test(row.id) ||
      String(row.workspace_id || '').toLowerCase() !== String(workspaceId || '').toLowerCase() || !status.key ||
      typeof row.identifier !== 'string' || typeof row.title !== 'string') {
    throw unexpected();
  }
  const identityType = value => value === undefined || value === null || value === '' ? 'member' :
    (['member','agent','squad'].includes(value) ? value : null);
  const identityId = value => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
  const assigneeId = identityId(row.assignee_id);
  const creatorId = identityId(row.creator_id);
  const assigneeType = identityType(row.assignee_type);
  const creatorType = identityType(row.creator_type);
  return {
    id: row.id,
    identifier: row.identifier,
    title: row.title,
    status: status.key,
    statusKey: status.key,
    statusName: status.name || status.key,
    statusCategory: status.category,
    status_category: status.category,
    statusColor: status.color,
    status_color: status.color,
    statusSource: row._status_source || (status.category || status.color ? 'inline' : 'raw'),
    statusDirectoryAvailable: row._status_directory_available !== false,
    assignee_id: assigneeId,
    assignee_type: assigneeId ? assigneeType : null,
    creator_id: creatorId,
    creator_type: creatorId ? creatorType : null,
    referenceHash: referenceHash(workspaceId, row.id, row.identifier)
  };
}

async function readIssueRecord(issue, workspaceId) {
  const row = await command(['issue', 'get', issue], workspaceId);
  const current = summarize(row, workspaceId);
  if (issue.toLowerCase() !== current.id.toLowerCase() &&
      issue.toLowerCase() !== current.identifier.toLowerCase()) throw unexpected();
  return row;
}

async function readIssue(issue, workspaceId, includeDescription = false) {
  const row = (await enrichStatusRows([await readIssueRecord(issue, workspaceId)], workspaceId))[0];
  const current = summarize(row, workspaceId);
  return includeDescription
    ? { ...current, description: typeof row.description === 'string' ? row.description.slice(0, 6000) : '' }
    : current;
}

async function listIssues({ workspaceId, status, category, limit = 20, offset = 0 }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid('limit 必须是 1 至 100 的整数。');
  if (!Number.isInteger(offset) || offset < 0 || offset > 2147483647) invalid('offset 必须是 0 至 2147483647 的整数。');
  const requestedCategory = validateCategory(category);
  const workspace = await selectWorkspace(workspaceId);
  if (workspace.choices) return workspaceChoices(workspace.choices);
  let categoryKeys;
  if (requestedCategory !== undefined) {
    const directory = await statusDirectory(workspace.id);
    categoryKeys = directory.filter(row => row.category?.toLowerCase() === requestedCategory.toLowerCase()).map(row => row.key);
  }
  const filter = status === undefined && categoryKeys?.length ? ['--status', categoryKeys.join(',')] :
    status === undefined ? [] : ['--status', validateStatus(status)];
  const page = await command(['issue', 'list', '--limit', String(limit), '--offset', String(offset),
    '--fields', 'id,workspace_id,identifier,title,status,status_name,status_category,assignee_id,assignee_type,creator_id,creator_type', ...filter], workspace.id);
  if (!page || typeof page.has_more !== 'boolean' || !Object.hasOwn(page, 'issues')) throw unexpected();
  const rows = page.issues ?? [];
  if (!Array.isArray(rows) || (page.has_more && rows.length === 0)) throw unexpected();
  const enriched = await enrichStatusRows(rows, workspace.id);
  const filtered = requestedCategory === undefined ? enriched : enriched.filter(row =>
    statusFields(row).category?.toLowerCase() === requestedCategory.toLowerCase());
  return {
    workspaceId: workspace.id,
    issues: filtered.map((row) => summarize(row, workspace.id)),
    total: page.total,
    nextOffset: page.has_more ? offset + rows.length : null
  };
}

async function getIssue({ workspaceId, issue }) {
  validateIssue(issue);
  const workspace = await selectWorkspace(workspaceId);
  if (workspace.choices) return workspaceChoices(workspace.choices);
  const row = (await enrichStatusRows([await readIssueRecord(issue, workspace.id)], workspace.id))[0];
  return { workspaceId: workspace.id, issue: { ...summarize(row, workspace.id),
    updatedAt:row.updated_at, priority: row.priority ?? null, description: row.description ?? '', descriptionRevision: row.description_revision,
    assigneeId: row.assignee_id ?? null, assigneeType: row.assignee_type ?? null } };
}

async function searchIssues({ workspaceId, query, category, limit = 20, includeClosed = false }) {
  if (typeof query !== 'string' || !query.trim() || query.length > 500 || query.includes('\0')) {
    invalid('query 必须是 1 至 500 字符的搜索内容。');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) invalid('limit 必须是 1 至 100 的整数。');
  if (typeof includeClosed !== 'boolean') invalid('includeClosed 必须为布尔值。');
  const requestedCategory = validateCategory(category);
  const workspace = await selectWorkspace(workspaceId);
  if (workspace.choices) return workspaceChoices(workspace.choices);
  const flags = includeClosed ? ['--include-closed'] : [];
  const response = await command(['issue', 'search', '--limit', String(limit), '--fields', 'id,workspace_id,identifier,title,status,status_name,status_category,assignee_id,assignee_type,creator_id,creator_type', ...flags, '--', query.trim()], workspace.id);
  if (!response || !Object.hasOwn(response, 'issues')) throw unexpected();
  const rows = response.issues ?? [];
  if (!Array.isArray(rows)) throw unexpected();
  const enriched = await enrichStatusRows(rows, workspace.id);
  const filtered = requestedCategory === undefined ? enriched : enriched.filter(row =>
    statusFields(row).category?.toLowerCase() === requestedCategory.toLowerCase());
  return { workspaceId: workspace.id, issues: filtered.map((row) => ({
    ...summarize(row, workspace.id), matchSource: row.match_source
  })) };
}

async function verifiedMutationScope(input) {
  const {workspaceId,issueId,identifier,expectedAccount,referenceHash:ref,profile,revision}=input;
  const changed=()=>{throw new MulticaError('MULTICA_ROUTE_CHANGED','身份、工单或状态已变化，请只读核对。');};
  if(!UUID.test(workspaceId)||!UUID.test(issueId)||!UUID.test(expectedAccount)||!identifier||!ref||
      !profile||profile!==currentProfile()||referenceHash(workspaceId,issueId,identifier)!==ref)changed();
  const stamp=require('./board-cache.cjs').profileRevision;
  const now=await stamp();if(!now||(revision!==undefined&&now!==revision))changed();
  const [spaces,members,raw]=await Promise.all([command(['workspace','list']),command(['workspace','member','list'],workspaceId),readIssueRecord(issueId,workspaceId)]);
  const match=spaces.filter(w=>w.id===workspaceId);
  const roles=members.filter(m=>m.user_id===expectedAccount);
  if(match.length!==1||!match[0].slug||roles.length!==1||!['admin','member','owner'].includes(roles[0].role)||
      raw.id!==issueId||raw.workspace_id!==workspaceId||raw.identifier!==identifier||!raw.updated_at||
      (await command(['user','profile','get'])).id!==expectedAccount||await stamp()!==now||currentProfile()!==profile)changed();
  const issue=summarize(raw,workspaceId);
  if(issue.referenceHash!==ref)changed();
  return {workspaceId,issueId,identifier,referenceHash:ref,expectedAccount,profile,revision:now,
    slug:match[0].slug,role:roles[0].role,status:issue.status,updatedAt:raw.updated_at};
}

async function setIssueStatus({proof,status}) {
  validateStatus(status);
  if(!proof?.revision || !proof.status || !proof.updatedAt)invalid('缺少已确认的工单身份。');
  const before=await verifiedMutationScope(proof);
  if(Object.keys(before).some(k=>before[k]!==proof[k]))invalid('原工单已变化。');
  const {workspaceId,issueId,identifier,referenceHash:ref}=before;
  const result={workspaceId,issueId,identifier,referenceHash:ref,previousStatus:before.status,requestedStatus:status};
  if(before.status===status)return {...result,confirmed:true,outcome:'already_set',issue:before};
  try {
    const ack=await command(['issue','status',issueId,status,'--no-start'],workspaceId);
    const after=await verifiedMutationScope(before);
    if(ack?.id!==issueId||ack.workspace_id!==workspaceId||ack.identifier!==identifier||statusFields(ack).key!==status ||
       after.status!==status||after.role!==before.role||after.slug!==before.slug)throw unexpected();
    return {...result,outcome:'verified',confirmed:true,issue:{id:issueId,identifier,status,referenceHash:ref}};
  }catch{
    return {...result,confirmed:false,outcome:'unknown',message:'状态写入未核实，可能涉及错误工单。请只读核对原单和目标单，不要重试或自动回滚。'};
  }
}

module.exports = { profileState, selection, managedFile, MulticaError, command, commandText, desktopDirectory, discoverProfile, resolveCliExecutable, cliExecutable, currentProfile, withCliContext, loginHelp, loginCommands, UUID, readIssue, readIssueRecord, summarize, referenceHash, statusFields, enrichStatusRows, statusDirectory,
  validateIssue, validateStatus, validateCategory, selectWorkspace, workspaceChoices, clearWorkspaceCache, clearStatusCache, invalid, unexpected, operations: {
  list_issues: listIssues,
  get_issue: getIssue,
  search_issues: searchIssues,
  verifiedMutationScope, set_issue_status: setIssueStatus
} };
