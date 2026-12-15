// Node 22 + playwright-core, private worker environment. No real CLI, account, or sends.
const {chromium}=require('playwright-core');
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fixture=require('../tests/fixtures/dispatch-host.cjs');
async function run(browser,multiple,benchmark=false) {
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'multica-profile-test-'));
  const f=fixture(), teams={};
  const marker=name=>path.join(home,'.multica','profiles',name,'.desktop-user-id');
  const a='desktop-alpha',b='desktop-beta';
  for(const [i,name] of [a,b].entries()) {
    const team=teams[name]={user:i?randomUUID():f.account,workspace:f.spaces[i],issue:f.issues[i],commentId:randomUUID()};
    team.issue.assignee_id=team.user;team.issue.assignee_type='member';
    fs.mkdirSync(path.dirname(marker(name)),{recursive:true});
    fs.writeFileSync(path.join(path.dirname(marker(name)),'config.json'),'{}');
    if(!i||multiple)fs.writeFileSync(marker(name),team.user);
  }
  function persist(){fs.writeFileSync(path.join(home,'teams.json'),JSON.stringify(teams));}
  if(benchmark){
    const team=teams[a],issue=team.issue;
    const data=fs.readFileSync(path.join(__dirname,'../plugin/board-icon.png'));
    team.png=data.toString('base64');
    const comment=randomUUID();
    team.images=Array.from({length:6},(_,i)=>({id:randomUUID(),filename:'demo-'+i+'.png',content_type:'image/png',size_bytes:data.length,
      issue_id:issue.id,workspace_id:issue.workspace_id,updated_at:'2026-01-01',...(i>=3?{comment_id:comment}:{})}));
    issue.attachments=team.images.slice(0,3);
    team.comments=[{id:comment,issue_id:issue.id,author_type:'member',author_id:team.user,content:'模拟图片',attachments:team.images.slice(3)}];
  }
  persist();
  const bin=path.join(home,'Programs','@multicadesktop','resources','app.asar.unpacked','resources','bin');
  fs.mkdirSync(bin,{recursive:true});fs.writeFileSync(path.join(bin,'multica.exe'),'dummy');
  const child=require('node:child_process').spawn(process.execPath,['-r',require.resolve('../tests/fixtures/profile-cli.cjs'),require.resolve('../plugin/node/worker.cjs')],{
    windowsHide:true,cwd:home,env:{SystemRoot:process.env.SystemRoot,USERPROFILE:home,HOME:home,LOCALAPPDATA:home,APPDATA:home,TEMP:home,TMP:home,FIXTURE_HOME:home,FIXTURE_DELAY:benchmark?'1':''},stdio:['pipe','pipe','inherit']});
  const requests=new Map(), faults=[];
  const group={name:'Test room',id:randomUUID()};
  require('node:readline').createInterface({input:child.stdout}).on('line',line=>{
    const {id,result}=JSON.parse(line);const {resolve,method,params}=requests.get(id);requests.delete(id);
    if(!result.ok)faults.push([method,params._boardProfile,result.errorCode]);resolve({ok:true,result});
  });
  f.request=({method,params})=>new Promise(resolve=>{
    if(method==='groupCliDirectory')return resolve({ok:true,result:{ok:true,result:{configured:true,groups:[group],self:randomUUID()}}});
    const id=randomUUID();requests.set(id,{resolve,method,params});child.stdin.write(JSON.stringify({id,method,params})+'\n');
  });
  const p=await browser.newPage({viewport:{width:740,height:820}});p.setDefaultTimeout(4500);
  try {
    await f.start();
    await p.route('**/*',route=>{
      const url=new URL(route.request().url()),file=url.pathname;
      if(url.origin!=='https://panel.invalid')return route.abort();
      if(file==='/wake')return route.fulfill({status:204});
      if(file.startsWith('/board/')||file==='/board-icon.png')return route.fulfill({path:path.join(__dirname,'../plugin',file)});
      return route.abort();
    });
    await p.exposeFunction('hostRequest',data=>f.bus.onmessage({data}));
    f.emit=m=>p.evaluate(m=>window.hostBus.postMessage(m),m).catch(()=>{});
    await p.addInitScript(()=>{const bus=window.hostBus=new BroadcastChannel('multica-bridge-board');bus.onmessage=e=>window.hostRequest(e.data);});
    const apply=async name=>{await p.selectOption('#profile-list',name);await p.click('#profile-apply');await p.waitForFunction(id=>document.querySelector('#workspace').value===id,teams[name].workspace.id);};
    const open=async()=>{
      await p.click('.issue-row');
      await p.locator('.issue-actions button.claim-button').first().waitFor();
      const error=await p.locator('.claim-status').first().textContent();
      if(error)throw Error(error+' '+JSON.stringify(faults));
    };
    await p.goto('https://panel.invalid/board/index.html');
    if(benchmark){
      const counts=()=>{
        const calls=fs.readFileSync(path.join(home,'calls'),'utf8').trim().split('\n').map(x=>JSON.parse(x).args.join(' '));
        return ['attachment download','issue get','issue comment list','user profile get','workspace list'].map(prefix=>calls.filter(x=>x.startsWith(prefix)).length);
      };
      await p.waitForSelector('.issue-row');
      for(let i=0;i<2;i++){
        const start=counts(), t=Date.now();await p.click('.issue-row');
        await p.waitForSelector('.zoom-photo img');const first=Date.now()-t;
        for(let j=0;j<6;j++){
          const box=p.locator('.reader-photo').nth(j);await box.scrollIntoViewIfNeeded();await box.locator('img').waitFor();
        }
        const diff=()=>counts().map((n,k)=>n-start[k]);
        const scroll=diff();await p.locator('.zoom-photo').last().click();await p.keyboard.press('ArrowLeft');await p.waitForSelector('.full-image');
        await p.keyboard.press('Escape');await p.locator('.zoom-photo').first().scrollIntoViewIfNeeded();
        const total=diff();console.log({open:i+1,first,scroll,total});assert.deepEqual(total,scroll);
        if(i&&process.env.EXPECT_CACHE)assert.equal(total[0],0);
        await p.click('#back');
      }
      return;
    }
    if(multiple){await p.waitForSelector('#profile-list');assert.equal(await p.inputValue('#profile-list'),'');assert.equal(await p.locator('.issue-row').count(),0);await apply(b);}
    const name=multiple?b:a;
    if(multiple){
      // The selected desktop disappears after the board loaded. Never fall back to A.
      fs.unlinkSync(marker(b));
      await p.click('.issue-row');await p.getByText('返回看板核对团队实例').waitFor();
      assert.ok(faults.some(([m,v,c])=>m==='verifyDispatchProfile'&&v===b&&c==='MULTICA_PROFILE_REQUIRED'));
      fs.writeFileSync(marker(b),teams[b].user);
      await p.getByText('重新查看承接状态',{exact:true}).click();
      await p.getByText('选择承接目标',{exact:true}).waitFor();await p.click('#back');
      teams[b].denied=true;persist();await p.click('.issue-row');
      await p.getByText('返回看板核对团队实例').waitFor();
      assert.equal(f.sends.length,0);teams[b].denied=false;persist();
      await p.getByText('返回看板核对团队实例').click();await p.waitForSelector('.issue-row');
      await apply(a);await apply(b);
    }
    await open();await p.click('#back');await open();
    await p.getByText('选择承接目标',{exact:true}).click();
    await p.getByLabel('选择 Cindy 承接目标').selectOption({label:group.name});
    await p.getByText('确认发送到此群',{exact:true}).waitFor();
    assert.ok((await p.textContent('.group-preview')).includes(teams[name].issue.identifier));
    await p.getByLabel('选择 Cindy 承接目标').selectOption({label:'Shared project'});
    assert.equal(f.sends.length,0);await p.getByText('在项目中新建任务',{exact:true}).click();await p.getByText(/已提交，正在等待/).waitFor();
    await p.click('#back');
    if(multiple){await apply(a);await open();await p.click('#back');}
    else fs.writeFileSync(marker(b),teams[b].user);
    f.finish(0);await f.start();await f.tick();
    const comment=JSON.parse(fs.readFileSync(path.join(home,name+'-comment'),'utf8'));
    assert.equal(comment.issue_id,teams[name].issue.id);
    if(multiple)await apply(name);
    else {
      await p.click('#refresh');
      await p.waitForSelector('#profile-choice:not([hidden])');
      await p.waitForSelector('#cli-recheck:enabled');
    }
    await p.click('.issue-row');await p.getByText(/已写回当前任务/).waitFor();
    assert.equal(f.sends.length,1);
    const calls=fs.readFileSync(path.join(home,'calls'),'utf8').trim().split('\n').map(x=>JSON.parse(x));
    assert.ok(calls.every(x=>x.args[0]==='version'||teams[x.profile]&&(!x.ws||x.ws===teams[x.profile].workspace.id)));
    console.log(multiple?'manual':'automatic','OK',calls.length,'CLI calls');
  }catch(e){console.error('profile test',multiple,faults, (await p.locator('body').innerText()).slice(0,350));throw e;}
  finally {await p.close();child.stdin.end();await new Promise(resolve=>child.exitCode===null?child.once('exit',resolve):resolve());fs.rmSync(home,{recursive:true,force:true});}
}
(async()=>{const browser=await chromium.launch({channel:'msedge',headless:true});try{if(process.argv.includes('--images'))await run(browser,false,true);else{await run(browser,true);await run(browser,false);}}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
