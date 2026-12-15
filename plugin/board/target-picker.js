const TargetPicker = (() => {
  const names = {
    isolated: '独立任务',
    project: 'Cindy 项目',
    task: '已有对话 / 任务',
    partner: 'Cindy 伙伴',
    group: 'Cindy 群聊'
  };
  const help = {
    isolated: '每条工单新建空白对话和独立工作目录。',
    project: '每条工单在所选 Cindy 项目中新建任务，使用该项目的工作目录。',
    task: '使用已有对话的模型和上下文，工单会加入该对话的队列。',
    partner: '使用伙伴主对话的模型和上下文。',
    group: '通过已连接的群聊服务直接发送一条消息。回复使用各群成员自己的模型。'
  };
  function mount(container, workspace, issues, info, submit) {
    let active = true,
      closePreview;
    const select = document.createElement('select');
    select.setAttribute('aria-label', '选择 Cindy 承接目标');
    const options = [];
    select.add(new Option('选择承接目标', ''));
    function appendOptions(rows, allowNamedGroup) {
      const additions = [...rows];
      if (allowNamedGroup) additions.push({kind:'group', id:'', name:'输入完整群名…'});
      const indexed = new Map(), counts = new Map();
      for (const row of additions) {
        const index = options.push(row) - 1;
        if (!indexed.has(row.kind)) indexed.set(row.kind, []);
        indexed.get(row.kind).push({row, index});
        const key = row.kind+'\n'+row.name;
        counts.set(key, (counts.get(key) || 0) + 1);
      }
      for (const [kind, caption] of Object.entries(names)) {
        if (!indexed.has(kind)) continue;
        const section = document.createElement('optgroup');
        section.label = caption;
        for (const {row, index} of indexed.get(kind)) {
          const duplicate = counts.get(kind+'\n'+row.name) > 1;
          const suffix = duplicate ? ' · ' + (kind === 'project' ? row.id : row.id.slice(-8)) : '';
          section.append(new Option(row.name + suffix, String(index)));
        }
        select.append(section);
      }
    }
    appendOptions(info.options || [], info.allowNamedGroup);
    const single = issues.length === 1;
    const initial = single && !info.replacing ? options.findIndex((o) => o.kind === 'isolated') : -1;
    select.value = initial >= 0 ? String(initial) : '';
    const note = document.createElement('p');
    note.className = 'claim-status';
    const control = document.createElement('div');
    control.className = 'claim-controls group-form';
    const hint = document.createElement('small');
    function showSource(data) {
      const scope=data.unavailable?.includes('bot') ? '伙伴目录或委派权限不可用，请核对 Cindy 授权并刷新。' : '只列出此电脑上 Cindy 可委派的伙伴。普通会话请在已有对话中选择。';
      if (info.replacing) {hint.textContent=scope+' 重新派单不支持群聊。';return;}
      hint.textContent = data.groupSource === 'cli' ? '群聊来自已授权的 CLI 连接。'
        : data.groupSource === 'loading' ? '正在读取群聊，其他承接目标已可选择。'
        : data.groupSource === 'unavailable' ? '群聊目录暂不可用，请检查连接并刷新。其他目标仍可选择。'
        : '此电脑尚未连接可直接收发的群聊服务，群聊派单未启用。';
      hint.textContent=scope+hint.textContent;
    }
    showSource(info);
    if (!info.replacing && info.groupSource === 'loading') {
      BoardBridge.read('boardDestinations', {workspaceId:workspace.id}).then(data => {
        if (!active || select.disabled) return;
        appendOptions(data.options.filter(row => row.kind === 'group'), data.allowNamedGroup);
        showSource(data);
      }).catch(() => { if (active) showSource({groupSource:'unavailable'}); });
    }
    container.replaceChildren(select, note, control, hint);
    function change() {
      closePreview?.();
      closePreview = null;
      control.replaceChildren();
      if (select.value === '') {
        note.textContent = '请选择这 ' + issues.length + ' 条工单的承接目标。';
        return;
      }
      const chosen = options[Number(select.value)];
      if (!chosen) return;
      note.textContent = help[chosen.kind];
      if (info.replacing) note.textContent='新目标：'+chosen.name+'。'+note.textContent;
      if (chosen.kind === 'group') {
        const compose=group=>{control.replaceChildren();closePreview=GroupUI.compose(control,workspace,issues,group,()=>{select.disabled=true;});};
        if (chosen.id) compose(chosen);
        else {
          const name=document.createElement('input');name.type='text';name.maxLength=200;name.placeholder='完整群名';
          name.setAttribute('aria-label','完整 Cindy 群名');
          const preview=document.createElement('button');preview.type='button';preview.className='more-action';
          preview.textContent='预览群消息';preview.disabled=true;name.oninput=()=>{preview.disabled=!name.value.trim();};
          preview.onclick=()=>{if(name.value.trim())compose({id:null,name:name.value.trim()});};
          control.append(name,preview);
        }
        return;
      }
      const confirm = document.createElement('button');
      confirm.type = 'button';
      confirm.className = 'claim-button';
      confirm.textContent = single
        ? {
            isolated: '新建独立任务',
            partner: '确认交给伙伴',
            project: '在项目中新建任务',
            task: '确认发到此对话'
          }[chosen.kind]
        : '确认派发 ' + issues.length + ' 项';
      if (info.replacing) confirm.textContent='确认重新派单';
      let modelRoute;
      let editPolicy = {status:false, priority:false};
      if (chosen.kind==='isolated' || chosen.kind==='project') {
        const pick = document.createElement('button');
        pick.type='button'; pick.className='more-action';
        pick.textContent='执行模型 · 宿主默认';
        const reset=document.createElement('button');
        reset.type='button'; reset.className='more-action'; reset.textContent='恢复默认模型'; reset.hidden=true;
        reset.onclick=()=>{modelRoute=undefined;pick.textContent='执行模型 · 宿主默认';reset.hidden=true;};
        pick.onclick=async()=>{
          pick.disabled=true;confirm.disabled=true;
          try {
            const options={allowRemote:chosen.kind==='isolated' && info.remoteModels===true};
            if (modelRoute) options.initial=modelRoute;
            let result;
            if (typeof window.cindyUI?.pickModel==='function') {
              const {x,y,width,height}=pick.getBoundingClientRect();
              result=await window.cindyUI.pickModel({...options,anchor:{x,y,width,height}});
            } else {
              const response=await fetch('/model-picker',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(options)});
              if (!response.ok) throw Error();
              result=await response.json();
            }
            if (!active || !control.contains(pick)) return;
            if (result.ok && result.route) {
              modelRoute=result.route;
              pick.textContent='执行模型 · '+modelRoute.model+(modelRoute.effort?' · '+modelRoute.effort:'');
              reset.hidden=false;
            } else if (result.errorCode!=='CANCELLED') note.textContent='模型选择器暂不可用，可稍后再试。';
          } catch {if(active && control.contains(pick)) note.textContent='无法打开 Cindy 模型选择器。';}
          finally {pick.disabled=false;confirm.disabled=false;}
        };
        control.append(pick,reset);
      }
      if (chosen.kind === 'project') {
        const policy = document.createElement('fieldset');
        policy.className = 'edit-policy';
        const legend = document.createElement('legend');
        legend.textContent = '项目组可修改的 Multica 字段（可选）';
        policy.append(legend);
        for (const [field, label] of [['status','状态'],['priority','优先级']]) {
          const line = document.createElement('label');
          const input = document.createElement('input');
          input.type = 'checkbox';
          input.checked = false;
          input.onchange = () => { editPolicy[field] = input.checked; };
          const caption = document.createElement('span');
          caption.textContent = '允许项目组修改' + label;
          line.append(input, caption);
          policy.append(line);
        }
        control.append(policy);
      }
      confirm.onclick = async () => {
        if (!active || confirm.disabled || !control.contains(confirm)) return;
        select.disabled = true;
        confirm.disabled = true;
        if (submit) {
          submit(chosen, modelRoute, editPolicy);
          return;
        }
        const outcomes = document.createElement('ul');
        control.replaceChildren(outcomes);
        try {
          const response = await BoardBridge.act('boardBatchClaim', {
            confirmed:true,
            workspaceId: workspace.id,
            issueIds: issues.map((i) => i.id),
            mode: chosen.kind,
            targetId: chosen.id,
            ...(modelRoute ? {modelRoute} : {})
            ,...(chosen.kind === 'project' && (editPolicy.status || editPolicy.priority) ? {editPolicy} : {})
          });
          const check = async () => {
            if (!active) return;
            try {
              const state = await BoardBridge.read('boardBatchProgress', { workspaceId:workspace.id, token: response.token });
              if (!active) return;
              const labels = {
                submitted: '已提交',
                pending: '正在处理',
                written_and_verified: '已写回',
                ended_without_result: '执行已结束',
                writeback_unconfirmed: '回写待核对',
                delivery_uncertain: '投递待核对',
                task_submit_unconfirmed: '提交待核对'
              };
              outcomes.replaceChildren(
                ...state.items.map((i) => {
                  const label = issues.find((row) => row.id === i.issueId)?.identifier;
                  const li = document.createElement('li');
                  li.textContent = (label || '工单') + ' · ' + (labels[i.outcome] || i.message || '待核对');
                  return li;
                })
              );
              note.textContent = state.done
                ? '派发已处理，各工单详情可查看回执。'
                : '正在派发 ' + state.items.length + ' / ' + issues.length;
              if (!state.done) {
                const t = setTimeout(check, 1500);
                closePreview = () => clearTimeout(t);
              }
            } catch (e) {
              if (active) note.textContent = e.message;
            }
          };
          await check();
        } catch (e) {
          if (active) note.textContent = e.message;
        }
      };
      control.append(confirm);
    }
    select.onchange = change;
    change();
    return () => {
      active = false;
      closePreview?.();
    };
  }
  return { mount };
})();
