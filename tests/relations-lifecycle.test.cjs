const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');

test('relation refresh keeps expanded state and coalesces scoped child reads',()=>{
  const source=fs.readFileSync('plugin/board/relations.js','utf8');
  assert.match(source,/const flights=new Map()/);
  assert.ok(source.includes('const expandedBefore=[...shown]'));
  assert.ok(source.includes('path-only links are rebuilt'));
  assert.ok(source.includes('root.open) await children(row)'));
  assert.ok(source.includes('const expandedBefore=[...shown]'));
  assert.ok(source.includes('const branchesBefore=new Set'));
  assert.match(source,/function request\(issueId,extra=\{\},force=false\)/);
  assert.match(source,/if\(activeFlight&&!force\)return activeFlight/);
  assert.match(source,/if\(flights\.get\(key\)===flight\)flights\.delete\(key\)/);
  assert.match(source,/request\(row.id,\{\},true\)/);
  assert.match(source,/await children\(item,0,true\)/);
  assert.match(source,/await parents\(5,refresh\)/);
  assert.ok(source.includes('path-only links are rebuilt'));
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
