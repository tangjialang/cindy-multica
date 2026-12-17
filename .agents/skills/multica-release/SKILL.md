---
name: multica-release
description: Multica 看板插件准备新版本、核对市场版本占用、验包或提审时使用。日常开发仅做离线检查。
---

# 发布 Multica 看板

1. 普通 CI 运行 `python scripts/check_release.py --source-only` 和 `python -m unittest discover -s tests -p test_release.py`。每次发布在本人账号任务里用一次 `ghost_my_plugins({plugin_id})` 查精确详情，核对插件身份、提交权限、上架版、最近及历史已占用版本和待审状态。已知插件 ID 可直接用，未知先按名称找 ID。信息不完整、权限不足或已有待审就停止提审，不能把未知填为 none。
2. 以 plugin/ghost.json 为准，目标稳定版必须超过所有占用号。同步 main.js 的 User-Agent 与 README 当前版，核对新增权限和中文纯文本 releaseNotes。按 CONTRIBUTING.md 做回归、授权及敏感内容审查。源代码、依赖、运行环境及检查参数未变时复用已通过的结果，按提交树和包 SHA 核对；市场状态变化或切换账号后重新查询。
3. 从干净快照的 plugin/ 用 ghost_forge_pack 打包。日常验包运行 `python scripts/check_release.py`，可追加 `--package PATH`。正式检查追加 `--release --current X.Y.Z --occupied X.Y.Z,A.B.C --pending none`，传入刚查到的真实值，占用号含上架版、已受理及退回的号。待审时传该版号。脚本只离线检查，不上传。
4. 按授权用 ghost_forge_install 原位更新用户选择的 local 实例。核对安装、授权、配置保留和实际界面，重新核对安装产生的包 SHA 和文件。只读冒烟测试，不派单。缺少账号权限转本人任务。用 ghost_contribution_prepare 固定已验收实例。blockers 非空则解决后再准备，临时票据不得写入仓库、日志或报告。
5. 仅在当前任务得到正式提交授权时，按同一快照调用一次 ghost_contribution_submit，用 ghost_contribution_status 查询该次处理结果。结果不明先核实，不重复提交。已受理即占号，待审仍需平台审核，上架以市场可用版本为准。

## 可审计版本标记

稳定标签只用于已完成审查、测试、干净包 SHA、CI 和 Cindy 原位安装验收的提交。未安装候选使用 commit SHA 或 vX.Y.Z-rc.N，不创建稳定标签。verify_release_metadata.py 离线写入 release-metadata.json，记录 tag、tag commit、manifest 版本、包 SHA、CI run URL 和候选/安装/稳定状态，并拒绝同名标签移动。Issue 需要引用 tag URL 或 commit SHA、Cindy/OS 和包 SHA。
