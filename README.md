# Multica 看板

[GitHub 源码](https://github.com/tangjialang/cindy-multica) · [Issues](https://github.com/tangjialang/cindy-multica/issues) · [贡献指南](https://github.com/tangjialang/cindy-multica/blob/main/CONTRIBUTING.md) · [安全反馈](SECURITY.md) · [官方 CLI 文档](https://multica.ai/docs/cli)

这是独立开发的 Cindy 第三方插件，适用于 Windows 和 Cindy 0.1.200 及以上版本。通过本机 Multica CLI 连接团队。使用者可查看自己负责和创建的任务，管理者可查看团队进度与负载。插件不包含 CLI、账号或预设团队。

## 先核对承接归属

在目标对话发送「[Multica · demo · EX-12] 请处理这张工单」，核对原生确认框。仅引用或查询不建立关联。一个对话只承接一张工单。若发现关联错误，先只读检查双方工单、评论和操作历史。不要根据会话标题推断归属或自动回滚。原承接对话可以「解除关联」，或使用「转移到其他对话」并在新对话确认。

「请智能体复核」和「AI 生成并回写」仅允许在当前已核实的承接对话中确认。后台派发记录不授予评论权限。状态变更每次另行确认，不能顺带关闭父项或同级。身份、原始状态或回执不一致时保留待核对记录，停止继续写入。详见[派单手册](plugin/manual/dispatch/MANUAL.md)。

## 参与开发

当前开发版为 0.16.43。要求 Cindy 0.1.200 或更高版本。任务页跟随当前对话的唯一承接工单，全局看板保留独立列表。普通引用只读。承接卡分别列出目标对话、当前对话、工单状态和执行状态。当前对话空闲时，点「转到当前对话」可核对双方并确认换绑，原对话随即只读。点「打开已关联对话」可请求宿主聚焦原对话。未能核验的旧记录保留供人工核对。

派发、AI 回写、智能体复核与状态更新分别确认。派发结束不会自动发送评论。详情见[承接与权限](OWNERSHIP.md)、[读取缓存](READ_CACHE.md)、[任务树与评论](READER.md)和[重新选择承接目标](DISPATCH_RECOVERY.md)。市场安装包的功能以实际发布说明为准。

后续 Cindy 与 Multica 桌面端协作计划见 [ROADMAP.md](ROADMAP.md)。路线图同时记录候选功能与后续计划。后续计划不代表当前版本已经实现这些能力。

### Cindy 自动化与状态分类

看板和引用选择器可按 Multica 工作区状态分类筛选。分类来自 CLI 的 issue-status 目录或工单原始字段，未知分类仍可搜索，不会被插件猜成“进行中”或“已完成”。目录按账号 profile 与 workspace 短期缓存并合并同一请求。

在 Cindy 设置中手动创建低频定时任务，用 `get_dispatch_status` 查询原承接状态，必要时用 `list_issue_runs` 核对已有运行历史。已确认的 Cindy 承接沿用插件现有的回执校验和幂等回写。指定 Multica Agent 的提交由原生界面完成，插件可读取 Agent 目录和运行历史。可直接复制的中文提示词、回写门槛和停止条件见[派单手册](plugin/manual/dispatch/MANUAL.md#cindy-定时核对)。

自有代码和文档采用 [Apache-2.0](LICENSE)。外部贡献请按 [DCO 1.1](https://developercertificate.org/) 自行签署提交，无需另签 CLA。第三方组件适用各自的[许可与署名](THIRD_PARTY_NOTICES.md)。另见[历史验收记录](CLI-COVERAGE.md)。

## 在聊天中引用工单

在输入框点「引用工单」。有明确可写会话时选「引用到草稿」，新建页没有可写目标时选「复制引用」。普通复制不建立承接。要在当前对话处理，可发送「[Multica · demo · EX-12] 请接手这张工单」。短引用不需要手填校验标记。多个工作区或实例时先核对目标。

已有开发成果时点「关联已有对话」，将复制的指令发到原对话。返回看板刷新关联。只有换到另一个对话时才用「转移到其他对话」。插件不搜索私有历史，不会重新创建任务。Orca 分工与 Multica 智能体复核分别核验。

常驻看板不绑定聊天。列表或详情点「复制引用」后粘贴，自动复制失败可手动选中复制。也可拖动「复制引用」到接受 text/plain 的输入框，落点由编辑器决定。伙伴私聊、有 @伙伴 后新建的会话等以宿主是否提供可写任务入口及插件授权为准。群聊、远程或无入口时请粘贴并自行 @、核对接收范围后再发送。伙伴能否查询由其实际授权决定。

隔离验收用 `node scripts/verify-reference.cjs`。界面和交互使用真实插件源码，Edge 内的宿主、草稿和工单为模拟数据。开发依据为 Cindy 0.1.184 的本地接口，正式宿主入口及跨框拖放需在安装后另验。

## 第一次使用

1. 安装并启用插件，在右侧栏点「+」打开「Multica 看板」。顶部显示 CLI 来源、版本、架构和连接状态。已有桌面内置 CLI 且账号可用时，可以直接选择工作区。
2. 缺少 CLI 或想独立更新时，展开「CLI 版本与安装」，核对官方版本、目标目录和架构。点「下载独立 CLI」或「安装并切换独立版」，在 Cindy 确认后下载。插件只替换 %USERPROFILE%\.multica\cindy-cli\multica.exe，保留上一版 multica.previous.exe，不覆盖桌面程序、外部安装或 PATH。安装成功自动重新检测。已指定 MULTICA_CLI_PATH 的用户需在原位置自行维护版本。
3. 未认证时点击「登录 CLI」。初次连接选 Multica 云端或自建实例，自建服务填写团队提供的 HTTPS API 地址和网页地址。已有配置直接复用当前 profile。官方 CLI 启动浏览器授权，首次 setup 可能启动 Multica 后台服务。请在浏览器核对服务器和账号。单独在网页或桌面端登录不会自动授权 CLI。
4. 授权后看板自动刷新。若有多个工作区，选择目标工作区。若登录取消、超时或网络中断，请点「重新检测」再试。可在备用命令中查看对应 PowerShell 操作，勿把凭据粘贴到聊天。自建首次连接请用表单，避免运行云端初始化。

## 更新、来源和恢复

- 打开看板会查询官方最新稳定版，也可点「检查更新」或调用 check_multica_cli_update。通过 Cindy 查询 [官方 GitHub Releases API](https://api.github.com/repos/multica-ai/multica/releases/latest)，只选择平台匹配的 Windows ZIP，确认后按附件大小和 GitHub 公布的 SHA-256 校验，限 64 MiB。只提取根目录的单个 multica.exe，校验版本与架构后再替换。摘要来自官方发布元数据，不具备独立签名的保证。
- 显式路径优先，其后依次检查插件管理的独立版、PATH、用户配置目录与桌面内置 CLI。使用 get_multica_cli_onboarding 查看状态。默认使用唯一具有桌面账号标记的配置，否则沿用 CLI 默认配置。多个标记时可在面板选择配置并点「使用此实例并重试」。选择只作用于当前面板，不修改系统配置。明确指定的 MULTICA_PROFILE 优先。若自动派单无法独立核实账号，派单与写回会暂停。实例链接读取 app_url 或 server_url，切换实例后请刷新看板。
- GitHub API 限流时可选用随包记录的官方 0.15.1 校验值，屏幕会说明最新版未知。下载需要你确认版本、来源和目录，宿主逐跳检查 GitHub 域名，缺少可信校验值时不会安装。稍后重试，或核对[官方发布页](https://github.com/multica-ai/multica/releases/latest)后手动安装并重新检测。若需退回外部或桌面 CLI，关闭 Cindy 后将插件管理目录重命名备份，再打开 Cindy。不要删除 .multica 或账号配置。

## 权限和隐私

- 网络权限仅用于 GitHub 官方版本查询、下载与附件重定向。不会向 GitHub 传送团队信息或凭据。桌面深链和网页跳转指向所选工作区所在实例。
- 本机 Node Worker 调用 CLI、Windows 自带的 PowerShell 和 .NET 解压工具。登录与凭据保存由官方 CLI 完成。插件不修改系统 PATH。文件权限用于安装、附件和本地承接记录。
- 手动派单可创建任务、向选定目标发送工单、读取相关历史记录并回写评论。派单跟随当前看板工作区，发送前需要确认。执行模型与费用取决于用户在 Cindy 选择的路线。
- 图标为本项目自绘的几何 M 形图案。相关品牌归原权利人所有，插件不代表官方。

### 打开看板

在 Cindy 对话右侧栏点「+」→「Multica 看板」。多个工作区时先选工作区，再选择视图。

- **使用者**可切换「我负责」和「我创建」，查看进行中、今天到期和逾期的任务。
- **团队管理者**可查看整个工作区的逾期、受阻、待评审和未分配任务，展开「负责人负载」可按负责人筛选。

点击指标筛选任务，点击任务行查看描述、负责人、优先级和截止日期。重复查看时，任务列表可复用最近 10 秒、详情可复用最近 12 秒的读取结果。「刷新」立即重读当前账号的数据。提交任务或评论后，插件会清除看板缓存。

同一面板会话内再次打开或刷新已选工作区时，工作区核验和首批数据并行读取。多页看板先显示已载入的任务，读取完毕后再显示完整统计。

在 Cindy 对话里输入：

- `$multica-bridge 列出当前看板任务`
- `$multica-bridge 搜索任务 预算审核`
- `$multica-bridge 把 ABC-123 改为 done，并读回确认`（替换成实际任务编号）
- `$multica-bridge 查看 ABC-123 的当前状态`
- `$multica-bridge 新建任务「核对预算」，描述为「核对本期费用」`
- `$multica-bridge 列出 ABC-123 的评论摘要`
- `$multica-bridge 列出工作区的 Agent`
- `$multica-bridge 查看 ABC-123 的运行历史`
- `$multica-bridge 查看当前连接的 Multica 账号状态`

多个工作区时，工具会列出可选工作区。选择后用工作区 UUID 定位。自定义状态使用 Multica 工作区状态设置中的状态键。更新传入 `--no-start`，并再次读取同一任务。只有 `confirmed: true` 表示读到目标状态。如更新结果未确认，请先查询任务当前状态。

[CLI 覆盖清单与验收记录](CLI-COVERAGE.md)

打包后可在源码目录的上一级运行 `python scripts/check_release.py`，核对安装包中的文件清单、源码和派单默认值，并扫描包内容及说明文档中的标识和凭据格式。

聊天和环境查询沿用 Multica 提供的当前会话或 Daemon 任务身份。认证与配置入口显示连接状态和默认工作区。登录、初始化和更新入口给出 CLI 操作步骤，用户操作完成后可返回 Cindy 核对当前版本或认证状态。

新建任务放入 `backlog`，可再按已核实的成员、Agent 或小队 UUID 分配。发评论时可指定父评论 UUID。重复提交相同正文和请求 ID 会复用原评论，需要另发一条时使用不同请求 ID。会通知人员或启动 Agent 的提及链接按普通文本写入。

源码在 [plugin](plugin/)。`main.js` 接入 Cindy 工具调用，`node/worker.cjs` 处理通信，`node/multica.cjs` 封装 CLI 和任务操作。支持独立版与桌面内置 CLI。[Multica CLI 文档](https://multica.ai/docs/cli)

### 工单附件下载与知识库文档版本

下载附件时提供附件 UUID，用 `save_dir` 授权保存目录。**512 KiB 是插件工具 `download_multica_attachment` 的单文件交付硬上限**。`plugin/node/desktop-tools.cjs` 中的 `fetchAttachment` 先调用 Multica CLI 将文件下载到临时目录，再由插件在交付前检查大小。超过 512 KiB 的文件不会写入所选目录。该限制只适用于这项插件工具，不能据此推断原生 Multica CLI、工单、Cindy 缓存或知识库的容量上限。保存成功后可用返回的文件名和 SHA-256 核对内容。

文件超限时，请在 Multica 原工单中下载。说明原因时应保留已核验的文件名、类型、大小等元数据和安全的原始链接（若有），不要展示凭据或临时签名链接。如果看板显示“未找到此附件”，请核对正文或评论中的附件记录与引用是否匹配，单凭这条提示无法判断文件大小或是否已删除。

内置 `multica attachment download --help` 只列出输出目录选项 `--output-dir`，未提供 Range、分片、游标或流式读取契约。插件不会循环拼接或静默截断文件。

内置 `multica doc history --help` 说明，可用 `multica doc history <doc-id>` 列出知识库文档的版本，加 `--version <n>` 读取指定版本。工单附件与知识库文档之间的版本映射和权限契约尚未核实。不能凭附件 UUID 或文件名推断文档 ID。只有当前链接时，版本信息未核实。后续接入条件见[路线图](ROADMAP.md)。

## 工单承接与对话上下文

在看板顶部选择工作区即可，旧版工作区配置不再参与派单。切换工作区会清除原选择、预览和未提交的确认。每个看板窗口分别核对工作区、账号和工单归属。

有多个已登录的桌面实例时，在看板顶部选择目标团队，点击「使用此实例并重试」，再核对工作区和工单。派单记录保留所用实例名，后续回写按原实例和账号核验。若提示实例失效或访问权限变化，点击「返回看板核对团队实例」，确认原账号已登录并仍有权限后重开工单。已提交的工单请核对原回执。

A 的项目新对话提交后，可以切到 B，在同一个 Cindy 项目为另一条工单新建对话，无需等 A 完成。两条工单分别跟踪自己的会话和执行回执，派发记录只用于核对。实际开始时间由宿主调度。伙伴主对话和已有对话会共享原上下文。旧版暂停记录需只读核对原账号、工作区和回执，禁止重派。

1. 在看板中打开工单，在「交给 Cindy 处理」中点击「选择承接目标」。默认的「新建独立任务」为这条工单创建普通 Cindy 任务（标题为 `Multica · 工单编号`），使用独立空目录和询问权限，只把工单标题、描述和编号作为本轮业务输入。在「执行模型」中可选择本次任务的模型、来源和推理档，留在「宿主默认」则使用 Cindy 默认设置。打开详情或切换选项都不会派发。
2. 在同一个「选择 Cindy 承接目标」下拉框中可选具体的项目、已有对话或伙伴。选择项目会在项目内开新任务，选择已有对话或伙伴会使用原上下文。项目任务可分别勾选允许修改状态或优先级，默认均不勾选。选项用于指示承接任务的操作范围，实际写入仍取决于工具和账号权限。只有确认后才派发。
3. 可以切换任务或关闭面板。Cindy 运行且插件启用时，插件只跟进已经确认的承接；重启会恢复待处理记录。若回写暂未确认，请先只读核对原评论和运行记录，避免重复提交。Cindy 或网络不可用时结果会延迟。

对话工具 sync_dispatch 按明确指定的工作区、工单、标签和伙伴核对，不读取其他窗口的选择。首次投递还需用户确认并传 confirmed=true。独立任务和伙伴主对话共用每条工单的承接记录，已选的目的地保持固定。承接保持 Multica 原任务的负责人和状态。

任务详情中的「在桌面版打开」使用 Multica 的官方任务深链。未发现桌面版时直接显示同一条任务的网页链接；桌面版启动失败时回退到网页。打开桌面链接与看板选用哪个 CLI 相互独立。

每次检查只处理显式指定的任务。业务看板不会被后台扫描。派单与回写依赖 Cindy 的伙伴委派、回执查询和历史读取权限。相同请求键保留同一份宿主回执，评论也使用幂等键。

### 普通对话和伙伴调用

“查设计组 EX-12 的派单进度”使用 `get_dispatch_status`。需要核实结果正文时可加 `includeResult=true`。原有 `get_issue`、`get_dispatch_status` 和 `assign_issue` 继续可用。修改负责人和发给 Cindy 是两项独立操作。

“预览把 EX-12 派到原型项目”使用 `preview_cindy_dispatch`。选定工作区和目标后，只有同一对话可用单次预览标识调用 `confirm_cindy_dispatch`。用户通过 Cindy 弹窗明确确认后，插件才会按看板流程提交。可选项目、已有对话或伙伴。账号、内容、目标变化或已有人承接时停止。改派仍在原工单看板操作。详见[派单手册](plugin/manual/dispatch/MANUAL.md)。

插件使用宿主提供的会话标识和只读标记绑定预览，工作目录不会传给 CLI。模拟验证见 `tests/agent-dispatch.test.cjs`。请在桌面验收时核对会话上下文授权与原生确认框。

### 团队协作与旧群批次

Cindy 原生群聊负责群消息、话题、@伙伴和响应会话。插件不自建群服务，也不列群、预览、发送、轮询群消息或把群回复写回工单。群通知无法稳定绑定唯一执行者或终态，因此不等同于指派、授权或写回。

旧版群批次仍可被本地记录识别为只读迁移状态，界面提示“由 Cindy 原生群聊管理，插件不再发送”。请人工在原话题和工单评论中核对，插件不会删除记录、重发或写回。

### 独立伙伴会话的限制

Windows Cindy 0.1.166 的公开插件接口无法为每次派单创建独立伙伴会话。`cindy.targets.send` 的伙伴目标（`kind: 'bot'`）由宿主解析为该伙伴已存在的主对话，找不到时返回 `TARGET_UNAVAILABLE`。`cindy.tasks.create` 可以创建独立普通任务，但没有绑定指定伙伴的参数。

### 回执归属与标签入口验收

选择伙伴主对话时，一条 Multica 工单对应其中一轮委派。`taskId` 指向伙伴主对话，`executionId` 区分共享对话的各次派单。独立模式按本工单的新任务 ID 和运行 ID 查询，只采纳终态回执指定的助手消息。若宿主暂时无法确认结果，请打开原工单核对。重试会沿用原任务及请求键。

1. 在测试工作区准备一条新的专用任务，描述中要求伙伴只回复一个容易核对的答案，例如 `MULTICA-DISPATCH-CHECK 42`。先不加派单标签，按原配置检查一次，预期返回 `not_marked`。
2. 给这条任务加上标签，再检查一次。核对返回 `submitted`，并记录 `executionId` 和 `taskId`。打开 `taskId` 对应的伙伴主对话，核对收到一次委派。
3. 伙伴完成后，用同一组配置再次检查，预期返回 `written_and_verified`。打开原 Multica 任务核对评论正文。重复检查应返回同一个 `executionId` 和 `commentId`，伙伴对话和任务评论各只有一条与该次派单对应的记录。

试点复验使用同一伙伴的两条测试任务。分别检查时，两条任务各得到自己的结果评论，重复检查均返回原评论 ID。


Delivery reports follow the collaboration gate in [CONTRIBUTING.md](CONTRIBUTING.md). A completed report includes the commit and remote SHA, successful CI URL, package SHA and release check, Forge installation receipt, read-only host acceptance scope, and remaining limits.

Conversation handoff can target a selected Multica agent. In one confirmed preview say the issue, agent, review template and result visibility. Cindy sends one controlled agent mention after the bound task has a verified final result. Unknown or permission-changed results stop for manual review.

Conversation relation tools can preview the parent chain, current issue, paginated children, evidence and blockers. A single approval updates children independently and updates the parent only after every required child reads back successfully.
