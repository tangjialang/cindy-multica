const IssueActions = (() => {
  const stateFlights = new Map();
  function node(tag, text, className) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    if (className) el.className = className;
    return el;
  }

  function readState(route, fresh = false) {
    const key = route.workspaceId + ':' + route.issueId;
    if (!fresh && stateFlights.has(key)) return stateFlights.get(key);
    const flight = BoardBridge.read('boardClaimState', {...route, fresh})
      .then(result => ({result}), error => ({error}))
      .finally(() => { if (stateFlights.get(key) === flight) stateFlights.delete(key); });
    stateFlights.set(key, flight);
    return flight;
  }

  function mount(container, workspace, issue, initialRead, fresh = false) {
    const route = { workspaceId: workspace.id, issueId: issue.id };
    let active = true;
    let poll;
    let closeGroup;
    let revision = 0;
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

    const section = node('section', '', 'claim-box');
    const title = node('h3', '交给 Cindy 处理');
    const status = node('p', '正在查询承接状态…', 'claim-status');
    status.setAttribute('role', 'status');
    const actions = node('div', '', 'claim-controls');
    section.append(title, status, actions);
    container.append(links, section);
    const states = {
      outside_workspace: '无法确认此工作区的访问权限，请核对账号并刷新看板。',
      submitted: '已提交，正在等待回复。', pending: '已受理，等待执行结果。',
      task_submit_unconfirmed: '独立任务的提交尚未确认，可按原请求继续核对。',
      written_and_verified: '结果已写回当前任务的评论并读回确认。',
      ended_without_result: '本次执行已结束，没有可回写的完成结果。',
      delivery_uncertain: '尚未确认投递结果，正在核对原回执。',
      existing_receipt: '这条任务已有委派回执。可核对并回写原执行结果。',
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

    function addButton(text, fn) {
      const button = node('button', text, 'claim-button');
      button.type = 'button';
      button.onclick = fn;
      actions.append(button);
      return button;
    }

    function choose(info,previous) {
      status.textContent = previous ? '原目标：'+(previous.targetName || previous.teammateName || (previous.mode==='isolated'?'独立任务':'原对话'))+'。请重新选择并确认派单。' : '';
      if (previous) info={...info,replacing:true,options:info.options.filter(item=>item.kind!=='group'),allowNamedGroup:false};
      closeGroup?.();
      closeGroup = TargetPicker.mount(actions, workspace, [issue], info, (target, modelRoute, editPolicy) => {
        const params = { ...route, mode: target.kind };
        if (previous) {
          params.replaceExecutionId=previous.executionId;
          params.replaceRequestKey=previous.requestKey;
        }
        if (modelRoute) params.modelRoute = modelRoute;
        if (editPolicy?.status || editPolicy?.priority) params.editPolicy = editPolicy;
        if (target.kind === 'partner') params.teammateId = target.id;
        if (target.kind === 'project' || target.kind === 'task') params.targetId = target.id;
        return run('boardClaim', params);
      });
      addButton('刷新可用目标',()=>openPicker(previous,true));
      if (previous) addButton('取消重新选择',()=>load(true));
    }

    async function openPicker(previous,refresh) {
      clearTimeout(poll);
      const version=++revision;
      closeGroup?.();closeGroup=null;
      actions.replaceChildren();
      status.textContent='正在读取本机目标…';
      try {
        const info=await BoardBridge.read('boardDestinations',{workspaceId:workspace.id,progressive:true,fresh:refresh});
        if (active && version===revision) choose(info,previous);
      } catch (error) {if (active && version===revision) showError(error);}
    }

    function show(result) {
      clearTimeout(poll);
      actions.replaceChildren();
      if (result.mode==='group') {
        status.textContent='群聊协作';closeGroup?.();closeGroup=GroupUI.result(actions,route,result);return;
      }
      if (result.outcome === 'available') {
        status.textContent = '';
        addButton('选择承接目标',()=>openPicker(null,fresh));
        return;
      }
      const who = result.mode === 'isolated' ? (result.taskId ? '独立任务「Multica · ' + issue.identifier + '」 · ' : '独立任务 · ')
        : result.targetName || result.teammateName ? (result.targetName || result.teammateName) + ' · ' : '';
      const queued = result.outcome === 'pending' && ['queued','pending'].includes(result.deliveryStatus);
      status.textContent = who + (queued ? '已排队，等待执行。' : states[result.outcome] || '承接状态待核对。');
      if (result.executionOutcome) {
        const ended = { failed: '失败', cancelled: '已取消', interrupted: '已中断' };
        status.textContent += '（' + (ended[result.executionOutcome] || result.executionOutcome) + '）';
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
      if (result.canReassign) addButton('重新选择承接目标',()=>openPicker(result,true));
      if (['submitted','pending','delivery_uncertain'].includes(result.outcome)) {
        status.textContent+=' 如已停止，请在 Cindy 核对原对话后刷新。未收到结束回执前不能重派。';
        poll=setTimeout(()=>load(true),5000);
      }
      if (result.outcome==='reply_unavailable') status.textContent='原次结果尚不能安全确认，请打开 Cindy 原对话核对，暂不能重派。';
      if (['submitted','pending','delivery_uncertain','ended_without_result','reply_unavailable','writeback_unconfirmed'].includes(result.outcome)) {
        addButton('重新核对状态',()=>load(true));
      }
      if (['delivery_uncertain', 'writeback_unconfirmed', 'existing_receipt'].includes(result.outcome)) {
        addButton('核对并回写',retry);
        if (result.outcome==='writeback_unconfirmed' && !result.errorCode) poll=setTimeout(()=>load(true),5000);
      }
    }

    function showError(error) {
      status.textContent = error.message || '暂时无法核对伙伴回执。';
      actions.replaceChildren();
      if (['MULTICA_PROFILE_REQUIRED','MULTICA_PROFILE_UNAVAILABLE','MULTICA_ACCOUNT_CHANGED','MULTICA_WORKSPACE_DENIED','MULTICA_LOGIN_REQUIRED'].includes(error.code)) {
        addButton('返回看板核对团队实例', () => CliSetup.reviewProfile());
      }
      addButton('重新查看承接状态', load);
    }
    async function load(refresh=false) {
      clearTimeout(poll);
      closeGroup?.();closeGroup=null;
      const version = ++revision;
      const next = initialRead || readState(route,!!refresh);
      initialRead = null;
      const {result,error} = await next;
      if (!active || version !== revision) return;
      if (error) showError(error);
      else show(result);
    }
    load();
    const dispose = () => {
      active = false;
      stateFlights.delete(route.workspaceId + ':' + route.issueId);
      clearTimeout(poll);
      closeGroup?.();
    };
    dispose.updateLinks = updateLinks;
    return dispose;
  }
  return { mount, readState };
})();
