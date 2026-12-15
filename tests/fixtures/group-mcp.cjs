// Disposable stdio MCP server for exercising the real MCPorter executable.
const fs = require('node:fs');
const {createInterface} = require('node:readline');
const {randomUUID} = require('node:crypto');
const file = process.argv[2];
const stdin = createInterface({input:process.stdin});
stdin.on('line', line => {
  const {method,id,params} = JSON.parse(line);
  if (id === undefined) return;
  let result;
  if (method === 'initialize') {
    result = {protocolVersion:params.protocolVersion, capabilities:{tools:{}}, serverInfo:{name:'fixture',version:'1'}};
  } else if (method === 'tools/list') {
    result = {tools:[{name:'call_tool', inputSchema:{type:'object', properties:{name:{type:'string'},args:{type:'object'}}, required:['name','args']}}]};
  } else if (method === 'tools/call') {
    const db = JSON.parse(fs.readFileSync(file,'utf8'));
    const {name,args} = params.arguments;
    const group = {group_id:db.group,name:db.name,self_actor_id:db.actor,archived:false,members:[{actor_id:db.actor}]};
    let data;
    if (name === 'list_groups') data = {groups:[group],self_actor_id:db.actor};
    if (name === 'get_group' && [db.group,db.name].includes(args.group_id)) data = group;
    if (name === 'send_group_message' && args.group_id === db.group) {
      db.sent[args.idempotency_key] ??= {id:randomUUID(),text:args.text};
      data = {group_id:db.group,author_actor_id:db.actor,message_id:db.sent[args.idempotency_key].id};
      fs.writeFileSync(file, JSON.stringify(db));
    }
    if (name === 'read_group_messages') data = {group_id:db.group,mode:'thread',thread_root_id:args.thread_root_id,
      messages:[{id:randomUUID(),group_id:db.group,thread_root_id:args.thread_root_id,text:'[QA-1] 已核验'}]};
    result = {content:[{type:'text',text:JSON.stringify(data ? {ok:true,...data} : {ok:false})}]};
  } else result = {};
  process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
});
