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
    if(current.selections.at(-1)?.instance===instance && current.selections.at(-1)?.space===space)return;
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
const boardReads = new Set(['boardSessionResolve','boardCheckSession','boardRelease','boardOverview', 'boardWorkspaces', 'boardContext', 'boardPage', 'boardLoginStatus']);
const readerMethods = new Set(['boardDetail','boardDiscussion','boardDocument','boardRelations']);
const boardActions = new Set(['boardInstall','boardBeginLogin','boardClaim', 'boardRetryClaim', 'boardBatchClaim', 'openBoardIssue', 'prepareConversationTransfer','boardBindCurrent','boardOpenBinding','boardTransferHere','boardRevokeBinding','boardCancelTransfer']);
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

// A tool call has an authenticated caller. A global board has no caller:
// require the host's foreground task and the exact live view at every gate.
const writesInFlight=new Set(), relationDrafts=new Map();
const denyRoute=()=>{throw dispatchError('CINDY_BINDING_MISMATCH','无法核实当前对话和工单的唯一关联。已停止，请只读核对。');};
async function focusedSession(){
  const result=await cindy.taskView?.({peek:true});
  if(!result?.ok||typeof result.sessionId!=='string'||!result.sessionId.trim())denyRoute();
  return result.sessionId;
}
function safeTarget(proof,sessionId){
  const label=proof.slug+' · '+proof.identifier+'\n当前对话 '+sessionId;
  if(!/^[a-z0-9_-]+$/i.test(proof.slug)||!/^[a-z][a-z0-9]*-\d+$/i.test(proof.identifier)||
    !/^[a-z0-9_-]+$/i.test(sessionId)||label.length>180)denyRoute();
  return label;
}
async function liveBinding(route,sessionId,accountId,callId,reservation){
  if(!sessionId||!uuid.test(accountId)||!uuid.test(route.workspaceId)||!uuid.test(route.issueId)||!route._boardProfile)denyRoute();
  const read=await worker('get_issue',{workspaceId:route.workspaceId,issue:route.issueId,_boardProfile:route._boardProfile},callId);
  const issue=read?.issue;
  if(read?.workspaceId!==route.workspaceId||issue?.id!==route.issueId||!issue.identifier||!opaqueHash(issue.referenceHash)||
     (route.referenceHash!==undefined && route.referenceHash!==issue.referenceHash))denyRoute();
  const canonical={workspaceId:route.workspaceId,issueId:route.issueId,identifier:issue.identifier,_boardProfile:route._boardProfile,referenceHash:issue.referenceHash};
  const proof=await worker('verifiedMutationScope',{...canonical,identifier:issue.identifier,expectedAccount:accountId,profile:route._boardProfile},callId);
  if(proof.issueId!==canonical.issueId || proof.workspaceId!==canonical.workspaceId || proof.identifier!==issue.identifier ||
    proof.referenceHash!==canonical.referenceHash||proof.profile!==route._boardProfile||proof.expectedAccount!==accountId||
    proof.status!==issue.status||proof.updatedAt!==issue.updatedAt||!proof.revision)denyRoute();
  const service=await loadClaims();
  const state=service.requireCurrentBinding(canonical,{sessionId,accountId},reservation);
  if(state.unresolvedWrite)denyRoute();
  const version=state.handoffVersion;
  return {accountId,sessionId,version,route:canonical,proof,stamp:JSON.stringify([sessionId,version,proof])};
}
async function captureBinding(route,guard){
  await guard.verify();
  const sessionId=await focusedSession();
  const checked=await liveBinding(route,sessionId,guard.accountId);
  guard.current();
  if(checked.proof.slug!==guard.slug||sessionId!==await focusedSession())denyRoute();
  return {...checked,viewId:route.viewId};
}
async function guardedCommit(binding,expected,guard,check,action){
  const active=await captureBinding(binding,guard);
  if(active.stamp!==expected.stamp)denyRoute();
  return (await loadClaims()).withBinding(active.route,{...active,viewId:binding.viewId},async(_,reserve)=>{
    if(await focusedSession()!==active.sessionId)denyRoute();
    guard.current();check();
    const result=await action(reserve);
    const live=await worker('verifiedMutationScope',{...expected.proof,_boardProfile:binding._boardProfile});
    if(['issueId','workspaceId','referenceHash','identifier','profile','revision','expectedAccount','slug','role'].some(k=>live[k]!==expected.proof[k]) ||
      (result.status && result.outcome==='verified' && result.status!==live.status))denyRoute();
    guard.current();
    if(await focusedSession()!==active.sessionId)denyRoute();
    if(result.recordKey && result.outcome==='verified'){localStorage.setItem(result.recordKey,'verified');delete result.recordKey;}
    return result;
  });
}
async function conversationTarget(args,context,callId){
  if(!callId || !context?.session_id || context.workdir_is_read_only!==false || context.hidden || context.archived ||
      !args.issue || !(args.workspaceId||args.workspace))denyRoute();
  const sessionId=context.session_id;
  const profiles=await worker('dispatchProfiles',{},callId);
  if(profiles.length!==1||!profiles[0])denyRoute();
  const _boardProfile=profiles[0];
  const accountId=await worker('dispatchAccount',{_boardProfile},callId);
  const spaces=await worker('boardWorkspaces',{_boardProfile,fresh:true},callId);
  const matches=spaces.filter(w=>[w.slug,w.id,w.name].includes(args.workspaceId||args.workspace));
  if(matches.length!==1)denyRoute();
  const workspaceId=matches[0].id;
  const {issue,workspaceId:returned}=await worker('get_issue',{workspaceId,issue:args.issue,_boardProfile},callId);
  if(returned!==workspaceId || ![issue?.identifier,issue?.id].includes(args.issue) ||
     (args.referenceHash!==undefined&&args.referenceHash!==issue?.referenceHash))denyRoute();
  const current=await liveBinding({workspaceId,issueId:issue.id,referenceHash:issue.referenceHash,_boardProfile},sessionId,accountId,callId);
  if(current.proof.identifier!==issue.identifier||current.proof.slug!==matches[0].slug||current.proof.status!==issue.status ||
     current.proof.updatedAt!==issue.updatedAt||await focusedSession()!==sessionId)denyRoute();
  return current;
}
async function guardedEdit(method,args,context,callId){
  const active=await conversationTarget(args,context,callId);
  const keys=method==='assign_issue'?['assigneeId']:['title','description','descriptionRevision','priority'];
  const fields=Object.fromEntries(keys.filter(k=>Object.hasOwn(args,k)).map(k=>[k,args[k]]));
  const body=safeTarget(active.proof,active.sessionId)+'\n修改字段 '+Object.keys(fields).join('、')+'。不更改状态。';
  if(!Object.keys(fields).length||body.length>290)denyRoute();
  const answer=await cindy.confirm({body,confirmText:'确认修改',cancelText:'取消'});
  if(!answer?.ok||answer.confirmed!==true)return {outcome:'cancelled',confirmed:false};
  const current=await conversationTarget(args,context,callId);
  if(current.stamp!==active.stamp)denyRoute();
  return (await loadClaims()).withBinding(current.route,current,async(_,reserve)=>{
    const {workspaceId,issueId,_boardProfile,referenceHash}=current.route;
    if(await focusedSession()!==current.sessionId)denyRoute();
    reserve();
    const result=await worker(method,{workspaceId,issue:issueId,_boardProfile,...fields},callId);
    if(!result.confirmed||result.writeError||result.workspaceId!==workspaceId||result.issue.id!==issueId||
       result.issue.referenceHash!==referenceHash||result.issue.status!==current.proof.status||await focusedSession()!==current.sessionId)denyRoute();
    return result;
  });
}
async function guardedStatus(args,context,callId,relation,guard,expectedVersion){
  const flight='session:'+context?.session_id;
  if(writesInFlight.has(flight))throw dispatchError('CINDY_OPERATION_BUSY','本对话正在确认，请勿重复提交。');
  writesInFlight.add(flight);
  try {
  guard?.current();
  const initial=await conversationTarget(args,context,callId);
  const {route,sessionId,proof}=initial;
  if(relation && relation.stamp!==initial.stamp || guard && (expectedVersion!==initial.version || guard.accountId!==initial.accountId || guard.slug!==proof.slug || guard.profile!==route._boardProfile))denyRoute();
  guard?.current();
  const service=await loadClaims();
  const token=JSON.stringify([route.workspaceId,route.issueId]);
  if(writesInFlight.has(token))throw dispatchError('CINDY_OPERATION_BUSY','该工单正在确认，勿重复提交。');
  writesInFlight.add(token);
  const verify=async()=>{
    const latest=await conversationTarget(args,context,callId);
    if(latest.stamp!==initial.stamp)denyRoute();guard?.current();
  };
  try {
    const revoke=args.operation==='revoke';
    const status=relation?relation.status:args.status;
    if(!revoke&&(typeof status!=='string'||!status||status.length>64||/[\s\x00-\x1f]/.test(status)))denyRoute();
    const body=safeTarget(proof,sessionId)+'\n'+(revoke?'解除本机承接，保留历史，不修改工单或评论。':
      '工单状态 '+proof.status+' → '+status+'\n仅修改此单，不修改父项或同级。');
    if(body.length>290||!cindy.confirm)denyRoute();
    const answer=await cindy.confirm({body,confirmText:revoke?'解除关联':'确认修改状态',cancelText:'取消'});
    if(answer?.ok!==true||answer.confirmed!==true)return {outcome:'cancelled',confirmed:false};
    if(revoke)return service.revoke(route,{sessionId,accountId:initial.accountId,version:initial.version,verify});
    await verify();
    if(relation)await relation.verify(initial);
    return await service.withBinding(route,initial,async(_,reserve)=>{
      if(await focusedSession()!==sessionId)denyRoute();
      reserve({kind:'status',source:relation?'relation':'conversation',requestId:callId,targetStatus:status});
      const result=await worker('set_issue_status',{_boardProfile:route._boardProfile,proof,status},callId);
      const read=await worker('verifiedMutationScope',{...proof,_boardProfile:route._boardProfile},callId);
      const matched=['workspaceId','issueId','identifier','referenceHash','expectedAccount','profile','slug','role','revision'].every(k=>proof[k]===read[k]);
      if(!matched||read.status!==status||await focusedSession()!==sessionId||result.confirmed!==true||
         !['already_set','verified'].includes(result.outcome)||result.issue?.id!==route.issueId||result.issue.identifier!==proof.identifier||
         result.issue.referenceHash!==route.referenceHash||result.issue.status!==status||result.workspaceId!==route.workspaceId||
         result.issueId!==route.issueId||result.referenceHash!==route.referenceHash||result.identifier!==proof.identifier||result.requestedStatus!==status)
        return {confirmed:false,outcome:'unknown',message:'可能已写入错误工单。请只读核对工单状态和操作记录，不要自动重试或回滚。'};
      return result;
    });
  }finally{writesInFlight.delete(token);}
  }finally{writesInFlight.delete(flight);}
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
      if(prepared.target.issue!==preview.binding.proof.identifier || prepared.input.issueId!==binding.issueId)denyRoute();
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
    if((await captureBinding(binding,guard)).stamp!==preview.binding.stamp)denyRoute();
    const snippet = prepared.target.text.replace(/\s+/g,' ').slice(0,95);
    const answer = await cindy.confirm({body:(safeTarget(preview.binding.proof,preview.binding.sessionId)+'\n将 AI 结果写回 '+
      prepared.target.issue+' · '+String(prepared.target.agentName||'').slice(0,40)+' · '+String(prepared.target.runId||'').slice(0,12)+'？\n'+snippet+(snippet.length < prepared.target.text.length ? '…' : '')).slice(0,290),
      confirmText:'写回评论',cancelText:'取消'});
    if (answer?.ok !== true || answer.confirmed !== true) return {outcome:'cancelled',message:'本次回写未获确认。'};
    guard.current();
    if (writebackPreviews.get(key) !== preview || preview.until <= Date.now()) {
      throw dispatchError('MULTICA_WRITEBACK_EXPIRED','当前工单或评论已变化，请重新预览。');
    }
    return await guardedCommit(binding,preview.binding,guard,()=>{
      if(writebackPreviews.get(key)!==preview||preview.until<=Date.now())throw dispatchError('MULTICA_WRITEBACK_EXPIRED','预览已失效。');
    },async reserve=>{
    if (localStorage.getItem(journalKey) !== null) return {outcome:'unknown',message:'已有该结果的回写记录，请到原工单核对。'};
    localStorage.setItem(journalKey, 'pending');
    if (localStorage.getItem(journalKey) !== 'pending') throw dispatchError('MULTICA_WRITEBACK_STORAGE','无法保存防重记录，请稍后重试。');
    reserve({kind:'comment',source:'ai_result',requestId:prepared.key,runId:prepared.input.runId});
    const result = await worker('boardWritebackCommit',{...prepared,_boardProfile:binding._boardProfile});
    if(result.outcome==='verified' && (!uuid.test(result.commentId)||result.workspaceId!==binding.workspaceId||result.issueId!==binding.issueId||result.identifier!==prepared.target.issue||result.runId!==prepared.input.runId))denyRoute();
    if (result.outcome === 'verified') result.recordKey=journalKey;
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
      if(prepared.target.issue!==preview.binding.proof.identifier || prepared.input.issueId!==binding.issueId)denyRoute();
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
    if((await captureBinding(binding,guard)).stamp!==preview.binding.stamp)denyRoute();
    const target=prepared.target||{};
    const body=safeTarget(preview.binding.proof,preview.binding.sessionId)+'\n'+(phase==='final'
      ? '工单状态 '+preview.binding.proof.status+' → '+String(target.status||'').slice(0,40)+'？\n'
      : '向工单 '+String(target.issue||'').slice(0,60)+' 的智能体 '+String(target.agent?.name||'').slice(0,80)+' 发布评论并触发运行？\n') +
      (String(target.comment||target.output||'').replace(/\s+/g,' ').slice(0,150));
    const answer=await cindy.confirm({body:body.slice(0,290),confirmText:phase==='final'?'更新状态':'发布并触发',cancelText:'取消'});
    if (answer?.ok!==true || answer.confirmed!==true) return {outcome:'cancelled',message:'本次操作未获确认。'};
    guard.current();
    if (agentRelayPreviews.get(key)!==preview || preview.until<=Date.now()) throw dispatchError('MULTICA_AGENT_EXPIRED','预览已过期，请重新核对。');
    return await guardedCommit(binding,preview.binding,guard,()=>{
      if(agentRelayPreviews.get(key)!==preview || preview.until<=Date.now() || prepared.input.issueId!==params.issueId)throw dispatchError('MULTICA_AGENT_EXPIRED','预览已失效。');
    },async reserve=>{
    if (localStorage.getItem(journalKey)!==null) return {outcome:'unknown',message:'已有该操作记录，请到原工单核对。'};
    localStorage.setItem(journalKey,'pending');
    if (localStorage.getItem(journalKey)!=='pending') throw dispatchError('MULTICA_AGENT_STORAGE','无法保存防重记录。');
    reserve({kind:phase==='final'?'status':'relay',source:'agent_relay',requestId:target.requestKey||prepared.key,runId:target.executionId,agentId:target.agent?.id,targetStatus:target.status});
    const result=await worker(phase==='final'?'boardAgentFinalizeCommit':'boardAgentCommit',
      {...prepared,_boardProfile:binding._boardProfile});
    if(['queued','comment_verified'].includes(result.outcome) && (result.workspaceId!==binding.workspaceId||result.issueId!==binding.issueId||result.identifier!==target.issue||result.requestKey!==target.requestKey||!uuid.test(result.commentId)))denyRoute();
    if (result.outcome==='verified'){if(phase!=='final'||result.status!==target.status||result.executionId!==target.executionId)denyRoute();result.recordKey=journalKey;}
    if (result.outcome==='blocked') localStorage.removeItem(journalKey);
    return result;
    });
  } finally {
    if (agentRelayPreviews.get(key)===preview) agentRelayPreviews.delete(key);
  }
}
// One handle per successful overview, never a process-wide active workspace.
const views = new Map();
// A URL is a hint. Only this resident page can resolve a navigation id to
// the live foreground session, account, binding revision and canonical issue.
const taskBoards=new Map();
let taskEpoch=0;
let focusUnsupported=false;
function releaseBoardView(id){
  views.get(id)?.detail?.transfer?.abort();
  views.delete(id);
  for(const previews of [writebackPreviews,agentRelayPreviews]){
    for(const key of previews.keys())if(key.startsWith(id+':'))previews.delete(key);
  }
}
function invalidateTaskBoards(sourceWindow){
  for(const view of views.values())view.detail?.transfer?.abort();
  taskEpoch++;taskBoards.clear();
  // Only the originating view may finish receiving its newly confirmed transfer
  // instruction. From here it can cancel that transfer, never write the issue.
  if(sourceWindow){
    sourceWindow.epoch=taskEpoch;sourceWindow.transferOnly=true;
    taskBoards.set(sourceWindow.windowId,sourceWindow);
  }
  for(const [id,view] of views)if(view.navigation&&view.navigation!==sourceWindow)releaseBoardView(id);
  boardChannel.postMessage({type:'invalidateTaskBoards',except:sourceWindow?.navigationId});
}
function taskCurrent(nav){
  if(nav&&(nav.epoch!==taskEpoch||taskBoards.get(nav.windowId)!==nav))denyRoute();
}
async function resolveTaskBoard(scope,sessionId){
  if(!scope||!uuid.test(scope.windowId)||!Number.isSafeInteger(scope.generation)||scope.generation<1||!sessionId)denyRoute();
  const prior=taskBoards.get(scope.windowId);
  if(prior&&prior.generation>=scope.generation)denyRoute();
  const nav={windowId:scope.windowId,generation:scope.generation,sessionId,epoch:taskEpoch};
  taskBoards.set(nav.windowId,nav);
  if(await focusedSession()!==sessionId)denyRoute();
  const service=await loadClaims(),route=service.sessionRoute(sessionId);
  if(!route){taskCurrent(nav);return {state:'unbound'};}
  const live=await liveBinding(route,sessionId,route.accountId);
  if(live.version!==route.revision||await focusedSession()!==sessionId)denyRoute();
  taskCurrent(nav);
  nav.route=route;nav.service=service;nav.navigationId=crypto.randomUUID();
  return {state:'bound_current',navigationId:nav.navigationId,revision:route.revision,workspaceId:route.workspaceId,
    target:{id:route.issueId,identifier:route.identifier,referenceHash:route.referenceHash}};
}
async function checkTaskBoard(nav){
  taskCurrent(nav);
  if(!nav.route||await focusedSession()!==nav.sessionId)denyRoute();
  taskCurrent(nav);
  if(nav.transferOnly){
    const pending=await nav.service.inspectAgent(nav.route,nav.route.accountId);
    if(!pending.transferPending||pending.handoffVersion!==nav.route.revision||pending.handoffSessionId!==nav.sessionId||
       pending.referenceHash!==nav.route.referenceHash||await focusedSession()!==nav.sessionId)denyRoute();
    taskCurrent(nav);return;
  }
  const route=nav.service.sessionRoute(nav.sessionId);
  if(!route||JSON.stringify(route)!==JSON.stringify(nav.route))denyRoute();
}
async function taskRequest(scope,method,params,read){
  const nav=taskBoards.get(scope.windowId);
  if(!nav?.route||nav.generation!==scope.generation||nav.navigationId!==scope.navigationId||
     scope.viewId!==(params.viewId||null)||scope.revision!==nav.route.revision||scope.targetId!==nav.route.issueId||scope.issueId!==(params.issueId||null))denyRoute();
  const {workspaceId,issueId,referenceHash,accountId,_boardProfile}=nav.route;
  if((params.workspaceId&&params.workspaceId!==workspaceId)||(params.selectedId&&params.selectedId!==workspaceId)||
     (params._boardProfile&&params._boardProfile!==_boardProfile))denyRoute();
  if(nav.transferOnly&&!['boardReady','boardClaimState','boardCancelTransfer'].includes(method))denyRoute();
  if(nav.transferOnly&&method==='boardClaimState'&&(params.issueId!==issueId||scope.mode!=='follow'||params.reviewPartial))denyRoute();
  if(method==='boardOverview')params.selectedId=workspaceId;
  else if(!['boardReady','boardPage'].includes(method)&&views.get(params.viewId)?.navigation!==nav)denyRoute();
  const manualRecovery=scope.mode==='manual'&&params.issueId!==issueId&&['boardTransferHere','boardOpenBinding'].includes(method);
  if(!manualRecovery&&(!read||method==='boardCheckSession'||writebackReads.has(method)||agentRelayReads.has(method))){
    if(params.issueId!==issueId||scope.mode!=='follow'||(params.referenceHash&&params.referenceHash!==referenceHash))denyRoute();
    if(!nav.transferOnly){
      const active=await liveBinding(nav.route,nav.sessionId,accountId);
      if(active.version!==nav.route.revision)denyRoute();
    }
  }
  params._boardProfile=_boardProfile;
  await checkTaskBoard(nav);return nav;
}
function dispatchGuard(params, method) {
  const view = views.get(params?.viewId);
  function current() {
    taskCurrent(view?.navigation);
    if (!view || views.get(params.viewId) !== view || params.workspaceId !== view.workspaceId ||
        params._boardProfile !== view.profile) {
      throw dispatchError('MULTICA_VIEW_CHANGED', '看板已切换，请重新选择并确认。');
    }
  }
  current();
  if (['boardClaim','boardRetryClaim','boardBatchClaim'].includes(method) && params.confirmed !== true)
    throw dispatchError('MULTICA_CONFIRM_REQUIRED','请先确认本次操作。');
  return {current,slug:view.slug,profile:view.profile,accountId:view.accountId, async verify() {
    current();
    if (!view.accountId || await worker('dispatchAccount', {_boardProfile:view.profile}) !== view.accountId)
      throw dispatchError('MULTICA_ACCOUNT_CHANGED', '无法核对看板账号，请刷新后重新选择。');
    await requireDispatchWorkspace(view.workspaceId, true, view.profile);
    current();
  }};
}
// Share only simultaneous display reads. Mutations must always revalidate separately.
async function readScope(sessionId,workspaceId,issueId){
  const service=await loadClaims();
  const snapshot=()=>JSON.stringify([bridgeAgent,service.readStamp(sessionId,workspaceId,issueId)]);
  const before=snapshot();
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(before));
  const digest=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  const current=()=>{if(snapshot()!==before)denyRoute();};
  current();return {digest,current};
}
const detailReads=new Map();
function readBoardDetail(params,guard){
  const {workspaceId,issueId,viewId,_boardProfile}=params;
  const fresh=params.fresh===true;
  const readPartition=params.readPartition;
  const id=JSON.stringify([readPartition,viewId,_boardProfile,guard.accountId,workspaceId,issueId]);
  const pending=detailReads.get(id);
  if(pending&&(!fresh||pending.fresh))return pending.value;
  const entry={fresh};
  entry.value=worker('boardDetail',{workspaceId,issueId,viewId,_boardProfile,expectedAccount:guard.accountId,fresh,readPartition})
    .then(row=>{if(detailReads.get(id)!==entry)denyRoute();return row;})
    .finally(()=>{if(detailReads.get(id)===entry)detailReads.delete(id);});
  detailReads.set(id,entry);
  return entry.value;
}
async function verifiedRoute(params,guard,display=false){
  guard.current();
  const {workspaceId,issueId,viewId,_boardProfile}=params;
  const issue=display?await readBoardDetail(params,guard):await worker('boardDetail',{workspaceId,issueId,viewId,_boardProfile,expectedAccount:guard.accountId,fresh:true});
  guard.current();
  const referenceHash=opaqueHash(issue?.referenceHash);
  if(!referenceHash||issue.id!==issueId||(params.referenceHash!==undefined && opaqueHash(params.referenceHash)!==referenceHash))
    throw dispatchError('MULTICA_INVALID_REFERENCE','缺少可核验的工单引用或工单已变化，请刷新。');
  const digest=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['reference',workspaceId,issueId,issue.identifier])));
  if(Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')!==referenceHash)denyRoute();
  return {issue,route:{...params,identifier:issue.identifier,accountId:guard.accountId,referenceHash}};
}
// A workspace view can survive closing and reopening the same issue. The
// confirmation belongs to one detail instance and one foreground epoch.
function beginBindingAction(params){
  const view=views.get(params.viewId),detail=view?.detail,epoch=taskEpoch,until=Date.now()+120000;
  if(!view)throw dispatchError('MULTICA_VIEW_CHANGED','看板已切换，请重新选择。');
  if(!detail||detail.id!==params.detailId||detail.issueId!==params.issueId||epoch!==params.expectedEpoch)denyRoute();
  if(detail.transfer)throw dispatchError('CINDY_OPERATION_BUSY','此详情已有转移等待确认。');
  const controller=new AbortController();
  detail.transfer=controller;
  return {signal:controller.signal,current(){
    if(controller.signal.aborted||epoch!==taskEpoch||Date.now()>=until||views.get(params.viewId)!==view||view.detail!==detail||detail.transfer!==controller)denyRoute();
  },end(){if(detail.transfer===controller)delete detail.transfer;}};
}
async function transferBoardBinding(params,guard,request){
  request.current();
  const {route,issue}=await verifiedRoute(params,guard);
  const service=await loadClaims(),accountId=guard.accountId,sessionId=await focusedSession();
  const record=await service.inspectAgent(route,accountId);
  const model=service.project(route,record,sessionId,accountId),binding=model.conversationBinding;
  if(sessionId!==params.expectedSession||params.identifier!==issue.identifier||params.referenceHash!==route.referenceHash||
     params.bindingSession!==binding.sessionId||params.expectedRevision!==binding.revision||
     params.currentRevision!==model.taskView.bindingRevision||!['transfer_here','preview_move'].includes(params.action)||!model.allowedActions.includes(params.action))denyRoute();
  const changesIssue=params.action==='preview_move';
  const from=changesIssue?service.sessionRoute(sessionId):route;
  const source=changesIssue?sessionId:binding.sessionId;
  const version=changesIssue?model.taskView.bindingRevision:binding.revision;
  if(!from||!version||!source)denyRoute();
  const current=()=>{request.current();guard.current();};
  const sessions=[...new Set([source,sessionId])];
  const resolveSessions=async()=>Promise.all(sessions.map(async id=>{
    const target=await cindy.targets.resolve({target:{kind:'task',id}});
    if(target?.kind!=='task'||target.id!==id)throw dispatchError('CINDY_TARGET_MISSING','无法核实目标对话，请先核对会话。');
    const label=String(target.label||'').replace(/[\x00-\x1f\x7f]/g,' ').trim().slice(0,36);
    return label&&label!==id?label+'（'+id+'）':id;
  }));
  const [names,original]=await Promise.all([resolveSessions(),changesIssue?verifiedRoute({...from,viewId:params.viewId},guard):{issue}]);
  const sameIssue=(a,b)=>['id','identifier','referenceHash','status','updated','updatedAt'].every(k=>a[k]===b[k]);
  const verify=async()=>{
    current();
    await guard.verify();
    const [target,previous,latestNames]=await Promise.all([verifiedRoute(route,guard),
      changesIssue?verifiedRoute({...from,viewId:params.viewId},guard):null,resolveSessions()]);
    if(!sameIssue(issue,target.issue)||previous&&!sameIssue(original.issue,previous.issue)||
       JSON.stringify(names)!==JSON.stringify(latestNames)||await worker('dispatchAccount',{_boardProfile:guard.profile})!==accountId||
       await focusedSession()!==sessionId)denyRoute();
    current();
  };
  const body=['工作区 '+guard.slug,changesIssue?'当前对话 '+names[0]+'\n工单 '+from.identifier+'（'+original.issue.status+'） → '+issue.identifier+'（'+issue.status+'）':
    '工单 '+issue.identifier+' · '+issue.status+'\n原对话 '+names[0]+' → 当前对话 '+names[1],'确认后原关联停止写入，仅转移本机承接。'].join('\n');
  if(!issue.status||!original.issue.status||body.length>300||typeof cindy.confirm!=='function')denyRoute();
  current();
  return service.transferHere(route,{from,source,version,accountId,sessionId,viewId:params.viewId,targetRevision:binding.revision,
    current,verify,signal:request.signal,confirm:async()=>{
      const answer=await cindy.confirm({body,confirmText:'确认转移',cancelText:'保留原关联'});
      if(answer?.ok!==true)throw dispatchError('CINDY_CONFIRM_UNAVAILABLE','宿主未能完成确认，请刷新关联。');
      return answer.confirmed===true;
    }});
}
async function openBoardBinding(params,guard,request){
  const {bindingSession:target,sourceVersion,identifier,referenceHash}=params;
  if(!target||!uuid.test(sourceVersion)||!opaqueHash(referenceHash)||!/^[a-z][a-z0-9]*-\d+$/i.test(identifier))denyRoute();
  const service=await loadClaims(),origin=await focusedSession();
  const route={...params,accountId:guard.accountId};
  const readOwner=()=>service.requireCurrentBinding(route,{sessionId:target,accountId:guard.accountId,handoffVersion:sourceVersion});
  request.current();
  if(origin!==params.expectedSession)denyRoute();
  const model=service.project(route,readOwner(),origin,guard.accountId);
  if(origin===target&&model.allowedActions.includes('continue_current'))return {outcome:'current'};
  if(!model.allowedActions.includes('view_binding'))denyRoute();
  const resolved=await cindy.targets.resolve({target:{kind:'task',id:target}});
  if(resolved?.kind!=='task'||resolved.id!==target)throw dispatchError('CINDY_TARGET_MISSING','无法找到或访问已关联对话，请只读核对。');
  if(await focusedSession()!==origin)denyRoute();
  request.current();guard.current();readOwner();
  const opened=await cindy.taskView({sessionId:target,focus:true});
  if(taskEpoch!==params.expectedEpoch){
    if(taskEpoch!==params.expectedEpoch+1||await focusedSession()!==target)denyRoute();
  }else request.current();
  readOwner();
  if(opened?.ok&&opened.sessionId!==target)denyRoute();
  if(opened?.ok&&opened.focusRequested===true)return {outcome:'requested'};
  if(opened?.ok||['UNSUPPORTED','NOT_SUPPORTED'].includes(opened?.errorCode)){
    focusUnsupported=true;return {outcome:'unsupported'};
  }
  throw dispatchError('CINDY_FOCUS_FAILED','宿主未能打开目标对话，请核对会话。');
}
boardChannel.onmessage = async ({ data }) => {
  if(data?.type==='ownershipDetail'){
    const view=views.get(data.viewId);
    if(!view||!uuid.test(data.detailId)||!uuid.test(data.issueId))return;
    if(data.open===true){
      view.detail?.transfer?.abort();
      view.detail={id:data.detailId,issueId:data.issueId};
    }else if(view.detail?.id===data.detailId){
      view.detail.transfer?.abort();delete view.detail;
    }
    return;
  }
  if(data?.type==='releaseTaskBoard'){
    const nav=taskBoards.get(data.windowId);
    if(nav?.generation===data.generation)taskBoards.delete(data.windowId);
    return;
  }
  if (data?.type === 'releaseView') {releaseBoardView(data.viewId);return;}
  if (data?.type === 'cancelWriteback') { writebackPreviews.delete(writebackKey(data)); return; }
  if (data?.type === 'cancelAgentRelay') { agentRelayPreviews.delete(agentRelayKey(data,data.phase==='final'?'final':'relay')); return; }
  const read = data?.type === 'read' && (boardReads.has(data.method) || readerMethods.has(data.method) || writebackReads.has(data.method) || agentRelayReads.has(data.method) || ['boardClaimState','boardDestinations','boardReady','boardBatchProgress'].includes(data.method));
  if ((!read && !(data?.type === 'action' && (boardActions.has(data.method) || writebackActions.has(data.method) || agentRelayActions.has(data.method)))) || typeof data.id !== 'string' || data.id.length > 80) return;
  const { id, method, scope } = data;
  const params={...data.params};
  boardChannel.postMessage({ type: 'accepted', id, scope });
  if (pendingBoardReads.has(id)) return;
  pendingBoardReads.add(id);
  let transfer;
  try {
    if(method==='boardTransferHere'||method==='boardOpenBinding'||method==='prepareConversationTransfer'&&params.intent==='transfer')transfer=beginBindingAction(params);
    if(method==='boardSessionResolve'){
      const result=await resolveTaskBoard(scope,params.sessionId);
      boardChannel.postMessage({type:'result',id,scope,result});return;
    }
    const navigation=scope?await taskRequest(scope,method,params,read):null;
    if(!navigation&&(views.get(params.viewId)?.navigation||method==='boardCheckSession'))denyRoute();
    delete params.readPartition;
    let snapshot;
    if(['boardOverview','boardPage','boardDetail','boardContext','boardClaimState'].includes(method)){
      const session=navigation?.sessionId||null;
      snapshot=await readScope(session,params.workspaceId,params.issueId);
      params.readPartition=snapshot.digest;
    }
    let result;
    let guard;
    if (!boardReads.has(method) && !['boardBeginLogin','boardReady','openBoardIssue','boardInstall'].includes(method)) {
      guard = dispatchGuard(params,method);
      // The document worker independently verifies account and ownership on both sides of the read.
      if (!(writebackReads.has(method) || writebackActions.has(method) || agentRelayReads.has(method) || agentRelayActions.has(method)) && (!readerMethods.has(method) || method==='boardDetail')) {
        if (params._boardProfile) await worker('verifyDispatchProfile',{expected:params._boardProfile,_boardProfile:params._boardProfile});
        if (!read || (params._boardProfile && !['boardClaimState','boardDestinations','boardDetail'].includes(method))) await guard.verify();
      }
      guard.current();
    }
    if(method==='boardCheckSession')result={current:true};
    else if (writebackReads.has(method) || writebackActions.has(method)) result = await handleWriteback(method,params,guard);
    else if (agentRelayReads.has(method) || agentRelayActions.has(method)) result = await handleAgentRelay(method,params,guard);
    else if (method === 'boardRelease') result=await checkCliUpdate();
    else if(method==='boardInstall') result=await installFromRelease(params);
    else if (method === 'boardReady') result = true;
    else if (method==='boardDetail') result=await readBoardDetail(params,guard);
    else if (readerMethods.has(method)) result = await worker(method, {...params, expectedAccount:guard.accountId});
    else if (method === 'boardClaimState') {
      const claims=await loadClaims();
      const {route,issue}=await verifiedRoute(params,guard,!params.reviewPartial);
      const state=route.reviewPartial===true?await claims.reviewPartial(route,guard):await claims.inspect(route);
      const epoch=taskEpoch;
      let focus;
      try{focus=await focusedSession();}catch{}
      if(epoch!==taskEpoch)denyRoute();
      if(state.handoffSessionId){
        if(state.referenceHash!==route.referenceHash)denyRoute();
      }
      result={...state,...claims.project(route,state,focus,guard.accountId),ownershipEpoch:epoch,canOpen:!!focus&&!focusUnsupported,identityVerified:true,owner:!state.handoffSessionId?'none':!focus?'unknown':focus===state.handoffSessionId?'current':'other',
        identifier:issue.identifier,issueStatus:issue.statusName||issue.status,referenceHash:route.referenceHash,pluginVersion:bridgeAgent.split('/')[1]};
    }
    else if(method==='boardTransferHere')result=await transferBoardBinding(params,guard,transfer);
    else if(method==='boardBindCurrent'){
      const {route,issue}=await verifiedRoute({...params,fresh:true},guard);
      const service=await loadClaims(),sessionId=await focusedSession(),accountId=guard.accountId;
      const state=await service.inspectAgent(route,accountId);
      const model=service.project(route,state,sessionId,accountId);
      if(!model.allowedActions.includes('bind')||params.expectedRevision!==model.conversationBinding.revision)denyRoute();
      const verify=async()=>{
        await guard.verify();
        const latest=await verifiedRoute(route,guard);
        if(['id','identifier','updatedAt','status','referenceHash'].some(k=>latest.issue[k]!==issue[k])||await focusedSession()!==sessionId)denyRoute();
        guard.current();
      };
      const answer=await cindy.confirm({body:safeTarget({slug:guard.slug,identifier:issue.identifier},sessionId)+'\n仅关联当前对话，不派单、不评论、不改工单。',confirmText:'在当前对话承接',cancelText:'取消'});
      if(!answer?.ok||!answer.confirmed)result={outcome:'cancelled'};
      else result=await service.bindConversation(route,{accountId,sessionId,viewId:params.viewId,explicit:true,verify,
        identifier:issue.identifier,expectedRevision:params.expectedRevision,referenceHash:route.referenceHash});
    }
    else if (method==='boardClaim'||method==='boardRetryClaim') {
      const {route}=await verifiedRoute(params,guard);
      const service=await loadClaims();
      result=method==='boardClaim'?await service.accept(route,{guard}):await service.retry(route,guard);
    }
    else if (method === 'boardDestinations') result = await (await loadClaims()).destinations(params.workspaceId,params.fresh===true,params.progressive===true,params._boardProfile);
    else if (method === 'boardBatchClaim') result = await (await loadClaims()).batchAccept(params,guard);
    else if (method === 'boardBatchProgress') result = await (await loadClaims()).batchProgress(params);
    else if(method==='boardOpenBinding')result=await openBoardBinding(params,guard,transfer);
    else if (['boardRevokeBinding','boardCancelTransfer'].includes(method)) {
      const {issue,route}=await verifiedRoute({...params,fresh:true},guard);
      const service=await loadClaims();
      const record=await service.inspectAgent(route,guard.accountId);
      if(!record.handoffSessionId||record.unresolvedWrite||record.handoffVersion!==params.sourceVersion||!params.sourceVersion)denyRoute();
      const session=record.handoffSessionId;
      guard.current();
      if(await focusedSession()!==session)denyRoute();
      if(method==='boardCancelTransfer'){
        const answer=await cindy.confirm({body:'撤销 '+guard.slug+' · '+issue.identifier+' 的待转移凭据？当前对话 '+session,confirmText:'取消转移',cancelText:'保留'});
        if(answer?.ok!==true||answer.confirmed!==true)result={outcome:'cancelled'};
        else{
          await guard.verify();if(await focusedSession()!==session)denyRoute();
          result=await service.cancelTransfer(route,{sessionId:session,accountId:guard.accountId,version:params.sourceVersion,current:guard.current});
        }
      }else result=await guardedStatus({workspaceId:route.workspaceId,issue:issue.identifier,referenceHash:route.referenceHash,operation:'revoke'},
        {session_id:session,workdir_is_read_only:false},id,null,guard,params.sourceVersion);
    }
    else if (method === 'prepareConversationTransfer') {
      const {issue,route}=await verifiedRoute({...params,fresh:true},guard);
      const service=await loadClaims();
      const state=await service.inspectAgent(route,guard.accountId);
      guard.current();
      if(!/^[a-z0-9][a-z0-9_-]{0,79}$/i.test(guard.slug)||!/^[a-z][a-z0-9]*-\d+$/i.test(issue.identifier))
        throw dispatchError('MULTICA_INVALID_REFERENCE','无法确认工作区短名或编号。');
      const reference='[Multica · '+guard.slug+' · '+issue.identifier+'] · ref:'+route.referenceHash;
      if(params.intent==='associate' && state.outcome==='available'){
        result={mode:'associate_existing',text:reference+'\n请将这张工单关联到当前 Cindy 对话，复用已有成果。不要重新派发、重跑、发评论或修改状态。确认关联后报告当前进度。'};
      }else if(params.intent==='transfer' && state.handoffSessionId && state.handoffVersion===params.sourceVersion){
        if(await focusedSession()!==state.handoffSessionId||params.expectedSession!==state.handoffSessionId||params.referenceHash!==route.referenceHash)denyRoute();
        transfer.current();
        if(!state.transferPending){
          const consent=await cindy.confirm({body:safeTarget({slug:guard.slug,identifier:issue.identifier},state.handoffSessionId)+'\n暂停本单写入并生成一次性转移凭据？目标对话仍需确认。',confirmText:'生成转移凭据',cancelText:'取消'});
          if(!consent?.ok||!consent.confirmed)throw dispatchError('CINDY_CANCELLED','已取消转移。');
          await guard.verify();
          const refreshed=await verifiedRoute(route,guard);
          if(issue.status!==refreshed.issue.status||issue.updated!==refreshed.issue.updated||await focusedSession()!==state.handoffSessionId)denyRoute();
        }
        const prepared=await service.prepareConversationTransfer(route,{accountId:guard.accountId,referenceHash:route.referenceHash,
          sourceVersion:params.sourceVersion,current:()=>{guard.current();transfer.current();},sourceWindow:navigation});
        const pending=await service.inspectAgent(route,guard.accountId),owner=state.handoffSessionId;
        if(!pending.transferPending||pending.handoffVersion!==params.sourceVersion||await focusedSession()!==owner)denyRoute();
        result={mode:'transfer',expiresAt:prepared.expiresAt,text:reference+'\n请将这张工单切换到当前对话并接续已有成果。不要重复创建任务、评论或更改状态。\nCINDY-MULTICA-TRANSFER/v1/'+prepared.token};
        result.ownership={...pending,...service.project(route,pending,owner,guard.accountId),ownershipEpoch:taskEpoch,
          identifier:issue.identifier,issueStatus:issue.statusName||issue.status,identityVerified:true,referenceHash:route.referenceHash};
      }else throw dispatchError('CINDY_TRANSFER_UNAVAILABLE','承接已变化或无法核对，请刷新承接状态。');
    }
    else result = await worker(method, params ?? {});
    snapshot?.current();
    if(navigation&&method==='boardTransferHere'&&result.outcome==='handoff_bound'){
      // The atomic move invalidated this navigation. Its new page resolves the
      // destination independently. Only return the read-back receipt to this click.
      boardChannel.postMessage({type:'result',id,scope,result});return;
    }
    if(navigation){
      if(navigation.transferOnly&&!['prepareConversationTransfer','boardClaimState','boardReady'].includes(method))denyRoute();
      await checkTaskBoard(navigation);
      if(method==='boardDetail'&&(result.id!==params.issueId||result.id===navigation.route.issueId&&result.referenceHash!==navigation.route.referenceHash))denyRoute();
    }
    if (method === 'boardOverview' && result.workspace) {
      const accountId = result.context?.self?.split('/')[1];
      if(navigation&&(accountId!==navigation.route.accountId||result.workspace.id!==navigation.route.workspaceId))denyRoute();
      views.set(id, {navigation,workspaceId:result.workspace.id, profile:params._boardProfile,slug:result.workspace.slug,accountId});
      result = {...result, viewId:id};
    }
    guard?.current();
    boardChannel.postMessage({ type: 'result', id, scope, result });
  } catch (error) {
    const message = error.code ? error.message : 'Multica 操作未确认，请检查本机登录并刷新。';
    boardChannel.postMessage({ type: 'result', id, scope, error: message, code:error.code });
  } finally {
    transfer?.end();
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
    claims = Promise.all(['/ownership.js', '/claim-service.js', '/isolated-task.js'].map(loadClaimScript)).then(async () => {
      const fingerprint = async (text) => {
        const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
        return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, '0')).join('');
      };
      const isolated = createIsolatedTasks({ tasks: cindy.tasks, worker, requireWorkspace: requireDispatchWorkspace, fingerprint });
      const service = createClaims({ host: cindy,bindingChanged:invalidateTaskBoards, storage: localStorage, worker, isolated,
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
const bridgeAgent='Cindy-Multica-Bridge/0.16.42';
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

// The private data store exposes read/write, but no rename. Alternate two
// bounded slots so an interrupted write never replaces the last good frame.
const pickerIndex = (()=>{
  const maxAge=10*60*1000;
  let serial=Promise.resolve(),current;
  const path=n=>'cache/reference-'+(n%2)+'.json';
  async function digest(value){
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  }
  function valid(row){
    return opaqueHash(row?.key) && Number.isSafeInteger(row.time) && row.time<=Date.now() && Date.now()-row.time<maxAge &&
      Array.isArray(row.refs) && row.refs.length<=20 && row.refs.every(x=>opaqueHash(x)) && Object.keys(row).length===3;
  }
  async function read(n){
    try {
      const file=await cindy.fs({root:'data',op:'read',path:path(n)});
      if(!file?.ok || typeof file.content!=='string' || file.content.length>32768)return;
      const {schema,seq,rows,checksum}=JSON.parse(file.content);
      if(schema!==1||!Number.isSafeInteger(seq)||seq<1||seq%2!==n||!Array.isArray(rows)||rows.length>16||
        checksum!==await digest([bridgeAgent,1,seq,rows]))return;
      return {seq,rows:rows.filter(valid)};
    } catch {return;}
  }
  async function update(key,refs){
    if(!current){
      const frames=await Promise.all([read(0),read(1)]);
      current=frames.filter(Boolean).sort((a,b)=>b.seq-a.seq)[0]||{seq:0,rows:[]};
    }
    const live=current.rows.filter(valid);
    const hit=live.find(r=>r.key===key);
    if(!refs)return hit?.refs.length;
    if(hit && Date.now()-hit.time<30000 && JSON.stringify(hit.refs)===JSON.stringify(refs))return;
    const entry={key,refs,time:Date.now()};
    if(!valid(entry))return;
    const rows=[...live.filter(r=>r!==hit),entry].slice(-16),seq=current.seq+1;
    const checksum=await digest([bridgeAgent,1,seq,rows]);
    const content=JSON.stringify({schema:1,seq,rows,checksum});
    if(content.length>32768)return;
    const written=await cindy.fs({root:'data',op:'write',path:path(seq),content});
    if(written?.ok && (await read(seq%2))?.seq===seq)current={seq,rows};
  }
  return async data=>{
    const key=opaqueHash(data.cacheIndex);
    delete data.cacheIndex;
    if(!key || data.cached || typeof cindy.fs!=='function')return;
    const refs=data.offline?null:data.items.map(item=>item.referenceHash);
    serial=serial.then(()=>update(key,refs)).catch(()=>undefined);
    if(data.offline)data.cachedCount=await serial;
  };
})();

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
  if(msg.type==='event'&&msg.name==='did-session-switched'){invalidateTaskBoards();return;}
  if(msg.type==='routine-subscriptions') { routineSubscriptions=Array.isArray(msg.subscriptions)?msg.subscriptions:[]; return; }
  if(msg.name==='download-progress' && progress && msg.data?.id===progress.id && ['queued','downloading','verifying','retrying'].includes(msg.data.phase)) progress.last=msg.data.phase;
  if(msg.type==='event'&&msg.name==='card-action'){
    if(agentDispatch)await (await agentDispatch)('card-action',msg);
    return;
  }
  if (msg.type !== 'tool-call') return;
  const {session_context:context,...args}=msg.args || {};
  // Never forward the host's session metadata or working directory to CLI tools.
  msg={...msg,args};
  if(['set_issue_status','update_issue','assign_issue','revoke_conversation_binding'].includes(msg.tool)){
    let reply;
    try{
      if(['update_issue','assign_issue'].includes(msg.tool)){
        if(msg.tool==='update_issue' && Object.hasOwn(args,'status'))throw dispatchError('INVALID_PARAMS','请通过 set_issue_status 单独确认状态。');
        reply={ok:true,result:await guardedEdit(msg.tool,args,context,msg.callId)};
      }else{
      const input={workspaceId:args.workspaceId,issue:args.issue,referenceHash:args.referenceHash,status:args.status,
        operation:msg.tool==='revoke_conversation_binding'?'revoke':'status'};
      reply={ok:true,result:await guardedStatus(input,context,msg.callId)};
      }
    }catch(error){reply={ok:false,errorCode:error.code||'MUTATION_UNVERIFIED',message:'无法核验当前会话、目标或回执。可能涉及错误工单，请只读核对，勿重试或回滚。'};}
    await cindy.send({type:'tool-result',callId:msg.callId,...reply});return;
  }
  if (msg.tool==='reference_picker') {
    let result;
    try {
      if (!msg.callId || context?.archived || context?.hidden) throw Error();
      const association=args?.association;
      const pickerArgs={...(args||{})};
      delete pickerArgs.association;
      delete pickerArgs.sessionKey;
      const scope=await readScope(context?.session_id);
      pickerArgs.readPartition=scope.digest;
      if(context?.session_id){
        const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(context.session_id));
        pickerArgs.sessionKey=Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,'0')).join('');
      }
      const prepared=await prepareReferencePickerArgs(pickerArgs);
      const data=await worker('referencePicker',prepared,msg.callId);
      scope.current();
      await pickerIndex(data);
      if(!data.offline)await reconcileReferenceSelection(prepared,data);
      if(association){
        const item=data.items?.find(row=>row.id===association.selected);
        const valid=association.hash===item?.referenceHash && association.revision===item?.revisionHash &&
          association.instance===data.instance && association.space===data.space && opaqueHash(association.session) && opaqueHash(association.issue) && opaqueHash(association.workspace);
        if(!valid) throw Error();
        await saveReferenceAssociation({hash:association.hash,instance:data.instance,space:data.space,revision:association.revision,
          session:opaqueHash(association.session),issue:opaqueHash(association.issue),workspace:opaqueHash(association.workspace),
          requestKey:association.requestKey,taskId:association.taskId,executionId:association.executionId,createdAt:Date.now()});
      }
      if(data.items?.length){
        try{data.items=await (await loadClaims()).referenceProjection(data.items,context?.session_id);}
        catch{data.items=data.items.map(item=>({...item,ownership:{schemaVersion:1,state:'uncertain',allowedActions:['read','copy_reference']}}));}
      }
      scope.current();
      result={content:[],structuredContent:data};
    } catch (error) {
      const offline=['MULTICA_CLI_FAILED','MULTICA_CLI_MISSING','MULTICA_WORKER_FAILED'].includes(error.code);
      result={isError:true,content:[{type:'text',text:offline?'暂时离线，缓存无法核验，请重试。':'请检查授权、实例和工作区后重新打开工单选择器。'}]};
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
      if(['MULTICA_ACCOUNT_CHANGED','MULTICA_WORKSPACE_DENIED','CINDY_CLAIM_STORAGE_FAILED','CINDY_BINDING_MISMATCH','CINDY_TRANSFER_TOKEN_INVALID','CINDY_TRANSFER_TOKEN_EXPIRED','CINDY_TRANSFER_CONFLICT','CINDY_SESSION_CONFLICT','CINDY_OPERATION_BUSY'].includes(error.code))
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
      if(issueRead.workspaceId!==match.id || !issue?.id || ![issue.id,issue.identifier].includes(args.issue))throw dispatchError('MULTICA_ISSUE_NOT_FOUND','找不到当前工单。');
      const params={...args,workspaceId:match.id,issueId:issue.id,_boardProfile:context?._boardProfile};
      if(msg.tool==='preview_multica_updates'||msg.tool==='confirm_multica_updates'){
        params.updates=[];for(const update of args.updates||[]){const read=await worker('get_issue',{workspaceId:match.id,issue:update.issueId,_boardProfile:context?._boardProfile},msg.callId);const row=read.issue||read;if(read.workspaceId!==match.id || !row?.id || ![row.id,row.identifier].includes(update.issueId) || row.referenceHash!==issue.referenceHash)throw dispatchError('MULTICA_ISSUE_NOT_FOUND','关系更新目标不存在。');params.updates.push({...update,issueId:row.id});}
      }
      if(msg.tool==='preview_multica_updates'||msg.tool==='confirm_multica_updates'){
        // Relation visibility never grants permission to modify a sibling or ancestor.
        if(params.parentStatus!==undefined || params.updates.length!==1 || params.updates[0].issueId!==issue.id)denyRoute();
        const scope=await conversationTarget(args,context,msg.callId);
        if(scope.route.issueId!==issue.id || scope.route.workspaceId!==match.id || scope.route.referenceHash!==issue.referenceHash)denyRoute();
        params._boardProfile=scope.route._boardProfile;
        const prepared=await worker('previewRelationUpdates',params,msg.callId);
        const consistent=row=>row.relation.workspaceId===scope.route.workspaceId && row.relation.current.id===scope.route.issueId &&
          row.relation.current.referenceHash===scope.route.referenceHash && row.relation.current.status===scope.proof.status &&
          row.updates.length===1 && row.updates[0].issueId===scope.route.issueId && row.updates[0].status===params.updates[0].status;
        if(!consistent(prepared))denyRoute();
        if(msg.tool==='preview_multica_updates'){
          const preview=crypto.randomUUID();
          for(const [id,d] of relationDrafts)if(d.until<=Date.now())relationDrafts.delete(id);
          if(relationDrafts.size>=64)denyRoute();
          relationDrafts.set(preview,{until:Date.now()+180000,stamp:scope.stamp,snapshot:prepared.snapshot});
          reply={ok:true,result:{...prepared,snapshot:preview}};
        }else{
          const draft=relationDrafts.get(args.snapshot);relationDrafts.delete(args.snapshot);
          const check=live=>{
            if(!draft||draft.until<=Date.now()||draft.stamp!==scope.stamp||!consistent(live)||live.snapshot!==draft.snapshot||
               !args.accountHash||args.accountHash!==live.relation.accountHash)denyRoute();
          };
          check(prepared);
          const result=await guardedStatus(args,context,msg.callId,{status:prepared.updates[0].status,stamp:draft.stamp,
            verify:async()=>check(await worker('previewRelationUpdates',params,msg.callId))});
          reply={ok:true,result:{...result,parentResult:null,results:[result]}};
        }
      }else reply={ok:true,result:await worker('boardRelationOverview',params,msg.callId)};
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
    if(msg.tool==='get_issue'&&reply?.ok&&reply.result?.issue){
      const {workspaceId,issue}=reply.result;
      try{
        const profiles=await worker('dispatchProfiles',{},msg.callId);
        if(profiles.length!==1)denyRoute();
        const profile=profiles[0],accountId=await worker('dispatchAccount',{_boardProfile:profile},msg.callId);
        const service=await loadClaims(),route={workspaceId,issueId:issue.id,identifier:issue.identifier,referenceHash:issue.referenceHash,_boardProfile:profile};
        const record=await service.inspectAgent(route,accountId);
        reply.result={...reply.result,...service.project(route,record,context?.session_id,accountId)};
      }catch{reply.result.ownership={schemaVersion:1,conversationBinding:{state:'uncertain'},allowedActions:['read'],blockingReason:'无法确认承接归属，仅可只读核对。'};}
    }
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
