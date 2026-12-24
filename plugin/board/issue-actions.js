const IssueActions = (() => {
  const reasons=Object.freeze({
    REVIEW_WRITE:'原工单可能已有结果或回写尚未结束。请查看评论，未弄清前保留原派单。',
    REVIEW_FINAL:'已有完成或待回写证据。请在原工单核实结果，不能放弃重派。',
    REVIEW_RECEIPT:'未取得原执行的可靠终态。投递取消不能证明执行已停止，请在原电脑检查任务状态。',
    REVIEW_IDENTITY:'无法核对原账号、目标或执行。请切回原账号及工作区，保留原记录。',
    REVIEW_MESSAGE:'原执行与中断消息无法对应。请检查原任务是否已归档，恢复访问后再核对。',
    REVIEW_HISTORY:'无法完整读取原对话。请核对账号、历史读取权限和归档状态，无需在对话内输入命令。',
    REVIEW_COMMENTS:'未能完整读取原工单评论。请在 Multica 核对工单是否可访问及评论权限。',
    REVIEW_UNCERTAIN:'旧记录仍有未排除的异常。请保留原派单，复制诊断摘要反馈。',
    REVIEW_TIMEOUT:'核对超时，未发送或写回。请检查网络和 Cindy 连接后重试。',
    CINDY_REVIEW_BLOCKED:'原回执发生变化或核对已过期。请返回当前工单，重新核对状态。',
    CINDY_DELEGATION_TARGET_CONFLICT:'原任务、目标或执行不匹配。请保留原记录，不要另发。',
    MULTICA_ACCOUNT_CHANGED:'请切回派单时的账号和团队。',
    MULTICA_WORKSPACE_DENIED:'当前工作区无访问权限，请核对工作区成员身份。',
    MULTICA_VIEW_CHANGED:'看板已切换，请在原工作区打开原工单。',
  });
  const reviewReason=code=>typeof code==='string' && Object.hasOwn(reasons,code)?code:'REVIEW_UNCERTAIN';
  const partialProject=r=>r.mode==='project' && r.outcome==='reply_unavailable' && r.resultEvidence==='partial' &&
    ['cancelled','interrupted','failed'].includes(r.executionOutcome);
  function timedRead(promise){
    let timer;
    const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Object.assign(Error(),{code:'REVIEW_TIMEOUT'})),20000);});
    return Promise.race([promise,timeout]).finally(()=>clearTimeout(timer));
  }
  function diagnostic(result) {
    const safe=(value,allowed)=>allowed.includes(value)?value:'未知';
    const outcome=safe(result.outcome,['pending','submitted','delivery_uncertain','task_submit_unconfirmed','reply_unavailable','writeback_unconfirmed','ended_without_result','outside_workspace','existing_receipt','written_and_verified']);
    const execution=safe(result.executionOutcome,['cancelled','failed','interrupted','completed']);
    const evidence=safe(result.resultEvidence,['missing','partial','final']);
    const write=result.writeEvidence==='verified'||outcome==='written_and_verified'?'已核实':result.writeStarted===true?'已尝试':result.writeEvidence==='not_started'?'未开始':'未知';
    const version=typeof result.pluginVersion==='string' && /^[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}$/.test(result.pluginVersion)?result.pluginVersion:'未知';
    return ['Multica 看板 '+version,
      '目标类型 '+safe(result.mode,['project','isolated','partner','task']),
      '核对状态 '+outcome,'终止回执 '+execution,
      '输出证据 '+(result.legacyUncertain===true && evidence==='未知'?'旧记录待核对':evidence),
      '回写证据 '+write,'可重选 '+(result.canReassign===true?'是':result.reviewBlock?'否':result.partialReview===true?'需核对并放弃部分结果':result.canReassign===false?'否':'未知'),
      '核对原因 '+(result.reviewBlock?reviewReason(result.reviewBlock):result.legacyUncertain===true?'旧记录需复核':'未报告')].join('\n');
  }
  async function copySummary(result,preview,note) {
    const summary=diagnostic(result);
    preview.value=summary;
    const select=()=>{preview.focus({preventScroll:true});preview.select();};
    const copied=()=>{note.textContent='摘要已复制，尚未提交。';};
    // Keep the selection operation in the click stack. Never read the clipboard.
    select();
    try {
      if(document.activeElement===preview && preview.selectionStart===0 && preview.selectionEnd===summary.length &&
         document.execCommand?.('copy')===true){copied();return;}
    } catch { /* Try the asynchronous API before yielding the user gesture. */ }
    try {
      const write=navigator.clipboard?.writeText(summary);
      if(!write || typeof write.then!=='function')throw Error();
      await write;copied();
    } catch {select();note.textContent='当前环境未允许自动复制。已选中摘要，请按 Ctrl+C 复制。';}
  }
  const stateFlights = new Map();
  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  function detailOperation(container, className, title, steps, initial) {
    const section = node('details', '', 'claim-box detail-operation ' + className);
    section.name = 'issue-operation';
    const summary = node('summary');
    const badge = node('span', initial, 'claim-badge');
    badge.setAttribute('aria-live', 'polite');
    summary.append(node('span', title), badge);
    const form = node('div', '', 'operation-form');
    const note = node('p', '', 'operation-note');
    note.setAttribute('role', 'status');
    section.append(summary, node('p', steps, 'operation-steps'), form, note);
    container.append(section);

    function report(state, message = '', tone = '') {
      badge.textContent = state;
      badge.dataset.tone = tone;
      note.textContent = message;
    }
    function button(label, action) {
      const control = node('button', label, 'more-action');
      control.type = 'button';
      control.onclick = action;
      return control;
    }
    // Closing a panel invalidates reads and previews. A submitted confirmation
    // still owns its receipt until the detail is disposed.
    let generation = 0, busy = false, confirming = false;
    async function perform(label, request, apply, failure, commit = false) {
      if (busy || !section.open || !section.isConnected || document.hidden) return;
      const version = ++generation;
      const trigger = document.activeElement;
      busy = true;
      confirming = commit;
      form.inert = true;
      report(label);
      try {
        const result = await request();
        if (version === generation && (commit || section.open)) apply(result);
      } catch {
        if (version === generation) report(commit ? '未确认' : '操作失败', failure, 'warning');
      } finally {
        if (version === generation) {
          form.inert = false;
          busy = confirming = false;
          if (form.contains(trigger) && section.open && !document.hidden && document.activeElement === document.body) {
            const next = trigger.closest('[hidden]') ? form.querySelector(':is(select,button,input):not([hidden]):not([hidden] *)') : trigger;
            (next || summary).focus();
          }
        }
      }
    }
    function lifecycle(cancel) {
      function reset() {
        if (confirming) return;
        generation++;
        form.inert = false;
        if (busy) report(initial);
        cancel(busy);
        busy = false;
      }
      section.ontoggle = () => { if (!section.open) reset(); };
      const visibility = () => { if (document.hidden) reset(); };
      document.addEventListener('visibilitychange', visibility);
      return () => {
        generation++;
        section.ontoggle = null;
        document.removeEventListener('visibilitychange', visibility);
        cancel(busy && !confirming);
      };
    }
    return {node, form, report, button, perform, lifecycle};
  }

  function readState(route, fresh = false) {
    const key = JSON.stringify([BoardBridge.currentView?.(),route.workspaceId,route.issueId,route.referenceHash,fresh]);
    if (stateFlights.has(key)) return stateFlights.get(key);
    const flight = BoardBridge.read('boardClaimState', {...route,fresh})
      .then(result => ({result}), error => ({error}))
      .finally(() => { if (stateFlights.get(key) === flight) stateFlights.delete(key); });
    stateFlights.set(key, flight);
    return flight;
  }

  function mount(container, workspace, issue, initialRead, fresh = false, dismiss) {
    const route = { workspaceId: workspace.id, issueId: issue.id, ...(typeof issue.referenceHash==='string'?{referenceHash:issue.referenceHash}: {}) };
    let active = true;
    let detailId=BoardBridge.openOwnershipDetail?.(issue.id);
    const visibility=()=>{
      if(document.hidden){
        BoardBridge.closeOwnershipDetail?.(detailId);detailId=null;
        if(operation){
          operation=null;
          ++revision;
          checking=false;
          showError({code:'MULTICA_VIEW_CHANGED'});
          pending(false);
        }
      }
      else if(active&&!detailId)detailId=BoardBridge.openOwnershipDetail?.(issue.id);
    };
    document.addEventListener?.('visibilitychange',visibility);
    let poll;
    let closeGroup;
    let pickerCancel;
    let revision = 0;
    let checking=false;
    const links = node('div', '', 'open-issue');
    function updateLinks(issue) {
      links.replaceChildren();
      if (/^https?:\/\//.test(workspace.issuePrefix || '')) {
        const url = workspace.issuePrefix + encodeURIComponent(issue.id.toLowerCase());
        const web = node('a', issue.desktopAvailable ? '网页版 ↗' : '在网页版打开 ↗', 'original');
        web.href = url;
        if (issue.desktopAvailable) {
          const desktop = node('button', '在桌面版打开', 'more-action');
          desktop.type = 'button';
          const feedback = node('span', '', 'muted');
          feedback.setAttribute('role', 'status');
          desktop.onclick = async () => {
            desktop.disabled = true;
            try {
              const opened = await BoardBridge.act('openBoardIssue', { issueId: issue.id, workspaceId: workspace.id, expectedUrl:url });
              if (!active) return;
              if (opened.outcome === 'web_fallback') {
                feedback.textContent = '桌面版不可用，可在网页版查看。';
                web.href = opened.webUrl;
                web.click();
              } else feedback.textContent = '已请求桌面版打开此任务。';
            } catch (error) { if (active) feedback.textContent = error.message || '桌面版打开结果未确认，请刷新。'; }
            finally { if (active) desktop.disabled = false; }
          };
          links.append(desktop, web, feedback);
        } else links.append(web);
      }
    }
    updateLinks(issue);

    const section = node('section', '', 'claim-box ownership-card');
    const title = node('h3', 'Cindy 承接');
    const status = node('p', '正在查询承接状态…', 'claim-status');
    status.setAttribute('role', 'status');
    const actions = node('div', '', 'claim-controls');
    const heading=node('div','','claim-heading'),badge=node('span','读取中','claim-badge');
    const destination=node('strong','','claim-destination'),identity=node('span','','claim-identity');
    const current=node('span','','claim-current');
    const execution=node('span','','claim-execution');
    const facts=node('div','','claim-facts');
    function fact(label, value) {
      const pair=node('div');
      pair.append(node('small', label), value);
      facts.append(pair);
    }
    fact('目标对话', destination);
    fact('当前对话', current);
    fact('工单状态', identity);
    fact('执行状态', execution);
    const feedback=node('span','','claim-feedback');feedback.setAttribute('role','status');
    heading.append(title,badge);section.append(heading,facts,status,actions,feedback);
    let summary,operation=null,targets,targetsUntil=0,targetFlight;
    function pending(value,hint=''){
      section.setAttribute('aria-busy',String(value));
      for(const b of actions.querySelectorAll?.('button')||[])b.disabled=value;
      feedback.textContent=hint;
    }
    function shortFeedback(message){
      clearTimeout(feedbackTimer);feedback.textContent=message;
      feedbackTimer=setTimeout(()=>{if(active)feedback.textContent='';},2500);
    }
    async function ownershipAction(method,result,action){
      if(!active||operation||checking||copying||document.hidden)return;
      const request=Symbol();
      operation=request;
      clearTimeout(feedbackTimer);
      const seq=revision,origin=detailId;
      const valid=()=>active&&revision===seq&&origin===detailId;
      const opening=method==='boardOpenBinding';
      pending(true,opening?'正在打开目标对话…':'正在核对并等待 Cindy 确认…');
      try{
        const response=await BoardBridge.act(method,{...route,referenceHash:result.referenceHash,sourceVersion:result.handoffVersion,
          identifier:result.identifier,bindingSession:result.conversationBinding?.sessionId,expectedRevision:result.conversationBinding?.revision,
          expectedSession:result.taskView?.sessionId,currentRevision:result.taskView?.bindingRevision,
          expectedEpoch:result.ownershipEpoch,detailId:origin,action});
        if(!valid())return;
        switch(response.outcome){
          case 'released':
          case 'cancelled_transfer':
          case 'handoff_bound':
            await load(true);
            break;
          case 'unsupported':
            show({...result,canOpen:false});
            shortFeedback('宿主无法聚焦，可复制继续指令。');
            break;
          case 'requested': shortFeedback('已请求打开目标对话。'); break;
          case 'current': shortFeedback('已在当前对话。'); break;
          case 'cancelled': shortFeedback('已取消，原关联未改变。'); break;
          default: throw Error('操作结果待核对。');
        }
      }catch(error){
        if(valid()){
          showError(error);
          status.textContent=({
            CINDY_TRANSFER_EXPIRED:'转移已失效，请重新查看承接状态。',
            CINDY_BINDING_MISMATCH:'对话或工单关联已变化，请重新核对。',
            CINDY_TARGET_MISSING:'无法核实目标对话，请重新核对。',
            CINDY_FOCUS_FAILED:'宿主未能打开目标对话，请重新核对。',
            CINDY_CONFIRM_UNAVAILABLE:'宿主未完成确认，请重新核对。'
          })[error.code]||(opening?'打开结果待核对，请重新查看承接状态。':'操作结果待核对，请重新查看承接状态。');
        }
      }finally{
        if(operation===request){
          operation=null;
          if(valid())pending(false,feedback.textContent);
        }
      }
    }
    container.append(section, links);
    const states = {
      confirmation_required:'原执行已结束。没有已确认的对话归属，不会自动回写。',
      outside_workspace: '无法确认此工作区的访问权限，请核对账号并刷新看板。',
      submitted: '已提交，正在等待回复。', pending: '已受理，等待执行结果。',
      task_submit_unconfirmed: '独立任务的提交尚未确认，可按原请求继续核对。',
      written_and_verified: '结果已写回当前任务的评论并读回确认。',
      ended_without_result: '本次执行已结束，没有可回写的完成结果。',
      delivery_uncertain: '尚未确认投递结果，正在核对原回执。',
      existing_receipt: '已有任务回执，请核对执行结果。',
      reply_unavailable: '执行已结束，宿主未提供最终回复标识。',
      writeback_unconfirmed: '回写尚未确认。可核对原回执再试。'
    };

    async function run(method, params) {
      if (!active) return;
      const version = ++revision;
      closeGroup?.(); closeGroup = null;
      clearTimeout(poll);
      status.textContent = method === 'boardClaim' ? '正在提交工单…' : '正在核对原请求…';
      actions.replaceChildren();
      stateFlights.delete(route.workspaceId + ':' + route.issueId);
      try {
        const result = await BoardBridge.act(method, {...params, confirmed:true});
        if (active && version === revision) show(result);
      } catch (error) {
        if (active && version === revision) showError(error);
      }
    }

    function addButton(text, fn, tone) {
      const button = node('button', text, 'claim-button');
      button.type = 'button';
      button.onclick = fn;
      if(tone)button.setAttribute('data-tone',tone);
      else if(text==='刷新关联'||text==='解除关联'||text==='刷新可用目标')button.setAttribute('data-tone','quiet');
      else if(['派发新任务','转移到其他对话','返回承接摘要'].includes(text))button.setAttribute('data-tone','secondary');
      actions.append(button);
      return button;
    }

    let copying=false,retryButton,manualField,preparedCopy,feedbackTimer;
    async function copyConversationTransfer(result) {
      if(copying||!active||checking||operation)return;
      copying=true;clearTimeout(feedbackTimer);pending(true,'准备复制…');
      const seq=revision,origin=detailId, valid=()=>active && seq===revision && origin===detailId && !document.hidden;
      const transfer=result.intent==='transfer';

      try {
        if(result.intent==='reference')preparedCopy={mode:'reference',text:'[Multica · '+workspace.slug+' · '+result.identifier+'] · ref:'+result.referenceHash};
        if(result.intent==='continue'){
          if(!/^[a-f0-9]{64}$/i.test(result.referenceHash||''))throw Object.assign(Error(),{code:'EMPTY'});
          const reference='[Multica · '+workspace.slug+' · '+result.identifier+'] · ref:'+result.referenceHash;
          preparedCopy={mode:'continue',text:reference+'\n请只读核对这张工单是否仍由当前对话承接。仅在归属一致时继续原有工作。'};
        }
        if(!preparedCopy || preparedCopy.expiresAt<=Date.now()){
          preparedCopy=await BoardBridge.act('prepareConversationTransfer',{
            ...route,referenceHash:result.referenceHash||issue.referenceHash,intent:result.intent,sourceVersion:result.handoffVersion,
            detailId,expectedEpoch:result.ownershipEpoch,expectedSession:result.taskView?.sessionId});
        }
        if(!valid()){preparedCopy=null;return;}
        const prepared=preparedCopy;
        if(prepared?.mode!==(result.intent==='reference'?'reference':transfer?'transfer':result.intent==='continue'?'continue':'associate_existing')||!prepared?.text?.trim()){
          preparedCopy=null;throw Object.assign(Error(),{code:'EMPTY'});
        }
        if(transfer){
          if(prepared.ownership?.conversationBinding?.state!=='transfer_pending')throw Error('无法读回转移预留。');
          show(prepared.ownership);preparedCopy=prepared;
        }
        const field=node('textarea'); field.value=prepared.text;field.readOnly=true;field.rows=4;
        field.setAttribute('aria-label','完整交接指令');
        if(field.style)field.style.cssText='position:fixed;left:-10000px;top:0';
        manualField?.remove();manualField=null;
        document.body.append(field);field.focus({preventScroll:true});field.select();
        let copied=false;
        try{copied=document.execCommand?.('copy')===true;}catch{}
        field.remove();
        if(!copied&&navigator.clipboard?.writeText){try{await navigator.clipboard.writeText(prepared.text);copied=true;}catch{}}
        if(!valid())return;
        if(copied){
          shortFeedback(result.intent==='reference'?'已复制普通引用，未更改承接。':transfer?'已复制切换指令，请在新对话发送。原关联未改变。':result.intent==='continue'?'已复制继续指令，未转移归属。':'已复制关联说明，请到已有 Cindy 对话发送。');
        }else{
          if(field.style)field.style.cssText='width:100%';
          actions.append(field);manualField=field;
          status.textContent='复制权限受限，已选中完整指令，请按 Ctrl+C。原关联未改变。';
          field.focus({preventScroll:true});field.select();
        }
      }catch(error){
        if(!valid())return;
        status.textContent=error.code==='EMPTY'?'未收到有效关联内容，请重新核对状态。':
          reasons[error.code] || (error.code==='CINDY_TRANSFER_UNAVAILABLE'?'承接已变化，请重新核对状态。':'读取关联失败，请检查工单权限与连接。');
        if(!retryButton)retryButton=addButton('重新核对状态',()=>load(true));
      }finally{copying=false;if(valid())pending(false,feedback.textContent==='准备复制…'?'':feedback.textContent);}
    }

    function addDiagnostic(result) {
      const details=node('details','', 'dispatch-diagnostic');
      const preview=node('textarea');preview.readOnly=true;preview.rows=10;
      preview.setAttribute('aria-label','可复制的脱敏摘要');
      const copy=node('button','复制摘要','more-action');copy.type='button';
      const note=node('p','仅含状态摘要。请核对后再自行分享。','muted');note.setAttribute('role','status');
      const link=node('a','在 GitHub 反馈问题 ↗','original');
      link.href='https://github.com/tangjialang/cindy-multica/issues/new/choose';link.target='_blank';link.rel='noopener noreferrer';
      details.ontoggle=()=>{if(details.open)preview.value=diagnostic(result);};
      copy.onclick=()=>copySummary(result,preview,note);
      details.append(node('summary','诊断信息'),preview,note,copy,link);actions.append(details);
    }

    function choose(info,previous) {
      title.textContent='派发新任务';badge.textContent='待确认';destination.textContent='';
      status.textContent = previous ? '原目标：'+(previous.targetName || previous.teammateName || (previous.mode==='isolated'?'独立任务':'原对话'))+'。请重新选择并确认派单。' : '';
      if (previous) info={...info,replacing:true};
      closeGroup?.();
      closeGroup = TargetPicker.mount(actions, workspace, [issue], info, (target, modelRoute, editPolicy) => {
        const params = { ...route, mode: target.kind };
        if (previous) {
          params.replaceExecutionId=previous.executionId;
          params.replaceRequestKey=previous.requestKey;
          if(previous.reviewToken){params.reviewToken=previous.reviewToken;params.abandonPartial=true;}
        }
        if (modelRoute) params.modelRoute = modelRoute;
        if (editPolicy?.status || editPolicy?.priority) params.editPolicy = editPolicy;
        if (target.kind === 'partner') params.teammateId = target.id;
        if (target.kind === 'project' || target.kind === 'task') params.targetId = target.id;
        return run('boardClaim', params);
      });
      const returnText=previous?'取消重新选择':'返回承接摘要';
      pickerCancel=()=>{++revision;pickerCancel=null;closeGroup?.();closeGroup=null;show(previous||summary);};
      addButton(returnText,pickerCancel);
      addButton('刷新可用目标',()=>openPicker(previous,true));
      const onEscape=event=>{if(event.key==='Escape'&&active){event.preventDefault();pickerCancel?.();}};
      document.addEventListener?.('keydown',onEscape);
      const priorClose=closeGroup;
      closeGroup=()=>{document.removeEventListener?.('keydown',onEscape);priorClose?.();};
    }

    async function reviewPartial(previous){
      if(!active||checking)return;
      checking=true;
      const seq=++revision;clearTimeout(poll);actions.replaceChildren();
      status.textContent='正在核对原执行、对话及工单评论…';
      try {
        const reviewed=await timedRead(BoardBridge.read('boardClaimState',{...route,readNonce:crypto.randomUUID(),reviewPartial:true,expectedKey:previous.requestKey,executionId:previous.executionId}));
        if(!active || seq!==revision)return;
        if(!reviewed.reviewToken)throw Error('请重新核对原回执。');
        status.textContent='已核实原执行停止，未查到完成或回写记录。无需在对话中输入命令。请检查已有工作及原工单评论，无法确认时保留原派单。放弃不会撤销已有工作。';
        const check=node('input');check.type='checkbox';
        const label=node('label');label.append(check,node('span','我已核对原对话和工单，确认无待回写或已写回结果。'));
        actions.append(label);
        const abandon=addButton('放弃未完成结果并重新选择',()=>{
          if(active && seq===revision && check.checked)openPicker(reviewed,true);
        });
        abandon.disabled=true;check.onchange=()=>{abandon.disabled=!check.checked;};
        addButton('保留原派单',()=>load(true));
      }catch(e){if(active && seq===revision)showError(e,previous);}
      finally{if(seq===revision)checking=false;}
    }

    async function openPicker(previous,refresh=false) {
      if(!active||copying||checking||pickerCancel&& !closeGroup)return;
      clearTimeout(poll);clearTimeout(feedbackTimer);
      const version=++revision;
      closeGroup?.();closeGroup=null;
      actions.replaceChildren();title.textContent='派发新任务';badge.textContent='读取中';
      status.textContent='正在读取可用目标…';
      pickerCancel=()=>{++revision;pickerCancel=null;show(previous||summary);};
      addButton('返回承接摘要',pickerCancel);
      const escape=e=>{if(e.key==='Escape'&&version===revision)pickerCancel?.();};
      document.addEventListener?.('keydown',escape);
      try {
        if(refresh||!targets||targetsUntil<=Date.now()){
          targetFlight??=BoardBridge.read('boardDestinations',{workspaceId:workspace.id,progressive:true,fresh:refresh})
            .then(info=>{targets=info;targetsUntil=Date.now()+10000;}).finally(()=>{targetFlight=null;});
          await targetFlight;
        }
        if(active&&version===revision)choose(targets,previous);
      }catch{if(active&&version===revision){badge.textContent='未读取';status.textContent='无法读取可用目标，请返回后重试。';}}
      finally{document.removeEventListener?.('keydown',escape);}
    }

    function show(result) {
      renderClaim(result);
      const state = result.conversationBinding?.state;
      const phase = result.run?.state && result.run.state !== 'none' ? result.run.state :
        result.executionOutcome || result.deliveryStatus || result.taskDelivery?.state;
      const phases = {running:'运行中', in_progress:'运行中', task_running:'运行中', pending:'等待执行',
        task_pending:'等待执行', queued:'已排队', submitted:'已提交', task_submitted:'已提交',
        task_completed:'已完成', completed:'已完成', verified:'已核验', failed:'失败',
        cancelled:'已取消', interrupted:'已中断', none:'暂无运行'};
      execution.textContent = phases[phase] || (!phase && ['available','handoff_bound'].includes(result.outcome) ? '暂无运行' : '待核对');
      if (!destination.textContent) destination.textContent = badge.textContent === '未关联' ? '未选择' : '待核对';
      if (state === 'conflict' || state === 'uncertain' || result.unresolvedWrite || state === 'unknown') {
        badge.textContent = state === 'conflict' ? '关联冲突' : '待核对';
        if(!result.conversationBinding?.sessionId)destination.textContent = state==='conflict'?'此单未关联':'待核对';
        if(result.unresolvedWrite)execution.textContent = '待核对';
        status.textContent = state === 'conflict' && result.allowedActions?.includes('preview_move')
          ? '当前对话已绑定 '+result.conversationBinding.currentIssue+'。确认转移前，'+result.identifier+' 只读。'
          : result.blockingReason || (state === 'conflict' ? '当前对话已关联其他工单。' : '归属尚未核实，请刷新关联。');
        if (!actions.children.length || !result.blockingReason || state === 'unknown') {
          actions.replaceChildren();
          addButton('刷新关联',()=>load(true));
        }
      }
      const warning = ['关联冲突','待核对','待转移','转移中','归属待核对','执行待核对'].includes(badge.textContent);
      badge.setAttribute('data-tone', warning ? 'warning' : badge.textContent === '当前对话' ? 'success' : '');
    }

    function renderClaim(result) {
      summary=result;pickerCancel=null;title.textContent='Cindy 承接';
      section.setAttribute('data-state',result.outcome);
      identity.textContent=result.issueStatus || issue.statusName || issue.status || '待核对';
      badge.textContent='待核对';destination.textContent='';feedback.textContent='';
      preparedCopy=retryButton=manualField=null;
      clearTimeout(poll);
      actions.replaceChildren();
      const model=result.conversationBinding,allowed=result.allowedActions||[];
      const boundSession=!!model?.sessionId&&model.sessionId===result.handoffSessionId;
      if(boundSession){
        const label=String(result.handoffSessionName||'').replace(/\[Multica[^\]]*\]|ref:[a-f0-9]+/ig,'').trim();
        destination.textContent=(!label||/\b[a-z][a-z0-9]*-\d+\b/i.test(label))?'Cindy 承接对话':label;
      }
      const view=result.schemaVersion===1&&model&&result.taskView;
      current.textContent='待核对';
      if(view?.sessionId){
        if(view.mode==='follow'&&boundSession&&model.sessionId===view.sessionId)current.textContent=destination.textContent;
        if(view.mode==='conflict'&&view.activeIssue?.identifier)current.textContent='已关联 '+view.activeIssue.identifier;
        if(view.mode==='browse'&&view.activeIssue===null)current.textContent='尚未关联工单';
      }
      const viewBinding=()=>{
        if(allowed.includes('view_binding')&&result.canOpen)addButton('打开已关联对话',()=>ownershipAction('boardOpenBinding',result),'secondary');
        else if(allowed.includes('view_binding')||allowed.includes('copy_continue'))addButton('复制继续指令',()=>copyConversationTransfer({...result,intent:'continue'}),'secondary');
      };
      if(model&&result.schemaVersion!==1){status.textContent='承接协议待核对。';addButton('刷新关联',()=>load(true));return;}
      if(['conflict','uncertain'].includes(model?.state)||model?.state==='transfer_pending'&&!allowed.includes('cancel_transfer')){
        badge.textContent=model.state==='conflict'?'其他工单':model.state==='transfer_pending'?'转移中':'待核对';
        status.textContent=result.blockingReason;
        if(allowed.includes('preview_move'))addButton('转移当前对话到此工单',()=>ownershipAction('boardTransferHere',result,'preview_move'));
        if(boundSession)viewBinding();
        if(allowed.includes('keep'))addButton('保持 '+model.currentIssue,()=>shortFeedback('已保留 '+model.currentIssue+'，本单只读。'),'secondary');
        if(allowed.includes('discard'))addButton('放弃本次 '+result.identifier,()=>dismiss?dismiss():shortFeedback('已放弃本次引用，原关联未改变。'),'secondary');
        if(model.state==='conflict'&&allowed.includes('copy_reference'))addButton('复制普通引用',()=>copyConversationTransfer({...result,intent:'reference'}),'quiet');
        addButton('刷新关联',()=>load(true));return;
      }
      if((result.outcome==='available'||result.handoffSessionId)&&(!model||result.schemaVersion!==1)){
        badge.textContent='待核对';status.textContent='缺少可信承接协议，无法操作。';addButton('刷新关联',()=>load(true));return;
      }
      if (allowed.includes('associate')&&allowed.includes('dispatch')) {
        badge.textContent='未关联';status.textContent='当前未关联 Cindy 对话。可在当前对话承接，或关联已有成果。';
        if(allowed.includes('bind'))addButton('在当前对话承接',()=>ownershipAction('boardBindCurrent',result));
        addButton('关联已有对话',()=>copyConversationTransfer({referenceHash:result.referenceHash||issue.referenceHash,intent:'associate'}),'secondary');
        addButton('派发新任务',()=>openPicker(null,false));
        addButton('刷新关联',()=>load(true));
        return;
      }
      if(boundSession){
        const other=model.state==='bound_other_session',here=model.state==='bound_current'||allowed.includes('cancel_transfer');
        badge.textContent=result.unresolvedWrite?'写入待核对':result.transferPending?'待转移':other?'其他对话':here?'当前对话':'归属待核对';
        status.textContent=result.unresolvedWrite?'可能已写入错误工单，请只读核对状态及评论，勿重复提交。':result.transferPending?'转移期间暂停写入。':other?'已由另一对话承接，此处只读。':here?'仅当前对话可申请写入。':'无法核实当前对话，请先打开原对话。';
        if(!result.unresolvedWrite && (here||other)){
          if(allowed.includes('transfer_here'))addButton('转到当前对话',()=>ownershipAction('boardTransferHere',result,'transfer_here'));
          if(other)viewBinding();
          if(allowed.includes('continue_current'))addButton('继续当前对话',()=>ownershipAction('boardOpenBinding',result));
          if(result.transferPending){if(allowed.includes('cancel_transfer'))addButton('取消转移',()=>ownershipAction('boardCancelTransfer',result));}
          else {
            if(allowed.includes('transfer'))addButton('转移到其他对话',()=>copyConversationTransfer({...result,intent:'transfer'}));
            if(allowed.includes('revoke'))addButton('解除关联',()=>ownershipAction('boardRevokeBinding',result));
          }
        }
        addButton('刷新关联',()=>load(true));return;
      }
      const who = result.mode === 'isolated' ? (result.taskId ? '独立任务「Multica · ' + issue.identifier + '」 · ' : '独立任务 · ')
        : result.targetName || result.teammateName ? (result.targetName || result.teammateName) + ' · ' : '';
      const queued = result.outcome === 'pending' && ['queued','pending'].includes(result.deliveryStatus);
      badge.textContent=queued?'已排队':result.outcome==='written_and_verified'?'已读回':'执行待核对';
      destination.textContent=who;
      status.textContent=states[result.outcome]||'无法核实执行回执，请只读核对。';
      if (result.executionOutcome) {
        const ended = { failed: '失败', cancelled: '已取消', interrupted: '已中断' };
        if (ended[result.executionOutcome]) status.textContent += '（' + ended[result.executionOutcome] + '）';
      }
      if (result.errorCode === 'MULTICA_ACCOUNT_CHANGED') status.textContent += ' 请切回承接时的 Multica 账号。';
      if (result.outcome === 'outside_workspace' || ['MULTICA_ACCOUNT_CHANGED','MULTICA_PROFILE_REQUIRED','MULTICA_WORKSPACE_DENIED'].includes(result.errorCode)) {
        addButton('返回看板核对团队实例', () => CliSetup.reviewProfile());
      }
      if (result.errorCode === 'CINDY_TASK_RECEIPT_CONFLICT') status.textContent += ' 任务中存在其他输入或回执不匹配。';
      if (result.errorCode === 'MULTICA_CLAIM_INPUT_CHANGED') status.textContent += ' 工单内容已改变，原请求无法重放。';
      if (result.errorCode === 'ROUTE_UNAVAILABLE') status.textContent += ' 请检查 Cindy 任务使用的模型能否连接。';
      if (result.errorCode === 'PERMISSION_DENIED') status.textContent += ' 宿主未允许本次操作。';
      if (result.errorCode === 'MULTICA_INVALID_EDIT_POLICY') status.textContent += ' 项目组字段授权无效。';
      const retry=()=>run('boardRetryClaim',{...route,expectedKey:result.requestKey});
      if (result.outcome === 'task_submit_unconfirmed') addButton('核对并继续原任务', retry);
      if (!boundSession && result.canReassign) addButton('重新选择承接目标',()=>openPicker(result,true));
      if (['submitted','pending','delivery_uncertain'].includes(result.outcome)) {
        status.textContent+=' 如已停止，请在 Cindy 核对原对话后刷新。未收到结束回执前不能重派。';
      }
      if (result.outcome==='reply_unavailable') {
        const reason=result.writeStarted?'原次回写已开始，结果未确认。请先核对原工单评论。'
          :result.completedEvidence?'已有完成或待回写证据。请核对原对话和工单评论。'
          :result.partialReview||partialProject(result)?'原执行已停止，有部分输出。点下方「核对部分结果」即可检查，无需操作原对话。'
          :result.resultEvidence==='partial'?'执行停止前已有输出记录。请打开原对话核对，避免重复处理。'
          :result.resultEvidence==='missing'?'执行已完成，但尚未取得最终回复标识。请在原对话确认结果后重新核对状态。'
          :result.legacyUncertain?'旧记录无法确认是否已有输出。请核对原对话及工单评论。'
          :'原次执行可能已有输出，请核对原对话及工单评论。';
        const reviewable=result.partialReview||partialProject(result);
        status.textContent=who+reason+(reviewable?'':' 暂不能重派。');
        if(reviewable)addButton('核对部分结果',()=>reviewPartial(result));
      }
      if(result.outcome==='writeback_unconfirmed' && result.resultEvidence==='final' && !result.writeStarted)
        status.textContent=who+'已找到最终回复，仅可核对回执。';
      if (['submitted','pending','delivery_uncertain','existing_receipt','ended_without_result','reply_unavailable','writeback_unconfirmed'].includes(result.outcome)) {
        addButton('重新核对状态',()=>load(true,result));
      }
      if (['delivery_uncertain', 'writeback_unconfirmed', 'existing_receipt'].includes(result.outcome)) {
        addButton('核对执行回执',retry);
      }
      if(['delivery_uncertain','task_submit_unconfirmed','writeback_unconfirmed','reply_unavailable','outside_workspace','existing_receipt','ended_without_result'].includes(result.outcome))addDiagnostic(result);
    }

    function showError(error,previous) {
      summary=null;badge.textContent='读取失败';badge.setAttribute('data-tone','warning');
      feedback.textContent='';
      destination.textContent=current.textContent=execution.textContent='待核对';
      identity.textContent=issue.statusName || issue.status || '待核对';
      const block=reviewReason(error?.code);
      status.textContent = previous || block !== 'REVIEW_UNCERTAIN' ? reasons[block] : '暂时无法核对承接，请重试。';
      if(error.code==='MULTICA_VIEW_CHANGED'){
        badge.textContent='待核对';
        status.textContent='详情已切换，请重新核对当前对话与工单。';
      }
      actions.replaceChildren();
      if (['MULTICA_PROFILE_REQUIRED','MULTICA_PROFILE_UNAVAILABLE','MULTICA_ACCOUNT_CHANGED','MULTICA_WORKSPACE_DENIED','MULTICA_LOGIN_REQUIRED'].includes(error.code)) {
        addButton('返回看板核对团队实例', () => CliSetup.reviewProfile());
      }
      if(previous && (partialProject(previous)||previous.partialReview))addButton('核对部分结果',()=>reviewPartial(previous));
      addButton('重新查看承接状态',()=>load(true,previous));
      addDiagnostic({...previous,reviewBlock:block});
    }
    async function load(refresh=false,previous) {
      if(!active||checking||copying)return;
      checking=true;
      clearTimeout(poll);
      closeGroup?.();closeGroup=null;
      const version = ++revision;
      if(refresh)pending(true,'正在核对关联…');
      const next = initialRead || readState(route,!!refresh);
      initialRead = null;
      const {result,error} = await timedRead(next).catch(error=>({error}));
      if (!active || version !== revision) return;
      checking=false;pending(false);
      if(!error && summary && !retryButton && !previous && JSON.stringify(result)===JSON.stringify(summary)){shortFeedback('关联无变化');return;}
      if (error) showError(error,previous);
      else {
        show(result);
        if(previous)status.textContent='已核对 '+new Date().toLocaleTimeString('zh-CN')+' · '+(previous.outcome===result.outcome?'状态未变。':'状态已更新。')+status.textContent;
      }
    }
    load();
    const dispose = () => {
      document.removeEventListener?.('visibilitychange',visibility);
      BoardBridge.closeOwnershipDetail?.(detailId);
      clearTimeout(feedbackTimer);active = false;
      stateFlights.delete(route.workspaceId + ':' + route.issueId);
      clearTimeout(poll);
      closeGroup?.();
    };
    dispose.updateLinks = updateLinks;
    return dispose;
  }
  return { mount, detailOperation, readState, diagnostic, copySummary };
})();
