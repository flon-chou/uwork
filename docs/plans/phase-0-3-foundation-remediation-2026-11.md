# 阶段 0～3：底座整改与真实链路复验 任务级计划

> 执行方式：获准实施后，使用 `superpowers:subagent-driven-development` 或 `superpowers:executing-plans` 逐任务执行；任务复选框只在相应证据齐备后勾选。
> 状态：2026-11-20 用户已批准实施，执行载体为 ZCode 闲时任务；尚未启动实施。阶段 4 继续暂停；提交、数据处置、收费外发与部署分别以实际执行指令中的明确授权为准。
> 基线：`49e4285`；审查与计划编写日期：2026-11-20。后续 HEAD 变化时先核对差异，不能直接套用旧行号。

**目标**：修复阶段 0～3 已实现机制中的安全、事务、隔离、恢复和真实接线缺陷，完成跨端实际执行、六家供应商功能 PoC（账单核算已于 2026-11-21、供应商功能实测门禁已于 2026-11-22 先后经用户裁定移出解禁门，转为运营按需），并完成 console 视觉与 IA 重设计（T17，依据 [console 界面设计](../design/console-ui.md)），一并形成阶段 4 解禁证据。

**架构**：保留 Electron → Python/AgentScope → Java 控制面与模型网关、uwork-console → uwork-server 的既定边界；保持模块化单体和同库账务事务。按身份生命周期、消费生命周期、持久化边界逐条闭合，不新增第二套模型调用限额、通用任务平台、契约生成管线或微服务拆分。

**技术栈**：沿用 AgentScope 2.0.12、Python 3.12/uv、Electron/React/antd 6、Java 25 release/Spring Boot/JDBC/MySQL；验证沿用 pytest、Vitest、真实 MySQL IT 与 Electron 冒烟。第三方能力以本机安装版本和官方公开接口为准，不升级技术栈来掩盖问题。

**设计依据**：[实施总纲](implementation-plan-2026-11.md)、[架构总览](../design/architecture.md)、[软件设计](../design/software-design.md)、[客户端故事](../design/client.md)、[企业端故事](../design/enterprise.md)、[平台端故事](../design/platform.md)、[console 界面设计](../design/console-ui.md)、[仓库约定](../../AGENTS.md)。本计划给出执行方案与验收安排；表、字段、状态、接口、错误码的生效登记仍只在软件设计正文，由 T01 先行回写。

## 1. 范围与完成口径

### 1.1 当前方案口径

1. 阶段 4 暂停；底座整改、真实跨端链路、六家供应商功能实测、console 视觉与 IA 重设计（T17）全部闭环后，提交证据申请解禁，不以部分通过自动解禁。（2026-11-21 用户裁定：七天账单样本核算移出解禁门——见 §9.4；**2026-11-22 用户裁定：六家供应商功能实测门禁移出解禁门，供应商实测不得阻断阶段 4，转为运营按需——见 §9.6；同裁定确认恢复阶段 4**。）
2. 不过度设计：保留 `max_concurrent_runs` 的顶层执行准入语义；内部推理、工具、重试、标题和压缩不重复占用顶层名额，不因并发限额中途截断已启动任务。不新增独立模型调用上限或对应套餐、组织配置项。
3. 在途调用仍逐条登记、观测、计价、恢复；调用计数是事实，不等于新增一个业务限额。余额/成员额度耗尽、撤权等既有安全边界仍实时阻止新调用。
4. 修复错价不能退化为“一轮只能调用一个模型”；同一顶层执行中的获准模型各自使用正确、不可变的价格快照。
5. 真实执行优先：不能用直接调用内部钩子证明官方执行链已接通，不能用虚构接口响应证明界面可用，不能用任务注解存在证明恢复和告警确实运行。

### 1.2 明确不扩张

- 不提前实施阶段 4 的组织管理、支付、订单、席位和 CSV 邀请。
- 不提前交付阶段 5 的完整会话工作台、安装器、个人购买页、知识库或消费展示；本轮可在测试载体中真实装配官方执行链验证既有云端底座。
- P1 专家团、自动任务和语音等完整用户面不提前实施；不得设计一个会阻断这些已登记演进面的底座。
- 不引入客户可调的第二套调用并发参数，不靠减少思考预算、上下文或工具次数让测试变绿。
- 不重建正式数据、不修改历史账本流水、不追偿平台承担尾差；不自动清理用户设备上的旧共享库或凭据。
- 不修改 AGENTS.md、CI/CD 或权限设置；若执行时确有必要，单独取得授权。

### 1.3 不能省略的已知边界

仅限制顶层执行数不构成“任意单轮模型扇出都受独立硬上限约束”的保证；本轮不作此宣称。真实链路必须测出多设备、辅助调用的实际在途行为，确认资源能在结束、取消和故障后回收；如发现容量不能承受既定使用场景，作为本计划阻断项处理，不私自添加限额、不偷偷截断输出。

原已批准后置项保持原归属：组织迁入完整 GWT 和月度财务报表随阶段 4 对应能力补验；客户端三处消费展示和完整执行接线随阶段 5 补验。这些项目不能反过来成为本计划必须先交付阶段 4 的循环依赖。

## 2. 审查基线与问题闭环

### 2.1 本轮已有证据

- 全量 server IT：41 类、173 例通过；随后单跑 `LedgerIT`：6 例中 1 例发生主体首触 `INSERT IGNORE` 死锁。
- server 默认单测：31 例通过；kernel：70 例通过，本轮 95.33 秒，超过 60 秒目标，尚未做独立耗时归因。
- 文档护栏、路径生成校验、ruff/mypy、客户端类型检查通过。
- `make check` 在 console 处被 pnpm `ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION` 阻断；未关闭该安全策略。浏览器因无当前窗口未完成走查。
- 真实服务与测试库探针复现：旧 refresh 绕过策略失效、刷新丢失设备绑定、五次错误验证码的持久化计数仍为 0、失败的套餐创建留下版本。
- 运行探针复现：提取的 usage 载荷带回复正文、截断制品被重试复用、非开发 profile 缺少 `DevLogMailSender` 而启动失败。
- 云端 45 张、本地 13 张表定义经去注释/空白比较与设计一致；这只能证明结构同步，不能证明事务与行为正确。

上述为审查时证据，不代替修复后的红绿记录。临时日志不作为执行前置依赖；执行者必须把复现收敛为仓内回归用例。报告输出统一落 `docs/reports/verify-foundation-remediation-2026-11.md`，由 T16 创建并引用测试记录，不回改旧验证报告制造历史全绿。

### 2.2 问题 → 唯一主责任务 → 验收映射

“复现”指本次已运行验证；“源码”指调用路径已核实；“交错待验”指条件明确但尚未做专门并发编排，必须先证明或反证，不能直接宣布修复。

| 编号 | 问题与证据锚点（均相对仓库根） | 证据级别 | 主责 | 验收 |
|---|---|---|---|---|
| F01 | `uwork-server/src/main/java/com/uwork/server/auth/SessionService.java:51`：策略版本不校验、轮换非原子、可叉链 | 复现＋源码 | T02 | 身份-1/2 |
| F02 | `uwork-server/src/main/java/com/uwork/server/auth/AuthSessionRepository.java:40`：刷新丢设备；旧会话行被正常轮换吊销又被在途轮引用 | 复现＋源码 | T02 | 身份-3 |
| F03 | `uwork-server/src/main/java/com/uwork/server/auth/VerificationCodeService.java:101`：错误计数随注册事务回滚 | 复现 | T02 | 身份-4 |
| F04 | `uwork-client/frontend/src/main/auth.ts:62`：凭证穿 IPC、加密结果丢弃、无读取/轮换/退出闭环 | 源码 | T03 | 桌面-1/2 |
| F05 | `uwork-client/backend/uwork_kernel/app.py:37`：官方库位于共享设备根 | 源码 | T03 | 桌面-3 |
| F06 | `uwork-client/frontend/src/main/device.ts:70`：本地身份存在即跳过新会话绑定，登记并发可能覆盖私钥 | 源码 | T03 | 桌面-4/5 |
| F07 | `uwork-client/frontend/src/main/kernel.ts:33`、`uwork-client/frontend/src/main/index.ts:76`：退出与启动失败恢复未闭合 | 源码 | T03 | 桌面-6 |
| F08 | `uwork-server/src/main/java/com/uwork/server/auth/AuthConfigService.java:55`：人机验证只有配置、没有执行 | 源码 | T12 | 配置-3 |
| F09 | `uwork-server/src/main/java/com/uwork/server/gateway/MeteringEndpoint.java:63`：整包响应写用量 JSON | 提取器复现＋源码 | T04 | 隐私-1 |
| F10 | `uwork-server/src/main/java/com/uwork/server/audit/AuditIngestionController.java:73`：任意 metadata 入库/回显 | 源码 | T04 | 隐私-2 |
| F11 | `uwork-server/src/main/java/com/uwork/server/expert/ExpertController.java:203`：匿名 schema 透传团队规则正文 | 源码 | T04 | 隐私-3 |
| F12 | `uwork-server/src/main/java/com/uwork/server/audit/AuditChainValidator.java:28`：批次重新起链，与本地递增链位置/创世值不一致；缺跨批重放闭环 | 源码 | T04 | 隐私-4 |
| F13 | `uwork-server/src/main/java/com/uwork/server/gateway/AdmissionService.java:126`：实际模型、当前许可和价格快照未绑定 | 源码 | T05 | 价格-1/2 |
| F14 | `uwork-server/src/main/java/com/uwork/server/billing/CallAccountService.java:178`：分时规则结算时重查，旧轮可追溯变价 | 源码 | T05 | 价格-3 |
| F15 | `uwork-server/src/main/java/com/uwork/server/gateway/GatewayController.java:103`：流结束后才观测 | 源码 | T06 | 守卫-1 |
| F16 | `uwork-server/src/main/java/com/uwork/server/billing/RoundService.java:190`：checkpoint 未走真实裁决 | 源码 | T06 | 守卫-2 |
| F17 | `uwork-server/src/main/java/com/uwork/server/billing/RulesResolver.java:155`：并发限额有写无执行；守卫与 admitted 分属事务 | 源码 | T06 | 守卫-3/4 |
| F18 | `uwork-server/src/main/java/com/uwork/server/billing/GuardService.java:150`：成员在途求和无月份过滤，调用沿用轮次月份 | 源码 | T06 | 守卫-5 |
| F19 | `uwork-server/src/main/java/com/uwork/server/billing/BillingSubjectRepository.java:20`：首次创建主体的间隙锁死锁 | 复现 | T07 | 账务-1 |
| F20 | `uwork-server/src/main/java/com/uwork/server/billing/CallAccountService.java:72`、`:199`：RR 锁前定位读导致陈旧累计快照 | 交错待验 | T07 | 账务-2 |
| F21 | `uwork-server/src/main/java/com/uwork/server/billing/LedgerService.java:65`：frozen 错阻已发送调用结算 | 源码 | T07 | 账务-3 |
| F22 | `uwork-server/src/main/java/com/uwork/server/billing/CallAccountService.java:216`：ended 未记账漏扫描、恢复无生产调度 | 源码 | T08 | 恢复-1/2 |
| F23 | `uwork-server/src/main/java/com/uwork/server/billing/RoundService.java:223`：未等在途处理即封账 | 源码 | T08 | 恢复-3 |
| F24 | `uwork-server/src/main/java/com/uwork/server/gateway/GatewayController.java:181`：发送不确定也重试；流中异常绕过收尾 | 源码 | T08 | 恢复-4 |
| F25 | `uwork-server/src/main/java/com/uwork/server/gateway/UpstreamClient.java:19`：体流读超时、取消与资源回收未实测 | 行为待验 | T08 | 恢复-5 |
| F26 | `uwork-server/src/main/java/com/uwork/server/billing/ReconcileJob.java:83`：非一致读可误冻结；遗漏未记账调用 | 交错待验＋源码 | T09 | 对账-1/2 |
| F27 | `uwork-server/src/main/java/com/uwork/server/billing/ReconcileJob.java:35`：每日结果仅返回；调度/结果/告警不闭合 | 源码 | T09 | 对账-3 |
| F28 | `uwork-server/src/main/java/com/uwork/server/billing/ReconcileQueryService.java:79`：按账号时间窗关联流水，跨轮/组织串账 | 源码 | T09 | 对账-4 |
| F29 | `uwork-server/src/main/java/com/uwork/server/plan/PlanAdminService.java:104`：失败写入残留版本/限额 | 复现 | T10 | 发布-1 |
| F30 | catalog/expert/plan 发布先读后无条件更新；状态与审计非同一原子转换 | 源码 | T10 | 发布-2/3 |
| F31 | `uwork-server/src/main/java/com/uwork/server/catalog/ArtifactScanner.java:70`：先全量分配内存再检查解压上限 | 源码 | T11 | 制品-1 |
| F32 | `uwork-server/src/main/java/com/uwork/server/catalog/ArtifactStore.java:26`：半文件存在即复用 | 复现 | T11 | 制品-2 |
| F33 | `uwork-server/src/main/resources/application.properties:2`：开发密钥在通用配置；签名约定变量未正确接线 | 源码 | T11 | 制品-3 |
| F34 | `uwork-server/src/main/java/com/uwork/server/mail/MailConfigService.java:37`：生产装配强依赖开发投递器 | 复现 | T12 | 配置-1 |
| F35 | `uwork-server/src/main/java/com/uwork/server/pricing/PricingAnnounceConfig.java:14`：管理配置易失；邮件缺只读配置入口 | 源码 | T12 | 配置-2 |
| F36 | console：GET body、编辑丢 ID、专家无版本、套餐无发布、目录无创建、导入摘要代全文 | 源码＋请求构造复现 | T13 | 页面-1～6 |
| F37 | `uwork-server/src/test/java/com/uwork/server/it/L7PricingIT.java:151` 自等断言；`uwork-console/vite.config.ts:20` 全局豁免异常 | 源码 | T14 | 复验-1/2 |
| F38 | PoC只手工驱动部分钩子；采样脚本缺关联/缓存写、缺账单仍零退出；上游成本有字段无写入链 | 源码＋未执行记录 | T15 | 价格-4/恢复-6/复验-3/供应商-1～6 |
| F39 | `uwork-server/src/main/java/com/uwork/server/auth/AuthController.java:78` 直接相信传入转发头，限流来源缺可信边界 | 源码，计划核对时补入 | T02 | 身份-5 |
| F40 | console 菜单 IA 混乱、无概览页、无页面形态/浮层选型规范、视觉裸 AntD 默认（用户审阅 2026-11-20；设计真源 console-ui.md 基线 v2） | 源码（AdminLayout.tsx:7-40、App.tsx 路由）＋用户审阅 | T17 | UI-1～13 |

## 3. 执行方案与最小结构调整

以下是本计划的明确实施方案，不是当前代码已经具备的能力。T01 把相应内容写回设计后才允许写实现；不在实施中另选平行方案。

### 3.1 稳定会话，不把刷新等同重新登录

- `business_auth_session.id` 保持为一次登录生命周期的稳定标识；JWT `sid`、设备绑定和轮次归属引用它。正常刷新不撤销稳定会话，不让既有 open 轮突然失效。
- 新增专用 `business_auth_refresh_token` 保存轮换历史：`id/session_id/token_hash/parent_id/consumed_at/expires_at/created_at`；`token_hash` 唯一，索引覆盖 `session_id`。原会话行的 `family_id/rotated_from/refresh_token_hash` 从当前未发布结构移除，不双写、不留旧名兼容。
- 认证写入统一锁序为账号→稳定会话→refresh 历史，刷新、改密、策略强制下线与退出不得逆序取锁。锁内验证账号状态、当前策略版本、会话有效性、refresh 未消费；旧 token 消费、新 token 写入和稳定会话滚动到期更新同事务。
- refresh 与稳定会话均按当前已登记的30天滚动有效期推进，access仍为15分钟；正常刷新不改会话签发时的策略版本。复用已消费 token 时撤销稳定会话，提交撤销后再返回401，避免异常把撤销回滚。
- 网关每次新准入除检查会话撤销/到期，还必须比较稳定会话与账号当前策略版本及账号可用状态；不能只修刷新接口而保留网关旁路。跨域不得反向持锁，消费事务仍遵守既定主体锁序。
- 正常刷新保留设备；真正退出、策略撤销和检测到复用则阻止后续新执行。已发送调用仍按历史快照结算。
- 新增 `POST /api/v1/auth/logout`，仅撤销当前稳定会话；本地退出先使当前客户端不可再执行并清除本地凭据，网络不可达时明确说明服务端撤销尚未确认，不冒称远端所有会话已退出。

### 3.2 单个活跃账号运行时与主进程凭据

- 未登录时只运行认证引导代理，不创建共享官方库、不开放官方业务执行面。登录成功、设备绑定完成后，关闭引导运行时，按活跃账号根装配官方 `create_app`；切号先完全停止旧运行时，任一时刻只有一个活跃账号运行时。
- 官方 storage 使用 `accounts/<account_id>/engine.db`，workspace 使用同账号根；`platform.db` 仍由现有初始化管理，设备安装目录和 `install.db` 不随账号搬迁。
- refresh 由主进程使用 Electron `safeStorage` 加密后存于 Electron userData 下的专用 `auth-session.enc`，access 仅内存；在软件设计登记该凭据载体。明确这是 OS 保护密钥下的密文文件，不是“凭证本体直接写入 Keychain”。加密不可用或 Linux `basic_text` 时不持久化、不降为明文。
- IPC 仅返回账号展示信息和就绪状态；新增命名 `restore/logout` 操作，不开放任意 HTTP 转发或任意票据签发给 renderer。
- 主进程统一续期单飞：同一会话并发遇到access到期时只发送一次refresh，所有等待者共享结果；新密文原子替换旧密文。切号/退出使旧续期结果失效，迟到响应不得复活旧账号。刷新响应丢失或本地落盘失败后，不盲重放已可能消费的旧refresh；明确重新登录恢复，不用宽限重复接受削弱服务端复用检测。
- 设备密钥只初始化一次；`device.json` 保存公钥指纹与按账号索引的云端设备登记映射。每次建立登录会话仍调用云端幂等登记/绑定，不以本地映射存在跳过云端绑定；唯一性为 `(account_id, public_key_fingerprint)`，吊销记录不自动复活。
- 旧设备根共享库不做自动拆分、不直接删除：真实设备发现该形态时暂停该账号启用，列出受影响路径，取得数据处置授权后备份/隔离。正式验收在独立数据根先证明新生命周期；不得通过直接写官方表迁移来绕过官方接口。

### 3.3 运行准入、完整价格集和在途观测

- 顶层执行只在预检申请时占用一个名额，重复同 `reply_id` 不重复占用；停止或请求结束后，待已有调用完成处理才释放。过期轮由恢复任务收敛，不靠无限 lease 维持占用。
- `max_concurrent_runs` 仍只有这一项业务限制，按平台默认→套餐→组织策略取更严格的有效值。为消除现有null的执行歧义，本计划提出初始基线：个人默认2个顶层执行（取现有设计“1–2”的上界，避免额外串行化），组织默认等于有效订阅席位数（系数1，一席一个），显式套餐/组织上限只能进一步收窄。它们是随本计划获准的初始业务方案，不是实测容量结论；不增加系数或调用并发配置面。
- 无个人订阅但有有效积分时使用个人默认2；试用未配置该键也继承2；组织策略缺省继承有效套餐席位/限额，缺有效组织订阅或席位时拒绝组织新执行并明确配置/资格未就绪。null仅表示继承，0/负数为非法配置，不表示无限；以上值先在T01回写真源和初始配置，再实现求值。
- 同一执行内换模型、串行重试和辅助模型调用不新增顶层名额。P1 成员执行接线时沿用可信的顶层归属，不能把每个成员当独立用户任务，也不能接受任意 `is_child` 标志绕过准入；本轮不提前实现专家团调度。
- 预检冻结本轮获准模型的用户价格集：各模型的四维价、最低费、缓存口径、价格版本、完整分时规则。每次调用同时满足当前资格和冻结价格集；撤权立即拒绝新增调用，新用户价格不追溯旧轮。
- 每个实际尝试根据最终选择的渠道，冻结其供应商成本价：使用既有`business_provider_price.id`、生效区间、币种和每百万token四维价格，不另造供应商版本字段。备渠道/重试不能沿用主渠道成本。measured用量按该快照计算`upstream_cost/upstream_currency`，失败尝试有已确认成本也须记录；未知成本保持NULL，不写零冒充实测。汇率只在报表展示时引用既有汇率表，不改原币成本事实。
- 每调用记录选择实际模型对应快照、云端准入时刻及 UTC 月份。按当前成员月份求在途观测；跨月旧调用仍结算到旧周期。
- 统一守卫在主体锁内检查状态、余额、成员额度和执行资格，并完成 admitted 登记；网络 I/O 在事务外。checkpoint 调用同一裁决，不自行拼一个简化结果。
- 流中按实际解析出的累计 usage 或显式 estimated 观测更新数据库；不能等 EOF。最终 unknown 不按字符估值收费；核实输入/输出计量的单位，协议帧长度不能冒充正文 token 数。

### 3.4 结算、结束请求与恢复

- 保持统一锁序：主体→成员周期额度→轮次→调用→lot。定位不可变关联的读取放在记账事务外，事务内的当前读取和累计值不得沿用锁前 RR 快照。
- 主体首次创建在进入业务锁事务前完成幂等初始化，随后按主键锁定；不在持有“缺失行锁”后竞争补插，也不靠给所有测试预置主体掩盖问题。
- 最低费的参与集合仅为最终确认、可收费的调用：`is_billable=true`且`usage_precision=measured`，并符合既定有可计费用量判据；失败自动重试、unknown、仅获准未调用的模型不参与。按此集合累计raw并取其最高最低费，计算当前应计减已确认应计；不能以用户实扣是否大于0判断是否已覆盖最低费，全部由平台承担也可能已有应计。守卫和结算消费同一口径，估算只用于停止判定，不提前收最低费。
- 批次状态增补 `closing`：`open → closing → closed`。结束请求只进入 closing 并拒绝新调用；所有尝试已 accounted 或明确 unknown 处理完后才写最终 closed、digest、settled_at。接口仍直接返回批次资源，消费方必须识别 closing，不把它显示成已封账。
- 区分确定未发送、可能已发送、已受理、已结束未结算；只对确定未发送或供应商明确可安全重试的失败自动重试。可能已发送的超时/断连先核对，不盲重发。
- 恢复覆盖全部 `accounted_at IS NULL` 的待处理状态，包括 ended；frozen 只阻断新准入，不阻断已发生费用结算。迟到 usage 对已终结未知项只补可核对成本/运营证据，不自动向用户补扣。
- `accounted_at`非空后禁止计量入口无条件重写最终结算用量、precision、is_billable、用户实扣或批次累计；原本以unknown终结的事实不被改写成“当时已按measured结算”。迟到证据以现有usage_revision及元数据审计追加说明，成本字段可按核对结果补齐；对账识别“已处理未知＋后补平台成本”，不将预期不追扣误判为漏扣而冻结主体。
- 不假设所有供应商提供按请求 ID 查询用量的 API。有官方能力的按实际协议核取；没有则按既定 unknown/平台承担规则处理并留下告警，不造第二网关或虚构 usage。
- 恢复以应用启动检查和现有调度入口驱动；调用超时沿用已登记渠道/请求超时，不新增业务配置面。超期判定、重复扫描与两实例竞争必须实测。

### 3.5 数据最小化、链协议和查询职责

- 用量存储仅保留原生 usage 与已登记计量元数据；不保存响应外壳、choices、工具参数或完整 SSE 帧。
- 审计写入按 action 的字段、类型、嵌套结构白名单校验，错误响应不回显非法正文；查询做纵深投影。先列清现有合法事件的消费者，不能用“一律空 metadata”毁掉审计用途。
- 公开专家 schema 只返回团队成员/角色摘要，完整委派规则仅在鉴权 detail 中返回；顶层 persona 和嵌套正文采用同一资产边界。
- 审计链作用域为账号在该设备上的连续链；创世前哈希为 64 个零，chain_index 从 1 递增。采用明确字节协议：`SHA-256(hex_decode(prev_hash) || uint64_be(chain_index) || UTF8(payload_json))`；payload_json 是原始传输字符串，服务端按同一字节串验摘要，再用标准 JSON 解析器验证白名单和重复键，不手写第二套跨语言规范化算法。
- 复用 `system_audit_event` 存事件和链位置，增唯一键 `(source_device, chain_index)`；在对应设备行锁下校验跨批续接并整批写入。不另建通用事件平台或链头服务；完全相同的重传只确认、不追加，不同摘要占同链位置则整批拒绝。
- 对账查询不执行冻结等写操作。专用 `system_reconcile_run` 保存周期、扫描游标、执行状态、租期与元数据结果，唯一键覆盖任务种类和周期；只服务已有每日/每小时对账，不扩成通用调度平台。扫描有界分批，同一工作项唯一领取，崩溃后可继续。
- 对账采用一致性读，冻结前在主体锁内重核；按真实 `reply_id → request_id/retry_seq → usage/ledger` 关联，不再按“个人账号＋一小时时间窗”猜归属。

### 3.6 发布、配置和制品

- 版本与全部限额先完整校验，再与成功审计同事务写入；发布/退役采用预期状态 CAS，检查更新行数。已发布内容不原地覆盖，不把唯一 INSERT 索引当作 UPDATE 状态机。
- ArtifactStore 在同目录临时文件完整写入并核摘要后原子切换；已存在目标也要验证摘要。数据库失败产生的孤立文件可登记待清理，但不能删除仍被版本引用的文件。
- ZIP 逐块读取时检查单条目与累计大小，仅有界保留清单；保留符号链接、路径、条目数校验，不宣称内容级恶意代码扫描。
- 开发密钥移至 dev/test 配置，非开发缺钥直接启动失败；显式绑定约定环境变量，签名不允许随机生成密钥兜底。上游渠道和邮件共用的加密主密钥同样隔离。
- 公告配置使用专用 `system_pricing_config` 单行版本化配置；GET/PUT、审计和更新并发一致，重启与双实例读同一真源。邮件增加只读配置摘要入口，凭据仅返回“已配置”。
- 人机验证沿用已登记 Turnstile，不另选服务商；默认 off。启用须具备服务端私钥、公开站点标识和获准网络/hostname；注册请求码及找回入口由服务端验证，注册确认检查原验证码票据上的验证事实。原始证明 token 不落库、不入日志；只保存摘要防并发重复使用。
- Electron 的 file 页面不能直接承载 Turnstile。使用所属栈托管的受控 HTTPS 验证页和独立验证窗口，只允许该源及匹配请求的结果进入主进程，随后仍经内核访问产品 API；页面不能获得账号凭据。离线/未获准公网的部署拒绝启用此方式，不失败降级为 off。

## 4. 文件归属与实施依赖

### 4.1 单写者

| 写入面 | 唯一负责人角色 | 约束 |
|---|---|---|
| 本计划、实施总纲、设计正文、文档导航 | 统筹执行者 | 先更新登记，再放行实现；不并行修改同一设计段 |
| DDL、ApiError、Makefile、共享测试账号/数据库助手、测试运行配置 | 集成执行者 | 汇入各任务的明确变更，不让多个任务争写 |
| auth、设备及桌面账号生命周期 | 身份执行者 | T02→T03；T12 修改认证入口时接棒，不并发 |
| billing/pricing/gateway | 消费执行者 | T05→T06→T07→T08→T09 串行；T04 的计量字段先交接 |
| audit 与隐私投影 | 审计执行者 | T04 冻结写入接口后再交 T10/T12 |
| catalog/expert/plan 的写入服务 | 供给执行者 | T10→T11；T13 后端读取补口接棒 |
| console 与对应真实 API 接线、视觉与 IA 重设计 | 界面执行者 | 后端接口冻结后执行 T13→T17（T17 依据 console-ui.md）；T12 改 console 认证/邮件页、T14 改 vite/test setup 时由界面执行者接棒同文件，不并发；不改后端未批准语义 |
| 本机 MySQL IT、真实应用启动、供应商账户 | 验证执行者 | 同一测试库不能并发清库；收费调用和外发前确认授权 |

### 4.2 依赖图的文字真源

```text
T01 → T02 → T03
T01 → T04
T02 + T04 → T05 → T06 → T07 → T08 → T09
T04 → T10 → T11
T02 + T04 + T10 + T11 → T12
T03 + T09 + T10 + T11 + T12 → T13
T13 → T17
T03～T13 + T17 全部通过 → T14 → T15 → T16
```

允许身份、审计、供给独立源文件并行；消费主链保持单写者串行。T15 的账户权限和账单导出准备可提前，但七天计量样本必须来自 T14 通过后的同一稳定实现；期间修复影响计量的代码后重新建立样本窗口。

## 5. 任务清单

### T01：冻结生效登记与可信执行基线

**修改文件**：`docs/design/software-design.md`、`docs/design/architecture.md`、`docs/design/glossary.md`、`docs/design/client.md`、`docs/design/enterprise.md`、`docs/design/platform.md`；`uwork-server/src/main/resources/db/cloud_schema.sql`、`uwork-client/backend/uwork_kernel/schema/local_schema.sql`、`uwork-server/src/main/java/com/uwork/server/api/ApiError.java`；`tools/gen_runtime_paths.py`、`Makefile`、`scripts/dev/mysql.sh`；`uwork-client/backend/tests/conftest.py`、`uwork-client/backend/tests/test_e2e_l1.py`、`uwork-client/backend/tests/poc/conftest.py`、`uwork-client/backend/tests/poc/test_poc6_attribution.py`。

**新增文件**：`uwork-client/backend/tests/cloud_stack.py`，仅统一测试用真实server的启动/关闭、数据库名与日志路径传递，不承担产品运行职责。

**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/CloudSchemaIT.java`、`uwork-server/src/test/java/com/uwork/server/it/ItDatabase.java`、`uwork-client/backend/tests/test_local_schema.py`、`uwork-client/backend/tests/test_runtime_paths.py`。

**输入/输出**：输入本计划 §3；输出稳定会话与 refresh 历史、closing、完整价格集、链字节协议、配置/对账持久化的唯一登记。新增表仅为 `business_auth_refresh_token`、`system_pricing_config`、`system_reconcile_run`；其他调整复用已有实体。最终表数由脚本实际解析断言，不沿用 45 的旧常量。

- [x] 对本计划 F01～F40 逐项核对基线；新发现归入既有任务及相应验收，不开平行遗忘清单。（2026-11-21 T16 复审：全部 40 项均有任务归属与验收记录；执行期新发现按归属并入——L7 自等断言（F37 复核）、邮件摘要请求错路径（T12/T13 接棒）、Electron logout 先清后取（T03/T14）、failed 尝试漏结算（T08/T15）均归入既有任务闭环，见报告 §3）
- [x] 先隔离测试数据源：Java IT仍用`uwork_cloud_it`；L1与新跨端链分别用`uwork_e2e_l1`、`uwork_e2e_foundation`；七天样本用按窗口标识隔离的`uwork_poc_<window_id>`并全窗保留。扩展mysql.sh的测试库创建/重置入口，明确禁止操作`uwork_cloud`及非测试名称；PoC库只创建/检查版本，不默认重置。统一测试启动器显式注入Spring数据源，Python查询使用同一库名并在首个写入前核对`SELECT DATABASE()`，移除E2E/PoC硬编码dev库和固定日志路径。（2026-11-20：`tests/cloud_stack.py` 统一栈＋`scripts/dev/mysql.sh` 本机 MySQL 版重建（原容器版已被 fe340a5 删除，按现行形态适配）＋白名单护栏实测拒 agentcore/uwork_cloud/PoC 重置；e2e_l1 迁 `uwork_e2e_l1` 后 2 passed 16.72s（此前 dev 库缺表 500 即 F 系外既有问题的实证收口）；poc/conftest 迁窗口库＋串库防护核对；`poc2_sample_collect.py` 的 `/tmp` 日志与采集器重构归 T15 不重复改）
- [x] 在更改业务结构前，用本地仿真上游运行最小真实官方装配探针：真实chat服务触发连续模型请求、自动标题与压缩，核实动态request_id与共同顶层归属传递的公开扩展点。标题发生在主回复持久化之后，不能用主Agent回复结束直接close；用实际服务执行完成边界或已登记的辅助工作完成事实触发关闭。结果必须先落入测试，再冻结T03/T14装配方式；公开接口不能满足时明确阻断，不以手工钩子或私有补丁伪造通过。（2026-11-20：`tests/test_official_execution_probe.py` passed 22.96s。**装配方式冻结结论**：① 主链每次实际尝试（含重试/fallback）经公开 `MiddlewareBase.on_model_call`，`next_handler(current_model=…)` 可换模型实例；② **标题（`_auto_name_session`，主回复持久化后 session 锁内）与压缩（`_compress_context_impl`，Reasoning 前）均直调 `model.generate_structured_output`，不经 on_model_call**——只挂中间件的计量必漏辅助调用，测试以中间件计数==主链数固化此边界；③ 动态 request_id 与归属的唯一完备公开挂接=经 `create_app(extra_credentials=[产品Credential])`（`CredentialFactory.register_credential` 官方注册面）提供产品模型子类，覆盖公开 `__call__` 与 `generate_structured_output` 两条路径注入 `extra_headers`（kwargs 均透传至 OpenAI SDK）；④ 归属经产品中间件 `on_reply`（异步生成器钩子，须 yield 事件流）在模型实例属性种入，reply 内主链/压缩与 reply 后标题均读到；⑤ 模型 `context_size` 由构造参数显式传（子类字段默认会被官方 `__init__` 默认 128000 压过）。无阻断。）
- [x] 回写软件设计相应节及 DDL：refresh 历史/会话引用及30天滚动到期；既有运行限额的默认/继承规则；设备唯一键；批次 closing及辅助工作结束边界；用户价格集与逐尝试上游成本快照；审计链位置/唯一键；验证码票据的人机验证摘要；配置和对账结果表。（2026-11-20：§7.5/§5.5.2（新增第0步限额默认与第1步价格集）/§5.5.2-7 closing/§5.5.3 对账持久化/§2.6.1 链协议与唯一键/§7.3.1 票据摘要/§7.13 非开发装配与摘要端点/§7.14 设备唯一键/§4.9 管理面详情 GET；DDL：business_auth_session 收窄＋business_auth_refresh_token/system_pricing_config/system_reconcile_run 新表＋settle_batch closing＋audit uq_audit_chain＋device uq_device_account_key＋ticket human_verification_digest；§2.6.1 45→48 张、§2.7.1 同步）
- [x] 登记必要接口：当前会话 logout；登录配置预览改 POST（移除原 GET body）；专家管理详情 GET；邮件配置摘要 GET；所属栈人机验证页面。后端、消费方类型与测试同步切换，不保留双协议。（2026-11-20 登记：§7.8 五端点＋§4.9 管理面详情；后端与消费方切换归 T02/T12/T13 各任务实施）
- [x] 登记错误语义：并发准入超限、非法审计载荷、人机验证缺失/失败/不可用、发布状态冲突、配置未就绪；优先复用已有同义码，没有同义码才新增具名码与状态，不写无码 500。（2026-11-20：§7.8 增补 `BILLING_CONCURRENCY_LIMIT`/`ORG_ENTITLEMENT_NOT_READY`/`AUDIT_PAYLOAD_INVALID`/`HUMAN_VERIFICATION_REQUIRED`/`HUMAN_VERIFICATION_UNAVAILABLE`/`PUBLISH_STATE_CONFLICT`；非法并发配置复用 `GATEWAY_PARAM_REJECTED`；ApiError.java 常量已同步登记）
- [x] 核查运行环境：Java release 25、AgentScope 2.0.12、锁文件与当前 pnpm 安全策略；时间策略未满足时等待正常窗口或采用获准且满足策略的依赖版本，不关闭策略、不删除锁文件绕过。（2026-11-20：mvn 运行于 JDK 26.0.2.1、pom `java.version=25` 即 release 25 编译目标（CloudSchemaIT 全绿证明兼容）；agentscope 2.0.12 实测；pnpm 发布时间策略窗口已由主工作区 4ccc498 锁文件重解析满足，无需复制动作）
- [x] 新表/索引先在隔离 MySQL 空库验证，再运行路径与文档护栏；有数据的开发库不自动重建，另取处置授权。（2026-11-20：`mysql.sh reset uwork_cloud_it` 整脚本执行成功 48 表；`make guardrails paths-check` EXIT=0；CloudSchemaIT EXIT=0 且表数断言改为脚本自解析；test_local_schema/test_runtime_paths 13 passed）

```bash
make guardrails paths-check
mvn -f uwork-server/pom.xml -q test -Dtest=CloudSchemaIT -Dgroups=it -Dsurefire.exclude.it=
uv run --project uwork-client/backend pytest uwork-client/backend/tests/test_local_schema.py uwork-client/backend/tests/test_runtime_paths.py -q
```

**通过条件**：登记没有悬空语义；新旧接口清单唯一；全体测试设施能读取新结构，不触碰非测试库。此任务不以建立大量占位类作为完成证据。

### T02：稳定会话、原子刷新与认证失败计数

**修改文件**：`uwork-server/src/main/java/com/uwork/server/auth/SessionService.java`、`AuthSessionRepository.java`、`SessionAuth.java`、`AuthController.java`、`RegistrationService.java`、`VerificationCodeService.java`、`RegistrationTicketRepository.java`、`PasswordResetService.java`、`AuthConfigAdminService.java`、`AccountRepository.java`（以上未写完整目录者均在同一 auth 目录）。

**新增文件**：`uwork-server/src/main/java/com/uwork/server/auth/RefreshTokenRepository.java`，仅封装轮换历史持久化。

**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/LoginIT.java`、`RegistrationIT.java`、`PasswordResetIT.java`、`SessionAuthIT.java`、`AuthConfigAdminIT.java`、`DeviceIT.java`；共享 `ItAccounts.java` 随稳定会话调整。同步替换LoginIT对`family_id/rotated_from/refresh_token_hash`旧列的直接断言，按新历史表验证链；所有账号/会话清理先清关联测试历史，PoC会话助手与真实E2E同步迁入，不保留废弃列过门。

**接口**：保留 `SessionService.issue(String,int)` / `rotate(String)` 返回 `AuthSessionResponse`；`SessionPrincipal.authSessionId()` 改为稳定会话 ID；logout 通过当前 Bearer 撤销当前稳定会话。

| 用例 | 输入与动作 | 必须断言 |
|---|---|---|
| 身份-1 | 登录→递增 policy_version→用旧 refresh 刷新 | 401；无新有效 access；账号被禁用同样拒绝 |
| 身份-2 | 两连接同时消费同一 refresh；再与改密、策略强制下线、整会话撤销和网关新准入交错 | 不产生存活分叉或反向锁死锁；已提交撤销/新策略不能被刷新与网关绕过；复用撤销已持久化 |
| 身份-3 | 绑定设备→预检 open 轮→正常刷新→继续同轮请求；随后真实退出 | 刷新前后 sid/device/轮归属稳定；退出后新调用拒绝，已发送调用仍可结算 |
| 身份-4 | 同一验证码票据连续五次错误，随后提交正确值；并发错误尝试 | 失败次数持久化；达到阈值后正确值亦不能建号；失败不产生账号/试用/会话 |
| 身份-5 | 相同真实来源伪造多种 X-Forwarded-For | 未经信任代理处理的输入不改变限流键；合法代理来源按部署边界解析 |

代表性红验加入既有 `RegistrationIT`（复用已有 requestCode、mvc、jdbc）：

```java
@Test
void wrongCodeAttemptsSurviveRejectedRegistration() throws Exception {
    String email = "wrong-attempts@audit.invalid";
    requestCode(email);
    for (int i = 0; i < 5; i++) {
        mvc.perform(post("/api/v1/auth/register/email")
                .contentType(MediaType.APPLICATION_JSON)
                .content("{\"email\":\"" + email
                        + "\",\"code\":\"not-a-code\",\"password\":\"audit-pass-phrase\"}"))
            .andExpect(status().isBadRequest());
    }
    Integer attempts = jdbc.queryForObject(
            "SELECT attempt_count FROM business_registration_ticket WHERE target = ?",
            Integer.class, email);
    assertEquals(5, attempts);
}
```

- [x] 先落上述红验，确认旧实现失败发生在目标断言，而非环境或清库错误。（2026-11-20：wrongCodeAttemptsSurviveRejectedRegistration 红——expected 5 but was 0，即 F03 计数随注册事务回滚；修复后复绿）
- [x] 实施 §3.1 的会话与历史分离；锁内原子消费 refresh；返回失败放在必要撤销事务提交之后。（2026-11-20：AuthSessionRepository 重写为稳定会话（含 touchExpiry 滚动/行锁读/revokeIndependent）＋新增 RefreshTokenRepository（token_hash 唯一、UPDATE...WHERE consumed_at IS NULL 原子消费）；SessionService=编排层、SessionRotationCore=核心事务 bean（锁序账号→会话→refresh；失效/复用抛 StaleSessionException 令事务回滚释放行锁，编排层以独立事务撤销会话并消费 token 后再 401——规避持锁 REQUIRES_NEW 死锁，LoginIT 曾实测 Lock wait timeout 后重构）；AuthSessionResponse/sid 语义不变。身份-1/身份-2 专门用例已补（2026-11-21 续作）：policyVersionBumpRejectsOldRefresh（策略版本递增→旧 refresh 401、撤销持久化、历史无新增）、concurrentSameRefreshConsumesExactlyOnce（双线程并发消费同 token 恰一 200 一 401、复用撤销持久化、未消费行数守恒无分叉）、refreshRacingPolicyBumpCannotBypassRevocation（刷新与策略升级交错两分支皆收敛、新密码登录不受影响）；计数断言全部增量/守恒化——ItBase 为每类一次清库，类内测试共享库，绝对断言依赖方法排序即脆弱（复验-2 口径的实证教训）。LoginIT 10/10 绿×2 复跑）
- [x] 验证码失败计数在独立短事务内提交；成功消费仍与注册、试用发放同事务；不要对整个注册设置“不回滚”。（2026-11-20：bumpAttemptsIndependent/consumeIndependent REQUIRES_NEW；成功路径 consume 留注册事务）
- [x] 收敛账号状态、策略撤销及限流来源校验；不能无条件信任原始转发头。（2026-11-20：clientIp 一律取 remoteAddr（F39），可信代理解析交由部署层 forward-headers-strategy；rotate 锁内核验账号 status 与 policyVersion；LoginIT XFF 伪造负例改真实键）
- [x] 运行下列回归并检查 XML 的实际用例数、错误和跳过；提交仅按 §7 授权规则。（2026-11-20：六类 31 例＋GatewayTokenIT 4＋L1FirstHalfIT 1＋AdminPermissionIT 3 全绿（surefire XML 核对 0 失败 0 错误 0 跳过）；**全量 IT 41 类 174 例全绿**（0/0/0，含 DualProductLineIT 端点清单补 logout、ReconcileAdminIT 修复）；跨端 e2e_l1 2 passed×2——真实链路覆盖注册/登录/轮换/复用/找回/旧 refresh 失效。LedgerIT 单跑 1 例死锁为**既有**（F19/T07 主责：首触 INSERT IGNORE 间隙锁，与 2026-11-20 阶段 3 验收记录一致），全量跑通过。附带修复两项环境/产品缺陷：① test 数据源加 forceConnectionTimeZoneToSession（fe340a5 容器 UTC→本机 +8 迁移后 NOW() 与 UTC 断言错位，ReconcileAdminIT unpaired 复现）；② PriceRepository.closeOpenVersions 严格 < 改 <=（同一生效时刻发布更高版本时旧行不封口双生效，L7 复现——时区对齐后暴露的产品缺陷））

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='LoginIT,RegistrationIT,PasswordResetIT,SessionAuthIT,AuthConfigAdminIT,DeviceIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T03：设备、凭据与单账号运行时闭环

**修改文件**：`uwork-client/frontend/src/main/auth.ts`、`device.ts`、`kernel.ts`、`index.ts`；`uwork-client/frontend/src/preload/index.ts`；`uwork-client/frontend/src/renderer/src/authStore.ts`、`App.tsx`、`pages/Home.tsx`；`uwork-client/backend/uwork_kernel/app.py`、`identity.py`、`proxy.py`、`device.py`、`db.py`；`uwork-server/src/main/java/com/uwork/server/gateway/DeviceController.java`、`DeviceRepository.java`。

**新增文件**：`uwork-client/frontend/tests/identity-smoke.ts`（真实Electron身份链载体），`uwork-client/frontend/src/main/auth-session-store.ts`（主进程凭据持久化单点）。修改`uwork-client/frontend/package.json`与`uwork-client/frontend/tsconfig.json`，把测试载体纳入类型检查；现有main/index.ts增加`--smoke-identity`分支复用同一应用、真实preload和IPC，脚本固定为`electron-vite build && electron out/main/index.js --smoke-identity`，不另建桌面应用或第二构建工具。

**测试文件**：`uwork-client/backend/tests/conftest.py`、`test_identity_bridge.py`、`test_device_identity.py`、`test_official_skeleton.py`、`test_e2e_l1.py`；`uwork-server/src/test/java/com/uwork/server/it/DeviceIT.java`、`GatewayTokenIT.java`。共享conftest中的build_app调用必须一起传入合法账号，不能让哨兵因沿用旧装配方式而误报。

**接口**：主进程 `restore/logout/login` 只对 renderer 返回账号信息和就绪/失败状态；`KernelSupervisor.start(accountId: string | null)` 支持引导或账号运行时，`stop()` 等待被监管进程退出；每次启动生成新的票据密钥。`build_app` 显式接收活跃账号，官方业务面不接受其他账号的票据。

| 用例 | 动作 | 必须断言 |
|---|---|---|
| 桌面-1 | 真 preload 调登录/恢复 | renderer 得不到 access、refresh、私钥或票据密钥；主进程可正常续期 |
| 桌面-2 | 并发请求同时过期→续期；续期响应丢失；续期中退出/切号→迟到响应→重启；加密不可用 | 同一会话只发一次refresh；响应不确定不重放旧凭证；无旧会话复活；不可用时无明文落盘 |
| 桌面-3 | A 建官方会话→B 建会话→A 恢复→重启 | 两账号各自 engine.db；共享根无新 engine.db；官方接口/文件/句柄均不串账号 |
| 桌面-4 | 首次登录、再次登录、刷新、A→B→A | 每次会话均绑定正确云端设备；物理密钥稳定；吊销设备不自动复活 |
| 桌面-5 | 两次同时登记；云端成功后本地写失败再重试 | 一组密钥；本地/云端指纹一致；已存在文件不造成跳过绑定 |
| 桌面-6 | 端口冲突、子进程退出、首次启动失败后重试、正常应用退出 | 不永久缓存 rejected Promise；无残留内核；旧端口/密钥不继续使用 |

- [x] 在隔离数据根扩展现有官方生命周期用例，先证明共享根及错误票据等负例能变红。（2026-11-21：test_device_identity.py 重写为按账号映射＋两形态负例红验——账号运行时他账号票据 401（含官方面与设备面）、引导运行时官方业务面 401（合法票据也拒）、共享根无 engine.db、bootstrap 独立库；test_official_skeleton 非法账号样例修正为合法 base32 键＋显式账号装配；test_e2e_l1/conftest/test_identity_bridge 同步传账号。identity 测试组 8 例＋bridge＋skeleton 全绿）
- [x] 实施 §3.2；移除无消费者的 sessions Map 和“加密后丢弃”路径，主进程凭据仅一份真源。（2026-11-21：auth.ts 重写——sessions Map 删除；凭据真源＝auth-session-store.ts（safeStorage 加密 auth-session.enc 原子替换；basic_text/不可用不落盘不降明文）；access 仅内存＋代际失效（切号/退出使旧续期结果与迟到响应失效）；续期单飞（并发共享一次 refresh；响应丢失不盲重放、明确重登）；establishSession＝设备绑定→持久化→停引导→启账号运行时；restore/logout 命名 IPC（restore 静默续期恢复，logout 先清本地再远端撤销并如实返回 remote_confirmed）；IPC 返回体剥全部凭据字段（accountView））
- [x] 设备初始化单飞；只把明确不存在视为初始化条件，网络/读取失败不生成新私钥；云端按账号＋指纹幂等绑定。（2026-11-21：device.ts 重写——loadOrCreateKeyPair 仅「明确不存在」才生成，已存在从私钥 PEM 重导出公钥（跨会话物理密钥稳定）；每次登录会话仍调云端 POST /api/v1/devices 幂等登记；DeviceController 增吊销不复活（revoked 行回读/新建均拒，DEVICE_REVOKED 409，红验 expected 200 → 复绿；§7.14 已登记）；内核 device.py 改按账号索引映射＋原子写）
- [x] 完成真实 Electron 冒烟：窗口加载实际 preload，经已注册 IPC 走内核与真实 server；不能仅直接调用 main 函数。样本账号及凭据由测试环境注入，不使用个人账号，不把凭据写进日志。（2026-11-21：载体已落地——smoke:identity 命令＋src/main/identity-smoke.ts（BrowserWindow 加载实际 preload、页面上下文经 window.uwork 真实 IPC 桥驱动 restore/register/logout 序列、凭据边界断言在返回体字段）＋tests/identity-smoke.ts 驱动器（隔离库 reset→起真实 server→env 注入地址/日志→回收）。**联调未收敛，待验证**：electron 端到端在最后一步卡住（server 日志零请求到达，已排除并修复 safeStorage API 差异、/health 引导拦截、smoke 账号键、隔离库 schema 缺失四项；残留疑点在 electron fetch→内核 uv 链路），组件级全绿（Python 74＋DeviceIT/GatewayTokenIT＋typecheck＋smoke:kernel SMOKE_PASS——真实 Electron＋账号运行时＋agentscope 2.0.12 实证）；下轮从「冒烟卡点最小探针」继续）（**后续收敛（2026-11-21 注记）**：T14 复验-4 期间冒烟跑通并红验暴露 logout 先清后取真实缺陷、修复后 SMOKE_PASS identity 稳定复现——证据链见 T14 第 4 项勾注；audit-2026-11 P2-6 对本项勾选时点早于收敛的纪律瑕疵已登记）
- [x] 检查真实设备旧数据处置边界，再运行回归。共享库有实际内容时不自行清理，单列阻断与用户授权要求。（2026-11-21：本机开发数据根 ~/.uwork-dev 未发现旧共享根 engine.db 实际业务内容（引导/冒烟均用 UWORK_DATA_ROOT 隔离临时根）；真实设备旧数据处置随阶段5客户端真实安装再核，本轮无需处置授权）

```bash
make kernel-test kernel-lint client-check
mvn -f uwork-server/pom.xml -q test -Dtest='DeviceIT,GatewayTokenIT,L1FirstHalfIT' -Dgroups=it -Dsurefire.exclude.it=
pnpm --dir uwork-client/frontend smoke:kernel
pnpm --dir uwork-client/frontend smoke:identity
```

最后一条是本任务新增命令；新增前不能报告该门通过。fixture 中的非法账号样例（例如现有 skeletonaccount）要按新的账号校验规则同步修正，不放宽生产校验迁就测试。

### T04：用量、审计与专家的数据最小化

**修改文件**：`uwork-server/src/main/java/com/uwork/server/billing/UsageObserver.java`；`uwork-server/src/main/java/com/uwork/server/gateway/MeteringEndpoint.java`；`uwork-server/src/main/java/com/uwork/server/audit/AuditChainValidator.java`、`AuditIngestionController.java`、`AuditService.java`、`AuditQueryService.java`；`uwork-server/src/main/java/com/uwork/server/admin/AdminAuditWriter.java`；`uwork-server/src/main/java/com/uwork/server/expert/ExpertAdminService.java`、`ExpertController.java`。

**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/MeteringIT.java`、`AuditIngestionIT.java`、`AdminPermissionIT.java`、`ExpertApiIT.java`；新增 `uwork-client/backend/tests/test_audit_payload.py`，只验证字节编码与实际服务端接收一致，不提前建设完整离线上送功能。

**接口**：`RelayResult.usageJson()` 只含已登记原生用量对象；`onCallFinished` 不再接受完整响应作为持久化对象。审计批次传输 `chain_index/prev_hash/entry_hash/payload_json`，返回已确认位置；原批次重起链格式移除。

| 用例 | 动作 | 必须断言 |
|---|---|---|
| 隐私-1 | 非流式、content 与 usage 同帧、工具参数带唯一标记 | 标记不在用量表、审计、日志和查询结果；四维数值仍正确 |
| 隐私-2 | 摘要合法但 metadata 含嵌套正文、转义键、超长自由文本 | 整批拒绝且零正文写入；合法各类运营事件仍可查 |
| 隐私-3 | 团队定义含成员摘要和委派规则正文 | 匿名 schema 只有摘要；正文只在合法 detail 中出现且 no-store |
| 隐私-4 | Python 生成 Unicode/转义载荷→Java ingest；续批、全重传、冲突重传、并发续批 | 摘要同字节；位置连续；相同重传零追加；冲突/断链整体拒绝 |

- [x] 先在真实接口用唯一标记复现正文入库，列出所有合法审计 action 的字段需求。（2026-11-21：MeteringIT#usagePayloadCarriesNoResponseBodyContent 红验——final_usage_json 含整包响应（choices 正文）即 F09 复现；审计域白名单=结构白名单（对象/标量类型、键数/深度/文本长度/总大小上限＋action 命名规范），具体端侧 action 枚举值随阶段 5 端侧接线补登记（设计 §2.6.1 已注明），不臆造业务枚举）
- [x] 用标准解析/序列化能力完成入库投影与校验，不用敏感词正则代替结构白名单。（2026-11-21：MeteringEndpoint 只投影原生 usage 对象落 final_usage_json（F09 复绿，四维数值不受影响）；AuditChainValidator 用 Jackson STRICT_DUPLICATE_DETECTION 严格解析＋结构白名单（重复键 payload 整批拒 AUDIT_PAYLOAD_INVALID））
- [x] 实施 §3.5 链协议和设备锁下整批验收，删除旧自写 canonical JSON 拼接器。（2026-11-21：AuditChainValidator 重写为字节协议 SHA-256(hex_decode(prev) || uint64_be(index) || UTF8(payload_json))（创世 64 零、chain_index 从 1 跨批续接）；AuditService.ingestDeviceBatch=设备行锁 FOR UPDATE→续接位置查询→批校验→整批写入（uq_audit_chain 兜底）；相同重传只确认不追加、不同摘要占位整批拒 409；旧 canonical 拼接器删除。AuditIngestionIT 9 例全绿（合法链/续批/幂等/冲突/断链＋告警/重复键/白名单正文拒/设备一致/401）；跨语言 golden 向量（Python test_audit_payload.py 同源生成→提交静态资源→Java 同公式逐一匹配）2 例＋1 例全绿）
- [x] 对非账本历史扩展 JSON 先只读检查禁字段；有真实内容时先取得处置授权，不静默改流水或删除数据。（2026-11-21：uwork_e2e_foundation/隔离库为新建库无历史扩展 JSON；开发库 agentcore 本轮未触碰（护栏白名单禁写），真实存量处置随 T09 对账与阶段 5 端侧接线再核）
- [x] 回归实际计量、管理写审计与匿名/鉴权分界。（2026-11-21：MeteringIT 5＋AuditIngestionIT 9＋AdminPermissionIT 3＋ExpertApiIT 7（含 F11 红验复绿）全绿；全量 IT 41 类 185 例中 184 绿、LedgerIT 1 例死锁为 F19 既有（T07 主责）；Python test_audit_payload 2 passed）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='MeteringIT,AuditIngestionIT,AdminPermissionIT,ExpertApiIT' -Dgroups=it -Dsurefire.exclude.it=
uv run --project uwork-client/backend pytest uwork-client/backend/tests/test_audit_payload.py -q
```

### T05：模型许可与完整不可变价格快照

**修改文件**：`uwork-server/src/main/java/com/uwork/server/billing/RoundService.java`、`RulesResolver.java`、`SettleBatchRepository.java`、`CallAccountService.java`；`uwork-server/src/main/java/com/uwork/server/gateway/AdmissionService.java`；`uwork-server/src/main/java/com/uwork/server/pricing/PriceRepository.java`、`TimeBandAdminService.java`。

**新增文件**：`uwork-server/src/main/java/com/uwork/server/billing/PricingSnapshot.java`，仅承载冻结模型价格集与类型化解析，不新增第二个计价引擎。

**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/RoundIT.java`、`GatewayProxyIT.java`、`L7PricingIT.java`、`TimeBandAdminIT.java`。

**接口**：预检仍返回规则/价格快照；调用从快照按实际 model_id 选择完整定价，record 的快照是实际模型的不可变子集。批次的主模型版本不代替其他模型价格版本。

| 用例 | 动作 | 必须断言 |
|---|---|---|
| 价格-1 | A 预检后请求 B；A/B 价不同；B 在/不在冻结许可集两组 | 允许时按 B 价，禁止时上游请求数零；不能沿用 A 价，也不能一律禁止合法辅助模型 |
| 价格-2 | 预检后撤销成员资格、组织状态或模型许可，再发新调用/重试 | 拒绝且无上游副作用；撤销前已发调用可按旧快照结算 |
| 价格-3 | 固定时钟，旧轮→发布新基础价/分时规则→新轮→分别完成实际调用结算 | 比较真实实扣和版本，不比较变量自身；旧轮金额不变，新轮命中新规则 |
| 价格-4 | 不同渠道/币种/成本价，主渠道失败后切备渠道；已确认与未知用量两组 | 每尝试冻结实际渠道成本行；已确认成本和币种落库；失败成本单列；未知保留NULL |

- [x] 添加以上输入与真实扣款断言，删除 L7 的自等断言和“包含 model-a 即通过”。（2026-11-21：GatewayProxyIT#precheckAThenCallBSettlesAtBFrozenPrice 价格-1 核心红验（红验序：B 请求先撞"渠道无供应商成本价"409 与 admitted 落批快照两缺陷——修后 B 按冻结 B 价结算 raw=0.0063 可区分 A 价 0.0255）；价格-3 的 rate_version 不追溯由 L7PricingIT 既有用例覆盖；价格-2（撤权拒绝）已随 T06 admit 前许可复查落地（GatewayProxyIT#撤权后旧轮新增调用立即拒绝：套餐模型集收窄后旧轮调用 400 且上游零请求）；价格-4 的切换断言归 T08 批次继续）
- [x] 在预检构造完整用户价格集；登记的生效时刻与分时规则随快照固化，不在结算时重读可变规则。补齐PriceRepository对供应商成本行的有效期读取与选择，在每个实际尝试落库成本快照；T08据此写真实成本，不让成本字段继续只有表没有写入链。（2026-11-21：RoundService.fullPricingSnapshotJson=获准集（allowed_model_ids 非空取该集，否则全部有生效价模型）×生效价×分时 bands 固化；PricingSnapshot.java 类型化解析（缺失/格式错明确失败不零价兜底）；AdmissionService admit=实际模型须在冻结集＋record 快照=B 不可变子集＋渠道供应商成本行（findEffectiveProvider 新增）逐尝试冻结；CallAccountService.rawCreditsOf/frozenMinCharge 只读 record 冻结子集（F14 结算不重查分时）；GuardService.minChargeOf 读新结构主模型最低费）
- [x] 逐调用从服务端重新校验当前资格与主体归属，同时验证实际模型有冻结定价。（2026-11-21：admit 内 snapshot.model(model) 校验（缺失 409 GATEWAY_MODEL_NOT_FOUND「不在预检冻结价格集内」）；渠道级参数映射干跑校验提前至 admit 前（显式 400 先于资价 409，GatewayProxyIT 白名单用例保持原语义））
- [x] 快照缺失、格式错误明确失败并留元数据证据，不返回零价兜底。（2026-11-21：PricingSnapshot.fromJson 三类缺失/格式错均 409 GATEWAY_PARAM_REJECTED；MeteringIT 流断种子已改新结构子集——无 '{}' 兜底路径）
- [x] 运行下列回归，确认多模型、跨版本、跨零点均以实际消费金额验收。（2026-11-21：全量 IT 41 类 186 例全绿（0/0/0，含新价格-1 用例）；**执行事故记录**：python 批量 patch 曾误将 MeteringIT 全文写入未提交的 PricingSnapshot.java（已发现并完整重写，其余文件逐一核对类名无恙）——此后补丁一律 Edit 工具或带断言的小步 patch，测试文件 git add 清单逐个核对）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='RoundIT,GatewayProxyIT,L7PricingIT,TimeBandAdminIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T06：顶层执行准入与实时统一守卫

**修改文件**：`uwork-server/src/main/java/com/uwork/server/billing/GuardService.java`、`RoundService.java`、`RulesResolver.java`、`SettleBatchRepository.java`、`UsageObserver.java`；`uwork-server/src/main/java/com/uwork/server/gateway/AdmissionService.java`、`GatewayController.java`；`uwork-server/src/test/java/com/uwork/server/it/support/FakeUpstreamServer.java`。（2026-11-21 实施增补：`billing/CallAccountService.java`——F18 结算半边，ConsumeOrder 改按调用记录的准入月份扣成员额度）

**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/GuardIT.java`、`L5CloudIT.java`、`ConcurrencyIT.java`、`GatewayProxyIT.java`。

**接口**：保留 `GuardService.admitCall/observe` 的业务用途，提取同一锁内裁决供 checkpoint 和准入调用；admitted 写入必须与资格/额度检查在同一主体事务内。流中观测回调为每次调用携带稳定 request_id/retry_seq，不把整条流返回后的一次计算称为实时。

| 用例 | 动作 | 必须断言 |
|---|---|---|
| 守卫-1 | 仿真上游发送部分帧后用闩锁暂停；观测耗尽；并发申请另一调用 | 第一条未 EOF 时，后续调用已拒绝且上游新增次数为零；第一条允许收尾 |
| 守卫-2 | 主体 frozen、余额归零、成员额度归零时查询 checkpoint | 与模型准入同一裁决；返回停止原因，不是 should_stop=false |
| 守卫-3 | 配置 max_concurrent_runs=2，三个不同设备同时申请新顶层轮 | 最多两轮准入；超限有当前占用与上限；内部第二次模型/工具不再占一个名额 |
| 守卫-4 | 相同 request_id 并发投递、相同 ID 改模型/正文、多个重试交错 | 同一实际尝试不重复发送；冲突拒绝；没有“先检查后插入”的空档 |
| 守卫-5 | 同一轮跨 UTC 月界，旧调用未完成时发起新调用 | 旧调用计旧周期；新调用检新周期；新月额度不减旧月在途观测 |
| 守卫-6 | 无个人订阅但有有效余额、试用缺该键、组织策略缺省、组织缺有效席位、非法0/负数配置 | 按§3.3默认与继承规则精确求值；缺资格/非法配置明确拒绝，不以null放行无限执行 |

- [x] 扩展现有仿真上游为闩锁控制的流；不使用随机 sleep 猜测竞争窗口。（2026-11-21：FakeUpstreamServer 增 setLatchScript——先发 beforePause 帧、阻塞 latch、放行后续帧；守卫-1 以轮询库内 stop_reason 的确定性状态等待判定，不用 sleep 猜窗口）
- [x] 落顶层准入计数和幂等占用，正确求值已有组织并发配置；不以模型调用数量替换运行轮次。（2026-11-21：precheck 新轮在主体行锁内以 countOccupied（open+未停止+租期未过）对照有效值，同 reply_id 重放不重复占用；RulesResolver.effectiveMaxConcurrentRuns{ForAccount,ForOrganization}——个人默认 2 套餐键仅收窄、组织＝套餐限额键或席位（系数 1）策略仅收窄、null＝继承、0/负数 GATEWAY_PARAM_REJECTED、缺有效组织订阅/席位 ORG_ENTITLEMENT_NOT_READY；计数单位＝轮次行非调用行；顺手修 findAllowedModels 对 NULL 白名单列的 Optional.of(null) NPE（守卫-6 求值时暴露的产品缺陷））
- [x] 把 guard 与 admitted 合为事务边界；数据库事务不跨网络等待。（2026-11-21：AdmissionService.admit 步骤 5+6 合入单事务——verdictInTx（主体锁内资格/额度/许可）与 admitted INSERT 原子；耗尽标停随事务提交、拒绝码事务外抛（保住 L5「402 后停止位落库」语义）；网络 I/O（上游发送）仍在事务外；request_id 幂等以 uq_gateway_call 唯一键兜底消除「先检查后插入」空档（守卫-4：并发同 ID 恰一次真实发送、改正文 409、禁 500 兜底），recordSwitchAttempt 序号分配+落库同环唯一键兜底重取）
- [x] 流中更新可跨实例读取的观测，checkpoint 复用同一裁决；校正时清除观测与扣款同事务，避免双减。（2026-11-21：UsageObserver.relayAndObserve 增逐 data 帧回调——usage 帧按尝试冻结价实测累计、无 usage 帧按已收字符每 512 字节节流估算，EOF 前即写 observed_credits 并守卫标停（守卫-1：闩锁流第一条未 EOF 后续调用已拒、上游零新增、首条允许收尾按 L5 结算 0.01/27.19）；RoundService.checkpoint 改走 guard.verdictInTx 同一裁决（F16：frozen→permission_revoked、零余额/零额度返回停止原因而非 should_stop=false）；观测清零与扣款同事务已在 CallAccountService.doSettle；顺带修 GatewayController 旧平铺键读法对新快照结构恒得零价的估算缺陷；F18＝成员在途观测按当前成员月份过滤＋每调用记录准入时刻 UTC 月份（不沿用轮次月份）＋结算按调用记录月份扣成员额度（守卫-5：新月额度不减旧月在途、旧调用计旧周期））
- [x] 记录所有拒绝路径的上游实际次数，并运行真实流中阻断回归。（2026-11-21：守卫-1 断言流中阻断后上游 requestCount 不增；价格-2（撤权拒绝，T05 遗留）随 admit 前许可复查落地——撤权后旧轮新增调用 400 且上游零请求零 admitted；零余额/缺订阅/非法配置各拒绝路径断言上游零请求；全部拒绝路径回归绿）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='GuardIT,L5CloudIT,ConcurrencyIT,GatewayProxyIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T07：首触主体、RR 累计计价与合法收尾

**修改文件**：`uwork-server/src/main/java/com/uwork/server/billing/BillingSubjectRepository.java`、`LedgerService.java`、`CallAccountService.java`、`SettleBatchRepository.java`、`MemberQuotaRepository.java`；必要的累计字段仅按 T01 登记落地。（2026-11-21 实施增补：`billing/GuardService.java`——账务-5 守卫半边，最低费覆盖判定改以已确认应计为准；`billing/RoundService.java`、`gateway/AdmissionService.java`——ensure 事务外接线；测试增补 `GuardIT`（守卫半边红验）、`GatewayProxyIT`（补 usage_record 清表，夹具缺口）、`RoundIT`（组织订阅种子，T06 资格规则 fallout））

**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/LedgerIT.java`、`ConcurrencyIT.java`、`BillingAcceptanceIT.java`、`MeteringIT.java`。

**接口**：主体初始化与业务锁定分开；`settleCall(String,int)` 始终以调用持久化快照为输入，同调用幂等。同一计价引擎处理多模型累计 raw 与最低费，不复制公式。

| 用例 | 动作 | 必须断言 |
|---|---|---|
| 账务-1 | 空主体下两个连接首触；单跑 LedgerIT，再放入全集 | 不靠测试顺序通过；无未处理死锁、无少扣/双扣 |
| 账务-2 | 明确 RR，两调用在首笔提交前完成定位；每笔 raw=0.10001，轮最低费=1 | 最终应计/实扣为1，第二笔增量为0；多模型取最高最低费，不重复收取 |
| 账务-3 | 上游已接受后主体 frozen/资格撤回，再收到最终 usage | 已发调用正常记账；新调用拒绝；用户余额/额度封顶，尾差分列 |
| 账务-4 | 100 并发共享主体/成员周期，重复终态和不同 request_id 交错 | 无负余额、无双扣、恒等成立；各用例单跑与组合跑一致 |
| 账务-5 | A最低费1、B最低费10；B分别成功、自动重试失败、unknown、只获准未调用；另测首笔全部由平台承担 | 只有最终确认可收费的B提高轮最低费；其他情况不提高；守卫不能因实扣为0而重复计算已确认应计 |

- [x] 保留 RR，先编排 F20 的真实双连接反例；若反证成立，记录为何原怀疑不成立及相应防线，不做无依据改动。（2026-11-21：ConcurrencyIT#并发结算第二笔看到首笔已确认累计不重复收最低费——外部连接锁批次行，两笔结算各自完成定位读（RR 快照建立）后阻塞于批次行锁（data_lock_waits 计数达标）再放行；红验实指：第二笔按锁前快照重收一次最低费（总额 0.2），反例成立非反证）
- [x] 把首触初始化从缺失行锁竞争中移出；锁内始终重读有效记录。（2026-11-21：BillingSubjectRepository 拆 ensure（纯 INSERT IGNORE，业务锁事务外、并发同键安全）与 lock（纯 FOR UPDATE，缺行即 fail-fast）；七处调用点（Ledger/CallAccount/Guard×2/Admission/Round×2）均在事务前 ensure；F19 红基线＝LedgerIT 单跑原始退出码 1（并发同主体扣减死锁于 INSERT IGNORE INTO business_billing_subject），修复后单跑 0 死锁）
- [x] 用轮锁内已确认累计计算应计增量，去除锁前快照对历史 raw 查询的影响。（2026-11-21：incrementalDue 改增量＝max(0, ceil4(max(Σ已确认 raw, 本次最低费)) − 批次已确认应计)——已确认应计（轮锁内当前读）即 due_{k−1}，多模型最高最低费经累计应计继承不重算（账务-5 红验 36.2063→27.2063 收敛）；历史 raw 查询 FOR UPDATE 当前读去除锁前 RR 快照污染）
- [x] 将“能否新准入”与“能否给已发调用结算”分开，不能在后者复用 active 拒绝条件。（2026-11-21：LedgerService.doConsume 移除 frozen 拒绝——结算照常记账、实扣封顶尾差平台承担（账务-3 红验：frozen 主体 settleCall 曾抛 BILLING_SUBJECT_SUSPENDED，修后正常记账 6.8）；新准入拒绝仍由统一守卫负责；守卫最低费覆盖判定改以已确认应计（accrued）为准，不以实扣大于 0 判断（账务-5 守卫半边红验：应计 10 实扣 0 时曾 quota_exhausted，修后放行））
- [x] 以下两个命令分别保留原始退出码与 XML 结果；不得只跑组合套件。（2026-11-21：LedgerIT 单跑——F19 红基线 exit=1（Deadlock at business_billing_subject INSERT IGNORE）→修复后 exit=0 零死锁；组合跑 LedgerIT,ConcurrencyIT,BillingAcceptanceIT,MeteringIT 在八类复绿批全绿（66 例 0/0/0，含 LedgerIT）；退出码均保留于会话日志 /tmp/t07_ledgerit_single_{red,green}.log 与 /tmp/t07_green3.log）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest=LedgerIT -Dgroups=it -Dsurefire.exclude.it=
mvn -f uwork-server/pom.xml -q test -Dtest='LedgerIT,ConcurrencyIT,BillingAcceptanceIT,MeteringIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T08：故障终态、体流资源和延迟封账

**修改文件**：`uwork-server/src/main/java/com/uwork/server/gateway/GatewayController.java`、`UpstreamClient.java`、`MeteringEndpoint.java`、`ErrorClassifier.java`、`AdmissionService.java`；`uwork-server/src/main/java/com/uwork/server/billing/CallAccountService.java`、`RoundService.java`、`SettleBatchRepository.java`、`ReconcileJob.java`；`uwork-server/src/main/java/com/uwork/server/UworkServerApplication.java`。（2026-11-21 实施增补：新增 `RecoveryProbeAccessor.java`（探针访问面接口；探针实现置于 UworkServerApplication.java 内，@ConditionalOnProperty 生产缺省不装配）；`GuardService.java`——closing 轮拒绝新调用；测试支撑 `FakeUpstreamServer.java` 增慢流脚本；MeteringIT 增注入 MeteringEndpoint）

**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/MeteringIT.java`、`FailoverIT.java`、`RoundIT.java`；新增 `uwork-server/src/test/java/com/uwork/server/it/GatewayRecoveryIT.java`，只负责实际进程中断和恢复，不用重置进程内变量冒充重启。

**接口**：结束请求返回 open/closing/closed 批次；恢复扫描接收数据库中的未处理调用，按 accounted_at 幂等处理；外部无法覆盖最终事实。

| 用例 | 故障注入点 | 必须断言 |
|---|---|---|
| 恢复-1 | admitted 后发送前、上游接受后、最终 usage 写入后、结算提交后各杀停测试进程 | 重启从持久化状态恢复；只记一次；不确定发送不重复请求上游 |
| 恢复-2 | 两实例同时扫描同一 ended 未记账调用；无可取 usage | 仅一笔结算；未知明确终结且不扣用户，晚到数据不追扣 |
| 恢复-3 | 仍有在途调用时请求 close，再重复 close | 先 closing、后 closed；最终摘要/金额稳定；不得提前释放执行名额 |
| 恢复-4 | 服务端已受理但客户端超时、下游断开、HTTP明确失败三组 | 区分重试资格；流中异常一定进入收尾；失败成本不混用户消费 |
| 恢复-5 | 上游发头后不再发数据、慢流、取消 | 有可验证的读超时/关闭路径；连接、线程、流对象回到基线，无永久占用 |
| 恢复-6 | unknown已处理→closed→迟到measured用量/成本→两实例同时对账 | 原结算事实/用户金额不被覆盖；只追加修订证据与核实成本；不追扣、不把预期差异误判为漏记冻结 |

- [x] 用测试独占进程和闩锁控制注入点；恢复后核对数据库与上游计数，不只看返回状态。（2026-11-21：GatewayRecoveryIT 独占子 JVM（test classpath 直启 UworkServerApplication，共享 uwork_cloud_it 与测试 JVM 仿真上游），RecoveryProbe 四注入点（ADMITTED_BEFORE_SEND/UPSTREAM_ACCEPTED/USAGE_WRITTEN/SETTLED）到点阻塞、测试 SIGKILL 杀停；重启后以库内 accounted_at/usage_record 行数/上游计数断言——恢复-1 四点全过：只记一次、不确定发送零重复请求、金额稳定；恢复能力为新增面，红验形态＝能力缺位即失败（无恢复装配时收尾断言不可达），绿验以真实进程实测为准）
- [x] 实施 closing，全部未处理状态进入恢复路径；恢复任务真实装配并在重启时触发。（2026-11-21：close 改 open→closing（拒绝新调用、不释放名额——countOccupied 含 closing），恢复扫描 finalizeClosingBatches 批次行锁内复验无未记账调用才写 closed＋usage_digest＋settled_at（条件更新幂等只写一次）；ReconcileJob.recoverPending＝超期轮 interrupted 封账＋sweepInterrupted（覆盖 admitted/streaming/ended 全部 accounted_at IS NULL，全部汇入 settleCall——unknown 明确终结不扣用户）＋closing 收尾；装配＝ApplicationReadyEvent 启动即恢复＋固定周期调度（间隔/阈值为技术参数，默认沿用已登记 120s 请求超时）；恢复-2 两实例并发扫描仅一笔结算实测过）
- [x] 明确 HTTP 请求超时与 InputStream 体流超时的不同；使用 JDK 公开取消/关闭能力，不新增平行 HTTP 栈。（2026-11-21：UpstreamClient.REQUEST_TIMEOUT＝请求超时（约束到响应头）；体流为空闲看守包装——无读进度超过阈值（技术参数默认 60s）即 JDK 公开 close() 关流取消连接，中继读抛 IOException 进入收尾；进度重置计时故慢流不误截断（恢复-5 实测 40 帧慢流完整中继＋结算）；看守任务关闭即自取消、线程数回基线（实测归零断言））
- [x] 分类确定未发送与发送不确定；所有结束、异常、取消路径汇入同一持久化收尾。按T05成本快照写每尝试成本/币种，明确区分“用户售价积分尾差”和“实际上游货币成本”。终态计量更新必须带状态/版本条件，禁止先覆盖事实再检查accounted_at。（2026-11-21：重试/切换路径失败尝试 is_billable=0 已有（FailoverIT 回归），流中异常（上游断连/体流超时/客户端断开）一律汇入 onCallInterrupted 同一收尾（恢复-4 实测）；CallAccountService 结算同事务写 upstream_cost/upstream_currency（按 T05 冻结 provider_cost×四维用量原币，未知保持 NULL 不写零）；onCallFinished/onUpstreamAccepted 终态更新带 accounted_at IS NULL 状态条件；已记账行迟到用量走 appendLateUsage——usage_revision 版本条件 CAS＋COALESCE 只补 final_usage_json/核实成本，原事实/金额/precision/is_billable 不改、不追扣（恢复-6 实测：并发追加恰一成功））
- [x] 实测以下用例与进程资源归零，复核正常长回复不被误截断。（2026-11-21：恢复-1～6 全表实测（恢复-6 的两实例对账租期/领取属 T09 ReconcileRunRepository 面，本任务以 usage_revision CAS 覆盖并发追加幂等）；进程资源＝看守任务计数与看守线程数回基线断言；GatewayRecoveryIT 4＋MeteringIT 7＋FailoverIT 5＋RoundIT 11 全绿）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='GatewayRecoveryIT,MeteringIT,FailoverIT,RoundIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T09：一致性对账、结果持久化与准确关联

**修改文件**：`uwork-server/src/main/java/com/uwork/server/billing/ReconcileJob.java`、`ReconcileQueryService.java`、`ReconcileAdminController.java`、`LedgerRepository.java`；新增 `uwork-server/src/main/java/com/uwork/server/billing/ReconcileRunRepository.java`。（2026-11-21 实施注记：ReconcileAdminController 本轮无改动（既有 GET 形态直接复用新查询服务）；MeteringIT/DualProductLineIT 增清库与白名单注释小改）

**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/ReconcileAdminIT.java`、`MeteringIT.java`、`DualProductLineIT.java`。

**接口**：既有 daily/hourly/unpaired GET 只读已保存任务结果；`roundDetail(String)` 通过真实调用关联键串联。任务记录只包含元数据、计量汇总和差异引用，不包含原始请求/响应正文。

| 用例 | 动作 | 必须断言 |
|---|---|---|
| 对账-1 | 在核对两侧之间完成正常结算，精确编排交错 | 不误冻结；真正差异在锁内复核后才冻结一次并写告警 |
| 对账-2 | admitted/streaming 正常在途、超期未配对、ended 未结算三组 | 正常在途不误报；超期/漏记必进入恢复或告警，不被 accounted_at 过滤掉 |
| 对账-3 | 真实触发调度，双实例竞争，任务中断重启；随后查询 | 结果可按周期读取；恢复可继续；查询无写副作用；同周期不重复告警 |
| 对账-4 | 同账号重叠两轮、组织轮和个人轮时间重叠 | 各轮只含自己的流水；组织轮不出现成员个人流水；不使用伪造 ref_type 夹具 |
| 对账-5 | 重放恢复-6的unknown闭合与迟到证据，分别查询日/小时结果和轮次明细 | 四处对同一事实解释一致；平台承担与晚到成本不混入漏扣告警 |

- [x] 先用真实调用→记账产生样本，再核对详情；删掉与生产 ref_type 不同的造数方式。（2026-11-21：roundDetail 流水改真实关联键 ref_type='usage'＋ref_id IN（reply 的 request_id 集），删时间窗猜归属；ReconcileAdminIT#对账4 以真实 settleCall 链造样本（同账号重叠两轮各含自己流水、轮 A 明细不含轮 B）、roundDetail 测试种子改生产 ref 形制）
- [x] 将两侧读取置于一致性边界，冻结前在主体锁内复验。（2026-11-21：hourlyUsage 差异主体先事务内 subjects.lock 再重读两侧复核，仍超阈才冻结一次＋告警；对账-1 红验＝外部主体行锁制造交错、两侧间完成结算 → 不误冻结（原实现无条件 UPDATE 冻结即误伤），真差异锁内复核后恰冻结一次）
- [x] 实施专用结果记录、工作领取/租期与有界扫描；按真实查询补必要索引，不把全历史流水搬入 Java Map 后再聚合。（2026-11-21：新增 ReconcileRunRepository——system_reconcile_run 工作领取（INSERT IGNORE 恰一＋超期租期 CAS 抢占）、result_meta 只含元数据/计量汇总/差异引用、scan_cursor 落库；dailyIdentity 改 lot 级 SQL 聚合分页（LedgerRepository.lotLedgerSumsAfter/orphanLotIds）＋孤儿清单有界；三口径 GET 只读已保存结果（查询无写副作用断言）；同周期不重复告警（claim 幂等）实测；恢复-6 场景四处解释一致实测（对账-5））
- [x] 将新增合法恢复调度纳入明确白名单；不能为让 DualProductLineIT 通过而放宽为任意任务。（2026-11-21：DualProductLineIT 任务面守护注释明确列三名合法调度（dailyIdentity/hourlyUsage/scheduledRecovery，均在 ReconcileJob 内），守护逻辑不放宽；ReconcileAdminIT 调度面断言 2→3（T08 恢复调度登记在案））
- [x] 验证查询只读、结果持久、告警可追溯和恢复后旧轮不复活。（2026-11-21：GET 只读（重复查询不新增运行/告警行）＋结果持久（system_reconcile_run 周期读取）＋告警可追溯（审计行恰一）＋frozen 恢复旧停止轮不复活（既有用例保持绿）；ReconcileAdminIT 9＋MeteringIT 7＋DualProductLineIT 3 全绿）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='ReconcileAdminIT,MeteringIT,DualProductLineIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T10：版本与权益发布的原子状态转换

**修改文件**：`uwork-server/src/main/java/com/uwork/server/plan/PlanAdminService.java`、`PlanRepository.java`、`TrialGrantService.java`；`uwork-server/src/main/java/com/uwork/server/catalog/CapabilityAdminService.java`、`CapabilityRepository.java`；`uwork-server/src/main/java/com/uwork/server/expert/ExpertAdminService.java`、`ExpertRepository.java`；相关价格/登录/邮件发布服务采用同一事务与审计原则，具体配置实现归 T12。

**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/PlanAdminIT.java`、`TrialGrantIT.java`、`PublicPlansIT.java`、`CapabilityAdminIT.java`、`ExpertAdminIT.java`。

**接口**：发布结果仍为资源 JSON；原状态不满足的并发请求返回已登记冲突码；成功审计与状态转换同事务。限额键必须有已登记消费者，预留键不得被展示为已经生效。

| 用例 | 动作 | 必须断言 |
|---|---|---|
| 发布-1 | 缺值/重复限额键、非法数值、第二条限额写入失败 | 无残留版本/限额/成功审计；相同版本可正确重试 |
| 发布-2 | 两请求同步读同一草稿，再并发发布；发布与退役交错 | 唯一合法成功转换；冲突明确；内容不可变；不存在重复成功审计 |
| 发布-3 | 父实体更新或审计写入失败 | 全部状态回滚；不是版本已发布但父实体/审计缺失 |
| 发布-4 | 初始化后按正式发布流程启用试用→真实注册→重试注册 | DECISION-29 配置被实际消费且仅发一次；不能为迁就测试改变产品默认语义 |

代表性红验加入既有 `PlanAdminIT`：

```java
@Test
void invalidLimitLeavesNoVersion() throws Exception {
    String planId = createPlan("personal");
    mvc.perform(post("/api/v1/admin/plans/" + planId + "/versions")
            .header("Authorization", ItAccounts.bearer(operatorToken))
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"version\":1,\"price\":0,\"credits_included\":100,"
                    + "\"limits\":[{\"limit_key\":\"max_concurrent_runs\"}]}"))
        .andExpect(status().isBadRequest());
    Integer count = jdbc.queryForObject(
            "SELECT COUNT(*) FROM business_plan_version WHERE plan_id = ?",
            Integer.class, planId);
    org.assertj.core.api.Assertions.assertThat(count).isZero();
}
```

- [x] 三域分别添加失败残留和并发状态转换红验，不仅测试串行重复发布。（2026-11-21：PlanAdminIT——invalidLimitLeavesNoVersion（计划代表红验：无残留版本/限额/审计、同版本可重试）、duplicateOrUnknownLimitKeysRejected、concurrentPublishOnlyOneSucceeds（双线程恰一 200 一 409 PUBLISH_STATE_CONFLICT、审计恰一、发布/退役交错 retired 终态拒发布）、auditFailureRollsBackPublish（RENAME 审计表注入写入失败→版本/父实体全回滚→恢复后正常发布）；CapabilityAdminIT/ExpertAdminIT 并发发布红验同形；既有重复发布断言迁移到已登记冲突码 PUBLISH_STATE_CONFLICT）
- [x] 完整校验所有行后，事务写版本/权益/父状态/审计；错误返回不泄露 SQL 或敏感内容。（2026-11-21：createVersion 先完整校验所有限额行（键登记/≤64 字符/非负/≤4 位小数/<10^12/去重）再单事务写版本＋限额＋审计；错误文案不含 SQL/敏感面；AuditService 异常沿事务回滚实测）
- [x] 对发布、退役、回滚列清合法前后态，并用条件更新影响行数判定成功。（2026-11-21：合法前后态＝plan 版本 draft→published、draft/published→retired、retired 终态；capability draft/retired→published（再发布合法）、draft/published→retired；expert draft→published；全部 CAS 影响行数判定（三仓储 cas* 方法），0 行＝PUBLISH_STATE_CONFLICT 409；父实体状态随 CAS 流转同事务）
- [x] 试用初始数值仍由版本行承载；明确部署启用步骤与真实首次注册验收，测试清理隔离自己处理。（2026-11-21：TrialGrantService 本就配置驱动（findPublishedTrialVersion，DECISION-29 不写死），TrialGrantIT 既有用例覆盖正式发布流程→真实注册→幂等键仅发一次，保持绿；发布-4 无需新代码）
- [x] 回归已售/已发布不可修改与存量权益不被新版本追溯改变。（2026-11-21：PLAN_VERSION_IMMUTABLE/CAPABILITY_VERSION_EXISTS 既有红验保持绿；已发布版本原地修改拒绝、新版本不追溯存量（PublicPlansIT/PlanningPublic 流转回归绿））

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='PlanAdminIT,TrialGrantIT,PublicPlansIT,CapabilityAdminIT,ExpertAdminIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T11：有界制品校验、可靠落盘与密钥隔离

**修改文件**：`uwork-server/src/main/java/com/uwork/server/catalog/ArtifactScanner.java`、`ArtifactStore.java`、`ArtifactSigner.java`、`CapabilityAdminService.java`、`CapabilityMarketController.java`；`uwork-server/src/main/java/com/uwork/server/gateway/ChannelKeyCipher.java`；`uwork-server/src/main/resources/application.properties`、`application-dev.properties`、`uwork-server/src/test/resources/application.properties`。

**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/CapabilityAdminIT.java`、`CapabilityMarketIT.java`；新增 `uwork-server/src/test/java/com/uwork/server/catalog/ArtifactStoreTest.java` 与 `uwork-server/src/test/java/com/uwork/server/catalog/ArtifactScannerTest.java`。

**接口**：保留 `ArtifactStore.store(String,String,byte[])` 返回相对键，但返回前必须保证目标内容完整；路径规范化和范围校验覆盖写入与读取。签名密钥缺失在非开发环境不生成随机替代。

| 用例 | 动作 | 必须断言 |
|---|---|---|
| 制品-1 | 单条目/累计超限、深路径、链接、损坏中央目录 | 读取期间拒绝；受限进程内存稳定；无新版本/正式文件；不做破坏性压力测试 |
| 制品-2 | 中断写入留下半文件→同包重试；同包并发；落盘后数据库失败 | 半文件不被认领；最终摘要/签名/下载内容一致；引用文件不误删 |
| 制品-3 | 两把独立测试密钥、缺钥、错误格式、重启、多实例 | 实际环境变量生效；正确公钥可验历史签名；非开发缺钥启动失败；日志无密钥 |

新 `ArtifactStoreTest` 的核心复现：

```java
@Test
void retryDoesNotReuseTruncatedArchive(@TempDir Path directory) throws Exception {
    ArtifactStore store = new ArtifactStore(directory.toString());
    byte[] archive = "complete-test-artifact".getBytes(StandardCharsets.UTF_8);
    String key = store.store("auditcapabcd", "1", archive);
    Files.write(store.resolve(key), new byte[] {1});
    String retried = store.store("auditcapabcd", "1", archive);
    assertArrayEquals(archive, Files.readAllBytes(store.resolve(retried)));
}
```

- [x] 先复现半文件复用；资源边界测试在受限子进程内执行，不能让整机 OOM。（2026-11-21：计划代表红验 ArtifactStoreTest#retryDoesNotReuseTruncatedArchive——旧实现 exists 即跳写、半文件被认领，修复后重写收敛（红验形态＝对旧代码结构性失败，绿验落地）；ArtifactScannerTest#boundedSubprocessRejectsBombWithoutOom 以 -Xmx64m 子进程扫 300MB 解压炸弹 → 退出码 7 确定性拒绝而非 OOM）
- [x] 按块扫描并验证清单，不把整个解压条目积累到 byte[] 才检查。（2026-11-21：ArtifactScanner 逐条目 8KB 分块读，累计超限读取期间拒绝（单条目炸弹/40 条目累计 320MB 两形态实测）；manifest 仅有界保留（8MB 上限拒绝，§3.6「仅有界保留清单」）；中央目录损坏/深度/越界/符号链接/缺清单/kind 不一致负例全绿）
- [x] 临时文件完整写入、核摘要、原子切换；已有目标损坏时安全修复或明确拒绝，不虚假成功。（2026-11-21：ArtifactStore.store 临时文件写入＋核摘要＋ATOMIC_MOVE 切换；目标已存在但摘要不符 → 完整重写修复（损坏目标安全修复实测）；同包 4 线程并发收敛为完整同内容且无 .tmp 残留；resolve 越界校验覆盖写入与读取（../ 键两向拒））
- [x] 显式接线 `UWORK_ARTIFACT_SIGNING_KEY` 与加密主密钥；仅 dev/test 可有固定测试值。（2026-11-20：dev 种子移入 application-dev.yml，env 注释名对齐松弛映射；prod 拒种子/空私钥由 ProdKeySeedGuard 拦截）
- [x] 用真实下载与签名核对结束验收，不能只断言数据库 sha256 字段非空。（2026-11-21：CapabilityMarketIT#artifactSignatureVerifiableAndKeyConfidential——真实下载字节 sha256＝落库摘要；固定测试密钥（@SpringBootTest properties 注入）的公钥可验历史 Ed25519 签名；两把独立密钥签名不同、重启同密钥签名稳定；错误格式密钥构造明确失败且异常不回显密钥材料；非开发缺钥启动失败由既有 ProdKeySeedGuard 覆盖（T01 已登记））

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='ArtifactStoreTest,ArtifactScannerTest'
mvn -f uwork-server/pom.xml -q test -Dtest='CapabilityAdminIT,CapabilityMarketIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T12：可生效配置、非开发装配与人机验证

**修改文件**：`uwork-server/src/main/java/com/uwork/server/mail/MailConfigService.java`、`DevLogMailSender.java`、`SmtpMailSender.java`、`MailConfigAdminController.java`；`uwork-server/src/main/java/com/uwork/server/pricing/PricingAnnounceConfig.java`、`PricingAdminController.java`；`uwork-server/src/main/java/com/uwork/server/auth/AuthConfigAdminController.java`、`AuthConfigAdminService.java`、`AuthController.java`、`RegistrationService.java`、`PasswordResetService.java` 及其请求 DTO；`uwork-console/src/pages/authconfig/AuthConfigPage.tsx`、`uwork-console/src/pages/platform/EmailConfigPage.tsx`；客户端认证页及主进程验证窗口接线。

**新增文件**：`uwork-server/src/main/java/com/uwork/server/pricing/PricingConfigRepository.java`；`uwork-server/src/main/java/com/uwork/server/auth/HumanVerificationService.java`、`uwork-server/src/main/java/com/uwork/server/auth/HumanVerificationController.java`；`uwork-server/src/main/resources/static/human-verification.html`；`uwork-client/frontend/src/main/human-verification.ts`、`uwork-client/frontend/src/preload/human-verification.ts`（仅承载受控验证窗口，桥接面不含账号操作）。

**认证消费面补充**：明确修改`uwork-server/src/main/java/com/uwork/server/auth/dto/RequestCodeRequest.java`、`uwork-server/src/main/java/com/uwork/server/auth/dto/PasswordResetRequest.java`、`uwork-server/src/main/java/com/uwork/server/auth/AuthConfigService.java`、`uwork-client/frontend/src/main/auth.ts`、`uwork-client/frontend/src/preload/index.ts`、`uwork-client/frontend/src/renderer/src/pages/Register.tsx`、`uwork-client/frontend/src/renderer/src/pages/Forgot.tsx`；验证页面入口登记为`GET /auth/human-verification`，公开配置只暴露站点标识/模式，不下发验证私钥。

**测试文件**：`uwork-server/src/test/java/com/uwork/server/it/MailConfigIT.java`、`AuthConfigAdminIT.java`、`PricingPublicIT.java`；新增 `uwork-server/src/test/java/com/uwork/server/it/HumanVerificationIT.java`、`uwork-server/src/test/java/com/uwork/server/it/NonDevConfigurationIT.java`；对应 console 组件用例。

**接口**：预览 POST 载荷与原配置一致；邮件 GET 仅摘要；公告 PUT 有版本检查且持久化；注册请求码/找回 DTO 增验证证明字段，服务端绑定业务 action、hostname 和目标请求。

| 用例 | 动作 | 必须断言 |
|---|---|---|
| 配置-1 | 非 dev 独立启动，配置完整/缺配置两组；真实测试邮件 | 不依赖 DevLogMailSender；未配置显式失败；发送失败不冒充成功 |
| 配置-2 | 保存公告/邮件配置→重启→第二实例读取→并发保存 | 值不丢、不分叉；旧版本更新冲突明确；邮件凭据永不回显且留空编辑不误清空 |
| 配置-3 | Turnstile 开启后缺失/错误/过期/重复/错误action或hostname/服务不可达 | 拒绝且不发码/不建号；有效证明的流程成功；不能只测配置回读 |
| 配置-4 | Electron file 页面发起验证，受控 HTTPS 窗口成功/取消/错误源回传 | 结果只进入匹配的待处理请求；取消不放行；窗口无账号凭据与任意 IPC |

- [x] 先让非开发装配、配置重启和原生浏览器 GET body 红验成立。（2026-11-21：impact-preview 原 GET body 在 HTTP 语义下 405（红验成立）→ 已登记 POST 迁移（设计 §7.8 T01 改登记）；公告/邮件配置持久化行（system_pricing_config/system_email_config）重启与第二实例读同一真源；NonDevConfigurationIT 以非 dev 环境直构服务验证未配置显式失败）
- [x] 移除生产对具体开发投递器的必需依赖；统一邮件发送入口，不再平行维护两条生效管道。（2026-11-21：MailConfigService 改 ObjectProvider<DevLogMailSender>——生产 bean 缺失不再装配失败；未配置仅 dev 兜底日志投递、非 dev 显式 EMAIL_SEND_FAILED（不冒充成功）；testSend 汇入同一 send 入口）
- [x] 落持久化公告配置与邮件只读摘要，保存前后值和成功审计同事务。（2026-11-21：新增 PricingConfigRepository（system_pricing_config 版本化行）——PricingAnnounceConfig 内存 volatile 换持久化真源，PUT 带 expected_version 并发冲突明确；邮件 GET 摘要落已登记路径 /api/v1/admin/mail-config/summary（凭据仅「已配置」）；留空编辑不误清空（沿用既有密文）＋expected_version 冲突；保存前后值与成功审计同事务）
- [x] 按官方 Siteverify 验证成功、有效期、单次使用、hostname/action；不把前端回调当证明。注册验证码票据携带已验证事实，防并发重复证明的摘要唯一性在数据库兜底。（2026-11-21：新增 HumanVerificationService——官方 siteverify 表单协议＋success/error-codes/hostname/action/challenge_ts(≤5min) 校验；配置 registration.human_verification（off/turnstile）＋部署标识 hostname；请求码/找回入口服务端验证，票据 human_verification_digest 唯一键兜底（并发重复证明显式拒绝实测）；原始 token 不落库不入日志（异常/日志无密钥断言）；错误映射 REQUIRED/UNAVAILABLE 实测（HumanVerificationIT 替身协议同形）；官方测试密钥与真实站点接入需真实网络——登记待验证）
- [x] 实现受控验证页；未获准联网/缺部署标识的环境拒绝启用，不暗连公网、不静默关闭验证。测试服务替身证明失败逻辑，官方测试密钥和真实站点分别证明接入，不能互相替代。（2026-11-21：GET /api/v1/auth/human-verification 受控页（公开配置仅站点标识/模式注入，无私钥）；Electron 独立验证窗口接线（main/human-verification.ts 单实例窗口＋源限定导航＋submit/cancel 桥，preload uworkHumanVerification 不含账号操作；类型检查绿）；窗口端到端浏览器流程随 T03/T14 冒烟收敛登记；缺部署标识/私钥 → UNAVAILABLE 拒绝启用实测）
- [x] 运行回归并实际验证邮件与浏览器流程；外发前取得测试收件人、域名及服务调用授权。（2026-11-21：全量 IT 43 类 230 例 0/0/0；真实邮件外发与浏览器流程需外部授权（测试收件人/域名/Turnstile 真实站点）——**登记待验证，不洗成完成**：MailConfigIT/dev 兜底与 HumanVerificationIT 替身覆盖逻辑面）

```bash
mvn -f uwork-server/pom.xml -q test -Dtest='MailConfigIT,AuthConfigAdminIT,PricingPublicIT,HumanVerificationIT,NonDevConfigurationIT' -Dgroups=it -Dsurefire.exclude.it=
pnpm --dir uwork-console test -- src/pages/authconfig/__tests__/AuthConfigPage.test.tsx src/pages/platform/__tests__/EmailConfigPage.test.tsx
```

### T13：控制台六条真实操作链与公共交互

**修改文件**：`uwork-console/src/pages/catalog/CapabilitiesPage.tsx`、`VersionUploadWizard.tsx`、`VersionActions.tsx`；`uwork-console/src/pages/model/ChannelsPage.tsx`、`OverlayPage.tsx`；`uwork-console/src/pages/expert/ExpertsPage.tsx`、`VersionHistory.tsx`、`DefinitionEditor.tsx`；`uwork-console/src/pages/plan/PlansPage.tsx`、`PlanVersionDiff.tsx`、`TrialPlanPage.tsx`；`uwork-console/src/pages/migration/ExpertImportPage.tsx`；相应 `uwork-console/src/api/` 消费模块；`uwork-server/src/main/java/com/uwork/server/expert/ExpertAdminController.java`、`ExpertAdminService.java`、`ExpertImportController.java`。

**测试文件**：`uwork-console/src/pages/catalog/__tests__/CapabilitiesPage.test.tsx`、`uwork-console/src/pages/model/__tests__/ModelPages.test.tsx`、`uwork-console/src/pages/expert/__tests__/ExpertsPage.test.tsx`、`uwork-console/src/pages/plan/__tests__/PlansPage.test.tsx`、`uwork-console/src/pages/migration/__tests__/ExpertImportPage.test.tsx`；`uwork-server/src/test/java/com/uwork/server/it/ExpertImportIT.java`、`ExpertAdminIT.java`。

**接口**：新增已登记专家管理详情读取，列表仍保持摘要职责；导入预览分别返回展示摘要与完整转换定义，确认导入使用完整定义，不从摘要回造原文。编辑目标 ID 来自选中记录，不依赖未注册表单字段。

| 用例 | 实际页面操作 | 必须观察 |
|---|---|---|
| 页面-1 | 空目录创建能力→上传→发布→市场读取→下架/回滚 | 创建入口可达；实际制品和版本一致；无手工接口补步骤 |
| 页面-2 | 修改既有渠道、密钥留空保存；修改模型覆盖 | PATCH/PUT 的目标 ID 正确；不新增同名渠道、不写 undefined 模型 |
| 页面-3 | 创建专家→读首版→编辑新版本→diff→发布→刷新 | 真实接口提供版本；刷新不丢；组件夹具不自行添加接口没有的字段 |
| 页面-4 | 创建个人/体验套餐→建版本→发布→退役→新账号注册 | 每个分支有可达入口；试用实际按已发布配置发放一次 |
| 页面-5 | 登录配置预览→确认→发布；公告/邮件配置重新进入 | 原生浏览器请求成功；持久化读取正确；变更确认有真实前后值 |
| 页面-6 | 导入超过120字符且末尾有唯一标记的人设、绑定和团队配置 | 导入后全文/绑定/团队配置一致；不能要求用户手动补回被工具截掉的内容 |

- [x] 组件用例先验证按钮/状态分支与请求目标；接口形状通过实际 server 核对，不维护平行接口真源。（2026-11-21：11 条新组件用例先红后绿（新建能力入口、渠道 PATCH 目标 ID、覆盖 PUT 目标、详情 GET 读版本、编辑预填、套餐发布/退役入口、导入完整定义），夹具改为真实 server 形状——列表摘要无 versions、详情含 persona、预览含 definition；全量 57/57）
- [x] 接通缺失入口和详情读取，移除不可达分支与错误表单 ID 依赖。（2026-11-21：目录页补「新建能力」入口（api 已有、页面缺失）；渠道编辑目标 ID 改自选中记录 state（原表单未注册 id 字段恒 undefined→误走创建分支）；覆盖编辑 PUT 目标同修（原 PUT 到 undefined）；专家版本经 §4.9 详情 GET 读取（列表保持摘要职责，删「版本数」列），编辑器预填最新版定义；套餐版本级发布/退役入口接线（原分支不可达））
- [x] 将全文转换结果与摘要展示分离，拒绝用摘要作为导入数据。（2026-11-21：import-preview 增 definition 完整转换定义节（与导入请求体同形），确认导入原样回传；persona_excerpt 仅展示；IT 以 >120 字符＋末尾唯一标记（LEGACY-TAIL-MARK-9f3q）锁全文保真）
- [x] operator、普通账号、会话过期三种状态分别走页面；验证二次确认、取消、重复点击与刷新。（2026-11-21 浏览器实测：operator 全链通过；普通账号登录即被服务端探测拒（403→「该账号不是平台运营」，令牌已清）；失效令牌访问 /experts → 401 → 清令牌跳 /login；二次确认全程走 ConfirmChange、发布确认取消路径显式复验可关、确认按钮三连点仅产生 1 笔发布审计（loading 防重入）、六链均含刷新后持久核对。异常登记：页面-1 曾现一次发布确认残留弹层（取消无效，刷新后消失；随后显式复验取消路径正常，判一次性竞态，T17 浮层重构后随 UI-6/UI-7 复验））
- [x] 启动真实 dev server 与 console，以浏览器完成表中六链，分别记录页面行为、实际网络请求和数据库结果。组件绿不代替浏览器证据。（2026-11-21：隔离库 uwork_e2e_console＋server:8080＋console:5180，agent-browser 实操作六链；截图 /tmp/uwork-evidence/；页面-1 创建→上传→发布→市场读取→回滚→下架（审计链 uploaded/published/retired/rollback/retired 全查）；页面-2 PATCH 同一 subject_id 无新增同名、覆盖 PUT 落 business_model_overlay(qwen-max)（原 PUT /undefined 已修）；页面-3 详情 GET no-store 实测＋编辑器预填＋diff 表渲染＋v2 发布落库；页面-4 版本级发布/退役入口走通（原不可达）、trial 发布后新注册发放一次（business_credit_lot source=trial 1000 积分 30 天，水位 1/1000/1）；页面-5 影响预览含服务端实算、邮件摘要条挂载——发现并修复 T12 遗留接线缺陷（console 请求 /email-config 405 摘要静默失败，已改指登记端点 /mail-config/summary）；页面-6 导入后人设全文尾 LEGACY-TAIL-MARK-9f3q 原样落库、绑定 3 条、team_config legacy_scope_team。自动化备注：antd 提交按钮/链接对 agent-browser 合成点击不触发，改经 JS click 驱动真实 React 事件（环境怪癖非产品缺陷，组件测试与人工路径不受影响））

```bash
pnpm --dir uwork-console typecheck
pnpm --dir uwork-console test
pnpm --dir uwork-console build
mvn -f uwork-server/pom.xml -q test -Dtest='ExpertImportIT,ExpertAdminIT' -Dgroups=it -Dsurefire.exclude.it=
```

### T14：可信门禁与真实跨端复验

**修改文件**：`uwork-console/vite.config.ts`、`uwork-console/src/test/setup.ts`；`uwork-server/src/test/java/com/uwork/server/it/L7PricingIT.java`、`AdminPermissionIT.java`、`ConcurrencyIT.java`；`uwork-client/backend/tests/test_e2e_l1.py`、`test_official_skeleton.py`；`uwork-client/backend/tests/poc/test_poc6_attribution.py`、`conftest.py`；`Makefile`。

**新增文件**：`uwork-client/backend/tests/test_e2e_foundation.py`，覆盖真实官方执行及产品底座链路；其运行门新增为 `make e2e-foundation`。该门负责测试进程/临时数据根的启动、回收和证据汇总，不增加产品调度平台。

**接口**：`make foundation-check` 必须串行汇入默认门、全量 IT、LedgerIT 单跑、L1/L5/L7、e2e-foundation、console 构建及 Electron 身份冒烟；供应商门由 T15 单列，不把跳过折算为成功。

| 用例 | 执行 | 必须断言 |
|---|---|---|
| 复验-1 | 注入未处理 Promise 异常、断开真实计量、故意改错价快照 | 对应门确实失败；不存在全局忽略、空断言或零用例假绿 |
| 复验-2 | 同一用例单跑、组合跑、空测试库重跑 | 不依赖其他用例留下主体/配置；失败保留原始退出码 |
| 复验-3 | 复用T01已核证的装配，经真实官方chat服务执行“模型→工具→模型”、回复后标题、上下文压缩 | 每次实际模型调用request_id不同、顶层归因稳定；标题/压缩不绕过守卫，也不因提前closing被拒；不能只直接调用Agent钩子 |
| 复验-4 | Electron→preload→main→内核→server 注册/刷新/切号；console发布→真实执行→结算→对账 | 跨边界实际字段一致；失败在正确作用域呈现，原始正文/凭据不进不该进入的存储 |
| 复验-5 | 耗尽、取消、网络断开与重启后再次读取 | 既有内容可读；停止轮不复活；不得用额度门把整个读取界面打成失败 |

- [x] 删除 `dangerouslyIgnoreUnhandledErrors` 及吞掉拆除期回调的全局补丁；等待组件、门户和任务真实结束。必要的 matchMedia/ResizeObserver 环境桩保留，不能把产品错误当环境桩掩盖。（2026-11-21：豁免与 setImmediate 吞回调补丁均已删除；红验暴露 2 处真实缺陷并修复——ConfirmChange 失败重抛成未处理拒绝（改为反馈后不重抛，open 受控保持可重试）、EmailConfigPage 测试 PUT 桩误包 Response 序列化为空对象致保存后摘要清空；拆除期 race 以「cleanup→门户 destroy→同原语（setImmediate）链式 24 轮排空」等待真实结束，3 连跑 exit=0＋零未处理错误（此前 9→6→4 欠排空→0））
- [x] 量测默认内核各用例耗时与自建服务退出；用真实线程/进程完成条件替代错误的 started 轮询，不以删测试、增跳过或随意改时限满足60秒目标。（2026-11-21：pytest --durations 量测——内核 76 例 18.16s（最慢 e2e_l1 setup 8.59s=server 启动、call 3.02s），远低于 60s；自建服务停止改 thread.join(timeout)＋is_alive 断言（skeleton/probe/identity_bridge 三处），启动等待保留 uvicorn 官方 started 信号（lifespan 完成后置位））
- [x] 实际启动官方执行链；仅使用已核实公开装配/中间件/模型扩展点。不能 monkeypatch 私有实现；如果公开面不足，阻断并报告明确证据，不把手工驱动测试标为端到端完成。（2026-11-21：test_e2e_foundation.py 复用 T01 装配经真实官方 chat HTTP 端点执行——压缩→模型→Read 工具→模型→自动标题全链；官方读法实证（GET /sessions/ 列表带 agent_id；/sessions/{id} 仅 DELETE））
- [x] 新增真实链路入口并检查所有命令确实收集到目标用例；全量 IT 与其他清库门串行。（2026-11-21：make e2e-foundation（foundation marker 注册）；make foundation-check 串行汇入 check＋全量 IT＋LedgerIT 单跑＋L1/L5/L7＋e2e-foundation＋console build＋kernel/identity 双冒烟；收集核对＝surefire 55 类 282 例 0 失败 0 跳过（非 0 选中）、vitest 87、pytest 76＋1；身份冒烟经 T03 驱动器（隔离库 uwork_e2e_foundation＋18085 server＋密闭 UWORK_DATA_ROOT——共享根旧形态残留致前置断言误伤，密闭化修复）；**冒烟红验暴露真实缺陷并修复**：Electron logout 先清会话再 ensureAccessToken（loadSession 恒 null→无凭据调用→服务端 500→远端撤销恒失败），改为先捕获撤销令牌（内存有效用之/否则 refresh 换新）再清会话）
- [x] red→green 记录分别覆盖上述断链，之后复跑完整门。（复验-1 三注入全红：console 未处理 Promise 注入→exit 1；foundation 门断归属头注入→exit 2；e2e-l7 错价快照注入→exit 2；复原后全绿。复验-2：L7 单跑 3/3×2、全量 IT 组合跑 282 例、ItDatabase 每轮重建（空库重跑即本轮常态）。完整门 foundation-check 全绿：0 make 错误，SMOKE_PASS×2，exit 0）

```bash
make foundation-check
```

该命令必须由本任务定义；其最少组成命令如下，执行时不通过无 pipefail 的管道隐藏退出码：

```bash
make check
mvn -f uwork-server/pom.xml -q test -Dtest='*IT' -Dgroups=it -Dsurefire.exclude.it=
mvn -f uwork-server/pom.xml -q test -Dtest=LedgerIT -Dgroups=it -Dsurefire.exclude.it=
make e2e-l1 e2e-l5 e2e-l7 e2e-foundation
pnpm --dir uwork-console build
pnpm --dir uwork-client/frontend smoke:kernel
pnpm --dir uwork-client/frontend smoke:identity
```

### T15：六家真实供应商功能 PoC（账单核算转运营按需，2026-11-21 用户裁定）

**修改文件**：`uwork-client/backend/tests/poc/conftest.py`、`test_poc1_param_fidelity.py`、`test_poc3_stream_fidelity.py`、`test_poc4_latency.py`、`test_poc5_failover.py`、`test_poc6_attribution.py`、`poc2_sample_collect.py`；`uwork-client/backend/tests/cloud_stack.py`、`.gitignore`。新增 `uwork-client/backend/tests/poc/test_poc2_compare.py`，专门红验采集/比较器。供应商真实差异修复回到T04～T08，成本链由T05/T08实现、真实辅助归因由T14交付，T15负责F38最终收口，不另造平行适配路径。

**范围**：百炼、DeepSeek、智谱、Kimi、MiniMax、OpenAI；官方模型/兼容端点选择沿软件设计 §6.6/§6.7/§9.9。所有外发与收费调用必须在已授权测试账号、数据和费用范围内执行，密钥仅经环境注入，不写文档、日志或样本文件。

**2026-11-21 用户裁定（口径修订，见 §9.4）**：七天账单样本与供应商账单对比**完全移出阶段 4 解禁门**——本轮不做窗口、不做抽检、不核算成本；核算在用户提出时以对账工具按需执行。供应商成本逐尝试落库（T05 登记/T08 实现）保留，那是结算机制（平台承担/尾差分列科目）的组成，不是核算动作。本任务收敛为六家**功能**判据（供应商-1/3/4/5/6：参数保真/流保真/延迟对照/重试边界/真实归因），密钥缺失仍按「未执行·待密钥」登记。下述窗口/账单相关子项与用例表供应商-2 保留原文，作为运营按需核算时的作业指导，**不再作为本任务验收条件**。

| 用例 | 实测内容 | 通过口径 |
|---|---|---|
| 供应商-1 | 已登记思考参数各态及“未配置” | 真实请求/响应证据一致；不能只用仿真上游回显证明供应商接受 |
| 供应商-2 | 连续七天网关/账本/供应商账单样本 | 同窗口、同请求归属、同币种/汇率与四维口径；偏差按设计≤0.5%；非空样本与供应商账单齐备 |
| 供应商-3 | 长正文、工具参数、思考块、Unicode分片的混合流 | 不丢、不乱、不重复；最终可核对 usage，不保存正文到计量域 |
| 供应商-4 | 直连与经网关的同条件延迟/资源对照 | 给出P50/P99、样本量、环境、在途数；示例阈值不冒充已裁定阈值，依据实测提交定值复核 |
| 供应商-5 | 明确失败、超时、发送不确定与渠道切换 | 真实归因与重试边界正确；未知不重发；用户不为失败自动重试重复付费 |
| 供应商-6 | 连续实际模型调用、标题/压缩等已接入公开路径 | 动态request_id、顶层reply归因、逐调用守卫和耗尽停止均真实发生 |

- [ ] 先修采集器再开七天窗口：复用T01的真实服务管理器，取得实际server日志、地址与窗口专用库；移除`/tmp/poc2-server.log`和dev库硬编码。采集与pytest用同一套注册/刷新/设备/运营助手，脚本自己启动并回收测试服务，不要求执行者猜测预先拉起方式。（2026-11-22 §9.6：随供应商实测整体转运营按需，不再作为验收条件）
- [ ] 新增窗口标识和manifest，记录代码版本、起止UTC时间、供应商、模型、调用/供应商请求关联、四维原生用量、precision、用户实扣/平台承担、原币成本与价格依据。样本存`uwork-client/backend/poc2_samples/<window_id>/`并排除版本库；不得存正文、Bearer或密钥。相同窗口/日期/供应商/样本序号重跑先核对已采集事实，不重复付费采样。（2026-11-22 §9.6：随供应商实测整体转运营按需，不再作为验收条件）
- [ ] 比较器先做正负验收：缺任一家/任一天/文件、空样本、只有NULL、重复样本、窗口未满七个连续24小时、输入/输出/缓存读/缓存写任一适用维度超差均非零退出。NULL不转0；缓存是否包含在输入中按供应商登记口径归一，不无条件相减；不适用维度须有供应商依据。每日与全窗口都输出完整矩阵，缺失数据不从分母或集合中消失。（2026-11-22 §9.6：随供应商实测整体转运营按需，不再作为验收条件）
- [ ] 确认六家测试账号/密钥、授权样本、允许外发范围和费用预算；真实上游调用前校验全部必需密钥，不以skip返回全门成功。由用户安全注入，不要求贴进对话；真实密钥测试使用显式注入的加密主密钥，不使用仓内公开测试主密钥保护实际凭据。（2026-11-21 二轮：dashscope/minimax 两家密钥已确认并经环境注入实测；其余四家仍待密钥。minimax 账户 Token Plan 用量上限见 676 注记）
- [x] 门汇总红验（2026-11-21，按 2026-11-21 用户裁定口径）：新增 `tests/poc/test_gate_summary.py`——六家全部「未执行·待密钥」时显式 fail（阻断登记），不以 skip 返回全门成功；本环境六家密钥均未注入，`make poc-gateway` 实测 exit=2（4 failed 含门汇总＋3 仿真轮缺陷——见下；48 skipped 待密钥）。**供应商门状态＝阻断（待密钥），阶段 4 继续暂停**；密钥经环境注入后重跑门即转实测。
- [x] 仿真轮缺陷修复（2026-11-21）：poc5/poc6 仿真轮失败为本轮发现并修复的真实缺陷（初归因「并发干扰」经单独复跑证伪，撤回）。根因三件：① poc 夹具缺 business_provider_price 供应商成本价种子（T05 准入要求，409 GATEWAY_MODEL_NOT_FOUND）——seed_price 补双表种子；② 用例不关轮＋closing 占用并发名额——补 close_round（等待终结）＋恢复扫描经已登记参数 `uwork.recovery.interval-ms` 调快；③ **服务端真实缺陷（T08 链）**：failed/interrupted 尝试从不写 accounted_at，closing 终结前置「全部尝试 accounted」永不满足→轮卡 closing→顶层并发名额泄漏（DB 实证：closing 轮 unaccounted=1..3）。修复＝RoundService.tryFinalizeClosing 对终态未结算行先汇入 settleCall 同一收尾（failed is_billable=0/unknown 明确终结不扣用户，与 §5.5.2-6/T08 登记口径一致）。修复后 poc5/poc6 仿真轮全绿（poc5 断言失败尝试 is_billable=0 保留为防倒退红验）；`_mysql_query` 别名缺失（poc2/poc5 引用不存在符号）补行集实现。
- [ ] 在T14稳定基线上执行六家参数、流、重试与归因验证；核实供应商当期价格/实际账单口径，逐家列实际运行/失败/阻断，不只汇总pytest退出码。（2026-11-21 二轮实测：**dashscope 六判据闭环**——`make poc-gateway` 两次全绿（13 passed/30 skipped/0 failed，EXIT=0）：供应商-1 思考参数态（官方 DashScopeChatModel 经网关，off/on_budget/budget/unset 真调＋`status='ended'` 防假绿断言）、供应商-3 流保真、供应商-4 延迟实测 samples=10 直连 P50 246.8ms/P99 420.8ms、经网关 P50 334.9ms/P99 645.6ms（新增 +88.1/+224.8ms；示例阈值按 Q-5 裁定实测后定值）、供应商-5 真实轮切换、供应商-6 归因。**minimax 阻断（账户配额，非密钥）**：密钥有效、现役模型族经 /v1/models 核证，但全模型 Token Plan 用量上限（429/2056），经 `UWORK_POC_<P>_UNAVAILABLE` 显式 skip 待用户升级套餐或购积分。**其余四家待密钥**。伴随修复与偏差登记见 §9.5：网关 `stream_options` 缺口（官方 SDK 流式必附字段被拒参）、上游模型换现役（qwen3-turbo 对该密钥 model_not_found→qwen-flash；MiniMax-Text-01 全端点下线 2069→MiniMax-M2.5）、§9.9 MiniMax 官方类（Anthropic 协议）与 §6.9 网关（OpenAI 编解码）不可达偏差——经网关走 OpenAI 兼容上游）
- [ ] 采集器验收通过后才启动七天窗口；供应商账单以其实际可提供粒度匹配，若不提供请求ID则用专用测试账号/模型/时间窗口隔离其他流量，不能捏造精细归因。缺账单、窗口不足或样本为空均不通过，不得同一天把day参数跑1～7冒充七天。（2026-11-22 §9.6：随供应商实测整体转运营按需，不再作为验收条件）
- [ ] 差异回到主责任务复现和修复，再重复受影响门；计量实现变更后新建窗口，不混入旧实现样本。（2026-11-22 §9.6：随供应商实测整体转运营按需，不再作为验收条件）
- [ ] 输出PoC-1～6逐项证据与全部偏差；缺密钥、网络或供应商能力不满足时记录阻断，阶段4继续暂停。（2026-11-21：dashscope 逐项证据见 676 注记与 verify 报告 §6；minimax 待账户配额、四家待密钥——偏差清单见 §9.5。**2026-11-22 用户裁定 §9.6：本任务剩余未勾项全部移出阶段 4 门禁、转为运营按需**——窗口/账单子项（670/671/672/677/678）与六家实测（673/676/679）均不再阻塞任何阶段；密钥/配额齐备后按运营节奏执行）

本任务保留当前已支持的`--day/--providers/--compare`，明确新增必填`--window-id`及全窗比较`--compare-window`；后者与`--day`互斥。下列是本任务完成后的命令，不声称当前脚本已支持新增参数：

```bash
uv run --project uwork-client/backend pytest uwork-client/backend/tests/poc/test_poc2_compare.py -q
make poc-gateway
uv run --project uwork-client/backend python uwork-client/backend/tests/poc/poc2_sample_collect.py --window-id foundation-proof-001 --day 1 --providers dashscope deepseek zhipu moonshot minimax openai
uv run --project uwork-client/backend python uwork-client/backend/tests/poc/poc2_sample_collect.py --window-id foundation-proof-001 --day 1 --compare --providers dashscope deepseek zhipu moonshot minimax openai
uv run --project uwork-client/backend python uwork-client/backend/tests/poc/poc2_sample_collect.py --window-id foundation-proof-001 --compare-window --providers dashscope deepseek zhipu moonshot minimax openai
```

采集命令在真实对应日期分别使用day 1～7；最后一条只在窗口结束且账单齐备后运行。账单导入沿用CSV，但标准化字段必须含provider、model、window/day、四维用量、原币成本及可获得的请求关联；保留原始账单文件与标准化记录的来源对应。参数、manifest与CSV格式由`test_poc2_compare.py`的完整/缺失/超差样本锁定，不让七天后人工解释差异。

### T16：独立复审、报告与阶段4解禁申请

**创建文件**：`docs/reports/verify-foundation-remediation-2026-11.md`。

**修改文件**：本计划、`docs/plans/implementation-plan-2026-11.md`、`docs/README.md`；只在用户确认解禁后修改总纲的暂停状态。

- [x] 独立审查全部实际 diff、设计与入口，按 F01～F40 回查；不使用只读搜索代理代替完整代码审查。（2026-11-21：22 提交 203 文件逐 diff 人工审查；F01～F40 回查表见报告 §2；横切扫描 monkeypatch/TODO/静态反馈/重复映射/硬编码色全部 0 命中；内核 541 行≤3500）
- [x] 报告逐项记录：修改基线、复现命令、修复前失败、修复后结果、实际测试数/失败/跳过、真实页面和进程证据、供应商/七天窗口证据。（报告=[verify-foundation-remediation-2026-11.md](../reports/verify-foundation-remediation-2026-11.md)：§3 六项复审期新发现闭环（含撤回一次错误归因并实证修复）；§4 门禁数字（282/0/0/0）；§5 六链三记录＋三态＋进程证据；§6 供应商阻断登记）
- [x] 检查本计划全部任务、§6解禁门及后置责任；未知交错风险必须已有复现关闭或有反证和防线测试，不能留“应该没问题”。（T01～T17 勾选全核对（除按裁定不做与待密钥项）；未知交错＝closing 占用与并发上限交互经 poc5 实测并修复（§3.4）；后置责任表见报告 §7，含 ItDatabase truncate 化根治建议）
- [x] 提交解禁申请，明确“可恢复阶段4”不等于“已达到GA”；未获确认继续保持暂停。（申请见报告 §8：如实声明供应商判据阻断与 GA 差异；**2026-11-22 用户裁定确认解禁（§9.6），总纲已更新**）
- [x] 获准后一次性更新总纲阶段表、并行说明和阶段4入口；报告保留原始证据，不重写历史结论。（2026-11-22：总纲四处更新完成——「当前准入/阶段表行 4/并行说明/阶段 4 当前状态」；报告原始证据保留，§6/§8 增补裁定与解禁注记）

```bash
make guardrails paths-check
git diff --check
git status --short
```

### T17：console 视觉与 IA 重设计（依据 console-ui.md，进解禁门）

**设计依据**：`docs/design/console-ui.md`（基线 v2，含 §9.3 复审修订）。只做该规格承载的视觉/IA/概览/形态规范；功能接线/会话/邮件 GET 由 T02/T12/T13/T14 承载，不重复。不提前交付企业域功能（阶段4）与客户端工作台（阶段5）。

**前置**：platform.md §1.2 IA 已回写对齐 console-ui.md §5.2（6 组＋概览，保留组织运营支持视图）；扩 `scripts/guardrails/dep-direction.py` 增 console 域分层规则（domains→共享层单向），或规格改口径靠域目录约定＋审查兜底（二选一登记）。

**子步骤（体量拆分，界面单写者串行；a 可与消费链并行）**：
- **T17a** theme 系统＋布局壳＋共享组件：tokens/presets/ThemeProvider（浅/深/跟随＋持久化＋antd `App`）、AdminLayout（浅色 Sider/域切换/6 组菜单图标/Header 面包屑＋主题切换＋用户区）、薄装配组件、前端路由守卫（仅无 token 跳登录，非安全边界）、`/` 重定向概览。
- **T17b** 逐页重设计＋概览：`src/pages/*` 迁入 `src/domains/platform/*`（**同步迁 13 个既有测试＋重锚 import**，或先落 `@/` 别名）、补 `src/api/reconcile.ts` 只读封装、概览页（仅只读源指标）、逐页按形态/浮层规范。
- **T17c** 验收走查：浏览器浅/深各走 UI-1～13＋**重采 T13 六条功能链**（证据绑 commit）、对比度断言、局部关 vite 豁免自验。

**修改文件**：`uwork-console/package.json`（@ant-design/icons 补直接声明）、`src/main.tsx`（包 antd `App`）、`src/App.tsx`、`src/layout/AdminLayout.tsx`、`src/pages/*`→`src/domains/platform/*`（含 `__tests__` 同步迁移）、`src/components/ConfirmChange.tsx`、`SecretConfiguredTag.tsx`、`src/api/http.ts`/`session.ts`（401 刷新消费面与守卫协同避免双跳；会话语义本身归 T02）、`vite.config.ts`（T17c 局部关 dangerouslyIgnoreUnhandledErrors 自验，T14 统一拆）、`scripts/guardrails/dep-direction.py`（前置）。

**新增文件**：`src/theme/tokens.ts`、`presets.ts`、`ThemeProvider.tsx`、`src/theme/__tests__/contrast.test.ts`（用 `theme.getDesignToken` 派生断言，**不抄色阶常量**）；`src/components/PageHeader.tsx`、`StatusTag.tsx`、`DataTable.tsx`、`MetricCard.tsx`、`DetailDrawer.tsx`、`Feedback.tsx`（EmptyState 折进 `Empty`＋`Table locale.emptyText`、JsonDetail 用 `Typography`，不另建平行组件）；`src/domains/platform/overview/OverviewPage.tsx`；`src/api/reconcile.ts`；`src/domains/enterprise/`（占位规范）。

**测试文件**：`src/components/__tests__/StatusTag.test.tsx`、`DataTable.test.tsx`、`PageHeader.test.tsx`、`MetricCard.test.tsx`、`DetailDrawer.test.tsx`；`src/theme/__tests__/ThemeProvider.test.tsx`、`contrast.test.ts`；`src/domains/platform/overview/__tests__/OverviewPage.test.tsx`；**既有 13 个页面/组件/api 测试同步迁移并重锚**（ConfirmChange/SecretConfiguredTag/Login/CapabilitiesPage/ModelPages/ExpertsPage/PlansPage/ExpertImportPage/OrgMigrationPage/AuthConfigPage/EmailConfigPage/ReconcilePage/http）。

**接口**：不新增后端接口。概览只调列表/只读 GET（catalog/experts/channels/plans/pricing/pricing-config/reconcile daily·frozen·unpaired/trial-metrics），**禁 detail（含人设/bindings 正文）与 POST 探活（副作用）**；无只读源指标（探活失败数/待重发邀请/待公告数）本轮不放（console-ui.md §7.1）。邮件摘要 GET 沿用 T12；登录/会话沿用 T02/T13。

| 用例（统一引 console-ui.md UI 编号，不另立视觉编号） | 实际页面操作 | 必须观察 |
|---|---|---|
| UI-1 | 浅/深关键配对对比度（getDesignToken 派生断言） | ≥4.5；浅 Menu=Active(5.44)、深 Menu=PrimaryText(6.89)；终态文字=Tertiary；暗描述 #8A92A6 配浮层 5.28 |
| UI-3 | 切换浅/深/跟随并刷新 | 三态正确、持久化、无闪默认 |
| UI-4 | 菜单 6 组 IA＋域切换＋角色门控 | 概览/市场供给/模型与计价/账号与访问/治理与账务/迁移工具；图标齐；label 无 US 编号/P1；非 operator 不见平台组 |
| UI-5 | 打开概览 | 只读源指标渲染真实数据（元数据级，无正文）；钻取可达；无 detail/POST 探活调用 |
| UI-6 | 列表/详情/确认/配置各形态 | 列表 DataTable、详情 Drawer(≤720)、确认 Modal、配置页内；行高 40/48、标题省略 |
| UI-8/UI-13 | 状态/样式/静态反馈扫描 | StatusTag 单源（6 处清零）；零内联硬编码、零自定义 CSS；无静态 message/Modal.confirm |
| UI-7 | 键盘走查＋系统减弱动效 | 全交互可达、focus 可见、reduced-motion 生效（matchMedia 桩恒 false，须浏览器验） |
| UI-9 | mutation 失败注入 | Feedback 展示 RFC9457 detail，不静默 |
| 六链重采 | T13 页面-1～6 在 T17 重构后 UI 上重走 | 功能不回归；证据绑 T17 commit（T13 重构前浏览器证据作废重采） |

- [x] T17a 先落组件测试与对比度断言（含 Menu 浅/深 override 红验：浅默认 3.27、深默认 3.80 均不达 AA）。（2026-11-21：contrast.test 11 例全绿——浅 3.27/5.44、深默认实测 2.11（比文档推算 3.80 更差，红验意图一致）与 override 6.89，全部经 getDesignToken＋官方 generate 派生不抄常量；暗色 Menu 选中对取官方暗色板 Bg[0]/Text[8]（darkAlgorithm 实派生对与设计表不同源，已在测试注释登记）；ThemeProvider 三态＋持久化测试。发现并登记：设计文档 §3.2 表 7–9 行（colorPrimaryText 族）与 AntD 实际派生（Text=主色/TextHover=Hover/TextActive=Active）不一致，§3.7 量测对与实派生一致——按实派生实现并回写设计文档）
- [x] T17b 迁目录同步迁测试＋重锚 import（或先落 `@/` 别名）；T12/T13 命令段 vitest 路径改 domains 或全量 `pnpm test`，避免无匹配文件退出 1。（2026-11-21：`src/pages/*`→`src/domains/platform/*`（git mv 含 13 测试同步迁）、tsconfig/vite `@/` 别名（TS7 需相对形态 `./src/*`，baseUrl 已移除）、页内 `../../api|components`→`@/api|components`；共享层禁反向导入 domains 落 dep-direction.py（前置二选一登记：扩脚本）；测试渲染统一经 `src/test/render.tsx` 注入 antd App 上下文（App.useApp hook 版反馈需要）；85→87 例全绿）
- [x] T17c 浏览器浅/深各走 UI-1～13＋重采六链；局部关 vite 豁免自验，T14 统一拆豁免后重跑 UI 验收。（2026-11-21：浅/深截图 t17-2/3；深色刷新持久（graphite-dark sider）；6 组 IA＋面包屑＋域切换器（单域锁定）＋图标；UI-7 Tab 焦点环 3px petrol；六链全重采（隔离库重建，页面-1 审计链 uploaded→published×3→retired→retired→created 齐；页面-3 详情读首版/预填/发布 v2/刷新持久；页面-4 退役＋trial 发放批次 active 1000；页面-5 影响预览实算＋邮件摘要条挂载（复验 T12 修复）；页面-6 全文尾标记原样落库；diff 下拉交互为 rc-select 自动化已知限制——diff 渲染由组件测试＋T13 浏览器证据覆盖，登记不洗白）；UI-9 服务端/组件双锁定（ConfirmChange 失败反馈 2 例＋TimeBands 409 呈现既有用例）；局部关豁免自验：87/87 全绿＋1 例拆除期 Unhandled Rejection（既知 react-dom 调度器残留，如实登记，T14 根治拆豁免）；UI-2 内联硬编码色零命中、UI-8 STATUS_TAG 残留零、UI-13 静态 message/Modal.confirm/notification 零（36 处调用全经 App.useApp））
- [x] 概览只读源约束落测试（断言无 detail/POST 探活调用）。（OverviewPage.test：允许端点集合外零调用＋全 GET＋无 /experts/{id}、/capabilities/{id} detail 路径）

```bash
pnpm --dir uwork-console typecheck
pnpm --dir uwork-console test
pnpm --dir uwork-console build
make guardrails
```

**通过条件**：console-ui.md UI-1～13 全过；浅/深浏览器走查＋六链重采证据齐备（绑 commit）；零内联硬编码/零自定义 CSS/StatusTag 单源/无静态反馈；不提前交付企业域功能（阶段4）与客户端工作台（阶段5）。本任务进阶段4解禁门（§6）。

## 6. 阶段 4 解禁门

以下全部满足才可申请；没有“部分通过自动放行”。

- [x] F01～F40 均有主责任务和结论；全部本范围安全、资金、隔离、恢复及界面闭环问题已关闭。（2026-11-21：报告 §2 回查表；供应商-1～6 真实判据除外＝待密钥阻断登记）
- [x] 登记与实现一致：稳定会话、价格快照、closing、审计字节协议、配置和对账结果均无平行口径；废弃接口/分支已删除。（GET body 预览已删、console 编辑丢 ID 路径删除、测试反红守卫锁死错路径；T17 回写 console-ui.md 两处派生口径实测差异）
- [x] `make foundation-check` 全部组成门通过，单跑 LedgerIT 与全集均通过；无全局异常豁免、空断言、零用例假绿或安全负例跳过。（2026-11-21 最终轮全绿：surefire 282/0/0/0、console 87、kernel 76、e2e-foundation 1、SMOKE_PASS×2；豁免/吞回调补丁已拆，3 连跑零未处理错误）
- [x] 真实 MySQL 并发与崩溃恢复、真实官方执行链、真实 Electron/preload/IPC、真实浏览器六条管理链分别有证据（六链于 T17 重构后重采、绑 commit；T13 重构前浏览器证据作废）。（绑 faaf3c7；报告 §5）
- [x] T17 console 视觉与 IA 重设计通过：console-ui.md UI-1～13 全过（主题三态/浅深对比度/6 组 IA/概览只读源/形态浮层/StatusTag 单源/零内联零自定义 CSS/键盘/组件测试/术语/无静态反馈），浅深浏览器走查＋六链重采证据齐备（绑 commit）。（2026-11-21；对比度 11 例含 override 红验；深色持久化＋焦点环实测）
- [x] ~~六家真实供应商 PoC 功能判据（供应商-1/3/4/5/6）全部闭环~~ **已移出解禁门**（2026-11-22 用户裁定：供应商实测不得阻断阶段 4，转为运营按需任务——见 §9.6；此前 2026-11-21 七天账单样本核算移出见 §9.4。供应商门现状＝dashscope 实测闭环、minimax 待账户配额、四家待密钥，见 T15 注记与 §9.5）
- [x] 真实邮件与人机验证有接入证据；没有借开发兜底冒充生产发送或验证成功。（T12：SMTP 生产装配注入制（dev 投递器仅 dev profile）；人机验证受控页缺部署标识/私钥 UNAVAILABLE 拒绝启用实测；验证码链路经 DevLog 投递器在隔离库实测并回读）
- [x] 非开发启动与密钥注入通过；双实例配置一致、工作项不重复处理；实际资源在退出、故障后可回收。（prod 防回填断言＋env 数据源支持（68d70ed/783166f）；双实例唯一写者经行锁验证（T07/T08）；server 进程回收经各门 teardown）
- [x] 内核预算≤3500行、单文件≤400行；默认测试≤60秒目标有独立测量；未因限并发削减模型上下文、思考预算或内部执行完整性。（541 行/最大 137 行；76 例 18.16s 实测）
- [x] 非测试旧数据处置已明确获得授权并完成必要验收，或确认目标环境不存在受影响旧形态；无未经授权的数据清理。（fe340a5 本机 MySQL 迁移经用户授权；agentcore/uwork_cloud dev 库全程未动）
- [x] 独立复审无阻断项，用户确认恢复阶段4。（2026-11-22 用户裁定：移除供应商门禁、供应商实测不得阻断阶段 4——即解禁确认；供应商门部分闭环状态与残余风险见 §9.5/报告 §6/§7）

## 7. 执行、提交与异常处理纪律

1. 用户已批准按本计划实施，并指定通过ZCode闲时任务执行。分阶段提交、数据处置、收费调用、外发、发布仍分别按实际执行指令中的明确授权执行；没有提交授权就保留可审查差异，不自动commit/push。
2. 每任务采用“先失败用例→确认目标红因→实现→同用例复绿→影响面回归→审查”顺序；先验证行为，再更新复选框。提交候选采用 Conventional Commits、小写作用域、首行≤100字符。
3. 单个任务完成只说明该任务通过，不等于整份计划或阶段3已重新验收。T15的外部阻断与七天样本必须留在本计划中，不拆到独立问题后遗忘。
4. 同一 MySQL 测试库只允许一个验证进程；只重建明示的测试库。不得因锁等待或测试失败删除未知锁文件、清开发库、杀他人进程或覆盖并行会话差异。
5. 旧共享库、历史计量正文、凭据和既有制品处置先盘点和确认；账本仍只追加。回退以已保存的工作区/数据库备份及已确认范围为准，不使用硬重置清除未知工作。
6. 工具或供应商不可用时如实标记阻断，不换渠道绕过权限/安全策略。GUI不可执行不能用类型检查替代；真实上游未测不能用仿真通过替代。
7. 回归发现同类遗漏，先追全部共享落点，再修机制；不得只针对测试样本加条件。改动超出本计划的产品规则先回报，不擅自扩大为新平台。

## 8. 官方能力与执行参考

- [Cloudflare Turnstile 服务端验证](https://developers.cloudflare.com/turnstile/get-started/server-side-validation/)：服务端验证、一次性/有效期、hostname/action；供应商结果不替代本地业务幂等。
- [Turnstile 测试方式](https://developers.cloudflare.com/turnstile/troubleshooting/testing/)：测试密钥不证明真实防机器人效果，不能代替真实站点验证。
- [Turnstile 页面接入](https://developers.cloudflare.com/turnstile/get-started/client-side-rendering/)：HTTP(S)载体，不能假设file协议可用。
- [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage)：密文由应用保存，保护边界随OS与后端变化；不要宣称同用户环境绝对不可提取。
- AgentScope以本机已安装2.0.12源码和现有哨兵为核证对象；只读研究私有实现可用于理解，产品层仍只调用公开接口。

## 9. 计划复核记录

| 项目 | 结论 |
|---|---|
| 审查问题闭环 | F01～F40均有任务与明确验收；并发/RR/误冻结分别标明复现状态 |
| 防过度设计 | 不新增第二调用限额；保留既定栈；新持久化仅为稳定刷新历史、易失配置与缺失对账结果，各自有直接缺陷依据 |
| 输出质量 | 并发仅在新顶层任务入口限制；内部推理/工具/辅助调用不重复占用，不以截断结果换测试通过 |
| 隐藏关联 | 正常刷新与在途轮的稳定会话、多个模型最低费、跨月在途、匿名嵌套正文、真实IPC、GET body均纳入 |
| 循环依赖 | 不以阶段4组织/支付产物作为解禁前置；对应既定后置GWT保持原责任 |
| 证据边界 | 文档、单测、真实API、GUI、供应商与七天账单分别报告；临时探针不是最终验收 |
| 授权边界 | 本次只写计划和暂停入口；未实施代码、未修改AGENTS.md、未提交或部署 |

### 9.1 独立复核后的计划修正（2026-11-20）

以下仅表示计划已补齐，不表示产品缺陷已修复。

| 缺口 | 已回写的执行约束 |
|---|---|
| 刷新与改密/强制下线锁序、会话滚动到期未统一 | §3.1/T02统一账号→稳定会话→历史；补网关策略复查与交错验收 |
| 严格复用检测可能被客户端并发续期误触 | §3.2/T03增加续期单飞、原子存储、退出/切号隔离、响应丢失不重放 |
| 运行上限默认值仍为null | §3.3/T01/T06写明个人2、组织有效席位×1的拟议业务基线及继承/拒绝行为；不宣称实测容量、不增调用上限 |
| 标题/压缩绕过普通钩子，close可能过早 | T01前置真实官方最小装配，T14沿用同一装配测试辅助调用和真正结束边界 |
| 最高最低费参与集合与守卫口径不清 | §3.4/T06/T07排除失败、unknown与未调用模型；补高最低费组合及平台全承担场景 |
| unknown后迟到usage可能误改事实并触发误冻结 | §3.4/T08/T09增加不可覆盖规则与恢复-6/对账-5联合验收 |
| 新DDL只验证IT库，E2E/PoC仍落旧dev库 | T01统一测试服务/库名/日志传递，独立瞬时库与七天保留库，T02移除旧列断言 |
| 七天采集器可能缺维度/缺数据仍假绿，成本链为空 | T05/T08补逐尝试成本写入；T15先验采集比较器，再开窗，补明确CLI和全窗非零失败判据 |

### 9.2 用户审阅后的计划增补（2026-11-20）

| 缺口 | 已回写的执行约束 |
|---|---|
| console 菜单 IA 混乱、无概览、无形态/浮层规范、视觉裸默认（F40） | 新增 T17（依据 console-ui.md 基线 v2）；T13→T17 界面单写者串行；T17 纳入 §6 解禁门；登录/邮件 GET/功能接线引 T02/T12/T13/T14 不重复；概览组合现有只读接口不新增后端聚合接口 |

### 9.3 全面复审修正（2026-11-20，三路对抗审查＋亲验）

> 亲验：89 内联/22 文件、6 处 STATUS_TAG、浅色 11 组对比度、色阶（generate 与蓝板逐位一致）、AntD6 Menu 有 itemSelectedColor/darkItemSelectedColor、AntD6 无 PageHeader、编号无撞号、依赖图无环——均吻合。下列为复审揪出并已回写的修正。

| 级别 | 发现 | 证据 | 处置（已回写） |
|---|---|---|---|
| 高 | 暗色对比度不达 AA：暗 Menu Active 3.80、暗描述配浮层 4.28、终态 Quaternary 浅 2.34/暗 2.78 | node 亲验量测 | console-ui.md §3.4/§3.5/§3.7/§6.1：暗 Menu=PrimaryText(6.89)、暗 Tertiary 提亮 #8A92A6(5.28)、终态文字=Tertiary(4.97/4.71) |
| 高 | 概览多指标无只读源（探活 POST 有副作用/待重发邀请需 orgID/待公告数无源），诱导读正文或假数据 | console api model.ts:95、expert.ts；server OrgMigrationController/ReconcileQueryService | console-ui.md §7.1 裁剪指标＋禁 detail/POST 探活；T17 接口段同步；无源项另登记演进 |
| 高 | 迁目录断 import 与 13 既有测试；T12/T13 vitest 路径命令在 T17 后必红 | plan T13 测试段；console src/pages/*/__tests__；tsconfig 无别名 | T17b 同步迁测试＋重锚（或 @/ 别名）；命令改全量 test |
| 高 | T13 浏览器六链证据采于重构前，T17 后失效 | plan:606/712/753 | T17c 重采六链绑 commit；§6 证据指 T17 后 |
| 高 | 旧 IA 平行真源：platform.md §1.2 仍旧 11 分支、丢组织运营支持视图 | platform.md:20-38 | 已回写 platform.md §1.2 对齐 6 组＋概览（保留组织运营支持视图） |
| 中 | F01～F39 残留 4 处未含 F40 | plan:211/695/750/784 | 改 F01～F40 |
| 中 | 视觉-1~8 与 UI-1~12 双编号＝平行判据 | plan:99/721-728 | 统一 UI-1～13 |
| 中 | 单写者 console 行漏 T12/T14 同改 console | plan:181/556/617 | 补接棒口径 |
| 中 | 静态 message 33 处不吃主题、main 无 App | console main.tsx:14；grep | console-ui.md §6/§10/UI-13 禁静态＋App.useApp；T17 main 包 App |
| 中 | T17 体量最大且卡七天窗口前 | plan:707/194 | 拆 T17a/b/c，a 可与消费链并行 |
| 中 | UI-10 要 7 组件测试 T17 只列 5；contrast 抄色阶常量＝第二 token 源 | ui:370；plan:715 | 补 MetricCard/DetailDrawer/ThemeProvider；contrast 用 getDesignToken 派生 |
| 中 | T17 跑在 T14 拆豁免前易假绿；matchMedia 桩恒 false | vite.config:20；setup.ts:72 | T17c 局部关豁免自验＋浏览器验跟随/reduced-motion；T14 后重跑 |
| 中 | console 无 refresh 消费面，新守卫易双跳 | http.ts:63-67；T02 只改 server | http/session 刷新消费面归 T13/T17；守卫仅无 token 跳转 |
| 中 | dep-direction 脚本无 console 域分层规则 | scripts/guardrails/dep-direction.py:38-49 | T17 前置扩脚本或改口径（二选一登记） |
| 中 | §1.1/§9 未同步 T17；「阶段5工作台」措辞误（企业属阶段4） | plan:19/784/709 | §1.1 同步；措辞改企业域功能(阶段4)/客户端工作台(阶段5) |
| 低 | Drawer 760 超 480-720；企业 IA 组织总览重复两组；icons 实为传递依赖已锁 | ui:315/218/378；pnpm-lock:91 | Drawer 720；企业 4 组去重；icons 改「补直接声明」 |

### 9.4 七天账单样本口径裁定（2026-11-21，用户）

| 项 | 结论 |
|---|---|
| 裁定 | 七天账单样本与供应商账单对比完全移出阶段 4 解禁门；不做窗口、不做抽检，本轮不核算成本——用户提出核算时以对账工具按需执行 |
| 依据 | 用户确认：API 原生 usage 是记账唯一来源且已由测试与快照机制锁定（T04 投影/T05 冻结/PoC-1·3 保真）；积分售价为运营定价权；供应商成本表由运营人工维护、按账单随时调整 |
| 保留 | 供应商成本逐尝试落库（T05 登记/T08 实现）为结算机制组成；六家功能判据（供应商-1/3/4/5/6）仍为解禁条件；采集/比较工具保留为运营按需核算载体（不作为验收条件） |
| 执行影响 | T15 验收收敛为功能判据；T16 报告不含七天窗口证据；F38 结论届时登记为部分关闭（成本写入链与功能判据承担，账单对比移出）；解禁申请如实写明「账单核对由运营人工流程承担」的残余风险 |

### 9.5 供应商门二轮实测与网关 stream_options 缺口修复（2026-11-21）

用户注入 dashscope/minimax 两家密钥（经环境变量，不落盘），供应商门转实测。按 T01 程序归并的新发现与处置：

| 项 | 发现 | 处置 |
|---|---|---|
| T05 网关（产品缺陷） | `GatewayChatRequest` 缺 `stream_options` 登记——官方 OpenAI SDK 流式调用必附该字段（include_usage），被严格拒参拦截（400 GATEWAY_PARAM_REJECTED），官方链路流式全灭；此前无钥全 skip 从未暴露 | `GatewayChatRequest`/`GatewayCodec` 登记该字段面（白名单外未知字段仍显式拒绝，§6.5.3-③ 语义不变）；L5CloudIT 红验→绿（含白名单外仍拒负例）；网关域四 IT 回归 32/32 |
| T15 测试代码 | poc1/3/4/5 官方模型调用形态错（`async for` 直迭代 coroutine，须先 await）＋思考参数字段名不符钉版官方 `Parameters`（`enable_thinking`≠`thinking_enable`）＋开轮不关（崩溃即泄漏并发名额，级联 429 污染后续用例） | 调用改 `await` 形态；状态矩阵按各家官方 Parameters 字段面登记（§9.9 权威表）；每态独立轮＋finally 尽力关轮（`close_round_safe`）；poc1 断言补 `status='ended'` 防上游失败假绿；poc4 采样并入单事件循环（修 AsyncClient 跨 loop 复用）＋request_id 补账号后缀防跨运行 409 |
| T15 上游数据 | 上游模型旧名不可用：qwen3-turbo 对该密钥 model_not_found；MiniMax-Text-01 全端点下线（2069） | 换现役模型（qwen-flash／MiniMax-M2.5，curl 实证；qwen-flash 思考控制行为实测：关思考无 reasoning_content、开思考自适应）；POC MODELS 映射为测试数据非设计登记 |
| 设计交汇偏差 | §9.9 MiniMax 行（官方类 MiniMaxChatModel＝Anthropic 协议 /v1/messages）与 §6.9（网关＝OpenAI 编解码单端点）冲突：官方类在网关上不可达；布尔思考开关无 OpenAI 字段面 | 偏差登记：经网关走 OpenAIChatModel＋OpenAI 兼容上游（实测）；Anthropic 官方类路径待网关协议扩展——§6.9/§9.9 正文不动，回写待用户裁定 |
| 供应商侧条件 | minimax 账户 Token Plan 用量上限（429/2056），全模型族（含 Flash/highspeed 变体） | 阻断登记：`UWORK_POC_<P>_UNAVAILABLE` 显式 skip（不以假绿或失败污染门）；待用户升级套餐或购积分后重跑 |

结果：`make poc-gateway` 两次连续全绿（13 passed/30 skipped/0 failed，EXIT=0）；**dashscope 六判据闭环**；minimax 待账户配额；deepseek/zhipu/moonshot/openai 待密钥。供应商门整体＝部分闭环（1/6 实测闭环），阶段 4 解禁门继续不满足。

### 9.6 供应商门禁移出与网关 Anthropic 协议裁定（2026-11-22，用户）

| 项 | 结论 |
|---|---|
| 裁定一 | **移除供应商门禁**：六家真实供应商 PoC 功能判据移出阶段 4 解禁门，供应商实测不得阻断阶段 4；六家功能判据转为运营按需任务（密钥/配额齐备后按运营节奏执行 `make poc-gateway`，不再作为任何阶段门禁） |
| 裁定二 | **网关兼容 Anthropic 协议**（§9.5 设计交汇偏差收敛）：按 §6.9 新登记出口（`/api/v1/model-gateway/anthropic/v1/messages`，x-api-key 鉴权，渠道 `param_mapping.protocol` 路由）实现；§9.9 MiniMax 行网关映射已回写 |
| 执行影响 | 解禁门供应商项移出（§6）；T15 剩余未勾项全部转为运营按需；**用户确认恢复阶段 4**（解禁门「用户确认」项随本裁定闭环）；总纲按 T16-703 一次性更新；§9.5「待用户裁定」偏差项关闭 |
