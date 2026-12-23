# UWork 客户端详细需求（用户故事）

> 文档角色：三端详细 PRD 之「客户端」（故事编号前缀 `US-CLI`）。把 overview.md 中落在客户端的需求细化为用户故事，每条含 Given/When/Then 验收标准，可直接转为测试用例与任务拆解。
> 关联文档：[README.md](../README.md)（总览与 REQ↔US 双向映射）｜需求总纲 [overview.md](../overview.md)（定位/非目标/迁移专章）｜术语表 [glossary.md](../glossary.md)｜`software-design/`（各故事标注的 § 落点）。
> 聊天窗口重设计（2026-11-29 登记，US-CLI-83/87 等）：已实施并验收（2026-12-01，分支 feat/chat-window-redesign-2026-11）。
> 编号规则：`US-CLI-NN` 数字递增不复用；优先级（P0/P1/P2）与原 REQ 一致，不擅自升降。REQ-MODEL-08 与 REQ-WORKSPACE-12 两条新增需求已于 2026-11-05 经用户逐项评审采纳为正式需求（裁定记录见 [README.md](../README.md) §5）；US-CLI-53~71 为旧仓对照增补故事（无源 REQ 映射，2026-11-05 第二轮裁定合并，见 [README.md](../README.md) §5.3）；US-CLI-72~73 为 2026-11-06 完善增补故事（无源 REQ 映射，见 §3.9 与 refine-prd-2026-11.md）；US-CLI-74 与 US-CLI-75~76 为 2026-11-10 第三轮增补故事（无源 REQ 映射：修改密码见 §3.1，个人本地知识库见 §3.10，裁定记录见 [README.md](../README.md) §5.4 与 audit-us-2026-11.md §3）；US-CLI-77~78 为 2026-11-13 第四轮增补故事（无源 REQ 映射：文档解析连接器与政务文档整理插件见 §3.11，裁定记录见 [README.md](../README.md) §5.5 与 [research-ocr-tech-2026-11.md](../../reports/research-ocr-tech-2026-11.md) §5.3）；US-CLI-79~82 为 2026-11-18 第五轮增补故事（无源 REQ 映射：端侧追问、待发队列与引导、录音转写见 §3.12，裁定记录见 [README.md](../README.md) §5.7 与 [research-kernel-upgrade-2.0.12-2026-11.md](../../reports/research-kernel-upgrade-2.0.12-2026-11.md) §5）；US-CLI-100~101 为 2026-12-12 增补故事（US-CLI-100 关联 REQ-EXPERT-03，见 expert.md §3.4；US-CLI-101 无源 REQ 映射，见 chat.md §3.14；裁定记录见 [README.md](../README.md) §5.11）；US-CLI-102~106 为 2026-12 记忆与向量模型能力补齐增补故事（无源 REQ 映射：记忆与向量模型装配及知识库混合见 workspace.md §3.18，只读展示见 settings.md §3.19，自定义模型用途与本地档见 model.md §3.20，计费口径见 billing.md §3.21）。
> 术语纪律：全文遵守 [glossary.md](../glossary.md)（组织/积分/专家/启用/上游供应商/模型渠道/模型网关/额度/主 Agent/Leader 等标准词；禁用词见 glossary.md A.5）。

---

## 1. 端概述

### 1.1 定位与角色

| 项 | 说明 |
|---|---|
| 载体形态 | Electron 客户端（React 19 / Vite / TanStack Query，AntD 5 + AntD X，D-17 已决）+ 本地内核（Python 3.12，AgentScope 官方骨架）；数据根 `~/.uwork`（软件设计 §1.3） |
| 端定位 | 专家工作台的第一表面：会话、工作空间、专家、能力管理、模型偏好、计费展示都在客户端完成；业务判定在云端与内核（架构原则 A-2「单引擎、多表面」、A-3「薄产品层」） |
| 服务角色 | 游客（注册/登录/按公开配置渲染）、个人账号（全功能个人面）、组织成员（使用组织授权能力与额度）、组织管理员（另见 enterprise.md 的组织管理入口） |
| 数据边界 | 会话正文、记忆与原文件本地保存；模型调用经云端模型网关传所需上下文，授权云嵌入/重排可传所需片段，OCR 可将待解析文件送平台自有/政务栈内服务；传输与处理不等于云端持久保存。云端网关强制消费鉴权与计量，上游密钥不下端 |
| 失败纪律 | 所有异常路径显式报错并给语义错误码，禁止静默降级为成功（架构原则 A-5） |
| 消费边界 | 以下所有会话、重试、专家委派、自动任务与事件外调用均受 US-CLI-43/46 约束：实时累计已发生消耗，余额/成员额度任一归零即停新模型/工具调用；在途配置快照不豁免耗尽，仅当前已发出的模型调用可完成，尾差平台承担 |

### 1.2 信息架构（导航树与页面清单）

```
客户端
├─ 登录 / 注册（按平台配置渲染；邀请一步建号入口；找回密码）
├─ 会话（默认页＝新会话空态；无独立欢迎页/概览页）
│  ├─ 左侧列表：上组「工作空间」（用户所建空间及其会话，点击行展开/收起）／下组「最近任务」（平铺，对应按会话默认空间）；分组均可收起
│  ├─ 会话详情：消息流、思考块、工具过程、轮次消耗、压缩与失败提示
│  └─ 输入区：工作空间（弹层切换与新建）、模型、多行发送/停止（附件 P1）
├─ 知识库（本地知识库列表、文档管理与索引状态、检索设置）
├─ 专家（市场列表、安装、授权引导、更新/卸载）
├─ 能力（插件/技能/连接器；已安装管理；启停；自定义能力）
├─ 设置（多页设置中心：通用、套餐与积分、外观、快捷键、通知、模型、我的能力、专家、记忆、存储、本地数据、归档、关于；基础设置本轮补齐待审核，网络与内核诊断另期，不列占位页）
└─ 登录 / 注册 / 找回密码 / 邀请注册（按平台配置渲染）

**导航与账户入口（2026-11-24 裁定；同日二次修订；2026-11-30 账户菜单整改＋快捷入口补充与顺序裁定；2026-12-01 计费并入设置中心）**：上部＝新会话；工作空间不占导航——新建任务时在输入卡切换或新建，文件夹/重命名/归档在设置中心工作空间页，记忆在设置中心记忆页（US-CLI-86）；底部无分组平铺＝专家、能力市场、知识库；计费与套餐移出主导航，为设置中心「设置」组「套餐与积分」页（`/settings/billing`），入口＝账户区用量浮窗「查看详情」与账户菜单快捷项；账户菜单＝身份头块（头像＋用户名＋邮箱）、设置、外观子菜单三档、套餐升级（设置中心计费页套餐页签深链）、使用统计（设置中心计费页用量页签深链）、我的组织（有组织时）、更新日志（置灰占位不可点击、沉底）、退出登录（顺序按应用偏好→计费→账号→信息占位分组）；账户行尾＝用量速度计、设置齿轮。
```

**新会话空态形态（已裁定 2026-11-05）**：登录后默认进入「新会话」页——基本问候语/欢迎语 + 输入框 + 预置问题（推荐提示），沿用旧仓现行形态；**不设独立欢迎页**，不含氛围层/壁纸/问候系统。

---

## 2. 核心用户旅程

### 旅程 A：新用户从注册到第一轮对话（含体验套餐）

用户打开客户端 → 登录页按 `GET /api/v1/public/auth-config` 渲染（默认仅邮箱方式）→ 输入邮箱获取验证码（6 位/5 分钟/60 秒冷却）→ 设置密码完成注册 → **自动发放体验套餐**（1000 积分/30 天/全部公开模型，DECISION-29）→ 创建首个会话（未选空间，自动落一个按会话的默认空间）→ 选择模型发起第一轮 → 回复尾部展示本轮消耗与余额。
异常分支：验证码过期重发；关闭开放注册时报 `REGISTRATION_CLOSED` 并引导使用邀请；第一轮即触发消费鉴权（体验批次到期或被并发耗尽仍可返回 `BILLING_INSUFFICIENT_CREDIT`）；断网时报需联网校验。

### 旅程 B：安装能力并在会话中使用（含计费闭环）

用户进入能力市场（三 Tab）→ 选择插件卡片（服务/发布者/能力/所需权限四要素）→ 安装（校验→解包三防→装入固定目录→插件组件补装/跳过）→ 需授权的连接器进入授权引导（钥匙串存凭证）→ 启用后内核装配可见 → 在会话中调用 → 调用阶段按四维单价实时累计扣减，按 reply_id 聚合一轮一个结算批次，回复尾部区分在途估算与最终用量。
异常分支：安装中断后重启自检幂等修复；未安装却被调用返回 `CAPABILITY_NOT_INSTALLED`；积分/额度零时前端提示、内核拒绝无预检调用，云端模型网关逐调用强制鉴权与计量；在途耗尽仅当前已发出的模型调用可完成，禁止下一模型/工具调用，尾差平台承担。

### 旅程 C：组织成员受邀加入并使用组织空间

管理员发邀请邮件 → 成员点链接（邮箱预填且锁定）→ 设密码一步完成建号+加入组织（免验证码）→ 进入客户端默认引导到组织工作区 → 在组织空间发起会话，消耗记组织账（按成员月度额度）→ 额度用尽即报 `BILLING_QUOTA_EXCEEDED` 并给申请额度入口。
异常分支：已被注册账号用其他邮箱打开邀请 → `INVITATION_EMAIL_MISMATCH`；席位满 → `ORG_SEAT_FULL`；被管理员移除 → `active→leaving→left`，下一轮预检拒绝组织空间，在途轮先结算。

### 旅程 D：安装并使用专家（含定义同步与缺授权）

用户在专家市场选择专家 → 安装（云端下发基本 schema 与绑定关系，人设不落盘）→ 绑定的技能/连接器/插件按固定目录规则补装 → 授权检测三态（待授权/已授权/失效）→ 启用后出现在会话「选择专家」列表 → 会话开始强拉专家定义 → 每轮发送前轻校验（距上次 >60s）。
异常分支：绑定能力未装提示缺件并给安装入口；跳过授权的连接器在调用时显式报 `CONNECTOR_AUTHORIZATION_MISSING` 并标「缺授权」徽标；云端定义变更 → 会话内提示，人设下一轮生效、新增绑定自动补装；断网 → `EXPERT_SYNC_FAILED` 会话不启动。

### 旅程 F：配置本机基础设置

用户进入设置→通用调整启动/关闭行为→存储选择新任务默认文件位置→快捷键调整命令与发送方式→通知选择类型及免打扰→本地数据查看占用并清理可重建文件。设备项仅本机生效，改默认位置不移动旧文件；账号数据清除需单独确认并保留工作文件。旧能力导入取消，不扫描其他产品目录。

---


## 3. 用户故事（按域分文件）

| 域文件 | 内容 |
|---|---|
| [account.md](account.md) | 账号与登录 |
| [workspace.md](workspace.md) | 工作空间与知识库 |
| [model.md](model.md) | 模型偏好与自定义模型 |
| [expert.md](expert.md) | 专家 |
| [capability.md](capability.md) | 能力与文档解析 |
| [billing.md](billing.md) | 计费与订阅 |
| [settings.md](settings.md) | 设置中心、存储、快捷键、本地数据与外壳 |
| [chat.md](chat.md) | 会话草稿与端侧执行 |
| [infra.md](infra.md) | 基础设施与体验 |

## 4. 覆盖率对照表（US-CLI ↔ 原 REQ）

| 用户故事 | 原 REQ | 优先级 | 交付范围 | 备注 |
|---|---|---|---|---|
| US-CLI-01 | REQ-ACCOUNT-01 | P0 | MVP 必须（GA 前） | |
| US-CLI-02 | REQ-ACCOUNT-02 | P0 | MVP 必须（GA 前） | |
| US-CLI-03 | REQ-ACCOUNT-03 | P0 | MVP 必须（GA 前） | |
| US-CLI-04 | REQ-ACCOUNT-04（被邀侧） | P0 | MVP 必须（GA 前） | 邀请管理侧在企业端 US-ENT-02~07 |
| US-CLI-05 | REQ-ACCOUNT-08（客户端侧） | P0 | MVP 必须（GA 前） | 平台配置侧为 US-PLT-11 |
| US-CLI-06 | REQ-ACCOUNT-09 | P1 | GA 后首个版本 | |
| US-CLI-07 | REQ-ACCOUNT-10 | P1 | GA 后首个版本 | |
| US-CLI-08 | REQ-ACCOUNT-05 | P1 | GA 后首个版本 | |
| US-CLI-09 | REQ-ACCOUNT-06 | P1 | GA 后首个版本 | |
| US-CLI-10 | REQ-ACCOUNT-07 | P1 | GA 后首个版本 | |
| US-CLI-11 | REQ-WORKSPACE-01 | P0 | MVP 必须（GA 前） | 组织归属空间另见 US-ENT-01 |
| US-CLI-12 | REQ-WORKSPACE-02 | P0 | MVP 必须（GA 前） | |
| US-CLI-13 | REQ-WORKSPACE-03 | P0 | MVP 必须（GA 前） | |
| US-CLI-14 | REQ-WORKSPACE-04 | P0 | MVP 必须（GA 前） | |
| US-CLI-15 | REQ-WORKSPACE-05 | P0 | MVP 必须（GA 前） | |
| US-CLI-16 | REQ-WORKSPACE-06 | P0 | MVP 必须（GA 前） | |
| US-CLI-17 | REQ-WORKSPACE-07（已下线） | — | 已下线（2026-11-29） | 整链移除，见故事正文 |
| US-CLI-18 | REQ-WORKSPACE-08 | P0 | MVP 必须（GA 前） | |
| US-CLI-19 | REQ-WORKSPACE-09 | P1 | GA 后首个版本 | |
| US-CLI-20 | REQ-WORKSPACE-10 | P0 | MVP 必须（GA 前） | |
| US-CLI-21 | REQ-WORKSPACE-11 | P0 | MVP 必须（GA 前） | |
| US-CLI-22 | REQ-MODEL-01 | P0 | MVP 必须（GA 前） | |
| US-CLI-23 | REQ-MODEL-02 | P0 | MVP 必须（GA 前） | |
| US-CLI-24 | REQ-MODEL-03 | P0 | MVP 必须（GA 前） | |
| US-CLI-25 | REQ-MODEL-04、REQ-QUALITY-02 | P0 | MVP 必须（GA 前） | |
| US-CLI-26 | REQ-MODEL-05 | P0 | MVP 必须（GA 前） | |
| US-CLI-27 | REQ-MODEL-06 | P0 | MVP 必须（GA 前） | |
| US-CLI-28 | REQ-MODEL-07、REQ-QUALITY-04（端侧） | P0 | MVP 必须（GA 前） | 管理端聚合为 US-PLT-17 |
| US-CLI-29 | REQ-MODEL-08 | P0 | MVP 必须（GA 前） | 用户裁定 2026-11-05 采纳 |
| US-CLI-30 | REQ-EXPERT-01 | P0 | MVP 必须（GA 前） | |
| US-CLI-31 | REQ-EXPERT-02 | P0 | MVP 必须（GA 前） | |
| US-CLI-32 | REQ-EXPERT-04 | P0 | MVP 必须（GA 前） | 云端定义侧为 US-PLT-04 |
| US-CLI-33 | REQ-EXPERT-05 | P1 | GA 后首个版本 | |
| US-CLI-34 | REQ-EXPERT-03 | P1 | GA 后首个版本 | |
| US-CLI-35 | REQ-CAPABILITY-01 | P0 | MVP 必须（GA 前） | |
| US-CLI-36 | REQ-CAPABILITY-02 | P0 | MVP 必须（GA 前） | |
| US-CLI-37 | REQ-CAPABILITY-03 | P0 | MVP 必须（GA 前） | |
| US-CLI-38 | REQ-CAPABILITY-04 | P0 | MVP 必须（GA 前） | |
| US-CLI-39 | REQ-CAPABILITY-05 | P0 | MVP 必须（GA 前） | |
| US-CLI-40 | REQ-CAPABILITY-06 | P0 | MVP 必须（GA 前） | |
| US-CLI-41 | REQ-CAPABILITY-07 | P0 | MVP 必须（GA 前） | |
| US-CLI-42 | REQ-BILLING-01 | P0 | MVP 必须（GA 前） | |
| US-CLI-43 | REQ-BILLING-02、REQ-BILLING-04（可见部分）、REQ-QUALITY-06 | P0 | MVP 必须（GA 前） | 账本与对账为 US-PLT-16 |
| US-CLI-44 | REQ-BILLING-10 | P0 | MVP 必须（GA 前） | 配置侧为 US-PLT-10 |
| US-CLI-45 | REQ-BILLING-09、REQ-BILLING-11（展示部分） | P0 | MVP 必须（GA 前） | 规则配置侧为 US-PLT-07/08 |
| US-CLI-46 | REQ-BILLING-03 | P0 | MVP 必须（GA 前） | |
| US-CLI-47 | REQ-BILLING-06/08 | P1 | GA 后首个版本 | |
| US-CLI-48 | REQ-MIGRATION-02 | — | 已取消，不提供 | 旧能力导入整链移除；管理端为 US-PLT-13/14；编号不复用 |
| US-CLI-49 | REQ-QUALITY-03 | P0 | MVP 必须（GA 前） | |
| US-CLI-50 | REQ-QUALITY-05、REQ-QUALITY-07 | P0 | MVP 必须（GA 前） | |
| US-CLI-51 | REQ-QUALITY-01 | P0 | MVP 必须（GA 前） | |
| US-CLI-52 | REQ-WORKSPACE-12 | P0 | 本轮补齐，待审核 | 本地数据分类清理与当前账号清除，保留工作文件 |
| US-CLI-53 | —（research-legacy-2026-11 来源） | P0 | MVP 必须（GA 前） | 打断与终态行；来源 L27/L39 |
| US-CLI-54 | —（research-legacy-2026-11 来源） | P1 | GA 后首个版本 | 会话重命名/归档/删除；来源 L38 |
| US-CLI-55 | — | P0 | 本轮补齐，待审核 | 通用设置、开机启动、托盘与窗口生命周期 |
| US-CLI-56 | —（research-legacy-2026-11 来源） | P0 | MVP 必须（GA 前） | 应用内自动更新；来源 L45/L57 |
| US-CLI-57 | — | P0 | 本轮补齐，待审核 | 真实通知、类型/免打扰、测试与系统支持说明 |
| US-CLI-58 | —（research-legacy-2026-11 来源） | P1 | GA 后首个版本 | 长任务防休眠；来源 L48 |
| US-CLI-59 | —（research-legacy-2026-11 来源） | P1 | GA 后首个版本 | 附件与拖拽导入；来源 L46 |
| US-CLI-60 | —（research-legacy-2026-11 来源） | P1 | GA 后首个版本 | 产物与文件预览；来源 L26/L51 |
| US-CLI-61 | —（research-legacy-2026-11 来源） | P1 | GA 后首个版本 | 多账号添加与切换；来源 L50 |
| US-CLI-62 | —（research-legacy-2026-11 来源） | P1 | GA 后首个版本 | 内核状态与重启；来源 L01/L47 |
| US-CLI-63 | —（research-legacy-2026-11 来源） | P1 | GA 后首个版本 | 崩溃转储与本地诊断；来源 L36/L49 |
| US-CLI-64 | —（research-legacy-2026-11 来源） | P1 | GA 后首个版本 | 备份与换机迁移；来源 L55（UC-26） |
| US-CLI-65 | —（research-legacy-2026-11 来源） | P1 | GA 后首个版本 | 自动任务；来源 L30~L33 |
| US-CLI-66 | —（research-legacy-2026-11 来源） | P2 | GA 后 | 代理与受控环境；来源 L55（UC-27） |
| US-CLI-67 | —（research-legacy-2026-11 来源） | P2 | GA 后 | 设备查看与下线；来源 L55（UC-28） |
| US-CLI-68 | —（research-legacy-2026-11 来源） | P1 | GA 后首个版本 | 内嵌浏览器标签；R1 翻案 2026-11-05；来源 L51 |
| US-CLI-69 | —（research-legacy-2026-11 来源） | P2 | 待取证后定稿 | 远程预览（取证=远端文件预览）；R2 翻案 2026-11-05；来源 L51 |
| US-CLI-70 | —（research-legacy-2026-11 来源） | P0 | MVP 必须（GA 前） | 外观设置（2026-12 重写为内置主题库：默认浅/深＋四款壁纸主题）；R3 翻案 2026-11-05；来源 L52 |
| US-CLI-71 | —（research-legacy-2026-11 来源） | P1 | GA 后首个版本 | 会话工具面板；R4 翻案 2026-11-05；来源 L09（UC-08） |
| US-CLI-72 | —（2026-11-06 完善增补） | P1 | GA 后首个版本 | 设置中心总览与多端同步；见 refine-prd-2026-11.md F-5 |
| US-CLI-73 | —（2026-11-06 完善增补） | P0 | MVP 必须（GA 前） | 个人套餐订阅生命周期（升级/续费/退订，低档到期重购）；见 refine-prd-2026-11.md F-3 |
| US-CLI-74 | —（2026-11-10 第三轮增补） | P1 | GA 后首个版本 | 修改密码；审核发现 B1，见 audit-us-2026-11.md |
| US-CLI-75 | —（2026-11-10 第三轮增补） | P0 | MVP 必须（GA 前） | 个人本地知识库：创建与建库；裁定 R-C，见 README §5.4 |
| US-CLI-76 | —（2026-11-10 第三轮增补） | P0 | MVP 必须（GA 前） | 知识库检索与治理；裁定 R-C/R-F，见 README §5.4 |
| US-CLI-77 | —（2026-11-13 第四轮增补） | P1 | GA 后·随首个政务场景包 | 文档解析连接器；裁定 R-K/R-M/R-N，见 README §5.5 与 research-ocr-tech-2026-11.md §5.3 |
| US-CLI-78 | —（2026-11-13 第四轮增补） | P1 | GA 后·随首个政务场景包 | 政务文档整理插件（场景包）；裁定 R-J/R-M，见 README §5.5 与 research-scenario-focus-2026-11.md §6.3 |
| US-CLI-79 | —（2026-11-18 第五轮增补） | P1 | GA 后首个版本 | 澄清式追问（官方内置 AskUser）；裁定 ADR-018，见 README §5.7 |
| US-CLI-80 | —（2026-11-18 第五轮增补） | P1 | GA 后首个版本 | 运行中连续发送与待发队列；裁定 ADR-019 |
| US-CLI-81 | —（2026-11-18 第五轮增补） | P1 | GA 后首个版本 | 不打断当前执行的引导；裁定 ADR-019 |
| US-CLI-82 | —（2026-11-18 第五轮增补） | P1 | GA 后首个版本 | 录音转写输入（R9 改判）；裁定 ADR-020，见 README §5.7 |
| US-CLI-83 | —（2026-11-24 客户端整改增补） | P0 | MVP 必须（GA 前） | 会话草稿、首轮创建与会话运行时（2026-12-07 增补） |
| US-CLI-84 | —（2026-11-24 客户端整改增补） | P0 | MVP 必须（GA 前） | 登录记忆与冷启动恢复 |
| US-CLI-85 | —（2026-11-24 客户端整改增补） | P0 | MVP 必须（GA 前） | 用量摘要与个人套餐升级 |
| US-CLI-86 | —（2026-11-24 工作空间与设置中心修订） | P0 | MVP 必须（GA 前） | 输入卡工作空间切换与新建 |
| US-CLI-87 | —（2026-11-26 界面系统化整改） | P0 | MVP 必须（GA 前） | 回复内容渲染与结构化消息模型 |
| US-CLI-88 | —（2026-11-26 界面系统化整改） | P0 | MVP 必须（GA 前） | 界面状态、文案与缓存隔离纪律 |
| US-CLI-89 | —（2026-11-26 界面系统化整改） | P0 | MVP 必须（GA 前） | 会话详情浮窗与行几何 |
| US-CLI-100 | REQ-EXPERT-03 | P1 | GA 后首个版本 | 子 Agent 委派与执行详情（2026-12-12 增补；官方团队机制与子 Agent 模板） |
| US-CLI-101 | —（2026-12-12 增补） | P1 | GA 后首个版本 | 执行清单与进度胶囊；见 chat.md §3.14 |
| US-CLI-102 | —（2026-12 记忆与向量模型能力补齐增补） | P0 | MVP 必须（GA 前） | 记忆默认开启与可见可删可整理；见 workspace.md §3.18 |
| US-CLI-103 | —（2026-12 记忆与向量模型能力补齐增补） | P0 | MVP 必须（GA 前） | 向量模型与知识库建库绑定；见 workspace.md §3.18 |
| US-CLI-104 | —（2026-12 记忆与向量模型能力补齐增补） | P0 | MVP 必须（GA 前） | 新建知识库弹窗只读展示向量模型；见 settings.md §3.19 |
| US-CLI-105 | —（2026-12 记忆与向量模型能力补齐增补） | P0 | MVP 必须（GA 前） | 自定义模型向量用途与本地档；见 model.md §3.20 |
| US-CLI-106 | —（2026-12 记忆与向量模型能力补齐增补） | P0 | MVP 必须（GA 前） | 记忆与向量调用计费口径；见 billing.md §3.21 |
| US-CLI-201 | REQ-WORKSPACE-02/06 | P0 | 本轮补齐，待审核 | 新任务默认文件位置与存储信息；见 settings.md §3.22 |
| US-CLI-202 | — | P0 | 本轮补齐，待审核 | 快捷键配置与发送方式；见 settings.md §3.22 |
| US-CLI-203 | REQ-BILLING-01/02/10 | P0 | 本轮补齐，待审核 | 套餐摘要、积分概览与购买弹窗；见 billing.md §3.23 |
| US-CLI-204 | REQ-BILLING-02/04 | P0 | 本轮补齐，待审核 | 分页用量与积分记录；见 billing.md §3.23 |

> 客户端共 106 条故事（US-CLI-01~106）：US-CLI-01~89 为 P0×55、P1×31、P2×3；US-CLI-90~106 的优先级以各故事正文为准。其中 US-CLI-01~52 对应源 REQ（REQ-MODEL-08、REQ-WORKSPACE-12 已于 2026-11-05 经用户评审采纳为正式需求）；US-CLI-53~71 为旧仓对照增补（19 条，无源 REQ 映射，2026-11-05 第二轮裁定合并，见 [README.md](../README.md) §2.10/§5.3）；US-CLI-72~73 为完善增补（2 条，无源 REQ 映射，2026-11-06，见 [README.md](../README.md) §2.11）；US-CLI-74~76 为第三轮增补（3 条，无源 REQ 映射，2026-11-10，见 [README.md](../README.md) §2.12 与 audit-us-2026-11.md）；US-CLI-77~78 为第四轮增补（2 条，无源 REQ 映射，2026-11-13，见 [README.md](../README.md) §2.13/§5.5）；US-CLI-90~93 见 model.md §3.16、US-CLI-94~99 见 settings.md §3.17（2026-11-28 增补，本覆盖率表未逐条列出）；US-CLI-100 关联 REQ-EXPERT-03、US-CLI-101 无源 REQ 映射（2026-12-12 增补，见 [README.md](../README.md) §5.11）；US-CLI-102~106 无源 REQ 映射（2026-12 记忆与向量模型能力补齐增补，见 workspace.md §3.18、settings.md §3.19、model.md §3.20、billing.md §3.21）。
> 原 REQ 中不在本端主责的条目（组织管理、平台配置、上架、对账等）见 enterprise.md 与 platform.md 的覆盖率表；72 条 REQ 的全量双向映射见 [README.md](../README.md)。
