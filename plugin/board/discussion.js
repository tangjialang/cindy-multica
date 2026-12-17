// A snapshot belongs to one mounted issue. Background checks never move the reader.
function mountDiscussion({container,route,live,render,fallback,threads,onUpdate,onFailure}) {
  const make=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;return el;};
  function button(label,fn){const b=make('button',label);b.className='more-action';b.onclick=fn;return b;}
  const list=make('div',''), bar=make('div',''), message=make('span',''), more=make('div','');
  const refresh=button('刷新评论',()=>load('refresh'));
  const alert=button('',()=>load('refresh'));alert.hidden=true;alert.className='discussion-alert';
  message.role='status';message.className='muted';bar.className='discussion-bar';
  bar.append(make('h3','评论'),refresh,message);container.append(bar,list,more);
  document.getElementById('detail').querySelector('#back').after(alert);
  let revision=0, next=null, summary=null, timer, stopped=false, busy=false;
  const roots=new Map(), expanded=new Map(), elements=new Map();
  const active=seq=>!stopped && live() && seq===revision;
  const read=options=>BoardBridge.read('boardDiscussion',{...route,...options});
  function preserve(fn){
    const pane=document.getElementById('detail'), top=pane.scrollTop;
    const anchor=[...list.children].find(n=>n.getBoundingClientRect().bottom>pane.getBoundingClientRect().top+55);
    const before=anchor?.getBoundingClientRect().top;
    fn();
    pane.scrollTop=top;
    if(anchor?.isConnected)pane.scrollTop+=anchor.getBoundingClientRect().top-before;
  }
  function paint(){
    const rows=[];
    for(const c of roots.values()){
      const state=expanded.get(c.id), signature=JSON.stringify([c,state]);
      let block=elements.get(c.id);
      if(!block || block.signature!==signature){
        block=make('section','');block.signature=signature;elements.set(c.id,block);
        const item=render(state?.rows[0]||c);block.append(item);
        if(state){
          const depths=new Map([[c.id,0]]);
          for(const reply of state.rows.slice(1)){
            threads.set(reply.id,c.id);
            const depth=(depths.get(reply.parent)||0)+1;depths.set(reply.id,depth);
            const sub=render(reply);sub.classList.add('thread-reply');
            sub.classList.add('level-'+Math.min(3,depth));block.append(sub);
          }
          if(state.partial)block.append(fallback('部分内容未返回。'));
          block.append(button('收起讨论',()=>{expanded.delete(c.id);preserve(paint);}));
        }else if(c.truncated || c.replies){
          item.append(button(c.replies?'阅读全文和 '+c.replies+' 条回复':'阅读全文',()=>expand(c.id)));
        }
      }
      rows.push(block);
    }
    for(const id of elements.keys())if(!roots.has(id))elements.delete(id);
    list.replaceChildren(...rows);more.replaceChildren();
    if(!roots.size)list.append(make('p','暂无评论'));
    if(next!==null)more.append(button('加载更早评论',()=>load('older')));
  }
  async function thread(id){
    const rows=new Map();let offset=0,partial=false;
    do{
      const page=await read({threadId:id,offset});if(!live())return;
      for(const c of page.comments)rows.set(c.id,c);
      partial ||= page.truncated || page.comments.some(c=>c.truncated);
      if(page.next && page.next<=offset)throw Error();offset=page.next??null;
    }while(offset!==null);
    if(!rows.has(id))throw Error();
    return {rows:[...rows.values()],partial};
  }
  async function expand(id){
    const seq=revision;message.textContent='正在读取全文…';
    try{
      const state=await thread(id);if(!active(seq))return;
      expanded.set(id,state);message.textContent='';preserve(paint);
    }catch{if(active(seq))message.replaceChildren(fallback('讨论读取失败，可重试。'));}
  }
  function resetTimer(){clearTimeout(timer);if(!stopped&&!document.hidden)timer=setTimeout(()=>load('poll'),90000);}
  async function load(mode){
    if(stopped||!live()||mode==='poll'&&(busy||document.hidden))return;
    const poll=mode==='poll',seq=poll?revision:++revision;busy=true;
    if(!poll){refresh.disabled=true;message.textContent='读取中…';}
    try{
      const rows=new Map();let offset=0, page, index;
      const wanted=mode==='older'?roots.size+40:Math.max(1,roots.size);
      do{
        page=await read({summary:true,offset,poll});if(!active(seq))return;
        index??=page.summary;
        for(const c of page.comments)rows.set(c.id,c);
        if(page.next && page.next<=offset)throw Error();offset=page.next??null;
      }while(!poll && offset!==null && rows.size<wanted);
      if(poll && document.hidden)return;
      if(poll && page.truncated && !index){message.replaceChildren(fallback('历史过长，请手动刷新。'));return;}
      const incoming=new Map((index||[...rows.values()].map(c=>[c.id,c.replies,c.activity||c.updated])).map(([id,n,time])=>[id,{n,time}]));
      if(poll && summary){
        let count=0,changed=summary.size!==incoming.size;
        for(const [id,{n,time}] of incoming){
          const old=summary.get(id);count+=old?Math.max(0,n-old.n):1+n;
          changed ||= !old||old.n!==n||old.time!==time;
        }
        alert.hidden=!changed;alert.textContent=count?'新增 '+count+' 条评论或回复 · 查看':'讨论已更新 · 查看';
        return;
      }
      const nextThreads=new Map();
      for(const id of expanded.keys()){
        if(rows.has(id))nextThreads.set(id,await thread(id));if(!active(seq))return;
      }
      expanded.clear();for(const [id,v] of nextThreads)expanded.set(id,v);
      summary=incoming;next=offset;roots.clear();for(const c of rows.values())roots.set(c.id,c);
      alert.hidden=true;preserve(paint);
      message.textContent=page.total===undefined?'':roots.size+' / '+page.total;
      if(page.truncated)message.replaceChildren(fallback('部分历史可能未返回。'));
      onUpdate?.(mode!=='poll');
    }catch(e){
      if(active(seq)){
        if(['MULTICA_ACCOUNT_CHANGED','MULTICA_LOGIN_REQUIRED','MULTICA_WORKSPACE_DENIED','MULTICA_VIEW_CHANGED'].includes(e.code)){
          list.replaceChildren();more.replaceChildren();alert.hidden=true;summary=null;roots.clear();expanded.clear();elements.clear();
        }
        message.replaceChildren(fallback('无法完整读取，请刷新重试。'));
        onFailure?.();
      }
    }finally{if(active(seq)){refresh.disabled=false;busy=false;resetTimer();}}
  }
  function visibility(){clearTimeout(timer);if(!document.hidden)load('poll');}
  document.addEventListener('visibilitychange',visibility);load('first');
  return ()=>{stopped=true;clearTimeout(timer);alert.remove();document.removeEventListener('visibilitychange',visibility);};
}
