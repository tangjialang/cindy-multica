# 工单阅读与附件预览

## 阅读布局

面板宽度小于 900 像素时，详情占满面板。宽屏保留任务列表，可用「展开阅读」或「显示列表」切换。打开图片后可切换上一张、下一张，放大后可还原，退出时回到原文位置。

## 评论与提及

作者按 Multica 的 author_type 和 author_id 在当前工作区目录中匹配。未匹配时显示成员、代理、系统或作者未知。提及仅作文字强调，支持结构化链接、旧式标记和常见纯文本写法。无分隔的中文优先匹配已知名称，无法判定边界的长文本保留原样。代码与链接内不再识别提及。

## 对齐依据

参考 [Multica 官方源码 49e38a0](https://github.com/multica-ai/multica/tree/49e38a0be816eccb2da9fe466aeda74e791cc410)。

- packages/views/issues/components/issue-detail.tsx 的 ReadonlyContent 接收 description 与附件集合，下方展示活动和评论。packages/views/editor/attachment-preview-modal.tsx 单独处理文件预览。Cindy 面板采用单栏的编号、状态、标题、原工单入口、派单区、属性、正文及评论顺序，保持附件与正文或评论的对应关系。原版组件依赖 Multica 的 React 上下文、编辑器和认证服务，未直接嵌入。
- server/cmd/multica/cmd_attachment.go 用 ![说明](url) 表示图片，!file[名称](url) 表示文件。server/cmd/multica/cmd_issue.go 的 issue get 以 JSON 输出原始详情。server/internal/handler/{issue,comment,file}.go 给出 attachments、filename、content_type、size_bytes、markdown_url 和归属字段。稳定 Markdown 链接和临时下载链接的用途不同。
- server/internal/cli/client.go 的 DownloadFile 对相对路径使用服务器身份，对绝对签名地址不添加标准认证头。插件只将经过核对的附件 UUID 交给现有 CLI，页面里的 URL 不参与下载。最终存储地址和 HTTP 重定向由配置的 Multica 服务与 CLI 处理，插件无法逐跳审核。仅应连接可信服务。

## 本地阅读组件

- plugin/board/vendor/marked.js 来自 marked 18.4.2 的 lib/marked.umd.js，MIT，见 marked.LICENSE.txt。
- plugin/board/vendor/purify.js 来自 dompurify 3.5.1 的 dist/purify.min.js，使用 Apache-2.0，见 purify.LICENSE.txt。两个 npm 发布包均对照发布元数据核对了 SHA-512，运行时不访问 CDN。
- 本机 Cindy 0.1.180 的构建标记为 0566f8fe2dd29e68273d0b93aa480582dc7299d8，公开仓库未能解析这个提交。核对了本机 app.asar 中插件的 img-src 'self' data: blob: https: 策略。图片仅由本地校验后的 PNG、JPEG、GIF、WebP 数据生成。远程图片用链接显示。HTML 内容使用惰性模板，清除资源属性后以 DOMPurify 白名单生成文档片段。保留文字排版、表格和代码，排除脚本、样式、嵌入页及可操作表单。
- 当前图像上限 512 KiB，UTF-8 文档上限 128 KiB，支持 .md、.markdown、.html、.htm、.txt。Node RPC 单行上限为 1 MB。私有预览要求当前账号、工作区、工单或评论以及附件 ID 均匹配，必须有服务返回的附件记录。链接缺少该记录、格式不支持或读取失败时返回原工单。
- 详情最多显示 64000 个字符，每个内容区读取前 48 条附件记录。未标注为代码的普通命令只按正文呈现。

## 任务树和讨论

详情中的任务树按 parent_issue_id 向上查看路径，按 issue children 的 stages 和 unstaged 读取直接子级，同级按需展开。每批显示 40 项，循环或不可访问时停止该路径。点击关联任务后可返回上一层或列表。

评论使用 CLI 0.15.1 的 roots-only 和 summary 读取根评论摘要，每页最多 40 条。更早记录按需显示。全文使用 thread 和 full，包含已解决的讨论。CLI 对根评论没有向前游标，面板按返回的历史分页。单次 CLI 输出上限 2 MiB，单次传输超过预算时显示部分内容或提示在原工单查看。请在详情中手动刷新，或等可见时每分钟检查一次。面板比较各楼层的回复数和最近活动，未返回计数时无法精确统计。提醒仅在本面板显示。

同一视图中的图片会在重新核对账号、工作区、工单与附件后复用，最多 45 秒、24 张及 8 MiB 的 Base64 数据。没有可靠版本标记时不跨请求复用。刷新看板清除缓存。CLI 下载仍使用读取后清理的临时目录，不建图片磁盘缓存。

## 隔离回归

运行 node --test tests/reader.test.cjs 检查账号、视图、附件归属、字节和大小校验。使用可解析 playwright-core 且有 Edge 的环境执行 node scripts/verify-reader.cjs。浏览器直接加载 plugin/board 下的界面，替换宿主桥和数据，拦截外部请求。演示截图保存在 examples/reader/，名称含主题、视口宽度和内容类型。
