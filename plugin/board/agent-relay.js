const MulticaAgentRelay = (() => {
  function mount(container, route) {
    const node = (tag, text) => { const item=document.createElement(tag); if(text) item.textContent=text; return item; };
    const button = (label, action) => { const item=node('button',label); item.type='button'; item.className='more-action'; item.onclick=action; return item; };
    const section=node('details'); section.className='claim-box agent-relay-box';
    const note=node('p','选择工作区内的智能体，预览带 @ 的评论后再确认发布。'); note.setAttribute('role','status');
    const form=node('div'); const choose=button('读取可用智能体',null);
    const agent=node('select'); agent.setAttribute('aria-label','目标智能体'); agent.hidden=true;
    const prompt=node('textarea'); prompt.rows=4; prompt.maxLength=4000; prompt.placeholder='给智能体的 bounded 指令'; prompt.setAttribute('aria-label','智能体指令'); prompt.hidden=true;
    const previewButton=button('预览触发评论',null); previewButton.hidden=true;
    const comment=node('pre'); comment.hidden=true;
    const confirm=button('确认发布并触发',null); confirm.hidden=true;
    const statusButton=button('核对运行状态',null); statusButton.hidden=true;
    const output=node('pre'); output.hidden=true;
    const status=node('input'); status.placeholder='完成后状态键（可选）'; status.setAttribute('aria-label','完成状态键'); status.hidden=true;
    const finalizePreview=button('预览状态更新',null); finalizePreview.hidden=true;
    const finalize=button('确认状态更新',null); finalize.hidden=true;
    const detailId=[...crypto.getRandomValues(new Uint32Array(4))].join('-');
    let rows=[], prepared, relayResult, statusResult, active=true, generation=0;
    const cancel=(phase='relay')=>{generation++; if(BoardBridge.cancelAgentRelay) BoardBridge.cancelAgentRelay(detailId,phase);};
    const showAgentForm=()=>{agent.hidden=false;prompt.hidden=false;previewButton.hidden=false;};
    choose.onclick=async()=>{
      choose.disabled=true;
      try {
        rows=await BoardBridge.read('boardAgentOptions',{...route,detailId});
        agent.replaceChildren(node('option','选择智能体'));
        for(const row of rows){const option=node('option',[row.name,row.status,row.runtimeMode,row.duplicateName?'ID '+row.id.slice(0,8):''].filter(Boolean).join(' · ')); option.value=row.id; option.disabled=!row.available; agent.append(option);}
        note.textContent=rows.length?'已读取目录。不可用或重名项请核对完整 ID。':'当前工作区没有可用智能体。'; showAgentForm();
      }catch(error){note.textContent=error.message||'无法读取智能体目录。';}
      finally{choose.disabled=false;}
    };
    previewButton.onclick=async()=>{
      cancel(); const version=generation; previewButton.disabled=true;
      try{const result=await BoardBridge.act('boardAgentPreview',{...route,detailId,agentId:agent.value,prompt:prompt.value});
        if(!active||version!==generation)return; prepared=result; comment.textContent=result.target.comment; comment.hidden=false; confirm.hidden=false; note.textContent='请核对目标、评论和 requestKey。';
      }catch(error){if(active&&version===generation)note.textContent=error.message||'无法生成触发评论。';}
      finally{if(active&&version===generation)previewButton.disabled=false;}
    };
    confirm.onclick=async()=>{
      confirm.disabled=true; const version=generation;
      try{const result=await BoardBridge.act('boardAgentConfirm',{...route,detailId,token:prepared.token});
        if(!active||version!==generation)return; relayResult=result; note.textContent=result.outcome==='queued'||result.outcome==='comment_verified'?'评论已发布，正在核对运行。':result.message||'结果需要人工核对。'; statusButton.hidden=!result.commentId;}
      catch(error){if(active&&version===generation)note.textContent=error.message||'发布结果未确认。';}
      finally{confirm.disabled=false;}
    };
    statusButton.onclick=async()=>{
      statusButton.disabled=true; const version=generation;
      try{statusResult=await BoardBridge.read('boardAgentStatus',{...route,detailId,agentId:agent.value,commentId:relayResult.commentId,comment:prepared.target.comment,requestKey:relayResult.requestKey});
        if(!active||version!==generation)return; note.textContent='运行状态：'+statusResult.status; if(statusResult.finalOutput){output.textContent=statusResult.finalOutput;output.hidden=false;status.hidden=false;finalizePreview.hidden=false;}}
      catch(error){if(active&&version===generation)note.textContent=error.message||'无法核对运行。';}
      finally{statusButton.disabled=false;}
    };
    finalizePreview.onclick=async()=>{
      cancel('final'); const version=generation; finalizePreview.disabled=true;
      try{const result=await BoardBridge.act('boardAgentFinalizePreview',{...route,detailId,agentId:agent.value,commentId:relayResult.commentId,comment:prepared.target.comment,requestKey:relayResult.requestKey,status:status.value.trim()});
        if(!active||version!==generation)return; prepared.final=result; finalize.hidden=false; note.textContent='请再次核对完成证据和目标状态。';}
      catch(error){if(active&&version===generation)note.textContent=error.message||'只有明确完成结果才可更新状态。';}
      finally{finalizePreview.disabled=false;}
    };
    finalize.onclick=async()=>{finalize.disabled=true;try{const result=await BoardBridge.act('boardAgentFinalizeConfirm',{...route,detailId,token:prepared.final.token});note.textContent=result.outcome==='verified'?'状态已更新并读回确认。':result.message||'状态更新需要人工核对。';}catch(error){note.textContent=error.message||'状态更新未确认。'}finally{finalize.disabled=false;}};
    section.ontoggle=()=>{if(!section.open)cancel();};
    form.append(choose,agent,prompt,previewButton,comment,confirm,statusButton,output,status,finalizePreview,finalize);
    section.append(node('summary','选择智能体并触发评论'),note,form); container.append(section);
    return ()=>{active=false;cancel();};
  }
  return {mount};
})();
