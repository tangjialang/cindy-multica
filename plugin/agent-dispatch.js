// This controller is only called by the host's tool-call handler. No panel view,
// Agent-provided authorization flag or saved CLI credential crosses this boundary.
function createAgentDispatch({host,worker,loadClaims}) {
  const drafts=new Map();
  const relayPreviews=new Map();
  const kinds={project:'项目新任务',task:'已有对话',partner:'伙伴',agent:'Multica 智能体'};
  const invalid=(code,message)=>{throw Object.assign(Error(message),{safeCode:code});};
  const stale=()=>invalid('DISPATCH_STALE','预览已失效或账号、工单、目标有变化，请重新预览。');
  const clean=s=>String(s??'').replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u2028-\u202e\u2066-\u2069]/g,' ').trim();
  const label=s=>/^(?:[a-z]:[\\/]|[\\/]|\w+:\/\/)/i.test(clean(s))?'未命名目标':clean(s).slice(0,120);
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
    if (!selected) return {choice:{outcome:'instance_required',message:'请按看板实例列表顺序确认团队实例，无法判断时请在看板操作。',
      candidates:instances.map(({instance,position})=>({instance,position}))}};
    const profile=selected.profile;
    const account=()=>worker('dispatchAccount',scoped(profile),callId);
    const accountId=await account();
    const spaces=await worker('boardWorkspaces',{...scoped(profile),fresh:true},callId);
    const matches=spaces.filter(w=>!query.workspace || same(w.name,query.workspace) || same(w.slug,query.workspace) || w.id===query.workspace);
    if (matches.length!==1) {
      if (await account()!==accountId) stale();
      return {choice:{outcome:'workspace_required',instance:selected.instance,message:'请确认工作区名称或唯一短名。',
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
    return {route,accountId,identity,snapshot,signal,callId,issue:{identifier:issue.identifier,title:issue.title,status:issue.status,statusName:issue.statusName,referenceHash:issue.referenceHash}};
  }
  async function destination(service,query,scope) {
    if(query.targetKind==='agent'){
      const catalog=await worker('list_multica_catalog',{category:'agent',workspaceId:scope.route.workspaceId,_boardProfile:scope.route._boardProfile},scope.callId);
      const rows=(catalog?.items||[]).filter(row=>typeof row.id==='string'&&!row.archived_at&&!/archived|disabled/i.test(String(row.status||''))&&same(row.name,query.targetName));
      const choices=await Promise.all(rows.map(async row=>({row,targetRef:await ref([scope.snapshot,'agent',row.id,row.name])})));
      const matches=choices.filter(o=>!query.targetRef||o.targetRef===query.targetRef);
      if(matches.length!==1)return {choice:{outcome:'target_required',message:'请核对智能体完整名称；重名时选择目标引用。',candidates:choices.slice(0,20).map(({row,targetRef})=>({kind:'agent',name:label(row.name),targetRef}))}};
      const row=matches[0].row;
      return {id:row.id,name:row.name,kind:'agent',targetRef:matches[0].targetRef};
    }
    const directory=await service.loadTargets();
    const kind=query.targetKind;
    if (directory.unavailable.includes(kind==='partner'?'bot':kind)) invalid('TARGET_UNAVAILABLE','请核对本机 Cindy 的目标目录与委派权限。');
    const rows=directory.options.filter(t=>t.kind===kind && same(t.name,query.targetName));
    const choices=await Promise.all(rows.map(async row=>({row,targetRef:await ref([scope.snapshot,kind,row.id,row.name])})));
    const matches=choices.filter(o=>!query.targetRef || o.targetRef===query.targetRef);
    if (matches.length!==1) return {choice:{outcome:'target_required',message:'请核对目标类型和完整名称。重名时请向用户核实，无法区分时在看板选择。',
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
      next:canReassign?'请在原工单看板核对并重新选择目标。':undefined};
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
    if (!host.confirm) invalid('CONFIRM_UNAVAILABLE','请在 Multica 看板确认派单。');
    const title=clean(scope.issue.title).slice(0,55);
    const body=['Multica · '+scope.identity.workspace+' / '+scope.identity.slug+' · 实例 '+scope.identity.instance+' · 账号 '+scope.identity.account,
      scope.issue.identifier+' '+title,'派到 '+(target.kind==='agent'?'Multica 智能体':'Cindy '+kinds[target.kind])+'「'+target.name+'」 · '+target.targetRef,
      target.kind==='agent'?'Cindy 完成后自动发布一次受控复核评论，评论模板和可见范围按本次确认。不会修改负责人。':'发送标题及描述（最多 6000 字），完成结果会自动回写原工单的团队评论。不会修改负责人。'].join('\n');
    if (body.length>300) invalid('CONFIRM_UNAVAILABLE','名称过长，无法在确认框中完整辨认，请在看板操作。');
    current();
    const answer=await host.confirm({body,confirmText:'确认派单',cancelText:'取消'});
    if (answer?.ok!==true) invalid('CONFIRM_UNAVAILABLE','未收到宿主确认，未派单。请稍后重新预览或在看板操作。');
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
    const session=context?.session_id;if(typeof session!=='string'||!session)invalid('SESSION_REQUIRED','请在新的 Cindy 对话中发送交接内容。');
    if(typeof args.text!=='string'||args.text.length>4000)invalid('INVALID_PARAMS','交接内容无效。');
    const transfer=args.text.match(/CINDY-MULTICA-TRANSFER\/v1\/([A-Za-z0-9_-]{16,160})/i);
    const textRef=args.text.match(/(?:ref:)([a-f0-9]{64})/i);
    const explicitRef=args.referenceHash===undefined?null:(typeof args.referenceHash==='string'&&/^[a-f0-9]{64}$/i.test(args.referenceHash)?args.referenceHash.toLowerCase():null);
    if(args.referenceHash!==undefined&&!explicitRef)invalid('TRANSFER_INVALID','引用标记格式无效。');
    if(/(?:ref:)/i.test(args.text)&&!textRef)invalid('TRANSFER_INVALID','交接内容中的引用标记不完整。');
    if(textRef&&explicitRef&&textRef[1].toLowerCase()!==explicitRef)invalid('TRANSFER_INVALID','文本与结构化引用不一致。');
    const suppliedRef=explicitRef||(textRef&&textRef[1].toLowerCase())||null;
    if(args.explicit!==true)return {outcome:'reference_only',message:'Ordinary reference only. Ask explicitly to take over this issue in the current trusted conversation.'};
    const scope=await locate({issue:args.issue,workspace:args.workspace,instance:args.instance,...(suppliedRef?{referenceHash:suppliedRef}: {})},callId);
    if(scope.choice)return scope.choice;
    const canonicalRef=scope.issue.referenceHash;
    if(typeof canonicalRef!=='string'||!/^[a-f0-9]{64}$/i.test(canonicalRef))invalid('TRANSFER_INVALID','当前工单无法生成可核验引用。');
    if(suppliedRef&&suppliedRef!==canonicalRef.toLowerCase())invalid('TRANSFER_INVALID','引用标记与当前工单不匹配。');
    const route={...scope.route,referenceHash:canonicalRef.toLowerCase()};
    const record=await service.inspectAgent(route,scope.accountId);
    if(record.mode==='conversation'&&record.handoffSessionId===session)
      return {outcome:'bound_session',issue:scope.issue,identity:scope.identity,cindy:record,next:'Already bound to this conversation.'};
    if(record.outcome==='available'){
      const bound=await service.bindConversation(route,{sessionId:session,referenceHash:canonicalRef.toLowerCase(),explicit:true,accountId:scope.accountId});
      return {outcome:'bound_session',issue:scope.issue,identity:scope.identity,cindy:bound,next:'Bound to the current conversation without creating a task.'};
    }
    if(!transfer)return {outcome:'transfer_required',issue:scope.issue,identity:scope.identity,cindy:record,next:'This issue already has a binding. Use the board Switch conversation action to create a one-time credential before continuing.'};
    let bound;
    try { bound=await service.bindConversation(route,{sessionId:session,referenceHash:canonicalRef.toLowerCase(),transferToken:transfer[1]}); }
    catch(error) { if(error.code==='CINDY_TRANSFER_CONFLICT') error.safeCode=error.code; throw error; }
    return {outcome:'existing_binding',issue:scope.issue,identity:scope.identity,cindy:bound,next:['submitted','pending','delivery_uncertain'].includes(bound.outcome)?'Original execution continues under the new conversation.':'Review the existing binding; do not dispatch again.'};
  }
  async function verifyBoundSession(args,context,callId,service){
    const session=context?.session_id;
    if(typeof session!=='string'||!session)invalid('SESSION_REQUIRED','请在当前 Cindy 对话中操作。');
    const routeArgs={issue:args.issue,workspace:args.workspace,instance:args.instance,referenceHash:args.referenceHash};
    const scope=await locate(routeArgs,callId);
    if(scope.choice)return scope.choice;
    let record;try{record=await service.requireCurrentBinding(scope.route,{sessionId:session,accountId:scope.accountId});}catch(error){console.log('binding error',error.code,error.message);return {outcome:'session_not_bound',issue:scope.issue,identity:scope.identity,next:'当前对话不是该工单的承接对话，不能冒用原承接。'};}
    return {outcome:'bound_session',issue:scope.issue,identity:scope.identity,cindy:record};
  }
  async function previewBoundAgentRelay(args,context,callId,service){
    const session=context?.session_id;
    if(typeof session!=='string'||!session)invalid('SESSION_REQUIRED','请在当前 Cindy 对话中操作。');
    if(typeof args.prompt!=='string'||!args.prompt.trim()||args.prompt.length>4000||/@|mention\s*[:：]|mention:\/\//i.test(args.prompt))invalid('INVALID_PARAMS','复核指令不能为空且不能包含额外提及。');
    const scope=await locate({issue:args.issue,workspace:args.workspace,instance:args.instance,referenceHash:args.referenceHash},callId);
    if(scope.choice)return scope.choice;
    const bound=await service.requireCurrentBinding(scope.route,{sessionId:session,accountId:scope.accountId});
    const agentId=String(args.agentId||'').toLowerCase();
    if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(agentId))invalid('INVALID_PARAMS','请提供有效的 Multica 智能体 ID。');
    const prepared=await worker('boardAgentPreview',{workspaceId:scope.route.workspaceId,issueId:scope.route.issueId,expectedAccount:scope.accountId,_boardProfile:scope.route._boardProfile,agentId,prompt:args.prompt});
    const previewId=crypto.randomUUID();relayPreviews.set(previewId,{session,scope,prepared,until:Date.now()+180000,binding:bound});
    return {outcome:'preview',previewId,issue:scope.issue,identity:scope.identity,target:prepared.target,effect:'等待当前承接对话的原生确认。确认后仅发布一次受控 @智能体评论，不修改父项状态。'};
  }
  async function confirmBoundAgentRelay(args,context,callId){
    const session=context?.session_id; const preview=relayPreviews.get(args.previewId);
    if(typeof session!=='string'||!session||!preview||preview.session!==session||preview.until<=Date.now())invalid('DISPATCH_STALE','复核预览已过期或当前会话已变化。');
    if(!host.confirm)invalid('CONFIRM_UNAVAILABLE','当前宿主不提供原生确认。');
    const target=preview.prepared.target||{};
    const answer=await host.confirm({body:('向工单 '+String(target.issue||preview.scope.issue.identifier||'')+' 的智能体 '+String(target.agent?.name||'')+' 发布一次受控复核评论。\n'+String(target.comment||'')).slice(0,290),confirmText:'确认发送复核',cancelText:'取消'});
    if(answer?.ok!==true||answer.confirmed!==true){relayPreviews.delete(args.previewId);return {outcome:'cancelled'};}
    const result=await worker('boardAgentCommit',{...preview.prepared,_boardProfile:preview.scope.route._boardProfile});
    relayPreviews.delete(args.previewId); return result;
  }
  return async function handle(tool,args,context,callId) {
    if(tool==='consume_conversation_transfer'){
      const service=await loadClaims();return consumeTransfer(args,context,callId,service);
    }
    if(tool==='preview_bound_agent_review'){
      const service=await loadClaims();
      const bound=await verifyBoundSession(args,context,callId,service);
      if(bound.outcome!=='bound_session')return bound;
      return {outcome:'bound_session',issue:bound.issue,identity:bound.identity,cindy:bound.cindy,scope:'当前承接对话',effect:'当前承接对话已核验，不发送评论、不创建任务、不修改工单状态。'};
    }
    if(tool==='preview_bound_agent_relay') return previewBoundAgentRelay(args,context,callId,await loadClaims());
    if(tool==='confirm_bound_agent_relay') return confirmBoundAgentRelay(args,context,callId);
    const preview=tool==='preview_cindy_dispatch', confirm=tool==='confirm_cindy_dispatch';
    const allowed=confirm?['previewId']:['issue','workspace','instance','referenceHash','handoffTemplate','teamVisible',...(preview?['targetKind','targetName','targetRef']:[])];
    const includeResult=args.includeResult;
    if (includeResult!==undefined) {
      if (preview || confirm || typeof includeResult!=='boolean') invalid('INVALID_PARAMS','只有查询可读取结果。');
      delete args.includeResult;
    }
    if (!callId || Object.keys(args).some(k=>!allowed.includes(k) || (k==='teamVisible'?typeof args[k]!=='boolean':typeof args[k]!=='string' || !args[k].trim() || args[k].length>600 || clean(args[k])!==args[k])) ||
        (confirm?!args.previewId:!args.issue) || (args.referenceHash!==undefined && !/^[a-f0-9]{64}$/i.test(args.referenceHash)) || (preview && (!Object.hasOwn(kinds,args.targetKind)||!args.targetName)) ||
        (preview && args.targetKind==='agent' && args.teamVisible===undefined))
      invalid('INVALID_PARAMS','请只提供工具声明中的工单和目标参数。');
    const session=context?.session_id;
    if ((preview||confirm) && (typeof session!=='string' || !session || context.workdir_is_read_only!==false))
      invalid('SESSION_REQUIRED','请在有操作权限的 Cindy 普通对话中预览和确认，或使用看板。');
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
      descriptionChars:scope.signal.description.length,effect:'发送工单标题及描述，完成结果自动回写原工单评论。请核对后在 Cindy 确认。'};
  };
}
