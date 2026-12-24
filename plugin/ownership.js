// Single durable authority for conversation membership. All writes run under the
// same Web Lock. One replacement publishes both sides of a move and its audit.
function createOwnership(storage,fail) {
  const slot='multica-bridge.ownership',schemaVersion=1;
  const bad=()=>fail('CINDY_CLAIM_STORAGE_FAILED','承接协议或历史证据不完整。请只读核对原对话和工单，不要重派或清理记录。');
  const id=x=>typeof x==='string'&&/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(x);
  const identity=j=>({account:j.accountId,instance:j._boardProfile||'',workspaceId:j.workspaceId,issueId:j.issueId,identifier:j.identifier,referenceHash:j.referenceHash});
  const key=j=>JSON.stringify([j.accountId,j._boardProfile||'',j.workspaceId,j.issueId]);
  const same=(a,b)=>a.workspaceId===b.workspaceId&&a.issueId===b.issueId;
  function validate(db){
    if(db?.schemaVersion!==schemaVersion||!Number.isSafeInteger(db.generation)||!Array.isArray(db.rows)||!Array.isArray(db.events))bad();
    const sessions=new Set(),issues=new Set(),lastByKey=new Map();
    for(const e of db.events){
      if(!e?.key||!e.requestId||!e.source||!e.actor||!e.issueIdentity||!e.event||!id(e.revision)||
        e.previous!==lastByKey.get(e.key)?.revision||!Number.isSafeInteger(e.at))bad();
      if(e.operation&&(e.operation.revision!==e.revision||e.operation.sessionId!==e.sessionId||
        JSON.stringify(e.operation.issueIdentity)!==JSON.stringify(e.issueIdentity)))bad();
      lastByKey.set(e.key,e);
    }
    if(lastByKey.size!==db.rows.length)bad();
    for(const j of db.rows){
      if(!j||!id(j.workspaceId)||!id(j.issueId)||!j.accountId||typeof j.accountId!=='string'||!id(j.handoffVersion)||
        !/^[a-z][a-z0-9]*-\d+$/i.test(j.identifier||'')||!/^[a-f0-9]{64}$/.test(j.referenceHash||'')||!j.bindingView||
        j.mode!=='conversation'||j.watch!==false||j.taskId!==undefined||j.executionId!==undefined||issues.has(key(j)))bad();
      issues.add(key(j));
      if(j.outcome==='released'){
        if(j.handoffSessionId||j.pendingTransfer||j.unresolvedWrite||!['revoked','transferred'].includes(j.lifecycle))bad();
      }else{
        if(j.outcome!=='handoff_bound'||typeof j.handoffSessionId!=='string'||!j.handoffSessionId.trim()||sessions.has(j.handoffSessionId))bad();
        sessions.add(j.handoffSessionId);
      }
      const p=j.pendingTransfer;
      if(p&&(!Number.isSafeInteger(p.expiresAt)||p.sourceVersion!==j.handoffVersion||p.referenceHash!==j.referenceHash||!/^[a-f0-9]{32}$/.test(p.token)))bad();
      for(const op of [j.run,j.writeback,j.statusUpdate,j.unresolvedWrite]){
        if(op&&(JSON.stringify(op.issueIdentity)!==JSON.stringify(identity(j))||op.revision!==j.handoffVersion||
          op.sessionId!==j.handoffSessionId||!op.actor||!op.requestId||!op.source))bad();
      }
      const last=lastByKey.get(key(j));
      if(!last||last.revision!==j.handoffVersion||last.sessionId!==j.handoffSessionId||last.pending!==!!j.unresolvedWrite||
        JSON.stringify(last.issueIdentity)!==JSON.stringify(identity(j)))bad();
    }
    return db;
  }
  function read(){
    try{
      const raw=storage.getItem(slot);
      return raw==null?{schemaVersion,generation:0,rows:[],events:[]}:validate(JSON.parse(raw));
    }catch{bad();}
  }
  function get(route,db=read()){
    const rows=db.rows.filter(j=>same(j,route));
    const j=rows.find(j=>key(j)===key(route))||(rows.length===1?rows[0]:undefined);
    if(rows.length&&!j||j&&((route.accountId&&j.accountId!==route.accountId)||(route._boardProfile||'')!==(j._boardProfile||'')||
       (route.referenceHash&&route.referenceHash!==j.referenceHash)||(route.identifier&&route.identifier!==j.identifier)))bad();
    return j;
  }
  function store(changes){
    const db=read();
    for(const {job,event,operation} of changes){
      const prev=get(job,db);
      if(prev&&prev.handoffVersion!==job.handoffVersion&&prev.handoffVersion!==job.handoffSourceVersion)bad();
      db.rows=db.rows.filter(x=>key(x)!==key(job));db.rows.push(job);
      db.events.push({key:key(job),event,at:Date.now(),issueIdentity:identity(job),revision:job.handoffVersion,
        sessionId:job.handoffSessionId,viewId:job.bindingView,previous:prev?.handoffVersion,pending:!!job.unresolvedWrite,
        actor:operation?.actor||job.accountId,source:operation?.source||'cindy',requestId:operation?.requestId||crypto.randomUUID(),operation});
    }
    db.generation++;
    const raw=JSON.stringify(validate(db));storage.setItem(slot,raw);
    if(storage.getItem(slot)!==raw)bad();
  }
  function conflict(route,sessionId,accountId){
    if(!sessionId)return;
    const other=read().rows.find(j=>j.handoffSessionId===sessionId&&!same(j,route));
    if(other&&(other.accountId!==accountId||(other._boardProfile||'')!==(route._boardProfile||'')||other.workspaceId!==route.workspaceId))
      fail('CINDY_SESSION_CONFLICT','当前对话已关联其他范围的工单。请另开对话，当前仅可读取。');
    return other;
  }
  function project(route,record,sessionId,accountId){
    const j=get({...route,accountId}),other=conflict(route,sessionId,accountId);
    if(j?.handoffSessionId!==record.handoffSessionId||j?.handoffVersion&&j.handoffSessionId&&j.handoffVersion!==record.handoffVersion)bad();
    const owner=j?.handoffSessionId,here=owner&&owner===sessionId;
    const task=!owner&&record.outcome!=='available';
    const uncertain=j?.unresolvedWrite||['delivery_uncertain','writeback_unconfirmed','existing_receipt','task_submit_unconfirmed','outside_workspace','legacy_group_read_only'].includes(record.outcome);
    const pending=j?.pendingTransfer?.expiresAt>Date.now();
    const state=uncertain?'uncertain':pending?'transfer_pending':owner?(here?'bound_current':other?'conflict':sessionId?'bound_other_session':'uncertain'):
      other?'conflict':j?.lifecycle||'unbound';
    const actions=['read','copy_reference'];
    let blockingReason=null;
    if(state==='uncertain'){
      blockingReason='归属或写入回执未核实，请只读核对，不要重复提交。';
      if(owner&&!sessionId&&!uncertain&&!pending)actions.push('copy_continue');
    }
    else if(pending){blockingReason='转移中，暂停写入。';if(here)actions.push('cancel_transfer');}
    else if(here)actions.push('continue_current','preview_relay','preview_writeback','preview_status','preview_edit','transfer','revoke');
    else if(owner){
      actions.push('view_binding');
      if(other){
        blockingReason='当前对话已绑定 '+other.identifier+'，'+route.identifier+' 已由另一对话承接。可打开已关联对话核对。';
        actions.push('keep','discard');
      }
      else{
        blockingReason='已由另一对话承接，此处只读。转到当前对话需要单独确认。';
        actions.push('transfer_here');
      }
    }
    else if(task)blockingReason='仅有派发记录，请核对任务回执。';
    else if(other){
      blockingReason='当前对话已绑定 '+other.identifier+'，'+route.identifier+' 只读。建议另开对话承接。';
      actions.push('keep','discard');
      if(!other.unresolvedWrite&&!(other.pendingTransfer?.expiresAt>Date.now()))actions.push('preview_move');
    }else{if(sessionId)actions.push('bind');actions.push('associate','dispatch');}
    const taskState=!task?'none':uncertain?'uncertain':record.completedEvidence||record.executionOutcome==='completed'?'task_completed':
      record.executionOutcome==='running'||record.deliveryStatus==='running'?'task_running':record.outcome==='submitted'?'task_submitted':'task_pending';
    return {schemaVersion,issueIdentity:identity({...route,accountId}),conversationBinding:{state,sessionId:owner,revision:j?.handoffVersion||null,
      viewId:j?.bindingView,currentIssue:other?.identifier,currentRevision:other?.handoffVersion},
      taskView:{sessionId:sessionId||null,mode:!sessionId?'unknown':here?'follow':other?'conflict':'browse',
        activeIssue:other?identity(other):here?identity(j):null,bindingRevision:other?.handoffVersion||(here?j.handoffVersion:null)},
      taskDelivery:task?{state:taskState,mode:record.mode,requestKey:record.requestKey,taskId:record.taskId,executionId:record.executionId,source:record.source}:{state:'none'},
      run:j?.run||{state:'none'},writeback:j?.writeback||{state:'none'},statusUpdate:j?.statusUpdate||{state:'none'},allowedActions:actions,blockingReason};
  }
  // Picker rows use opaque scope hashes. They never grant permission, even on a match.
  async function referenceProjection(items,sessionId,projectBinding=project){
    const rows=read().rows.filter(j=>j.handoffSessionId);
    const candidates=await Promise.all(rows.map(async j=>{
      const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify(['ownership',j._boardProfile||'',j.accountId,j.workspaceId,j.issueId])));
      return [Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,'0')).join(''),j];
    }));
    const index=new Map(candidates);
    return items.map(item=>{
      const match=index.get(item.scopeHash);
      const state=match&&match.referenceHash===item.referenceHash&&match.identifier===item.identifier?
        projectBinding(match,match,sessionId,match.accountId).conversationBinding.state:'reference_only';
      return {...item,ownership:{schemaVersion,state,allowedActions:['read','copy_reference']}};
    });
  }
  // Only the digest crosses the worker boundary. Include both the foreground
  // binding and the browsed rows, even when they are not the same issue.
  function readStamp(sessionId,workspaceId,issueId){
    const {rows}=read();
    const stamp=j=>[identity(j),j.handoffVersion,j.lifecycle||'active',!!j.pendingTransfer,!!j.unresolvedWrite];
    const current=sessionId&&rows.find(j=>j.handoffSessionId===sessionId);
    const targets=rows.filter(j=>(!workspaceId||j.workspaceId===workspaceId)&&(!issueId||j.issueId===issueId));
    return [schemaVersion,sessionId||null,current?stamp(current):null,targets.map(stamp)];
  }
  return {read,get,store,identity,project,conflict,referenceProjection,readStamp,bad};
}
if(typeof module!=='undefined')module.exports={createOwnership};
