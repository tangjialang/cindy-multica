# 参与开发

欢迎通过 [Issues](https://github.com/tangjialang/cindy-multica/issues) 提交复现步骤或讨论方案。敏感问题按 [安全反馈](SECURITY.md) 处理。UI 改动请说明在窄屏和明暗主题下的表现。

## 独立工作目录

可让自己的 AI 根据已核对的「诊断信息」摘要和虚构样例起草 Issue 或 PR。请本人复核后决定是否提交，避免附带对话、工单和环境原文。

克隆仓库或自己的 fork。保持 main 可验证，每个问题单独建分支。不同任务并行时可使用独立 worktree。


```sh
git fetch origin
git worktree add -b fix/issue-123 ../cindy-multica-123 origin/main
cd ../cindy-multica-123
```

修改 plugin/ 下的开发源码，测试放在 tests/，隔离验证脚本放在 scripts/。避免直接编辑已安装副本。变动文件清单时同步 scripts/check_release.py。

## 验证与隐私

- 使用 Node.js 22 运行 `node --test tests/*.test.cjs`。CI 使用本地模拟数据。未配置 MULTICA_TEST_MCPORTER_MODULES 时，真实 MCPorter 子进程测试跳过。该变量应指向隔离安装的 MCPorter 和所需 Node 运行时所在的 node_modules。
- Windows 上使用 Edge 和可解析的 playwright-core，分别用 node 运行 scripts/verify-panel.cjs、scripts/verify-dispatch-workspace.cjs、scripts/verify-dispatch-profiles.cjs、scripts/verify-reader.cjs。核对切区、确认、重启回写、权限失效、窄屏和文档阅读。演示图仅保留在本地。
- 仅用虚构工单和账号。逐个添加文件，用 git diff --cached --check 和 git diff --cached 复核。排除凭据、内部地址、账号路径、工作区标识、工单原文、截图、运行日志、打包产物和无授权素材。新依赖请记录来源、版本及许可。

## 提交与评审

自有代码按 [Apache-2.0](LICENSE) 发布。按照第 5 条，除非另有明确声明，有意提交给本项目的贡献默认按同一许可提供，无需另签 CLA。

外部 PR 请先阅读 [Developer Certificate of Origin 1.1](https://developercertificate.org/)。确认自己有权提交并接受声明后，由贡献者本人对每个提交运行 `git commit -s -m "说明变更"`，生成 Signed-off-by 行。签署信息将进入提交历史。可使用 GitHub 邮箱设置中列出的 noreply 地址，并通过 git config --local user.email 配置本仓库。不要代签。

推送自己的分支，向 main 提交 PR 并关联 Issue。说明影响、测试、跳过项和回退方法。维护者手工核对 DCO、许可与隐私，检查 CI 后合并。避免强推共享分支。

## 版本与发布

按[发布检查流程](.agents/skills/multica-release/SKILL.md)操作。日常运行 `python scripts/check_release.py --source-only`，发布前用 `--release` 核对实时市场信息。脚本只在本地检查。

main 是开发分支。准备发布时，在专门的 PR 中核对版本号、更新说明、最低宿主版本、权限变化、第三方声明和验收记录。通过 CI 后，从目标提交的干净工作目录构建，防止混入未跟踪文件。用 Cindy Forge 检查并生成包，再运行 `python scripts/check_release.py` 比对文件，最后在隔离的 Windows Cindy 环境验证安装与回退。

验收通过并获得发布授权后，在该提交上创建带说明的 vX.Y.Z 标签，核对标签指向和产物哈希，再发布对应版本。安装、发布及市场提交需要单独确认。

每个可对外引用的稳定版本只在代码审查、CI、干净包 SHA 和 Cindy 安装验收完成后创建并推送一次 vX.Y.Z 标签。开发提交、候选包和未安装版本使用 commit SHA 或 vX.Y.Z-rc.N 候选标识，不能把候选冒充稳定版本。verify_release_metadata.py 生成 release-metadata.json，记录标签、提交、包 SHA、CI run URL 和状态，并拒绝移动同名标签。Issue 复现应同时给出 tag 或 commit、Cindy 版本/操作系统和包 SHA。

## Cindy collaboration delivery gate

A feature is complete only after every gate is recorded in the task report.

1. The intended source and tests are committed with a noreply author, and the final commit SHA is written down. Keep local working changes and `.claude/` outside the commit unless explicitly requested.
2. GitHub main points to the reported commit and the matching CI run has completed successfully.
3. A clean Forge package is built from that commit. Record the package path, SHA-256 and `check_release.py --package` result.
4. The selected local Forge instance is updated once. Record the action, version, enabled state and configuration/data preservation from the installation receipt and `ghost_info`.
5. Read-only panel acceptance covers the changed entry points. List real host checks and simulated fixture checks separately. Unverified cross-window, group-chat, OAuth or real-business behavior remains listed as a limitation.

Do not report a feature as delivered from a source diff alone. Reports must state the source SHA, remote SHA, CI URL, package SHA, installation receipt, host acceptance scope and remaining limits.
