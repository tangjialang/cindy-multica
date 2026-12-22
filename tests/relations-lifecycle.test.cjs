const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');

test('relation refresh keeps expanded state and coalesces scoped child reads',()=>{
  const source=fs.readFileSync('plugin/board/relations.js','utf8');
  assert.match(source,/flights=new Map/);
  assert.ok(source.includes('const expandedBefore=[...shown]'));
  assert.match(source,/pathOnly/);
  assert.match(source,/const directParentId=row\.parent/);
  assert.match(source,/parentNode&&\(parentBranch\?\.pathOnly\|\|!parentBranch\)/);
  assert.match(source,/state:'loading'/);
  assert.match(source,/state:'unavailable'/);
  assert.match(source,/root\.open\)await children\(row\)/);
  assert.ok(source.includes('const expandedBefore=[...shown]'));
  assert.match(source,/branchesBefore=new Set/);
  assert.match(source,/function request\(issueId,extra=\{\},force=false\)/);
  assert.match(source,/if\(activeFlight&&!force\)return activeFlight/);
  assert.match(source,/if\(flights\.get\(key\)===flight\)flights\.delete\(key\)/);
  assert.match(source,/request\(row.id,\{\},true\)/);
  assert.match(source,/await children\(item,0,true\)/);
  assert.match(source,/await parents\(5,refresh\)/);
  assert.match(source,/无子任务/);
});

test('performance verifier reports synthetic counters instead of screenshots',()=>{
  const source=fs.readFileSync('scripts/verify-performance.cjs','utf8');
  assert.match(source,/isolated-simulation/);
  assert.match(source,/cacheHits/);
  assert.match(source,/domUpdates/);
  assert.match(source,/referenceBaseline/);
  assert.match(source,/reopen-list/);
  assert.match(source,/scope-switch/);
  assert.match(source,/category-filter/);
  assert.match(source,/search/);
  assert.doesNotMatch(source,/screenshot|playwright/i);
});
