const CliSetup=(()=>{
  const get=id=>document.getElementById(id);
  const sources={managed:'独立版 · 插件管理',configured:'指定路径',desktop:'桌面内置',path:'独立版 · PATH',independent:'独立版'};
  let info, release, refresh, clear, timer, generation=0, busy=false;
  function message(text){get('install-result').hidden=!text;get('install-result').textContent=text;}
  function account(text){get('account-result').textContent=text;}
  function render(){
    account('');
    const choices=info.profiles||[];
    get('profile-choice').hidden=!choices.length;
    const list=get('profile-list');
    const selected=list.value||chosen;
    list.replaceChildren(new Option('请选择实例',''),...choices.map(value=>new Option(value,value)));
    list.value=choices.includes(selected)?selected:'';
    get('profile-apply').disabled=busy;
    const ok=info.signedIn===true, missing=info.available===false;
    get('cli-status').dataset.state=ok?'ok':'error';
    get('cli-status-title').textContent=ok?'已连接 Multica':missing?'需要 Multica CLI':info.signedIn===false?'等待 CLI 授权':'连接未确认';
    get('cli-status-text').textContent=[sources[info.cliSource],info.version,info.arch,info.cliArch&&info.cliArch!==info.arch?'CLI '+info.cliArch:''].filter(Boolean).join(' · ');
    get('install-dir').textContent='独立版安装到 '+(info.targetDir||'用户目录')+'。保留桌面版和 PATH。';
    get('cli-open-web').hidden=!info.webUrl;
    if(info.webUrl)get('cli-open-web').href=info.webUrl;
    get('cli-help').hidden=!info.available||info.signedIn!==false;
    get('server-choice').hidden=!!info.existing;
    get('cli-command').textContent=info.loginCommand||'';
    get('manual').hidden=!info.loginCommand||(!info.existing&&get('instance').value==='self');
    get('cli-login').disabled=busy||info.loginState==='waiting';
    get('cli-wait').textContent=info.loginState==='waiting'?'正在等待浏览器授权，完成后自动刷新工作区。':info.loginState==='failed'?'授权未完成，请核对服务并重试。':info.existing?'当前服务 '+(info.webUrl||'已配置'):'请选择服务，授权后自动读取工作区。';
    const btn=get('cli-download');
    btn.hidden=!info.supported || info.cliSource==='configured'|| (info.cliSource==='managed' && release?.updateAvailable===false);
    btn.disabled=busy;
    btn.textContent=missing||info.cliSource==='desktop'?'下载独立 CLI':info.cliSource==='managed'?'更新独立 CLI':'安装并切换独立版';
    get('release-summary').textContent=release?.latestVersion?'官方 '+release.latestVersion+(release.updateAvailable && (!info.version || info.version!==release.latestVersion)?' · 可更新':''):'CLI 版本与安装';
    const same=info.version && release?.latestVersion===info.version;
    get('release-result').textContent=same&&release.updateAvailable?'当前版本无需更新。':release?.message||'正在查询官方版本…';
    if(info.cliSource==='configured')get('release-result').textContent+=' 当前使用指定路径，请手动更新该文件。';
    if(missing||info.signedIn===null||release&&!release.latestVersion)get('setup-details').open=true;
    if(!info.supported && info.os)account('自动安装支持 Windows amd64 和 arm64。');
    else if(info.signedIn===null)account(info.message||'请检查 CLI 和团队服务器后重新检测。');
    else if(missing)account('下载并确认安装后，将自动检测 CLI 并引导登录。');
  }
  let request=0, chosen='';
  function check(){
    const id=++request;
    get('check-update').disabled=true;
    get('release-result').textContent='正在查询 GitHub…';
    return BoardBridge.read('boardRelease',{request:id}).catch(error=>({message:error.message})).then(value=>{
      if(id!==request)return null;
      release=value;
      if(info && value.currentVersion && (info.version!==value.currentVersion||info.cliSource!==value.cliSource)){
        info={...info,version:value.currentVersion,cliSource:value.cliSource,arch:value.arch};
      }
      if(info)render();return value;
    }).finally(()=>{if(id===request)get('check-update').disabled=false;});
  }
  async function detect(reload=true,attempt=0,keepInstall=false){
    if(busy&&!keepInstall)return;
    const seq=++generation;
    clearTimeout(timer);
    ++request;
    get('check-update').disabled=true;
    if(!attempt){
      release=null;
      if(!keepInstall)message('');
      get('release-summary').textContent='CLI 版本与安装';
      get('release-result').textContent='正在检测本机版本…';
      get('cli-status-title').textContent='正在检测 CLI…';
      get('cli-status-text').textContent='';
      get('account-result').textContent='';
      get('cli-help').hidden=true;
      get('cli-open-web').hidden=true;
    }
    get('cli-recheck').disabled=true;
    get('profile-apply').disabled=true;
    get('cli-download').disabled=true;
    try{
      const next=await BoardBridge.read('boardLoginStatus',{request:seq});
      if(seq!==generation)return;
      if(info && (next.version!==info.version || next.cliSource!==info.cliSource))release=null;
      info=next;
      if(info.profile && !chosen && !info.explicit && /^desktop-/i.test(info.profile)){
        chosen=info.profile;BoardBridge.selectProfile(chosen);
      }
      render();
      if(!release)check();else get('check-update').disabled=false;
      if(info.signedIn){
        if(reload)await refresh(seq!==1);
        else account('工作区授权尚未就绪，请重新检测。');
      }else{
        clear();
        if(info.available && info.signedIn===false && info.loginState!=='failed'){
          if(attempt<60)timer=setTimeout(()=>detect(true,attempt+1),5000);
          else get('cli-wait').textContent='等待已超时，完成登录后请重新检测。';
        }
      }
    }catch(error){
      if(seq!==generation)return;
      info=null;clear();get('cli-status-title').textContent='无法检测 CLI';get('cli-help').hidden=true;get('profile-choice').hidden=true;get('cli-open-web').hidden=true;account(error.message+' 请重新检测。');
    }finally{if(seq===generation){get('cli-recheck').disabled=false;if(!info)get('check-update').disabled=false;}}
  }
  async function install(){
    if(busy)return;
    busy=true;clearTimeout(timer);++generation;render();
    get('cli-recheck').disabled=true;
    try {
      message('正在核实官方版本和校验值…');
      const r=await check();
      if(!r?.sha256){get('setup-details').open=true;message(r?.message||'检测结果已变化，请重试。');return;}
      message('请确认下载。完成后会校验并切换到独立版。');
      const result=await BoardBridge.act('boardInstall',{version:r.latestVersion||r.installVersion});
      message('独立 CLI '+result.version+' 已安装。');
      await detect(true,0,true);
    }catch(e){message(e.message);}
    finally{busy=false;get('cli-recheck').disabled=false;if(info)render();}
  }
  async function login(){
    if(busy)return;busy=true;clearTimeout(timer);++generation;
    get('cli-login').disabled=true;get('cli-wait').textContent='正在启动官方 CLI…';
    try{
      await BoardBridge.act('boardBeginLogin',{profile:info.profile,existing:info.existing,webUrl:info.webUrl,
        mode:get('instance').value,server:get('server').value.trim(),app:get('app-url').value.trim()});
      busy=false;await detect();
    }catch(e){get('cli-wait').textContent=e.message+' 请重试。';get('cli-login').disabled=false;}
    finally{busy=false;get('cli-recheck').disabled=false;}
  }
  function init(onRefresh,onClear){
    refresh=onRefresh;clear=onClear;
    get('profile-apply').onclick=()=>{
      const value=get('profile-list').value;
      if(!value||!info.profiles?.includes(value)){account('请先选择团队实例。');return;}
      clear();chosen=value;BoardBridge.selectProfile(value);
      try{sessionStorage.removeItem('board-last-workspace');}catch{}
      return detect();
    };
    get('cli-login').onclick=login;get('cli-download').onclick=install;
    get('cli-recheck').onclick=()=>detect();get('check-update').onclick=check;
    get('instance').onchange=()=>{get('custom-host').hidden=get('instance').value!=='self';render();};
    return detect();
  }
  async function reviewProfile() {
    clear();
    await detect();
    const target=get('profile-choice').hidden ? get('cli-recheck') : get('profile-list');
    target.focus();
    target.scrollIntoView({block:'center'});
  }
  return {init,detect,reviewProfile};
})();
