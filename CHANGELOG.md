## 0.16.43

- The board shows the current and target conversations alongside issue and execution status. An available conversation can request a confirmed transfer. Opening the existing conversation preserves ownership, with a full issue reference available to copy when the host cannot focus it.
- The card keeps its summary visible during navigation and confirmation. If a detail is hidden during an operation, the user can recheck ownership on return. Late replies cannot enable actions for the previous view.

## 0.16.42

- An unbound foreground conversation can take over an issue from its board. Native confirmation shows the issue, status and both conversations. Closing the detail, switching sessions, expiration, or a changed binding invalidates the pending request.
- When the foreground conversation already owns another issue, the board offers to keep it, dismiss the reference, or confirm a move to an available issue. Opening an associated conversation only requests focus. Hosts without focus support offer a separate copy action.
- The reference picker resumes after WebView suspension, reuses scoped list reads and refreshes its ownership projection.

## 0.16.41

- Bind each issue to at most one active conversation and each conversation to at most one issue. Preserve unsupported local records for read-only review.
- Resolve the task board from the foreground Cindy session. Invalidate stale detail views, previews and copy actions on a session change. The plugin subscribes to session events for this purpose.
- Scope cached reads to the plugin and protocol versions, verified identity and binding revisions. Fence explicit refreshes against older in-flight reads.
- Keep AI output and agent review in separate collapsible panels. Dispatch completion alone cannot post comments or change status.

## 0.16.40 candidate

- 状态变更、智能体复核和回写按唯一承接身份重新核对，确认卡展示目标。回执不符时停止，保留待核对证据。
- 增加原生接手与解除确认、转移隔离和派发面板返回。承接卡不再随焦点变化重读。
- 引用查询消除重复请求，校验所选工单时不复用旧列表结果。

## 0.16.39 candidate

- 修复关联已有对话时的账号核验，统一短引用、完整引用和承接查询。刷新后可区分原对话、转移和新任务。
- 紧凑弹窗保留完整复制内容和手动回退，成功提示隐藏长标记。
- AI 回写只取成功运行的最终输出。移除通用手填评论工具，保留独立的智能体复核和状态确认。

## 0.16.38 candidate

- Finalized AI-only writeback labels and guard checks after CI verification.

## 0.16.37 candidate

- Made the issue writeback panel AI-only with readback confirmation and clear pending/verified copy.

## 0.16.36 candidate

- Updated compact popup and browser regressions to validate complete virtual clipboard payloads and concise success feedback.

## 0.16.35 candidate

- Allow explicit first takeover from a verified short reference while retaining strict canonical ref checks.

## 0.16.34 candidate

- Added current-conversation preview and native confirmation for one idempotent Multica agent relay.

## 0.16.33 candidate

- Completed isolated browser verification for reference browse, paging, reader attachments and task tree behavior.

## 0.16.32 candidate

- Corrected the dashboard reference helper call and added cross-layer generated-reference regression coverage.

## 0.16.31 candidate

- Shared the verified reference hash across get_issue, dashboard and picker, and added cross-workspace and tampered-reference takeover regressions.

## 0.16.30 candidate

- Added explicit first-conversation takeover and one-time board transfer credentials. Ordinary references remain read-only, and the handoff path rechecks trusted session, account, instance, workspace, issue and reference before persistence.

## 0.16.29 candidate

- Matched the proven Magpie popup container hints with an explicit initial height, border preference and visible static load/error stage for the global picker.

## 0.16.28 candidate

- Global reference browse now auto-loads bounded pages, preserves reopen cache, and exposes only copy-reference when no writable session context exists.

## 0.16.27 candidate

- Unified current-host-session binding checks for conversation handoff and bound agent review, preserving restart readback and stale-session isolation.

## 0.16.26 candidate

- Integrated the paged reference, delayed attachment, trusted conversation transfer and hardened relation gate changes.

## 0.16.25 candidate

- Integrated trusted conversation-transfer consumption, relation safety hardening, and the reference/attachment companion changes.

## 0.16.24 candidate

- Added conversation tools for relation-only previews and approved per-child updates. Parent updates require every required child to verify against the same relation and account snapshot.

## 0.16.23 candidate

- Fixed direct opening of a child issue so its parent branch loads the sibling children on first render. Path navigation remains separate from real child lists, with stable current visibility and explicit loading, empty, pagination and failure states.

## 0.16.22 candidate

- Fixed agent relay select, option and textarea foreground/background theme inheritance for dark and light board panels. Added isolated browser readability checks for closed, focused, selected and typed states.

## 0.16.21 candidate

- Added one-confirmation conversation handoff to a selected Multica agent. The handoff is emitted after a verified Cindy completion, uses a dedicated idempotency key and official agent mention, and never loops or retries an uncertain write.

## 0.16.20 candidate

- Unified the task-tree DOM state model and added the collaboration delivery gate documentation.

## 0.16.19 candidate

- Reworked the task tree UI to separate parent path navigation, the current issue, loaded children and explicit empty/unavailable states. Expanded branches are reloaded after refresh, with generation guards for late responses and scoped request de-duplication.

## 0.16.18 candidate

- Added opaque reference hashes, host-persisted association metadata, and request/task/execution binding for draft references.
- Preserved the official agent mention relay, MCP and CLI fallback, and safe task-tree refresh.

## 0.16.17 candidate

- Added a bounded agent relay in issue details. Users choose an available workspace agent, preview a comment using the official mention://agent/<id> format, and confirm before publishing with MCP add_comment.
- Added idempotent request keys, account/workspace/agent rechecks, run and comment readback, and a second confirmation before MCP update_issue. Unknown, partial, late and permission-denied results remain manual-review states.
- Documented the official @agent behavior and retained the existing CLI fallback, routine checks and performance limits.

## 0.16.16 candidate

- Added a board action to preview and confirm a Multica result comment, optionally associating it with a successful run and replying to a verified source comment.
- Discover the current workspace's official MCP tools through the existing desktop login. Fall back to the CLI comment command when MCP initialization confirms the endpoint is absent. Both paths use the same operation key, check permissions, and verify the posted comment from the issue.
- Kept routine checks read-only. Native Multica runs still require a user-verified result body. Selected-agent submission and automatic final-output recovery require further contract verification.

## 0.16.15 candidate

- Fixed board and issue-list reads against current Multica CLI versions by removing the unsupported status_color list field. Status colors continue to come from inline metadata or the issue-status directory.
- Added a read-only regression for the current CLI field contract and preserved workspace selection/error recovery behavior.
- This candidate has not been submitted to the market or released on GitHub.

## 0.16.14 candidate

- Added status-category filtering to the board and reference picker using the workspace issue-status directory, with unknown categories preserved and short-TTL request de-duplication.
- Kept reference picker selections and result lists stable on no-op reopen, with scoped cache invalidation and stale-response cancellation.
- Declared the Cindy routine event source for low-frequency user automations. Selected-agent submission remains read-only because the verified CLI has no stable submit/final-output contract.
- This candidate has not been submitted to the market or released on GitHub.

## 0.16.13 candidate

- Added profile-scoped short-TTL and in-flight de-duplication for the reference picker while keeping existing selections visible during refresh.
- Delayed unresolved attachment links until discussion metadata arrives, with canonical aliases and a DOM regression fixture.
- Added a native Multica Agent directory/runs guidance hint without claiming selected-agent submission or automatic writeback.
- This candidate has not been submitted to the market or released on GitHub.

## 0.16.12 candidate

- Persist reference picker workspace selection through the host Library slot using opaque hashes, with account and workspace revalidation.
- Keep unresolved description attachment links pending until discussion metadata is available, while retaining UUID, issue, comment, and workspace checks.
- Preserve task-tree expansion and parent-chain state through manual refresh without deep prefetch.

# Changelog

## 0.16.11 candidate

- Preserved new Multica status keys, names, categories, and colors across list, detail, task tree, reference picker, filters, and Agent issue reads.
- Used the workspace issue-status directory only when inline status metadata is incomplete, with profile/workspace scoped short-TTL request de-duplication and raw-status fallback when unavailable.
- Status editing continues to validate the CLI key shape without a finite enum. This candidate has not been submitted to the market or released on GitHub.

## 0.16.10 candidate

- Persisted safe reference-picker selections across app reopen and fixed stale workspace handling.
- Preserved validated assignee and creator scope fields, bound relative attachment filenames, and rebuilt task-tree parent chains on manual refresh.
- This candidate has not been submitted to the market or released on GitHub.

## 0.16.9 candidate

- Carries forward the attachment, task-tree, workspace-call, reference, performance, and roadmap work from 0.16.8.
- Updates the candidate manifest and bridge User-Agent. This candidate has not been submitted to the market or released on GitHub.

## 0.16.8

- Removed plugin-owned group directory, preview, send, polling, relay, and group reply writeback paths. Cindy native group chat remains responsible for messages, topics, and @partner sessions.
- Kept legacy group batch records as read-only migration notices. The plugin does not delete, resend, or write them back.
- Removed automatic five-second claim refresh. Status checks remain available through the manual recheck action.
- Preserved task references, draft append with content and attachments, and plain-text drag-and-drop fallback.
- Attachment aliases now accept relative/versioned API paths and signed URLs are reduced to a bound UUID alias before preview.
- Task-tree refresh keeps expanded branches, pauses collapsed branches, coalesces same-scope reads, and discards stale generations.
- Added isolated verify-performance counters and offline release provenance checks. 0.16.8 remains a candidate until installation is verified.
- Workspace selection accepts an exact UUID, name, or slug, reuses a short-lived profile-scoped list, and returns compact ambiguity candidates without guessing.
