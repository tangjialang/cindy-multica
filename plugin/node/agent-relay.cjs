const {finalOutput}=require('./confirmed-writeback.cjs');
const { createHash } = require('node:crypto');
const { command, commandText, currentProfile, readIssueRecord, UUID, invalid, MulticaError, statusDirectory } = require('./multica.cjs');
const { profileRevision } = require('./board-cache.cjs');
const { withWorkspaceMcp } = require('./multica-mcp.cjs');
const { neutralizeActionMentions } = require('./comment-content.cjs');

const uuid = value => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (code, message) => { throw new MulticaError(code, message); };
const terminal = new Set(['completed', 'succeeded', 'success', 'failed', 'cancelled', 'canceled']);
const success = new Set(['completed', 'succeeded', 'success']);
const agentCache = new Map();
const agentFlights = new Map();

function cleanAgent(row, source = 'cli') {
  const id = uuid(row?.id);
  if (!id) return null;
  const name = typeof row.name === 'string' ? row.name.trim().slice(0, 120) : '';
  if (!name || /[\[\]@＠\\\r\n]|mention\s*[:：]/i.test(name)) return null;
  const state = typeof row.status === 'string' ? row.status.trim().slice(0, 40) : 'unknown';
  const archived = row.archived_at != null || /archived|disabled/i.test(state);
  return { id, name, status: state, runtimeMode: typeof row.runtime_mode === 'string' ? row.runtime_mode.slice(0, 80) : '',
    permissionMode: typeof row.permission_mode === 'string' ? row.permission_mode.slice(0, 80) : '',
    available: !archived, archived, source };
}

function createAgentRelay({ cli = command, help = commandText, read = readIssueRecord,
  revision = profileRevision, profile = currentProfile, mcp = withWorkspaceMcp,
  statuses = statusDirectory } = {}) {
  async function scope({ workspaceId, issueId, expectedAccount }) {
    if (![workspaceId, issueId, expectedAccount].every(uuid)) invalid('请选择当前看板工作区和工单。');
    const config = await revision();
    const name = profile();
    if (!config || !name) fail('MULTICA_AGENT_PROFILE', '请使用可核对的本地桌面登录配置。');
    const [account, spaces, members, issue] = await Promise.all([
      cli(['user', 'profile', 'get']), cli(['workspace', 'list']),
      cli(['workspace', 'member', 'list'], workspaceId), read(issueId, workspaceId)
    ]);
    if (uuid(account?.id) !== expectedAccount || await revision() !== config || profile() !== name) fail('MULTICA_ACCOUNT_CHANGED', '账号或配置已变化，请重新核对。');
    const workspace = spaces?.find?.(row => uuid(row?.id) === workspaceId);
    const member = members?.find?.(row => uuid(row?.user_id) === expectedAccount);
    if (!workspace || !/^[a-z0-9][a-z0-9-]{0,79}$/i.test(workspace.slug || '') || !member || !['owner', 'admin', 'member'].includes(member.role))
      fail('MULTICA_AGENT_PERMISSION', '无法确认当前账号的工作区成员权限。');
    if (uuid(issue?.id) !== issueId || uuid(issue?.workspace_id) !== workspaceId) fail('MULTICA_AGENT_CHANGED', '工单已变化，请重新预览。');
    return { config, profile: name, slug: workspace.slug, workspaceId, issueId, expectedAccount, issue,
      workspaceName: String(workspace.name || workspace.slug).slice(0, 100), memberRole: member.role };
  }

  async function agents(context,fresh=false) {
    const key = context.expectedAccount + ':' + context.profile + ':' + context.workspaceId + ':' + context.config;
    const hit = agentCache.get(key);
    if (!fresh && hit && hit.until > Date.now()) return hit.rows;
    if (!fresh && agentFlights.has(key)) return agentFlights.get(key);
    const flight = (async () => {
      try {
        const result = await mcp(context.slug, async client => {
          const value = await client.call('list_agents_and_squads', {});
          if (value?.workspace && value.workspace !== context.slug) fail('MULTICA_AGENT_CHANGED', '智能体目录工作区不一致。');
          return { rows: Array.isArray(value?.agents) ? value.agents : [], source: 'mcp' };
        });
        return result.rows.map(row => cleanAgent(row, result.source)).filter(Boolean);
      } catch (error) {
        if (error.code !== 'MULTICA_MCP_NOT_DEPLOYED') throw error;
        const rows = await cli(['agent', 'list'], context.workspaceId);
        if (!Array.isArray(rows)) fail('MULTICA_AGENT_DIRECTORY', '无法读取工作区智能体目录。');
        return rows.map(row => cleanAgent(row, 'cli')).filter(Boolean);
      }
    })().then(rows => { agentCache.set(key, { rows, until: Date.now() + 20000 }); return rows; })
      .finally(() => agentFlights.delete(key));
    agentFlights.set(key, flight);
    return flight;
  }

  async function boardAgentOptions(input) {
    const context = await scope(input);
    const rows = await agents(context);
    return rows.slice(0, 50).map(row => ({ ...row, duplicateName: rows.filter(other => other.name === row.name).length > 1 }));
  }

  function normalize(input, agent) {
    const agentId = uuid(input.agentId);
    const prompt = typeof input.prompt === 'string' ? input.prompt.replace(/\r\n?/g, '\n').trim() : '';
    if (!agentId || !agent || agent.id !== agentId || !agent.available || !prompt || prompt.length > 4000 ||
        /[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/.test(prompt) || /@|mention\s*[:：]|mention:\/\//i.test(prompt)) {
      invalid('请选择可用智能体，并填写不含 @ 提及的 1 至 4000 字指令。');
    }
    const comment = '[@' + agent.name + '](mention://agent/' + agent.id + ')\n\n' + prompt;
    const requestKey = 'cindy-agent-' + hash([input.expectedAccount, input.workspaceId, input.issueId, agent.id, prompt]);
    return { workspaceId: input.workspaceId, issueId: input.issueId, expectedAccount: input.expectedAccount,
      agentId, agent, prompt, comment, requestKey };
  }

  async function selected(input, context, fresh=false) {
    const rows = await agents(context,fresh);
    const row = rows.find(item => item.id === uuid(input.agentId));
    if (!row || !row.available) fail('MULTICA_AGENT_UNAVAILABLE', '所选智能体不可用或权限已变化。');
    return row;
  }

  async function preview(raw) {
    const context = await scope(raw);
    const agent = await selected(raw, context);
    const preset=raw.preset;
    if(preset!==undefined && !['交接复核','打回补充','前后端联调','父任务验收'].includes(preset))invalid('请选择复核目的。');
    const input = normalize(preset?{...raw,prompt:preset+'：请核对本工单已有成果，列出验证依据、结论和待解决项。仅回复结果，不修改工单或触发其他任务。'}:raw, agent);
    return { input: { ...input, agent: undefined }, target: { workspace: context.workspaceName,
      issue: context.issue.identifier, title: String(context.issue.title || '').slice(0, 120),
      agent: { id: agent.id, name: agent.name, status: agent.status, runtimeMode: agent.runtimeMode },
      comment: input.comment, requestKey: input.requestKey }, fingerprint: hash([context.config, context.profile, context.issue.identifier,context.issue.status,context.issue.updated_at, input.requestKey]) };
  }

  async function comments(context) {
    const rows = await cli(['issue', 'comment', 'list', context.issueId, '--full'], context.workspaceId);
    if (!Array.isArray(rows) || rows.some(row => uuid(row?.issue_id) !== context.issueId)) fail('MULTICA_AGENT_READBACK', '无法读取原工单评论。');
    return rows;
  }

  async function runRows(context) {
    const rows = await cli(['issue', 'runs', context.issueId], context.workspaceId);
    if (!Array.isArray(rows)) fail('MULTICA_AGENT_RUNS', '无法读取智能体运行记录。');
    return rows;
  }

  function matchRun(rows, commentId, agentId,context) {
    const matches=rows.filter(row=>uuid(row.id) && uuid(row.agent_id)===agentId &&
      uuid(row.issue_id)===context.issueId && uuid(row.workspace_id)===context.workspaceId &&
      uuid(row.trigger_comment_id)===commentId && !row.coalesced_comment_ids?.length && !row.supplement_comment_ids?.length);
    return matches.length===1?matches[0]:null;
  }
  function verifiedComment(row,context,commentId,content){
    return uuid(row.id)===commentId && row.content===content && !row.content_truncated && row.parent_id==null &&
      row.author_type==='member' && uuid(row.author_id)===context.expectedAccount;
  }

  async function status(raw) {
    const context = await scope(raw);
    const agent = await selected(raw, context);
    const commentId = uuid(raw.commentId);
    if (!commentId || typeof raw.requestKey !== 'string' || !/^cindy-agent-[0-9a-f]{64}$/.test(raw.requestKey)) invalid('缺少有效的回写评论和 requestKey。');
    const rows = await comments(context);
    const comment = rows.find(row => verifiedComment(row,context,commentId,raw.comment));
    const head='[@'+agent.name+'](mention://agent/'+agent.id+')\n\n';
    if (!comment || !comment.content.startsWith(head) || normalize({...raw,prompt:comment.content.slice(head.length)},agent).requestKey!==raw.requestKey) fail('MULTICA_AGENT_COMMENT', '找不到已核对的智能体评论。');
    const run = matchRun(await runRows(context), commentId, agent.id,context);
    if(await revision()!==context.config || profile()!==context.profile || uuid((await cli(['user','profile','get'])).id)!==context.expectedAccount)fail('MULTICA_ACCOUNT_CHANGED','请核对原账号。');
    if (!run) return { outcome: 'unknown', commentId, requestKey: raw.requestKey, status: 'unknown', agent };
    const state = String(run.status || 'unknown').toLowerCase();
    const output=finalOutput(run,{...context,agentId:agent.id,runId:uuid(run.id)});
    return {outcome:output?'completed':success.has(state)?'unknown':terminal.has(state)?state:
      ['running','pending','queued','in_progress'].includes(state)?'running':'unknown',commentId,
      requestKey:raw.requestKey,executionId:uuid(run.id),status:state,agent,finalOutput:output};
  }

  async function commit(prepared) {
    let started = false;
    try {
      const raw = prepared.input;
      const context = await scope(raw);
      const agent = await selected(raw, context,true);
      const input = normalize(raw, agent);
      if (input.comment!==prepared.target.comment || input.requestKey !== prepared.target.requestKey || prepared.fingerprint !== hash([context.config, context.profile, context.issue.identifier,context.issue.status,context.issue.updated_at, input.requestKey])) fail('MULTICA_AGENT_CHANGED', '预览已失效，请重新选择智能体。');
      let commentId;
      try {
        commentId = await mcp(context.slug, async client => {
          const member = await client.call('list_members', {});
          if (member?.workspace !== context.slug || uuid(member?.current_user_id) !== context.expectedAccount) fail('MULTICA_ACCOUNT_CHANGED', 'MCP 账号与看板账号不一致。');
          const issue = await client.call('get_issue', { issue: context.issueId, include_comments: false });
          if (issue?.workspace !== context.slug || uuid(issue?.issue?.workspace_id)!==context.workspaceId || uuid(issue?.issue?.id) !== context.issueId || issue.issue.identifier!==context.issue.identifier || issue.issue.updated_at !== context.issue.updated_at) fail('MULTICA_AGENT_CHANGED', '工单已变化，请重新预览。');
          const directory = await client.call('list_agents_and_squads', {});
          if (directory?.workspace!==context.slug || !Array.isArray(directory?.agents) || !directory.agents.some(row => uuid(row.id) === agent.id && cleanAgent(row)?.available && cleanAgent(row).name===agent.name)) fail('MULTICA_AGENT_UNAVAILABLE', '智能体已不可用。');
          const posted = await client.call('add_comment', { issue: context.issueId, content: input.comment, idempotency_key: input.requestKey }, () => { started = true; });
          if(posted?.workspace!==context.slug)fail('MULTICA_AGENT_READBACK','评论工作区未确认。');
          if(uuid(posted?.comment?.issue_id)!==context.issueId)fail('MULTICA_AGENT_READBACK','评论回执目标不一致。');
          return uuid(posted?.comment?.id);
        });
      } catch (error) {
        if (started || error.code !== 'MULTICA_MCP_NOT_DEPLOYED') throw error;
        const helpText = await help(['issue', 'comment', 'add', '--help']);
        if (!String(helpText.stdout || '').includes('--idempotency-key') || !String(helpText.stdout||'').includes('--content-stdin')) throw error;
        started = true;
        commentId = uuid((await cli(['issue', 'comment', 'add', context.issueId, '--idempotency-key', input.requestKey, '--content-stdin'], context.workspaceId, input.comment))?.id);
      }
      if (!commentId) return { outcome: 'unknown', requestKey: input.requestKey, message: '评论已提交但未取得评论 ID，请人工核对。' };
      const rows = await comments(context);
      if (!rows.some(row => verifiedComment(row,context,commentId,input.comment))) return { outcome: 'unknown', commentId, requestKey: input.requestKey, message: '评论未能读回确认。' };
      const run = matchRun(await runRows(context), commentId, agent.id,context);
    if(await revision()!==context.config || profile()!==context.profile || uuid((await cli(['user','profile','get'])).id)!==context.expectedAccount)fail('MULTICA_ACCOUNT_CHANGED','请核对原账号。');
      return {workspaceId:context.workspaceId,issueId:context.issueId,identifier:context.issue.identifier,outcome:run?'queued':'comment_verified',commentId,requestKey:input.requestKey,
        executionId: uuid(run?.id), status: String(run?.status || 'unknown'), agent };
    } catch (error) {
      return started ? { outcome: 'unknown', message: '写入结果未确认，请到原工单核对。' } : { outcome: 'blocked', message: error instanceof MulticaError ? error.message : '无法提交智能体评论。' };
    }
  }

  async function finalizePreview(raw) {
    const result = await status(raw);
    if (result.outcome !== 'completed' || !result.finalOutput) fail('MULTICA_AGENT_RESULT', '尚未取得明确完成结果，不能更新工单状态。');
    const context = await scope(raw);
    const directory = await statuses(context.workspaceId);
    if (!Array.isArray(directory) || !directory.some(row => row.key === raw.status)) fail('MULTICA_UNKNOWN_STATUS', '状态键不在当前工作区目录中。');
    const key = 'cindy-agent-final-' + hash([raw.requestKey, result.executionId, raw.status, result.finalOutput]);
    return { input: { ...raw, issueId: context.issueId, workspaceId: context.workspaceId, expectedAccount: context.expectedAccount },
      key, fingerprint: hash([context.config, context.profile, context.issue.identifier,context.issue.status,context.issue.updated_at, key]), target: { issue: context.issue.identifier,
        title: context.issue.title, status: raw.status, executionId: result.executionId, output: result.finalOutput } };
  }

  async function finalizeCommit(prepared) {
    let started = false;
    try {
      const check = await finalizePreview(prepared.input);
      if (check.key !== prepared.key || check.fingerprint !== prepared.fingerprint) fail('MULTICA_AGENT_CHANGED', '完成结果或工单状态已变化，请重新核对。');
      const context = await scope(prepared.input);
      try {
        await mcp(context.slug, async client => {
          const issue = await client.call('get_issue', { issue: context.issueId, include_comments: false });
          if (issue?.workspace!==context.slug || uuid(issue?.issue?.workspace_id)!==context.workspaceId || uuid(issue?.issue?.id) !== context.issueId || issue.issue.identifier!==context.issue.identifier || issue.issue.updated_at !== context.issue.updated_at) fail('MULTICA_AGENT_CHANGED', '工单已变化，请重新核对。');
          const member=await client.call('list_members',{});
          if(uuid(member?.current_user_id)!==context.expectedAccount||member.workspace!==context.slug)fail('MULTICA_ACCOUNT_CHANGED','MCP 账号已变化。');
          const ack=await client.call('update_issue', { issue: context.issueId, status: prepared.input.status }, () => { started = true; });
          if(ack?.workspace!==context.slug||uuid(ack.issue?.id)!==context.issueId||uuid(ack.issue.workspace_id)!==context.workspaceId||ack.issue.identifier!==context.issue.identifier||(ack.issue.status_key??ack.issue.status)!==prepared.input.status)fail('MULTICA_AGENT_READBACK','状态回执目标不一致。');
          const after = await client.call('get_issue', { issue: context.issueId, include_comments: false });
          if (after?.workspace!==context.slug || after?.issue?.identifier!==context.issue.identifier || uuid(after?.issue?.id)!==context.issueId || uuid(after.issue.workspace_id)!==context.workspaceId || (after.issue.status !== prepared.input.status && after.issue.status_key !== prepared.input.status)) fail('MULTICA_AGENT_READBACK', '状态更新未读回确认。');
        });
      } catch (error) {
        if (started || error.code !== 'MULTICA_MCP_NOT_DEPLOYED') throw error;
        started = true;
        const ack=await cli(['issue', 'status', context.issueId, prepared.input.status, '--no-start'], context.workspaceId);
        if(uuid(ack?.id)!==context.issueId||uuid(ack.workspace_id)!==context.workspaceId||ack.identifier!==context.issue.identifier||(ack.status_key??ack.status)!==prepared.input.status)fail('MULTICA_AGENT_READBACK','状态回执目标不一致。');
        const after = await read(context.issueId, context.workspaceId);
        if (after.id!==context.issueId || after.workspace_id!==context.workspaceId || after.identifier!==context.issue.identifier || (after.status !== prepared.input.status && after.status_key !== prepared.input.status)) fail('MULTICA_AGENT_READBACK', '状态更新未读回确认。');
      }
      return { outcome: 'verified', status: prepared.input.status, executionId: prepared.target.executionId };
    } catch (error) {
      return started ? { outcome: 'unknown', message: '状态更新结果未确认，请人工核对。' } : { outcome: 'blocked', message: error instanceof MulticaError ? error.message : '无法更新工单状态。' };
    }
  }

  async function agentRelayHandoff(raw) {
    const context=await scope(raw);
    const agent=await selected({agentId:raw.agentId},context,true);
    if(typeof raw.requestKey!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(raw.requestKey)||typeof raw.text!=='string'||!raw.text.trim()||raw.text.length>4000)
      invalid('MULTICA_AGENT_HANDOFF_INVALID','缺少有效的自动交接结果。');
    const template=typeof raw.template==='string'&&raw.template.trim()?raw.template.trim().slice(0,600):'请复核以下 Cindy 处理结果，仅限当前工单。';
    if(/@|mention\s*[:：]|mention:\/\//i.test(template))invalid('MULTICA_AGENT_HANDOFF_INVALID','交接模板不能包含额外提及。');
    const resultText=neutralizeActionMentions(raw.text.trim());
    const comment='[@'+agent.name.replace(/[\[\]]/g,'').trim().slice(0,120)+'](mention://agent/'+agent.id+')\n\n'+template+'\n\nCindy 处理结果（'+(raw.teamVisible===true?'当前工作区可见':'按当前评论权限可见')+'）：\n'+resultText;
    let started=false,commentId;
    try{
      try{
        commentId=await mcp(context.slug,async client=>{
          const member=await client.call('list_members',{});
          if((member?.workspace&&member.workspace!==context.slug)||uuid(member?.current_user_id)!==context.expectedAccount)fail('MULTICA_ACCOUNT_CHANGED','MCP 账号与看板账号不一致。');
          const issue=await client.call('get_issue',{issue:context.issueId,include_comments:false});
          if(issue?.workspace!==context.slug||uuid(issue?.issue?.workspace_id)!==context.workspaceId||uuid(issue?.issue?.id)!==context.issueId||issue.issue.updated_at!==context.issue.updated_at)fail('MULTICA_AGENT_CHANGED','工单已变化，请重新核对。');
          const directory=await client.call('list_agents_and_squads',{});
          if(directory?.workspace!==context.slug||!Array.isArray(directory?.agents)||!directory.agents.some(row=>uuid(row.id)===agent.id&&cleanAgent(row)?.available && cleanAgent(row).name===agent.name))fail('MULTICA_AGENT_UNAVAILABLE','智能体已不可用。');
          const posted=await client.call('add_comment',{issue:context.issueId,content:comment,idempotency_key:raw.requestKey},()=>{started=true;});
          if(posted?.workspace!==context.slug)fail('MULTICA_AGENT_READBACK','评论工作区未确认。');
          if(uuid(posted?.comment?.issue_id)!==context.issueId)fail('MULTICA_AGENT_READBACK','评论回执目标不一致。');
          return uuid(posted?.comment?.id);
        });
      }catch(error){
        if(started||error.code!=='MULTICA_MCP_NOT_DEPLOYED')throw error;
        const helpText=await help(['issue','comment','add','--help']);
        if(!String(helpText.stdout||'').includes('--idempotency-key'))throw error;
        started=true;
        commentId=uuid((await cli(['issue','comment','add',context.issueId,'--idempotency-key',raw.requestKey,'--content-stdin'],context.workspaceId,comment))?.id);
      }
      if(!commentId)return {outcome:'unknown',requestKey:raw.requestKey,message:'自动交接未取得评论 ID，请人工核对。'};
      const rows=await comments(context);
      if(!rows.some(row=>verifiedComment(row,context,commentId,comment)))return {outcome:'unknown',commentId,requestKey:raw.requestKey,message:'自动交接评论未读回确认。'};
      return {outcome:'verified',commentId,requestKey:raw.requestKey,agentId:agent.id,agentName:agent.name};
    }catch(error){return started?{outcome:'unknown',commentId,requestKey:raw.requestKey,message:'自动交接写入结果未确认，请人工核对。'}:{outcome:'blocked',message:error instanceof MulticaError?error.message:'自动交接失败。'};}
  }

  return { boardAgentOptions, boardAgentPreview: preview, boardAgentCommit: commit,
    boardAgentStatus: status, boardAgentFinalizePreview: finalizePreview, boardAgentFinalizeCommit: finalizeCommit,
    agentRelayHandoff };
}

module.exports = { createAgentRelay };
