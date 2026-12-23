# Multica Board

Review your issues and team workload from the Cindy sidebar on Windows. Requires Cindy 0.1.180 or later and a working Multica CLI. Cloud and self-hosted teams are supported.

Choose the connected team and workspace, then open an issue to read its description, discussion and supported attachments. Review the destination before confirming a handoff. Switching workspaces clears pending selections. Submitted tasks keep their original issue. Share only content you may disclose. Results can become comments visible to the team.

## Reference an issue in a draft

In a supported local task composer, open **引用工单**, select the workspace and find an issue by key or keyword. Preview the reference, then select **引用到草稿**. This requires the host draft capability. The plugin only appends text such as `[Multica · demo · EX-12]`. The task toolbar confirms only the local task picker. Host session binding cancels stale actions and draft append preserves existing content and attachments. Cross-window and group-chat inputs were not tested.

Alternatively, choose **复制引用** in the board list or details, or drag that button to a composer accepting plain text. If a group or partner chat has no picker, paste the reference, mention the partner yourself and review before sending. A reference grants no access.

The plugin no longer lists groups, previews or sends group messages, or relays group threads. Paste the reference in a Cindy-managed group conversation and mention an authorized partner. Group notifications do not prove assignment, authorization or writeback. Legacy group batches remain read-only for manual review.

In the issue details, open **AI 生成并回写** and select a completed run. Verify the read-only final output before confirming. The plugin checks the published comment against the approved content and author.

The issue details also provide **请智能体复核**. Choose an available workspace agent, review the bounded comment using mention://agent/<id>, and confirm before posting. The mention starts the selected agent without changing the issue assignee or status. A second confirmation is required before a verified completed run can update the issue status.

## From a conversation

Try “Check EX-12 in Design” or “Preview sending EX-12 to the Cindy project Prototype”. You can also choose a named conversation or teammate. Confirming the handoff in Cindy sends the title and up to 6,000 characters of the description. Completed results are posted to the original issue as a team-visible comment. The Multica assignee stays unchanged. Ask for the verified result to read it. Ambiguous choices and reassignments can be reviewed on the board.

## Contribute

Help improve compatibility, document rendering and isolated tests. Use fictional examples and remove account details and internal URLs.

[Source](https://github.com/tangjialang/cindy-multica) · [Issues](https://github.com/tangjialang/cindy-multica/issues) · [Contributing](https://github.com/tangjialang/cindy-multica/blob/main/CONTRIBUTING.md)

This independent third-party plugin is unaffiliated with Cindy and Multica. The main branch can contain features beyond the installed release.

References carry an opaque ref hash and host-persisted association metadata. Send the association instruction in the original conversation to reuse existing work.
