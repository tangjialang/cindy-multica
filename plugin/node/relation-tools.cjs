const { createHash } = require('node:crypto');
const { command, UUID, readIssueRecord, summarize, statusFields, validateStatus, invalid, MulticaError } = require('./multica.cjs');

const uuid=value=>typeof value==='string'&&UUID.test(value)?value.toLowerCase():null;
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const rowView=(row,workspaceId)=>{const status=statusFields(row);return {...summarize(row,workspaceId),status:status.key||null,statusName:status.name||status.key||null,statusCategory:status.category||null,statusColor:status.color||null,parentIssueId:uuid(row.parent_issue_id),blockers:Number.isSafeInteger(row.blocked_count)?row.blocked_count:0};};

function createRelationTools({cli=command,read=readIssueRecord}={}){
  async function overview({workspaceId,issueId,maxPages=10}){
    workspaceId=uuid(workspaceId);issueId=uuid(issueId);if(!workspaceId||!issueId)invalid('工作区和工单必须使用 UUID。');
    if(!Number.isSafeInteger(maxPages)||maxPages<1||maxPages>20)invalid('maxPages 必须为 1 至 20。');
    const current=rowView(await read(issueId,workspaceId),workspaceId);const parents=[];const seen=new Set([issueId]);let parent=current.parentIssueId;
    while(parent&&parents.length<20){if(seen.has(parent)){parents.push({cycle:true,id:parent});break;}seen.add(parent);const row=rowView(await read(parent,workspaceId),workspaceId);parents.push(row);parent=row.parentIssueId;}
    const response=await cli(['issue','children',issueId],workspaceId);if(!Array.isArray(response?.stages)||!Array.isArray(response?.unstaged))throw new MulticaError('MULTICA_RELATION_RESPONSE','任务关系返回无法识别。');
    const map=new Map();for(const stage of [...response.stages,{issues:response.unstaged}])for(const raw of Array.isArray(stage.issues)?stage.issues:[]){const id=uuid(raw?.id);if(!id||id===issueId||map.has(id)||raw.parent_issue_id&&uuid(raw.parent_issue_id)!==issueId)continue;map.set(id,rowView(raw,workspaceId));}
    const total=Number.isSafeInteger(response.total)&&response.total>=map.size?response.total:map.size;const children=[...map.values()].slice(0,maxPages*40);
    const account=uuid((await cli(['user','profile','get']))?.id);return {workspaceId,current,parents,children,total,offset:children.length,partial:total>children.length,complete:total<=children.length,cycle:parents.some(row=>row.cycle===true),accountHash:account?digest(account):null,evidence:{currentStatus:current.status,currentUpdatedAt:current.updated_at||null,childCount:children.length},blockers:children.filter(row=>row.blockers>0).map(row=>({identifier:row.identifier,count:row.blockers}))};
  }
  async function previewUpdates(input){
    const relation=await overview(input);if(!Array.isArray(input.updates)||!input.updates.length||input.updates.length>100)invalid('updates 必须包含 1 至 100 项。');
    const known=new Map([relation.current,...relation.parents,...relation.children].filter(row=>row?.id).map(row=>[row.id,row]));
    const updates=input.updates.map(row=>{const id=uuid(row?.issueId),status=typeof row?.status==='string'?validateStatus(row.status):null;if(!id||!status||!known.has(id))invalid('更新目标必须属于当前关系快照。');return {issueId:id,status,identifier:known.get(id).identifier};});
    return {snapshot:digest([relation.workspaceId,relation.current.id,relation.current.updated_at,relation.children.map(row=>[row.id,row.updated_at]),updates]),relation,updates,parentIssueId:relation.current.id};
  }
  async function commitUpdates(input){
    const prepared=await previewUpdates(input);if(input.snapshot&&input.snapshot!==prepared.snapshot)throw new MulticaError('MULTICA_RELATION_CHANGED','关系快照已变化，请重新预览。');if(input.accountHash&&input.accountHash!==prepared.relation.accountHash)throw new MulticaError('MULTICA_ACCOUNT_CHANGED','账号已变化，请重新预览。');
    const results=[];for(const update of prepared.updates){try{await cli(['issue','status',update.issueId,update.status,'--no-start'],prepared.relation.workspaceId);const row=rowView(await read(update.issueId,prepared.relation.workspaceId),prepared.relation.workspaceId);results.push({ ...update,outcome:row.status===update.status?'verified':'mismatch'});}catch(error){results.push({...update,outcome:'failed',errorCode:error.code});}}
    const children=prepared.relation.children.filter(row=>row.id!==prepared.parentIssueId);const allRequired=children.length>0&&children.every(row=>results.some(result=>result.issueId===row.id&&result.outcome==='verified'));
    let parentResult=null;if(allRequired&&input.parentStatus){const parentStatus=validateStatus(input.parentStatus);await cli(['issue','status',prepared.parentIssueId,parentStatus,'--no-start'],prepared.relation.workspaceId);const row=rowView(await read(prepared.parentIssueId,prepared.relation.workspaceId),prepared.relation.workspaceId);parentResult={issueId:prepared.parentIssueId,status:parentStatus,outcome:row.status===parentStatus?'verified':'mismatch'};}
    return {workspaceId:prepared.relation.workspaceId,results,parentResult,allRequired,relation:await overview({workspaceId:prepared.relation.workspaceId,issueId:prepared.parentIssueId})};
  }
  return {boardRelationOverview:overview,previewRelationUpdates:previewUpdates,commitRelationUpdates:commitUpdates};
}
module.exports={createRelationTools};
