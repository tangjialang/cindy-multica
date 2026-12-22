const { spawn } = require('node:child_process');
const { dirname } = require('node:path');
const { cliExecutable, currentProfile, MulticaError } = require('./multica.cjs');

const unavailable = () => new MulticaError('MULTICA_MCP_UNAVAILABLE', '无法核对 Multica MCP 连接，请检查当前团队实例。');
const supported = new Set(['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25']);
const fields = { list_members: {}, list_agents_and_squads: {},
  get_issue: { issue: 'string', include_comments: 'boolean' },
  add_comment: { issue: 'string', content: 'string', parent_comment_id: 'string', idempotency_key: 'string' },
  update_issue: { issue: 'string', status: 'string' } };

async function withWorkspaceMcp(workspace, callback, {launch=spawn, readProfile=currentProfile,
    executable=()=>cliExecutable().path} = {}) {
  if (!/^[a-z0-9][a-z0-9-]{0,79}$/i.test(workspace) || process.env.MULTICA_TOKEN) throw unavailable();
  const profile = readProfile();
  const exe = executable();
  const child = launch(exe, [...(profile ? ['--profile', profile] : []), 'mcp', '--workspace', workspace], {
    cwd: dirname(exe), windowsHide: true, stdio: ['pipe', 'pipe', 'ignore']
  });
  let current, sequence = 0, buffer = '', closed = false;
  function stop() {
    if (closed) return;
    closed = true;
    current?.reject(unavailable());
    child.kill();
  }
  const timer = setTimeout(stop, 18000);
  child.on('error', stop);
  child.on('exit', stop);
  child.stdin.on('error', stop);
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    if (closed) return;
    buffer += chunk;
    if (buffer.length > 256000) { stop(); return; }
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      let row;
      try { row = JSON.parse(line); } catch { stop(); return; }
      if (!current || row?.jsonrpc !== '2.0' || current.id !== row.id) continue;
      const wait = current;
      current = null;
      if (row.error) {
        const absent = wait.method === 'initialize' && row.error.code === -32000 &&
          /^Multica MCP error \(HTTP 404\)(?:$|:)/.test(row.error.message || '');
        wait.reject(absent ? new MulticaError('MULTICA_MCP_NOT_DEPLOYED', '当前实例未提供该 MCP 端点。') : unavailable());
      } else wait.resolve(row.result);
    }
  });
  function send(message) { child.stdin.write(JSON.stringify({jsonrpc:'2.0', ...message}) + '\n'); }
  function rpc(method, params) {
    if (closed || current) return Promise.reject(unavailable());
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      current = { id, method, resolve, reject };
      send({ id, method, params });
    });
  }
  try {
    const init = await rpc('initialize', {protocolVersion:'2025-03-26', capabilities:{},
      clientInfo:{name:'Cindy Multica Bridge',version:'1'}});
    if (!supported.has(init?.protocolVersion) || !init.capabilities?.tools) throw unavailable();
    send({method:'notifications/initialized'});
    const directory = new Map();
    let cursor;
    for (let page = 0; page < 3; page++) {
      const result = await rpc('tools/list', cursor ? {cursor} : {});
      if (!Array.isArray(result?.tools)) throw unavailable();
      for (const tool of result.tools) {
        if (typeof tool?.name !== 'string' || directory.has(tool.name)) throw unavailable();
        directory.set(tool.name, tool.inputSchema);
      }
      cursor = result.nextCursor;
      if (!cursor) break;
      if (typeof cursor !== 'string' || cursor.length > 512) throw unavailable();
    }
    if (cursor) throw unavailable();
    return await callback({ async call(name, args, beforeSend) {
      const schema = directory.get(name);
      if (!Object.hasOwn(fields, name) || schema?.type !== 'object' || !Object.entries(fields[name])
        .every(([key,type]) => schema.properties?.[key]?.type === type) ||
        (schema.required && (!Array.isArray(schema.required) || !schema.required.every(key => Object.hasOwn(args,key))))) {
        throw new MulticaError('MULTICA_MCP_TOOL_UNAVAILABLE', '当前工作区未授权该 MCP 工具，或工具契约不兼容。');
      }
      if (closed) throw unavailable();
      beforeSend?.();
      const result = await rpc('tools/call', { name, arguments:args });
      if (result?.isError || !Array.isArray(result?.content)) throw unavailable();
      try { return JSON.parse(result.content.find(item => item.type === 'text').text); }
      catch { throw unavailable(); }
    } });
  } finally {
    clearTimeout(timer);
    stop();
  }
}

module.exports = { withWorkspaceMcp };
