const { spawn, execFile } = require('node:child_process');
const { stat } = require('node:fs/promises');
const path = require('node:path');
const { promisify } = require('node:util');
const { desktopDirectory, UUID, invalid, command, commandText, MulticaError } = require('./multica.cjs');

function appBase(app, server) {
  const explicit = app && !/^(?:\(not set\)|\(unset\)|<not set>|-)$/i.test(app);
  try {
    const u = new URL(explicit ? app : server);
    if (!['https:','http:'].includes(u.protocol) || u.username || u.password || u.search || u.hash) return null;
    if (!explicit && u.origin === 'https://api.multica.ai') return 'https://multica.ai';
    const prefix = explicit ? u.pathname : u.pathname.replace(/\/api(?:\/v1)?\/?$/, '');
    return u.origin + prefix.replace(/\/+$/, '');
  } catch { return null; }
}

async function configuredBase() {
  const {stdout} = await commandText(['config','show']);
  const field = key => stdout.split(/\r?\n/).find(line => line.trimStart().startsWith(key+':'))
    ?.trimStart().slice(key.length+1).trim();
  return appBase(field('app_url'), field('server_url'));
}

function issuePrefix(base, slug) {
  if (!base || typeof slug !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(slug)) return null;
  return base + '/' + slug + '/issues/';
}

function issueLinks(slug, issueId, base) {
  const prefix = issuePrefix(appBase(base), slug);
  if (!prefix || typeof issueId !== 'string' || !UUID.test(issueId)) invalid('无效的 Multica 工作区或任务链接。');
  const webUrl = prefix + issueId.toLowerCase();
  return { webUrl, desktopUrl: 'multica://open/issue?url=' + encodeURIComponent(webUrl) };
}

async function findDesktop() {
  if (process.platform !== 'win32') return null;
  const standard = path.join(desktopDirectory(), 'Multica.exe');
  if ((await stat(standard).catch(() => null))?.isFile()) return standard;
  const systemRoot = process.env.SystemRoot || process.env.WINDIR;
  if (!systemRoot) return null;
  try {
    const reg = path.join(systemRoot, 'System32', 'reg.exe');
    const { stdout } = await promisify(execFile)(reg, ['query', 'HKCR\\multica\\shell\\open\\command', '/ve'],
      { windowsHide: true, timeout: 3000, maxBuffer: 8192 });
    const match = /\bREG_SZ\s+(?:"([^"\r\n]+)"|([^\s"]+))\s+"?%1"?\s*$/i.exec(stdout);
    const exe = match?.[1] || match?.[2];
    if (exe && /^[A-Z]:\\/i.test(exe) && path.basename(exe).toLowerCase() === 'multica.exe' &&
        (await stat(exe)).isFile()) return exe;
  } catch { /* No usable desktop handler. */ }
  return null;
}

function launchDesktop(exe, uri) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, [uri], { cwd: path.dirname(exe), detached: true, stdio: 'ignore', shell: false });
    child.once('error', reject);
    child.once('spawn', () => { child.unref(); resolve(); });
  });
}

async function resolveWorkspace(workspaceId) {
  if (!UUID.test(workspaceId)) invalid('请提供有效工作区。');
  const [rows, base] = await Promise.all([command(['workspace','list']), configuredBase()]);
  const ws = rows.find(row=>row.id===workspaceId);
  if (!ws) throw new MulticaError('MULTICA_ACCOUNT_CHANGED','当前账号无法打开此工作区，请刷新看板。');
  return {slug:ws.slug, base:appBase(ws.app_url, base)};
}

async function openBoardIssue({ workspaceId, issueId, expectedUrl }, resolveDesktop = findDesktop, launch = launchDesktop, resolve = resolveWorkspace) {
  const {slug,base} = await resolve(workspaceId);
  const { webUrl, desktopUrl } = issueLinks(slug, issueId, base);
  if (expectedUrl && webUrl!==expectedUrl) throw new MulticaError('MULTICA_ACCOUNT_CHANGED','实例已变化，请刷新看板。');
  const exe = await resolveDesktop();
  if (exe) {
    try {
      await launch(exe, desktopUrl);
      return { outcome: 'desktop_requested', webUrl };
    } catch { /* A removed or unavailable installation falls back to the same web issue. */ }
  }
  return { outcome: 'web_fallback', webUrl };
}

module.exports = { appBase, configuredBase, issuePrefix, issueLinks, findDesktop, openBoardIssue };
