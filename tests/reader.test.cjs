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
    },command:async(args,ws)=>{
      if(args[0]==='workspace')return state.denied?[]:[{id:p.workspaceId}];
      assert.equal(ws,p.workspaceId);state.last=args;
      if(args[1]==='children')return state.children;
      assert.deepEqual(args.slice(0,4),['issue','comment','list',p.issueId]);return state.rows;}},
    './board-cache.cjs':{profileRevision:async()=>state.revision},
    './dispatch.cjs':{dispatchAccount:async()=>state.account},
    './desktop-tools.cjs':{fetchAttachment:async args=>{state.calls.push(args);state.onFetch?.();return {...args,originalFilename:file.filename,bytes:state.data.length,content:state.data.toString('base64')};}}
  };
  const mod={exports:{}};state.now=0;
  new Function('require','module','Date',fs.readFileSync(require.resolve('../plugin/node/reader.cjs'),'utf8'))(name=>mocks[name],mod,{now:()=>state.now,parse:Date.parse});
  return Object.assign(state,mod.exports);
}
test('staged and unstaged children filter cycles, duplicates and unrelated parents, bound each slice',async()=>{
  const f=setup();Object.assign(f.issue,{title:'root',identifier:'EX-1'});
  const rows=Array.from({length:51},()=>({...f.issue,id:randomUUID(),parent_issue_id:f.issue.id}));
  f.children={stages:[{stage:2,issues:rows.slice(0,2)}],unstaged:[...rows, f.issue,{...rows[0],id:randomUUID(),parent_issue_id:randomUUID()}],total:55};
  const first=await f.boardRelations({...f.p,children:true});
  assert.equal(first.children.length,40);assert.equal(first.children[0].stage,2);assert.equal(first.total,55);
  assert.equal((await f.boardRelations({...f.p,children:true,offset:40})).children.length,11);
  rows[0].workspace_id=randomUUID();await assert.rejects(f.boardRelations({...f.p,children:true}));
});
test('task-tree items preserve new status key, name, category and color',async()=>{
  const f=setup();Object.assign(f.issue,{title:'root',identifier:'EX-1',status:{key:'awaiting_customer',name:'等待客户',category:'started',color:'#159578'}});
  const result=await f.boardRelations({...f.p,children:false});
  assert.equal(result.item.status,'awaiting_customer');
  assert.equal(result.item.statusName,'等待客户');
  assert.equal(result.item.statusCategory,'started');
  assert.equal(result.item.statusColor,'#159578');
});
test('summary includes old reply counters, full thread is neither folded nor tailed',async()=>{
  const f=setup();f.rows=Array.from({length:65},(_,i)=>({id:randomUUID(),issue_id:f.p.issueId,content:'demo',reply_count:i}));
  const page=await f.boardDiscussion({...f.p,summary:true});assert.equal(page.next,40);assert.equal(page.summary.length,65);
  assert.equal((await f.boardDiscussion({...f.p,summary:true,offset:40})).comments.length,25);
  const root=f.rows[0];root.content='长'.repeat(12000);root.reply_count=64;
  for(let i=1;i<f.rows.length;i++)f.rows[i].parent_id=f.rows[i-1].id;
  const full=await f.boardDiscussion({...f.p,threadId:root.id});assert.equal(full.comments[0].content.length,12000);
  assert.deepEqual(f.last.slice(-3),['--thread',root.id,'--full']);assert.equal(full.next,40);
  f.rows[4].parent_id=randomUUID();await assert.rejects(f.boardDiscussion({...f.p,threadId:root.id}));
});
test('image flight, revalidation, failure recovery, capacity and account partition',async()=>{
  const f=setup();f.data=Buffer.from('89504e470d0a1a0a','hex');Object.assign(f.file,{filename:'photo.png',content_type:'image/png',size_bytes:8,updated_at:'stamp'});
  const p={...f.p,viewId:'view',readId:'read'};
  await Promise.all([f.boardDocument(p),f.boardDocument(p)]);assert.equal(f.calls.length,1);
  await f.boardDocument({...p,readId:'again'});assert.equal(f.calls.length,1);
  f.issue.attachments=[];await assert.rejects(f.boardDocument(p));f.issue.attachments=[f.file];
  f.file.updated_at='changed';await f.boardDocument(p);assert.equal(f.calls.length,2);
  f.denied=true;await assert.rejects(f.boardDocument(p));f.denied=false;
  f.onFetch=()=>{throw Error('offline');};await assert.rejects(f.boardDocument(p));f.onFetch=null;
  await f.boardDocument(p);assert.equal(f.calls.length,4);
  f.revision='other';await f.boardDocument(p);assert.equal(f.calls.length,5);
  await f.boardDocument({...p,viewId:'other'});assert.equal(f.calls.length,6);
  f.clearImages();await f.boardDocument(p);assert.equal(f.calls.length,7);
  for(let i=0;i<25;i++){f.file.updated_at='v'+i;await f.boardDocument(p);}
  f.file.updated_at='changed';await f.boardDocument(p);assert.equal(f.calls.length,33);
  f.now+=46000;await f.boardDocument(p);assert.equal(f.calls.length,34);
  f.account=randomUUID();await assert.rejects(f.boardDocument(p));
});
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
test('attachment aliases accept relative, versioned and signed markdown URLs without trusting hosts',async()=>{
  const f=setup();
  f.file.markdown_url='/api/v2/attachments/'+f.p.attachmentId+'/download?expires=tomorrow&sig=redacted';
  const docs=f.documents(f.issue);
  assert.equal(docs[0].markdownUrl,'/api/attachments/'+f.p.attachmentId);
  f.file.markdown_url='https://files.example.invalid/api/attachments/'+f.p.attachmentId+'?sig=old';
  assert.equal(f.documents(f.issue)[0].markdownUrl,'/api/attachments/'+f.p.attachmentId);
  f.file.markdown_url='https://files.example.invalid/static/readme.md';
  assert.equal(f.documents(f.issue)[0].markdownUrl,undefined);
});
test('document metadata keeps bound issue and comment attachments with case-normalized IDs',()=>{
  const f=setup();
  const commentId=randomUUID();
  const commentFile={...f.file,id:f.p.attachmentId.toUpperCase(),comment_id:commentId,issue_id:f.p.issueId,workspace_id:f.p.workspaceId};
  assert.equal(f.documents({...f.issue,attachments:[commentFile]}).length,0);
  assert.equal(f.documents({id:commentId,issue_id:f.p.issueId,attachments:[commentFile]},f.p.workspaceId).length,1);
  const wrong={...commentFile,issue_id:randomUUID()};
  assert.equal(f.documents({id:commentId,issue_id:f.p.issueId,attachments:[wrong]}).length,0);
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
