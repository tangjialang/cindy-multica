const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { resolveCliExecutable } = require('../plugin/node/multica.cjs');

test('CLI resolution prefers explicit, PATH, independent install, then desktop fallback', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'multica-cli-path-'));
  const explicit = path.join(root, 'explicit.exe');
  const pathDir = path.join(root, 'path');
  const independent = path.join(root, 'independent.exe');
  const desktop = path.join(root, 'desktop.exe');
  await fs.mkdir(pathDir);
  await Promise.all([explicit, path.join(pathDir, 'multica.exe'), independent, desktop].map(file => fs.writeFile(file, '')));
  const base = {env:{USERPROFILE:root, LOCALAPPDATA:root, Path:'', MULTICA_CLI_PATH:''},platform:'win32'};
  assert.equal(resolveCliExecutable({...base,env:{...base.env,MULTICA_CLI_PATH:explicit},independentPaths:[independent],desktopPath:desktop}).source,'configured');
  assert.equal(resolveCliExecutable({...base,pathEntries:[pathDir],independentPaths:[independent],desktopPath:desktop}).source,'path');
  assert.equal(resolveCliExecutable({...base,pathEntries:[],independentPaths:[independent],desktopPath:desktop}).source,'independent');
  assert.equal(resolveCliExecutable({...base,pathEntries:[],independentPaths:[],desktopPath:desktop}).source,'desktop');
  await fs.rm(root, {recursive:true, force:true});
});

test('profile selection distinguishes desktop markers, explicit profiles and standalone default',async t=>{
  const {discoverProfile}=require('../plugin/node/multica.cjs');
  const home=await fs.mkdtemp(path.join(os.tmpdir(),'multica-profiles-'));
  t.after(()=>fs.rm(home,{recursive:true,force:true}));
  const add=async (name,marked)=>{
    const dir=path.join(home,'.multica','profiles',name);
    await fs.mkdir(dir,{recursive:true});
    if(marked)await fs.writeFile(path.join(dir,'.desktop-user-id'),'');
  };
  await add('desktop-api.multica.ai',false);
  await add('qa',true);
  assert.equal(discoverProfile({},home),'');
  await add('desktop-example',true);
  assert.equal(discoverProfile({},home),'desktop-example');
  await add('desktop-second',true);
  assert.throws(()=>discoverProfile({},home),{code:'MULTICA_PROFILE_REQUIRED'});
  assert.equal(discoverProfile({MULTICA_PROFILE:'chosen'},home),'chosen');
  assert.throws(()=>discoverProfile({MULTICA_PROFILE:'..'},home),{code:'MULTICA_INVALID_ARGUMENT'});
});
test('skip relative directories, GUI and non-files',async t=>{
  const dir=await fs.mkdtemp(path.join(os.tmpdir(),'multica-path-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const gui=path.join(dir,'@multicadesktop');
  await fs.mkdir(gui);
  await fs.writeFile(path.join(gui,'multica.exe'),'');
  assert.equal(resolveCliExecutable({env:{MULTICA_CLI_PATH:dir},platform:'win32',
    pathEntries:['.',gui],independentPaths:[],desktopPath:dir}),null);
});
