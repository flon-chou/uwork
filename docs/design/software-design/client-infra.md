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
| preview 受限预览协议 | 自定义 protocol handler | 路径校验+类型分派 ≈160 | US-CLI-60 |
| supervisor 内核监管 | 主进程子进程管理 | 状态机+退避拉起 ≈140 | US-CLI-62 |
| diagnostics 诊断导出 | — | 收集+脱敏+裁剪打包 ≈120 | US-CLI-63 |
| browser tabs 浏览器标签 | Electron `WebContentsView` | 标签管理+导航拦截 ≈220 | US-CLI-68 |
| tray/窗口 | Electron Tray/窗口 API | 菜单+关闭策略 ≈100 | US-CLI-55 |

- **设备级设置载体**：`settings.device.json`（数据根，§1.3/§1.4 已登记）——键域：`appearance.selection`（US-CLI-70，schema v2）、`appearance.font_size`（2026-12-02 六轮反馈，三档仅对话区）、`sidebar.collapsed`、`composer.last_model_id`（按账号映射）、`composer.last_permission_mode`（2026-12-01 整改轮）、`migration.hint_dismissed`、`auth.last_account_email`、`notifications.enabled_types` / `notifications.dnd_window`（US-CLI-57）、`tray.close_action`（US-CLI-55）、`network.proxy` / `network.trusted_certs`（US-CLI-66，P2）。主进程读写、schema 版本化（当前 v2）、损坏回退默认并提示；账号级设置不经此文件（§3.11.1）。
- **外观 schema v2 与迁移（2026-12 主题库登记，US-CLI-70；2026-12-02 六轮反馈补字号键）**：`appearance` 载体为 `{ selection, font_size }`，selection 值域＝`light|dark|system|forest-mist|sea-sunset|mountain-breeze|night-galaxy`、font_size 值域＝`small|standard|large`（`shared/appearance.ts` 主/渲染共享单源）。规则：v1 文件读旧 mode 恒等映射为 v2 selection（recovered=false）；v1 旧 theme 字段解构后只忽略（不恢复、不迁移、不形成第二外观轴）；v2 非法 selection 读取回退 `system` 并标记 recovered；font_size 缺失/非法回退 `standard` 不标 recovered；写入非法 selection/font_size 直接抛错不落盘；其他未知键域透传保留。IPC 契约：`settings:getAppearance → {selection, font_size}`、`settings:setAppearance(selection) → {selection, recovered}`、`settings:getFontSize → {font_size}`、`settings:setFontSize(size) → {font_size}`。
- **主题注册表与壁纸资产（US-CLI-70）**：渲染层 `theme/registry.ts` 登记六个真实主题——light（浅色，亮，石墨黑 `#202020`）、dark（深色，暗，灰白 `#EDEDED`）两套默认纯中性灰（无壁纸）；壁纸四款 forest-mist（林间晨雾，亮，`#4F6F5C`）、sea-sunset（海边落日，亮，`#9A6248`）、mountain-breeze（山野清风，亮，`#4F6F8C`）、night-galaxy（暗夜星河，暗，`#7E8CB8`）。壁纸＝内置 PNG 资产（`theme/assets/`，1792×1024，随客户端打包，禁远程 URL）；壁纸主题固定明度、不派生浅/深版本；壁纸只用于新任务空态与外观页大预览，正式会话/设置/内容页面实色表面；禁 backdrop-filter、用户 CSS、动态主题下载与第二套 Provider。解析链：`selection → ResolvedAppearance{selection, themeId, brightness, wallpaper} → themeForAppearance（THEME_SOLIDS）＋CSS 轴（data-uw-brightness/data-uw-theme/--uw-theme-wallpaper）`。
- **网关令牌载体**：Electron `userData/gateway-tokens/<account_id>.enc`，safeStorage 密文、原子替换；内容 `{id, token}`。签发后先推送 `RuntimeAuthState`，空闲期再 `DELETE /api/v1/gateway-tokens/{old_id}`；404 视为已吊销，其他失败显式上报并保留旧记录，不静默双活。退出/切号/清本地数据删除。
- **登录令牌轮换单一事务（2026-12-06 权限契约整改登记，D1）**：主进程是访问令牌唯一刷新权威；`ensureAccessToken` 刷新成功＝「持久化会话→更新内存 access→同步内核 `RuntimeAuthState`（`pushAuthState({loginToken})`）」的单一事务，内核为轮换订阅方而非登录时快照。杜绝「主进程已续期、内核仍持旧令牌」断链（服务端 access TTL 15min，旧实现内核令牌永不刷新→15min 后云端调用全 401）。推送失败按降级处理（保留新 access、记录待补推），不抛断主流程；不新增「内核向主进程拉令牌」第二通道。内核云端轮读 401 归认证域（billing.md §5.6 `CloudCredentialInvalid`），renderer 提示重新登录，不由主进程静默刷新重试。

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

## 11.6 会话附件与拖拽导入（US-CLI-59，P1；2026-11-29 聊天窗口重设计修订）

- 入口：输入框附件按钮（main dialog 系统文件对话框多选）＋**限定区 drop/paste**——只监听聊天输入区 `[data-chat-dropzone]` 与 `[data-chat-composer]`，其他区域不注册附件；preload 用 webUtils 短暂解析 File 路径后立即丢弃 File，main `realpath+lstat` 归一；拖入**目录**（含指向目录的 symlink）返回 `directory_detected` 并提示「绑定到当前空间」（引导走 US-CLI-12，不逐文件拷贝）；无磁盘 File（空路径）拒绝。
- 落点=**引用式**（已裁 2026-11-06）：大文件不复制入数据根；附件元数据落本地表 `business_chat_attachment`（§2.7.2：real_path/device_id/file_identity=canonical path＋device＋平台文件 id/inode＋size/mtime_ns；owner 为 draft/session，首轮发送原子迁移）、消息引用落 `business_chat_attachment_ref`（按官方消息块 ID 关联，显式 `attref_<attachment_id>` 块，不解析文本前缀）；渲染层只收 attachment_id 与安全元数据，路径不出 main/内核。
- 上限：每 owner **50 项活跃引用**（selected/validating/ready/attached/checking/stale 计数，denied/removed 不计；同 device+real_path 去重不重复计数）超限报 `ATTACHMENT_LIMIT`；单文件不设硬上限，**不设固定 1GB 警告**（2026-11-29 聊天窗口重设计修订，原「超 1GB 提示一次」废止——引用式落点无复制成本，固定容量提示不构成安全边界）。
- **失效探测**：发送前、预览、系统打开、会话重开时重验存在性/文件身份/hard deny（状态迁移见 聊天窗口重设计 §13.2）；hard deny 置 denied、身份/存在失败置 stale（`ATTACHMENT_STALE`/`ATTACHMENT_DENIED`），其余置 ready，界面明确提示，不静默发送；不做高频轮询。上传即同意（2026-12-04），无询问中间态。
- **模型读取**：官方 Toolkit 产品工具 `read_attachment`（输入 `attachment_id/action/range/encoding`；action 仅 metadata/text/data，range 为字节区间 `start,end)`；只接受当前 account+session owner 可见 ID）；单次输出上限 **1 MiB 已经校准锁定（2026-11-30，≥4 MiB 实测，见 tests/test_attachment_output_calibration.py）**（不开放配置面）；附件域不注入规则——读取作为只读工具由官方 PermissionEngine 只读快路径全档放行，`AttachmentPolicyMiddleware` 仅保留 `on_system_prompt` 附件用法段，工具内每次重验身份/hard deny（2026-12-04 附件整改退出 PermissionEngine）。**2026-12-01 五轮反馈口径同步**（详见 §8.14 附件投影与聊天窗口设计 §13.5）：只认裸 id（带 `attref_` 前缀＝边界错误＋指引文案，不做前缀剥离兼容）；`action=text` 为文本视图——可解析 mime（Text/PDF/Word/Excel/PPT）桥接官方 `agentscope.rag` 解析器，range 作用于文本视图 UTF-8 字节，`metadata.text_size` 登记文本视图字节数；`action=data` range 仍作用于原始文件字节；解析每次调用执行、不建缓存；OCR 维持延后裁定。
- **授权闭环**：预览/系统打开/预览联网/编辑共用单次授权表 `business_attachment_grant`（§2.7.2；nonce 只存哈希、条件更新原子消费、绑定文件身份与策略版本；preview_network 另绑规范化目标 URL 并拒绝 loopback/私网/link-local、重定向逐跳重验）；初版 TTL：preview/system_open/preview_network/edit 5 分钟（edit 为经验值），不开放配置面。
- **统一优先级（2026-12-04 附件整改改写）**：附件域退出 PermissionEngine，只保留身份门——hard deny→denied、身份/存在失败→stale、否则按来源就绪放行。上传即同意：`registration_origin=upload` 的附件，添加/读取/预览/系统打开四道询问全免；hard deny（含 pem）不可由任何选择/确认覆盖。tool 来源附件的根策略仅作用于预览/系统打开（`_resolve_view`），读取与上传同走全局只读放行。HITL 确认卡只服务工具执行确认，不再出现附件询问。附件路径不注入 working_directories，写原路径仍受写范围约束；审计只记元数据。此口径不声称修复 §8.5 的 R-1~R-3 官方字符串匹配/只读沙箱局限。

## 11.7 受限预览协议（US-CLI-60，P1）

- 自定义 scheme（`uwork-preview`，协议名已定）**仅服务内核 preview/resolve 校验通过的已登记附件**：main 校验预览会话绑定，内核校验已消费 preview grant、文件身份、hard deny 与来源根策略（tool 来源限两类根——绑定根 `business_space_folder.real_path` 与数据根账号层 `spaces/`/会话数据；上传即同意来源不设根限制）；real_path 解析后越界一律拒绝（协议层防任意文件读取，沿用旧仓受限协议思路）。
- 类型分派：图片/文本/Markdown/HTML/PDF，统一在窗口级预览停靠区的沙箱 iframe 呈现（[聊天窗口重设计 §13.7）；文本/代码由 main 以 highlight.js 预渲染、Markdown 由 main 以 markdown-it 渲染＋sanitize 预渲染为静态 HTML（CSP `script-src 'none'` 不变），HTML 原文直出；默认禁网络请求（已裁 2026-11-06），外联时提示「本次允许」单次放行（preview_network）、下次预览重置。主窗 `plugins:true` 供 PDF 内置查看器；`will-frame-navigate` 仅放行 `uwork-preview:`；HTML 独立沙箱窗已删除。
- 预览先校验 §11.6 同一 hard deny→范围优先级（上传即同意免询问，单次 grant 为机械闭环）；任何授权不能覆盖硬 deny 或协议根范围。「用系统应用打开」不经协议，但仍先做同一校验，deny 命中不可预览亦不可系统打开。此受限协议不是通用工具沙箱修复。
- 失败显式：文件已删/越界/类型不支持给明确原因；正文不缓存到云端；在线网页预览归 §11.10、远端文件预览归 US-CLI-69（P2，待定稿）。

## 11.8 内核监管守护（US-CLI-62，P1）

- 主进程 supervisor 状态机：`运行中 / 启动中 / 已停止 / 异常退出`（异常退出含最近退出码与时间，设置-内核页展示）。
- 异常退出自动拉起：**指数退避 5s/15s/45s、连续 3 次上限**（已裁 2026-11-06）；连续失败转「**需手动重启**」态（不再自动拉起）+ 日志入口（`logs/` 脱敏滚动文件；不展示正文级内容）。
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
- **诊断包内容清单（隐私上限 REQ-QUALITY-04）**：滚动日志（脱敏后）+ 最近崩溃转储 + 版本/系统信息（版本号/OS/设备指纹摘要）；**不含**：会话正文、提示词正文、记忆、凭证与钥匙串内容、`settings.device.json` 敏感值。导出前执行脱敏校验（正则清单随实现登记），不通过则中止导出并提示。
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

- **口径限定**：仅「录音转写为输入文本」。会议/访谈纪要与说话人分离仍为不做项——政务场景聚焦裁定「不做访谈纪要类需求、产品侧自打磨标杆场景包」（[research-scenario-focus-2026-11.md](../../reports/research-scenario-focus-2026-11.md) v2 修正 ①、§6.3），本节的官方能力不构成重开该裁定的理由。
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
- `chat:send` 返回 `{status, session_id?, agent_id?, bind_status?, code?, detail?, body}`；草稿路径只要会话已创建就带回标识，失败信息放顶层 `code`/`detail`，官方返回体只放 `body`。绑定失败重试只补绑定，不重复建会话。
- `/settings/billing` 是唯一计费、套餐、升级页面（设置中心「套餐与积分」页，需登录）；`?tab=usage|plans` 承载页签，有有效套餐时默认用量，无套餐时默认套餐；`PlanPurchaseFlow` 是唯一持有 `channel/order/paymentQr` 并调用 `createOrder/getOrder` 的组件。
- 外观＝内置主题注册表（六主题）＋语义 token 覆盖（2026-12 主题库重写，US-CLI-70）：`appearance.selection`（schema v2）单值生效；`system` 只是默认明度跟随逻辑；删除皮肤目录、themeStore、settings.css、`appearance.mode`/`appearance.theme` 旧生效键与明度单轴口径（旧两轴概念由 selection→themeId/brightness 解析链取代）。

## 11.15 工作空间选择与设置中心（2026-11-24）

- 工作空间不占导航：`routes.ts` 删除 `/workspace`；选择与新建入口唯一落点＝输入卡工作空间 chip 与弹层（US-CLI-86），维护面唯一落点＝设置中心工作空间页与记忆页。
- 设置中心为多页：`routes.ts` 登记 `/settings` 与九个子页（套餐与积分、外观、模型、我的能力、专家、记忆、归档、数据与迁移、关于与更新），`App.tsx` 按清单映射，`AppShell` 在 `/settings/*` 下原位切换左栏为设置导航；页面清单之外不出现占位路由。
- 图标与颜色是编号不是值：内核按 §8.6 登记集合校验并落 `icon`/`color`；渲染层编号到色值的映射只在 token 表，组件零色值字面量。
- 系统目录选择经主进程：新增白名单 IPC `workspace:pickFolder`（`dialog.showOpenDialog`，仅目录、可新建），只回传 `{canceled, path}`；渲染层不接触 electron。手输绝对路径的绑定入口删除。
- 输入卡只列可用模型：`settings:models` 的 `overlay_available=false` 或无 `is_available` 行时，模型 pill 为禁用态、发送置灰；界面须在发送前拦住，不把主进程草稿发送缺模型的 422 呈现给用户。

## 11.16 聊天窗口消息操作与轮次展示（2026-11-29 聊天窗口重设计登记）

- **消息操作收敛**：用户消息仅「复制」与「重新编辑」两个操作；重新编辑载入原文与可用附件进入编辑模式，确认后按「编辑截断重发」（术语表 A.2.4）执行——截断目标消息及后续上下文，以新发送幂等键重新发送（§8.14 `edit-and-resend`）；unknown 显示「正在核对编辑」、保持截断视图并禁用发送/删除，不自动重发；编辑中快照（`editing=true`）渲染层不落地，由恢复态轮询收口（2026-12-05 编辑截断重发整改登记）。LLM 回复消息下方不显示操作按钮。
- **消耗明细入口收敛**：聊天窗口不显示「消耗明细」链接，账本查看唯一入口在计费页（§5.9 轮次账本视图）；轮次尾部按 open（观测/估算、余额或等待）／closing（「正在收尾」，可刷新）／closed（最终金额＋精度摘要＋尾差）／mixed（部分明细仍估算）／nonbillable/admission_rejected/syncing/error 各自文案呈现；云端金额、closing 与容量可延迟展示，但不因本地超时或轮询失败推断执行终态。
- **轮次归因**：`RoundSummary.state_version` 对 billable 轮来自云端批次、对免计费轮来自本地，并以 `version_source=cloud|local` 明示；云端 `execution_state`（§5.5.2 枚举）与 `GuardService` 读取口径（§5.5.2 第 4 条）是容量提示与停止判定的唯一权威，仅当前可见聊天轮轮询，旧 `state_version` 响应忽略，不设主进程轮询服务。
- **单 Provider**：渲染层根唯一 XProvider（主题与 zhCN locale 由其传入，不嵌套第二套 ConfigProvider）；同一时刻只持有一个 useXChat store 与一个 Provider，外部切换走 abort→清空→snapshot→attach 屏障（§8.14 snapshot）；活动流代际（术语表 A.2.4 `stream_id`）隔离旧事件。
- **终态提示**：气泡内弱化文字承载终态原因，不用 Alert/顶部横幅；发送/编辑 unknown 只经显式 reconcile 收敛（§8.14），不伪装空态或成功。

---
