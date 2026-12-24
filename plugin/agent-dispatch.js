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
    const canonicalReference=typeof issue.referenceHash==='string'&&/^[a-f0-9]{64}$/i.test(issue.referenceHash)?issue.referenceHash.toLowerCase():null;
    if(typeof query.issue!=='string'||![issue.id,issue.identifier].some(value=>value?.toLowerCase()===query.issue.toLowerCase()) || await digest(['reference',space.id,issue.id,issue.identifier])!==canonicalReference)invalid('TRANSFER_INVALID','工单身份与读取结果不一致。');
    if(!canonicalReference) invalid('TRANSFER_INVALID','当前工单无法生成可核验引用。');
    if(query.referenceHash!==undefined && (typeof query.referenceHash!=='string'||canonicalReference!==query.referenceHash.toLowerCase()))invalid('TRANSFER_INVALID','引用与当前工单不符。');
    const route={...scoped(profile),workspaceId:space.id,issueId:issue.id,identifier:issue.identifier,referenceHash:canonicalReference};
    const identity={instance:selected.instance,workspace:label(space.name),slug:label(space.slug),account:await ref(accountId),referenceHash:canonicalReference};
    const snapshot=await digest([profile,accountId,space.id,space.name,space.slug,issue,canonicalReference]);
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
    return {mode,outcome,handoffSessionId:record.handoffSessionId,handoffSessionName:record.handoffSessionName,handoffVersion:record.handoffVersion,requestKey:record.requestKey,taskId:record.taskId,executionId:record.executionId,target:label(record.targetName||record.teammateName||record.groupName),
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
      service.ensureUnique(scope.route,session,scope.accountId);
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
      '发送标题及描述（最多 6000 字）。执行与评论授权分离，不自动发评论或改状态。'].join('\n');
    if (body.length>300) invalid('CONFIRM_UNAVAILABLE','名称过长，无法在确认框中完整辨认，请在看板操作。');
    current();
    const answer=await host.confirm({body,confirmText:'确认派单',cancelText:'取消'});
    if (answer?.ok!==true) invalid('CONFIRM_UNAVAILABLE','未收到宿主确认，未派单。请稍后重新预览或在看板操作。');
    if (answer.confirmed!==true) return {outcome:'cancelled'};
    current();
    const params={...scope.route,mode:target.kind,...(target.kind==='partner'?{teammateId:target.id}:{targetId:target.id}),...(target.kind==='agent'?{handoffAgentId:target.id,handoffTemplate:query.handoffTemplate,teamVisible:query.teamVisible===true}: {})};
    try {
      const result=await service.accept(params,{callId,guard:{source:{kind:"conversation",sessionId:session},firstOnly:true,accountId:scope.accountId,current,verify}});
      return {issue:scope.issue,cindy:projectState(result)};
    } catch(error) {
      if (error.code==='CINDY_ALREADY_CLAIMED' || error.code==='CINDY_DELEGATION_TARGET_CONFLICT') return {outcome:'already_claimed'};
      throw error;
    }
  }
  function classification(record,session){
    if(record.outcome==='outside_workspace')invalid('MULTICA_WORKSPACE_DENIED','请核对当前工作区访问权限。');
    if(record.handoffSessionId)return !session?'associated':record.handoffSessionId===session?'bound_session':'other_session';
    if(record.outcome==='available')return 'unbound';
    return ['delivery_uncertain','writeback_unconfirmed','task_submit_unconfirmed','existing_receipt'].includes(record.outcome)?'uncertain':'dispatch_only';
  }
  const guidance={unbound:'未承接。可在当前对话明确说“请接手这张工单”。',bound_session:'已关联当前对话，可继续处理。',
    other_session:'已关联其他对话。请返回原对话，确需转移时在看板选择“切换对话”。',
    dispatch_only:'已有派发回执，请核对原任务，勿重复派发。',uncertain:'回执尚未核实，请在看板核对原执行和评论。'};
  async function verifyBoundSession(args,context,callId,service){
    const session=context?.session_id;
    if(typeof session!=='string'||!session.trim()||context.hidden||context.archived)invalid('SESSION_REQUIRED','请在当前 Cindy 对话中操作。');
    const scope=await locate(args,callId);
    if(scope.choice)return scope.choice;
    const record=await service.inspectAgent(scope.route,scope.accountId);
    const outcome=classification(record,session);
    const model=service.project(scope.route,record,session,scope.accountId);
    return {...model,outcome:model.conversationBinding.state==='conflict'?'conflict':outcome,issue:scope.issue,identity:scope.identity,cindy:record,next:model.blockingReason||guidance[outcome]};
  }
  async function consumeTransfer(args,context,callId,service){
    const session=context?.session_id;
    const text=String(args.text||'');
    const natural=/(?:请(?:在当前对话)?(?:处理|接手|承接|关联)|在当前对话承接)/.test(text);
    const readOnly=args.explicit===false||(!natural&&args.explicit!==true)||/看看|仅查|只读|查询|不要(?:接手|承接|绑定|关联)|暂不(?:承接|处理)/.test(text);
    if(!readOnly&&(!session?.trim()||context.workdir_is_read_only!==false||context.hidden||context.archived))invalid('SESSION_REQUIRED','需要可操作的当前对话。');
    if(!args.workspace?.trim()||!args.issue?.trim()||typeof args.text!=='string'||args.text.length>4000)invalid('INVALID_PARAMS','请指定唯一工作区和工单编号。');
    const reject=()=>invalid('TRANSFER_INVALID','引用不完整或目标不唯一，请核对工作区和编号后只发送一张工单。');
    const refs=[...args.text.matchAll(/\bref\s*[:：]\s*([a-f0-9]{64})(?![a-z0-9_-])/gi)];
    const transfers=[...args.text.matchAll(/CINDY-MULTICA-TRANSFER\/v1\/([a-f0-9]{32})(?![\w-])/gi)];
    if(refs.length>1||refs.length!==(args.text.match(/\bref\s*[:：]/gi)||[]).length||transfers.length>1||
      transfers.length!==(args.text.match(/CINDY-MULTICA-TRANSFER/gi)||[]).length || (transfers.length&&!refs.length))reject();
    const supplied=refs[0]?.[1].toLowerCase();
    if(args.referenceHash!==undefined && (typeof args.referenceHash!=='string'||!/^[a-f0-9]{64}$/i.test(args.referenceHash)||(supplied&&supplied!==args.referenceHash.toLowerCase())))reject();
    const scope=await locate({...args,referenceHash:args.referenceHash??supplied},callId);
    if(scope.choice)return scope.choice;
    const {route,accountId,identity,issue}=scope;
    const citations=[...args.text.matchAll(/\[Multica\s*[·/]\s*([^·/\]]+)\s*[·/]\s*([^\]]+)\]/gi)];
    if(citations.length>1||citations.length!==(args.text.match(/\[Multica\b/gi)||[]).length)reject();
    const spaceMatches=value=>[identity.slug,identity.workspace,route.workspaceId].some(v=>v.toLowerCase()===value.trim().toLowerCase());
    if(citations.some(c=>!spaceMatches(c[1])||c[2].trim().toLowerCase()!==issue.identifier.toLowerCase()))reject();
    for(const m of args.text.matchAll(/(?:工作区|workspace)\s*[:：]\s*([^\s·/，。\]]+)/gi))if(!spaceMatches(m[1]))reject();
    const prose=args.text.replace(/\[Multica[^\]]+\]/gi,'').replace(/CINDY-MULTICA-TRANSFER\/v1\/\w+/gi,'');
    for(const m of prose.matchAll(/\b[a-z][a-z0-9]{0,31}-\d{1,12}\b/gi))if(m[0].toLowerCase()!==issue.identifier.toLowerCase())reject();
    const record=await service.inspectAgent(route,accountId);
    const state=classification(record,session);
    const model=service.project(route,record,session,accountId);
    if(readOnly)return {...model,outcome:'reference_only',message:model.blockingReason||'只读引用。承接需要单独确认。'};
    if(await focusedSession()!==session)stale();
    if(model.conversationBinding.state==='conflict'){
      await conflictCard(model,scope,session,service,callId);
      return {...model,outcome:'conflict',next:model.blockingReason};
    }
    if(state==='bound_session')return {...model,outcome:model.blockingReason?'blocked':state,issue,identity,cindy:record,next:model.blockingReason||guidance[state]};
    if(!transfers.length && state!=='unbound')return {...model,outcome:state==='other_session'?'transfer_required':state,issue,identity,next:guidance[state]};
    if(transfers.length && state!=='other_session')reject();
    if(!transfers.length&&!model.allowedActions.includes('bind'))stale();
    service.ensureUnique(route,session,accountId);
    const body=['工作区 '+identity.slug+' · '+issue.identifier,'当前对话 '+session,'仅关联本机对话，不派单、不评论、不改状态。',
      transfers.length?'将从原对话转移，旧对话失去写入权限。':''].join('\n');
    if(!host.confirm||body.length>300)invalid('CONFIRM_UNAVAILABLE','无法展示完整承接确认。');
    const answer=await host.confirm({body,confirmText:transfers.length?'确认转移':'在当前对话承接',cancelText:'取消'});
    if(!answer?.ok||answer.confirmed!==true)return {outcome:'cancelled'};
    const live=await locate({...args,referenceHash:route.referenceHash},callId);
    if(live.snapshot!==scope.snapshot||context.session_id!==session)stale();
    const bound=await service.bindConversation(route,{sessionId:session,viewId:session,expectedRevision:model.conversationBinding.revision,
      verify:async()=>{if(await focusedSession()!==session)stale();},referenceHash:route.referenceHash,explicit:true,accountId,identifier:issue.identifier,transferToken:transfers[0]?.[1]});
    return {...service.project(route,bound,session,accountId),outcome:'bound_session',issue,identity,cindy:bound,next:'已关联当前对话。可继续处理或分工，未派单、发评论或修改状态。'};
  }
  async function previewBoundAgentRelay(args,context,callId,service){
    const session=context?.session_id;
    if(typeof session!=='string'||!session)invalid('SESSION_REQUIRED','请在当前 Cindy 对话中操作。');
    if(typeof args.prompt!=='string'||!args.prompt.trim()||args.prompt.length>4000||/@|mention\s*[:：]|mention:\/\//i.test(args.prompt))invalid('INVALID_PARAMS','复核指令不能为空且不能包含额外提及。');
    const scope=await locate({issue:args.issue,workspace:args.workspace,instance:args.instance,referenceHash:args.referenceHash},callId);
    if(scope.choice)return scope.choice;
    if(context.workdir_is_read_only!==false||context.hidden||context.archived)invalid('SESSION_REQUIRED','需要可操作的当前对话。');
    const bound=await service.inspectAgent(scope.route,scope.accountId);
    const state=classification(bound,session);
    const model=service.project(scope.route,bound,session,scope.accountId);
    if(!model.allowedActions.includes('preview_relay'))return {...model,outcome:state==='bound_session'?'blocked':state,next:model.blockingReason||guidance[state]};
    service.requireCurrentBinding(scope.route,{sessionId:session,accountId:scope.accountId});
    const agentId=String(args.agentId||'').toLowerCase();
    if(!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(agentId))invalid('INVALID_PARAMS','请提供有效的 Multica 智能体 ID。');
    if(await focusedSession()!==session)stale();
    const checked=await liveBinding(scope.route,session,scope.accountId,callId);
    const prepared=await worker('boardAgentPreview',{workspaceId:scope.route.workspaceId,issueId:scope.route.issueId,expectedAccount:scope.accountId,_boardProfile:scope.route._boardProfile,agentId,prompt:args.prompt});
    service.requireCurrentBinding(scope.route,{sessionId:session,accountId:scope.accountId,handoffVersion:bound.handoffVersion});
    for(const [id,row] of relayPreviews)if(row.until<=Date.now())relayPreviews.delete(id);
    if(relayPreviews.size>=32)stale();
    if(prepared.input.issueId!==scope.route.issueId||prepared.input.workspaceId!==scope.route.workspaceId||prepared.target.issue!==scope.issue.identifier)stale();
    const previewId=crypto.randomUUID();relayPreviews.set(previewId,{session,scope,prepared,checked,query:{workspace:args.workspace,issue:args.issue,instance:args.instance},until:Date.now()+180000,binding:bound});
    return {...model,outcome:'preview',previewId,issue:scope.issue,identity:scope.identity,target:prepared.target,effect:'等待当前承接对话的原生确认。确认后仅发布一次受控 @智能体评论，不修改父项状态。'};
  }
  async function confirmBoundAgentRelay(args,context,callId){
    const session=context?.session_id; const preview=relayPreviews.get(args.previewId);
    if(typeof session!=='string'||!session||!preview||preview.session!==session||preview.until<=Date.now())invalid('DISPATCH_STALE','复核预览已过期或当前会话已变化。');
    if(context.workdir_is_read_only!==false||context.hidden||context.archived)stale();
    relayPreviews.delete(args.previewId);
    const service=await loadClaims();
    const expected={sessionId:session,version:preview.binding.handoffVersion,accountId:preview.scope.accountId};
    const verify=async()=>{
      const current=await locate(preview.query,callId);
      if((await liveBinding(preview.scope.route,session,preview.scope.accountId,callId)).stamp!==preview.checked.stamp)stale();
      if(current.snapshot!==preview.scope.snapshot||preview.until<=Date.now()||await focusedSession()!==session)stale();
      service.requireCurrentBinding(current.route,{...expected,handoffVersion:expected.version});
    };
    await verify();
    if(!host.confirm)invalid('CONFIRM_UNAVAILABLE','当前宿主不提供原生确认。');
    const target=preview.prepared.target||{};
    const answer=await host.confirm({body:(safeTarget(preview.checked.proof,session)+'\n向工单 '+String(target.issue||preview.scope.issue.identifier||'')+' 的智能体 '+String(target.agent?.name||'')+' 发布一次受控复核评论。\n'+String(target.comment||'')).slice(0,290),confirmText:'确认发送复核',cancelText:'取消'});
    if(answer?.ok!==true||answer.confirmed!==true){relayPreviews.delete(args.previewId);return {outcome:'cancelled'};}
    await verify();
    return service.withBinding(preview.scope.route,expected,async(_,reserve)=>{
      if(preview.until<=Date.now())stale();
      const key=agentRelayJournal+target.requestKey;
      if(localStorage.getItem(key)!==null)return {outcome:'already_requested',next:'已存在请求，请核对原评论与运行。'};
      localStorage.setItem(key,'pending');
      if(localStorage.getItem(key)!=='pending')stale();
      reserve({kind:'relay',source:'agent_relay',requestId:target.requestKey,agentId:target.agent.id});
      const result=await worker('boardAgentCommit',{...preview.prepared,_boardProfile:preview.scope.route._boardProfile},callId);
      const post=await worker('verifiedMutationScope',{...preview.checked.proof,_boardProfile:preview.scope.route._boardProfile},callId);
      if(['workspaceId','issueId','identifier','referenceHash','profile','expectedAccount','role','revision','status'].some(k=>post[k]!==preview.checked.proof[k])||await focusedSession()!==session)stale();
      if(['queued','comment_verified'].includes(result.outcome) && (result.issueId!==preview.scope.route.issueId||result.workspaceId!==preview.scope.route.workspaceId||
        result.identifier!==preview.scope.issue.identifier||result.requestKey!==target.requestKey||!result.commentId))stale();
      if(result.outcome==='blocked')localStorage.removeItem(key);
      else localStorage.setItem(key,result.outcome);
      return result;
    });
  }
  const cards=new Map();
  async function conflictCard(model,scope,session,service,callId){
    const from=service.conflict(scope.route,session,scope.accountId),to=scope.route;
    if(!from||![from.identifier,to.identifier].every(id=>/^[a-z][a-z0-9]*-\d+$/i.test(id)))stale();
    const mayMove=model.allowedActions.includes('preview_move');
    const button=(id,text)=>'<button data-ghost-action="'+id+'" data-ghost-pending-label="正在核对">'+text+'</button>';
    for(const [id,c] of cards)if(c.until<=Date.now())cards.delete(id);
    cards.set(callId,{from,to,session,scope,service,mayMove,revision:model.conversationBinding.revision,until:Date.now()+120000});
    await host.send({type:'card-update',callId,v:2,height:166,html:'<div>当前对话已绑定 '+from.identifier+'。'+to.identifier+
      ' 只读，建议新开对话。可在看板复制普通引用。</div>'+button('keep','保持 '+from.identifier)+button('discard','放弃本次 '+to.identifier)+
      (mayMove?button('move','确认转移到 '+to.identifier):'<div>请先核对原单写入或转移结果。</div>')});
  }
  async function cardAction(msg){
    const {callId,actionId,sessionId,clickId}=msg,c=cards.get(callId);
    const ack=status=>clickId&&host.send({type:'card-action-ack',clickId,status});
    if(!c||!msg.userActionToken||sessionId!==c.session||!['keep','discard','move'].includes(actionId)||c.until<=Date.now())return ack('rejected');
    cards.delete(callId);await ack('accepted');
    const {from,to,scope,service}=c;
    let unlock;
    let html='已保留 '+from.identifier+'，未承接 '+to.identifier+'。';
    try{
      if(actionId==='move'){
        if(!c.mayMove||await focusedSession()!==sessionId)stale();
        unlock=service.beginMove(from,to,sessionId);
        const accountId=scope.accountId;
        const source=await liveBinding(from,sessionId,accountId,callId,unlock);
        const query={workspace:to.workspaceId,instance:scope.identity.instance,issue:to.identifier,referenceHash:to.referenceHash};
        const verify=async()=>{
          const latest=await locate(query,callId);
          if(latest.snapshot!==scope.snapshot||source.version!==from.handoffVersion||
            (await liveBinding(from,sessionId,accountId,callId,unlock)).stamp!==source.stamp||c.until<=Date.now()||await focusedSession()!==sessionId)stale();
        };
        await verify();
        const answer=await host.confirm({body:safeTarget(source.proof,sessionId)+'\n停止此单的写入资格，转移到 '+to.identifier+'？仅调整本机承接，不派单、不改工单。',confirmText:'确认转移到 '+to.identifier,cancelText:'保留原关联'});
        if(answer?.ok&&answer.confirmed===true){
          if((await service.inspectAgent(to,accountId)).outcome!=='available')stale();
          await service.moveConversation(from,to,{accountId,sessionId,revision:from.handoffVersion,targetRevision:c.revision,verify,reservation:unlock});
          html='当前对话已转移到 '+to.identifier+'。原工单仅可读取。';
        }
      }
    }catch{html='未能确认转移，请只读核对两张工单的承接归属。';}finally{unlock?.();}
    await host.send({type:'card-update',callId,v:2,height:86,html});await ack('done');
  }
  return async function handle(tool,args,context,callId) {
    if(tool==='card-action')return cardAction(args);
    if(tool==='preview_cindy_dispatch'&&args.targetKind==='agent')invalid('TARGET_UNAVAILABLE','智能体复核必须在当前已核验的承接对话中单独预览并确认。');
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
    const binding=classification(record,session);
    const model=service.project(scope.route,record,session,scope.accountId);
    const result={...scope.identity,...model,issue:scope.issue,binding:model.conversationBinding.state==='conflict'?'conflict':binding,next:model.blockingReason||guidance[binding],cindy:projectState(record)};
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
    if (!preview || !model.allowedActions.includes('dispatch')) return result;
    const target=await destination(service,args,scope);
    if (target.choice) return target.choice;
    if (await worker('dispatchAccount',scoped(scope.route._boardProfile),callId)!==scope.accountId) stale();
    for (const [key,item] of drafts) if (item.until<=Date.now()) drafts.delete(key);
    if (drafts.size>=64) drafts.delete(drafts.keys().next().value);
    const previewId=crypto.randomUUID();
    drafts.set(previewId,{session,query:args,scope,target,until:Date.now()+180000});
    return {...result,outcome:'preview',previewId,expiresInSeconds:180,target:{name:target.name,kind:target.kind,targetRef:target.targetRef},
      descriptionChars:scope.signal.description.length,effect:'发送工单标题及描述，不自动发评论或改状态。请核对后在 Cindy 确认。'};
  };
}
