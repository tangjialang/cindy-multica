# Cindy 与 Multica 桌面端协作路线图

本文记录智能体中转、回写边界及后续计划。各阶段以实际代码和宿主验收为准。

## 大附件与版本历史（待能力核验）

本轮仅记录接入条件，暂不实现分片下载或附件版本管理。

- **单文件交付**由插件控制。`plugin/node/desktop-tools.cjs` 中的 `fetchAttachment` 先调用 Multica CLI 将文件下载到临时目录，再在交付前检查大小。超过 512 KiB 时，插件拒绝交付。此上限仅适用于 `download_multica_attachment`，不能据此推断原生 Multica CLI、工单、Cindy 缓存或知识库的容量上限。
- **附件下载**应先查目标 CLI 版本。当前内置 `multica attachment download --help` 只公开输出目录选项 `--output-dir`，未提供 Range、分片、游标或流式读取契约。
- **知识库版本**可通过 `multica doc history <doc-id>` 列出，加 `--version <n>` 可读取指定版本，详见 `multica doc history --help`。工单附件与知识库文档之间的版本映射和权限契约尚未核实。不得从附件 UUID 或文件名猜测文档 ID。

每项功能只在上游提供相应的稳定契约后排期。不要自行循环拼接、静默截断、伪造版本列表或增加旧版双写分支。

1. **能力探测**需确认服务实际支持的读取方式、单块和累计上限、类型、超时、取消及校验语义。超限时应说明文件超过插件交付上限，保留已核验的元数据和安全的原始链接（若有）。不要误报附件不存在或展示临时签名链接。
2. **分片校验与原子保存**需检查可用磁盘空间、分片顺序、重复块、累计大小及最终哈希。失败或取消要清理临时文件，验证完整后再原子交付。附件正文、凭据和授权信息不得进入普通读取缓存。
3. **只读版本列表与权限审查**需核验文档来源、版本 ID、创建时间、大小、当前版本标识及逐版本打开或下载权限。缓存键须包含账号、实例、工作区、工单身份、referenceHash、文档与版本 ID。读取失败应提示版本未核实，不影响承接。禁止将旧版作为当前依据，不提供创建、编辑或回滚操作。
4. **合成和真实验收**先用 Node 和 Edge 合成数据覆盖大于 512 KiB、Range 不支持、取消、超时、磁盘不足、重复块、哈希错误、权限拒绝、版本切换与缓存隔离。通过后仅在明确授权的测试工作区验证实际传输、取消、清理、读回和版本权限。缺少对应证据时不发布该功能。

## 四种后续阶段

### Phase 1 · Cindy 面板可用性（优先）

- Cindy 插件面板打开或手动刷新时，按当前已核验的 CLI profile 只读读取 workspace，以及“我负责”“我创建”“团队管理”任务。
- Multica 桌面 GUI 关闭不影响读取。CLI 和对应服务仍需可访问，账号、workspace、权限和任务归属必须逐项核验。
- 使用短 TTL、同作用域请求去重、手动刷新和页面隐藏暂停。账号、profile、workspace 或权限变化立即使缓存失效。
- 已派 Cindy 任务按 executionId 和 requestKey 幂等核对回执。完成、失败、取消、未知分别展示。只有原工单、原 workspace、原账号和明确回执均匹配时，才安全回写一条原工单评论。
- Cindy 或插件重启后允许用户手动恢复核对。未知或迟到回执不得自动重发、改派或写回。

验收需要隔离账号和虚构工单覆盖 GUI 关闭、面板刷新、隐藏恢复、账号切换、权限撤销、完成/失败/取消/未知回执及重复核对，并记录 CLI 请求预算和回写幂等结果。

### Phase 2 · Cindy 提醒

任务完成、回写成功和回写待核对时提供 notify 或 badge。仅当 Cindy 正在运行、用户已授权且宿主声明对应插件能力时启用。没有能力声明时保持面板和手动核对路径。

### Phase 3 · 上游事件订阅

如果 Multica CLI 提供官方事件、Webhook 或 daemon 订阅，再使用订阅做低频后台同步。没有上游推送时不自建高频守护进程。订阅仍需按账号、workspace、任务和权限隔离，并在失效时回到手动核对。

### Phase 4 · 更完整的离线与历史处理

后续评估外部创建任务、离线期间补拉、历史游标和去重、冲突处理以及删除迁移。每项都需要明确的上游 API、权限和恢复语义后再排期。

## 三种运行边界

1. **Multica GUI 关闭**。计划中的 Phase 1 仍可通过 CLI 和服务读取已授权任务，桌面 GUI 本身不是依赖。CLI 未登录、服务不可访问或权限变化时显示可见错误并提供手动恢复。
2. **Cindy 看板关闭**。展示轮询停止。已确认的后台回执跟踪和一次安全回写由宿主能力决定，恢复看板后用户可手动核对。不会为了保持实时性启动隐形高频请求。
3. **Cindy 应用完全退出**。插件、宿主事件和内存中的请求均停止。重启后只能使用持久化的 executionId、requestKey 和已核验原工单记录手动恢复，未知状态不会自动重发。

## 依赖、预算与安全门槛

- 依赖当前 CLI profile、可访问的 Multica 服务、workspace 成员资格、任务读取权限，以及 Cindy 对应面板、回执和评论能力声明。
- 预算以短 TTL、单作用域合并请求和手动刷新为准。隐藏页面暂停展示读取，终态停止无效请求。具体默认间隔、容量和 TTL 以实现与隔离测量为准，不在计划中承诺固定数字。
- 回填前必须再次核对账号、profile、workspace、原工单 UUID、目标评论权限、executionId、requestKey 和终态。失败、取消、未知、冲突或删除记录只提示人工核对。
- 计划不包含自建群聊服务、凭据收集、外部上传、静默改负责人、自动猜测 workspace 或绕过 Cindy 授权。

## 版本状态

0.16.41 引入承接协议 v1。0.16.42 支持在看板通过原生确认将工单转到当前对话，并在引用页恢复时重新核对读取范围。0.16.43 是开发候选，承接卡区分当前与目标对话，支持在确认中断后手动核对归属。安装验收、GitHub 稳定标签、市场提审和上架各自需要核对。

## 0.16.29 官方 @智能体中转

官方文档[在评论中 @智能体](https://multica.ai/docs/zh/mentioning-agents)规定，评论中的 [名称](mention://agent/<agent-id>) 会在发布后触发对应智能体运行。@提及适合临时处理当前评论，负责人和任务状态保持不变。Access、归档状态和运行时可用性由 Multica 服务复核，插件不绕过这些限制。

看板详情读取当前账号和工作区的智能体目录，显示完整名称、状态、运行方式和重复名称提示。用户选择预设复核目的，插件生成唯一的 requestKey，预览目标、评论和预期动作。确认后优先用官方 MCP add_comment，端点明确不存在时沿用带幂等键的 CLI 回退。写后读取原评论和 issue runs，关联 trigger_comment_id、comment_id 或 source_comment_id。运行未出现、排队、失败、取消、未知、部分、迟到和权限变化均保留人工核对。

只有运行状态为明确成功且读取到非空最终消息时，才允许预览状态更新。状态更新需要第二次 Cindy 原生确认，写前重新核对账号、workspace、工单、智能体、运行、评论和状态目录，写后用 MCP get_issue 读回。MCP update_issue 可能触发上游行为，本候选不改变负责人，也不自动重试不确定写入。routineEvents 和 schedule 继续低频读取状态，不创建守护进程。

## Candidate 0.16.15: status categories and Cindy automation boundary

The next candidate adds read-only status-category filters to the board and reference picker. Category keys come from the Multica issue-status directory or inline CLI metadata, are cached for 20 seconds per profile and workspace, and are de-duplicated in flight. Unknown keys remain visible and searchable. The board and picker never invent a lifecycle meaning for a category without an explicit directory category.

The manifest declares the multica.status.changed routine event source so a user can select this plugin in Cindy automation. The plugin only reports the host subscription state and does not create schedules or start a high-frequency daemon. A schedule should run at a low frequency chosen by the user and call the existing read-only get_dispatch_status and list_issue_runs tools. The schedule must keep the account, profile, workspace, issue, executionId, and requestKey scope and use the existing finite retry, duplicate suppression, and safe writeback gate.

The verified Multica CLI still has no stable selected-agent submit plus final-output contract. Agent and run choices remain read-only. Users submit in the native Multica UI, then Cindy automation may verify queued, running, completed, failed, cancelled, or unknown states. Only a final result with matching issue, workspace, account, execution ID, request key, source comment and permission proof may write one idempotent comment. Partial, unknown, late, duplicate, permission-denied, or mismatched results stay manual-review states. Routine events do not create work items, modify ownership, send comments, or expose credentials.

## Design: user-selected Multica agent

This is a future design and capability audit. It is not implemented in candidate 0.16.15. The CLI catalog and issue-run tools expose read-only records. The CLI also has separate write commands. list_multica_catalog can read the current account and verified workspace agent fields id, name, status, model, runtime_id, runtime_mode, visibility, and archived_at, plus workflow records. list_issue_runs only reads existing issue run id, status, kind, agent_id, runtime_id, timestamps, and attempt. assign_issue changes the Multica assignee. Existing dispatch targets create Cindy project, conversation, or partner tasks. No verified CLI or host operation submits a run to a selected agent or reads that agent final output, so this candidate does not present a submit-agent control and does not claim automatic agent writeback.

Before implementation, a panel or Cindy conversation preview must verify the current account, workspace, issue, permission, and agent directory. It must hide archived or unavailable entries, show full name, status, model or runtime mode, and require an explicit choice for duplicate names, hidden entries, or directory changes. Confirmation must show the issue, bounded input summary, selected agent, and expected return action. A confirmed request must bind workspaceId, issueId, agentId, requestKey, and executionId. Its state must be queued, running, completed, failed, cancelled, or unknown. Account, workspace, issue, agent-directory, or permission changes immediately expire confirmation.

Only a verified selected-agent submit, status read, and final output identity may reuse the existing idempotent receipt and safe writeback gates. Before writeback, revalidate the original issue, account, workspace, agent, requestKey, executionId, and terminal result. Unknown, partial, duplicate, permission-denied, or late receipts provide a manual check only and never auto-retry, resend, or write. If the upstream remains directory-and-history-only, the fallback is a read-only agent candidate and list_issue_runs status view. The user submits in Multica native UI and manually starts result verification. The plugin does not build a workflow, group, or agent relay.

The future implementation keeps the current short TTL, scoped request deduplication, hidden pause, and manual refresh budget. Directory caches must be isolated by account/profile, workspace, and permission, and invalidated on switches or directory changes. Never increase limits to guess availability. Real agent directory, submission, return, and writeback require isolated fixtures, host permission audit, and read-only device acceptance.

### Verified command and host boundary

The local Multica CLI help was checked without opening an issue or changing an account. The read-only surface is `agent list`, `agent get`, `agent tasks`, `workflow list`, `workflow get`, `issue get`, `issue runs` (including `--active` and `--siblings`), and `issue run-messages`. The plugin exposes the bounded projections through `list_multica_catalog` for `agent` and `workflow`, and `list_issue_runs` for existing issue runs. These reads still require the current profile and an explicitly verified workspace.

`issue assign` and `issue update --assignee-id` mutate ownership and may start a run unless `--no-start` is supplied. `issue rerun-task` starts another run and `issue cancel-task` interrupts one. They are not a selected-agent submit contract. The CLI has no standalone `agent run` command with a stable request key, execution receipt, and final-output identity that this plugin can safely bind to its existing writeback gates. `workflow handoff` is workflow configuration, not a per-request execution API.

The host may grant the plugin read-only CLI/catalog access, current session context, and the existing issue/run message reads. A future selector must be hidden when any of those permissions or the current account/workspace proof is missing. No directory result, issue body, or run message is copied to persistent state. The selector must not request broad conversation, group, draft, or credential access.

The proposed entry is a board issue detail action or a Cindy conversation preview. It first displays the issue identifier and bounded input summary, then the full agent name, availability, status, model/runtime mode, and an explicit warning for duplicate or unavailable names. The confirmation is bound to account/profile revision, workspace, issue, agent ID, request key, and execution ID. A directory change, account/workspace/issue switch, permission change, or stale preview expires it.

## 0.16.16 官方 MCP 与回写

[Multica 官方 MCP](https://multica.ai/docs/zh/multica-mcp) 提供 OAuth 2.1 Streamable HTTP、复用本地登录的 stdio、读写范围和服务端调用审计。公开工具包括 add_comment 和 update_issue。官方源码显示 add_comment 接收 idempotency_key，评论中的智能体提及可启动执行。现有工具目录没有独立的选定智能体提交工具，也没有该触发的稳定执行回执及最终正文读取契约。update_issue 可更改状态或负责人，可能启动任务，本候选的结果回写仅写评论。

看板使用工作区短名锁定官方 stdio 通道，复用已登录的桌面配置。仅在 MCP 初始化明确返回端点缺失时，才选用带幂等键的 CLI 评论命令。只读授权、认证错误、超时和未核实的写入转人工核对。远程 OAuth 连接可由支持 OAuth 的 MCP 客户端授权。若后续接入 Cindy 插件，需用宿主管理的 OAuth 授权和账号绑定。

用户在原生 Multica 中发起执行。Cindy 中可从原工单读取已有运行，选择明确成功的运行，核对智能体生成的只读结果并确认写回。插件将原工单、运行、智能体、来源评论（若有）、账户和工作区绑定到预览，写后读回核对。运行记录只提供状态证据。自动化继续低频只读核对并提示人工处理。既有 Cindy 承接回执的回写条件沿用原规则。

## 0.16.29 reference association
The picker and board copy path carry an opaque reference hash. Draft metadata is bounded and host-scoped. Plain-text fallback uses host-library association records with hashed instance, workspace, issue, profile revision and session values. First association requires explicit consent in the destination conversation. The hash participates in requestKey and task/execution receipt binding.

## 0.16.29 automatic conversation handoff
A confirmed conversation preview may target a Multica agent. The plugin validates the workspace agent directory, stores the handoff template and visibility scope, and binds the agent ID into the Cindy request key. When the bound Cindy task has a verified final result, one dedicated mention comment is sent through the existing MCP/CLI relay. Ordinary comments keep their notification protection. Unknown, cancelled, stale, concurrent or permission-changed receipts never trigger a resend.

## 0.16.29 relation handoff gate
Conversation relation preview is read-only and bounded. Approved updates revalidate identity, permissions, relation snapshot, pagination completeness, cycles and concurrent changes. Each child is updated and read back independently. A parent status update is eligible only after all required children verify. Ordinary mentions do not change status.

## 0.16.30 conversation handoff

The current handoff path has two explicit entries. A plain reference plus explicit user takeover binds only a new trusted conversation without creating a task. Existing bindings require a short-lived board-generated transfer credential. Ordinary copy, cancellation, replay, expiry, account or permission changes and late old receipts remain read-only or manual review.

## 0.16.31 reference integrity

Issue references are derived from the verified workspace ID, issue ID and identifier in the shared multica reference hash helper. get_issue, dashboard and picker use the same value. Explicit takeover rejects mismatched references and cross-workspace replay before writing a conversation binding.

## 0.16.32 reference E2E

The isolated regression now passes one synthetic issue through dashboard, detail, picker and get_issue, then copies the board/reference text. Explicit takeover and cross-workspace rejection remain covered by the dispatch fixture using generated refs.

## 0.16.33 browser isolation

With playwright-core supplied through an external NODE_PATH, the reference, paging, reader, attachment and tree verification scripts pass on synthetic data. The browser test includes no-session copy-only behavior and late-context draft gating.

## 0.16.34 bound agent relay

The current trusted conversation now has a dedicated preview and native confirmation path for one controlled agent mention. It rechecks the binding and directory before posting, reads back the attributable run, and rejects stale sessions without changing parent state.

## 0.16.35 short-reference takeover

Explicit first takeover accepts a trusted short citation without requiring the user to copy the canonical ref. The handler derives the ref from the authoritative issue read, while structured and text refs must match when supplied.

## 0.16.36 compact browser evidence

The browser scripts now verify complete clipboard payloads separately from success feedback, compact popup short-screen dimensions, and current board action labels without exposing raw refs in the success area.

## 0.16.39 结果核验

面板只接受运行选择。后台按账号、实例、工作区、工单和智能体读取成功运行的 result.output。没有最终结果或来源冲突时停止。确认时重新读取并检查快照，写入前保留幂等记录，未知结果要求人工核对。复核评论、运行归因、最终输出和状态更新分别显示。旧预览不能跨承接修订使用。运行记录本身不会替用户确认联调或父验收。

## 0.16.40 写入边界

当前版本优先保证唯一归属。宿主工具会话与台前任务不一致、未关联、待转移、实例不明确、历史归属有冲突或上次写入结果未知时，禁止继续写入。派发回执只能用于核对，不能独立触发评论。父子关系保留只读查看，仅本单有独立授权时才允许修改本单。此前路线图中的自动回写和批量关闭不适用于本候选。
