// Resolve only IDs in current, authenticated Multica metadata. Never fetch document URLs.
const { UUID, MulticaError, command, readIssueRecord, statusFields, invalid, unexpected } = require('./multica.cjs');
const { profileRevision } = require('./board-cache.cjs');
const { fetchAttachment } = require('./desktop-tools.cjs');
const { dispatchAccount } = require('./dispatch.cjs');

function durableLink(raw) {
  if (typeof raw!=='string'||raw.length>2048) return;
  // Keep only an attachment path as an alias. Signed query strings are
  // intentionally discarded, and arbitrary external URLs never enter the
  // worker or the preview cache.
  try {
    const url=new URL(raw, 'https://multica.invalid');
    if (url.username || url.password) return;
    const match=url.pathname.match(/(?:^|\/)api\/(?:v\d+\/)?attachments\/([a-f\d-]{36})(?:\/download)?\/?$/i);
    if (match) return '/api/attachments/'+match[1].toLowerCase();
  } catch {}
}
function documents(row,workspaceId=row.workspace_id) {
  return (Array.isArray(row.attachments) ? row.attachments : []).filter(a => UUID.test(a?.id || '') &&
    (!a.workspace_id || (typeof a.workspace_id==='string' && a.workspace_id.toLowerCase()===String(workspaceId).toLowerCase())) &&
    (!a.issue_id || (typeof a.issue_id==='string' && a.issue_id.toLowerCase()===String(row.issue_id||row.id).toLowerCase())) &&
    (!a.comment_id || (row.id && typeof a.comment_id==='string' && a.comment_id.toLowerCase()===String(row.id).toLowerCase())))
    .slice(0,48).map(a => ({ id:a.id.toLowerCase(), name:String(a.filename || '').slice(0,255),
      version:String(a.sha256 || a.updated_at || a.created_at || '').slice(0,100),
      markdownUrl:durableLink(a.markdown_url),
      type:String(a.content_type || '').split(';')[0].toLowerCase().slice(0,80), bytes:Number(a.size_bytes) || 0 }));
}
// A flight never outlives its request. No cached metadata grants access to image bytes.
const flights=new Map();
function shared(key,read){
  if(!key)return read();
  if(!flights.has(key))flights.set(key,Promise.resolve().then(read).finally(()=>flights.delete(key)));
  return flights.get(key);
}
const images=new Map();
let retained=0, epoch=0;
function forget(key){const e=images.get(key);if(e){images.delete(key);retained-=e.size;}}
function clearImages(){epoch++;images.clear();retained=0;}
function keep(key,value){
  forget(key);
  const size=value.content.length;
  images.set(key,{value,size,until:Date.now()+45000});retained+=size;
  while(images.size>24 || retained>8*1024*1024)forget(images.keys().next().value);
  const timer=setTimeout(()=>{const e=images.get(key);if(e && e.until<=Date.now())forget(key);},45050);
  timer.unref?.();
}
async function verified(params, read) {
  const {workspaceId,issueId,expectedAccount,viewId,readId}=params;
  if (![workspaceId,issueId,expectedAccount].every(id=>typeof id==='string' && UUID.test(id)))
    throw new MulticaError('MULTICA_ACCOUNT_CHANGED','无法核对工单账号，请刷新看板。');
  const revision=await profileRevision(), generation=epoch;
  const scope=revision && viewId ? JSON.stringify([generation,revision,viewId,expectedAccount,workspaceId,issueId]):null;
  const group=scope && readId ? scope+':'+readId:null;
  const check=async phase=>{
    const account=await shared(group && group+phase,dispatchAccount);
    if(account!==expectedAccount || await profileRevision()!==revision) {
      clearImages();throw new MulticaError('MULTICA_ACCOUNT_CHANGED','账号已变化，请刷新看板。');
    }
  };
  const [_,workspaces]=await Promise.all([check(':before'),viewId && shared(group && group+':access',()=>command(['workspace','list']))]);
  if(viewId){
    if(!Array.isArray(workspaces)||!workspaces.some(w=>w.id===workspaceId)){
      clearImages();throw new MulticaError('MULTICA_WORKSPACE_DENIED','当前工作区访问权限已变化。');
    }
  }
  const result=await read(group,scope);
  await check(':after');
  return result;
}
function currentIssue(p,group){return shared(group && group+':issue',()=>readIssueRecord(p.issueId,p.workspaceId));}
async function discussion({workspaceId,issueId},thread,summary=false) {
  if(thread && !UUID.test(thread)) invalid('讨论编号无效。');
  const flags=thread?['--thread',thread,'--full']:['--roots-only',...(summary?['--summary']:[])];
  const rows=await command(['issue','comment','list',issueId,...flags],workspaceId);
  if (!Array.isArray(rows) || rows.some(row=>row?.issue_id!==issueId || (row.workspace_id && row.workspace_id!==workspaceId) || !UUID.test(row.id))) throw unexpected();
  const unique=new Map(rows.map(row=>[row.id,row]));
  if(thread){
    const root=unique.get(thread);
    if(!root || root.parent_id)unavailable();
    const children=new Map();
    for(const row of unique.values()){
      if(!children.has(row.parent_id))children.set(row.parent_id,[]);
      children.get(row.parent_id).push(row);
    }
    const connected=[root];
    for(const row of connected)connected.push(...(children.get(row.id)||[]));
    if(connected.length!==unique.size)unavailable();
    return connected;
  }
  return [...unique.values()].filter(row=>!row.parent_id);
}
function present(row,workspaceId){
  const text=String(row.content||'');
  return {id:row.id,parent:row.parent_id||null,content:text,truncated:!!row.content_truncated,
    authorType:['member','agent','system'].includes(row.author_type)?row.author_type:'unknown',
    author:['member','agent'].includes(row.author_type)&&UUID.test(row.author_id||'')?row.author_type+'/'+row.author_id.toLowerCase():null,
    created:row.created_at,updated:row.updated_at,activity:row.last_activity_at,
    replies:Number(row.reply_count)||0,attachments:documents(row,workspaceId)};
}
async function boardDiscussion(params) {
  return verified(params,async group=>{
    await currentIssue(params,group);
    const thread=params.threadId;
    const rows=await discussion(params,thread,Boolean(params.summary));
    const comments=[];
    const offset=Number.isSafeInteger(params.offset)&&params.offset>=0?params.offset:0;
    const ordered=thread || !params.summary ? rows : rows.sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at));
    let size=0;
    for(const row of ordered.slice(offset,offset+40)){
      const item=present(row,params.workspaceId);
      const bytes=Buffer.byteLength(JSON.stringify(item));
      if(size+bytes>620000 && comments.length)break;
      if(bytes>620000){item.content=item.content.slice(0,85000);item.truncated=true;}
      size+=bytes;comments.push(item);
    }
    const next=offset+comments.length;
    const summary=!thread && params.summary ? ordered.map(r=>[r.id,Number(r.reply_count)||0,r.last_activity_at||r.updated_at||null]):undefined;
    const complete=summary && Buffer.byteLength(JSON.stringify(summary))<240000;
    return {comments:params.poll?[]:comments,summary:complete?summary:undefined,total:rows.length,next:next<rows.length?next:null,
      truncated:Boolean((summary&&!complete)||(thread && (rows[0].folded_count || rows[0].reply_count>rows.length-1)))};
  });
}
function treeItem(row,workspaceId,stage){
  const status = statusFields(row);
  if(!UUID.test(row.id)||String(row.workspace_id||'').toLowerCase()!==String(workspaceId||'').toLowerCase()||typeof row.identifier!=='string'||typeof row.title!=='string')throw unexpected();
  return {id:row.id,identifier:row.identifier,title:row.title.slice(0,300),status:status.key||null,statusKey:status.key||null,
    statusName:status.name||status.key||null,statusCategory:status.category,status_category:status.category,
    statusColor:status.color,status_color:status.color,
    parent:UUID.test(row.parent_issue_id||'')?row.parent_issue_id:null,stage:stage??row.stage??null};
}
async function boardRelations(p){
  return verified(p,async group=>{
    const root=await currentIssue(p,group);
    const item=treeItem(root,p.workspaceId);
    if(!p.children)return {item};
    const response=await command(['issue','children',p.issueId],p.workspaceId);
    if(!Array.isArray(response?.stages)||!Array.isArray(response?.unstaged))throw unexpected();
    const nodes=new Map();
    for(const stage of [...response.stages,{issues:response.unstaged}]){
      if(!Array.isArray(stage.issues))throw unexpected();
      for(const row of stage.issues){
        if(row.id===p.issueId||nodes.has(row.id)||row.parent_issue_id&&row.parent_issue_id!==p.issueId)continue;
        nodes.set(row.id,treeItem(row,p.workspaceId,stage.stage));
      }
    }
    const offset=Number.isSafeInteger(p.offset)&&p.offset>=0?p.offset:0;
    const total=Number.isSafeInteger(response.total)&&response.total>=nodes.size?response.total:nodes.size;
    return {item,total,children:[...nodes.values()].slice(offset,offset+40),partial:total>nodes.size};
  });
}
const imageTypes = new Map([['image/jpeg','ffd8ff'],['image/png','89504e470d0a1a0a'],['image/gif','47494638'],['image/webp','52494646']]);
function previewType(file) {
  if (imageTypes.has(file.type)) return file.type;
  if (!['text/plain','text/markdown','text/x-markdown','text/html','application/octet-stream',''].includes(file.type)) return null;
  if (/\.html?$/i.test(file.name)) return 'html';
  if (/\.(md|markdown)$/i.test(file.name)) return 'markdown';
  if (/\.txt$/i.test(file.name)) return 'text';
  return null;
}
function unavailable() {throw new MulticaError('MULTICA_PREVIEW_UNAVAILABLE','附件不可用或格式不支持，请在原工单查看。');}
async function boardDocument(params) {
  const {workspaceId,issueId,commentId,attachmentId}=params;
  if (typeof attachmentId!=='string' || !UUID.test(attachmentId) || (commentId && !UUID.test(commentId))) invalid('附件编号无效。');
  let key, generation=epoch;
  const value=await verified(params, async(group,scope)=>{
    const [issue,rows]=await Promise.all([currentIssue(params,group),commentId && shared(group && group+':roots:'+(params.threadId||''),()=>discussion(params,params.threadId))]);
    const owner=commentId ? rows.find(row=>row.id===commentId) : issue;
    const file=owner && documents(owner,workspaceId).find(item=>item.id===attachmentId);
    const kind=file && previewType(file);
    if (!kind || !file.name || /[\\/\x00-\x1f:]/.test(file.name)) unavailable();
    if (file.bytes>(imageTypes.has(kind)?512:128)*1024) throw new MulticaError('MULTICA_ATTACHMENT_TOO_LARGE','附件过大，请在原工单打开。');
    const signature=[commentId,params.threadId,attachmentId,file.name,file.type,file.bytes,file.version,owner.updated_at];
    const stamp=file.version||owner.updated_at;
    key=scope && imageTypes.has(kind) && stamp ? JSON.stringify([scope,...signature]):null;
    const hit=key && images.get(key);
    if(hit && hit.until>Date.now()){
      images.delete(key);images.set(key,hit);key=null;return hit.value;
    }
    const result=await shared(group && JSON.stringify([group,...signature]),()=>fetchAttachment({workspaceId,attachmentId}));
    if (result.workspaceId!==workspaceId || result.originalFilename!==file.name ||
        result.attachmentId?.toLowerCase()!==attachmentId || result.bytes>524288 || (file.bytes && result.bytes!==file.bytes)) unavailable();
    const data=Buffer.from(result.content,'base64');
    if (!data.length || data.length!==result.bytes) unavailable();
    if (imageTypes.has(kind)) {
      if (!data.subarray(0,8).toString('hex').startsWith(imageTypes.get(kind)) ||
          (kind==='image/webp' && data.toString('ascii',8,12)!=='WEBP')) unavailable();
    } else {
      try {new TextDecoder('utf-8',{fatal:true}).decode(data);} catch {unavailable();}
      if (data.includes(0) || data.length>128*1024) throw new MulticaError('MULTICA_PREVIEW_UNAVAILABLE','仅支持 128 KiB 以内的 UTF-8 文档。');
    }
    return {kind,content:result.content};
  });
  if(key && generation===epoch)keep(key,value);
  return value;
}
module.exports={documents,verified,boardDiscussion,boardDocument,boardRelations,clearImages};
