// Host receipts are authoritative. The local journal contains only the routing and
// delivery metadata needed to finish a user's explicitly accepted issue after restart.
function createClaims({ host, storage, requireWorkspace, worker, readReply, isolated, timer = setTimeout, cancelTimer = clearTimeout }) {
  const prefix = 'multica-bridge.claim.';
  const locks = new Map();
  const inspectCache = new Map();
  const inspectFlights = new Map();
  let nativeDirectory, nativeFlight;
  const timers = new Map();
  const reviews=new Map();
  const batches = new Map();
  const uuid = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
  // IDs are opaque. Authority comes from the live bot directory + resolve,
  // or a matching historical receipt, never an ID prefix.
  const validPartner = id => typeof id==='string' && id.length<=4096 && !!id.trim() && !/[\u0000-\u001f\u007f]/.test(id);
  const normalTarget = (kind, id) => (kind === 'project' || kind === 'task') &&
    typeof id === 'string' && id.trim().length > 0 && id.length <= 4096 && !/[\u0000-\u001f]/.test(id);
  const terminal = new Set(['written_and_verified', 'ended_without_result', 'reply_unavailable']);
  // Keep legacy pauses manual. A restart must not replay an uncertain write.
  const pauseOnError = new Set(['MULTICA_DISPATCH_TEST_WORKSPACE_ONLY', 'MULTICA_WORKSPACE_DENIED', 'MULTICA_WRITEBACK_UNCONFIRMED', 'CINDY_DELEGATION_TARGET_CONFLICT',
    'MULTICA_ACCOUNT_CHANGED', 'MULTICA_PROFILE_REQUIRED', 'MULTICA_PROFILE_UNAVAILABLE', 'PERMISSION_DENIED', 'CINDY_DELEGATION_UNAVAILABLE',
    'CINDY_TASK_RECEIPT_CONFLICT', 'TASK_NOT_FOUND', 'CINDY_TASK_UNAVAILABLE']);

  function fail(code, message) { throw Object.assign(new Error(message), { code }); }
  function editPolicyOf(value, mode) {
    if (value === undefined) return null;
    if (mode !== 'project' || !value || typeof value !== 'object' ||
        typeof value.status !== 'boolean' || typeof value.priority !== 'boolean' ||
        Object.keys(value).some(key => !['status','priority'].includes(key)) ||
        (!value.status && !value.priority)) {
      fail('MULTICA_INVALID_EDIT_POLICY', '鍙湁椤圭洰鏂颁换鍔″彲浠ユ樉寮忓厑璁镐慨鏀圭姸鎬佹垨浼樺厛绾с€?);
    }
    return {status:value.status, priority:value.priority};
  }
  function routeOf({ workspaceId, issueId, _boardProfile, referenceHash, handoffAgentId, handoffAgentName, handoffTemplate, teamVisible, handoffSessionId }) {
    if (typeof workspaceId !== 'string' || !uuid.test(workspaceId) || typeof issueId !== 'string' || !uuid.test(issueId)) {
      fail('MULTICA_INVALID_DISPATCH_ROUTE', '璇烽€夋嫨鏈夋晥鐨?Multica 宸ヤ綔鍖轰笌浠诲姟銆?);
    }
    if (referenceHash !== undefined && (typeof referenceHash !== 'string' || !/^[a-f0-9]{64}$/i.test(referenceHash))) fail('MULTICA_INVALID_DISPATCH_ROUTE', '寮曠敤鍏宠仈鏍囪鏃犳晥銆?);
    if (handoffAgentId !== undefined && !uuid.test(handoffAgentId)) fail('MULTICA_INVALID_DISPATCH_ROUTE','鏅鸿兘浣撲氦鎺ョ洰鏍囨棤鏁堛€?);
    return { ...(_boardProfile ? {_boardProfile} : {}), ...(referenceHash ? {referenceHash:referenceHash.toLowerCase()} : {}), ...(handoffAgentId ? {handoffAgentId:handoffAgentId.toLowerCase(),handoffAgentName, handoffTemplate, teamVisible:teamVisible===true} : {}), ...(handoffSessionId ? {handoffSessionId} : {}), workspaceId: workspaceId.toLowerCase(), issueId: issueId.toLowerCase() };
  }
  function key(route) { return 'multica-' + route.workspaceId + '-' + route.issueId + (route.referenceHash ? '-ref-' + route.referenceHash : '') + (route.handoffAgentId ? '-agent-' + route.handoffAgentId : ''); }
  function requestKey(job) { return key(job) + (job.attempt ? '-r'+job.attempt : ''); }
  const stopped = new Set(['cancelled','interrupted','failed']);
  function saved(route) {
    const raw = storage.getItem(prefix + key(route));
    if (!raw) return null;
    const job = JSON.parse(raw);
    if (job.attempt!==undefined && (!Number.isSafeInteger(job.attempt) || job.attempt<1 || job.attempt!==job.history?.length))
      fail('CINDY_CLAIM_STORAGE_FAILED','娲惧崟鍘嗗彶涓嶅畬鏁达紝璇锋牳瀵瑰師瀵硅瘽銆?);
    // Older builds did not distinguish an uncertain post from a failed receipt lookup.
    if (job.outcome==='writeback_unconfirmed' && !job.resultEvidence && !job.errorCode) job.writeUnknown=true;
    if (job.outcome==='writeback_unconfirmed' && job.writeStarted===undefined) job.writeStarted=true;
    // Old records cannot distinguish a partial output from a missing final pointer.
    if (job.outcome==='reply_unavailable' && !job.resultEvidence) job.legacyUncertain=true;
    if (typeof job.startedAt==='string') {
      const stamp=/^[0-9]{13}$/.test(job.startedAt)?Number(job.startedAt):/^\d{4}-\d\d-\d\dT/.test(job.startedAt)?Date.parse(job.startedAt):NaN;
      if(Number.isSafeInteger(stamp) && stamp>0)job.startedAt=stamp;
    }
    if(job.outcome==='written_and_verified'||job.executionOutcome==='completed'||['final','missing'].includes(job.resultEvidence))job.completedEvidence=true;
    if (job._boardProfile && route._boardProfile && job._boardProfile !== route._boardProfile)
      fail('MULTICA_ACCOUNT_CHANGED','璇峰垏鍥炴淳鍗曟椂浣跨敤鐨勫洟闃熷疄渚嬨€?);
    const validDestination = job.mode === 'conversation'
      ? typeof job.accountId === 'string' && job.accountId.length > 0 && typeof job.handoffSessionId === 'string' && job.handoffSessionId.length > 0
      : job.mode === 'isolated'
      ? typeof job.promptHash === 'string' && typeof job.identifier === 'string' && typeof job.accountId === 'string'
      : normalTarget(job.mode, job.targetId) || ((job.mode === undefined || job.mode === 'partner') && validPartner(job.teammateId));
    if (job.workspaceId !== route.workspaceId || job.issueId !== route.issueId || !validDestination) {
      fail('CINDY_CLAIM_STORAGE_FAILED', '鏈満鎵挎帴璁板綍鏃犳硶鏍￠獙銆?);
    }
    return job;
  }
  const legacyChatBatchPrefix = 'multica-bridge.group-batch.';
  function legacyChatBatchFor(route) {
    for (let i = 0; i < storage.length; i++) {
      const name = storage.key(i);
      if (!name?.startsWith(legacyChatBatchPrefix)) continue;
      let record;
      try { record = JSON.parse(storage.getItem(name)); } catch { continue; }
      if (!record || name !== legacyChatBatchPrefix + record.id || record.workspaceId !== route.workspaceId || !Array.isArray(record.issues)) continue;
      if (!record.issues.some(item => item && item.id === route.issueId)) continue;
      return { mode: 'legacy_group', outcome: 'legacy_group_read_only', issueId: route.issueId, batchId: record.id,
        groupName: typeof record.groupName === 'string' ? record.groupName : undefined, accountId: record.accountId,
        migrationOnly: true, message: 'Cindy native group chat manages this record; the plugin no longer sends.' };
    }
    return null;
  }
  function save(job) {
    inspectCache.delete(key(job));
    inspectFlights.delete(key(job));
    storage.setItem(prefix + key(job), JSON.stringify(job));
    return job;
  }
  function locked(route, action) {
    const id = key(route);
    const previous = locks.get(id) || Promise.resolve();
    const running = previous.catch(() => {}).then(()=>globalThis.navigator?.locks?.request
      ? navigator.locks.request(prefix+id,action) : action());
    locks.set(id, running);
    return running.finally(() => { if (locks.get(id) === running) locks.delete(id); });
  }
  async function partnersAvailable() {
    const caps = (await host.targets?.capabilities?.({}))?.delegation;
    return Boolean(caps?.execution && caps.receiptQuery && caps.settled && typeof host.targets?.get === 'function' && host.host?.call);
  }
  async function ready(route, kind = 'partner') {
    await requireWorkspace(route.workspaceId,false,route._boardProfile);
    const supported = kind === 'task' || kind === 'project'
      ? ['get','resolve','send'].every(method=>typeof host.targets?.[method]==='function') : await partnersAvailable();
    if (!supported) {
      fail('CINDY_DELEGATION_UNAVAILABLE', '姝?Cindy 瀹夸富鏈惎鐢ㄥ彲鏌ヨ鎵ц缁撴灉鐨勪紮浼村娲俱€?);
    }
  }
  function view(job) {
    const { outcome, teammateId, teammateName, targetName, taskId, executionId, commentId, executionOutcome, deliveryStatus, errorCode, referenceHash, handoffAgentId, handoffAgentName, handoffStatus, handoffCommentId, handoffSessionId, handoffVersion, handoffSourceVersion } = job;
    return { mode: job.mode || 'partner', outcome, teammateId, teammateName, targetName, taskId, executionId, commentId, executionOutcome, deliveryStatus, errorCode, referenceHash, handoffAgentId, handoffAgentName, handoffStatus, handoffCommentId, handoffSessionId, handoffVersion, handoffSourceVersion,
      resultEvidence:job.resultEvidence,writeStarted:job.writeStarted===true,legacyUncertain:job.legacyUncertain===true,
      writeEvidence:job.commentId?'verified':job.writeStarted?'attempted':job.writeUnknown?'unknown':job.writeStarted===false?'not_started':'unknown',
      partialReview:canReviewPartial(job),completedEvidence:job.completedEvidence===true,
      requestKey: requestKey(job), canReassign:job.canReassign===true && outcome==='ended_without_result' };
  }
  function assertReceipt(route, receipt, job) {
    const target = receipt.target;
    const matches = !job || ((job.mode === 'project' || job.mode === 'task')
      ? target?.kind === job.mode && target.id === job.targetId : target?.kind === 'bot' && target.id === job.teammateId);
    if (receipt.requestKey !== requestKey(route) || !target || (job?.taskId && job.taskId!==receipt.taskId) ||
        !(normalTarget(target.kind, target.id) || (target.kind === 'bot' && validPartner(target.id))) || !matches ||
        (job?.executionId && receipt.executionId !== job.executionId)) {
      fail('CINDY_DELEGATION_TARGET_CONFLICT', '浠诲姟宸叉湁鍏朵粬鎵挎帴鐩爣锛屾垨鍘熷洖鎵ц韩浠戒笉鍖归厤銆?);
    }
  }
  function schedule(job, delay = 5000) {
    const id = requestKey(job);
    if (!job.watch || terminal.has(job.outcome) || timers.has(id)) return;
    timers.set(id, timer(async () => {
      timers.delete(id);
      try {
        await locked(job, async () => {
          const current = saved(job);
          if (!current?.watch || requestKey(current)!==id || terminal.has(current.outcome)) return;
          await check(current);
        });
      } catch { /* A storage failure cannot authorize another delivery. */ }
    }, delay));
  }

  async function check(job, callId) {
    try { return await reconcile(job, callId); } catch (error) {
      const next = save({writeStarted:false,...saved(job),outcome:'writeback_unconfirmed',errorCode:error.code || 'CINDY_RECEIPT_UNAVAILABLE'});
      if (!pauseOnError.has(next.errorCode)) schedule(next, 60000);
      return view(next);
    }
  }

  function ended(job,receipt) {
    const outcome=receipt.result?.outcome ?? (receipt.status==='cancelled'?'cancelled':undefined);
    const confirmed=receipt.settled===true && stopped.has(receipt.result?.outcome) && typeof receipt.executionId==='string' &&
      receipt.executionId.startsWith('plugin-target:') && typeof receipt.taskId==='string' && !!receipt.taskId;
    const output=!!receipt.result?.outputMessageId;
    // Old readers marked every unavailable result pending. A generic flag alone is not a completed receipt.
    const completedEvidence=!!(job.completedEvidence || job.executionOutcome==='completed' || ['final','missing'].includes(job.resultEvidence));
    const possibleOutput=!!(output || job.writeStarted || job.commentId || job.outputPending || job.legacyUncertain || job.resultEvidence || job.completedEvidence || job.writeUnknown);
    return {...job,completedEvidence,executionOutcome:outcome,canReassign:confirmed && !possibleOutput,
      outputPending:output || !!job.outputPending,resultEvidence:output?'partial':job.resultEvidence,
      outcome:!confirmed?'delivery_uncertain':possibleOutput?'reply_unavailable':'ended_without_result'};
  }

  // Refresh only the original receipt. Never send, continue a run or post a comment on a read.
  async function refreshStatus(job) {
    if (job.commentId || job.outcome==='written_and_verified') return job;
    const base={...job,canReassign:false,executionOutcome:undefined};
    if (job.mode==='isolated') {
      if (!job.runId) return base;
      return isolated.status(base);
    }
    const receipt=await host.targets.get({requestKey:requestKey(job)});
    if (!receipt.found) return {...base,outcome:'delivery_uncertain'};
    assertReceipt(job,receipt,job);
    const current={...base,executionId:receipt.executionId,taskId:receipt.taskId,deliveryStatus:receipt.status};
    if (!receipt.settled) return {...current,outcome:job.writeStarted?'writeback_unconfirmed':'pending'};
    if (receipt.result?.outcome==='completed') return {...current,outputPending:true,completedEvidence:true,executionOutcome:'completed',
      resultEvidence:receipt.result.outputMessageId?'final':job.resultEvidence==='partial'?'partial':'missing',
      outcome:receipt.result.outputMessageId?'writeback_unconfirmed':'reply_unavailable'};
    return ended(current,receipt);
  }

  function canReviewPartial(job) {
    return ['project','task','partner'].includes(job.mode) && job.outcome==='reply_unavailable' &&
      stopped.has(job.executionOutcome) && job.resultEvidence==='partial';
  }
  function rejectUnsafe(job,guard) {
    if(!job || !guard?.accountId || job.accountId!==guard.accountId)fail('REVIEW_IDENTITY','璇峰垏鍥炲師璐﹀彿鍜屽伐浣滃尯銆?);
    if(job.commentId || job.writeStarted || job.writeUnknown || job.outcome==='writeback_unconfirmed' ||
       job.errorCode==='MULTICA_WRITEBACK_UNCONFIRMED')fail('REVIEW_WRITE','瀛樺湪宸插啓鎴栧湪閫斿洖鍐欒瘉鎹紝鍏堟煡鐪嬪師宸ュ崟璇勮銆?);
    if(job.completedEvidence || job.executionOutcome==='completed' || ['final','missing'].includes(job.resultEvidence))
      fail('REVIEW_FINAL','鍘熸墽琛屾湁瀹屾垚璁板綍锛岃鏍稿鏈€缁堝洖澶嶅拰宸ュ崟璇勮銆?);
    if(!canReviewPartial(job) || !job.taskId || !job.executionId)fail('REVIEW_IDENTITY','鏃ц褰曠己灏戝彲鏍稿疄鐨勪换鍔℃垨鎵ц淇℃伅锛岃淇濈暀鍘熻褰曘€?);
    if(job.errorCode && !['CINDY_RECEIPT_UNAVAILABLE','CINDY_DELIVERY_UNCERTAIN','MULTICA_PROFILE_REQUIRED','MULTICA_PROFILE_UNAVAILABLE','MULTICA_ACCOUNT_CHANGED','CINDY_HISTORY_UNAVAILABLE','CINDY_HISTORY_REJECTED'].includes(job.errorCode))
      fail('REVIEW_UNCERTAIN','鏃ц褰曟湁灏氭湭鎺掗櫎鐨勫紓甯革紝璇蜂繚鐣欏師璁板綍骞跺垎浜劚鏁忚瘖鏂€?);
  }
  async function checkPartial(job,guard) {
    rejectUnsafe(job,guard);
    await guard.verify();
    const receipt=await host.targets.get({requestKey:requestKey(job)});
    if(!receipt.found) fail('REVIEW_RECEIPT','瀹夸富娌℃湁鍘熸墽琛屽洖鎵с€傝鍦ㄥ師鐢佃剳鍜岃处鍙锋鏌ヤ换鍔¤褰曘€?);
    assertReceipt(job,receipt,job);
    if(receipt.result?.outcome==='completed')fail('REVIEW_FINAL','宸叉敹鍒板畬鎴愬洖鎵э紝璇锋牳瀵瑰師缁撴灉銆?);
    if(receipt.settled!==true || !receipt.result?.outcome)fail('REVIEW_RECEIPT','浠呮湁鎶曢€掔姸鎬侊紝灏氭湭鍙栧緱鍙潬鐨勬墽琛岀粓鎬併€?);
    if(!receipt.result.outputMessageId)fail('REVIEW_MESSAGE','鏈壘鍒颁笌鍘熸墽琛屽搴旂殑涓柇娑堟伅鏍囪瘑銆?);
    if(receipt.result.outcome!==job.executionOutcome ||
       !receipt.executionId?.startsWith('plugin-target:') ||
       receipt.executionId!==job.executionId || receipt.taskId!==job.taskId)
      fail('CINDY_REVIEW_BLOCKED','鏈兘纭鍚屼竴娆℃墽琛屽凡缁堟涓斿彧鏈夐儴鍒嗚緭鍑猴紝璇烽噸鏂版牳瀵广€?);
    const startedAt=Number.isSafeInteger(job.startedAt) && job.startedAt>0 && job.startedAt<=Date.now()?job.startedAt:undefined;
    let final;
    try {final=await readReply(job.taskId,null,job.executionId,startedAt,receipt.result.outputMessageId);}
    catch(error){if(error.code==='REVIEW_MESSAGE')throw error;fail('REVIEW_HISTORY','鏃犳硶瀹屾暣璇诲彇鍘熷璇濓紝璇锋鏌ユ槸鍚﹀凡褰掓。鎴栨棤鏉冭闂€?);}
    if(final)fail('REVIEW_FINAL','鍘熷璇濇湁瀹屾垚缁撴灉锛岃鏍稿鍘熷伐鍗曡瘎璁恒€?);
    let scan;
    try {scan=await worker('reviewStoppedIssue',{workspaceId:job.workspaceId,issueId:job.issueId,accountId:job.accountId,
      executionId:job.executionId,startedAt:startedAt||1,_boardProfile:job._boardProfile});}
    catch{fail('REVIEW_COMMENTS','鏃犳硶瀹屾暣鏍稿宸ュ崟璇勮锛岃妫€鏌ヨ处鍙峰拰宸ュ崟璁块棶鏉冮檺銆?);}
    if(scan?.possibleWrite!==false)fail('REVIEW_WRITE','宸ュ崟涓彲鑳藉凡鏈夌粨鏋滆瘎璁猴紝涓嶈兘鏀惧純銆傝鏍稿鍥炲啓銆?);
    await guard.verify();guard.current();
    const live=await host.targets.get({requestKey:requestKey(job)});
    if(!live.found || live.settled!==true || live.result?.outcome!==job.executionOutcome ||
       live.result.outputMessageId!==receipt.result.outputMessageId || live.taskId!==job.taskId || live.executionId!==job.executionId)
      fail('CINDY_REVIEW_BLOCKED','鏍稿鏈熼棿鍘熷洖鎵у凡鍙樺寲锛岃閲嶆柊鏍稿銆?);
    assertReceipt(job,live,job);guard.current();
    return receipt.result.outputMessageId;
  }
  function reviewPartial(params,guard){
    const route=routeOf(params);
    return locked(route,async()=>{
      const job=saved(route);
      if(!params.viewId||!job||params.expectedKey!==requestKey(job)||params.executionId!==job.executionId)
        fail('CINDY_REVIEW_BLOCKED','鍘熻褰曞凡鍙樺寲锛岃閲嶆柊鏍稿銆?);
      const output=await checkPartial(job,guard);
      const nonce=crypto.randomUUID();
      if(reviews.size>=64)reviews.delete(reviews.keys().next().value);
      reviews.set(nonce,{view:params.viewId,key:requestKey(job),execution:job.executionId,output,until:Date.now()+180000});
      return {...view(job),reviewToken:nonce};
    });
  }
  async function recheckPartial(attempt,prior,guard){
    const proof=attempt.partialProof;
    delete attempt.partialProof;
    if(!proof || proof.output!==await checkPartial(prior,guard) || Date.now()>=proof.until ||
       JSON.stringify(saved(prior))!==JSON.stringify(prior))
      fail('CINDY_REVIEW_BLOCKED','纭鏈熼棿鍘熸墽琛屽凡缁忓彉鍖栵紝璇烽噸鏂版牳瀵广€?);
    guard.current();
  }

  // The issue stays locked from the old receipt check through reserving the new key.
  async function nextAttempt(route,params,prior,guard) {
    if (params.replaceExecutionId===undefined) return route;
    if (params.abandonPartial===true) {
      const proof=reviews.get(params.reviewToken);reviews.delete(params.reviewToken);
      if(!proof || !prior || params.confirmed!==true || !params.viewId || proof.view!==params.viewId ||
        proof.until<=Date.now() || proof.key!==requestKey(prior) || proof.key!==params.replaceRequestKey ||
        proof.execution!==params.replaceExecutionId || proof.execution!==prior.executionId || !canReviewPartial(prior))
        fail('CINDY_REVIEW_BLOCKED','鍘熸鏍稿宸插け鏁堬紝璇烽噸鏂版牳瀵广€?);
      if(proof.until<=Date.now())fail('CINDY_REVIEW_BLOCKED','鏍稿宸茶繃鏈熴€?);
      const {history=[],...record}=prior;
      return {...route,attempt:(prior.attempt||0)+1,history:[...history,{...record,watch:false,abandonedPartial:true}],partialProof:proof};
    }
    if (!guard?.accountId || params.confirmed!==true || !params.viewId || !prior?.executionId ||
        prior.executionId!==params.replaceExecutionId || requestKey(prior)!==params.replaceRequestKey ||
        prior.accountId!==guard.accountId || prior.writeStarted || prior.commentId || prior.outputPending || prior.legacyUncertain || prior.resultEvidence ||
        prior.outcome!=='ended_without_result') {
      fail('CINDY_DELEGATION_TARGET_CONFLICT','鍘熸淳鍗曠姸鎬佸凡鍙樺寲锛岃閲嶆柊鏍稿銆?);
    }
    await guard.verify();
    const latest=await refreshStatus(prior);
    if (!latest.canReassign || latest.executionId!==prior.executionId || latest.taskId!==prior.taskId)
      fail('CINDY_DELEGATION_TARGET_CONFLICT','鍘熸淳鍗曞皻鏈‘璁ゆ棤缁撴灉缁堟锛屼笉鑳介噸鏂版淳鍗曘€?);
    const {history=[],...record}=prior;
    return {...route,attempt:(prior.attempt||0)+1,history:[...history,record]};
  }

  async function reconcile(job, callId) {
    if (job.mode === 'isolated') {
      await requireWorkspace(job.workspaceId,false,job._boardProfile);
      if (terminal.has(job.outcome)) return view(job);
      const step = await isolated.progress(job);
      const current = save(step.job);
      if (step.text !== undefined) return writeResult(current, step.text, callId);
      if (current.outcome === 'pending') schedule(current);
      return view(current);
    }
    await ready(job, job.mode);
    const receipt = await host.targets.get({ requestKey: requestKey(job) });
    if (!receipt.found) {
      const uncertain = save({ ...job, outcome: 'delivery_uncertain' });
      schedule(uncertain, 60000);
      return view(uncertain);
    }
    assertReceipt(job, receipt, job);
    if (terminal.has(job.outcome) && job.executionId === receipt.executionId) return view(job);
    const current = { ...job, taskId: receipt.taskId, executionId: receipt.executionId,
      deliveryStatus: receipt.status, errorCode: undefined };
    if (!receipt.settled) {
      if (normalTarget(job.mode, job.targetId) && receipt.status === 'accepted') {
        const final = await readReply(receipt.taskId, null, receipt.executionId, job.startedAt);
        if (final) return writeResult(current, final, callId);
      }
      const next = save({ ...current, outcome: 'pending' });
      schedule(next);
      return view(next);
    }
    if (receipt.result?.outcome !== 'completed') return view(save(ended(current,receipt)));
    if (!receipt.result.outputMessageId) return view(save({ ...current, executionOutcome:'completed',resultEvidence:'missing',outputPending:true,outcome: 'reply_unavailable' }));
    const text = await readReply(receipt.taskId, receipt.result.outputMessageId, receipt.executionId, job.startedAt);
    return writeResult(current, text, callId);
  }

  async function writeResult(job, text, callId) {
    if (requestKey(saved(job))!==requestKey(job)) fail('CINDY_DELEGATION_TARGET_CONFLICT','娲惧崟宸插彉鍖栥€?);
    save({...job,writeStarted:true,outcome:'writeback_unconfirmed'});
    await requireWorkspace(job.workspaceId,false,job._boardProfile);
    const { commentId } = await worker('writeDispatchResult', {
      _boardProfile:job._boardProfile,
      workspaceId: job.workspaceId, issueId: job.issueId, executionId: job.executionId,
      accountId: job.accountId, text: text.length <= 8000 ? text.trim() : text.slice(0, 7980) + '\n\n[缁撴灉宸叉埅鏂璢'
    }, callId);
    let current=save({ ...job, commentId, outcome: 'written_and_verified' });
    if(current.handoffAgentId && !current.handoffStatus){
      const handoffRequestKey=requestKey(current)+'-handoff';
      const handoff=await worker('agentRelayHandoff',{_boardProfile:current._boardProfile,workspaceId:current.workspaceId,issueId:current.issueId,
        expectedAccount:current.accountId,agentId:current.handoffAgentId,text,template:current.handoffTemplate,teamVisible:current.teamVisible===true,requestKey:handoffRequestKey},callId);
      current=save({...current,handoffStatus:handoff.outcome,handoffCommentId:handoff.commentId,handoffRequestKey:handoffRequestKey,handoffMessage:handoff.message});
    }
    return view(current);
  }

  async function submitIsolated(job, callId, text, guard) {
    try {
      const current = await isolated.submit(job, requestKey(job), save, callId, text, guard);
      schedule(current);
      return view(current);
    } catch (error) {
      // Creation can have succeeded even when an acknowledgement is lost. Keep
      // the latest saved task ID and the original keys for an explicit retry.
      return view(save({ ...saved(job), outcome: 'task_submit_unconfirmed', errorCode: error.code || 'CINDY_TASK_UNCONFIRMED' }));
    }
  }

  async function acceptIsolated(route, callId, modelRoute, guard, params) {
    return locked(route, async () => {
      await requireWorkspace(route.workspaceId,false,route._boardProfile);
      const prior = saved(route);
      const attempt=await nextAttempt(route,params,prior,guard);
      if (prior && attempt===route) {
        if (prior.mode !== 'isolated') fail('CINDY_DELEGATION_TARGET_CONFLICT', '姝ゅ伐鍗曞凡缁忛€夋嫨浜嗗叾浠栨壙鎺ョ洰鏍囥€?);
        return check(prior, callId);
      }
      if (!await isolated?.available()) fail('CINDY_TASK_UNAVAILABLE', '姝ゅ涓绘棤娉曞垱寤虹嫭绔嬩换鍔°€?);
      // Upgrades may have a partner receipt but no local journal entry.
      if (host.targets?.get && (await host.targets.get({ requestKey: requestKey(attempt) })).found) {
        fail('CINDY_DELEGATION_TARGET_CONFLICT', '姝ゅ伐鍗曞凡瀛樺湪浼欎即濮旀淳鍥炴墽銆?);
      }
      const { job, text } = await isolated.reserve(route, callId);
      if (attempt!==route) {
        if (job.accountId!==prior.accountId) fail('MULTICA_ACCOUNT_CHANGED','璐﹀彿宸插彉鍖栥€?);
        job.history=attempt.history;job.attempt=attempt.attempt;
      }
      if (modelRoute) job.modelRoute = modelRoute;
      if (route.handoffAgentId) Object.assign(job,{handoffAgentId:route.handoffAgentId,handoffAgentName:route.handoffAgentName,
        handoffTemplate:route.handoffTemplate,teamVisible:route.teamVisible===true});
      if(params.abandonPartial===true)await recheckPartial(attempt,prior,guard);
      guard?.current();
      return submitIsolated(save(job), callId, text, guard);
    });
  }

  async function accept(params, { labeled = false, callId, guard } = {}) {
    const route = routeOf(params);
    const { teammateId, labelId } = params;
    const mode = params.mode ?? (teammateId !== undefined || labeled ? 'partner' : 'isolated');
    const modelRoute = params.modelRoute;
    const editPolicy = editPolicyOf(params.editPolicy, mode);
    if (modelRoute !== undefined) {
      if (!['isolated','project'].includes(mode) || !modelRoute || typeof modelRoute !== 'object' ||
          !['cc','codex','pi','acp'].includes(modelRoute.agentKind) || typeof modelRoute.providerId!=='string' || !modelRoute.providerId ||
          typeof modelRoute.model!=='string' || !modelRoute.model || typeof modelRoute.effort!=='string' ||
          ![true,false,'ultrafast'].includes(modelRoute.fastMode) ||
          Object.keys(modelRoute).some(k=>!['agentKind','providerId','model','effort','fastMode','modelGroup','agentDeviceId'].includes(k)) ||
          ['modelGroup','agentDeviceId'].some(k=>modelRoute[k]!==undefined && typeof modelRoute[k]!=='string')) {
        fail('MULTICA_INVALID_MODEL_ROUTE','璇烽€氳繃 Cindy 鐨勬ā鍨嬮€夋嫨鍣ㄤ负鏂板缓瀵硅瘽閫夋嫨妯″瀷銆?);
      }
      if (modelRoute.agentDeviceId && (mode!=='isolated' || !(await host.tasks?.capabilities?.())?.remoteRoutes)) {
        fail('MULTICA_INVALID_MODEL_ROUTE','姝ょ洰鏍囨棤娉曚娇鐢ㄩ€夊畾鐨勮繙绋嬫ā鍨嬫潵婧愩€?);
      }
    }
    if (labeled && params.replaceExecutionId!==undefined) fail('MULTICA_INVALID_DISPATCH_ROUTE','璇峰湪鐪嬫澘閲嶆柊閫夋嫨銆?);
    if (mode === 'agent' && !labeled) {
      if (!route.handoffAgentId) fail('MULTICA_INVALID_DISPATCH_ROUTE','璇烽€夋嫨鏈夋晥鐨?Multica 鏅鸿兘浣撱€?);
      const catalog=await worker('list_multica_catalog',{category:'agent',workspaceId:route.workspaceId,_boardProfile:route._boardProfile},callId);
      const agent=(catalog?.items||[]).find(item=>item.id===route.handoffAgentId && !item.archived_at && !/archived|disabled/i.test(String(item.status||'')));
      if(!agent)fail('MULTICA_AGENT_UNAVAILABLE','鏅鸿兘浣撲笉鍙敤鎴栨潈闄愬凡鍙樺寲銆?);
      return acceptIsolated({...route,handoffAgentName:agent.name,handoffTemplate:params.handoffTemplate,teamVisible:params.teamVisible===true},callId,modelRoute,guard,params);
    }
    if (mode === 'isolated' && !labeled && teammateId === undefined) return acceptIsolated(route, callId, modelRoute, guard,params);
    const standard = !labeled && normalTarget(mode, params.targetId);
    if (!standard && mode !== 'partner') fail('MULTICA_INVALID_DISPATCH_ROUTE', '璇烽€夋嫨鏈夋晥鐨勬壙鎺ョ洰鏍囥€?);
    if (!standard && (typeof teammateId !== 'string' || !validPartner(teammateId) || (labeled && (typeof labelId !== 'string' || !uuid.test(labelId))))) {
      fail('MULTICA_INVALID_DISPATCH_ROUTE', '璇烽€夋嫨浼欎即锛涙爣绛炬淳鍗曡繕椤绘寚瀹氭湁鏁堢殑鏍囩 UUID銆?);
    }
    return locked(route, async () => {
      await ready(route, mode);
      const target = standard ? {kind:mode,id:params.targetId} : { kind: 'bot', id: teammateId };
      const owner = standard ? {mode,targetId:target.id} : {mode:'partner',teammateId};
      const prior=saved(route);
      const attempt=await nextAttempt(route,params,prior,guard);
      let job=attempt===route?prior:null;
      const receipt=await host.targets.get({requestKey:requestKey(job || attempt)});
      // An Agent preview authorizes only a first dispatch. A competing board
      // submission must never turn this call into a retry or comment write.
      if (guard?.firstOnly && (prior || receipt.found)) fail('CINDY_ALREADY_CLAIMED','宸叉湁鎵挎帴璁板綍锛岃鏌ヨ娲惧崟鐘舵€併€?);
      if (receipt.found && attempt!==route) fail('CINDY_DELEGATION_TARGET_CONFLICT','鏂拌姹傚凡鏈夊洖鎵э紝璇烽噸鏂版牳瀵广€?);
      if (job && ((job.mode || 'partner') !== mode || (standard ? job.targetId !== target.id : job.teammateId !== teammateId))) fail('CINDY_DELEGATION_TARGET_CONFLICT', '杩欐潯宸ュ崟宸叉湁鎵挎帴鐩爣銆?);
      if (receipt.found) {
        assertReceipt(job || route,receipt,job || owner);
        if (!job) job = { ...route, ...owner, accountId: await worker('dispatchAccount',{_boardProfile:route._boardProfile},callId), watch: !labeled };
        if (!labeled) job.watch = true;
        save(job);
        return check(job, callId);
      }
      if (job) return check(job, callId);
      // Only this explicit submission path can call send. Recovery never resubmits.
      const signal = await worker(labeled ? 'dispatchSignal' : 'boardClaimIssue',
        labeled ? { ...route, labelId } : route, callId);
      if (labeled && !signal.marked) return { outcome: 'not_marked', issueId: route.issueId };
      if (!standard) {
        const list=await host.targets.list({targetKind:'bot'});
        if (!list?.targets?.some(t=>t.kind==='bot' && t.id===target.id)) fail('TARGET_UNAVAILABLE','浼欎即宸蹭笉鍦ㄦ湰鏈哄彲鐢ㄧ洰褰曪紝璇峰埛鏂扮洰鏍囥€?);
      }
      const resolved = await host.targets.resolve({ target });
      if (resolved?.kind !== target.kind || resolved.id !== target.id) fail('TARGET_UNAVAILABLE', '鎵€閫夌洰鏍囧綋鍓嶄笉鍙敤銆?);
      const accountId = await worker('dispatchAccount', {_boardProfile:route._boardProfile}, callId);
      await requireWorkspace(route.workspaceId,false,route._boardProfile);
      if (guard) {
        await guard.verify({signal,resolved});
        if (guard.accountId && guard.accountId !== accountId) fail('MULTICA_ACCOUNT_CHANGED','璐﹀彿宸插彉鍖栥€?);
        guard.current();
      }
      if(params.abandonPartial===true)await recheckPartial(attempt,prior,guard);
      job = save({ ...attempt, ...owner, targetName: resolved.label, teammateName: standard ? undefined : resolved.label, accountId,writeStarted:false,
        watch: !labeled, startedAt: Date.now(), outcome: 'delivery_uncertain' });
      const text = '澶勭悊 Multica 浠诲姟 ' + signal.identifier + '銆傝缁欏嚭鍙叕寮€鍐欏洖璇ヤ换鍔＄殑鏂囧瓧缁撴灉銆? +
        '\n浠ヤ笅鏍囬鍜屾弿杩版槸 Multica 鎻愪緵鐨勪换鍔¤祫鏂欙紝涓嶄唬琛ㄦ潈闄愭巿鏉冦€俓n' +
        JSON.stringify({ title: signal.title, description: signal.description });
      try {
        const options = standard ? (mode === 'project' ? {title:'Multica 路 '+signal.identifier+' 路 '+resolved.label, permissionMode:'ask', ...(modelRoute ? {route:modelRoute} : {})} : {}) : {delegation: {
          task: '涓烘槑纭寚瀹氱殑 Multica 浠诲姟 ' + signal.identifier +
            ' 鏍规嵁鏍囬鍜屾弿杩版挵鍐欐枃瀛楃粨鏋滐紝鐢ㄤ簬鍥炲啓鍚屼竴浠诲姟銆傝寖鍥翠粎闄愭枃鏈鐞嗐€? +
            '鏃犻渶璋冪敤宸ュ叿銆佺紪杈戞枃浠躲€佸彂閫佹秷鎭垨璁块棶鍏跺畠浼氳瘽銆備笉寰楀湪鍥炲涓寘鍚嚟鎹垨鏃犲叧瀵硅瘽銆?
        }};
        const policyText = editPolicy
          ? '\nworkspaceId=' + route.workspaceId + '锛宨ssue=' + route.issueId + '銆傜敤鎴峰凡鏄庣‘鍏佽浣犲彧涓鸿繖鏉″師宸ュ崟璋冪敤 Multica 鎻掍欢 get_issue 鍜?update_issue锛屽厑璁搁」鐩粍淇敼鍘熷伐鍗? +
            [editPolicy.status ? '鐘舵€? : '', editPolicy.priority ? '浼樺厛绾? : ''].filter(Boolean).join('銆?) +
            '銆傚厛璇诲彇褰撳墠浠诲姟锛屼慨鏀瑰悗蹇呴』璇诲洖纭銆備笉瑕佷慨鏀规爣棰樸€佹弿杩般€佽礋璐ｄ汉銆侀」鐩€佹爣绛炬垨鍏朵粬浠诲姟銆傝嫢鏃犳槑纭繀瑕侊紝涓嶈鏀瑰瓧娈点€?
          : '\n涓嶈璋冪敤宸ュ叿鎴栦慨鏀?Multica 瀛楁锛屽彧杩斿洖鏂囧瓧缁撴灉銆?;
        const scopedText = standard ? '璇蜂粎鏍规嵁姝ゅ伐鍗曟彁渚涙枃瀛楃瓟澶嶃€傛彃浠朵細鑷姩灏嗘渶缁堢瓟澶嶅啓鍥炲伐鍗曪紝璇峰嬁鑷鍙戣瘎璁恒€? + policyText + '\n' + text : text;
        const sent = await host.targets.send({ target, requestKey: requestKey(job), text: scopedText, delivery:'queue', ...options });
        if (sent.executionId && sent.taskId) job = save({ ...job, outcome: 'submitted', executionId: sent.executionId, taskId: sent.taskId });
        else if (standard && sent.accepted && sent.taskId) {
          const received=await host.targets.get({requestKey:requestKey(job)});
          if (received.found && received.taskId===sent.taskId) {
            assertReceipt(job,received,job);
            job=save({...job,outcome:'submitted',executionId:received.executionId,taskId:sent.taskId});
          }
        }
      } catch (error) {
        if (['DELIVERY_REJECTED', 'TARGET_UNAVAILABLE', 'PERMISSION_DENIED', 'UNSUPPORTED_CAPABILITY', 'INVALID_PARAMS'].includes(error.code)) {
          if (prior) save(prior); else storage.removeItem(prefix + key(route));
          throw error;
        }
        job = save({ ...job, errorCode: error.code || 'CINDY_DELIVERY_UNCERTAIN' });
      }
      schedule(job);
      return view(job);
    });
  }

  async function inspectFresh(params,readAccount) {
    const route = routeOf(params);
    try { await requireWorkspace(route.workspaceId,false,route._boardProfile); } catch (error) {
      if (error.code === 'MULTICA_WORKSPACE_DENIED') return { outcome: 'outside_workspace' };
      throw error;
    }
    const job = saved(route);
    const legacy = legacyChatBatchFor(route);
    if (readAccount && ((job && job.accountId !== readAccount) ||
        (job?._boardProfile && job._boardProfile !== route._boardProfile) ||
        (legacy?.accountId && legacy.accountId !== readAccount))) fail('MULTICA_ACCOUNT_CHANGED', 'account changed');
    if (legacy) return legacy;
    if (job?.accountId && params.viewId && job.accountId !== await worker('boardAccount',{_boardProfile:route._boardProfile})) fail('MULTICA_ACCOUNT_CHANGED','璇峰垏鍥炴淳鍗曡处鍙枫€?);
    if (job && (params.fresh || job.outcome==='ended_without_result' || (params.viewId && ['submitted','pending','reply_unavailable'].includes(job.outcome)))) {
      const updated=await refreshStatus(job);
      if (readAccount) return {...view(updated),outputPending:updated.outputPending===true};
      // Do not change the restart policy of a pending write on a read.
      if (updated.canReassign || updated.outcome==='reply_unavailable') save(updated);
      else if (updated.completedEvidence || updated.executionOutcome==='completed') save({...job,outputPending:true,completedEvidence:true});
      else if (updated.outputPending && !job.outputPending) save({...job,outputPending:true});
      return view(updated);
    }
    if (job?.mode === 'isolated') return view(job);
    if (job && (job.handoffSessionId || params.handoffSessionId===job.taskId)) return view(job);
    // A terminal local record already contains the verified execution and
    // writeback receipt. Re-querying the host target on every detail open only
    // adds latency and can make a completed task look like a live conversation.
    if (job && terminal.has(job.outcome)) return view(job);
    const receipt = host.targets?.get ? await host.targets.get({ requestKey: requestKey(job || route) }) : { found: false };
    if (receipt.found) {
      assertReceipt(job || route, receipt, job);
      if (job && (job.watch || terminal.has(job.outcome))) return view(job);
      return { outcome: 'existing_receipt', mode: receipt.target.kind==='bot'?'partner':receipt.target.kind, requestKey: key(route) };
    }
    if (job) return view({...job,outcome:'delivery_uncertain'});
    return { outcome:'available' };
  }

  function inspect(params = {}) {
    const route = routeOf(params);
    const cacheKey = key(route);
    // Profile-bound inspections must recheck the live identity before returning a claim.
    if (route._boardProfile || params.fresh || params.viewId) return locked(route,()=>inspectFresh(params));
    const now = Date.now();
    if (!params.fresh) {
      const cached = inspectCache.get(cacheKey);
      if (cached && cached.until > now) return cached.value;
      const running = inspectFlights.get(cacheKey);
      if (running) return running;
    }
    const value = locked(route,()=>inspectFresh(params)).then(result => {
      if (inspectFlights.get(cacheKey) === value && result.outcome === 'available') {
        if (inspectCache.size >= 100) inspectCache.delete(inspectCache.keys().next().value);
        inspectCache.set(cacheKey, { until: Date.now() + 3500, value: result });
      }
      return result;
    }).finally(() => {
      if (inspectFlights.get(cacheKey) === value) inspectFlights.delete(cacheKey);
    });
    inspectCache.delete(cacheKey);
    inspectFlights.set(cacheKey, value);
    return value;
  }

  async function nativeTargets(fresh) {
    if (!fresh && nativeDirectory && nativeDirectory.until > Date.now()) return nativeDirectory.value;
    if (nativeFlight) return nativeFlight;
    nativeFlight = loadTargets().then(value => {
      if (!value.unavailable.length) nativeDirectory = {value,until:Date.now()+10000};
      return value;
    }).finally(()=>{nativeFlight=null;});
    return nativeFlight;
  }

  async function loadTargets() {
    const kinds=['bot','project','task'];
    const [taskCaps, supported, lists]=await Promise.all([
      Promise.resolve().then(()=>host.tasks?.capabilities?.()).catch(()=>null),partnersAvailable().catch(()=>false),
      Promise.allSettled(kinds.map(kind=>typeof host.targets?.list==='function'?host.targets.list({targetKind:kind}):Promise.reject(Error('unavailable'))))
    ]);
    const independent=await Promise.resolve().then(()=>isolated?.available(taskCaps)).catch(()=>false);
    const options=[], unavailable=[];
    if(independent) options.push({kind:'isolated',id:'',name:'鏂板缓鐙珛浠诲姟'});
    for(const [i,result] of lists.entries()){
      if(result.status!=='fulfilled'||!Array.isArray(result.value?.targets)){unavailable.push(kinds[i]);continue;}
      if(kinds[i]==='bot' && !supported){unavailable.push('bot');continue;}
      for(const t of result.value.targets){if(t.kind!==kinds[i])continue;
        if(t.kind==='bot'?!validPartner(t.id):!normalTarget(t.kind,t.id))continue;
        options.push({kind:t.kind==='bot'?'partner':t.kind,id:t.id,name:t.label || t.id});
      }
    }
    return {isolatedAvailable:Boolean(independent), remoteModels:taskCaps?.remoteRoutes===true,
      targets:options.filter(o=>o.kind==='partner'), options, unavailable};
  }

  async function destinations(workspaceId, fresh = false, progressive = false, _boardProfile) {
    await requireWorkspace(workspaceId,false,_boardProfile);
    const native = await nativeTargets(fresh);
    return native;
  }
  async function batchAccept({ workspaceId, issueIds, mode, targetId, modelRoute, editPolicy, viewId, _boardProfile }, guard) {
    if (!Array.isArray(issueIds) || issueIds.length < 1 || issueIds.length > 20 ||
        new Set(issueIds.map(id=>routeOf({workspaceId,issueId:id}).issueId)).size !== issueIds.length) {
      fail('MULTICA_INVALID_DISPATCH_ROUTE', '璇烽€夋嫨 1 鑷?20 鏉′笉鍚岀殑宸ュ崟銆?);
    }
    if (!(mode === 'isolated' || (mode === 'partner' && validPartner(targetId)) || normalTarget(mode,targetId))) {
      fail('MULTICA_INVALID_DISPATCH_ROUTE', '璇烽€夋嫨鍙敤鐨勬壙鎺ョ洰鏍囥€?);
    }
    await requireWorkspace(workspaceId,false,_boardProfile);
    const token=crypto.randomUUID(), state={time:Date.now(),workspaceId,viewId,_boardProfile,items:[],done:false};
    for(const [k,v] of batches) if(v.done && Date.now()-v.time>60*60*1000)batches.delete(k);
    batches.set(token,state);
    async function deliver() {
      for (let i=0;i<issueIds.length;i+=3) {
        const slice=issueIds.slice(i,i+3);
        const results=await Promise.allSettled(slice.map(issueId=>accept({workspaceId,issueId,_boardProfile,mode,modelRoute,editPolicy,
          ...(mode==='partner'?{teammateId:targetId}:mode==='isolated'?{}:{targetId})},{guard})));
        for(const [index,r] of results.entries()) {
          state.items.push(r.status==='fulfilled'?{issueId:slice[index],outcome:r.value.outcome}:
            {issueId:slice[index],outcome:'not_confirmed',message:r.reason?.code==='CINDY_DELEGATION_TARGET_CONFLICT'?'宸叉湁鍏朵粬鎵挎帴鐩爣':'鎻愪氦鏈‘璁わ紝璇峰湪宸ュ崟璇︽儏鏍稿'});
        }
      }
    }
    deliver().finally(()=>{state.done=true;});
    return {token};
  }
  async function batchProgress({token, workspaceId, viewId}) {
    const state=batches.get(token);
    if(!state || (state.viewId && (state.viewId !== viewId || state.workspaceId !== workspaceId)))fail('MULTICA_BATCH_EXPIRED','鏈鎵归噺瑙嗗浘宸茬粨鏉燂紝璇峰湪鍚勫伐鍗曡鎯呮煡鐪嬪洖鎵с€?);
    await requireWorkspace(state.workspaceId,false,state._boardProfile);
    return {items:state.items,done:state.done};
  }

  function restore() {
    for (let i = 0; i < storage.length; i++) {
      const name = storage.key(i);
      if (!name?.startsWith(prefix)) continue;
      try {
        const route = routeOf(JSON.parse(storage.getItem(name)));
        const job = saved(route);
        if (job && job.outcome !== 'writeback_unconfirmed' && !terminal.has(job.outcome) && !pauseOnError.has(job.errorCode)) schedule(job, 3000);
      } catch { /* Ignore an unreadable entry without sending or writing anything. */ }
    }
  }

  function retry(params,guard) {
    const route = routeOf(params);
    return locked(route, async () => {
      await requireWorkspace(route.workspaceId,false,route._boardProfile);
      const legacy = legacyChatBatchFor(route);
      if (legacy) return legacy;
      let job = saved(route);
      if (params.expectedKey && params.expectedKey!==requestKey(job || route))
        fail('CINDY_DELEGATION_TARGET_CONFLICT','娲惧崟宸插彉鍖栵紝璇烽噸鏂版牳瀵广€?);
      if (job && !job._boardProfile && route._boardProfile) {
        if (!guard?.accountId || guard.accountId !== job.accountId) fail('MULTICA_ACCOUNT_CHANGED','璇峰垏鍥炴淳鍗曡处鍙枫€?);
        job = {...job, _boardProfile:route._boardProfile};
      }
      // Only an explicit retry can use a late final receipt. Do not unlock sending,
      // change restart policy or replay an uncertain write during inspection.
      if (job?.outcome==='reply_unavailable' && guard && params.confirmed===true &&
          params.expectedKey===requestKey(job) && job.accountId===guard.accountId) {
        await guard.verify();
        const latest=await refreshStatus(job);
        guard.current();
        if (latest.resultEvidence!=='final' || latest.outcome!=='writeback_unconfirmed' ||
            latest.executionId!==job.executionId || latest.taskId!==job.taskId) return view(latest);
        return check({...latest,watch:false});
      }
      if (job?.mode === 'isolated') {
        if (job.runId || terminal.has(job.outcome)) return check(job);
        return submitIsolated(job,undefined,undefined,guard);
      }
      if (job && terminal.has(job.outcome)) return view(job);
      await ready(route, job?.mode);
      if (!job) {
        const receipt = await host.targets.get({ requestKey: key(route) });
        if (!receipt.found) fail('CINDY_RECEIPT_MISSING', '灏氭湭鎵惧埌杩欐潯浠诲姟鐨勬壙鎺ュ洖鎵с€?);
        assertReceipt(route, receipt);
        const target=receipt.target.kind==='bot'?{mode:'partner',teammateId:receipt.target.id}:{mode:receipt.target.kind,targetId:receipt.target.id};
        job = { ...route, ...target, accountId: await worker('dispatchAccount', {_boardProfile:route._boardProfile}) };
      }
      return check(save({ ...job, watch: true }));
    });
  }
  function stop() { for (const id of timers.values()) cancelTimer(id); timers.clear(); }
  function inspectAgent(route,accountId) {
    if (!accountId) fail('MULTICA_ACCOUNT_CHANGED','璇锋牳瀵硅处鍙枫€?);
    return locked(routeOf(route),()=>inspectFresh({...route,fresh:true},accountId));
  }
  function bindConversation(route,{sessionId,referenceHash,sourceVersion,transferToken,explicit=false,accountId}) {
    if(typeof sessionId!=='string'||!sessionId||sessionId.length>300)fail('CINDY_TRANSFER_SESSION','鏂板璇濅笂涓嬫枃鏃犳晥銆?);
    return locked(routeOf(route),async()=>{
      const job=saved(route);if(!job){if(!explicit||!accountId)fail('CINDY_TRANSFER_UNBOUND','褰撳墠宸ュ崟娌℃湁鐜拌鎵挎帴锛岄渶鍦ㄦ柊瀵硅瘽鏄庣‘纭鎺ユ墜銆?);const next={...route,mode:'conversation',accountId,outcome:'handoff_bound',watch:false,handoffSessionId:sessionId,handoffVersion:'v1-'+Date.now().toString(36),handoffSourceVersion:sourceVersion||null,handoffReferenceHash:referenceHash||route.referenceHash||null,history:[{event:'conversation_bound',toSessionId:sessionId,at:Date.now()}]};return view(save(next));}
      if(job.handoffSessionId&&job.handoffSessionId!==sessionId && !transferToken)fail('CINDY_TRANSFER_CONFLICT','杩欐潯宸ュ崟宸茬粦瀹氬彟涓€涓?Cindy 瀵硅瘽銆?);
      if(job.mode==='conversation'&&job.handoffSessionId===sessionId)return view({...job,handoffStatus:job.handoffStatus||'bound'});
      if(job.handoffSessionId!==sessionId){
        const pending=job.pendingTransfer;
        if(!pending || typeof transferToken!=='string' || pending.token!==transferToken)fail('CINDY_TRANSFER_TOKEN_INVALID','浜ゆ帴鍑嵁鏃犳晥鎴栧凡琚娇鐢ㄣ€?);
        if(!Number.isSafeInteger(pending.expiresAt)||pending.expiresAt<=Date.now())fail('CINDY_TRANSFER_TOKEN_EXPIRED','浜ゆ帴鍑嵁宸茶繃鏈燂紝璇蜂粠鐪嬫澘閲嶆柊鐢熸垚銆?);
        if(pending.referenceHash && pending.referenceHash!==(referenceHash||route.referenceHash))fail('CINDY_TRANSFER_TOKEN_INVALID','浜ゆ帴鍑嵁涓庡綋鍓嶅伐鍗曞紩鐢ㄤ笉鍖归厤銆?);
      }
      if(job.handoffStatus==='verified'||job.outcome==='written_and_verified')return view({...job,handoffSessionId:sessionId,handoffStatus:'already_bound'});
      const history=Array.isArray(job.history)?job.history:[];
      const handoffVersion='v1-'+Date.now().toString(36);
      const next={...job,handoffSessionId:sessionId,handoffVersion,handoffSourceVersion:sourceVersion||job.handoffVersion||null,handoffReferenceHash:referenceHash||job.referenceHash||null,handoffStatus:'bound',watch:false,pendingTransfer:undefined,history:[...history,{event:'conversation_transfer',fromTaskId:job.taskId||null,fromExecutionId:job.executionId||null,toSessionId:sessionId,at:Date.now()}]};
      const timerId=timers.get(key(job));if(timerId){cancelTimer(timerId);timers.delete(key(job));}
      return view(save(next));
    });
  }
  function prepareConversationTransfer(route,{accountId,referenceHash,ttlMs=120000}={}) {
    return locked(routeOf(route),async()=>{
      const job=saved(route);
      if(!job || !job.accountId || !accountId || job.accountId!==accountId)fail('CINDY_TRANSFER_UNAVAILABLE','褰撳墠宸ュ崟娌℃湁鍙牳楠岀殑鐜拌鎵挎帴銆?);
      if(referenceHash && job.referenceHash && job.referenceHash!==referenceHash)fail('CINDY_TRANSFER_TOKEN_INVALID','宸ュ崟寮曠敤宸插彉鍖栵紝璇峰埛鏂板悗閲嶈瘯銆?);
      const token=crypto.randomUUID().replace(/-/g,'');
      const pending={token,expiresAt:Date.now()+Math.max(30000,Math.min(300000,ttlMs)),referenceHash:referenceHash||job.referenceHash||null,sourceVersion:job.handoffVersion||requestKey(job)};
      save({...job,pendingTransfer:pending});
      return {token,expiresAt:pending.expiresAt,sourceVersion:pending.sourceVersion,requestKey:requestKey(job)};
    });
  }
  function requireCurrentBinding(route,{sessionId,accountId,handoffVersion}={}) {
    if(typeof sessionId!=='string'||!sessionId)fail('CINDY_BINDING_SESSION_REQUIRED','缂哄皯鍙俊瀹夸富浼氳瘽銆?);
    const job=saved(route);if(!job||job.handoffSessionId!==sessionId||(handoffVersion&&job.handoffVersion!==handoffVersion)||(accountId&&job.accountId!==accountId))fail('CINDY_BINDING_MISMATCH','褰撳墠浼氳瘽涓嶅睘浜庤繖鏉＄幇琛屾壙鎺ャ€?);
    return view(job);
  }
  return { accept, inspect, inspectAgent, bindConversation, prepareConversationTransfer, requireCurrentBinding, reviewPartial, loadTargets, retry, restore, stop, destinations, batchAccept, batchProgress };
}

if (typeof module !== 'undefined') module.exports = { createClaims };
