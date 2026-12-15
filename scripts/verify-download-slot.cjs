// Isolated integration test. Supply Cindy v0.1.180 main/ sources as argv[2], esbuild via NODE_PATH.
// Real PluginDownloadSlot, downloader, cache and receipt handling. UI consent, Electron transport
// adapter, app shell and credential-free environment are test doubles. No real host profile.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),vm=require('node:vm');
const assert=require('node:assert/strict');
const esbuild=require('esbuild');
const source=path.resolve(process.argv[2]);
const home=fs.mkdtempSync(path.join(os.tmpdir(),'multica-download-'));
for(const k in process.env)if(/^MULTICA_/i.test(k))delete process.env[k];
const system=path.join(process.env.SystemRoot,'System32');
Object.assign(process.env,{HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,Path:system});
const {localInfo,installCli}=require('../plugin/node/cli-install.cjs');
const manifest=require('../plugin/ghost.json');
async function hostCode(){
 const result=await esbuild.build({absWorkingDir:source,stdin:{contents:"export {PluginDownloadSlot} from './cindy-brain/downloadSlot'; export {download} from './downloader/service';",resolveDir:source},platform:'node',bundle:true,write:false,format:'cjs',plugins:[{name:'shell',setup(b){
  b.onResolve({filter:/shared\/ghost|shared\/downloadProgress|\/logger$|utils\/(pinnedDirectory|replaceFile)/},a=>({path:a.path,namespace:'fixture'}));
  b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"export const ghostNetworkHostMatches=(a,b)=>a===b,GHOST_CONFIRM_BODY_MAX_CHARS=300,GHOST_CONFIRM_BUTTON_MAX_CHARS=12,initialDownloadProgress=()=>({}),isDownloadProgressActive=()=>true,createLogger=()=>({debug(){},info(){},warn(){},error(){}}),publishPinnedSibling=()=>{throw Error('unsupported')},replaceFile=(a,b)=>require('fs').promises.rename(a,b)"}));
 }}]});const mod={};new Function('module','require',result.outputFiles[0].text)(mod,require);return mod.exports;
}
async function run(){
 const {PluginDownloadSlot,download}=await hostCode();
 const ghost={dir:home,manifest,enabled:true,instanceKey:manifest.id,approval:{}};
 const events=[],hops=[];let errorCode;
 const slot=new PluginDownloadSlot({getGhost:()=>ghost,scope:()=> 'fixture',root:()=>path.join(home,'cache'),send:(_,e)=>events.push(e.data.phase),confirm:async()=> 'confirmed',
  guardedFetch:async(url,init,verify)=>{verify();const host=new URL(url).hostname;assert.ok(manifest.network.hosts.includes(host));const response=await fetch(url,init);hops.push([host,response.status]);return {response}},
  download:async opts=>{try{return await download(opts)}catch(e){errorCode=e.code;throw e}}
 });
 const api='https://api.github.com/repos/multica-ai/multica/releases/latest';
 const raw=await fetch(api,{headers:{'User-Agent':'Cindy-Multica-Bridge-QA'},signal:AbortSignal.timeout(15000)});
 if(!raw.ok)throw Error('metadata '+raw.status);
 const body=await raw.text();
 const cindy={confirm:async()=>({ok:true,confirmed:true}),fetch:async()=>({ok:true,status:200,body}),downloads:{start:spec=>slot.handle(ghost.instanceKey,{kind:'start',...spec})},node:{request:req=>slot.withNodeDownloads(ghost.instanceKey,req,async input=>({ok:true,result:{ok:true,result:await installCli(input.params)}}))}};
 const main=fs.readFileSync('plugin/main.js','utf8');const ctx={cindy,worker:localInfo,dispatchError:(code,message)=>Object.assign(Error(message),{code})};
 vm.runInNewContext(main.slice(main.indexOf('const releases ='),main.indexOf('cindy.onHostMessage(')),ctx);
 const r=await ctx.checkCliUpdate();assert.ok(r.sha256);
 const spec={id:'previous',url:r.downloadUrl,sha256:r.sha256,bytes:r.bytes};
 try{
 const confirm=await slot.handle(ghost.instanceKey,{...spec,kind:'confirm',body:'Isolated regression'});
 assert.ok(confirm.ok);const old=await slot.handle(ghost.instanceKey,{...spec,kind:'confirmed-start',grant:confirm.grant});
 console.log('previous',old.ok,errorCode,hops);assert.equal(errorCode,'URL_POLICY');
 errorCode=null;hops.length=0;events.length=0;
 const updated=await ctx.installFromRelease({version:r.latestVersion});
 assert.equal(updated.version,r.latestVersion);assert.equal((await localInfo()).version,r.latestVersion);
 console.log('verified',updated.outcome,updated.version,events.at(-1),hops,r.bytes);
 }finally{await slot.stopAndWait();}
}
run().catch(e=>{console.error(e.code||e.name,e.message?.split('?')[0].slice(0,120));process.exitCode=1}).finally(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:3}));
