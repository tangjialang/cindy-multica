// The global board never guesses which conversation is active.
function issueReference(ws, spaces, identifier) {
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
  const text='[Multica · '+slug+' · '+identifier+']';
  button.draggable=true;
  button.title=text+'\n点击复制或拖到支持纯文本的聊天输入框。不会发送。';
  button.setAttribute('aria-label','复制引用 '+text);
  const ready=()=>button.isConnected && !button.closest('[hidden]') && !document.hidden;
  button.ondragstart=e=>{
    if (!ready() || !e.dataTransfer) return e.preventDefault();
    e.dataTransfer.clearData();
    e.dataTransfer.effectAllowed='copy';
    e.dataTransfer.setData('text/plain',text);
  };
  button.onclick=async()=>{
    if (!ready() || button.disabled)return;
    const box=document.createElement('div'),field=document.createElement('input');
    const note=document.createElement('small'),close=document.createElement('button');
    box.className='reference-note';
    note.setAttribute('role','status');
    field.readOnly=true;
    field.value=text;
    field.setAttribute('aria-label','引用预览');
    close.type='button';
    close.textContent='关闭';
    close.onclick=()=>{box.remove();button.focus({preventScroll:true});};
    box.onkeydown=e=>{if(e.key==='Escape'){e.preventDefault();close.click();}};
    box.append(field,close,note);
    const parent=button.closest('li,.detail-meta');
    parent.querySelector('.reference-note')?.remove();
    parent.append(box);
    box.scrollIntoView({block:'nearest'});
    field.focus({preventScroll:true});
    field.select();
    try {
      if (!navigator.clipboard?.writeText)throw Error();
      await navigator.clipboard.writeText(text);
      note.textContent='已复制。请粘贴到聊天框，或直接拖动「复制引用」。';
    } catch {
      note.textContent='自动复制不可用，请选中引用按 Ctrl+C。';
    }
  };
  return button;
}
