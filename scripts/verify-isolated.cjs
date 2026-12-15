// Run with a directory containing the official ZIPs and GitHub asset metadata (name, digest, size).
const fs=require('fs'), os=require('os'), path=require('path'), assert=require('node:assert/strict');
const source=path.resolve(process.argv[2]);
const home=fs.mkdtempSync(path.join(os.tmpdir(),'bridge-profile-'));
for (const name of Object.keys(process.env)) if(/^MULTICA_/i.test(name))delete process.env[name];
Object.assign(process.env,{USERPROFILE:home,HOME:home,LOCALAPPDATA:home,APPDATA:home,Path:path.join(process.env.SystemRoot,'System32')});
const {installCli,localInfo}=require('../plugin/node/cli-install.cjs');
const cli=require('../plugin/node/multica.cjs');
const onboard=require('../plugin/node/desktop-tools.cjs').get_multica_cli_onboarding;
function pack(version) {
  const a=JSON.parse(fs.readFileSync(path.join(source,version+'.json'),'utf8'));
  return {downloads:{archive:path.join(source,a.name)},version,arch:'amd64',sha256:a.digest.slice(7),bytes:a.size};
}
(async()=>{
  assert.equal((await localInfo()).available,false);
  assert.equal((await onboard()).available,false);
  console.log('blank: no CLI');
  assert.equal((await installCli(pack('0.15.0'))).outcome,'installed');
  const info=await onboard();assert.equal(info.signedIn,false);assert.equal(info.version,'0.15.0');
  console.log('installed and unauthenticated',info.version);
  await assert.rejects(installCli({...pack('0.15.1'),sha256:'0'.repeat(64)}),/SHA-256/);
  assert.equal((await localInfo()).version,'0.15.0');
  console.log('hash failure preserved previous');
  assert.equal((await installCli(pack('0.15.1'))).outcome,'updated');
  assert.equal((await localInfo()).version,'0.15.1');
  assert.ok(fs.existsSync(path.join(path.dirname(cli.managedFile()),'multica.previous.exe')));
  await assert.rejects(installCli(pack('0.15.0')),/降级/);
  assert.equal((await localInfo()).version,'0.15.1');
  console.log('retry updated, backup present, downgrade refused');
})().catch(e=>{console.error(e.message);process.exitCode=1}).finally(()=>fs.rmSync(home,{recursive:true,force:true,maxRetries:3}));
