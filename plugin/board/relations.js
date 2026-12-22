function relationPanel(row,ws,active,navigate,history,restore){
  const make=(tag,text)=>{const n=document.createElement(tag);n.textContent=text;return n;};
  const button=(text,fn)=>{const b=make('button',text);b.className='more-action';b.onclick=fn;return b;};
  const root=make('details','');root.className='relations';
  const summary=make('summary','任务树'),body=make('div','');
  const status=make('p','');status.role='status';
  const currentId=row.id,map=new Map([[row.id,row]]),kids=new Map(),shown=new Set(),flights=new Map();
  const line=n=>[n.stage!=null?'阶段 '+n.stage:'',n.identifier,n.title,n.statusName||n.status].filter(Boolean).join(' · ');
  let generation=0,started=false,top=row,cycleShown=false;
  root.append(summary,button('刷新任务树',()=>start(true)),status,body);
  const read=(issueId,extra={})=>BoardBridge.read('boardRelations',{workspaceId:ws.id,issueId,...extra});
  function request(issueId,extra={},force=false){
    const key=ws.id+'\0'+issueId+'\0'+(extra.offset||0)+'\0'+(extra.children?'children':'item');
    const activeFlight=flights.get(key);
    if(activeFlight&&!force)return activeFlight;
    const flight=Promise.resolve().then(()=>read(issueId,extra)).finally(()=>{if(flights.get(key)===flight)flights.delete(key);});
    flights.set(key,flight);return flight;
  }
  function paint(){
    const parts=[],rendered=new Set();let count=0;cycleShown=false;
    function visit(item,ancestors,role){
      if(ancestors.has(item.id)){if(!cycleShown){parts.push(make('small','检测到循环关系，已停止展开。'));cycleShown=true;}return;}
      if(rendered.has(item.id))return;
      rendered.add(item.id);count++;
      const node=make('div','');node.className='relation-row';node.style.paddingInlineStart=Math.min(5,ancestors.size)*12+'px';
      const open=shown.has(item.id),isCurrent=item.id===currentId;
      const exp=button(open?'−':'+',()=>open?(shown.delete(item.id),paint()):children(item));
      exp.setAttribute('aria-expanded',String(open));exp.setAttribute('aria-label',(open?'收起 ':'展开 ')+item.identifier);node.append(exp);
      const label=make(isCurrent?'strong':'button',(isCurrent?'当前 · ':role+' · ')+line(item));
      if(isCurrent)label.setAttribute('aria-current','true');else{label.className='more-action';label.onclick=()=>navigate(item,[...shown]);}
      node.append(label);parts.push(node);
      if(!open)return;
      const branch=kids.get(item.id);
      if(!branch||branch.state==='loading'){parts.push(make('small','读取中'));return;}
      if(branch.state==='unavailable'){parts.push(make('small','无法读取'));return;}
      const path=new Set(ancestors);path.add(item.id);
      if(branch.empty&&!branch.pathChild)parts.push(make('small','无子任务'));
      for(const child of branch.rows)visit(child,path,'子任务');
      if(branch.partial)parts.push(make('small','部分子任务未完整读取。'));
      if(branch.offset<branch.total)parts.push(button('更多子任务',()=>children(item,branch.offset)));
    }
    visit(top,new Set(),top.id===currentId?'当前':'父任务');
    if(top.parent&&!map.has(top.parent))parts.unshift(button('父任务：'+top.parent,()=>parents(1)));
    summary.textContent='任务树 · '+count+' 个节点 · '+(top.id===currentId?'当前':'父任务 / 当前');
    body.replaceChildren(...parts);
  }
  async function children(item,offset=0,force=false){
    const existing=kids.get(item.id);
    if(existing&&!offset&&!existing.pathOnly&&!force){shown.add(item.id);paint();return;}
    const seq=generation;shown.add(item.id);const pathChild=existing?.pathChild;
    kids.set(item.id,{rows:existing&&!offset&&!existing.pathOnly?existing.rows:[],total:existing?.total||0,offset:offset||0,partial:false,pathChild,pathOnly:Boolean(pathChild&&existing?.pathOnly),state:'loading',empty:false});paint();
    try{
      const data=await request(item.id,{children:true,offset},force);if(!active()||seq!==generation)return;
      const entries=new Map((offset?kids.get(item.id)?.rows||[]:[]).filter(n=>n.id!==pathChild?.id).map(n=>[n.id,n]));
      const raw=Array.isArray(data.children)?data.children:[];
      for(const child of raw){if(!child?.id||child.id===item.id||child.parent_issue_id&&child.parent_issue_id!==item.id)continue;entries.set(child.id,child);map.set(child.id,child);}
      if(pathChild&&!entries.has(pathChild.id))entries.set(pathChild.id,pathChild);
      kids.set(item.id,{rows:[...entries.values()],total:Number.isSafeInteger(data.total)?data.total:entries.size,offset:(offset||0)+raw.length,partial:data.partial===true,pathChild,pathOnly:false,state:raw.length?'loaded':'empty',empty:raw.length===0});paint();
    }catch{if(active()&&seq===generation){kids.set(item.id,{rows:pathChild?[pathChild]:[],total:0,offset:0,partial:false,pathChild,pathOnly:false,state:'unavailable',empty:false});status.textContent='子任务无法读取，请稍后手动刷新。';paint();}}
  }
  async function parents(limit,force=false){
    const seq=generation;
    for(let i=0;i<limit&&top.parent;i++){
      const prior=top;if(map.has(prior.parent)){if(!cycleShown)status.textContent='检测到循环关系。';break;}
      try{
        const result=await request(prior.parent,{},force);if(!active()||generation!==seq||top!==prior)return;
        const parent=result.item;if(!parent?.id)break;map.set(parent.id,parent);top=parent;shown.add(parent.id);
        kids.set(parent.id,{rows:[prior],total:1,offset:1,partial:false,pathChild:prior,pathOnly:true,state:'loaded',empty:false});
      }catch{if(active()&&generation===seq)status.textContent='父任务无法读取，请稍后手动刷新。';break;}
    }
    if(active()&&generation===seq)paint();
  }
  async function start(refresh=false){
    const seq=++generation;started=true;status.textContent='';
    const directParentId=row.parent;
    const expandedBefore=[...shown],branchesBefore=new Set([...expandedBefore].filter(id=>!kids.get(id)?.pathOnly));
    if(!refresh){map.clear();kids.clear();shown.clear();body.replaceChildren();top=row;map.set(row.id,row);}
    if(refresh){
      try{const data=await request(row.id,{},true);if(!active()||seq!==generation)return;Object.assign(row,data.item);map.clear();kids.clear();shown.clear();body.replaceChildren();top=row;map.set(row.id,row);}
      catch{if(active()&&seq===generation)status.textContent='任务无法读取，请手动刷新。';return;}
    }
    if(!refresh)shown.delete(currentId);
    paint();await parents(5,refresh);
    if(active()&&seq===generation&&root.open&&directParentId){
      const parentBranch=kids.get(directParentId),parentNode=map.get(directParentId);
      if(parentNode&&(parentBranch?.pathOnly||!parentBranch))await children(parentNode,0,true);
    }
    if(refresh){
      for(const id of branchesBefore){if(!active()||seq!==generation)return;const item=map.get(id);if(item){kids.delete(id);await children(item,0,true);}}
      for(const id of expandedBefore)if(map.has(id)&&!shown.has(id)&&!branchesBefore.has(id))shown.add(id);
      if(active()&&seq===generation)paint();
    }else if(active()&&seq===generation&&root.open)await children(row);
    if(restore&&!refresh)for(const id of restore){if(!active()||seq!==generation)return;if(map.has(id)&&!shown.has(id))await children(map.get(id));}
  }
  root.ontoggle=()=>{if(root.open&&!started)start();};
  if(history){root.open=true;root.prepend(button('返回上一层任务',history));}
  return root;
}
