// Preload only in the isolated worker. Keep CLI argument construction, context and resolver real.
const fs=require('node:fs'), path=require('node:path'), os=require('node:os');
const {promisify}=require('node:util');
const home=process.env.FIXTURE_HOME;
if (!home || os.homedir()!==home || !path.basename(home).startsWith('multica-profile-test-')) throw Error('fixture only');
const read=()=>JSON.parse(fs.readFileSync(path.join(home,'teams.json'),'utf8'));
const log=data=>fs.appendFileSync(path.join(home,'calls'),JSON.stringify(data)+'\n');
function run(file,argv) {
  if(!file.startsWith(home+path.sep))throw Error('not a fixture binary');
  const args=[...argv];
  const take=flag=>{const i=args.indexOf(flag);return i<0?null:args.splice(i,2)[1];};
  const profile=take('--profile'),ws=take('--workspace-id');take('--output');
  const [a,b,c,id]=args, team=read()[profile];
  log({profile,ws,args});
  const out=data=>({stdout:typeof data==='string'?data:JSON.stringify(data),stderr:''});
  if(a==='version')return out({version:'0.15.1',arch:'amd64'});
  if(!team || (ws && team.workspace.id!==ws))throw Error('wrong profile');
  if(a==='config')return out('server_url: https://'+profile+'.invalid/api\n');
  if(a==='user')return out({id:team.user});
  if(a==='workspace'&&b==='list')return out(team.denied?[]:[team.workspace]);
  if(a==='issue'&&b==='list')return out({issues:[team.issue],has_more:false});
  if(a==='issue'&&b==='get'&&c===team.issue.id)return out(team.issue);
  if(team.images && a==='attachment' && b==='download') {
    const file=team.images.find(x=>x.id===c);
    fs.writeFileSync(path.join(take('--output-dir'),file.filename),Buffer.from(team.png,'base64'));
    return out(file);
  }
  if(team.images && a==='issue'&&b==='comment'&&c==='list')return out(team.comments);
  if(a==='issue'&&b==='comment'&&id===team.issue.id){
    if(c==='list' && !args.includes('--thread'))return out([]);
    const file=path.join(home,profile+'-comment');
    if(c==='add'){
      const promise=Promise.withResolvers();
      promise.promise.child={stdin:{on(){},end(content){
        const row={id:team.commentId,issue_id:id,content};fs.writeFileSync(file,JSON.stringify(row));promise.resolve(out(row));
      }}};
      return promise.promise;
    }
    if(c==='list')return out([JSON.parse(fs.readFileSync(file,'utf8'))]);
  }
  return out([]);
}
const cp=require('node:child_process');
cp.execFile=()=>{throw Error('fixture execution disabled');};
cp.execFile[promisify.custom]=(file,args)=>{const r=run(file,args);return r.child?r:process.env.FIXTURE_DELAY?new Promise(resolve=>setTimeout(()=>resolve(r),args.includes('download')?80:20)):Promise.resolve(r);};
cp.spawn=()=>{throw Error('no external command');};
