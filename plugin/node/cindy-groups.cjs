// CLI entry point and worker transport for a separately authorized MCPorter profile.
// The executable, server alias and tool set cannot be supplied by an issue or a panel.
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { UUID, MulticaError } = require('./multica.cjs');

const exec = promisify(execFile);
const server = 'cindy-groups';
const tools = { list: 'list_groups', resolve: 'get_group', send: 'send_group_message', replies: 'read_group_messages' };
function problem(code, message) { return new MulticaError(code, message); }
function invalid() { throw problem('CINDY_GROUP_CLI_INPUT', '群聊命令的参数无效。'); }
function id(value) { return typeof value === 'string' && UUID.test(value); }
function groupRef(value) { return typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 200 && !/[\x00-\x1f\x7f]/.test(value); }

async function regular(file) { return Boolean(file && (await fs.stat(file).catch(() => null))?.isFile()); }
function createGroupCli({ home = os.homedir(), toolsDirectory, clock = () => performance.now(), run = exec } = {}) {
  const root = path.join(home, '.multica-bridge');
  const config = path.join(root, 'mcporter.json');
  let cached, inFlight;

  async function connection() {
    let st;
    try { st = await fs.stat(config, {bigint:true}); } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw problem('CINDY_GROUP_CLI_CONFIG', '无法读取本机群聊 CLI 配置。');
    }
    if (!st.isFile() || st.size > 262144n) throw problem('CINDY_GROUP_CLI_CONFIG', '群聊 CLI 配置无效。');
    const stamp = [st.ino, st.size, st.mtimeNs, st.ctimeNs].join('/');
    let cfg;
    try { cfg = JSON.parse(await fs.readFile(config, 'utf8')); } catch { throw problem('CINDY_GROUP_CLI_CONFIG','群聊 CLI 配置需要为有效 JSON。'); }
    if (!cfg?.mcpServers?.[server] || !Array.isArray(cfg.imports) || cfg.imports.length) {
      throw problem('CINDY_GROUP_CLI_CONFIG','请在专用配置中显式登记 cindy-groups 服务，并使用空 imports。');
    }
    const localModules = toolsDirectory || path.join(root, 'tools', 'node_modules');
    const modules = [localModules];
    if (process.env.APPDATA) modules.push(path.join(process.env.APPDATA, 'npm', 'node_modules'));
    const launchers = modules.map(dir => path.join(dir, 'mcporter', 'dist', 'cli.js'));
    const nodes = [path.join(localModules, 'node-win-x64', 'bin', 'node.exe'),
      path.join(process.env.ProgramFiles || 'C:/Program Files', 'nodejs', 'node.exe')];
    const [launcher, node] = await Promise.all([launchers, nodes].map(async paths => {
      for (const p of paths) if (await regular(p)) return p;
      return null;
    }));
    if (!launcher || !node) throw problem('CINDY_GROUP_CLI_MISSING','已配置群聊服务，请安装 MCPorter 和兼容的 Node.js。');
    return { node, launcher, stamp };
  }

  async function invoke(conn, operation, args) {
    const payload = JSON.stringify({ name: tools[operation], args });
    let output;
    try {
      const child = run(conn.node, [conn.launcher,'--config',config,'call',server+'.call_tool',
        '--args','-','--output','json','--no-oauth','--timeout','10000'],
        {cwd:root, encoding:'utf8', timeout:14000, maxBuffer:1024*1024, windowsHide:true, shell:false});
      child.child.stdin.on('error',()=>{});
      child.child.stdin.end(payload, 'utf8');
      output = (await child).stdout;
    } catch { throw problem('CINDY_GROUP_CLI_OFFLINE','群聊 CLI 未取得回执，请检查已授权的 cindy-groups 服务。'); }
    let result;
    try {
      result=JSON.parse(output);
      if (result?.isError) throw Error('rejected');
      if (result.structuredContent) result=result.structuredContent;
      else if (Array.isArray(result.content) && !result.isError) result=JSON.parse(result.content.find(x=>x.type==='text').text);
    } catch { throw problem('CINDY_GROUP_CLI_RESPONSE','群聊 CLI 返回了无法验证的结果。'); }
    if (result?.ok!==true) throw problem('CINDY_GROUP_CLI_REJECTED','群聊服务未允许操作或未返回成功回执。');
    return result;
  }

  async function directory({fresh=false}={}) {
    const conn=await connection();
    if (!conn) {cached=undefined;return {configured:false};}
    if (!fresh && cached?.stamp===conn.stamp && cached.until>clock()) return cached.value;
    if (inFlight?.stamp===conn.stamp) return inFlight.promise;
    const flight={stamp:conn.stamp};
    flight.promise=invoke(conn,'list',{}).then(async result=>{
      if (!id(result.self_actor_id) || !Array.isArray(result.groups)) invalid();
      const value={configured:true,self:result.self_actor_id,groups:result.groups.filter(g=>!g.archived&&!g.hidden).map(g=>{
        if (!id(g.group_id)||!groupRef(g.name)) invalid();return {id:g.group_id,name:g.name};
      }),syncedAt:Date.now()};
      if ((await connection())?.stamp!==conn.stamp) throw problem('CINDY_GROUP_CLI_CONFIG','群聊连接已更换，请重新读取。');
      cached={stamp:conn.stamp,until:clock()+5000,value};return value;
    }).finally(()=>{if(inFlight===flight)inFlight=undefined;});
    inFlight=flight;return flight.promise;
  }

  async function call(operation, params={}) {
    if (operation==='list') return directory(params);
    if (!['resolve','send','replies'].includes(operation)||!groupRef(params.group)) invalid();
    const conn=await connection();
    if (!conn) throw problem('CINDY_GROUP_CLI_NOT_CONFIGURED','本机未配置独立群聊 CLI 连接。');
    const group=await invoke(conn,'resolve',{group_id:params.group});
    if (!id(group.group_id)||!id(group.self_actor_id)||!groupRef(group.name)||group.archived ||
        !group.members?.some(m=>m.actor_id===group.self_actor_id) ||
        (id(params.group)? group.group_id!==params.group : group.name!==params.group)) {
      throw problem('CINDY_GROUP_CLI_TARGET','服务未能精确匹配该群。');
    }
    const resolved={id:group.group_id,name:group.name,self:group.self_actor_id};
    if (operation==='resolve') return resolved;
    if (!id(params.self)||params.self!==resolved.self || !id(params.group)||params.name!==resolved.name) {
      throw problem('CINDY_GROUP_CLI_IDENTITY','账号或目标群已变化，请重新核对。');
    }
    if ((await connection())?.stamp!==conn.stamp) throw problem('CINDY_GROUP_CLI_CONFIG','群聊连接已更换，请重新核对。');
    if (operation==='send') {
      if(!id(params.key)||typeof params.text!=='string'||!params.text.trim()||params.text.length>8000)invalid();
      const result=await invoke(conn,'send',{group_id:resolved.id,text:params.text,idempotency_key:params.key});
      if(result.group_id!==resolved.id||result.author_actor_id!==resolved.self||!id(result.message_id)) {
        throw problem('CINDY_GROUP_CLI_UNCONFIRMED','群消息回执与目标不符，请先核对。');
      }
      return {messageId:result.message_id};
    }
    if(!id(params.root))invalid();
    const result=await invoke(conn,'replies',{group_id:resolved.id,thread_root_id:params.root,limit:20});
    if (result.group_id!==resolved.id||result.mode!=='thread'||result.thread_root_id!==params.root||!Array.isArray(result.messages)) invalid();
    return {group_id:resolved.id,thread_root_id:params.root,mode:'thread', messages:result.messages.slice(0,20).filter(m=>
      id(m.id)&&m.group_id===resolved.id&&m.thread_root_id===params.root&&!m.deleted&&typeof m.text==='string').map(m=>({
        id:m.id,group_id:m.group_id,thread_root_id:m.thread_root_id,text:m.text.slice(0,8000),author_name:m.author_name
      }))};
  }
  return {directory,call};
}

const cli = createGroupCli();
module.exports={ createGroupCli, directory:cli.directory, call:cli.call };
if(require.main===module){
  (async()=>{
    const op=process.argv[2];
    if (!Object.hasOwn(tools,op)) throw Error('用法：node cindy-groups.cjs list|resolve|send|replies；参数通过标准输入 JSON 提供。');
    let raw='';
    if (!process.stdin.isTTY) for await(const chunk of process.stdin){raw+=chunk;if(raw.length>65536)invalid();}
    const result=await cli.call(op,raw.trim()?JSON.parse(raw):{});
    process.stdout.write(JSON.stringify(result)+'\n');
  })().catch(err=>{process.stderr.write((err.code || 'CINDY_GROUP_CLI_ERROR')+'\n'); process.exitCode=1;});
}
