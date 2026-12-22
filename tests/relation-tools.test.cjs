const test=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {createRelationTools}=require('../plugin/node/relation-tools.cjs');
function setup(){
  const ws=randomUUID(),parent=randomUUID(),a=randomUUID(),b=randomUUID(),account=randomUUID(),rows=new Map();
  const make=(id,identifier,status='todo',p=null)=>({id,workspace_id:ws,identifier,title:identifier,status,status_category:'started',parent_issue_id:p,updated_at:'v1'});
  rows.set(parent,make(parent,'P-1'));rows.set(a,make(a,'P-2','todo',parent));rows.set(b,make(b,'P-3','done',parent));
  const cli=async(args)=>{if(args[0]==='user')return {id:account};if(args[0]==='issue'&&args[1]==='children')return {stages:[{stage:1,issues:[rows.get(a),rows.get(b)]}],unstaged:[],total:2};if(args[0]==='issue'&&args[1]==='status'){rows.get(args[2]).status=args[3];rows.get(args[2]).status_category=args[3]==='done'?'done':'started';return {};}throw Error(args.join(' '));};
  const api=createRelationTools({cli,read:async(id)=>rows.get(id),statuses:async()=>[{key:'todo',name:'Todo',category:'started'},{key:'done',name:'Done',category:'done'}]});return {api,ws,parent,a,b,rows};
}
test('relation overview from a child returns direct parent and all siblings',async()=>{const f=setup();const out=await f.api.boardRelationOverview({workspaceId:f.ws,issueId:f.a});assert.equal(out.scopeParent.id,f.parent);assert.equal(out.current.id,f.a);assert.equal(out.children.length,2);assert.equal(out.complete,true);assert.equal(out.children[1].status,'done');assert.equal(out.evidence.childCount,2);});
test('child updates are independent and parent updates only after all children verify',async()=>{const f=setup();const preview=await f.api.previewRelationUpdates({workspaceId:f.ws,issueId:f.a,updates:[{issueId:f.a,status:'done'},{issueId:f.b,status:'done'}],parentStatus:'done',parentAcceptance:'confirmed'});const out=await f.api.commitRelationUpdates({workspaceId:f.ws,issueId:f.a,updates:preview.updates,snapshot:preview.snapshot,accountHash:preview.relation.accountHash,parentStatus:'done',parentAcceptance:'confirmed'});assert.equal(out.results.length,2);assert.equal(out.parentResult?.outcome,'verified');});
