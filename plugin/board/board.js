const $ = (id) => document.getElementById(id);
const model = BoardModel;
const batch = 20;
const taskPage=new URLSearchParams(location.search).has('session');
let taskContext,pinned,manualItem,taskGeneration=0;
function taskLabel(issue){
  if(!taskPage)return;
  const manual=issue&&issue.id!==taskContext?.target.id;
  manualItem=manual?issue:null;
  $('task-caption').textContent=taskContext?'当前对话 · '+taskContext.target.identifier+(manual?' ｜ 显式查看 · '+issue.identifier+'（只读）':''):'当前对话';
  $('task-return').hidden=!taskContext||!!issue&&!manual;
  $('task-pin').hidden=!manual;
  $('task-pin').textContent=pinned?'取消固定':'固定查看';
  BoardBridge.browsing(manual?'manual':issue?'follow':'list');
}
function taskReference(ws,issue){
  const current=taskContext;
  if(!current||issue.id!==current.target.id||issue.referenceHash!==current.target.referenceHash)return document.createTextNode('');
  return issueReference(ws,state.workspaces,issue.identifier,issue.referenceHash,async()=>{
    if(taskContext!==current||readingId!==issue.id)return false;
    const check=await BoardBridge.read('boardCheckSession',{workspaceId:ws.id,issueId:issue.id,referenceHash:issue.referenceHash});
    return check.current&&current===taskContext&&readingId===issue.id;
  });
}
let releaseIssueActions, releaseWriteback, releaseAgentRelay;
let releaseGroupForm;
let freshTargets = false;
let pickingGroup = false;
const selectedForGroup = new Set();

function groupSelection() {
  releaseGroupForm?.(); releaseGroupForm = null;
  $('group-compose').hidden = true;
  $('group-compose').replaceChildren();
  $('group-picker').hidden = !pickingGroup;
  $('group-selected').textContent = '已选 ' + selectedForGroup.size + ' 项';
  $('group-mode').textContent = pickingGroup ? '退出多选' : '批量派单';
  $('group-mode').setAttribute('aria-pressed', String(pickingGroup));
  if (pickingGroup && selectedForGroup.size) showBatchTargets();
}

function clearGroup() {
  pickingGroup=false; selectedForGroup.clear(); groupSelection();
}
const state = {
  role: 'personal', personal: 'assigned', personalChosen: false, workspaces: [], workspace: null,
  loaded: false, issues: [], context: null, generation: 0, detail: 0,
  filter: 'open', categories: [], owner: undefined, query: '', visible: batch, updated: null
};
try { if (localStorage.getItem('board-view') === 'team') state.role = 'team'; } catch { /* Session only. */ }

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function notice(message = '', isError = false) {
  $('notice').textContent = message;
  $('notice').hidden = !message;
  $('notice').dataset.error = String(isError);
}

function pressed(selector, key, selected) {
  document.querySelectorAll(selector).forEach((node) => {
    node.setAttribute('aria-pressed', String(node.dataset[key] === selected));
  });
}

function resetFilters() {
  state.filter = 'open';
  state.owner = undefined;
  state.query = '';
  state.categories = [];
  state.visible = batch;
  $('search').value = '';
}

function optionsForRole() {
  return state.role === 'team'
    ? ['open', 'overdue', 'blocked', 'review', 'unassigned', 'today', 'working', 'finished', 'all']
    : ['open', 'working', 'today', 'overdue', 'blocked', 'review', 'finished', 'all'];
}

function categoryOptions(rows) {
  const categories = new Map();
  for (const row of rows) {
    const value = model.categoryOf(row);
    if (value) categories.set(value, value);
  }
  return [...categories.values()].sort((a, b) => a.localeCompare(b));
}

function setFilter(key) {
  const changed = state.filter !== key;
  state.filter = key;
  state.visible = batch;
  $('filter').value = key;
  pressed('#metrics [data-filter]', 'filter', key);
  for (const row of $('bars').children) {
    row.setAttribute('aria-pressed', String(state.owner !== undefined && row.dataset.owner === (state.owner || '')));
  }
  if (changed && key.startsWith('category:') && state.workspace) {
    refresh(state.workspace.id, true);
    return;
  }
  renderList();
}

function drawMetrics(rows, today) {
  const keys = state.role === 'team' ? ['overdue', 'blocked', 'review', 'unassigned'] : ['working', 'today', 'overdue'];
  const metrics = $('metrics');
  if (metrics.dataset.role !== state.role) {
    metrics.dataset.role = state.role;
    metrics.replaceChildren(...keys.map((key) => {
      const button = el('button', 'metric');
      button.type = 'button';
      button.dataset.filter = key;
      button.append(el('span', 'metric-label', model.filters[key]), el('strong'));
      button.onclick = () => setFilter(state.filter === key ? 'open' : key);
      return button;
    }));
  }
  for (const button of metrics.children) {
    const key = button.dataset.filter;
    const count = rows.filter((row) => model.matches(row, key, today)).length;
    button.dataset.tone = count > 0 ? ({ overdue: 'risk', blocked: 'warn' }[key] || '') : '';
    button.setAttribute('aria-label', model.filters[key] + '，' + count + ' 项');
    button.setAttribute('aria-pressed', String(state.filter === key));
    button.querySelector('strong').textContent = count;
  }
}

function drawLoads(rows) {
  $('loads').hidden = state.role !== 'team';
  if (state.role !== 'team') return;
  const loads = model.workload(rows, state.context.names);
  const max = loads[0]?.count || 1;
  const bars = loads.map(({ key, name, count }) => {
    const button = el('button', 'workload-row');
    button.type = 'button';
    button.dataset.owner = key || '';
    button.setAttribute('aria-pressed', String(state.owner === key));
    button.setAttribute('aria-label', name + '，' + count + ' 项未完成');
    const track = el('span', 'track');
    const bar = el('i');
    bar.style.width = (100 * count / max) + '%';
    track.append(bar);
    button.append(el('span', '', name), track, el('strong', '', count));
    button.onclick = () => {
      state.owner = state.owner === key ? undefined : key;
      setFilter('open');
      $('list-heading').scrollIntoView({ block: 'nearest' });
    };
    return button;
  });
  $('bars').replaceChildren(...(bars.length ? bars : [el('p', 'empty', '当前没有未完成任务。')]));
}

function status(issue, today) {
  const label = model.statusLabel(issue);
  const node = el('span', 'status', issue.statusDirectoryAvailable === false ? label + ' · 原始状态' : label);
  if (issue.statusColor && /^[#a-z0-9(),.% -]{1,80}$/i.test(issue.statusColor)) node.dataset.color = issue.statusColor;
  if (issue.statusDirectoryAvailable === false) node.title = '状态目录不可用，当前显示 CLI 返回的原始状态';
  if (model.matches(issue, 'blocked', today)) node.dataset.tone = 'risk';
  else if (model.matches(issue, 'review', today)) node.dataset.tone = 'review';
  else if (model.matches(issue, 'working', today)) node.dataset.tone = 'active';
  return node;
}

function projectName(issue) {
  return state.context.projects[issue.project] || (issue.project ? '项目 · ' + issue.project.slice(0, 8) : '无项目');
}

function issueRow(issue, today) {
  const item = el('li');
  const button = el('button', 'issue-row');
  if (issue.id===readingId) button.setAttribute('aria-current','true');
  button.type = 'button';
  const top = el('span', 'issue-meta');
  top.append(el('span', 'issue-key', issue.identifier), status(issue, today));
  if (issue.priority === 'high' || issue.priority === 'urgent') top.append(el('span', 'priority', model.priorities[issue.priority] + '优先级'));
  const bottom = el('span', 'issue-bottom');
  if (state.role === 'team' || state.personal === 'created') bottom.append(el('span', '', model.actorName(issue.assignee, state.context.names)));
  if (issue.project) bottom.append(el('span', '', projectName(issue)));
  if (issue.due) {
    const late = model.matches(issue, 'overdue', today);
    const now = model.matches(issue, 'today', today);
    bottom.append(el('span', late ? 'due-late' : now ? 'due-today' : '',
      late ? '已逾期 · ' + issue.due : now ? '今天到期' : '截止 ' + issue.due));
  }
  button.append(top, el('span', 'issue-title', issue.title));
  if (bottom.childNodes.length) button.append(bottom);
  if (pickingGroup) {
    const choose = el('input');
    choose.type='checkbox';choose.checked=selectedForGroup.has(issue.id);
    choose.setAttribute('aria-label','选择工单 '+issue.identifier);
    choose.onchange=()=>{
      if(choose.checked && selectedForGroup.size>=20){choose.checked=false;notice('每批最多 20 条工单。');return;}
      if(choose.checked)selectedForGroup.add(issue.id);else selectedForGroup.delete(issue.id);
      groupSelection();
    };
    item.className='select-issue';
    button.onclick=()=>choose.click();
    item.append(choose);
  } else button.onclick = () => openDetail(issue,button);
  item.append(button);
  if (!pickingGroup) {
    item.className='reference-row';
    if(!taskPage)item.append(issueReference(state.workspace,state.workspaces,issue.identifier,issue.referenceHash));
  }
  return item;
}

function drawList(rows, today) {
  const filtered = rows.filter((row) => model.matches(row, state.filter, today) &&
    (state.owner === undefined || row.assignee === state.owner) &&
    (!state.query || (row.identifier + ' ' + row.title + ' ' + (row.status || '') + ' ' + (row.statusName || '') + ' ' + (row.statusCategory || '')).toLocaleLowerCase().includes(state.query)));
  $('list-count').textContent = filtered.length + ' 项';
  $('issues').replaceChildren(...filtered.slice(0, state.visible).map((issue) => issueRow(issue, today)));
  $('empty').hidden = filtered.length > 0;
  $('empty-action').hidden = filtered.length > 0;
  $('empty').textContent = state.query || state.filter !== 'open' || state.owner !== undefined
    ? '没有符合当前条件的任务。'
    : state.role === 'personal' && state.personal === 'assigned' ? '当前没有分配给你的未完成任务。'
    : state.role === 'personal' ? '你创建的任务中没有未完成项。' : '工作区当前没有未完成任务。';
  $('show-more').hidden = filtered.length <= state.visible;
  $('show-more').textContent = '再显示 ' + Math.min(batch, Math.max(0, filtered.length - state.visible)) + ' 项';
  $('owner-filter').hidden = state.owner === undefined;
  if (state.owner !== undefined) $('clear-owner').textContent = model.actorName(state.owner, state.context.names) + ' ×';
}

function renderList() {
  if (!state.loaded || !state.sorted) return;
  if (state.day !== model.dateKey()) return render();
  drawList(state.sorted, state.day);
}

function render() {
  pressed('[data-role]', 'role', state.role);
  pressed('[data-scope]', 'scope', state.personal);
  if (!state.loaded) return;
  if (state.role === 'personal' && !state.context.self) {
    $('overview').hidden = true;
    notice('暂时无法识别当前 Multica 账号。请检查当前 CLI profile 的授权和服务连接后刷新。', true);
    return;
  }
  const degraded = state.context.unavailable.filter((key) => key !== 'account');
  notice(degraded.length ? '部分目录暂不可用，相关任务将显示简短标识。' : '');
  $('overview').hidden = false;
  const rows = model.scoped(state.issues, state.role, state.personal, state.context.self);
  const today = model.dateKey();
  const team = state.role === 'team';
  $('heading').textContent = team ? '团队概览' : '我的工作';
  $('summary').textContent = state.partial ? '已载入 ' + state.issues.length + ' 项，正在读取其余任务…'
    : rows.filter(model.isOpen).length + ' 项未完成 · 共 ' + rows.length + ' 项';
  $('as-of').textContent = state.updated.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) + ' 更新';
  $('personal-scope').hidden = team;
  for (const node of document.querySelectorAll('[data-scope]')) {
    const own = model.scoped(state.issues, 'personal', node.dataset.scope, state.context.self);
    node.textContent = (node.dataset.scope === 'assigned' ? '我负责' : '我创建') + ' · ' + own.filter(model.isOpen).length;
  }
  const options = optionsForRole().map((key) => new Option(model.filters[key], key));
  state.categories = categoryOptions(rows);
  for (const value of state.categories) options.push(new Option('状态分类 · ' + value, 'category:' + value));
  $('filter').replaceChildren(...options);
  $('filter').value = state.filter;
  drawMetrics(rows, today);
  drawLoads(rows);
  state.day = today;
  state.sorted = model.sortIssues(rows, today);
  drawList(state.sorted, today);
}

function detailFields(pairs) {
  const grid = el('dl');
  for (const [label, value] of pairs) grid.append(el('dt', '', label), el('dd', '', value));
  return grid;
}

let reader, readingId, listPosition;
const readingTrail=[];
const splitScreen=matchMedia('(min-width: 900px)');
function selectedRow() {return $('issues').querySelector('[aria-current]');}
function revealRow() {selectedRow()?.scrollIntoView({block:'nearest'});}
function setExpanded(expanded) {
  const toggle=$('expand-detail');
  toggle.setAttribute('aria-pressed',String(expanded));
  toggle.textContent=expanded?'显示列表':'展开阅读';
  $('detail').classList.toggle('expanded',expanded);
  if (!expanded && splitScreen.matches) revealRow();
}
$('expand-detail').onclick=()=>setExpanded(!$('detail').classList.contains('expanded'));
splitScreen.onchange=()=>{
  if ($('detail').hidden) return;
  setExpanded(false);
  if (document.activeElement===document.body) $('back').focus({preventScroll:true});
};
async function openDetail(issue,button,viaTree=false,position=0,restore,retrying=false) {
  if(!viaTree && !retrying && readingId===issue.id && !$('detail').hidden)return;
  if(taskPage&&!taskContext)return;
  if(taskPage){if(pinned?.id!==issue.id)pinned=null;taskLabel(issue);}
  const manual=taskPage&&issue.id!==taskContext.target.id;
  if(!viaTree)readingTrail.length=0;
  if ($('detail').hidden) listPosition=$('board-pane').scrollTop;
  readingId=issue.id;
  selectedRow()?.removeAttribute('aria-current');
  button?.setAttribute('aria-current','true');
  $('reading-key').textContent=issue.identifier;
  $('reading-key').title=issue.identifier+' · '+issue.title;
  reader?.dispose();
  const seq = ++state.detail;
  const ws = state.workspace;
  const fresh = takeFreshTargets();
  const initialClaim = IssueActions.readState({workspaceId:ws.id, issueId:issue.id}, fresh);
  $('detail').hidden = false;
  if (splitScreen.matches) revealRow();
  $('detail').scrollTop=0;
  const initialHead = el('div', 'detail-meta');
  initialHead.append(el('span', 'issue-key', issue.identifier), status(issue, model.dateKey()));
  if(!taskPage)initialHead.append(issueReference(ws,state.workspaces,issue.identifier,issue.referenceHash));
  const initialFields = [['负责人', model.actorName(issue.assignee, state.context.names)],
    ['项目', projectName(issue)], ['优先级', model.priorities[issue.priority] || issue.priority || '未设置'],
    ['截止日期', issue.due || '未设置']];
  const initialActions = el('div', 'issue-actions');
  const initialNodes = [initialHead, el('h2', 'detail-title', issue.title), initialActions, detailFields(initialFields),
    el('h3', '', '任务描述'), el('p', 'muted', '')];
  if(taskPage)$('notice').before($('task-navigation'));
  $('detail-body').replaceChildren(...initialNodes);
  releaseIssueActions?.();
  releaseWriteback?.();
  releaseAgentRelay?.();
  if(taskPage)initialActions.append($('task-navigation'));
  if(!manual){
    const operations = el('div', 'detail-operations');
    initialActions.append(operations);
    releaseWriteback = MulticaWriteback.mount(operations,{workspaceId:ws.id,issueId:issue.id});
    releaseAgentRelay = MulticaAgentRelay.mount(operations,{workspaceId:ws.id,issueId:issue.id});
  }else releaseWriteback=releaseAgentRelay=null;
  releaseIssueActions = IssueActions.mount(initialActions, ws, issue, initialClaim, fresh,()=>taskPage?followTask():$('back').click());
  notice();
  $('back').focus({preventScroll:true});
  const loading=setTimeout(()=>{if(seq===state.detail)initialNodes[5].textContent='正在读取完整描述…';},180);
  try {
    const row = await BoardBridge.read('boardDetail', { workspaceId: ws.id, issueId: issue.id, fresh });
    if (seq !== state.detail) return;
    notice();
    const head = el('div', 'detail-meta');
    head.append(el('span', 'issue-key', row.identifier), status(row, model.dateKey()));
    head.append(taskPage?taskReference(ws,row):issueReference(ws,state.workspaces,row.identifier,row.referenceHash));
    const fields = [['负责人', model.actorName(row.assignee, state.context.names)],
      ['项目', projectName(row)], ['优先级', model.priorities[row.priority] || row.priority], ['截止日期', row.due || '未设置']];
    if (row.blockers) fields.push(['阻塞依赖', row.blockers + ' 项']);
    if (row.updated) fields.push(['最近更新', new Date(row.updated).toLocaleString('zh-CN')]);
    reader=IssueReader.mount(row,ws,state.context.names,()=>seq===state.detail);
    // Leave the mounted picker and its focus intact while the description arrives.
    initialHead.replaceWith(head);
    initialNodes[1].replaceWith(el('h2','detail-title',row.title));
    initialNodes[3].replaceWith(detailFields(fields));
    const tree=relationPanel(row,ws,()=>seq===state.detail,(item,expanded)=>{
      if(seq!==state.detail)return;
      readingTrail.push({issue:{id:row.id,identifier:row.identifier,title:row.title,status:row.status},position:$('detail').scrollTop,expanded});
      openDetail(item,null,true);
    },readingTrail.length?()=>{
      const prior=readingTrail.pop();if(prior)openDetail(prior.issue,null,true,prior.position,prior.expanded);
    }:null,restore);
    initialActions.after(tree);
    if(viaTree)tree.open=true;
    initialNodes[5].replaceWith(reader.root);
    if(position)$('detail').scrollTop=position;
    releaseIssueActions?.updateLinks(row);
  } catch (error) {
    if (seq === state.detail) {
      initialNodes[5].textContent = error.message || '任务详情读取失败。';
      const retry=el('button','more-action','重新读取详情');
      retry.onclick=()=>{if(seq===state.detail){freshTargets=true;openDetail(issue,button,viaTree,position,restore,true);}};
      initialNodes[5].append(retry);
      if (readingTrail.length){
        const back=el('button','more-action','返回上一层任务');
        back.onclick=()=>{const prior=readingTrail.pop();if(prior)openDetail(prior.issue,null,true,prior.position);};
        initialNodes[5].append(back);
      }
    }
  } finally {clearTimeout(loading);}
}

function closeDetail() {
  if ($('detail').hidden) return;
  if(taskPage){$('notice').before($('task-navigation'));pinned=null;taskLabel();}
  readingId=undefined;
  readingTrail.length=0;
  selectedRow()?.removeAttribute('aria-current');
  reader?.dispose();reader=null;
  state.detail++;
  releaseIssueActions?.();
  releaseIssueActions = null;
  releaseWriteback?.();
  releaseWriteback = null;
  releaseAgentRelay?.();
  releaseAgentRelay = null;
  $('detail').hidden = true;
  setExpanded(false);
  $('board-pane').scrollTop=listPosition;
  $('detail-body').replaceChildren();
}

function takeFreshTargets() {
  const fresh = freshTargets;
  freshTargets = false;
  return fresh;
}

function displayPage(context, issues, partial) {
  state.context = context;
  state.issues = Array.from(issues.values());
  state.partial = partial;
  if (!state.personalChosen) state.personal = model.initialScope(state.issues, context.self);
  state.updated = new Date();
  state.loaded = true;
  render();
}

async function refresh(selectedId = state.workspace?.id, fresh = false) {
  const seq = ++state.generation;
  BoardBridge.leaveWorkspace();
  if (!selectedId&&!taskPage) {
    try { selectedId = sessionStorage.getItem('board-last-workspace') || undefined; } catch { /* Optional startup hint. */ }
  }
  freshTargets = fresh;
  state.sorted = null;
  state.loaded = false;
  state.context = null;
  state.issues = [];
  closeDetail();
  clearGroup();
  $('overview').hidden = true;
  $('workspace').disabled = true;
  $('refresh').disabled = true;
  notice('正在读取看板…');
  try {
    const {spaces, workspace, context, first, viewId} = await BoardBridge.read('boardOverview', {selectedId, fresh});
    if (seq !== state.generation) { BoardBridge.release(viewId); return; }
    state.workspaces = spaces;
    state.workspace = workspace;
    $('workspace').replaceChildren(...spaces.map((ws) => new Option(ws.name, ws.id)));
    if (!state.workspace) {
      $('workspace').add(new Option(spaces.length ? '选择工作区' : '无可用工作区', ''), 0);
      $('workspace').value = '';
      notice(spaces.length ? '选择一个 Multica 工作区以查看看板。' : '当前账号没有可用的 Multica 工作区。');
      return;
    }
    const workspaceId = state.workspace.id;
    BoardBridge.enterWorkspace(viewId, workspaceId);
    if(!taskPage)try { sessionStorage.setItem('board-last-workspace',workspaceId); } catch { /* Optional startup hint. */ }
    $('workspace').value = workspaceId;
    $('workspace').disabled = taskPage||spaces.length < 2;
    const issues = new Map();
    let page = first;
    let offset = 0;
    while (seq === state.generation) {
      for (const issue of page.issues) issues.set(issue.id, issue);
      if (page.nextOffset === null) break;
      if (!Number.isSafeInteger(page.nextOffset) || page.nextOffset <= offset) throw new Error('分页位置无效，请刷新。');
      if (!state.loaded) displayPage(context, issues, true);
      if ($('detail').hidden) notice('正在读取看板 · 已读取 ' + issues.size + ' 项');
      offset = page.nextOffset;
      page = await BoardBridge.read('boardPage', { workspaceId, offset, fresh });
    }
    if (seq !== state.generation) return;
    displayPage(context, issues, false);
  } catch (error) {
    if (seq === state.generation) {
      state.loaded = false;
      state.sorted = null;
      state.context = null;
      state.issues = [];
      clearGroup();
      closeDetail();
      $('overview').hidden = true;
      state.workspace = null;
      state.workspaces = [];
      BoardBridge.leaveWorkspace();
      $('workspace').replaceChildren(new Option('工作区', ''));
      if (error.code === 'MULTICA_LOGIN_REQUIRED' || error.code==='MULTICA_CLI_MISSING') { notice(); CliSetup.detect(false); } else {
        notice(error.message || '看板读取失败，请刷新重试。', true);
      }
    }
  } finally {
    if (seq === state.generation) {
      $('refresh').disabled = false;
      $('workspace').disabled = taskPage||state.workspaces.length < 2;
    }
  }
}

document.querySelectorAll('[data-role]').forEach((node) => node.onclick = () => {
  clearGroup();
  state.role = node.dataset.role;
  try { localStorage.setItem('board-view', state.role); } catch { /* Session only. */ }
  closeDetail();
  resetFilters();
  render();
});
document.querySelectorAll('[data-scope]').forEach((node) => node.onclick = () => {
  clearGroup();
  state.personalChosen = true;
  state.personal = node.dataset.scope;
  resetFilters();
  render();
});
$('refresh').onclick = async () => {
  if($('refresh').disabled)return;
  $('refresh').disabled=true;
  try {await (taskPage?followTask(true):CliSetup.detect());}finally{$('refresh').disabled=false;}
};
$('empty-action').onclick = () => { resetFilters(); if(taskPage)followTask(true);else refresh(state.workspace?.id, true); };
$('workspace').onchange = () => { state.personalChosen = false; resetFilters(); refresh($('workspace').value, true); };
$('filter').onchange = () => setFilter($('filter').value);
$('search').oninput = () => { state.query = $('search').value.trim().toLocaleLowerCase(); state.visible = batch; renderList(); };
$('clear-owner').onclick = () => { state.owner = undefined; setFilter('open'); };
$('show-more').onclick = () => { state.visible += batch; renderList(); };
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&!e.isComposing&&!e.defaultPrevented&&!$('detail').hidden&&
    ($('detail').contains(e.target)||e.target===document.body)&&!e.target.matches('select,input,textarea')&&!document.querySelector('.reader-dialog[open]')) $('back').click();
});
$('back').onclick = () => {
  const target=selectedRow() || $('search');
  closeDetail();
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'nearest'});
};
$('group-mode').onclick = () => {
  closeDetail();
  pickingGroup=!pickingGroup;selectedForGroup.clear();groupSelection();renderList();
};
async function showBatchTargets() {
  const chosen=state.issues.filter(i=>selectedForGroup.has(i.id));
  if(!pickingGroup || !chosen.length)return;
  releaseGroupForm?.();const box=$('group-compose');box.hidden=false;
  const guard=el('p','claim-status','正在读取本机目标…');box.replaceChildren(guard);
  try {
    const info=await BoardBridge.read('boardDestinations',{workspaceId:state.workspace.id, progressive:true, fresh:takeFreshTargets()});
    if(box.contains(guard))releaseGroupForm=TargetPicker.mount(box,state.workspace,chosen,info);
  }catch(e){if(box.contains(guard))guard.textContent=e.message;}
}
render();
function resetTaskView(){
  ++taskGeneration;++state.generation;BoardBridge.resetTask();
  taskContext=pinned=manualItem=null;closeDetail();clearGroup();
  state.loaded=false;state.workspace=null;state.workspaces=[];state.context=null;state.issues=[];state.sorted=null;
  $('issues').replaceChildren();$('workspace').replaceChildren();$('workspace').disabled=true;
  $('overview').hidden=true;$('reading-key').textContent='';$('reading-key').title='';
  $('task-caption').textContent='当前对话';$('task-return').hidden=$('task-pin').hidden=true;
  $('refresh').disabled=false;notice();
}
async function followTask(fresh=false){
  const keep=fresh&&pinned?{...pinned,revision:taskContext.revision}:null;
  resetTaskView();if(document.hidden)return;
  const seq=taskGeneration,ids=new URLSearchParams(location.search).getAll('session');
  notice('正在核对当前对话…');
  try{
    if(ids.length!==1||!ids[0])throw Error();
    const context=await BoardBridge.resolveTask(ids[0]);
    if(seq!==taskGeneration)return;
    if(context.state==='unbound'){notice('当前对话尚未关联工单。可在全局看板浏览工单。');return;}
    if(context.state!=='bound_current')throw Error();
    taskContext=context;taskLabel();
    await refresh(context.workspaceId,fresh);
    if(seq!==taskGeneration)return;
    if(!state.loaded||state.workspace?.id!==context.workspaceId)throw Error();
    const item=keep&&keep.revision===context.revision&&state.issues.find(x=>x.id===keep.id&&x.referenceHash===keep.referenceHash);
    const target=item||state.issues.find(x=>x.id===context.target.id)||context.target;
    if(!item&&(target.identifier!==context.target.identifier||target.referenceHash!==context.target.referenceHash))throw Error();
    pinned=item||null;await openDetail(target);
  }catch{
    if(seq!==taskGeneration)return;
    resetTaskView();notice('当前对话或承接归属待核对。请返回对应对话后刷新。',true);
  }
}
if(taskPage){
  $('cli-status').hidden=true;$('group-mode').hidden=true;$('task-navigation').hidden=false;
  $('task-return').onclick=()=>followTask();
  $('task-pin').onclick=()=>{if(pinned)return followTask();pinned=manualItem;taskLabel(manualItem);};
  BoardBridge.subscribeTask(()=>followTask());
  window.addEventListener('pagehide',resetTaskView);
  window.addEventListener('pageshow',e=>{if(e.persisted)followTask();});
  window.addEventListener('popstate',()=>followTask());
  document.addEventListener('visibilitychange',()=>document.hidden?resetTaskView():followTask());
  followTask();
}else CliSetup.init((fresh=true) => refresh(state.workspace?.id,fresh),()=>{
  BoardBridge.leaveWorkspace();
  ++state.generation;state.loaded=false;state.workspace=null;state.workspaces=[];state.issues=[];state.context=null;state.sorted=null;closeDetail();clearGroup();$('overview').hidden=true;$('workspace').replaceChildren(new Option('工作区',''));$('workspace').disabled=true;$('refresh').disabled=false;notice();
});
