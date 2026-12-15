// Isolated full UI with synthetic history, nested replies and a deep task path.
const {chromium}=require('playwright-core');
const path=require('node:path'),assert=require('node:assert/strict');
async function run(browser,width,colorScheme){
 const p=await browser.newPage({viewport:{width,height:790},colorScheme});p.setDefaultTimeout(4200);
 const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.route('**/*',r=>{const file=new URL(r.request().url()).pathname;
  if(file==='/board/bridge.js')return r.fulfill({contentType:'application/javascript',body:'const BoardBridge=window.bridge;'});
  return file.startsWith('/board/')||file==='/board-icon.png'?r.fulfill({path:path.join(__dirname,'../plugin',file)}):r.abort();});
 await p.addInitScript(()=>{
   const ws={name:'Demo',id:'ws'};
   const row=id=>({id,identifier:'DEMO-'+id,title:'演示任务 '+id,parent:id>0?id-1:null,status:'todo',category:'unstarted',assignee:'member/me',priority:'none'});
   window.roots=Array.from({length:47},(_,i)=>({id:'root'+i,content:'摘要 '+i,replies:i===0?1:0,truncated:i===0}));
   window.polls=0;
   const timer=window.setTimeout;window.setTimeout=(fn,ms,...args)=>ms===60000?(window.tick=fn,42):timer(fn,ms,...args);
   window.visibility=hidden=>{Object.defineProperty(document,'hidden',{configurable:true,value:hidden});document.dispatchEvent(new Event('visibilitychange'));};
   window.bridge={leaveWorkspace(){},enterWorkspace(){},read:async(method,a)=>{
     if(method==='boardLoginStatus')return {available:true,signedIn:true,version:'0.15.1'};
     if(method==='boardRelease')return {};
     if(method==='boardOverview')return {spaces:[ws],workspace:ws,context:{names:{},projects:{},self:'member/me',unavailable:[]},first:{issues:[row(3),row(8)],nextOffset:null}};
     if(method==='boardClaimState')return {outcome:'available'};
     if(method==='boardDetail')return {...row(a.issueId),description:'## 演示'};
     if(method==='boardRelations'){
       const n=a.issueId;if(window.denied)throw Error('denied');
       return {item:row(n),children:n===4?[]:[row(n+1),row(n+10)],total:n===4?0:2};
     }
     if(method==='boardDiscussion'){
       if(a.issueId===8)return {comments:[]};
       if(a.poll)window.polls++;
       if(window.delay)return new Promise(resolve=>{window.done=()=>resolve({comments:[{id:'stale',content:'迟到数据'}]});});
       if(window.fail)throw Error('offline');
       if(a.threadId)return {comments:[{...roots[0],content:'全文'.repeat(5000)+'结束',truncated:false},...Array.from({length:roots[0].replies},(_,i)=>({id:'reply'+i,parent:i?'reply'+(i-1):roots[0].id,content:'回复 '+i}))]};
       const all=roots.slice().reverse(),n=a.offset;
       return {comments:all.slice(n,n+40),summary:all.map(r=>[r.id,r.replies]),total:all.length,next:all.length>n+40?n+40:null};
     }
     throw Error(method);
   }};
 });
 await p.goto('https://panel.invalid/board/index.html');
 const click=t=>p.getByText(t,{exact:true}).first().click();
 await p.locator('.issue-row').first().click();await p.click('.relations summary');
 await p.getByText(/当前 · DEMO-3/).waitFor();await p.locator('.relations button').filter({hasText:/DEMO-4 ·/}).click();
 await p.getByText('无可见子任务').waitFor();await click('返回上一层任务');await p.getByText(/当前 · DEMO-3/).waitFor();
 await p.locator('.relations').getByText('查看同级任务').first().click();await p.getByText(/DEMO-12 ·/).waitFor();
 await p.evaluate(()=>window.denied=true);await click('刷新任务树');await p.getByText(/访问受限/).waitFor();
 await p.evaluate(()=>window.denied=false);await click('刷新任务树');await p.getByText(/当前 · DEMO-3/).waitFor();
 assert.equal(await p.locator('.reader-comment').count(),40);
 await p.evaluate(()=>{roots[0].replies++;return tick()});await p.evaluate(()=>tick());
 await p.getByText(/新增 1 条/).waitFor();await click('加载更早评论');
 await click('阅读全文和 2 条回复');await p.locator('.thread-reply.level-2').waitFor();
 assert.ok((await p.locator('.reader-comment').filter({hasText:'结束'}).count())===1);
 await p.evaluate(()=>{visibility(true);});const n=await p.evaluate(()=>polls);await p.evaluate(()=>tick());assert.equal(await p.evaluate(()=>polls),n);
 await p.evaluate(()=>{roots[0].replies++;visibility(false);});await p.getByText(/新增 1 条/).waitFor();
 await p.evaluate(()=>{roots[1].content='已更新';roots.splice(2,1);document.querySelector('#detail').scrollTop=130;document.querySelector('.discussion-bar button').click();});
 await p.getByText('已更新',{exact:true}).waitFor();assert.equal(await p.locator('.thread-reply').count(),3);
 assert.equal(await p.getByText('摘要 2',{exact:true}).count(),0);assert.ok(Math.abs(await p.locator('#detail').evaluate(n=>n.scrollTop)-130)<3);
 await p.evaluate(()=>{window.fail=true;document.querySelector('.discussion-bar button').click()});await p.getByText(/无法完整读取/).waitFor();
 await p.evaluate(()=>{window.fail=false;window.delay=true;document.querySelector('.discussion-bar button').click()});await p.waitForFunction(()=>window.done);
 await p.click('#back');await p.locator('.issue-row').last().click();await p.getByText('暂无评论').waitFor();await p.evaluate(()=>done());
 assert.equal(await p.getByText('迟到数据').count(),0);assert.deepEqual(errors,[]);console.log('history/thread/tree/refresh',width,colorScheme,'OK');await p.close();
}
(async()=>{const browser=await chromium.launch({channel:'msedge',headless:true});try{await run(browser,320,'dark');await run(browser,1120,'light');}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
