const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync(require.resolve('../plugin/board/issue-actions.js'),'utf8');
const {diagnostic}=vm.runInNewContext(source+'\nIssueActions',{});
test('diagnostic has a fixed vocabulary and never interpolates caller or receipt data',()=>{
  const sentinel='DO_NOT_SHARE_DEMO';
  const fields=['pluginVersion','mode','outcome','executionOutcome','deliveryStatus','resultEvidence','errorCode','targetName','taskId','issueId','teammateName','executionId','workspaceId','user','reason','message','content','profile','url','path','commentId','requestKey','token','writeStarted','legacyUncertain','canReassign'];
  assert.doesNotMatch(diagnostic({reviewBlock:sentinel}),/DO_NOT_SHARE_DEMO/);
  assert.match(diagnostic({reviewBlock:'REVIEW_HISTORY'}),/REVIEW_HISTORY/);
  const dirty=Object.fromEntries(fields.map(k=>[k,sentinel]));
  assert.equal(diagnostic(dirty),diagnostic({}));
  const summary=diagnostic({...dirty,mode:'project',outcome:'reply_unavailable',executionOutcome:'interrupted',resultEvidence:'partial',canReassign:false});
  assert.match(summary,/project/);assert.match(summary,/partial/);assert.doesNotMatch(summary,/DO_NOT_SHARE_DEMO/);
});

for(const mode of ['selection','async','denied','missing','failure'])test('copy only the safe diagnostic: '+mode,async()=>{
  let sink='',selected=false;const note={};
  const field={focus(){document.activeElement=this;},select(){selected=true;this.selectionStart=0;this.selectionEnd=this.value.length;}};
  const document={execCommand(command){assert.equal(command,'copy');if(mode==='selection'){sink=field.value;return true;}if(mode==='failure')throw Error();return false;}};
  const navigator=mode==='missing'?{}:{clipboard:{writeText(text){if(mode==='async'){sink=text;return Promise.resolve();}return Promise.reject(Error());}}};
  const ui=vm.runInNewContext(source+'\nIssueActions',{document,navigator});
  const result={mode:'project',outcome:'reply_unavailable',resultEvidence:'partial',executionOutcome:'cancelled',targetName:'DO_NOT_SHARE_DEMO'};
  await ui.copySummary(result,field,note);
  assert.equal(field.value,diagnostic(result));assert.ok(selected);
  if(['selection','async'].includes(mode)) {assert.equal(sink,field.value);assert.match(note.textContent,/已复制/);}
  else {assert.equal(sink,'');assert.match(note.textContent,/Ctrl\+C/);assert.doesNotMatch(note.textContent,/已复制/);}
});
