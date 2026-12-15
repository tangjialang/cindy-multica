const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const os = require('node:os');
const path = require('node:path');
const {resolveCliExecutable,loginCommands}=require('../plugin/node/multica.cjs');
const source = file=>fs.readFileSync(path.join(__dirname,'../plugin',file),'utf8');

test('user config CLI precedes bundled CLI even if desktop bin is on PATH',t=>{
  const home=fs.mkdtempSync(path.join(os.tmpdir(),'multica-test-'));
  t.after(()=>fs.rmSync(home,{recursive:true,force:true}));
  const desktopPath=path.join(home,'multica.exe');
  const user=path.join(home,'.multica','multica.exe');
  fs.mkdirSync(path.dirname(user));
  for(const file of [desktopPath,user])fs.writeFileSync(file,'');
  const opts={env:{USERPROFILE:home,LOCALAPPDATA:home,Path:home},desktopPath,platform:'win32'};
  assert.equal(resolveCliExecutable(opts).path,user);
  fs.unlinkSync(user);
  assert.equal(resolveCliExecutable(opts).source,'desktop');
  const location={path:"C:/example's path/multica.exe",source:'configured'};
  assert.equal(loginCommands('team',location).loginCommand,"& 'C:/example''s path/multica.exe' --profile 'team' login");
  assert.ok(!loginCommands('',location).statusCommand.includes('--profile'));
});

test('release check compares numeric versions and only links the exact official platform asset',async()=>{
  const main=source('main.js');
  const name='multica-cli-0.15.0-windows-amd64.zip';
  const url='https://github.com/multica-ai/multica/releases/download/v0.15.0/'+name;
  const data={tag_name:'v0.15.0',assets:[{name,browser_download_url:url}]};
  const ctx={worker:async()=>({available:true,supported:true,version:'0.9.9',os:'windows',arch:'amd64'}), cindy:{fetch:async req=>{
    assert.equal(req.callId,'test');
    assert.ok(req.headers['User-Agent']);
    assert.equal(req.method,'GET');
    return {ok:true,status:200,body:JSON.stringify(data)};
  }}};
  vm.runInNewContext(main.slice(main.indexOf('const releases ='),main.indexOf('cindy.onHostMessage(')),ctx);
  assert.equal(ctx.compareRelease('0.15.0','v0.15.0'),false);
  assert.equal(ctx.compareRelease('0.15.0-rc.1','v0.15.0'),true);
  assert.equal(ctx.compareRelease('0.16.0','v0.15.0'),false);
  assert.equal(ctx.compareRelease('dev','v0.15.0'),null);
  const answer=await ctx.checkCliUpdate('test');
  assert.equal(answer.updateAvailable,true);
  assert.equal(answer.downloadUrl,url);
  data.assets[0].browser_download_url='https://example.org/download';
  assert.equal((await ctx.checkCliUpdate('test')).downloadUrl,null);
  ctx.cindy.fetch=async()=>({ok:true,status:403});
  const failed=await ctx.checkCliUpdate('test');
  assert.equal(failed.updateAvailable,null);
  assert.equal(failed.currentVersion,'0.9.9');
});

test('official CLI login uses existing profile or first-time setup without shell input',()=>{
 const {loginArgs}=require('../plugin/node/cli-login.cjs');
 assert.deepEqual(loginArgs('team',true,{}),['--profile','team','login']);
 assert.deepEqual(loginArgs('',false,{mode:'cloud'}),['setup','cloud']);
 const server='https://api.example.org',app='https://example.org';
 assert.deepEqual(loginArgs('',false,{mode:'self',server,app}),['setup','self-host','--server-url',server,'--app-url',app]);
 for(const url of ['file:///example','https://user:pass@example.org','http://example.org','javascript:test'])assert.throws(()=>loginArgs('',false,{mode:'self',server:url}));
});

test('official asset is rechecked and host confirmation precedes download and Node transfer',async()=>{
 const main=source('main.js'),calls=[];
 const name='multica-cli-1.0.0-windows-amd64.zip',sha256='1'.repeat(64);
 const asset={name,browser_download_url:'https://github.com/multica-ai/multica/releases/download/v1.0.0/'+name,size:2200,digest:'sha256:'+sha256};
 const ctx={dispatchError:(c,m)=>Object.assign(Error(m),{code:c}),worker:async()=>({supported:true,available:false,os:'windows',arch:'amd64'}),cindy:{
  fetch:async()=>({ok:true,status:200,body:JSON.stringify({tag_name:'v1.0.0',assets:[asset]})}),
  confirm:async spec=>{calls.push('confirm');assert.match(spec.body,/release-assets/);return {ok:true,confirmed:true}},
  downloads:{start:async spec=>{calls.push('start');assert.equal(spec.sha256,sha256);return {ok:true,token:'fixture',bytes:2200,sha256}}},
  node:{request:async req=>{calls.push(req.method);assert.equal(req.downloadTokens.archive,'fixture');return {ok:true,result:{ok:true,result:{version:'1.0.0'}}}}}
 }};
 vm.runInNewContext(main.slice(main.indexOf('const releases ='),main.indexOf('cindy.onHostMessage(')),ctx);
 const params={version:'1.0.0'};
 await ctx.installFromRelease(params);assert.deepEqual(calls,['confirm','start','installCli']);
 ctx.cindy.confirm=async()=>({ok:true,confirmed:false});
 await assert.rejects(ctx.installFromRelease(params),{code:'CANCELLED'});
 asset.digest='';await assert.rejects(ctx.installFromRelease(params),{code:'RELEASE'});
 assert.equal(calls.length,3);
});
