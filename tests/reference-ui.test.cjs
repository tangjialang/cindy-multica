const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const source=fs.readFileSync('plugin/ui/reference.html','utf8');
const boardReference=fs.readFileSync('plugin/board/reference.js','utf8');
const mainSource=fs.readFileSync('plugin/main.js','utf8');
const manifest=require('../plugin/ghost.json');
test('reference picker persists session-bound instance and workspace selections',()=>{
  assert.match(source,/sessionStorage/);
  assert.match(source,/selectionKey\(value=instance.value\)/);
  assert.match(source,/clearSelection()/);
  assert.match(source,/loadSelection()/);
  assert.match(source,/clearSpaceSelection()/);
  assert.match(source,/data.stale==='space'/);
  assert.match(source,/更多请搜索/);
  assert.match(source,/localStorage/);
  assert.match(source,/multica-reference:v2:/);
  assert.match(source,/function stores()/);
  assert.match(source,/agent-hint/);
  assert.match(source,/requestController/);
  assert.match(source,/requestGeneration/);
  assert.match(source,/AbortController/);
  assert.match(source,/generation!==requestGeneration/);
  assert.match(source,/status-category/);
  assert.match(source,/localResult/);
  assert.match(source,/已使用最近结果/);
  assert.match(source,/referenceHash/);
  assert.match(source,/metadata/);
  assert.match(mainSource,/reference-associations/);
});
test('reference picker exposes safe scope tabs and keeps draft append host-bound',()=>{
  assert.match(source,/data-scope="assigned"/);
  assert.match(source,/data-scope="created"/);
  assert.match(source,/data-scope="team"/);
  assert.match(source,/name:'cindy.ui.draft'/);
  assert.match(boardReference,/text\/plain/);
  assert.doesNotMatch(source,/navigator.clipboard.readText/);
});
test('reader delays unresolved attachment aliases until discussion metadata arrives',()=>{
  const reader=fs.readFileSync('plugin/board/reader.js','utf8');
  const discussion=fs.readFileSync('plugin/board/discussion.js','utf8');
  assert.match(reader,/reader-attachment-pending/);
  assert.match(reader,/pendingAttachment/);
  assert.match(reader,/onUpdate\(settled\)\{resolvePending\(settled===true\)/);
  assert.match(discussion,/onUpdate\?\.\(mode!==['"]poll['"]\)/);
  assert.match(discussion,/onFailure\?\.\(\)/);
  const verifier=fs.readFileSync('scripts/verify-reader.cjs','utf8');
  assert.match(verifier,/reader-attachment-pending/);
  assert.match(verifier,/PRD_comment_attachment\.md/);
  assert.match(verifier,/locator\('\.reader-file'\)/);
});

test('routine event declaration stays host-bound and selected-agent submission remains read-only',()=>{
  assert.ok(Array.isArray(manifest.routineEvents?.events));
  assert.ok(manifest.routineEvents.events.some(event=>event.type==='multica.status.changed'));
  assert.match(mainSource,/routine-request/);
  assert.match(mainSource,/routine-subscriptions/);
  assert.doesNotMatch(mainSource,/selected-agent-submit|submit_agent/);
});
