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
    const [records, agents] = await Promise.all([runs(input), cli(['agent','list'], input.workspaceId)]);
    const names = new Map((Array.isArray(agents) ? agents : []).filter(a=>uuid(a?.id)).map(a=>[uuid(a.id),String(a.name||'').slice(0,120)]));
    return records.slice(0,30).map(row=>({id:uuid(row.id), agentId:uuid(row.agent_id),
      agentName:names.get(uuid(row.agent_id)) || '', status:String(row.status||'unknown').slice(0,32),
      startedAt:typeof row.started_at === 'string' ? row.started_at.slice(0,40) : null,
      sourceCommentId:uuid(row.trigger_comment_id), canWrite:completed(row.status)}));
  }

  function normalize(input) {
    const {workspaceId,issueId,expectedAccount} = input;
    const runId = input.runId ? uuid(input.runId) : null;
    const agentId = input.agentId ? uuid(input.agentId) : null;
    const source = input.sourceCommentId ? uuid(input.sourceCommentId) : null;
    const text = typeof input.text === 'string' ? input.text.replace(/\r\n?/g,'\n').trim() : '';
    if ((input.runId && !runId) || (input.sourceCommentId && !source) || (!!runId !== !!agentId) || !text ||
        text.length > 4000 || /[\u0000-\u0008\u000b-\u001f\u202a-\u202e\u2066-\u2069]/.test(text) || /[@＠]|mention\s*[:：]|&(?:#\d+|#x[0-9a-f]+|[a-z]+);/i.test(text)) {
      invalid('请填写 1 至 4000 字的评论，省略 @ 提及，并选择有效的运行或来源评论。');
    }
    return {workspaceId,issueId,expectedAccount,runId,agentId,sourceCommentId:source,text};
  }

  async function inspect(input) {
    const context = await scope(input);
    let run;
    let source = input.sourceCommentId;
    if (input.runId) {
      const matches = (await runs(input)).filter(row => uuid(row.id) === input.runId && uuid(row.agent_id) === input.agentId);
      run = matches[0];
      if (matches.length !== 1 || !completed(run.status)) {
        fail('MULTICA_WRITEBACK_RUN', '所选运行未核实为成功结束，请在 Multica 核对后再继续。');
      }
      if (run.trigger_comment_id) {
        const original = uuid(run.trigger_comment_id);
        if (!original || (source && source !== original)) changed();
        source = original;
      }
    }
    let origin;
    if (source) {
      const rows = await thread(input,source,0);
      origin = rows.find(row => uuid(row.id) === source && !row.parent_id);
      if (!origin || origin.content_truncated || typeof origin.content !== 'string' || !uuid(origin.author_id)) {
        fail('MULTICA_WRITEBACK_SOURCE', '无法核对来源根评论。请在原工单讨论串核对。');
      }
    }
    if (await revision() !== context.config || profile() !== context.profile) changed();
    const fingerprint = hash([context.config,context.slug,context.workspaceName,context.memberRole,
      context.issue.identifier,context.issue.title,context.issue.status,context.issue.updated_at,
      run?.id,run?.agent_id,run?.status,run?.completed_at,source,origin?.author_id,origin?.updated_at,origin?.content]);
    return {context, source, fingerprint};
  }

  async function preview(raw) {
    const input = normalize(raw);
    const {context, source, fingerprint} = await inspect(input);
    const key = 'cindy-result-' + hash([input.expectedAccount,input.workspaceId,input.issueId,
      input.runId ? ['run',input.runId] : ['manual',source,input.text]]);
    return {input, source, fingerprint, key, target:{workspace:context.workspaceName, issue:context.issue.identifier,
      title:String(context.issue.title || '').slice(0,120), text:input.text, runId:input.runId, sourceCommentId:source}};
  }

  async function commit(prepared) {
    const expires = Date.now() + 28000;
    let started = false;
    let postedId;
    try {
      const input = normalize(prepared.input);
      const {context,source,fingerprint} = await inspect(input);
      if (fingerprint !== prepared.fingerprint || source !== prepared.source) changed();
      if (!/^cindy-result-[0-9a-f]{64}$/.test(prepared.key)) changed();
      const {issueId,workspaceId,expectedAccount,text} = input;
      async function beforeWrite() {
        if (await revision() !== context.config || Date.now() >= expires) changed();
      }
      try {
        postedId = await mcp(context.slug, async client => {
          const member = await client.call('list_members', {});
          if (member?.workspace !== context.slug || uuid(member.current_user_id) !== expectedAccount) changed();
          const found = await client.call('get_issue', {issue:issueId,include_comments:false});
          if (found?.workspace !== context.slug || uuid(found.issue?.id) !== issueId || uuid(found.issue?.workspace_id) !== workspaceId ||
              found.issue.updated_at !== context.issue.updated_at) changed();
          const args = {issue:issueId,content:text,idempotency_key:prepared.key};
          if (source) args.parent_comment_id = source;
          await beforeWrite();
          const attested = () => { started = true; };
          const posted = await client.call('add_comment', args, attested);
          if (posted?.workspace !== context.slug) changed();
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
        postedId = uuid((await cli(args,workspaceId,text))?.id);
      }
      if (!postedId || await revision() !== context.config) changed();
      const rows = await thread(input,source || postedId,source ? 25 : 0);
      if (!rows.some(row => uuid(row.id) === postedId && uuid(row.author_id) === expectedAccount &&
          row.author_type === 'member' && (uuid(row.parent_id) || null) === source && row.content === text && !row.content_truncated) ||
          await revision() !== context.config) changed();
      return {outcome:'verified',commentId:postedId};
    } catch (error) {
      if (started) return {outcome:'unknown', commentId:postedId, message:'写入结果未确认。请到 Multica 原工单核对评论。'};
      return {outcome:'blocked', message:error instanceof MulticaError ? error.message : '无法核对回写条件，请刷新后重试。'};
    }
  }

  return {boardWritebackOptions:options,boardWritebackPreview:preview,boardWritebackCommit:commit};
}

module.exports = {createWriteback};
