# 客户端基础设置补齐与旧导入移除实施计划

> **状态：已获实施授权（2026-12-23 用户放行 S0～S9），实施中。** 文档阶段的“待审核、不得实施”限制已解除；数据库、真实用户数据、系统配置、支付与 Git 仍保持独立授权边界。本文件持续记录各阶段实施状态与验收结果（见文末「实施状态记录」）；未勾选项表示尚未实现或尚未验收，**不得**据本文件宣称整批交付。

> **本轮实施范围（2026-12-24 更新）**：S0～S8 功能实现已落地并通过客户端/内核/控制台自动化与浏览器预览黄金路径复核；**S1 服务端旧端点 404 实跑、S7 `uwork_e2e_settings` 定向真实库 IT（该白名单库不存在、未获建库授权）、安装版/Electron/Windows/真实支付/全 13 入口逐条真机走查仍待验收**。实施状态以 §12 四类记录为准，未验项不得以代码或单测绿宣称整批交付。

**目标**：交付可实际使用的通用、存储、快捷键、通知、本地数据和套餐与积分设置，并整链移除客户端旧能力导入及管理端旧智能体定义导入。

**架构**：设备设置继续由 Electron 主进程读写唯一设备文件，操作系统启动项以官方 API 实际状态为准；内核只读默认任务目录并在创建任务时固定执行根。计费展示复用现有订阅、订单与结算真源，补充只读概览和轮次分页，不新建账本、支付或任务运行机制。

**技术栈**：Electron 45.3.3、TypeScript strict、React、Ant Design、TanStack Query、Python 3.12/uv、AgentScope 2.0.12、Java 25/Spring Boot/Maven。不增加第三方运行时依赖。

**需求真源**：
- [settings.md](../specs/client/settings.md)：US-CLI-48（取消）、52（本地数据）、72/94（设置中心）、201（默认目录）、202（快捷键）。
- [infra.md](../specs/client/infra.md)：US-CLI-55（通用与托盘）、US-CLI-56（关于与更新）、US-CLI-57（通知）。
- [billing.md](../specs/client/billing.md)：US-CLI-42/43/44/46/73 与 203（页面与套餐弹窗）、204（分页明细）。
- [platform.md](../specs/platform.md)：US-PLT-13（取消）与 14（无兼容例外）；US-PLT-12 组织迁入保留。
- [overview.md §6.3](../specs/overview.md)、[REQ 映射](../specs/README.md)：旧能力/旧定义导入取消，正常制品导入保留。

## 1. 全局约束与审核边界

- 本计划整体待审核；后续每阶段有可独立验收的交付物，按依赖执行，不先写功能再补需求。
- 文档与代码注释使用中文；现有品牌 token、Ant Design 原语、Sender、文件编辑器和查询机制优先，不另建 UI 组件库。
- 新增字段、路由、状态与错误语义先登记 software-design/；计划中的目标接口不是已存在的 API，执行阶段 S0 完成正式登记后方可实现，不增加独立契约层。
- 只保留单一生效路径：配置快捷键替换原硬编码、默认目录替换新任务回落路径、旧导入删除路由与实现，不隐藏旧分支备用。
- 设备设置仅本机；默认目录按账号与空间隔离；订阅/积分仍为账号云端数据。不得上传会话标题正文、用户请求、文件正文、凭据或完整本机路径到云端账单。
- 修改默认目录只影响之后创建的任务，既有 execution_root 快照不改，不搬文件、不重建已有空间、不改模型/记忆/知识库配置。
- 清缓存与本账号数据绝不递归清整个数据根或账号目录；用户工作文件、其他账号、共享能力、设备身份和云端权益保留。
- 原安装来源 `migration` 与旧扫描实现退役，不转换历史安装记录为 `custom`，不兼容读取旧产品数据库。已有真实历史记录不自动删改。
- 只移除旧能力与旧定义兼容链；当前格式 zip/目录导入、第三方目录同步、专家手动创建、组织迁入、Flyway 结构迁移、同产品备份和邀请链不误删。
- 不提供单独购买积分/资源包/一次性充值包入口，不删除云端其他商品类型或组织购买规则，不变更扣费、退订、退款规则。
- UI 不复制参考图的跨产品共享、盲盒、折扣、附加权益或不存在的刷新时间。没有数据的值显示读取/错误/空态，不填假 0。
- 积分展示沿用整数向上取整；原始账本精度、实际应付金额和比例不由 UI 改写。
- 开机启动正式安装版才可改；开发态不可写系统启动项。系统通知支持不等于权限，免打扰采取不投递，不自研通知中心或补发队列。
- 当前工作区存在模型/知识库相关并行改动。执行前重新核对 status/diff，以审核时基线和每阶段精确文件清单划定所有权；不覆盖无关变更、不用 reset/checkout/clean 解冲突。
- 代码/行为变更先定向红测再实施；不批量新增页面测试、不默认给异步注册胶水增加测试。逻辑服务的定向行为测试与现有组件测试足够时优先复用。
- 未经单独明确授权不操作用户真实数据、不清数据库、不安装升级、不修改本机真实开机启动设置、不付费调用模型、不提交或 push。

## 2. 本轮范围与不包含项

| 范围 | 交付 | 主责故事 |
|---|---|---|
| 设置外壳 | 默认通用页、完整分组、深链、读写反馈、键盘可达 | US-CLI-72、US-CLI-94 |
| 通用 | 正式版开机启动、后台关闭/退出、托盘唤起与统一退出确认 | US-CLI-55 |
| 存储 | 应用数据查看、默认任务文件位置、更改/恢复/打开、真实占用 | US-CLI-201 |
| 快捷键 | 命令列表/搜索/改键/冲突/清除/重置、发送方式 | US-CLI-202 |
| 通知 | 类型与总开关、免打扰、测试/支持说明、真实事件接入 | US-CLI-57 |
| 本地数据 | 未占用缓存/临时/历史日志清理、当前账号整域清除 | US-CLI-52 |
| 套餐与积分 | 摘要、来源概览、套餐周期选择与购买弹窗、分页用量/账本 | US-CLI-203/204 |
| 旧导入退役 | 客户端向导/桥接/内核；控制台菜单/页面与服务端转换 | US-CLI-48、US-PLT-13/14 |

不包含：网络代理/证书配置、诊断包导出与诊断专页、语言切换、自动任务调度、新窗口系统、跨设备设置同步、任务文件迁移、同产品换机备份实现、整设备恢复出厂、注销云端账号、清除其他账号、浏览器 Cookie/登录数据清除、积分单购、新支付通道与新套餐权益。

## 3. 当前证据与能力差异

| 已核实位置 | 当前行为 | 本轮处理 |
|---|---|---|
| `frontend/src/renderer/src/components/SettingsNav.tsx` | 只有套餐、外观及功能/数据与迁移项，首页模型 | 完整导航，首页通用，保留设置底部账户隐藏与关于末位 |
| `frontend/src/main/settings.ts`、`settings-ipc.ts` | schema v2，外观/侧栏/最近模型；通知和 tray 仅透传声明 | 增加有校验的设备键域和专用操作，不加另一份设置文件 |
| `backend/uwork_kernel/space/manager.py::_resolve_root_for_bind` | 主文件夹优先，未绑定取账号内部 spaces | 新任务改取设备默认目录，旧任务继续读快照 |
| `frontend/src/main/index.ts` | 无托盘/登录项，非 macOS 窗口全关退出 | 官方系统集成与统一退出，保持单实例/邀请/更新 |
| `frontend/src/main/chat.ts::notifySession` | 前台轻提示，后台 Notification，不读通知设置 | 同一通知链消费开关与免打扰，保留账号所有权 |
| `AppShell.tsx`、`SessionTree.tsx`、`WorkspacePanel.tsx` | 新建、数字选择、保存等键硬编码 | 单一命令映射和作用域，原响应不并存 |
| `frontend/src/renderer/src/pages/settings/DataPage.tsx` | 只有导入旧能力 | 重做为本地数据，旧向导及整链删除 |
| `LedgerTable.tsx`、`MeBillingController.java` | 已有 0 基页码账本分页，没有分页轮用量列表 | 保留并增强账本；新增结算轮只读分页 |
| `MeBillingController.balance` | 只返回 remaining>0 的有效批次，没有原发放金额 | 保持余额接口；新增概览读面包含有效已耗尽批次 |
| `PlansSection`、`PlanPurchaseFlow` | 真实套餐、订单、二维码和轮询已存在 | 重排展示与选择，仍提交 plan_id/config_version |
| `ExpertImportPage`、`ExpertImportController`、`LegacyDefinitionConverter` | 管理端旧定义导入及转换服务 | 页面、端点与转换链全删，正常专家管理保留 |

以上为源码/正典静态证据，不代表安装版、系统权限、真实支付或跨端运行已通过验收。US 新号全仓核对后采用 201~204，未复用既有孤立编号 200。

## 4. 审核目标：配置、读面和删除边界

以下只描述目标，S0 回写 software-design/ 后实现；不构成平行接口真源。

### 4.1 设备配置与主进程操作

继续使用 `settings.device.json` schema v2，增补可选域，缺失按故事默认值初始化。不加入 WorkDeck 载体迁移；现有本产品外观 schema 升级不属于旧导入，保持原机制。

```typescript
type CloseAction = "background" | "quit";
type SendMode = "enter" | "modifier_enter";
type NotificationType =
  | "task_completed" | "task_failed" | "capability_update"
  | "expert_changed" | "billing";
type DndWindow = { start: string; end: string } | null;
type ShortcutOverrides = Record<string, string | null>;
```

| 键域 | 目标 | 消费者与生效 |
|---|---|---|
| `tray.close_action` / `tray.close_hint_seen` | typed 关闭行为/首次提示；缺省后台、未提示 | 主进程窗口生命周期；即时 |
| `storage.default_base_path` | 主进程选取、规范化并校验后的绝对目录 | 内核每次新任务绑定只读；无需重启 |
| `shortcuts.overrides` / `shortcuts.send_mode` | 命令 override；null=禁用键位；缺省发送 Enter | 主窗口命令及 Sender；保存成功后即时 |
| `notifications.enabled` / `enabled_types` / `dnd_window` | 总开关、故事类型、HH:mm 时段或 null | 主进程每次投递读取当前成功值 |
| `migration` | 删除已退役键，不再读写 hint | 无消费者；不转换旧记录 |

系统登录项不存成另一份权威布尔值，读取 `app.getLoginItemSettings` 实际状态。修改用 `app.setLoginItemSettings` 后重读；正式版 macOS 处理 requires-approval，Windows 区分实际启动批准状态。不能使用已移除的 openAsHidden。

目标操作面：
- `settings:getGeneral` / `settings:setCloseAction(action)` / `settings:setOpenAtLogin(enabled)`：返回真实系统状态与关闭行为。
- `settings:getStorage` / `settings:chooseDefaultDirectory` / `settings:resetDefaultDirectory` / `settings:openDirectory(kind)`：选择器在主进程，渲染层不提交任意目录；kind 仅 application/default。
- `settings:getShortcuts` / `settings:setShortcuts({overrides,send_mode})`：识别命令 ID、键位、冲突；拒绝任意代码或无效类型。
- `settings:getNotifications` / `settings:setNotifications({enabled,enabled_types,dnd_window})` / `settings:testNotification`：返回完整配置、支持性与最近测试结果，不伪造权限。
- `settings:getLocalData` / `settings:clearLocalData({kind,confirmed})`：kind 仅 cache/temporary/history_logs/account；账号从活跃所有权捕获，不接收任意路径或其他 account_id。
- `settings:getLocalDataClear` / `settings:continueLocalDataClear({operation_id})` / `settings:stopLocalDataClear({operation_id,confirmed})`：仅操作现有持久清除记录，供登录前恢复界面读取/继续/停止；只接受记录中的操作ID，不让renderer选择账号、路径或扩清理范围。

设备配置 setter 由主进程串行执行读当前值→校验最终值→写同目录临时文件→原子替换→发布成功值；同一配置域按字段合并，不用页面旧副本整包覆盖其他域，写失败不更新运行值。开机启动是独立 OS 操作：校验→官方 API 设置→重读系统实际状态，不写另一份启动布尔值、不因设备文件失败虚构回滚。

初始化统一放在 `KernelSupervisor.startLocked` 的启动前公共入口，在首次引导/账号/冒烟 spawn 前执行一次设备配置初始化；`index.ts` 不另写一份默认值。只有文件确实缺失才初始化，文件存在但损坏时保留原件并显示恢复选择，不吞掉已保存的存储目录。初始化结果与“默认目录可执行”分开：设置/登录/既有任务读取仍可用，无主根的新任务在创建前因未确认目录而拒绝，不把非执行读取全局抛错。内核每次新绑定只读同一成功配置文件，不加配置镜像、监听器或第二同步端点。

### 4.2 命令范围与实现边界

命令 ID 与清单由一处注册表登记：`settings.open`、`navigation.back`、`navigation.forward`、`sidebar.toggle`、`task.new`、`composer.focus`、`workspace.toggle`、`task.select.1`~`task.select.9`、`file.save`。具体默认键与作用域以 US-CLI-202 表为准。

- 规范键串与命令 ID、OS 默认键、作用域放在 `shared/basic-settings.ts`，主进程与 renderer 共用；Mod 按实际 OS 解析。保存、单项恢复、全部恢复均构造完整最终生效表再检查冲突，不只比较本次 override。原生退出/关闭、标准编辑组合及输入法控制键列为保留，不在执行时临时猜冲突。
- 主文档只有一处命令分发，匹配 exact 修饰键、defaultPrevented、组字、repeat 和当前焦点；新建/设置/聚焦可在普通输入框执行，Modal/候选/富文本先处理自身键。命令不可执行时不抢按键，不使用捕获阶段阻断后再异步判定。
- Monaco 文件保存通过公开 `addAction` 注册配置键，并按激活文件条件执行；重配时 dispose 原 action、旧全局保存监听删除。浏览器 WebView 与只读预览 iframe 不转发应用导航键，尊重其自身键，不增跨帧任意键盘/JS 桥。
- SessionTree 固定 Alt+数字监听关闭，由同一应用命令表调用已有可见任务动作；组件公开 props 仍负责普通导航与点击。旧新建监听、旧提示常量与旧固定键全部删除，不保留兼容别名。
- 现有工作区状态所有者保留各已打开文件的未保存/保存中标记与编辑缓冲，隐藏、进入设置或切面板不丢；renderer 只向主进程报告安全编辑摘要，主进程退出请求与 renderer 确认绑定窗口/账号/request_id，过期响应无效。保存用既有附件编辑通道，不自研编辑器或默默自动保存。
- 原生窗口退出继续经 S2 生命周期处理；不使用 Electron globalShortcut 注册应用内命令。

### 4.3 计费读面与原订单续付目标

余额概览扩展现有余额读面，不新增 summary 接口或概览余额真源。订阅、订单、轮读与账本保持现有财务机制；新增轮列表/购买记录为只读，继续支付仅重取原订单渠道凭据，不创建订单或新发放。

| 目标端点 | 参数 | 数据来源与返回 |
|---|---|---|
| `GET /api/v1/me/balance` 扩充读取 | 无；本人账号 | 同一读取中返回有效批次 amount/remaining/source/plan_snapshot_id 与来源分组；有效已耗尽批次包含，作废/过期排除；balance 仍为有效 remaining 之和 |
| `GET /api/v1/me/billing/rounds` | page=0,size=20；size∈20/50/100；from/to/model_id/kind 可选 | 本人 account 主体 batch 分页；返回 reply_id/session_id/时间、状态、模型列表、round_kind、用户实扣与平台承担、精度摘要 |
| `GET /api/v1/me/ledger` 扩充读取 | 原 page/size；新增 from/to/type | 既有账本+平台尾差读面；同过滤用于 items/count，命名空间稳定行键，不改变 delta |
| `GET /api/v1/me/orders` | page/size/status | 仅本人个人订单，返回订单/套餐快照名称、周期、金额/币种、状态、created_at/paid_at 与冲突说明；不包含组织总账或他人订单 |
| `GET /api/v1/orders/{id}` 保持 | 原 id | 只读状态与金额，不请求渠道支付凭据，不改订单 |
| `POST /api/v1/orders/{id}/payment` | 原订单 id，无商品/金额参数 | 校验本人、created、原快照与订阅前置后调用既有 credentialFor，返回原订单金额/币种与渠道 QR；paid/closed/payment_conflict 禁止再取；不替换 out_trade_no |
| 内核 `POST /v1/chat/sessions/lookup` | 本页去重 session_ids，上限100 | 本机票据与当前账号校验，一次查询已存在的 session_id/agent_id/title，只回存在项；不读文件、不对云上传、不拉全量侧栏 |

继续支付不能用新 createOrder 模拟：不同配置版本/订阅变化会产生错误意图。只复用原渠道能力；有效期有真实字段才下发 expires_at，否则为未知且不画倒计时。重取失败显示实际错误，不改未支付状态、不自动生成替代订单；所有非 created 状态停止轮询。现行升级回调复算与 payment_conflict 处置保持，扫码前明示金额可能复算，不能承诺锁价。

- 日期边界为明确带时区时间，from 包含、to 不包含；页面日期结束日转换为下一日零点。不用字符串拼 SQL，参数绑定且枚举白名单。
- 页码非负，size 白名单，from<to；错误按既有 RFC9457，不在前端裁剪不合法参数冒充成功。
- 轮总实扣直接读取 settled_credits，平台承担直接读取 platform_covered_credits；主/辅助类型只取 batch.round_kind。模型按本页 reply_ids 批量关联 usage 去重，精度复用 RoundService.precisionSummary 的同一规则并批量计算，不能逐行 SQL/N+1 或对累计 usage 重算金额。无 usage 的真实轮为零实扣、空模型、unknown；混合 source 不改变 round_kind。
- 轮列表按时间、reply_id 倒序，账本使用 `ledger:{id}` 与 `platform:{reply_id}` 命名空间键；同时间按来源排序位和事件唯一键稳定排序。items/count 使用相同过滤和读取快照。新数据插入不承诺 offset 历史快照，固定数据集必须无重行/丢行，刷新后越界页回最后有效页。
- 详情复用现有个人轮读；本页最多一次本机 lookup 补标题，不拉全量会话；lookup 失败只保留费用和重试，不拿最近任务名/其他账号缓存替代。点击前仍校验本机会话存在，不恢复或自动运行。
- 来源分组：有 plan_snapshot_id 的 purchase 为套餐基础、有 plan_snapshot_id 的 bonus 为套餐赠送、trial 为体验，其余有效批次为其他；不只比较当前订阅快照。
- 概览、余额与来源分组使用扩展 balance 的同一快照，所有余额消费者同源；读取失败不拼旧余额或假分母。价格/订单金额保持服务端十进制值，客户端删除 upgradeDue 自算差价及按价格相等猜续费商品的分支，不新增本地精算器。
- 现有表与索引先复用，本轮不新增业务表、不修改旧 Flyway SQL。性能若确需索引，先量测、另登记前向迁移并单独审核，不附带清库。

### 4.4 本地数据删除矩阵

| 类别 | 本轮行为 | 永不误清 |
|---|---|---|
| 可重建缓存 | 本产品专用下载/导入暂存/更新目录中已结束且无引用文件 | 用户 browser-downloads、已确认更新包、活动staging、未知目录 |
| 临时文件 | 持久安装记录已终态、无恢复引用的 staging；主进程自产已释放暂存 | 当前内核握手、实例锁、活动/待恢复操作路径 |
| 历史日志 | 已关闭滚动历史 main/kernel 日志 | main.log、kernel.log、kernel-exit.log、crash 与未知文件 |
| 当前账号库 | 关闭写者后清 engine.db/platform.db 及各自 -wal/-shm、session-read.json | 其他账号库、设备 install.db、设备身份 |
| 当前账号内部目录 | 账号 memory/knowledge_bases/私有 capabilities/派生 skills，agents/<id> 内 data/skills/sessions/.mcp 内部状态 | 工作文件、agents 根未知用户文件、其他账号目录 |
| 当前账号凭据 | userData 的 auth-session.enc、gateway-tokens/<id>.enc、connector-secrets/<id>.enc、custom-model-keys/<id>.enc 及自产暂存 | 其他账号密文、OS safeStorage 主密钥、设备私钥、任意根外路径 |
| 当前账号内存与映射 | 先失效 epoch，停止/等待凭据推送、已读写队列与查询；清草稿/附件授权/状态订阅、本账号 composer 映射 | 设备全局外观/快捷键/通知/关闭/存储设置、共享能力 |
| 工作文件与云端 | 所有工作文件与云端权益保留 | 外部/默认根、旧 spaces 工作文件；云端账号/订单/积分/组织/审计 |

**清理占用的单一入口**：`local-data.ts` 管理主进程自产文件的占用，下载/导入/更新在创建/打开文件前登记，finally 关闭后释放；清理拿同一排他入口，不能先扫描后任由新写者进入。内核提供票据保护的 `GET /v1/local-data/state` 返回运行/等待/封账、KB后台作业与持久安装/恢复占用；清理与安装/恢复读取同一记录，不以 mtime、后缀或界面忙态猜空闲。未知占用只跳过并说明。

能力制品下载从与用户下载混用的 browser-downloads 移到本产品专用 capability-downloads；更新与导入使用各自专用目录，不搬/删除旧混用目录。此为所有者目录分离，不增加缓存元数据数据库或逐文件恢复层。新路径在 S0 登记到目录真源与生成器，运行时不手拼另一套常量。

**账号清除顺序**：
1. 捕获当前不可变账号与 epoch，在主进程进入本次数据操作边界，拒绝新登录/切号/相关写入；检查所有打开文件未保存状态。内核 `POST /v1/local-data/quiesce` 在既有变更锁与准入入口下确认无在途、封账、安装或 KB 作业并阻止新作业进入；busy/unknown 返回具体阻塞且不停止现有任务。
2. 原子写本产品数据根 `local-data-clear.json`，只包含操作ID、账号ID、固定清理类别及阶段；先使自动恢复/晚到写入无效并清持久登录会话，再取消/等待该账号凭据推送与已读写队列。任何阶段失败保留操作记录，不开始后续删除，不把“已退出”当“已清”。
3. 停完账号内核并确认进程、数据库和 KB 句柄关闭；按白名单清当前账号库/内部状态/私有实体与密文。install.db 是设备安装库，账号私有安装记录在 platform.db，绝不为了账号清除编辑/清空设备库。
4. 更新操作记录中的剩余类别；全量成功后去掉本账号 composer 映射、通知去重状态和操作记录，清查询/草稿内存并回登录页。设备全局设置与用户文件不动。
5. 启动/恢复/手动登录都检查清除记录；未完成时不启动原账号，提供继续清除或停止并保留剩余。停止持久记为stopped，阻断自动恢复直到用户明确重新认证，不能删除阻断标记后任旧登录复活；成功清除或主动重新认证后才解除对应操作记录。继续仅处理同一已授权范围，不重起原账号内核。损坏记录阻止该恢复并给指引，不使普通设置读取全局失败。

启动恢复界面在 App 的登录守卫之前读取安全操作摘要；待清除时显示一次操作恢复面，继续/停止/退出明确，不依赖先登录被阻断的账号或进入受保护的设置页。记录为stopped时提供主动登录而不自动restore，正常无记录路径保持原登录/恢复；main所有恢复与start仍检查记录，不能只靠renderer隐藏入口。此面复用既有加载/错误/按钮原语，不新建平行路由或账号体系。

普通登出仍独立，不在清除流程调用会自动起引导运行时的高层登出。复用底层凭据清理/撤销与同一所有权链，不另建账号或任务状态机。操作记录是删除自身的持久进度，不是设置偏好、备份、兼容标记或自动补偿队列。删除只作用固定范围，userData 密文为数据根外唯一例外。

### 4.5 通知生产者、后台观察与去重

| 类型 | 唯一生产事实 | 本轮实现与判据 |
|---|---|---|
| 任务完成/失败 | SessionStatusChannel 的真实终态与 unread_position | 主进程既有流继续工作；completed→完成，failed/expired→失败，用户 stopped/interrupted 不冒充完成；同终态不重复 |
| 能力安装/更新 | capabilities 安装/导入请求与内核操作终态 | 在现有操作完成处一次投递，检查捕获账号/操作归属，前台仍操作反馈；不另拉一条安装事件流 |
| 应用更新 | updater-ipc 的已有检查/下载结果 | 直接在既有调度/手动结果消费，不新建每日检查器，后台可提示，原确认安装不变 |
| 专家定义变更 | 本机安装列表的版本与既有 version-check 结果 | 主进程批量只读检查，按 expert_id/new_version 通知；不自动同步/安装/改变运行快照 |
| 积分/套餐到期与归零 | 扩展 balance、当前 subscription 的真实余额/日期 | 归零只通知已知正余额→0，不拿网络错误或首次0做耗尽；到期按剩余>0批次/订阅的7天/1天窗口处理 |
| 续费失败/价格变更 | subscription.status、pricing.upcoming/生效版本 | 续费失败按周期一次；价格按发布版本/生效日期一次；邮件与账务照旧，不按查询失败猜事件 |

一个主进程账号观察器在登录完成后启动、切号/退出/清除前停止；使用现有认证请求与单飞刷新，只读检查周期固定60秒（满足本轮提示及时性目标，不开放配置）。页面焦点恢复可触发同一次检查，正在请求时复用在途 Promise，不增加各类型独立定时器；离线不快速重试，下一周期/恢复后再读。后台事件消费与观察都在主进程，不依赖 renderer 定时器或取消 Chromium 节流来维持任务。

非会话通知去重保存在账号 `notification-state.json`，仅存事件键/版本/日期窗口的已处理状态，不存标题、正文或凭据；会话继续复用已有未读和终态去重，不复制会话账。关闭/免打扰时记录已处理而不发送，重新打开不补历史；启动首次快照只建变更基线，已经到期窗口中的当前提醒按持久键处理。去重状态写失败不伪称“已投递”，但业务状态和读取不失败。状态随本账号清除，其他账号/设备互不相通。

### 4.6 需要产品审核的具体裁定

本计划不留未定分支，采用以下建议值供本次整体审核：
- 新默认目录为 OS 文档/UWork，账号/空间各自子目录；旧文件不搬。
- 默认关闭行为后台运行，开机启动默认关；开发态启动项禁用。
- 免打扰默认关；启用后不投递，不作“通知中心静默保留”承诺。
- 发送方式缺省 Enter，可改 Mod+Enter；快捷键只在应用内。
- 本账号清除保留任务文件及设备共享数据，不提供整设备清空。
- 用量一行一轮，不一行一条拆批流水；页大小 20/50/100。
- 套餐页缺省摘要，不自动弹窗；套餐深链显式打开升级/购买弹窗。

## 5. 文件职责与完整退役清单

下列代码文件现在不修改；路径以仓库根为基准。S 阶段文件均在执行前重新核对；“拟新增”不表示当前存在。

### 5.1 保留、修改与拟新增

| 责任 | 主要现有文件 | 拟新增文件（仅实施时） |
|---|---|---|
| 配置键域/校验/IPC | `uwork-client/frontend/src/main/settings.ts`、`settings-ipc.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`queries/settings.ts` | `src/shared/basic-settings.ts` |
| 通用与托盘 | `src/main/index.ts`、`invite.ts` 按实际唤起入口核对、现有退出/更新装配 | `src/main/app-lifecycle.ts`、`src/renderer/src/pages/settings/GeneralPage.tsx` |
| 存储 | 主进程设置/首启；`backend/uwork_kernel/space/manager.py`、`space/folders.py` | `src/main/storage-settings.ts`、`src/renderer/src/pages/settings/StoragePage.tsx`、`backend/uwork_kernel/space/default_directory.py` |
| 快捷键/编辑所有权 | `AppShell.tsx`、`SessionTree.tsx`、`ChatComposer.tsx`、`WorkspacePanel.tsx`、`attachmentPanelStore.tsx` | `src/renderer/src/shortcuts.ts`、`pages/settings/ShortcutsPage.tsx` |
| 通知 | `src/main/chat.ts`、`capabilities.ts`、`experts.ts`、`updater-ipc.ts`、`updater.ts`、既有认证/余额读取 | `src/main/notifications.ts`、`pages/settings/NotificationsPage.tsx` |
| 本地数据 | `pages/settings/DataPage.tsx`、`src/main/auth.ts`、`auth-session-store.ts`、`capabilities-secrets.ts`、`custom-models-ipc.ts`、`kernel.ts`、`session-read-store.ts`；内核 `assembly/wiring.py` 与既有准入/变更锁 | `src/main/local-data.ts`、内核 `api/local_data.py` |
| 计费读面/续付 | `uwork-server/src/main/java/com/uwork/server/commerce/billing/controller/MeBillingController.java`、同目录 `OrderController.java`、`billing/service/OrderService.java` | 同 billing/service 下 `BalanceReadService.java`、`BillingRoundsReadService.java` |
| 本机标题批量读 | `backend/uwork_kernel/session/sidebar.py`、`frontend/src/main/chat.ts`、preload/api 与本机查询 | 无需新建全文/标题缓存 |
| 持久操作/通知记录 | 数据根与账号目录真源、`tools/gen_runtime_paths.py`、生成路径文件 | 运行时数据根 `local-data-clear.json`、账号 `notification-state.json`，不是新增源码配置文件 |
| 计费 UI | `pages/billing/BillingPage.tsx`、`UsageTab.tsx`、`PlansTab.tsx`、`billing.css`、`MySubscriptionCard.tsx`、`PlansSection.tsx`、`PlanPurchaseFlow.tsx`、`LedgerTable.tsx`、`queries/billing.ts`、`src/main/billing.ts` | `pages/billing/ConsumptionTable.tsx`；不另造第二个二维码组件 |
| 外壳与样式 | `Settings.tsx`、`SettingsNav.tsx`、`routes.ts`、`App.tsx`、`pages/settings.css`、共享 UI token | 无需新增全局样式系统 |

表内 frontend 相对 `uwork-client/frontend/`；renderer 组件相对 `src/renderer/src/components/`。实际 invite 文件在 S0 按已存在的协议装配核对，不将其作为必改文件；不新增邀请机制。

### 5.2 客户端旧导入：删除与摘除

- 删除实现：`uwork-client/frontend/src/main/migration.ts`、`src/renderer/src/pages/MigrationWizard.tsx`、`src/renderer/src/queries/migration.ts`。
- 删除内核实现：`uwork-client/backend/uwork_kernel/capability/legacy_import.py`、`api/migration.py`。
- 摘除注册/类型/配置：`frontend/src/main/index.ts`、`first-run.ts`（仅删旧根探测，ensureDataRoot 保留）、`settings.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`App.tsx`、`routes.ts`、`copy/labels.ts`、`src/shared/renderer-error.ts`；`backend/uwork_kernel/assembly/wiring.py`、`installer/core.py`、`api/installer.py`、`platform/schema/local_schema.sql`。更新 `frontend/src/main/__tests__/first-run.test.ts`，建根判据保留，旧探测正向判据改为不接入旧目录。
- 数据页不删除正常本地数据功能：`DataPage.tsx` 重做；导航 data id 保留但文案为本地数据，不留数据与迁移或 /migration 兼容跳转。
- 清理预览/样式桩：`frontend/preview/main.tsx`、`src/renderer/src/components/ui/ui.css` 的旧迁移专属部分，保留无关样式。
- 删除旧正向测试：`backend/tests/capability/test_migration_import.py`、`test_migration_api.py`、`frontend/src/renderer/src/__tests__/MigrationWizard.test.tsx`；旧功能目标不再维持绿测。
- 更新残留夹具/测试：`backend/tests/regression/test_remediation_phase5.py`；`frontend/src/main/__tests__/settings.test.ts`、`src/renderer/src/App.test.tsx`、`renderer/src/pages/__tests__/Settings.test.tsx`、`DataPage.test.tsx`、`A11yWalk.test.tsx`、`renderer/src/components/__tests__/AppShell.test.tsx`、`renderer/src/copy/__tests__/labels.test.ts`。
- 保留 `frontend/src/main/capabilities.ts` 的自定义制品导入、`main/__tests__/capabilities-import.test.ts` 与内核 `api/custom.py` 正常预览/创建端点。
- 新 schema 不接收 origin=migration；已有安装库不得自动重建、转换记录或删除历史项。如现行结构检查阻止启动，先说明受影响库与路径，申请该库的单独备份/重建授权；计划批准本身不授予清库权限。

### 5.3 控制台与服务端旧定义：删除与摘除

- 删除：`uwork-console/src/domains/platform/migration/ExpertImportPage.tsx` 及 `__tests__/ExpertImportPage.test.tsx`。
- 摘除：`uwork-console/src/layout/AdminLayout.tsx`、`src/App.tsx`、`src/__tests__/routing.test.tsx` 中智能体定义导入菜单、懒加载、路由与断言。
- 删除服务端：`uwork-server/src/main/java/com/uwork/server/catalog/controller/ExpertImportController.java`、`catalog/service/LegacyDefinitionConverter.java`；删除旧导入 `src/test/java/com/uwork/server/it/ExpertImportIT.java` 与 `src/test/resources/legacy/legacy-agent.json`。
- 保留 `ExpertAdminService.java` 通用创建/发布，只摘除旧导入调用；现有正常专家与能力 Controller 不删。
- 保留 `uwork-console/src/domains/platform/migration/OrgMigrationPage.tsx` 与 `/ops/orgs/migration`；企业域没有旧定义导入菜单，不为“也移除管理端”扩大删组织能力。
- 更新 `uwork-server/src/test/java/com/uwork/server/it/DualProductLineIT.java` 端点集合和无旧数据源断言；真实 HTTP 负例明确断言 `POST /api/v1/admin/experts/import-preview` 与 `POST /api/v1/admin/experts/import` 不存在（带合法测试鉴权，避免把未登录拒绝当成端点退役）。
- 更新 `scripts/console-dom-audit.js`、`scripts/__tests__/dom-audit-routes.test.mjs` 路由表，旧路径不再走查为有效页面。

### 5.4 文档、护栏与测试门

- S0 回写：`docs/design/client-ui.md`、`console-ui.md`、`software-design/client-infra.md`、`data-root.md`、`space-chat.md`、`billing.md`、`capability.md`、`data-model.md`、`expert.md` 及必要 README 登记索引；只改本轮条款，不重排并行模型/知识库内容。
- 当前需求已改取消口径；执行时同步 `docs/runbooks/dual-product-line.md` 与本轮影响的帮助/菜单描述，不回改历史研究报告和既往战役计划为当前真源。
- `Makefile` 的 e2e-l6 从旧导入正向门改为运行拟新增 `backend/tests/capability/test_legacy_retirement.py`；验证实际内核装配无旧路由且正常 custom/import-preview 路由仍存在，不简单删除 L6 编号令验收链断档。
- `scripts/client-retirement-check.mjs` 增旧向导、旧桥接、旧根探测、旧定义端点不得回流的精确符号规则；允许“退役负例/历史文档”明确出现相关字符串，不做全仓 migration 词禁用。
- 更新 `backend/tests/coverage_map.py` 对已删除模块的映射，新增 space 默认目录模块按现有测试映射规则登记。
- 数据根新增任务外部目录属于执行路径，不手改 `frontend/src/main/paths.ts` 或 `backend/uwork_kernel/platform/runtime_paths.py`；确需生成物变化先改设计与 `tools/gen_runtime_paths.py` 再生成，路径检查必须通过。

## 6. 分阶段实施与验收

S0~S9 只是同一完整交付的实现顺序，不是分批上线或缩减范围。每阶段按“定向失败判据→单一目标实现→定向转绿→交付检查”执行并复核 diff；新增页在本阶段具备真实读写后即挂接，不提前挂空页，S9 做全域整合验收。任一承诺功能/生产者/异常路径未完成或必需真机门未验，不宣称本轮交付完成。不默认创建提交；用户另行授权后才精确提交。

### S0 需求定稿与设计登记

**文件**：第 5.4 节设计正典、需求索引、本计划。
**输入**：用户对本计划及第 4.6 节建议值的明确审核结果。
**输出**：唯一设备键、IPC/端点、路由、数据删除白名单与错误语义登记，无占位实现。

- [x] 重新读取当前 status 与相关文档 diff，保留并行变更；核对现有故事/字段/错误码最大编号。
- [x] 按审核意见回写需求，不创建第二份 PRD；取消旧导入与正常导入保留边界逐条一致。
- [x] 将第 4 节目标登记到对应 software-design 域，非法配置/路径不可用/占用清理的失败统一使用既有错误体；若需要新 code，先全仓核号登记再实现。
- [x] 对清除本账号的内部文件白名单，核对官方工作目录与本地附件的实际落盘位置；未证明为可清内部状态的文件明确保留，不用假设补全删除路径。
- [x] 明确 Windows/macOS 安装版、系统通知与真实支付的外部验收环境和单独授权项；无环境不伪称可验收。
- [x] 运行文档链接/边界/术语门，复核字段表与接口描述无矛盾，再进入 S1。

### S1 旧能力与旧定义导入整链退役

**文件**：第 5.2、5.3、5.4 退役清单。
**输入**：US-CLI-48、US-PLT-13/14 取消判据。
**输出**：旧入口和执行链不存在；正常导入/组织迁入保持，L6 仍有有效验收门。

- [x] 先在客户端退役检查、控制台路由测试和真实内核/服务端路由检查加入旧入口、桥、端点不存在判据，确认当前旧实现导致失败。
- [x] 摘除客户端导航/路由/桥接/旧探测和向导、内核装配与导入模块；保留首启建根。删旧正向测试，不用改预期继续保留旧能力。
- [x] 摘除运营菜单、页面、Controller 和转换服务；保留组织迁入与通用专家创建。历史记录不处理。
- [x] 去除 origin=migration 的新写入与来源徽标，校正 schema 与测试映射；仅在隔离测试目录验证新库，不操作真实安装库。
- [x] 将 Makefile L6 改用退役负例测试；核对预览桩、DOM 路由表、标签测试、双产品线测试与常驻提示零残留。
- [ ] 跑客户端/控制台定向测试、内核原通用导入测试（已过）、服务端旧端点 404 与正常专家/导入烟测（服务端两项需 MySQL 与专用白名单库，本轮未执行，保持待验收）。检查“导入”“migration”命中逐项分类，不一刀切删 Flyway 或组织迁入。

**定向用例**：旧扫描/导入 API 不存在；有旧目录不探测；正常 zip/目录仍预览并授权；旧运营路径不可进入；组织迁入可进入；运行中真实资料未删改。

### S2 设备设置基础与通用系统行为

**文件**：`frontend/src/main/settings.ts`、`settings-ipc.ts`、`index.ts`、`kernel.ts`、`updater-ipc.ts`、`updater.ts`、`src/preload/index.ts`、`src/renderer/src/api.ts`、`queries/settings.ts`、`pages/settings/AboutPage.tsx`、`queries/updater.ts`；拟新增 `shared/basic-settings.ts`、`main/app-lifecycle.ts`、`pages/settings/GeneralPage.tsx`；复用 settings 与现有更新/外壳测试。
**输入**：S0 键域/IPC 与 US-CLI-55。
**输出**：唯一校验与持久化、真实通用页、官方托盘与统一退出，其他设置阶段可复用。

- [x] 先增 settings 单元判据：字段缺省/非法拒写/其他键保留/写失败不宣布生效；官方系统行为以注入的底层依赖定向验证，不新增大而全注册胶水测试。
- [x] 配置逐域校验并原子保存；正式版登录项从 OS 重读，开发态桥接也拒绝写启动项。
- [x] 用官方 Tray 持有单实例图标，菜单调用既有新任务/打开设置动作；关闭只隐藏同一窗口，closed 订阅清理仍只在实际销毁触发。
- [x] before-quit 先汇总已打开文件编辑摘要及内核运行/等待/封账状态，显示一次明确确认；取消不停止、不销毁。确认后请求既有打断/封账，再 await supervisor.stop，最后销毁窗口；断网 pending 保留供既有恢复，不能假称已封账。更新安装在拉起安装器前走同一检查，不能先开安装器再询问。
- [x] 退出请求/编辑摘要响应按窗口、账号、request_id 绑定，迟到/无响应不当成无未保存文件；不在 main 同步查询 DOM。S4 的文件缓冲所有权接入后验证全部隐藏/非激活编辑页。后台状态流与通知在 main，旧 renderer 节流保持，不用关闭节流替代可靠事件。
- [x] 实现通用页加载、实际系统状态、关闭选择与失败恢复，并在本阶段真实挂接；成功后失效设备查询，不把本地选中态当系统启用证明。
- [x] 关于页通过扩展既有 updater:status 读取主进程唯一检查/下载/就绪状态，离开再返回不丢结果；pending包参与同一占用入口。安装先检查任务/未保存修改、再重验既有签名feed与包摘要，最后停内核并拉起安装器；取消/验签失败不启动安装器，不新建另一更新器或自动恢复安装队列。
- [x] 跑 settings/现有外壳定向测试；安装版系统行为列为真机门，开发态仅验证禁写、UI 和调用边界。

**定向用例**：后台关闭不中断；托盘/Dock/二次启动恢复同一窗口；取消退出保留任务；确认退出无孤儿；需要系统批准正确显示；开发态不注册；更新退出一次完成。

### S3 存储页与新任务默认根

**文件**：现有 `settings-ipc.ts`、`first-run.ts`、`backend/uwork_kernel/space/manager.py`、`space/folders.py`；拟新增 `main/storage-settings.ts`、`pages/settings/StoragePage.tsx`、`space/default_directory.py`；既有 `backend/tests/space/test_spaces.py`、`test_space_workspace.py`。
**输入**：S2 配置、US-CLI-201、已登记的默认目录算法。
**输出**：主进程唯一写、内核创建时只读，位置更改立即作用新任务、旧快照固定。

- [x] 先在 space 现有测试写 A→改B→新S2→清缓存/重启仍 S1=A/S2=B、主根优先与跨账号隔离的失败判据。
- [x] 设备初始化从 KernelSupervisor 的全部 start/spawn 共用入口执行，在引导/恢复/账号/冒烟启动前完成，只有配置文件确实缺失才写默认目录；损坏或权限失败保留原件、允许安全设置页和既有读取，未确认的新任务根拒绝。目录选择/恢复/打开只接固定动作，规范真实路径与网络盘确认，不新增启动配置副本。
- [x] 内核默认目录读取在官方会话创建前执行；仅无主文件夹新绑定使用 base/account_id/space_id，校验后 mkdir，失败不创建官方会话。旧根快照恢复逻辑不改。
- [ ] 内核默认目录与绑定目录共用安全规则，系统目录树不是仅字符串相等；主进程保存预检与执行时真实文件系统复验分别负责各自边界，不增第二授权策略。Windows卷类型取官方GetDriveTypeW（UNC先识别、未知不伪称固定盘，FIXED也不保证非USB），macOS挂载卷保守确认；Windows卷根、系统子目录、真实路径/junction与不可读写负例必须覆盖。
- [x] 主根失效、默认根不可用明确失败，不回落临时或旧内部目录；读取失败不丢已选位置。既有任务仍使用已保存快照，不因为修改新默认根而搬文件或改根。
- [x] 实现存储页真实路径、复制/打开、更改/恢复、实际占用；统计异步且不跟随链接扫描敏感目录，不在主线程递归大盘。
- [ ] 跑 space 定向测试与 `tests/test_sentinel.py`（涉及官方工作区调用）；浏览器验证路径长串、读取失败和取消，隔离 Electron 验证系统选择器与新任务真实落点。

**定向用例**：路径红线、符号链接逃逸、文档目录缺失、空间改名不搬文件、旧内部根文件保留、移动盘失效无孤儿、切账号隔离。

### S4 快捷键页与单一命令消费

**文件**：拟新增 `renderer/src/shortcuts.ts`、`pages/settings/ShortcutsPage.tsx`；现有 `AppShell.tsx`、`SessionTree.tsx`、`ChatComposer.tsx`、`WorkspacePanel.tsx` 与相关现有测试。
**输入**：S2 配置、US-CLI-202 命令表。
**输出**：实际生效的改键/搜索/重置与发送方式，不留旧键响应。

- [x] 先为规范键解析/冲突/作用域写定向纯逻辑测试；在现有 ChatComposer/外壳/文件测试添加新旧键与 IME 不穿透判据。
- [x] 实现规范键、默认映射、已登记命令 override；拒绝未知 command ID、保留键与冲突；null 禁键而不禁按钮。
- [x] 主文档接入原按钮动作，替换固定新建监听与提示；关闭 SessionTree 固定数字监听，统一配置表按当前可见任务列表选择。Monaco 使用公开 addAction 与 dispose 接入当前文件保存；删除旧全局保存监听，WebView/只读iframe不桥接应用导航键。
- [x] 所有打开文件的缓冲、dirty/saving 与编辑会话归属收敛到现有工作区状态所有者，进入设置/隐藏页不丢；保留既有编辑保存通道，不新造编辑框架。退出读取全部打开文件摘要，取消保留缓冲，明确放弃后才释放。
- [x] 发送方式只处理 Sender 的 Enter 逻辑，保留 IME、能力候选、附件和等待状态优先级，不新增另一个提交函数。
- [x] 页面列表/搜索、按键录入、清除、单项/全体恢复和冲突文案落地；保存成功同步所有键位提示，失败仍旧值生效。
- [ ] 运行定向测试；浏览器/隔离 Electron 手动验证编辑器、浮层、Modal、WebView、数字任务、隐藏文件和连续按键。

**定向用例**：新键只触发一次、旧键不触发；无第N项不跳其他任务；保存仅当前文件；取消不改；组字确认与候选 Enter 不发送；Mod+Enter 偏好重启保持。

### S5 通知设置与真实事件过滤

**文件**：拟新增 `main/notifications.ts`、`pages/settings/NotificationsPage.tsx`；现有 `main/chat.ts`、`session-status.ts`、窗口事件/IPC桥、`renderer/src/components/SessionStatusBridge.tsx`、`capabilities.ts`、`experts.ts`、`updater-ipc.ts`、`updater.ts`、认证/余额读取、preload/api和设置IPC。
**输入**：S2 设置、US-CLI-57 类型矩阵与已有会话状态通知。
**输出**：真实事件按设置即时过滤，测试与投递同链，所有权边界不退化。

- [x] 先为时段/类型过滤纯函数增加正常与跨午夜测试；在现有 `main/__tests__/chat-session-read.test.ts` 增切账号/设置关闭/重连不重发行为。
- [x] 会话通知接同一投递服务，保留stillOwned/epoch。只有窗口可见、聚焦且正在显示该会话才抑制通知；隐藏/最小化/失焦的当前会话不能被activeSessionId误当已查看。沿现有窗口官方事件桥供renderer读取注意状态，SessionStatusBridge自动已读和main读确认同一判据，前台恢复才标当前位置已读；不复制未读账、不添加用户偏好开关。用户stop/interrupted不冒充完成。
- [x] 按 §4.5 的生产者表接能力操作终态和既有 updater 结果，不靠页面挂载；实现一个主进程账号元数据观察器，60秒批量只读专家版本/余额/订阅/定价，登录启动、切号/退出/清除取消、单飞请求防重叠；不建各类型独立定时器、模型调用或自动同步。
- [x] 持久化非会话事件处理键并按账号/版本/日期去重；明确初始基线、7天/1天重叠优先1天、零余额转变、续费周期、关闭/免打扰抑制和重启语义。每个开关都以真实后台数据变化验收，任何缺生产者不能称完成。
- [x] 配置关闭/免打扰直接不投递；前台仍反馈业务状态；不得用 silent 声音选项冒充无横幅，不建结束补发队列。
- [x] 页内显示真实支持性和测试提交/显示/失败结果；未获官方权限状态时明确需系统确认，固定系统设置指引不得接受 renderer 任意 URL。
- [ ] 跑定向测试与浏览器设置验证；系统通知外观、权限拒绝/点击、打包签名与跨平台均在安装版真机门验收。

**定向用例**：关闭总/单类、跨午夜、时区变更、前台不重复、隐藏窗口当前任务完成仍通知、专家/到期/价格后台真实变化、重启去重、旧账号通知不打开、失败不改业务状态、测试不绕过免打扰。

### S6 本地数据页与安全清理

**文件**：现有 `DataPage.tsx`、`main/auth.ts`、`auth-session-store.ts`、`capabilities-secrets.ts`、`connector-secrets-store.ts`、`custom-models-ipc.ts`、`custom-model-secrets.ts`、`gateway-token.ts`、`session-read-store.ts`、`kernel.ts`、settings IPC 与下载/导入/更新生产者；拟新增 `main/local-data.ts`、`renderer/src/components/LocalDataRecovery.tsx`、`main/__tests__/local-data.test.ts`、内核 `api/local_data.py` 与 `tests/platform/test_local_data.py`；`renderer/src/App.tsx`/既有 App 测试接登录前恢复面，装配在 `assembly/wiring.py` 并按现有映射登记。复用现有退出/数据页测试。
**输入**：S0 删除白名单与占用登记、S2 设置、US-CLI-52。
**输出**：可验证的统计、单清与当前账号清除，不误删任务文件或其他账号。

- [x] 先构造隔离文件树：两账号、内外工作文件、缓存、活动安装载荷、当前/滚动日志、symlink、未知文件，逐项写保留/删除与部分失败判据。
- [x] 统计按固定根和 lstat 不跟链接，主线程不递归大目录；类别由登记清单决定，不根据物理位于 cache 就判定用户文件可删。
- [x] 分离用户下载与本产品专用 capability-downloads；本产品下载/导入/更新生产者在创建文件前经过 local-data 的同一占用入口，关闭后释放，清理排他执行；内核 state 读面排除持久安装/恢复与KB作业，不以 mtime/后缀猜归属。日志只清登记滚动历史，未知项保留并汇总。
- [x] 账号清除先检查全部打开文件与内核状态，quiesce 在同一准入/变更边界防新作业进入，busy/unknown不强停；随后写清除意图、作废登录恢复/晚写回调、等待凭据推送与已读队列、停止内核，才删库及WAL/SHM、内部目录与本账号userData密文。
- [x] 成功才移除操作记录、清本账号composer/通知状态并回登录；失败/崩溃后所有恢复入口读操作记录，不起原账号、不假建新库。提供继续原范围或明确停止并保留剩余，停止状态也须阻断自动恢复直到用户主动重新认证。普通登出高层不用于清除，不自动起引导写者。
- [ ] 反向验证：在删除前、删库后、删密文时各模拟中断与重启，证明无自动恢复、无晚到文件重建；隔离两账号确认install.db与其他账号始终不被清。
- [x] 实现本地数据页读取/清理中/失败/危险确认，以及App登录守卫前的清除恢复面；无账号也能读取已授权操作、继续或停止，main不允许新账号/任意路径替换。停止明确保留剩余，stopped状态只许主动认证后解除；正常无记录登录路径不变。跑隔离逻辑、既有App/退出/账号缓存测试与浏览器走查。

**定向用例**：清缓存不退出；活动staging跳过；历史日志单清不删当前；未知和符号链接不跟删；本账号数据库清而其他账号/工作文件/共享能力/设备身份保持；取消或在途不清；模拟锁定部分失败不报全部成功。

**外部操作限制**：所有红绿与演示默认临时文件夹/测试账号。不得在用户真实 profile 运行清除；真实清除和数据库结构重建必须逐项另问授权。

### S7 云端计费读面与原订单续付

**文件**：`MeBillingController.java`、`OrderController.java`、`OrderService.java`；拟新增 `BalanceReadService.java`、`BillingRoundsReadService.java`，同包测试 `BalanceReadServiceTest.java`、`BillingRoundsReadServiceTest.java` 及 `src/test/java/com/uwork/server/it/BillingSettingsReadIT.java`；已有 `LedgerIT.java` 与订单/订阅回归。内核本机 lookup 在 `session/sidebar.py` 与现有会话路由装配，测试归会话域。
**输入**：S0 第4.3节正式登记、US-CLI-203/204；现有真实批次/结算/usage/账本。
**输出**：只读查询与稳定分页、真实口径，不改变订单/结算写链。

- [x] 先写真实隔离库用例：有效耗尽/过期/多快照来源、同时间轮、双模型/多批次/平台承担、当前账号与他人/组织隔离、过滤计数。
- [x] 原 balance 一次读取有效批次含 amount、耗尽批次、来源分组与余额，所有余额消费者同源；不新增 summary接口。rounds 以 batch.round_kind/settled_credits/platform_covered 为真源，本页批量查 usage 去重模型与既有精度规则，不逐行SQL或重算累计金额。
- [x] ledger 参数绑定过滤与 `ledger:{id}` / `platform:{reply_id}` 稳定键，items/count 同过滤与快照；RFC9457和分页边界一致，不因新列表改原账本写入。
- [x] 新增本人个人购买记录只读分页与原订单重取支付凭据；getOrder 保持只读，重取仅created/同本人/原快照前置成立，复用原渠道/out_trade_no，无新订单/发放。其他终态拒取、无真实有效期就不伪造expires_at。
- [x] 内核按本页session_ids一次查询当前账号存在会话，票据与归属校验，返回安全标题映射；不拉全量、不N+1、不向云端传标题。
- [x] 验证同一轮跨模型/批次只一行，辅助轮独立，标题/请求/路径不在响应中；现有个人/组织轮读取权限不被放松。
- [ ] 在独立白名单测试库运行定向 IT；确认 surefire XML 目标测试非零并全过。不得通过 full-it 默认清共享库；如需索引另量测并审核，不夹带迁移。

**定向用例**：balance 一致性、已耗尽批次可见、过期非消费、多旧快照、两模型不乘金额、他人/组织不可见、时间边界、稳定排序/计数、页大小非法拒绝、无正文输出。

### S8 套餐与积分 UI 重排

**文件**：现有 `BillingPage.tsx`、`UsageTab.tsx`、`PlansTab.tsx`、`billing.css`、`MySubscriptionCard.tsx`、`PlansSection.tsx`、`PlanPurchaseFlow.tsx`、`PaymentQrModal.tsx`、`LedgerTable.tsx`、`queries/billing.ts`、`subscription.ts`、`main/billing.ts`、`main/chat.ts`、preload/api；拟新增 `ConsumptionTable.tsx`。购买记录在同一套餐页的抽屉/表格呈现，不新增独立商业化入口。
**输入**：S7 读面、既有支付流程、US-CLI-203/204。
**输出**：摘要/概览/轮用量/账本和单一套餐弹窗，真实购买流程完整。

- [x] 修改既有 Billing/Tabs/Ledger/Plans/Purchase 测试为新布局行为，新增定向轮分页与筛选判据；不造可替代后端的平行契约夹具。
- [x] 接扩展 balance、rounds、ledger 与购买记录，账号键隔离；每页以当前响应为准，失败不回首屏initialData冒充后页。URL记录view/page/size/from/to/model/type，切筛选回首页、越界回有效页；本机标题只做一次页内lookup。
- [x] 顶部当前套餐条和余额来源摘要，下面概览/用量/账本；进度统一剩余，合计先精确后展示；本地关联任务名与可点击性，不上传正文。
- [x] 套餐深链打开同一选择弹窗，月/年切换筛选真实商品；选择 stable plan_id，下架/冲突清选择并重新确认；不按名字并商品、不本地造折扣。
- [x] PlanPurchaseFlow/PaymentQrModal 为唯一付款链，金额/币种取服务端订单，不自算upgradeDue、不猜相等价格续费。关闭后的原订单从购买记录继续并重取渠道凭据，不能靠再次createOrder实现；getOrder只读，非created停止轮询，失败有真实重试，expires_at未知不显示倒计时。
- [x] 付款前明示订单金额与现行回调复算边界；支付冲突不伪称生效、不重复扣款。只有当前账号confirmed paid刷新余额/订阅/轮用量/账本/购买记录，切号回执无效；组件离开后停展示轮询，重进从服务端订单恢复。
- [ ] 跑现有定向组件测试、类型检查、build；浏览器黄金路径与错误/空/长名称/翻页/周期/二维码回执态走查，真实支付只经授权测试环境。

**定向用例**：五种订阅状态、无奖励不出现奖励卡、无独购文案、有效耗尽批次、20+翻页、50/100、过滤回首页、返回恢复URL、过期QR与支付未知、配置409需重确认、支付成功只刷新一次。

### S9 设置导航整合与最终收口

**文件**：`SettingsNav.tsx`、`Settings.tsx`、`routes.ts`、`App.tsx`、`settings.css`、现有设置/外壳测试与退役护栏；需求设计正典与本计划。
**输入**：S1~S8 各交付物。
**输出**：用户可完整使用的设置中心、完整验证证据与未验项清单，不留占位。

- [x] 设导航顺序与首页通用，存储/本地数据/归档按需求排列，关于末位；模型/能力/专家/记忆行为不改，设置底部账户行继续隐藏。
- [x] 保留账户升级与用量深链、设置返回原应用路由，直接访问不存在旧路径按正常路由不存在处理；诊断/网络不挂占位。
- [ ] 检查所有新增控件的加载/空/错/禁用/hover/focus，键盘与长路径，无三层嵌卡、无假图、无新增主题或任意颜色。
- [ ] 跑第7节收口门，门红先做基线差集，不绕钩子、不抹掉他人变更；保存实际命令、退出码和 surefire XML 摘要到 tmp/。
- [ ] 按第8节在浏览器和隔离 Electron/安装版分别走查；未具备系统/支付/Windows环境的项登记未验，不用自动化绿替代。
- [ ] 按第9节逐个检查13个设置入口，不能只验新增6类；旧外观/模型/能力/专家/记忆/归档/关于的黄金路径和账号切换都不得回归。任何承诺功能或必需安装版/Windows/支付门未验证，状态保持待验收，不写本轮完成。提交与push仍按单独授权。

## 7. 验证命令与证据规则

### 7.1 当前文档审核轮

本轮只运行文档/护栏检查，不运行新增代码测试、不启动开发服务、不操作系统设置或用户数据：

```bash
make doc-links doc-boundary terms
make guardrails
```

全仓门若被并行改动或既有问题阻塞，记录实际失败与归因；修正本轮文档引入项，不为了门绿更改无关代码。

### 7.2 实施阶段自动化

以下是执行阶段命令，不是已经通过的结果。

```bash
make guardrails
make paths-check
make kernel-lint
make kernel-test
make client-check
make console-check
(cd uwork-server && mvn -q -am test '-Dspring.datasource.url=jdbc:mysql://127.0.0.1:3306/uwork_e2e_settings?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true')
(cd uwork-client/frontend && pnpm build)
(cd uwork-console && pnpm build)
```

定向优先：

```bash
(cd uwork-client/backend && uv run pytest tests/space/test_spaces.py tests/space/test_space_workspace.py tests/space/test_spaces_delete.py tests/test_sentinel.py -q)
(cd uwork-client/frontend && pnpm test src/main/__tests__/settings.test.ts src/renderer/src/components/__tests__/LedgerTable.test.tsx src/renderer/src/components/__tests__/PlanPurchaseFlow.test.tsx src/renderer/src/pages/__tests__/Settings.test.tsx)
(cd uwork-console && pnpm test src/__tests__/routing.test.tsx)
```

S1 新的 `tests/capability/test_legacy_retirement.py` 建立后运行 `make e2e-l6`；S6 新的 `src/main/__tests__/local-data.test.ts` 建立后单跑该文件。S7 定向真实库验收类为拟新增 `BillingSettingsReadIT` 与既有 `LedgerIT`，执行如下，不允许只传 groups：

```bash
(cd uwork-server && mvn -q -am test '-Dspring.datasource.url=jdbc:mysql://127.0.0.1:3306/uwork_e2e_settings?connectionTimeZone=UTC&forceConnectionTimeZoneToSession=true' -Dtest=BillingSettingsReadIT,LedgerIT -Dgroups=it -Dsurefire.exclude.it= -Dsurefire.failIfNoSpecifiedTests=false)
```

专用白名单库定为 `uwork_e2e_settings`，创建与首次迁移前单独取得授权并核对无他人数据；此处不执行建库/清库。scoped与全量云端测试都显式传上面的 `spring.datasource.url`，不能只设置不会覆盖测试application.yml硬编码URL的MYSQL_DATABASE。上式未授权时不执行，所选类名与surefire非零用例逐一核对；不运行full-it前置reset。根cloud-test的全量等价命令为mvn -q -am test加同一datasource参数，不能回默认共享测试库。

前端无独立 lint 脚本时记“无命令”，不编造 pnpm lint；类型/测试/build 仍执行。UI 改动最终必须 browser 操作，不用 tsc/vitest 代替交互验收。涉及内核装配的阶段在可用环境执行 `pnpm smoke:kernel`，使用隔离 userData 与 data root，避免碰用户正在运行的实例。

## 8. 浏览器、Electron 与安装版验收清单

**浏览器预览**：复用 `frontend/preview/main.tsx` 与 `preview/vite.config.ts`，执行 `(cd uwork-client/frontend && pnpm exec vite --config preview/vite.config.ts --host 127.0.0.1)`，打开实际输出的本地 5199 端口地址；这些预览数据只作验收夹具，不进入产品运行时。浏览器验证页面不白屏、控制台无新增错误、文字无遮挡、返回和交互正常。

**桌面运行**：`(cd uwork-client/frontend && pnpm dev)`，使用临时 UWORK_USER_DATA_DIR/UWORK_DATA_ROOT 与测试账号，不抢用户实例，不把开发启动项/通知受限误判成功。主窗口当前最小宽 1200，核心走查以 1280×800 和更宽窗口；可复用页面在 375px 预览检查长路径/按钮布局，不宣称产品支持 375px Electron 窗口。

| 面 | 黄金路径 | 边界与外部验收 |
|---|---|---|
| 导航 | 打开设置→通用→各页→返回应用；账户升级/用量深链 | 登录要求、旧路径不存在、关于末位、底部账户不回流 |
| 通用 | 改关闭行为→关闭→托盘唤起；正式版改开机启动 | 在途退出取消/确认、Dock/二次启动、开发禁写、系统批准/拒绝、更新退出 |
| 存储 | A→选B→新任务产物在B；旧S1仍A | 取消/拒写/长路径/主根优先/移动盘/跨账号/不搬文件 |
| 快捷键 | 改新建键→提示和行为一致→恢复；改发送方式 | 冲突、旧键无效、IME/候选/编辑器/WebView/隐藏文件、连续按键 |
| 通知 | 后台任务完成→点击回任务；类型关闭→无投递 | 跨午夜、总关、测试失败、系统拒绝、切账号、未签名与双平台安装版 |
| 本地数据 | 统计→清未占用缓存→结果；测试账号清除→登录 | 活动载荷/当前日志跳过，部分失败，任务文件/他账号/共享能力哨兵原样 |
| 积分概览 | 真实订阅、余额、旧快照与耗尽批次 | 0余额/无订阅/读取错误、无假奖励、剩余比例与到期来源正确 |
| 用量/账本 | 20+数据翻页→筛选→改大小→返回恢复 | 多模型一轮、多批次不重复、相同时间稳定、辅助轮、本机无任务、账号切换 |
| 套餐购买 | 月/年实际商品选择→确认→订单QR→测试支付回执刷新 | 取消、409、下架、未知/失败/过期QR/支付冲突、无独购积分与虚假优惠 |
| 旧导入 | 客户端/运营均无入口；旧端点404 | 正常制品导入、第三方同步、组织迁入与专家创建保持 |

安装版开机启动、系统通知与 Windows 行为必须真实环境验证，不能用 mock 或浏览器夹具宣称完成。真实支付要授权的测试渠道与测试订单，缺少渠道时登记未验，禁止擅自花费用户积分或付款。

## 9. 需求覆盖与交付门

| 判据 | 阶段 | 自动化/人工证据 |
|---|---|---|
| US-CLI-48、US-PLT-13/14 | S0/S1/S9 | 退役护栏、真实旧端点404、菜单路径不存在、正常导入/组织迁入回归 |
| US-CLI-52 | S0/S6/S9 | 隔离文件树保留/删除、占用失败、账号所有权、浏览器危险确认 |
| US-CLI-55、US-CLI-56 | S2/S4/S9 | 配置、所有未保存文件/生命周期、正式版登录项/托盘、关于状态及安装重验 |
| US-CLI-57 | S5/S9 | 时段/类型、既有通知所有权测试、真机投递/点击/拒绝 |
| US-CLI-72、US-CLI-94 | S2/S9 | 设备保存与生效范围、导航/深链/失败状态、键盘走查 |
| US-CLI-201 | S3/S9 | A/B根快照与跨账号、目录选择/不可用、产物与旧文件实证 |
| US-CLI-202 | S4/S9 | 改键/作用域/发送红绿、编辑器/输入法手动验证 |
| US-CLI-203 | S7/S8/S9 | 真实批次概览、五种订阅、实际商品/订单/支付状态 |
| US-CLI-204 | S7/S8/S9 | 稳定服务端分页、轮金额不双算、过滤/账号隔离、URL恢复 |

### 9.1 全部13个设置入口的验收

| 入口 | 完整验收，不只检查页面可打开 |
|---|---|
| 通用 | OS启动实际状态、后台/退出/唤起、所有未保存文件、任务等待与更新退出 |
| 套餐与积分 | 真实余额/来源、主/辅助轮分页、账本、购买/原订单续付、取消/续费状态 |
| 外观 | 主题/明度/字号保持，改其他设置不覆盖外观，重启与切号正常 |
| 快捷键 | 完整最终键表、录入/冲突/清除/单项/全量恢复，Monaco/IME/浮层不双响 |
| 通知 | 各开关均有真实后台生产者，测试/免打扰/重启去重/切号和失败状态 |
| 模型 | 既有模型管理、偏好/默认只读、自定义模型与密钥授权保持，不加无关配置 |
| 我的能力 | 正常制品创建/导入/授权/启停/卸载保持，旧兼容全链不存在 |
| 专家 | 既有安装/启停/卸载和鉴权定义同步保持，旧定义导入不存在 |
| 记忆 | 既有按空间查看/删除/整理与费用告知保持，默认文件根更改不重建记忆 |
| 存储 | 目录读取/选择/恢复/真实落点/旧根固定/长路径与统计失败 |
| 本地数据 | 确认/占用/部分失败/重启操作恢复，用户文件/他账号/共享数据不误清 |
| 归档 | 任务/空间归档恢复正常，恢复旧任务仍使用旧执行根 |
| 关于 | 真实版本/检查/下载/就绪状态，离开返回不丢，安装确认与重验、未配置源不假绿 |

### 9.2 不接受半成品的完成门

- 每个承诺项必须同时具备：可到达入口、真实读/写或生产者、实际消费点、失败/取消/重启边界、自动化与人工证据；只有UI、类型、桩数据或全量门绿均不算交付。
- S0登记、S1退役、S2~S8完整功能、S9全域检查同批完成；不能把核心生产者/续付/清除恢复等标为另期，不能用兼容分支、feature flag、清库或手工刷新替代根因实现。
- 后台通知、Windows/macOS正式版启动项/关闭行为、目录选择、真实测试支付属于必需真机门；缺环境时明确保持“待验收”，不得以代码完成宣布整批交付。
- 只有明确排除在本轮范围之外的功能不阻断；本轮范围内问题必须修正或停批，不隐式缩减需求。

实施交付逐条列明已验命令与行为、未验外部项、风险与单独授权；退役不存在性不代替正常导入回归，文档审核不代替功能验收。

## 10. 官方依据与当前证据边界

- [Electron app](https://www.electronjs.org/docs/latest/api/app)：loginItemSettings 官方系统集成、before-quit/will-quit、文档目录、单实例和 macOS activate。已核对本机 Electron 45.3.3 类型中对应 API；开发未打包/未签名的 macOS 启动项不能作为成功依据。
- [Electron Tray](https://www.electronjs.org/docs/latest/api/tray)：macOS 模板图、Windows ICO 建议及 Linux 平台行为；使用现有品牌资产，不引入下载式托盘主题。
- [Electron Notification](https://www.electronjs.org/docs/latest/api/notification)：isSupported 仅支持性，silent 仅抑制声音，show/click/failed 事件与 macOS 签名边界；不宣称跨平台可静默进入通知中心或可读取统一权限状态。
- [Windows GetDriveTypeW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getdrivetypew)：卷根尾部反斜杠、removable/remote/unknown/fixed区别；fixed并不保证不是USB，不能把A/B盘符作为完整移动盘判据。
- [Monaco依赖锁定](../../uwork-client/frontend/pnpm-lock.yaml)：已核对锁定monaco-editor 0.58.0及本机editor.api.d.ts的addAction/IDisposable；用公开注册与释放，不patch内部键盘实现。
- [项目测试规约](../conventions/testing.md)：定向 TDD、真实接口、前端测试边界、surefire 证据与 scoped -am。

本轮为源码/正典与官方能力的静态审核，尚无新功能实现、浏览器/安装版/支付或新计费读面实测；审核通过只表示文档可供实施，不表示功能已完整。用户批准后再进入 S0，真实数据/系统/付费验收另行确认。

## 11. 本轮复审结论与原稿处置

下列是计划缺陷及处置，不是已实施修复；正文、需求与任务已同步改到同一目标，不保留原路线作为备用。

| 级别 | 原稿实质缺口 | 已核实证据 | 文档处置与执行验收 |
|---|---|---|---|
| 主要 | 默认根初始化漏引导/恢复/冒烟；原目录校验只有系统路径相等和软驱启发式 | kernel.startLocked、auth.ensureKernel；settings缺文件不落盘；folders._ensure_out_of_redline/_looks_removable | 共用初始化、只缺文件才默认、非执行读取不全局失败；目录规则覆盖系统子树及双端真实路径，S2/S3 |
| 主要 | OS启动项误套“系统操作后写本地文件”规则，两个真源 | plan原统一setter段；官方loginItem API | OS实际状态唯一；设备文件原子写独立；S2 |
| 主要 | 专家/余额等缺后台生产者；隐藏窗口的当前会话仍被当作已查看而漏通知/误标已读 | main专家版本接口；query/billing页面读取；session-status.maybeNotify仅按activeSessionId；SessionStatusBridge按路由标读 | 单一元数据观察器；通知与已读共用真实窗口可见/焦点事实，生产者/日期去重明确；S5 |
| 主要 | 清数据后才清登录、白名单不全；阻断登录后也缺可到达的恢复面 | auth-session-store/restoreSession；WAL/密文路径；App设置登录守卫 | 清除意图先持久化，先阻断恢复/晚写再停写者删除；userData例外明确；恢复面在登录守卫前，继续/停止不需重新登录；S6 |
| 主要 | 退出未覆盖所有未保存文件，更新先启动安装器 | WorkspacePanel局部sourceDirty；updater-ipc先launchInstaller | 编辑所有权与一次退出检查；先确认/重验/停止再安装；S2/S4 |
| 主要 | 关闭付款后缺续付入口，getOrder不返回QR，仍承诺稍后支付 | PlanPurchaseFlow order=null；OrderService.getOrder只orderView(null) | 本人购买记录＋原订单重取凭据；禁止再createOrder假续付；S7/S8 |
| 一般 | summary复制余额读面，客户端仍自算差价/猜续费 | MeBilling.balance；MySubscriptionCard upgradeDue/price匹配 | 扩同一balance，金额取订单，删本地差价与猜测；S7/S8 |
| 一般 | 轮类型/精度来源与本机标题批量读取没定，账本键可撞 | V30 round_kind；RoundService.precisionSummary；ledger SQL无主键；sidebar全量读 | batch类型/金额、页内批量usage与本机lookup、命名空间事件键；S7/S8 |
| 一般 | 缓存清理只说跳过占用，无生产者登记，用户下载混目录 | main/capabilities的browser-downloads与import-staging；installer/recover持久操作 | 所有者目录分离＋创建前同一占用入口＋持久引用；不按mtime猜；S6 |
| 一般 | 阶段末挂导航、现有关于状态丢失，未验也可写收口 | 原阶段安排；updater:status仅版本/通道；About局部状态 | 阶段真实挂接、主进程更新状态、全13页与必需真机硬门；S2/S9 |

复审亦纠正一条调查归属：账号安装记录实际在 account/platform.db，设备安装记录在 install.db（CapabilityInstaller构造）；因此账号清除不新增设备库按账号删除逻辑，不把不准确的调查转述扩成实现。


## 12. 实施状态记录（2026-12-24 复核与收口，取代 2026-12-23 旧记录）

> 本节按「已验证为真 / 已推翻 / 未实施 / 待验收」四类登记，与上方复选框互为对照。**未完成或未经验收项保持未勾选；以下命令与数字均为本次会话实际运行输出。** 原 12-23 记录中与代码不符的声明已删除/改写，不保留为当前口径。

### 12.1 已验证为真（本会话取证）

| 范围 | 已验证事实 | 证据（本次会话实际运行） |
|---|---|---|
| S0 | 设计正典登记（§11.18、§5.14、§1.3 目录树/记录、client-ui/console-ui 页面）存在且链接/边界/术语通过 | `make paths-check` EXIT=0；`make guardrails` EXIT=0（8 项全过） |
| S1 客户端/内核与控制台 | 客户端旧向导/桥接/旧根探测、内核旧模块/旧路由已删除；控制台旧路由已摘除并回落；`ExpertImportIT.java` 与 `legacy-agent.json` 已删除；`DualProductLineIT` 已新增旧端点 404 负例并登记新端点 | `make client-retirement` EXIT=0；内核全量通过（含 `test_legacy_retirement.py`）；控制台路由测试 34 passed EXIT=0 |
| S2 | 设备设置逐域校验/原子写/损坏抢救；官方 Tray、后台关闭、OS 实际登录项与开发态拒写；退出检查与更新安装共用 `probeLocalState`（正确读取 running/waiting/sealed 与安装/KB 阻塞），安装前重验签名/版本/摘要，确认后才停内核/拉起安装器；关于页主进程状态与失败原因呈现；通用页实际挂载 | `pnpm typecheck` EXIT=0；定向 `app-lifecycle-hardening` / `lifecycle-logging` / `settings` / `AboutUpdate` 通过；预览浏览器实测通用/关于页 |
| S3 | 主进程存储路径预检覆盖系统目录树/数据根/真实路径（含符号链接、不可读写、macOS 挂载卷）/Windows 卷根与 UNC/网络与可移动盘；配置损坏不再静默回默认（保留标记与抢救路径）；占用统计异步 lstat 不跟链接；内核默认目录 `base/account_id/space_id` 与旧快照不变，测试覆盖安全与隔离 | `storage-settings.test.ts` 通过；内核全量通过（含 `test_default_directory.py`、space/sentinel 用例）；预览浏览器实测存储页 |
| S4 | 唯一命令注册表/冲突判定；AppShell 单一全局分发，SessionTree 固定 Alt+数字与 WorkspacePanel 全局保存监听已删；Monaco 公开 `addAction`/dispose 接入 `file.save`；打开文件缓冲/dirty/saving 收敛到窗口级工作区状态所有者，离开设置页不丢；退出检查读取全部打开文件；IME/候选/Modal/WebView/只读预览作用域处理；发送方式保留 | `basic-settings.test.ts` / `attachments.test.tsx`（旧窗口监听不触发、Monaco action 保存）/`WorkspacePanel.test.tsx` / `attachmentPanelStore.test.tsx` / `AppShell.test.tsx` / `SessionStatusBridge.test.tsx` 通过 |
| S5 | 通知单一投递服务与去重状态（写失败不伪称投递、清理直接删除无 `.removed` 残留）；会话终态（含真实窗口可见聚焦判据）、能力安装/导入终态、更新器结果、单一主进程账号元数据观察器（专家版本/余额归零与到期/续费失败/价格公告，60s 单飞、登录启动/切号退出清除停止、焦点触发、离线不快速重试、首次基线）已接线；每个通知开关都有真实生产者；隐藏/失焦当前会话不误标已读 | `notifications` 相关测试、`account-observer.test.ts`、`chat-session-read.test.ts`、`SessionStatusBridge.test.tsx` 通过；预览浏览器实测通知页 |
| S6 | 占用入口接入能力下载（独立 `capability-downloads`）/导入暂存/更新暂存并互斥清理；内核 `state/quiesce` 异步读取 KB 作业、纳入设备 `install.db` 在途安装、封账后门禁拒绝新写请求；账号清除按「检查全部打开文件与内核状态→持久化记录→挂起认证阻断恢复/晚写→quiesce→停内核→白名单删除→成功才清记录与映射」执行；白名单覆盖库/WAL/SHM/已读/通知/记忆/知识库/私有能力/派生技能/agents 内部状态/userData 四类密文与暂存，保留其他账号/共享能力/设备身份/工作文件；清除失败进入恢复面、继续不依赖已停内核、停止态阻断自动恢复直至主动认证；登录前恢复面在登录守卫前可达 | `local-data.test.ts`（含隔离文件树白名单与 12 项断言）通过；内核 `test_local_data.py` / `test_session_lookup.py` 通过；预览浏览器实测本地数据页 |
| S7 | 扩展 `GET /api/v1/me/balance`（有效含耗尽批次/来源分组/amount）；新增 `GET /api/v1/me/billing/rounds`（batch 真源/页内批量 usage/精度规则/过滤隔离校验）；`GET /api/v1/me/ledger` from/to/type 与命名空间行键/同过滤计数；`GET /api/v1/me/orders`；`POST /api/v1/orders/{id}/payment` 原订单重取凭据（本人/created/快照与订阅前置，不新建/不改单）；内核 `POST /v1/chat/sessions/lookup` 本机会话标题批量查询；`BillingSettingsReadIT` 已编写 | `mvn -q -o -DskipTests compile test-compile` EXIT=0；`mvn -q -o test -Dtest=OrderServiceTest` EXIT=0；内核全量通过 |
| S8 | 套餐与积分页：顶部套餐条（真实状态/周期/自动续费/退订/购买记录抽屉）＋余额来源摘要；`?tab=usage` 概览与 `?tab=plans` 选择弹窗；下方 `view=overview|usage|ledger` 与 page/size/筛选写 URL；来源概览累计/剩余/最近到期/剩余比例；轮用量分页/模型/精度/本机 lookup 与失败保留；账本筛选/稳定行键；套餐弹窗月年筛选/plan_id/当前不可选/配置冲突重确认/购买须知；购买记录分页与原订单继续支付（不 createOrder）；删除 `upgradeDue` 与按价格猜续费；无资源包/单购/假折扣文案；失败不回首屏、越界回最后有效页、切账号旧回执隔离 | 更新/新增 `BillingTabs` / `Billing` / `LedgerTable` / `ConsumptionTable` / `MySubscription` / `MySubscriptionCard` / `PlansPurchase` / `PlanPurchaseFlow` / `UsagePopover` / `billingUsage` 均通过；`pnpm typecheck` EXIT=0；前端全量 173 文件 / 1529 用例通过；`pnpm build` EXIT=0；预览浏览器实测概览/用量/账本/套餐弹窗与支付二维码→支付成功 |
| S9 导航与外壳 | 设置导航 13 项顺序（设置/功能/数据与安全+关于末位）、首页通用、返回应用、深链与账户行隐藏保持；预览浏览器逐页打开通用/存储/快捷键/通知/本地数据/关于/外观/模型/我的能力/专家/记忆/归档与计费各视图 | `SettingsNav.test.tsx` / `Settings.test.tsx` / 控制台检查通过；预览快照见本次会话记录 |

### 12.2 已推翻（原声明与代码不符，已按本轮实现修正或标记）

| 旧声明 | 复核结论（含本轮处置） |
|---|---|
| S2「统一退出检查已实现」「更新安装先检查」 | 原实现存在内核状态布尔计数误判与安装器先拉起；本轮已改为整数/阻塞解析并统一退出检查、安装前重验后再停内核/拉起（已修正并有定向测试）。 |
| S3「主进程系统目录树/真实路径安全预检」 | 原实现仅字符串前缀且会静默回默认；本轮已补真实路径/挂载卷/Windows 卷与 UNC、损坏标记与异步统计（macOS 负例已测；Windows/junction 负例待外部环境验收）。 |
| S4「单一命令分发、旧硬编码已删」 | 原声明与 `SessionTree` 固定 Alt+数字、`WorkspacePanel` 全局保存监听、无 Monaco `addAction` 不符；本轮已删除旧监听并接入统一分发/工作区状态所有者（已修正并有测试）。 |
| S5「通知已落地（§4.5 生产者表）」 | 原仅会话与测试通知；本轮已补能力/更新器生产者、单一账号观察器、持久去重与真实窗口可见聚焦判据、清理无 `.removed` 残留（已修正并有测试）。 |
| S6「生产者在创建文件前登记占用」「未完成清除阻断自动恢复」「账号清除完整」 | 原 `reservePath/releasePath` 仅在测试、下载混用目录、quiesce 不拦 KB/新作业、续清依赖已停内核、白名单缺密文/内部状态且残留 `.removed`；本轮已全部按计划改为单一占用入口/完整顺序/白名单/恢复面（已修正并有隔离测试）。 |
| S1「服务端旧导入整链退役」 | 原残留 `ExpertImportIT`/旧夹具与 `DualProductLineIT` 仅引用旧端点；本轮已删除残留夹具并保留/更新 404 负例，**但服务端负例尚未在真实库执行**（列入待验收）。 |
| 旧 §12.3「S7/S8/S9 尚未实施」 | 本轮 S7 服务端/内核读面与 S8 页面已实施；S9 导航/自动化已收口，仅剩外部/真机验收门未完成。 |

### 12.3 未实施

- 无已识别的功能性未实施项（S0～S8 功能均已有实现与自动化；S9 导航已整合）。仍未执行的是外部/授权验收项，见 12.4；不得以本节空白代替那些验收。

### 12.4 待验收（外部环境/授权门）

| 项 | 当前状态 | 需要的环境/授权 |
|---|---|---|
| 服务端旧定义导入端点 404 与正常专家/导入烟测（`DualProductLineIT`） | **待验收**（负例已登记未实跑） | MySQL＋专用白名单库 `uwork_e2e_settings`（本机无此库，建库需单独授权；不得用共享库冒充） |
| S7 `BillingSettingsReadIT`＋既有 `LedgerIT` 定向真实库 IT | **待验收**（测试已编写未执行） | 同上，专用白名单库 `uwork_e2e_settings` |
| 安装版开机启动/托盘/后台关闭/系统通知权限与外观/更新安装真机链路 | **待验收** | macOS/Windows 正式安装版签名环境 |
| Windows 卷类型/junction 与跨平台路径负例 | **待验收** | Windows 真实环境 |
| 真实支付渠道/测试订单与支付回调 | **待验收** | 授权测试渠道与测试订单（禁止付费） |
| 授权测试账号本地数据清除、重启恢复面继续/停止、迟到写入实证 | **待验收** | 授权测试账号与隔离目录 |
| 隔离 Electron 真机走查（目录选择、托盘、未保存退出、通知点击、清除恢复）与全 13 入口浏览器/Electron 逐条走查 | **待验收**（浏览器预览已走黄金路径与主要页面；未覆盖全部边界与 Electron/安装版） | 隔离 userData/data root 的 Electron/安装版环境 |
| S9 第 9.2 完成门（安装版/Windows/支付等必需真机门全部闭合） | **待验收** | 上述环境与授权 |

### 12.5 本会话实际运行的验证命令与结果

| 命令 | 结果 |
|---|---|
| `make paths-check` | EXIT=0 |
| `make guardrails` | EXIT=0（terms/doc-links/doc-boundary/dep-direction/kernel-budget/kernel-test-map/client-retirement/log-policy 全过） |
| `cd uwork-client/backend && uv run pytest -q` | **1243 passed**，EXIT=0 |
| `cd uwork-client/backend && uv run ruff check .` / `uv run mypy` | All checks passed EXIT=0 / Success (176 files) EXIT=0 |
| `cd uwork-client/frontend && pnpm typecheck` | EXIT=0 |
| `cd uwork-client/frontend && pnpm exec vitest run` | **173 个测试文件 / 1529 用例通过**，EXIT=0 |
| `cd uwork-client/frontend && pnpm build` | EXIT=0 |
| `cd uwork-console && pnpm exec vitest run src/__tests__/routing.test.tsx` | 34 passed，EXIT=0 |
| `make console-check` | EXIT=0（51 个测试文件 / 462 用例通过） |
| `cd uwork-console && pnpm typecheck` / `pnpm build` | EXIT=0 / EXIT=0 |
| `cd uwork-server && mvn -q -o -DskipTests compile test-compile` | EXIT=0 |
| `cd uwork-server && mvn -q -o test -Dtest=OrderServiceTest` | EXIT=0 |
| 浏览器预览（`vite --config preview/vite.config.ts --port 5199`＋Chrome DevTools）：通用/存储/快捷键/通知/本地数据/关于/外观/模型/我的能力/专家/记忆/归档、计费概览/用量/账本/套餐弹窗（筛选/当前禁用/购买须知）→确认下单→二维码→支付成功 | 页面正常渲染、无空白；归档页预览夹具未提供归档读取端点显示读取失败（非页面缺陷，既有归档组件测试通过）；预览服务器已停止 |
| 未执行的验证 | S1/S7 服务端真实库 IT（无 `uwork_e2e_settings` 库、未获建库授权）；安装版/Electron/Windows/真实支付；`pnpm smoke:*` 未执行（未启动真实内核/用户实例） |

### 12.6 剩余风险与依赖

- 服务端新读面/旧端点负例尚无真实库执行证据；在获授权创建 `uwork_e2e_settings` 前，S7 与 S1 服务端项保持待验收。
- 主进程 Windows 卷类型预检通过 PowerShell `DriveInfo` 而非内核 `GetDriveTypeW`，Windows 负例与 junction 待真机验证；内核侧仍以 `GetDriveTypeW` 兜底。
- 浏览器预览只验证了黄金路径与主要页；长路径、错误/空/禁用/键盘/焦点与 Electron/安装版验收仍未完成，S9 整批交付门未闭合。
- 真实支付、系统通知权限/点击、安装版开机启动、更新安装真机链、授权账号清除/恢复均未执行；不得以自动化绿或预览夹具宣称完成。
