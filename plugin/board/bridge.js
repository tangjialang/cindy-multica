const BoardBridge = (() => {
  const bus = new BroadcastChannel('multica-bridge-board');
  const pending = new Map();
  const readFlights = new Map();
  let wake, profile='', view;
  function release(viewId) {
    if (viewId) bus.postMessage({type:'releaseView', viewId});
  }
  function leaveWorkspace() {
    release(view?.id);
    view = undefined;
  }
  function enterWorkspace(id, workspaceId) { view = {id, workspaceId}; }
  globalThis.addEventListener?.('pagehide', leaveWorkspace);
  function assertCurrent(params) {
    if (params.viewId && view?.id !== params.viewId) throw Error('看板已切换，请重新选择。');
  }
  function scoped(method,params){
    if (/^(boardClaim|boardRetryClaim|boardBatch|boardDestinations|boardDetail|boardDiscussion|boardDocument|boardRelations|boardWriteback|boardAgent|prepareConversationTransfer|boardOpenBinding|boardRevokeBinding|boardCancelTransfer)/.test(method)) {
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
    const wait = pending.get(data?.id);
    if (!wait) return;
    if (data.type === 'accepted' || data.type === 'result') clearInterval(wait.retry);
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
    const message = { type, id, method, params };
    return new Promise((resolve, reject) => {
      let remaining=2;
      const retry=type==='read'?setInterval(()=>{if(!pending.has(id)||!remaining--){clearInterval(retry);return;}bus.postMessage(message);},700):null;
      const timeout = setTimeout(() => {
        clearInterval(retry);
        pending.delete(id);
        reject(new Error(type === 'read' ? '看板读取超时，请刷新重试。' : '操作结果未确认，请先核对当前状态。'));
      }, method==='boardInstall'?900000:['boardWritebackConfirm','boardAgentConfirm','boardAgentFinalizeConfirm'].includes(method)?155000:50000);
      pending.set(id, { resolve, reject, retry, timeout,viewId:params.viewId });
      bus.postMessage(message);
    });
  }
  async function read(method, params = {}) {
    params=scoped(method,params);
    await ensureAwake();
    assertCurrent(params);
    if (method === 'boardOverview') return exchange('read',method,params);
    const key = method + ':' + stable(params);
    const previous = readFlights.get(key);
    if (previous) return previous;
    const flight = exchange('read', method, params).finally(() => {
      if (readFlights.get(key) === flight) readFlights.delete(key);
    });
    readFlights.set(key, flight);
    return flight;
  }
  async function act(method, params = {}) {
    params=scoped(method,params);
    await read('boardReady');
    assertCurrent(params);
    return exchange('action', method, params);
  }
  function cancelWriteback(detailId) {
    if (view?.id) bus.postMessage({type:'cancelWriteback',viewId:view.id,detailId});
  }
  function cancelAgentRelay(detailId,phase='relay') {
    if (view?.id) bus.postMessage({type:'cancelAgentRelay',viewId:view.id,detailId,phase});
  }
  return { read, act, release, currentView:()=>view?.id, cancelWriteback, cancelAgentRelay, leaveWorkspace, enterWorkspace, selectProfile(value){leaveWorkspace(); profile=value;} };
})();
