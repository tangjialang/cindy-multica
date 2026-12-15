const GroupUI = (() => {
  function element(tag, value, css) {
    const e = document.createElement(tag);
    if (value) e.textContent = value;
    if (css) e.className = css;
    return e;
  }
  function button(label, onClick, primary = false) {
    const e = element('button', label, primary ? 'claim-button' : 'more-action');
    e.type = 'button';
    e.onclick = onClick;
    return e;
  }
  const statuses = {
    group_pending: '等待 Cindy 发送任务或宿主审批。',
    group_delivered: '已送达群聊。',
    group_unconfirmed: '群发送回执尚未确认，请查看 Cindy 的「Multica · 群聊派单」任务。',
    group_rejected: '群聊发送未成功，请检查派单任务中的权限或群成员身份。',
    group_result_written: '所选话题回复已写回这条工单。'
  };

  function deliveryText(record) {
    if (record.recipientProblem === 'archived') return '宿主查到的群已归档，无法确认向所选群送达。';
    if (record.recipientProblem === 'identity_changed') return '群标识或成员身份与预览不一致，投递已暂停。';
    return statuses[record.outcome] || '等待核对回执。';
  }

  function view(container) {
    let revision = 0,
      timer;
    function step() {
      clearTimeout(timer);
      revision++;
      return revision;
    }
    function current(v) {
      return revision === v;
    }
    function note(text) {
      const p = element('p', text, 'claim-status');
      p.setAttribute('role', 'status');
      container.replaceChildren(p);
      return p;
    }
    function error(e) {
      note(e.message || '群聊操作暂时不可用。');
    }
    function later(fn) {
      clearTimeout(timer);
      timer = setTimeout(fn, 3000);
    }
    async function readQuery(method, args, waiting, onData) {
      const v = step();
      note(waiting);
      try {
        const { token } = await BoardBridge.act(method, args);
        async function poll() {
          if (!current(v)) return;
          try {
            const result = await BoardBridge.read('groupReadStatus', { workspaceId:args.workspaceId, token });
            if (!current(v)) return;
            if (result.state === 'verified') onData(result, token);
            else if (result.state === 'pending') later(poll);
            else {
              note('未取得原生查询回执，请检查 Cindy 新开的群聊任务。');
              container.append(button('重新查询', () => readQuery(method, args, waiting, onData)));
            }
          } catch (e) {
            if (current(v)) {
              error(e);
              container.append(button('重新核对', poll));
            }
          }
        }
        await poll();
      } catch (e) {
        if (current(v)) {
          error(e);
          container.append(button('重新查询', () => readQuery(method, args, waiting, onData)));
        }
      }
    }
    return { step, current, note, error, later, readQuery };
  }

  function compose(container, workspace, issues, group, onSubmit) {
    const ui = view(container),
      base = { workspaceId: workspace.id };
    const ids = issues.map((i) => i.id);
    async function send(preview, retry = false) {
      onSubmit?.();
      const v = ui.step();
      ui.note('正在提交群聊派单…');
      try {
        let record = await BoardBridge.act('groupSend', { ...base, token: preview.token, retry, confirmed:true });
        const display = () => {
          if (!ui.current(v)) return;
          ui.note(record.groupName + ' · ' + deliveryText(record));
          if (record.outcome === 'group_pending') ui.later(check);
          if (['group_unconfirmed', 'group_rejected'].includes(record.outcome)) {
            container.append(button('核对回执', check));
            if (!record.recipientProblem) container.append(button('用原内容重试', () => ui.current(v) && send(preview, true)));
          }
        };
        async function check() {
          if (!ui.current(v)) return;
          try {
            record = await BoardBridge.read('groupStatus', { ...base, batchId: record.batchId });
            display();
          } catch (e) {
            if (ui.current(v)) ui.error(e);
          }
        }
        display();
      } catch (e) {
        if (ui.current(v)) ui.error(e);
      }
    }
    async function preview(group) {
      const v = ui.step();
      ui.note('正在读取所选工单…');
      try {
        const draft = await BoardBridge.act('groupPreview', {
          ...base,
          issueIds: ids,
          ...(group.id ? {groupId:group.id} : {groupName:group.name})
        });
        if (!ui.current(v)) return;
        ui.note('发到「' + draft.groupName + '」 · ' + draft.count + ' 项' + (draft.resolveOnSend ? ' · 发送时核对完整群名' : ''));
        container.append(
          element('pre', draft.text, 'group-preview'),
          button('确认发送到此群', () => ui.current(v) && send(draft), true)
        );
      } catch (e) {
        if (ui.current(v)) ui.error(e);
      }
    }
    preview(group);
    return () => ui.step();
  }

  function result(container, route, record) {
    const ui = view(container);
    async function load() {
      const v = ui.step();
      try {
        const latest =
          record.outcome === 'group_result_written'
            ? record
            : await BoardBridge.read('groupStatus', {
                workspaceId: route.workspaceId,
                batchId: record.batchId
              });
        if (!ui.current(v)) return;
        ui.note(latest.groupName + ' · ' + deliveryText(latest));
        if (latest.outcome === 'group_pending') ui.later(load);
        if (['group_unconfirmed', 'group_rejected'].includes(latest.outcome))
          container.append(button('核对回执', load));
        if (latest.outcome === 'group_delivered' && !latest.directReplies)
          container.append(element('p','在当前 Cindy 对话里指定原话题的回复，即可写回本单。','muted'));
        if (latest.outcome === 'group_delivered' && latest.directReplies)
          container.append(
            button('选择本单的群回复', () => {
              ui.readQuery('groupReplies', route, '正在核对原群话题中标记本工单的回复…', (data, token) => {
                ui.note(
                  data.replies.length
                    ? '选择要写回原工单的一条回复。'
                    : '尚未找到本单结果。在原群消息的话题内，以 [工单编号] 开头回复。'
                );
                if (data.replies.length) {
                  const select = element('select');
                  select.setAttribute('aria-label', '选择群话题回复');
                  select.add(new Option('选择一条结果', ''));
                  data.replies.forEach((p, i) =>
                    select.add(new Option(p.author + ' · ' + p.text.slice(0, 45), String(i)))
                  );
                  const body = element('pre', '', 'group-preview');
                  body.hidden = true;
                  const save = button(
                    '确认写回本单',
                    async () => {
                      const chosen = data.replies[Number(select.value)];
                      const seq = ui.step();
                      ui.note('正在写回并核对原工单…');
                      try {
                        const done = await BoardBridge.act('groupWriteReply', {
                          confirmed:true,
                          ...route,
                          token,
                          replyId: chosen.id
                        });
                        if (ui.current(seq)) {
                          record = done;
                          await load();
                        }
                      } catch (e) {
                        if (ui.current(seq)) ui.error(e);
                      }
                    },
                    true
                  );
                  save.disabled = true;
                  select.onchange = () => {
                    const set = select.value !== '';
                    save.disabled = !set;
                    body.hidden = !set;
                    body.textContent = set ? data.replies[Number(select.value)].text : '';
                  };
                  container.append(select, body, save);
                }
                container.append(button('返回', load));
              });
            })
          );
      } catch (e) {
        if (ui.current(v)) ui.error(e);
      }
    }
    load();
    return () => ui.step();
  }
  return { compose, result };
})();
