// Resolve only IDs in current, authenticated Multica metadata. Never fetch document URLs.
const { UUID, MulticaError, command, readIssueRecord, invalid, unexpected } = require('./multica.cjs');
const { profileRevision } = require('./board-cache.cjs');
const { fetchAttachment } = require('./desktop-tools.cjs');
const { dispatchAccount } = require('./dispatch.cjs');

function durableLink(raw) {
  if (typeof raw!=='string'||raw.length>1024) return;
  try {
    const url=new URL(raw);
    if (url.protocol==='https:' && !url.search && !url.hash && !url.username && !url.password) return url.href;
  } catch {}
}
function documents(row,workspaceId=row.workspace_id) {
  return (Array.isArray(row.attachments) ? row.attachments : []).filter(a => UUID.test(a?.id || '') &&
    (!a.workspace_id || a.workspace_id===workspaceId) && (!a.issue_id || a.issue_id===(row.issue_id||row.id)) &&
    (!a.comment_id || (row.issue_id && a.comment_id===row.id)))
    .slice(0,48).map(a => ({ id:a.id.toLowerCase(), name:String(a.filename || '').slice(0,255),
      markdownUrl:durableLink(a.markdown_url),
      type:String(a.content_type || '').split(';')[0].toLowerCase().slice(0,80), bytes:Number(a.size_bytes) || 0 }));
}
async function verified({workspaceId,issueId,expectedAccount}, read) {
  if (![workspaceId,issueId,expectedAccount].every(id=>typeof id==='string' && UUID.test(id)))
    throw new MulticaError('MULTICA_ACCOUNT_CHANGED','无法核对工单账号，请刷新看板。');
  const revision = await profileRevision();
  const check = async () => {
    if ((await dispatchAccount()) !== expectedAccount || await profileRevision() !== revision)
      throw new MulticaError('MULTICA_ACCOUNT_CHANGED','账号已变化，请刷新看板。');
  };
  await check();
  const result = await read();
  await check();
  return result;
}
async function discussion({workspaceId,issueId}) {
  const rows = await command(['issue','comment','list',issueId,'--roots-only'], workspaceId);
  if (!Array.isArray(rows) || rows.some(row=>row?.issue_id!==issueId || !UUID.test(row.id))) throw unexpected();
  return rows;
}
async function boardDiscussion(params) {
  return verified(params, async () => {
    await readIssueRecord(params.issueId,params.workspaceId);
    const rows = await discussion(params);
    const comments=[];
    for (const row of rows.slice(-20)) {
      const text = String(row.content || '');
      const item = {id:row.id,content:text.slice(0,8000), truncated:text.length>8000 || !!row.content_truncated,
        authorType:['member','agent','system'].includes(row.author_type)?row.author_type:'unknown',
        author:['member','agent'].includes(row.author_type) && UUID.test(row.author_id||'')
          ? row.author_type+'/'+row.author_id.toLowerCase() : null, created:row.created_at,
        replies:Number(row.reply_count)||0, attachments:documents(row,params.workspaceId)};
      if (Buffer.byteLength(JSON.stringify([item,...comments]))>600000) break;
      comments.push(item);
    }
    return {comments,truncated:comments.length<rows.length};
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
  return verified(params, async()=>{
    const issue=await readIssueRecord(issueId,workspaceId);
    const owner=commentId ? (await discussion(params)).find(row=>row.id===commentId) : issue;
    const file=owner && documents(owner,workspaceId).find(item=>item.id===attachmentId);
    const kind=file && previewType(file);
    if (!kind || !file.name || /[\\/\x00-\x1f:]/.test(file.name)) unavailable();
    if (file.bytes>(imageTypes.has(kind)?512:128)*1024) throw new MulticaError('MULTICA_ATTACHMENT_TOO_LARGE','附件过大，请在原工单打开。');
    const result=await fetchAttachment({workspaceId,attachmentId});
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
}
module.exports={documents,verified,boardDiscussion,boardDocument};
