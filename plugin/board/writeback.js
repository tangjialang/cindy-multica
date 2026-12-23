const MulticaWriteback = (() => {
  function mount(container, route) {
    const {node, form, report, button, perform, lifecycle} = IssueActions.detailOperation(container, 'writeback-box',
      'AI 结果回写', 'AI 生成 → 预览 → 确认 → 读回', '待选运行');
    const detailId = [...crypto.getRandomValues(new Uint32Array(4))].join('-');
    const request = {...route, detailId};
    const run = node('select');
    run.setAttribute('aria-label', 'Multica 已有运行');
    run.hidden = true;
    const preview = node('div', '', 'operation-preview');
    preview.hidden = true;
    const target = node('small');
    const body = node('pre');
    let records = [], token;

    function resetPreview() {
      if (token) BoardBridge.cancelWriteback?.(detailId);
      token = undefined;
      preview.hidden = true;
      submit.hidden = !run.value;
      target.textContent = body.textContent = '';
    }
    const listRuns = button('查看已有运行', () => perform('读取中',
      () => BoardBridge.read('boardWritebackOptions', request), rows => {
        records = rows.filter(row => row.canWrite && row.id && row.agentId);
        if (!records.length) {
          report('暂无结果', '暂无可回写的已完成运行。');
          return;
        }
        run.replaceChildren(new Option('选择已完成的运行', ''));
        for (const [index, row] of records.entries()) {
          const date = new Date(row.startedAt);
          const time = Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN') : '';
          run.add(new Option([row.agentName || '智能体', time, '第 ' + (index + 1) + ' 条'].filter(Boolean).join(' · '), row.id));
        }
        run.hidden = false;
        listRuns.hidden = true;
        report('待选运行');
      }, '无法读取运行记录，请重试。'));

    run.onchange = () => {
      resetPreview();
      report(run.value ? '待预览' : '待选运行');
    };
    const submit = button('AI 生成并预览回写', () => {
      const picked = records.find(row => row.id === run.value);
      if (!picked || submit.hidden) return;
      perform('生成中', () => BoardBridge.act('boardWritebackPreview', {
        ...request, runId:picked.id, agentId:picked.agentId
      }), result => {
        if (result.outcome === 'verified') {
          submit.hidden = true;
          report('已回写', '此结果已有核验记录。', 'success');
          return;
        }
        if (result.outcome || !result.token || !result.target?.text?.trim()) {
          report('待核对', '无法确认回写条件，请核对原工单。', 'warning');
          return;
        }
        token = result.token;
        target.textContent = [result.target.workspace, result.target.issue, picked.agentName,
          result.target.sourceCommentId ? '回复来源评论' : '发布到工单讨论'].filter(Boolean).join(' · ');
        body.textContent = result.target.text;
        preview.hidden = false;
        submit.hidden = true;
        report('等待确认', '正文由 AI 生成，只读。确认后以当前成员身份发布。');
      }, '无法生成预览，请核对当前对话与运行记录。');
    });
    submit.hidden = true;
    const confirm = button('确认 AI 回写', () => {
      if (!token || preview.hidden) return;
      const receipt = token;
      perform('回写中', () => {
        token = undefined;
        preview.hidden = true;
        return BoardBridge.act('boardWritebackConfirm', {...request, token:receipt});
      }, result => {
        if (result.outcome === 'verified') {
          report('已读回', '评论作者和正文已核对。', 'success');
        } else if (['cancelled','blocked'].includes(result.outcome)) {
          submit.hidden = false;
          report(result.outcome === 'cancelled' ? '已取消' : '未回写', '可重新预览。');
        } else report('未确认', '请核对原工单评论，避免重复回写。', 'warning');
      }, '回写结果未知，请核对原工单评论。', true);
    });
    preview.append(target, body, confirm);
    form.append(listRuns, run, submit, preview);
    return lifecycle(interrupted => {
      if (!preview.hidden) {
        resetPreview();
        report(run.value ? '待预览' : '待选运行');
      } else if (interrupted) BoardBridge.cancelWriteback?.(detailId);
    });
  }
  return {mount};
})();
