const readline = require('node:readline');
const { operations, MulticaError, withCliContext } = require('./multica.cjs');
const dispatch = require('./dispatch.cjs');
const dashboard = require('./dashboard.cjs');
const issueWrites = new Set(['create_issue','update_issue','set_issue_status','assign_issue','boardWritebackCommit','boardAgentCommit','boardAgentFinalizeCommit']);
const relation = require('./relation-tools.cjs').createRelationTools();
const {agentRelayHandoff:unboundRelay,...relay}=require('./agent-relay.cjs').createAgentRelay();
const {writeDispatchResult:unboundResult,...dispatchReads}=dispatch;
const methods = { ...operations, ...require('./issue-editor.cjs'), list_issue_comments:require('./issue-comments.cjs').list_issue_comments,
  ...require('./confirmed-writeback.cjs').createWriteback(), ...relay, boardRelationOverview:relation.boardRelationOverview,previewRelationUpdates:relation.previewRelationUpdates,
  // A background receipt cannot establish foreground ownership or consent.
  writeDispatchResult:()=>({outcome:'confirmation_required'}),
  agentRelayHandoff:()=>({outcome:'confirmation_required'}),
  referencePicker:input=>require('./reference.cjs')(input),
  dispatchProfiles:()=>{
    const {selection,currentProfile}=require('./multica.cjs');
    const state=selection();
    return state.choices.length ? state.choices : [currentProfile()];
  },
  boardDiscussion: require('./reader.cjs').boardDiscussion,
  boardRelations: require('./reader.cjs').boardRelations,
  boardDocument: require('./reader.cjs').boardDocument,
  cliLocal:require('./cli-install.cjs').localInfo,
  verifyDispatchProfile:({expected})=>{
    if(require('./multica.cjs').currentProfile()!==expected)throw new MulticaError('MULTICA_ACCOUNT_CHANGED','派单账号与看板配置不一致，请先核对账号。');
    return true;
  },
  installCli:require('./cli-install.cjs').installCli,
  boardBeginLogin:require('./cli-login.cjs').beginLogin,
  boardLoginStatus: () => require('./desktop-tools.cjs').get_multica_cli_onboarding(),
  ...require('./catalog.cjs'), ...require('./desktop-tools.cjs'), ...dashboard.reads, ...dispatchReads,
  };

function reply(id, payload) {
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...payload }) + '\n');
}

const input = readline.createInterface({ input: process.stdin });
input.on('line', async (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    reply(null, { error: { code: -32700, message: 'Parse error' } });
    return;
  }
  const { id, method, params } = request ?? {};
  if (!Object.hasOwn(methods, method)) {
    reply(id ?? null, { error: { code: -32601, message: 'Method not found' } });
    return;
  }
  try {
    const { _boardProfile='', ...input }=params??{};
    if(method==='boardOverview' && input.fresh)require('./reader.cjs').clearImages();
    const result = await withCliContext(() => methods[method](input),_boardProfile);
    reply(id, { result: { ok: true, result } });
  } catch (error) {
    const known = error instanceof MulticaError;
    reply(id, { result: {
      ok: false,
      errorCode: known ? error.code : 'MULTICA_INTERNAL',
      message: known ? error.message : 'Multica 操作出现意外错误，请读取任务状态确认。'
    } });
  } finally {
    if (issueWrites.has(method) || ['installCli','boardBeginLogin'].includes(method)) {
      dashboard.invalidate();
      require('./reference.cjs').invalidate();
    }
  }
});
