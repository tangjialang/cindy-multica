function relationPanel(row,ws,active,navigate,history,restore){
  const make=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;return n;};
  function button(text,fn){const b=make('button',text);b.className='more-action';b.onclick=fn;return b;}
  const root=make('details','');root.className='relations';
  const summary=make('summary','任务树'+(row.parent?' · 有父任务':'')),body=make('div','');
  const status=make('p','');status.role='status';
  const map=new Map([[row.id,row]]), kids=new Map(), shown=new Set();
  const line=n=>[n.stage!=null?'阶段 '+n.stage:'',n.identifier,n.title,n.statusName||n.status].filter(Boolean).join(' · ');
  let generation=0,started=false,top=row;
  const flights=new Map();
  root.append(summary,button('刷新任务树',()=>start(true)),status,body);
  const read=(issueId,extra={})=>BoardBridge.read('boardRelations',{workspaceId:ws.id,issueId,...extra});
  function request(issueId,extra={},force=false){
    const key=ws.id+'\0'+issueId+'\0'+(extra.offset||0)+'\0'+(extra.children?'children':'item');
    const activeFlight=flights.get(key);
    if(activeFlight&&!force)return activeFlight;
    const flight=Promise.resolve().then(()=>read(issueId,extra)).finally(()=>{
      if(flights.get(key)===flight)flights.delete(key);
    });
    flights.set(key,flight);return flight;
  }
  function paint(){
    const parts=[];
    function visit(item,ancestors){
      if(ancestors.has(item.id)){parts.push(make('small','检测到循环关系，已停止展开。'));return;}
      const node=make('div','');node.className='relation-row';node.style.paddingInlineStart=Math.min(5,ancestors.size)*10+'px';
      const open=shown.has(item.id);
      const exp=button(open?'−':'+',()=>open?(shown.delete(item.id),paint()):children(item));
      exp.setAttribute('aria-expanded',String(open));exp.setAttribute('aria-label',(open?'收起 ':'展开 ')+item.identifier);node.append(exp);
      if(item.id===row.id){const label=make('strong','当前 · '+line(item));label.setAttribute('aria-current','true');node.append(label);}
      else node.append(button(line(item),()=>navigate(item,[...shown])));
      parts.push(node);
      if(!open)return;
      const branch=kids.get(item.id);
      if(!branch){parts.push(make('small','读取中…'));return;}
      const path=new Set(ancestors);path.add(item.id);
      for(const child of branch.rows)visit(child,path);
      if(!branch.rows.length)parts.push(make('small','无可见子任务'));
      if(branch.partial)parts.push(make('small','部分重复或异常关系已省略。'));
      if(branch.offset<branch.total)parts.push(button(branch.pathOnly?'查看同级任务':'更多子任务',()=>children(item,branch.offset)));
    }
    if(top.parent && !map.has(top.parent))parts.push(button('向上查看父任务',()=>parents(1)));
    visit(top,new Set());body.replaceChildren(...parts);
  }
  async function children(item,offset=0,force=false){
    if(kids.has(item.id)&&!offset&&!kids.get(item.id).pathOnly){shown.add(item.id);paint();return;}
    const seq=generation;shown.add(item.id);paint();
    try{
      const data=await request(item.id,{children:true,offset},force);if(!active()||seq!==generation)return;
      const entries=new Map((offset?kids.get(item.id).rows:[]).map(n=>[n.id,n]));
      for(const child of data.children){entries.set(child.id,child);map.set(child.id,child);}
      const pathChild=kids.get(item.id)?.pathChild;
      if(pathChild && !entries.has(pathChild.id))entries.set(pathChild.id,pathChild);
      kids.set(item.id,{rows:[...entries.values()],total:data.total,offset:offset+data.children.length,partial:data.partial,pathChild});
      paint();
    }catch{if(active()&&seq===generation){shown.delete(item.id);status.textContent='子任务不可用，请核对权限后重试。';paint();}}
  }
  async function parents(limit,force=false){
    const seq=generation;
    for(let i=0;i<limit&&top.parent;i++){
      const prior=top;
      if(map.has(prior.parent)){status.textContent='检测到循环关系。';break;}
      try{
        const {item}=await request(prior.parent,{},force);if(!active()||generation!==seq||top!==prior)return;
        map.set(item.id,item);top=item;shown.add(item.id);
        kids.set(item.id,{pathOnly:true,pathChild:prior,rows:[prior],offset:0,total:1});
      }catch{if(active()&&generation===seq)status.textContent='父任务已删除或访问受限。';break;}
    }
    if(active()&&generation===seq)paint();
  }
  async function start(refresh=false){
    const seq=++generation;started=true;status.textContent='';
    const expandedBefore=[...shown];
    const branchesBefore=new Set([...expandedBefore].filter(id=>!kids.get(id)?.pathOnly));
    if(!refresh){map.clear();kids.clear();shown.clear();body.replaceChildren();}
    if(refresh){
      try{
        const data=await request(row.id,{},true);if(!active()||generation!==seq)return;row=data.item;
        map.clear();kids.clear();shown.clear();body.replaceChildren();
      }
      catch{if(active()&&seq===generation)status.textContent='任务已删除或访问受限。';return;}}
    top=row;map.set(row.id,row);paint();
    await parents(5,refresh);
    if(refresh){
      // Re-read branches that were expanded before refresh. Parent
      // path-only links are rebuilt by parents() and never replace children.
      for(const id of branchesBefore){
        if(!active()||seq!==generation) return;
        const item=map.get(id); if(!item) continue;
        kids.delete(id); await children(item,0,true);
      }
      for(const id of expandedBefore){
        if(map.has(id) && !shown.has(id) && !branchesBefore.has(id)) shown.add(id);
      }
      if(active()&&seq===generation)paint();
    } else if(active()&&seq===generation && root.open) await children(row);
    if(restore && !refresh){
      for(const id of restore){
        if(!active()||seq!==generation)return;
        if(map.has(id)&&!shown.has(id))await children(map.get(id));
      }
    }
  }
  root.ontoggle=()=>{if(root.open&&!started)start();};
  if(history){root.open=true;root.prepend(button('返回上一层任务',history));}
  return root;
}
