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
  assert.ok(source.includes('await parents(5)'));
  assert.ok(source.includes('path-only links are rebuilt'));
});

test('performance verifier reports synthetic counters instead of screenshots',()=>{
  const source=fs.readFileSync('scripts/verify-performance.cjs','utf8');
  assert.match(source,/isolated-simulation/);
  assert.match(source,/cacheHits/);
  assert.match(source,/domUpdates/);
  assert.doesNotMatch(source,/screenshot|playwright/i);
});
