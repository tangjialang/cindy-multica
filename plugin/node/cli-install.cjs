const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { promisify } = require('node:util');
const run = promisify(require('node:child_process').execFile);
const { managedFile, MulticaError, resolveCliExecutable } = require('./multica.cjs');
const fail = message => { throw new MulticaError('MULTICA_INSTALL_FAILED',message); };
function platform() {
  const arch = ({x64:'amd64',arm64:'arm64'})[os.arch()] || os.arch();
  return {os:process.platform==='win32'?'windows':process.platform, arch,
    targetDir:path.dirname(managedFile()), supported:process.platform==='win32' && ['amd64','arm64'].includes(arch)};
}
async function version(file) {
  const {stdout} = await run(file,['version','--output','json'],{windowsHide:true,timeout:8000,cwd:path.dirname(file)});
  return JSON.parse(stdout);
}
async function localInfo() {
  const machine=platform(), file=resolveCliExecutable();
  if (!file) return {...machine,available:false};
  try {
    const info=await version(file.path);
    return {...machine,available:true,cliSource:file.source,version:info.version,cliArch:info.arch};
  } catch {return {...machine,available:true,cliSource:file.source,version:null};}
}
// No archive path ever becomes an output path. Copy exactly one regular, root-level CLI.
const extract = String.raw`
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=[IO.Compression.ZipFile]::OpenRead($env:BRIDGE_ZIP)
try {
  if($zip.Entries.Count -gt 80){throw 'size'}
  $entries=@($zip.Entries | Where-Object {$_.FullName -ieq 'multica.exe'})
  $e=$entries[0]
  if($entries.Count -ne 1 -or $e.Length -gt 134217728 -or $e.Length -lt 1024 -or (($e.ExternalAttributes -shr 16) -band 61440) -notin @(0,32768)){throw 'layout'}
  [IO.Compression.ZipFileExtensions]::ExtractToFile($e,$env:BRIDGE_EXE)
} finally { $zip.Dispose() }
`;
async function checkedDir(dir) {
  await fs.mkdir(dir,{recursive:true});
  const st=await fs.lstat(dir);
  if (!st.isDirectory() || st.isSymbolicLink()) fail('安装目录不安全。请检查目录后重试。');
}
async function digest(file) {return createHash('sha256').update(await fs.readFile(file)).digest('hex');}
function older(a,b) {
  const parts=b.split('.').map(Number);
  for(const [i,n] of a.split('.').map(Number).entries()) if(n!==parts[i]) return n<parts[i];
  return false;
}
async function install({downloads,version:target,sha256,bytes,arch}) {
  const machine=platform(), dir=machine.targetDir, dest=managedFile();
  if(!machine.supported || arch!==machine.arch || !/^\d+\.\d+\.\d+$/.test(target) || !/^[a-f0-9]{64}$/.test(sha256) ||
    !Number.isSafeInteger(bytes) || bytes<1024 || bytes>67108864 || !downloads?.archive) fail('缺少可信的 Windows 安装包，请重新检查更新。');
  await checkedDir(path.dirname(dir)); await checkedDir(dir);
  const stage=await fs.mkdtemp(path.join(dir,'.stage-'));
  const archive=path.join(stage,'release.zip'), candidate=path.join(stage,'multica.exe');
  const backup=path.join(dir,'multica.previous.exe');
  try {
    if ((await fs.stat(downloads.archive)).size!==bytes) fail('安装包大小不符，请重新下载。');
    await fs.copyFile(downloads.archive,archive);
    if(await digest(archive)!==sha256) fail('SHA-256 校验失败，已停止安装。');
    const ps=path.join(process.env.SystemRoot || 'C:\\Windows','System32','WindowsPowerShell','v1.0','powershell.exe');
    await run(ps,['-NoProfile','-NonInteractive','-Command',extract],{timeout:16000,windowsHide:true,
      env:{...process.env,BRIDGE_ZIP:archive,BRIDGE_EXE:candidate}});
    const preview=await version(candidate);
    if(preview.version!==target || preview.os!=='windows' || preview.arch!==arch) fail('安装包版本或架构不符。');
    const current=await fs.lstat(dest).catch(e=>{if(e.code!=='ENOENT')throw e;return null;});
    if(current){
      if(!current.isFile()||current.isSymbolicLink()) fail('目标文件异常。');
      const old=await version(dest);
      if(!/^\d+\.\d+\.\d+$/.test(old.version)||older(target,old.version)) fail('已保留现有版本，禁止降级。');
      if(old.version===target) return {outcome:'current',version:target};
      const copy=path.join(stage,'previous.exe');
      await fs.copyFile(dest,copy); await fs.rename(copy,backup);
    }
    await fs.rename(candidate,dest);
    try {
      const after=await version(dest);
      if(after.version!==target || after.arch!==arch || after.commit!==preview.commit) throw Error();
    } catch {
      if(current) await fs.rename(backup,dest); else await fs.unlink(dest);
      fail('安装后校验失败，已回退。');
    }
    return {outcome:current?'updated':'installed',version:target};
  } finally { await fs.rm(stage,{recursive:true,force:true,maxRetries:2}).catch(()=>{}); }
}
let installing=false;
async function installCli(params){
  if(installing) fail('已有安装正在进行。');
  installing=true;
  try {return await install(params);}catch(e){if(e instanceof MulticaError)throw e;fail('解压、备份或替换失败。请检查空间、目录权限和占用，稍后重试。');}
  finally {installing=false;}
}
module.exports={localInfo,installCli,platform};
