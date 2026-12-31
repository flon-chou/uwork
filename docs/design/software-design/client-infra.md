# 11. 客户端主进程基础设施（US-CLI-55/56/57/58/59/60/62/63/68；2026-11-07 设计轮增补）

> 元信息：角色=域设计·客户端主进程（托盘/更新/通知/防休眠/附件/预览/内核监管/诊断/浏览器标签）｜状态=设计轮增补｜更新=2026-11-18
> A-1 检验：本域各模块均为 Electron 平台能力，AgentScope 官方域（OFFICIAL-01~28）无对应物，官方优先检验不适用于此层；凡桌面生态有成熟组件的一律用组件（更新下载/验签=electron-updater 形态、防休眠=powerSaveBlocker、通知=OS 通知 API），**自研仅策略薄层**（§11.1 逐项列自研行数，计入 architecture §9 客户端预算）。

## 11.1 模块清单与设备级设置载体

| 模块 | 承载 | 自研薄层（估行） | 故事 |
|---|---|---|---|
| updater 更新策略 | 发行链组件（electron-builder / electron-updater 形态，打包链实现前定稿【工具链选型遗留】） | 通道/时机/回退策略 ≈150 | US-CLI-56 |
| notifier 通知服务 | OS 通知 API | 四类源接入+合并+免打扰 ≈180 | US-CLI-57 |
| power 防休眠 | Electron `powerSaveBlocker` | 引用计数 ≈40 | US-CLI-58 |
| attachment 附件登记 | 客户端界面+内核会话数据目录 | 引用清单+失效探测 ≈150 | US-CLI-59 |
| preview 受限预览协议与统一文件预览 | 自定义 protocol handler ＋ 渲染层统一预览组件 | 单一通道（附件／知识库）+ 按类型渲染（§11.7） | US-CLI-60/207 |
| supervisor 内核监管 | 主进程子进程管理 | 状态机+退避拉起 ≈140 | US-CLI-62 |
| diagnostics 诊断导出 | — | 收集+脱敏+裁剪打包 ≈120 | US-CLI-63 |
| browser tabs 浏览器标签 | Electron `WebContentsView` | 标签管理+导航拦截 ≈220 | US-CLI-68 |
| tray/窗口 | Electron Tray/窗口 API | 菜单+关闭策略 ≈100 | US-CLI-55 |

- **设备级设置载体**：`settings.device.json`（数据根，§1.3/§1.4 已登记）——键域：`appearance.selection`（US-CLI-70，schema v2）、`appearance.font_size`（2026-12-02 六轮反馈，三档仅对话区）、`sidebar.collapsed`、`composer.last_model_id`（按账号映射）、`composer.last_permission_mode`（2026-12-01 整改轮）、`migration.hint_dismissed`、`auth.last_account_email`、`notifications.enabled_types` / `notifications.dnd_window`（US-CLI-57）、`tray.close_action`（US-CLI-55）、`chat.expand_running_detail`（2026-12-26，执行时自动展开步骤详情，默认关闭）、`automation.keep_awake`（US-CLI-65，保持本机唤醒，默认 true）、`network.proxy` / `network.trusted_certs`（US-CLI-66，P2）。主进程读写、schema 版本化（当前 v2）、损坏回退默认并提示；账号级设置不经此文件（§3.11.1）。
- **外观 schema v2 与迁移（2026-12 主题库登记，US-CLI-70；2026-12-02 六轮反馈补字号键）**：`appearance` 载体为 `{ selection, font_size }`，selection 值域＝`light|dark|system|forest-mist|sea-sunset|mountain-breeze|night-galaxy`、font_size 值域＝`small|standard|large`（`shared/appearance.ts` 主/渲染共享单源）。规则：v1 文件读旧 mode 恒等映射为 v2 selection（recovered=false）；v1 旧 theme 字段解构后只忽略（不恢复、不迁移、不形成第二外观轴）；v2 非法 selection 读取回退 `system` 并标记 recovered；font_size 缺失/非法回退 `standard` 不标 recovered；写入非法 selection/font_size 直接抛错不落盘；其他未知键域透传保留。IPC 契约：`settings:getAppearance → {selection, font_size}`、`settings:setAppearance(selection) → {selection, recovered}`、`settings:getFontSize → {font_size}`、`settings:setFontSize(size) → {font_size}`。
- **主题注册表与壁纸资产（US-CLI-70）**：渲染层 `theme/registry.ts` 登记六个真实主题——light（浅色，亮，主题色湖青 `#0F766E`）、dark（深色，暗，主题色雾青 `#63B3A8`）两套默认外观（瓷白/冷石墨中性表面＋湖青／雾青主色，无壁纸）；壁纸四款 forest-mist（林间晨雾，亮，`#4F6F5C`）、sea-sunset（海边落日，亮，`#9A6248`）、mountain-breeze（山野清风，亮，`#4F6F8C`）、night-galaxy（暗夜星河，暗，`#7E8CB8`）。壁纸＝内置 PNG 资产（`theme/assets/`，1792×1024，随客户端打包，禁远程 URL）；壁纸主题固定明度、不派生浅/深版本；壁纸只用于新任务空态与外观页大预览，正式会话/设置/内容页面实色表面；禁 backdrop-filter、用户 CSS、动态主题下载与第二套 Provider。解析链：`selection → ResolvedAppearance{selection, themeId, brightness, wallpaper} → themeForAppearance（THEME_SOLIDS）＋CSS 轴（data-uw-brightness/data-uw-theme/--uw-theme-wallpaper）`。
- **网关令牌载体**：Electron `userData/gateway-tokens/<account_id>.enc`，safeStorage 密文、原子替换；内容 `{id, token}`。签发后先推送 `RuntimeAuthState`，空闲期再 `DELETE /api/v1/gateway-tokens/{old_id}`；404 视为已吊销，其他失败显式上报并保留旧记录，不静默双活。退出/切号/清本地数据删除。
- **登录令牌轮换单一事务（2026-12-06 权限契约整改登记，D1）**：主进程是访问令牌唯一刷新权威；`ensureAccessToken` 刷新成功＝「持久化会话→更新内存 access→同步内核 `RuntimeAuthState`（`pushAuthState({loginToken})`）」的单一事务，内核为轮换订阅方而非登录时快照。杜绝「主进程已续期、内核仍持旧令牌」断链（服务端 access TTL 15min，旧实现内核令牌永不刷新→15min 后云端调用全 401）。推送失败按降级处理（保留新 access、记录待补推），不抛断主流程；不新增「内核向主进程拉令牌」第二通道。内核云端轮读 401 归认证域（billing.md §5.6 `CloudCredentialInvalid`），renderer 提示重新登录，不由主进程静默刷新重试。主动续期与按需续期共用单一当前会话所有权（账号＋单调递增 epoch）与单飞：单飞从读取当前 refresh 来源覆盖服务端旋转、持久保存、内核推送全链，共享结果须仍属调用账号与会话代际；登录/恢复/退出生命周期一开始即作废旧所有权，所有异步后与副作用前按同一所有权复核，旧完成不得覆盖 access、内核令牌或新账号主动定时器。当前 refresh 来源统一为当前会话内存最新真实凭据（登录/续期/恢复均更新，退出或切换即清空），冷启动无内存才读密文盘，成功持久新凭据后不回读旧盘；刷新落盘抛错或不可用按 memory_only 保留已轮换新 refresh_token 供后续续期与恢复重试，不重放旧 refresh。持久保存/清除为唯一有序提交边界：生命周期失效使旧写作废、临时文件按写序号隔离，迟到写不得晚于退出重建恢复凭据或覆盖新登录，失效会话的 401 不调用 clearSession 误删新会话。主动任务异常显式告警并按退避重试，不产生未处理拒绝，推送失败降级待补推。退出单飞与清理同样绑定生命周期身份：旧 logout 在 owner 为空/恢复读盘、clear 盘或内存挂起、remote 等待期间被新登录作废时，不再 clear 盘/内存/重启运行时，也不返回 logged_out:true 覆盖新会话；正常同会话重复退出共享同一 flight，新会话自己的退出独立且旧 finally 不清新 flight；本地 clear 失败保留当前会话与可重试退出（2026-12-17 终审补登记）。恢复（`restoreSession`）同样尊重退出所有权：退出飞行期间建立同步屏障，不读取退出持有的内存或密文会话、不推进恢复代际（本地已清返回 `logged_out`，清盘/清内存中返回 `unavailable`）；较新显式登录仍可顶替旧退出，旧退出/旧恢复不得清盘、清内存或覆盖新账号，退出本地完成与远端撤销预算边界不变。恢复以内存当前会话所有者为先（有效内存会话不读密文盘，磁盘旧账号不得顶替当前所有者）；显式切换账号时本地持久边界按写代际退役旧 `auth-session.enc`——加密不可用时新账号仍按 `memory_only` 完成登录但在返回 false 前退役旧文件，退役失败显式报错不当作新登录成功，绝不降明文；真正冷启动无持久凭据仍要求登录，同账号刷新与明确 401 清理约束不变（2026-12-18 复审补登记）。

## 11.2 托盘与窗口生命周期（US-CLI-55，P1）

- 托盘菜单：显示主窗口 / 新建会话 / 退出；托盘不可用环境（部分 Linux）降级为仅窗口模式不报错。
- 关闭按钮默认**最小化到托盘**+首次提示；`tray.close_action` 可改「关闭即退出」（设备级设置，§11.1）。
- 退出时存在在途轮 → 提示「有任务进行中，退出将中断」并需确认；在途轮按 interrupted 收尾（§5.4.3 同 US-CLI-53 口径）。
- 运行态徽标：会话运行中 Dock/任务栏显示徽标，结束清除。
- 单实例：`tmp/` 锁（§1.3）；二次启动唤起既有窗口不启动新进程；陈旧锁自动清理（§11.8 锁身份校验）。

## 11.3 应用内自动更新（US-CLI-56，P0）

- 检查时机：启动后延迟检查【示例 30s】+ 每日定时 + 设置页手动「检查更新」；断网静默跳过（不阻塞使用、不报错弹窗）。**发现新版本仅提示**（版本说明+更新入口），**下载与安装均由用户手动触发，不自动下载、不静默安装**（2026-11-07 用户裁定）。
- 下载落 `cache/`（§1.3「可随时删」语义）；**验签**：更新包平台签名+哈希校验，失败拒绝安装并留痕（诊断事件，元数据级：版本号+失败原因）。签名形态（2026-11-23 复审轮 M-1 落地登记）：feed 携带 Ed25519 签名（私钥平台侧保管，公钥为随客户端分发的内置常量，feed 内 sha256 仅作完整性辅证）；包 URL 限 https 且二次拉取带超时。
- 安装：用户确认 → 退出安装；**不触碰数据根账号层**（§1.7 升级行：仅清无活动/恢复操作占用的 `tmp/`、账号数据不动）；安装失败保留旧版可回滚（两份回滚位，§1.7）+ 提示重试。安装形态（2026-11-23 复审轮 M-2 裁定真接）：确认后退出进程并拉起已验签安装器；打包态真机安装验收随阶段 6 BL-1 阻断解除后补。
- **更新通道**：设置页显示当前版本与通道；MVP=仅 `stable` 通道全量发布（通道集合与阶段灰度发布源未登记——P2 演进位，【值级遗留：通道枚举与灰度口径确认】）；企业受控环境可配置关闭自动检查（联动 US-CLI-66）。
- 版本说明随更新提示展示；更新过程与 §11.8 内核监管协同（安装退出前先优雅停内核）。

## 11.4 系统通知管线（US-CLI-57，P1）

- **四类事件源**（默认集，逐类可关）：① 安装/更新完成或失败（installer/updater）；② 专家定义变更（§4.4，已有桌面通知位）；③ 自动任务执行结束（§10.7，US-CLI-65 上线后启用）；④ 积分余额低于阈值（结算后余额 < 当轮低余额提示阈值，与 US-CLI-46 同一 threshold 口径）。
- 管线：事件源 → **去重合并**（同一轮多条完成通知合并为一条，防轰炸）→ **免打扰判定（在发送时点判定）**：免打扰时段内仅入系统通知中心、不弹横幅 → OS 通知；权限被拒 → 客户端内横幅兜底 + 可重申请权限；设置页提供测试通知入口。
- 点击路由：通知点击 deep link 跳转对应会话/页面；**内容=标题+对象名**（无会话正文与提示词正文，REQ-QUALITY-04）。
- 设置：类型开关+免打扰时段为设备级（`settings.device.json`，§11.1；P-9 已裁）。

## 11.5 长任务防休眠（US-CLI-58，P1）

- `powerSaveBlocker` **引用计数**：在途轮与自动任务执行各持有一份，归零才释放；结束（含 interrupted）即释放。
- 阻断 ≥30 分钟（已裁 2026-11-06）托盘/界面提示「正在保持唤醒」；不阻止用户主动锁屏/休眠（仅阻止自动休眠）。
- 进程崩溃/退出随进程消失，无残留（OS 语义兜底+用例断言）。
- 定时任务页「保持本机唤醒」设备开关（`automation.keep_awake`，默认 true，2026-12-30 登记，§10.1/§11.18.1）开启时主进程常驻一份 `powerSaveBlocker`（`prevent-app-suspension`），关闭或退出释放；与在途轮/执行的引用计数相互独立、分别释放。

## 11.6 会话附件与拖拽导入（US-CLI-59，P1；2026-11-29 聊天窗口重设计修订）

- 入口：输入框附件按钮（main dialog 系统文件对话框多选）＋**限定区 drop/paste**——只监听聊天输入区 `[data-chat-dropzone]` 与 `[data-chat-composer]`，其他区域不注册附件；preload 用 webUtils 短暂解析 File 路径后立即丢弃 File，main `realpath+lstat` 归一；拖入**目录**（含指向目录的 symlink）返回 `directory_detected` 并提示「绑定到当前空间」（引导走 US-CLI-12，不逐文件拷贝）；无磁盘 File（空路径）拒绝。
- 落点=**引用式**（已裁 2026-11-06）：大文件不复制入数据根；附件元数据落本地表 `business_chat_attachment`（§2.7.2：real_path/device_id/file_identity=canonical path＋device＋平台文件 id/inode＋size/mtime_ns；owner 为 draft/session，首轮发送原子迁移）、消息引用落 `business_chat_attachment_ref`（按官方消息块 ID 关联，显式 `attref_<attachment_id>` 块，不解析文本前缀）；渲染层只收 attachment_id 与安全元数据，路径不出 main/内核。
- 上限：每 owner **50 项活跃引用**（selected/validating/ready/attached/checking/stale 计数，denied/removed 不计；同 device+real_path 去重不重复计数）超限报 `ATTACHMENT_LIMIT`；单文件不设硬上限，**不设固定 1GB 警告**（2026-11-29 聊天窗口重设计修订，原「超 1GB 提示一次」废止——引用式落点无复制成本，固定容量提示不构成安全边界）。
- **失效探测**：发送前、预览、系统打开、会话重开时重验存在性/文件身份/hard deny（状态迁移见 聊天窗口重设计 §13.2）；hard deny 置 denied、身份/存在失败置 stale（`ATTACHMENT_STALE`/`ATTACHMENT_DENIED`），其余置 ready，界面明确提示，不静默发送；不做高频轮询。上传即同意（2026-12-04），无询问中间态。
- **模型读取**：官方 Toolkit 产品工具 `read_attachment`（输入 `attachment_id/action/range/encoding`；action 仅 metadata/text/data，range 为字节区间 `start,end)`；只接受当前 account+session owner 可见 ID）；单次输出上限 **1 MiB 已经校准锁定（2026-11-30，≥4 MiB 实测，见 tests/test_attachment_output_calibration.py）**（不开放配置面）；附件域不注入规则——读取作为只读工具由官方 PermissionEngine 只读快路径全档放行，`AttachmentPolicyMiddleware` 仅保留 `on_system_prompt` 附件用法段，工具内每次重验身份/hard deny（2026-12-04 附件整改退出 PermissionEngine）。**2026-12-01 五轮反馈口径同步**（详见 §8.14 附件投影与聊天窗口设计 §13.5）：只认裸 id（带 `attref_` 前缀＝边界错误＋指引文案，不做前缀剥离兼容）；`action=text` 为文本视图——可解析 mime（Text/PDF/Word/Excel/PPT）桥接官方 `agentscope.rag` 解析器，range 作用于文本视图 UTF-8 字节，`metadata.text_size` 登记文本视图字节数；`action=data` range 仍作用于原始文件字节；解析每次调用执行、不建缓存；OCR 维持延后裁定。
- **授权闭环**：预览/系统打开/预览联网/编辑共用单次授权表 `business_attachment_grant`（§2.7.2；nonce 只存哈希、条件更新原子消费、绑定文件身份与策略版本；preview_network 另绑规范化目标 URL 并拒绝 loopback/私网/link-local、重定向逐跳重验）；初版 TTL：preview/system_open/preview_network/edit 5 分钟（edit 为经验值），不开放配置面。
- **统一优先级（2026-12-04 附件整改改写）**：附件域退出 PermissionEngine，只保留身份门——hard deny→denied、身份/存在失败→stale、否则按来源就绪放行。上传即同意：`registration_origin=upload` 的附件，添加/读取/预览/系统打开四道询问全免；hard deny（含 pem）不可由任何选择/确认覆盖。tool 来源附件（工具资源与工作区文件预览，2026-12-28 工作区文件预览改以 tool 来源登记，不进本会话附件清单与活跃上限）的根策略仅作用于预览/系统打开（`_resolve_view`），读取与上传同走全局只读放行。HITL 确认卡只服务工具执行确认，不再出现附件询问。附件路径不注入 working_directories，写原路径仍受写范围约束；审计只记元数据。此口径不声称修复 §8.5 的 R-1~R-3 官方字符串匹配/只读沙箱局限。

## 11.7 受限预览协议与统一文件预览（US-CLI-60/207，2026-12-25 统一）

- 单一受限协议 `uwork-preview` 承载两类来源：host `attachment`（内核 preview/resolve 校验通过的已登记附件）与 host `kb`（知识库文档原件与文字视图）；协议注册为 privileged（standard／secure／supportFetchAPI／corsEnabled／stream；`corsEnabled` 使渲染层可从 dev 的 `http://localhost` 与生产的 `file://` 源 fetch 受限通道，缺此项会被 Chromium CORS 直接拒绝、请求不达主进程）；**知识库专用协议 `uwork-kb-doc` 删除**（零双轨）。会话签发、续期、拒绝与零正文日志收敛为同一模块：main 校验预览会话绑定（附件按 `attachment_id`、知识库按 `kb_id`＋`doc_id` 签发，单次五分钟、按访问续期），内核侧分别校验附件授权／文件身份／hard deny／来源根策略与库文档归属当前账号运行时；不服务两类来源以外的任意路径，越界一律拒绝（协议层防任意文件读取）。
- 主进程只回原件字节与必要响应头（`Content-Type`、`nosniff`、`no-store`），**不再生成预览 HTML**：`renderMarkdownHtml`／`renderTextHtml`／`generatedPreviewResponse`／`languageOf` 随统一预览删除；下载写盘仍在主进程流式完成、不经渲染层（知识库经 `kb:download`；工作区附件经 `attachments:download` 复用 `system_open` 单次授权解析原件后由保存对话框写盘，2026-12-25 实施回写）。
- 渲染层统一预览组件按类型渲染，**不使用 iframe 沙箱与主进程预渲染**：PDF 用 pdf.js 分页渲染、Word（.docx）用 docx-preview、Excel（.xlsx／.xls／.csv）用 SheetJS 渲染表格并支持多工作表切换、PPT（.pptx）用 pptx-preview、Markdown 用 markdown-it＋DOMPurify、文本与代码原文（可高亮）、图片直显；旧版二进制格式（.doc／.ppt）与不支持格式给文字视图或只提供下载；渲染失败回落文字视图，文字视图也不可用时如实提示不支持在线查看并保留下载。知识库文档阅读区与对话右侧工作区文件面板共用同一渲染组件与四态（加载／失败／不支持／处理中），但工具组按来源区分（2026-12-28 用户裁定：两处 UI 不能完全一样；任务监控产物/工具读取来源（非上传来源）点击打开的文件面包屑来源显示「工作区文件」而非「本会话附件」，文件树展开挂于头行下方不挤压头行）：知识库文档预览保留预览／文字视图切换、复制、下载、用系统应用打开，内容卡片化（在右侧工作区中预览时该工具组移入工作区头行工具位）；工作区文件预览不渲染知识库工具组，使用工作区自身工具栏（文本／Markdown 为源码／预览分段切换、简化更多菜单仅复制路径／复制文件内容／自动换行、打开方式下拉含系统默认应用／在访达中显示／在终端中打开目录、树状图标文件树开关；代码文件默认 Monaco 源码编辑器含语法高亮与行号；文本／Markdown 预览为平铺文档流）。**视觉与适配（2026-12-28）**：知识库工具条为无边框图标按钮（当前视图面染）；纸张类（PDF／DOCX／PPTX）统一白纸圆角卡片居中，docx-preview 固定页宽按容器宽度缩放（仅缩小不放大、窄栏保底）；富文本／文本代码／表格／图片卡片化，不支持与失败态使用统一空态卡；预览视口贴容器底缘（`.uw-preview-body` 底部不留内边距），长文档不被底部空白截短（2026-12-28）；知识库详情页阅读区预览紧贴标题栏分隔线，顶部不留白（2026-12-28）。
- 安全口径（2026-12-25 改写，取代原「沙箱 iframe＋CSP `script-src 'none'`」）：渲染层不执行文件内脚本——HTML 经 DOMPurify 消毒并剥离脚本与事件属性；不加载外链资源（远程图片／字体不加载，需要时沿用既有 preview_network 单次授权代理；内联样式仅放行同文档 `url(#…)` 片段与 `data:image/`／`data:font/`／`blob:` 内嵌资源，其余 url() 仍剥离）；响应保持 `nosniff`；仅本机访问；日志零正文（只记来源类型、对象标识、内容类型、字节数与结果）；预览会话过期须重新签发。
- 预览先校验 §11.6 同一 hard deny→范围优先级（上传即同意免询问，单次 grant 为机械闭环）；任何授权不能覆盖硬 deny 或协议根范围。「用系统应用打开」不经协议，但仍先做同一校验，deny 命中不可预览亦不可系统打开。此受限协议不是通用工具沙箱修复。
- 失败显式：文件已删／越界／类型不支持给明确原因；正文不缓存到云端；在线网页预览归 §11.10、远端文件预览归 US-CLI-69（P2，待定稿）。
- PDF 说明（2026-12-25）：应用内 Chromium 内置阅读器在主窗口只出空壳、沙箱帧内被屏蔽（同一构建、同一协议、同一字节下已逐项排除并登记），统一预览改用 pdf.js 自渲染、不再依赖内置阅读器；「用系统应用打开」保留为看原始排版的补充入口（原件按原文件名落临时副本，字节只在本机）。
- 依赖与风险：pdfjs-dist（需随包 worker 与 cMaps／standard fonts）、docx-preview、SheetJS、pptx-preview；体积与打包方式在实施阶段核验。**SheetJS 安全**：npm 公开版 0.18.5 受原型污染（CVE-2023-30533）与 ReDoS（CVE-2024-22363）影响，修复版（≥0.20.2）仅在 SheetJS 官方 CDN 分发——解析的是用户不可信文件，故 Excel 渲染取官方 CDN ≥0.20.2（或改 exceljs，但仅支持 .xlsx、不支持 .xls／.csv），不用 npm 0.18.5；pptx-preview 还原度有限，渲染失败回落文字视图。

## 11.8 内核监管守护（US-CLI-62，P1）

- 主进程 supervisor 状态机：`运行中 / 启动中 / 已停止 / 异常退出`（异常退出含最近退出码与时间，设置-内核页展示）。
- 异常退出自动拉起：**指数退避 5s/15s/45s、连续 3 次上限**（已裁 2026-11-06）；连续失败转「**需手动重启**」态（不再自动拉起）+ 日志入口（`logs/` 脱敏滚动文件；不展示正文级内容；文件命名与退出证据见 §12.10）。
- 手动重启：二次确认（在途轮将中断，按 interrupted 收尾，§5.4.3）；重启后按 `tmp/` 握手恢复主窗口连接；已持久化会话不丢（engine.db）。
- 单实例锁陈旧残留自动清理（锁身份校验：锁内进程标识不存在即视为残留）。

**内核进程生命周期重建（2026-12-05 全生命周期整改战役；根因＝孤儿多内核共库毒杀轮次）**：

- **账号级单进程**：任一时刻一个账号仅一个内核进程服务。内核启动按账号取独占锁（pidfile＋存活校验，账号数据根 §1.3）；检测到存活持有者拒绝重复服务，错误码 `KERNEL_ALREADY_RUNNING`（启动边界 fail-closed，非全局抛错）；stale 持有者（进程标识不存在）保守接管。app 级单实例锁（上条）与账号级内核锁两层独立。
- **父存活看门狗**：主进程 spawn 内核时持有一条 pipe（stdin 或专用 fd）通往内核；内核启动 watchdog 监听 EOF，父进程死亡即自退。覆盖崩溃/强退/dev 重载等异常父死亡（macOS 无 PDEATHSIG，pipe-EOF 为可移植模式）。spawn 不得把 stdin 设 ignore。
- **进程组 spawn＋组 kill**：spawn 建进程组（uv→python 孙进程同组）；优雅停止杀整组，确保 python 孙进程不残留。
- **启动孤儿回收**：app 启动按账号 pidfile 登记回收 stale 内核（进程标识不存在或账号不匹配即清理）；退出钩子（will-quit/before-quit）确保优雅停。
- **恢复扫描跨进程防护**：轮次恢复收口前复核归属进程（pid/启动 epoch），**归属进程仍存活时非本进程轮次一律不标 terminal**（孤儿内核看不到当前进程的 bus 运行锁，误判 idle 会毒杀在跑轮次）；归属进程已死亡（含 pid 复用鉴别）才按崩溃恢复接管，恢复语义不变（详见 §8 聊天执行域）；engine.db 启 WAL（§1）消除多进程共写阻塞。
- **平台范围裁定（2026-12-05 审核轮登记）**：本期父存活看门狗与进程组回收仅在 macOS/Linux 生效（pipe-EOF＋POSIX 进程组）；Windows 因 `ps -o lstart=` 缺失（pid 复用鉴别退化）与管道/组语义差异**暂不启用**，登记为已知边界与后续战役（与 settings 的 Windows/macOS 行为一致口径存在偏差，须在该战役收敛），代码不得默默豁免——`start_parent_watchdog` 对 `os.name=="nt"` 显式返回不启用并留注释回指本节。
- 验收：kill -9 父进程内核数秒自退；优雅退出/重启/dev 重载无孤儿；同账号第二内核被拒给 `KERNEL_ALREADY_RUNNING`；跨进程 pending 行不被本进程误收口。

## 11.9 崩溃转储与诊断包（US-CLI-63，P1）

- 崩溃转储落 `crash/`（保留 7 天【示例】滚动清理，§1.4）；客户端重启后提示「上次异常退出」。
- **诊断包内容清单（隐私上限 REQ-QUALITY-04）**：滚动日志（脱敏后，族与命名可直接 glob §12.10 表格）+ 最近崩溃转储 + 版本/系统信息（版本号/OS/设备指纹摘要）；**不含**：会话正文、提示词正文、记忆、凭证与钥匙串内容、`settings.device.json` 敏感值。导出前执行脱敏校验（正则清单随实现登记），不通过则中止导出并提示。
- 大小上限 **50MB**（已裁 2026-11-06）：超限按**最旧滚动日志优先**裁剪并提示（崩溃转储优先保留）；导出成功提示保存位置。
- 转储上传默认**关闭**；开启则经控制面通道且同样脱敏（元数据级）。

## 11.10 内嵌浏览器标签（US-CLI-68，P1）

- 形态：主进程 `WebContentsView` 标签页（多标签可切换）；**独立 session 分区**（与主应用隔离：不共享系统登录态、不共享 OS 钥匙串凭证、不共享本地文件协议面）；页面视图以 contextIsolation+sandbox 运行。
- **导航限制**：仅允许 http/https 协议（file/javascript/自定义协议拒绝）；新窗口弹出一律拦截（http(s) 目标可转系统浏览器打开，其余提示已拦截）；证书错误不放行。
- 下载：需用户确认后落 `cache/browser-downloads/`（§1.3 增补；未经确认不落盘）。
- 网站权限请求（通知/位置/摄像头等）默认拒绝并提示。
- **两硬约束（R1 裁定原文承载）**：① Agent 仅可引用 URL——不提供以浏览器读取网页的 Agent 工具面（内核装配清单不含任何浏览器类工具，负例断言）；② 浏览器渲染结果**不自动进入模型上下文**（不存在浏览器→内核数据管道；「页面摘要」类能力如提供须另行立项评审）。
- **进程回收**：关闭标签=webContents 销毁+视图分离，渲染进程无残留（验收=进程数断言）；渲染进程崩溃给明确错误面（可重载/关闭）。
- **dock 内置浏览器面板（2026-12-04 附件整改登记）**：聊天工作台 dock 的浏览器内容面板（聊天窗口重设计 §13.10）以 renderer `<webview>` 承载（主窗 `webviewTag:true`），独立 session partition（`uwork-browser` 前缀）；main 挂 `will-attach-webview` 守卫——强制 `sandbox:true`＋`contextIsolation:true`、禁 `nodeIntegration`、禁 preload、partition 名以 `uwork-browser` 前缀校验；仅 http/https；不注入 `window.uwork`；新窗口拦截、证书错误不放行、下载须确认与本节 WebContentsView 标签同口径，两硬约束同样适用。
- 与 §11.7 分工：本节管在线网页；§11.7 管本地文件受限预览。

## 11.11 验收判据

| 故事 | 判据 |
|---|---|
| US-CLI-55 | 关闭默认最小化+在途退出确认（interrupted 收尾）；二次启动唤起既有窗口；托盘降级不报错 |
| US-CLI-56 | 签名/哈希失败拒装留痕；失败保留两份回滚位；断网静默跳过；升级不触数据根（§1.7 断言） |
| US-CLI-57 | 四类源逐类可关；免打扰期间无横幅但有中心记录；同轮合并为一条；权限拒绝横幅兜底；通知内容无正文扫描 |
| US-CLI-58 | 引用计数归零才释放；30 分钟提示；进程退出无残留 |
| US-CLI-59 | 50 项活跃引用上限（含 selected/validating，去重不重复计数）；引用/身份失效显式提示；hard deny 附件拒绝（不可覆盖）、上传即同意四道询问全免；附件路径不进 working_directories（负例：写附件原路径越界必拒）；`read_attachment` 范围读取与单次输出上限按 §11.6 红验 |
| US-CLI-60 | 预览仅服务内核校验通过的已登记附件（tool 来源两类根越界负例必拒，上传即同意来源不设根限制），deny 不可覆盖；HTML 默认禁网+「本次允许」单次放行重置；deny 路径不可预览 |
| US-CLI-62 | 退避 5/15/45s 三次后转「需手动重启」；手动重启二次确认；重启后已持久化会话不丢 |
| US-CLI-63 | 50MB 裁剪顺序（最旧日志优先）；内容清单不含正文/凭证（导出物扫描红验）；上传默认关闭 |
| US-CLI-68 | 独立 session 分区；协议白名单（仅 http/https）；新窗口拦截；确认后下载；关标签无进程残留；两硬约束负例 |

---

## 11.12 待发队列与不打断引导（官方复用，OFFICIAL-30 / ADR-019 / 2026-11-18）

> 元信息：角色=流式与交互设计·队列与引导｜状态=基线 v2 修订｜更新=2026-11-18
> 上游：design client/ US-CLI-80、US-CLI-81｜关联：§9.5（完成原因分型）、§5.6（预估、拦截与在途耗尽）、client/ US-CLI-53（打断）｜落点：AgentScope 2.0.12 `/chat/queue` 五端点、`SteeringMiddleware`、`SteeringInput`

- **承载**：运行中连续发送、待发项改/删/重排、不打断当前执行的引导，全部复用官方队列与 Steering 面；不自研队列状态机、不自研顺序变更接口、不自研「打断当前调用再注入」的替代实现。
- **入队**：当前已有轮次在跑时，普通发送返回 `queued` 与队列项标识，服务侧按 FIFO 起轮。界面把该项显示为「待发」，不显示为已开始，也不显示进度。
- **状态口径**：队列项三态 `queued / steering / failed` 分别呈现，`failed` 必须带可见原因；不得把 `steering` 当「已发送成功」，也不得把 `queued` 渲染成「思考中」。
- **不打断**：引导只在**下一次推理边界**生效，绝不中断已在跑的模型请求或工具执行；这与既有「打断」（client/ US-CLI-53）是两种动作（打断=结束本轮，引导=追加信息且不改本轮已发出的调用）。界面用不同控件与文案，禁止合并成一个开关。
- **不保证遵循**：`injected` 只表示内容进入上下文，不表示模型一定采纳。界面措辞为「已追加到本轮」，不写「已生效」或「已修改任务」。
- **改/删边界**：已启动的队列项改或删除返回官方 409，界面回落为「本轮已开始，只能停止」；不得重试成删除，也不得静默改状态。队列满返回官方 503，显示为稍后再试并保留用户输入草稿，不得丢输入。
- **不持久**：SDK 侧队列不持久化（官方约束）。进程重启后待注入项不存在，**不自研跨重启恢复**，也不自动重放；重启后界面显式提示「N 条待发未发送」，由用户决定是否重发（A-5、A-6）。
- **计量**：队列项转为正式轮次后按 §5.4 正常计量；引导本身不产生额外收费项，但引导引发的续跑模型调用仍经网关计数。额度耗尽时队列不再起新轮，已在途调用按 §5.6 收尾。
- **键盘**：待发项的重排、编辑、删除、引导均可键盘到达；焦点顺序为输入框 → 待发列表项 → 项内动作。

**错误码登记（streaming 域唯一落点，architecture §4 口径）**：`CHAT_QUEUE_ITEM_STARTED`（队列项已启动，改/删不被允许，映射官方 409）、`CHAT_QUEUE_UNAVAILABLE`（队列忙，映射官方 503）、`STEERING_NOT_PERSISTED`（进程重启导致待注入项不再存在）。

**验收判据增补（2026-11-18）**：

| # | 判据 | 断言 |
|---|---|---|
| 11.12-a | 无自研队列 | 产品层不存在第二套待发队列实现或私有顺序接口。 |
| 11.12-b | 不打断红验 | 工具执行中发起引导，当前工具调用与在途模型请求不被取消，引导在下一次推理边界进入。 |
| 11.12-c | 状态不包装 | `failed` 与 `queued` 在界面与执行链上不显示为成功或进行中，文案与 §9.5 完成原因分型同源。 |
| 11.12-d | 重启显式 | 崩溃重启后待发项不自动重放，界面给出未发送数量与显式重发动作。 |

## 11.13 语音转写输入（官方复用，OFFICIAL-31 / ADR-020 / 2026-11-18）

> 元信息：角色=流式与交互设计·输入辅助｜状态=基线 v2 修订｜更新=2026-11-18
> 上游：design client/ US-CLI-82；README §5.7（R9 改判）｜关联：§5.4.3（辅助调用计量）、§3.10（凭证红线）、US-CLI-77（授权三态先例）、§6.5（自研网关）｜落点：AgentScope 2.0.12 `/asr/transcriptions`、`/asr-model/`、`asr/_dashscope/*`

- **口径限定**：仅「录音转写为输入文本」。会议/访谈纪要与说话人分离仍为不做项——政务场景聚焦裁定「不做访谈纪要类需求、产品侧自打磨标杆场景包」（2026-11 场景聚焦调研 v2 修正 ①、§6.3），本节的官方能力不构成重开该裁定的理由。
- **承载**：转写端点与 ASR 模型类复用官方；产品侧只做录音、开始/停止与结果填入输入框，不自研转写协议、不自建 ASR 供应商适配。实时流式面（`/asr/realtime/token`、`WS /asr/realtime`）在 2.0.12 已存在且进存在性哨兵，但**不进 P1 验收**，作为后续增量单独核证。
- **出网与凭证**：音频上送经**所属栈模型网关**到栈内登记的 ASR 端点，厂商密钥不下端（architecture §2）。政务栈若无获准的栈内 ASR 端点，功能置灰并说明原因，**不得暗中走公网**；公网 SaaS 与政务两栈的可用性分别验证。
- **知情**：首次使用前显式披露「录音将上传至所属服务的转写端点」，含停止方式；这是数据处理授权，不因用户已登录而默认同意。
- **失败显式**：转写失败、被内容策略拦截或返回空文本分别表达；空结果不得静默回填为空输入冒充成功，须提示重试或改键盘输入（A-5）。
- **计量**：转写按 §5.4.3 辅助调用登记 `source=asr` 并经过同一网关。**计费维度尚未核证**——官方 ASR 事件是否提供可核对用量、按音频时长还是按次，须实测后由网关侧登记口径；未核证前不得自行设为免费，也不得用 token 差集估算扣款。该项连同本地栈可用性进入需求 README §5.7 待确认（Q-16）。
- **额度**：额度耗尽时转写调用与其他辅助调用一样被禁止，界面说明是额度原因而非设备故障。
- **键盘与可及性**：录音动作有独立可聚焦控件与明确状态反馈（录音中/转写中/完成/失败），并有 `prefers-reduced-motion` 下的静态状态显示；转写结果进入输入框后用户可编辑再发送。

**错误码登记（streaming 域唯一落点，architecture §4 口径）**：`ASR_TRANSCRIPTION_FAILED`（转写请求失败或厂商拒绝）、`ASR_EMPTY_RESULT`（返回空文本，不得包装为成功）、`ASR_ENDPOINT_UNAVAILABLE`（所属栈无获准的转写端点）。

**验收判据增补（2026-11-18）**：

| # | 判据 | 断言 |
|---|---|---|
| 11.13-a | 端点约束 | 政务栈配置下抓包不到公网 ASR 域名；端点不可用时功能置灰并给出原因。 |
| 11.13-b | 授权知情 | 首次触发有上传披露且可取消；未确认前不发起转写请求。 |
| 11.13-c | 计量归因 | 每次转写在网关闭环取得用量并关联 `reply_id`/`request_id`，`source=asr`；网关日志缺失即不扣费且不显示为「已计费」。 |
| 11.13-d | 空结果不冒充 | 空文本返回时界面显示失败/为空，输入框不被写成成功态。 |

## 11.14 客户端外壳与对话工作台（2026-11-24）

- `routes.ts` 是路由与导航清单唯一真源；`App.tsx` 只按清单映射页面元素，`AppShell` 只从清单派生导航。未知路径统一 404，不回退首页。
- 历史与流统一归到 `pages/chat/` 块模型：文本、思考、工具、提示四类；渲染只认块类型。删除 `ChatMessage` 旧状态、`event.kind/payload`、`reply_started/reply_finished` 与 Chat 内联 Sender/draft。
- 会话 IPC 唯一契约＝`prepareDraft/ensureSession`、`planChatEntry`、`useChatDraft` 与对象参数 `chat:send({sessionId?, draftId?, text, spaceId?, modelId?})`；删除 `chat:enter/enterChat/useEnterChat` 与位置参数发送。
- `chat:event` 载荷为 `{sessionKey, event}`；`event` 是 `src/shared/chat-events.ts` 单一声明的扁平归一事件，不含 `raw`。`CUSTOM` 折叠为 `CUSTOM:<name>`，工具帧使用 `tool_call_id`、`tool_call_name`、`state`。
- `chat:send` 返回 `{status, session_id?, agent_id?, bind_status?, code?, detail?, body}`；草稿路径只要会话已创建就带回标识，失败信息放顶层 `code`/`detail`，官方返回体只放 `body`。空间解析与默认空间创建已前置到会话创建之前，不存在用户可见的绑定失败；唯一残留的官方 `session_id` 回填按确定性 `workspace_id` 幂等补齐（2026-12 会话运行时整改登记）。
- `/settings/billing` 是唯一计费、套餐、升级页面（设置中心「账单」组「套餐明细」页，需登录）；`?tab=usage|plans` 承载页签，有有效套餐时默认用量，无套餐时默认套餐；`PlanPurchaseFlow` 是唯一持有 `channel/order/paymentQr` 并调用 `createOrder/getOrder` 的组件。
- 外观＝内置主题注册表（六主题）＋语义 token 覆盖（2026-12 主题库重写，US-CLI-70）：`appearance.selection`（schema v2）单值生效；`system` 只是默认明度跟随逻辑；删除皮肤目录、themeStore、settings.css、`appearance.mode`/`appearance.theme` 旧生效键与明度单轴口径（旧两轴概念由 selection→themeId/brightness 解析链取代）。

## 11.15 工作空间选择与设置中心（2026-11-24）

- 工作空间不占导航：`routes.ts` 删除 `/workspace`；选择与新建入口唯一落点＝输入卡工作空间 chip 与弹层（US-CLI-86），维护面唯一落点＝设置中心工作空间页与记忆页。
- 设置中心为多页：`routes.ts` 登记 `/settings` 与九个子页（套餐明细、外观、模型、我的能力、专家、记忆、归档、数据与迁移、关于与更新），`App.tsx` 按清单映射，`AppShell` 在 `/settings/*` 下原位切换左栏为设置导航；页面清单之外不出现占位路由。
- 图标与颜色是编号不是值：内核按 §8.6 登记集合校验并落 `icon`/`color`；渲染层编号到色值的映射只在 token 表，组件零色值字面量。
- 系统目录选择经主进程：新增白名单 IPC `workspace:pickFolder`（`dialog.showOpenDialog`，仅目录、可新建），只回传 `{canceled, path}`；渲染层不接触 electron。手输绝对路径的绑定入口删除。
- 输入卡只列可用模型：`settings:models` 的 `overlay_available=false` 或无 `is_available` 行时，模型 pill 为禁用态、发送置灰；界面须在发送前拦住，不把主进程草稿发送缺模型的 422 呈现给用户。

## 11.16 聊天窗口消息操作与轮次展示（2026-11-29 聊天窗口重设计登记）

- **消息操作收敛**：用户消息仅「复制」与「重新编辑」两个操作；重新编辑载入原文与可用附件进入编辑模式，确认后按「编辑截断重发」（术语表 A.2.4）执行——截断目标消息及后续上下文，以新发送幂等键重新发送（§8.14 `edit-and-resend`）；unknown 显示「正在核对编辑」、保持截断视图并禁用发送/删除，不自动重发；编辑中快照（`editing=true`）渲染层不落地，由恢复态轮询收口（2026-12-05 编辑截断重发整改登记）。LLM 消息在内容外下方显示适用操作与真实结束时间，规则见 §11.17.8（2026-12-07 九项基线修订，取代原「不显示操作按钮」）。
- **LLM 消息分支入口与快照回链（2026-12-28，US-CLI-215）**：仅完成且有模型正文的助手消息 footer 在复制按钮旁显示分支图标（title／aria-label「从此处创建新的分支任务」，创建中禁用）；点击经白名单 IPC `chat:branch({sessionId, messageId, branchRequestId})` 代理内核 `POST /v1/chat/{session_id}/messages/{message_id}/branch`，`branchRequestId` 由渲染层生成 UUID 且在单次点击内稳定，用于幂等重试；成功返回 `{session_id, agent_id, title}`，渲染层提示已创建、刷新侧栏并切到新任务，失败提示原因且不改当前视图。快照 `branch_origin` 经 main `SafeSnapshot` 白名单投影（只放行 `source_session_id`/`source_agent_id`/`source_message_id`/`source_title` 四个字符串）供会话顶部「分支自」回链分隔线使用；点击切回源任务。点赞／点踩不在本轮范围，footer 不增加无真实入口的按钮。
- **消耗明细入口收敛**：聊天窗口不显示「消耗明细」链接，账本查看唯一入口在计费页（§5.9 轮次账本视图）；轮次尾部按 open（观测/估算、余额或等待）／closing（「正在收尾」，可刷新）／closed（最终金额＋精度摘要＋尾差）／mixed（部分明细仍估算）／nonbillable/admission_rejected/syncing/error 各自文案呈现；云端金额、closing 与容量可延迟展示，但不因本地超时或轮询失败推断执行终态。
- **轮次归因**：`RoundSummary.state_version` 对 billable 轮来自云端批次、对免计费轮来自本地，并以 `version_source=cloud|local` 明示；云端 `execution_state`（§5.5.2 枚举）与 `GuardService` 读取口径（§5.5.2 第 4 条）是容量提示与停止判定的唯一权威，仅当前可见聊天轮轮询，旧 `state_version` 响应忽略，不设主进程轮询服务。
- **单 Provider**：渲染层根唯一 XProvider（主题与 zhCN locale 由其传入，不嵌套第二套 ConfigProvider）；同一时刻只持有一个 useXChat store 与一个 Provider，外部切换走 abort→清空→snapshot→attach 屏障（§8.14 snapshot）；活动流代际（术语表 A.2.4 `stream_id`）隔离旧事件。
- **终态提示**：气泡内弱化文字承载终态原因，不用 Alert/顶部横幅；发送/编辑 unknown 只经显式 reconcile 收敛（§8.14），不伪装空态或成功。

---

## 11.17 会话传输与焦点订阅（2026-12 会话运行时整改前置登记）

> 来源：2026-12 会话运行时整改轮 §1.2/§3.1/§4 阶段 1（2026-12-06 裁定）。本节登记主进程订阅管理与渲染层焦点视图契约；内核侧轮次/游标/状态推送契约见 §8.17。本节只登记，不表示已实施。

### 11.17.1 订阅注册表与代际序号

主进程按账号持有订阅注册表：

| 结构 | 内容 |
|---|---|
| `subscriptions` | `Map<stream_id, SubscriptionEntry>`；条目＝`{stream_id, session_id, generation, controller, status: establishing\|active, attached, windowId, projection, seq}` |
| `activeBySession` | `Map<session_id, stream_id>`；每会话至多一条活跃订阅 |
| `activeGlobal` | 任一时刻至多一条活跃订阅，归属焦点会话；打开新焦点会话时先取消上一条 |
| `cursorBySession` | `Map<session_id, string\|null>`；每会话最后已知事件游标，跨焦点切换保留（§11.17.5） |
| `lastCancelledBySession` | `Map<session_id, stream_id>`；最近一次已取消代际，供幂等取消返回「已取消」 |

- **代际序号分配规则**：`generation` 由主进程全局单调递增计数器分配，从 1 开始、永不重用；每次实际发起新建立的 `chat:open`（不论成功与否）消耗一个序号，命中同会话幂等分支不消耗。`stream_id` 取该序号的十进制字符串（不再使用随机 UUID），因此代际新旧可直接按数值比较；事件信封的 `stream_id` 即代际标识。
- **乱序建立**：建立响应乱序返回时，只有会话当前最大代际可以转为 `active`；较小代际的迟到响应必须自行 abort 并清理，不得覆盖、关闭或顶替更大代际。渲染层同时按 `stream_id` 做代际门，双保险。
- **订阅身份**：会话 ID + 代际序号共同构成订阅身份；`stream_id` 即代际序号的字符串形式，身份校验同时比对两者。

### 11.17.2 所有权、寿命与建立放弃

- **所有者与寿命**：订阅归属焦点会话与发起它的窗口（`windowId`）；寿命＝焦点停留期。任一时刻至多一条活跃订阅；窗口销毁、登出、账号切换执行全量取消，取消后不得残留条目、缓冲区、定时器或投影状态。
- **跟踪器**：主进程为每次 `chat:open` 登记完整生命周期（建立中 → 活跃 → 已取消/失败），建立过程的部分失败也走同一清理路径；**不存在无所有者、无回收的半成品订阅**。
- **建立被放弃**：`chat:open` 在登记代际与跟踪器后**立即返回** `{ok:true, stream_id, generation}`，上游连接在后台建立，事件先入 attach 缓冲，`chat:attachReady` 后直通。调用方在建立完成前放弃（切走、卸载、取消）时，以同一 `(session_id, stream_id)` 调 `chat:close`：主进程 abort 上游请求、丢弃缓冲、移除跟踪器并返回 `cancelled`；不得发 `TRANSPORT_ERROR`、不得触发重连。成功交付（attach）后才解除放弃守卫。
- **幂等订阅**：同一会话已有活跃订阅时再次 `chat:open` 走幂等分支——返回既有 `stream_id`（不新建代际），不清空视图、不重建 Provider。只有显式取消/作废后才允许新代际。

### 11.17.3 身份校验注销与显式取消

- **身份校验（写死）**：任何关闭、替换、作废操作一律校验会话 ID 与代际序号同时匹配，只有确认是自己这一路才执行；**绝不允许凭会话 ID 关闭或覆盖别人的代际**。主进程内部的替换/全量取消也必须先取出目标代际并确认其身份。
- **显式取消**：IPC `chat:close({session_id, stream_id})` 返回 `{ok:true, result}`，`result` 三值：
  - `not_loaded`：主进程未持有该会话（未加载）；
  - `not_subscribed`：会话已加载，但给定代际既不是当前活跃代际、也不是最近一次已取消代际；
  - `cancelled`：给定代际是当前活跃代际（本次取消）或最近一次已取消代际（重复取消幂等）。
- 给定代际不是当前活跃代际时**不得触碰活跃订阅**；取消结果必须返回渲染层，渲染层不得把「被取消」当断线处理（不重连、不对账、不显示胶囊）。

### 11.17.4 订阅作废通知与渲染层处理

- **事件**：`CHAT_STREAM_SUPERSEDED`，走 `chat:event`，`stream_id` 为被作废代际；载荷 `{session_id, stream_id, generation, reason: "replaced"|"cancelled"}`。由主进程在以下时机发出：同会话出现更大代际并顶替旧代际；打开新焦点会话时取消上一条活跃订阅；主进程侧全量取消但窗口仍存活（窗口销毁不再发）。
- **发出方 → 消费方**：主进程订阅注册表 → 渲染层。
- **渲染层处理语义（写死）**：
  1. 先于代际门处理：即使 `stream_id` 不等于当前代际，也按载荷定位并作废对应代际；
  2. 清除该代际的重连定时器、编辑恢复重读定时器与退避计数；
  3. **不重连、不对账、不显示断线胶囊、不清空消息视图**；不得把作废当失败或断线；
  4. 若渲染层已持有更大代际，忽略（幂等）；若没有更大代际且会话仍打开，视图保持现状，下一次用户动作（发送/切换）走显式重订阅；
  5. 已取消代际的迟到事件全部丢弃。
- **显式取消的返回**（§11.17.3）与作废通知是两条路径：自己发起的取消看返回值；被别人顶替看本事件。二者都不触发重连。

### 11.17.5 每会话游标持久与 resume 接线

- **持久位置**：主进程 `cursorBySession`（按账号隔离、进程内存）；跨焦点切换保留，账号切换/登出/应用重启清空。渲染层不另设第二份持久游标，只消费主进程随快照返回的值（单一权威）。
- **写入时机**：主进程代理 `chat:snapshot` 时，先读取该会话旧的 `cursorBySession` 值作为 `last_known_cursor` 放进响应，再把本次快照的 `event_cursor` 记为新的最后已知游标。订阅建立/续订（`chat:open` 成功）与意外终止后的对账重连同样以快照 `event_cursor` 更新。**游标不按逐事件推进**：钉版官方 live 流不发逐事件游标，快照级游标即产品口径。
- **切换顺序**：焦点切换固定为「`chat:close`（旧会话，显式取消）→ `chat:snapshot`（新会话）→ `chat:open`（新会话）」；旧会话的 `cursorBySession` 保留不清，新会话的 `last_known_cursor` 由快照响应带回并参与下一段分支选择。
- **resume 接线**：渲染层切回会话时先 `chat:snapshot`，拿到 `event_cursor`、`round_start_cursor`、`last_known_cursor` 与 `current_round`，按 §8.17.2 三分支选择 `after`：
  1. 无进行中轮 → `after=null`；
  2. 最后已知游标等于本轮起点或快照最新游标 → `after=last_known_cursor`；
  3. 其余 → `after=round_start_cursor`（可为 null：首轮尚无 checkpoint，从 replay 日志起点重放本轮）。
  然后以该 `after` 调 `chat:open`，`attachReady` 后恢复流。切回在形式上会产生新代际，但携带按游标选择的 `after`，语义是续订而非新建：不清空历史、不重新对账。**禁止**用快照最新游标替代本轮起点；**禁止**切回时触发快照对账。
- **渲染层焦点纪元 `focus_epoch`**：每次焦点切换、收起草稿、草稿迁移、切账号、卸载递增；重连定时器与编辑重读定时器各至多一个，且捕获当前纪元；过期纪元的回调不执行。epoch 与主进程代际相互独立：epoch 管渲染层回调，代际管主进程订阅身份。

### 11.17.6 连接态胶囊与重连上限

胶囊位于消息发送框上方，不使用顶部横幅或 Alert。状态机：

| 状态 | 进入 | 文案与动作 | 自动重连 |
|---|---|---|---|
| 隐藏 | 订阅正常或会话无活跃订阅需求 | — | — |
| 重连中 | 订阅**意外终止**（`TRANSPORT_ERROR`/流未以 `REPLY_END` 结束） | 「连接中断，正在重连…」 | 是，最多 5 次 |
| 已断开 | 第 5 次自动重连失败 | 「连接已断开」＋「重连」按钮 | 停止；仅手动 |
| 手动重连中 | 用户点「重连」 | 「正在重连…」，按钮禁用 | 手动单次；成功回隐藏，失败回已断开 |

- 自动重连退避沿用 1s/2s/5s/30s 封顶，总尝试次数上限 5 次；第 5 次失败后进入离线态并停止自动重连，手动重连成功后退避归零。
- 显式取消、幂等未订阅、`CHAT_STREAM_SUPERSEDED` **不进入**本状态机；只有意外终止才进入。恢复后胶囊立即消失。
- 焦点切换时旧会话的胶囊与定时器随统一 teardown 清理；新会话从隐藏开始（若其自身意外终止再进入）。

### 11.17.7 后台会话完成告知

- **触发**：内核状态推送的终态迁移（`unread_position` 变为新的终态轮 `reply_id`），来源是状态通道而非焦点订阅；焦点订阅的 `REPLY_END` 只服务当前会话视图，不作为后台告知来源。
- **呈现**：应用窗口在前台且该会话不是当前打开的会话 → 应用内轻提示（含标题、终态、打开会话动作）；应用不在前台（最小化/失焦/托盘）→ 复用 §11.4 系统通知管线。当前打开的会话不告知（气泡内已呈现）。
- **去重**：主进程为唯一告知决策方，按 `(session_id, reply_id)` 去重；同一轮次只告知一次，状态通道重放、重连后的全量快照、`session_status` 修订重复均不重复告知。应用从后台回到前台后，不补发已由系统通知告知过的同一轮应用内提示。
- 失败终态同样告知（文案按终态区分），不把失败静默成完成。

### 11.17.8 失败呈现、发送后状态与重试双入口

- **失败轮保留**：失败轮（`finished_reason=error` 或 `admission_rejected`）保留在历史中，用户消息与已产生输出不删除；气泡内终态块给出原因（弱化文字，不用 Alert/顶部横幅），并提供两个入口：
  - **重试**：以新 `client_message_id` 重发同内容（文本、内容片段、模型、空间、附件与原发送一致），产生新轮次；原失败轮保留。正常路径总是读取原派发 `payload_json` 精确重放；仅当原派发记录不可得（如无 `client_message_id`、404、无 `payload_json`、解析失败或缺少 `model_id`）时，回退为当前展示消息内容重发，模型/空间取会话当前值——边界场景，非默认行为。
  - **编辑后重发**：内容回填输入框，走既有「编辑截断重发」链路（§8.14 `edit-and-resend`），截断目标用户消息及其后续上下文后以新幂等键重发。
  - 两条入口**不共用幂等键、不复用原派发记录**；渲染层在点击时生成新 UUID，主进程校验后透传内核。
  - 发送级失败（未开轮：`requestPlaceholder` 占位 `message_id=placeholder_<client_message_id>` 且 `reply_id` 为空）不在聊天区渲染助手失败气泡，聊天区只留用户消息，原因与「重试 / 编辑后重发」由发送框上方待处理提示条承接；已开轮的失败轮仍保留气泡与结论行。`unknown` 例外：先「核对」再决定重试/编辑，不自动重发。发送框在点击发送时即清空输入与附件（失败不保留草稿，原因与恢复入口在提示条；草稿未开轮失败的「编辑后重发」回填输入框后按普通发送提交）。
- **发送后 5 秒可见状态**：`chat:send` 受理后 5 秒内未收到 `REPLY_START` 时，以一行可见状态替代纯转圈占位，阶段按现有事实派生：
  - 派发带 `queue_item_id` → 「排队」；
  - 已受理、无队列项、无 `chat_dispatch_started` → 「准备工具与连接器」；
  - 已收到 `chat_dispatch_started`/`reply_id`、尚无首个内容事件 → 「思考中」。
  该状态只表达进度，不判失败；`REPLY_START`/首个内容事件到达后由正常流式视图接管。
- **错误码 → 文案映射**（定义以 §8.14 与 §11.17.10 为准；`renderer` 按码分支，不按 HTTP 状态猜）：

| 错误码 | 触发 | 呈现位置 | 文案（示例） | 可用入口 |
|---|---|---|---|---|
| `CHAT_RESULT_UNKNOWN` | 发送/编辑超时或无官方回执 | 用户消息气泡内 | 「暂时无法确认发送结果」 | 「核对」（reconcile）；核对确认未受理后才给重试/编辑 |
| `CHAT_DISPATCH_CONFLICT` | 发送幂等键载荷冲突 | 用户消息气泡内 | 「发送请求与已有记录冲突，请重试」 | 重试／编辑后重发（均新幂等键） |
| `CHAT_DISPATCH_ORPHANED` | 受理记录所属轮次失活（§8.17.7 无痕失活支） | 用户消息气泡内 | 「本轮已丢失，请重试」 | 重试／编辑后重发 |
| `CHAT_DISPATCH_SETUP_FAILED` | 装配阶段失败：官方已终态、本地未开轮（§8.17.7 装配失败支） | 用户消息气泡内 | 「本轮未能启动，请重试」 | 重试／编辑后重发 |
| `CHAT_EDIT_CONFLICT` | 编辑目标或会话状态不允许编辑 | 编辑入口就地提示 | 按内核 detail 的会话状态原因 | 重新编辑 |
| `CHAT_PERMISSION_CONFLICT` | resume 权限域拒绝 | 权限卡 | 「权限决定已变化，请刷新后重新确认」 | 刷新卡后重新确认 |
| `CHAT_ADMISSION_UNKNOWN` | 准入网络/5xx 不可达 | 权限卡/轮末 | 「暂时无法确认准入，决定未提交」 | 重新核对 |
| `CHAT_CREDENTIAL_INVALID` | 云端轮读 401 | 轮末 | 「登录凭证已失效，请重新登录」 | 重新登录 |
| `CHAT_ROUND_TERMINAL` | 云端轮已终态 | 轮末 | 「本轮已结束」 | 收口该轮 |
| `CONNECTOR_DEGRADED` | 部分连接器本轮不可用（仅本轮引入的连接器） | 任务监控面板能力区对应能力之后告警 icon（悬停/聚焦提示） | 对应能力 chip 之后告警 icon，悬停列出「{name}：{reason}」；未引入连接器不投影不提示 | 无（轮次继续） |
| `CHAT_STREAM_SUPERSEDED` | 订阅代际作废 | 不呈现 | — | 不重连、不对账（§11.17.4） |
| `CHAT_SESSION_TITLE_INVALID` | 手动改名不合法 | 改名弹窗 | 「标题需为 1–50 个字符且不能为空」 | 就地修改后重提 |
| `BILLING_*` / `model_provider_error` | 计费拒绝或供应商错误 | 气泡内终态块 | 沿用既有域文案 | 重试／编辑后重发（计费拒绝需先处理余额） |

- **模型不可用统一主文案（2026-12-24 登记）**：模型本身不可用（`MODEL_NOT_READY`、`CUSTOM_MODEL_NOT_FOUND`、`GATEWAY_MODEL_NOT_FOUND`、`GATEWAY_CHANNEL_UNAVAILABLE`）、平台欠费/额度用尽（`BILLING_INSUFFICIENT_CREDIT`、`BILLING_QUOTA_EXCEEDED` 及停止原因 `credit_exhausted`/`quota_exhausted`）、供应商限流/额度不足（供应商错误 `rate_limit`）、模型凭证失效（供应商错误 `authentication`/`permission`、`CUSTOM_MODEL_SECRET_MISSING`、`GATEWAY_TOKEN_INVALID`）四类统一主文案「模型不可用，请尝试切换模型」；归类由 renderer 单一函数（`copy/errors.ts` 的 `modelUnavailableKindOf`）承担，气泡结论行（`providerErrorTitle`/`terminalUserText`）、发送框上方提示条（`terminalNoticeOf`）与发送失败文案（`chatSendMessage`）三处共用；供应商公开原文与业务码仍收在「详情」，计费类保留「查看额度」入口。

- **重试/编辑链路边界**：两入口都走正常发送/编辑端点，不绕过幂等、计费预检、权限确认与附件重验；不得直接重放旧派发记录或复用旧 `client_message_id`。
- **所有 LLM 消息的操作与结束时间（2026-12-18 走查 D4 修订；2026-12-25 官方 loading 能力整改）**：不限定失败消息。成功、失败、取消及历史 LLM 消息均在内容外下方显示 footer；运行态（进行中、等待确认/等待回答/等待名额、断线）footer 行只显示活动指示（点＋阶段文案，位于原复制按钮位置，不另起单独行），不显示复制、结束时间与核对入口；首帧前无可见内容占位经官方 Bubble `loading`＋`loadingRender` 呈现同一活动指示（点＋阶段文案，非纯动画图标），有内容后回到 footer 行内，整条消息任何时刻只有一个活动指示；终态（完成、失败、中断、停止、过期、未获准入）才显示有模型正文时的复制（不复制思考、工具参数或系统错误为模型正文）、核对入口（非最新 unknown 终态「核对」「重新核对」按消息保留）与结束时间，最新可重发终态仍按既有发送/编辑路径经发送框上方提示条给对应操作，历史复制不被禁用。结束时间消费同 reply 的 `terminal_at`（§8.17.1），时间未记录则明示，不以页面时间代填；显示 YYYY-MM-DD HH:mm，与用户消息时间格式同源，悬停可看完整时刻。费用封账时间不是回复结束时间。
- **结束说明与状态归并**：保留实际模型正文；异常无最终正文时由界面呈现明确的系统结束说明（推荐默认；是否追加一次模型总结待确认，见计划 §10，未确认前不得宣称已满足「LLM 最终回复」），已知原因经安全投影、未知原因如实说明。不得伪称模型最终回复、不得自动补调用。工具结果缺失只显示「结果未确认」并停止动画，不伪造中断或成功；早期已恢复工具错误与轮末失败分开。live、快照、历史通过同一事实归并规则落既有 store，不新增第二生命周期；动作与运行指示的界面方向见 client-ui §5。

### 11.17.9 状态推送通道所有权与 IPC

- 主进程是内核状态通道 `GET /v1/chat/sessions/stream` 的**唯一订阅者**；渲染层只消费 `chat:session-status`，不直连内核 SSE。
- IPC 载荷与内核事件同形：`{type: "sessions_snapshot"|"session_status"|"session_title_changed"|"session_removed", ...}`；会话状态条目形状见 §8.17.4。
- 状态通道长驻、账号级、不随焦点切换；断开后由主进程独立重连，不进入聊天页胶囊，也不消耗焦点订阅的自动重连次数（两条独立通道）。连接建立/重连均先发全量快照。
- 渲染层按会话 `status_revision` 单调合并增量、按 `session_id` 移除；`GET /v1/chat/sessions` 的状态种子与状态通道共用同一修订号轴，按每会话取较大值，首帧全量快照重置基线。任务列表不设周期性轮询，列表结构（空间/绑定/会话成员）只在导航、空间变更、删除等显式动作时重取。
- 状态通道与焦点订阅不共用 `stream_id`、代际、定时器、teardown 或缓冲；状态通道不承载消息正文，焦点订阅不更新侧栏状态。账号切换时两者分别 teardown。
- 会话已读位置持久化与 IPC（§8.17.4）：主进程按账号在 `accounts/<key>/session-read.json`（§1.3）保存 `{version: 1, read_positions: {session_id: reply_id}}`，当前账号内存态隔离、切账号重载、登出只清内存；seed/mark/remove 共用同一按账号顺序的提交链：任务执行时基于当前已提交表构造新表，经唯一临时文件＋rename 原子落盘成功才提交内存，失败不改内存并记警告（零正文），杜绝预捕获旧快照覆盖较新记录；`chat:getSessionRead` 等待该提交链后读取，保持首帧种子可见顺序；`markRead` 同值短路仅基于已提交状态，首次种子失败后同位置标记仍需实际落盘成功才确认。首份 `sessions_snapshot` 前无文件或文件损坏即按「首次无文件」以快照内当前位置作已读种子并落盘，`session_removed` 到达时裁剪并落盘。状态流与已读 store 共用同一账号所有权边界（epoch＋account，主进程以自身当前活跃账号为身份权威）：`chat:startSessionStatus(account_id)` 切换时先同步停旧流并作废旧归属，再等待旧写落盘后绑定新账号 store 并启动新流；每次启动 flight 无论成功或放弃结束即清理，不残留阻塞后续挂载；`chat:stopSessionStatus(account_id)` 只停本账号归属，`ok` 表示该账号状态通道已不再运行（本次停止完成，或等待落盘期间账号切换已撤销该通道，均返回 `true`；参数非法、作用域不匹配或停止后同账号又建立新归属返回 `false`）；旧生命周期的事件、后台告知、种子、裁剪与旧读取/写入 IPC 异步返回一律 no-op，get/mark 不自行切换绑定。后台系统通知的 click 回调按创建时归属校验（归属失效时原生通知随归属关闭，平台不支持 close 仍由校验兜底），切账号后点击不打开旧任务。IPC 表面：`chat:getSessionRead(account_id) → {ok, read_positions: Record<string, string>}`（作用域不匹配返回 `{ok:false, read_positions:{}}`）；`chat:markSessionRead(account_id, session_id, reply_id) → {ok}` 标记某会话已读至指定终态轮 `reply_id`，`ok` 仅在落盘确认且仍属当前归属时为 `true`，落盘失败不改内存并返回 `false`。渲染层传账号作用域供主进程校验（非身份权威）；同一账号内本地已确认已读叠加在服务端表之上，迟到整表读取不得回退，每个快照只读取一次；后台完成告知去重键 `(session_id, unread_position)` 不变。

### 11.17.10 错误码登记（会话传输域）

本节为会话传输域错误码唯一登记：

- `CHAT_STREAM_SUPERSEDED`：订阅代际作废（同会话被更大代际顶替，或打开新焦点会话时旧订阅被取消）。非用户可见失败；渲染层按 §11.17.4 清定时器、不重连、不对账、不显示胶囊。载荷见 §11.17.4。
- `chat:close` 的 `not_loaded` / `not_subscribed` / `cancelled` 是**返回语义**而非错误码：均表示正常收口，渲染层不得转为失败提示或重连。

### 11.17.11 草稿受理、导航与焦点的单一入口

- **目标顺序**：用户仍在原发送草稿时，accepted 会话身份 → 在现有 ChatWorkspace/useActiveChat 中完成 owner/会话/路由的同一逻辑转换并保留原 store → 异步读快照与按游标挂订阅。导航不依赖快照、建流或首帧成功。用户已主动切走则只登记该发送结果，不抢回焦点。
- **所有权**：路由表达用户选中的视图；会话 hook 唯一拥有该视图的消息与提交上下文；main 唯一拥有订阅。草稿内部升级不是用户新建任务操作。删除「activeSession 变化且 URL 暂为 /chat 即自动 reset」的反向驱动；清空只由明确新建/删除/账号切换等现有命令触发。复用既有焦点纪元与代际校验，不增迁移锁/布尔标记掩盖双向驱动。
- **成功/失败**：accepted 不等于回复完成；后续快照/订阅失败只影响连接态，停留正确会话并保留已发消息。unknown 发送保持原意图供核对，不导航到猜测的会话、不自动重发。旧 owner/旧纪元异步返回不得清新消息或复活草稿。
- **验收**：隔离集成场景故意延迟快照和订阅，受理返回后路由与任务选择已一致、消息仍在；点击新任务和切会话仍可正常清场。日志只能说明受理到首次可见建流的间隔，不能代替 DOM 导航时刻或证明网络阻塞原因；不设未经量测的毫秒性能承诺。

### 11.17.12 附属订阅（官方团队机制内非 Leader 会话，2026-12-12 登记；2026-12-18 回写落地细节）

> 来源：需求 US-CLI-100、[ADR-024](../architecture.md)、§8.18。落地：独立模块 `uwork-client/frontend/src/main/chat-attached-subscriptions.ts`（`createAttachedSubscriptions`／`parseTeamDetail`），装配于 `chat.ts`，渲染层桥见 `src/preload/index.ts`。

- **定位**：附属订阅是主进程为官方团队机制内非 Leader 会话（子 Agent 与成员会话）额外建立的**只读展示订阅**，与焦点订阅分属两套生命周期；焦点订阅的唯一性约束（§11.17.1 `activeGlobal`、§11.17.2 寿命）不变，附属订阅是其显式例外。
- **不参与项**：不计入 `activeGlobal`；不参与 attach 缓冲与 `chat:attachReady`；不参与代际顶替、`CHAT_STREAM_SUPERSEDED`、断线胶囊与自动重连；不写 `cursorBySession` 的焦点游标语义；不触发快照对账。实现上独立小模块绝不调用 `chatSubscriptionRegistry.open()`，不改注册表/缓冲/代际/游标任何状态。
- **所有权与建立**：归属同时绑定账号所有权代际与当前焦点 Leader 会话的焦点代际（主进程焦点 `stream_id`）。主进程 chat 域以请求开始时的账号代际为每个焦点订阅、附属订阅与 IPC 面绑定所有权：鉴权生命周期（登录/恢复/登出）经 `auth.ts` 只读监听在活跃账号变化时主动通知 chat，立即递增代际并撤销焦点订阅、附属订阅、状态通道与游标（不等待下一次 chat IPC 的 `syncAccount()`）；每个 await 之后、发出/返回数据之前复核归属，过期即丢弃（不返回旧账号数据，`chat:team` 同口径）。触发点＝焦点会话建立（焦点流激活后）与收到该焦点流投影的 `CUSTOM:chat_team_updated`；读 `GET /v1/chat/{session_id}/team`（§8.14，main 经 `parseTeamDetail` 白名单投影）后按成员 `session_id` 增删订阅（Leader 会话本身不建订阅）；成员事件复用 `kernelFetch`、`parseEventStream`、`projectRendererEvent`，每成员独立 `ProjectionState`。迟到团队详情响应按请求序号、账号代际与焦点代际校验、成员流事件与迟到成员种子响应按条目身份、账号代际与焦点代际校验，已变更一律丢弃，不串到新会话。
- **成员种子与游标续订**：官方成员会话事件流不带 `after` 只回放当前运行 replay log（checkpoint 后裁剪），已结束轮只存在于持久化消息里；因此每个成员建立时先经 `kernelFetch` 读官方 `GET /sessions/{member}/messages?agent_id={member_agent}&limit=200`（官方经内核 ASGI 票据通道可达；归属校验按 `(user_id, agent_id, session_id)` 存储归属，`source='team'` worker 记录同属当前账号可通过），用 `projectHistoryForRenderer` 安全投影后经同一 `chat:subagent-event` 通道先发初始种子信封 `CUSTOM:chat_subagent_history`（`messages` 与 `has_more`），再以种子返回的 `event_cursor` 作为 `after` 打开成员流（游标为空则不带 `after`）。流建立后先缓冲成员事件直至确认订阅已生效（收到首个成员流事件即证官方已订阅并进入 replay/live），再重读一次 messages 对 checkpoint：若 `event_cursor` 相对初始种子已推进（官方轮末落库并裁剪 replay log，初始种子缺已完成回复），以新种子再发一次历史种子替换展示，并丢弃已缓冲事件中 `reply_id` 已含于新种子消息集合的事件（去重）；未推进则直接释放缓冲；对账重读失败（瞬时）不拆健康的成员订阅，按原种子降级继续并释放缓冲。无论是否推进，所有种子信封先于实时事件投出（不重复、不漏）；无事件不触发对账（checkpoint 推进必留下边界事件可重放）。只送最新一页、`has_more` 如实透出、不自建分页循环。内核 `GET /v1/chat/{id}/snapshot` 不能用于成员种子：其 `locate_session` 遍历 `/agent/` 列表，官方隐藏 `source='team'` worker agent，对子 Agent 会话会 404（不改内核快照、不新增 worker 支持）。
- **撤销**：账号变化（登录/恢复/登出/切账号）、焦点代际被顶替（新焦点打开）、显式 `chat:close`、`cancelAll`、窗口销毁或焦点订阅意外终止时全量撤销，上游连接 abort，撤销后不残留条目、缓冲区与投影状态。
- **投影与 IPC**：事件经新 IPC 通道 `chat:subagent-event` 投给渲染层，信封 `{leader_session_id, session_id, event}`；`event` 经与主会话同一套安全白名单投影（原始工具输入/结果不外发）；工具输入无法解析时摘要回落为「标题（参数无法解析）」类脱敏口径而不含原文，`request_digest` 一律为 SHA-256(UTF-8 原文) 十六进制（不重新序列化、不带原文或前缀，合法 JSON 结果不变；快照与 live 同规则）。preload 暴露 `chat.onSubagentEvent`（订阅）与 `chat.team`（`GET /v1/chat/{session_id}/team` 代理，`team:null` 或安全团队形状）。渲染层按会话分桶在右栏「子 Agent」标签内展示，不混入主会话过程区。
- **失败面**：附属订阅建立失败（种子读取 fetch 异常/非 2xx/缺 `messages`/非法 JSON/种子投影抛错（含畸形消息如 `messages:[null]`）、成员流建立 fetch 异常/非 2xx/响应无 body）或成员流意外结束（含成员流解析错误）只向该成员信封发 `CUSTOM:chat_subagent_unavailable`（界面显示「子 Agent 详情暂不可用」）并移除该成员条目（通知发送失败也必须执行清理，允许下次重建）；不抛错、不得转为焦点会话的断线状态、不得阻断发送与主会话订阅、不伪造执行状态、不自动重连；下次 `team_updated` 或重新进入会话（新焦点建立）时重建。

---

## 11.18 设备基础设置域（US-CLI-52/55/56/57/201/202/203/204；2026-12 基础设置补齐轮）

> 本节是客户端基础设置（通用／存储／快捷键／通知／本地数据）唯一登记处：键域、IPC 通道、状态与错误语义、默认值与生效范围。需求真源见 [client/settings.md](../../specs/client/settings.md)、[client/infra.md](../../specs/client/infra.md)、[client/billing.md](../../specs/client/billing.md)；目录真源见 §1.3。

### 11.18.1 设备设置载体与写入规则

- **载体唯一**：`settings.device.json`（schema v2，§1.3）。不新建第二份设置文件、不加配置镜像与第二同步端点。已退役键域（`migration`）不再读写，不转换历史记录。
- **键域表**（新增域均为可选；缺失按故事默认值初始化）：

| 键域 | 字段与值域 | 默认 | 消费者与生效 |
|---|---|---|---|
| `tray` | `close_action: "background"｜"quit"`；`close_hint_seen: boolean` | `background` / `false` | 主进程窗口生命周期；即时 |
| `storage` | `default_base_path: string`（主进程选取、规范化并校验后的绝对目录） | OS 文档目录下的 `UWork` | 内核每次新任务绑定只读；无需重启 |
| `shortcuts` | `overrides: Record<commandId, string｜null>`（`null`＝禁用该键位）；`send_mode: "enter"｜"modifier_enter"` | 空表 / `enter` | 主窗口命令与 Sender；保存成功后即时 |
| `notifications` | `enabled: boolean`；`enabled_types: NotificationType[]`；`dnd_window: {start:"HH:mm", end:"HH:mm"}｜null` | `true` / 全类型 / `null` | 主进程每次投递读取当前成功值 |
| `chat` | `expand_running_detail: boolean`（执行时自动展开当前步骤详情） | `false` | 渲染层会话过程组；设置页通用→对话，保存后即时生效 |
| `automation` | `keep_awake: boolean`（保持本机唤醒：定时任务页开关，阻止系统自动休眠，避免错过计划） | `true` | 主进程持 `powerSaveBlocker`（`prevent-app-suspension`），保存后即时；关闭或退出释放（§11.5） |
| `appearance`／`composer`／`auth`／`sidebar` | 见 §3.11.1 与 §11.1 既有登记 | — | 保持 |

- **写入规则**：主进程串行执行「读当前值 → 校验最终值 → 写同目录临时文件 → 原子替换 → 发布成功值」。同一配置域按字段合并，不用页面旧副本整包覆盖其他键域；写失败不更新运行值、不宣布生效。
- **初始化唯一入口**：`KernelSupervisor` 的启动前公共入口（覆盖引导、登录恢复、账号与冒烟 spawn）。**只有文件确实缺失才初始化**；文件存在但损坏时保留原件并给出恢复选择，不吞掉已保存的存储目录。初始化结果与「默认目录可执行」分开：设置/登录/既有任务读取仍可用；无主根的新任务在创建前因未确认目录而拒绝，不把非执行读取全局抛错。
- **开机启动不是设置键**：系统登录项以 `app.getLoginItemSettings()` 实际状态为唯一权威，不在设备文件保存第二份布尔值。修改＝校验 → `app.setLoginItemSettings()` → 重读实际状态；正式版 macOS 处理 `requires-approval`，Windows 区分实际启动批准状态。**开发态（未打包）禁止注册真实启动项**，桥接层同样拒写。

### 11.18.2 IPC 通道登记（主进程 ↔ 渲染层，白名单）

| 通道 | 方向 | 参数 | 返回与失败语义 |
|---|---|---|---|
| `automation:getKeepAwake` | 读 | 无 | `{keep_awake:boolean}`（默认 true） |
| `automation:setKeepAwake` | 写 | `enabled: boolean` | `{keep_awake:boolean}`；非布尔值拒写并回抛 |
| `settings:getChatDisplay` | 读 | 无 | `{expand_running_detail:boolean}`（默认 false） |
| `settings:setChatDisplay` | 写 | `{expand_running_detail:boolean}` | `{expand_running_detail:boolean}`；非布尔值拒写并回抛 |
| `settings:getGeneral` | 读 | 无 | `{close_action, close_hint_seen, open_at_login:{enabled,supported,requires_approval}, app_version}` |
| `settings:setCloseAction` | 写 | `action` | `{close_action}`；非法值拒写并回抛 |
| `settings:setOpenAtLogin` | 写 | `enabled` | `{open_at_login:{enabled,supported,requires_approval}}`；开发态返回「不支持」 |
| `settings:getStorage` | 读 | 无 | `{default_base_path, is_default, application_data_path, data_root}` |
| `settings:chooseDefaultDirectory` | 写 | 无 | `{path｜null, canceled}`；选择器只在主进程，渲染层不得提交任意目录 |
| `settings:resetDefaultDirectory` | 写 | 无 | `{default_base_path, is_default}` |
| `settings:openDirectory` | 写 | `kind: "application"｜"default"` | `{opened:boolean, path}`；`kind` 越界拒写 |
| `settings:getShortcuts` | 读 | 无 | `{commands:[{id,label,scope,default_keys,keys,enabled}], send_mode}` |
| `settings:setShortcuts` | 写 | `{overrides, send_mode}` | `{commands, send_mode}`；未知命令 ID／保留键／键位冲突拒写并回抛原因 |
| `settings:getNotifications` | 读 | 无 | `{enabled, enabled_types, dnd_window, supported}`；不伪造系统权限状态 |
| `settings:setNotifications` | 写 | `{enabled, enabled_types, dnd_window}` | `{enabled, enabled_types, dnd_window}` |
| `settings:testNotification` | 写 | 无 | `{delivered:boolean, error?:string}`；受同一开关与免打扰约束，不绕过 |
| `settings:getLocalData` | 读 | 无 | `{categories:[{kind,label,bytes,files,clearable,skipped,reason}], account:{account_id, active}}` |
| `settings:clearLocalData` | 写 | `{kind, confirmed}` | `{kind, cleared_bytes, cleared_files, skipped, failed}`；`kind` 仅 `cache｜temporary｜history_logs｜account` |
| `settings:getLocalDataClear` | 读 | 无 | `{operation_id, account_id, categories, phase, status}｜null`（仅登录前恢复面读取） |
| `settings:continueLocalDataClear` | 写 | `{operation_id}` | 同上；只接受记录中的操作 ID |
| `settings:stopLocalDataClear` | 写 | `{operation_id, confirmed}` | `{status:"stopped", remaining}`；停止态持久化并阻断自动恢复 |
| `attachments:download` | 写 | `attachmentId` | `{saved:boolean, path｜null, canceled, detail?}`；经 `system_open` 单次授权解析原件后由主进程保存对话框写盘（§11.7 统一工具组；2026-12-25 实施回写） |
| `attachments:copyPath` | 写 | `attachmentId` | `{ok:true}`；复用 `system_open` 单次授权解析 exact path 后写系统剪贴板，路径不出 main（2026-12-28 工作区打开方式补） |
| `attachments:openInTerminal` | 写 | `attachmentId` | `{ok:true}`；复用 `system_open` 单次授权解析 exact path 后在该文件所在目录拉起系统终端，路径不出 main（2026-12-28 工作区打开方式补） |
| `kb:update` | 写 | `{kb_id, name?}` | `{kb_id,name,description,created_at}`；空名 422、库不存在 404；2026-12-25 起不接受 `description`（简介由内核自动维护，US-CLI-208） |
| `kb:createReadiness` | 读 | 无 | `{ready:boolean}`；主进程调内核 `GET /v1/model-defaults` 后只保留账号级向量模型可用性布尔，不向渲染层透出模型标识、来源、维度与配置版本（2026-12-24） |
| `kb:removeDoc` | 写 | `{kb_id, doc_id}` | `{doc_id}`；文档不存在回抛 `KB_DOC_NOT_FOUND` |
| `kb:docText` | 读 | `{kb_id, doc_id}` | `{text, text_size}`；无文本视图回抛 `KB_DOC_TEXT_UNAVAILABLE` |
| `kb:retryDoc` | 写 | `{kb_id, doc_id}` | `{doc_id, state}`（`doc_id` 为重传后的新标识）；源文件不可用回抛 `KB_DOC_RETRY_UNSUPPORTED` |
| `kb:supportedTypes` | 读 | 无 | `{media_types, extensions}` |
| `kb:download` | 写 | `{kb_id, doc_id}` | `{saved:boolean, path｜null, canceled}`；保存对话框只在主进程，渲染层不得提交任意路径 |
| `kb:previewDoc` | 写 | `{kb_id, doc_id}` | `{url, expires_at}`；签发 `uwork-preview://kb/...` 受限预览会话（§11.7；2026-12-25 统一通道，原 `uwork-kb-doc` 删除） |
| `kb:openDocExternally` | 写 | `{kb_id, doc_id}` | 取原件并交系统默认应用打开（原件按原文件名落临时副本；2026-12-25） |
| `kb:listSpaces` | 读 | `{kb_id}` | `{spaces:[{space_id,name}]}`；库已绑定的工作空间清单（2026-12-25，US-CLI-206） |
| `workspace:listKbs` | 读 | `{space_id}` | `{kbs:[{kb_id,name,doc_count}]}`；空间绑定的知识库清单（2026-12-25） |
| `workspace:bindKb` | 写 | `{space_id, kb_id}` | 绑定（多对多；重复绑定幂等；按会话默认空间回抛 `SPACE_KB_DEFAULT_SPACE_FORBIDDEN`、库不存在回抛 `SPACE_KB_NOT_FOUND`） |
| `workspace:unbindKb` | 写 | `{space_id, kb_id}` | 解绑（幂等） |
| `chat:listKbs` | 读 | `{session_id}` | `{kb_ids:[...]}`；会话显式挂接的知识库清单（2026-12-25） |
| `chat:setKbs` | 写 | `{session_id, kb_ids}` | 整体设置会话挂接（写官方会话配置字段；库不存在回抛 `SESSION_KB_NOT_FOUND`） |

- 错误语义统一用既有 IPC 错误体（`detail` 文本）；**不新增平行错误码体系**。渲染层不得自行判定系统状态，主进程返回值是唯一依据。
- 个人偏好为账号级功能而非设备设置，不经 `settings.device.json`；其 IPC 通道 `personalPreference:get`／`personalPreference:save` 见 §11.19（2026-12-26，US-CLI-210）。
- 账号清除面**不接受**任意路径、其他 `account_id` 或账号选择：账号从主进程捕获的活跃所有权取得。
- 渲染层不再消费 `modelDefaults:get`（知识库建库可用性改走 `kb:createReadiness` 布尔，2026-12-24）；该通道与 preload `uwork.modelDefaults` 随实现阶段删除、不留双轨，内核 `GET /v1/model-defaults` 保留为 API 面只读投影（US-CLI-107）。

### 11.18.3 快捷键命令注册表（唯一生效表）

- 命令 ID 与清单由一处注册表登记（`src/shared/basic-settings.ts`，主进程与渲染层共用）：

| 命令 ID | 默认键 | 作用域 |
|---|---|---|
| `settings.open` | `Mod+,` | 全局 |
| `navigation.back` | `Mod+[`（macOS）／`Alt+Left`（Windows/Linux） | 全局 |
| `navigation.forward` | `Mod+]`（macOS）／`Alt+Right`（Windows/Linux） | 全局 |
| `navigation.next` | `Ctrl+Tab` | 全局（按主导航顺序循环：专家→扩展能力→知识库） |
| `navigation.goto.1`～`navigation.goto.3` | `Ctrl+1`～`Ctrl+3` | 全局（直达专家／扩展能力／知识库） |
| `sidebar.toggle` | `Mod+B` | 全局 |
| `task.new` | `Mod+N` | 全局 |
| `composer.focus` | `Mod+L` | 全局 |
| `model.picker` | `Mod+I` | 全局（当前任务输入区打开模型菜单） |
| `workspace.toggle` | `Mod+Shift+B` | 全局（仅任务页可执行） |
| `workspace.home` | `Mod+Alt+E` | 全局（仅任务页；打开工作区文件 tab 并展开工作面） |
| `workspace.browser` | `Mod+Alt+T` | 全局（仅任务页；打开内置浏览器并展开工作面） |
| `workspace.fullscreen` | `Mod+Alt+F` | 全局（仅任务页；工作面全屏切换，未展开时先展开并全屏） |
| `task.select.1`～`task.select.9` | `Alt+1`～`Alt+9` | 全局（按当前可见任务列表选择） |
| `file.save` | `Mod+S` | 编辑器作用域（Monaco 公开 `addAction`） |

- **键串规范**：`Mod` 按实际 OS 解析（macOS＝Command，其余＝Control）；注册表可声明 macOS 专属默认键（`macDefaultKeys`，如返回/前进），未声明时两平台共用 `defaultKeys`；修饰键大小写不敏感且按固定顺序归一；`Mod+Shift+K` 形式，逗号分隔不支持。
- **主键匹配**：主键优先按物理键位 `code` 归一（字母/数字/标点/空格/方向键），规避 macOS Option 组合的字符变换（`Option+1`→`¡`、`Option+E`→死键）与 Shift 符号变换；无 `code` 时回落 `event.key`；改键录入按同一规则记录。
- **展示口径**：快捷键页键帽、侧栏提示、发送方式选项与冲突提示按当前 OS 渲染——macOS 用 `⌘`/`⌃`/`⌥`/`⇧`（`Mod`＝`⌘`），Windows/Linux 用 `Ctrl`/`Alt`/`Shift`（`Mod`＝`Ctrl`），两平台方向键统一用 `←`/`→`/`↑`/`↓`；`Meta` 等录入别名归一后展示与默认键一致。
- **保留键**：原生退出/关闭、标准编辑组合（复制/粘贴/剪切/撤销/重做/全选/查找）与输入法控制键列为保留，不在执行时临时猜冲突。
- **冲突判定**：保存、单项恢复、全部恢复均构造**完整最终生效表**再检查冲突，不只比较本次 override。
- **执行规则**：主文档只有一处命令分发；匹配 exact 修饰键、`defaultPrevented`、组字（IME composing）、`repeat` 与当前焦点；新建/设置/聚焦可在普通输入框执行，Modal/候选/富文本先处理自身键。命令不可执行时不抢按键，不用捕获阶段阻断后再异步判定。
- **编辑器与内嵌视图**：Monaco 文件保存用公开 `addAction` 注册并按激活文件条件执行，重配时 dispose 原 action；旧全局保存监听删除。浏览器 WebView 与只读预览 iframe 不转发应用导航键，不增跨帧任意键盘/JS 桥。
- **发送方式**：只作用于 Sender 的 Enter 逻辑（`send_mode`）；保留 IME、能力候选、附件与等待状态优先级，不新增第二个提交函数。

### 11.18.4 通知生产事实、投递与去重

- **通知类型**：`task_completed`、`task_failed`、`capability_update`、`expert_changed`、`billing`（`billing` 覆盖积分/套餐到期与归零）。
- **生产事实唯一**：任务完成/失败＝会话状态流真实终态；能力安装/更新＝能力操作终态；应用更新＝既有更新检查/下载结果；专家定义变更＝本机安装列表版本检查结果；积分/套餐到期与归零＝扩展余额与当前订阅的真实余额/日期；续费失败与价格变更＝订阅状态与生效版本。**前台仍给业务反馈，关闭/免打扰时不投递且不建补发队列**。
- **窗口可见性事实**：只有窗口可见、聚焦且正在显示该会话才抑制通知；隐藏/最小化/失焦的当前会话不得被 `activeSessionId` 误当已查看。通知抑制与自动已读使用同一判据。
- **投递过滤**：配置关闭或免打扰命中时段＝不投递（记录已处理而不发送）；类型不在 `enabled_types` 内＝不投递。免打扰时段为 `HH:mm` 半开区间 `[start, end)`，跨午夜按 `start > end` 处理；时区取本机当前时区。
- **去重**：非会话事件键（事件类型＋对象 ID＋版本或日期窗）持久化于账号 `notification-state.json`；只存事件键/版本/日期窗，不存标题、正文或凭据。启动首次快照只建变更基线，不把已到期窗口中的当前提醒当新事件重投。关闭/免打扰期间记录已处理而不发送，重新打开不补历史。状态写失败不伪称已投递，但业务状态与读取不失败。
- **观察器**：一个主进程账号元数据观察器，登录完成后启动、切号/退出/清除前停止；只读检查周期固定 60 秒（不开放配置），单飞请求防重叠，离线不快速重试；不建各类型独立定时器，不做自动同步或模型调用。
- **系统权限**：`Notification.isSupported()` 只表示支持性，不等于已授权；界面显示真实支持性与最近测试结果，未获官方权限时明确提示需在系统设置确认，不接受渲染层任意 URL。

### 11.18.5 存储与新任务默认根

- **默认任务目录**：设备级，缺省＝OS 文档目录下的 `UWork` 子目录；新任务在其下按 `account_id/space_id` 隔离。
- **改动只影响之后创建的任务**：既有任务 `execution_root` 快照不改，不搬移、复制或删除旧工作文件，不重建已有空间，不改模型/记忆/知识库配置。
- **内核只读**：内核每次新绑定只读同一成功配置文件；无主文件夹的新绑定使用 `base/account_id/space_id`，校验后 `mkdir`；失败不创建官方会话。旧根快照恢复逻辑不改。
- **路径安全**：双端覆盖真实路径、系统子目录与挂载卷。Windows 卷类型取官方 `GetDriveTypeW`（UNC 先识别；未知不伪称固定盘；`FIXED` 也不保证非 USB）；macOS 挂载卷保守确认；系统目录树不是仅字符串相等。目标尚未创建时按最近已存在祖先判定归属（用户自有且非全局可写父目录下的新目录如 `~/Documents/UWork` 放行，`/System/新目录` 仍按 `/System` 拒绝）；默认目录解析与空间文件夹绑定共用同一判定（`space/folders.py`），不放宽系统目录拦截。保存预检与执行时复验各负其责，不增第二授权策略。
- **主根失效、默认根不可用明确失败**，不回落临时目录或旧内部目录；读取失败不丢已选位置。

### 11.18.6 本地数据清理矩阵与占用入口

| 类别 | 清理行为 | 永不误清 |
|---|---|---|
| 可重建缓存 | 本产品专用下载/导入/更新目录中已结束且无引用文件 | 用户 `browser-downloads`、已确认更新包、活动 staging、未知目录 |
| 临时文件 | 持久安装记录已终态、无恢复引用的 staging；主进程自产已释放暂存 | 当前内核握手、实例锁、活动/待恢复操作路径 |
| 历史日志 | 已关闭滚动历史 `main/kernel` 日志 | `main.log`、`kernel.log`、`kernel-exit.log`、`crash` 与未知文件 |
| 当前账号库 | 关闭写者后清 `engine.db`/`platform.db` 及各自 `-wal`/`-shm`、`session-read.json`、`personal-preference.json` 及 `.personal-preference.json.*.tmp` 临时文件 | 其他账号库、设备 `install.db`、设备身份 |
| 当前账号内部目录 | 账号 `memory`/`knowledge_bases`/私有 `capabilities`/派生 `skills`，`agents/<id>` 内 `data/skills/sessions/.mcp` 内部状态 | 工作文件、`agents` 根未知用户文件、其他账号目录 |
| 当前账号凭据 | Electron `userData` 下 `auth-session.enc`、`gateway-tokens/<id>.enc`、`connector-secrets/<id>.enc`、`custom-model-keys/<id>.enc` 及自产暂存（**数据根外唯一例外**） | 其他账号密文、OS `safeStorage` 主密钥、设备私钥、任意根外路径 |
| 当前账号内存与映射 | 先失效 epoch，停止/等待凭据推送、已读写队列与查询；清草稿/附件授权/状态订阅、本账号 composer 映射 | 设备全局外观/快捷键/通知/关闭/存储设置、共享能力 |
| 工作文件与云端 | 全部保留 | 外部/默认根、旧 `spaces` 工作文件；云端账号/订单/积分/组织/审计 |

- **占用单一入口**：`local-data.ts` 管理主进程自产文件的占用；下载/导入/更新在创建/打开文件前登记，`finally` 关闭后释放；清理取同一排他入口（不得先扫描后放任新写者进入）。内核提供票据保护的 `GET /v1/local-data/state`（运行/等待/封账、KB 后台作业、持久安装/恢复占用）；清理与安装/恢复读取同一记录，不以 mtime、后缀或界面忙态猜空闲。未知占用只跳过并说明。
- **账号清除顺序**：① 捕获不可变账号与 epoch，进入数据操作边界，拒绝新登录/切号/相关写入，核验所有打开文件未保存状态；内核 `POST /v1/local-data/quiesce` 在既有变更锁与准入入口下确认无在途并封账，busy/unknown 返回具体阻塞且不停止现有任务。② 原子写 `local-data-clear.json`，只含操作 ID、账号 ID、固定类别与阶段；先使自动恢复与晚到写入无效并清持久登录会话，再取消/等待该账号凭据推送与已读写队列。③ 停完账号内核并确认进程、数据库与 KB 句柄关闭；按白名单清理。④ 更新剩余类别；全部成功后去掉本账号 composer 映射、通知去重状态与操作记录，回登录页。⑤ 启动/恢复/手动登录都检查清除记录；未完成时不启动原账号，提供继续清除或停止并保留剩余；停止态持久化并阻断自动恢复直到用户主动重新认证；损坏记录阻止该恢复并给指引，不使普通设置读取全局失败。
- **统计**：按固定根与 `lstat`（不跟随符号链接），主线程不递归大目录；类别由登记清单决定，不因物理位于 `cache` 就判定用户文件可删。
- **结果语义**：返回已清理大小/文件数、跳过数与失败数；部分失败不提示全部成功；不清 Cookie、登录会话、网关令牌或浏览器用户数据（仅当前账号已登记密文按上表清除）。

### 11.18.7 内核本地端点登记（本轮新增）

| 端点 | 方法 | 入参 | 返回与语义 |
|---|---|---|---|
| `/v1/local-data/state` | GET | 无（票据保护） | `{running, waiting, sealed, kb_jobs:[], installs:[], unknown_occupancy:[]}`：运行/等待/封账状态、KB 后台作业、持久安装/恢复占用；清理与安装/恢复读同一记录 |
| `/v1/local-data/quiesce` | POST | 无（票据保护） | `{ok, blockers:[{kind, detail}]}`：在既有变更锁与准入入口下确认无在途并封账；`busy`/`unknown` 返回具体阻塞，**不停止现有任务** |
| `/v1/chat/sessions/lookup` | POST | `{session_ids:[...]}`（本页去重，上限 100） | `{sessions:[{session_id, agent_id, title}]}`：本机票据与当前账号校验，只回存在项；不读文件、不对云上传、不拉全量侧栏 |

> 知识库域端点（含 2026-12-24 新增的库 PATCH、文档清单用户可见投影、单文档删除、原件流、文本视图、失败重试与支持类型清单）以 §8.13 为唯一登记处，本节不重复登记。

---

## 11.19 账号级个人偏好（US-CLI-210，2026-12-26）

> 本节是账号级个人偏好唯一登记处：定位与边界、载体与 schema、路径、原子写、内核端点与错误码、主进程 IPC、设置页入口、注入与优先级、生命周期与隐私。需求真源见 [client/settings.md](../../specs/client/settings.md)（US-CLI-210）；目录真源见 §1.3；提示词分层见 §4.12；界面规格见 [client-ui.md](../client-ui.md) §5「个人偏好页」。

### 11.19.1 定位与边界

- 个人偏好是**账号级、本机当前账号、用户手写、默认常驻**的显式偏好层：承载回答语言/语气/格式、角色与领域背景、跨空间通用约定与常用术语称呼；只影响风格、背景与通用协作默认，不构成安全、权限或计费策略。
- **不是记忆**：不进入任何记忆库、记忆页、记忆分类、ReMe 写回/整理/检索或辅助轮；记忆页「对话约定/空间约定」（`digest/personal`）不自动升级为个人偏好，也不从记忆自动搬运。**不是云同步设置**：不参与 `system_preference_cache`，不写云端持久存储与审计。**不是设备设置**：不经 `settings.device.json`（§11.18.1）。
- MVP 仅手写：不做自动提取、模型改写/摘要/压缩、模板库、版本历史、多套画像、导入导出或云同步；「从某条记忆显式设为个人偏好」后置为显式单条确认动作（本期不实现）。

### 11.19.2 载体、schema 与原子写

- **路径**：`accounts/<account_key>/personal-preference.json`（§1.3；路径常量由生成物 `runtime_paths.account_personal_preference_file(account_id)`／`paths.ts` 生成，禁止手拼）。所有者进程＝内核；主进程只经 IPC 代理读取/保存与本地数据清除，不缓存正文。
- **schema v1**：`{version:1, enabled:boolean, content:string, updated_at:string}`，`updated_at` 为 UTC ISO8601（保存成功时由内核生成）；无文件＝默认态 `{version:1, enabled:true, content:"", updated_at:null}`，读取不惰性创建文件，首次保存才落盘。未来结构升级显式处理，不静默兼容未知版本。
- **校验**：`enabled` 严格布尔；`content` 为字符串、允许空串；换行 `\r\n`/`\r` 统一为 `\n`；禁止 NUL 等控制字符（允许 `\n`、`\t`）；按 Unicode 码点计数（Python `len()` 与前端 `Array.from` 同口径），**上限 2000 码点**（固定产品常量，不开放配置面）；超限拒绝（422）并拒绝落盘，不静默截断；保存不改写正文（仅换行归一），注入时仅 `strip()` 首尾空白。
- **原子写**：同目录临时文件 `.personal-preference.json.<随机>.tmp` → flush/fsync → `os.replace` 原子替换；失败清理临时文件并保持旧文件完整；并发不共用固定临时名。主进程清除当前账号本地数据时一并清理 `.personal-preference.json.*.tmp`。
- **损坏与失败**：文件损坏、`version != 1`、字段类型错或内容超限（手工篡改）→ 读取显式失败（`PERSONAL_PREFERENCE_CORRUPT`，500）；IO 读取失败 `PERSONAL_PREFERENCE_READ_FAILED`（503）；注入路径 fail-safe 跳过本段并记录零正文告警（不阻断对话、不注入半截内容）；写盘失败 `PERSONAL_PREFERENCE_WRITE_FAILED`（503）且旧文件保留。设置页读取失败显示错误与重试，绝不当空内容预填（防止保存覆盖损坏文件）。

### 11.19.3 内核本地端点与错误码（本节唯一登记）

| 方法 | 路径 | 入参/返回 | 错误 |
|---|---|---|---|
| GET | `/v1/personal-preference` | 无；返回 `{enabled:boolean, content:string, max_chars:2000, updated_at:string|null}`；无文件返回默认视图（`enabled:true, content:"", updated_at:null`） | 500 `PERSONAL_PREFERENCE_CORRUPT`；503 `PERSONAL_PREFERENCE_READ_FAILED` |
| PUT | `/v1/personal-preference` | 严格载荷 `{enabled:boolean, content:string}`（`extra=forbid`；缺字段/多字段/非严格类型/超 2000 码点/控制字符 → 422）；成功返回同 GET 视图（`updated_at` 更新） | 422 `PERSONAL_PREFERENCE_INVALID`；503 `PERSONAL_PREFERENCE_WRITE_FAILED` |

- 端点仅账号运行时注册（引导态无该端点），复用内核票据门；响应不暴露物理路径；错误 detail 为 `{code, message}`（可读 message 不回显正文）。
- 错误码：`PERSONAL_PREFERENCE_INVALID`（422，载荷/内容校验失败）；`PERSONAL_PREFERENCE_CORRUPT`（500，存储损坏/版本不符/超限）；`PERSONAL_PREFERENCE_READ_FAILED`（503，读盘 IO 失败）；`PERSONAL_PREFERENCE_WRITE_FAILED`（503，写盘失败、旧值保留）。

### 11.19.4 主进程 IPC 与渲染层页面

| 通道 | 方向 | 参数 | 返回与失败语义 |
|---|---|---|---|
| `personalPreference:get` | 读 | 无 | 代理内核 `GET /v1/personal-preference`，返回 `{status, body}`；无活跃账号 401、内核不可达 503；不缓存正文 |
| `personalPreference:save` | 写 | `{enabled:boolean, content:string}` | 代理内核 `PUT /v1/personal-preference`（票据绑定活跃账号），返回 `{status, body}`；载荷/写失败透传内核错误；不误用 POST |

- 主进程按活跃账号取内核票据（`x-uwork-kernel-ticket`），不按邮箱选择目录、不在主进程保存正文；渲染层查询键含 `accountId`，切账号不残留；preload 白名单桥 `uwork.personalPreference.{get,save}`。
- 设置中心「功能」组独立页「个人偏好」，置于「记忆」之前，路由 `/settings/personal-preference`（`id=personal-preference`，图标 `UserOutlined`）；页面结构、状态与文案见 [client-ui.md](../client-ui.md) §5「个人偏好页」。显式保存 `{enabled, content}` 全量提交，保存成功下一轮对话生效；读取失败不显示空表单；清空二次确认后以空内容保存并保留启用位。

### 11.19.5 注入、覆盖范围与优先级

- **注入点**：官方 `on_system_prompt` 扩展点，由 `PromptLayeringMiddleware` 在 L1 persona 之后、基础/空间提示与 L2 之前输出「账号个人偏好层」（`account_preference`）；固定包装＋`<personal_preference>` 正文（不注入 `updated_at` 等易变字段）；禁用、空串或全空白不输出偏好段（无空标题）。
- **每 run 快照**：`build_prompt_layering_factory(preference_of=...)` 在每次 run 的 Agent 装配调用一次 `preference_of()` 并把结果传入 `PromptLayeringMiddleware`；同轮内多次模型调用复用同一快照，保存后下一轮生效；读取/解析失败返回 `None`，仅记零正文告警，不阻断对话。
- **覆盖范围**：默认对话（`kind=default`）、自定义工作空间（`kind=normal`）、组织空间（所有空间统一注入，不按 `owner_type` 过滤）、专家会话、团队子 Agent/worker（同一装配路径）；**不注入**辅助轮（ReMe 整理/索引、知识库摘要/简介等）与 ReMe 记忆检索/写入。空间 `AGENTS.md` 经 `SpacePolicyMiddleware` 在偏好段之后追加（更具体优先）；未来专家人设接入须位于 L1 persona 层（偏好段之前），不得以后置中间件倒置优先级。
- **优先级（高→低）**：L0 第一方纪律/安全与平台约束（固定，不可覆盖）> 本轮用户明确要求（仅风格/格式且不越 L0）> 专家角色/空间约定（AGENTS.md）> 账号个人偏好 > 默认工作台人设的通用默认；记忆检索命中/知识库命中仅为参考信息，不是常驻指令。
- **软提示≠硬约束**：偏好文本试图覆盖 L0 时由 L0 与包装声明兜底，但权限/安全仍由官方 PermissionEngine、产品策略与工具解析保证；偏好不得写入 L0 或工具纪律段。

### 11.19.6 生命周期、清除、备份与隐私

- **账号切换/退出**：文件按账号目录隔离；退出登录保留当前账号文件（重新登录同账号继续生效）；切账号互不可见、新账号读自己的文件；主进程不缓存正文、渲染层按 `accountId` 隔离查询。
- **清除当前账号本地数据**：删除 `personal-preference.json` 及 `.personal-preference.json.*.tmp`（§11.18.6），不触碰其他账号、设备设置与工作文件。
- **不备份/不迁移/不进诊断包**：空间备份导出（§8.11）不含账号级个人偏好；换机迁移默认不携带；诊断包导出明确排除正文（§12.9/§12.10）；不写云端持久存储与审计事件。
- **读黑名单**：`accounts/*/personal-preference.json` 及临时文件纳入数据根读/写硬拒与 Bash 子串硬拒（§8.5 读黑名单），防止模型经 Read/Write/Edit/Grep/Glob/Bash 读取或改写；内核内部直接读写不受 PermissionEngine 影响。
- **隐私与计费**：功能自身零模型调用、零云端请求、零辅助轮、零独立计费项；注入文本作为系统提示上下文可经模型网关传给所选模型，随正常对话输入按既有口径计 token（与系统提示、AGENTS.md 同口径，不宣称零 token 成本）；正文不落运行日志、访问日志、诊断事件、审计事件与诊断包；读取/保存/注入失败只记错误类名/固定事件，不记正文、首尾片段或物理路径。
- **验收**：路径与 schema/校验/原子写/损坏/写失败、端点错误码、禁用/空白/启用三态注入、每 run 快照、覆盖范围（含组织空间、专家与 worker、排除辅助轮）、优先级、零正文日志、不写记忆库/记忆页、清除与临时文件删除、备份排除、读黑名单、页面状态均有测试取证。

---
