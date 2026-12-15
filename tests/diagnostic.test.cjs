const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../plugin/board/issue-actions.js'),'utf8');
const {diagnostic}=vm.runInNewContext(source+'\nIssueActions',{});
test('diagnostic has a fixed vocabulary and never interpolates caller or receipt data',()=>{
  const sentinel='DO_NOT_SHARE_DEMO';
  const fields=['pluginVersion','mode','outcome','executionOutcome','deliveryStatus','resultEvidence','errorCode','targetName','taskId','issueId','teammateName','executionId','workspaceId','user','reason','message','content','profile','url','path','commentId','requestKey','token','writeStarted','legacyUncertain','canReassign'];
  const dirty=Object.fromEntries(fields.map(k=>[k,sentinel]));
  assert.equal(diagnostic(dirty),diagnostic({}));
  const summary=diagnostic({...dirty,mode:'project',outcome:'reply_unavailable',executionOutcome:'interrupted',resultEvidence:'partial',canReassign:false});
  assert.match(summary,/project/);assert.match(summary,/partial/);assert.doesNotMatch(summary,/DO_NOT_SHARE_DEMO/);
});
