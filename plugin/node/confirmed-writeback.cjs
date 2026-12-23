const { createHash } = require('node:crypto');
const { command, commandText, currentProfile, readIssueRecord, UUID, invalid, MulticaError } = require('./multica.cjs');
const { profileRevision } = require('./board-cache.cjs');
const { withWorkspaceMcp } = require('./multica-mcp.cjs');

const uuid = value => typeof value === 'string' && UUID.test(value) ? value.toLowerCase() : null;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const fail = (code, message) => { throw new MulticaError(code, message); };
const changed = () => fail('MULTICA_WRITEBACK_CHANGED', '原工单、账号、工作区、运行或来源评论已变化。请重新预览。');
const role = member => ['owner','admin','member'].includes(member?.role);
const completed = status => ['completed','succeeded','success'].includes(status);

// Multica CompleteTask persists the terminal result. Transcript rows include
// user and tool messages and must never be used as the final answer.
function finalOutput(run, {workspaceId,issueId,agentId,runId}) {
  if(!completed(run?.status) || !Number.isFinite(Date.parse(run.completed_at)) || run.error || run.restricted || run.result?.truncated ||
     run.result?.output_truncated || uuid(run.issue_id)!==issueId || uuid(run.workspace_id)!==workspaceId ||
     uuid(run.agent_id)!==agentId || uuid(run.id)!==runId || !runId || !agentId ||
     run.coalesced_comment_ids?.length || run.supplement_comment_ids?.length)return null;
  const value=run.result?.output;
  if(typeof value!=='string'||!value.trim()||value.length>4000||/[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/.test(value))return null;
  return value.trim();
}

function createWriteback({cli=command, help=commandText, read=readIssueRecord, revision=profileRevision,
    profile=currentProfile, mcp=withWorkspaceMcp} = {}) {
  async function scope({ workspaceId, issueId, expectedAccount }) {
    if (![workspaceId, issueId, expectedAccount].every(uuid)) invalid('请选择当前看板工作区和工单。');
    const config = await revision();
    const name = profile();
    if (!config || !name) fail('MULTICA_WRITEBACK_PROFILE', '请使用可核对的本地桌面登录配置。');
    const [account, spaces, members, issue] = await Promise.all([
      cli(['user','profile','get']), cli(['workspace','list']),
      cli(['workspace','member','list'], workspaceId), read(issueId,workspaceId)
    ]);
    if (uuid(account?.id) !== expectedAccount || await revision() !== config || profile() !== name) changed();
    const workspace = spaces?.filter?.(row => uuid(row?.id) === workspaceId);
    const membership = members?.filter?.(row => uuid(row?.user_id) === expectedAccount);
    if (workspace?.length !== 1 || !/^[a-z0-9][a-z0-9-]{0,79}$/i.test(workspace[0].slug || '') ||
        membership?.length !== 1 || !role(membership[0])) {
      fail('MULTICA_WRITEBACK_PERMISSION', '无法确认当前账号的工作区成员权限。');
    }
    if (uuid(issue?.id) !== issueId || uuid(issue?.workspace_id) !== workspaceId) changed();
    return { config, profile: name, slug:workspace[0].slug, workspaceName:String(workspace[0].name || workspace[0].slug).slice(0,100),
      memberRole:membership[0].role, issue };
  }

  async function runs({workspaceId, issueId}) {
    const rows = await cli(['issue','runs',issueId],workspaceId);
    if (!Array.isArray(rows)) changed();
    return rows.filter(row => uuid(row?.id) && uuid(row?.agent_id) &&
      (!row.issue_id || uuid(row.issue_id) === issueId) && (!row.workspace_id || uuid(row.workspace_id) === workspaceId));
  }

  async function thread({workspaceId, issueId}, root, tail) {
    const rows = await cli(['issue','comment','list',issueId,'--thread',root,'--tail',String(tail)],workspaceId);
    if (!Array.isArray(rows) || rows.some(row => uuid(row?.issue_id) !== issueId)) changed();
    return rows;
  }

  async function options(input) {
    await scope(input);
    const records=await runs(input);
    const agents=await cli(['agent','list'],input.workspaceId);
    return records.slice(0,30).map(row=>{
      const id=uuid(row.id),agentId=uuid(row.agent_id),agent=agents.find(a=>uuid(a.id)===agentId);
      const canWrite=!!agent && !agent.archived_at && !/disabled|archived/i.test(agent.status||'') &&
        !!finalOutput(row,{...input,agentId,runId:id});
      return {id,agentId,agentName:String(agent?.name||'').slice(0,100),status:row.status,
        startedAt:row.started_at,sourceCommentId:uuid(row.trigger_comment_id),canWrite};
    });
  }

  async function preview(raw) {
    if(['text','content','sourceCommentId','comment'].some(k=>Object.hasOwn(raw,k)) || !uuid(raw.runId) || !uuid(raw.agentId))
      invalid('仅支持从指定智能体运行读取最终结果。');
    const {workspaceId,issueId,expectedAccount}=raw;
    const input={workspaceId,issueId,expectedAccount,runId:uuid(raw.runId),agentId:uuid(raw.agentId)};
    const context=await scope(input);
    const [records,agents]=await Promise.all([runs(input),cli(['agent','list'],workspaceId)]);
    const matches=records.filter(row=>uuid(row.id)===input.runId),run=matches[0];
    const candidates=agents.filter(a=>uuid(a.id)===input.agentId),agent=candidates[0];
    const text=finalOutput(run,input);
    if(matches.length!==1||candidates.length!==1||agent.archived_at||/disabled|archived/i.test(agent.status||'')||!text ||
       /[@＠]|mention\s*[:：]|&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i.test(text))
      fail('MULTICA_WRITEBACK_RUN','缺少唯一、完整且无额外提及的智能体完成结果。');
    const source=uuid(run.trigger_comment_id);
    if(run.trigger_comment_id!=null && !source)changed();
    let origin;
    if(source){
      const roots=(await thread(input,source,0)).filter(row=>uuid(row.id)===source && !row.parent_id);
      origin=roots[0];
      if(roots.length!==1 || origin.content_truncated || typeof origin.content!=='string' || !uuid(origin.author_id) ||
        !['member','agent'].includes(origin.author_type) || (run.trigger_author_id && uuid(run.trigger_author_id)!==uuid(origin.author_id)) ||
        (run.trigger_author_type && run.trigger_author_type!==origin.author_type) ||
        (run.trigger_comment_content && run.trigger_comment_content!==origin.content))changed();
    }
    if(await revision()!==context.config || profile()!==context.profile)changed();
    const key='cindy-result-'+hash([expectedAccount,workspaceId,issueId,['run',input.runId]]);
    const fingerprint=hash([context.config,context.profile,context.slug,context.workspaceName,context.memberRole,
      context.issue.identifier,context.issue.title,context.issue.status,context.issue.updated_at,input,agent.name,
      run.status,run.completed_at,text,source,origin?.author_id,origin?.author_type,origin?.updated_at,origin?.content]);
    return {input,source,fingerprint,key,target:{workspace:context.workspaceName,issue:context.issue.identifier,
      title:String(context.issue.title||'').slice(0,120),agentName:String(agent.name||'').slice(0,100),
      text,runId:input.runId,sourceCommentId:source}};
  }

  async function commit(prepared) {
    const expires = Date.now() + 28000;
    let started = false;
    let postedId;
    try {
      const latest=await preview(prepared.input);
      const {input,source,target:{text}}=latest;
      if(latest.fingerprint!==prepared.fingerprint || latest.key!==prepared.key || source!==prepared.source ||
        text!==prepared.target.text)changed();
      const {issueId,workspaceId,expectedAccount}=input;
      const context=await scope(input);
      async function beforeWrite() {
        const check=await preview(input);
        if (check.fingerprint!==prepared.fingerprint || await revision() !== context.config || Date.now() >= expires) changed();
      }
      try {
        postedId = await mcp(context.slug, async client => {
          const member = await client.call('list_members', {});
          if (member?.workspace !== context.slug || uuid(member.current_user_id) !== expectedAccount) changed();
          const found = await client.call('get_issue', {issue:issueId,include_comments:false});
          if (found?.workspace !== context.slug || uuid(found.issue?.id) !== issueId || uuid(found.issue?.workspace_id) !== workspaceId ||
              found.issue.identifier!==context.issue.identifier || found.issue.updated_at !== context.issue.updated_at) changed();
          const args = {issue:issueId,content:text,idempotency_key:prepared.key};
          if (source) args.parent_comment_id = source;
          await beforeWrite();
          const attested = () => { started = true; };
          const posted = await client.call('add_comment', args, attested);
          if (posted?.workspace !== context.slug || uuid(posted.comment?.issue_id)!==issueId) changed();
          return uuid(posted.comment?.id);
        });
      } catch (error) {
        if (started || error.code !== 'MULTICA_MCP_NOT_DEPLOYED') throw error;
        const {stdout} = await help(['issue','comment','add','--help']);
        if (!stdout.includes('--idempotency-key') || !stdout.includes('--content-stdin')) throw error;
        const args = ['issue','comment','add',issueId,'--idempotency-key',prepared.key,'--content-stdin'];
        if (source) args.push('--parent',source);
        await beforeWrite();
        started = true;
        const receipt=await cli(args,workspaceId,text);
        if(uuid(receipt?.issue_id)!==issueId)changed();
        postedId=uuid(receipt.id);
      }
      if (!postedId || await revision() !== context.config || uuid((await cli(['user','profile','get'])).id)!==expectedAccount) changed();
      const rows = await thread(input,source || postedId,source ? 25 : 0);
      if (!rows.some(row => uuid(row.id) === postedId && uuid(row.author_id) === expectedAccount &&
          row.author_type === 'member' && (source ? uuid(row.parent_id)===source : row.parent_id==null) && row.content === text && !row.content_truncated) ||
          await revision() !== context.config) changed();
      return {outcome:'verified',commentId:postedId,workspaceId,issueId,identifier:context.issue.identifier,runId:input.runId};
    } catch (error) {
      if (started) return {outcome:'unknown', commentId:postedId, message:'写入结果未确认。请到 Multica 原工单核对评论。'};
      return {outcome:'blocked', message:error instanceof MulticaError ? error.message : '无法核对回写条件，请刷新后重试。'};
    }
  }

  return {boardWritebackOptions:options,boardWritebackPreview:preview,boardWritebackCommit:commit};
}

module.exports = {createWriteback,finalOutput};
