const { spawn }=require('node:child_process');
const {currentProfile,cliExecutable,invalid,MulticaError,commandText}=require('./multica.cjs');
const {appBase}=require('./issue-links.cjs');
function origin(value) {
  const clean=appBase(value);
  if(!clean || !/^https:\/\//.test(clean) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/.test(clean)) invalid('请输入 HTTPS 地址，本机开发服务可用 http://localhost。');
  return clean;
}
function loginArgs(profile, existing, {mode,server,app}) {
  const prefix=profile?['--profile',profile]:[];
  if(existing) return [...prefix,'login'];
  if(mode==='cloud') return [...prefix,'setup','cloud'];
  if(mode!=='self') invalid('请选择云端或自建实例。');
  return [...prefix,'setup','self-host','--server-url',origin(server),'--app-url',origin(app||server)];
}
async function settings(){
  const {stdout}=await commandText(['config','show']);
  const value=k=>stdout.split(/\r?\n/).find(l=>l.trimStart().startsWith(k+':'))?.trimStart().slice(k.length+1).trim();
  const server=value('server_url'),app=value('app_url');
  const existing=!!server && !/^(\(not set\)|\(unset\)|<not set>|-)$/i.test(server);
  if(existing && !appBase(server)) invalid('当前服务地址异常，请核对 CLI 配置。');
  return {existing,webUrl:appBase(app,server)};
}
let active=null;
function loginState(){return active?.state || 'idle';}
async function beginLogin(params) {
  if(active?.state==='waiting') return {state:'waiting'};
  const profile=currentProfile(), file=cliExecutable();
  const cfg=await settings();
  if((params.profile||'')!==profile || params.existing!==cfg.existing || (params.webUrl||null)!==cfg.webUrl) invalid('实例已变化，请重新检测后登录。');
  const auth=await require('./desktop-tools.cjs').multica_cli_account({operation:'auth'});
  if(auth.signedIn) return {state:'authenticated'};
  const args=loginArgs(profile,cfg.existing,params);
  if(active?.state==='waiting') return {state:'waiting'};
  const job=active={state:'waiting'};
  // Credentials and callback URLs stay in the official process. Do not parse its output.
  const child=spawn(file.path,args,{windowsHide:true,shell:false,stdio:'ignore',timeout:300000});
  child.once('exit',code=>{job.state=code===0?'complete':'failed';});
  return new Promise((resolve,reject)=>{
    child.once('spawn',()=>resolve({state:'waiting'}));
    child.once('error',()=>{job.state='failed'; reject(new MulticaError('MULTICA_LOGIN_FAILED','未能启动 CLI，请重新检测。'));});
  });
}
module.exports={loginArgs,settings,loginState,beginLogin};
