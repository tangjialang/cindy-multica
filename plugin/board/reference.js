// The global board never guesses which conversation is active.
function issueReference(ws, spaces, identifier, referenceHash, verify) {
  const slug=ws?.slug;
  const button=document.createElement('button');
  button.type='button';
  button.className='reference-chip';
  button.textContent='复制引用';
  if (typeof slug!=='string' || !/^[a-z0-9][a-z0-9_-]{0,62}$/i.test(slug) ||
      spaces.filter(w=>[w.slug,w.name].some(v=>String(v??'').trim().toLowerCase()===slug.toLowerCase())).length!==1 ||
      typeof identifier!=='string' || !/^[a-z][a-z0-9]{0,31}-[0-9]{1,12}$/i.test(identifier)) {
    button.disabled=true;
    button.title='请核对工作区短名和工单编号。短名需唯一。';
    return button;
  }
  const suffix=/^[a-f0-9]{64}$/i.test(referenceHash||'')?' · ref:'+referenceHash.toLowerCase():'';
  const text='[Multica · '+slug+' · '+identifier+']'+suffix;
  const displayText='[Multica · '+slug+' · '+identifier+']';
  button.draggable=!verify;
  button.title='点击复制引用或拖到支持纯文本的聊天输入框。不会发送。';
  button.setAttribute('aria-label','复制引用 '+displayText);
  const ready=()=>button.isConnected && !button.closest('[hidden]') && !document.hidden;
  button.ondragstart=e=>{
    if (verify || !ready() || !e.dataTransfer) return e.preventDefault();
    e.dataTransfer.clearData();
    e.dataTransfer.effectAllowed='copy';
    e.dataTransfer.setData('text/plain',text);
  };
  button.onclick=async()=>{
    if (!ready() || button.disabled)return;
    if(verify){
      button.disabled=true;
      try{if(!await verify()||!ready())return;}
      catch{button.title='当前对话已变化，请刷新后核对。';return;}
      finally{button.disabled=false;}
    }
    const box=document.createElement('div'),note=document.createElement('small');
    box.className='reference-note reference-feedback';
    note.setAttribute('role','status');
    box.append(note);
    const parent=button.closest('li,.detail-meta');
    parent.querySelector('.reference-note')?.remove();
    parent.append(box);
    const removeFeedback=()=>{if(box.isConnected)box.remove();};
    const temporaryField=()=>{
      const field=document.createElement('textarea');
      field.value=text;field.setAttribute('aria-hidden','true');
      if(field.style){field.style.position='fixed';field.style.inset='-10000px auto auto -10000px';field.style.width='1px';field.style.height='1px';}
      (document.body || parent).append(field);field.focus({preventScroll:true});field.select();return field;
    };
    try {
      let copied=false;
      const field=temporaryField();
      try { copied=document.execCommand?.('copy')===true; } catch {}
      field.remove();
      if (!copied) {
        if (!navigator.clipboard?.writeText) throw Error();
        await navigator.clipboard.writeText(text);
        copied=true;
      }
      if(copied) {note.textContent='已复制';setTimeout(removeFeedback,1800);}
    } catch {
      const field=document.createElement('textarea');
      field.value=text;field.readOnly=true;field.rows=3;field.setAttribute('aria-label','完整引用载荷');
      const manual=document.createElement('button');manual.type='button';manual.textContent='重新复制';
      manual.onclick=()=>{field.focus({preventScroll:true});field.select();note.textContent='已选中完整引用，请按 Ctrl+C。';};
      note.textContent='自动复制失败，已展开完整引用。';box.replaceChildren(field,manual,note);
      box.scrollIntoView({block:'nearest'});field.focus({preventScroll:true});field.select();
    }
  };
  return button;
}
