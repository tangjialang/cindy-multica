const tools = new Set(['list_issues', 'get_issue', 'search_issues', 'set_issue_status',
  'create_issue', 'update_issue', 'assign_issue', 'list_issue_comments',
  'list_multica_catalog', 'list_issue_runs', 'get_inbox_count', 'get_multica_version',
  'get_multica_daemon_status', 'get_multica_user_profile', 'multica_cli_account', 'get_multica_cli_onboarding',
  'get_multica_chat_history', 'list_multica_environments']);
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const referenceSelectionPath = 'multica-bridge/reference-selection-v3.json';
const referenceAssociationPath = 'multica-bridge/reference-associations-v1.json';
let referenceSelectionFlight;
let referenceSelectionCache;
let referenceSelectionWrite = Promise.resolve();
let referenceAssociationCache;
const opaqueHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value) ? value.toLowerCase() : null;
function validReferenceSelections(value) {
  const rows = Array.isArray(value?.selections) ? value.selections : [];
  const selections = rows.map(row => ({instance:opaqueHash(row?.instance),space:opaqueHash(row?.space)}))
    .filter(row => row.instance && row.space).slice(-8);
  return {version:3,selections};
}
async function libraryRequest(params) {
  if (typeof cindy.send !== 'function') return null;
  try {
    const result = await cindy.send({type:'library-request',...params});
    return result && typeof result === 'object' ? result : null;
  } catch { return null; }
}
async function readReferenceSelections() {
  if (referenceSelectionCache) return referenceSelectionCache;
  if (!referenceSelectionFlight) referenceSelectionFlight = (async () => {
    const opened = await libraryRequest({op:'open'});
    if (!opened?.ok) return validReferenceSelections(null);
    const result = await libraryRequest({op:'read',path:referenceSelectionPath});
    if (!result?.ok || typeof result.content !== 'string') return validReferenceSelections(null);
    try { return validReferenceSelections(JSON.parse(result.content)); } catch { return validReferenceSelections(null); }
  })().catch(() => validReferenceSelections(null));
  referenceSelectionCache = await referenceSelectionFlight;
  referenceSelectionFlight = null;
  return referenceSelectionCache;
}
function writeReferenceSelections(next) {
  const value=validReferenceSelections(next);
  referenceSelectionCache=value;
  referenceSelectionWrite=referenceSelectionWrite.then(async()=>{
    const opened=await libraryRequest({op:'open'});
    if (!opened?.ok) return;
    const content=JSON.stringify(value);
    await libraryRequest({op:'write',path:referenceSelectionPath,content});
  }).catch(()=>{});
  return referenceSelectionWrite;
}
function validReferenceAssociations(value) {
  const rows=Array.isArray(value?.associations)?value.associations:[];
  const associations=rows.map(row=>({hash:opaqueHash(row?.hash),instance:opaqueHash(row?.instance),space:opaqueHash(row?.space),
    revision:opaqueHash(row?.revision),session:opaqueHash(row?.session),issue:opaqueHash(row?.issue),workspace:opaqueHash(row?.workspace),
    requestKey:typeof row?.requestKey==='string'&&/^[A-Za-z0-9_-]{1,160}$/.test(row.requestKey)?row.requestKey:null,
    taskId:typeof row?.taskId==='string'&&row.taskId.length<=160?row.taskId:null,executionId:typeof row?.executionId==='string'&&row.executionId.length<=160?row.executionId:null,
    createdAt:Number.isSafeInteger(row?.createdAt)?row.createdAt:Date.now()})).filter(row=>row.hash&&row.instance&&row.space&&row.revision&&row.session&&row.issue&&row.workspace).slice(-100);
  return {version:1,associations};
}
async function readReferenceAssociations() {
  if(referenceAssociationCache)return referenceAssociationCache;
  const opened=await libraryRequest({op:'open'});
  if(!opened?.ok)return validReferenceAssociations(null);
  const result=await libraryRequest({op:'read',path:referenceAssociationPath});
  if(!result?.ok||typeof result.content!=='string')return validReferenceAssociations(null);
  try{return validReferenceAssociations(JSON.parse(result.content));}catch{return validReferenceAssociations(null);}
}
async function saveReferenceAssociation(association) {
  const current=await readReferenceAssociations();
  const next=current.associations.filter(row=>row.hash!==association.hash);
  next.push(association);
  const value=validReferenceAssociations({associations:next});
  referenceAssociationCache=value;
  const opened=await libraryRequest({op:'open'});
  if(!opened?.ok)return;
  await libraryRequest({op:'write',path:referenceAssociationPath,content:JSON.stringify(value)});
}
async function prepareReferencePickerArgs(args) {
  const next={...(args||{})};
  if (!next.instance || !next.space) {
    const saved=await readReferenceSelections();
    const candidate=saved.selections.find(row=>!next.instance || row.instance===next.instance);
    if (candidate) { next.instance ??= candidate.instance; next.space ??= candidate.space; }
  }
  return next;
}
async function reconcileReferenceSelection(args,result) {
  const current=validReferenceSelections(await readReferenceSelections());
  const instance=opaqueHash(result?.instance), space=opaqueHash(result?.space);
  const stale=String(result?.stale||'');
  if (stale==='instance') {
    const removed=opaqueHash(args?.instance);
    return writeReferenceSelections({selections:current.selections.filter(row=>row.instance!==removed)});
  }
  if (stale==='space') {
    const removedInstance=opaqueHash(args?.instance);
    return writeReferenceSelections({selections:current.selections.filter(row=>!(row.instance===removedInstance && row.space===opaqueHash(args?.space)))});
  }
  if (instance && space) {
    const selections=current.selections.filter(row=>row.instance!==instance);
    selections.push({instance,space});
    return writeReferenceSelections({selections});
  }
}

function dispatchError(code, message) {
  return Object.assign(new Error(message), { code });
}

async function worker(method, params, callId) {
  const response = await cindy.node.request({ method, params, callId,
    timeoutMs: ['boardWritebackCommit','boardAgentCommit','boardAgentFinalizeCommit'].includes(method) ? 60000 : 45000 });
  if (!response.ok) throw dispatchError('MULTICA_WORKER_FAILED', '无法调用 Multica 插件进程。');
  if (!response.result.ok) throw dispatchError(response.result.errorCode, response.result.message);
  return response.result.result;
}

const boardChannel = new BroadcastChannel('multica-bridge-board');
const boardReads = new Set(['boardRelease','boardOverview', 'boardWorkspaces', 'boardContext', 'boardPage', 'boardLoginStatus']);
const readerMethods = new Set(['boardDetail','boardDiscussion','boardDocument','boardRelations']);
const boardActions = new Set(['boardInstall','boardBeginLogin','boardClaim', 'boardRetryClaim', 'boardBatchClaim', 'openBoardIssue', 'prepareConversationTransfer']);
const pendingBoardReads = new Set();
const writebackPreviews = new Map();
const writebackReads = new Set(['boardWritebackOptions']);
const writebackActions = new Set(['boardWritebackPreview','boardWritebackConfirm']);
const writebackKey = ({viewId,detailId}) => viewId + ':' + detailId;
const writebackTTL = 180000;
const writebackJournal = 'multica-bridge.mcp-writeback.v1.';
const agentRelayPreviews = new Map();
const agentRelayReads = new Set(['boardAgentOptions','boardAgentStatus']);
const agentRelayActions = new Set(['boardAgentPreview','boardAgentConfirm','boardAgentFinalizePreview','boardAgentFinalizeConfirm']);
const agentRelayKey = ({viewId,detailId}, phase='relay') => viewId + ':' + detailId + ':' + phase;
const agentRelayTTL = 180000;
const agentRelayJournal = 'multica-bridge.agent-relay.v1.';

async function captureBinding(route,guard) {
  const service=await loadClaims();
  const state=await service.inspectAgent(route,guard.accountId);
  guard.current();
  if(['outside_workspace','existing_receipt','delivery_uncertain','writeback_unconfirmed','task_submit_unconfirmed'].includes(state.outcome))
    throw dispatchError('CINDY_BINDING_MISMATCH','承接或回写尚未核实，请先核对原工单。');
  return {accountId:guard.accountId,version:state.handoffVersion||null,requestKey:state.requestKey||null};
}
async function guardedCommit(binding,expected,guard,check,action){
  await guard.verify();
  return (await loadClaims()).withBinding(binding,expected,job=>{
    guard.current();check();
    if((job?.requestKey||null)!==expected.requestKey)throw dispatchError('CINDY_BINDING_MISMATCH','承接已变化。');
    return action();
  });
}
async function handleWriteback(method, params, guard) {
  if (typeof params.detailId !== 'string' || !/^\d{1,10}(?:-\d{1,10}){3}$/.test(params.detailId)) {
    throw dispatchError('MULTICA_VIEW_CHANGED', '请重新打开当前工单。');
  }
  const key = writebackKey(params);
  const binding = { workspaceId:params.workspaceId, issueId:params.issueId, expectedAccount:guard.accountId,
    _boardProfile:params._boardProfile };
  if (method === 'boardWritebackOptions') return worker(method,binding);
  if (method === 'boardWritebackPreview') {
    for (const [id,row] of writebackPreviews) if (row.until <= Date.now()) writebackPreviews.delete(id);
    if (writebackPreviews.size >= 24) throw dispatchError('MULTICA_WRITEBACK_BUSY', '回写预览暂不可用，请稍后再试。');
    const preview = {until:Date.now()+writebackTTL};
    writebackPreviews.set(key,preview);
    try {
      if(['text','content','comment','sourceCommentId'].some(k=>Object.hasOwn(params,k)))throw dispatchError('MULTICA_INVALID_ARGUMENT','只接受运行标识，不能提交自填正文。');
      preview.binding=await captureBinding(binding,guard);
      const prepared = await worker(method,{...binding,runId:params.runId,agentId:params.agentId});
      guard.current();
      if (writebackPreviews.get(key) !== preview) throw dispatchError('MULTICA_VIEW_CHANGED','请重新预览评论。');
      const saved = localStorage.getItem(writebackJournal + prepared.key);
      if (saved !== null) {
        writebackPreviews.delete(key);
        return {outcome:saved === 'verified' ? 'verified' : 'unknown', message:saved === 'verified'
          ? '这条结果已写回。' : '此前写入尚未确认。请在原工单核对评论。'};
      }
      preview.prepared = prepared;
      preview.token = [...crypto.getRandomValues(new Uint32Array(4))].join('-');
      return {token:preview.token, target:prepared.target};
    } catch (error) {
      if (writebackPreviews.get(key) === preview) writebackPreviews.delete(key);
      throw error;
    }
  }
  const preview = writebackPreviews.get(key);
  if (!preview?.prepared || preview.confirming || preview.token !== params.token || preview.until <= Date.now() ||
      preview.prepared.input.issueId !== params.issueId) {
    throw dispatchError('MULTICA_WRITEBACK_EXPIRED', '请重新预览并确认本次回写。');
  }
  const {prepared} = preview;
  const journalKey = writebackJournal + prepared.key;
  preview.confirming = true;
  try {
    const snippet = prepared.target.text.replace(/\s+/g,' ').slice(0,95);
    const answer = await cindy.confirm({body:('将评论写回「'+prepared.target.workspace.slice(0,65)+'」的 '+
      prepared.target.issue+' · '+String(prepared.target.agentName||'').slice(0,40)+' · '+String(prepared.target.runId||'').slice(0,12)+'？\n'+snippet+(snippet.length < prepared.target.text.length ? '…' : '')).slice(0,290),
      confirmText:'写回评论',cancelText:'取消'});
    if (answer?.ok !== true || answer.confirmed !== true) return {outcome:'cancelled',message:'本次回写未获确认。'};
    guard.current();
    if (writebackPreviews.get(key) !== preview || preview.until <= Date.now()) {
      throw dispatchError('MULTICA_WRITEBACK_EXPIRED','当前工单或评论已变化，请重新预览。');
    }
    return await guardedCommit(binding,preview.binding,guard,()=>{
      if(writebackPreviews.get(key)!==preview||preview.until<=Date.now())throw dispatchError('MULTICA_WRITEBACK_EXPIRED','预览已失效。');
    },async()=>{
    if (localStorage.getItem(journalKey) !== null) return {outcome:'unknown',message:'已有该结果的回写记录，请到原工单核对。'};
    localStorage.setItem(journalKey, 'pending');
    if (localStorage.getItem(journalKey) !== 'pending') throw dispatchError('MULTICA_WRITEBACK_STORAGE','无法保存防重记录，请稍后重试。');
    const result = await worker('boardWritebackCommit',{...prepared,_boardProfile:binding._boardProfile});
    if (result.outcome === 'verified') localStorage.setItem(journalKey,'verified');
    if (result.outcome === 'blocked') localStorage.removeItem(journalKey);
    return result;
    });
  } finally {
    if (writebackPreviews.get(key) === preview) writebackPreviews.delete(key);
  }
}

async function handleAgentRelay(method, params, guard) {
  if (typeof params.detailId !== 'string' || !/^\d{1,10}(?:-\d{1,10}){3}$/.test(params.detailId))
    throw dispatchError('MULTICA_VIEW_CHANGED', '请重新打开当前工单。');
  const phase = method.startsWith('boardAgentFinalize') ? 'final' : 'relay';
  const key = agentRelayKey(params, phase);
  const binding = { workspaceId:params.workspaceId, issueId:params.issueId, expectedAccount:guard.accountId,
    _boardProfile:params._boardProfile };
  if (method === 'boardAgentOptions') return worker(method,binding);
  if (method === 'boardAgentStatus') return worker(method,{...binding, agentId:params.agentId,
    commentId:params.commentId, comment:params.comment, requestKey:params.requestKey});
  if (method === 'boardAgentPreview' || method === 'boardAgentFinalizePreview') {
    for (const [id,row] of agentRelayPreviews) if (row.until <= Date.now()) agentRelayPreviews.delete(id);
    if (agentRelayPreviews.size >= 24) throw dispatchError('MULTICA_AGENT_BUSY', '智能体中转预览暂不可用，请稍后再试。');
    const preview={until:Date.now()+agentRelayTTL};
    agentRelayPreviews.set(key,preview);
    try {
      preview.binding=await captureBinding(binding,guard);
      const prepared = method === 'boardAgentPreview'
        ? await worker(method,{...binding,agentId:params.agentId,preset:params.preset})
        : await worker(method,{...binding,agentId:params.agentId,commentId:params.commentId,comment:params.comment,
            requestKey:params.requestKey,status:params.status});
      guard.current();
      if (agentRelayPreviews.get(key)!==preview) throw dispatchError('MULTICA_VIEW_CHANGED','请重新预览本次操作。');
      preview.prepared=prepared;
      preview.token=[...crypto.getRandomValues(new Uint32Array(4))].join('-');
      return {token:preview.token,target:prepared.target,requestKey:prepared.target?.requestKey||prepared.key};
    } catch (error) {
      if (agentRelayPreviews.get(key)===preview) agentRelayPreviews.delete(key);
      throw error;
    }
  }
  const preview=agentRelayPreviews.get(key);
  if (!preview?.prepared || preview.confirming || preview.token!==params.token || preview.until<=Date.now())
    throw dispatchError('MULTICA_AGENT_EXPIRED','请重新预览并确认本次智能体操作。');
  const prepared=preview.prepared;
  const journalKey=(phase==='final'? 'multica-bridge.agent-final.v1.':'multica-bridge.agent-relay.v1.') + (prepared.key||prepared.target?.requestKey);
  preview.confirming=true;
  try {
    const target=prepared.target||{};
    const body=(phase==='final'
      ? '将工单 '+String(target.issue||'').slice(0,60)+' 更新为状态 '+String(target.status||'').slice(0,40)+'？\n'
      : '向工单 '+String(target.issue||'').slice(0,60)+' 的智能体 '+String(target.agent?.name||'').slice(0,80)+' 发布评论并触发运行？\n') +
      (String(target.comment||target.output||'').replace(/\s+/g,' ').slice(0,150));
    const answer=await cindy.confirm({body:body.slice(0,290),confirmText:phase==='final'?'更新状态':'发布并触发',cancelText:'取消'});
    if (answer?.ok!==true || answer.confirmed!==true) return {outcome:'cancelled',message:'本次操作未获确认。'};
    guard.current();
    if (agentRelayPreviews.get(key)!==preview || preview.until<=Date.now()) throw dispatchError('MULTICA_AGENT_EXPIRED','预览已过期，请重新核对。');
    return await guardedCommit(binding,preview.binding,guard,()=>{
      if(agentRelayPreviews.get(key)!==preview || preview.until<=Date.now() || prepared.input.issueId!==params.issueId)throw dispatchError('MULTICA_AGENT_EXPIRED','预览已失效。');
    },async()=>{
    if (localStorage.getItem(journalKey)!==null) return {outcome:'unknown',message:'已有该操作记录，请到原工单核对。'};
    localStorage.setItem(journalKey,'pending');
    if (localStorage.getItem(journalKey)!=='pending') throw dispatchError('MULTICA_AGENT_STORAGE','无法保存防重记录。');
    const result=await worker(phase==='final'?'boardAgentFinalizeCommit':'boardAgentCommit',
      {...prepared,_boardProfile:binding._boardProfile});
    if (result.outcome==='verified') localStorage.setItem(journalKey,'verified');
    if (result.outcome==='blocked') localStorage.removeItem(journalKey);
    return result;
    });
  } finally {
    if (agentRelayPreviews.get(key)===preview) agentRelayPreviews.delete(key);
  }
}
// One handle per successful overview, never a process-wide active workspace.
const views = new Map();
function dispatchGuard(params, method) {
  const view = views.get(params?.viewId);
  function current() {
    if (!view || views.get(params.viewId) !== view || params.workspaceId !== view.workspaceId ||
        params._boardProfile !== view.profile) {
      throw dispatchError('MULTICA_VIEW_CHANGED', '看板已切换，请重新选择并确认。');
    }
  }
  current();
  if (['boardClaim','boardRetryClaim','boardBatchClaim'].includes(method) && params.confirmed !== true)
    throw dispatchError('MULTICA_CONFIRM_REQUIRED','请先确认本次操作。');
  return {current,slug:view.slug, accountId:view.accountId, async verify() {
    current();
    if (!view.accountId || await worker('dispatchAccount', {_boardProfile:view.profile}) !== view.accountId)
      throw dispatchError('MULTICA_ACCOUNT_CHANGED', '无法核对看板账号，请刷新后重新选择。');
    await requireDispatchWorkspace(view.workspaceId, true, view.profile);
    current();
  }};
}
async function verifiedRoute(params,guard){
  guard.current();
  const {workspaceId,issueId,viewId,_boardProfile}=params;
  const issue=await worker('boardDetail',{workspaceId,issueId,viewId,_boardProfile,expectedAccount:guard.accountId,fresh:params.fresh===true});
  guard.current();
  const referenceHash=opaqueHash(issue?.referenceHash);
  if(!referenceHash||issue.id!==issueId||(params.referenceHash!==undefined && opaqueHash(params.referenceHash)!==referenceHash))
    throw dispatchError('MULTICA_INVALID_REFERENCE','缺少可核验的工单引用或工单已变化，请刷新。');
  return {issue,route:{...params,referenceHash}};
}
boardChannel.onmessage = async ({ data }) => {
  if (data?.type === 'releaseView') {
    views.delete(data.viewId);
    for (const key of writebackPreviews.keys()) if (key.startsWith(data.viewId + ':')) writebackPreviews.delete(key);
    for (const key of agentRelayPreviews.keys()) if (key.startsWith(data.viewId + ':')) agentRelayPreviews.delete(key);
    return;
  }
  if (data?.type === 'cancelWriteback') { writebackPreviews.delete(writebackKey(data)); return; }
  if (data?.type === 'cancelAgentRelay') { agentRelayPreviews.delete(agentRelayKey(data,data.phase==='final'?'final':'relay')); return; }
  const read = data?.type === 'read' && (boardReads.has(data.method) || readerMethods.has(data.method) || writebackReads.has(data.method) || agentRelayReads.has(data.method) || ['boardClaimState','boardDestinations','boardReady','boardBatchProgress'].includes(data.method));
  if ((!read && !(data?.type === 'action' && (boardActions.has(data.method) || writebackActions.has(data.method) || agentRelayActions.has(data.method)))) || typeof data.id !== 'string' || data.id.length > 80) return;
  const { id, method, params } = data;
  boardChannel.postMessage({ type: 'accepted', id });
  if (pendingBoardReads.has(id)) return;
  pendingBoardReads.add(id);
  try {
    let result;
    let guard;
    if (!boardReads.has(method) && !['boardBeginLogin','boardReady','openBoardIssue','boardInstall'].includes(method)) {
      guard = dispatchGuard(params,method);
      // The document worker independently verifies account and ownership on both sides of the read.
      if (!(writebackReads.has(method) || writebackActions.has(method) || agentRelayReads.has(method) || agentRelayActions.has(method)) && (!readerMethods.has(method) || method==='boardDetail')) {
        if (params._boardProfile) await worker('verifyDispatchProfile',{expected:params._boardProfile,_boardProfile:params._boardProfile});
        if (!read || params._boardProfile) await guard.verify();
      }
      guard.current();
    }
    if (writebackReads.has(method) || writebackActions.has(method)) result = await handleWriteback(method,params,guard);
    else if (agentRelayReads.has(method) || agentRelayActions.has(method)) result = await handleAgentRelay(method,params,guard);
    else if (method === 'boardRelease') result=await checkCliUpdate();
    else if(method==='boardInstall') result=await installFromRelease(params);
    else if (method === 'boardReady') result = true;
    else if (readerMethods.has(method)) result = await worker(method, {...params, expectedAccount:guard.accountId});
    else if (method === 'boardClaimState') {
      const claims=await loadClaims();
      const {route}=await verifiedRoute(params,guard);
      const state=route.reviewPartial===true?await claims.reviewPartial(route,guard):await claims.inspect(route);
      result={...state,referenceHash:route.referenceHash,pluginVersion:bridgeAgent.split('/')[1]};
    }
    else if (method==='boardClaim'||method==='boardRetryClaim') {
      const {route}=await verifiedRoute(params,guard);
      const service=await loadClaims();
      result=method==='boardClaim'?await service.accept(route,{guard}):await service.retry(route,guard);
    }
    else if (method === 'boardDestinations') result = await (await loadClaims()).destinations(params.workspaceId,params.fresh===true,params.progressive===true,params._boardProfile);
    else if (method === 'boardBatchClaim') result = await (await loadClaims()).batchAccept(params,guard);
    else if (method === 'boardBatchProgress') result = await (await loadClaims()).batchProgress(params);
    else if (method === 'prepareConversationTransfer') {
      const {issue,route}=await verifiedRoute(params,guard);
      const service=await loadClaims();
      const state=await service.inspectAgent(route,guard.accountId);
      guard.current();
      if(!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(guard.slug)||!/^[a-z][a-z0-9]*-\d+$/i.test(issue.identifier))
        throw dispatchError('MULTICA_INVALID_REFERENCE','无法确认工作区短名或编号。');
      const reference='[Multica · '+guard.slug+' · '+issue.identifier+'] · ref:'+route.referenceHash;
      if(params.intent==='associate' && state.outcome==='available'){
        result={mode:'associate_existing',text:reference+'\n请将这张工单关联到当前 Cindy 对话，复用已有成果。不要重新派发、重跑、发评论或修改状态。确认关联后报告当前进度。'};
      }else if(params.intent==='transfer' && state.handoffSessionId && state.handoffVersion===params.sourceVersion){
        const prepared=await service.prepareConversationTransfer(route,{accountId:guard.accountId,referenceHash:route.referenceHash,
          sourceVersion:params.sourceVersion,current:guard.current});
        result={mode:'transfer',expiresAt:prepared.expiresAt,text:reference+'\n请将这张工单切换到当前对话并接续已有成果。不要重复创建任务、评论或更改状态。\nCINDY-MULTICA-TRANSFER/v1/'+prepared.token};
      }else throw dispatchError('CINDY_TRANSFER_UNAVAILABLE','承接已变化或无法核对，请刷新承接状态。');
    }
    else result = await worker(method, params ?? {});
    if (method === 'boardOverview' && result.workspace) {
      const accountId = result.context?.self?.split('/')[1];
      views.set(id, {workspaceId:result.workspace.id, profile:params._boardProfile,slug:result.workspace.slug,accountId});
      result = {...result, viewId:id};
    }
    guard?.current();
    boardChannel.postMessage({ type: 'result', id, result });
  } catch (error) {
    const message = error.code ? error.message : 'Multica 操作未确认，请检查本机登录并刷新。';
    boardChannel.postMessage({ type: 'result', id, error: message, code:error.code });
  } finally {
    pendingBoardReads.delete(id);
  }
};

async function requireDispatchWorkspace(workspaceId, fresh = false, _boardProfile) {
  if (typeof workspaceId !== 'string' || !uuid.test(workspaceId) ||
      !(await worker('boardWorkspaces', {fresh,_boardProfile})).some(space => space.id === workspaceId)) {
    throw dispatchError('MULTICA_WORKSPACE_DENIED', '请核对当前账号的工作区访问权限。');
  }
}

async function findDispatchReply(taskId, outputMessageId, executionId, startedAt, reviewId) {
  // Only the assistant message identified by the terminal receipt can leave Cindy.
  let cursor, matchedPartial=false;
  const cursors = new Set();
  for (;;) {
    const response = await cindy.host.call('cindy_helper', 'get_chat_history', {
      session_ids: [taskId], roles: ['assistant'], limit: 25, order: 'desc',
      ...(startedAt ? { from: new Date(startedAt - 60000).toISOString() } : {}),
      include_rewound: false, include_full_history: false, ...(cursor ? { cursor } : {})
    });
    if (response.isError) {
      throw dispatchError('CINDY_HISTORY_REJECTED', '宿主拒绝了指定委派任务的历史读取。');
    }
    const history = Array.isArray(response.structuredContent?.messages) ? response.structuredContent
      : JSON.parse(response.content.find((item) => item.type === 'text').text);
    if (!Array.isArray(history.messages)) {
      throw dispatchError('CINDY_HISTORY_UNAVAILABLE', '宿主未返回指定委派任务的历史消息。');
    }
    if (reviewId) {
      for (const row of history.messages) {
        if (row.sessionId!==taskId || row.role!=='assistant' || row.agentMeta?.replyToClientId!==executionId) continue;
        if (row.agentMeta.turnCompleted===true && row.agentMeta.assistantPhase==='final_answer') return true;
        if (row.id===reviewId || row.clientId===reviewId) matchedPartial=true;
      }
    }
    const match = history.messages.find((row) => row.sessionId === taskId && row.role === 'assistant' &&
      row.agentMeta?.replyToClientId === executionId && (outputMessageId
        ? row.clientId === outputMessageId || row.id === outputMessageId
        : row.agentMeta?.assistantPhase === 'final_answer' && row.agentMeta?.turnCompleted === true));
    if (typeof match?.content === 'string' && match.content.trim()) return match.content;
    if (!history.nextCursor) break;
    if(cursors.has(history.nextCursor))throw dispatchError('CINDY_HISTORY_UNAVAILABLE','无法完整核对原对话。');
    cursor = history.nextCursor;
    cursors.add(cursor);
  }
  if (reviewId && !matchedPartial) throw dispatchError('REVIEW_MESSAGE','原对话中找不到与回执匹配的中断消息，不能放弃其他轮次。');
  if (!outputMessageId) return null;
  throw dispatchError('CINDY_DELEGATION_REPLY_UNAVAILABLE', '宿主未提供与该委派回执匹配的最终回复。');
}

let claims;
function loadClaimScript(path) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = path;
    script.onerror = () => reject(dispatchError('CINDY_CLAIM_UNAVAILABLE', '无法加载任务承接功能。'));
    script.onload = resolve;
    document.head.append(script);
  });
}

function loadClaims() {
  if (!claims) {
    claims = Promise.all(['/claim-service.js', '/isolated-task.js'].map(loadClaimScript)).then(async () => {
      const fingerprint = async (text) => {
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
      };
      const isolated = createIsolatedTasks({ tasks: cindy.tasks, worker, requireWorkspace: requireDispatchWorkspace, fingerprint });
      const service = createClaims({ host: cindy, storage: localStorage, worker, isolated,
        requireWorkspace: requireDispatchWorkspace, readReply: findDispatchReply });
      service.restore();
      return service;
    }).catch((error) => { claims = null; throw error; });
  }
  return claims;
}
// Reconcile explicitly accepted jobs on startup. Other tools work independently.
loadClaims().catch(() => {});

const releases = 'https://github.com/multica-ai/multica/releases';
const bridgeAgent='Cindy-Multica-Bridge/0.16.39';
function compareRelease(local, tag) {
  const version = /^v?(\d+)\.(\d+)\.(\d+)(-[\w.-]+)?(?:\+[\w.-]+)?$/;
  const a = version.exec(local), b = version.exec(tag);
  if (!a || !b || b[4]) return null;
  for (let i=1; i<=3; i++) {
    if (+a[i] !== +b[i]) return +a[i] < +b[i];
  }
  return Boolean(a[4]);
}

// GitHub release v0.15.1 assets checked 2026-12-15. These are NOT a latest-version claim.
const knownWindows={
  amd64:[9084347,'0fcb9313b482e535d7b62f6bd7e017b18b2e424283212862a34e6522606edff1'],
  arm64:[8091407,'43ef3cfaa9ab4cfe15399da4abe9d2799360f909c47f73760042e3ed6f52f383']
};
async function checkCliUpdate(callId) {
  const local=await worker('cliLocal',{},callId);
  const base={currentVersion:local.version||null, cliSource:local.cliSource, os:local.os, arch:local.arch,
    releaseUrl:releases+'/latest', downloadUrl:null, latestVersion:null, updateAvailable:null};
  let status;
  try {
    const r=await cindy.fetch({...(callId?{callId}:{}),url:'https://api.github.com/repos/multica-ai/multica/releases/latest',
      method:'GET',timeoutMs:14000,headers:{Accept:'application/vnd.github+json','User-Agent':bridgeAgent}});
    status=r.status;
    if(!r.ok || status!==200 || r.truncated) throw Error();
    const data=JSON.parse(r.body), tag=data.tag_name;
    if(data.draft||data.prerelease||!/^v?\d+\.\d+\.\d+$/.test(tag))throw Error();
    const latestVersion=tag.replace(/^v/,''), name='multica-cli-'+latestVersion+'-'+local.os+'-'+local.arch+'.zip';
    const url=releases+'/download/'+tag+'/'+name;
    const assets=data.assets.filter(a=>a.name===name && a.browser_download_url===url);
    const asset=assets.length===1?assets[0]:null;
    const trusted=local.supported && /^sha256:[a-f0-9]{64}$/.test(asset?.digest) && Number.isSafeInteger(asset.size) && asset.size>=1024 && asset.size<=67108864;
    const updateAvailable=compareRelease(local.version,tag);
    return {...base,source:'github-api',latestVersion,updateAvailable,releaseUrl:releases+'/tag/'+tag,
      downloadUrl:asset?url:null,sha256:trusted?asset.digest.slice(7):null,bytes:trusted?asset.size:null,
      message:!trusted?'未找到带校验值的匹配安装包，请重试或查看官方发布页。':!local.available?'可安装独立 CLI。':
        updateAvailable===null?'无法比较本机版本。':updateAvailable?'有新版可用。':'当前版本无需更新。'};
  }catch{
    const reason=(status?'GitHub HTTP '+status+'。':'无法连接 GitHub。')+'暂时无法确认最新版。';
    const pin=knownWindows[local.arch];
    if((!status||status===403||status===429||status>=500) && local.supported && local.os==='windows' && Array.isArray(pin) &&
       (!local.available || compareRelease('0.15.1',local.version)===false)){
      const [bytes,sha256]=pin;
      return {...base,status,bytes,sha256,source:'verified-release',installVersion:'0.15.1',
        downloadUrl:releases+'/download/v0.15.1/multica-cli-0.15.1-windows-'+local.arch+'.zip',
        message:reason+'可安装已核验版本 0.15.1，或稍后重试在线检查。'};
    }
    return {...base,status,message:reason+'请检查网络或稍后重试，当前 CLI 不受影响。'};
  }
}

let installing=false;
let progress;
function verifyReceipt(dl,sha256,bytes){
  if(dl?.cancelled)throw dispatchError('CANCELLED','已取消下载，现有 CLI 未更改。');
  if(!dl?.ok){
    const phase=progress?.last;
    if(phase==='verifying')throw dispatchError('VERIFY','宿主校验未通过，请重新获取官方包。');
    if(phase==='downloading'||phase==='retrying')throw dispatchError('TRANSFER','传输中断，请检查网络、代理及 GitHub 附件域名后重试。');
    throw dispatchError('DOWNLOAD','宿主未完成下载，请核对 GitHub 连接、附件域名权限及下载缓存后重试。');
  }
  if(dl.bytes!==bytes)throw dispatchError('SIZE','下载长度与官方记录不符，已停止安装。');
  if(dl.sha256!==sha256)throw dispatchError('HASH','下载摘要与官方 SHA-256 不符，已停止安装。');
  if(typeof dl.token!=='string'||!dl.token)throw dispatchError('TICKET','缺少下载文件票据，请重新下载。');
}
async function installFromRelease({version}) {
  if(installing)throw dispatchError('BUSY','安装正在进行。');
  installing=true;
  try {
    if(!cindy.downloads?.start||!cindy.confirm)throw dispatchError('UNSUPPORTED','当前宿主不支持确认和下载，请更新 Cindy。');
    const release=await checkCliUpdate();
    if(!release.sha256 || !release.downloadUrl)throw dispatchError('RELEASE',release.message);
    if(version!==(release.latestVersion||release.installVersion))throw dispatchError('RELEASE','官方版本已变化，请重新检查。');
    const info=await worker('cliLocal',{});
    if(info.cliSource==='configured')throw dispatchError('CONFIGURED','请自行更新显式指定的 CLI。');
    if(info.version && compareRelease(version,info.version))throw dispatchError('OLDER','已保留本机较新版本。');
    const {sha256,bytes,arch}=release;
    // Cindy 0.1.180 download grants are single-host. Get explicit consent for both
    // hosts, then use the declared-host downloader, which checks each redirect.
    const answer=await cindy.confirm({body:'从 github.com（跳转到 release-assets.githubusercontent.com）下载 '+release.downloadUrl.split('/').pop()+'（'+bytes+' 字节）。核对 SHA-256 后安装到 '+info.targetDir+' 并切换本插件使用的 CLI。保留桌面版、PATH 和登录。',confirmText:'下载并安装',cancelText:'取消'});
    if(!answer?.ok)throw dispatchError('CONFIRM','未取得确认，请关闭其他确认窗口并稍后重试。');
    if(answer.confirmed!==true)throw dispatchError('CANCELLED','已取消，未更改 CLI。');
    const id='multica-'+arch+'-'+sha256;
    progress={id};
    let dl;
    try{dl=await cindy.downloads.start({id,url:release.downloadUrl,sha256,bytes});}
    catch{throw dispatchError('TRANSFER','宿主下载连接中断，请重新检测后再试。');}
    verifyReceipt(dl,sha256,bytes);
    let response;
    try{response=await cindy.node.request({method:'installCli',params:{version,arch,sha256,bytes},downloadTokens:{archive:dl.token},timeoutMs:60000});}
    catch{throw dispatchError('INSTALL','安装进程未返回，请先重新检测。');}
    if(!response?.ok)throw dispatchError('HANDOFF','宿主未能把文件交给安装进程，请重新检测并重试。');
    if(!response.result?.ok)throw dispatchError('INSTALL',response.result?.errorCode==='MULTICA_INSTALL_FAILED'?response.result.message:'安装未确认，请重新检测。');
    return response.result.result;
  }finally{installing=false;progress=null;}
}

let agentDispatch;
let routineSubscriptions=[];
async function announceRoutineSource() {
  try {
    const result=await cindy.send({type:'routine-request',action:'subscriptions'});
    routineSubscriptions=Array.isArray(result?.subscriptions)?result.subscriptions:[];
    await cindy.send({type:'routine-request',action:'status',status:'listening'});
  } catch { routineSubscriptions=[]; }
}
cindy.onHostMessage(async (msg) => {
  if(msg.type==='routine-subscriptions') { routineSubscriptions=Array.isArray(msg.subscriptions)?msg.subscriptions:[]; return; }
  if(msg.name==='download-progress' && progress && msg.data?.id===progress.id && ['queued','downloading','verifying','retrying'].includes(msg.data.phase)) progress.last=msg.data.phase;
  if (msg.type !== 'tool-call') return;
  const {session_context:context,...args}=msg.args || {};
  // Never forward the host's session metadata or working directory to CLI tools.
  msg={...msg,args};
  if (msg.tool==='reference_picker') {
    let result;
    try {
      if (!msg.callId || context?.archived || context?.hidden) throw Error();
      const association=args?.association;
      const pickerArgs={...(args||{})};
      delete pickerArgs.association;
      const prepared=await prepareReferencePickerArgs(pickerArgs);
      const data=await worker('referencePicker',prepared,msg.callId);
      await reconcileReferenceSelection(prepared,data);
      if(association){
        const item=data.items?.find(row=>row.id===association.selected);
        const valid=association.hash===item?.referenceHash && association.revision===item?.revisionHash &&
          association.instance===data.instance && association.space===data.space && opaqueHash(association.session) && opaqueHash(association.issue) && opaqueHash(association.workspace);
        if(!valid) throw Error();
        await saveReferenceAssociation({hash:association.hash,instance:data.instance,space:data.space,revision:association.revision,
          session:opaqueHash(association.session),issue:opaqueHash(association.issue),workspace:opaqueHash(association.workspace),
          requestKey:association.requestKey,taskId:association.taskId,executionId:association.executionId,createdAt:Date.now()});
      }
      result={content:[],structuredContent:data};
    } catch {
      result={isError:true,content:[{type:'text',text:'请检查授权、实例和工作区后重新打开工单选择器。'}]};
    }
    await cindy.send({type:'tool-result',callId:msg.callId,ok:true,result});
    return;
  }
  if (['get_dispatch_status','preview_cindy_dispatch','confirm_cindy_dispatch','consume_conversation_transfer','preview_bound_agent_review','preview_bound_agent_relay','confirm_bound_agent_relay'].includes(msg.tool)) {
    let reply;
    try {
      agentDispatch ??= loadClaimScript('/agent-dispatch.js').then(()=>createAgentDispatch({host:cindy,worker,loadClaims}))
        .catch(error=>{agentDispatch=null;throw error;});
      const handler=await agentDispatch;
      const result=await handler(msg.tool,args,context,msg.callId);
      reply={ok:true,result};
    } catch(error) {
      if(['MULTICA_ACCOUNT_CHANGED','MULTICA_WORKSPACE_DENIED','CINDY_CLAIM_STORAGE_FAILED','CINDY_BINDING_MISMATCH','CINDY_TRANSFER_TOKEN_INVALID','CINDY_TRANSFER_TOKEN_EXPIRED','CINDY_TRANSFER_CONFLICT'].includes(error.code))
        error.safeCode=error.code;
      if(!error.safeCode && ['consume_conversation_transfer','get_dispatch_status','preview_bound_agent_review','preview_bound_agent_relay'].includes(msg.tool))
        error=Object.assign(Error('无法核对承接归属，请核对账号、工作区权限和连接。无法据此判断是否已承接。'),{safeCode:'BINDING_UNVERIFIED'});
      reply={ok:false,errorCode:error.safeCode || 'DISPATCH_UNCONFIRMED',
        message:error.safeCode ? error.message : '请核对实例、工单和 Cindy 权限。提交未确认时，请先查询原工单派单状态，勿重复提交。'};
    }
    await cindy.send({type:'tool-result',callId:msg.callId,...reply});
    return;
  }
  if (['preview_multica_relation','get_multica_relation_status','preview_multica_updates','confirm_multica_updates'].includes(msg.tool)) {
    let reply;
    try {
      if(!msg.callId||typeof args?.issue!=='string'||typeof args?.workspace!=='string')throw dispatchError('INVALID_PARAMS','请提供工作区和工单。');
      const spaces=await worker('boardWorkspaces',{fresh:true},msg.callId);const matches=spaces.filter(row=>row.name===args.workspace||row.slug===args.workspace||row.id===args.workspace);const match=matches[0];if(matches.length!==1)throw dispatchError('MULTICA_WORKSPACE_REQUIRED','请核对工作区名称。');
      const issueRead=await worker('get_issue',{workspaceId:match.id,issue:args.issue,_boardProfile:context?._boardProfile},msg.callId);const issue=issueRead.issue||issueRead;
      if(!issue?.id)throw dispatchError('MULTICA_ISSUE_NOT_FOUND','找不到当前工单。');
      const params={...args,workspaceId:match.id,issueId:issue.id,_boardProfile:context?._boardProfile};
      if(msg.tool==='preview_multica_updates'||msg.tool==='confirm_multica_updates'){
        params.updates=[];for(const update of args.updates||[]){const read=await worker('get_issue',{workspaceId:match.id,issue:update.issueId,_boardProfile:context?._boardProfile},msg.callId);const row=read.issue||read;if(!row?.id)throw dispatchError('MULTICA_ISSUE_NOT_FOUND','关系更新目标不存在。');params.updates.push({...update,issueId:row.id});}
      }
      if(msg.tool==='confirm_multica_updates'){
        const prepared=await worker('previewRelationUpdates',params,msg.callId);
        if(args.snapshot!==prepared.snapshot||args.accountHash!==prepared.relation.accountHash)throw dispatchError('MULTICA_RELATION_CHANGED','关系快照或账号已变化，请重新预览。');
        const changes=prepared.updates.map(update=>update.identifier+' → '+update.status).join('、');
        const parentChange=params.parentStatus
          ? '父项 '+prepared.relation.scopeParent.identifier+' → '+params.parentStatus+'（已绑定父验收确认）'
          : '不更新父项';
        const body='工作区 '+match.slug+'，确认所列子单已逐项验收并更新状态 '+changes+'。\n'+parentChange+'。涉及父项时同时确认联调与父验收通过。';
        if(body.length>290)throw dispatchError('INVALID_PARAMS','变更清单过长，请分批预览。');
        const answer=await cindy.confirm({body,confirmText:'批准关系更新',cancelText:'取消'});
        if(answer?.ok!==true||answer.confirmed!==true){reply={ok:true,result:{outcome:'cancelled'}};await cindy.send({type:'tool-result',callId:msg.callId,...reply});return;}
        params.snapshot=prepared.snapshot;params.accountHash=prepared.relation.accountHash;
        reply={ok:true,result:await worker('commitRelationUpdates',params,msg.callId)};
      }else{
        const method=msg.tool==='preview_multica_relation'||msg.tool==='get_multica_relation_status'?'boardRelationOverview':'previewRelationUpdates';
        reply={ok:true,result:await worker(method,params,msg.callId)};
      }
    } catch(error){reply={ok:false,errorCode:error.code||'RELATION_UNCONFIRMED',message:error.code?error.message:'关系读取或更新未确认。'};}
    await cindy.send({type:'tool-result',callId:msg.callId,...reply});return;
  }
  if (msg.tool === 'check_multica_cli_update') {
    let reply;
    try { reply = {ok:true,result:await checkCliUpdate(msg.callId)}; }
    catch (e) { reply = {ok:false,errorCode:e.code || 'MULTICA_CLI_FAILED',message:e.code ? e.message : '无法读取本机 CLI 版本。'}; }
    await cindy.send({type:'tool-result',callId:msg.callId,...reply});
    return;
  }
  if (msg.tool === 'download_multica_attachment') {
    let reply;
    try {
      const deposit = msg.args?.save_deposit;
      if (typeof deposit?.token !== 'string') {
        throw dispatchError('MULTICA_ATTACHMENT_DESTINATION_REQUIRED', '请选择保存目录，并通过 ghost_call 的 save_dir 交给插件。');
      }
      const { content, ...result } = await worker('fetchAttachment', msg.args ?? {}, msg.callId);
      if (content !== undefined) {
        const saved = await cindy.fs({ op: 'write', root: 'save', token: deposit.token,
          path: result.filename, content, encoding: 'base64' });
        if (!saved.ok) {
          throw dispatchError(saved.errorCode ?? 'MULTICA_ATTACHMENT_SAVE_FAILED', saved.message ?? 'Cindy 未能将附件保存到指定目录。');
        }
        result.path = saved.path ?? result.filename;
        result.directory = deposit.dir_name;
      }
      reply = { ok: true, result };
    } catch (error) {
      reply = { ok: false, errorCode: error.code ?? 'MULTICA_ATTACHMENT_FAILED',
        message: error.code ? error.message : 'Multica 附件未能保存，请检查附件权限或当前任务工作目录。' };
    }
    await cindy.send({ type: 'tool-result', callId: msg.callId, ...reply });
    return;
  }
  if (msg.tool === 'sync_dispatch') {
    let reply;
    try {
      reply = { ok: true, result: await (await loadClaims()).accept(msg.args ?? {}, { labeled: true, callId: msg.callId, guard:{current(){}, async verify(){
        if (msg.args?.confirmed !== true) throw dispatchError('MULTICA_CONFIRM_REQUIRED','请明确确认工单和伙伴后再派单。');
        await requireDispatchWorkspace(msg.args.workspaceId, true);
      }} }) };
    } catch (error) {
      reply = { ok: false, errorCode: error.code ?? 'CINDY_DISPATCH_FAILED',
        message: ['MULTICA_WORKSPACE_DENIED','MULTICA_CONFIRM_REQUIRED'].includes(error.code)
          ? error.message : '派单检查未完成。请按原配置检查回执。' };
    }
    await cindy.send({ type: 'tool-result', callId: msg.callId, ...reply });
    return;
  }
  if (!tools.has(msg.tool)) return;

  let reply;
  try {
    const response = await cindy.node.request({
      method: msg.tool,
      params: msg.args ?? {},
      callId: msg.callId,
      timeoutMs: 55000
    });
    if (!response.ok) throw new Error('Worker request failed');
    reply = response.result;
  } catch {
    reply = {
      ok: false,
      errorCode: 'MULTICA_WORKER_FAILED',
      message: ['set_issue_status', 'create_issue', 'update_issue', 'assign_issue'].includes(msg.tool)
        ? 'Multica 插件连接中断，写入结果未确认。请先读取任务或评论核对。'
        : '无法调用 Multica 插件，请检查插件是否已启用。'
    };
  }
  await cindy.send({ type: 'tool-result', callId: msg.callId, ...reply });
});
announceRoutineSource();
