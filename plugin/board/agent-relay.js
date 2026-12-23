const MulticaAgentRelay = (() => {
  function mount(container, route) {
    const {node, form, report, button, perform, lifecycle} = IssueActions.detailOperation(container, 'agent-relay-box',
      '智能体复核', '选择智能体 → 预览 @评论 → 确认发布', '待选智能体');
    const detailId = [...crypto.getRandomValues(new Uint32Array(4))].join('-');
    const request = {...route, detailId};
    const agent = node('select');
    agent.setAttribute('aria-label', '目标智能体');
    const prompt = node('select');
    prompt.setAttribute('aria-label', '复核目的');
    for (const name of ['交接复核','打回补充','前后端联调','父任务验收']) prompt.add(new Option(name, name));
    const comment = node('pre');
    const output = node('pre');
    const status = node('input');
    status.placeholder = '完成后状态键（可选）';
    status.setAttribute('aria-label','完成状态键');
    let prepared, receipt, final;

    const choose = button('读取可用智能体', () => perform('读取中',
      () => BoardBridge.read('boardAgentOptions', request), rows => {
        if (!rows.some(row => row.available)) {
          report('暂无可选项', '当前工作区没有可用的智能体。');
          return;
        }
        agent.replaceChildren(new Option('选择智能体', ''));
        for (const row of rows) {
          const option = new Option(row.name + (row.duplicateName ? ' · ' + row.id.slice(-8) : ''), row.id);
          option.disabled = !row.available;
          agent.add(option);
        }
        choose.hidden = true;
        agent.hidden = false;
        report('待选智能体');
      }, '智能体目录读取失败，请重试。'));

    const previewButton = button('预览 @评论', () => {
      if (!agent.value || previewButton.hidden) return;
      perform('预览中', () => BoardBridge.act('boardAgentPreview', {...request, agentId:agent.value, preset:prompt.value}), result => {
        if (!result.token || !result.target?.comment?.trim()) throw Error();
        prepared = result;
        // Keep the original mention in the request. Only display its human-readable label.
        comment.textContent = result.target.comment.replace(/^\[(@[^\]]+)\]\(mention:\/\/agent\/[\w-]+\)/, '$1');
        previewButton.hidden = true;
        comment.hidden = confirm.hidden = false;
        report('等待确认', '发布后会通知所选智能体。');
      }, '无法生成评论，请检查当前关联和智能体。');
    });
    const confirm = button('确认发布并触发', () => {
      if (!prepared || confirm.hidden) return;
      perform('发布中', () => {
        comment.hidden = confirm.hidden = true;
        return BoardBridge.act('boardAgentConfirm', {...request, token:prepared.token});
      }, result => {
        if (['cancelled','blocked'].includes(result.outcome)) {
          previewButton.hidden = false;
          report(result.outcome === 'cancelled' ? '已取消' : '未发布', '可重新预览。');
          return;
        }
        if (!['queued','comment_verified'].includes(result.outcome) || !result.commentId || !result.requestKey) {
          report('未确认', '请核对原工单评论，避免重复发布。', 'warning');
          return;
        }
        receipt = {...request, agentId:agent.value, commentId:result.commentId,
          comment:prepared.target.comment, requestKey:result.requestKey};
        agent.hidden = prompt.hidden = true;
        statusButton.hidden = false;
        report('已发布', '评论已读回，可核对复核运行。', 'success');
      }, '发布结果未知，请核对原工单评论。', true);
    });

    function clearFinal() {
      if (final) BoardBridge.cancelAgentRelay?.(detailId, 'final');
      final = undefined;
      finalize.hidden = true;
      finalizePreview.hidden = status.hidden || !status.value.trim();
    }
    status.oninput = () => { clearFinal(); report('已完成'); };
    const statusButton = button('核对运行状态', () => perform('核对中', () => {
      status.hidden = output.hidden = true;
      clearFinal();
      return BoardBridge.read('boardAgentStatus', receipt);
    }, result => {
      if (result.outcome === 'completed' && result.finalOutput?.trim()) {
        output.textContent = result.finalOutput;
        output.hidden = status.hidden = false;
        status.value = '';
        report('已完成', '已核对复核结果。', 'success');
      } else if (result.outcome === 'running') report('运行中', '稍后可再次核对。');
      else if (['failed','cancelled','canceled'].includes(result.outcome)) report('运行中止', '请核对原工单。', 'warning');
      else report('待核对', '尚未取得可验证的完成结果。', 'warning');
    }, '读取运行状态失败，请重试。'));
    const finalizePreview = button('预览状态更新', () => perform('预览中',
      () => BoardBridge.act('boardAgentFinalizePreview', {...receipt, status:status.value.trim()}), result => {
        if (!result.token || result.target?.status !== status.value.trim()) throw Error();
        final = result;
        finalizePreview.hidden = true;
        finalize.hidden = false;
        report('等待确认', '将工单状态改为「' + final.target.status + '」。');
      }, '无法确认目标状态，请核对完成结果。'));
    const finalize = button('确认状态更新', () => {
      if (!final || finalize.hidden) return;
      const {token, target} = final;
      perform('更新中', () => {
        final = undefined;
        status.hidden = finalize.hidden = true;
        return BoardBridge.act('boardAgentFinalizeConfirm', {...request, token});
      }, result => {
        if (result.outcome === 'verified' && result.status === target.status) report('已读回', '工单状态已核实。', 'success');
        else if (result.outcome === 'cancelled') report('已取消', '本次状态更新已取消。');
        else report('未确认', '请核对原工单状态。', 'warning');
      }, '更新结果未知，请核对原工单状态。', true);
    });

    form.append(choose, agent, prompt, previewButton, comment, confirm, statusButton, output, status, finalizePreview, finalize);
    for (const control of form.children) control.hidden = control !== choose;
    function changeSelection() {
      if (prepared) BoardBridge.cancelAgentRelay?.(detailId, 'relay');
      prepared = undefined;
      comment.hidden = confirm.hidden = true;
      previewButton.hidden = prompt.hidden = !agent.value;
      report(agent.value ? '待预览' : '待选智能体');
    }
    agent.onchange = prompt.onchange = changeSelection;
    return lifecycle(interrupted => {
      if (!receipt && !confirm.hidden) changeSelection();
      else if (interrupted && !receipt) BoardBridge.cancelAgentRelay?.(detailId, 'relay');
      if (final) { clearFinal(); report('已完成'); }
      else if (interrupted && receipt) BoardBridge.cancelAgentRelay?.(detailId, 'final');
    });
  }
  return {mount};
})();
