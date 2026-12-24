const BoardBridge = (() => {
  const bus = new BroadcastChannel('multica-bridge-board');
  const pending = new Map();
  const readFlights = new Map();
  let wake, profile='', view, ownershipDetail;
  const windowId=crypto.randomUUID();
  let navigation, generation=0, onInvalidate;
  function resetTask(){
    if(navigation)bus.postMessage({type:'releaseTaskBoard',windowId,generation});
    generation++;navigation=null;leaveWorkspace();readFlights.clear();
    for(const [id,wait] of pending){
      if(!wait.scope)continue;
      clearTimeout(wait.timeout);pending.delete(id);
      wait.reject(Error('对话已切换。'));
    }
  }
  async function resolveTask(sessionId){
    const current=navigation={windowId,generation,mode:'resolve'};
    const result=await read('boardSessionResolve',{sessionId});
    if(current!==navigation)throw Error('对话已切换。');
    if(result.state==='bound_current')navigation={windowId,generation,mode:'follow',navigationId:result.navigationId,
      revision:result.revision,targetId:result.target.id};
    return result;
  }
  function browsing(mode){if(navigation)navigation={...navigation,mode};}
  function release(viewId) {
    if (viewId) bus.postMessage({type:'releaseView', viewId});
  }
  function leaveWorkspace() {
    closeOwnershipDetail(ownershipDetail?.detailId);
    release(view?.id);
    view = undefined;
  }
  function enterWorkspace(id, workspaceId) { view = {id, workspaceId}; }
  function openOwnershipDetail(issueId){
    closeOwnershipDetail(ownershipDetail?.detailId);
    const detailId=crypto.randomUUID();
    ownershipDetail={type:'ownershipDetail',viewId:view?.id,issueId,detailId};
    bus.postMessage({...ownershipDetail,open:true});
    return detailId;
  }
  function closeOwnershipDetail(detailId){
    if(!ownershipDetail||detailId!==ownershipDetail.detailId)return;
    bus.postMessage({...ownershipDetail,open:false});
    ownershipDetail=null;
  }
  globalThis.addEventListener?.('pagehide', leaveWorkspace);
  function assertCurrent(params) {
    if (params.viewId && view?.id !== params.viewId) throw Error('看板已切换，请重新选择。');
  }
  function scoped(method,params){
    if (/^(boardCheckSession|boardClaim|boardRetryClaim|boardBatch|boardDestinations|boardDetail|boardDiscussion|boardDocument|boardRelations|boardWriteback|boardAgent|prepareConversationTransfer|boardBindCurrent|boardOpenBinding|boardTransferHere|boardRevokeBinding|boardCancelTransfer)/.test(method)) {
      if (!view?.id || params.workspaceId !== view.workspaceId) throw Error('看板已切换，请重新选择。');
      params = {...params, viewId:view.id};
    }
    if(!profile||['boardInstall','boardRelease','boardReady'].includes(method))return params;
    return {...params,_boardProfile:profile};
  }

  function stable(value) {
    if (!value || typeof value !== 'object') return JSON.stringify(value);
    if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
    return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + stable(value[key])).join(',') + '}';
  }

  bus.onmessage = ({ data }) => {
    if(data?.type==='invalidateTaskBoards'){if(!data.except||data.except!==navigation?.navigationId)onInvalidate?.();return;}
    const wait = pending.get(data?.id);
    if (!wait || stable(data.scope)!==stable(wait.scope)) return;
    if (data.type !== 'result') return;
    clearTimeout(wait.timeout);
    pending.delete(data.id);
    if(wait.viewId && wait.viewId!==view?.id){wait.reject(Error('看板已切换。'));return;}
    if (data.error) wait.reject(Object.assign(new Error(data.error), {code:data.code}));
    else wait.resolve(data.result);
  };

  async function ensureAwake() {
    if (!wake) {
      wake = fetch('/wake', { cache: 'no-store' }).then((response) => {
        if (!response.ok) throw new Error('Multica 插件尚未就绪，请检查启用状态后刷新。');
      }).finally(() => { wake = null; });
    }
    await wake;
  }

  function exchange(type, method, params) {
    const id = [...crypto.getRandomValues(new Uint32Array(4))].join('-');
    const scope=navigation?{...navigation,issueId:params.issueId||null,viewId:params.viewId||null}:undefined;
    const message = { type, id, method, params, scope };
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        pending.delete(id);
        reject(new Error(type === 'read' ? '看板读取超时，请刷新重试。' : '操作结果未确认，请先核对当前状态。'));
      }, method==='boardInstall'?900000:['boardWritebackConfirm','boardAgentConfirm','boardAgentFinalizeConfirm','boardTransferHere'].includes(method)?155000:50000);
      pending.set(id, { scope,resolve, reject, timeout,viewId:params.viewId });
      bus.postMessage(message);
    });
  }
  async function read(method, params = {}) {
    params=scoped(method,params);
    const origin=navigation;await ensureAwake();
    if(origin!==navigation)throw Error('对话已切换。');
    assertCurrent(params);
    if (method === 'boardOverview') return exchange('read',method,params);
    const {fresh=false,...identity}=params;
    const key = method + ':' + stable([navigation,identity]);
    const previous = readFlights.get(key);
    if (previous&&(!fresh||previous.fresh))return previous.value;
    const entry={fresh};
    entry.value=exchange('read',method,params).then(result=>{
      if(readFlights.get(key)!==entry)throw Error('旧读取已被替换。');
      return result;
    }).finally(()=>{if(readFlights.get(key)===entry)readFlights.delete(key);});
    readFlights.set(key,entry);
    return entry.value;
  }
  async function act(method, params = {}) {
    params=scoped(method,params);
    const origin=navigation;await read('boardReady');
    if(origin!==navigation)throw Error('对话已切换。');
    if(method==='boardTransferHere'&&(!ownershipDetail||ownershipDetail.detailId!==params.detailId||document.hidden))throw Error('工单详情已关闭。');
    assertCurrent(params);
    return exchange('action', method, params);
  }
  function cancelWriteback(detailId) {
    if (view?.id) bus.postMessage({type:'cancelWriteback',viewId:view.id,detailId});
  }
  function cancelAgentRelay(detailId,phase='relay') {
    if (view?.id) bus.postMessage({type:'cancelAgentRelay',viewId:view.id,detailId,phase});
  }
  return { resetTask,resolveTask,browsing,subscribeTask(fn){onInvalidate=fn;},read, act, release, currentView:()=>view?.id, openOwnershipDetail, closeOwnershipDetail, cancelWriteback, cancelAgentRelay, leaveWorkspace, enterWorkspace, selectProfile(value){leaveWorkspace(); profile=value;} };
})();
