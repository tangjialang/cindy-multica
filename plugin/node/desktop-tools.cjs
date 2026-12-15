const { createHash } = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { selection, currentProfile, loginHelp, loginCommands, cliExecutable, UUID, MulticaError, command, commandText, invalid, unexpected,
  selectWorkspace, workspaceChoices } = require('./multica.cjs');
const {settings,loginState}=require('./cli-login.cjs');
const {localInfo}=require('./cli-install.cjs');

const desktopActions = {
  login: { label: '请登录 CLI。', url: 'https://multica.ai/docs/auth-tokens' },
  setup: { label: '选择独立 CLI 或桌面内置 CLI，确认版本与团队服务器后登录 CLI。', url: 'https://multica.ai/docs/cli#installation' },
  update: { label: '按实际来源更新独立 CLI 或桌面版，再检查 CLI 版本。', url: 'https://multica.ai/download' }
};

function fieldFrom(text, key) {
  const line = text.split(/\r?\n/).find((value) => value.trimStart().startsWith(key + ':'));
  return line?.trimStart().slice(key.length + 1).trim() ?? '';
}

async function cliAccount({ operation }) {
  const selected = currentProfile();
  const profile = selected || null;
  if (operation === 'auth') {
    try {
      const user = await command(['user', 'profile', 'get']);
      if (!UUID.test(user?.id)) throw unexpected();
      return { operation, profile, cliSource:cliExecutable().source, signedIn:true, verifiedBy:'user profile get' };
    } catch (error) {
      if (error.code !== 'MULTICA_LOGIN_REQUIRED') throw error;
      return { operation, profile, signedIn:false, message:error.message, ...loginCommands(selected) };
    }
  }
  if (operation === 'config') {
    const { stdout } = await commandText(['config', 'show']);
    const reported = fieldFrom(stdout, 'Profile');
    if (selected && reported && reported !== selected) throw unexpected();
    const id = fieldFrom(stdout, 'workspace_id');
    if (UUID.test(id)) return { operation, profile, defaultWorkspaceId: id, resolvedWorkspaceId: id };
    let resolvedWorkspaceId = null;
    try {
      const rows = await command(['workspace', 'list']);
      if (!Array.isArray(rows)) throw unexpected();
      if (rows.length === 1 && UUID.test(rows[0]?.id)) resolvedWorkspaceId = rows[0].id;
    } catch (error) {
      if (error.code !== 'MULTICA_LOGIN_REQUIRED') throw error;
    }
    return { operation, profile, defaultWorkspaceId: null, resolvedWorkspaceId };
  }
  if (!Object.hasOwn(desktopActions, operation)) invalid('未知的 Multica CLI 账号操作。');
  return { operation, outcome: 'manual_action_required', ...desktopActions[operation],
    ...(operation === 'login' ? { profile, label:loginHelp(selected), ...loginCommands(selected) } : {}) };
}

async function cliOnboarding() {
  const info=await localInfo();
  const result={...info,loginState:loginState(),releaseUrl:'https://github.com/multica-ai/multica/releases/latest'};
  if(!info.available) return {...result,signedIn:false,errorCode:'MULTICA_CLI_MISSING'};
  if(!info.version) return {...result,signedIn:null,message:'无法读取 CLI 版本，请检查文件并重试。'};
  try {
    const state=selection();
    if(state.choices.length>1 || state.stale)result.profiles=state.choices;
    if(state.stale)result.stale=true;
    if(state.explicit)result.explicit=true;
    result.profile=currentProfile()||null;
    const cfg=await settings();
    Object.assign(result,cfg);
    const auth=await cliAccount({operation:'auth'});
    if(!cfg.existing && !auth.signedIn){
      auth.loginCommand=auth.loginCommand.replace(/ login$/, ' setup cloud');
      auth.message='请先选择团队所在的服务，再通过官方 CLI 授权。';
    }
    return {...result,...auth};
  }catch(e){
    if(!(e instanceof MulticaError))throw e;
    return {...result,signedIn:null,errorCode:e.code,message:e.message};
  }
}

async function chatHistory({ workspaceId, limit = 10 }) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 25) invalid('limit 必须为 1 至 25 的整数。');
  const scope = await selectWorkspace(workspaceId);
  if (scope.choices) return workspaceChoices(scope.choices);
  try {
    const history = await command(['chat', 'history', '--limit', String(limit)], scope.id);
    return { workspaceId: scope.id, history };
  } catch (error) {
    if (error.code !== 'MULTICA_FORBIDDEN') throw error;
    return { workspaceId: scope.id, outcome: 'context_not_authorized',
      message: 'Multica 拒绝读取聊天。请在有权限的 Multica 对话及其会话上下文中查看。' };
  }
}

async function listEnvironments({ workspaceId }) {
  const scope = await selectWorkspace(workspaceId);
  if (scope.choices) return workspaceChoices(scope.choices);
  try {
    const environments = await command(['environment', 'list'], scope.id);
    return { workspaceId: scope.id, environments };
  } catch (error) {
    if (error.code !== 'MULTICA_DAEMON_TASK_REQUIRED') throw error;
    return { workspaceId: scope.id, outcome: 'daemon_task_required', message: error.message };
  }
}

async function fetchAttachment({ workspaceId, attachmentId }) {
  if (typeof attachmentId !== 'string' || !UUID.test(attachmentId)) invalid('attachmentId 必须为附件 UUID。');
  const scope = await selectWorkspace(workspaceId);
  if (scope.choices) return workspaceChoices(scope.choices);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'cindy-multica-download-'));
  try {
    const { stdout } = await commandText(['attachment', 'download', attachmentId, '--output-dir', directory], scope.id);
    const metadata = JSON.parse(stdout);
    const names = await fs.readdir(directory, { withFileTypes: true });
    if (metadata?.id?.toLowerCase() !== attachmentId.toLowerCase() || names.length !== 1 ||
        !names[0].isFile() || names[0].name !== metadata.filename) throw unexpected();
    const file = path.join(directory, names[0].name);
    if ((await fs.stat(file)).size > 512 * 1024) {
      throw new MulticaError('MULTICA_ATTACHMENT_TOO_LARGE', 'Cindy 插件支持保存不超过 512 KiB 的附件。请在 Multica 中下载更大的文件。');
    }
    const data = await fs.readFile(file);
    const extension = path.extname(names[0].name);
    const filename = 'multica-attachment' + (/^\.[A-Za-z0-9]{1,10}$/.test(extension) ? extension : '');
    return { attachmentId: metadata.id, workspaceId: scope.id, bytes: data.length,
      sha256: createHash('sha256').update(data).digest('hex'), content: data.toString('base64'),
      filename, originalFilename: names[0].name };
  } finally {
    await fs.rm(directory, { recursive: true, force: true, maxRetries: 2 });
  }
}

module.exports = { multica_cli_account: cliAccount, get_multica_cli_onboarding: cliOnboarding, get_multica_chat_history: chatHistory,
  list_multica_environments: listEnvironments, fetchAttachment };
