const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
test('compact picker has one action and bounded scroll region',()=>{
 const source=fs.readFileSync('plugin/ui/reference.html','utf8');
 assert.match(source,/body\{[^}]*overflow:hidden/);
 assert.match(source,/#items\{flex:1 1 auto;min-height:48px;overflow:auto/);
 assert.match(source,/引用到草稿/);assert.doesNotMatch(source,/准备承接说明/);
 assert.match(source,/function writeContext/);assert.match(source,/当前仅可浏览和复制引用/);
});
