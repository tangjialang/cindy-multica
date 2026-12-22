const {chromium}=require('playwright-core');
const path=require('node:path');
const assert=require('node:assert/strict');

const workspace={id:'11111111-1111-4111-8111-111111111111',name:'合成工作区',slug:'synthetic',issuePrefix:'https://panel.invalid/issues/'};
const ids={parent:'22222222-2222-4222-8222-222222222222',child:'33333333-3333-4333-8333-333333333333',sibling:'44444444-4444-4444-8444-444444444444',comment:'55555555-5555-4555-8555-555555555555',file:'66666666-6666-4666-8666-666666666666',file2:'77777777-7777-4777-8777-777777777777'};
const makeIssue=(id,identifier,title,parent=null)=>({id,identifier,title,parent,status:'todo',category:'unstarted',assignee:'member/synthetic'});
const parent=makeIssue(ids.parent,'SYN-1','父任务');
const child=makeIssue(ids.child,'SYN-2','当前子任务',ids.parent);
const sibling=makeIssue(ids.sibling,'SYN-3','同级子任务',ids.parent);

async function main(){
  const browser=await chromium.launch({channel:'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:720,height:820},colorScheme:'dark'});
  page.setDefaultTimeout(5000);
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',route=>{
    const url=new URL(route.request().url()),file=url.pathname;
    if(url.origin!=='https://panel.invalid')return route.abort();
    if(file==='/board/bridge.js')return route.fulfill({contentType:'application/javascript',body:'const BoardBridge=window.bridge;'});
    if(!file.startsWith('/board/')&&file!='/board-icon.png')return route.abort();
    return route.fulfill({path:path.join(__dirname,'../plugin',file)});
  });
  await page.addInitScript(({workspace,parent,child,sibling,ids})=>{
    const state={mode:'delayed',calls:[],finishDiscussion:null,failTree:false};
    const files={comment:{id:ids.file,name:'Comment.md',type:'text/markdown',bytes:7},ambiguous:[{id:ids.file,name:'same.md',type:'text/markdown',bytes:7},{id:ids.file2,name:'same.md',type:'text/markdown',bytes:7}]};
    const rows={parent,child,sibling};
    const description=()=>{
      if(state.mode==='ambiguous')return '!file[same.md](./same.md)';
      if(state.mode==='missing')return '!file[missing.md](./missing.md)';
      return '!file[Comment.md](./Comment.md)\n\n!file[Comment.md](/api/v2/attachments/'+ids.file+'/download?sig=synthetic)';
    };
    window.synthetic=state;
    window.bridge={
      enterWorkspace(){},leaveWorkspace(){},release(){},
      read:async(method,args)=>{
        state.calls.push({method,args});
        if(method==='boardLoginStatus')return {available:true,signedIn:true,version:'0.16.4'};
        if(method==='boardRelease')return {};
        if(method==='boardOverview')return {spaces:[workspace],workspace,viewId:'synthetic-view',context:{names:{},self:'member/synthetic',projects:{},unavailable:[]},first:{issues:[child],nextOffset:null}};
        if(method==='boardDetail'){if(state.failTree)throw Error('synthetic detail failure');return {...child,description:description(),attachments:[]};}
        if(method==='boardRelations'){
          if(state.failTree)throw Error('synthetic tree failure');
          const item=rows[args.issueId===ids.parent?'parent':'child'];
          if(!args.children)return {item};
          if(args.issueId===ids.parent)return {item:parent,total:2,children:[child,sibling],partial:false};
          return {item,total:0,children:[],partial:false};
        }
        if(method==='boardDiscussion'){
          if(state.mode==='delayed'&&state.finishDiscussion===null)await new Promise(resolve=>{state.finishDiscussion=()=>{state.finishDiscussion=null;resolve({comments:[{id:ids.comment,authorType:'member',content:'附件已到达',attachments:[files.comment]}]});};});
          if(state.mode==='ambiguous')return {comments:[{id:ids.comment,authorType:'member',content:'重复文件名',attachments:files.ambiguous}]};
          if(state.mode==='missing')return {comments:[]};
          return {comments:[{id:ids.comment,authorType:'member',content:'附件已到达',attachments:[files.comment]}]};
        }
        if(method==='boardClaimState')return {outcome:'available'};
        if(method==='boardDestinations')return {options:[]};
        throw Error(method);
      },act:async()=>{throw Error('unexpected write')}
    };
  },{workspace,parent,child,sibling,ids});
  await page.goto('https://panel.invalid/board/index.html');
  await page.locator('.issue-row').filter({hasText:'SYN-2'}).click();
  await page.locator('.relations summary').click();
  await page.getByText(/父任务 · SYN-1/).waitFor();
  await page.getByText(/当前 · SYN-2/).waitFor();
  await page.getByText(/子任务 · SYN-3/).waitFor();
  const treeCalls=await page.evaluate(()=>synthetic.calls.filter(x=>x.method==='boardRelations').map(x=>({id:x.args.issueId,children:!!x.args.children})));
  assert.deepEqual(treeCalls,[{id:ids.parent,children:false},{id:ids.parent,children:true},{id:ids.child,children:true}]);
  const parentRow=page.locator('.relation-row').filter({hasText:'SYN-1'});
  await parentRow.locator('button').first().click();
  await parentRow.locator('button').first().click();
  assert.equal((await page.evaluate(()=>synthetic.calls.filter(x=>x.method==='boardRelations').length)),3);
  await page.evaluate(()=>synthetic.failTree=true);
  await page.getByText('刷新任务树').click();
  await page.getByText('任务无法读取，请手动刷新。').waitFor();
  await page.evaluate(()=>{synthetic.failTree=false;synthetic.mode='delayed';});
  await page.getByText('刷新任务树').click();
  await page.getByText(/父任务 · SYN-1/).waitFor();
  assert.equal(await page.locator('.reader-attachment-pending').count(),2);
  await page.evaluate(()=>synthetic.finishDiscussion?.());
  await page.locator('.reader-repeat').filter({hasText:'已关联附件'}).first().waitFor();
  assert.equal(await page.locator('.reader-attachment-pending').count(),0);
  assert.equal(await page.locator('.reader-file').filter({hasText:'Comment.md'}).count(),1);
  await page.evaluate(()=>{synthetic.mode='ambiguous';synthetic.finishDiscussion=null;});
  await page.getByText('返回列表').click();
  await page.locator('.issue-row').filter({hasText:'SYN-2'}).click();
  await page.getByText(/名称不唯一/).waitFor();
  await page.evaluate(()=>{synthetic.mode='missing';synthetic.finishDiscussion=null;});
  await page.getByText('返回列表').click();
  await page.locator('.issue-row').filter({hasText:'SYN-2'}).click();
  await page.getByText(/未找到此附件/).waitFor();
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({treeRequests:treeCalls.length,treeCalls,attachmentRequests:await page.evaluate(()=>synthetic.calls.filter(x=>x.method==='boardDocument').length),errors}));
  await browser.close();
}
main().catch(error=>{console.error(error);process.exitCode=1;});
