const MulticaWriteback = (() => {
  function mount(container, route) {
    const node = (tag, text) => {
      const item = document.createElement(tag);
      if (text) item.textContent = text;
      return item;
    };
    const button = (label, action) => {
      const item = node('button', label);
      item.type = 'button'; item.className = 'more-action'; item.onclick = action;
      return item;
    };
    const section = node('details');
    section.className = 'claim-box writeback-box';
    const note = node('p', '由绑定的智能体生成结果并回写。先预览并等待用户确认，插件会读回评论和运行归因。');
    note.setAttribute('role','status');
    const form = node('div');
    const run = node('select');
    run.setAttribute('aria-label','Multica 已有运行');
    run.append(node('option','选择已核实的智能体运行')); run.options[0].value = '';
    const source = node('input');
    source.setAttribute('aria-label','来源根评论 UUID（可选）');
    source.placeholder = '来源根评论 UUID（可选）';
    const text = node('textarea');
    text.rows = 5; text.maxLength = 4000; text.placeholder = '粘贴已核对的结果';
    text.readOnly = true;
    text.setAttribute('aria-label','要写回的评论');
    const target = node('p');
    const body = node('pre');
    const preview = node('div');
    preview.hidden = true;
    const detailId = [...crypto.getRandomValues(new Uint32Array(4))].join('-');
    const request = {...route,detailId};
    let records = [], loaded = false, active = true, generation = 0;
    const cancel = () => {
      if (!active) return;
      generation++;
      preview.hidden = true;
      submit.disabled = false;
      BoardBridge.cancelWriteback?.(detailId);
    };
    const listRuns = button('查看已有运行',async () => {
      listRuns.disabled = true;
      try {
        const rows = await BoardBridge.read('boardWritebackOptions',request);
        if (!active || !section.open) return;
        records = rows;
        for (const row of rows) {
          const opt = node('option',[row.agentName || '智能体', row.status, row.startedAt, row.id.slice(0,8)].filter(Boolean).join(' · '));
          opt.value = row.id; opt.disabled = !row.canWrite; run.append(opt);
        }
        loaded = true;
        note.textContent = rows.length ? '选择已完成运行，AI 结果会自动生成。用户确认后才回写。' : '没有可核对的历史运行，无法生成 AI 回写。';
      } catch (error) { if (active && section.open) note.textContent = error.message; }
      finally { listRuns.disabled = loaded; }
    });
    const submit = button('AI 生成并预览回写', async () => {
      cancel();
      const version = generation;
      submit.disabled = true;
      const picked = records.find(row => row.id === run.value);
      if (!picked || picked.canWrite === false) { note.textContent='请先选择可用的智能体完成运行，无法人工拼接回写正文。'; submit.disabled=false; return; }
      const params = {...request,text:text.value,sourceCommentId:source.value.trim(),runId:picked?.id,agentId:picked?.agentId};
      try {
        const result = await BoardBridge.act('boardWritebackPreview',params);
        if (!active || version !== generation || !section.open) return;
        if (result.outcome) { note.textContent = result.message; return; }
        target.textContent = [result.target.workspace, result.target.issue, result.target.title, picked?.agentName,
          result.target.sourceCommentId ? '回复来源评论' : '发布到工单讨论'].filter(Boolean).join(' · ');
        body.textContent = result.target.text;
        confirm.onclick = async () => {
          confirm.disabled = true;
          try {
            const done = await BoardBridge.act('boardWritebackConfirm',{...request,token:result.token});
            if (active && version === generation) {
              preview.hidden=true;
              note.textContent = done.outcome === 'verified' ? '评论已写回，并从原工单读回核对。' : done.message;
            }
          } catch (error) {
            if (active && version === generation) { preview.hidden=true; note.textContent = error.message; }
          } finally { confirm.disabled = false; }
        };
        preview.hidden = false;
      } catch (error) { if (active && version === generation) note.textContent = error.message; }
      finally { if (active && version === generation) submit.disabled = false; }
    });
    const confirm = button('确认 AI 回写');
    const label = (title, input) => { const item=node('label'); item.append(node('span',title),input); return item; };
    preview.append(target,body,confirm);
    form.append(listRuns,label('已有运行',run),label('来源根评论 UUID（可选）',source),label('评论正文',text),submit,preview);
    section.append(node('summary','回写 Multica'),note,form);
    container.append(section);
    run.onchange = () => {
      source.value = records.find(row => row.id === run.value)?.sourceCommentId || '';
      cancel();
    };
    source.oninput = text.oninput = cancel;
    section.ontoggle = () => { if (!section.open) cancel(); };
    const visibility = () => { if (document.hidden) cancel(); };
    document.addEventListener('visibilitychange',visibility);
    return () => { cancel(); active=false; document.removeEventListener('visibilitychange',visibility); };
  }
  return {mount};
})();
