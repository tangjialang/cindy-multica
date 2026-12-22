// This controller is only called by the host's tool-call handler. No panel view,
// Agent-provided authorization flag or saved CLI credential crosses this boundary.
function createAgentDispatch({host,worker,loadClaims}) {
  const drafts=new Map();
  const kinds={project:'椤圭洰鏂颁换鍔?,task:'宸叉湁瀵硅瘽',partner:'浼欎即',agent:'Multica 鏅鸿兘浣?};
  const invalid=(code,message)=>{throw Object.assign(Error(message),{safeCode:code});};
  const stale=()=>invalid('DISPATCH_STALE','棰勮宸插け鏁堟垨璐﹀彿銆佸伐鍗曘€佺洰鏍囨湁鍙樺寲锛岃閲嶆柊棰勮銆?);
  const clean=s=>String(s??'').replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g,' ').trim();
  const label=s=>/^(?:[a-z]:[\\/]|[\\/]|\w+:\/\/)/i.test(clean(s))?'鏈懡鍚嶇洰鏍?:clean(s).slice(0,120);
  async function digest(value) {
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(value)));
    return Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join('');
  }
  const scoped=profile=>profile?{_boardProfile:profile}:{};
  const same=(a,b)=>clean(a)===clean(b);
  const ref=async value=>(await digest(value)).slice(0,16);
  async function locate(query,callId) {
    const profiles=await worker('dispatchProfiles',{},callId);
    const instances=await Promise.all(profiles.map(async (profile,i)=>({profile,instance:await ref(['profile',profile]),position:i+1})));
    const selected=query.instance?instances.find(item=>item.instance===query.instance):instances.length===1?instances[0]:null;
    if (!selected) return {choice:{outcome:'instance_required',message:'璇锋寜鐪嬫澘瀹炰緥鍒楄〃椤哄簭纭鍥㈤槦瀹炰緥锛屾棤娉曞垽鏂椂璇峰湪鐪嬫澘鎿嶄綔銆?,
      candidates:instances.map(({instance,position})=>({instance,position}))}};
    const profile=selected.profile;
    const account=()=>worker('dispatchAccount',scoped(profile),callId);
    const accountId=await account();
    const spaces=await worker('boardWorkspaces',{...scoped(profile),fresh:true},callId);
    const matches=spaces.filter(w=>!query.workspace || same(w.name,query.workspace) || same(w.slug,query.workspace) || w.id===query.workspace);
    if (matches.length!==1) {
      if (await account()!==accountId) stale();
      return {choice:{outcome:'workspace_required',instance:selected.instance,message:'璇风‘璁ゅ伐浣滃尯鍚嶇О鎴栧敮涓€鐭悕銆?,
        candidates:(matches.length?matches:spaces).slice(0,40).map(w=>({name:label(w.name),slug:label(w.slug)}))}};
    }
    const space=matches[0];
    const {issue,workspaceId}=await worker('get_issue',{...scoped(profile),workspaceId:space.id,issue:query.issue},callId);
    if (workspaceId!==space.id || !issue?.id || !accountId || await account()!==accountId) stale();
    if (query.referenceHash && issue.referenceHash!==query.referenceHash) invalid('TRANSFER_INVALID','Reference marker does not match the current issue.');
    const route={...scoped(profile),workspaceId:space.id,issueId:issue.id,...(query.referenceHash?{referenceHash:query.referenceHash}: {})};
    const identity={instance:selected.instance,workspace:label(space.name),slug:label(space.slug),account:await ref(accountId),referenceHash:query.referenceHash};
    const snapshot=await digest([profile,accountId,space.id,space.name,space.slug,issue,query.referenceHash||'']);
    const signal={identifier:issue.identifier,title:issue.title,description:(issue.description||'').slice(0,6000)};
    return {route,accountId,identity,snapshot,signal,callId,issue:{identifier:issue.identifier,title:issue.title,status:issue.status,statusName:issue.statusName}};
  }
  async function destination(service,query,scope) {
    if(query.targetKind==='agent'){
      const catalog=await worker('list_multica_catalog',{category:'agent',workspaceId:scope.route.workspaceId,_boardProfile:scope.route._boardProfile},scope.callId);
      const rows=(catalog?.items||[]).filter(row=>typeof row.id==='string'&&!row.archived_at&&!/archived|disabled/i.test(String(row.status||''))&&same(row.name,query.targetName));
      const choices=await Promise.all(rows.map(async row=>({row,targetRef:await ref([scope.snapshot,'agent',row.id,row.name])})));
      const matches=choices.filter(o=>!query.targetRef||o.targetRef===query.targetRef);
      if(matches.length!==1)return {choice:{outcome:'target_required',message:'璇锋牳瀵规櫤鑳戒綋瀹屾暣鍚嶇О锛涢噸鍚嶆椂閫夋嫨鐩爣寮曠敤銆?,candidates:choices.slice(0,20).map(({row,targetRef})=>({kind:'agent',name:label(row.name),targetRef}))}};
      const row=matches[0].row;
      return {id:row.id,name:row.name,kind:'agent',targetRef:matches[0].targetRef};
    }
    const directory=await service.loadTargets();
    const kind=query.targetKind;
    if (directory.unavailable.includes(kind==='partner'?'bot':kind)) invalid('TARGET_UNAVAILABLE','璇锋牳瀵规湰鏈?Cindy 鐨勭洰鏍囩洰褰曚笌濮旀淳鏉冮檺銆?);
    const rows=directory.options.filter(t=>t.kind===kind && same(t.name,query.targetName));
    const choices=await Promise.all(rows.map(async row=>({row,targetRef:await ref([scope.snapshot,kind,row.id,row.name])})));
    const matches=choices.filter(o=>!query.targetRef || o.targetRef===query.targetRef);
    if (matches.length!==1) return {choice:{outcome:'target_required',message:'璇锋牳瀵圭洰鏍囩被鍨嬪拰瀹屾暣鍚嶇О銆傞噸鍚嶆椂璇峰悜鐢ㄦ埛鏍稿疄锛屾棤娉曞尯鍒嗘椂鍦ㄧ湅鏉块€夋嫨銆?,
      candidates:choices.slice(0,20).map(({row,targetRef})=>({kind,name:label(row.name),targetRef}))}};
    const {row,targetRef}=matches[0];
    const resolved=await host.targets.resolve({target:{kind:kind==='partner'?'bot':kind,id:row.id}});
    if (resolved?.kind!==(kind==='partner'?'bot':kind) || resolved.id!==row.id || !resolved.label || resolved.label!==row.name ||
        label(row.name)!==row.name || !row.name.trim()) stale();
    return {id:row.id,name:row.name,kind,targetRef};
  }
  function projectState(record) {
    const {mode,outcome,executionOutcome,deliveryStatus,canReassign}=record;
    const done=['written_and_verified','group_result_written'].includes(outcome);
    return {mode,outcome,target:label(record.targetName||record.teammateName||record.groupName),
      delivery:deliveryStatus || (done?'accepted':outcome==='available'?'none':'unknown'),
      execution:executionOutcome || (done || record.outputPending?'completed':outcome==='available'?'none':'unknown'),
      writeback:done?'verified':outcome==='writeback_unconfirmed'?'unconfirmed':'none_confirmed',
      next:canReassign?'璇峰湪鍘熷伐鍗曠湅鏉挎牳瀵瑰苟閲嶆柊閫夋嫨鐩爣銆?:undefined};
  }
  async function submit(args,session,callId,service) {
    const draft=drafts.get(args.previewId);
    if (!draft || session!==draft.session || draft.until<=Date.now()) stale();
    drafts.delete(args.previewId); // Consume before any await, including the confirmation dialog.
    const {query,scope,target}=draft;
    const current=()=>{if (draft.until<=Date.now()) stale();};
    async function verify(input) {
      current();
      const latest=await locate(query,callId);
      if (latest.snapshot!==scope.snapshot) stale();
      const choice=await destination(service,query,latest);
      if (choice.targetRef!==target.targetRef || choice.id!==target.id) stale();
      if (input && (input.resolved.label!==target.name || ['identifier','title','description'].some(key=>input.signal[key]!==scope.signal[key]))) stale();
      current();
    }
    await verify();
    if ((await service.inspectAgent(scope.route,scope.accountId)).outcome!=='available') return {outcome:'already_claimed'};
    if (!host.confirm) invalid('CONFIRM_UNAVAILABLE','璇峰湪 Multica 鐪嬫澘纭娲惧崟銆?);
    const title=clean(scope.issue.title).slice(0,55);
    const body=['Multica 路 '+scope.identity.workspace+' / '+scope.identity.slug+' 路 瀹炰緥 '+scope.identity.instance+' 路 璐﹀彿 '+scope.identity.account,
      scope.issue.identifier+' '+title,'娲惧埌 '+(target.kind==='agent'?'Multica 鏅鸿兘浣?:'Cindy '+kinds[target.kind])+'銆?+target.name+'銆?路 '+target.targetRef,
      target.kind==='agent'?'Cindy 瀹屾垚鍚庤嚜鍔ㄥ彂甯冧竴娆″彈鎺у鏍歌瘎璁猴紝璇勮妯℃澘鍜屽彲瑙佽寖鍥存寜鏈纭銆備笉浼氫慨鏀硅礋璐ｄ汉銆?:'鍙戦€佹爣棰樺強鎻忚堪锛堟渶澶?6000 瀛楋級锛屽畬鎴愮粨鏋滀細鑷姩鍥炲啓鍘熷伐鍗曠殑鍥㈤槦璇勮銆備笉浼氫慨鏀硅礋璐ｄ汉銆?].join('\n');
    if (body.length>300) invalid('CONFIRM_UNAVAILABLE','鍚嶇О杩囬暱锛屾棤娉曞湪纭妗嗕腑瀹屾暣杈ㄨ锛岃鍦ㄧ湅鏉挎搷浣溿€?);
    current();
    const answer=await host.confirm({body,confirmText:'纭娲惧崟',cancelText:'鍙栨秷'});
    if (answer?.ok!==true) invalid('CONFIRM_UNAVAILABLE','鏈敹鍒板涓荤‘璁わ紝鏈淳鍗曘€傝绋嶅悗閲嶆柊棰勮鎴栧湪鐪嬫澘鎿嶄綔銆?);
    if (answer.confirmed!==true) return {outcome:'cancelled'};
    current();
    const params={...scope.route,mode:target.kind,...(target.kind==='partner'?{teammateId:target.id}:{targetId:target.id}),...(target.kind==='agent'?{handoffAgentId:target.id,handoffTemplate:query.handoffTemplate,teamVisible:query.teamVisible===true}: {})};
    try {
      const result=await service.accept(params,{callId,guard:{firstOnly:true,accountId:scope.accountId,current,verify}});
      return {issue:scope.issue,cindy:projectState(result)};
    } catch(error) {
      if (error.code==='CINDY_ALREADY_CLAIMED' || error.code==='CINDY_DELEGATION_TARGET_CONFLICT') return {outcome:'already_claimed'};
      throw error;
    }
  }
  async function consumeTransfer(args,context,callId,service){
    const session=context?.session_id;if(typeof session!=='string'||!session)invalid('SESSION_REQUIRED','璇峰湪鏂扮殑 Cindy 瀵硅瘽涓彂閫佷氦鎺ュ唴瀹广€?);
    if(typeof args.text!=='string'||args.text.length>4000)invalid('INVALID_PARAMS','浜ゆ帴鍐呭鏃犳晥銆?);
    const transfer=args.text.match(/CINDY-MULTICA-TRANSFER\/v1\/([A-Za-z0-9_-]{16,160})/i);
    const match=args.text.match(/(?:ref:)([a-f0-9]{64})/i);
    if(args.explicit!==true)return {outcome:'reference_only',message:'Ordinary reference only. Ask explicitly to take over this issue in the current trusted conversation.'};
    if(!match)invalid('TRANSFER_INVALID','Reference marker is missing or invalid.');
    const scope=await locate({issue:args.issue,workspace:args.workspace,instance:args.instance,referenceHash:match[1].toLowerCase()},callId);
    if(scope.choice)return scope.choice;
    const record=await service.inspectAgent(scope.route,scope.accountId);
    if(record.mode==='conversation'&&record.handoffSessionId===session)
      return {outcome:'bound_session',issue:scope.issue,identity:scope.identity,cindy:record,next:'Already bound to this conversation.'};
    if(record.outcome==='available'){
      const bound=await service.bindConversation(scope.route,{sessionId:session,referenceHash:match[1].toLowerCase(),explicit:true,accountId:scope.accountId});
      return {outcome:'bound_session',issue:scope.issue,identity:scope.identity,cindy:bound,next:'Bound to the current conversation without creating a task.'};
    }
    if(!transfer)return {outcome:'transfer_required',issue:scope.issue,identity:scope.identity,cindy:record,next:'This issue already has a binding. Use the board Switch conversation action to create a one-time credential before continuing.'};
    let bound;
    try { bound=await service.bindConversation(scope.route,{sessionId:session,referenceHash:match[1].toLowerCase(),transferToken:transfer[1]}); }
    catch(error) { if(error.code==='CINDY_TRANSFER_CONFLICT') error.safeCode=error.code; throw error; }
    return {outcome:'existing_binding',issue:scope.issue,identity:scope.identity,cindy:bound,next:['submitted','pending','delivery_uncertain'].includes(bound.outcome)?'Original execution continues under the new conversation.':'Review the existing binding; do not dispatch again.'};
  }
  async function verifyBoundSession(args,context,callId,service){
    const session=context?.session_id;
    if(typeof session!=='string'||!session)invalid('SESSION_REQUIRED','璇峰湪褰撳墠 Cindy 瀵硅瘽涓搷浣溿€?);
    const routeArgs={issue:args.issue,workspace:args.workspace,instance:args.instance,referenceHash:args.referenceHash};
    const scope=await locate(routeArgs,callId);
    if(scope.choice)return scope.choice;
    let record;try{record=await service.requireCurrentBinding(scope.route,{sessionId:session,accountId:scope.accountId});}catch(error){console.log('binding error',error.code,error.message);return {outcome:'session_not_bound',issue:scope.issue,identity:scope.identity,next:'褰撳墠瀵硅瘽涓嶆槸璇ュ伐鍗曠殑鎵挎帴瀵硅瘽锛屼笉鑳藉啋鐢ㄥ師鎵挎帴銆?};}
    return {outcome:'bound_session',issue:scope.issue,identity:scope.identity,cindy:record};
  }
  return async function handle(tool,args,context,callId) {
    if(tool==='consume_conversation_transfer'){
      const service=await loadClaims();return consumeTransfer(args,context,callId,service);
    }
    if(tool==='preview_bound_agent_review'){
      const service=await loadClaims();
      const bound=await verifyBoundSession(args,context,callId,service);
      if(bound.outcome!=='bound_session')return bound;
      return {outcome:'bound_session',issue:bound.issue,identity:bound.identity,cindy:bound.cindy,scope:'褰撳墠鎵挎帴瀵硅瘽',effect:'褰撳墠鎵挎帴瀵硅瘽宸叉牳楠岋紝涓嶅彂閫佽瘎璁恒€佷笉鍒涘缓浠诲姟銆佷笉淇敼宸ュ崟鐘舵€併€?};
    }
    const preview=tool==='preview_cindy_dispatch', confirm=tool==='confirm_cindy_dispatch';
    const allowed=confirm?['previewId']:['issue','workspace','instance','referenceHash','handoffTemplate','teamVisible',...(preview?['targetKind','targetName','targetRef']:[])];
    const includeResult=args.includeResult;
    if (includeResult!==undefined) {
      if (preview || confirm || typeof includeResult!=='boolean') invalid('INVALID_PARAMS','鍙湁鏌ヨ鍙鍙栫粨鏋溿€?);
      delete args.includeResult;
    }
    if (!callId || Object.keys(args).some(k=>!allowed.includes(k) || (k==='teamVisible'?typeof args[k]!=='boolean':typeof args[k]!=='string' || !args[k].trim() || args[k].length>600 || clean(args[k])!==args[k])) ||
        (confirm?!args.previewId:!args.issue) || (args.referenceHash!==undefined && !/^[a-f0-9]{64}$/i.test(args.referenceHash)) || (preview && (!Object.hasOwn(kinds,args.targetKind)||!args.targetName)) ||
        (preview && args.targetKind==='agent' && args.teamVisible===undefined))
      invalid('INVALID_PARAMS','璇峰彧鎻愪緵宸ュ叿澹版槑涓殑宸ュ崟鍜岀洰鏍囧弬鏁般€?);
    const session=context?.session_id;
    if ((preview||confirm) && (typeof session!=='string' || !session || context.workdir_is_read_only!==false))
      invalid('SESSION_REQUIRED','璇峰湪鏈夋搷浣滄潈闄愮殑 Cindy 鏅€氬璇濅腑棰勮鍜岀‘璁わ紝鎴栦娇鐢ㄧ湅鏉裤€?);
    const service=await loadClaims();
    if (confirm) return submit(args,session,callId,service);
    const scope=await locate(args,callId);
    if (scope.choice) return scope.choice;
    const record=await service.inspectAgent(scope.route,scope.accountId);
    const result={...scope.identity,issue:scope.issue,cindy:projectState(record)};
    if (includeResult && record.commentId && result.cindy.writeback==='verified') {
      const {workspaceId,issueId}=scope.route;
      const thread=await worker('list_issue_comments',{...scoped(scope.route._boardProfile),workspaceId,
        issue:issueId,threadId:record.commentId,tail:0},callId);
      if (thread.issueId!==issueId || thread.workspaceId!==workspaceId) stale();
      const row=thread.comments.find(c=>c.id===record.commentId);
      if (row) result.resultComment={text:row.content,truncated:row.truncated};
      else result.resultUnavailable=true;
    }
    if (await worker('dispatchAccount',scoped(scope.route._boardProfile),callId)!==scope.accountId) stale();
    if (!preview || record.outcome!=='available') return result;
    const target=await destination(service,args,scope);
    if (target.choice) return target.choice;
    if (await worker('dispatchAccount',scoped(scope.route._boardProfile),callId)!==scope.accountId) stale();
    for (const [key,item] of drafts) if (item.until<=Date.now()) drafts.delete(key);
    if (drafts.size>=64) drafts.delete(drafts.keys().next().value);
    const previewId=crypto.randomUUID();
    drafts.set(previewId,{session,query:args,scope,target,until:Date.now()+180000});
    return {...result,outcome:'preview',previewId,expiresInSeconds:180,target:{name:target.name,kind:target.kind,targetRef:target.targetRef},
      descriptionChars:scope.signal.description.length,effect:'鍙戦€佸伐鍗曟爣棰樺強鎻忚堪锛屽畬鎴愮粨鏋滆嚜鍔ㄥ洖鍐欏師宸ュ崟璇勮銆傝鏍稿鍚庡湪 Cindy 纭銆?};
  };
}
