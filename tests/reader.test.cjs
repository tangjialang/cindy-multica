const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),{randomUUID}=require('node:crypto');
const fixture=require('./fixtures/dispatch-host.cjs');
function setup(){
  const p={workspaceId:randomUUID(),issueId:randomUUID(),attachmentId:randomUUID(),expectedAccount:randomUUID()};
  const file={id:p.attachmentId,issue_id:p.issueId,workspace_id:p.workspaceId,filename:'任务.md',content_type:'text/markdown',download_url:'https://example.org/secret',size_bytes:3};
  const state={file,p,issue:{id:p.issueId,workspace_id:p.workspaceId,attachments:[file]},rows:[],calls:[],account:p.expectedAccount,revision:'v1',data:Buffer.from('abc')};
  const mocks={
    './multica.cjs':{...require('../plugin/node/multica.cjs'),readIssueRecord:async(id,ws)=>{
      assert.equal(id,p.issueId);assert.equal(ws,p.workspaceId);return state.issue;
    },command:async(args,ws)=>{assert.deepEqual(args,['issue','comment','list',p.issueId,'--roots-only']);assert.equal(ws,p.workspaceId);return state.rows;}},
    './board-cache.cjs':{profileRevision:async()=>state.revision},
    './dispatch.cjs':{dispatchAccount:async()=>state.account},
    './desktop-tools.cjs':{fetchAttachment:async args=>{state.calls.push(args);state.onFetch?.();return {...args,originalFilename:file.filename,bytes:state.data.length,content:state.data.toString('base64')};}}
  };
  const mod={exports:{}};
  new Function('require','module',fs.readFileSync(require.resolve('../plugin/node/reader.cjs'),'utf8'))(name=>mocks[name],mod);
  return Object.assign(state,mod.exports);
}
test('root comment identity comes only from typed author metadata, never mentions',async()=>{
  const f=setup(),id=randomUUID();
  f.rows=['agent','member','system',undefined,'unsupported'].map(author_type=>({id:randomUUID(),issue_id:f.p.issueId,
    author_type,author_id:id,content:'[@示例成员](mention://member/'+randomUUID()+')'}));
  const {comments}=await f.boardDiscussion(f.p);
  assert.deepEqual(comments.map(c=>c.author),['agent/'+id,'member/'+id,null,null,null]);
  assert.deepEqual(comments.map(c=>c.authorType),['agent','member','system','unknown','unknown']);
});
test('only bound attachment IDs reach the CLI and no signed link leaves the worker',async()=>{
  const f=setup(); const {workspaceId,attachmentId}=f.p;
  const data=await f.boardDocument({...f.p,url:'https://untrusted.invalid/'});
  assert.deepEqual(data,{kind:'markdown',content:'YWJj'});assert.deepEqual(f.calls,[{workspaceId,attachmentId}]);
  assert.doesNotMatch(JSON.stringify(f.documents(f.issue)),/secret/);
  for (const name of ['workspace_id','issue_id','comment_id','id']) {
    const bad=setup();bad.file[name]=randomUUID();await assert.rejects(bad.boardDocument(bad.p));assert.equal(bad.calls.length,0);
  }
});
test('account and profile changes before or during download discard responses',async()=>{
  const f=setup(); f.account=randomUUID();await assert.rejects(f.boardDocument(f.p),{code:'MULTICA_ACCOUNT_CHANGED'});assert.equal(f.calls.length,0);
  for (const key of ['account','revision']) {const g=setup();g.onFetch=()=>g[key]=randomUUID();await assert.rejects(g.boardDocument(g.p),{code:'MULTICA_ACCOUNT_CHANGED'});}
});
test('reject oversize, unsafe formats, invalid image signatures and invalid UTF-8',async()=>{
  for(const attrs of [{size_bytes:131073},{content_type:'image/svg+xml'},{filename:'file.exe'},{filename:'../note.md'}]) {
    const f=setup();Object.assign(f.file,attrs);await assert.rejects(f.boardDocument(f.p));assert.equal(f.calls.length,0);
  }
  const f=setup();f.file.content_type='image/png';await assert.rejects(f.boardDocument(f.p));
  const g=setup();g.data=Buffer.from([255,255,255]);await assert.rejects(g.boardDocument(g.p));
});
test('authenticated images and HTML comment documents use the original thread',async()=>{
  const f=setup();f.data=Buffer.from('89504e470d0a1a0a','hex');Object.assign(f.file,{filename:'photo.png',content_type:'image/png',size_bytes:8});
  assert.equal((await f.boardDocument(f.p)).kind,'image/png');
  const g=setup(),commentId=randomUUID(); g.issue.attachments=[]; Object.assign(g.file,{comment_id:commentId,filename:'demo.htm',content_type:'text/html'});
  g.rows.push({id:commentId,issue_id:g.p.issueId,content:'说明',attachments:[g.file]});
  assert.equal((await g.boardDiscussion(g.p)).comments[0].attachments[0].id,g.p.attachmentId);
  await assert.rejects(g.boardDocument(g.p));await assert.rejects(g.boardDocument({...g.p,commentId:randomUUID()}));
  assert.equal((await g.boardDocument({...g.p,commentId})).kind,'html');
});
test('released views and other workspaces cannot read issue content',async()=>{
  const f=fixture();await f.start();const route=await f.open(0);
  assert.equal((await f.call('boardDetail',route)).result.id,route.issueId);
  assert.equal((await f.call('boardDocument',{...route,workspaceId:f.spaces[1].id})).code,'MULTICA_VIEW_CHANGED');
  await f.leave(route);
  for(const method of ['boardDocument','boardDetail','boardDiscussion'])assert.equal((await f.call(method,route)).code,'MULTICA_VIEW_CHANGED');
});
