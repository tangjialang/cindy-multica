const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {discoverProfile,profileState}=require('../plugin/node/multica.cjs');
const src=name=>fs.readFileSync(path.join(__dirname,'../plugin',name),'utf8');
test('selection cannot silently change on ambiguity, disappearance or explicit override',t=>{
 const home=fs.mkdtempSync(path.join(os.tmpdir(),'multica-choices-'));t.after(()=>fs.rmSync(home,{force:true,recursive:true}));
 function add(name){const dir=path.join(home,'.multica','profiles',name);fs.mkdirSync(dir,{recursive:true});const mark=path.join(dir,'.desktop-user-id');fs.writeFileSync(mark,'');return mark;}
 const file=add('desktop-first');assert.equal(discoverProfile({},home),'desktop-first');add('desktop-second');
 assert.deepEqual(profileState({},home).choices,['desktop-first','desktop-second']);
 assert.throws(()=>discoverProfile({},home),{code:'MULTICA_PROFILE_REQUIRED'});
 assert.equal(discoverProfile({},home,'desktop-first'),'desktop-first');
 assert.equal(discoverProfile({MULTICA_PROFILE:'explicit'},home,'desktop-first'),'explicit');
 fs.unlinkSync(file);assert.throws(()=>discoverProfile({},home,'desktop-first'),{code:'MULTICA_PROFILE_REQUIRED'});
});
function ui(){const el={},calls=[],pending=[];const get=id=>el[id]??={dataset:{},value:'',textContent:'',replaceChildren(){}};
 const context={document:{getElementById:get},Option:class{},clearTimeout(){},setTimeout(){},BoardBridge:{
 read(method){return new Promise(resolve=>pending.push({method,resolve}));},selectProfile(p){calls.push(p);},act:async()=>({version:'0.15.1'})}};
 const setup=vm.runInNewContext(src('board/setup.js')+'\nCliSetup',context);
 return {setup,get,calls,pending,start:()=>setup.init(()=>calls.push('load'),()=>calls.push('clear'))};}
const info={signedIn:true,available:true,version:'0.15.0',cliSource:'desktop',arch:'amd64',supported:true};
const current={latestVersion:'0.15.1',currentVersion:'0.15.1',cliSource:'desktop',message:'当前版本无需更新。',updateAvailable:false};
const tick=()=>new Promise(setImmediate);
test('recheck ignores delayed older releases, refreshes same-version status and clears stale messages',async()=>{
 const u=ui();const start=u.start();u.pending.shift().resolve(info);await start;const old=u.pending.shift();
 u.get('install-result').textContent='old';const retry=u.setup.detect();u.pending.shift().resolve({...info,version:'0.15.1'});await retry;
 u.pending.shift().resolve(current);await tick();old.resolve({...current,currentVersion:'0.15.0',updateAvailable:true});await tick();
 assert.equal(u.get('release-summary').textContent,'官方 0.15.1');assert.match(u.get('cli-status-text').textContent,/0.15.1/);assert.equal(u.get('install-result').textContent,'');
});
test('ambiguous profile leaves installation enabled and distinct from login, requires manual selection',async()=>{
 const u=ui(),conflict={...info,profiles:['desktop-a','desktop-b'],signedIn:null,message:'选择团队'};
 const start=u.start();u.pending.shift().resolve(conflict);await start;u.pending.shift().resolve(current);await tick();
 assert.equal(u.get('cli-download').disabled,false);assert.equal(u.get('profile-choice').hidden,false);
 const install=u.get('cli-download').onclick();u.pending.shift().resolve({...current,sha256:'ok'});await tick();
 u.pending.shift().resolve({...conflict,cliSource:'managed',version:'0.15.1'});await install;
 assert.match(u.get('install-result').textContent,/已安装/);assert.match(u.get('account-result').textContent,/选择团队/);
 u.get('profile-list').value='desktop-b';const choose=u.get('profile-apply').onclick();u.pending.at(-1).resolve({...conflict,profile:'desktop-b',signedIn:true});await choose;
 assert.ok(u.calls.includes('desktop-b'));assert.equal(u.calls.at(-1),'load');assert.equal(u.get('account-result').textContent,'');
});
test('receipt failure categories are distinct and never relay host diagnostics',()=>{
 const s=src('main.js'),ctx={dispatchError:(code,message)=>Object.assign(Error(message),{code})};
 vm.runInNewContext(s.slice(s.indexOf('const releases ='),s.indexOf('cindy.onHostMessage(')),ctx);
 const good={ok:true,bytes:100,sha256:'abc',token:'test'};
 for(const [fields,code] of [[{cancelled:true},'CANCELLED'],[{ok:false,message:'private'},'DOWNLOAD'],[{bytes:99},'SIZE'],[{sha256:'bad'},'HASH'],[{token:''},'TICKET']]){
 assert.throws(()=>ctx.verifyReceipt({...good,...fields},'abc',100),e=>e.code===code&&!e.message.includes('private'));
 }
});

test('403 can only offer a pinned Windows package, never report latest or permit downgrade',async()=>{
 const s=src('main.js'),local={os:'windows',arch:'amd64',supported:true,available:true,version:'0.15.1'};
 const ctx={worker:async()=>local,cindy:{fetch:async()=>({ok:true,status:403})}};
 vm.runInNewContext(s.slice(s.indexOf('const releases ='),s.indexOf('cindy.onHostMessage(')),ctx);
 const r=await ctx.checkCliUpdate();assert.equal(r.installVersion,'0.15.1');assert.equal(r.updateAvailable,null);assert.equal(r.latestVersion,null);
 assert.equal(r.bytes,9084347);assert.equal(r.sha256.length,64);local.version='0.15.2';assert.equal((await ctx.checkCliUpdate()).downloadUrl,null);
});
