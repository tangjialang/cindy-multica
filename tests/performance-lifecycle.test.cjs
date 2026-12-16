const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const read = name => fs.readFileSync(require('node:path').join(__dirname, '..', name), 'utf8');

test('claim detail has no hidden five-second refresh loop', () => {
  const source = read('plugin/board/issue-actions.js');
  assert.doesNotMatch(source, /setTimeout\(\(\)=>load\([^)]*\),5000\)/);
  assert.match(source, /load\(true/);
});

test('discussion polling pauses while hidden and uses the bounded interval', () => {
  const source = read('plugin/board/discussion.js');
  assert.match(source, /!document\.hidden/);
  assert.match(source, /90000/);
});

test('claim service exposes only native destinations and migration read-only state', () => {
  const source = read('plugin/claim-service.js');
  assert.doesNotMatch(source, /groups\?\.memberOf|groups\.directory|previewGroup|sendGroup|writeGroupReply|writeSessionReply/);
  assert.match(source, /legacyChatBatchFor/);
  assert.match(source, /return native;/);
  assert.doesNotMatch(source, /groupSource|allowNamedGroup|groupError/);
});
