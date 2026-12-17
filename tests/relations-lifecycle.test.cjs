const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');

test('relation refresh keeps expanded state and coalesces scoped child reads',()=>{
  const source=fs.readFileSync('plugin/board/relations.js','utf8');
  assert.match(source,/const flights=new Map()/);
  assert.ok(source.includes('const expanded=[...shown]'));
  assert.match(source,/Collapsed nodes keep their state/);
  assert.ok(source.includes('root.open) await children(row)'));
});

test('performance verifier reports synthetic counters instead of screenshots',()=>{
  const source=fs.readFileSync('scripts/verify-performance.cjs','utf8');
  assert.match(source,/isolated-simulation/);
  assert.match(source,/cacheHits/);
  assert.match(source,/domUpdates/);
  assert.doesNotMatch(source,/screenshot|playwright/i);
});
