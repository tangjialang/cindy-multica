const tools = new Set(['list_issues', 'get_issue', 'search_issues', 'set_issue_status',
  'create_issue', 'update_issue', 'assign_issue', 'list_issue_comments', 'add_issue_comment',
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
  if (!response.ok) throw dispatchError('MULTICA_WORKER_FAILED', '鏃犳硶璋冪敤 Multica 鎻掍欢杩涚▼銆?);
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

async function handleWriteback(method, params, guard) {
  if (typeof params.detailId !== 'string' || !/^\d{1,10}(?:-\d{1,10}){3}$/.test(params.detailId)) {
    throw dispatchError('MULTICA_VIEW_CHANGED', '璇烽噸鏂版墦寮€褰撳墠宸ュ崟銆?);
  }
  const key = writebackKey(params);
  const binding = { workspaceId:params.workspaceId, issueId:params.issueId, expectedAccount:guard.accountId,
    _boardProfile:params._boardProfile };
  if (method === 'boardWritebackOptions') return worker(method,binding);
  if (method === 'boardWritebackPreview') {
    for (const [id,row] of writebackPreviews) if (row.until <= Date.now()) writebackPreviews.delete(id);
    if (writebackPreviews.size >= 24) throw dispatchError('MULTICA_WRITEBACK_BUSY', '鍥炲啓棰勮鏆備笉鍙敤锛岃绋嶅悗鍐嶈瘯銆?);
    const preview = {until:Date.now()+writebackTTL};
    writebackPreviews.set(key,preview);
    try {
      const prepared = await worker(method,{...binding, text:params.text, runId:params.runId,
        agentId:params.agentId, sourceCommentId:params.sourceCommentId});
      guard.current();
      if (writebackPreviews.get(key) !== preview) throw dispatchError('MULTICA_VIEW_CHANGED','璇烽噸鏂伴瑙堣瘎璁恒€?);
      const saved = localStorage.getItem(writebackJournal + prepared.key);
      if (saved !== null) {
        writebackPreviews.delete(key);
        return {outcome:saved === 'verified' ? 'verified' : 'unknown', message:saved === 'verified'
          ? '杩欐潯缁撴灉宸插啓鍥炪€? : '姝ゅ墠鍐欏叆灏氭湭纭銆傝鍦ㄥ師宸ュ崟鏍稿璇勮銆?};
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
    throw dispatchError('MULTICA_WRITEBACK_EXPIRED', '璇烽噸鏂伴瑙堝苟纭鏈鍥炲啓銆?);
  }
  const {prepared} = preview;
  const journalKey = writebackJournal + prepared.key;
  preview.confirming = true;
  try {
    const snippet = prepared.target.text.replace(/\s+/g,' ').slice(0,95);
    const answer = await cindy.confirm({body:('灏嗚瘎璁哄啓鍥炪€?+prepared.target.workspace.slice(0,65)+'銆嶇殑 '+
      prepared.target.issue+'锛焅n'+snippet+(snippet.length < prepared.target.text.length ? '鈥? : '')).slice(0,290),
      confirmText:'鍐欏洖璇勮',cancelText:'鍙栨秷'});
    if (answer?.ok !== true || answer.confirmed !== true) return {outcome:'cancelled',message:'鏈鍥炲啓鏈幏纭銆?};
    guard.current();
    if (writebackPreviews.get(key) !== preview || preview.until <= Date.now()) {
      throw dispatchError('MULTICA_WRITEBACK_EXPIRED','褰撳墠宸ュ崟鎴栬瘎璁哄凡鍙樺寲锛岃閲嶆柊棰勮銆?);
    }
    if (localStorage.getItem(journalKey) !== null) return {outcome:'unknown',message:'宸叉湁璇ョ粨鏋滅殑鍥炲啓璁板綍锛岃鍒板師宸ュ崟鏍稿銆?};
    localStorage.setItem(journalKey, 'pending');
    if (localStorage.getItem(journalKey) !== 'pending') throw dispatchError('MULTICA_WRITEBACK_STORAGE','鏃犳硶淇濆瓨闃查噸璁板綍锛岃绋嶅悗閲嶈瘯銆?);
    const result = await worker('boardWritebackCommit',{...prepared,_boardProfile:binding._boardProfile});
    if (result.outcome === 'verified') localStorage.setItem(journalKey,'verified');
    if (result.outcome === 'blocked') localStorage.removeItem(journalKey);
    return result;
  } finally {
    if (writebackPreviews.get(key) === preview) writebackPreviews.delete(key);
  }
}

async function handleAgentRelay(method, params, guard) {
  if (typeof params.detailId !== 'string' || !/^\d{1,10}(?:-\d{1,10}){3}$/.test(params.detailId))
    throw dispatchError('MULTICA_VIEW_CHANGED', '璇烽噸鏂版墦寮€褰撳墠宸ュ崟銆?);
  const phase = method.startsWith('boardAgentFinalize') ? 'final' : 'relay';
  const key = agentRelayKey(params, phase);
  const binding = { workspaceId:params.workspaceId, issueId:params.issueId, expectedAccount:guard.accountId,
    _boardProfile:params._boardProfile };
  if (method === 'boardAgentOptions') return worker(method,binding);
  if (method === 'boardAgentStatus') return worker(method,{...binding, agentId:params.agentId,
    commentId:params.commentId, comment:params.comment, requestKey:params.requestKey});
  if (method === 'boardAgentPreview' || method === 'boardAgentFinalizePreview') {
    for (const [id,row] of agentRelayPreviews) if (row.until <= Date.now()) agentRelayPreviews.delete(id);
    if (agentRelayPreviews.size >= 24) throw dispatchError('MULTICA_AGENT_BUSY', '鏅鸿兘浣撲腑杞瑙堟殏涓嶅彲鐢紝璇风◢鍚庡啀璇曘€?);
    const preview={until:Date.now()+agentRelayTTL};
    agentRelayPreviews.set(key,preview);
    try {
      const prepared = method === 'boardAgentPreview'
        ? await worker(method,{...binding,agentId:params.agentId,prompt:params.prompt})
        : await worker(method,{...binding,agentId:params.agentId,commentId:params.commentId,comment:params.comment,
            requestKey:params.requestKey,status:params.status});
      guard.current();
      if (agentRelayPreviews.get(key)!==preview) throw dispatchError('MULTICA_VIEW_CHANGED','璇烽噸鏂伴瑙堟湰娆℃搷浣溿€?);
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
    throw dispatchError('MULTICA_AGENT_EXPIRED','璇烽噸鏂伴瑙堝苟纭鏈鏅鸿兘浣撴搷浣溿€?);
  const prepared=preview.prepared;
  const journalKey=(phase==='final'? 'multica-bridge.agent-final.v1.':'multica-bridge.agent-relay.v1.') + (prepared.key||prepared.target?.requestKey);
  preview.confirming=true;
  try {
    const target=prepared.target||{};
    const body=(phase==='final'
      ? '灏嗗伐鍗?'+String(target.issue||'').slice(0,60)+' 鏇存柊涓虹姸鎬?'+String(target.status||'').slice(0,40)+'锛焅n'
      : '鍚戝伐鍗?'+String(target.issue||'').slice(0,60)+' 鐨勬櫤鑳戒綋 '+String(target.agent?.name||'').slice(0,80)+' 鍙戝竷璇勮骞惰Е鍙戣繍琛岋紵\n') +
      (String(target.comment||target.output||'').replace(/\s+/g,' ').slice(0,150));
    const answer=await cindy.confirm({body:body.slice(0,290),confirmText:phase==='final'?'鏇存柊鐘舵€?:'鍙戝竷骞惰Е鍙?,cancelText:'鍙栨秷'});
    if (answer?.ok!==true || answer.confirmed!==true) return {outcome:'cancelled',message:'鏈鎿嶄綔鏈幏纭銆?};
    guard.current();
    if (agentRelayPreviews.get(key)!==preview || preview.until<=Date.now()) throw dispatchError('MULTICA_AGENT_EXPIRED','棰勮宸茶繃鏈燂紝璇烽噸鏂版牳瀵广€?);
    if (localStorage.getItem(journalKey)!==null) return {outcome:'unknown',message:'宸叉湁璇ユ搷浣滆褰曪紝璇峰埌鍘熷伐鍗曟牳瀵广€?};
    localStorage.setItem(journalKey,'pending');
    if (localStorage.getItem(journalKey)!=='pending') throw dispatchError('MULTICA_AGENT_STORAGE','鏃犳硶淇濆瓨闃查噸璁板綍銆?);
    const result=await worker(phase==='final'?'boardAgentFinalizeCommit':'boardAgentCommit',
      {...prepared,_boardProfile:binding._boardProfile});
    if (result.outcome==='verified') localStorage.setItem(journalKey,'verified');
    if (result.outcome==='blocked') localStorage.removeItem(journalKey);
    return result;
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
      throw dispatchError('MULTICA_VIEW_CHANGED', '鐪嬫澘宸插垏鎹紝璇烽噸鏂伴€夋嫨骞剁‘璁ゃ€?);
    }
  }
  current();
  if (['boardClaim','boardRetryClaim','boardBatchClaim'].includes(method) && params.confirmed !== true)
    throw dispatchError('MULTICA_CONFIRM_REQUIRED','璇峰厛纭鏈鎿嶄綔銆?);
  return {current, accountId:view.accountId, async verify() {
    current();
    if (!view.accountId || await worker('dispatchAccount', {_boardProfile:view.profile}) !== view.accountId)
      throw dispatchError('MULTICA_ACCOUNT_CHANGED', '鏃犳硶鏍稿鐪嬫澘璐﹀彿锛岃鍒锋柊鍚庨噸鏂伴€夋嫨銆?);
    await requireDispatchWorkspace(view.workspaceId, true, view.profile);
    current();
  }};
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
      const state=params.reviewPartial===true?await claims.reviewPartial(params,guard):await claims.inspect(params);
      result={...state,pluginVersion:bridgeAgent.split('/')[1]};
    }
    else if (method === 'boardClaim') result = await (await loadClaims()).accept(params,{guard});
    else if (method === 'boardRetryClaim') result = await (await loadClaims()).retry(params,guard);
    else if (method === 'boardDestinations') result = await (await loadClaims()).destinations(params.workspaceId,params.fresh===true,params.progressive===true,params._boardProfile);
    else if (method === 'boardBatchClaim') result = await (await loadClaims()).batchAccept(params,guard);
    else if (method === 'boardBatchProgress') result = await (await loadClaims()).batchProgress(params);
    else if (method === 'prepareConversationTransfer') {
      if (!params?.workspaceId || !params?.issueId || typeof params.referenceHash !== 'string')
        throw dispatchError('MULTICA_INVALID_REFERENCE', '缂哄皯鍙牳楠岀殑宸ュ崟寮曠敤銆?);
      await requireDispatchWorkspace(params.workspaceId, true, params._boardProfile);
      const issue=await worker('boardDetail',{workspaceId:params.workspaceId,issueId:params.issueId,_boardProfile:params._boardProfile});
      if (issue.referenceHash !== params.referenceHash) throw dispatchError('MULTICA_INVALID_REFERENCE','宸ュ崟寮曠敤宸插彉鍖栵紝璇峰埛鏂板悗閲嶈瘯銆?);
      const claims=await loadClaims();
      const state=await claims.inspect({...params,fresh:true});
      if(state.outcome==='available') {
        result={text:'[Multica / '+String(issue.workspaceSlug||issue.workspace||params.workspaceId)+' / '+String(issue.identifier)+'] ref:'+params.referenceHash,referenceHash:params.referenceHash,mode:'reference_only'};
      } else {
        const prepared=await claims.prepareConversationTransfer(params,{accountId:guard.accountId,referenceHash:params.referenceHash});
        const parts=['Take over Multica issue '+issue.identifier+'.','One-time handoff credential: CINDY-MULTICA-'+'TRANSFER/v1/'+prepared.token+'.','Source binding revision: '+prepared.sourceVersion+'.','Reference [Multica / '+String(issue.identifier)+' / ref:'+params.referenceHash+'].','Paste and send this in the destination Cindy conversation. Recheck account, instance, workspace, issue and reference before switching. Do not create a second task.'];
        result={text:parts.join('\n'),referenceHash:params.referenceHash,transferToken:prepared.token,expiresAt:prepared.expiresAt,sourceVersion:prepared.sourceVersion};
      }
    }
    else result = await worker(method, params ?? {});
    if (method === 'boardOverview' && result.workspace) {
      const accountId = result.context?.self?.split('/')[1];
      views.set(id, {workspaceId:result.workspace.id, profile:params._boardProfile, accountId});
      result = {...result, viewId:id};
    }
    guard?.current();
    boardChannel.postMessage({ type: 'result', id, result });
  } catch (error) {
    const message = error.code ? error.message : 'Multica 鎿嶄綔鏈‘璁わ紝璇锋鏌ユ湰鏈虹櫥褰曞苟鍒锋柊銆?;
    boardChannel.postMessage({ type: 'result', id, error: message, code:error.code });
  } finally {
    pendingBoardReads.delete(id);
  }
};

async function requireDispatchWorkspace(workspaceId, fresh = false, _boardProfile) {
  if (typeof workspaceId !== 'string' || !uuid.test(workspaceId) ||
      !(await worker('boardWorkspaces', {fresh,_boardProfile})).some(space => space.id === workspaceId)) {
    throw dispatchError('MULTICA_WORKSPACE_DENIED', '璇锋牳瀵瑰綋鍓嶈处鍙风殑宸ヤ綔鍖鸿闂潈闄愩€?);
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
      throw dispatchError('CINDY_HISTORY_REJECTED', '瀹夸富鎷掔粷浜嗘寚瀹氬娲句换鍔＄殑鍘嗗彶璇诲彇銆?);
    }
    const history = Array.isArray(response.structuredContent?.messages) ? response.structuredContent
      : JSON.parse(response.content.find((item) => item.type === 'text').text);
    if (!Array.isArray(history.messages)) {
      throw dispatchError('CINDY_HISTORY_UNAVAILABLE', '瀹夸富鏈繑鍥炴寚瀹氬娲句换鍔＄殑鍘嗗彶娑堟伅銆?);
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
    if(cursors.has(history.nextCursor))throw dispatchError('CINDY_HISTORY_UNAVAILABLE','鏃犳硶瀹屾暣鏍稿鍘熷璇濄€?);
    cursor = history.nextCursor;
    cursors.add(cursor);
  }
  if (reviewId && !matchedPartial) throw dispatchError('REVIEW_MESSAGE','鍘熷璇濅腑鎵句笉鍒颁笌鍥炴墽鍖归厤鐨勪腑鏂秷鎭紝涓嶈兘鏀惧純鍏朵粬杞銆?);
  if (!outputMessageId) return null;
  throw dispatchError('CINDY_DELEGATION_REPLY_UNAVAILABLE', '瀹夸富鏈彁渚涗笌璇ュ娲惧洖鎵у尮閰嶇殑鏈€缁堝洖澶嶃€?);
}

let claims;
function loadClaimScript(path) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = path;
    script.onerror = () => reject(dispatchError('CINDY_CLAIM_UNAVAILABLE', '鏃犳硶鍔犺浇浠诲姟鎵挎帴鍔熻兘銆?));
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
const bridgeAgent='Cindy-Multica-Bridge/0.16.30';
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
      message:!trusted?'鏈壘鍒板甫鏍￠獙鍊肩殑鍖归厤瀹夎鍖咃紝璇烽噸璇曟垨鏌ョ湅瀹樻柟鍙戝竷椤点€?:!local.available?'鍙畨瑁呯嫭绔?CLI銆?:
        updateAvailable===null?'鏃犳硶姣旇緝鏈満鐗堟湰銆?:updateAvailable?'鏈夋柊鐗堝彲鐢ㄣ€?:'褰撳墠鐗堟湰鏃犻渶鏇存柊銆?};
  }catch{
    const reason=(status?'GitHub HTTP '+status+'銆?:'鏃犳硶杩炴帴 GitHub銆?)+'鏆傛椂鏃犳硶纭鏈€鏂扮増銆?;
    const pin=knownWindows[local.arch];
    if((!status||status===403||status===429||status>=500) && local.supported && local.os==='windows' && Array.isArray(pin) &&
       (!local.available || compareRelease('0.15.1',local.version)===false)){
      const [bytes,sha256]=pin;
      return {...base,status,bytes,sha256,source:'verified-release',installVersion:'0.15.1',
        downloadUrl:releases+'/download/v0.15.1/multica-cli-0.15.1-windows-'+local.arch+'.zip',
        message:reason+'鍙畨瑁呭凡鏍搁獙鐗堟湰 0.15.1锛屾垨绋嶅悗閲嶈瘯鍦ㄧ嚎妫€鏌ャ€?};
    }
    return {...base,status,message:reason+'璇锋鏌ョ綉缁滄垨绋嶅悗閲嶈瘯锛屽綋鍓?CLI 涓嶅彈褰卞搷銆?};
  }
}

let installing=false;
let progress;
function verifyReceipt(dl,sha256,bytes){
  if(dl?.cancelled)throw dispatchError('CANCELLED','宸插彇娑堜笅杞斤紝鐜版湁 CLI 鏈洿鏀广€?);
  if(!dl?.ok){
    const phase=progress?.last;
    if(phase==='verifying')throw dispatchError('VERIFY','瀹夸富鏍￠獙鏈€氳繃锛岃閲嶆柊鑾峰彇瀹樻柟鍖呫€?);
    if(phase==='downloading'||phase==='retrying')throw dispatchError('TRANSFER','浼犺緭涓柇锛岃妫€鏌ョ綉缁溿€佷唬鐞嗗強 GitHub 闄勪欢鍩熷悕鍚庨噸璇曘€?);
    throw dispatchError('DOWNLOAD','瀹夸富鏈畬鎴愪笅杞斤紝璇锋牳瀵?GitHub 杩炴帴銆侀檮浠跺煙鍚嶆潈闄愬強涓嬭浇缂撳瓨鍚庨噸璇曘€?);
  }
  if(dl.bytes!==bytes)throw dispatchError('SIZE','涓嬭浇闀垮害涓庡畼鏂硅褰曚笉绗︼紝宸插仠姝㈠畨瑁呫€?);
  if(dl.sha256!==sha256)throw dispatchError('HASH','涓嬭浇鎽樿涓庡畼鏂?SHA-256 涓嶇锛屽凡鍋滄瀹夎銆?);
  if(typeof dl.token!=='string'||!dl.token)throw dispatchError('TICKET','缂哄皯涓嬭浇鏂囦欢绁ㄦ嵁锛岃閲嶆柊涓嬭浇銆?);
}
async function installFromRelease({version}) {
  if(installing)throw dispatchError('BUSY','瀹夎姝ｅ湪杩涜銆?);
  installing=true;
  try {
    if(!cindy.downloads?.start||!cindy.confirm)throw dispatchError('UNSUPPORTED','褰撳墠瀹夸富涓嶆敮鎸佺‘璁ゅ拰涓嬭浇锛岃鏇存柊 Cindy銆?);
    const release=await checkCliUpdate();
    if(!release.sha256 || !release.downloadUrl)throw dispatchError('RELEASE',release.message);
    if(version!==(release.latestVersion||release.installVersion))throw dispatchError('RELEASE','瀹樻柟鐗堟湰宸插彉鍖栵紝璇烽噸鏂版鏌ャ€?);
    const info=await worker('cliLocal',{});
    if(info.cliSource==='configured')throw dispatchError('CONFIGURED','璇疯嚜琛屾洿鏂版樉寮忔寚瀹氱殑 CLI銆?);
    if(info.version && compareRelease(version,info.version))throw dispatchError('OLDER','宸蹭繚鐣欐湰鏈鸿緝鏂扮増鏈€?);
    const {sha256,bytes,arch}=release;
    // Cindy 0.1.180 download grants are single-host. Get explicit consent for both
    // hosts, then use the declared-host downloader, which checks each redirect.
    const answer=await cindy.confirm({body:'浠?github.com锛堣烦杞埌 release-assets.githubusercontent.com锛変笅杞?'+release.downloadUrl.split('/').pop()+'锛?+bytes+' 瀛楄妭锛夈€傛牳瀵?SHA-256 鍚庡畨瑁呭埌 '+info.targetDir+' 骞跺垏鎹㈡湰鎻掍欢浣跨敤鐨?CLI銆備繚鐣欐闈㈢増銆丳ATH 鍜岀櫥褰曘€?,confirmText:'涓嬭浇骞跺畨瑁?,cancelText:'鍙栨秷'});
    if(!answer?.ok)throw dispatchError('CONFIRM','鏈彇寰楃‘璁わ紝璇峰叧闂叾浠栫‘璁ょ獥鍙ｅ苟绋嶅悗閲嶈瘯銆?);
    if(answer.confirmed!==true)throw dispatchError('CANCELLED','宸插彇娑堬紝鏈洿鏀?CLI銆?);
    const id='multica-'+arch+'-'+sha256;
    progress={id};
    let dl;
    try{dl=await cindy.downloads.start({id,url:release.downloadUrl,sha256,bytes});}
    catch{throw dispatchError('TRANSFER','瀹夸富涓嬭浇杩炴帴涓柇锛岃閲嶆柊妫€娴嬪悗鍐嶈瘯銆?);}
    verifyReceipt(dl,sha256,bytes);
    let response;
    try{response=await cindy.node.request({method:'installCli',params:{version,arch,sha256,bytes},downloadTokens:{archive:dl.token},timeoutMs:60000});}
    catch{throw dispatchError('INSTALL','瀹夎杩涚▼鏈繑鍥烇紝璇峰厛閲嶆柊妫€娴嬨€?);}
    if(!response?.ok)throw dispatchError('HANDOFF','瀹夸富鏈兘鎶婃枃浠朵氦缁欏畨瑁呰繘绋嬶紝璇烽噸鏂版娴嬪苟閲嶈瘯銆?);
    if(!response.result?.ok)throw dispatchError('INSTALL',response.result?.errorCode==='MULTICA_INSTALL_FAILED'?response.result.message:'瀹夎鏈‘璁わ紝璇烽噸鏂版娴嬨€?);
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
      result={isError:true,content:[{type:'text',text:'璇锋鏌ユ巿鏉冦€佸疄渚嬪拰宸ヤ綔鍖哄悗閲嶆柊鎵撳紑宸ュ崟閫夋嫨鍣ㄣ€?}]};
    }
    await cindy.send({type:'tool-result',callId:msg.callId,ok:true,result});
    return;
  }
  if (['get_dispatch_status','preview_cindy_dispatch','confirm_cindy_dispatch','consume_conversation_transfer','preview_bound_agent_review'].includes(msg.tool)) {
    let reply;
    try {
      agentDispatch ??= loadClaimScript('/agent-dispatch.js').then(()=>createAgentDispatch({host:cindy,worker,loadClaims}))
        .catch(error=>{agentDispatch=null;throw error;});
      const handler=await agentDispatch;
      const result=await handler(msg.tool,args,context,msg.callId);
      reply={ok:true,result};
    } catch(error) {
      reply={ok:false,errorCode:error.safeCode || 'DISPATCH_UNCONFIRMED',
        message:error.safeCode ? error.message : '璇锋牳瀵瑰疄渚嬨€佸伐鍗曞拰 Cindy 鏉冮檺銆傛彁浜ゆ湭纭鏃讹紝璇峰厛鏌ヨ鍘熷伐鍗曟淳鍗曠姸鎬侊紝鍕块噸澶嶆彁浜ゃ€?};
    }
    await cindy.send({type:'tool-result',callId:msg.callId,...reply});
    return;
  }
  if (['preview_multica_relation','get_multica_relation_status','preview_multica_updates','confirm_multica_updates'].includes(msg.tool)) {
    let reply;
    try {
      if(!msg.callId||typeof args?.issue!=='string'||typeof args?.workspace!=='string')throw dispatchError('INVALID_PARAMS','璇锋彁渚涘伐浣滃尯鍜屽伐鍗曘€?);
      const spaces=await worker('boardWorkspaces',{fresh:true},msg.callId);const match=spaces.find(row=>row.name===args.workspace||row.slug===args.workspace||row.id===args.workspace);if(!match)throw dispatchError('MULTICA_WORKSPACE_REQUIRED','璇锋牳瀵瑰伐浣滃尯鍚嶇О銆?);
      const issueRead=await worker('get_issue',{workspaceId:match.id,issue:args.issue,_boardProfile:context?._boardProfile},msg.callId);const issue=issueRead.issue||issueRead;
      if(!issue?.id)throw dispatchError('MULTICA_ISSUE_NOT_FOUND','鎵句笉鍒板綋鍓嶅伐鍗曘€?);
      const params={...args,workspaceId:match.id,issueId:issue.id,_boardProfile:context?._boardProfile};
      if(msg.tool==='preview_multica_updates'||msg.tool==='confirm_multica_updates'){
        params.updates=[];for(const update of args.updates||[]){const read=await worker('get_issue',{workspaceId:match.id,issue:update.issueId,_boardProfile:context?._boardProfile},msg.callId);const row=read.issue||read;if(!row?.id)throw dispatchError('MULTICA_ISSUE_NOT_FOUND','鍏崇郴鏇存柊鐩爣涓嶅瓨鍦ㄣ€?);params.updates.push({...update,issueId:row.id});}
      }
      if(msg.tool==='confirm_multica_updates'){
        const prepared=await worker('previewRelationUpdates',params,msg.callId);
        if(args.snapshot!==prepared.snapshot||args.accountHash!==prepared.relation.accountHash)throw dispatchError('MULTICA_RELATION_CHANGED','鍏崇郴蹇収鎴栬处鍙峰凡鍙樺寲锛岃閲嶆柊棰勮銆?);
        const changes=prepared.updates.map(update=>update.identifier+' 鈫?'+update.status).join('銆?);
        const parentChange=params.parentStatus
          ? '鐖堕」 '+prepared.relation.scopeParent.identifier+' 鈫?'+params.parentStatus+'锛堝凡缁戝畾鐖堕獙鏀剁‘璁わ級'
          : '涓嶆洿鏂扮埗椤?;
        const body=('灏嗘寜褰撳墠鍏崇郴蹇収鏇存柊瀛愬伐鍗曪細'+changes+'銆俓n'+parentChange+'銆傚彧鏈夊叏閮ㄥ瓙椤硅鍥炲尮閰嶅悗鎵嶄細鏇存柊鐖堕」銆?).slice(0,290);
        const answer=await cindy.confirm({body,confirmText:'鎵瑰噯鍏崇郴鏇存柊',cancelText:'鍙栨秷'});
        if(answer?.ok!==true||answer.confirmed!==true){reply={ok:true,result:{outcome:'cancelled'}};await cindy.send({type:'tool-result',callId:msg.callId,...reply});return;}
        params.snapshot=prepared.snapshot;params.accountHash=prepared.relation.accountHash;
        reply={ok:true,result:await worker('commitRelationUpdates',params,msg.callId)};
      }else{
        const method=msg.tool==='preview_multica_relation'||msg.tool==='get_multica_relation_status'?'boardRelationOverview':'previewRelationUpdates';
        reply={ok:true,result:await worker(method,params,msg.callId)};
      }
    } catch(error){reply={ok:false,errorCode:error.code||'RELATION_UNCONFIRMED',message:error.code?error.message:'鍏崇郴璇诲彇鎴栨洿鏂版湭纭銆?};}
    await cindy.send({type:'tool-result',callId:msg.callId,...reply});return;
  }
  if (msg.tool === 'check_multica_cli_update') {
    let reply;
    try { reply = {ok:true,result:await checkCliUpdate(msg.callId)}; }
    catch (e) { reply = {ok:false,errorCode:e.code || 'MULTICA_CLI_FAILED',message:e.code ? e.message : '鏃犳硶璇诲彇鏈満 CLI 鐗堟湰銆?}; }
    await cindy.send({type:'tool-result',callId:msg.callId,...reply});
    return;
  }
  if (msg.tool === 'download_multica_attachment') {
    let reply;
    try {
      const deposit = msg.args?.save_deposit;
      if (typeof deposit?.token !== 'string') {
        throw dispatchError('MULTICA_ATTACHMENT_DESTINATION_REQUIRED', '璇烽€夋嫨淇濆瓨鐩綍锛屽苟閫氳繃 ghost_call 鐨?save_dir 浜ょ粰鎻掍欢銆?);
      }
      const { content, ...result } = await worker('fetchAttachment', msg.args ?? {}, msg.callId);
      if (content !== undefined) {
        const saved = await cindy.fs({ op: 'write', root: 'save', token: deposit.token,
          path: result.filename, content, encoding: 'base64' });
        if (!saved.ok) {
          throw dispatchError(saved.errorCode ?? 'MULTICA_ATTACHMENT_SAVE_FAILED', saved.message ?? 'Cindy 鏈兘灏嗛檮浠朵繚瀛樺埌鎸囧畾鐩綍銆?);
        }
        result.path = saved.path ?? result.filename;
        result.directory = deposit.dir_name;
      }
      reply = { ok: true, result };
    } catch (error) {
      reply = { ok: false, errorCode: error.code ?? 'MULTICA_ATTACHMENT_FAILED',
        message: error.code ? error.message : 'Multica 闄勪欢鏈兘淇濆瓨锛岃妫€鏌ラ檮浠舵潈闄愭垨褰撳墠浠诲姟宸ヤ綔鐩綍銆? };
    }
    await cindy.send({ type: 'tool-result', callId: msg.callId, ...reply });
    return;
  }
  if (msg.tool === 'sync_dispatch') {
    let reply;
    try {
      reply = { ok: true, result: await (await loadClaims()).accept(msg.args ?? {}, { labeled: true, callId: msg.callId, guard:{current(){}, async verify(){
        if (msg.args?.confirmed !== true) throw dispatchError('MULTICA_CONFIRM_REQUIRED','璇锋槑纭‘璁ゅ伐鍗曞拰浼欎即鍚庡啀娲惧崟銆?);
        await requireDispatchWorkspace(msg.args.workspaceId, true);
      }} }) };
    } catch (error) {
      reply = { ok: false, errorCode: error.code ?? 'CINDY_DISPATCH_FAILED',
        message: ['MULTICA_WORKSPACE_DENIED','MULTICA_CONFIRM_REQUIRED'].includes(error.code)
          ? error.message : '娲惧崟妫€鏌ユ湭瀹屾垚銆傝鎸夊師閰嶇疆妫€鏌ュ洖鎵с€? };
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
      message: ['set_issue_status', 'create_issue', 'update_issue', 'assign_issue', 'add_issue_comment'].includes(msg.tool)
        ? 'Multica 鎻掍欢杩炴帴涓柇锛屽啓鍏ョ粨鏋滄湭纭銆傝鍏堣鍙栦换鍔℃垨璇勮鏍稿銆?
        : '鏃犳硶璋冪敤 Multica 鎻掍欢锛岃妫€鏌ユ彃浠舵槸鍚﹀凡鍚敤銆?
    };
  }
  await cindy.send({ type: 'tool-result', callId: msg.callId, ...reply });
});
announceRoutineSource();
