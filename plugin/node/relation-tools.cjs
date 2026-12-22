const { createHash } = require('node:crypto');
const { command, UUID, readIssueRecord, summarize, statusFields, statusDirectory, validateStatus, invalid, MulticaError } = require('./multica.cjs');

const uuid=value=>typeof value==='string'&&UUID.test(value)?value.toLowerCase():null;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function terminal(row,directory=[]){
  const key=String(row?.status||'').toLowerCase();
  const match=directory.find(item=>String(item?.key||'').toLowerCase()===key);
  if(!match)return false;
  const values=[match.category,match.name,key].map(value=>String(value||'').toLowerCase());
  if(values.some(value=>/^(?:cancel(?:led|ed)?|fail(?:ed|ure)?|block(?:ed)?|unknown|incomplete|not[_ -]?(?:done|complete)|unfinished|pending)$/.test(value)))return false;
  const terminalWords=new Set(['done','complete','completed','success','succeeded','successful','finished','terminal']);
  return values.some(value=>terminalWords.has(value));
}
const rowView=(row,workspaceId)=>{const status=statusFields(row);return {...summarize(row,workspaceId),status:status.key||null,statusName:status.name||status.key||null,statusCategory:status.category||null,statusColor:status.color||null,parentIssueId:uuid(row.parent_issue_id),blockers:Number.isSafeInteger(row.blocked_count)?row.blocked_count:0,updatedAt:row.updated_at||null,terminal:terminal({...row,status:status.key,statusCategory:status.category})};};

function createRelationTools({cli=command,read=readIssueRecord,statuses=statusDirectory}={}){
  async function readBound(issueId,workspaceId){
    const row=await read(issueId,workspaceId);
    if(uuid(row?.id)!==issueId)throw new MulticaError('MULTICA_RELATION_ID_MISMATCH','工单读回身份与请求不一致。');
    return row;
  }
  async function childrenOf(parentId,workspaceId){
    const response=await cli(['issue','children',parentId],workspaceId);
    if(!Array.isArray(response?.stages)||!Array.isArray(response?.unstaged))throw new MulticaError('MULTICA_RELATION_RESPONSE','任务关系返回无法识别。');
    const map=new Map();for(const stage of [...response.stages,{issues:response.unstaged}])for(const raw of Array.isArray(stage.issues)?stage.issues:[]){const id=uuid(raw?.id);if(!id||id===parentId||map.has(id)||uuid(raw.parent_issue_id)!==parentId)continue;map.set(id,rowView(raw,workspaceId));}
    const total=Number.isSafeInteger(response.total)&&response.total>=map.size?response.total:map.size;const next=Number.isSafeInteger(response.next_offset)?response.next_offset:null;return {children:[...map.values()],total,next,partial:Boolean(response.has_more||next!==null&&next<total)};
  }
  async function overview({workspaceId,issueId,maxPages=10}){
    workspaceId=uuid(workspaceId);issueId=uuid(issueId);if(!workspaceId||!issueId)invalid('工作区和工单必须使用 UUID。');
    if(!Number.isSafeInteger(maxPages)||maxPages<1||maxPages>20)invalid('maxPages 必须为 1 至 20。');
    const current=rowView(await readBound(issueId,workspaceId),workspaceId);const directParentId=current.parentIssueId;let scopeParent=current,childrenResult={children:[],total:0,next:null,partial:false};
    if(directParentId){scopeParent=rowView(await readBound(directParentId,workspaceId),workspaceId);childrenResult=await childrenOf(directParentId,workspaceId);}
    const parents=[];const seen=new Set([issueId]);let ancestor=directParentId;
    while(ancestor&&parents.length<20){if(seen.has(ancestor)){parents.push({cycle:true,id:ancestor});break;}seen.add(ancestor);const row=rowView(await readBound(ancestor,workspaceId),workspaceId);parents.push(row);ancestor=row.parentIssueId;}
    let directory=[];let directoryAvailable=true;try{directory=await statuses(workspaceId);}catch{directoryAvailable=false;}
    const account=uuid((await cli(['user','profile','get']))?.id);
    if(!account)throw new MulticaError('MULTICA_ACCOUNT_UNAVAILABLE','无法核对当前账号。');
    const mark=row=>({...row,terminal:directoryAvailable&&terminal(row,directory)});const markedCurrent=mark(current),markedParent=mark(scopeParent),markedParents=parents.map(row=>row.cycle?row:mark(row)),children=childrenResult.children.slice(0,maxPages*40).map(mark);const total=childrenResult.total;return {workspaceId,current:markedCurrent,scopeParent:markedParent,parents:markedParents,children,total,offset:children.length,partial:childrenResult.partial||total>children.length,complete:!childrenResult.partial&&total<=children.length,cycle:parents.some(row=>row.cycle===true),directoryAvailable,accountHash:digest(account),evidence:{currentStatus:markedCurrent.status,currentUpdatedAt:markedCurrent.updatedAt,parentId:directParentId,childCount:children.length},blockers:[...(markedParent.blockers>0?[{identifier:markedParent.identifier,count:markedParent.blockers}]:[]),...children.filter(row=>row.blockers>0).map(row=>({identifier:row.identifier,count:row.blockers}))]};
  }
  async function previewUpdates(input){
    const relation=await overview(input);if(relation.cycle||relation.partial||!relation.complete)throw new MulticaError('MULTICA_RELATION_INCOMPLETE','关系分页不完整或存在循环，不能准备父子更新。');if(relation.blockers.length)throw new MulticaError('MULTICA_RELATION_BLOCKED','子项存在阻塞项，不能准备父项更新。');
    if(!Array.isArray(input.updates)||!input.updates.length||input.updates.length>100)invalid('updates 必须包含 1 至 100 项。');
    const known=new Map(relation.children.map(row=>[row.id,row]));const updates=input.updates.map(row=>{const id=uuid(row?.issueId),status=typeof row?.status==='string'?validateStatus(row.status):null;if(!id||!status||!known.has(id))invalid('更新目标必须是直接父下的子工单，不能更新当前或祖先。');return {issueId:id,status,identifier:known.get(id).identifier};});
    if(new Set(updates.map(row=>row.issueId)).size!==updates.length)invalid('更新目标不能重复。');
    if(input.parentStatus&&input.parentAcceptance!=='confirmed')throw new MulticaError('MULTICA_PARENT_ACCEPTANCE_REQUIRED','父项更新需要明确父验收批准。');
    const required=relation.children.filter(row=>!row.terminal).map(row=>row.id);return {snapshot:digest([relation.workspaceId,relation.current.id,relation.scopeParent.id,relation.current.updatedAt,relation.scopeParent.updatedAt,relation.children.map(row=>[row.id,row.updatedAt,row.status,row.terminal]),relation.accountHash,updates,input.parentStatus||'',input.parentAcceptance||'']),relation,updates,parentIssueId:relation.scopeParent.id,required};
  }
  async function commitUpdates(input){
    const prepared=await previewUpdates(input);if(input.snapshot!==prepared.snapshot||input.accountHash!==prepared.relation.accountHash)throw new MulticaError('MULTICA_RELATION_CHANGED','关系快照或账号已变化，请重新预览。');
    const results=[];
    for(const update of prepared.updates){
      const before=prepared.relation.children.find(row=>row.id===update.issueId);
      if(before?.terminal&&before.status===update.status){results.push({...update,outcome:'already_completed'});continue;}
      try{
        await cli(['issue','status',update.issueId,update.status,'--no-start'],prepared.relation.workspaceId);
        const readBack=rowView(await readBound(update.issueId,prepared.relation.workspaceId),prepared.relation.workspaceId);
        if(readBack.parentIssueId!==prepared.parentIssueId||readBack.status!==update.status){
          results.push({...update,outcome:'mismatch',errorCode:'MULTICA_RELATION_STATUS_MISMATCH'});
        }else results.push({...update,outcome:'verified'});
      }catch(error){results.push({...update,outcome:'failed',errorCode:error.code});}
    }
    const current=await overview({workspaceId:prepared.relation.workspaceId,issueId:prepared.relation.current.id});const oldIds=prepared.relation.children.map(row=>row.id).sort().join(','),newIds=current.children.map(row=>row.id).sort().join(',');if(current.partial||current.cycle||oldIds!==newIds||current.scopeParent.updatedAt!==prepared.relation.scopeParent.updatedAt)throw new MulticaError('MULTICA_RELATION_CHANGED','关系、分页或父项已变化，请重新预览。');const allRequired=prepared.required.every(id=>{const row=current.children.find(item=>item.id===id);const result=results.find(item=>item.issueId===id);return row?.terminal===true&&(result?.outcome==='verified'||result?.outcome==='already_completed');})&&current.children.length>0&&current.children.every(row=>row.terminal===true)&&current.blockers.length===0;
    let parentResult=null;if(allRequired&&input.parentStatus){const parentStatus=validateStatus(input.parentStatus);const latestParent=current.scopeParent;if(latestParent.id!==prepared.parentIssueId||latestParent.updatedAt!==prepared.relation.scopeParent.updatedAt)throw new MulticaError('MULTICA_RELATION_CHANGED','父项已变化，不能更新。');await cli(['issue','status',prepared.parentIssueId,parentStatus,'--no-start']);const row=rowView(await readBound(prepared.parentIssueId,prepared.relation.workspaceId),prepared.relation.workspaceId);parentResult={issueId:prepared.parentIssueId,status:parentStatus,outcome:row.status===parentStatus?'verified':'mismatch'};}
    return {workspaceId:prepared.relation.workspaceId,results,parentResult,allRequired,relation:current};
  }
  return {boardRelationOverview:overview,previewRelationUpdates:previewUpdates,commitRelationUpdates:commitUpdates};
}
module.exports={createRelationTools};
