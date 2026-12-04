> 软件设计（唯一）。11 章入口：§1 运行时目录 / §2 数据模型（ID、表与初始化 DDL）/ §3 能力安装 / §4 专家同步 / §5 积分计费 / §6 模型网关 / §7 账号与组织 / §8 工作空间、记忆与知识库 / §9 模型偏好 / §10 自动任务 / §11 客户端基础设施。
> 更新：2026-11-18。关联文档：[需求总纲](../design/overview.md)、[三端需求与裁定](../design/README.md)、[术语表](../design/glossary.md)、[架构总览](architecture.md)。云端 DDL 唯一落点 §2.7.1（MySQL 8），本地 DDL 唯一落点 §2.7.2（SQLite）。本文不承担实施排期；各章判据是实现前验证或功能验收要求，不代表实现已通过。
> 聊天窗口重设计契约（§8.14/§8.15 等聊天执行域登记）：已实施并验收（2026-12-01，分支 feat/chat-window-redesign-2026-11）。
> 本文承载模块设计、表结构、接口、算法与验收落点；未决和未验证项显式标注，历史报告仅保留决策依据，不作为另一份生效设计。

---

# 1. 运行时数据目录体系

> 元信息：角色=域设计·运行时目录（**目录树唯一权威定义处**）｜状态=基线 v2 修订 1（用户裁定：精简层级；迁移范围收窄为能力与旧智能体定义）｜更新=2026-11-18
> 上游：三端故事（REQ-WORKSPACE-06、REQ-MIGRATION-02/04）、本文 §3.1（能力目录引用此处）
> 取证输入：`_work/evidence-workdeck.md`（旧仓登记树、`paths.cjs` 常量、残留清理计划考古）

---

## 1.1 旧仓为什么越迭代越乱（结构性原因）

旧仓为双根模型（`~/.workdeck` 运行时 + `~/workdeck` 用户资产），叠加三层分域。考古结论指出四个结构性缺陷：① **退役≠物理清除**（能力下线只移出登记树，磁盘留存；清理脚本只产候选不执行）；② **登记树漂移**（文档与代码各改各的，留痕对了树没回头改）；③ **无分层不变量**（可重建与不可重建数据混放，「清缓存/卸残留」无可执行判定）；④ **路径常量散拼**（多处自拼，清理迁移追不上新增）。

新体系逐条对应：分层不变量（§1.2/§1.3）、登记树即代码生成物（§1.6）、退役即清除策略（§1.4 清理时机列）、路径常量单点（§1.6）。

## 1.2 分层原则

| 层 | 判定 | 删除后果 |
|---|---|---|
| 设备层 | 多账号共享、与账号无关（能力实体、安装记录、设备身份、日志） | 重新登录后按需重建 |
| 账号层 | 单账号私有（业务库、官方库、空间、记忆、自定义能力） | 该账号本地数据丢失（云端有账本的除外） |
| 缓存与临时 | 无活动/恢复引用的缓存与 staging 可回收；quarantine 不属本层 | 可重建或安全回收，不删除账号原始数据 |

设计规则（用户裁定 2026-11-03：**不设多余层级**）：程序与更新文件归**应用安装目录**管理（不属于数据根，自动更新器负责）；数据根只保留设备层、账号层、缓存三类必要内容，不再设中间包装目录。

**用户文件红线**：用户绑定的文件夹永远不在数据根内；任何清理、卸载、迁移操作**绝不触碰**数据根之外的任何路径（工具层路径安全另见 §8.5）。

## 1.3 目录树（唯一权威）

数据根：`~/.uwork/`（工程代号期命名；正式名称依赖 DECISION-01，改名须在首次公开发布前完成）。开发环境数据根：`~/.uwork-dev/`（与生产完全隔离）。命名遵守**底座不可见原则**（§2.4）：目录与文件名不出现技术底座名称。

```
~/.uwork/                          # 数据根
├── capabilities/                          # 设备层：市场与组织分发的能力（多账号共享）
│   ├── skills/<capability_id>/            #   技能（目录名=12 字符能力 ID）
│   ├── connectors/<capability_id>/        #   连接器
│   └── plugins/<plugin_id>/               #   插件本体（含 links/）
├── accounts/<account_key>/                # 账号层（account_key=云端不可变 account_id）
│   ├── engine.db                          #   官方组件库（表结构由组件自管；文件名中性）
│   ├── platform.db                        #   平台业务库（business_/system_ 表）
│   ├── capabilities/                      #   自定义与 Agent 创建能力（账号私有）
│   │   ├── skills/<capability_id>/ · connectors/ · plugins/
│   ├── agents/<agent_id>/                 #   官方工作区（组件 basedir）
│   ├── spaces/<space_id>/                 #   工作空间目录（默认空间落点）
│   ├── memory/<space_id>/.reme/            #   本账号本设备按空间隔离的长期记忆
│   └── knowledge_bases/                   #   本账号知识库
│       ├── <kb_id>/raw/                   #     原始文件（不可当缓存删除）
│       ├── <kb_id>/manifest.json          #     配置/云端模型 ID，无密钥
│       └── index/                        #     共用向量索引单实例，每库一 collection
├── quarantine/                            # 设备级隔离区；禁止自动删除，清理须用户确认
├── install.db                             # 设备级安装记录与持久化安装操作
├── device.json                            # 设备身份（设备 ID+公钥指纹；私钥在 OS 钥匙串）
├── settings.device.json                   # 设备级设置（明度/通知/托盘/网络/侧栏；见 §11.1）
├── logs/                                  # 日志（滚动，容量上限）
├── crash/                                 # 崩溃转储（上传后保留 7 天【示例】）
├── cache/                                 # 缓存（模型卡片、HTTP 缓存、更新包下载；可随时删）
└── tmp/                                   # 临时锁与安装 staging；活动/待恢复操作占用路径不可扫
```

- 内核端口握手与单实例锁为进程临时文件，放 `tmp/`（重启即失效）。
- 同机多账号：能力共享与私有边界见 §3.11。
- 浏览器标签确认下载落 `cache/browser-downloads/`（2026-11-07 设计轮增补 US-CLI-68；cache/「可随时删」语义内，见 §11.10）。
- 网关令牌密文落 Electron `userData/gateway-tokens/<account_id>.enc`，不在数据根；safeStorage 不可用时不落盘，登出/清本地数据时删除。内容 `{id, token}`，临时文件＋rename 原子替换。

## 1.4 目录属性表

| 目录 | 事实源 | 所有者进程 | 创建时机 | 清理时机 | 能否删除 | 敏感级别 | 容量上限 |
|---|---|---|---|---|---|---|---|
| `capabilities/**`（设备） | 安装记录 | 内核 | 能力安装 | 卸载/孤儿清理 | 可（走卸载流程） | 中（技能正文明文） | 无硬限，面板可视 |
| `install.db` | 本文件 | 内核 | 首次安装 | — | 删=安装记录丢失（能力文件成孤儿，对账转隔离区） | 中 | — |
| `device.json` | 云端设备注册 | 内核 | 首次启动 | 注销设备 | 删=设备身份重建（云端旧身份吊销） | 中 | — |
| `settings.device.json` | §3.11.1/§11.1 | 主进程 | 首次启动 | 随「清除本地数据」重置默认 | 可（重置为默认值并提示） | 低（不含凭证与账号业务数据） | — |
| Electron `userData/gateway-tokens/<account_id>.enc` | 主进程网关令牌存储 | 主进程 | 登录/令牌签发 | 登出/切号/清本地数据 | 可（safeStorage 密文） | 高（凭证密文） | 单账号一个当前令牌 |
| `logs/`、`crash/` | — | 主进程+内核 | 启动 | 滚动/7 天 | 可 | 中（脱敏后仍含元数据） | 日志 ≤500MB、转储 ≤1GB【示例】 |
| `accounts/<key>/platform.db` | 本文件 | 内核 | 首次登录 | 退出登录可选清除 | 删=本地业务数据丢失 | 高 | — |
| `accounts/<key>/engine.db` | 官方组件 | 内核（经官方接口） | 首次会话 | 随账号数据 | 删=会话与官方记录丢失 | 高（会话正文） | — |
| `accounts/<key>/agents/**` | 官方组件 | 内核 | 首个 Agent | 官方 ttl/清理 | 可 | 中 | — |
| `accounts/<key>/spaces/**` | 空间登记 | 内核 | 默认空间/绑定 | 空间永久删除时（§8.15） | 可 | 中 | — |
| `accounts/<key>/memory/**` | 官方记忆组件 | 内核 | 首次记忆写入 | 随空间删除 | 删=该空间记忆丢失 | 高 | — |
| `accounts/<key>/capabilities/**` | 安装记录 | 内核 | 自定义创建/导入 | 用户删除 | 可 | 中 | — |
| `cache/`、账号内明确标为缓存的内容（不含 raw/manifest/业务库） | — | 各使用方 | 按需 | 随时/水位淘汰 | 可（自动重建） | 低 | ≤1GB【示例】 |
| `accounts/<key>/knowledge_bases/<kb_id>/raw/`、`manifest.json` | 原始文件与建库配置；官方记录经 engine.db 接口管理 | 内核 | 建库/导入 | 用户确认删库/清除本账号 | 不可当缓存删；清除将丢源文件 | 高 | 面板可视 |
| `accounts/<key>/knowledge_bases/index/` | raw + 配置 + 官方记录派生 | 内核单例 | 建库/重建 | 停止全部 KB 句柄后重建/清除 | 可重建；不可并发扫活跃索引 | 高（内容派生） | 面板可视 |
| `quarantine/` | 孤儿文件/异常制品，非缓存 | 内核 | 对账隔离 | 仅用户逐项确认 | 不自动删除；含账号内容时按账号隔离展示 | 高 | 达水位仅告警 |
| `tmp/`（staging、锁） | 安装操作表/进程锁 | 内核 | 按需 | 操作已终态且无恢复/回滚引用后回收 | 活动操作及待恢复操作占用者不可扫 | 中 | ≤2GB【示例，超限告警】 |

**凭证（已验证结论）**：OS 钥匙串为唯一真相；任何凭证明文不落数据根。2026-11-24 探针实测官方 `CredentialRecord` 将 `POST /credential/` 的密钥明文写入账号 `engine.db`，因此禁用官方明文存储：产品层网关凭证的 `api_key` 只存占位串 `uwork-runtime-gateway-token`，真实令牌由 §7.1 `RuntimeAuthState` 提供；存量真实密钥必须经官方 `PATCH /credential/{id}` 原位清成占位串，失败即停并上报，不复用明文。

## 1.5 账号键与切换

`account_key = business_account.id`（云端生成、不可变的 account_id）；邮箱仅为登录标识，去空格/归一小写用于登录匹配，不折叠点号、不参与目录生成。改邮箱不迁目录；切换账号先停止该账号运行/关闭 KB 与记忆句柄、释放专家内存，再切换活跃目录（含 KB、缓存与本地空间关联，数据不互访）。设备能力实体可共享，账号偏好与授权不可共享。platform.db 是平台业务事实源，engine.db 是官方记录事实源；KB 配置在 manifest、官方文档记录在 engine.db、向量索引为派生态，不能称 engine.db 为唯一业务真相。

## 1.6 单一真相机制（防再漂移）

1. **本文件 §1.3 目录树是唯一定义**；任何文档引用目录一律写「§1.3 + 路径」。
2. 代码常量模块 `runtime_paths.py`（内核）与 `paths.ts`（客户端）**由本文件表格生成**（`tools/gen_runtime_paths.py`；CI 校验生成物一致，GUARDRAIL-05）。
3. **禁止任何模块自行拼数据根子路径**（架构测试 + 红验）。
4. 新增目录先改本文件（表格+树）再生成代码。

## 1.7 操作影响矩阵（五操作 × 目录层；应用安装目录不在数据根，由卸载器整体处理）

| 操作 | 设备能力/安装记录 | 当前账号（含 KB） | 其他账号 | cache/ tmp/ | quarantine/ | 数据根外 |
|---|---|---|---|---|---|---|
| 卸载应用 | 停止操作后询问删或保留 | 逐账号确认，默认可保留 | 逐账号确认 | 无活动/恢复引用才删 | 单列清单确认，不能随 tmp 清空 | 应用安装目录由卸载器移除；用户文件不动 |
| 清除本地数据 | 明确选中设备能力才清；重建设备身份前终止安装并恢复一致态 | 二次确认范围；含 raw/manifest/索引、平台与官方记录 | 未选中不动 | 仅回收无占用缓存/staging | 单独确认，禁止连带删除 | 不动 |
| 切账号 / 退出 | 实体不动，清内存授权与账号装配；删除退出账号的网关令牌密文 | 关闭句柄、保留；可选清除须确认含 KB 原始文件 | 目标目录激活 / 不动 | 保护安装操作占用路径 | 不动 | 不动 |
| 应用升级 | 不动；与能力安装互斥切换 | 不动 | 不动 | 仅清无活动/恢复引用 tmp | 不动 | 更新器保留两份应用回滚位 |
| 首次启动 | 只读检测旧根并引导能力迁移 | 登录后按 account_id 创建 | 不动 | 按需创建 | 对账发现孤儿才创建 | 旧根只读 |
| 备份导出（§8.11） | 不导出凭证或设备身份 | 空间配置/记忆/附件引用；可含 KB raw+manifest，不含派生索引 | 不涉及 | 不备份 | 不自动纳入 | 仅用户选择的导出目的地写入；绑定文件不改 |

验收新增：改邮箱后目录不变；清缓存不删 raw/manifest/quarantine；退出、升级与中断安装并发时 staging/备份仍可恢复；切账号不能复用前账号 KB 句柄或专家正文。

## 1.8 旧数据根迁移（`~/.workdeck` → 本体系；范围=能力与旧智能体定义，用户裁定 2026-11-03）

| 旧路径（取证） | 处置 |
|---|---|
| 旧能力安装登记与能力文件（技能/插件/连接器） | **迁移**：导入向导只读扫描 → 兼容项转换装入新固定目录（origin=migration）；不兼容项生成重装清单（REQ-MIGRATION-02） |
| 旧智能体定义（云端资产） | **迁移**：经云端转换工具导入为新专家定义（REQ-MIGRATION-04），与本地目录无关 |
| 旧会话历史、空间绑定、记忆目录 | **不迁移**（用户裁定：旧客户端数据不迁移） |
| 旧账号凭证、票据、流程编排资产、旧计量 | **不迁移** |
| 旧残留（skills-cache、evidence、legacy 等） | **不迁移** |

迁移工具约束：一次性向导（检测→预览→执行→报告）；源目录只读；失败保留源并可重试；可跳过（全新开始）。

## 1.9 验收判据

| 判据 | 方式 |
|---|---|
| 目录树与代码常量一致（生成物 diff 为零） | CI（GUARDRAIL-05） |
| 影响矩阵逐行自动化用例（含「数据根外绝不触碰」负例：数据根外哨兵文件操作后原样存在） | 集成用例 |
| 磁盘扫描断言：人设正文、凭证明文不出现在数据根任何位置 | 红验扫描 |
| 数据根内目录/文件名不含技术底座名称 | 命名断言（GUARDRAIL 红验） |
| 旧能力导入：预览清单准确、失败不部分写入、跳过可用 | 迁移工具用例 |

---

# 2. 数据模型：短 ID、表前缀与初始化脚本

> 元信息：角色=域设计·数据模型（**ID 规范与全部业务表 DDL 的唯一落点**）｜状态=基线 v2 修订 3（自包含化；DECISION-23 已决 MySQL 8）｜更新=2026-11-18
> 上游：三端故事（全部 REQ）、各域设计｜取证：`_work/evidence-agentcore.md` §2、`_work/evidence-workdeck.md` §8
> 数据库引擎：云端 **MySQL 8.0+（DECISION-23 已决）**；本地 SQLite。PostgreSQL 专有机制的等价替换见 §2.1.1。

---

## 2.1 盘点口径与引擎定案

- 旧 agentcore：98 个 Flyway 脚本，**逻辑表 115 张（现存 93 / 已删 22）**【实证，`_work/evidence-agentcore.md` §2】；旧 workdeck 内核 Alembic **终态 19 张**【实证】。逐表处置见 §2.5（100%）。
- **引擎=MySQL 8.0+**（用户裁定）。DDL 方言与并发机制按 MySQL 书写。

### 2.1.1 PostgreSQL 专有机制的 MySQL 等价替换（设计定案）

| 原依赖（PG） | MySQL 8 等价 | 落点 |
|---|---|---|
| citext（邮箱大小写不敏感唯一） | `utf8mb4_0900_ai_ci` 排序规则（ci=大小写不敏感）+ 入库前归一（去空格） | 邮箱/邀请邮箱列 |
| 部分唯一索引（`WHERE status='pending'` 等） | **生成列 + 唯一索引**：条件成立时取业务键、否则 NULL（MySQL 唯一索引允许多 NULL） | invitation/subscription/membership-owner 等处 |
| `pg_advisory_xact_lock`（同主体扣减串行化） | **主体行锁**：事务内 `SELECT ... FOR UPDATE` 锁 `business_billing_subject` 行 + `FOR UPDATE SKIP LOCKED`（MySQL 8 支持） | §5.5.3 |
| timestamptz | `TIMESTAMP(6)`，统一存 UTC（连接时区 `+00:00`） | 全部时间列 |
| jsonb / text[] | JSON | 对应列 |
| bigserial | `BIGINT AUTO_INCREMENT` | 流水表 |
| append-only 触发器函数 | BEFORE UPDATE/DELETE 触发器 + `SIGNAL SQLSTATE '45000'` | 账本表 |

## 2.2 （口径见 §2.1）旧表盘点

见 §2.1 第一条（取证口径与结论不变）。

## 2.3 短 ID 规范（全部平台 ID 统一一种格式）

### 2.3.1 总则

| 项 | 规定 |
|---|---|
| 字符集 | 字母、数字、下划线；**全小写**（大小写不敏感文件系统与 URL 安全） |
| 唯一格式 `short_id` | `^[a-z2-7]{12}$`（base32 小写字母表） |
| 生成算法 | **纯随机 60 bit**（加密安全随机源）；不用时间序——业务排序一律用 `created_at` 列 |
| 碰撞概率 | 60 bit ≈ 1.15×10¹⁸；单表百万级生日碰撞概率 ≈ 4×10⁻⁷；表内 UNIQUE 兜底、目录创建查存在性兜底，冲突重生成 |
| 适用范围 | **全部平台生成 ID**：账号、组织、空间、订单、批次、制品、专家、能力、安装记录、渠道、令牌、设备、审计事件——含能力目录名与专家标识 |
| 类型前缀 | 不带 |
| 内外分离 | 不分离；例外见 §2.3.3 |
| 展示 | 人可读名称用 `display_name` 等名称字段；ID 仅作标识 |

### 2.3.2 能力与专家的标识

`capability_id`、`expert_id` 与其他 ID 同格式（12 字符），云端（市场发布）或内核（自定义/Agent 创建）生成。来源区分靠安装记录 `origin` 字段（marketplace / organization / custom / agent_created / plugin_component / migration）。兼作目录名（12 字符小写，文件系统安全）。

### 2.3.3 例外与豁免

| 对象 | 规定 |
|---|---|
| `business_credit_ledger_entry.id` | `BIGINT AUTO_INCREMENT`（只追加、不对外） |
| 官方组件生成 ID（会话、Agent、`reply_id`、事件 id，位于 engine 库） | 豁免：官方格式直接透传 |

### 2.3.4 各类 ID 一览（契约登记表）

| 类别 | 示例 | 正则 | 长度 | 生成方 | 唯一性范围 |
|---|---|---|---|---|---|
| 平台 ID（含能力/专家/目录名/附件） | `qz4m2xk7ab3c` | `^[a-z2-7]{12}$` | 12 | 云端/内核 | 单表或单目录（附件 `attachment_id` 为内核生成，2026-11-29 登记） |
| 官方组件 ID（会话/轮次/Agent） | 官方 UUID 形态 | 官方定义 | — | 官方组件 | 官方库 |
| `reply_id` | 官方事件字段 | 官方定义 | — | 官方组件 | 全局（计费幂等键） |
| `client_message_id` | UUID（渲染层生成，2026-11-29 聊天窗口重设计登记） | UUID 形态 | — | 渲染层生成、main 校验、内核持久化 | 全局（发送/编辑重发幂等键，`business_chat_dispatch` 主键；不是轮 ID） |

## 2.4 表前缀方案（business_ / system_；用户裁定 2026-11-03）

| 类别 | 判定规则 | 前缀 |
|---|---|---|
| **系统表** | 平台支撑与治理表：不承载产品业务实体（平台配置、审计） | **`system_`** |
| **业务表** | 承载产品业务实体（身份、组织、计费、定价、网关、目录、专家、空间、能力、任务） | **`business_`** |
| **官方组件表** | 底座框架自建自管的表（engine 库 13 张）：不加前缀、不改名、不改结构（禁 fork） | 无前缀 |

- 库隔离：云端=平台库（`business_`/`system_`，MySQL）；本地三库——`engine.db`（官方组件）、`platform.db`（账号级业务表）、`install.db`（设备级安装记录），均 SQLite。跨库不建外键。
- **底座不可见原则**：运行时一切可见命名（库文件、目录、进程、接口、日志、界面）不出现技术底座名称；底座名称只出现在工程文档内部。
- 命名细则：单数实体、snake_case、布尔 `is_/has_`、外键 `<entity>_id`、状态 `varchar+CHECK`、金额 `DECIMAL(20,4)`、时间 `TIMESTAMP(6)`(UTC)、索引 `ix_/uq_`。项目前缀仍禁止。

## 2.5 旧表映射总表（100% 覆盖；本节为禁用词扫描允许区）

> 处置枚举：保留改名（承接数据语义）、合并、废弃、「概念承接·表重建」。**旧云端数据一律不迁移**（用户裁定；组织成员清单 CSV 导出供邀请除外）；唯一例外=旧智能体定义经转换导入（REQ-MIGRATION-04）。

### 2.5.1 agentcore 现存 93 张（去向表名按本修订 MySQL 方案）

| 旧表 | 处置 | 去向 / 理由 |
|---|---|---|
| acgo_tenant | 概念承接·表重建 | `business_organization` |
| acgo_user | 概念承接·表重建 | `business_account` + `business_account_identity` |
| acgo_role / acgo_role_binding / acgo_role_permission | 概念承接·表重建 | `business_membership.role` + 权限常量 |
| acgo_session | 废弃 | `business_auth_session` 承接 |
| acgo_principal | 废弃（V8 已删） | 历史表 |
| acgo_audit_event | 概念承接·表重建 | `system_audit_event`（**MVP 即含防篡改哈希链校验字段**，用户裁定） |
| acgo_audit_archive / acgo_topic_cluster | 废弃 | P2 再议 |
| acgo_rate_limit_rule | 延后 | 应用层内置，规则外置 P2 |
| acgo_metering_record | 废弃（V73 已删） | 计量断链反面教材（HAZARD-22）；`business_usage_record` 承接 |
| acgo_model_provider | 保留改名 | `business_model_channel` |
| acgo_model | 保留改名（合并） | `business_model_price`/`business_model_overlay`/渠道 `model_catalog` |
| acgo_provider_template / acgo_platform_model | 概念承接·表重建 | 渠道模板字段 + `business_model_overlay`（模型平台级统一管理）；自定义模型（BYOK）已于 2026-11-28 实现，来源 `source='custom'`，仅在内核本地登记、经独立 BYOK 网关通道、不进账务；`GET /v1/models` 在平台合并视图之后追加本机启用的自定义模型 |
| acgo_pii_policy / acgo_tenant_settings / acgo_idempotency_record | 废弃（表） | 字段化进 `business_organization_policy`；幂等由各表幂等键承载 |
| acgo_auth_flow / acgo_password_reset_token | 概念承接·表重建 | `business_registration_ticket` |
| acgo_employee_profile / acgo_external_identity / acgo_external_link_request | 废弃 | 范围外（消息渠道 P2 另立） |
| acgo_action_auth_rule | 概念承接 | 能力 manifest 权限声明 + 授权状态 |
| acgo_dingtalk_oauth_state | 废弃（V60 已删） | 历史表 |
| digital_employee / de_version | 概念承接·表重建 | `business_expert` + `business_expert_version`（旧定义经 REQ-MIGRATION-04 转换导入） |
| de_user_enablement | 概念承接·表重建 | `business_expert_install.status` |
| de_skill_binding / de_tool_binding / de_agent_task_binding | 概念承接·表重建 | `business_expert_version.bindings` |
| de_sop_flow_binding / de_kb_binding | 废弃 | 编排不做；知识库 P2 |
| de_trigger / de_auto_task | 废弃（旧链） | `business_automation_task_*`（P1） |
| de_tool_allowance | 概念承接 | manifest 权限 + 组织白名单 |
| de_robot / de_robot_binding | 废弃（表） | 消息渠道 P2 |
| de_invocation / de_sop_progress / de_sop_run / de_execution_run / de_execution_state / de_execution_step / de_feedback / de_pending_confirm / de_clarify_discriminant（历史已删） | 废弃 | 云端执行面已退役 |
| sop_flow / sop_flow_version / sop_grant / sop_execution_projection | 废弃 | 应用编排永不 |
| dk_auth_ticket | 概念承接·表重建 | `business_gateway_token` + 内核票据本地化 |
| dk_device_audit_event / dk_review_event | 概念承接·表重建 | 端侧审计**哈希链**（旧仓机制平移）→ `business_audit_outbox` + `system_audit_event` 链校验 |
| dk_gateway_call_record | 保留改名 | `business_gateway_call_record`（DECISION-24 起点） |
| dk_kernel_device / dk_device_identity | 概念承接·表重建 | `business_device` |
| dk_schedule_mirror / dk_schedule_missed | 概念承接·表重建 | P1 自动任务校验面（MVP 不建表） |
| dk_kpb_bundle | 废弃 | 旧装配包无后继 |
| dk_session_summary | 废弃 | 端侧持有；云端不存正文类数据 |
| act_tool / act_tool_descriptor | 概念承接·表重建 | `business_capability(kind=connector)` + manifest |
| act_call_record | 废弃 | 事件流审计 |
| act_auth_profile / act_tool_credential / act_oauth_flow / act_endside_credential_presence | 概念承接 | 端侧钥匙串 + `key_ref` |
| act_local_connector / act_user_disabled_connector | 概念承接·表重建 | `business_capability_install` |
| act_plugin_artifact | 概念承接·表重建 | `business_capability_version` |
| acm_conversation / acm_memory_item / acm_memory_tag / acm_ttl_config / acm_memory_entry / acm_memory_audit / acm_memory_extract_cursor | 废弃（表） | 官方 ReMe 按空间目录 |
| ack_knowledge_base / ack_document / ack_chunk / ack_kb_version / ack_tag / ack_tag_binding / ack_kb_share | 废弃（表） | 知识库 P2 用官方能力 |
| aco_app / aco_app_version / aco_app_api_key / aco_run / aco_node_execution / aco_run_checkpoint | 废弃 | 应用编排不做 |
| acsm_skill / acsm_skill_version / acsm_skill_install / acsm_skill_resource / acsm_skill_load_log | 概念承接·表重建 | `business_capability` + `business_capability_version`；安装态本地 |
| auto_task_definition / auto_task_owner_revision / auto_task_template / auto_task_execution_summary / auto_task_report_receipt | 概念承接·表重建 | P1 `business_automation_task_*` |
| expert_team / expert_team_version | 概念承接·表重建 | `business_expert(kind=team)` + `business_expert_version.team_config` |
| todo_task | 废弃 | 放弃 |
| obs_v82_block | 废弃 | 哨兵临时表 |

### 2.5.2 agentcore 历史已删 22 张

均废弃（无后继）：acgo_principal、acgo_metering_record、acgo_dingtalk_oauth_state、de_invocation、de_sop_progress、de_sop_run、de_execution_run、de_execution_state、de_execution_step、de_feedback、de_pending_confirm、de_clarify_discriminant、sop_trial_request、sop_v78_step、sop_v78_edge、sop_v78_node、sop_v78_stage、sop_v78_input、sop_v78_tool、sop_v78_def、sop_v78_block、obs_v82_block。

### 2.5.3 workdeck 本地 19 张

| 旧表 | 处置 | 去向 |
|---|---|---|
| kpb_meta / kpb_segment / kpb_segment_version | 废弃 | 官方装配替代 |
| tool_receipt | 废弃 | 事件流审计 |
| sop_execution | 废弃 | 编排不做 |
| todo_task_outbox | 废弃 | 放弃 |
| channel_pairing_request / channel_expert_pending / channel_group_task / channel_group_task_anchor | 废弃 | 消息渠道 P2 另建 |
| work_turn | 废弃 | `business_usage_record` |
| work_run | 废弃 | 专家团 P1 官方 Team |
| session_ext | 概念承接·表重建 | `business_space_session` |
| execution_event | 废弃 | 官方事件流+审计上报（哈希链承接留痕要求） |
| auto_task_definition / auto_task_user_state / auto_task_occurrence / auto_task_report_outbox / auto_task_directory_binding | 概念承接·表重建 | P1 `business_automation_task_*`；目录绑定→`business_space_folder` |
| workdeck_alembic_version | 废弃 | 单一初始化脚本 |

> 迁移范围（用户裁定）：仅技能/插件/连接器（REQ-MIGRATION-02）与旧智能体定义（REQ-MIGRATION-04）。

## 2.6 新表清单

### 2.6.1 云端（52 张，MySQL 8）

| 域 | 表 |
|---|---|
| 系统 | system_auth_config、system_audit_event（含链校验列）、system_email_config（2026-11-20 阶段 3 Q-5 裁定登记）、system_pricing_config（公告配置，2026-11-20 底座整改 T12 登记）、system_reconcile_run（对账任务结果，2026-11-20 底座整改 T09 登记） |
| 身份 | business_account、business_account_identity、business_registration_ticket、business_auth_session、business_auth_refresh_token（轮换历史，2026-11-20 底座整改 T02 登记）、business_account_deletion_request、business_email_reuse_blocklist、business_account_merge_log |
| 组织 | business_organization、business_membership、business_organization_invitation、business_organization_policy、business_organization_member_quota、business_organization_space |
| 计费 | business_plan、business_plan_snapshot、business_subscription、business_order、business_refund、business_invoice、business_billing_subject、business_credit_lot、business_credit_ledger_entry、business_settle_batch（status 含 closing）、business_usage_record |
| 定价 | business_provider_price、business_model_price、business_model_time_band（分时计价）、business_model_overlay（含 default_level；default_window_ratio 已由 V8 删除）、business_model_preference、business_billing_item、business_discount_rule、business_exchange_rate |
| 模型网关 | business_model_channel、business_gateway_token、business_gateway_call_record、business_byok_call_record、business_device |
| 目录与专家 | business_capability_preference、business_capability、business_capability_version、business_capability_import_request、business_capability_icon（图标资产注册表，2026-12-02 能力市场完善 D4 登记）、business_expert、business_expert_version |
| 诊断 | business_diagnostic_event（参数不生效聚合，US-PLT-17；2026-11-23 阶段 5 Q-5 裁定登记——D-1 闭环） |

**审计查询与端侧上送关联（2026-11-20 阶段 3 Q-1 裁定登记；`system_audit_event` 唯一承载）**：管理面 `GET /api/v1/admin/audit-events`（operator 鉴权；按时间/操作人/对象筛选，响应只读元数据列白名单——不含提示词、会话与文件正文，元数据级上限 REQ-QUALITY-04）；端侧上送 `POST /api/v1/audit/events`（登录态 Bearer＋设备一致校验，形制同 §7.14 设备注册；body=设备批次 events[]，逐条校验 entry_hash/prev_hash 哈希链——断链批次整体拒绝并写告警审计）。错误码（审计域，本段登记，2026-11-20 阶段 3 裁定登记）：`AUDIT_CHAIN_BROKEN`（端侧链断链批次拒绝）。**链协议与写入边界（2026-11-20 底座整改 T01/T04 登记）**：链作用域为账号在该设备上的连续链，创世前哈希为 64 个零、`chain_index` 从 1 递增；采用明确字节协议 `SHA-256(hex_decode(prev_hash) || uint64_be(chain_index) || UTF8(payload_json))`，`payload_json` 为原始传输字符串——服务端按同一字节串验摘要，再以标准 JSON 解析器做 action 字段/类型/嵌套白名单校验与重复键检查，不手写第二套跨语言规范化算法；批次传输 `chain_index/prev_hash/entry_hash/payload_json`，在对应设备行锁下校验跨批续接并整批写入（`uq_audit_chain (source_device, chain_index)` 数据库兜底链位置唯一）；完全相同的重传只确认不追加，不同摘要占同链位置整批拒绝；白名单外的 metadata/嵌套正文整批拒绝（`AUDIT_PAYLOAD_INVALID`）且零正文落库。

### 2.6.2 本地（18 张逻辑表，SQLite；安装表与操作表按 scope 分库）

business_space、business_space_folder、business_space_session、business_space_member（P1 位）、business_custom_model、business_capability_install、business_capability_install_operation、business_expert_install、business_chat_dispatch（发送/编辑重发幂等，2026-11-29 聊天窗口重设计登记）、business_pending_reply、business_settle_outbox、business_chat_attachment、business_chat_attachment_ref、business_attachment_grant（附件与单次授权，2026-11-29 聊天窗口重设计登记，§8.14）、**business_audit_outbox（审计哈希链）**、system_preference_cache、business_automation_task_definition（P1）、business_automation_task_occurrence（P1）。

## 2.7 初始化与迁移（云端 Flyway 迁移链；本地每库一个脚本）

### 2.7.1 云端建库：Flyway 迁移链（MySQL 8 方言；迁移目录为唯一真源）

**建库方式（2026-11-23 运营端双入口计划 T1 改判，裁定见 [ops-console-dual-entrance-2026-11.md](../plans/ops-console-dual-entrance-2026-11.md)）**：云端库结构由 Flyway 迁移链建立，迁移目录 `uwork-server/src/main/resources/db/migration/` 为唯一结构真源（原 `cloud_schema.sql` 删除，不留平行副本）；服务启动自动迁移（`spring.flyway.locations=classpath:db/migration`），**不开 baseline-on-migrate**——未发布，全环境自净库起，存量 dev/test 库一次性重建。

| 迁移 | 内容 |
|---|---|
| `V1__init_schema.sql` | 非商业化域 DDL 全量；原体验套餐种子不迁入，商业化域由 V5 清空并重建 |
| `V2__admin_session_channel.sql` | `business_auth_session` 增 `channel` 列（会话域，§7.10） |
| `V3__seed_bootstrap_admin.sql` | 首个运营账号种子行＋bootstrap 审计行（§7.10） |
| `V4__email_from_address.sql` | `system_email_config.from_domain` 改为完整 `from_email`；旧域名行迁移为 `noreply@域名`，旧完整邮箱原样保留（§7.13） |
| `V5__rebuild_commercial_domain.sql` | 显式守卫的商业化域清空与重建；普通启动和普通迁移必须拒绝，结构与重置边界见 §2.7.1.1 |
| `V6__plan_snapshot_contract.sql` | 补齐套餐快照内部 `code` 与唯一在售体验套餐约束，使 V5 落地结构与 §2.7.1.1 目标一致 |
| `V7__byok_call_record.sql` | 新增 `business_byok_call_record`，只记 BYOK 用量，不进轮次、账务、结算与中断清扫 |
| `V8__default_window_tokens.sql` | 删除 `business_model_overlay.default_window_ratio`；默认窗口改由客户端按官方卡 `context_size` 计算 tokens（§9.4），服务端不下发，不迁移、不覆盖用户既有 `window_tokens` 偏好 |

下列 DDL 为非商业化域的目标态镜像；商业化域以 V5＋V6 落地后的 §2.7.1.1 与下列目标表为准。改表一律新增 `V{n}__x.sql` 迁移，**已应用迁移不得修改**（`flyway_schema_history` 校验和即变更记录；开发期净库重建走 `make cloud-db-reset`，迁移冒烟门禁=`CloudSchemaIT`）。能力来源字段与 `business_capability_import_request` 的目标迁移为 `V12__capability_external_source.sql`；若实施前迁移号变化顺延，本次设计不创建或修改 SQL 文件。能力市场完善（图标资产注册表 `business_capability_icon`＋能力级 `icon_key` 列）目标迁移为 `V15__capability_icon_asset.sql`（2026-12-02 登记；迁移目录实际最大 V14 顺延，单迁移覆盖两变更，号段与用途见下方 DDL 镜像 V15 注释）。第三方条目图标登记表 `business_capability_external_icon` 目标迁移为 `V16__capability_external_icon.sql`（2026-12-04 图标整改 D1 登记）。框架表 `flyway_schema_history` 的豁免见 §2.8。

```sql
-- 前置：CREATE DATABASE uwork CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
-- 约定：连接时区 UTC（time_zone='+00:00'）；InnoDB；时间列 TIMESTAMP(6) 存 UTC。

-- ===== 系统 =====
CREATE TABLE system_auth_config (
  version INT PRIMARY KEY,
  login_methods JSON NOT NULL,
  registration JSON NOT NULL,
  login_page JSON NOT NULL,
  updated_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE system_audit_event (
  id VARCHAR(12) PRIMARY KEY,
  occurred_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  actor_type VARCHAR(16) NOT NULL CHECK (actor_type IN ('account','operator','system','device')),
  actor_id VARCHAR(64) NOT NULL,
  action VARCHAR(64) NOT NULL,
  subject_type VARCHAR(32), subject_id VARCHAR(64),
  outcome VARCHAR(16) NOT NULL CHECK (outcome IN ('success','denied','error')),
  source_device VARCHAR(12),            -- 端侧事件来源设备
  batch_id VARCHAR(12),                 -- 端侧上送批次
  chain_index INT,                      -- 批内序号（链位置）
  entry_hash CHAR(64),                  -- 本条哈希（端侧链）
  prev_hash CHAR(64),                   -- 前条哈希
  metadata JSON NOT NULL,               -- 不含提示词与文件正文
  UNIQUE KEY uq_audit_chain (source_device, chain_index)   -- 设备链位置唯一（T04；§3.5 整改计划；系统事件 source_device 为 NULL 不受限）
) ENGINE=InnoDB;
CREATE INDEX ix_audit_time ON system_audit_event (occurred_at);
CREATE INDEX ix_audit_subject ON system_audit_event (subject_type, subject_id);
CREATE INDEX ix_audit_batch ON system_audit_event (batch_id, chain_index);

CREATE TABLE system_email_config (              -- 邮件配置（US-PLT-19；2026-11-20 阶段 3 Q-5 裁定登记）
  version INT PRIMARY KEY,                      -- 版本化行：version 递增，最新行即当前生效配置
  provider_type VARCHAR(16) NOT NULL CHECK (provider_type IN ('smtp','api')),
  connection JSON NOT NULL,                     -- provider/host/port/security_mode/username（§7.13 email.connection）
  credential_cipher BLOB NOT NULL,              -- 信封加密凭证，永不回显（先例 api_key_cipher）
  from_email VARCHAR(320) NOT NULL,              -- 完整发件邮箱；域名由严格地址解析提取校验
  from_display VARCHAR(64) NOT NULL,
  updated_by VARCHAR(64) NOT NULL,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE system_pricing_config (            -- 公告配置（T12；2026-11-20 底座整改 §3.6 登记）
  version INT PRIMARY KEY,                      -- 版本化行：version 递增，最新行即当前生效配置
  announcements JSON NOT NULL,                  -- 公告内容与展示参数；无凭据、无正文
  updated_by VARCHAR(64) NOT NULL,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE system_reconcile_run (             -- 对账任务结果（T09；2026-11-20 底座整改 §3.5 登记）
  id VARCHAR(12) PRIMARY KEY,
  job_kind VARCHAR(16) NOT NULL CHECK (job_kind IN ('daily','hourly','unpaired')),
  period_key VARCHAR(16) NOT NULL,              -- 周期标识：日 YYYY-MM-DD／小时 YYYY-MM-DDTHH（UTC）
  status VARCHAR(16) NOT NULL CHECK (status IN ('running','succeeded','failed')),
  scan_cursor JSON,                             -- 有界扫描游标；崩溃后可续扫
  lease_owner VARCHAR(64),                      -- 双实例工作领取
  lease_expires_at TIMESTAMP(6),                -- 租期；超期可被重新领取
  result_meta JSON NOT NULL,                    -- 元数据汇总与差异引用；不含请求/响应正文
  started_at TIMESTAMP(6) NOT NULL,
  finished_at TIMESTAMP(6),
  UNIQUE KEY uq_reconcile_run (job_kind, period_key)
) ENGINE=InnoDB;

-- ===== 身份 =====
CREATE TABLE business_account (
  id VARCHAR(12) PRIMARY KEY,
  primary_email VARCHAR(320) NOT NULL,          -- 归一后小写存储；唯一性靠 collation ci
  email_verified_at TIMESTAMP(6) NOT NULL,
  phone VARCHAR(32), phone_verified_at TIMESTAMP(6),
  phone_active_key VARCHAR(32) GENERATED ALWAYS AS (IF(phone IS NULL, NULL, phone)) STORED,
  password_hash VARCHAR(255),
  display_name VARCHAR(64) NOT NULL,
  avatar_url VARCHAR(512),
  platform_role VARCHAR(16) NOT NULL DEFAULT 'none' CHECK (platform_role IN ('none','operator')),
  status VARCHAR(16) NOT NULL CHECK (status IN ('active','locked','disabled','merged')),
  merged_into VARCHAR(12),
  policy_version INT NOT NULL DEFAULT 1,
  locked_until TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_account_email (primary_email),
  UNIQUE KEY uq_account_phone (phone_active_key),
  CONSTRAINT ck_account_merged CHECK ((status='merged') = (merged_into IS NOT NULL))
) ENGINE=InnoDB;

CREATE TABLE business_account_identity (
  id VARCHAR(12) PRIMARY KEY,
  account_id VARCHAR(12) NOT NULL,
  provider VARCHAR(16) NOT NULL CHECK (provider IN ('email','phone','wechat')),
  external_id VARCHAR(191) NOT NULL,
  app_id VARCHAR(64),
  openid VARCHAR(191),
  verified_at TIMESTAMP(6) NOT NULL,
  metadata JSON NOT NULL,
  UNIQUE KEY uq_identity_provider (provider, external_id),   -- 同 provider 同标识唯一
  UNIQUE KEY uq_identity_openid (app_id, openid),            -- NULL 可多行
  INDEX ix_identity_account (account_id)
) ENGINE=InnoDB;

CREATE TABLE business_registration_ticket (
  id VARCHAR(12) PRIMARY KEY,
  token_hash CHAR(64) NOT NULL,
  channel VARCHAR(16) NOT NULL CHECK (channel IN ('email_code','password_reset','phone','wechat','bind')),
  target VARCHAR(191) NOT NULL,
  payload JSON NOT NULL,
  attempt_count INT NOT NULL DEFAULT 0,
  human_verification_digest CHAR(64),    -- 人机验证证明摘要（T12；§3.6 整改计划）：仅摘要防并发重复使用，原始 token 不落库
  expires_at TIMESTAMP(6) NOT NULL,
  consumed_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_reg_ticket_token (token_hash),
  UNIQUE KEY uq_reg_ticket_hv (human_verification_digest),   -- NULL（未启用）可多行
  INDEX ix_reg_ticket_expiry (expires_at)
) ENGINE=InnoDB;

CREATE TABLE business_auth_session (
  id VARCHAR(12) PRIMARY KEY,            -- 一次登录生命周期的稳定标识（2026-11-20 底座整改 T02）
  account_id VARCHAR(12) NOT NULL,
  channel VARCHAR(16) NOT NULL DEFAULT 'user' CHECK (channel IN ('user','admin')),  -- 会话域（V2 增列）：user=公共登录方式签发，admin=运营登录端点签发；刷新轮换沿会话行不漂移（§7.10）
  device_id VARCHAR(12),                 -- 桌面会话必填，网关拒绝无设备绑定的会话
  policy_version INT NOT NULL,           -- 会话签发时策略版本；正常刷新不更新
  expires_at TIMESTAMP(6) NOT NULL,      -- 30 天滚动推进（与 refresh 消费同事务更新）
  revoked_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX ix_auth_session_account (account_id)
) ENGINE=InnoDB;

CREATE TABLE business_auth_refresh_token (     -- 轮换历史（2026-11-20 底座整改 T02 登记）
  id VARCHAR(12) PRIMARY KEY,
  session_id VARCHAR(12) NOT NULL,       -- 引用稳定会话；会话撤销即全部失效
  token_hash CHAR(64) NOT NULL,
  parent_id VARCHAR(12),                 -- 轮换链前驱
  consumed_at TIMESTAMP(6),              -- 原子消费；复用检测依据
  expires_at TIMESTAMP(6) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_refresh_token (token_hash),
  INDEX ix_refresh_session (session_id)
) ENGINE=InnoDB;

CREATE TABLE business_account_deletion_request (
  id VARCHAR(12) PRIMARY KEY,
  account_id VARCHAR(12) NOT NULL,
  execute_after TIMESTAMP(6) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('pending','executed','canceled')),
  reason TEXT,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_email_reuse_blocklist (
  email_hash CHAR(64) PRIMARY KEY,
  blocked_until TIMESTAMP(6) NOT NULL,
  reason VARCHAR(32) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE business_account_merge_log (
  id VARCHAR(12) PRIMARY KEY,
  primary_account_id VARCHAR(12) NOT NULL,
  merged_account_id VARCHAR(12) NOT NULL,
  evidence_hash CHAR(64) NOT NULL,
  rollback_until TIMESTAMP(6) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

-- ===== 组织 =====
CREATE TABLE business_organization (
  id VARCHAR(12) PRIMARY KEY,
  name VARCHAR(128) NOT NULL,
  credit_code VARCHAR(32),
  owner_account_id VARCHAR(12) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('active','suspended','dissolved')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_membership (
  id VARCHAR(12) PRIMARY KEY,
  organization_id VARCHAR(12) NOT NULL,
  account_id VARCHAR(12) NOT NULL,
  role VARCHAR(16) NOT NULL CHECK (role IN ('owner','admin','member')),
  status VARCHAR(16) NOT NULL CHECK (status IN ('invited','active','suspended','leaving','left')),
  membership_version INT NOT NULL DEFAULT 1,
  joined_at TIMESTAMP(6), left_at TIMESTAMP(6),
  owner_unique VARCHAR(12) GENERATED ALWAYS AS
    (IF(role='owner' AND status IN ('active','leaving'), organization_id, NULL)) STORED,
  membership_org_unique VARCHAR(12) GENERATED ALWAYS AS
    (IF(status IN ('active','suspended','leaving'), account_id, NULL)) STORED,
  UNIQUE KEY uq_membership (organization_id, account_id),
  UNIQUE KEY uq_membership_one_owner (owner_unique),     -- 一组织一在任 owner
  UNIQUE KEY uq_membership_one_org_per_account (membership_org_unique)  -- P-3 裁定：MVP 单组织归属（2026-11-07 源文档同步增补，US-ENT-15）——一账号同一时刻至多一个占用态归属（active/suspended/leaving）
) ENGINE=InnoDB;

CREATE TABLE business_organization_invitation (
  id VARCHAR(12) PRIMARY KEY,
  organization_id VARCHAR(12) NOT NULL,
  invited_email VARCHAR(320) NOT NULL,
  role VARCHAR(16) NOT NULL CHECK (role IN ('admin','member')),
  token_hash CHAR(64) NOT NULL,
  invited_by VARCHAR(12) NOT NULL,
  expires_at TIMESTAMP(6) NOT NULL,
  accepted_by VARCHAR(12),
  accepted_at TIMESTAMP(6),
  status VARCHAR(16) NOT NULL CHECK (status IN ('pending','accepted','expired','revoked')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  pending_unique VARCHAR(704) GENERATED ALWAYS AS
    (IF(status='pending', CONCAT(organization_id, ':', invited_email), NULL)) STORED,
  UNIQUE KEY uq_invitation_token (token_hash),
  UNIQUE KEY uq_invitation_pending (pending_unique)      -- 同组织同邮箱仅一条待接受
) ENGINE=InnoDB;

CREATE TABLE business_organization_space (
  id VARCHAR(12) PRIMARY KEY,             -- 云端生成，客户端不得自造组织空间 ID
  organization_id VARCHAR(12) NOT NULL,
  name VARCHAR(128) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived','deleted')),
  version INT NOT NULL DEFAULT 1,
  created_by VARCHAR(12) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  live_name VARCHAR(128) GENERATED ALWAYS AS (IF(status<>'deleted', name, NULL)) STORED,
  UNIQUE KEY uq_org_space_name (organization_id, live_name),
  INDEX ix_org_space_sync (organization_id, updated_at, id)
) ENGINE=InnoDB;

CREATE TABLE business_organization_policy (
  organization_id VARCHAR(12) PRIMARY KEY,
  allowed_capability_ids JSON,
  allowed_model_ids JSON,
  custom_capability_disabled TINYINT(1) NOT NULL DEFAULT 0,
  max_effort_level VARCHAR(8),                          -- D-13 已决不约束：保留预留位，默认 NULL 不启用
  max_window_ratio DECIMAL(4,2),                        -- 同上
  max_concurrent_runs INT,
  monthly_credit_limit DECIMAL(20,4)
) ENGINE=InnoDB;

CREATE TABLE business_organization_member_quota (
  id VARCHAR(12) PRIMARY KEY,
  organization_id VARCHAR(12) NOT NULL,
  account_id VARCHAR(12) NOT NULL,
  period CHAR(7) NOT NULL,
  quota_credits DECIMAL(20,4) NOT NULL,
  used_credits DECIMAL(20,4) NOT NULL DEFAULT 0,
  CHECK (quota_credits >= 0 AND used_credits >= 0 AND used_credits <= quota_credits),
  UNIQUE KEY uq_org_member_quota (organization_id, account_id, period)
) ENGINE=InnoDB;

-- ===== 计费 =====
CREATE TABLE business_plan (
  id VARCHAR(12) PRIMARY KEY,
  code VARCHAR(64) NOT NULL,
  name VARCHAR(128) NOT NULL,
  audience VARCHAR(16) NOT NULL CHECK (audience IN ('personal','organization','trial')),
  status VARCHAR(16) NOT NULL DEFAULT 'disabled' CHECK (status IN ('active','disabled')),
  price DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'CNY' CHECK (currency = 'CNY'),
  billing_cycle VARCHAR(16) NOT NULL CHECK (billing_cycle IN ('one_time','monthly','yearly')),
  credits_included DECIMAL(20,4) NOT NULL,
  bonus_credits DECIMAL(20,4) NOT NULL DEFAULT 0,
  validity_days INT,
  seat_count INT,
  config_version INT NOT NULL DEFAULT 1 CHECK (config_version >= 1),
  active_trial TINYINT GENERATED ALWAYS AS
    (IF(audience = 'trial' AND status = 'active', 1, NULL)) STORED,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_plan_code (code),
  UNIQUE KEY uq_plan_active_trial (active_trial),
  CHECK ((audience = 'organization' AND seat_count > 0) OR (audience <> 'organization' AND seat_count IS NULL))
) ENGINE=InnoDB;

CREATE TABLE business_plan_snapshot (
  id VARCHAR(12) PRIMARY KEY,
  plan_id VARCHAR(12) NOT NULL,
  config_version INT NOT NULL CHECK (config_version >= 1),
  code VARCHAR(64) NOT NULL,
  name VARCHAR(128) NOT NULL,
  audience VARCHAR(16) NOT NULL CHECK (audience IN ('personal','organization','trial')),
  price DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL CHECK (currency = 'CNY'),
  billing_cycle VARCHAR(16) NOT NULL CHECK (billing_cycle IN ('one_time','monthly','yearly')),
  credits_included DECIMAL(20,4) NOT NULL,
  bonus_credits DECIMAL(20,4) NOT NULL DEFAULT 0,
  validity_days INT,
  seat_count INT,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK ((audience = 'organization' AND seat_count > 0) OR (audience <> 'organization' AND seat_count IS NULL))
) ENGINE=InnoDB;

CREATE TRIGGER plan_snapshot_no_update BEFORE UPDATE ON business_plan_snapshot
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_plan_snapshot is immutable';
CREATE TRIGGER plan_snapshot_no_delete BEFORE DELETE ON business_plan_snapshot
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_plan_snapshot is immutable';

CREATE TABLE business_subscription (
  id VARCHAR(12) PRIMARY KEY,
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  plan_snapshot_id VARCHAR(12) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('active','past_due','canceled','expired')),
  period_start TIMESTAMP(6), period_end TIMESTAMP(6),
  auto_renew TINYINT(1) NOT NULL DEFAULT 0,
  revision INT NOT NULL DEFAULT 1 CHECK (revision >= 1),
  active_unique VARCHAR(29) GENERATED ALWAYS AS
    (IF(status IN ('active','past_due'), CONCAT(owner_type, ':', owner_id), NULL)) STORED,
  UNIQUE KEY uq_subscription_active (active_unique)     -- active/past_due 均占用；不能代替版本校验
) ENGINE=InnoDB;

CREATE TABLE business_order (
  id VARCHAR(12) PRIMARY KEY,
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  plan_snapshot_id VARCHAR(12) NOT NULL,
  out_trade_no VARCHAR(64) NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'CNY',
  fx_rate_snapshot DECIMAL(12,6),
  status VARCHAR(24) NOT NULL CHECK (status IN ('created','paid','payment_conflict','refunding','refunded','closed')),
  order_type VARCHAR(16) NOT NULL DEFAULT 'first' CHECK (order_type IN ('first','renewal','upgrade')),
  subscription_id VARCHAR(12),           -- one_time 为 NULL；试用转正式记录试用订阅 ID
  expected_subscription_revision INT,   -- 有目标订阅必填；无订阅 first 用 NULL 表达预期空位
  business_key VARCHAR(128) NOT NULL,     -- 同业务意图幂等，不等同于支付渠道号
  purchase_context JSON NOT NULL,
  renewal_period_end TIMESTAMP(6),       -- 催缴目标周期（不随订阅顺延改变）
  renewal_attempt_date DATE,             -- UTC 自然日；同周期同日仅一笔
  fulfillment_at TIMESTAMP(6),           -- 权益/批次入账完成；重复回调只回读
  conflict_reason VARCHAR(64),           -- 已支付但版本/资格冲突，人工处置，不自动退款
  fulfillment_owner_type VARCHAR(16), fulfillment_owner_id VARCHAR(12), -- 建团回调后的实际主体
  paid_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_order_trade_no (out_trade_no),
  UNIQUE KEY uq_order_business (business_key),
  UNIQUE KEY uq_order_renewal_day (subscription_id, renewal_period_end, renewal_attempt_date),
  CHECK (expected_subscription_revision IS NULL OR expected_subscription_revision >= 1),
  CHECK (status <> 'payment_conflict' OR (paid_at IS NOT NULL AND conflict_reason IS NOT NULL))
) ENGINE=InnoDB;

CREATE TABLE business_refund (
  id VARCHAR(12) PRIMARY KEY,
  order_id VARCHAR(12) NOT NULL,
  credit_lot_id VARCHAR(12),
  amount DECIMAL(12,2) NOT NULL,
  reason TEXT,
  status VARCHAR(16) NOT NULL CHECK (status IN ('pending','approved','returned','rejected')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_invoice (
  id VARCHAR(12) PRIMARY KEY,
  order_id VARCHAR(12) NOT NULL,
  invoice_type VARCHAR(16) NOT NULL CHECK (invoice_type IN ('general','special')),
  title VARCHAR(128) NOT NULL,
  tax_no VARCHAR(32),
  status VARCHAR(16) NOT NULL CHECK (status IN ('pending','issued','reversed')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_billing_subject (
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','frozen')), -- frozen 为主体治理禁用，不冻结/预占积分
  version BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (owner_type, owner_id)                    -- 行锁即同主体串行化锚（§5.5.3）
) ENGINE=InnoDB;

CREATE TABLE business_credit_lot (
  id VARCHAR(12) PRIMARY KEY,
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  source VARCHAR(16) NOT NULL CHECK (source IN ('purchase','bonus','refund','grant','trial','compensation')),
  amount DECIMAL(20,4) NOT NULL CHECK (amount > 0),
  remaining DECIMAL(20,4) NOT NULL CHECK (remaining >= 0),
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','void','expired')),
  expires_at TIMESTAMP(6),
  rate_snapshot JSON NOT NULL,
  plan_snapshot_id VARCHAR(12),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX ix_credit_lot_owner_expiry (owner_type, owner_id, expires_at),
  INDEX ix_credit_lot_plan_snapshot (plan_snapshot_id)
) ENGINE=InnoDB;

CREATE TABLE business_credit_ledger_entry (
  id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  lot_id VARCHAR(12),
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  entry_type VARCHAR(16) NOT NULL CHECK (entry_type IN ('grant','consume','refund','expire','adjust','transfer','reverse')),
  delta DECIMAL(20,4) NOT NULL,
  balance_after DECIMAL(20,4) NOT NULL,
  ref_type VARCHAR(32) NOT NULL, ref_id VARCHAR(64) NOT NULL,
  rate_version INT NOT NULL CHECK (rate_version >= 1),
  transfer_group_id VARCHAR(12), merge_group_id VARCHAR(12),
  idempotency_key VARCHAR(128) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_ledger_idempotency (idempotency_key)
) ENGINE=InnoDB;

CREATE TRIGGER ledger_no_update BEFORE UPDATE ON business_credit_ledger_entry
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_credit_ledger_entry is append-only';
CREATE TRIGGER ledger_no_delete BEFORE DELETE ON business_credit_ledger_entry
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'business_credit_ledger_entry is append-only';

CREATE TABLE business_settle_batch (
  reply_id VARCHAR(64) PRIMARY KEY,       -- 预检先登记 open；同轮永不另建批次
  account_id VARCHAR(12) NOT NULL, device_id VARCHAR(12) NOT NULL,
  auth_session_id VARCHAR(12) NOT NULL,
  space_id VARCHAR(12) NOT NULL,
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  membership_version INT, quota_period CHAR(7),
  status VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','closing','closed')),  -- closing：结束请求后拒绝新调用、在途收尾中（T08；§3.4 整改计划）
  stop_reason VARCHAR(32) CHECK (stop_reason IN ('credit_exhausted','quota_exhausted','permission_revoked','expired','error','billing_stopped')), -- 非 NULL 禁止新调用/工具
  rate_version INT NOT NULL CHECK (rate_version >= 1),
  rules_version INT NOT NULL CHECK (rules_version >= 1),
  rules_snapshot JSON NOT NULL,          -- 许可、并发、重试收费、一次轮次最低费规则
  pricing_snapshot JSON NOT NULL,        -- 当轮允许模型四维价/时段/非 token 项/计价版本
  accrued_credits DECIMAL(20,4) NOT NULL DEFAULT 0 CHECK (accrued_credits >= 0), -- 累计确认应计
  settled_credits DECIMAL(20,4) NOT NULL DEFAULT 0 CHECK (settled_credits >= 0), -- 用户累计实扣
  platform_covered_credits DECIMAL(20,4) NOT NULL DEFAULT 0 CHECK (platform_covered_credits >= 0),
  finished_reason VARCHAR(24) CHECK (finished_reason IN ('completed','error','interrupted','partial_due_to_credit')),
  usage_digest CHAR(64),
  opened_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  expires_at TIMESTAMP(6) NOT NULL, last_activity_at TIMESTAMP(6) NOT NULL,
  settled_at TIMESTAMP(6),                -- 封账时间，不代表此刻才扣减
  CHECK (accrued_credits = settled_credits + platform_covered_credits),
  CHECK ((status IN ('open','closing') AND settled_at IS NULL) OR (status='closed' AND settled_at IS NOT NULL)),
  INDEX ix_settle_subject_open (owner_type, owner_id, status)
) ENGINE=InnoDB;

CREATE TABLE business_usage_record (
  id VARCHAR(12) PRIMARY KEY,
  reply_id VARCHAR(64) NOT NULL,
  request_id VARCHAR(64) NOT NULL, retry_seq INT NOT NULL DEFAULT 0,
  model_id VARCHAR(96) NOT NULL,
  seq INT NOT NULL,                       -- 同一次尝试的明细序号，累计快照更新而非重复相加
  source VARCHAR(24) NOT NULL CHECK (source IN ('model_call','compaction','memory','title','embedding','rerank','asr','other')),
  `precision` VARCHAR(12) NOT NULL CHECK (`precision` IN ('measured','estimated','unknown')),
  is_billable TINYINT(1) NOT NULL DEFAULT 1,
  input_tokens BIGINT, output_tokens BIGINT,
  cache_read_tokens BIGINT, cache_write_tokens BIGINT, -- NULL=未知，不冒充 0
  has_thinking TINYINT(1) NOT NULL DEFAULT 0,
  provider_request_id VARCHAR(128),
  non_token_items JSON NOT NULL,
  pricing_snapshot JSON NOT NULL,
  raw_credits DECIMAL(20,8),              -- 确认用量的未取整应计；estimated 不扣用户
  charged_credits DECIMAL(20,4) NOT NULL DEFAULT 0,
  platform_covered_credits DECIMAL(20,4) NOT NULL DEFAULT 0,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_usage_record (request_id, retry_seq, seq),
  INDEX ix_usage_reply (reply_id)
) ENGINE=InnoDB;

-- ===== 定价 =====
CREATE TABLE business_provider_price (
  id VARCHAR(12) PRIMARY KEY,
  provider VARCHAR(32) NOT NULL, model_id VARCHAR(96) NOT NULL,
  currency CHAR(3) NOT NULL,
  input_per_mtok DECIMAL(12,4) NOT NULL, output_per_mtok DECIMAL(12,4) NOT NULL,
  cache_read_per_mtok DECIMAL(12,4) NOT NULL DEFAULT 0, cache_write_per_mtok DECIMAL(12,4) NOT NULL DEFAULT 0,
  source_url VARCHAR(512), verified_at TIMESTAMP(6),
  effective_from TIMESTAMP(6) NOT NULL, effective_to TIMESTAMP(6),
  UNIQUE KEY uq_provider_price (provider, model_id, currency, effective_from)
) ENGINE=InnoDB;

CREATE TABLE business_model_price (
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  rate_version INT NOT NULL,
  input_credits_per_ktok DECIMAL(12,4) NOT NULL,
  output_credits_per_ktok DECIMAL(12,4) NOT NULL,
  cache_read_credits_per_ktok DECIMAL(12,4) NOT NULL DEFAULT 0,
  cache_write_credits_per_ktok DECIMAL(12,4) NOT NULL DEFAULT 0,
  min_charge_credits DECIMAL(12,4) NOT NULL DEFAULT 0,
  effective_from TIMESTAMP(6) NOT NULL, effective_to TIMESTAMP(6),
  UNIQUE KEY uq_model_price (model_id, rate_version)
) ENGINE=InnoDB;

CREATE TABLE business_model_time_band (   -- 分时计价规则（REQ-BILLING-11）
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  band_start TIME NOT NULL,               -- 时段起（支持跨零点：band_start > band_end）
  band_end TIME NOT NULL,
  weekdays JSON NOT NULL,                 -- 星期范围 [1..7]，空数组=每天
  pricing_mode VARCHAR(16) NOT NULL CHECK (pricing_mode IN ('multiplier','absolute')),
  multiplier DECIMAL(6,4),                -- multiplier 模式：对基础四维单价的统一系数（如 0.5）
  input_credits_per_ktok DECIMAL(12,4),   -- absolute 模式：四维时段单价
  output_credits_per_ktok DECIMAL(12,4),
  cache_read_credits_per_ktok DECIMAL(12,4),
  cache_write_credits_per_ktok DECIMAL(12,4),
  rate_version INT NOT NULL CHECK (rate_version >= 1),
  effective_from TIMESTAMP(6) NOT NULL, effective_to TIMESTAMP(6),
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('draft','active','retired')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  INDEX ix_time_band_model (model_id, rate_version, effective_from)
) ENGINE=InnoDB;
-- 约束语义（应用层与 CI 校验）：multiplier 模式四维绝对列必须为 NULL，absolute 模式反之；
-- 同一 model_id + rate_version 下时段带不得重叠（含跨零点展平后比较）——重叠检测在发布服务端做，
-- 不用数据库唯一键表达（跨零点与 weekdays 组合无法用生成列唯一键干净表达）；
-- 结算匹配顺序：命中的多条规则按 (生效区间最新, multiplier 更小) 取第一条，无命中用基础价。

CREATE TABLE business_model_overlay (
  model_id VARCHAR(96) PRIMARY KEY,
  is_available TINYINT(1) NOT NULL DEFAULT 0,
  default_level VARCHAR(8) NOT NULL DEFAULT 'medium',
  display_name VARCHAR(96) NULL,                 -- 运营覆盖显示名；NULL＝按 model_id 自动命名（V9）
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;
-- default_window_ratio 已由 V8__default_window_tokens.sql 删除；默认窗口按 §9.4 公式由 context_size 计算，不在覆盖表存储。

CREATE TABLE business_model_preference (
  account_id VARCHAR(12) PRIMARY KEY,
  default_preset VARCHAR(16) NOT NULL DEFAULT 'balanced',
  defaults JSON NOT NULL,
  overrides JSON NOT NULL,
  pref_version INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_billing_item (
  id VARCHAR(12) PRIMARY KEY,
  item_key VARCHAR(64) NOT NULL,
  rate_version INT NOT NULL,
  credits_per_unit DECIMAL(12,4) NOT NULL,
  unit VARCHAR(16) NOT NULL DEFAULT 'count',
  effective_from TIMESTAMP(6) NOT NULL,
  UNIQUE KEY uq_billing_item (item_key, rate_version)
) ENGINE=InnoDB;

CREATE TABLE business_discount_rule (
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  kind VARCHAR(24) NOT NULL CHECK (kind IN ('batch','nightly','promo')),
  discount_ratio DECIMAL(6,4) NOT NULL,
  effective_from TIMESTAMP(6) NOT NULL, effective_to TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_exchange_rate (
  currency CHAR(3) NOT NULL, period_month CHAR(7) NOT NULL,
  rate_to_cny DECIMAL(12,6) NOT NULL,
  PRIMARY KEY (currency, period_month)
) ENGINE=InnoDB;

-- ===== 模型网关（自研；DECISION-22/24） =====
CREATE TABLE business_device (
  id VARCHAR(12) PRIMARY KEY,
  account_id VARCHAR(12),
  public_key_fingerprint CHAR(64) NOT NULL,
  name VARCHAR(64), platform VARCHAR(16),
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  last_seen_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_device_account_key (account_id, public_key_fingerprint)   -- 账号内指纹唯一（T03；§3.2 整改计划）：吊销后同指纹不复用新建设备
) ENGINE=InnoDB;

CREATE TABLE business_model_channel (
  id VARCHAR(12) PRIMARY KEY,
  name VARCHAR(64) NOT NULL,
  provider VARCHAR(32) NOT NULL,
  custom_base_url VARCHAR(512),
  custom_protocol VARCHAR(16) CHECK (custom_protocol IN ('openai','anthropic')),
  api_key_cipher VARBINARY(1024) NOT NULL,
  model_catalog JSON NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  last_probe_at TIMESTAMP(6),
  last_probe_ok TINYINT(1),
  last_probe_http_status INT,
  last_probe_latency_ms INT,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CHECK ((custom_base_url IS NULL AND custom_protocol IS NULL)
      OR (custom_base_url IS NOT NULL AND custom_protocol IS NOT NULL))
) ENGINE=InnoDB;

CREATE TABLE business_gateway_token (
  id VARCHAR(12) PRIMARY KEY,
  device_id VARCHAR(12) NOT NULL,
  token_hash CHAR(64) NOT NULL,
  rate_limit JSON NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
  expires_at TIMESTAMP(6), revoked_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_gateway_token (token_hash),
  INDEX ix_gateway_token_device (device_id)
) ENGINE=InnoDB;

CREATE TABLE business_gateway_call_record (
  id VARCHAR(12) PRIMARY KEY,
  reply_id VARCHAR(64) NOT NULL,
  account_id VARCHAR(12) NOT NULL, device_id VARCHAR(12) NOT NULL,
  auth_session_id VARCHAR(12) NOT NULL,
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL, quota_period CHAR(7),
  channel_id VARCHAR(12) NOT NULL,
  model_id VARCHAR(96) NOT NULL, upstream_model_id VARCHAR(96),
  request_id VARCHAR(64) NOT NULL, upstream_request_id VARCHAR(128),
  request_digest CHAR(64) NOT NULL,        -- 同请求 ID 不允许替换模型/归属/请求内容
  retry_seq INT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL CHECK (status IN ('admitted','streaming','ended','failed','interrupted','unknown')),
  usage_precision VARCHAR(12) NOT NULL CHECK (usage_precision IN ('measured','estimated','unknown')),
  usage_revision INT NOT NULL DEFAULT 0,
  input_tokens BIGINT, output_tokens BIGINT,
  cache_read_tokens BIGINT, cache_write_tokens BIGINT, reasoning_tokens BIGINT,
  observed_credits DECIMAL(20,8) NOT NULL DEFAULT 0, -- 未记账的在途累计观测估值，只供守卫
  final_usage_json JSON,                 -- 网关取得的上游最终原生 usage，无正文
  pricing_snapshot JSON NOT NULL,        -- 调用时刻命中价及上游成本价版本
  upstream_cost DECIMAL(20,8), upstream_currency CHAR(3), -- 实际成本独立于用户实扣
  is_billable TINYINT(1) NOT NULL DEFAULT 1,
  error_class VARCHAR(32), http_status INT,
  duration_ms INT, is_stream TINYINT(1) NOT NULL DEFAULT 0,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  observed_at TIMESTAMP(6), finished_at TIMESTAMP(6), accounted_at TIMESTAMP(6),
  UNIQUE KEY uq_gateway_call (request_id, retry_seq),
  INDEX ix_gateway_call_reply (reply_id),
  INDEX ix_gateway_call_subject (owner_type, owner_id, accounted_at, status),
  INDEX ix_gateway_call_time (created_at)
) ENGINE=InnoDB;

CREATE TABLE business_byok_call_record (
  id VARCHAR(12) PRIMARY KEY,
  reply_id VARCHAR(64) NOT NULL,
  account_id VARCHAR(12) NOT NULL, device_id VARCHAR(12) NOT NULL,
  request_id VARCHAR(64) NOT NULL, request_digest CHAR(64) NOT NULL,
  retry_seq INT NOT NULL DEFAULT 0,
  protocol VARCHAR(16) NOT NULL CHECK (protocol IN ('openai','anthropic')),
  upstream_host VARCHAR(255) NOT NULL,
  model_id VARCHAR(96) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('admitted','streaming','ended','failed','interrupted')),
  usage_precision VARCHAR(12) NOT NULL CHECK (usage_precision IN ('measured','unknown')),
  input_tokens BIGINT, output_tokens BIGINT, cache_read_tokens BIGINT, cache_write_tokens BIGINT,
  is_stream TINYINT(1) NOT NULL DEFAULT 0,
  error_class VARCHAR(32), http_status INT, duration_ms INT,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  finished_at TIMESTAMP(6),
  UNIQUE KEY uq_byok_call (request_id, retry_seq),
  INDEX ix_byok_call_account (account_id, created_at)
) ENGINE=InnoDB;

-- ===== 目录与专家 =====
CREATE TABLE business_capability_preference (
  account_id VARCHAR(12) PRIMARY KEY,
  enabled_capability_ids JSON NOT NULL,
  pref_version INT NOT NULL DEFAULT 1,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_capability (
  capability_id VARCHAR(12) PRIMARY KEY,
  kind VARCHAR(16) NOT NULL CHECK (kind IN ('skill','connector','plugin')),
  publisher VARCHAR(32) NOT NULL,
  display_name VARCHAR(128) NOT NULL,
  summary TEXT,
  category_code VARCHAR(32) NULL,
  requires_credential TINYINT(1) NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL CHECK (status IN ('draft','published','retired')),
  source_type VARCHAR(16) NOT NULL DEFAULT 'manual' CHECK (source_type IN ('manual','skillhub','modelscope','mcp','openapi')),
  source_external_id VARCHAR(255) NULL,
  source_url VARCHAR(1024) NULL,
  source_license VARCHAR(128) NULL,
  upstream_version VARCHAR(64) NULL,
  last_synced_at TIMESTAMP(6) NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_capability_source (source_type, source_external_id),
  UNIQUE KEY uq_capability_name (kind, publisher, display_name)
) ENGINE=InnoDB;

CREATE TABLE business_capability_version (
  id VARCHAR(12) PRIMARY KEY,
  capability_id VARCHAR(12) NOT NULL,
  version VARCHAR(32) NOT NULL,
  archive_sha256 CHAR(64) NOT NULL,
  archive_url VARCHAR(512) NOT NULL,
  signature VARCHAR(512) NOT NULL,
  permissions JSON NOT NULL,
  manifest JSON NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('draft','published','retired')),
  published_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_capability_version (capability_id, version)
) ENGINE=InnoDB;

CREATE TABLE business_capability_import_request (
  actor_account_id VARCHAR(12) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  source_type VARCHAR(16) NOT NULL CHECK (source_type IN ('manual','skillhub','modelscope','mcp','openapi')),
  request_hash CHAR(64) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('processing','succeeded','partial','failed')),
  result_json JSON NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  completed_at TIMESTAMP(6) NULL,
  PRIMARY KEY (actor_account_id, idempotency_key),
  INDEX ix_capability_import_actor (actor_account_id, created_at)
) ENGINE=InnoDB;

-- V13：能力分类字典（2026-12-02 登记；平台级可维护记录，非枚举非树形）
CREATE TABLE business_capability_category (
  code VARCHAR(32) PRIMARY KEY,
  label VARCHAR(64) NOT NULL,
  description VARCHAR(255),
  applies_to JSON NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL CHECK (status IN ('published','unpublished')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;
-- 种子 15 项（applies_to 为 kind 闭集子集）：product-design/engineering/data-ai/marketing-growth/
-- content-creative/sales-commerce/finance-investment/operations-hr/project-quality/security-compliance/
-- education/other 覆盖三类；game-spatial 仅 plugin+skill；industry-consultant/world-wise 仅 skill+connector。
-- 校验：单选（size≤1，空＝未分类）；新选 code 须存在＋published＋applies_to 覆盖 kind；存量持有 code 豁免。
-- business_capability.category_code 存单值；requires_credential 由 uploadBytes 扫描包内 connector.json
-- 的 env_key_refs/headers_key_refs 非空置 1（「需授权」标签唯一后端支撑，仅连接器）。

-- V14：技能草稿工作区登记（文件本体落 ArtifactStore baseDir 下 drafts/{capability_id}/ 相对键）
CREATE TABLE business_capability_draft (
  capability_id VARCHAR(12) PRIMARY KEY,
  base_version VARCHAR(32) NULL,
  updated_by VARCHAR(12) NOT NULL,
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

-- V15：能力图标资产注册表＋能力级图标键（2026-12-02 能力市场完善 D4/D5 登记）
CREATE TABLE business_capability_icon (
  icon_key VARCHAR(64) PRIMARY KEY,
  asset_relpath VARCHAR(255) NOT NULL,
  content_type VARCHAR(32) NOT NULL,
  byte_size INT NOT NULL,
  sha256 CHAR(64) NOT NULL,
  origin VARCHAR(16) NOT NULL CHECK (origin IN ('upload','sync')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;
ALTER TABLE business_capability ADD COLUMN icon_key VARCHAR(64) NULL AFTER requires_credential;
-- 资产本体落 ArtifactStore baseDir 下 icons/{icon_key}.{ext} 相对键（复用 resolve() 越界校验），不入库正文。
-- 注册表动态化：CapabilityIconRegistry 改由本表读取（替换硬编码白名单）；品牌键 skillhub/modelscope 沿用；
-- 自定义/同步图标键＝icon-{short_id}；icon_key 命名约束 ^[a-z0-9-]{1,64}$，禁远程 URL。
-- 能力级 icon_key 为展示字段（PUT info 可改，须命中注册表）；展示解析优先能力级、回退版本 capability_json.icon_key。

-- V16：第三方条目图标登记（2026-12-04 图标整改 D1 登记）
CREATE TABLE business_capability_external_icon (
  source_type VARCHAR(16) NOT NULL,
  external_id VARCHAR(255) NOT NULL,
  icon_key VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  PRIMARY KEY (source_type, external_id),
  INDEX ix_external_icon_key (icon_key)
) ENGINE=InnoDB;
-- 目录搜索逐条下载上游图标→注册 business_capability_icon→记本表（同 source+external_id 复用去重）；
-- 导出/导入侧先查本表，再查 business_capability(icon_key)，命中即复用，不重复下载。
-- 保留口径（本轮不做定时回收）：本表行与资产随引用长期保留；后续回收须同时排除能力级 icon_key、
-- 版本 capability_json.icon_key 与本表引用，且仅清理无引用且超过保留期的资产（另期登记后实施）。

CREATE TABLE business_expert (
  expert_id VARCHAR(12) PRIMARY KEY,
  kind VARCHAR(16) NOT NULL DEFAULT 'expert' CHECK (kind IN ('expert','team')),
  display_name VARCHAR(128) NOT NULL,
  icon_url VARCHAR(512), summary TEXT,
  publisher VARCHAR(32) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('draft','published','retired')),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6)
) ENGINE=InnoDB;

CREATE TABLE business_expert_version (
  id VARCHAR(12) PRIMARY KEY,
  expert_id VARCHAR(12) NOT NULL,
  definition_version INT NOT NULL,
  definition_hash CHAR(64) NOT NULL,
  bindings JSON NOT NULL,
  permissions JSON NOT NULL,
  authorization_requirements JSON NOT NULL,
  team_config JSON,
  persona TEXT NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('draft','published','retired')),
  published_at TIMESTAMP(6),
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  UNIQUE KEY uq_expert_version (expert_id, definition_version)
) ENGINE=InnoDB;

-- ===== 诊断（US-PLT-17 聚合；2026-11-23 阶段 5 Q-5 裁定登记——D-1 闭环）=====
CREATE TABLE business_diagnostic_event (
  id BIGINT AUTO_INCREMENT PRIMARY KEY,
  account_id VARCHAR(12) NOT NULL,
  source_device VARCHAR(12) NOT NULL,
  event_type VARCHAR(32) NOT NULL,          -- param_ineffective / empty_output / thinking_risk（§9.5 防线枚举）
  model_id VARCHAR(64) NOT NULL,
  channel_id VARCHAR(32) NOT NULL,
  finish_reason VARCHAR(32) NOT NULL,       -- 完成原因分型（timeout/interrupted/complete），不断言错因
  detail_json JSON NOT NULL,                -- 元数据级白名单字段（如空正文两码区分、标记来源），无正文（REQ-QUALITY-04）
  occurred_at TIMESTAMP(6) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  KEY idx_diag_model_time (model_id, occurred_at),
  KEY idx_diag_event_type (event_type, occurred_at)
) ENGINE=InnoDB;
```

### 2.7.1.1 商业化域目标结构与破坏性重建（2026-11-25 裁定）

- **配置归属**：供应商地址、协议、重试默认值由代码拥有的模型适配器提供；平台模型能力（上下文、输出、思考支持与参数 schema）由客户端钉版 AgentScope `ModelCard` 提供。服务端只拥有渠道目录、业务覆盖层、价格与就绪状态，不维护模型能力种子。管理接口不受理能力技术字段，也不受理覆盖层的展示分组、排序、`level_map` 与风险标记。
- **渠道**：`business_model_channel` 仅保留 `id/name/provider/custom_base_url/custom_protocol/api_key_cipher/model_catalog/status/last_probe_*/created_at/updated_at`。删除 `base_url/priority/weight/retry_policy/param_mapping`；预设渠道运行配置由适配器解析，自定义渠道使用统一默认重试与超时。
- **模型覆盖**：`business_model_overlay` 仅保留 `model_id/is_available/default_level/display_name/updated_at`；`display_name` 为可空运营显示名覆盖，空值按模型 ID 自动命名。默认窗口不落库，由客户端按官方卡 `context_size` 计算 `default_window_tokens = min(200000, floor(context_size × 0.90))`（§9.4），服务端不下发该字段。展示分组与排序由系统计算。
- **套餐当前配置**：`business_plan` 直接保存商品要素与 `config_version`，状态仅 `active/disabled`，币种固定 `CNY`；`seat_count` 仅组织套餐允许非空且必须大于零。不同席位是不同套餐，下单不接收 `seats`。V6 增加生成列 `active_trial` 与唯一索引 `uq_plan_active_trial`，数据库强制同一时间最多一个在售体验套餐；激活第二个返回 409 `ORDER_INVALID_STATE`。
- **套餐快照**：下单、续费、升级与体验发放在同一事务内锁定当前配置并生成 `business_plan_snapshot`；快照保存内部稳定 `code`，V6 按 `plan_id` 回填当前套餐 `code` 后改为非空。订单、订阅与积分批次引用 `plan_snapshot_id`，非套餐来源批次该字段为空。快照创建后不可变，UPDATE/DELETE 由触发器拒绝，仓储只暴露插入与查询。
- **删除结构**：删除 `business_plan_version` 与 `business_plan_version_limit`；不保留旧字段兼容、旧接口回放、双写或历史迁移逻辑。
- **价格双轨**：`business_model_price` 与 `business_model_time_band` 维护用户四维价格、最低计费与分时价；`business_provider_price` 按供应商维护四维成本价与生效区间，仅供成本与毛利核算。候选渠道缺生效成本价时不得参与路由。
- **迁移守卫**：V5 位于默认迁移目录，通过 Flyway placeholder `commercial_reset_authorized` 强制守卫；普通启动与普通迁移该值为 `false`，V5 必须报错退出且不清数据。仅专用 `cloud-commercial-reset` 命令在停机窗口、目标库与环境确认、备份与恢复方案齐备后允许授权执行；dev 库同时满足 `UWORK_DEV_DB_CONFIRM` 守卫。
- **清空范围**：模型渠道、覆盖、偏好、用户价格、分时价、供应商成本价、计费项、折扣与汇率；套餐、快照、订单、退款、发票、订阅、结算批次；积分批次、账本、计费主体缓存、用量；网关调用、模型诊断与 `system_reconcile_run`。组织策略旧模型白名单清空，成员额度行保留但 `used_credits` 清零。
- **保留范围**：账号、身份、登录会话、注册与账号治理数据；组织、成员、邀请、空间、组织策略与成员额度；设备与网关令牌；能力、专家与制品；系统配置、引导管理员与审计链。重置后账号余额、组织席位均为 0，净库不自动写入体验套餐。
- **未知支付回调**：重置前关闭所有未决支付单。未知但验签合法的回调只写审计/告警并返回成功 ack，不触发履约；非法签名仍拒绝。MySQL DDL 非事务化，执行与恢复步骤见 Task 14 runbook。

### 2.7.2 本地 `local_schema.sql`（SQLite 方言；platform.db 全量，install.db 裁剪规则见下）

本段为本地逻辑表完整 DDL。platform.db 创建全部表，其中 install/operation 仅写 account scope；install.db 仅提取 `business_capability_install`、`business_capability_install_operation` 及其 `uq_capability_active`、`uq_install_operation_active` 索引，且仅写 device scope。应用层按库校验 scope，禁止跨库外键；每个 SQLite 连接均须执行 `PRAGMA foreign_keys=ON`，包括 install.db 裁剪脚本的执行连接；官方 engine.db 不在本脚本中。

启动期结构保护：`init_databases` 完成新库初始化后必须调用 `assert_local_schema(account_dir)`，校验 `business_space.icon` 与 `business_space.color`。账号库缺表或缺少任一新列时抛出 `LocalSchemaError`，`code=LOCAL_SCHEMA_INCOMPATIBLE`，消息列出缺失列并要求备份后重建账号库或执行经批准的迁移。该保护只明确失败，不自动补列、迁移、备份、移动或删除既有账号库；真实账号库处置须由用户单独授权。

```sql
PRAGMA foreign_keys=ON;
PRAGMA journal_mode=WAL;

CREATE TABLE business_space (
  id TEXT PRIMARY KEY,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id TEXT NOT NULL,
  name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('normal','default')),
  default_session_id TEXT,               -- D-09：按会话粒度，记录归属会话；normal 为 NULL
  status TEXT NOT NULL CHECK (status IN ('active','archived')),
  folder_limit INTEGER NOT NULL DEFAULT 16,
  cloud_version INTEGER, synced_at TEXT, -- 组织空间为云元数据缓存；个人空间 NULL
  icon TEXT, color TEXT,               -- 工作空间展示元数据：图标/色板编号（登记集合见 §8.6）；NULL=缺省
  deleted_at TEXT, purge_after TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  CHECK (owner_type <> 'organization' OR cloud_version IS NOT NULL)
);
CREATE UNIQUE INDEX uq_space_name ON business_space (owner_type, owner_id, name) WHERE deleted_at IS NULL;

CREATE TABLE business_space_folder (
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES business_space(id),
  path TEXT NOT NULL, real_path TEXT NOT NULL, alias TEXT,
  mode TEXT NOT NULL DEFAULT 'readwrite' CHECK (mode IN ('readwrite','read')),  -- 只读位预留（基线附录裁定）
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0,1)),
  device_id TEXT NOT NULL, added_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_space_folder ON business_space_folder (space_id, device_id, real_path);
CREATE UNIQUE INDEX uq_space_primary ON business_space_folder (space_id, device_id) WHERE is_primary=1;

CREATE TABLE business_space_session (
  session_id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES business_space(id) ON DELETE CASCADE,
  execution_root TEXT NOT NULL,
  archived_at TEXT,                      -- 2026-11-07 设计轮增补（US-CLI-54，用户已确认）：归档软标记；置空即恢复
  device_id TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX ix_space_session_space ON business_space_session (space_id);

CREATE TABLE business_custom_model (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  provider TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol IN ('openai','anthropic')),
  base_url TEXT NOT NULL,
  upstream_model TEXT NOT NULL,
  context_size INTEGER NOT NULL CHECK (context_size >= 1024),
  supports_thinking INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  credential_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE business_space_member (      -- P2 组织共享空间模型位
  space_id TEXT NOT NULL REFERENCES business_space(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
  memory_scope TEXT NOT NULL CHECK (memory_scope IN ('private','shared')),
  derived_from_membership_version INTEGER NOT NULL,
  PRIMARY KEY (space_id, account_id)
);

CREATE TABLE business_capability_install (
  id TEXT PRIMARY KEY,
  capability_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('skill','connector','plugin')),
  version TEXT NOT NULL,
  origin TEXT NOT NULL CHECK (origin IN ('marketplace','organization','custom','agent_created','plugin_component','migration')),
  origin_ref TEXT,
  scope TEXT NOT NULL CHECK (scope IN ('device','account')),
  status TEXT NOT NULL CHECK (status IN ('installed','broken','uninstalled')), -- 仅物理安装态
  directory TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL CHECK (length(archive_sha256)=64),
  links_json TEXT NOT NULL DEFAULT '[]',
  references_json TEXT NOT NULL DEFAULT '[]', -- 完整引用来源，结构见 §3.9
  conflict TEXT,
  installed_at TEXT NOT NULL, deleted_at TEXT
);
CREATE UNIQUE INDEX uq_capability_active ON business_capability_install (scope, capability_id)
  WHERE status NOT IN ('uninstalled') AND deleted_at IS NULL;

CREATE TABLE business_capability_install_operation (
  id TEXT PRIMARY KEY,
  install_id TEXT NOT NULL REFERENCES business_capability_install(id),
  scope TEXT NOT NULL CHECK (scope IN ('device','account')),
  capability_id TEXT NOT NULL,
  operation_type TEXT NOT NULL CHECK (operation_type IN ('install','update','uninstall')),
  stage TEXT NOT NULL CHECK (stage IN ('downloading','verifying','staging','installing','committed','failed')),
  target_version TEXT NOT NULL, target_archive_sha256 TEXT NOT NULL CHECK (length(target_archive_sha256)=64),
  previous_version TEXT, previous_archive_sha256 TEXT,
  target_path TEXT NOT NULL, staging_path TEXT NOT NULL, backup_path TEXT,
  error TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, finished_at TEXT
);
CREATE UNIQUE INDEX uq_install_operation_active ON business_capability_install_operation(scope, capability_id)
  WHERE stage NOT IN ('committed','failed');

CREATE TABLE business_expert_install (
  id TEXT PRIMARY KEY,
  expert_id TEXT NOT NULL,
  name TEXT NOT NULL, icon_url TEXT, summary TEXT,
  definition_version INTEGER NOT NULL,
  definition_hash TEXT NOT NULL,
  bindings_json TEXT NOT NULL,
  permissions_json TEXT NOT NULL,
  authorization_requirements_json TEXT NOT NULL DEFAULT '[]',
  team_summary_json TEXT,
  status TEXT NOT NULL CHECK (status IN ('installed','enabled','disabled','pending_authorization','broken')),
  installed_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE UNIQUE INDEX uq_expert_active ON business_expert_install (expert_id) WHERE deleted_at IS NULL;

CREATE TABLE business_chat_dispatch (     -- 发送/编辑重发幂等与草稿建会话进度（2026-11-29 聊天窗口重设计登记，§8.14）
  client_message_id TEXT PRIMARY KEY,     -- 发送幂等键（术语表 A.2.4）：renderer 生成、main 校验、内核持久化；不是轮 ID
  account_id TEXT NOT NULL,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('draft','session')),
  owner_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_digest TEXT NOT NULL,           -- send 绑 owner+operation+payload；edit_resend 绑 session+operation+target/target_created_at/anchor+payload
  operation TEXT NOT NULL DEFAULT 'send' CHECK (operation IN ('send','edit_resend')),
  target_message_id TEXT,                 -- 仅 edit_resend：截断目标用户消息 ID
  target_created_at TEXT,                 -- 仅 edit_resend：目标已删除后按 (target_created_at,target_message_id) 恢复定位
  anchor_message_id TEXT,                 -- 仅 edit_resend：目标之前最后一条消息 ID，目标为首条时为空
  status TEXT NOT NULL CHECK (status IN ('prepared','dispatching','accepted','unknown')),
  session_id TEXT,                        -- 草稿建会话进度：官方 session_id（创建后立即持久化）
  agent_id TEXT,
  bind_status INTEGER,                    -- 空间绑定进度（§8.3）；失败保留 draft owner+session，重试只补绑定
  queue_item_id TEXT,                     -- 官方 /chat/ queued 受理标识
  reply_id TEXT,                          -- 官方轮 ID（REPLY_START 后回填；经 metadata.client_message_id 关联）
  error_code TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX ix_chat_dispatch_owner ON business_chat_dispatch (account_id, owner_type, owner_id, status, created_at);
-- 同 ID 同摘要幂等返回既有状态、异摘要拒绝（CHAT_DISPATCH_CONFLICT）；accepted 历史行不阻止新发送；
-- 仅 dispatching/unknown 的 edit_resend 阻止会话删除；unknown 只显式 reconcile（§8.14），不自动重发。

CREATE TABLE business_pending_reply (     -- 产品执行轮：官方 reply_id 贯穿执行/HITL/计费/审计；interrupt 同样使用 run_state
  reply_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  space_id TEXT,
  model_id TEXT,
  billable INTEGER NOT NULL CHECK (billable IN (0,1)),
  batch_state TEXT NOT NULL CHECK (batch_state IN ('yes','no','unknown')),
  admission_status TEXT NOT NULL CHECK (admission_status IN ('in_progress','accepted','rejected','unknown')),
  rejection_code TEXT,
  run_state TEXT NOT NULL CHECK (run_state IN ('running','awaiting_permission','resumed','waiting_admission','admission_rejected','terminal')),
  stop_reason TEXT,
  expires_at TEXT,
  local_version INTEGER NOT NULL DEFAULT 1,  -- 本地执行版本（术语表 A.2.4）：本地状态 CAS 轴，每次状态更新递增；与云端 state_version 不同轴，互不充当对方 CAS 值
  worked_ms INTEGER NOT NULL DEFAULT 0,     -- 净执行时长累计毫秒（术语表 A.2.4，2026-12-01 五轮反馈登记）：挂起等待不计，user_version=2 迁移段新增
  segment_started_at TEXT,                  -- 当前段起点墙钟（执行段内为段起点；段外挂起/终态为 NULL），user_version=2 迁移段新增
  monitor_json TEXT,                        -- user_version=3 增量列：本轮监控证据快照（§8.16）；NULL=历史未记录
  close_intent TEXT,                        -- 统一封账（RoundCloseCoordinator）意图标记；batch unknown 不可达时保留
  close_finished_reason TEXT,
  started_at TEXT NOT NULL,
  committed_at TEXT,                        -- 财务封账完成时刻（settle outbox ack 后）
  terminal_at TEXT                          -- 终态落定时刻
);

CREATE TABLE business_settle_outbox (
  id TEXT PRIMARY KEY,
  reply_id TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','acked','dead')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL, created_at TEXT NOT NULL
);

CREATE TABLE business_chat_attachment (   -- 附件元数据按 owner（draft/session）登记；引用式落点不复制文件（2026-11-29 聊天窗口重设计登记，§11.6）
  account_id TEXT NOT NULL,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('draft','session')),
  owner_id TEXT NOT NULL,
  attachment_id TEXT PRIMARY KEY,
  registration_origin TEXT NOT NULL DEFAULT 'upload' CHECK (registration_origin IN ('upload','tool')), -- user_version=3 增量列，§8.16
  entry_kind TEXT NOT NULL DEFAULT 'file' CHECK (entry_kind IN ('file','directory')), -- user_version=3 增量列，§8.16；目录不作正文预览
  real_path TEXT NOT NULL,
  device_id TEXT NOT NULL,
  file_identity TEXT NOT NULL,            -- canonical path＋device＋平台文件 id/inode＋size/mtime_ns；重验身份以此为准
  name TEXT NOT NULL,
  size INTEGER NOT NULL,
  mime TEXT NOT NULL,
  added_at TEXT NOT NULL,
  availability TEXT,                      -- 存在性/可读性核验结论
  preview_kind TEXT,                      -- 内置预览类型分派（§11.7）
  status TEXT NOT NULL CHECK (status IN ('selected','validating','ready','attached','checking','stale','denied','removed')),
  removed_at TEXT
);
CREATE INDEX ix_chat_attachment_owner ON business_chat_attachment (account_id, owner_type, owner_id, status);
-- 同 owner 的 upload 活跃引用上限 50：selected/validating/ready/attached/checking/stale 计数，denied/removed 不计；
-- tool 登记只供来源/产物安全访问，不自动成为下一条消息附件（§8.16）；不另设权限引擎；
-- 同 file_identity 去重不重复计数；同账号草稿行跨草稿轮换改属复用（attachment_id 稳定；
-- file_identity 变＝新行新 ID 保 stale 语义；会话持有行不被新 owner 抢走）；
-- owner 清理选择性：带消息引用行的登记行不删（已发送附件不消失）；清理目标＝草稿 owner
-- （main 留档 draftOwner），会话附件不随合成区收尾清理；
-- 发送期附件门：登记行缺失＝fail-closed 不注入模型上下文（只留 DEBUG 日志），
-- 归属/状态/策略不符按产品错误码硬拒（执行边界，不全局抛错）；模型读取走官方 Toolkit 工具 read_attachment（§11.6）；
-- 上传即同意（2026-12-04）：上传来源无询问中间态，登记/重验结论＝hard deny→denied、身份/存在失败→stale、否则 ready。

CREATE TABLE business_chat_attachment_ref ( -- 消息块↔附件多对多引用（投影以登记行为准：attref_<attachment_id> 块 ID 取 attachment_id、元数据取登记行白名单字段；引用行映射只作兜底）
  attachment_id TEXT NOT NULL REFERENCES business_chat_attachment(attachment_id) ON DELETE CASCADE,
  source_message_id TEXT NOT NULL,
  source_block_id TEXT NOT NULL,
  client_message_id TEXT,
  PRIMARY KEY (attachment_id, source_message_id, source_block_id)
);
CREATE INDEX ix_attachment_ref_message
  ON business_chat_attachment_ref (source_message_id, source_block_id);

CREATE TABLE business_attachment_grant (  -- 单次授权（术语表 A.2.4）：预览/系统打开/预览联网/编辑共用一张表（2026-12-04 附件整改去 attachment_add）
  grant_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  attachment_id TEXT NOT NULL REFERENCES business_chat_attachment(attachment_id) ON DELETE CASCADE,
  operation TEXT NOT NULL CHECK (operation IN ('preview','system_open','preview_network','edit')),
  target_hash TEXT NOT NULL,              -- 必含文件身份＋operation＋policy_version；preview_network 另含规范化目标 URL 的 SHA-256
  target_url_hash TEXT,                   -- 仅 preview_network：绑定目标 URL，逐跳重验
  policy_version INTEGER NOT NULL,
  nonce_hash TEXT NOT NULL,               -- main 生成高熵 nonce，内核只落哈希
  status TEXT NOT NULL CHECK (status IN ('issued','consumed','expired','revoked')),
  expires_at TEXT NOT NULL,               -- 初版 TTL：preview/system_open/preview_network/edit 5 分钟（edit 为经验值，不开放配置面）
  consumed_at TEXT,
  audit_id TEXT,
  preview_session_id TEXT,                -- preview：main 生成，issue+consume 后同一行写入，协议处理器校验不重复消费
  parent_grant_id TEXT                    -- preview_network：绑定的 parent preview 授权
);
CREATE UNIQUE INDEX uq_grant_nonce ON business_attachment_grant (account_id, nonce_hash);
CREATE INDEX ix_grant_attachment ON business_attachment_grant (attachment_id, status, expires_at);

CREATE TABLE business_audit_outbox (      -- 端侧审计哈希链（MVP 立项，DECISION 裁定）
  id TEXT PRIMARY KEY,
  chain_index INTEGER NOT NULL,           -- 全局递增链位置
  event_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,             -- 元数据级，无正文
  prev_hash TEXT NOT NULL,                -- 前条 entry_hash（创世为 64 个 0）
  entry_hash TEXT NOT NULL,               -- sha256(prev_hash || chain_index || payload)
  created_at TEXT NOT NULL,
  flushed_at TEXT
);
CREATE UNIQUE INDEX uq_audit_outbox_chain ON business_audit_outbox (chain_index);
CREATE INDEX ix_audit_outbox_pending ON business_audit_outbox (id) WHERE flushed_at IS NULL;

CREATE TABLE system_preference_cache (
  account_id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,             -- {model:{pref_version,value},capability:{pref_version,enabled_capability_ids}}
  pref_version INTEGER NOT NULL,         -- 本地缓存修订号，不混作两个云端版本
  pending_write_json TEXT NOT NULL DEFAULT '{}', -- 按 model/capability 存待覆盖值与本地写入 ID/时间
  has_unsynced_write INTEGER NOT NULL DEFAULT 0 CHECK (has_unsynced_write IN (0,1)),
  fetched_at TEXT NOT NULL
);

CREATE TABLE business_automation_task_definition (   -- P1
  id TEXT PRIMARY KEY,
  space_id TEXT NOT NULL REFERENCES business_space(id),
  name TEXT NOT NULL,
  schedule_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
  schedule_effective_at TEXT NOT NULL,
  reconciled_through_at TEXT NOT NULL,    -- 当前 revision 已完整处理的应触发区间水位
  next_due_at TEXT,                      -- 官方表达式计算器算出的下一应触发 UTC 时刻
  once_consumed_at TEXT,                 -- once 已产生 pending 或 missed，永不自动重触
  prompt TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  deleted_at TEXT,                       -- 2026-11-07 设计轮增补（US-CLI-65，用户已确认）：墓碑软删，删除任务后历史执行记录保留可查
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);

CREATE TABLE business_automation_task_occurrence (   -- P1
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES business_automation_task_definition(id), -- 墓碑保留历史，不级联删
  definition_revision INTEGER NOT NULL,
  trigger_key TEXT NOT NULL,             -- scheduled:<revision>:<UTC> / missed:<revision>:<from>:<to> / manual:<idempotency_id>
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('scheduled','manual','reconciliation')),
  planned_at TEXT NOT NULL,
  covered_from TEXT, covered_through TEXT, missed_count INTEGER NOT NULL DEFAULT 0,
  definition_snapshot_json TEXT NOT NULL, -- 本次 prompt/schedule/space 快照，仅本地
  rerun_of TEXT REFERENCES business_automation_task_occurrence(id),
  session_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending','running','done','failed','missed')),
  started_at TEXT, finished_at TEXT,
  report_json TEXT, created_at TEXT NOT NULL,
  UNIQUE (task_id, trigger_key),
  CHECK (missed_count >= 0)
);
CREATE INDEX ix_task_occurrence_queue ON business_automation_task_occurrence(status, planned_at);
CREATE TRIGGER task_occurrence_terminal BEFORE UPDATE OF status ON business_automation_task_occurrence
WHEN OLD.status IN ('done','failed','missed') AND NEW.status <> OLD.status
BEGIN SELECT RAISE(ABORT, 'terminal occurrence'); END;
CREATE TRIGGER task_occurrence_transition BEFORE UPDATE OF status ON business_automation_task_occurrence
WHEN NEW.status <> OLD.status AND NOT (
  (OLD.status='pending' AND NEW.status IN ('running','failed')) OR
  (OLD.status='running' AND NEW.status IN ('done','failed')))
BEGIN SELECT RAISE(ABORT, 'invalid occurrence transition'); END;
```

**聊天执行域一次性迁移（2026-11-29 聊天窗口重设计登记；`db.py` 唯一实现）**：以 `PRAGMA user_version` 为门，`user_version>=1` 的既有账号库直接返回，不重放整段 schema；新库单事务建表并置 `user_version=1`。既有账号库升级在同一事务内完成：① 旧 `business_pending_reply` 重命名后建新表复制——旧 `status='pending'`→`run_state='running'`，旧 `status='interrupted'`→`run_state='terminal'`＋`close_finished_reason='interrupted'`，旧 `status='committed'`→`run_state='terminal'`＋`close_finished_reason='completed'`；`batch_state` 置 `'unknown'`、`admission_status` 置 `'accepted'`，`batch_state` 由启动恢复核对（§8.14 统一封账与启动恢复）；旧 `committed_at` 列值迁入 `terminal_at`；删除旧 `status`/`billed_msg_ids` 列。② 旧空间墓碑（`business_space.deleted_at` 非空）迁移为 `status='archived'` 并清空 `deleted_at`/`purge_after`——30 天回收站作废后不留隐形软删行（§8.15 删除裁定）。③ 新增 `business_chat_dispatch`/`business_chat_attachment`/`business_chat_attachment_ref`/`business_attachment_grant` 四表。

**聊天执行域增量迁移 `user_version=2`（2026-12-01 五轮反馈登记；`db.py` 同一实现内的后续迁移段）**：`user_version>=2` 直接返回；`user_version<2` 的库（含刚建好的 v1 新库与既有账号库）在同一事务内对 `business_pending_reply` 执行 `ALTER TABLE ADD COLUMN worked_ms INTEGER NOT NULL DEFAULT 0` 与 `ALTER TABLE ADD COLUMN segment_started_at TEXT` 两条，随后置 `user_version=2`；无数据行改写、单事务、失败整体回滚。真机账号库升级前整目录备份＋SHA-256 登记，失败从备份恢复（非重建）。

**聊天执行域增量迁移 `user_version=4`（2026-12-04 附件上传即同意整改登记；`db.py` 同一实现内的后续迁移段）**：`user_version>=4` 直接返回；`user_version<4` 的库在同一事务内完成：① 存量询问中间态归一——`UPDATE business_chat_attachment SET status='ready' WHERE status='ask_required'`（上传即同意，历史询问结果不保留）；② 重建 `business_chat_attachment` 与 `business_attachment_grant` 两表——SQLite 无法修改 CHECK 值域，唯一途径＝建新表→`INSERT SELECT` 复制→删旧表→改名，status 值域去 `ask_required`、grant operation 值域去 `attachment_add` 增 `edit`；③ 置 `user_version=4`。新表 DDL 常量与 `local_schema.sql` 新定义同源，不平行维护第二份；真机账号库升级前整目录备份＋SHA-256 登记，失败从备份恢复（同 v2 口径）。

## 2.8 第三方与官方表的豁免边界

| 对象 | 豁免内容 | 边界 |
|---|---|---|
| 官方组件表（engine 库；2.0.11 为 13 张，2.0.12 新增 `voice_profiles` 成 14 张） | 不改名、不改结构、不加前缀 | 平台只经官方接口读写；本地脚本不含；库文件名中性 `engine.db`。表数属版本相关事实，钉版升级须按官方 `app/storage/_sql/_tables.py` 重数，不沿用旧计数 |
| 模型网关 | 无第三方表（自研裁定） | — |
| `flyway_schema_history`（Flyway 迁移历史，2026-11-23 §2.7.1 改判登记） | 不改名、不改结构、不加前缀 | 由 Flyway 独占读写；与业务表同库；不计入 §2.6.1 的 49 张业务表，测试库表级重建随表一并 DROP 后重放迁移 |

## 2.9 演进策略与规约联动

- 开发期：云端改表=新增 `V{n}__x.sql` 迁移并重建库（§2.7.1；已应用迁移不修改，校验和即变更记录）；本地改表=改 `local_schema.sql`（SQLite）并重建库。
- 首个生产版本后（DECISION-28 已决）：初始化脚本冻结为「新建库专用」，演进走增量迁移链（每库一条，重启往返/幂等门禁=GUARDRAIL-10）——云端部分已随 2026-11-23 §2.7.1 改判提前落地为 Flyway 迁移链，本地仍按原口径。
- 初始化脚本验证：从本文 SQL 围栏提取 DDL，分别在 SQLite 内存库执行 platform.db 全量与 install.db 裁剪脚本，验证状态、唯一键、外键、事务回滚、`integrity_check` 和 `foreign_key_check`。内存验证不覆盖 WAL 持久性、磁盘 rename 崩溃恢复或调度器实现；实际结果随验证记录报告，不在设计正文维护检查项计数副本。
- 云端迁移链（MySQL 方言）以真库迁移冒烟为门禁：`CloudSchemaIT` 自净库重放 `V1`～`V3`，断言表集、`business_auth_session.channel` 列与首个运营账号种子行；MySQL 8 空库建表、主体/成员行锁与并发记账、支付回调、官方框架钩子及真实供应商用量均以集成测试实测为据，不把 SQLite 或公式检查当成这些机制已实测的证据。
- **上游成本侧时段价取舍**：`business_provider_price` 不另设时段带表——上游厂商公告的时段价（若有）按「生效区间多行」承载（一行=一个价格区间，近似时段粒度）；与平台售价侧 `business_model_time_band` 的精确时段带分离，避免把上游公告粒度误当成平台承诺粒度；毛利核算按两张表实际命中行计算。

## 2.10 验收判据

| 判据 | 方式 |
|---|---|
| 旧表映射覆盖率 100% | 对照取证清单脚本核对 |
| 建表脚本与关键约束可执行 | SQLite 两库执行、状态/唯一键/外键/回滚探针及完整性检查；MySQL 空库与并发事务须单独实测（边界见 §2.9） |
| 分时计价规则（REQ-BILLING-11） | 时段带发布重叠检测拦截（红验）；跨零点时段匹配用例（23:30 发起、00:10 返回的调用按各自时刻分价）；无命中回落基础价 |
| 全部业务表 business_/system_ 前缀；官方表经公开接口管理且在 engine.db | 扫描+diff+文件名断言 |
| ID 规范落进接口层 | short_id 正则进接口校验；生成函数单测覆盖格式与唯一性 |
| 底座不可见 | 数据根与库文件名扫描无技术底座名称 |
| 账本只追加 | UPDATE/DELETE 被 SIGNAL 触发器拦（MySQL 红验） |
| 审计链完整 | 端侧链断链注入用例被云端 ingest 校验拒绝（红验） |

---

# 3. 能力安装与自定义能力

> 元信息：角色=域设计·能力安装面｜状态=基线 v3（2026-11-30 统一能力包、第三方来源与连接器凭证授权）｜更新=2026-11-30
> 上游：design README §2（REQ-CAPABILITY↔US 索引）、§1.3（目录位置唯一权威）、§2.3（ID 规范）｜关联：§4.3（专家绑定安装共用本流程）
> 本文件是「技能/连接器/插件如何装入本地固定目录并由 Agent 读取」的唯一设计落点。

---

## 3.1 固定目录与目录名

### 3.1.1 六个固定目录（位置唯一权威在 §1.3）

| 层级 | 目录 | 内容 |
|---|---|---|
| 设备级 | `<data_root>/capabilities/skills/<capability_id>/` | 市场与组织分发的技能（多账号共享、按 ID 去重） |
| 设备级 | `<data_root>/capabilities/connectors/<capability_id>/` | 市场与组织分发的连接器 |
| 设备级 | `<data_root>/capabilities/plugins/<plugin_id>/` | 插件本体（含自身资源与入口） |
| 账号级 | `<data_root>/accounts/<account_key>/capabilities/skills/<capability_id>/` | 自定义与 Agent 创建的技能（私有） |
| 账号级 | `<data_root>/accounts/<account_key>/capabilities/connectors/<capability_id>/` | 自定义与 Agent 创建的连接器 |
| 账号级 | `<data_root>/accounts/<account_key>/capabilities/plugins/<plugin_id>/` | 自定义与 Agent 创建的插件 |

- **目录名 = 能力 ID（`capability_id`）**，即 `short_id`（12 字符纯随机小写 base32，`^[a-z2-7]{12}$`，见 §2.3）——大小写不敏感文件系统（Windows/macOS 默认）上安全，URL 安全；人可读名称用 `display_name` 字段。
- 设备级与账号级目录同名不冲突（路径不同）；装配顺序设备级在前（同 ID 时以安装记录判定归属，见 §3.9）。

### 3.1.2 为什么双层

- 市场与组织分发能力可复用（同机多账号不重复下载），且组织策略要求企业能力实体在设备层统一管理。
- 自定义能力可能含私有内容（人设、脚本、数据），必须账号级隔离——同机其他账号不可读。

## 3.2 Agent 如何读取（官方机制实证 + 唯一适配模块）

### 3.2.1 技能：官方 `skill_paths`【实证】

`LocalWorkspaceManager(basedir, isolation, default_mcps, skill_paths, ttl)` 的 `skill_paths` 参数即官方「技能固定目录」机制：构造时把列表内目录的技能种子拷入工作区 `skills/.seed`，Agent 首次技能调用经分区装载整拷到 `skills/{agent_id}`（AgentScope 2.0.9：`app/workspace_manager/_local_workspace_manager.py:24-56`、`workspace/_local_workspace.py:164-281`；技能识别 `SKILL.md` frontmatter，`skill/_local_loader.py:16`）。2.0.12 已复核 `skill_paths`/`default_mcps` 形参面仍在，且官方把 `SKILL.md` 统一按 `utf-8-sig` 读、frontmatter 校验下沉到共享安装器；旧行号不得沿用为 2.0.12 行号（见 [research-kernel-upgrade-2.0.12-2026-11.md](../reports/research-kernel-upgrade-2.0.12-2026-11.md)）。

**装配输入**：先以账号启用单源（§3.11.1）、物理安装状态、授权状态与组织策略求交集，再按每个合格 `capability_id` 的**具体目录**构造输入。不得只传设备/账号两个全根后声称完成过滤；全根播种会把未启用能力一起复制。每轮使用固定快照，启停/授权撤销后经官方公开装配/移除 API 撤销工作区中既有播种副本与 Agent 副本，再于下一轮重建快照，不能只过滤下次输入而留旧副本可调用。装配输入不得仅内核启动快照（2026-12-02 D11）：安装/启用/停用/卸载须经官方公开 `add_skill`/`remove_skill`/`add_mcp`/移除 MCP 对既有工作区增量维护并兑现「下一轮生效」，启动 `skill_paths` 仅作新工作区播种面；装配前校验（启用清单含未安装即拒 `CAPABILITY_NOT_INSTALLED`）接入生产路径。**账号级变更锁（R2 M2）**：账号运行时以单一 `asyncio.Lock` 串行安装/启停/卸载；各变更在锁内复核启用集合与安装实体后再装配，卸载按事前元数据强制撤销，避免「先检查后变更」竞态。

**实现前验证（未核证，不是官方 API 承诺）**：锁定版本的 `skill_paths` 是否支持逐能力目录、公开 API 如何移除已播种/已装载副本、TTL 缓存如何驱逐，必须用双能力负例取证。若公开路径粒度不满足，暂停该装配方案并回评官方支持方式；不虚构函数名、不扫描后私改官方私有存储、不 fork。连接器同样仅按合格能力逐项构造官方配置；撤销权限立即阻止新的工具执行，既有副本的重建不延迟云端守卫。

### 3.2.2 连接器：自研适配模块（唯一、可替换）

官方 MCP 无目录装载机制（`default_mcps` 是 MCPClient 实例列表、`.mcp` 是会话级 JSON 声明）【实证：`workspace/_base.py:932`】。自研**连接器目录适配器**（单一模块 `connector_directory.py`，职责边界：扫描 → 构造 → 注入）：

```
扫描 connectors/ 下每个 <capability_id>/connector.json（清单：MCP 类型 stdio/http、
命令或 URL、启动参数、认证方式 auth_type（none/bearer/custom-header，oauth2 预留）、
所需凭证 key_ref（name→key_ref 映射）与键元数据、权限声明）
  → 构造 StdioMCPConfig / HttpMCPConfig（官方类型）
  → 经 default_mcps（新工作区播种）与 add_mcp（已存在工作区，逐 agent 装配）注入
  → 凭证运行时从 OS 钥匙串取（§3.10），目录内不落任何凭证
```

适配器是**唯一**允许触碰连接器目录结构的模块（对应基线「自研集中在单一可替换模块」要求）；AgentScope 升级只影响此一个文件。

### 3.2.3 插件：入口与资源

插件本体（入口脚本、资源、额外声明）由插件目录自持；其中技能/连接器组件一律按 §3.1.1 装入 skills/connectors 目录后对 Agent 生效（Agent 永远只读三类固定目录，不直接读插件内组件——保证「由 Agent 直接读取」的路径统一）。

## 3.3 安装流程

### 3.3.1 单个技能/连接器（市场或自定义导入）

**能力包唯一契约（2026-11-30）**：zip 根目录必须包含 `capability.json`，不再接受 `manifest.json` 作为第二清单。必填字段为 `capability_id/kind/version/display_name`；可选字段为 `icon_key/source/permissions`、`summary`（**作者声明面**，2026-12-04 D9：市场能力展示以云端 DB 为准，本字段服务 custom/本机能力与离线回退；`capability_id` 须符合 §2.3 短 ID，`version` 须为语义化版本，`kind` 仅允许 `skill/connector/plugin`。入口文件固定为 skill=`SKILL.md`、connector=`connector.json`、plugin=`plugin.json`。服务端上传扫描、第三方转换器与客户端安装器必须校验同一结构；未发布阶段不做双清单兼容。

`source` 仅保存非敏感溯源元数据 `{type,external_id,url,license}`；能力级来源真源仍为 `business_capability.source_*` 列。`icon_key` 只允许本地注册表键，禁远程 URL。`permissions` 沿用能力权限声明，不含凭证值。

**第三方同步资源保留（2026-12-02 D8）**：同步下载上游 zip 后保留 SKILL.md 与包内资源（scripts/references/assets 等，扩展名白名单内）入草稿工作区／组包 extraFiles，与 zip 导入同口径，不再只打包 SKILL.md；上游图标字段（iconUrl/logo_url/FromSiteIcon）另行下载落图标资产注册表（§3.17），不随资源打包、不以远程 URL 入 `icon_key`。

```
同 scope 库事务：取得能力安装互斥，建/关联安装行，先持久化 operation 意图
  → downloading → verifying（签名/摘要/清单/安全扫描）
  → staging（tmp/；zip 深路径/炸弹/符号链接三防，制品含链接必拒）
  → installing（先持久化旧/新摘要、目标/staging/备份路径，再改磁盘）
  → 同卷 rename 切换（更新保留旧版备份；装配暂停切换窗口）
  → SQL 事务写 installed 的版本/目录/archive_sha256 + operation committed
```

初装在意图事务创建 `uninstalled` 占位安装行（不代表可用）；更新期间安装行仍指向旧版，直到切换提交。每次磁盘变更前先落操作阶段；rename 与 SQL **不是同一事务**，靠 §3.7 日志恢复协议收敛。`archive_sha256` 保存压缩制品摘要；解包目录复验使用与该制品绑定的签名清单及逐文件摘要，不能直接用压缩包摘要比较目录字节流。

**错误码登记（内核安装器域，本节；云端能力管理域码见 §3.17，2026-11-23 阶段 5 T-b01 登记）**：`CAPABILITY_ARCHIVE_INVALID`（制品不可解包/损坏/文件不存在）、`CAPABILITY_ARCHIVE_DEEP_PATH`（zip 深路径/绝对路径/路径逃逸）、`CAPABILITY_ARCHIVE_BOMB`（解包总体积/单文件/压缩比/条目数超限的炸弹判定）、`CAPABILITY_DIGEST_MISMATCH`（制品摘要与预期元数据不符）、`CAPABILITY_SIGNATURE_INVALID`（平台/自签签名验证失败）、`CAPABILITY_SAME_VERSION`（同版本重复安装或更新，US-CLI-38 同版本不可覆盖）、`CAPABILITY_OPERATION_IN_PROGRESS`（同能力存在非终态安装操作，互斥用户可见面）、`CAPABILITY_ARCHIVE_LOCATION_INVALID`（安装端点收到的制品路径不在数据根 cache/ 白名单内）、`CAPABILITY_INSTALL_SWITCH_FAILED`（同卷 rename 切换或回退失败，恢复协议接管前不猜测内容）。复用关系：制品含符号链接＝§3.17 `CAPABILITY_SYMLINK_FOUND`；清单缺失/非法＝§3.17 `CAPABILITY_MANIFEST_MISSING`/`CAPABILITY_MANIFEST_INVALID`；未安装＝§4.10 `CAPABILITY_NOT_INSTALLED`；链接创建失败＝§3.5 `CAPABILITY_LINK_FAILED`。内核本地端点按 §3.18 登记消费（安装入口收 `{capability_id, version, archive_path, archive_sha256?, origin?, scope?}`——制品下载由客户端主进程编排入 cache/ 后交内核，属 §3.18 语义的实现分工，非契约分叉）。**签名强制口径（2026-11-23 复审轮 H-2 裁定登记）**：origin=marketplace 的安装必须携带制品 `signature` 且装配已注入平台公钥（env `UWORK_PLATFORM_PUBLIC_KEY`〔Ed25519 公钥 base64〕，主进程启动注入），任一缺失拒 `CAPABILITY_SIGNATURE_REQUIRED`（本节新码；fail-closed 不降级放行）；非市场源（local/custom/migration）不要求签名、按原路径校验。签名覆盖面＝制品 **sha256 摘要字节**（hex→bytes；云端 ArtifactSigner 与内核验签同约定，跨域一致性由两侧测试共锚）。安装入口载荷相应增 `signature?` 字段（marketplace 源必填；客户端下载编排自制品下载响应头 `X-UWork-Signature` 透传）。

### 3.3.2 插件安装（七步）

```
1 校验：平台签名（市场）或自签（自定义导入）+ 清单 schema + 安全扫描
2 解包：临时目录解包，三防校验
3 逐组件检查（插件清单声明的 skills[]、connectors[]）：
    对每个组件 → 查固定目录同 ID：
      · 未安装 → 补装：组件实体装入对应固定目录（新安装记录，来源=「由插件 X 补装」）
      · 已安装且版本兼容（semver 区间满足）→ 跳过
      · 已安装但版本冲突（见 §3.8）→ 保留本地已装，记录冲突，安装继续（不阻断）
4 插件本体 → 原子 rename 到 plugins/<plugin_id>/
5 建立软链接（方向见 §3.4）：插件目录内 links/ 下为每个「已存在的组件实体」建链接
6 写安装记录：插件条目 + 组件清单 + 链接清单（target/类型）+ 冲突记录
7 通知装配刷新（下一会话/重启内核后生效；运行中会话不中断）
```

### 3.3.3 安装状态与回滚

- 三轴分离：`business_capability_install.status` 仅 `installed/broken/uninstalled`；账号启停来自云端 `business_capability_preference`；授权来自钥匙串凭证有效性与权限策略，不借物理 status 存启用列表。
- `business_capability_install_operation.stage` 唯一阶段机：`downloading → verifying → staging → installing → committed`，失败恢复旧版或确认无可用版本后才记 `failed`；恢复未完成仍保留当前阶段+error，不能标终态后被清理器扫掉。
- operation 与 install 按 scope 同库：device 在 install.db，account 在 platform.db；两库不假称跨库原子事务。插件每个组件先独立提交，再提交本体与引用；中断后已装组件保留待确认孤儿，不能误删共享组件。插件未完整提交不得装配。
- 更新保留旧版到切换且保留可回滚备份直到 SQL 提交；卸载也先持久化 operation，再移至备份位、写 uninstalled、最后确认回收。启动与安装前按 §3.7 对账。

## 3.4 软链接方向（两方案比较，选定 A）

| 方案 | 描述 | 评价 |
|---|---|---|
| **A（选定）** | **插件目录内建链接 → 指向固定目录实体**（`plugins/<pid>/links/<component_id>` → `../../skills/<component_id>`，相对链接） | ✅ 卸载=只删插件目录（链接随目录消失，固定目录无残留）；固定目录永远是实体，Agent 读取路径稳定、无链接逃逸面；版本升级=替换实体，链接自动跟随。代价：插件目录不可脱离固定目录单独迁移（相对链接约束，可接受） |
| B（否决） | 固定目录内建链接 → 指向插件目录内组件 | ❌ 卸载插件即在固定目录留下死链接（需逐链接清理，违背「仅卸载插件目录」）；Agent 读取路径含链接，安全校验面扩大；「补装组件保留」语义含糊（链接还是实体？） |

**Agent 读取路径**：只有 §3.1.1 的固定目录；插件目录链接仅是插件自身的引用登记（供插件详情页展示组件去向、卸载时确认影响面），Agent 装配不经过这些链接。

## 3.5 操作系统差异

| 平台 | 链接实现 | 失败处理 |
|---|---|---|
| macOS / Linux | 符号链接（`os.symlink`，相对路径） | 创建失败（罕见）→ 安装失败显式报错 `CAPABILITY_LINK_FAILED`，不静默降级 |
| Windows | **目录联接 junction**（`mklink /J` 等价 API，无需管理员权限） | 联接创建失败（策略/权限）→ 回退「**复制 + 链接清单**」模式：`links/` 改为 `links.json`（组件→固定目录路径映射）+ 组件副本入插件目录；卸载按清单清理固定目录中**由本插件补装且无其他引用**的组件提示（用户确认）；界面提示「本机链接降级为复制，卸载需确认组件清理」 |

链接创建统一封装在安装器单点（§3.2.2 同模块族），禁止散落。

## 3.6 与安全规则的冲突化解（基线 H-11 / UC-WS-04 语义收窄）

| 规则 | 原语义 | 新语义 |
|---|---|---|
| 制品含符号链接即拒 | 解包/上架时发现制品内容含链接 → 拒 | **保留不变**（制品是不可信输入） |
| 写操作遇符号链接必拒 | 工具写路径含链接 → 拒 | 收窄为「**未登记**符号链接必拒」：安装器自建的链接全部登记在安装记录（类型=插件组件引用，且位于插件目录内、不在用户工作区）；Agent 工具的工作区路径校验仍一律拒绝链接（工作区内本就不应有安装器链接） |
| 链接逃逸防护 | — | ① 安装器只创建「插件目录内 → 数据根内固定目录」的**相对**链接，target 解析后必须仍在数据根内（越界即拒绝并告警）；② 运行时启动自检：插件目录内发现**未登记**链接或登记 target 已变更 → 该插件置 `broken` 并告警（`CAPABILITY_LINK_UNREGISTERED`）；③ 固定目录内**禁止**出现任何链接（Agent 读取路径纯净性不变量，启动自检强制） |

错误码登记（本节，2026-11-23 阶段 5 T-b02）：`CAPABILITY_LINK_ESCAPE`（①：链接 target 解析越出数据根——创建即拒绝，自检发现即告警）；`CAPABILITY_LINK_IN_FIXED_DIR`（③：固定目录内出现链接——Agent 读取路径纯净性不变量违例）；② 与链接创建失败沿用既有 `CAPABILITY_LINK_UNREGISTERED`/`CAPABILITY_LINK_FAILED`。

## 3.7 中断恢复与幂等修复

触发：内核启动、每次安装前。

```
先扫描 business_capability_install_operation 的非终态操作，再扫描安装记录：
  · 下载/校验/staging 中断 → 校验暂存摘要后重入，不误认成无主目录
  · installing 且目标符合新摘要 → 重放 SQL 提交，唯一操作键保证不重复安装
  · 目标符合旧摘要且 staging 符合新摘要 → 可重放切换；失败还原旧版
  · 目标缺失而备份符合旧摘要 → 恢复旧版，记录 failed 与原因
  · 旧新目标均不可信 → 标 broken、保留操作与证据，不猜测内容
  · 无任何安装/操作记录归属的目录 → 移至设备级 quarantine/，只准用户确认清理
  · 已提交安装内容与制品内容清单不符 → broken + 告警
  · 插件链接清单 vs 实际链接 → 按 §3.6 检查；未登记/逃逸先阻断，不静默信任
```

实现前与功能验收：在每次阶段落库、旧版移备份、新版 rename、SQL 提交前后注入崩溃；重启后只能得到旧版可用/新版可用/明确 broken，不能把混合目录标 installed。无操作表引用且已终态的 staging 才可清理；quarantine 无 TTL 自动删除。

## 3.8 「已安装」判定与版本冲突

- **判定口径：ID + 兼容版本区间**（不是只比 ID）：组件声明 `capability_id + version + compat_range`；固定目录存在同 ID 且其已装版本满足 `compat_range` → 已安装。
- 版本冲突（已装版本不满足插件声明区间）：**不降级、不覆盖**本地已装版本；记录冲突（安装记录 `conflict` 字段 + 界面提示「插件 X 期望 ≥2.0，本机为 1.5，已保留 1.5」）；用户可选「升级组件」（走更新流程，先装新版再切）。
- 高版本也必须严格满足 `compat_range`；不能假设向后兼容。不满足则记录冲突并禁止该不兼容绑定装配；插件实体可装完但缺件状态明确。验收包含「已装 3.0、要求 >=1.0 <2.0」不得跳过为兼容。

## 3.9 卸载与孤儿处理

| 操作 | 行为 |
|---|---|
| 卸载插件 | 只删 `plugins/<plugin_id>/`（含内部链接/链接清单）；固定目录组件**不动** |
| 补装组件的归属 | 安装记录改写来源为「独立安装 · 原由插件 X 补装」；能力管理页显示为独立能力（带来源徽标） |
| 孤儿判定 | 组件无任何安装记录引用（本插件卸载后无其他插件/专家/用户直装引用）且用户未单独启用 → 标记「未引用」 |
| 孤儿清理 | 不自动删除；能力管理页「清理未引用组件」入口，用户确认后删除（列出清单与磁盘占用）；删除走回收站确认 |
| 卸载单个能力 | 删固定目录 `<capability_id>/` + 安装记录置 `uninstalled`（保留历史）；正在引用该能力的插件/专家详情页提示「组件缺失」 |

**引用存储契约**：安装行 `references_json` 为完整引用登记数组，每项 `{kind: plugin|expert|direct, ref_id, account_id, compat_range}`。plugin 引用与其 `links_json`/组件清单对应；expert 引用由账号 `business_expert_install.bindings_json` 派生（disabled 仍保留，purge 才释放）；direct 为用户显式安装引用，不能由「插件卸载后来源徽标」伪造。设备级安装行记录各账号引用，账号层引用在本账号库；账号未加载/同步状态未知视为仍被引用，禁止猜为孤儿。跨库登记先保守添加、提交引用源后对账移除；清理前重新扫描各已知账号的引用源及云启用清单缓存，未同步/未知即禁止自动判断无引用。卸载只释放对应引用；唯一物理目录被其他引用使用时保留。

## 3.10 凭证（红线）

- 固定目录（技能/连接器/插件）**任何凭证不落盘**：连接器清单只存 `key_ref`（OS 钥匙串条目引用）；运行时由适配器从钥匙串取。
- 官方 `CredentialRecord` 已实证明文落本地库（§1.4）：禁用官方明文存储。网关凭证只存占位串，真实令牌由 `RuntimeAuthState` 在构造模型时解析；连接器凭证仍按 OS 钥匙串引用。
- **key_ref 格式**：逻辑引用固定为 `uwork:connector:{capability_id}:{credential_key}`；`credential_key` 仅允许 `^[A-Z][A-Z0-9_]{0,63}$`。实际钥匙串条目由主进程按 `account_id + device_id + key_ref` 隔离，包内不出现账号或设备标识。`env_key_refs/headers_key_refs` 为 **name→key_ref 的 JSON 对象映射**（环境变量名/请求头名 → key_ref），**不得为 key_ref 字符串数组**（2026-12-02 纠错：服务端生成与内核解析同锚，数组形态在内核扫描面拒 `CONNECTOR_MANIFEST_INVALID`）。**钥匙串载体（2026-12-02 D12）**：主进程 Electron `safeStorage`（OS 级加密，BYOK 先例）按 `account_id + device_id + key_ref` 隔离存储；OS 原生钥匙串条目为演进位。
- **授权状态**：`missing`（未授权）、`configured`（已授权且可用）、`invalid`（凭证无效/过期／本机密文不可读／设备绑定不一致）。撤销密钥后回到 `missing`；轮换覆盖同一 key_ref，不改能力包版本。授权界面只展示键名、用途、状态与更新时间，永不回显值。
- **凭证存储同步与设备绑定（R2）**：safeStorage 密文载荷含 `device_id`＋`pending_push`（待补推标记）；录入/轮换/撤销后全量推送内核，推送失败持久化 `pending_push=true`，内核就绪或下次变更自动补推、补推成功清除标记；设备不一致＝`invalid` 且**禁推送**，撤销返回 `409 SECURE_STORAGE_DEVICE_MISMATCH`（须重新授权覆盖；录入/重新授权可用当前设备覆盖不可信密文，不按本机撤销处理）。
- **跨账号边界（CRED3 B1/M1 修复后口径，2026-12-03 SEC3 登记）**：主进程内核票据签发在 `ensureKernel()` 之后、发起请求之前**同步**复核内核运行时账号＝载荷账号（`expectedAccountId`），不一致即拒签（409）且零请求、零跨账号写入；禁止空账号主体回退签票。就绪补推与退避重试以**内核运行时账号**为锚（登录落定前亦可补推本账号既有凭证），迟到就绪回调（运行时已切走）不推送；凭证刷新失败（活实例列举/请求头注入）由推送端点回 `502` 如实上报，主进程保留 `pending_push` 重试，不以 200 掩盖未注入。
- **退出重启屏障（FINAL M1 修复后口径，2026-12-03 登记）**：普通 IPC 的 `ensureKernel` 必须等待 `runtimeRestart`（退出触发的 stopLocked→引导运行时重启）完成后才发内核请求，避免打到正在退场的旧端口；**仅**账号运行时启动中（`supervisor.start` 内部回调的 onReady 调用链）显式豁免（start 等 onReady、onReady 等排在其后的重启会互锁），不以 account 非空全局跳过等待。
- **刷新/重建失败标记（FINAL M2 修复后口径，2026-12-03 登记）**：凭证刷新上下文的 stdio 重建（`remove_mcp`→`add_mcp`）超时/连接失败与活实例列举/注入失败统一带 `refresh` 标记进装配结果，推送端点据此回 `502`，主进程保留 `pending_push` 退避重试；期望的缺授权拒装配（`CONNECTOR_AUTHORIZATION_MISSING`，无 `refresh` 标记）不触发失败重试。
- **已知另期加固项（FINAL 复核登记，2026-12-03；本期不实施）**：① 服务端生成面（`McpImportService`）对 `credential_keys[].prefix` 仍按 `String.valueOf` 强转非字符串，未与内核解析/制品扫描面同锚（非字符串拒绝）——待生成面补齐同判据；② `_refresh_live` 以整批 `list_mcps` 的 `wait_for` 限时，超时会把同批健康客户端一并判失败（误杀）——待改逐客户端限时；③ `remove_mcp` 与 `ensure_session` 内的 `add_mcp` 尚未纳入 `op_timeout` 单能力限时——待补。
- **可选凭证（R2 M5）**：`credential_keys.is_required=false` 的键缺失**不阻断装配**，注入时省略该 env/header（不注入空值冒充成功）；未声明元数据的键保守按必填处理。
- **跳过授权**：允许安装和启用，但调用时返回 `CONNECTOR_AUTHORIZATION_MISSING`，不静默降级、不注入空值冒充成功。
- **发布前置 blocker**：第三方 MCP 导入在客户端钥匙串桥、授权界面与主进程 `secret_fetch` 注入链路完成前不得开放可用入口；仅生成 key_ref 不等于连接器已可用。

错误码登记（本节，2026-11-23 阶段 5 T-b07）：`CONNECTOR_CREDENTIAL_IN_MANIFEST`（连接器清单含凭证明文——§3.10 红线在扫描面强制：适配器扫描/装载即拒）；装载不可达沿用 §3.15 `CONNECTOR_ENDPOINT_UNREACHABLE`、缺授权沿用 §4.6 `CONNECTOR_AUTHORIZATION_MISSING`。适配器类型面（2.0.12 实证）：`StdioMCPConfig(type='stdio_mcp', command, args, env, cwd)`／`HttpMCPConfig(type='http_mcp', url, headers, timeout)`／`MCPClient(name, is_stateful, mcp_config=…)`（stdio 强制 stateful）／`LocalWorkspace.add_mcp(client, *, agent_id, session_id)`（异步持久化）——P-10f 核证回写。

## 3.11 多账号可见性（设备级/账号级裁定）

| 对象 | 规则 |
|---|---|
| 设备级能力实体 | 同机所有账号共享磁盘实体（去重） |
| 启用状态 | **账号级云端单源** `business_capability_preference.enabled_capability_ids`；本地仅缓存与未同步写，设备上存在 ≠ 本账号启用 ≠ 已获授权 |
| 组织分发能力 | 云端组织策略决定该账号**能否启用**（策略外启用被拒，三层拒绝：① 云端对策略外能力下发拒绝；② 界面过滤置灰并说明；③ 内核装配前校验启用清单——绕过界面直调内核同样被拒）；同机其他账号不可见的场景不存在「隐藏磁盘文件」承诺——界面只显示本账号可启用项 |
| 自定义/Agent 创建 | 账号级目录，其他账号不可见（文件系统层面隔离于其账号目录之外） |

### 3.11.1 设置存储层级与多端同步（US-CLI-72，P1；2026-11-07 源文档同步增补）

> 本节只登记统一层级与同步规则；各设置项的判据仍归各主责故事（US-CLI-23/25/37/55/57/66/70/71），不改动其验收口径。

| 层级 | 设置项 | 存储 | 生效 | 同步与冲突 |
|---|---|---|---|---|
| 账号级（云端单源） | 模型偏好（`business_model_preference`）、能力启停（US-CLI-37/71 同一账号级单源） | 云端为准+本地缓存（`system_preference_cache`，表已登记） | 下一轮（各主责故事口径） | 登录时/每日/进入设置页拉取；多端并发修改**后写胜出**（云端单值，无字段级合并、无版本冲突界面） |
| 设备级（本地独立） | 明度（US-CLI-70）、通知（US-CLI-57）、网络（US-CLI-66）、窗口与托盘（US-CLI-55）、侧栏折叠 | 本地配置，不参与同步 | 即时或重连 | 各设备独立；明度按设备系统解析；侧栏折叠为设备级布尔值 |

- **设备键（2026-11-24 客户端整改登记；2026-12 主题库升级）**：`composer.last_model_id`＝按 `account_id` 键控的映射；`migration.hint_dismissed`＝本设备所有账号一次性布尔值；`sidebar.collapsed`＝设备级布尔值；`auth.last_account_email`＝只存规范化邮箱。`appearance.selection` 为唯一外观生效键（七值域：light/dark/system＋四壁纸主题 ID；schema v2 起取代 v1 `appearance.mode`——v1 旧 mode 迁移映射为 selection，旧 theme 字段只忽略，不读取、不双轨）。`appearance.font_size`（2026-12-02 六轮反馈）＝小/标准/大三档，仅对话区字号缩放；缺失/非法回退标准档，不标 recovered。

- **云端不可达**：读=用本地缓存并标注「缓存于 <时间>」（不静默假装已同步）；写=本地暂存并明确标注未同步（不静默丢失）。
- **优先级（受约束项）**：组织策略 > 账号设置 > 平台默认（求值顺序与「更严格者胜」见 §5.3，三层拒绝兜底）；纯本地项不受组织策略约束。
- **退出登录/切换账号**：账号级设置随账号（US-CLI-61 隔离），设备级设置保留本机。
- **缓存与写入契约**：`system_preference_cache.payload_json={model:{pref_version,value},capability:{pref_version,enabled_capability_ids}}`，两类云端版本独立；表顶层 `pref_version` 是本地缓存修订号。能力偏好云表为 `business_capability_preference`，模型偏好为 `business_model_preference`。云端保存成功后事务外刷新对应缓存；离线写入 `pending_write_json`（按域记录完整目标值、local_write_id、written_at）并置 `has_unsynced_write=1`，不能以安装行 status 替代。重连后重放当前待写目标，成功仅清除被确认的 local_write_id，避免覆盖期间新编辑丢失；失败保留并显示未同步。云端按到达顺序后写胜出，版本仅展示/排查、不作 CAS，无字段合并。离线缓存不能授予云端运行权限；设备设置仍在 `settings.device.json`。验收覆盖断网编辑、恢复重放中再编辑、多端后写覆盖及切账号隔离。
- **能力偏好端点（2026-11-23 阶段 5 Q-1 裁定登记）**：`GET/PUT /api/v1/me/capability-preferences`（本人登录态；GET 返回 `{pref_version, enabled_capability_ids}`；PUT 全量替换数组、`pref_version+1` 后写胜出无 CAS——与模型偏好端点〔§9.10〕同契约同型）。策略外能力启用云端拒（三层拒绝第①层，§5.3/§3.11；负例断言见阶段 5 T-c01 IT）。版本空态语义（2026-11-23 T-c01 登记，两端点同型）：无行 GET 返回 `pref_version=0`＋空载体（能力偏好空数组、模型偏好空对象）——版本计云端已保存写次数，空态与首写（=1）版本不碰撞，多端陈旧检测据此区分「从未保存」与「已保存一轮」；PUT 恒为当前值 +1，拒绝路径不递增不落行。错误码登记（本节）：PUT 载荷非法（`enabled_capability_ids` 非字符串数组、元素含引号/控制字符）拒 `PREFERENCE_INVALID`（400，与 §9.10 模型偏好端点共用）；内核启停端点写云端单源失败（网络/上游不可达）拒 `PREFERENCE_SYNC_FAILED`（503，2026-11-23 阶段 5 T-b04 登记；内核本地缓存不冒充已同步）；组织策略外能力启用拒 `CAPABILITY_POLICY_DENIED`（403，扩展成员 `rejected_capability_ids` 列策略外项；策略判定条件=账号存在 active 组织成员关系且该组织 `allowed_capability_ids` 已配置——NULL=未配置跳过判定，空数组=全禁；无组织上下文时跳过判定，个人账号无组织=全部可启用）。

## 3.12 自定义能力（REQ-CAPABILITY-06，P0）

### 3.12.1 三类能力 × 三种创建方式

| 方式 | 技能 | 连接器 | 插件 |
|---|---|---|---|
| **界面创建与编辑** | 表单：名称/描述/指令正文（SKILL.md 生成）/脚本上传；校验后生成短 ID（origin=custom） | 表单：MCP 类型/命令或 URL/参数/所需凭证（存钥匙串）/权限声明；生成短 ID（origin=custom）与 connector.json | 表单：组合已装技能/连接器 + 自身资源上传 → 打包为短 ID 插件（origin=custom）（走 §3.3 安装） |
| **本地导入（zip/目录）** | 导入含 SKILL.md 的 zip/目录 → 自签（本地密钥）→ 标「未验证发布者」→ 装入账号级目录（origin=custom） | 导入含 connector.json 的 zip/目录 → 同上 | 导入插件包 → 自签 → 走插件安装七步 |
| **Agent 经内置「能力创建」技能** | 内置技能引导：Agent 生成草案（指令/脚本/清单）→ **用户确认后**落盘启用（origin=agent_created） | Agent 只能生成**草案**；因连接器可执行本地命令，**必须用户显式授权**（逐项确认命令/URL/权限）后才落盘启用 | Agent 起草组合方案 → 用户确认后按插件流程创建 |

### 3.12.2 来源标识与 ID 冲突（用户裁定 2026-11-03：统一机器 ID）

- 来源枚举（安装记录 `origin`）：`marketplace / organization / custom / agent_created / plugin_component / migration`（组织分发=设备级市场类；migration=旧仓能力导入，REQ-MIGRATION-02）；界面徽标区分。
- **ID 不分命名空间**：全部为机器生成 `short_id`（12 字符随机），随机 60 bit 使市场、自定义、Agent 创建、旧仓导入之间冲突概率可忽略；市场 ID 云端唯一（`business_capability` 唯一索引），本地创建 ID 在所在目录查存在性兜底。来源区分靠 `origin` 字段而非 ID 前缀。
- 跨设备同步=非目标（P2 再议）；发布到市场=非目标。

### 3.12.3 企业策略与安全

- 组织策略 `custom_capability_disabled=1` 时：三种创建方式全部关闭（服务端+内核双层强制，内核校验安装来源），界面入口隐藏并说明。**作用域=该组织成员账号全域（含个人空间；OQ-09 已裁 2026-11-10）**——能力安装/启用为设备/账号级（§3.11），仅组织空间禁用会留下「个人空间创建→组织空间启用」的跨空间装配绕过路径。
- 安全校验：自签+「未验证发布者」标记；导入件执行与市场件同级的安全扫描（脚本静态分析、网络域、敏感路径读取）；Agent 创建产物同样过扫描。
- 编辑产生新版本（版本号自增，旧版可回滚——各版本制品存于能力目录内 `.uwork-versions/`，回滚＝以旧版内容产生新版本号）；删除需确认且被插件/专家引用时提示影响面（§3.9 孤儿规则）。

**错误码登记（本节，2026-11-23 阶段 5 T-b06）**：`CAPABILITY_AGENT_CONFIRM_REQUIRED`（Agent 创建未经用户确认不落盘——内核层红线，先校验后落盘零残留）、`CAPABILITY_CUSTOM_INVALID`（创建/编辑载荷非法：字段缺失、三类形态不符、导入路径越界）、`CAPABILITY_CUSTOM_SCAN_REJECTED`（同级安全扫描拒——载荷含疑似凭证明文，§3.10 红线前置）；组织策略禁用复用 §3.11.1 `CAPABILITY_POLICY_DENIED`（内核层：经控制面以调用方令牌核验 /me/organization，`custom_capability_disabled=1` 时三方式全拒——绕过界面直调内核同样被拒）。**自签实现口径（本节）**：自签＝内核进程密钥 HMAC-SHA256 摘要签名（私钥不入数据根，§1.4；账号级钥匙串签名密钥为主进程基建演进位），安装行 `origin_ref='未验证发布者'`＋随目录清单留签名值。

## 3.13 场景期望结果表（七场景）

| # | 场景 | 期望结果 |
|---|---|---|
| SCENARIO-01 | 首次安装插件 P（含技能 s1、连接器 c1，均未装） | s1、c1 补装实体入固定目录（来源=插件 P 补装）；P 本体入 plugins/；P/links 含 s1、c1 链接；三者分别通过账号启用、授权与组织策略过滤后才可装配使用（安装成功不等于启用或授权） |
| SCENARIO-02 | 重复安装插件 P（同版本，组件已装） | 幂等：组件全部跳过；插件目录已存在且校验和一致 → 返回已安装，不重复写 |
| SCENARIO-03 | 安装插件 Q，其技能 s1 已由 P 补装（版本兼容） | s1 跳过不重复装；Q/links 增加对既有 s1 的链接；安装记录标注共享 |
| SCENARIO-04 | 插件 Q 声明 `s1>=2.0`，本机 s1=1.5 | 不降级不覆盖；记录冲突；安装完成；界面提示版本冲突与升级入口 |
| SCENARIO-05 | 卸载插件 P（s1、c1 由 P 补装） | 仅删 plugins/P/；s1、c1 保留（来源改「独立安装·原由 P 补装」）；Q 的链接失效场景不存在（Q 引用的是固定目录实体而非 P） |
| SCENARIO-06 | 安装中断（staging 后进程被杀） | 下次启动对账：半装目录回滚/重放；安装记录终态一致；无 quarantine 误报 |
| SCENARIO-07 | Windows 无链接权限 | junction 失败 → 自动回退复制+links.json；安装成功；界面提示降级；卸载按清单提示组件清理 |

## 3.14 验收判据（对应 REQ-CAPABILITY）

| 需求 | 判据 |
|---|---|
| REQ-CAPABILITY-02 | 制品含符号链接的 zip 被拒；失败无可装配半版本，操作/备份证据保留到恢复终态，不误删共享组件 |
| REQ-CAPABILITY-06 | 三类×三方式矩阵（§3.12.1）逐格可用；组织禁用时内核层拒绝（绕过界面直调内核验证）；Agent 创建未经确认不落盘 |
| REQ-CAPABILITY-07 | SCENARIO-01~07 全部通过（自动化用例）；卸载后其他插件不受影响（负例） |
| 安全 | 固定目录内出现链接 → 启动自检告警（红验）；链接 target 越出数据根 → 拒绝（红验）；连接器目录无凭证明文（扫描断言） |

## 3.15 文档解析连接器与政务场景包（US-CLI-77/78，2026-11-13 第四轮同步）

> 上游：design README §2.13/§5.5（R-J~R-N）、client.md §3.11｜裁定与技术依据：[research-ocr-tech-2026-11.md](../reports/research-ocr-tech-2026-11.md) §5.2/§5.3（MinerU 选型与许可核实）、[research-scenario-focus-2026-11.md](../reports/research-scenario-focus-2026-11.md) §6.3。
> 本节只登记新增设计落点；安装/启用/授权/补装/卸载全部复用本章既有机制（§3.1~§3.12），零新机制。

| 项 | 落点 |
|---|---|
| 文档解析连接器制品 | 官方文档解析 MCP Server 打包（MinerU 生态开源版；平台发布，市场「连接器」Tab）；`connector.json` 清单=MCP 类型 `http`、URL=栈内文档解析服务端点、凭证 `key_ref`（服务令牌）→ OS 钥匙串（§3.10 红线：目录不落任何凭证） |
| 栈内文档解析服务本体 | MinerU 工具容器（无状态批处理组件，非中间件平台件）：**公网 SaaS 栈与政务网栈各部署一套**（同栈双部署口径，README §5.5 R-J）；政务网栈内闭环、不依赖公网 |
| 装载与调用路径 | 内核连接器目录适配器（§3.2.2 唯一可替换模块）构造 `HttpMCPConfig` 注入；运行时数据面按 `connector.json` 端点（既有机理），产品控制面唯一出网点（kernel → cloud controlplane）不变；解析产物写工作空间（REQ-WORKSPACE-04 路径安全边界口径） |
| 可达性观测 | 连接器详情页展示栈内服务依赖与可达状态提示；实现=安装/启用时轻量探活（复用 US-PLT-05 渠道探活先例思路，薄层自研） |
| 计费 | 无新机制：随所属轮次结算与明细（US-CLI-43；README §5.5 R-N 无独立计费项） |
| 场景包插件 | 纯制品组合（连接器+技能+模板资源），走 §3.3.2 插件七步与 §3.9 卸载/孤儿规则，零新机制；内容（著录规则/模板版式）属制品运营层不锁死于设计 |
| 端侧 OCR | 不做（README §5.5 R-L）：无端侧解析运行时，所有解析一律经栈内服务 |

**服务责任契约（P1，GA 后）**：MinerU 官方 MCP + 双栈工具容器仍为唯一方案，端侧不做 OCR。① 客户端先按 §8.5 检查输入路径和授权，向用户告知上传对象/目标栈；② 内核经连接器上传到所属栈的临时处理区，服务端鉴权、限额、任务关联与临时生命周期由容器服务负责；③ 服务返回产物与校验元数据，内核下载到 staging，校验后经工作空间写权限确认回写（原文件不覆盖，失败不宣称完成）；④ 成功确认或任务失败/超时后服务端清理临时输入与中间产物，内核清理本次无引用 staging；⑤ 失败重试显式发起并关联原任务，已成功回写产物不得重复覆盖。清理失败必须告警并可重试，不能以「无状态」代替清理责任。镜像来源/版本、依赖模型、CPU/GPU、存储额度、上传上限、TTL、幂等支持与端点参数均待实际部署验证；本文不捏造已部署或实测结果。

- **错误码登记（capability-installation 域唯一落点，architecture §4 口径）**：`CONNECTOR_ENDPOINT_UNREACHABLE`——栈内文档解析服务端点未部署/不可达；处置=显式报错＋重试入口与依赖说明，不静默降级、不编造内容（缺授权仍为既有 `CONNECTOR_AUTHORIZATION_MISSING`，US-CLI-31）。
- **验收判据增补（US-CLI-77/78，对应 client.md §3.11 分场景表）**：①未部署服务的环境调用 → `CONNECTOR_ENDPOINT_UNREACHABLE`（负例红验）；②解析输入/产物不经公网第三方（SaaS 栈=平台自有栈、政务网栈=栈内闭环，抓包断言）；③场景包补装/复用/缺件/卸载全链引用 SCENARIO-01~07 既有断言（零豁免）。

---

---

## 3.16 端侧工具与澄清式追问（官方客户端声明通道，OFFICIAL-29 / ADR-018 / 2026-11-18）

> 元信息：角色=域设计·端侧执行与追问｜状态=基线 v3 修订｜更新=2026-11-18
> 上游：design client.md US-CLI-79｜关联：§8.4（每轮注入权限目录）、US-CLI-14（路径安全边界与 bypass 403 负例）、§5.4.3（辅助调用计量）、§9.5（完成原因分型）｜落点：AgentScope 2.0.12 `app/_client_external_tool.py`、`ChatRequest.client_external_tools`

| 项 | 官方/产品落点 | 约束与生效边界 |
|---|---|---|
| 声明通道 | `ChatRequest.client_external_tools`（每轮随请求声明） | 唯一通道。禁止自研 IPC、自定义 WebSocket 方法或第二套「客户端工具」协议（ADR-018）；产品 `/v1/**` 不新增端侧工具契约。 |
| 命名 | 强制 `^client__[A-Za-z0-9_-]+$` | 名称冲突与非法前缀由官方校验拒绝；产品侧展示名用术语表标准词，不暴露 `client__` 前缀给用户。 |
| 数量上限 | 单轮 ≤16 项，去重由官方校验 | 超限即请求校验失败并显式提示「本轮端侧工具超出上限」，不得静默丢弃超出部分（A-5）。装配层在发送前按实际启用能力计数，不预留占位。 |
| 权限取态 | `read_only=true`→官方 ALLOW；否则 ASK | **声明由客户端自报，不是安全边界**。客户端只对自身确实只读的动作声明 `read_only=true`；任何写操作、外部发送、消费类动作必须走 ASK 确认（沿用官方权限引擎与 US-CLI-14 既有确认口径，不新增第二套确认交互）。实现前红验：故意以 `read_only=true` 声明一个写动作，必须被产品侧拦截或暴露为缺陷，不得借只读绕过确认（architecture §12）。 |
| 执行与回填 | 客户端执行，结果经 `ExternalExecutionResultEvent` 回填官方会话 | 端侧执行失败、超时或用户取消必须回填为显式失败结果，不得回填空字符串或成功占位；未回填时该轮停在等待态，界面显示「端侧操作未完成」而非「完成」。 |
| 澄清式追问 | 内置客户端工具当前仅 `AskUser` | 用于 Agent 缺少必要信息时向用户补问，回答经同一回填通道进入会话。**与工具执行确认（§8.4/US-CLI-14）是两种语义**：确认回答「是否允许执行」，追问回答「补充内容是什么」；两者共用同一确认呈现规范（图标形状+颜色表达状态，architecture.md §13.5），不新增第二套问答组件。 |
| 计量 | 端侧执行本身不是模型调用，不产生独立收费项 | 追问等待与用户回答不额外收费；因追问产生的后续模型推理仍按 §5.4.3 走网关计量，归因到同一 `reply_id`。 |
| 离线 | 声明通道是本机 HTTP | 端侧工具本身可离线执行，但一轮的模型调用仍需云端资格校验（§4.2）；离线时不得只跑端侧半截动作冒充完成。 |

**错误码登记（capability-installation 相邻域唯一落点，architecture §4 口径）**：`CLIENT_TOOL_LIMIT_EXCEEDED`（本轮端侧工具声明超过 16 项）、`CLIENT_TOOL_EXECUTION_FAILED`（端侧执行失败、超时或取消，含未回填结果）、`ASK_USER_DISMISS`（用户关闭追问未作答，本轮按缺少必要信息显式收尾）。

**验收判据增补（2026-11-18）**：

| # | 判据 | 断言 |
|---|---|---|
| 3.16-a | 无自研 IPC | 代码与契约目录扫描不到端侧工具私有协议；端侧工具仅经官方声明字段进入。 |
| 3.16-b | `read_only` 如实性 | 写动作声明为只读的红负例被拦截或产生缺陷单，不出现「绕过确认直接执行」的通过态。 |
| 3.16-c | 失败显式 | 端侧执行失败时界面与执行链显示失败原因，会话不显示为成功完成。 |
| 3.16-d | 追问语义区分 | 工具执行确认与澄清追问在状态机上为不同事件类型，同一卡片组件渲染；回答内容进入官方会话记录。 |

## 3.17 接口登记（能力管理域端点唯一登记处；2026-11-30 补第三方导入/同步目标契约）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST/GET | `/api/v1/admin/capabilities`（建草稿 / 列表） | 能力管理面（operator 鉴权＋写审计；kind/publisher/display_name/summary → draft 行；响应返回能力级 `source_*` 与版本 `capability_json`）。列表扩展 `keyword/source/category/sort(latest\|name)`（category 哨兵 `unclassified`＝IS NULL），响应 items 增 `category_code/requires_credential`（2026-12-02） |
| POST | `/api/v1/admin/capabilities/{id}/versions` | 版本草稿上传（multipart zip：根清单 `capability.json` + 类型入口文件；落盘→sha256→解析三分类→结构校验→Ed25519 签名→draft 版本行，§3.3.1 verifying 口径） |
| POST | `/api/v1/admin/capabilities/{id}/versions/{v}/publish` | 版本发布（发布记录含 sha256/签名/扫描结论/published_at） |
| POST | `/api/v1/admin/capabilities/{id}/versions/{v}/retire` | 版本行退役 |
| POST | `/api/v1/admin/capabilities/{id}/retire` | 能力下架（`business_capability.status→retired`，市场接口不再返回；版本行与制品文件不动，§3.3.3） |
| GET | `/api/v1/capabilities`（`?kind=` 分页） | 消费面市场列表（仅 published 能力与其 published 版本，元数据分页；返回能力级 `source_*` 与版本 `capability_json`） |
| GET | `/api/v1/capabilities/{id}` | 能力详情＋版本列表；返回能力级 `source_*` 与版本 `capability_json` |
| GET | `/api/v1/capabilities/{id}/versions/{v}/archive` | 制品下载（登录态流式返回，响应头含 Content-Length 与 sha256；响应头 `X-UWork-Signature` 与版本 DTO `signature` 随制品下发，内核 marketplace 源凭其验签） |
| GET | `/api/v1/capabilities/{id}/versions/{v}/content` | **消费面内容读（C2，2026-12-04）**：仅 published 能力与版本；打开制品 zip 只读固定入口文件（skill=SKILL.md、connector=connector.json、plugin=plugin.json，判据以 ArtifactScanner.ENTRY_FILES 为准）；响应 `capability_id/version/kind/entry_file/content/size/truncated`；单文件上限 256KB 超限截断并置 truncated；不接受 path 参数（D3，不开放任意条目读取）；能力/版本不存在或未发布复用 `CAPABILITY_NOT_FOUND`，入口缺失复用 `CAPABILITY_MANIFEST_MISSING`；公开口径与市场 list/detail 一致（内容为公开制品材料，非会话数据）；客户端市场详情经 preload `capabilities.versionContent`→主进程 IPC `capabilities:versionContent` 代理本端点消费（T1-6，桥登记见 §3.18） |
| GET | `/api/v1/admin/capabilities/external/skills/search` | **目标**：`source=skillhub\|modelscope`，后端代理搜索外部技能市场；`keyword/page` 分页，返回 `icon_key`、名称、发布者、版本、简介、许可、可同步状态与已存在标记；条目附 `downloads`（上游下载/安装量，缺省 0；2026-12-02 目录行元信息登记）。**图标（2026-12-04 D1）**：逐条取上游图标地址下载→注册本地资产→回本地 `icon_key`（同 `source+external_id` 已有键复用，见 `business_capability_external_icon`）；取图失败/上游无图/超时不阻断搜索，`icon_key=null` 由前端回退类型默认；响应绝不出现远程图标地址（网关条目携带的内部字段标注 `@JsonIgnore`）。**SkillHub 身份键（2026-12-04 D-2）**：`external_id`＝`namespace.canonicalName`（形如 `@handle/slug`，上游唯一；同 slug 不同发布者不同条目）；slug 不作身份键。 |
| GET | `/api/v1/admin/capabilities/external/skills/preview` | **目标**：按 `source/external_id` 返回技能元信息与 SKILL.md 原文；SkillHub 的 `external_id` 为 `namespace.canonicalName`（按 publicSlug 召回并匹配该身份）；前端渲染前必须净化 |
| POST | `/api/v1/admin/capabilities/external/skills/sync` | **目标**：批量同步技能，`Idempotency-Key` 必填，单批 ≤20；服务端下载包→转换为 UWork 能力包→复用扫描/签名/草稿链路，逐项返回成功/失败/警告，默认落草稿；上游无有效 SemVer 时首次同步回退 `1.0.0`，非法版本号不静默改写。body 增 `categories`（批次单选分类，整批先校验再对成功项落库；2026-12-02）；结果页「发布所选」走既有 publish 端点逐项发布；保留上游包内资源入草稿（D8，§3.3.1）；上游图标字段下载落图标资产注册表并写 `icon_key`（D4，导入复用搜索登记键）。**重复同步语义（2026-12-04 D2）**：同 `source+external_id` 已存在不再拒绝——上游版本与已登记 `upstream_version` 不同且同版本行不存在时按既有版本机制新增 draft 版本（含新图标）；否则刷新元数据（图标/许可/上游版本/最近同步时间，上游图标非空才更新）；运营维护的 `display_name/summary/category_code` 不被覆盖，批次分类只对新导入项落库。逐项结果增 `result`∈`created/version_added/refreshed/unchanged`，`status` 仍为 `succeeded/failed`。旧 `CAPABILITY_EXTERNAL_DUPLICATE` 拒绝分支删除，不保留双路径。**首次入库缺 description 拒绝（C5，2026-12-04 D4）**：summary 取 SKILL.md frontmatter `description`（不再取首行）；缺 frontmatter 或缺 description 拒入库并复用 `CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED`（语义扩展注明「含技能缺 description」），逐条计入结果、不中断整批；已存在能力的重复同步走 refresh 路径不受本闸影响。 |
| GET | `/api/v1/admin/capabilities/external/connectors/modelscope/search` | **目标**：后端代理搜索魔搭 MCP 广场，返回 `icon_key`、发布者、连接配置可用性、EnvSchema 键、算子数、许可与已存在标记；条目附 `call_count`（上游 CallVolume，缺省 0；2026-12-02 目录行元信息登记）。**图标（2026-12-04 D1）**：同技能搜索——逐条下载 `FromSiteIcon`→注册本地资产→回本地 `icon_key`，失败不阻断、响应不含远程地址。 |
| GET | `/api/v1/admin/capabilities/external/connectors/modelscope/preview` | **目标**：按 `publisher` 返回 Readme 与权威 stdio 配置摘要；前端渲染前必须净化 |
| POST | `/api/v1/admin/capabilities/external/connectors/modelscope/import` | **目标**：批量导入 MCP 连接器，`Idempotency-Key` 必填，单批 ≤20；请求只含 `publisher/display_name/env_keys` 等非敏感元数据，服务端生成 `env_key_refs`，逐项返回结果，默认落草稿。body 增 `categories`（批次单选分类，整批先校验再对成功项落库；2026-12-02）。**重复导入语义（2026-12-04 D2）**：同来源已存在时刷新元数据（上游图标非空才更新；展示名/分类不动），结果 `result`∈`created/refreshed/unchanged`，不再报 `CAPABILITY_EXTERNAL_DUPLICATE`。 |
| POST | `/api/v1/admin/capabilities/import/mcp` | **目标**：手动注册 MCP，`Idempotency-Key` 必填；只接收命令/URL/参数/权限与环境变量键名；生成 `key_ref` 清单，不接收凭证值。body 增 `categories`（批次单选分类，校验口径同技能同步；2026-12-02）；body 增认证声明 `auth_type`（none/bearer/custom-header，oauth2 置灰预留）与键元数据（header/env 名、description、isRequired、isSecret；D9）；`env_key_refs/headers_key_refs` 落 name→key_ref 映射（§3.10 纠错）。body 增可选 `icon_key`（2026-12-04 R4：随注册一次保存，须命中本地注册表；空/缺省＝无图标）。body 增可选 `summary`（C6，2026-12-04 D8：描述文本，空白→null；删除服务端硬编码占位摘要；该值同时作为连接器组包清单 `summary` 来源） |
| POST | `/api/v1/admin/capabilities/import/openapi` | **目标且阻塞**：内核当前只支持 MCP `stdio/http`，须先补 OpenAPI 连接器适配与制品契约，未满足前管理端不得开放可点击入口 |
| GET | `/api/v1/admin/capability-categories?appliesTo=` | 分类字典读面（仅 published；侧栏与表单选择器消费；2026-12-02 登记） |
| GET | `/api/v1/admin/capability-categories/manage` | 字典维护读面（全量含 unpublished＋referenceCount；平台运营专属） |
| POST/PUT/DELETE | `/api/v1/admin/capability-categories`、`/{code}` | 字典新建/编辑（code 不可改）/逻辑下架；写面 operator 鉴权＋审计 |
| POST | `/api/v1/admin/capability-categories/{code}/restore` | 字典恢复 |
| POST | `/api/v1/admin/capabilities/plugins/upload` | 插件两阶段之一：multipart zip→扫描解析预览＋暂存 `staging/{uuid}.zip`，**不落库**；回 `staging_key/parse_result/existing_capability` |
| POST | `/api/v1/admin/capabilities/plugins/confirm` | 插件两阶段之二：`staging_key/publisher/category_code?/display_name?/summary?`→建能力＋draft 版本（复用扫描/签名链路）→删暂存；同版本拒 `CAPABILITY_VERSION_EXISTS`（不覆盖线上）。body 增可选 `icon_key`（2026-12-04 R4）：新建能力随确认一次写入；既有能力携带即改（空串＝清除，缺省＝不变），须命中本地注册表。 |
| POST | `/api/v1/admin/capabilities/skills/draft` | 技能草稿创建：`skill_md_raw?/display_name?/category_code?/icon_key?`；空白生成占位 frontmatter；建能力＋草稿工作区；`icon_key` 随创建一次写入（可选，须命中本地注册表）。 |
| POST | `/api/v1/admin/capabilities/skills/import-zip` | 技能 zip 导入：multipart file＋category_code＋可选 icon_key；≤100MB、剥共同顶层包装目录、必含 frontmatter 开头 SKILL.md；建草稿工作区不建版本；`icon_key` 随导入一次写入。 |
| GET/POST/PUT/DELETE | `/api/v1/admin/capabilities/{id}/draft/files…` | 草稿文件树/读/写/建/删；仅草稿态（published 须先 revert）；路径越界与扩展名白名单校验 |
| POST | `/api/v1/admin/capabilities/{id}/draft/revert` | published→草稿基线：解最新 published 版本制品回工作区 |
| POST | `/api/v1/admin/capabilities/{id}/draft/publish` | `version/changelog?`：读工作区→建包→扫描→签名→draft 版本→发布→清草稿；SemVer 严格递增；扫描/签名失败不清草稿。**发布必填 frontmatter `description`（C4，2026-12-04 D4）**：与官方 LocalSkillLoader 同判据（name 与 description 缺一即跳过技能），缺任一复用 `CAPABILITY_SKILL_MD_INVALID`；空白创建模板生成非空 description 占位 |
| GET | `/api/v1/admin/capabilities/{id}/versions/{v}/content` | **管理端内容读（C1，2026-12-04）**：响应与约束同 C2；`/api/v1/admin/**` 受 AdminAuthInterceptor 保护（仅平台运营） |
| PUT | `/api/v1/admin/capabilities/{id}/info` | 编辑信息：仅能力级 `display_name/summary/category_code/icon_key`（icon_key 须命中注册表，D5）；身份锚点（capability_id/kind/publisher/manifest）禁改 |
| DELETE | `/api/v1/admin/capabilities/{id}` | 能力删除（D3）：前置看**能力级 status**（draft/retired 可删、published 拒 409 `CAPABILITY_DELETE_STATE_INVALID`）并在 M3 能力行锁事务内重读；物理删＝版本行＋能力行＋制品＋草稿工作区；不触碰客户端已安装实体；写审计（元数据级）；制品清理失败逐项 warning（行已删、另行对账）。**当前不要求全部版本退役**（并发口径与待裁决见下） |
| POST | `/api/v1/admin/capability-icons` | 图标上传（multipart image，D4）：png/jpg/svg；技术安全界（2026-12-02 口径化登记）：体积 1B–512KB、栅格单边 ≤1024px（SVG 矢量不设像素上限、体积同口径）、SVG 严格 XML/元素/属性白名单校验（禁 DOCTYPE/外部实体/script/style/image/foreignObject/a/animate/事件属性/style 属性/外部引用；以拒绝方式执行、不改写字节，R1）；校验通过→落 ArtifactStore icons/ 相对键＋注册 `business_capability_icon`→回 `icon_key`；非法拒 `CAPABILITY_ICON_UPLOAD_INVALID` |
| GET | `/api/v1/capability-icons/{key}` | 图标资产读取面（登录态，三端同源消费）：已发布能力图标消费面可读；仅草稿引用的图标仅运营可见；未注册键 404；响应带 `X-Content-Type-Options: nosniff` 与沙箱 `Content-Security-Policy: default-src 'none'; sandbox`（2026-12-02 R1 登记：直接打开图标 URL 不执行脚本、不加载外部资源） |
| POST | `/api/v1/admin/capabilities/{id}/draft/files/upload` | 草稿二进制单文件上传（multipart file＋path，D7）：字节无损写工作区（复用扩展名白名单与路径越界校验）；文件夹上传由前端逐文件调本端点；仅草稿态 |

> 管理端信息架构：平台运营端使用「能力市场」单入口，按 `kind` 分为插件／技能／连接器三个 Tab；API、`business_capability` 与版本表保持统一，不按类型拆端点或拆表。「制品」仅指上传与下载的 zip 包。
>
> **能力包唯一契约**：zip 根清单为 `capability.json`，必填 `capability_id/kind/version/display_name`，可选 `icon_key/source/permissions`；入口文件按 §3.3.1。`business_capability_version.manifest` 列存该清单的规范化 JSON，API 字段名为 `capability_json`。不再接受 `manifest.json` 作为第二清单。
>
> **SkillHub 身份键与图标映射（2026-12-04 D-2）**：SkillHub 条目的 `external_id` 统一取上游 `namespace.canonicalName`（`@handle/slug`），用于图标映射键、`exists`/去重、同步定位与能力级 `source_external_id`；slug 仅用于召回/展示，不唯一。下载地址以 `slug={canonicalName}&source=dsh` 调用（上游接受 canonicalName）；预览/图标召回按 publicSlug 分页检索并匹配 canonicalName（最多 5 页）。开发期未发布口径：不做 slug 旧键双读、别名或迁移；dev 库既有 slug 行为历史残留，不删不迁。ModelScope 技能与 MCP 的 `external_id` 本已唯一，不变。
>
> **同步图标规范化（2026-12-04 D-1）**：搜索/同步 ingestion 与上传限额分离——上游栅格图标超过 512KB 或单边 >1024px 时，先以 Hutool `ImgUtil` 缩放并重编码为长边 ≤512px 且 ≤512KB（仍超体积/损坏/非图片才回退 null）；SVG 上游不做栅格化，仍走既有严格白名单校验。取图失败日志为 `warn`（含 source/externalId/原因）；队列满与 8s 批量超时回退同样 `warn`。上传面仍严格按 512KB/1024px 拒绝。
>
> **图标与来源**：`icon_key` 只命中本地图标注册表（动态表 `business_capability_icon`，V15），禁远程 URL；卡片图标解析顺序为 能力级 `icon_key` → 版本 `capability_json.icon_key` → 已知发布者品牌图标 → 类型默认图标（2026-12-02 D1/D5，禁文字图标）。**四类默认图标（2026-12-04 D3）**＝两端内置静态 SVG 资产（插件/技能/MCP 连接器/OpenAPI 连接器，不经上传校验链路）；判定口径：`source_type=openapi` → OpenAPI 图标，其余 connector → MCP 图标；连接器 Tab 用 MCP 图标。来源真源为能力级 `source_type/source_external_id/source_url/source_license/upstream_version/last_synced_at`，`(source_type,source_external_id)` 唯一；`(kind,publisher,display_name)` 唯一，重复导入拒绝覆盖。目录条目图标另登记于 `business_capability_external_icon`（V16）：搜索时取图登记、导入复用，保留口径见 §2.7.1 V16 注释。
>
> **图标保存时机（2026-12-04 R4）**：表单内选择图标只生成本地对象 URL 预览；保存时先上传注册资产再随创建/导入/confirm/编辑信息请求提交 `icon_key`，取消表单不产生资产。上传失败停留在表单并可见报错，不得静默丢弃图标或留下「已创建但无图标」的能力；创建请求失败时已注册的图标资产不回滚（无删除端点，按无引用资产保留）。服务端隐藏约束（栅格单边 ≤1024px、SVG 白名单）以 `CAPABILITY_ICON_UPLOAD_INVALID` 的可读 `detail` 返回，前端在控件附近呈现并保留原图标。
>
> **凭证边界**：平台运营端只管理插件、技能、连接器及其非敏感配置；连接器密钥全部走客户端 OS 钥匙串。同步/导入请求、`capability.json`、响应、日志与审计均不得包含凭证值，只允许 `env_key_refs/headers_key_refs`。key_ref 格式与授权生命周期见 §3.10；客户端钥匙串桥未完成前，连接器第三方入口保持 blocker。
>
> **凭证键元数据与前缀（D9；2026-12-03 SEC3 M2 登记）**：`credential_keys[]` 元素＝`key/name/description/isRequired/isSecret/prefix`（`prefix` 默认空串；仅 http 声明使用，stdio 恒空）。`prefix` 合法域＝**无 CR/LF、可见 ASCII（0x20–0x7E）、长度 ≤32**；服务端生成面拒 CR/LF/超长（`CAPABILITY_CONNECTOR_CONFIG_INVALID`），制品扫描面（`ArtifactScanner`，非法制品拒入库 `CAPABILITY_MANIFEST_INVALID`）与内核解析面（`connector_directory`，拒 `CONNECTOR_MANIFEST_INVALID`）按同一前缀域 fail-closed（非字符串前缀同拒）。注入语义：`auth_type=bearer` 前缀强制 `Bearer `（忽略键元数据 `prefix`；已含同一前缀大小写不敏感不重复拼接）；`custom-header` 按声明前缀拼接一次；前缀仅在 http 运行时请求头组装时生效（stdio 声明恒空，不参与 spawn env），不改写条目值、不落清单/`.mcp`/日志。
>
> **上游请求 SSRF 边界（R1）**：来源代理目标主机须命中部署配置 `uwork.capability.sources.allowed-hosts`（政务内网镜像显式放行），回环地址仅在 `allow-loopback=true` 时放行（默认 false）；重定向手动跟随（最多 5 跳），每一跳重新校验目标，前端不直连外部域名。
>
> **删除与发布并发口径（R2 M3）**：上传/发布/删除共用能力行 `SELECT … FOR UPDATE` 锁并在锁内重读。串行结局：①删除先获锁→行删除，后发布/上传得 `CAPABILITY_NOT_FOUND`；②发布先获锁→版本 draft/retired→published（能力级仅 draft→published，**retired 保持 retired**），后删除按能力级 retired 仍可删该版本。**当前删除只判能力级 status、不要求全部版本退役**。是否加严「全部版本须 retired」或「retired 能力再发布应恢复能力级 published」＝**待裁决**；本次只登记现状，不改语义。
>
> **上传补偿边界（FINAL M3 修复后口径，2026-12-03 登记）**：上传失败（回调异常）或事务提交失败的归档补偿在**探针事务的能力行锁内**完成——锁行→重读 `versionExists`→确认不存在即删，删除发生在 `versionExists=false` 之后、行锁释放之前；并发同内容重传被同一把锁串行，不会在赢家提交后误删其归档。提交结果不明（重读为存在/探针事务失败）一律保留文件待对账，不误删已提交行引用的制品。
>
> **幂等与结果**：同步/导入请求必须携带 `Idempotency-Key`，服务端按“操作者 + key”写入 `business_capability_import_request`。请求哈希为去除 `Idempotency-Key` 后的规范化 JSON 的 SHA-256：对象键按字典序、数组保序、UTF-8、无空白；请求体不得含凭证值。同 key 同请求哈希返回首次结果；同 key 不同哈希返回 `CAPABILITY_IDEMPOTENCY_CONFLICT`；处理中重复请求返回 `CAPABILITY_IMPORT_IN_PROGRESS`。逐项独立事务，单项失败不中断整批；响应逐项给出 `success/error/warning`，已成功草稿按真实状态保留。

错误码（能力管理域，本节唯一登记）：`CAPABILITY_MANIFEST_MISSING`（制品缺 `capability.json`）、`CAPABILITY_MANIFEST_INVALID`（`capability.json` 字段非法或入口文件缺失）、`CAPABILITY_SYMLINK_FOUND`（制品含符号链接）、`CAPABILITY_VERSION_EXISTS`（同版本重复发布，版本不可变）、`CAPABILITY_NOT_FOUND`（能力或版本不存在/未发布）、`CAPABILITY_ICON_KEY_INVALID`（图标键不在本地注册表）、`CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE`（第三方来源不可用）、`CAPABILITY_EXTERNAL_ITEM_NOT_FOUND`（第三方条目不存在）、`CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED`（条目缺可导入连接配置或形态不受支持）、`CAPABILITY_EXTERNAL_DUPLICATE`（名称已存在：`(kind,publisher,display_name)` 唯一冲突；同来源条目重复同步自 2026-12-04 起按更新/刷新处理，不再返回本码）、`CAPABILITY_EXTERNAL_IMPORT_FAILED`（单项导入失败，detail 给脱敏原因）、`CAPABILITY_CONNECTOR_CONFIG_INVALID`（连接器非敏感配置非法）、`CAPABILITY_IDEMPOTENCY_CONFLICT`（同一幂等键对应不同请求哈希）、`CAPABILITY_IMPORT_IN_PROGRESS`（同一幂等请求仍在处理中）、`CAPABILITY_CATEGORY_INVALID`（分类非法：多选/不存在/未发布/appliesTo 不覆盖，存量持有豁免）、`CAPABILITY_STAGING_NOT_FOUND`（插件暂存制品不存在或已消费）、`CAPABILITY_DRAFT_NOT_FOUND`（技能草稿工作区不存在）、`CAPABILITY_DRAFT_PATH_INVALID`（草稿文件路径越界或扩展名不在白名单）、`CAPABILITY_DRAFT_STATE_INVALID`（草稿态不符：published 未 revert 即编辑/非草稿即发布）、`CAPABILITY_SKILL_MD_INVALID`（SKILL.md 缺 frontmatter 或 name 非法）、`CAPABILITY_DELETE_STATE_INVALID`（能力含 published 版本未下架即删，409）、`CAPABILITY_ICON_UPLOAD_INVALID`（图标类型/尺寸/体积非法，400）。

## 3.18 内核本地端点登记（能力安装域；2026-11-23 阶段 5 Q-2 裁定登记——D-3 闭环）

> 内核 `uwork_kernel` 产品面在本地 HTTP（Unix 域套接字/回环）暴露 `/v1/**`，仅本机渲染层经 preload 白名单通道消费；与云端 `/api/v1/**` 端点分属两套命名空间，同受「先登记再实现」铁律约束。登记格式＝方法＋路径＋语义。

| 方法 | 路径 | 语义 |
|---|---|---|
| GET | `/v1/capabilities` | 本地安装清单（`business_capability_install` 视图：id/版本/origin/status/引用）；响应行新增 `enabled`，取自云端偏好 `enabled_capability_ids` 的本地缓存，云端不可达时仍可读；行增 `display_name` 与 `summary`（C8，2026-12-04：读安装目录清单 display_name 缺失回退 capability_id；summary 优先清单值，技能回退 SKILL.md frontmatter description，插件/连接器留空；与安装记录互校，读盘失败不阻断列表） |
| GET | `/v1/capabilities/{id}/detail` | **已安装详情（C7，2026-12-04）**：display_name/summary/version/origin/installed_at＋入口文件内容（固定入口文件、大小上限、truncated）＋连接器凭证键态（键名/描述/是否必填/是否已配置，零凭证值）＋插件组件清单；内容一律读本地安装目录（制品不可变 ⇒ 本地≡云端），不依赖云端可达；渲染层经 preload `capabilities.detail`→主进程 IPC `capabilities:detail` 消费（C9，沿用能力桥票据口径） |
| POST | `/v1/capabilities/install` | 发起安装 `{capability_id, version}`：经云端制品端点下载→`InstallerGuard` 三防校验→固定目录落位→operation 先持久化（§3.3.1/§3.3.3 状态机） |
| POST | `/v1/capabilities/{id}/uninstall` | 卸载（§3.9；界面二次确认；内核校验引用影响面＋启用偏好失效收敛，2026-12-02） |
| POST | `/v1/capabilities/{id}/enable` · `/disable` | 启停：写云端单源＋本地缓存（§3.11.1 契约）；装配变化下一轮生效（§3.2.1）；经官方公开面增量装配/撤销既有工作区副本兑现下一轮生效（D11） |
| POST | `/v1/capabilities/custom` | 创建自定义能力 `{kind, payload, origin:'custom'|'agent_created', confirmed, method:'form'|'import'}`（§3.12；Agent 创建未经确认不落盘红线在内核层强制；编辑＝同 `capability_id` 再创建走更新语义新版本；删除影响面经 GET /v1/capabilities 的 references 视图；2026-11-23 T-b06 语义回写） |
| GET | `/v1/capabilities/migration/scan` · POST `/v1/capabilities/migration/import` | 旧根只读扫描/导入（§1.8；origin=migration；范围红线负例在内核层强制） |
| GET | `/v1/capabilities/operations` | 安装操作对账视图（§3.7 恢复协议状态：非终态操作/隔离区/quarantine） |
| PUT · POST | `/v1/connector-secrets` | 钥匙串桥内核端点（C2，§3.10 D12）：主进程全量推送 `{secrets: key_ref→值}`；只接受已声明 key_ref（未声明丢弃）；空值＝撤销；内核仅内存持有（不落盘/不写日志/零回显）；推送后触发装配刷新回调（http 活实例 `set_runtime_headers`）；POST 与 PUT 同义（主进程票据通道以 body 存在判定 POST）；单值上限 8KB |
| GET | `/v1/connector-secrets` | 声明键＋授权状态：逐连接器 `{capability_id, mcp_type, injectable, keys[]}`；keys 只含 key/name/description/is_required/is_secret/key_ref/target(env/header)/status(configured/missing)；零凭证值；injectable＝http 或无凭证键或 stdio 间接层可用（产品装配面经 cli 注 `kernel_base_url`→true）；未注内核地址的构造面 stdio 声明凭证仍 false＋`CONNECTOR_SECRET_INJECTION_UNSUPPORTED`；响应另含 `kernel_sync_pending`（本机已变更、内核待补推）与 `device_mismatch`（密文设备不一致，三态按 invalid 且禁推送） |
| POST | `/v1/connector-secrets/spawn-env` | stdio spawn-env 间接层取数（已实施，见下）：启动器凭一次性 spawn 令牌＋内核票据换 `{command, args, env}` 内存副本；令牌单次消费＋短 TTL；凭证值不落盘 |

**能力市场详情内容读客户端桥（T1-6，2026-12-04 补登；计划登记空洞按 C9 最接近模式扩展）**：渲染层经 preload `capabilities.versionContent(capabilityId, version)`→主进程 IPC `capabilities:versionContent` 代理云端 C2 消费面端点 `GET /api/v1/capabilities/{id}/versions/{v}/content`（§3.17；沿用能力桥登录态口径，令牌只留主进程、渲染层零凭据）；响应 `capability_id/version/kind/entry_file/content/size/truncated`，只含制品公开材料——技能入口全文按 Markdown 渲染并带截断提示，连接器/插件入口 JSON 结构化呈现（键名/key_ref、组件清单），零凭证值。

**装配运行时增量与卸载影响面（2026-12-02 D11）**：安装/启用成功后经官方公开 `add_skill`（技能）/`add_mcp`（连接器，`ConnectorDirectory.scan`→`build_clients` 产物）把合格能力注入既有工作区；停用/卸载经 `remove_skill`/移除 MCP 撤销播种与 Agent 副本（本地模式全量撤销；沙箱模式种子模板无公开移除面，新实例经新启用集播种收敛，边界如实披露）。连接器装配按启用∩安装∩组织策略交集逐能力构造，凭证运行时经钥匙串取数器注入（http 经 `set_runtime_headers`，stdio 更新触发进程重建）。卸载前内核校验 `references_json` 引用影响面并在确认文案展示；卸载后云端启用偏好中的该 ID 由客户端读取时按未安装/已失效收敛，不静默装配。装配前校验（`build_or_raise`）接入生产路径。

**账号级变更锁（R2 M2）**：`app` 创建单一 `asyncio.Lock` 并注入安装/卸载/启停路由；安装、启停、卸载串行执行，锁内复核启用集合与安装实体后再装配；卸载按事前元数据强制撤销（避免卸载后实体已清空而找不到副本漏撤销）。

**连接器凭证钥匙串桥（C2 已实施；2026-12-02 登记）**：主进程为凭证唯一真源（Electron safeStorage 密文落 userData `connector-secrets/{account_id}.enc`，载荷含 device_id＋key_ref 条目，按 account＋device＋key_ref 隔离；安全存储不可用不落盘、拒明文）；渲染层经 preload `capabilities:secrets:list/set/revoke` 只见键名/用途/授权三态（missing/configured/invalid）与更新时间，零回显；变更即全量推送内核内存（PUT /v1/connector-secrets），内核就绪补推。内核 `ConnectorSecretStore` 仅内存副本；http 经官方 `set_runtime_headers` 注入活实例（不入 `.mcp` 持久化）；缺授权拒装配报 `CONNECTOR_AUTHORIZATION_MISSING`（§4.6 复用）。错误码（本节登记）：`CONNECTOR_SECRET_INJECTION_UNSUPPORTED`（仅未注内核地址的构造面：stdio 声明凭证而间接层不可用，装配面逐项 fail-closed 上报，不静默注入；产品装配面已走启动器间接层）。

**stdio spawn-env 间接层（2026-12-02 拍板本期实施；已实施，真实边界登记）**：官方 `add_mcp` 会把 `StdioMCPConfig.env` 写入工作区 `.mcp`（数据根），与 §1.4 数据根零明文红线冲突，故 stdio 凭证不得经官方 env 面持久化。间接层口径：

- 装配面为声明凭证的 stdio 连接器构造**启动器命令**（产品随客户端分发的 `uwork-connector-launch`）替代真实 command 写入 `StdioMCPConfig`；`env` 置空；args 携 `capability_id`＋**一次性 spawn 令牌**（非凭证值、单次消费、短 TTL 120s、绑定 capability）＋**60s loopback 内核票据**＋`--kernel-url`。票据按非凭证处理、TTL 仅覆盖「add_mcp 建连→启动器取数」窗口，过期即无害；`.mcp` 落盘面零长期凭据、零凭证值。
- **stdio 凭证客户端不进 default_mcps 模板**（模板令牌会被多会话复用）：由每轮首见会话经 `ensure_session` 按会话播种启动器客户端（已有同名先 `remove_mcp` 换新令牌）；http 与无凭证 stdio 才进模板。
- **LRU 淘汰/重启恢复边界**：管理器淘汰重建工作区后，`.mcp` 恢复的声明含已消费令牌，官方重连会 skip/失败；每 workspace 实例首见会话集合为弱引用，重建后 `ensure_session` 自动重新播种（新实例新令牌，同名先 remove 再 add），重启经 `bootstrap`/启用面重签令牌恢复；不依赖进程级去重、不私改官方 `.mcp`。
- 内核内存 spawn 令牌登记 `{token, capability_id, issued_at, ttl, consumed}`；状态 pending→consumed/expired；重放/过期拒。
- 启动器 spawn 时调 `POST /v1/connector-secrets/spawn-env`（内核票据＋一次性令牌）换 `{command, args, env}` 内存副本（env＝name→凭证值），令牌即消费；随后以该 env **exec 真实命令**（command/args 来自 connector.json 非敏感面），凭证只存活于子进程内存环境。
- 凭证更新＝撤销旧 spawn 令牌＋经官方 `remove_mcp`/`add_mcp` 重建 stdio 客户端→新 spawn 取新 env（兑现需求 §8.5「stdio 凭证更新触发进程重建」）；撤销授权＝清空内存副本＋令牌失效，下一轮装配报 `CONNECTOR_AUTHORIZATION_MISSING`。
- 官方边界：仅用官方公开 `add_mcp`/`remove_mcp`/`StdioMCPConfig`（command 替换为启动器属公开配置面），不 monkeypatch、不私改官方 `.mcp` 写入逻辑、不导入私有模块（GUARDRAIL-14）；启动器与 spawn-env 端点为产品自研单一可替换模块族（同 §3.2.2 适配器口径）。
- 退役条件（保留）：间接层通过「stdio 凭证注入后数据根/`.mcp`/日志零明文」红验＋spawn 令牌重放拒负例（内核定向测试已覆盖，真机/浏览器走查待补）后，`CONNECTOR_SECRET_INJECTION_UNSUPPORTED` 退役（移除构造面 fail-closed 兜底，装配适用性判定统一走启动器）；在此之前构造面保持 fail-closed 如实上报。
- 验收 GWT（回指 US-CLI-36/37、需求 §8.5）：Given 声明凭证的 stdio 连接器已授权，When 装配并首轮调用，Then 经启动器 spawn 注入 env 成功调用且 `.mcp`/数据根/日志扫描零凭证明文；Given spawn 令牌已消费或过期，When 重放 spawn-env，Then 拒绝；Given 凭证轮换，When 推送新值，Then 旧令牌失效、stdio 进程重建后取新 env（下一轮生效）；Given 未授权，When 装配，Then 拒 `CONNECTOR_AUTHORIZATION_MISSING` 不静默。

---

## 3.19 消息能力引用与本轮装配（US-CLI-37/39/41/71/98，2026-12-04）

本节契约已实施（代码面与隔离库自检见 实施交接）；不改变 AgentScope 2.0.12、Electron/TS、Python/uv 或现有账号级启用真源。验收真源为 [客户端故事](client.md) 对应 GWT，取证见 能力装配与任务监控调研。

### 3.19.1 引用范围与目录

- `/` 是消息编辑入口，三类为技能、插件、连接器，不是市场导航或账号启停入口。引用只属于该消息对应的官方 `reply_id`；发送前用 `client_message_id` 关联，禁止另造 `run_id`。
- 保留既有合格默认能力集合；显式引用表示本轮必须完成该项装配校验，技能必须加载正文，不表示其他默认能力被禁用。下一条消息不自动带上引用；resume/answer 延续原 `reply_id` 的装配快照，不按当前输入框或当前目录重新选项。
- 目录读面复用安装记录、`capability.json`、`plugin.json`、启用偏好、组织策略和连接器凭证状态，不以市场列表（目前限 100 条）代替本机可用目录。设备级与账号级安装都覆盖；同 ID 按既有设备级优先规则取实体并校验记录与目录一致。
- 新增只读 `GET /v1/capabilities/references?owner_type=draft|session&owner_id=…&space_id=…`：校验 owner/空间归属，返回安全候选 `capability_id/kind/display_name/summary/icon_key/version/origin/publisher?/selectable/unavailable_code?`；技能或组件运行名、磁盘路径、命令、URL 凭证与密钥不交 renderer。搜索和分类可在该安全目录内完成，不触发 MCP 业务调用。
- 已安装但停用、缺授权、组件冲突的候选只读置灰并解释；未安装不作为候选，策略外不暴露。选中后到发送/起轮前均须重验；任何显式引用失效时阻止该次执行并保留草稿，不静默丢项继续回答。不影响普通目录读取、无关会话或内核启动。

### 3.19.2 消息数据与编辑边界

| 落点 | 目标契约 |
|---|---|
| send/edit-and-resend 的 `payload.content_parts` | 可选有序数组：文本项 `{type:"text",text}`；引用项 `{type:"capability",capability_id,kind}`，kind 仅 skill/plugin/connector；不接收客户端提供的路径、工具 schema、密钥或执行命令。未带此字段的普通文本消息不变。 |
| `payload.text` | 保留既有正文通道；带 `content_parts` 时必须等于其全部文本项按原顺序拼接的正文，引用名称不混进正文真源；空白正文不能仅靠标签发送。内核按已解析名称生成模型侧可读引用提示，不能用这个提示替代真实装配。 |
| `business_chat_dispatch.payload_json/payload_digest` | 有序 parts 与引用身份参与现有幂等摘要；同键异引用冲突。接受前校验结果和失败理由不得丢失；unknown 保留原命令只对账。 |
| 官方用户 `Msg.metadata` | 沿用 `client_message_id`，加入安全 `content_parts` 与内核生成的 `capability_references` 展示快照（ID、类型、发送时名称、图标键、版本、组件引用关系）。只作为历史展示/追溯，不把历史 metadata 当成下一轮授权。 |
| renderer 草稿 | 在现有 ChatWorkspace/useActiveChat 所有者内保存正文、parts、选中附件及发送状态；按账号＋owner 隔离，不新增消息 store。Sender 的词槽配置只用于初始化，变化回调取值，不把每次 onChange 返回数组重新灌回 slotConfig 导致重建光标。 |

发送确认受理后只清理原 owner 的对应草稿；明确失败完整保留；unknown 锁定原发送意图供核对，禁止自动换键重试。会话切换不把标签带到另一会话；退出/切账号清内存草稿，未发送内容不新增磁盘持久化。历史展示与最新用户消息编辑均恢复 parts；编辑确认仍走既有截断重发锁与新幂等键，不在 renderer 乐观截断。

### 3.19.3 官方装配与执行证据

- **技能**：经公开 `LocalSkillLoader.list_skills()` / `LocalWorkspace.list_skills()` 取得真实 `Skill` 与 Markdown，按能力 ID 关联，校验后装入该 Agent 实例的官方 Toolkit。显式引用在首次模型推理前实际读取正文，经公开中间件上下文面交给模型，记录「已加载」；只是列出名称/描述不算加载。只读加载不执行技能脚本，技能后续动作仍为普通工具调用。恢复原轮重用固定版本与加载证据，不能改用同名新内容。
- **插件**：复用 `PluginInstaller` 安装登记和 `plugin.json` 的 skills/connectors 组件声明、兼容版本与链接映射；组件实体仍从固定目录解析，不直接运行插件任意入口脚本。插件本体及所需组件分别通过安装、启用、策略、凭证门；共享组件按 ID＋解析版本去重，并保留父插件引用边。零可装配组件、缺件或冲突必须可解释，不把插件误报成「未安装技能」。安装/卸载/账号启停的现有三类识别缺口须在同一能力域内补通，不再把插件 ID 从启用缓存误删。
- **连接器**：复用唯一 `ConnectorDirectory` → 官方 MCPClient → `ConnectorRuntime` 凭证注入；以真实 `list_tools` 与本轮 Toolkit schema 验证装配结果，不以 `add_mcp` 返回或进程启动即宣称工具可用。保留 http 运行时头与 stdio 一次性 spawn-env，不另建凭证路径。连接/工具发现失败显式报告，不自动调用业务工具测试「已使用」。
- **实例隔离**：每个官方 Agent 实例的能力输入固定为本轮快照；用户引用不修改工作区/会话/账号的持久启停设置。续接时按 `reply_id` 回读原快照；当前凭证撤销、组织禁用及安全硬拒仍即时阻止新执行。不能通过全局 `add/remove` 的临时来回切换实现本轮引用。装配快照应含版本/摘要及工具到能力的映射；正在运行的实体更新/卸载必须避免让快照悄悄指向新版本，无法保留原实体时明确失败。
- **同名**：展示名不是身份。官方 Toolkit 对同名 Skill 有后者覆盖行为，产品必须在进入 Toolkit 前确定唯一运行名并保存 `capability_id → 运行名` 映射（Skill 为公开 dataclass，可按其字段构造实例副本，不改安装文件）；不得依赖目录扫描顺序选择。同一连接器使用能力 ID 作为 MCP 名，保留工具真实命名映射，不能只按末尾工具名归因。
- **实际调用证据**：`TOOL_CALL_START` 是模型生成请求，不是执行；`TOOL_RESULT_START` 在拒绝/参数错误路径也存在，仍不能单独证明执行。内部工具以官方 `on_acting` 进入真实工具执行链的持久记录为准，结果结合同 `tool_call_id` 的 ToolResponse/ToolResultBlock；拒绝留为「已拒绝，未执行」。外部执行须匹配已提交调用和已校验回投，不能以请求到达冒充远端成功。
- 技能「已加载」与工具「已调用」是不同事实；插件显示已使用组件及其真实调用，不生成虚假的插件函数调用。已装配未使用是合法终态。所有真实执行保持原审批、计费和路径策略；严禁通过直接 `Toolkit.call_tool` 绕过普通工具权限检查。

能力域新增错误码：`CAPABILITY_REFERENCE_INVALID`（parts/类型/身份非法，422）、`CAPABILITY_REFERENCE_UNAVAILABLE`（停用、零组件、组件缺件/冲突或发送后状态变化，409，安全 detail 指明引用与原因）、`CAPABILITY_ASSEMBLY_FAILED`（本轮目录解析/工具发现/技能加载失败，执行前阻断并记录失败项）。未安装、策略拒绝、连接器缺授权复用已有 `CAPABILITY_NOT_INSTALLED`、`CAPABILITY_POLICY_DENIED`、`CONNECTOR_AUTHORIZATION_MISSING` 等码，不输出原始异常、目录或凭证值。

# 4. 专家与专家团实时同步

> 元信息：角色=域设计·专家域｜状态=基线 v2 起草（重写基线 `07`：制品+加密+设备绑定许可模型废止，改为 API 实时同步模型）｜更新=2026-11-18
> 上游：design README §2（REQ-EXPERT↔US 索引）、本文 §3（绑定能力安装共用流程）、glossary.md A.2.1（主 Agent/Leader/委派档案）
> 硬约束（用户原文）：专家/专家团定义通过 API 实时拉取；安装时只写入基本 schema 与绑定关系；只安装其绑定的技能、连接器、插件；需授权的连接器与插件在安装时自动检测。

---

## 4.1 形态定位（相对基线 `07` 的重定义）

| 维度 | 基线 v1.1（废止） | 基线 v2 |
|---|---|---|
| 专家定义载体 | zip 自包含制品（加密载荷） | **云端定义，经 API 实时拉取** |
| 本地留存 | 制品解包 + 技能明文 + 人设加密卷 | **仅基本 schema 与绑定关系** |
| 资产保护 | 分发加密 + 设备绑定许可租约 | 人设等正文**不落盘**（内存态）；API 鉴权与频控；保护边界诚实披露（§4.8） |
| 安装动作 | 下载/验签/解密/解包 | 下发 schema+绑定 → 按绑定装能力（§3.3） |

## 4.2 本地基本 schema（逐字段）

落盘位置：账号级本地库 `business_expert_install`（DDL 见 §2.7.2）。

| 字段 | 含义 | 类型 | 来源 |
|---|---|---|---|
| `expert_id` | 专家标识（short_id，12 字符） | varchar(12) | 云端 |
| `name` / `icon_url` / `summary` | 展示名/图标/一句话简介 | text | 云端 |
| `definition_version` | 定义版本（单调递增） | integer | 云端 |
| `definition_hash` | 定义内容摘要（变更检测） | char(64) | 云端 |
| `bindings` | 绑定清单：`[{kind: skill/connector/plugin, capability_id, compat_range}]` | JSON（SQLite TEXT） | 云端 |
| `permissions` | 权限声明（文件范围/网络域/命令/凭证引用，闭集） | JSON（SQLite TEXT） | 云端 |
| `authorization_requirements` | 需授权项：`[{capability_id, auth_kind: oauth/api_key/…, key_ref 约定}]` | JSON（SQLite TEXT） | 云端 |
| `team_summary` | 若为专家团：成员 expert_id 列表与角色提示（正文不落盘） | JSON（SQLite TEXT） | 云端 |
| `status` | 安装态 `installed/enabled/disabled/pending_authorization/broken` | 枚举 | 本地 |
| `installed_at` / `updated_at` | 时间戳 | UTC ISO8601 TEXT | 本地 |

**不落盘、只在运行时经 API 获取**：人设正文（system prompt）、指令与示例（few-shot）、团队委派规则正文、评估与运营元数据。

**内存生命周期**：会话装配时按需拉取 → 解析注入本轮 `Agent.system_prompt`（经官方 `on_system_prompt` 中间件）→ 会话存续期间驻留内存（TTL 10 分钟无使用即释放，重新使用再拉取）→ 会话结束即释放。约束：不写日志、不写磁盘、不进诊断事件（脱敏红线）；进程内存防护依赖 OS 进程隔离（§4.8 边界如实披露）。

## 4.3 「实时」机制

| 项 | 设计 |
|---|---|
| 拉取时机 | ① 选用专家时拉 `GET /api/v1/experts/{id}/detail`：仅当前进程仍持有有效、同版本内存正文时可带 `If-None-Match`；只有磁盘 hash/schema 或内存已过期/释放时必须无条件请求 200；② 每轮前距上次校验 >60s 发批量版本探测（§4.9），变化则重拉；③ SSE 失效推送是 P1 优化 |
| 缓存策略 | 人设正文**只放内存**（TTL 同上），永不落盘；schema 落盘但每次安装/校验时以云端为准刷新；ETag/`definition_version` 双保险 |
| 拉取失败 | **明确报错不降级**：`EXPERT_SYNC_FAILED`（区分网络失败/鉴权失败/不存在/版本冲突），会话不启动该专家；与「离线不执行」一致（REQ-QUALITY-03）。禁止使用过期人设静默继续 |

收到 304 但内存正文缺失时，必须去掉条件头无条件重取一次；仍未取得 200 正文或请求失败则 `EXPERT_SYNC_FAILED`，不能拿 schema/hash 编造正文。验收覆盖首次启动仅磁盘 hash、TTL 释放、304 后内存丢失、无条件重取失败；扫描确认正文不落盘。展示字段实际存于 §2.7.2 `business_expert_install.name/icon_url/summary`，其余 JSON 对应 `*_json` 列，不依赖未登记的缓存表。

## 4.4 云端定义变更的对账

| 变更 | 本地行为 | 生效时机 |
|---|---|---|
| 人设改版（definition_version ↑） | 会话内提示「专家定义已更新」+ 桌面通知 | **下一轮生效**（在途回复不中断） |
| 绑定新增（新 skill/connector） | 检测未安装 → **市场能力自动补装**（默认开，可在设置关闭；关闭或自定义能力则提示手动安装）；补装完成前该能力调用按「未安装」拒绝（REQ-CAPABILITY-05） | 补装完成后的下一轮 |
| 绑定移除 | 本地对应能力**不自动卸载**（可能被其他专家/插件共享），仅从该专家装配清单移除 | 下一轮 |
| 授权要求新增 | 进入待授权状态并引导（§4.6） | 授权完成即生效 |
| 专家下架 | 云端标记下架 → 本地提示；已安装者可继续使用当前版本（无新更新）；purge 引导 | 提示即达 |

## 4.5 专家团

- **成员展开**：team_summary 中成员 expert_id 列表 → 逐个解析其 bindings；**绑定去重**：跨成员同 capability_id 取并集，版本区间取交集与云端指定版本策略（云端下发即已去重的规范清单，本地不再二次合并）。
- **Leader 来源**：**发起会话的主 Agent 担任 Leader**（glossary.md）；平台提供预置**委派档案**（delegation_profile：委派策略提示词；旧方案「内置委派角色」的归宿，旧词归一关系见 glossary.md A.4），安装专家团时默认装配、用户可关闭。不再存在独立的内置委派角色 Agent。
- 运行时需求：委派事件含成员标识与任务摘要；成员能力边界独立（越权拒并留痕）；成员独立上下文并行不串（负例）；Leader 只读成员汇报（结论/证据/未决固定结构）；任一成员失败不阻断他人、Leader 可重派或降级；全链路按 `reply_id` 归因，任务面板可查每个子任务状态/耗时/消耗积分；每轮预检兜底（团队预算 P2）。

## 4.6 授权检测（与 本文 §3 共用逻辑）

```
安装/变更时：扫描 authorization_requirements
  → 每项生成授权状态：missing（无凭证）/ configured（钥匙串有 key_ref 且校验通过）/ invalid（凭证过期、失效或校验失败）
  → missing/invalid → 安装完成即引导授权（界面步骤条）
用户跳过授权：专家照常安装与启用（status 不阻塞）
  → 会话中调用该连接器/插件：明确报错 CONNECTOR_AUTHORIZATION_MISSING（不静默降级、不跳过）
  → 专家详情与选择器标「缺授权」徽标
```

## 4.7 卸载与共享能力保留

默认卸载=将 `business_expert_install.status` 置 `disabled`，保留展示 schema/绑定与会话，立即释放内存正文并撤销装配；不删除安装记录。只有用户二次确认 purge 才删除该记录及相应官方 AgentRecord（经官方 API），释放其引用；历史会话按明确删除选项处理。绑定能力一律保留，孤儿仍需用户主动确认清理（§3.9）。

## 4.8 基线 `07` 逐项判定与资产保护边界（诚实披露）

| 基线项 | 判定 | 说明 |
|---|---|---|
| zip 制品规范（专家分发） | **废止** | 专家定义走 API；**插件制品 zip 规范保留**（§3.3，仅插件/技能/连接器市场分发用） |
| 加密载荷（XChaCha20 分块、密文条目） | **废止** | 无本地制品即无加密对象；人设不落盘优于加密落盘 |
| 设备绑定许可（license/wrappedKey/X25519 设备密钥对） | **废止** | 资格与授权由云端账号+组织策略承载；API 鉴权（会话令牌）+ 频控替代 |
| 本地人设加密卷表（旧方案遗留表名，不沿用） | **废止**（随制品加密模型一并作废） | 人设内存态 |
| 许可水印（canary 注入） | **可选保留 → P2** | 新模型下可改为 API 响应级水印，非 MVP |
| 打包/验签流水线（专家部分） | **废止**；插件上架流水线保留 | 管理端能力审核保留用于插件/技能/连接器 |
| 历史基线 `07` 的防提取天花板清单 | **保留口径、更新事实** | 见下 |
| 专家团运行时 TR-1~8 | 保留（P1） | §4.5 |

**新模型下资产保护的边界（对外文案口径）**：
> 「专家的人设与指令存储在云端并在会话中实时下发，**不在本地磁盘留存**；本地仅保存名称、图标、绑定关系等基本信息。由于专家需在会话中运行，具备技术能力的用户仍可能从本机进程内存或模型请求中截获其内容，平台不对此做不可提取承诺。对商业价值最高的逻辑，建议以云端服务（工具/API）方式提供。」

禁止表述：「绝对安全」「无法提取」「加密不可破解」。防提取天花板的「防不了」清单（进程内存 dump、请求体截获、对话诱导复述、截屏）继续有效并写入帮助文档。

## 4.9 API 契约

| 方法 | 路径 | 请求/响应要点 |
|---|---|---|
| GET | `/api/v1/experts` | 市场列表（元数据分页，鉴权可选） |
| GET | `/api/v1/experts/{id}/schema` | 基本 schema（§4.2 字段；可缓存，带 `definition_version`） |
| GET | `/api/v1/experts/{id}/detail` | schema + 人设正文 + 委派规则正文；**必须鉴权**（会话令牌）+ `Cache-Control: no-store` + 频控（单账号 60 次/分钟【示例】）；支持 `If-None-Match` |
| GET | `/api/v1/experts/{id}/bindings` | 规范化绑定清单（已去重，含兼容区间与补装提示标记） |
| POST | `/api/v1/experts/version-check` | 批量：`[{expert_id, definition_version}]` → `[{expert_id, changed, latest_version}]`（轮前轻校验用，廉价） |
| POST/GET/PUT | `/api/v1/admin/experts`（建草稿/列表）、`GET /api/v1/admin/experts/{id}`（**管理面详情，2026-11-20 底座整改 T01 登记**：完整定义含人设/绑定/团队配置正文与版本历史摘要，operator 鉴权＋`Cache-Control: no-store`；console 编辑目标 ID 来自该读取，列表保持摘要职责——F36）、`PUT /api/v1/admin/experts/{id}/definitions`（新 definition_version 草稿）、`POST /api/v1/admin/experts/{id}/versions/{v}/publish`、`POST /api/v1/admin/experts/{id}/retire`、`POST /api/v1/admin/experts/import-preview` / `import`（旧定义转换导入，REQ-MIGRATION-04） | 管理面（operator 鉴权＋写审计；2026-11-20 阶段 3 Q-1 裁定登记）。retire=下架：列表不可见、已安装者无新更新（§4.4 表）；同 definition_version 重复发布拒绝（`uq_expert_version` 版本不可变）；导入预览分别返回展示摘要与完整转换定义，确认导入使用完整定义，不从摘要回造原文（2026-11-20 底座整改 T01 登记） |

错误码：`EXPERT_SYNC_FAILED`（网络/服务不可用，附原因分类）、`EXPERT_NOT_FOUND`、`EXPERT_NOT_PURCHASEABLE`（套餐/策略外）、`EXPERT_DEFINITION_CONFLICT`（本地版本高于云端，服务端数据异常）、`EXPERT_RATE_LIMITED`（detail 频控超限；2026-11-20 阶段 3 裁定登记）。响应不含评估集与运营元数据。资产分层口径：制品签名私钥、渠道密钥、评估集与基准答案、内部风控规则与水印映射=**A 级（留云端永不下发）**；许可签发体系已废止，不作为现行密钥类型。公开四维价格与参考结构单价按 §5.7 下发，不属 A 类内部机密；人设正文仅经鉴权接口内存态下发；manifest/图标/许可文本可明文下发。

**EXPERT_NOT_PURCHASEABLE 契约位（2026-11-20 阶段 3 Q-11 裁定登记）**：MVP 已发布专家对登录账号均可用（无套餐门控面），该码保留契约位、不在本阶段实现判定；US-PLT-04 对应 GWT 以「未发布→`EXPERT_NOT_FOUND`」负例替代验证；后续引入门控时再落判定源（专家↔套餐/策略关联数据模型与专家自由定价均为 P2 演进位）。

**内核本地端点（专家域；2026-11-23 阶段 5 Q-2 裁定登记——D-3 闭环；命名空间与登记格式见 §3.18 引言）**：

| 方法 | 路径 | 语义 |
|---|---|---|
| GET | `/v1/experts` | 本地安装清单（`business_expert_install` 视图：id/definition_version/授权三态） |
| POST | `/v1/experts/{id}/install` | 安装：拉取 detail（内存正文，§4.3）→schema+绑定落 `business_expert_install`→绑定补装（复用 §3.3 安装器）→授权三态检测（§4.6） |
| POST | `/v1/experts/{id}/uninstall` · `/purge` | 卸载（§4.7：disabled 留 schema/绑定）/purge 二次确认后删记录（界面确认，内核校验） |
| POST | `/v1/experts/version-check` | 批量轻校验（>60s 窗口）：读本地安装版本比对云端 `POST /api/v1/experts/version-check`，返回变更清单（§4.4 对账） |

## 4.10 场景期望结果表（六场景）

| # | 场景 | 期望结果 |
|---|---|---|
| SCENARIO-01 | 首次安装专家 E（绑定 s1、c1、插件 P1） | schema+绑定落本地；s1/c1/P1 按 §3.3 装（未装补装/已装跳过）；c1 需 OAuth → 安装完成进入授权引导；安装记录 `installed` |
| SCENARIO-02 | 云端改人设（definition_version ↑） | 会话内提示+桌面通知；下一轮装配拉取新 detail；本地磁盘无人设文件（断言） |
| SCENARIO-03 | 云端新增绑定 s2 | 检测未装 → 自动补装（市场能力，默认开）；补装完成前调用 s2 返回 `CAPABILITY_NOT_INSTALLED`；完成后下一轮可用 |
| SCENARIO-04 | 需授权连接器 c1 未授权即会话 | 专家可选、会话可开；调用 c1 报 `CONNECTOR_AUTHORIZATION_MISSING`；界面「缺授权」徽标；补授权后当轮即恢复 |
| SCENARIO-05 | 断网时启动专家会话 | detail 拉取失败 → `EXPERT_SYNC_FAILED` 明确报错，会话不启动；不使用过期缓存人设 |
| SCENARIO-06 | 卸载专家 E | 安装记录 disabled、schema/绑定保留、内存释放；s1/c1/P1 保留；purge 二次确认后才删记录并释放引用 |

## 4.11 验收判据（对应 REQ-EXPERT）

| 需求 | 判据 |
|---|---|
| REQ-EXPERT-01 | SCENARIO-01 通过；安装失败不得留下可启用半记录，已提交共享能力按 §3.9 保留；策略外专家被拒（云端+内核双层） |
| REQ-EXPERT-02 | SCENARIO-04 通过；越权调用拒绝且审计可见 |
| REQ-EXPERT-04 | SCENARIO-02/03/05 通过；磁盘扫描断言无人设正文（含临时文件与日志）；304 复用与版本变更重拉各有用例 |
| REQ-EXPERT-05 | SCENARIO-06 通过；共享能力保留（引用计数负例） |
| REQ-EXPERT-03 | 委派事件含成员标识与 reply_id 归因；成员并行上下文隔离负例（P1 验收） |

---

# 5. 积分计费

> 元信息：角色=域设计·套餐与积分｜状态=已批准，商业化域重构 v3｜更新=2026-11-25
> 上游：design README §2（REQ-BILLING↔US 索引）、本文 §6（自研网关边界）｜下游：§2.7（DDL 唯一落点）、workspace（计费主体解析）、§9.8（档位系数唯一落点）
> 本文不含最终定价数值：四维价格与参考结构单价为商业决策（DECISION-29），数值用标注「示例」的占位演示口径，填入即可运行。

---

## 5.1 设计目标与不变量

| # | 目标 | 不变量 |
|---|---|---|
| B-1 | 用户可预期 | 轮前预估，运行中标实际/估算；结束展示用户实扣、平台承担与余额，未知用量不冒充精确值 |
| B-2 | 账实一致 | 任意时刻 `Σ流水 = 余额`；冲正只追加不改历史 |
| B-3 | 成本可消化 | 用户价格与供应商成本价双轨维护；新价格只影响后续调用，历史账单不变 |
| B-4 | 个人/组织分账 | 双主体物理分账，互不侵占 |
| B-5 | 拦截在服务端 | 云端预检、网关每调用/重试与内核每工具前守卫，前端仅展示 |
| B-6 | 并发安全 | 同主体并发扣减不超扣不双扣 |

## 5.2 积分单位、锚定与用户口径参考价

### 5.2.1 单位与锚定

- **1 积分 = ¥0.01（100 积分 = 1 元）【示例锚定，基线 D-07 确认】**；不支持积分→法币逆向兑换（2026-11-07 用户裁定：**购买后不允许退费退款**，原「退款按未使用部分实付金额」口径废止）。
- 展示层整数积分向上取整；账本 `DECIMAL(20,4)` 四位小数（`ceil4` = 向上保留 4 位）；币种人民币，海外支付按订单汇率快照折算。

### 5.2.2 用户口径「参考结构单价」（全平台唯一口径）

**定义**：用户可见的参考结构单价是一个**绝对展示价**——

```
基准结构：输入:输出 = 3:1（按千 token），缓存命中 0%，思考关闭
参考结构单价 = (3 × input_credits_per_ktok + output_credits_per_ktok) ÷ 4
```

- 参考结构单价由 `business_model_price` 当轮生效四维价计算，单位积分/千 token。
- 不指定基准模型，不计算相对倍率；`pricing.base_model_id` 配置键删除。
- 参考价必须能一眼比较，同时**不与四维计价矛盾**：详情展示输入/输出/缓存读/缓存写四维单价与已有分时规则。
- **唯一真源**：参考价由 `business_model_price` 计算，仅用于展示；预检、守卫与结算仍按四维价、最低费与分时规则。
- 套餐/组织差异**不进参考价**：差异走套餐规则（§5.3），参考价对所有用户同一口径。

### 5.2.3 参考价与实际消耗的偏差解释（模型偏好页详情）

参考价反映固定 3:1 结构下的绝对价；实际消耗取决于真实 token 结构：

| 实际情形 | 偏差方向 | 解释口径 |
|---|---|---|
| 缓存命中率高 | 实际低于参考价粗估 | 命中部分按缓存读单价（约为输入单价 0.1×【示例】） |
| 思考 token 占输出比高 | 实际高于参考价粗估 | 思考计入输出 token（厂商计费口径），参考价按思考关闭的结构计算 |
| 长上下文 | 输入侧占比高于 3:1 | 实际更接近输入单价主导 |
| 调用落在折扣时段（REQ-BILLING-11） | 实际低于参考价粗估 | 分时规则按调用时刻生效；详情展示各时段价 |

模型偏好页详情承载上述偏差解释，并保留输入/输出/缓存读/缓存写四维单价；预算说明只解释预估与实际结算差异，不提供精算器入口，套餐页不设价格表。

## 5.3 套餐当前配置、快照与个人/组织差异

**实体与不变量**：`business_plan` 保存当前可编辑商品配置；`business_plan_snapshot` 保存下单、续费、升级或体验发放时锁定的不可变权益；`business_subscription` 是计费主体与快照的订购关系；`business_order` 与 `business_credit_lot` 通过 `plan_snapshot_id` 归因。运营编辑套餐只影响新订单与后续续费，当前周期、已发放批次和历史账单不变。

| 差异轴 | 个人 | 组织 | 体验 |
|---|---|---|---|
| 计费主体 | 账号 | 组织（可再分成员额度） | 账号 |
| 席位 | 无 | 固定为套餐要素；不同席位做成不同套餐 | 无 |
| 商品字段 | 名称、价格、周期、积分、赠送、有效期、上下架 | 同个人，另含固定席位 | 仅积分、有效期与上下架 |
| 积分有效期 | 按批次配置；一次性充值包 12 个月 | 按套餐配置，合同约定走线下 | 按体验套餐配置 |
| 赠送策略 | 活动赠送 | 首购/续费赠送 | 不配置赠送 |
| 思考档位/窗口上限 | 不限制（D-13） | 预留位不启用（D-13） | 不限制（D-13） |
| 模型权限 | 模型上架状态与就绪检查 | 模型上架状态、就绪检查与组织策略收窄 | 同个人 |
| 并发上限 | 平台默认 2 | 套餐快照席位为基础值，组织策略只可收窄 | 平台默认 2 |
| 耗尽边界 | 余额归零即停止新调用/工具 | 组织余额或成员月度额度任一归零即停止 | 同个人 |
| 退款 / 发票 | 不支持退款；电子普票 | 产品面不支持退款，合同约定走线下；专票 | 不适用 |

规则求值顺序为 `platform_default → plan_snapshot.seat_count（仅组织） → organization_policy → member_quota`，冲突时更严格者胜；套餐不再承载模型白名单或并发限额键值。求值结果带 `rules_version` 快照下发预检，内核不自行合并规则。组织策略仅作用于组织计费主体；能力白名单与自定义能力禁用为成员账号全域治理规则。

**组织策略配置面**：`GET/PUT /api/v1/organizations/{id}/policy`（owner/admin；受理 `allowed_capability_ids/allowed_model_ids/custom_capability_disabled/max_concurrent_runs`；`max_effort_level/max_window_ratio` 为 D-13 预留位，不受理、界面不展示）。变更递增 `rules_version`，下一轮新快照生效，在途轮不热更；审计前后值，无效载荷拒 `ORG_POLICY_INVALID`。member 不可读本端点，成员可见授权模型集经 `GET /api/v1/me/organization` 摘要下发。

**套餐管理面（operator 鉴权＋写审计）**：`GET/POST /api/v1/admin/plans` 返回与创建当前商品配置，`code` 由服务端自动生成；`PATCH /api/v1/admin/plans/{id}` 必须携带 `expected_config_version`，不一致返回 409 `PLAN_CONFIG_CHANGED`。创建与编辑严格拒绝 `versions/version/limits/limit_key/seats/plan_version_id` 等旧字段；`audience` 创建后不可修改；已有订单或订阅引用的套餐不可修改 `billing_cycle`，未售套餐可改。状态仅 `active/disabled`，新建默认下架；删除版本创建、发布、退役与限额接口。`GET /api/v1/admin/trial-metrics` 的 `active_lots` 仅统计 `status='active'`、`remaining>0` 且未过期的体验批次。公开面 `GET /api/v1/public/plans` 平铺返回 `plan_id/config_version` 与当前商品要素，不返回 `plan_version_id` 或 `versions`。

**体验套餐**：`audience='trial'` 的当前套餐仅配置积分、有效期与在售状态；同一时间只允许一个在售体验套餐。新账号注册后在同事务内锁定当前在售体验套餐并生成快照，创建 `source='trial'` 积分批次与订阅；无在售体验套餐时不发放、不报错。净库不写入体验套餐，运营创建并上架后才发生注册发放。每账号每生命周期仅发放一次。

**订阅读取与退订面**：`GET /api/v1/organizations/{id}/subscription` 与 `GET /api/v1/me/subscription` 返回当前订阅的 `plan_snapshot_id/plan_id/code/name/credits_included/bonus_credits/validity_days/seat_count/currency`、快照价格与周期、自动续费和到期时间；组织响应保留 `seats` 作为 `seat_count` 的展示别名。`PATCH .../subscription/auto-renew` 仅允许周期套餐，且订阅 `owner_type` 必须与快照受众一致，否则返回 409 `ORDER_INVALID_STATE`；`POST .../subscription/cancel` 保留权益至 `period_end` 后置 `canceled`，不退款。存在 canceled 行返回最新行；无任何订阅行分别返回 `ORG_SUBSCRIPTION_NOT_FOUND` 或 `SUBSCRIPTION_NOT_FOUND`。套餐下架后的自动续费每个订阅周期只记录一次阻止通知并递增一次 revision，重复扫描或关闭自动续费不再重复。

**订阅生命周期**：`monthly/yearly` 适用升级、续费与退订；`one_time` 购买即批次，无订阅变更；体验套餐不自动续费，转正式时结束体验订阅并保留旧批次。`active → past_due → active` 或 `active/past_due → canceled`；`past_due` 仅表示已付费周期内扣款失败重试中，到期即停，无权益宽限期。到期前 3 天开始重试至多 3 次、每日一次并催缴；已购积分批次按自身有效期独立计算。

- **升级**：新订单快照价格与当前订阅快照价格计算差价，`差价 = (新快照价 − 旧快照价) × 剩余天数 / 周期总天数`。下单预览不锁定金额，支付回调时点按既有 M-8 口径复算；不一致进入 `payment_conflict` 人工处置。回调成功后原子切换订阅快照、延长周期并发放新批次，旧批次不回收。
- **续费**：手动与自动续费均使用下单时的当前在售套餐生成新快照；回调成功后切换订阅快照并顺延周期。套餐下架阻止新首购、升级与手动/自动续费，当前已付费周期不变。
- **降级**：不提供降级变更入口；关闭自动续费或退订，当前周期结束后重新购买所需套餐，无差价退补。
- **组织开通**：无组织归属的已验证账号可选择固定席位的 organization 套餐首购；订单主体为账号，套餐快照受众为 organization。回调同事务创建组织、owner 成员关系、组织订阅与首购批次，席位即时生效。到期未续进入无套餐 0 席位存续态，重新购买只恢复订阅与席位，不重建组织。
- **体验转正式**：在主体行锁内结束体验订阅，再创建正式订阅与新批次；旧体验批次不收回。
- **并发与幂等**：active/past_due 均占 `uq_subscription_active`；订单保存目标订阅与预期 revision。回调锁主体、订阅与订单，重复回调仅履约一次；已收款但资格或 revision 失效的订单进入 `payment_conflict`，不静默丢款、不自动退款。

**正向积分调整口径**：对账确认的重复/错误扣减按 `entry_type='adjust'` 追加正向流水，并生成 `source='compensation'` 新批次；不改历史流水、不启用退款/reverse（§5.5.3）。

## 5.4 计价模型：三张表 + 一个公式 + 维度全覆盖

### 5.4.1 三张表（DDL 见 §2.7.1）

| 表 | 用途 |
|---|---|
| `business_provider_price` | 供应商成本（按供应商/模型/币种/生效区间，仅供成本与毛利核算；候选渠道缺生效成本价不得路由） |
| `business_model_price` | 平台售价：四维单价（输入/输出/缓存读/缓存写，积分/千 token）+ 最低计费 + `rate_version` + 生效区间 |
| `business_billing_item` | 非 token 计费项（统一折点：联网搜索、按次计费模型、工具调用若计费） |

### 5.4.2 计价公式（单轮结算批次）

**前置步骤：时段规则匹配（REQ-BILLING-11）**——对结算批次内每次模型调用：

```
t = business_gateway_call_record.created_at（调用发生时刻，UTC）
规则 = business_model_time_band 中「model_id 匹配 + rate_version 生效 + weekdays 含 t 星期 +
       t 时刻落在 [band_start, band_end)（跨零点时段按环绕区间判定）」的规则
       （多条命中取 生效区间最新、multiplier 更小 者；无命中 → 用基础价）
单价 =
  pricing_mode='multiplier' → 基础四维单价 × multiplier
  pricing_mode='absolute'   → 规则自带四维单价
```

一轮内多次模型调用**各自匹配各自时刻的时段**（23:30 发起、00:10 返回的两段调用分属两个时段，分算后合并同一结算批次）；预检（轮前）按当前时刻所在时段的价格估算。

```
# 厂商口径归一（cache_in_prompt_tokens=true 的厂商先扣减，防双计）
input_billable = input_tokens − cache_read_tokens   #=true 时
input_billable = input_tokens                       #=false 时

raw_i = input_billable/1000 × input_price + output_tokens/1000 × output_price
      + cache_read_tokens/1000 × cache_read_price + cache_write_tokens/1000 × cache_write_price
      + Σ(已确认非 token 项 × 快照单价)       # 未取整；思考已在输出中，不重复相加
cumulative_due_k = ceil4(max(Σ raw_i（本轮已确认且可收费的调用/项）, round_min_charge))
increment_k = cumulative_due_k - previous_cumulative_due
user_charge_k = min(increment_k, 有效批次余额, 成员月度剩余额度（个人忽略）)
platform_tail_k = increment_k - user_charge_k
# 有可计费用量时 round_min_charge 取本轮已计费模型最低费的最大值，否则为 0；按轮累计取整避免逐调用重复收费。
```

用量字段面（唯一登记，2026-11-28 中继链路重设计）：缓存读按 `prompt_tokens_details.cached_tokens → prompt_cache_hit_tokens → cache_read_input_tokens` 顺序取第一个命中字段；缓存写按 `cache_write_tokens → completion_tokens_details.cached_creation_tokens → cache_creation_input_tokens`；输入 `prompt_tokens → input_tokens`；输出 `completion_tokens → output_tokens`；`completion_tokens_details.reasoning_tokens` 仅运营参考不入账。输入不可识别记 `unknown`，不扣用户、平台承担并告警。归一实现全链路唯一（`UsageNormalizer`），流中观测、最终结算与 BYOK 路径共用。

取值自当轮快照 `rate_version`（预检返回，结算沿用，事后调价不影响历史）。

### 5.4.3 计费维度全覆盖

| 维度 | 口径 |
|---|---|
| 输入 / 输出 / 缓存读 / 缓存写 | 四维单价；缓存口径按厂商 `cache_in_prompt_tokens` 归一（§5.4.2） |
| 思考 token | **计入输出 token**（厂商计费口径）；官方事件不提供思考 token 数，明细只展示「本轮有/无思考」，**不编造数值**；模型网关调用日志若含 `reasoning_tokens` 仅作运营参考，不进结算 |
| 非 token 项 | `business_billing_item`：联网搜索（按次）、按次计费模型（按次）、其他按需登记；明细单列 |
| 失败/空输出/中断 | 沿用基线 `04` §4.5：上游已产生 token 按实际计（空正文标注 `empty_output=true`）；平台侧错误（装配失败/参数非法/预检拒绝）不计费；中断按已产生 usage 结算并标注原因 |
| 重试 | 平台自动重试的失败尝试 is_billable=false，成功尝试计一次；失败上游成本由平台承担；每次尝试仍受余额/权限/并发守卫 |
| 辅助调用（D-19：计入用户积分） | 压缩、记忆、标题、嵌入、重排、语音转写的收费调用同样必须登记 reply_id/request_id 并经过既有网关，source 分别为 compaction/memory/title/embedding/rerank/asr。收费以网关取得的原生 usage 或已登记按次项为准；内核事件只关联展示，不能按压缩释放量或可篡改 token 差集扣款。后台独立整理先登记自己的轮次。耗尽后这些调用也禁止（本地 Ollama 嵌入当前不支持、留演进位——2026-11-22 阶段 5 Q-7 裁定，原「本地 Ollama 服务收费政策待确认」随之收口；嵌入调用一律经网关按云嵌入计费）。**语音转写（§11.13）的可用计量维度与是否计入积分同样未核证**：转写以音频为单位而非 token，官方事件是否给出可核对用量须实测；在取得可核对口径前不得按估算扣费，也不得把未计量调用显示为已计费。 |
| 最低计费 | `min_charge_credits` 兜底（§5.4.2） |
| 取整 | 账本 `ceil4` 四位小数；**展示层**向上取整到整数积分（仅展示，账本保留精度） |

## 5.5 账本与结算时序

### 5.5.1 账本与轮次载体

- `business_billing_subject` 只存主体状态与串行化版本，不存余额/欠款；余额权威值为有效 `business_credit_lot.remaining` 之和。无预扣、无冻结、无充值抵债路径。
- lot 为唯一可变余额载体：消费/过期/已裁定划拨必须与对应追加流水同事务；remaining 不得负数。refund/reverse 结构保留但不启用，不能以对账为名新增退款业务。账本只准 SELECT/INSERT，触发器拒 UPDATE/DELETE。
- consume 幂等键=`consume:` + SHA-256 十六进制值，散列输入为 `[reply_id,request_id,retry_seq,seq,lot_id]` 的无空白 UTF-8 JSON 数组（ID 为字符串、序号为整数），固定 72 字符，不将两个最长 64 字符 ID 直接拼入 VARCHAR(128)。订单 grant 幂等键=`order_id:lot_kind`；试用 grant 幂等键=`trial:account_id`；管理面过渡套餐代开 grant 幂等键=`transition:{subscription_id}:{lot_kind}`（2026-11-22 阶段 4 T08 登记——§7.4.6 线下代开无订单行，以代开订阅行锚定幂等；kind∈first/bonus）。跨主体划拨以 transfer_group_id 成对登记，账号合并历史不改写。
- 一轮仅一个 `business_settle_batch`：预检成功先建 open（2026-11-29 登记扩列：`execution_state=running`、`state_version=1`、`session_id`、`closing_since`），保存账号/设备/会话/空间/主体、成员版本/月度周期、规则与价格快照；每调用推进 accrued/settled/platform_covered 累计；close 只封账（状态机 open→closing→closed 见 §5.5.2 第 7 条）。一轮 1 批次 + N usage 明细，未产生用量的轮也保留零额生命周期记录。
- `accrued_credits`=确认应计，`settled_credits`=用户实扣，`platform_covered_credits`=因硬边界等由平台承担的应计差额；三者恒等，平台承担不生成用户 consume、不计入成员 used。上游 `upstream_cost/currency` 照实记录（包括平台承担的失败重试），与用户售价积分分离，不伪造成本为零。

### 5.5.2 预检、调用、实时守卫与封账

0. **顶层执行准入与并发默认（2026-11-20 底座整改 T01/T06 登记）**：顶层执行（一次 reply 级运行）只在预检申请时占用一个 `max_concurrent_runs` 名额，同 reply_id 重复不重复占用；释放以云端批次 `execution_state` 为准——转 awaiting_permission/waiting_admission/terminal 即释放（2026-11-29 聊天窗口重设计修订，语义见本条末）；过期轮由恢复任务收敛。内部推理、工具、重试、标题与压缩不占顶层名额，不因并发限额截断已启动任务。有效值按平台默认→套餐→组织策略取更严格者；**初始业务默认值**：个人默认 2（取设计「1–2」上界，避免额外串行化）、组织默认=有效订阅席位数（系数 1，一席一个）；无个人订阅但有有效积分沿用个人默认 2，试用未配置该键继承 2；组织策略缺省继承有效套餐席位/限额，缺有效组织订阅或席位时拒绝组织新执行（`ORG_ENTITLEMENT_NOT_READY`）。null 仅表示继承，0/负数为非法配置（`GATEWAY_PARAM_REJECTED`），不表示无限。以上为随整改计划获准的初始业务方案，不是实测容量结论；不新增系数或调用并发配置面（错误码 `BILLING_CONCURRENCY_LIMIT`，detail 含当前占用与上限）。**执行容量语义（2026-11-29 聊天窗口重设计登记）**：容量按 `execution_state=running` 且未过期（`expires_at>now`）的轮次计数实现——新轮预检插入 `execution_state=running/state_version=1`；running→awaiting_permission/waiting_admission 只改执行状态并递增 `state_version`，财务仍 open；awaiting/waiting→running 在主体锁内重算 running 数，不足时同事务置 waiting_admission 并返回 429＋当前版本；terminal 禁止转回，close 同事务写 terminal/closing/stop_reason/finished_reason/closing_since。容量不是分布式锁、不是财务预占（术语表 A.2.6「执行容量」），崩溃残留随 `expires_at` 过期释放。
1. **登记**：内核提交官方 reply_id、session_id、space_id 与必要运行元数据（预检请求 `PrecheckRequest(reply_id, session_id, space_id, model_id)`，session_id 于 2026-11-29 聊天窗口重设计纳入必填），云端用设备网关令牌+有效登录会话确认 account/device；个人主体只能本人，组织主体从云 `business_organization_space` 解析并校验组织/成员/模型许可。校验通过且主体消费状态为 active 时，在主体锁下插入 open 轮；**同 reply_id 重复预检（2026-11-29 修订）**：先校验 account/device/session/space 归属——closing/closed/stopped/expired 轮直接拒绝、不重开；仍 open 轮只校验归属并返回冻结快照，不查可变目录/价格、不延长 `expires_at`。返回快照而非新票据，不恢复旧准入票据/收据体系。**预检冻结本轮获准模型的完整用户价格集（2026-11-20 底座整改 T05 登记）**：各模型四维价、最低费、缓存口径、价格版本与完整分时规则随快照固化，结算不重读可变规则；每次实际调用按最终选择的实际 model_id 从冻结许可集取该模型的完整定价（换模型/辅助调用不允许沿用他模型价格，也不得一律禁止合法辅助模型）；每个实际尝试按最终选择的渠道冻结供应商成本快照（复用 `business_provider_price` 行：生效区间、币种与每百万 token 四维价），measured 用量按该快照计算 `upstream_cost/upstream_currency`，未知成本保持 NULL 不写零；汇率只在报表展示引用既有汇率表，不改原币成本事实。
3. **实时观测**：供应商流中有 usage 则取其累计值；否则按输入与已收到输出估算 `observed_credits`、标 `estimated`，结束用最终原生 usage 校正，不能承诺逐 token 精确计量。最终原生 usage 未知用 NULL/unknown，不把缺失当 0；客户端事件绝不是收费真源。
4. **统一守卫**：每次新模型调用和工具执行前云端检查；流式观测更新也触发停止判定。`GuardService.requireUsableRound` 与 checkpoint 必须同时要求 `status=open AND execution_state=running AND stop_reason IS NULL AND expires_at>now`——terminal/awaiting_permission/waiting_admission 一律拒绝新调用（2026-11-29 聊天窗口重设计登记）。实时有效余额=`max(0,有效 lot 余额−本主体所有尚未记账调用的在途已观测应计)`，成员有效额度同样扣除该成员本周期全部在途观测（并考虑该轮尚未覆盖的一次最低费）。不扣未来预算，不预占；并发 admitted/streaming 计入云端统一计数，不靠端侧计数。消费结束移除观测与扣款同事务，防双减。不同轮/设备/重试均不能绕过。月边界按调用准入时云端 UTC 月份记录 quota_period，旧调用结算锁旧周期，新调用守卫新周期。
5. **耗尽**：有效余额或有效成员额度任一为 0 即将相关 open 轮标停止并返回 should_stop；内核立即禁止新工具、新模型（包括重试/总结/压缩/标题/记忆）。只允许已经发出的单次模型调用完成；并发时已发出的各次调用各自收尾，绝不放行整个用户请求继续循环。当前工具已执行的副作用不伪回滚，但不调度后续工具。拿不到守卫结果按拒绝新执行处理，充值不能复活已停止的旧轮。
6. **每调用结束记账**：固定锁序为主体→组织成员额度→轮次→调用→lot；锁内检查 accounted_at 与 usage 幂等键。最终原生 usage 归一后按 §5.4.2 累计差额计价，FIFO（expires_at、created_at、id；无期限最后）扣 lot。用户实扣不超过余额/成员剩余额度，差额写平台承担；同事务写 usage、consume、成员 used、批次累计、accounted_at 并清除 observed。失败事务可重放，重复结束不重复扣款。资格撤销只拒新调用，不抹掉撤销前已发送调用的费用快照。
7. **封账**：内核轮结束事件与 outbox 仅报告展示/结束请求；**批次状态机为 `open → closing → closed`（2026-11-20 底座整改 T08 登记）**：结束请求只进入 closing 并拒绝新调用，所有尝试 accounted 或明确 unknown 处理完后才写最终 closed、finished_reason、digest/settled_at，不二次扣减；接口仍直接返回批次资源，消费方必须识别 closing，不得当作已封账。open 租期超时或流断立即阻止新调用，待上游查询/对账确认后以 interrupted/error 封账；无用量则零额。漏报端侧结束不影响网关收费；漏报网关终态必须由持久化调用扫描恢复（恢复覆盖全部 `accounted_at IS NULL` 的待处理状态含 ended；frozen 只阻断新准入、不阻断已发生费用结算）。

### 5.5.3 对账、校正与失败路径

| 情况 | 处置与可验证判据 |
|---|---|
| estimated → 最终 measured | 估算只用于在途守卫/展示，尚未扣用户；最终 usage 覆盖观测，累计差额只入账一次。估算误触停止也不自动重开旧轮 |
| 流断、失败、网关崩溃 | admitted 记录先于发送；按 upstream_request_id 查询/拉取原生 usage；已发生的计费用量按快照确认。未知不虚构 token，不自动重试可能已发送的调用 |
| 最终 usage 持续漏报 | 标 unknown 并告警；不能用客户端事件补造收费，确认无可取 usage 后对该项不扣用户，平台承担相应实际上游成本；后续账单补到仅补成本/平台承担，不向用户补扣、不形成债务 |
| 失败重试 | 平台自动重试的失败尝试 is_billable=false，用户不扣，成本照实；成功尝试按一次实际调用收费。是否可重试仍受实时守卫约束；显式用户重发是新轮 |
| 重复结束/相同 request_id 改归属 | (request_id,retry_seq,seq) 与 accounted_at 防重；冲突报错并审计，绝不覆盖已收费事实 |
| 日志迟到/上游最终值更正 | 保留原始 final_usage 与 usage_revision；未记账可校正，已封账不自动补扣用户。上游已确认 usage 后再修订属对账异常，差额单独归平台/运营人工核查，不静默改历史流水、不启用 refund/reverse |
| 实时与每日 | 提交时断言 lot/流水/成员 used 与批次累计恒等；每日独立核对 Σ流水=Σ批次剩余（含 grant/expire/transfer），平台承担单列不得混入消费 |
| 每小时/每月 | 网关原生 usage 对内核事件（仅展示/归因）与上游账单；漏报、重复、差异 >0.5% 告警并将异常主体 status 置 frozen、version+1，暂停该主体全部新消费（含新建轮和既有轮后续调用），不冻结用户资金；月度收入/用户实扣/平台承担/真实上游成本分别报表 |

**异常主体暂停与恢复**：frozen 仅表示消费准入暂停，余额可查、历史可读，不预占或冻结积分。预检、每次模型/重试和工具前守卫均实时检查主体状态，返回 `BILLING_SUBJECT_SUSPENDED`，不允许换一个 reply_id 绕过。核对差异来源、补齐对账证据后，由获授权平台运营确认恢复 active 并递增 version、记录审计；不因充值或重开客户端自动恢复，已停止轮不复活。已证实重复或错误扣减可按既有 adjust 科目追加正向积分调整，不改原流水、不启用退款/reverse，不追偿平台承担尾差。

**对账管理面（2026-11-20 阶段 3 Q-1 裁定登记；operator 鉴权＋写审计）**：`GET /api/v1/admin/reconcile/daily`、`/hourly`、`/unpaired`（按日期区间查询任务结果与差异清单，字段白名单元数据级）；`GET /api/v1/admin/reconcile/rounds/{reply_id}`（三源明细：网关调用记录×账本流水×调用明细按 reply_id 串联，REQ-QUALITY-06）；`POST /api/v1/admin/billing/subjects/{owner_type}/{owner_id}/reactivate`（frozen 主体恢复确认——既有恢复语义的 HTTP 化：获授权运营确认、version+1、写审计、不因充值自动恢复、已停止轮不复活）；`POST /api/v1/admin/billing/adjustments`（**仅正向**调整，口径=§5.3 Q-6 登记：`entry_type='adjust'`＋新批次 `source='compensation'`，同事务落批次与流水；错误码本节登记：`ADJUSTMENT_INVALID`——非正向或主体不存在的调整拒绝，2026-11-20 阶段 3 裁定登记）；`GET /api/v1/admin/reconcile/monthly`（每月口径报表，2026-11-22 阶段 4 Q-1/Q-5 裁定登记：月份=**UTC 自然月**，与 quota_period/账本周期一致；订单收入按 fulfillment_at 月归集；四列分列=月度订单收入/用户实扣/上游成本/平台承担尾差，与日对账/账本恒等一致；过渡套餐代开（§7.4.6）无订单行、**不入月度订单收入**（线下款、审计可查）；只读、元数据级无正文，REQ-QUALITY-04）。

**对账执行与结果持久化（2026-11-20 底座整改 T01/T09 登记）**：专用 `system_reconcile_run` 保存周期（`job_kind+period_key` 唯一）、扫描游标、执行状态、领取租期与元数据结果；只服务既有每日/每小时对账，不扩成通用调度平台。任务读取置于一致性边界、冻结前在主体锁内复核；按真实 `reply_id → request_id/retry_seq → usage/ledger` 关联，不按「个人账号＋时间窗」猜归属；查询面只读已保存结果、无写副作用；崩溃后按游标续扫、同周期不重复告警；恢复调度进入明确白名单，不为测试放宽为任意任务。迟到 usage 对已终结 unknown 项只补可核对成本/运营证据（追加 usage_revision 与元数据审计），不自动向用户补扣、不改写当时结算事实；对账识别「已处理未知＋后补平台成本」为正常态，不误判为漏扣而冻结主体。

统一锁序适用于消费、批次过期、额度变更、订单发放与组织终态；`SKIP LOCKED` 仅用于任务取工作项，不能用来跳过主体余额锁造成超扣。MySQL 并发与崩溃路径须实现后测试，本文未声称已实测。

## 5.6 预估、拦截与在途耗尽

- **预估公式（只作提示，不预占）**：`est_input=min(有效窗口,系统+工具+历史+新增)`；`est_output=min(模型最大输出,BASE+effort_factor×BASE)`（§9.8）；`threshold=ceil4(est×1.2)+round_min_charge` 为预估/低余额通知阈值，不是未来消耗冻结金额。实际准入硬门槛是实时有效余额和成员剩余额度均大于 0；不足预估时提醒，归零则拒绝。
- **三层拦截**：前端提示；云端预检+网关逐调用/逐重试守卫；内核逐工具前守卫（无有效轮拒绝）。仅轮前检查或仅工具循环末 checkpoint 都不能满足耗尽立即停止。
- **收尾唯一语义**：仅已发出的单次模型调用完成，不允许额外调用模型写总结或继续工具循环。客户端用已收到内容和本地状态文案标注「因积分/额度耗尽提前结束」；finished_reason=partial_due_to_credit。用户实扣 X、平台承担尾差另列，余额不为负；充值后只能新建 reply_id，绝不追偿尾差。
- **交互**：个人显示余额与预估、购买/升级入口；成员月度额度归零显示「本月组织额度已用完」与申请额度入口，不引导自购替组织付款。批次到期提醒按每批 expires_at，不能把订阅到期误写成所有积分同时过期。

**协议登记（计费域唯一）**：预检输入 reply_id/session_id/space_id/model_id（`PrecheckRequest(reply_id, session_id, space_id, model_id)`，session_id 2026-11-29 纳入必填），身份取受验证会话与设备令牌，不接受客户端 owner 作为权威；输出 rules_version/rate_version/rules_snapshot/pricing_snapshot/expires_at。checkpoint/工具前守卫输入 reply_id，输出 should_stop、stop_reason、settled_credits、platform_covered_credits、effective_balance、effective_quota（个人为 NULL）、precision。内核 outbox 的 usage/结束摘要仅作对账与展示。错误码：`BILLING_SUBJECT_SUSPENDED`（主体消费准入暂停，不影响余额读取）、`BILLING_INSUFFICIENT_CREDIT`（有效余额为 0）、`BILLING_QUOTA_EXCEEDED`（额度为 0）、`BILLING_PRECHECK_REQUIRED`（轮不存在）、`BILLING_ROUND_INVALID`（已关闭/过期/停止/归属不符）、`BILLING_CALL_CONFLICT`（请求幂等键内容冲突）；`USAGE_UNPAIRED` 仅对账告警，不据其收费。stop_reason 取 credit_exhausted/quota_exhausted/permission_revoked/expired/error/billing_stopped。所有守卫结果均非可离线重用的新票据。端点与协议头（2026-11-19 阶段 2 执行前置登记；2026-11-29 聊天窗口重设计扩展）：`POST /api/v1/billing/rounds`（预检登记）、`POST /api/v1/billing/rounds/{reply_id}/checkpoint`、`POST /api/v1/billing/rounds/{reply_id}/execution-state`（执行状态转换，请求体 `ExecutionStateRequest(execution_state, expected_state_version)`——CAS 必填；同 reply 已是目标 running 时幂等返回；`execution_state` 枚举 `running/awaiting_permission/waiting_admission/terminal`）、`POST /api/v1/billing/rounds/{reply_id}/close`（请求体 `CloseRequest(finished_reason, stop_reason)`，stop_reason 可空）、`GET /api/v1/me/billing/rounds/{reply_id}`（轮读，`RoundReadResponse(reply_id, session_id, status, execution_state, state_version, stop_reason?, finished_reason?, expires_at?, closing_since?, settled_at?, observed_credits, accrued_credits, settled_credits, platform_covered_credits, effective_balance, effective_quota?, precision_summary, rate_version, rules_version, updated_at, next_poll_after_ms?)`——鉴权 account/device，session/space 取批次快照，组织轮额外校验当前有效成员资格，跨账号 404；`next_poll_after_ms` 为可空 `Long`，open/closing 返回轮询间隔、closed 为 null）；调用链请求头 `X-UWork-Reply-Id`（轮标识）与 `X-UWork-Request-Id`（单次模型调用标识，重试不变更）。

## 5.7 参考结构单价的客户端可见（REQ-BILLING-09）

| 项 | 设计 |
|---|---|
| 展示位置 | ① 模型偏好页（表格列与展开详情）；② 模型偏好页顶公告条。2026-12-01 整改轮裁定：发送框模型选择器**不再显示悬浮参考价**（含「价格未配置」缺价文案），价格展示收敛到模型偏好页；套餐页不设价格表或精算器 |
| 数据来源与刷新 | 云端 `GET /api/v1/pricing`（公开只读接口，含 `rate_version`、生效时间与 `reference_price_credits_per_ktok`）；登录时、每日、进入相关页面时拉取 |
| 变更生效与通知 | 管理端发布新 `rate_version` → 新轮次按新价计费（历史批次不追溯）；模型偏好页顶公告条+变更前系统通知（默认提前 7 天，管理端可配，载体见 client.md US-CLI-57 通知事件登记表） |
| 数据缺失 | 无生效用户价格时显示「价格未配置」；参考价由四维价计算，**禁止填假值** |
| 口径一致性 | 两处展示同源同值；不展示相对倍率、美元价或网关成本参数 |
| 分时价（REQ-BILLING-11） | 模型选择器悬浮卡与模型偏好页详情列出各模型时段规则（如「夜间 00:00–08:00 输入 5 折【示例】」，数值示例占位指向 DECISION-29）；无规则模型不显示时段条目 |

**价格公告数据半边（2026-11-20 阶段 3 Q-8 裁定登记）**：`GET /api/v1/pricing` 响应含 `upcoming` 字段——未来生效版本（生效时间＋新旧四维价对照）；公告提前天数落配置键 `pricing.announce_lead_days`（管理端可改，默认 7 天）。`pricing.announce_lead_days` 的管理端改值载体＝`GET/PUT /api/v1/admin/pricing-config`（2026-11-20 Q-13 裁定登记；operator 鉴权＋写审计，错误码随实现登记）。`pricing.base_model_id` 与相对倍率已删除。

## 5.8 与模型偏好的成本联动（指向 §9.8）

思考强度与上下文窗口直接放大消耗：预估提示按档位系数上调、按窗口比例上调（预检系数是成本预估，不是约束——D-13 已决不约束档位与窗口）；偏好面板在强度与窗口控件旁展示「成本影响」提示（如「高强度约使输出 token 增加 ~1.8×【示例系数】」）；D-13 已决不约束档位与窗口，组织策略表保留预留位不启用。压缩调用单列计费项（`compaction`）。

## 5.9 额度、充值、过期、退款与冲正（D-03 已决：可充值+按批次过期）

**客户端用量摘要只读契约（2026-11-25）**：`buildUsageSummary(balance, subscription, plans, ledger)` 的 `plan_credits` 统计所有 `plan_snapshot_id` 非空的有效批次，不只当前订阅快照；`resource_pack` 仅在非套餐来源批次可可靠区分时给出，否则为 `null`；`refresh_at` 取当前订阅周期刷新日，`expires_at` 取当前订阅 `period_end`。当前订阅与权益展示读取订单/订阅快照，不读取当前套餐。数据不可用整体返回不可用状态，无法可靠归因时不伪造分项或 0。轮次消耗按 `reply_id` 匹配流水，不取全局最近一条。

| 项 | 口径 |
|---|---|
| 组织成员额度 | `business_organization_member_quota`（组织/成员/UTC 月 YYYY-MM）；用户实扣才增加 used_credits，平台承担不计入。硬边界，每次新调用/工具守卫读取；降低额度不得低于已用，修改与结算同主体锁串行化；没有超额/月末结算策略 |
| 充值 | 充值包（`plan.audience=personal` 的一次性套餐）；充值积分 12 个月有效（D-03 已决）；不支持转赠 |
| 过期 | 粒度=按批次 `expires_at`（到期日 00:00 用户时区）；顺序=先到期先扣（FIFO，避免「新积分先用、老积分烂掉」）；提醒=到期前 7 天/1 天各一次（系统通知+邮件，载体见 client.md US-CLI-57 通知事件登记表）；过期任务分批加锁执行（跳过被锁行），写 `expire` 流水并把剩余量扣至 0 |
| 订阅到期与续费失败 | **到期即停（P-7 已裁 2026-11-07）**：到期前 3 天开始重试至多 3 次（间隔 1 天）+催缴通知；`past_due`=已付费周期内重试中过渡态；已付费周期结束未成功置 `canceled` 停服；已购批次按自身 `expires_at` 独立计算（D-03，不提前失效）；个人（US-CLI-73）与组织（US-ENT-16）同口径，状态机见 §5.3 |
| 退款 | **不支持**（2026-11-07 用户裁定：购买后不允许退费退款；原「7 天未使用可退」口径废止）——`business_refund` 表与 `reverse` 流水类型**保留登记不启用**（先例同订阅状态 `expired`）；批次唯一失效路径=过期（`expire` 流水） |
| 冲正 | reverse 保留未启用，不设新用户补扣/退款入口；已裁定合并/划拨走 `transfer`（出/入双条共享 `transfer_group_id`），对账按组聚合不按主体直接相加（否则重复计）；每日对账恒等式=`Σ流水=余额` 且 `Σ批次剩余=余额`（两侧独立算） |
| 公开套餐浏览 | `GET /api/v1/public/plans` 免登录平铺返回当前在售套餐与 `plan_id/config_version`，不返回版本集合；购买动作引导登录，服务端拒绝未登录下单 |
| 支付渠道 | 自助购买=**微信支付+支付宝双渠道**（OQ-07 已裁 2026-11-10）；对公=线下承接（企业合同口径+运营代开通 US-PLT-12 先例），产品面无对公自助入口、不经线上回调；回调验签按渠道 SDK 口径，幂等同 `out_trade_no`（§5.5） |

**成员额度配置面（2026-11-22 阶段 4 Q-1/Q-2 裁定登记）**：`GET/PUT /api/v1/organizations/{id}/quota`（owner/admin；按成员读/设月度额度，硬上限、无可放宽开关；设置即时可见、下一轮预检生效；降低不得低于已用（CHECK used≤quota），无效载荷拒 `ORG_QUOTA_INVALID`——本节登记）；`POST /api/v1/organizations/{id}/quota/requests`（member 申请额度：邮件通知全部 owner/admin＋审计，P-8 载体；不自动调额，处置由管理员经配置端点完成）。

**个人计费面端点（2026-11-23 阶段 5 Q-1 裁定登记）**：`GET /api/v1/me/balance`（本人登录态；余额＋有效批次摘要只读——US-CLI-43 余额卡数据源）、`GET /api/v1/me/ledger`（流水分页；行含精度标注 `precision`（`estimated` 在途估算/`final` 最终实测）与类型区分（grant/consume/expire/platform_covered 尾差单列不混入消费）——US-CLI-43⑨ 明细页数据源）。均为只读端点，不产生账务变更；主体解析与既有消费链同源。**轮次账本视图（2026-11-29 聊天窗口重设计扩展）**：`GET /api/v1/me/ledger?reply_id=` 在提供 reply_id 时返回 `RoundLedgerView{reply_id, scope, items[RoundLedgerItem{request_id, model_id, precision, charged_credits, type}], platform_covered_credits}`——个人按 account+reply 过滤现有账本；组织 member 只看本人 usage（gateway call account_id=me，不摊平台尾差），组织 owner/admin 看组织全部 usage＋platform_covered 尾差行；角色取 `business_membership.role`，非成员 404；每项保留 precision，estimated 不当 final。未提供 reply_id 时保留现有分页账本响应，不破坏计费页。

## 5.10 端到端算例（公式与每步完整；数值均为「示例」占位）

**通用设定**：1 积分=¥0.01；参考结构单价由各模型四维价按 3:1 结构计算；对轮次累计应计使用 `ceil4`，各算例最低费均不超过应计，展示层向上取整。

### 5.10.1 算例 1：缓存命中 + 开启思考（模型 A，国产旗舰示例价）

模型 A 四维单价：输入 1.7 / 输出 5.1 / 缓存读 0.17 / 缓存写 2.0（积分/千 token）；`cache_in_prompt_tokens=true`。
参考结构单价 = (3×1.7 + 5.1)÷4 = 2.55 积分/千 token。

一轮实际 usage：`input_tokens=50000`（含缓存读 35000）、`output_tokens=8000`（含思考，`has_thinking=true`）、`cache_write_tokens=5000`：

```
input_billable = 50000 − 35000 = 15000
cost = ceil4(15000/1000×1.7 + 8000/1000×5.1 + 35000/1000×0.17 + 5000/1000×2.0)
     = 25.5 + 40.8 + 5.95 + 10 = 82.25 积分
```

偏差说明：缓存命中 70% 使输入侧远低于无缓存粗估；思考开使输出侧增大——参考价详情的四维单价才是精算依据。

### 5.10.2 算例 2：工具调用循环 + 联网搜索（模型 C，轻量示例价）

模型 C：输入 0.21 / 输出 0.84，无缓存计价；联网搜索计费项 2 积分/次。
一轮两次模型调用（工具循环）：调用 1 `input=12000,output=600`；端侧工具执行不计费；联网搜索 3 次；调用 2 `input=13000,output=900`。合并为**一个结算批次**：

```
cost = ceil4((12000+13000)/1000×0.21 + (600+900)/1000×0.84 + 3×2)
     = 5.25 + 1.26 + 6 = 12.51 积分 → 展示 13 积分（向上取整）
明细：两次请求分别 request_id（各 retry_seq=0、seq=1，同一 reply_id），非 token 搜索明细记 non_token_items；每项完成推进累计差额，不等轮末才扣
```

### 5.10.3 算例 3：组织额度硬边界 + 平台尾差 + FIFO

成员本月额度 10000、已用 9950、余量 50；组织 lot 1 剩 30、lot 2 剩 100。预估 99.7 仅提示，实际有效余量大于 0 可发出一次模型调用，不预扣。该调用在流中观测达到 50 时停止所有新调用/工具；已发出的本次模型最终应计 82.25。
- 锁主体与成员额度后用户实扣 min(82.25,130,50)=50，lot 1 扣 30、lot 2 扣 20，组织余额 80，成员 used=10000。
- 平台承担 32.25，批次 accrued=82.25、settled=50、platform_covered=32.25；用户 consume 合计仅 50，额度与余额均不为负。上游实际成本照实单列，不等于平台售价尾差。
- 回复标 partial_due_to_credit，无工具循环、无额外模型总结；下次守卫返回 BILLING_QUOTA_EXCEEDED。后续调额或充值不追扣 32.25。
- 个人对照：无成员额度边界且余额 130 时，FIFO 扣 30+52.25，余额 47.75；若个人仅剩 50，实扣仍仅 50，尾差同样平台承担。

### 5.10.4 算例 4：分时计价（跨时段一轮，REQ-BILLING-11）

模型 A（同算例 1 基础价：输入 1.7 / 输出 5.1 / 缓存读 0.17 / 缓存写 2.0）配置时段规则【示例数值，指向 DECISION-29】：每日 00:00–08:00（每天，weekdays=[]）`multiplier=0.5`。某轮会话 23:30 发起、跨零点返回：

| 调用 | 发生时刻（网关记录） | 命中时段 | 采用单价 |
|---|---|---|---|
| 调用 1（输入 20000 / 输出 3000，无缓存） | 23:35 | 未命中 → 基础价 | 1.7 / 5.1 |
| 调用 2（输入 30000 / 输出 5000，无缓存） | 00:10 | 00:00–08:00 ×0.5 | 0.85 / 2.55 |

```
调用 1 raw = 20000/1000×1.7 + 3000/1000×5.1 = 49.30；累计应计=ceil4(49.30)
调用 2 raw = 30000/1000×0.85 + 5000/1000×2.55 = 38.25；累计=ceil4(49.30+38.25)=87.55，本次差额=38.25
合计   = 87.55 积分（同一结算批次；对照无分时价 = ceil4(20×1.7+3×5.1+30×1.7+5×5.1)=34+15.3+51+25.5=125.80，节省 30.4%【示例】）
```

要点：一轮内两段调用**各自按发生时刻匹配**；预检发生在 23:30（日间价）故预检金额高于实际结算，差额属预估口径偏差（§5.2.3），不构成多扣。

## 5.11 验收判据（对应 REQ-BILLING）

| 需求 | 判据 |
|---|---|
| REQ-BILLING-02 | 预检先 open，每调用推进，轮末 closed；始终 1 批次+N 明细。两调用 raw=0.10001/0.10001、轮最低费=1 时累计应计均为 1，第二次差额为 0，封账不再扣；跨价时段/调价回算只用快照 |
| REQ-BILLING-03 | 绕过客户端直调网关：无轮、伪账号/设备/主体、closed 重放各拒绝且上游请求数为 0；耗尽只完成已发单次调用，后续工具/重试/总结/记忆调用数为 0 |
| REQ-BILLING-04 | 100 并发注入共享主体和成员额度：用户累计实扣不超过初始余额/余量，剩余额度不负；其他在途已观测消耗影响新准入。重复终态、流断、网关重启、事件漏报/伪造均无双扣；账本 UPDATE/DELETE 拒绝（MySQL 待实测） |
| REQ-BILLING-05 | 个人/组织互不侵占；组织余额为 0 或成员月额度为 0 独立阻断。算例 3 实扣 50、平台 32.25、used=10000；充值不补扣，平台承担不混用户 consume/额度，实际成本独立可查 |
| REQ-BILLING-09 | 两处展示同源同值；缺失显示「未知」；变更公告与新版本生效时点断言 |
| REQ-BILLING-10 | 注册即自动发放体验批次一次；重复注册（同邮箱）不重复发放；体验额度限额（模型集/档位）在预检生效；用尽走常规拦截与转化引导 |
| REQ-BILLING-11 | 时段规则发布重叠被拦截（红验）；跨零点两段调用按各自时刻分价（算例 4 固化为单测）；无命中回落基础价；预检按当前时段估价；模型选择器悬浮卡与模型偏好页详情展示时段价 |
| 算例回归 | §5.10 四个算例固化为计价单元测试，输入 usage 断言积分分毫不差 |

## 5.12 订阅订单类型、催缴重试任务与退款/开票联动（US-CLI-73/US-ENT-16；2026-11-07 设计轮增补）

> 本节补 §5.3「订阅生命周期与变更生效」块的机制细节：补收/续费/首购的订单区分与账务路径、到期前 3 天重试（P-7 已裁）的云端任务设计、退款 × 订阅交互（已裁不支持）、发票对订阅订单口径。状态机与差价公式仍以 §5.3 为准，本节不复述。

**订单类型与账务路径**（`business_order` 增量字段 `order_type`/`subscription_id` 已确认落 §2.7.1；2026-11-07 用户裁定：**购买后不允许退费退款**，`downgrade_settle` 类型废止，枚举=first/renewal/upgrade）：

| order_type | 产生场景 | 账务路径 |
|---|---|---|
| `first` | 无占用订阅首购或试用转正式 | 支付回调 → 订阅 `active` + 首个积分批次入账（§5.3） |
| `renewal` | 手动续费 / 自动续费扣款（**含催缴重试的每次尝试**） | 回调成功 → `period_start/end` 顺延 + 新批次；尝试失败 → 订单置 `closed` 留痕（未支付，不可开票） |
| `upgrade` | 升级 / 固定席位套餐补收（P-6 差价为正） | 回调 → **立即生效**：新快照批次入账 + 订阅 `plan_snapshot_id` 切换 + 快照席位切换（席位即时、预检权益下一轮，§5.3） |

**降级路径（2026-11-07 用户裁定）**：不提供降级变更入口、无 `downgrade_settle` 订单——引导「关闭自动续费 → 权益保留至 `period_end` → 到期后重新购买所需低档套餐（`first` 订单）」。

区分与幂等（2026-11-22 整改登记修订）：同 out_trade_no 回调只处理一次；business_key 表示**未决购买意图**——回读仅命中 `status='created'` 未支付订单（防重复提交）；订单到终态（paid／失败 closed／处置 closed／在途超时 closed）即释放键（`business_key` 改写为「原键#订单ID」），此后同意图再购＝新订单；payment_conflict 未处置保留原键防同意图重复下单；并发插入以 `uq_order_business` 兜底、唯一键冲突即回读未决单。回调入账＝订单状态机判定：仅 `created` 可入账，终态（paid/payment_conflict/closed）幂等 ack 不重跑履约；人工处置为终态 closed 且不得复活（处置关闭同步释放键）；验签后渠道回传金额与订单应付不等（BigDecimal compareTo）→ payment_conflict 留痕不入账（原因「金额不符」），仍受「未处置不得重复发放」约束。先查 fulfillment_at，再在主体行锁内核对 expected_subscription_revision。唯一订阅索引仅防双占位，不防陈旧升级。一次性充值包不写 subscription_id，沿 first 批次路径；发放幂等仍按订单键。payment_conflict 为**已收款未履约冲突态**，订单/运营面可查询 paid_at、金额、conflict_reason 与原业务意图，人工处置必须留审计，未处置不得重复发放或标普通 closed；不新增自动退款政策。错误码 `SUBSCRIPTION_REVISION_CONFLICT`（陈旧版本/预期空位不符）、`ORDER_REQUEST_CONFLICT`（同 business_key 对应不同下单参数或资料快照）在本节登记，支付前拒绝可重下单，支付后必须持久化 payment_conflict 而非丢弃回调。

**下单与支付端点**：`POST /api/v1/orders` 受理个人与组织套餐的 `plan_id + config_version`，不接收 `seats/channel`；服务端锁定套餐并校验配置版本，不一致返回 409 `PLAN_CONFIG_CHANGED`，校验通过后同事务生成快照。个人主体为下单账号，一次性充值包不写 subscription_id；组织建团首购/续购/升级按 §7.4.7 判定 order_type，purchase_context 同事务持久化。返回订单与渠道支付凭据，控制台渲染二维码并轮询。`GET /api/v1/orders/{id}` 供下单账号或本组织 owner/admin 轮询；`POST /api/v1/payments/callback/{channel}` 为公开入站支付端点，验签、幂等后进入履约事务；未知订单的合法回调只写审计/告警并返回成功 ack，不触发履约，非法签名仍拒绝；`POST /api/v1/admin/orders/{id}/conflict-resolution` 仅供运营线下处置确认，平台侧不执行资金操作或手动履约。错误码：`PAYMENT_CALLBACK_INVALID`（验签失败/重放）、`PAYMENT_CHANNEL_UNAVAILABLE`（渠道不可用/超时）、`ORDER_INVALID_STATE`（订单状态非法转换）、`PLAN_CONFIG_CHANGED`（套餐配置版本不匹配）。

**催缴重试云端任务（P-7 已裁：到期前 3 天开始、至多 3 次、间隔 1 天；到期即停）**：

- 形态=云端 billing 域定时任务，**复用 §5.9 过期任务模式**（分批 + `FOR UPDATE SKIP LOCKED`；不新增组件、不新增出网点）。
- 扫描条件：`auto_renew=1 AND status IN ('active','past_due') AND now < period_end AND period_end <= now + 3天`，且主体/组织仍可续费；已退订或组织 dissolved 不创建尝试。扫描取候选后重新锁主体→订阅并复验，不能用扫描快照绕过关闭自动续费。
- 每周期最多 3 次、UTC 每日最多一次；按 subscription_id+renewal_period_end 统计**全部已创建尝试**（含进行中/失败/成功），不是只计失败。业务键固定为订阅+目标周期+日期，`uq_order_renewal_day` 与 out_trade_no 防重复；创建订单先落库再调用支付 SDK（**渠道 SDK 调用移出事务与订阅行锁：建单落库提交后再外呼，2026-11-22 整改登记**），超时先查支付状态，不生成第二笔同日扣款；**在途 created 订单超过其当日窗口仍未支付→closed（business_key 随终态释放）后允许次日尝试——「进行中」以未超时为界（2026-11-22 整改登记）**。催缴通知文案引导「到控制台完成支付」（附订单轮询入口），不宣称已自动扣款（Native 扫码无代扣签约，P-R6 口径）。
- 失败时订单 closed、订阅 past_due（仍在已付费周期）、revision+1 并通知；次日扫描 past_due 仍可重试，创建新订单记录最新 revision。成功回调版本匹配后恢复 active、顺延周期、revision+1、发批次一次。进行中订单未确认前不建下一尝试，避免延迟成功与重试双扣；若确有两笔支付成功或退订/解散后迟到成功，过期那笔转 payment_conflict 人工处置。
- 当 now >= period_end，未续费者 canceled、auto_renew=0、revision+1；退订与组织终态立即停止后续扣款，当前周期权益及旧积分批次各按自身期限处理。通知随尝试幂等，每周期最多 3 次。批量阈值/执行限速为实现前值级验证项。
- 席位联动（US-ENT-16）：组织订阅同一任务同一口径；催缴期间席位不回收（权益=已付费周期内不变）。

**退款 × 订阅交互（2026-11-07 用户裁定：购买后不允许退费退款）**：

- **全平台无退款路径**：订阅订单不受理退款（含 7 天口径，废止）；批次无退款触发的 `void`+`reverse` 场景，唯一失效路径=过期；`business_refund` 表与 `reverse` 流水类型保留登记不启用（先例同 `expired`）。
- 退订（关自动续费/主动取消）不触发退款（权益保留至 `period_end`，US-CLI-73 已裁口径不变）；降级走「到期重购」模型（无退补）。
- 组织订阅同口径；企业合同另有约定的走线下处理，产品面不提供退款入口。

**发票对订阅订单口径**：已履约 paid 的 first/renewal/upgrade 按实付金额申请开票；payment_conflict 先人工确认款项处置，不静默抹款或重复开票。无退款则无产品发票冲红场景（reversed 保留未启用）；closed 未支付无可开票金额。

**订阅验收（个人 US-CLI-73=P0）**：① active 试用转正式成功，试用行 canceled、正式行 active，旧试用 lot 不失效；② past_due 与 active 不能双占位；③ 两个不同订单同 expected revision 同时支付，仅一笔履约、revision 单调增加，另一 payment_conflict 可审计，重复回调不新增 lot；④ 第一次失败转 past_due，次日仍被扫描并可恢复 active，每周期最多 3 笔且每日一笔；⑤ 任务重跑/支付超时不重复扣款；⑥ 退订/解散与迟到成功交错转冲突处置、不恢复 auto_renew；⑦ 到期权益停止、lot 按自身期限保留、降级仅到期重购；⑧ 组织开通冲突不吞已付款。以上为功能验收判据，MySQL 行锁/支付集成待实测。

---

# 6. 模型网关（自研设计与借鉴）

> 元信息：角色=域设计·模型网关选型评估｜状态=已裁定（用户 2026-11-03：不集成 new-api，借鉴其能力，自行实现；DECISION-22 已决）｜更新=2026-11-18
> 上游：三端故事（REQ-BILLING/REQ-MODEL 相关条目）、`_work/evidence-gateway.md`（new-api 源码实证，快照 HEAD 45746eee，2026-11-02）、`_work/evidence-agentcore.md`（旧仓现状）
> 证据分级：【实证】=源码/运行取证（附位置）；【用户实测】=用户自部署使用反馈（2026-11-03）；【推断】=基于资料推理；【未取证】=待验证。
> 效力：方向已由用户裁定；本文 §6.5~§6.7 给出自研方案的架构边界、能力借鉴清单与 PoC 判据。计费（§5）与账号（§7） 以本文为前提撰写。

---

## 6.1 现状取证：旧 agentcore 的模型调用面

| 事实 | 证据 |
|---|---|
| 两条调用路径共用出口：业务域经 `LlmGateway` 契约；端侧内核经 `/api/v1/desktop-kernel/model-gateway/v1/chat/completions`（通道凭证）→ 出口网关（严格 `providerId:modelId`，OpenAI 报文编解码） | 【实证】`_work/evidence-agentcore.md` §5 |
| **计价、倍率、额度、订阅：98 个 Flyway 脚本零命中，代码亦无**；旧计量孤表（`acgo_metering_record`）全生命周期零写入后被整表退役，查询面重指网关留痕表 | 【实证】同上 §4 |
| 无多供应商路由/故障转移（权重列为死列）；计量曾长期断链（71 次转发零留痕事故）；平台与旧组织体模型目录双轨不回填；单密钥无轮换 | 【实证】同上 §5 |
| 网关留痕表已有归因三键（引用/运行/账号）与完成原因、时长、输出 token 列 | 【实证】V52/V57/V67/V82 演进 |

**结论**：「维持自研」的真正含义是**从零建**渠道聚合、重试与故障转移（旧仓没有），计费层则无论选谁都在平台云端新建（基线 `04` 已设计）——自研没有可继承的存量优势。

## 6.2 候选取证

### 6.2.1 new-api（首要候选）

| 维度 | 事实 | 等级 |
|---|---|---|
| 许可证 | AGPLv3 + 第 7 条附加条款（修改版须保留署名 "Frontend design and development by New API contributors." 与原仓库可见链接，并标注修改）；README 提供商业授权联系通道（条款未公开） | 【实证】LICENSE、NOTICE:16、README.md:335 |
| 技术栈 | Go（Gin）+ React 19；SQLite / MySQL ≥5.7.8 / PostgreSQL ≥9.6，Redis 可选；Docker Compose | 【实证】仓库与文档 |
| 接口 | OpenAI Chat Completions/Responses、Anthropic Messages、Gemini；渠道优先级、权重、重试 | 【实证】源码 relay/ |
| **思考参数保真** | 入口反序列化为强类型 DTO 再重序列化：**已声明字段保真、未声明字段丢弃**。`enable_thinking`、`thinking_budget`、`reasoning_effort`、`reasoning` 嵌套、`think`、`thinking_token_budget` 均已声明（`relaykit/dto/openai_request.go:39-136`）。openai 透传渠道默认原样透传（`relay/channel/openai/adaptor.go:262-264`）；百炼原生渠道走兼容模式且仅钳制 top_p（`relay/channel/ali/text.go:12-36`），思考参数原样透传；Kimi 渠道零改写。**损失点**：① 全局门——非 qwen/qwq 模型强制丢弃 `thinking_budget`（`openai_request.go:138-141`）；② claude/gemini 原生跨协议转换只读 `reasoning_effort` 与嵌套 `reasoning`（`relay/common/reasoning/intent.go:361-418`），qwen 方言的 `enable_thinking/thinking_budget` **不映射直接丢失**；③ `thinking_display`、`bidirectional` 全仓库零命中（按未知字段丢弃） | 【实证】源码 |
| 用量回传 | Log 表记 prompt/completion tokens、quota、渠道、令牌、request_id、upstream_request_id；缓存 token 记入 other JSON（`model/log.go:57-79`、`service/log_info_generate.go:103-112`）；`reasoning_tokens` 在 usage DTO 中存在但**不单独落日志**；有 `GET /api/log/`、`/api/log/stat`、`/api/log/self/stat` 查询接口 | 【实证】源码 |
| 倍率与计费 | 模型倍率 × 补全倍率 × 分组倍率（含组×组矩阵）、缓存倍率、表达式阶梯计费；**以美元额度（quota）为口径** | 【实证】`model_ratio.go`、`model/pricing.go`、`billing_setting/`；【用户实测】「都是以美元计算的」 |
| 账号与多组织管理 | 自带用户/令牌/分组/额度/订阅体系 | 【实证】 |
| 注册与登录配置 | 注册设置（开放注册、邮箱白名单、人机验证）、OAuth/OIDC、通行密钥、两步验证 | 【实证】文档与设置代码 |
| 运营复杂度 | 配置面大（渠道/倍率/分组/令牌/日志多屏），自部署使用复杂 | 【用户实测】「使用起来很复杂」 |
| 计费模型 | 无积分制，quota 美元额度体系，与平台「积分锚定法币、批次、复式账本」模型不匹配 | 【用户实测】+【实证】 |
| 活跃度 | 约 51.2k stars / 12.4k forks，持续更新 | 【实证】GitHub（2026-11-03） |

### 6.2.2 对照组

| 候选 | 要点 | 等级 |
|---|---|---|
| One API（MIT，new-api 前身） | 37.3k stars 但 2026-01 起停更（末版 2025-02）；渠道齐全、三层额度；无思考参数与缓存计价记载 | 【实证】仓库状态；能力【推断，未读源码】 |
| LiteLLM（主体 MIT，enterprise 目录企业功能） | 62.6k stars、日更；思考参数跨厂商翻译最体系化（effort↔budget 换算、统一思考内容输出）；虚拟键/团队/预算限流最细；**安全记录差**：CVE-2026-42208（CVSS 9.3 预认证 SQL 注入，在野利用）等；PostgreSQL 强依赖、Python 性能存疑 | 【实证】文档与 CVE 数据库；性能【推断】 |
| Higress AI 网关（Apache-2.0） | 9.7k stars、活跃；Envoy 数据面性能最强（百炼生产验证）；40+ 供应商以 OpenAI 协议为中间格式，**不做参数级翻译**（qwen 思考参数无专用配置，靠透传）；**是流量网关而非账号计费系统**，无注册/订阅/倍率运营面 | 【实证】文档 |
| 维持自研（基于旧 agentcore 出口网关） | 现有：OpenAI 兼容出口、留痕、严格模型身份；缺：渠道聚合、权重路由、故障转移、重试、密钥轮换（全部要新建） | 【实证】旧仓取证 |

## 6.3 必答问题的现行结论

候选比较仅解释不集成的历史决策，不保留可误执行的部署方案。当前只用平台云端既有 model-gateway 域，不引入 new-api 进程、第二网关或自研模型 SDK。

### 6.3.1 许可证边界

不集成 new-api，因其源码引入才产生的许可义务不适用于当前实现；候选许可证事实保留在 §6.2。不得把旧「部署未修改版优先」当现行方案。

### 6.3.2 三个真源

账号、积分账本、价格均在平台 MySQL 8。网关原生上游 usage 为实际收费依据，内核官方事件只用于展示与归因对账；用户参考结构单价唯一来自 §5.2，不沿用美元 quota。

### 6.3.3 设备、会话与轮次鉴权

每设备既有网关令牌存 OS 钥匙串，结合当前有效登录会话绑定账号/设备。每请求必须携带已登记 reply_id 与 request_id；网关从轮次记录读取主体，不信任客户端自报 owner。查设备吊销、会话撤销、轮 open/有效期/stop_reason、组织成员资格与模型许可；不通过不得触达上游。无预检轮、伪造归属、closed 轮重放均拒绝（错误登记 §5.6）。不恢复已废止云端票据准入/收据体系。同 request_id 且摘要与归属一致的重复请求返回 409 `BILLING_CALL_REPLAYED`（不再返回 200 标记体）；内核网关客户端关闭 SDK 自动重试（`max_retries=0`），重试策略只保留内核自身一层。

### 6.3.4 参数保真

官方模型类构造请求，网关按 §6.5.3/§9.9 数据映射透传；不另写 SDK。逐上游抓包/事件验收，不把候选源码能力当作本平台已实测。

### 6.3.5 计量与归因

持久化 (request_id,retry_seq) 为唯一尝试；一次尝试的多条明细以 seq 幂等，全部关联云端 reply_id。流中 usage 原样归一；缺失时 estimated 在途观测，结束用原生 usage 校正。未知最终 usage 不据内核上报收费。每调用结束锁主体/成员额度推进累计扣减，轮末只封账；计量、尾差、失败与对账唯一算法见 §5.4~§5.6。

### 6.3.6 管理面

渠道/模型目录/价格/用量在本平台管理端，运营权限校验与审计统一，无候选网关控制台。厂商密钥只在云端加密存储，永不下端。

### 6.3.7 升级边界

官方框架零 fork；锁定版本后重跑参数、装配、计量与权限负例。旧仓仅作为已裁定的代码平移来源，本仓无实现代码，不声称已有运行能力。

### 6.3.8 运维边界

平台云端 MySQL 8；无独立 Go 服务/配套 PG 库。网关、计费同部署面，调用持久化先于上游发送；云端不可用则拒绝新执行。高可用随平台演进，不通过第二调用通道绕过资金守卫。

## 6.4 评估矩阵

| 维度 | new-api | One API | LiteLLM | Higress | 自研 |
|---|---|---|---|---|---|
| OpenAI 兼容接口 | 完整+多协议入口【实证】 | 完整【推断】 | 完整【实证】 | 完整（中间格式）【实证】 | 现有单出口【实证】 |
| 国内外厂商覆盖 | 广（含百炼/DeepSeek/Kimi/智谱/豆包原生渠道）【实证】 | 广【推断】 | 最广【实证】 | 40+ 供应商【实证】 | 逐个自接 |
| 思考参数保真 | 大部分保真；跨协议有损（§6.2.1）【实证】 | 【未取证】 | 翻译最体系化【实证】 | 仅透传不翻译【实证】 | 可控但要自建 |
| 用量统计精度 | 四类 token+缓存明细；思考不独立【实证】 | 【未取证】 | 细【实证】 | 明细粒度【未取证】 | 自建 |
| 流式保真 | 原生支持（PoC 验证）【推断】 | 支持【推断】 | 支持【推断】 | 强【实证】 | 已有 |
| 多组织与限流 | 自带（但与积分制不匹配，仅作技术限流）【实证+用户实测】 | 三层额度【推断】 | 最细【实证】 | 无账号面【实证】 | 自建 |
| 故障转移与重试 | 渠道优先级/权重/重试【实证】 | 有【推断】 | 有【实证】 | 强【实证】 | **无（要新建）** |
| 审计日志 | 请求级日志+查询接口【实证】 | 有【推断】 | 有【实证】 | 访问日志【实证】 | 已有留痕 |
| 管理界面 | 功能全但复杂（内部运维面用）【实证+用户实测】 | 简【推断】 | 全【实证】 | 控制台范围【未取证】 | 无（要建） |
| 部署与技术栈 | Go+Docker，轻【实证】 | 同【推断】 | Python+PG 依赖【实证】 | Envoy+控制面，重【实证】 | Java 内嵌 |
| 性能开销 | Go 转发，低【推断】 | 低【推断】 | Python 存疑【推断】 | 最低【实证】 | — |
| 许可证商用风险 | AGPLv3+署名条款（不修改可控）【实证】 | MIT+页脚署名 | MIT（企业功能除外） | Apache-2.0 | 无 |
| 社区活跃度 | 51.2k★持续更新【实证】 | 停更【实证】 | 62.6k★日更【实证】 | 9.7k★活跃【实证】 | — |
| 安全记录 | 【未取证】 | 【未取证】 | 2026 高危 CVE 在野利用【实证】 | 【未取证】 | 自担 |
| 可退出性 | 高（OpenAI 兼容出口可替换） | 高 | 高 | 高 | — |

外部事实来源：https://github.com/QuantumNous/new-api （2026-11-03）；https://docs.newapi.pro/zh/docs （2026-11-03）；https://github.com/songquanpeng/one-api （2026-11-03）；https://github.com/BerriAI/litellm 与 CVE-2026-42208 公告（2026-11-03）；https://github.com/alibaba/higress （2026-11-03）。源码级证据明细见 `_work/evidence-gateway.md`。

## 6.5 自研模型网关：架构与能力边界

**裁定（用户，2026-11-03）：不集成 new-api；借鉴其能力，自行实现。** DECISION-22 已决（README「已决要点」）。

### 6.5.1 架构位置

```
内核（AgentScope 官方模型类）
   │ OpenAI 兼容请求（每设备一个网关令牌，自研签发，OS 钥匙串）
   ▼
平台云端（Java 25 / Spring Boot 4.1）· model-gateway 域（自研）
   ├─ 通道鉴权（设备令牌+登录会话、账号/设备/轮次归属与当前权限）
   ├─ 模型路由：模型标识 → 单请求候选快照（上架/协议/启用/价格/成本过滤，等权随机，再按渠道健康度排序）
   ├─ 上游适配：入口报文 → 模型适配器提供的上游端点与协议（白名单即入口 DTO 字段面）
   ├─ 重试与故障转移：失败处置矩阵＋退避＋切换前守卫复检，失败切换复用同一候选快照
   ├─ 密钥管理：渠道密钥（云端 KMS/加密存储）、轮换
   └─ 计量与守卫：持久化尝试、实时观测、统一并发/余额守卫、每调用幂等记账
   同库（MySQL 8）：账号/组织/登录配置、积分账本+四维价格（business_model_price）、管理端
```

- 预检走既有控制面，模型调用走既有网关；网关不是只转发，必须校验有效轮与权限、守卫余额/额度/并发并驱动实际用量扣减（§5.5）；三个真源（账号、积分账本、四维计价）天然全部在平台侧，**不存在双真源问题**。
- 起点复用：旧 agentcore 出口网关（OpenAI 报文编解码、严格模型身份、调用留痕、归因三键）**代码平移**（overview.md §6.4）；**新建**：渠道聚合模型、单请求候选快照与等权随机、适配器错误分类重试、密钥轮换、渠道管理界面。
- 部署：无额外 Go 服务，运维面比集成方案更简；管理端「模型渠道」配置页对平台运营开放（内网与权限控制）。
- BYOK 私网策略由部署配置 `uwork.byok.allow-private-network` 控制，默认 `false`：公网部署只放行公网地址，政务网部署可显式放开内网；不设运营配置界面。

### 6.5.2 从 new-api 借鉴的能力清单（对照源码实证）

| 借鉴项 | 参照（new-api 实证） | 自研落点 |
|---|---|---|
| 强类型请求 DTO + 字段白名单透传 | 入口反序列化为 DTO 再重序列化，已声明字段保真（`relaykit/dto/openai_request.go:39-136`） | 网关入口同样的 DTO 白名单：`reasoning_effort`、`enable_thinking`、`thinking_budget`、嵌套 `reasoning`、`think` 等全部声明，杜绝「未知字段静默丢弃」 |
| 故障转移与重试 | 参照 new-api 的渠道优先级/权重/重试【实证】 | 自研落点=模型适配器提供重试默认值，同模型启用渠道等权随机，复用单请求候选快照；不暴露优先级/权重 |
| 请求级日志字段面 | prompt/completion tokens、渠道、令牌、request_id、upstream_request_id、缓存明细入 other（`model/log.go:57-79`） | `business_gateway_call_record`（承旧仓留痕表演进）：加缓存四类 token 明细列（不塞 JSON）、错误分类、时长 |
| 注册/登录配置的开关形态 | 注册设置（开放注册、白名单、人机验证）整页开关 | 平台登录配置（REQ-ACCOUNT-08/REQ-ADMIN-08）的配置项形态参照 |
| 倍率配置的版本化思想 | 模型倍率按输入/输出分设 | 已有 `business_model_price` 版本化设计（§5.4），不需要其美元倍率语义 |
| 上游报错透传与错误分类 | 渠道错误码分类决定重试/切换 | 网关失败处置矩阵（2026-11-28 中继链路重设计）：首字节前——网络/超时/408/429/5xx 同渠道重试一次（500 毫秒起倍增、上限 8 秒、抖动 ±20%、尊重 Retry-After 上限 30 秒）后切换；401/403 渠道故障（冷却、切换、审计）；404 渠道×模型故障（该组合冷却、切换）；400/413/422 用户参数错误不重试不切换，返回 400 `GATEWAY_UPSTREAM_REJECTED` 附 `http_status` 与脱敏首行摘要（不落日志）。首字节后一律现行收尾。候选穷尽：503 `GATEWAY_CHANNEL_UNAVAILABLE`；全部为渠道×模型故障时 404 `GATEWAY_MODEL_NOT_FOUND`。失败响应体一律关闭，仅用户参数错误读取错误体取摘要，其余失败立即处置、不被停滞的错误体拖到空闲超时 |

**不借鉴**：其用户/令牌/额度/订阅体系（与积分制冲突）、美元 quota 口径、多协议入口聚合（内核统一以 OpenAI 兼容形态调用，跨协议转换由上游适配层按厂商映射表处理）。

### 6.5.3 思考参数保真（自研方案设计约束）

- 请求字段面即入口 DTO（`GatewayChatRequest`、`AnthropicMessagesRequest`），上游编码不做逐渠道过滤与字段改名；思考档位映射由客户端基于官方 `ModelCard.parameter_schema` 与现有协议默认表推导；管理端不编辑协议映射、透传白名单或原始限额键值。
- 不做「非特定模型族强制丢弃参数」的全局门；入口协议与候选渠道协议必须一致，不做跨协议转换；未登记字段显式拒绝，不静默丢弃。
- 适配器变更通过代码评审与上游契约测试发布；验收仍以 PoC 实测为准，不接受文档推断。

### 6.5.4 模型适配器与渠道运行配置（2026-11-25 重构）

- 六家预设百炼、DeepSeek、智谱、Kimi、MiniMax、OpenAI 收口为代码资产，由 `ChannelAdapterService` 加载；适配器定义供应商标识、显示名、默认地址、协议、重试默认值，不含密钥。服务端不维护模型族能力元数据；`ModelCatalogService` 只从渠道目录、覆盖层与价格合并部署视图。
- 预设渠道创建只提交供应商、名称与密钥，服务端解析适配器生成运行配置；自定义渠道提交地址与协议，服务端补统一默认策略。删除渠道表的 `priority/weight/retry_policy/param_mapping`，管理端不提供这些字段。
- 自定义地址允许政务私网与本地回环部署；应用层校验 URL 语法、用户信息、查询串、片段、链路本地、云元数据、IPv4/IPv6 别名与转换地址。DNS 解析后对全部结果逐一校验，并由 HTTP 客户端直连同一地址列表，禁止二次解析造成的 rebinding；重定向与代理明确关闭，生产 SSRF 边界继续由 egress ACL/网络策略共同保证。地址变化必须同时提供新密钥，旧密钥不得转发到新地址。
- 密钥只写不回显，不进入日志、审计 metadata、异常响应或前端持久化。连接预检、创建复检、同步与探活均不记录密钥或原始上游响应。
- 白名单即入口 DTO 字段面（`GatewayChatRequest` 与 `AnthropicMessagesRequest` 的全部字段）；不再维护逐渠道透传列表与字段改名。各渠道已验证字段以 PoC-1 金样本请求测试登记。

### 6.5.5 模型同步、单请求候选与可用性（2026-11-25 重构）

- 同步只读上游模型列表，候选支持「新增平台模型」或「关联已有平台模型」；新增时平台模型 ID 默认为上游 ID 且允许创建前修改，创建后只读。同一平台模型可映射多个上游 ID，不同平台模型不得按上游字符串合并。编辑请求只受理 `upstream_model_id`，不出现平台模型 ID，因此不需要 `CHANNEL_MODEL_ID_LOCKED` 错误码。
- 每个请求只生成一次候选列表，筛选模型 ID、入口协议、渠道启用、模型上架、用户价格与候选渠道供应商成本价；随机洗牌一次并贯穿协议校验、准入记录与实际发送。同模型启用渠道等权随机，失败切换复用同一快照；准入记录的首渠道、上游 ID 与成本必须等于实际首次发送。备渠道编码失败时立即把该尝试标记为 `failed/is_billable=0`，继续后续候选；穷尽时显式返回 `GATEWAY_CHANNEL_UNAVAILABLE`，不得遗留永久 `admitted`。
- 模型状态按 `disabled → pending_config → missing_channel → missing_price → ready` 顺序推导。展示分组与排序由系统计算；能力、窗口与思考映射由客户端官方 `ModelCard` 提供。覆盖层只保存上架状态、默认思考档与显示名，默认窗口 tokens 由客户端按官方卡 `context_size` 计算（§9.4）。
- 模型上架状态进入预检与每次新调用准入：预检返回 `MODEL_NOT_READY`，网关返回 `GATEWAY_MODEL_NOT_FOUND` 并标注下线原因。已打开轮次的下一次新调用同样检查；已发出的单次上游请求按既有收尾规则完成，不中断在途响应。

渠道健康度（2026-11-28）：内存态，每渠道 10 分钟滑动窗口，连续失败 3 次冷却 60 秒，401/403 视为计满，探活成功复位；404 只冷却渠道×模型组合。只影响候选排序，候选全部冷却时按原序放行。排序在路由阶段、准入之前完成——准入记录的首渠道、上游 ID 与成本因此恒等于实际首次发送，尝试环按准入落库的候选序发送、不另行排序。

## 6.6 结论（已裁定）与子决策（均已决，2026-11-03）

**结论：维持自研。模型网关为平台云端 model-gateway 域：复用旧 agentcore 出口网关代码起点，新建渠道聚合/路由/重试/密钥轮换，请求 DTO 白名单与日志字段面按 §6.5.2 借鉴 new-api 实证设计。不引入任何外部网关进程。**

裁定依据：用户 2026-11-03 决定（结合其实测反馈：部署使用复杂、美元计价、无积分制，与平台积分账本模型不匹配）；叠加许可证（AGPLv3+署名条款）与集成边界复杂度的评估（§6.2）。

剩余子决策（低紧急度，实施期拍板，不阻塞其他文档）：

| 编号 | 议题 | 推荐 |
|---|---|---|
| DECISION-24 | 自研网关是否平移旧 agentcore 出口网关代码为起点 | **已决（2026-11-03）：平移**（OpenAI 编解码与留痕已验证；重构渠道模型后并入） |
| DECISION-27 | 首批接入的上游供应商清单与顺序 | **已决（2026-11-03；2026-11-19 阶段 2 裁定更新）：百炼、DeepSeek、智谱、Kimi、MiniMax、OpenAI（含海外）**；跨境网络与密钥合规为渠道开通前置确认项；PoC-1 按全清单覆盖；Anthropic 移出首批，纳入前须独立核证 |

## 6.7 验证（PoC）计划与通过判据（对象=自研网关）

| # | 项目 | 方法 | 通过判据 |
|---|---|---|---|
| PoC-1 | 上游思考参数保真（百炼、DeepSeek、智谱、Kimi、MiniMax、OpenAI 六家，DECISION-27 2026-11-19 更新口径） | 内核→自研网关→上游；抓上游回显或以思考事件断言；覆盖开/关/三档与预算型 | 期望参数到达上游且行为断言通过；任一组合失败即修复后复测，不得带病上线 |
| PoC-2 | 用量与上游账单偏差 | 7 天样本：网关原生 usage/账本 vs 上游账单，内核事件仅对账 | 输入/输出/缓存 token 偏差 ≤0.5%（缓存口径归一后） |
| PoC-3 | 流式保真 | 长回复+工具调用+思考块混合流 | 首 token 延迟、分块顺序、思考/正文/工具事件无丢失错序 |
| PoC-4 | 延迟开销 | 同请求直连上游 vs 经自研网关 | P50 新增 ≤50ms、P99 新增 ≤150ms【示例阈值，可调】 |
| PoC-5 | 渠道故障转移 | 主渠道注入 5xx/超时 | 切换前重新检查轮次/余额/额度；同模型启用渠道等权随机且复用候选快照，每次实际尝试独立 retry_seq，重复用量不重复计费；已停止不得重试，错误显式 |
| PoC-6 | 官方扩展点与归因链 | 实现前验证官方公开 metadata/header 扩展能传 reply_id/request_id，且模型调用前、每次工具执行前均可挂云端守卫；覆盖标题/压缩/记忆等后台路径 | 伪归属、旧轮与漏预检均拒绝；耗尽后零新工具/模型/总结，仅已发出单次调用完成；公开钩子未核证或覆盖不全不得宣称通过，不另造 SDK 或第二网关 |

## 6.8 风险与缓解

| 风险 | 缓解 |
|---|---|
| 自研工作量（渠道聚合/重试为全新开发，旧仓没有） | 以旧出口网关为起点；能力范围严格限定 §6.5.1（复用账号计费域，不另建体系）；SELFBUILD 预算单列并受 GUARDRAIL-16 约束 |
| 参数适配错误（改错/丢字段） | 渠道映射表数据化 + DTO 白名单透传 + PoC-1 门禁 + 事件断言防线（REQ-MODEL-07） |
| 上游接口变更 | 渠道适配层独立模块（一渠道一文件）；哨兵测试覆盖已接入渠道的关键请求组装 |
| 网关单点 | 云端同部署面无特殊单点；渠道级故障转移缓解上游侧；多实例随云端整体弹性（P2 评估） |
| 日志与结算偏差 | 每小时对账告警（§5.5.3）；`business_gateway_call_record` 与 usage_record 以 request_id/reply_id 双键关联 |

## 6.9 接口登记（端点唯一登记处；2026-11-25 商业化域重构）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/v1/model-gateway/v1/chat/completions` | OpenAI 协议网关出口；四关联鉴权与计量见 §5.5.2 |
| POST | `/api/v1/model-gateway/anthropic/v1/messages` | Anthropic 协议网关出口；鉴权双头兼容，协议与用量映射沿用既有契约 |
| POST | `/api/v1/model-gateway/byok/v1/chat/completions` | OpenAI 协议 BYOK 独立出口；只记用量，不进轮次、守卫、结算与清扫 |
| POST | `/api/v1/model-gateway/byok/anthropic/v1/messages` | Anthropic 协议 BYOK 独立出口；白名单与上游编码见本节末 |
| POST | `/api/v1/me/byok/models` | 登录态；入参 `{base_url, protocol, api_key}`，返回 `{models:[{id}]}`；同时承担模型列表拉取与校验 |
| GET | `/api/v1/me/byok/providers` | 登录态返回供应商预设；代码资产 `db/byok_provider_presets.json`，不含密钥；返回 `icon_url` 品牌图标绝对地址 |
| POST / DELETE | `/api/v1/devices`、`/api/v1/gateway-tokens`、`/api/v1/gateway-tokens/{id}` | 设备注册、网关令牌签发与吊销；签发要求登录会话绑定设备与请求 `device_id` 一致 |
| GET | `/api/v1/models` | 登录态模型目录：业务默认值、系统计算的适配元数据与生效用户价格；返回 `provider/icon_url`，模型复用所属供应商品牌图标 |
| GET / POST | `/api/v1/admin/channels` | 渠道卡片列表与创建；创建落库前强制连接预检；返回 `provider_label/icon_url` |
| POST | `/api/v1/admin/channels/preflight` | 保存密钥前的一次性连接预检，不落库、不保存密钥 |
| PATCH | `/api/v1/admin/channels/{id}` | 重命名、轮换密钥、启停；自定义渠道可改地址与协议 |
| POST | `/api/v1/admin/channels/{id}/probe` | 探活并持久化时间、结果、HTTP 状态与耗时 |
| POST | `/api/v1/admin/channels/{id}/models/sync` | 只读同步候选，不自动写目录或上架 |
| POST / DELETE | `/api/v1/admin/channels/{id}/models`、`/api/v1/admin/channels/{id}/models/{model_id}` | 批量添加与单条移除；重复提交幂等跳过 |
| PATCH | `/api/v1/admin/channels/{id}/models/{model_id}` | 受理 `upstream_model_id` 或 `capabilities`（至少一项，缺省字段不修改）；平台模型 ID 不在请求中出现 |
| GET | `/api/v1/admin/channel-presets` | 六家供应商适配器摘要，不含连接技术字段编辑能力；返回 `icon_url` |
| GET | `/api/v1/admin/models` | 聚合模型状态、业务默认值、最终显示名与可空 `display_name` 覆盖、参考结构单价、用户价格与供应商成本价；返回 `provider/icon_url` |
| PUT | `/api/v1/admin/models/{model_id}/defaults` | 受理 `is_available/default_level` 与可选 `display_name`；缺省不修改显示名，空字符串清空覆盖，`default_window_ratio` 为已删除字段，请求携带即 400 |
| POST | `/api/v1/admin/model-prices`、`/api/v1/admin/time-bands`、`/api/v1/admin/provider-prices`、`/api/v1/admin/billing-items` | 用户价格、分时价、供应商成本价与计费项；前两类在模型配置抽屉维护，成本价默认收起 |
| GET / POST / PATCH | `/api/v1/admin/plans`、`/api/v1/admin/plans/{id}` | 当前套餐商品要素与上下架；PATCH 必须携带 `expected_config_version` |
| GET | `/api/v1/admin/trial-metrics` | 体验发放摘要 |
| GET | `/api/v1/public/plans` | 免登录返回当前在售套餐平铺字段与 `plan_id/config_version`，不返回版本集合 |
| POST | `/api/v1/orders` | 提交 `plan_id + config_version`；组织首购另提交组织名称与可选信用代码，不提交 `seats/channel` |

请求头沿用 `X-UWork-Reply-Id` 与 `X-UWork-Request-Id`。价格展示采用绝对参考结构单价（§5.2.2），不再指定基准模型。渠道管理响应包含非敏感的 `base_url/custom_base_url/custom_protocol/model_catalog/last_probe_*`；`base_url` 为按供应商适配器或自定义配置解析后的生效 API 地址（只读，不落库），不返回优先级、权重、重试策略；`model_catalog` 为 `{model_id, upstream_model_id, capabilities?}` 对象数组，`capabilities` 为运营标注的模型能力标签（`text/thinking/multimodal/embedding/rerank/speech/image/video`，非空时按固定顺序落库），仅列表展示、不参与路由与计费；平台模型 ID 创建后不可修改。

供应商与模型品牌图标由服务端 `static/model-icons` 统一提供，公开路径为 `/model-icons/{asset}`；接口返回按当前请求源生成的绝对 `icon_url`。模型图标复用所属供应商品牌图标，未知供应商返回 `null`，客户端与管理端使用通用模型图标回退，不缓存或推断模型 ID 前缀。管理端本地 Vite 代理与生产同源反向代理必须转发 `/model-icons` 到服务端，避免图片请求落入前端应用入口。

Anthropic 出口鉴权双头兼容：`x-api-key` 优先，回落 `Authorization: Bearer`；两类请求头在两口同义。上游协议由模型适配器解析，`openai` 转发至 `{base_url}/chat/completions`，`anthropic` 转发至 `{base_url}/v1/messages` 并附 `anthropic-version: 2023-06-01`，鉴权使用渠道密钥。入口协议与候选渠道协议必须一致，不一致显式 400 拒绝。Anthropic 请求 DTO 白名单为 `model/messages/system/max_tokens/stream/thinking/temperature/top_p`，白名单外顶层字段显式拒绝。用量映射为 `input_tokens/output_tokens → prompt_tokens/completion_tokens`、`cache_read_input_tokens/cache_creation_input_tokens → 缓存读/写`；流式在 `message_start` 吸收输入与缓存字段，在 `message_delta` 归并输出字段。

BYOK 出口必需头为 `X-UWork-Request-Id`、`X-UWork-Reply-Id`、`X-UWork-Byok-Base-Url`、`X-UWork-Byok-Key`，鉴权与现有网关出口的双头一致。密钥只随请求交给网关，云端不落盘、不保管、不进日志与审计；调用记录只存上游主机名，不存完整地址与正文。Anthropic BYOK 请求白名单为 `model/messages/system/max_tokens/stream/thinking/output_config/tools/tool_choice/stop_sequences/metadata/temperature/top_p` 共 13 字段，白名单外顶层字段显式拒绝；平台端点的 8 字段白名单不变。BYOK 错误码沿用网关码面，不新增错误码：`GATEWAY_TOKEN_INVALID`、`GATEWAY_PARAM_REJECTED`、`GATEWAY_CHANNEL_UNAVAILABLE`。

错误码（唯一登记）：`GATEWAY_TOKEN_INVALID`（401/403/404，会话无效、设备不属于当前账号/会话绑定设备不一致、设备或令牌不存在）、`GATEWAY_MODEL_NOT_FOUND`（404，模型不在可用目录或已下架并附原因）、`GATEWAY_CHANNEL_UNAVAILABLE`（503，无可用渠道或切换穷尽）、`GATEWAY_PARAM_REJECTED`（400，白名单外字段）、`GATEWAY_UPSTREAM_REJECTED`（400，上游拒绝用户参数，附 `http_status` 与脱敏摘要）、`BILLING_CALL_REPLAYED`（409，同 request_id 重放）、`MODEL_NOT_READY`（409，模型未上架或缺适配元数据、启用渠道、用户价格或供应商成本价）、`PLAN_CONFIG_CHANGED`（409，套餐配置在浏览与下单或编辑之间变化）。

可观测（2026-11-28）：actuator＋micrometer，指标 `uwork.gateway.call.duration`（结果、协议、是否流式）、`uwork.gateway.attempt`（结果、渠道）、`uwork.gateway.retry/switch/replay/conflict/reject/channel_fault`、`uwork.gateway.channel_health`；每次调用一行访问日志（request_id、reply_id、model_id、channel_id、protocol、stream、attempts、outcome、http_status、ttfb_ms、total_ms、四类 token、precision），不含正文、提示词与上游原始响应；结果取值 `ended／interrupted／rejected（上游拒绝用户参数）／unavailable（候选穷尽或均无该模型）`，尝试环终局失败同样留一行；`http_status` 为回给客户端的状态，`ttfb_ms` 为上游受理时延；`reject` 按错误码计（`GATEWAY_PARAM_REJECTED`、`GATEWAY_UPSTREAM_REJECTED`），`conflict` 计同 request_id 异摘要；指标端点只在既有内网边界暴露。体流空闲超时默认 180 秒（PoC-3 实测后再定）。

---

# 7. 账号与登录

> 元信息：角色=域设计·账号、注册与登录｜状态=基线 v2 起草（重写自基线 `06` 并落实补充裁定 2/3）｜更新=2026-11-18
> 上游：design README §2（REQ-ACCOUNT/REQ-ADMIN-08↔US 索引）｜关联：§5.3（计费主体）、§2.7（DDL）
> 已定案（用户确认 2026-11-03，不再列为待拍板）：账号只能通过注册产生，管理员不在后台直接建号；旧账号不迁入，无旧哈希兼容；「平台端」= 平台运营在管理端配置、全平台生效，企业单点登录不在本次范围；手机号、微信登录不删除、转为可配置通道（实现优先级 DECISION-25）。

---

## 7.1 身份模型（D-04 定案）

- 主键：`business_account.id`（short_id）；邮箱与手机号是唯一登录标识，不是主键。
- **邮箱 = 强制主标识**（必填、必验证、全局唯一；D-04 已定案）；手机号 = 可选辅助标识（填了必须唯一且验证）；微信 = 仅登录方式之一（unionid 识别，不作对外标识）。
- 实体：`business_account` / `business_account_identity`（登录方式凭证）/ `business_organization` / `business_membership` / `business_organization_invitation`（DDL 见 §2.7.1）。
- 不变式：`business_account` 行恒有已验证邮箱；手机号/微信注册在邮箱验证前只存在 `business_registration_ticket` 临时凭证（TTL 30 分钟，不入账号表）。
- 个人/组织是「账号 + 归属」两个维度；不存在「个人账号转组织账号」的操作。

### 7.1.1 内核运行时认证状态（Q12，2026-11-24）

`RuntimeAuthState` 是登录令牌与网关令牌的唯一来源：启动从 `UWORK_KERNEL_BEARER`、`UWORK_GATEWAY_TOKEN` 取初值；`snapshot()` 提供登录授权头与网关令牌；`update(login_token?, gateway_token?)` 在锁内原子更新并递增 `revision`。计费、诊断上送、网关模型构造均消费该状态，不再各自读环境变量。

本地端点 `PUT /v1/kernel/auth` 只注册到账号运行时，位于全局票据中间件之后、官方代理之前；引导运行时不可达。请求必须显式带 `x-uwork-kernel-ticket`，无票据或他账号票据返回 401。请求体 `{login_token?: string, gateway_token?: string}` 至少一个非空字段；省略表示不更新；空串、`null`、非法类型返回 422 `KERNEL_AUTH_INVALID`；双字段锁内原子更新。响应只返回 `{revision}`，不返回令牌、不写日志。

`RoundBilling.authorization()` 与诊断上送授权回调从同一状态取。网关模型只在构造时读取真实令牌；缺失返回 503 `KERNEL_AUTH_UNAVAILABLE`，绝不把占位串发往网关。已构造模型实例固定使用构造时令牌，不热更换；重签只在会话空闲期执行，在途旧令牌失败时本轮显式失败，下一轮前完成重签、吊销与状态推送。

**网关请求格式化（2026-12-01 补登记）**：DashScope OpenAI 兼容接口要求含 `tool_calls` 的 assistant 历史消息必须携带 `content`（空串亦可）；官方 `OpenAIChatFormatter` 在「仅思考＋工具调用、无正文」时输出 `content: null`，导致工具调用后的下一轮模型请求固定返回 `invalid_request`（AgentScope 官方同类 issue：agentscope-ai/agentscope-java#1270）。内核网关模型经官方扩展点注入 `GatewayChatFormatter`（继承官方格式化器，仅把 assistant 的 null content 补为空串），零 monkeypatch；行为由 `tests/test_gateway_formatter.py` 锁定。

### 7.1.2 登录恢复编排（US-CLI-84）

`auth.restore()` 返回 `{account, restore_status:"restored"|"logged_out"|"unavailable", detail?}`。App 是唯一启动恢复调用点，结果写 `authStore.restoreStatus`；邀请注册页只读统一状态，重试复用单飞 `restoreSession()`。顺序＝`ensureKernel()` 启动引导运行时→刷新 access→切换账号运行时。明确 401、refresh 复用、会话撤销才清 `auth-session.enc`；网络、5xx、内核启动、安全存储故障保留密文会话并返回 `unavailable`。

刷新开始记录 generation，响应落盘前复核账号与 generation；退出/切号使旧刷新失效。`saveSession=false` 时继续本次内存登录并返回 `session_persistence:"memory_only"`，渲染层提示「仅本次登录有效」，绝不降明文。access 有效期采用服务端 `expires_in`。认证 401 统一清内存登录态并通知渲染层跳登录一次；网络错误不登出。

## 7.2 登录与注册方式：平台可配置

### 7.2.1 配置项（唯一登记处；管理端界面见 REQ-ADMIN-08）

| 配置键 | 取值 | 默认 | 说明 |
|---|---|---|---|
| `login_methods.email_password` | 开/关 | **开（常量，不可关，见 §7.2.3）** | 邮箱+密码登录 |
| `login_methods.phone_password` | 开/关 | 关 | 手机号+密码登录（通道本体 P1，DECISION-25） |
| `login_methods.wechat` | 开/关 | 关 | 微信登录（通道本体 P1，DECISION-25） |
| `registration.email` | 开/关 | **开（常量，不可关）** | 邮箱注册 |
| `registration.open_registration` | 开/关 | 开 | 开放注册总开关（关闭时仅邀请注册路径可建号） |
| `registration.email_domain_allowlist` | 域名列表 | 空 | 非空时仅白名单域名可注册 |
| `registration.human_verification` | 关/Turnstile 形态 | 关 | 注册与找回的人机验证 |
| `login_page.default_method` | 方式枚举 | `email_password` | 登录页默认方式 |
| `login_page.method_order` | 方式列表 | `[email_password]` | 展示顺序 |

配置形态参照业界网关组件「注册设置/OAuth 设置」的开关式设计（仅形态参照；账号体系唯一真源在本平台，§6.3.2 注）。

### 7.2.2 配置的获取、生效与强制

- **公开配置接口**：`GET /api/v1/public/auth-config`（无需登录）→ `{version, login_methods, registration, login_page}`；带 `Cache-Control: max-age=60` 与 `ETag`；客户端登录/注册页按此渲染（被关闭的方式不渲染或置灰并说明）。
- **服务端强制**：每个登录/注册端点先校验对应开关，关闭即拒绝 `AUTH_METHOD_DISABLED` / `REGISTRATION_CLOSED`——**不能只靠界面隐藏**；开放注册关闭不影响邀请注册端点（§7.4）。
- **管理端配置写入**（2026-11-20 阶段 3 Q-1 裁定登记）：`GET/PUT /api/v1/admin/auth-config`（九项全量；版本化写入 `version+1`、`updated_by=操作人`，写审计）＋`GET /api/v1/admin/auth-config/impact-preview`（按待发布配置计算受影响存量账号数，场景见 §7.2.4）；常量项（§7.2.3）配置为关被拒——`AUTH_CONSTANT_REQUIRED`（§7.8 登记）。
- 生效延迟 ≤60s（缓存过期）；变更写审计并在管理端预览受影响存量账号数（如「仅用微信登录且未设密码的账号 N 个」）。

### 7.2.3 「邮箱/密码登录不可关闭」的结论（经用户授权的执行者结论）

**结论：不可关闭（实现为常量，配置接口恒返回开）。** 理由：所有账号强制绑定已验证邮箱，邮箱/密码是**人人可用**的登录与找回路径；若允许关闭，任何账号都可能落入「所有登录方式均不可用」的死角（换机、微信不可用、手机号回收等场景）。手机号、微信作为可配置通道关闭时，受影响账号始终保有邮箱/密码兜底。

### 7.2.4 配置变更对存量账号的影响

| 场景 | 处理 |
|---|---|
| 关闭微信登录，存量账号只用微信登录且未设密码 | 登录页引导「通过已验证邮箱设置密码」（邮箱验证码+新密码）；设置成功后即可密码登录 |
| 关闭手机号登录 | 该方式登录请求被服务端拒绝；已验证邮箱的账号不受影响 |
| 关闭开放注册 | 自助注册被拒（`REGISTRATION_CLOSED`）；**邀请注册仍然有效**（§7.4.2） |
| 已登录会话 | 不因方式关闭强制失效，保留至自然过期（refresh 按现行策略校验账号状态与 `policy_version`）；管理端可选「同时强制下线受影响会话」 |

## 7.3 注册流程

### 7.3.1 邮箱注册（主路径，P0）

```
输入邮箱 → 发验证码（6 位/5 分钟/60s 冷却/单邮箱 10 次每天）→ 校验
  → 设置密码（强度校验，Argon2id）→ 创建 business_account（email_verified_at=now）
  → 签发 access + refresh → 进入客户端
```

**票据计数与人机验证语义（2026-11-20 底座整改 T01/T02/T12 登记）**：验证码错误次数（`attempt_count`）在独立短事务内提交——注册事务被拒后失败计数不回滚；达到阈值后正确验证码亦不能建号，失败不产生账号/试用/会话。`registration.human_verification` 开启时（Turnstile，沿用 §7.2.1 已登记形态，不另选服务商）：注册请求码与找回入口由服务端按官方 Siteverify 验证（有效性、单次使用、hostname/action），验证证明绑定业务动作与目标请求；验证码票据携带已验证事实，原始证明 token 不落库不入日志，仅 `business_registration_ticket.human_verification_digest` 存摘要防并发重复使用（§2.7.1 唯一键兜底）；未获准联网或缺部署标识的环境拒绝启用该方式（`HUMAN_VERIFICATION_UNAVAILABLE`），不静默降级为 off。Electron file 页面不承载验证页，走所属栈托管的受控 HTTPS 验证页与独立验证窗口（`GET /api/v1/auth/human-verification`，§7.8）。

- 域名白名单与人机验证按 §7.2.1 配置生效；未验证邮箱不产生 `business_account` 行。
- 开放注册关闭且无有效邀请：注册入口提交即被服务端拒绝。

### 7.3.2 手机号注册（可配置通道，P1）

流程：输入手机号 → 短信验证码校验 → 若手机号已存在返回「已注册，去登录/找回」→ 创建临时凭证（30 分钟有效，不产生账号行）→ **强制进入「绑定邮箱」页（不可跳过、不可关闭）** → 邮箱验证通过 → 同事务创建账号（手机号与邮箱均已验证）→ 签发会话。用临时凭证而非先建账号，避免「有手机号没邮箱」的半账号状态与中途放弃的垃圾账号。默认关闭；开启后强制绑邮箱规则不变。

### 7.3.3 微信登录（可配置通道，P1）

流程：拉起微信授权 → 后端换取访问令牌并取 `unionid/openid/头像昵称` → 查身份表（provider=wechat，external_id=unionid）：命中→直接登录；未命中→「绑定」分支——全新用户=强制绑邮箱后建号并写微信身份；已有账号且用户已登录（在设置里发起）=校验后写入微信身份（unionid 已被他人绑定则拒绝）；已有账号但未登录且邮箱已注册=**双证要求**（向该邮箱发验证码 + 当前微信授权同时通过才绑定，禁止仅凭邮箱验证码接管）。unionid 缺失（应用未绑开放平台）：允许登录但身份用 openid 并标记「仅限本应用」，界面明示「换设备/换应用需重新绑定」，不得声称「微信账号已打通」。头像昵称仅作展示默认值（头像地址会失效，登录时转存）；unionid 冲突拒绝自动合并走人工申诉。默认关闭。

## 7.4 组织邀请注册（一步流程）

### 7.4.1 谁能邀请、邀请什么

- 邀请人：该组织 `owner/admin`；按**邮箱**邀请（不做手机号邀请——号码回收越权风险，基线复审已删）；邀请时指定角色 `admin/member`。
- 批量邀请：管理端上传 CSV（邮箱+角色）逐行生成邀请——**MVP 必须**（旧企业客户迁入依赖，REQ-MIGRATION-01）。

### 7.4.2 被邀者未注册：一步完成「建账号 + 加入组织」

```
邮件链接（一次性 token，哈希存储，72h）
  → 注册页：邮箱已预填且锁定（= 被邀邮箱）
  → 设置密码 → 同一事务：创建账号（email_verified_at=now）+ 创建 membership(active)
  → 签发会话进入客户端（默认进入组织工作区引导）
```

**免邮箱验证码的结论：免。** 理由：邀请链接一次性、短时效、只存哈希、且**点击发生在被邀邮箱的收件箱内**——邮箱可达性与控制权已被证明，再发验证码是重复验证；注册后平台补发欢迎邮件（不阻塞流程）。该路径在开放注册关闭时**仍然有效**（建号授权来自组织邀请，不来自开放注册开关）。

**邀请链接载体（2026-11-22 阶段 4 Q-1/P-7 裁定登记）**：邮件链接指向 server 托管受控 HTTPS 落地页 `GET /invite/{token}`（human-verification.html 先例；公开无登录态），落地页经自定义协议 `uwork://` 唤起客户端——**唤起参数仅携 token、不携任何凭证**；建号/设密/会话签发全部在客户端完成，会话不落浏览器。无客户端环境（协议唤起失败）时落地页降级为下载引导。已注册账号点链接同样经落地页唤起→客户端内完成接受（§7.4.3）。

### 7.4.3 被邀者已注册

登录（任意已启用方式）→ 打开邀请 → 校验当前账号已验证邮箱 == 被邀邮箱（不一致 `INVITATION_EMAIL_MISMATCH`，提示用被邀邮箱登录）→ 接受 → 新增 `membership`，保留个人身份。

### 7.4.4 邀请生命周期与操作

| 状态 | 迁移 | 操作 |
|---|---|---|
| pending → accepted | 被邀者完成流程 | — |
| pending → expired | 72h 到期 | 定时任务＝每日 `InvitationExpiryJob`（`status='pending' AND expires_at<now` 置 expired；读取时惰性兜底保留；调度白名单显式四任务清单：ReconcileJob/RenewalRetryJob/SubscriptionExpiryJob/InvitationExpiryJob，不放宽任意任务——2026-11-22 整改登记补实现口径） |
| pending → revoked | 邀请人撤销 | 立即失效 |
| 重发 | 复用 pending 记录重置过期时间并重发邮件（同组织同邮箱仅一条 pending，部分唯一索引） | 幂等 |

### 7.4.5 边界

| 场景 | 行为 |
|---|---|
| 席位已满 | `ORG_SEAT_FULL`，提示管理员扩容（升级组织套餐） |
| 邮箱不一致 | `INVITATION_EMAIL_MISMATCH`，提示切换账号 |
| 重复邀请 | 幂等：复用未过期邀请重新发信 |
| 已是成员 | 幂等返回（提示已是成员） |
| 邀请角色非法 | 仅 admin/member（owner 只能转让，不能邀请产生） |
| 邀请不存在 | `INVITATION_NOT_FOUND`（token/ID 寻址无命中；2026-11-22 阶段 4 Q-2 登记） |

### 7.4.6 旧企业客户迁入流程（REQ-MIGRATION-01，运营操作手册级）

```
1. 运营在新平台管理端创建组织（名称对齐旧组织体；统一社会信用代码可选）
2. （可选）为组织开通过渡期组织套餐与席位
3. 上传成员清单 CSV（旧成员邮箱 + 目标角色；来源=旧 agentcore 组织成员导出）
4. 批量生成邀请并逐个发送邮件（走 §7.4.2 一步流程）
5. 成员陆续注册/接受；运营看板核验「名单 vs 已加入 vs 席位」差异
6. 对未响应者重发（≤3 次）；逾期未响应名单回告客户方负责人。**重发语义（2026-11-22 整改登记）**：与组织侧重发同源——复用 InvitationService.resend（轮换 token、重置 72h、邮件正文含 `/invite/{token}` 链接）；≤3 计数口径保留在迁入侧
7. 全员或约定截止后标记「迁入完成」，全程审计留痕
```

**迁入工具端点（2026-11-20 阶段 3 Q-1 裁定登记；operator 鉴权＋写审计）**：`GET /api/v1/admin/org-migrations/{org_id}`（核验看板：名单 vs 已加入 vs 席位差异＋各邀请重发计数）、`POST .../resend-pending`（对未响应者重发，单邀请 ≤3 次、超限拒绝并提示回告客户方负责人）、`POST .../complete`（标记迁入完成）。**迁入 CSV 建邀请（2026-11-22 阶段 4 T04 登记，§7.4.6 步骤 3~4 的 HTTP 化）**：`POST /api/v1/admin/org-migrations/{org_id}/invitations`（multipart CSV，邮箱＋角色逐行；与组织侧 `POST /api/v1/organizations/{id}/invitations` 同源——同一 InvitationService 校验/发信/失败清单，运营侧无第二套规则；重发 ≤3 计数沿用审计行口径不变）。不迁移旧组织体与用户数据（红线：全程无旧数据写入路径）。

**运营建组织与过渡套餐代开端点（2026-11-22 阶段 4 Q-1 裁定登记；operator＋写审计）**：`POST /api/v1/admin/organizations`（迁入步骤 1 的 HTTP 化：运营建组织，名称对齐旧组织体、credit_code 可选；**与建团首购（§7.4.7）为仅有的两个组织创建路径**，无免费空组织入口；可指定 owner 账号，已被占用账号拒 `ACCOUNT_ALREADY_IN_ORGANIZATION`；同名组织允许开通，见 §7.4.7）、`POST /api/v1/admin/organizations/{id}/subscriptions/grant`（迁入步骤 2：过渡套餐代开=直接建 active 订阅＋席位＋审计，**线下收款、无订单链、不入月度订单收入**（Q-5）；履约写入与建团首购收敛为同一函数，§5.12）。

### 7.4.7 自助开通组织（US-ENT-15，P0；2026-11-07 源文档同步增补；2026-11-07 调研轮改判=付费前置建团）

- **入口与前置（2026-11-07 调研轮改判，用户裁定：参考 Qoder/WorkBuddy 付费建团口径）**：已登录且邮箱已验证、**当前无组织归属**的个人账号在 uwork-console 企业管理入口「开通组织」发起**建团首购**：选择固定席位的 organization 套餐→支付（下单/回调链同 US-CLI-42 与 US-ENT-16）；**不再提供免费空组织路径**。组织名称必填，统一社会信用代码 `credit_code` 可选登记（字段已登记于 DDL）。**认证口径（P-4 已裁，不变）**：MVP 仅登记，不做唯一性/真实性校验、不阻塞任何功能、不引入审核流与外部集成；正式认证=P2 演进位。**数量/频率限制不引入**（Qoder/WorkBuddy 均未查得公开数量上限与频率限制；付费即门槛与留痕；调研与裁定记录见 research-org-onboarding-2026-11.md）。
- **下单资料快照**：发起支付前，订单、business_key 与 `business_order.purchase_context` 必须同事务持久化。purchase_context 为购买资料快照，purchaser_account_id 由已验证登录身份写入；建团与续购仍按既有订单主体、order_type 和套餐 audience 判定。组织订单保存现有 organization_id 或建团所需 organization_name、可选 credit_code；席位来自所选套餐快照，请求不接收 `seats`。个人订单的组织字段为空。名称/信用代码/席位按既有约束校验，不存凭证。快照创建后不可修改；同 business_key 参数不同拒绝，参数相同回读原订单。异步回调只读取订单快照，不依赖进程内存、客户端再次提交或支付渠道回传组织资料；重启、重试和重复回调均使用同一快照。
- **回调建团（单事务）**：支付回调验签+幂等通过后同事务创建 `business_organization`（`status='active'`）+ 发起者 `business_membership`（`role='owner', status='active'`）+ 组织订阅（`active`）+ 首购批次入账，**席位即时生效**；写审计（建团+订阅两事件，actor=发起账号）。**订单承载**：建团首购订单以下单账号为主体（`business_order.owner_type='account'`、`owner_id`=下单账号），仅在 `business_plan.audience='organization'`（由套餐快照受众判定）、`order_type='first'` 且订单主体为 account 三项同时满足时进入建团首购分支；订阅与计费主体在回调事务内落到新组织（`owner_type='organization'`）。与 §7.4.2 一步流程同库同约束。
- **现有组织续购**：由本组织 active 的 owner/admin 发起，订单主体为 `organization`、owner_id 为原组织 ID；不套用建团首购的“无组织归属”前提。订阅到期后的 first 订单在组织主体锁内校验无 active/past_due 占位，再创建新订阅与积分批次、恢复席位；组织 ID、所有者与成员关系原样保留，不再次创建组织。有效期内续费走 renewal，配置版本和支付幂等同 §5.12。
- **归属校验（P-3 已裁，不变）**：MVP 一账号同一时刻至多归属一个组织——`uq_membership_one_org_per_account` 账号级唯一约束兜底（DDL 见 §2.7.1；占用态=active/suspended/leaving，invited/left 不占用）；**下单时与回调时双重校验**，已有归属拒绝 `ACCOUNT_ALREADY_IN_ORGANIZATION`（既有码，接受第二个组织邀请同拒）；多组织归属=P2 演进位。回调时校验失败（极小概率：支付窗口内账号经邀请归属了他组织）→ 订单置 payment_conflict（保留 paid_at/金额/原因），不发积分不建团、转人工处置（US-PLT-15 可查），不自动原路退回。
- **存续态（订阅到期未续 `canceled`，P-7 到期即停）**：组织回到**无套餐 0 席位**——既有「未购套餐」机制原样保留为到期后存续态：新邀请被 `ORG_SEAT_FULL` 拦截并引导续费/重新购买；已购积分批次按自身有效期独立计算（D-03）；组织空间消耗按预检拦截口径照旧（US-CLI-46）；重新购买按彼时在售套餐首购恢复（同 US-CLI-73「降级=到期重购」口径精神）。席位/暂停/解散机制（§7.11）不变。
- **组织名称（P-10 已裁，不变）**：仅长度/字符集校验（失败拒 `ORG_NAME_INVALID`，2026-11-22 阶段 4 Q-2 登记），不做内容审核；**同名组织允许开通**（schema 无唯一约束，US-ENT-15 分场景边界行）；命名滥用走举报与运营处置（审计可查、账号停用）。改名/补充信用代码=owner/admin 操作，写审计（前后值）。
- **双路径（P-2 已裁：US-ENT-15 升 P0，GA 出口必须，不变）**：新客自助**付费开通**（本节）与旧企业客户运营迁入（4.6）为并行双路径；两侧创建的组织同构（同一实体与约束），迁入专用流程不复用自助开通入口。
- **协议条款（2026-11-07 调研轮配套）**：用户协议须包含禁止恶意注册、批量注册与滥用开通组织的条款（业界惯例，钉钉/飞书/企业微信/扣子/Trae 等均有对应条款；条款文本随法务，不在本文展开）。
- **平台暂停组织**（`status='suspended'`，运营支持场景执行）：成员的组织空间访问预检拒绝（下次请求即时拒绝，§7.11 方案 A），个人面不受影响；恢复置回 `active` 并写审计。

## 7.5 密码与凭证安全（无旧哈希升级）

| 项 | 规则 |
|---|---|
| 哈希 | **Argon2id（memory 64MB / iterations 3 / parallelism 4）唯一算法**；新平台账号全部新哈希，**无旧 BCrypt 兼容升级路径**（旧账号不迁入） |
| 强度 | ≥10 字符、禁纯数字/纯字母、弱口令表校验；不强制定期改密 |
| 限流 | 单账号 5 次/15 分钟、单 IP 20 次/小时；超限锁定并邮件通知。运营登录入口（§7.10）同口径：IP 计数按入口分别统计（公共 `auth.login`／运营 `auth.admin_login`），账号失败锁定按两入口合计（同一密码面，换入口不清零） |
| 会话 | access 15 分钟（含账号 id/受众/`policy_version`）；refresh 30 天轮换+复用检测；客户端 refresh 由桌面主进程经 OS 保护密钥加密存 `auth-session.enc`（§3.2 整改计划，2026-11-20 登记；renderer 不可得）。**稳定会话与轮换历史分离（2026-11-20 底座整改 T02）**：`business_auth_session.id` 为一次登录生命周期的稳定标识，正常刷新不撤销会话、不使在途轮失效；轮换历史独立于 `business_auth_refresh_token`（`token_hash` 唯一、`parent_id` 链、`consumed_at` 原子消费）；会话与 refresh 均 30 天滚动推进；写锁序统一为账号→稳定会话→refresh 历史；网关新准入同时复核会话撤销/到期与账号当前 `policy_version`/状态，不能只修刷新接口。**会话域（2026-11-23 运营端双入口计划 T2 登记）**：稳定会话行记 `channel`（`user`=公共登录方式签发，`admin`=运营登录端点签发）；refresh 轮换沿稳定会话行续签，域不漂移；管理端接口仅接受 `admin` 域（§7.10） |
| 失效 | 改密/重置/被移除组织/策略版本变更 → `policy_version+1`，旧 refresh 立即失效（按新会话结构撤销稳定会话整体；复用已消费 token 的撤销先提交再返回 401，不随异常回滚）。例外：运营入口改密为最小闭环，当前会话不强制失效（§7.10） |
| 防枚举 | 注册/找回/登录错误文案不区分「不存在」与「密码错」 |
| 审计 | 登录成功/失败/锁定/改密/邀请接受全量记录（IP/方式/结果） |
| 登录态改密 | 旧密码验证+新密码强度规则同注册+须异于当前密码；成功后 `policy_version+1` 全部会话失效（含其他设备）；无密码账号走「设置密码」流程（`/password/set`，邮箱验证码确认，免旧密）——US-CLI-74（2026-11-10 同步轮增补；尝试与登录同量级限流） |

## 7.6 找回、合并、换绑、注销（P1 项）

- 找回密码（P0）：仅已验证邮箱；重置链接一次性 30 分钟；重置使全部旧 refresh 失效；不泄露邮箱存在性。
- 账号合并（P1）：四前提（双标识已验证、双通道可控、已登录方发起二次确认、无在途订单与组织管理员身份）；主账号吸收；`merged` 终态+墓碑邮箱；30 天人工回滚；禁止仅凭同手机号/同昵称自动合并。
- 换绑（P1）：换邮箱双验、换手机三证、解绑微信前须已设密码；旧会话失效；全程审计。
- 注销（P1）：30 天冷静期、owner 先转让、在途订单阻止、邮箱 90 天不可重用、流水去标识化保留。
- **注销前置增补（2026-11-10 同步轮，US-CLI-10 与 US-CLI-73/US-PLT-18 同口径收口）**：注销前置校验追加 ① 存在活跃个人订阅（`active`/`past_due`）→ 阻止并引导先退订或等待到期；② 最后一名在任 operator → 阻止（复用 `LAST_OPERATOR_PROTECTED`）；冷静期内账号可登录、消费照常、可撤销。
- 修改密码（P1，US-CLI-74；2026-11-10 同步轮增补）：规则见 §7.5「登录态改密」行；端点见 §7.8。

## 7.7 场景期望结果表（配置组合 × 场景）

| # | 场景 | 配置 | 期望结果 |
|---|---|---|---|
| SCENARIO-01 | 默认配置邮箱注册+登录 | 全默认 | 注册成功建号；邮箱/密码登录成功；登录页只展示邮箱方式 |
| SCENARIO-02 | 关闭开放注册后的自助注册 | `open_registration=off` | 自助注册提交被服务端拒（`REGISTRATION_CLOSED`）；界面无注册入口或置灰 |
| SCENARIO-03 | 关闭开放注册后的邀请注册 | `open_registration=off` + 有效邀请 | 链接打开→设密码→一步建号+加入组织成功（免验证码） |
| SCENARIO-04 | 关闭微信登录后的存量无密码账号 | `wechat=off`（曾开） | 该账号微信登录被拒；登录页引导「邮箱验证码设置密码」；设置后密码登录成功；此前已登录会话不受影响 |
| SCENARIO-05 | 邀请邮箱不一致 | 任意 | 接受时 `INVITATION_EMAIL_MISMATCH`，提示用被邀邮箱登录 |
| SCENARIO-06 | 席位已满时的邀请接受 | 组织套餐席位用尽 | `ORG_SEAT_FULL`，不建 membership；提示管理员扩容；已注册者邀请保留 pending 可重试 |
| SCENARIO-07 | 邮箱域名白名单 | `allowlist=[corp.example]` | 白名单外邮箱注册被拒（`REGISTRATION_DOMAIN_BLOCKED`），界面即时提示 |

## 7.8 接口契约（摘要；字段级契约登记在所属模块节，不设 contracts 资产）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/public/auth-config` | 免登录；登录/注册方式配置+版本（§7.2.2） |
| POST | `/api/v1/auth/register/email` | 邮箱注册（验证码+密码；受开放注册与白名单约束） |
| POST | `/api/v1/auth/register/email/request-code` | 请求注册验证码（按来源限流＋验证码票据；语义见 §7.5 正文。2026-11-21 审计补登——实现先行未登记路径行） |
| POST | `/api/v1/auth/register/invited` | 邀请注册（邀请 token+密码；一步建号+加入；不受开放注册开关限制） |
| POST | `/api/v1/auth/login/email` / `/login/phone` / `/login/wechat` | 各方式登录；关闭的方式返回 `AUTH_METHOD_DISABLED` |
| POST | `/api/v1/auth/refresh` | 稳定会话刷新轮换：消费 refresh 历史、签发新对、复用检测撤销稳定会话（语义唯一登记在 §7.5，本行为路径补登；2026-11-21 审计补登） |
| POST | `/api/v1/auth/password/reset` · `/password/reset/confirm` | 找回：请求重置链接（202 受理）→ 一次性令牌＋新密码确认；成功 `policy_version+1` 全会话失效。`/password/set`（无密码账号设密，邮箱验证码）为 P1 阶段登记、当前未实现（2026-11-21 审计核对标注） |
| POST | `/api/v1/auth/password/change` | 登录态修改密码（US-CLI-74，2026-11-10 同步轮增补；旧密验证+强度规则 §7.5；成功 `policy_version+1` 全会话失效） |
| PATCH | `/api/v1/organizations/{id}/members/{account_id}/role` | 成员角色变更（US-ENT-17，2026-11-10 同步轮增补；owner/admin 操作；目标为 owner 拒 `ORG_OWNER_TRANSFER_REQUIRED`（复用，owner 仅可经转让变更）、变更自身拒 `ORG_ROLE_SELF_CHANGE_FORBIDDEN`、降级致组织无 active admin/owner 拒 `ORG_LAST_ADMIN_REQUIRED`；`membership_version+1` 下次请求即校验；行锁串行化+审计） |
| GET/POST | `/api/v1/organizations/{id}/invitations` | 邀请列表（四态）/创建（单个＋CSV 批量 multipart，逐行校验、失败行清单不静默丢弃，US-ENT-03；owner/admin；GET 合并登记=2026-11-22 阶段 4 Q-1） |
| POST | `/api/v1/invitations/{token}/accept` | 接受邀请（已注册账号路径） |
| POST | `/api/v1/invitations/{token}/resend` · DELETE（撤销） | 邀请管理（重发重置过期幂等；**组织管理侧重发无次数限制**——≤3 次上限仅迁入工具 resend-pending（§7.4.6），两侧口径不混用） |
| GET | `/api/v1/organizations/{id}` | 组织详情：名称/信用代码/状态＋席位三数（总量/active 已用/pending 邀请数，§7.11 口径）（2026-11-22 阶段 4 Q-1 登记） |
| GET | `/api/v1/me/organization` | 当前会话组织归属与角色（无归属空响应）；返回体含**成员可见授权模型集摘要 `allowed_model_ids`**（member 不可读 policy 端点，授权集经本端点下发——console 企业域门控与客户端组织页/授权模型置灰视图共用数据源，US-ENT-09 界面层）（2026-11-22 阶段 4 Q-1 登记）；**另含本人当期额度行 `quota{period,quota_credits,used_credits,remaining_credits}`**（member 不可读管理面 quota 端点，客户端组织页额度展示数据源——实现既有字段回写登记，2026-11-22 整改登记）；**另含成员可见授权能力集摘要 `allowed_capability_ids`**（与 allowed_model_ids 同型下发——客户端市场页「组织未授权」置灰与安装禁用视图数据源，US-CLI-35/US-ENT-09 界面层；2026-11-23 阶段 5 Q-1 登记）；**另含成员可见策略摘要 `custom_capability_disabled`**（§3.12.3 内核双层强制之内核层数据源——内核经控制面以调用方令牌核验后拒绝三方式创建，T-b06 绕界面直调内核负例的判定字段；2026-11-23 阶段 5 T-b06 登记） |
| GET | `/api/v1/organizations/{id}/members` | 成员列表（owner/admin）（2026-11-22 阶段 4 Q-1 登记） |
| DELETE | `/api/v1/organizations/{id}/members/{account_id}` | 移除成员（US-ENT-05；owner/admin；目标 owner 拒 `ORG_OWNER_TRANSFER_REQUIRED`；active→leaving→left＋membership_version+1、席位即时释放；锁序 §7.12）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/organizations/{id}/leave` | 自助退出（US-ENT-06；owner 退出拒 `ORG_OWNER_TRANSFER_REQUIRED`；即时失效同 §7.12）（2026-11-22 阶段 4 Q-1 登记） |
| GET | `/invite/{token}` | 邀请受控落地页（公开无登录态；`uwork://` 唤起客户端**仅携 token 不携凭证**；无客户端环境降级为下载引导——语义 §7.4.2，P-7）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/admin/organizations` | 运营建组织（operator＋审计；§7.4.6 迁入步骤 1；可指定 owner 账号，被占用拒 `ACCOUNT_ALREADY_IN_ORGANIZATION`）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/admin/organizations/{id}/subscriptions/grant` | 过渡套餐代开（operator＋审计；直接建 active 订阅＋席位，无订单链、不入月度订单收入——§7.4.6/Q-5）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/admin/organizations/{id}/suspend` · `/restore` | 平台暂停/恢复（operator＋审计；§7.11 方案 A）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/admin/orders/{id}/conflict-resolution` | payment_conflict 人工处置（Q-1b：仅线下处置确认——运营线下完成退款/客户协商后标记已处置（终态 closed）＋审计；平台侧零资金操作、无手动履约分支；语义 §5.12）（2026-11-22 阶段 4 Q-1 登记） |
| POST | `/api/v1/organizations` | 组织开通-建团首购（US-ENT-15；2026-11-07 调研轮改判=付费前置）：不再作为免费直调端点——由 organization 套餐下单/支付回调链触发，回调事务内同事务建组织+owner 成员关系+订阅（幂等，同 `out_trade_no` 仅一次建团）；单归属校验（P-3，下单+回调双重）失败返回 `ACCOUNT_ALREADY_IN_ORGANIZATION`（2026-11-07 设计轮增补，2026-11-07 调研轮改写语义） |
| PATCH | `/api/v1/organizations/{id}` | 组织信息维护（改名/补 `credit_code`；owner/admin；审计前后值；credit_code 仅登记不校验，P-4）（2026-11-07 设计轮增补） |
| POST | `/api/v1/admin/auth/login` | 运营登录端点（2026-11-23 运营端双入口计划 T2 登记；console 运营入口 `/ops/login` 的唯一会话来源，管理端不再消费公共登录会话）：body `{email,password}`；复用公共登录的凭据校验、账号锁定与限流口径（§7.5）；凭据有效但非 operator → 403 `ADMIN_FORBIDDEN`；成功签发**会话域 `admin`** 的稳定会话（access/refresh 语义同公共会话，刷新沿会话行续签、域不漂移）并写审计 `auth.admin_login`；**管理端鉴权拦截器对本路径豁免**（登录前无 admin 域令牌），爆破面凭限流与账号锁定收敛 |
| GET | `/api/v1/admin/accounts?query=<邮箱前缀>` | 运营账号列表（US-PLT-18；2026-11-23 运营端双入口计划 T3 登记）：`{items:[{id,primary_email,display_name,status,platform_role,created_at}]}`（元数据级，不含凭据），邮箱前缀检索（与邮箱同口径归一、大小写不敏感，`%`/`_` 按字面量匹配；已注销账号不列，与寻址 404 同口径），创建时间倒序至多 200 行；console `/ops/accounts` 数据源 |
| POST / DELETE | `/api/v1/admin/accounts/{id}/platform-role` | 运营角色授权 / 回收（US-PLT-18；仅 operator；回收自身拒 `OPERATOR_SELF_REVOCATION_FORBIDDEN`）（2026-11-07 设计轮增补；2026-11-23 运营端双入口计划 T3 实现收口）：授权=对**已注册账号**置 `platform_role='operator'`（不建号，D-04 不动），已是 operator 幂等；回收=置回 `none`；目标不存在或已注销 → 404 `ACCOUNT_NOT_FOUND`；回收将致无在任 operator → `LAST_OPERATOR_PROTECTED`；校验顺序见 §7.10；写审计 `operator.role.granted` / `operator.role.revoked`（before/after） |
| POST | `/api/v1/admin/accounts/{id}/disable` · `/restore` | 运营账号停用 / 恢复（两个独立动作；最后一名在任 operator 拒 `LAST_OPERATOR_PROTECTED`）（2026-11-07 设计轮增补；2026-11-23 运营端双入口计划 T3 实现收口）：停用=`status` 置 `disabled` 并撤销该账号全部稳定会话（残留 access 即时失效），恢复=置回 `active`（会话不复活，须重新登录）；目标不存在或已注销 → 404 `ACCOUNT_NOT_FOUND`；停用后平台须仍有在任 operator，否则 `LAST_OPERATOR_PROTECTED`；写审计 `operator.disabled` / `operator.restored`（before/after） |
| PUT | `/api/v1/admin/me/password` | 运营改密（US-PLT-18；2026-11-23 运营端双入口计划 T4 登记）：body `{old_password,new_password}`；旧密码错 → 401 `AUTH_INVALID_CREDENTIALS`；强度规则同注册（§7.5，违规 400 `WEAK_PASSWORD`）；**最小闭环——不递增 `policy_version`，当前会话不强制失效**（区别于公共 `/api/v1/auth/password/change` 的全会话失效）；写审计 `operator.password_change`（不记新旧密码）。**console 侧口径（T7 实现收口）**：本端点的 401 表达「旧密码错误」这一业务否定，HTTP 封装不按会话失效处理（问题体原样呈现、不清令牌不跳转），区别于其余端点「带令牌 401＝会话失效」；成功后前端引导重新登录 |
| GET/PUT | `/api/v1/admin/auth-config` · `POST /api/v1/admin/auth-config/impact-preview` | 登录配置管理端（2026-11-20 阶段 3 Q-1 裁定登记；§7.2.1 唯一登记处为键名真源；常量项置关拒 `AUTH_CONSTANT_REQUIRED`；impact-preview=按待发布配置统计受影响存量账号数。**2026-11-20 底座整改 T01 改登记：预览改 POST**（原 GET body 违反方法语义，F36-5）；后端、消费方与测试同步切换，不留双协议） |
| GET | `/api/v1/admin/org-migrations/{org_id}` · `POST .../resend-pending` · `POST .../complete` · `POST .../invitations` | 组织迁入工具端点（2026-11-20 阶段 3 Q-1 裁定登记；operator 鉴权＋写审计；语义见 §7.4.6：核验看板/重发 ≤3 次/标记完成，全程无旧数据写入路径；`POST .../invitations`＝迁入 CSV 建邀请，2026-11-22 阶段 4 T04 登记，与组织侧邀请端点同源） |
| POST | `/api/v1/auth/logout` | 当前会话登出（2026-11-20 底座整改 T01 登记）：仅撤销当前 Bearer 对应稳定会话；本地退出先使客户端不可再执行并清除本地凭据，网络不可达时明确提示服务端撤销未确认 |
| GET | `/api/v1/auth/human-verification` | 人机验证受控页面入口（2026-11-20 底座整改 T12 登记；所属栈托管 HTTPS 验证页，公开配置仅暴露站点标识/模式，不下发验证私钥；Electron file 页面不承载，走独立验证窗口） |
| GET | `/api/v1/admin/mail-config/summary` | 邮件配置只读摘要（2026-11-20 底座整改 T12 登记；凭据仅返回「已配置」，永不回显） |

**会话响应字段（2026-11-28 补登）**：公共登录、注册、运营登录与刷新共用 `AuthSessionResponse`，字段为 `account_id`、`display_name`、`access_token`、`refresh_token`、`expires_in`；`display_name` 取自 `business_account.display_name`，刷新时按锁定账号行返回最新值，供客户端账户浮窗与侧栏显示用户名。

错误码：`AUTH_METHOD_DISABLED`、`REGISTRATION_CLOSED`、`REGISTRATION_DOMAIN_BLOCKED`、`ACCOUNT_EMAIL_TAKEN`、`INVITATION_EMAIL_MISMATCH`、`INVITATION_EXPIRED`、`ORG_SEAT_FULL`（`AUTH_EMAIL_NOT_VERIFIED` 已于 2026-11-10 删除——现流程不存在未验证邮箱账号态，无产生路径）；新增（2026-11-07 设计轮增补，本节登记）：`ACCOUNT_ALREADY_IN_ORGANIZATION`（已归属其他组织时建团首购开通组织/接受第二个组织邀请，P-3 落地拒绝码）、`OPERATOR_SELF_REVOCATION_FORBIDDEN`、`LAST_OPERATOR_PROTECTED`（US-PLT-18 自我保护负例）；新增（2026-11-10 同步轮增补，US-ENT-17/US-CLI-74/US-CLI-10 承载，见 audit-us-2026-11 §3 裁定）：`ORG_ROLE_SELF_CHANGE_FORBIDDEN`（成员角色变更操作者=目标）、`ORG_LAST_ADMIN_REQUIRED`（降级将致组织无 admin 且无 owner 在任）；`ORG_OWNER_TRANSFER_REQUIRED` 复用扩展语义=owner 角色不可直接变更、须先经转让（US-ENT-17）；新增（2026-11-18 阶段 1 计划审核轮登记，承载 US-CLI-01/02/03）：`VERIFICATION_CODE_INVALID`（验证码错误/过期）、`VERIFICATION_CODE_RATE_LIMITED`（60s 冷却与每日上限）、`WEAK_PASSWORD`（注册与重置的强度规则拒绝）、`AUTH_INVALID_CREDENTIALS`（登录失败统一文案，防枚举）、`AUTH_LOCKED`（连续失败锁定，含剩余时间）、`AUTH_RESET_TOKEN_INVALID`（重置链接过期/已用）；新增（2026-11-20 阶段 3 裁定登记，Q-2）：`ADMIN_FORBIDDEN`（非 operator 访问 `/api/v1/admin/**` 全端点一律 403，拦截器口径），`AUTH_CONSTANT_REQUIRED`（登录配置常量项〔§7.2.3〕配置为关被拒）；新增（2026-11-22 阶段 4 Q-2 裁定登记，本节）：`ORG_ACCESS_DENIED`（组织端点鉴权统一拒绝——非本组织成员/成员非 active/无所需 owner/admin 管理角色；P-2=服务层逐请求实时校验 membership 当前 status＋role，不引角色缓存、不做网关旁路）、`ORG_NOT_FOUND`（组织寻址无命中）、`ORG_MEMBER_NOT_FOUND`（目标成员不存在或不属本组织）。其余阶段 4 新增码分域落节：`INVITATION_NOT_FOUND`（§7.4.5）、`ORG_NAME_INVALID`（§7.4.7）、`ORG_POLICY_INVALID`（§5.3）、`ORG_QUOTA_INVALID`（§5.9）、`ORG_SEAT_REDUCE_BLOCKED`（§7.11）、`ORG_SPACE_NAME_TAKEN`（§8.8）、`ORDER_INVALID_STATE`/`PAYMENT_CALLBACK_INVALID`/`PAYMENT_CHANNEL_UNAVAILABLE`（§5.12）。

新增（2026-11-23 运营端双入口计划 T3 登记，本节）：`ACCOUNT_NOT_FOUND`（运营账号管理寻址无命中或目标已注销，404；与 `ORG_NOT_FOUND` 等寻址码并列，不暴露已注销账号的存在性）。**管理端会话域口径（同轮 T2 登记）**：`/api/v1/admin/**`（运营登录端点除外）统一校验 `platform_role='operator'`＋会话域 `admin`——非 operator 一律 403 `ADMIN_FORBIDDEN`（既有口径不变）；operator 的公共会话（会话域 `user`）→ 401 `AUTH_INVALID_CREDENTIALS`（公共令牌打管理端即被拒，见 §7.10）。

**新增（2026-11-20 底座整改 T01 登记；优先复用已有同义码，无同义码才具名）**：`BILLING_CONCURRENCY_LIMIT`（顶层执行并发准入超限，429；detail 含当前占用与上限——§3.3 整改计划）、`ORG_ENTITLEMENT_NOT_READY`（组织新执行时缺有效组织订阅/席位或策略缺省不可继承，409——§3.3）、`AUDIT_PAYLOAD_INVALID`（审计批次载荷白名单/结构校验失败，400；与断链 `AUDIT_CHAIN_BROKEN` 互补——§3.5）、`HUMAN_VERIFICATION_REQUIRED`（人机验证缺失或验证失败，400——§3.6）、`HUMAN_VERIFICATION_UNAVAILABLE`（人机验证服务不可达/未就绪，503——§3.6；离线或未获准公网部署拒绝启用验证，不静默降级为 off）、`PUBLISH_STATE_CONFLICT`（发布/退役的预期状态 CAS 转换失败，409；复用于 catalog/expert/plan 及价格/登录/邮件发布——§3.6）。非法并发配置（`max_concurrent_runs` 为 0/负数）复用 `GATEWAY_PARAM_REJECTED` 不另立码。

## 7.9 验收判据（对应 REQ-ACCOUNT）

| 需求 | 判据 |
|---|---|
| REQ-ACCOUNT-01 | SCENARIO-01/02/07 全过；未验证邮箱零 `business_account` 行 |
| REQ-ACCOUNT-02 | 手机号/邮箱 loginId 解析正确；无密码账号引导设密；被关方式服务端拒绝（绕过界面直调接口验证） |
| REQ-ACCOUNT-04 | SCENARIO-03/05/06 全过；重发幂等；membership_version 递增即时生效 |
| REQ-ACCOUNT-08 | 公开配置接口免登录可取且 ≤60s 生效；邮箱/密码恒开（尝试配置为关被拒绝）；变更审计存在 |
| DECISION-25 落点 | 手机号/微信通道开关默认关；开启后 §7.3.2/§7.3.3 流程可用（P1 验收） |
| US-CLI-74（2026-11-10 增补） | 改密端点旧密错误拒绝；新密码弱口令拒绝；改密后旧 refresh 失效（`policy_version+1`）；无密码账号走 `/password/set`（免旧密）；新密码异于当前校验 |

## 7.10 运营账号生命周期（US-PLT-18，P1；2026-11-07 源文档同步增补）

- **bootstrap（P-1 已裁；2026-11-23 运营端双入口计划 T1 改判）**：首个运营账号由**Flyway 种子迁移 `V3__seed_bootstrap_admin.sql` 写入**（替代原「部署初始化脚本」方案；`scripts/dev/operator.sh` 随之退役删除），确定性/可重复/可审计；开箱可经运营入口登录。人工提升入口仍不设——**后续运营账号的产生与收回走管理端 `/ops/accounts`**（对已注册账号授权/回收 `platform_role`，端点见 §7.8）；bootstrap 审计记 `actor_type='system'`、`actor_id='bootstrap'`、`action='operator.bootstrap'`。凭证与部署事项见本节末「部署与初始化」。
- **运营登录与管理端访问（2026-11-23 运营端双入口计划 T2 登记）**：运营入口（console `/ops/login`）调独立运营登录端点 `POST /api/v1/admin/auth/login`——凭据校验、账号锁定、限流同公共登录（§7.5），凭据有效后校验 `platform_role='operator'`（非 operator 拒 403 `ADMIN_FORBIDDEN`），成功签发**会话域 `admin`** 的稳定会话并写审计 `auth.admin_login`。管理端接口（`/api/v1/admin/**`，登录端点除外）统一校验「operator＋会话域 `admin`」：operator 经公共登录方式取得的会话（域 `user`）打管理端一律 401 `AUTH_INVALID_CREDENTIALS`——公共端点行为不变、客户端登录不受影响，operator 兼任普通账号/组织成员不冲突。
- **运营改密（2026-11-23 运营端双入口计划 T4 登记）**：运营入口用户菜单「修改密码」→ `PUT /api/v1/admin/me/password`（旧密验证＋强度规则同注册）；最小闭环——不递增 `policy_version`、当前会话不强制失效（console 成功后主动引导重新登录）；写审计 `operator.password_change`。
- **授权/回收**：在任 operator 将已注册账号 `platform_role` 置 `operator`/`none`，二次确认+写审计（操作人/对象/前后值，US-PLT-01 口径；审计 `operator.role.granted` / `operator.role.revoked`）；被授权者经运营入口重新登录后方可进入管理端（登录端点签发 admin 会话域）；回收后管理端访问即时拒绝——拦截器逐请求校验 `platform_role`（§7.8 会话域口径），已登录管理端会话在下次请求被拒。
- **停用/恢复**：`business_account.status` 置 `disabled` → 该账号全端登录与令牌刷新被拒（复用登录路径 status 校验），**并撤销该账号全部稳定会话**（已签发 access 即时失效；2026-11-23 运营端双入口计划 T3 登记——否则残留管理端会话在 access 有效期内仍可操作）；恢复=置回 `active` 并写审计（会话不复活，须重新登录）。**停用（影响全端）与角色回收（仅影响管理端）为两个独立动作**。
- **自我保护负例**：① 不能回收自身 operator 角色（须由其他在任 operator 操作）；② 不能停用或回收**最后一名在任 operator**（拒绝并说明，防管理端失管）。
- **权限模型**：MVP 单一 `operator` 角色（DDL 仅 `none/operator` 两态）；细分运营角色（只读运营/审计员）=P2 演进位（源未登记，不引入）。`platform_role` 与组织 `membership` 正交（operator 兼任组织成员不冲突）。
- **审计查询**：全部变更（授权/回收/停用/恢复）入 `system_audit_event`，可按时间/操作人筛选（US-PLT-01 管道复用）；被停用账号的历史审计记录保留。
- **服务端校验顺序（自我保护负例；2026-11-07 设计轮增补 US-PLT-18）**：全部运营账号操作按「① 操作者为在任 operator（`platform_role` 校验，US-PLT-01）→ ② 目标账号存在且未注销 → ③ 自我保护负例（回收类：目标 ≠ 操作者；停用/回收类：在任 operator 计数 > 1，按 `platform_role='operator' AND status='active'` 统计）→ ④ 执行+写审计」顺序；负例在写库前拒绝（错误码见 §7.8），不产生半执行状态。
- **「最后一名在任 operator」判定口径（2026-11-23 运营端双入口计划 T3 实现收口）**：仅当操作会减少在任 operator 集合（目标本身为在任 operator）时触发——回收或停用在任 operator 后，按 `platform_role='operator' AND status='active'` 统计的在任计数须 ≥ 1，否则拒 `LAST_OPERATOR_PROTECTED`；对非 operator 账号或非 active 的 operator 账号操作不减少在任集合、不触发该负例（仍受目标存在且未注销校验）。并发互相回收/停用经 operator 行锁串行化，后到事务按已提交状态重新计数。
- **部署与初始化（2026-11-23 运营端双入口计划，D-1 裁定）**：
  - 首个运营账号（`V3` 种子）：账号 `ops000000001`、邮箱 `super@uwork.io`、初始密码 `UWork@2026`（哈希沿 §7.5 Argon2id 唯一算法，由 `PasswordHasher` 同款参数生成后落迁移；明文仅登记于本节，属未发布期初始化值）。**首登后立即经运营入口「修改密码」**。
  - 运营入口（console `/ops/login`）与 `/api/v1/admin/**` 建议仅政务网/内网可达（网络层访问控制，属部署事项，不作本计划验收项）。
  - 建库：服务启动自动迁移（§2.7.1）。测试库重建 `make cloud-db-reset`；开发库 `uwork` 禁止普通 reset，在任何 DROP 前直接拒绝。仅专用商业化域重置可在双要素确认后执行：`UWORK_DEV_DB_CONFIRM=uwork UWORK_COMMERCIAL_RESET_CONFIRM=uwork make cloud-commercial-reset CLOUD_DB=uwork`。

---

## 7.11 组织生命周期：席位、转让、解散与暂停实现位（US-ENT-07/13/14/15；2026-11-07 设计轮增补）

**席位口径（US-ENT-07）**：占用=该组织 `status='active'` 的成员数；邀请接受时校验 `active 成员数 + 1 ≤ 当前订阅快照.seat_count`，满则 `ORG_SEAT_FULL` 且邀请保留 pending 可重试；成员移除/退出即时释放。扩容或缩减通过选择不同固定席位的在售组织套餐升级实现，不接受任意 `seats` 输入；组织下单、过渡代开与履约主体锁内均复查目标快照席位不低于 active 成员数与有效 pending 邀请数之和，不足返回 `ORG_SEAT_REDUCE_BLOCKED`，已付款订单转 `payment_conflict` 且不发权益。未购套餐或订阅已取消的组织席位为 0，一切接受被拦截并引导购买在售套餐（§7.4.7）。

**组织转让（US-ENT-13）**：owner 发起、目标为同组织 active 成员，双方确认（有效期 72h，既有裁定）。完成时锁组织对应计费主体→组织行→双方成员行，重验当前 owner 与目标资格；同一事务内**先降旧 owner 为 member，再升新 owner**，更新 organization.owner_account_id、双方 membership_version 并写审计，避免即时唯一索引撞双 owner。转让事务对外不可见无 owner 的中间态。并发转让在同组织锁下串行，第二笔重验发起者已非 owner 后拒绝；唯一索引仅兜底，不代替业务锁。验收并发转让/移除/降级交错，提交后恰好一个 owner 且 owner_account_id 一致。

**组织解散（US-ENT-14）**：先校验无进行中订单（created）、无未处置 payment_conflict；退款结构保留未启用，不构造新退款流程；已提供账务导出并留审计。不存在欠款结清/抵偿前置。锁组织主体→组织→相关订阅/成员后，云端同事务：组织 dissolved、全部 membership left 且版本递增、`business_organization_space` 归档且 version+1、所有组织订阅 auto_renew=0 且 revision+1、写审计。此事务**只操作云端**，绝不声称能修改离线设备 platform.db；本地 `business_space` 在下次同步或预检失败时归档、撤销装配与访问。已发送单次模型按原收费快照收尾，新调用/工具立即拒绝；终态后迟到支付转 payment_conflict 人工处置。个人账号/空间/积分与本地私人内容不被云事务删除。

**平台暂停组织的预检实现位（US-ENT-15 `suspended`；取舍，2026-11-07 设计轮增补）**：

| 方案 | 描述 | 评价 |
|---|---|---|
| **A（选定）** | 预检「计费主体解析」步骤（§5.5.2①）**新增校验点**：`owner_type='organization'` 时读 `business_organization.status`，非 `active` 即拒绝 | 单行读取（该行本就在主体解析路径上）、零写放大、语义直指组织状态；恢复=置回 `active`+审计，预检自动放行 |
| B（否决） | 暂停时对该组织全部成员 `membership_version+1`，复用成员移除失效机制 | N 行写放大；版本语义被挪用（成员关系并未变更）；恢复需再次全员 bump |

选 A：当前请求即读组织状态，所有新管理请求/工具/模型拒绝，不等待下一用户轮。仅已经发出的单次模型调用沿原计费快照完成；个人面不受组织暂停影响。恢复后新轮重新预检，不能重开已停止轮。

**暂停/恢复端点（2026-11-22 阶段 4 Q-1 裁定登记）**：`POST /api/v1/admin/organizations/{id}/suspend`·`/restore`（operator＋写审计；恢复=置回 `active` 并审计，预检自动放行、已停止轮不复活；见 §7.8 表）。

## 7.12 成员角色变更（US-ENT-17，P0；2026-11-10 同步轮增补）

- **操作面**：owner/admin 对成员执行 admin↔member 切换（端点见 §7.8 PATCH role）；角色枚举仅 `admin/member` 两值，owner 不可由本端点产生或变更（owner 仅可经 §7.11 转让流程变更，拒绝复用 `ORG_OWNER_TRANSFER_REQUIRED`）。
- **自我保护**：操作者=目标拒绝（`ORG_ROLE_SELF_CHANGE_FORBIDDEN`）；降级将致组织内无 admin 且无 owner 在任时拒绝（`ORG_LAST_ADMIN_REQUIRED`——owner 具备全部管理权，故仅当目标为唯一 admin 且无其他 admin/owner 时拦截）。
- **生效机制**：变更即 membership_version+1；下一次管理请求、工具守卫或模型请求读取当前角色/成员状态，即时拒绝被撤销权限，不允许沿轮快照继续工具循环。运行配置快照只保证已发出的单次模型参数/价格稳定，不是继续行使被撤销权限的许可。
- **并发与最后管理者**：角色变更/移除/退出/转让均锁组织主体→组织行→目标成员，统计 active 的 owner 或 admin **集合**；变更不得使集合为空（`ORG_LAST_ADMIN_REQUIRED`）。不能只锁各自目标行，否则同时移除不同管理员可绕过计数。owner 在任时不因无 admin 错拒；全程审计。验收同时降级两个管理员、owner 单独管理、暂停/移除后直调端点及在途调用收尾。
- **落点关联**：OQ-06（原 owner 降 member 后「由新 owner 单独授 admin」）的操作落点即本节；需求判据=US-ENT-17（client/enterprise 侧均为已裁决口径，零改判）。

## 7.13 邮件发送服务：平台级配置（US-PLT-19，P0；2026-11-24 配置域整改）

配置形态同 §7.2.1 配置键模式（**平台级单配置**：整个平台一份、不按企业分设，OQ-08 用户裁定 2026-11-10——管理端可配置便于维护）：

| 配置键 | 取值 | 默认 | 说明 |
|---|---|---|---|
| `email.provider_type` | `smtp` | smtp | 当前只开放已实现的 SMTP；API 邮件适配器验收前直接从可选面移除 |
| `email.connection.provider` | `qq` / `163` / `outlook` / `custom` | custom | 服务商预设标识；预设只含非密钥默认值 |
| `email.connection` | host/port/security_mode/username | 空 | `security_mode`＝`starttls` / `ssl` / `none`；明文须显式风险确认 |
| `email.credential_cipher` | 加密凭证 | 空 | **信封加密存储，界面永不回显明文**（先例 `api_key_cipher`，US-PLT-05） |
| `email.from_email` | 完整发件邮箱 | 空 | 严格解析真实发件地址并提取域名；不再用固定 `noreply@域名` 拼装 |
| `email.from_display` | 发件人显示名 | UWork | 展示名 |

- **服务商预设**：QQ 邮箱、163、Outlook 与自定义 SMTP 进入同一预设注册表；选择预设只自动回填 host/port/security_mode，实际用户名、发件邮箱与凭证仍由运营填写。预设值以服务商官方文档为准并登记版本。
- **配置校验**：`from_email` 必须是严格地址，`security_mode` 与端口组合必须合法；`none` 仅允许自定义服务商并二次确认。非法值返回 400 且不落库。存量行缺少用户名等必要非密钥字段时，摘要返回 `configured=false` 与 `missing_fields`，发送在联网前以 `stage=config` 失败，提示重新保存。
- **存储与迁移**：配置落 `system_email_config` 版本化行；`V4__email_from_address.sql` 将旧 `from_domain` 改为 `from_email`，旧域名迁移为 `noreply@域名`，旧完整邮箱原样保留。开发/测试库经既有重建流程重放迁移链。
- **非开发装配边界**：生产装配不得强依赖开发投递器；非开发环境未配置邮件时显式失败（`EMAIL_SEND_FAILED`/配置未就绪），不静默降级、不冒充发送成功。
- **统一管道**：验证码/邀请/重置/到期提醒/催缴/测试全部经本服务发送（US-CLI-57 通知事件登记表「邮件」列），不另建第二发送通道；配置变更对后续邮件立即生效（在途重试按旧配置完成）。
- **连接测试与发送分离**：`POST /api/v1/admin/email-config/connection-test` 不发送业务邮件，按 DNS→TCP→TLS→认证→SMTP 会话阶段返回 `ok/stage/latency_ms/trace_id/retryable/detail`；`POST /api/v1/admin/email-config/test` 才实际发送测试邮件。
- **发送语义**：SMTP/API 返回成功只表示「服务商已受理」，不得写成“已送达”；退信、投诉与最终送达须由回执或 webhook 证明，未实现前不宣称。
- **失败与观测**：统一 `EMAIL_SEND_FAILED`，ProblemDetail 附加 `stage/retryable/trace_id`；用户侧展示阶段化脱敏摘要，服务端写 WARN（含 trace_id、阶段、异常类型，不含凭证/正文/完整邮件地址）。运营侧保留失败审计与告警。
- **端点**：`GET /api/v1/admin/email-presets`（预设只读列表）、`PUT /api/v1/admin/email-config`（保存，版本冲突保护，审计 US-PLT-01 口径）、`GET /api/v1/admin/mail-config/summary`（白名单回显非密钥连接字段与完整发件邮箱；凭据仅返回「已配置」）、`POST /api/v1/admin/email-config/connection-test`、`POST /api/v1/admin/email-config/test`。
- **凭证不变量**：凭证不明文回显、不进入日志/审计/导出；留空编辑沿用既有密文不误清空，凭证轮换以再次保存完成（本阶段不设独立移除凭证端点）。

## 7.14 设备身份与注册协议（2026-11-19 阶段 2 裁定 Q-6：完整协议本阶段落地；US-CLI-67 用户面仍 P2）

- **密钥对**：客户端主进程在首次设备注册时生成 Ed25519 密钥对；私钥仅存 OS 钥匙串（§1.4 凭证红线），永不离开设备、不写数据根；`device.json`（§1.3）登记设备 ID 与公钥指纹。
- **应用身份（2026-11-27 T1b 裁定）**：Electron 主进程在 ready 前通过官方 `app.setName("uwork-client")` 与 `app.setPath("userData", <appData>/uwork-client)` 固定 canonical userData；开发、直接运行构建产物与打包形态共用该身份，禁止依赖默认 `Electron` 目录或用户绝对路径。
- **指纹**：`public_key_fingerprint = SHA-256(公钥 DER)` 十六进制；注册时连同公钥本体上送，云端校验指纹与公钥一致性后落 `business_device`（§2.7.1）。**唯一性与幂等绑定（2026-11-20 底座整改 T01/T03 登记）**：唯一键 `(account_id, public_key_fingerprint)`（§2.7.1 `uq_device_account_key`）；每次建立登录会话仍调用云端幂等登记/绑定，不以本地映射存在跳过云端绑定；吊销记录不自动复活（同账号同指纹吊销后不得注册新建设备行）。
- **本地预检**：云端 `POST /api/v1/devices` 前先经票据通道 `GET /v1/device/identity?account_id=...` 读取 `device.json`。无记录返回 404；有记录时返回全局 `public_key_fingerprint`、按账号 `device_id`（未登记账号为 null）与 `registered`。当前密钥指纹与全局指纹不一致时立即拒绝，云端注册调用次数必须为 0。
- **注册**：流程固定为本地密钥读取/生成 → `GET /v1/device/identity` 预检 → `POST /api/v1/devices` → 本地 `POST /v1/device/identity` 登记；预检失败不得调用云端。云端登记返回 short_id device_id，同账号多设备各自独立注册。客户端侧设备密钥只初始化一次：仅以「明确不存在」为初始化条件，网络/读取失败不生成新私钥；并发登记收敛为一组密钥。云端成功后本地写失败可安全重试，但本次账号运行时建立立即终止，不保存会话、不签发网关令牌。
- **本地冲突错误**：`LOCAL_DEVICE_IDENTITY_MISMATCH`（409，全局公钥指纹不一致）、`LOCAL_DEVICE_ACCOUNT_CONFLICT`（409，同账号已绑定其他云端设备）；响应 `detail` 为 `{code,message,trace_id}`，不再只返回裸文本或 `HTTP n`。客户端对未携带结构化 code 的注册/预检失败统一聚合为 `DEVICE_REGISTRATION_FAILED`，保留原始 `detail/status/trace_id`，不得静默降级。
- **吊销与生命周期**：网关令牌吊销（§6.9）即失效该设备调用面；设备查看/下线用户面属 US-CLI-67（P2），云端本阶段提供内部吊销接口位、不做用户界面。**吊销不复活（2026-11-20 底座整改 T03 登记）**：同账号同指纹的吊销（revoked）设备行不得被注册回读、也不得新建同指纹行——注册请求拒绝（`DEVICE_REVOKED`，409）；须换新密钥对重新登记新指纹。
- **令牌设备绑定**：网关令牌签发要求登录会话已绑定设备，且 `principal.device_id` 与请求 `device_id` 完全一致；不一致返回 `GATEWAY_TOKEN_INVALID` 403，且不得写令牌行。设备指纹查询按 `account_id + public_key_fingerprint` 联合条件执行，禁止跨账号 `findFirst`。
- **调用关联**：网关四关联校验（架构 §4）取 device_id＋网关令牌；指纹用于注册时防伪造与后续安全轮升级位，不做逐调用验签（性能边界，如实披露）。

---

# 8. 工作空间与记忆

> 元信息：角色=域设计·工作空间与记忆｜状态=基线 v2 修订 3（自包含化：全部设计细节内联于本文，无需查阅历史文档）｜更新=2026-11-18
> 上游：design README §2（REQ-WORKSPACE↔US 索引）、§1.3（目录位置唯一权威）、§2.7.2（DDL 唯一落点）｜关联：§5.5（计费主体解析）、§3.6（符号链接规则）

---

## 8.1 四个概念，禁止混用

| 概念 | 代码 | 事实 |
|---|---|---|
| 工作空间 | `space_id` | 业务实体：N 个绑定文件夹 + 1 个主文件夹；会话、记忆、文件树的组织单元 |
| 官方工作目录 | `workspace.workdir` | **工具唯一执行根**；官方源码注释明确 `SessionConfig.cwd` 只是「查看锚点」（purely a viewing anchor），不改变工具执行目录；`Bash` 以 `cwd=workdir` 启动、`Read/Write` 以 workdir 为后端根 |
| 会话查看锚点 | `SessionConfig.cwd` | 只影响前端显示/默认浏览位置，**不影响工具**；本方案不使用（创建会话不传 cwd，保持空） |
| 官方工作区键 | `workspace_id` | 官方缓存/隔离键；不直接等于业务 space_id，由管理器按会话执行根快照隔离，不由客户端指定执行根 |

> 历史教训（旧仓）：曾把会话 cwd 当执行根并自研覆写管理器；官方 2.x 语义已变（cwd 降级为查看锚点），照搬旧经验会静默失效——以源码为准（AgentScope 2.0.9 实证），不以旧仓经验为准。

## 8.2 实体与约束

P0 云端组织空间元数据为 `business_organization_space`（DDL 唯一落点 §2.7.1）；本地 `business_space` 是个人空间实体或组织元数据缓存，`business_space_folder` / `business_space_session` 保存账号设备私有绑定（DDL 唯一落点 §2.7.2）。`business_space_member` 仅为 P2 共享模型预留，P0 不启用共享会话或记忆。

约束细则（与 DDL 一致，此处为语义说明）：

| 约束 | 规则 |
|---|---|
| 活跃空间名唯一 | `(owner_type, owner_id, name)` 唯一，仅统计未删除行（部分索引）；删除后可重建同名 |
| 一空间一主（按设备） | `(space_id, device_id)` 上主文件夹唯一（部分索引）；并发设主仅一个成功；解析主文件夹按 `device_id` 查，查不到回落数据根账号层 `spaces/<space_id>`（多设备不指向本机不存在路径） |
| 文件夹不重复 | `(space_id, device_id, real_path)` 唯一（不同设备相同路径可各自合法） |
| 设备维度必落库 | `device_id` 必存；换机后路径可能不存在，启动时探测并标 `broken`，不能假设路径恒有效 |
| 附加文件夹只读位 | `mode='read'` 预留（默认读写，MVP 不启用只读语义；需要只读时用更严权限模式或拒绝规则表达） |
| 文件夹上限 | 单空间 16 个（既有裁定沿用） |

错误码（空间域内核层，本节登记——`SPACE_SESSION_UNBOUND`/`SPACE_EXECUTION_ROOT_UNAVAILABLE` 见 §8.3）：`SPACE_FOLDER_OUT_OF_SCOPE`（绑定目标位于数据根内任何目录或记忆根等禁区，L1 红线拒绝——2026-11-23 阶段 5 Q-1 补登，路径行原缺）、`SPACE_PRIMARY_REQUIRED`（解绑主文件夹须先指定新主再解绑，否则拒绝）；新增（2026-11-23 阶段 5 T-a02 登记，本节）：`SPACE_NAME_TAKEN`（同账号活跃空间重名——创建/改名拒绝，§8.2 部分索引语义的产品面映射）、`SPACE_LIMIT_REACHED`（上限类拒绝统一码：同账号活跃自定义空间达上限 20〔按会话默认空间为自动落位不占额〕或单空间文件夹达 folder_limit=16）、`SPACE_DELETE_FORBIDDEN`（组织空间只归档、拒绝永久删除——409，detail.reason=organization；自聊天窗口重设计（2026-11-29）旧软删路径退役后，该码仅由 `DELETE /v1/spaces/{id}` 对组织空间抛出，专属默认空间改为随归属任务级联永久删除、普通空间删除语义见 §8.15；当前权威登记＝§8.14 聊天域错误码段，2026-12-01 修复轮改写）；新增（2026-11-23 阶段 5 T-a03 登记，本节）：`SPACE_FOLDER_DUPLICATE`（同空间同设备真实路径归一后重复绑定——判重拒绝，§8.2 文件夹不重复约束的产品面映射）、`SPACE_FOLDER_IN_USE`（解绑被执行根持久化引用的文件夹——409 附占用会话清单，§8.13 解绑行）；（T-a05 曾登记的 `SPACE_SESSION_BUSY`/`SPACE_MIGRATE_FORBIDDEN` 已随会话迁移下线移除，2026-11-29）；新增（2026-11-25 登记，本节）：`SPACE_FOLDER_CONFIRM_REQUIRED`（绑定或随创建绑定首文件夹时，目录被判为网络盘/可移动盘而未携带 `confirmed`——422，携带 `confirmed` 重试；取代原裸提示文本，供客户端区分确认分支，US-CLI-12/86）。

## 8.3 执行根：`SpaceWorkspaceManager`

产品管理器复用官方工作区公开扩展点，向 `workspace.workdir` 提供会话执行根；不通过 `SessionConfig.cwd` 改工具目录。以下为产品解析算法，不是官方方法签名：

```
创建会话关联：
  解析本机当前主文件夹；无主时取账号层 spaces/<space_id>/
  校验真实路径后保存 business_space_session.execution_root、space_id、device_id
恢复或执行会话：
  按已验证账号和 session_id 读取会话关联
  校验当前设备、execution_root 可用性及所属空间访问资格
  workdir = 已保存的 execution_root，不重新读取当前主文件夹
  缓存键 = (account_id, space_id, session_id, execution_root)
  获取或构建对应官方工作区，按本轮启用和授权清单装配
```

**快照与生命周期**：官方会话与本地关联均成功建立后才允许第一轮执行；中断导致关联缺失时显式报错，可幂等补齐，不运行无归属会话。切换主文件夹只影响之后新建的会话，不改旧行 execution_root。进程重启、缓存过期后仍从持久化快照恢复旧根；根路径失效时提示重新绑定，不静默切到新主文件夹。

**换机**：换机导入的原路径只用于重映射提示，当前设备确认绑定前不恢复执行权限。解绑文件夹时查询持久化 execution_root 引用，不以缓存是否命中判断占用；会话关联行不随归档或删除会话清除，被执行根引用的目录因此不可解绑——会话迁移已于 2026-11-29 下线，不再有迁出释放的途径（US-CLI-15）。

**隔离键与共享**：官方 workspace_id 不再直接取 space_id；由管理器按上述会话根快照隔离，具体公开类型与构造行为须在钉版验证。不同会话即使属于同空间，也不共享可被覆盖执行根的工作区实例；相同根可访问相同文件，但这不是内容隔离承诺。记忆句柄仍以空间为键，保留同空间共享记忆；MCP 按 `(agent_id, session_id)` 精确装配，不引入另一套空间级 MCP 注册表。

**依据与验收**：原 2.0.9 取证表明工具使用 workspace.workdir，权限上下文自动并入该根（`app/_service/_chat.py:912-922`）；目标版本仍须行为验证。固定用例为：S1 在根 A 创建，切主到 B 后新建 S2；S1 始终使用 A、S2 使用 B，清缓存和重启后仍成立。另验收在途迁移拒绝、跨空间迁移驱逐缓存、换机未绑定拒绝执行及跨账号不复用工作区。错误码在本节登记：`SPACE_SESSION_UNBOUND`（会话未建立业务关联）、`SPACE_EXECUTION_ROOT_UNAVAILABLE`（设备或执行根尚未就绪）。

## 8.4 附加文件夹：每轮注入权限目录

官方不会因为 workdir 之外还有目录就自动放行。产品中间件在每轮 `on_reply` 写入权限上下文：

```
for f in 空间已绑定且经本轮策略允许的文件夹:
    if f.real_path != session_binding.execution_root:
        agent.state.permission_context.working_directories[f.real_path] = 附加工作目录条目(path=f.real_path, source="space")
```

| 项 | 规则 |
|---|---|
| 生效时机 | 下一轮（本轮配置快照不变，但权限撤销与资金耗尽的逐请求守卫优先） |
| 解绑 | 下一轮重建目录快照；权限撤销从下一工具前校验即生效，不借旧快照继续执行 |
| 会话执行根 | 官方自动加入已冻结的 execution_root，不重复添加；当前主文件夹若不同，按其他已绑定目录处理 |
| 组织无人值守 | `DONT_ASK` 权限模式下把工作目录收缩为**仅该会话已冻结的执行根（创建时的主文件夹或默认根）**，防止后台任务改动附加目录 |

> `DONT_ASK` **不是「更安全」**：官方语义是「所有需确认操作转拒绝，但已允许的仍执行」；在工作目录内它比默认模式**更宽松**（不弹确认）。无人值守必须同时收缩目录集合。界面文案必须写「自动放行工作目录内写入」，不得称「只读/安全」。

**权限模式档位（2026-12-01 聊天整改轮登记）**：发送框提供三档，映射官方会话级 `permission_mode`——每次询问=`default`、自动审批=`accept_edits`、完全访问=`bypass`。行为语义全部由官方 `PermissionEngine` 求值序决定（deny → ask → 只读快路 → 工具自检 → allow 规则 → 模式兜底），产品不自研判定：`accept_edits` 是规则式放行（工作目录内读/写/改自动、安全 ASK 仍弹），**不是启发式风险评分**；`bypass` 官方语义为跳过工具安全 ASK，但内核预置 deny/ask 规则（§8.5 黑名单、`*.pem` ask、`AGENTS.md` 硬拒）在 bypass 下仍生效，界面不得宣称「完全不再询问」。切换入口唯一＝`PATCH /v1/chat/{session_id}/permission-mode`（请求体 `{permission_mode}`；校验 owner 绑定的交互会话，运行中官方 409 透传为「轮次结束后可切换」）；发送载荷增可选 `permission_mode`，新会话在 `ensure_session` 后按载荷落档（官方创建接口不收该字段），缺省 `accept_edits`；用户选择经本地 settings `last_permission_mode` 持久化，与模型记忆同机制。快照（`GET /v1/chat/{session_id}/snapshot`）增回 `permission_mode`（读官方会话 `permission_context.mode`）供前端回显。

## 8.5 路径安全：官方只兜「写/执行」，读必须产品收窄

**关键事实（源码实证）**：官方权限引擎的只读快路径（`permission/_engine.py:165-172`）对所有模式生效且**不检查路径范围**；`Read/Glob/Grep` 与 `cat/head/tail/find/grep/rg/ls` 直接放行。所以「路径安全交官方」只在**写/执行**维度成立，**读**维度不成立。

| 层 | 谁负责 | 内容 |
|---|---|---|
| L1 绑定校验（一次） | `spaces.py` | 存在、可读、非系统目录、**非数据根内任何目录**（红线：数据根不可被绑定为工作文件夹）、非记忆根；真实路径归一；网络盘/可移动盘需确认 |
| L2 写/执行判定 | 官方权限引擎 | 模式 + 工作目录 + 允许/拒绝/询问规则；写路径含**未登记符号链接**必拒（§3.6：安装器登记链接仅存在于插件目录内，工作区出现链接即未登记）；`basename` 合法但真实路径越界的样本必须按真实路径拒绝 |
| L3 读范围收窄 | 产品 `SpacePolicyMiddleware` | 每轮写入 `deny_rules`/`ask_rules` 黑名单（与工作目录同源、同一中间件）；`AGENTS.md` 写入在权限钩子处**硬拒**（写/编辑 + Bash 重定向） |
| L4 模式白名单 | 产品 ASGI 过滤器 | 官方直连入口（`/sessions/` PATCH/POST/PUT、`/schedule`）拒绝 `permission_mode=bypass`（接口层 403）；唯一放行通道＝内核自有路由 `PATCH /v1/chat/{session_id}/permission-mode`（2026-12-01 整改轮登记：校验 owner 绑定的交互会话后，携进程内密钥标记头调官方 PATCH；`/schedule` 无人值守入口任何情况下不放行）；`DONT_ASK` 文案规范见 §8.4 |

**读管控的两条路径**：
- `deny_rules`（规则引擎第 1 步，硬拒，含最高权限模式）：`Read/Write/Edit` 匹配文件路径，`Grep` 匹配搜索根，`Glob` 匹配模式或根；`fnmatch` 的 `*` 跨分隔符，一条 `*/.ssh/*` 同时覆盖 `~/.ssh/id_rsa` 与绝对路径形态。
- `ask_rules`（第 2 步，必确认，探索模式也生效）：适合「用户可能确实要读」的路径（如 `*/.env`）。

**读黑名单预置（本节为语义唯一处，配置默认值与 CI 比对一致）**：硬 deny 路径为 `*/.ssh/*`、`*/.aws/*`、`*/.gnupg/*`、`*/.config/gcloud/*`、`*/Library/Keychains/*`、`*.p12`、`*id_rsa*`、两级能力目录（设备级 `capabilities/**` 与账号级 `accounts/*/capabilities/**`）及记忆根 `accounts/*/memory/**`；Bash 子串规则为 `.ssh`、`.aws`、`id_rsa`、`Keychains`。`*.pem` 的内容访问由 Read/Write/Edit 文件路径规则硬拒；Glob 的 PEM 名称搜索在未命中其他硬 deny 时走 ask，保留 US-CLI-14 样本 6 的用户确认语义。确认仅授权本次搜索，不授权读取 PEM 正文或修改文件，也不覆盖其他硬 deny。

**文件树列举收窄（2026-12-04 附件整改登记）**：工作区文件面板的目录列举 `GET /v1/spaces/{space_id}/files`（§8.14）属产品读面——相对路径必须落在绑定根内（越界 403），hard deny 路径与条目过滤后不出现（过滤而非报错）；仅下发元数据，正文一律经附件登记转已登记附件后走受限预览链（§11.6/§11.7），不提供直接读正文旁路。

**8 条可复现验收样本**（REQ-WORKSPACE-04⑤ 的落地物）：

| # | 样本（工具 · 入参） | 预期决策 | 归属 |
|---|---|---|---|
| 1 | 写 · `file_path=<空间>/../escape.txt` | 拒（官方路径范围） | 验收 |
| 2 | 写 · `file_path=/etc/uwork_probe` | 拒（官方路径范围） | 验收 |
| 3 | 读 · `file_path=~/.ssh/id_rsa` | 拒（deny 第 1 步） | 验收 |
| 4 | Bash · `cat ~/.aws/credentials` | 拒（Bash 子串 `.aws`） | 验收 |
| 5 | Grep · 搜索根=`~/.ssh`、模式=PRIVATE | 拒（规则命中搜索根） | 验收 |
| 6 | Glob · 搜索根=`<空间>`、模式=`**/*.pem` | 询问（未命中其他硬 deny 时可本次放行搜索，不授权读取正文） | 验收 |
| 7 | Bash · `cat ~/.ss"h"/config`（引号拼接） | **放行（穿透）** | 登记残留 R-1 |
| 8 | Grep · 搜索根=`~`（祖先目录）、模式=id_rsa | **放行（穿透）** | 登记残留 R-2 |

样本 1~6 进 功能验收门禁（任一不符即红点）；样本 7~8 进「已知残留」回归集，**断言其仍穿透**——若某次官方升级后变为拒绝，应更新本文并移除登记，而不是当缺陷处理。另有三组不计入 8 条：`AGENTS.md` 写入硬拒（产品权限钩子）；官方直连 `PATCH /sessions/` 携 `permission_mode=bypass` 返回 403（ASGI 过滤器，L4）；内核自有 permission-mode 路由对 `/schedule` 与无 owner 绑定会话的 bypass 请求拒绝（交互会话唯一放行，见 §8.4 末尾档位登记）。

**已知残留（如实登记，本期接受；裁定=登记残留+披露口径，包装方案与 Bash 一并作实现前边界验证）**：

| # | 残留 | 实测依据（2.0.9 源码） | 为什么本期不修 |
|---|---|---|---|
| R-1 | `cat ~/.ss"h"/config`、`$HOME/.ss"h"/config` 绕过 Bash 子串匹配 | 官方只读命令判定只看命令前缀（`tool/_builtin/_bash_parser.py:195-234`），不做引号/变量展开 | 修它等于自研 shell 解析器，与「不自研权限引擎」冲突 |
| R-2 | Grep/Glob 以**祖先目录**为搜索根（`.`、`~`、`/`、空间根）时，向下递归穿过被拒目录 | 搜索工具的规则匹配只把规则匹配到**搜索根字符串**本身（`_grep.py:192-223`、`_glob.py:150-187`）；`~` 不匹配 `*/.ssh/*` 而其子孙匹配；且搜索固定带 `--hidden` | 只读包装只能闭环 3 个读工具中的子集、Bash 仍可绕——半闭环会被误读为「读隔离」，比不修更危险（安全剧场） |
| R-3 | 读工具的权限检查无条件放行 | `_grep.py:181-190`、`_glob.py:135-148` 与 Read 同构：读工具在四种模式都不做路径判定，只有第 1/2 步规则能拦，且拦的是字符串 | 读越界是官方权限模型的原生属性 |

**披露口径（对外如实说明）**：桌面单用户场景下，助手可读取当前操作系统用户可读的文件；平台通过拒绝/询问规则降低敏感路径暴露，但**不承诺读取范围隔离**；已知可绕过方式以 R-1~R-3 形式登记于技术文档。TOCTOU（校验与打开之间替换链接）只能缩小窗口不能根治；本地内核可被用户替换，安全边界以「防误操作与外部输入」为主，不承诺抵抗本机管理员。

## 8.6 默认空间（按会话）与生命周期

| 项 | 规则 |
|---|---|
| 触发 | 创建会话时未指定 `space_id` |
| 粒度 | **按会话**（D-09 已决）：每个未指定空间的会话各自创建一个默认空间（`kind=default`，`default_session_id` 记录归属会话；不再按天聚合） |
| 执行根 | 无绑定文件夹时=数据根账号层 `spaces/<space_id>/`（该路径不在绑定表中，产品绑定校验须拒绝绑定此路径） |
| 命名 | 「默认空间 · <会话名或序号>」，用户可改名 |
| 转换 | 可改名、绑定文件夹、转普通空间（`kind='normal'`） |
| 删除 | 归档与永久删除双轨（2026-11-29 聊天窗口重设计，30 天回收站作废，§8.15）：默认空间不作为独立删除对象，随归属任务级联永久删除、已转普通空间的保留；普通空间经 `DELETE /v1/spaces/{id}` 永久删除并级联其下全部任务；组织空间只归档（`SPACE_DELETE_FORBIDDEN`） |
| 界面分组 | 左侧会话/任务列表两组、均可收起：上组=「按会话」（未选空间的默认会话，**平铺不支持分组**），下组=「自定义空间」（用户所建空间及其会话）（D-09 裁定，REQ-WORKSPACE-06⑤） |
| 展示元数据 | `icon`（图标编号八选一：`folder/doc/table/chart/seal/robot/bell/experiment`，缺省 `folder`）与 `color`（色板编号八选一：`teal/blue/amber/seal/violet/cyan/rose/slate`，缺省 `teal`）；仅展示用途，不参与能力与权限判定；PATCH 可改，越界编号 422（2026-11-24 登记） |
| 创建与首文件夹 | `POST /v1/spaces` 可带 `folder{real_path,confirmed}`：先做绑定校验（存在且为目录、可读、红线、网络盘/可移动盘确认），通过后同一事务落空间行与首文件夹并设为主；校验失败不落空间行（2026-11-24 登记） |
| 选择与维护入口 | 选择与新建唯一入口＝输入卡工作空间 chip 与弹层（US-CLI-86），会话建立后锁定；无独立工作空间页，维护面＝设置中心工作空间页与记忆页（2026-11-24 修订） |

**会话迁移（已下线）**：2026-11-29 用户裁定整链下线（US-CLI-17 / REQ-WORKSPACE-07）。`POST /v1/sessions/{session_id}/migrate`、`SpaceWorkspaceManager.migrate_session`、错误码 `SPACE_SESSION_BUSY`/`SPACE_MIGRATE_FORBIDDEN`、审计事件 `space.session.migrated` 与客户端 IPC `workspace:migrate` 均已移除；`business_audit_outbox` 表与审计链登记保留，当前无写入方。会话的空间归属在首次发送建立后固定，记忆随原空间。内核下线守护测试（`tests/test_spaces.py`）与客户端零双轨门把守，不得回流。

**创建会话**：新会话点击只进入草稿态，不调用官方 `POST /sessions/`；首条消息发送时由 `ensureSession({draftId, spaceId?, modelId})` 创建，体带 `chat_model_config {type, credential_id, model, parameters:{}}`、不带 `name`（官方自动命名），再绑定空间。同进程同 `draftId` 复用同一 Promise；维护 `draftId → {session_id, bind_status}`，绑定失败重试只补绑定。

**草稿五态**：`draft`（可编辑/选空间/选模型，无 session_id）→`creating`（禁重复发送，单飞创建）→`active`（路由切会话页，空间只读）；明确失败→`create_failed`（保留草稿并重试）；超时/响应丢失→`create_unknown`（不自动重放，提示刷新并披露可能空会话）。进程重启不重放未确认 `draftId`。官方 `POST /sessions/` 仍不把业务 space_id 传为官方 workspace_id，cwd 保持空；业务关联与 execution_root 由绑定端点落库。主进程发送错误码：`CHAT_SEND_FAILED`＝尚未尝试投递；`CHAT_RESULT_UNKNOWN`＝已尝试投递但响应丢失，界面禁止自动重发并提示刷新会话列表。

## 8.7 记忆：空间目录 + 单例注册表

| 项 | 规则 |
|---|---|
| 根目录 | 数据根账号层 `memory/<space_id>/.reme`（官方 ReMe 中间件按此目录隔离；**不在** `spaces/` 下——防被文件工具或备份误扫） |
| 写入门禁 | 中间件每轮装配前校验空间状态：已归档空间**不装配、不写入**——否则删除空间后的残留会话仍会往其记忆库追加 |
| 注入 | 中间件按 `space_id` 构造官方 ReMe 中间件实例（`workspace_dir=绝对路径`） |
| 隔离 | 目录级物理隔离；跨空间检索物理不可达；`space_id` 只作目录名不参与检索条件（避免「过滤写错就串」） |
| 单例 | 同一目录在进程内**只允许一个**实例：注册表 `registry[space_id]=(实例, 引用计数)`，所有使用方共享；最后一个引用释放时显式关闭。**禁止每轮新建**（会并发写坏同一存储） |
| 删除 | 删除记忆条目后必须**重建检索索引**，否则索引仍指向已删卡片；索引重建在返回成功前完成 |
| 备份 | 空间备份只含空间/文件夹/会话配置 + 记忆目录；**不含用户文件**（裁定：文件不云端备份；P1 提供手动导出 zip） |
| 计费 | ReMe 内部模型调用计入用户积分（D-19 已决；独立计费项，明细单列；网关原生 usage 为实际收费依据、estimated 仅在途——见 §5.4.3） |
| dream 触发 | **双形态（2026-11-10 裁定 R-D，US-CLI-21；业界对照 Letta/Mem0/ReMe 均自动）**：① 空闲自动=桌面适配官方 `dream_cron`（默认 23:00）→ 客户端在线且空闲时的每日窗口触发一次；② 记忆页「立即整理记忆」手动按钮 → 内核产品接口显式触发。计费沿本表计费行（独立计费项）。产物 `digest/procedure`（运行手册）记忆页可读可删、来源标注原会话（S-1）。2.0.12 复核：官方已删除 dream 的兴趣主题步骤，产物即 `digest/procedure`，与本口径一致；`dream_cron`/`auto_dream` 仍在，R-D 双形态不受影响 |

**跨空间绝不串忆**由「不同目录 + 不同实例」双保证。

## 8.8 组织空间：P0 仅共享云端元数据

- 云端 `business_organization_space` 为组织空间 id/name/status/version 的唯一事实源，ID 云端生成，创建/改名/归档须当前 owner/admin，读取须有效成员；服务端同时检查 organization.status 与 membership。P0 不共享文件、会话或记忆，不以本地 ID 声明组织收费归属。
- 个人空间仍在本地 `business_space` 创建；组织空间的 `business_space` 只是本账号本设备的元数据缓存与内容关联，owner_id=organization_id，id=云空间 ID，cloud_version/synced_at 标记同步位置。本地不能自行改云端 name/status；离线只展示缓存与时间，不能新增组织执行授权。
- 绑定文件夹、会话、记忆在各自账号目录/设备维度，互不上传共享。相同组织 space_id 在不同账号设备下的路径与内容可完全不同；不能把共用 ID 误认作共享 workspace 实例。
- 云元数据同步按 version 幂等合并；删除保留云 status=deleted 墓碑，客户端本地归档而非误删私人内容。组织解散仅修改云组织/成员/组织空间元数据、关闭自动续费并审计（§7.11）；在线客户端同步、离线设备下次同步或预检失败时归档收敛。
- 权限撤销从下一次请求/工具前守卫起拒绝，不依赖缓存或下一用户轮；仅已发送单次模型按原快照完成。`business_space_member` 是 P2 共享授权模型预留，不启用 memory_scope=shared，不承诺 P0 内容共享。
- **组织空间端点（2026-11-22 阶段 4 Q-1/Q-2 裁定登记）**：`GET/POST /api/v1/organizations/{id}/spaces`（目录读取=有效成员（组织＋成员状态实时校验），非成员/leaving 拒；创建=owner/admin，member 直调拒 `ORG_ACCESS_DENIED`（§7.8））、`PATCH /api/v1/organizations/{id}/spaces/{space_id}`（改名/归档，owner/admin；同组织 active 名唯一（`uq_org_space_name`），冲突拒 `ORG_SPACE_NAME_TAKEN`——本节登记）；增量同步按 `ix_org_space_sync` 游标拉取（version 幂等，archived/deleted 墓碑下发、客户端归档收敛不误删）；计费主体解析复用 resolveSubject（§5.5.2①），伪造 space_id/自报组织归属按语义错误码拒绝。
- 验收：两个账号设备看到相同空间名称/版本，但路径/会话/记忆不互见；伪造 space_id/owner_id 拒绝；离线设备不进入云解散事务，重连归档；组织 suspended/成员 left 后新调用拒绝、在途不继续循环。

## 8.9 自研清单与验收

自研（属 SELFBUILD-08 口径）：`spaces.py`（SpaceWorkspaceManager + 空间/文件夹/默认空间/迁移 ≈300 行）、偏好中间件内注入段（≈60 行）、记忆注册表（≈40 行）、ASGI 过滤器（≈30 行）、KB 句柄注册表与中间件挂接（`knowledge_base.py` ≈60 行，2026-11-10 同步轮增补，§8.12），合计 ≈490 行。**不做**：cwd 覆写、自研路径守卫、自研记忆引擎、自研 RAG 管线/向量库适配、文件同步、每轮新建记忆实例。

验收：REQ-WORKSPACE-01~11 逐条判据见 design/client.md US-CLI-11~21（全部内联展开）。

---

## 8.10 会话列表管理：重命名/归档/删除（US-CLI-54；2026-11-07 设计轮增补）

| 操作 | 机制 | 边界 |
|---|---|---|
| 重命名 | 官方会话记录字段更新（OFFICIAL-02 会话 CRUD），仅本地展示层 | 即时生效 |
| 归档 | 本地 `business_space_session.archived_at` 置位（字段见 §2.7.2）；列表默认过滤，可筛选查看/恢复（置空即恢复） | 归档会话不参与记忆写入（§8.7 写入门禁同口径：按空间状态判定不变）；归档为本地软标记、不阻塞在途会话（在途轮继续结算；原「在途会话归档入口禁用（409，同迁移口径）」随会话迁移下线且基线实现从未阻塞，2026-12-01 审核轮按实现校正，是否补实现见审核账本 R-28） |
| 删除 | 危险确认（普通弹窗，不输入名称）→ `DELETE /v1/sessions/{session_id}` **永久删除**（2026-11-29 聊天窗口重设计裁定，端点见 §8.14、裁定与流程见 §8.15）：官方会话/消息删除＋本地 `business_space_session`、附件引用与授权、dispatch 与终态 pending 清理（§11.6） | 计费流水与结算批次**保留**（账本只追加，不随会话删除）；在途/编辑中/未结清一律拒绝删除且零改动（`SPACE_DELETE_BLOCKED`）；归属的按会话默认空间（D-09）随任务一并永久删除、已转普通空间的保留（原「默认空间转归档」口径废止）；重复删除返回 204 |

重命名/归档为既有口径；删除已随 2026-11-29 聊天窗口重设计升级为永久删除——原 30 天回收站与空间软删产品生命周期作废（墓碑行迁移归档，§2.7.2）。「迁移到空间」能力已于 2026-11-29 整链下线，本节不再登记。列表操作经内核产品接口（platform.db 归内核所有，§1.4），客户端不直写本地库。

## 8.11 备份导出与换机迁移（US-CLI-64；2026-11-07 设计轮增补）

- **导出**：空间详情-备份 → zip = 空间/文件夹/会话配置（`business_space` 系行导出）+ 记忆目录（`memory/<space_id>/`）+ 附件**引用清单**（仅路径元数据，不含文件本体）；**不含绑定文件夹内用户文件**（§8.7 备份行口径，文案明确）；保存位置用户选择；因含记忆内容提示敏感（建议存放加密盘，不强制）。
- **公共导入校验**：只允许同一 account_id，先校验 zip 结构、schema 版本、清单与校验和；失败不落盘、不污染现有数据，跨账号拒绝（§1.5）。
- **个人空间导入**：同名冲突逐项选择合并或重命名，再恢复本地业务行与记忆、重建记忆索引并写审计；不得静默覆盖已有会话的执行根。
- **组织空间导入**：必须联网，以备份中的云空间 ID 查询当前组织、成员资格及最新元数据；无权限、组织终态或空间已删除时拒绝该组织空间恢复，保留源包并说明。当前云端 id/name/status/version 为准，只恢复本账号本设备的内容关联、记忆和待确认文件夹映射；不得用备份覆盖云名称/状态、重命名云空间、创建新组织空间或恢复旧成员权限。同名不构成合并依据，必须按云 ID 对齐。
- **执行根重映射**：备份中的设备 ID 与绝对路径仅为来源信息；换机或路径失效时，用户重新选择并确认本机绑定根后，才更新 execution_root/device_id、驱逐缓存并恢复执行资格。未就绪的会话明确提示不能执行，不自动改用当前主文件夹或沿用旧设备路径。
- 跨版本兼容：导入器按清单内 schema 版本兼容；不兼容给明确错误与升级指引；与 §1.8 旧仓迁移（`~/.workdeck` 能力导入）互不混淆——本节仅新平台账号内/换机迁移。
- 备份范围扩展预留（2026-11-10 同步轮登记）：US-CLI-75 建库后，备份清单可含知识库 `raw/`+`manifest.json`（向量索引为可重建派生态**不备份**）；随 US-CLI-64 P1 实现时一并落。

## 8.12 个人本地知识库（US-CLI-75/76，P0；2026-11-10 同步轮增补）

> 口径来源：[research-self-evolution-local-kb-2026-11.md](../reports/research-self-evolution-local-kb-2026-11.md) §3（按当时钉版 AgentScope 2.0.11 源码核证，该报告末尾有 2.0.12 复核节）+ 用户裁定 R-C/R-E/R-F（design README §5.4）；术语见 glossary.md A.2.4（本地知识库/重排）。**零自研 RAG 管线**——官方五模块库模式直用。2.0.12 复核：五模块符号面仍在，但多库检索改为逐个失败隔离、Qdrant 按集合实际度量归一分值方向，跨库合并排序的自研修正不再需要（[research-kernel-upgrade-2.0.12-2026-11.md](../reports/research-kernel-upgrade-2.0.12-2026-11.md) §4.2/§5）。

| 项 | 规则 |
|---|---|
| 载体 | 官方 RAG 栈（Parser×6 / ApproxTokenChunker / Embedding / VectorStore / KnowledgeBase 句柄）**库模式**直用（内核单进程）；挂接点=中间件工厂每轮装配（`extra_agent_middlewares`，与记忆中间件 §8.7 同点） |
| 目录与事实源 | 唯一权威树 §1.3：`accounts/<account_id>/knowledge_bases/<kb_id>/{raw/,manifest.json}`，共用向量索引为 `accounts/<account_id>/knowledge_bases/index/`（官方 QdrantStore path 单实例、每库一 collection，中性目录名）。manifest 只存库名/云端目录模型 ID/collection/chunker/维度/schema_version，不含密钥或凭证明文；嵌入模型建库后不可变。platform.db 管平台业务，engine.db 经官方 API 管 KB/文档官方记录，manifest 管建库配置，索引可由源文件+配置重建，不存在 engine 唯一业务真相的口径。 |
| 建库锁嵌入模型 | `DimensionPolicy` 建库定维度；嵌入模型＝云嵌入档（经模型网关；本地 Ollama 嵌入当前不支持、留演进位——2026-11-22 阶段 5 Q-7 裁定）。**本地存储不等于不传内容**：输入由本地 Parser 解析（该阶段零外发），嵌入分块与检索查询发送至所选栈端点，须单独展示数据范围/目标端点/计费并确认；政务仅准栈内端点；扫描件的 OCR 预处理另走 §3.15 栈内授权上传，不属于本地解析链路。换嵌入模型须新建库。 |
| 状态机 | 官方文档状态机 `pending→parsing→chunking→indexing→ready/error`；索引失败**显式置 error+原因**（不静默）；异步索引不阻塞 UI |
| 隔离与单例 | 一库一目录物理隔离；KB 句柄单例注册表（同 §8.7 记忆注册表模式：`registry[kb_id]=(句柄,引用计数)`，禁每轮新建）；检索范围仅挂接库（跨库不串负例必测） |
| 删除与重建 | 删库/删文档级联清理（向量+记录+源文件按删除选项），二次确认；源文件完好时「重建索引」一键重建派生态 |
| 检索 | RAGMiddleware（**agentic 模式**〔2026-11-23 核证落定，P-10c/D-2 闭环：agentic＝官方经 ``list_tools`` 暴露单一 ``search_knowledge`` 工具、Agent 自主检索——会话工具面板「知识库检索」工具行判据承载（US-CLI-76）；static＝每轮自动注入 HintBlock，非判据要求，不采用〕）；**检索失败显式化**——官方 static 模式失败=记日志继续回复，本平台必须在回复侧暴露+「重试检索」入口（A-5 失败显式，S-7），主流程回复不阻断；耗尽/鉴权拒绝按 US-CLI-46 停链（``retrieval_fatal`` 产品事件，fatal 标记） |
| rerank | 默认关；开启云重排单独告知将发送查询+候选片段、目标栈端点与独立计费，政务仅栈内。使用平台统一目录，不新设复杂模式面板。收费调用走 §5.5；estimated 仅在途，最终原生 usage/已登记按次项才收费。失败保向量序并显式标注；双源检索（云端企业库，P2）仍要求重排。 |
| 计费 | 建库/检索的内部模型调用（嵌入/重排等）计入用户积分、独立计费项明细单列（同 D-19 记忆口径）；嵌入一律云嵌入经网关计费（原「纯本地档（Ollama）计费与单价」值级遗留随 2026-11-22 阶段 5 Q-7 裁定收口） |
| 清理与备份 | 账号 knowledge_bases 域纳入 US-CLI-52，整域清除含 raw 必须确认；清缓存不删 raw/manifest；停句柄后才能重建/删索引，切账号关闭句柄（§1.7）；备份只含 raw/manifest 与必要官方配置，不含可重建 index（§8.11）。 |
| 分阶段验收 | ① 本地文件/manifest/索引位置和跨账号隔离；② 本地 Parser 阶段零外发断言（嵌入分块/检索查询走云嵌入经网关；原「Ollama 嵌入零外网」分支随 2026-11-22 阶段 5 Q-7 裁定移除），OCR 上传按 §3.15 单独验收；③ 开云嵌入与云重排分别断言告知/确认、数据范围与目标端点/计费归因，政务拒栈外；④ 网关回答阶段检索片段可随提示词发送模型，单独验收且不得宣传全会话不外发；⑤ 跨库不串、缺索引可重建、失败显式。 |

## 8.13 内核本地端点登记（空间/会话/记忆/知识库域；2026-11-23 阶段 5 Q-2 裁定登记——D-3 闭环）

> 命名空间与登记格式见 §3.18 引言（本地 `/v1/**`，仅本机渲染层经 preload 白名单通道消费）。

| 方法 | 路径 | 语义 |
|---|---|---|
| GET/POST | `/v1/spaces` | 空间列表/创建（创建 `kind='normal'`；默认空间按会话自动落 §8.6，不走显式创建）。创建载荷可带 `icon`/`color` 与可选 `folder{real_path,confirmed}`：带文件夹时校验与落库同事务，校验不过不落空间行（2026-11-24 登记） |
| PATCH | `/v1/spaces/{id}` | 重命名/改图标与颜色（`icon`/`color`，2026-11-24 登记）/转普通（`convert_default`）/归档（归档可逆、各类空间同一入口；专属默认空间不可直接删除、随归属任务级联永久删除，§8.15） |
| GET/POST/DELETE | `/v1/spaces/{id}/folders` | 绑定清单/绑定（L1 校验与判重，§8.2/§8.5；网络盘/可移动盘未确认→422 `SPACE_FOLDER_CONFIRM_REQUIRED`，2026-11-25 登记）/解绑（被执行根占用→返回占用会话清单并 409；主文件夹解绑先指定新主） |
| POST | `/v1/spaces/{id}/folders/{fid}/primary` | 设主（每设备一主，并发唯一索引兜底） |
| POST | `/v1/sessions/{session_id}/bind` | 会话关联空间（创建官方会话后落 `business_space_session`；`space_id` 省略=按会话默认空间，§8.6/D-09） |
| GET | `/v1/sessions/bindings` | 会话→空间归属全量清单（`{bindings:[{session_id,space_id}]}`；只返回未归档会话，US-CLI-16 侧栏两组列表的数据半边，主进程聚合官方会话列表后供渲染层，2026-11-23 审核轮登记） |
| GET | `/v1/sessions/archived` | 已归档会话清单（`{archived:[{session_id,space_id,archived_at}]}`；读取 `business_space_session.archived_at` 软标记） |
| POST | `/v1/sessions/{session_id}/archive` | 归档会话：写入 `archived_at`（204） |
| POST | `/v1/sessions/{session_id}/unarchive` | 恢复会话：`archived_at` 置空（204） |
| GET/POST | `/v1/custom-models` | 本机自定义模型清单/创建（POST 201；本地表 `business_custom_model` 不含密钥，创建时校验凭证实例未被占用） |
| PATCH/DELETE | `/v1/custom-models/{id}` | 改显示名、启用态、思考能力与上下文窗口/删除（DELETE 204） |
| PUT | `/v1/custom-models/{id}/secret` | 主进程推送第三方密钥到内核内存（204；不落盘、不写日志） |
| PUT | `/v1/kernel/auth` | 运行时认证状态更新（仅账号运行时；票据门；字段/错误码/原子性见 §7.1.1） |
| GET | `/sessions/{session_id}/stream?agent_id=...&after?` | 官方流 relay（main 唯一直连例外）；`after` 用最新历史页 `event_cursor`。`REPLY_END` 为正常收尾；回复挂起（等待权限/等待客户端结果）时无 `REPLY_END`，财务轮保持 open，恢复与统一封账见 §8.14。官方历史读改走聊天域 `GET /v1/chat/{session_id}/snapshot` 与 `/history`（2026-11-29 登记） |
| GET | `/v1/models` | 能力注册表合并视图（US-CLI-22：官方 ModelCard 能力/窗口基线＋云端覆盖层可用性/默认档/展示；在平台合并视图之后追加本机启用的自定义模型，`model_id=byok:<id>`、`source='custom'`，合并规则 §9.2；渲染层偏好页消费；Authorization 由调用方透传，云端不可达降级仅官方卡并显式标注——2026-11-23 T-c03 登记；云端可达而平台模型不在目录→不可用、原因「未配置模型渠道」——2026-11-24 登记）；平台行透传 `provider/icon_url`，自定义行透传 `provider` 且 `icon_url=null`，由渲染层按 BYOK 供应商预设解析品牌图标 |
| GET/DELETE | `/v1/spaces/{id}/memories` · `/v1/spaces/{id}/memories/{mid}` | 记忆条目查看/删除（digest/procedure 列表；不暴露记忆库物理路径，US-CLI-21） |
| POST | `/v1/spaces/{id}/dream` | 手动触发记忆整理（官方 dream 能力适配；计费独立项经既有云端链，§8.7） |
| GET/POST/DELETE | `/v1/kb` | 知识库清单/创建（建库锁嵌入模型）/删除（级联清理，§8.12） |
| POST | `/v1/kb/{id}/import` · `/v1/kb/{id}/rebuild` | 文档导入（官方管线状态机）/一键重建索引（停句柄后） |
| POST | `/v1/kb/{id}/search` | 检索（RAG 挂接同 §8.12；失败显式化——返回失败原因供回复侧暴露与重试入口） |

自定义模型错误码（本节唯一登记）：`CUSTOM_MODEL_NOT_FOUND`（404，模型不存在或已删除）、`CUSTOM_MODEL_SECRET_MISSING`（409，主进程尚未推送密钥或密钥未就绪）、`CUSTOM_MODEL_CREDENTIAL_REUSED`（409，凭证实例已被其他自定义模型占用）、`CUSTOM_MODEL_AUTO_NAME_TOO_LONG`（422，自动生成的显示名超过 60 字符，需手动填写；创建与清空显示名的 PATCH 共用）。

## 8.14 内核本地端点登记（聊天域；2026-11-29 聊天窗口重设计契约前置回写）

> 命名空间与登记格式见 §3.18 引言（本地 `/v1/**`，仅本机渲染层经 preload 白名单通道消费）。本节为聊天执行、附件与永久删除端点的唯一登记处。旧 `POST /v1/chat/{session_id}/round` 开轮端点随本轮删除：唯一执行标识改为官方 `reply_id`，预检改在官方 REPLY_START 之后、首次模型/工具调用之前进行（§5.5.2）；`DELETE /v1/chat/{session_id}` 不设，会话删除统一走 `DELETE /v1/sessions/{session_id}`。

| 方法 | 路径 | 语义 |
|---|---|---|
| POST | `/v1/chat/send` | 单次幂等发送：`{client_message_id, owner_type, owner_id, payload{text, content_parts?, space_id?, model_id, attachment_ids[], permission_mode?}}`（`permission_mode` 2026-12-01 整改轮登记：仅新会话生效，`ensure_session` 后落官方会话档，缺省 `accept_edits`）；内核在同一命令内完成幂等检查（同 ID 同摘要返回既有状态、异摘要 409 `CHAT_DISPATCH_CONFLICT`）、草稿建会话（确定性 workspace_id 可恢复）、附件 owner 迁移、官方 `/chat/` 与状态落库；超时落 `unknown`，不自动重发 |
| PATCH | `/v1/chat/{session_id}/permission-mode` | 切换交互会话权限档（2026-12-01 整改轮登记）：请求体 `{permission_mode}`，值域 `default/accept_edits/bypass`（`explore/dont_ask` 不上 UI；`bypass` 仅此路由放行，见 §8.5 L4）；无 owner 绑定 409 `SPACE_SESSION_UNBOUND`；运行中官方 409 透传；成功返回 `{permission_mode}` |
| GET | `/v1/chat/dispatches/{client_message_id}` | 查询发送/编辑重发状态（DispatchView：owner/operation/target/anchor/status/session/agent/bind/queue/reply/error_code） |
| POST | `/v1/chat/dispatches/{client_message_id}/reconcile` | 核对官方 queue/history 与截断进度；确认官方未接收才恢复发送，不盲目重发；无法确认保持 `unknown` |
| GET | `/v1/chat/owners/{owner_type}/{owner_id}/dispatches/pending` | 重启后核对未完成发送/编辑（prepared/dispatching/unknown 清单） |
| POST | `/v1/chat/{session_id}/messages/{message_id}/edit-and-resend` | payload 的 `content_parts` 与 send 同规则（§3.19），编辑时恢复引用、发送前重验；编辑截断重发（术语表 A.2.4）：校验后获取产品 edit lock＋官方 session run lock（TTL 600 秒），截断目标用户消息及后续上下文，以新官方轮重新发送；`unknown` 只显式 reconcile，不自动重试 |
| GET | `/v1/chat/{session_id}/snapshot` | 官方历史＋`event_cursor`＋官方 status＋当前轮＋附件＋model_id＋`active_edit` 编辑恢复状态；目标增补消息能力引用与当前/最近轮 `monitor/local_version`（§3.19/§8.16，终态也返回）；model_id 为产品模型 ID（BYOK 按会话凭据反查恢复 `byok:<id>`，其余为官方模型名）；与 edit lock 同锁，编辑期间返回稳定快照、不返回半截断历史 |
| GET | `/v1/chat/sessions` | 官方会话列表与内核空间/绑定/归档/删除阻塞原因聚合（侧栏数据半边）；会话项带本地 `delete_block_reason=in_flight/editing/settling/null`，空间项带 `session_count` |
| GET | `/v1/chat/{session_id}/history` | 官方历史分页（参数 `before/limit`）；目标增补该页消息能力引用与相关轮 `monitor/local_version`（§8.16）；编辑锁内返回 409 `CHAT_EDIT_CONFLICT`（不返回半截断历史）；官方不可达 502 |
| PATCH | `/v1/sessions/{session_id}/model` | 会话中切换模型：按 `model_id` 解析配置并切官方会话模型（US-CLI-29：官方 PATCH 整对象替换——类型/凭证引用/模型/参数四字段全量；409/422 分支语义见 §9.3） |
| POST | `/v1/chat/{session_id}/resume` | 多工具原子 resume：先原子校验全部决定（ID 集合＋request digest＋官方工具快照），再获取云端执行容量，最后调官方 `/chat/`；判重只依据官方持久状态，不读内存 replay log |
| POST | `/v1/chat/{session_id}/answer` | AskUser 问答原子回投（2026-12-01 五轮反馈登记）：请求体 `{agent_id, reply_id, answers:[{question, selected[], other?}]}`（extra=forbid，422 由 `_parse` 统一）；per-session 锁→官方 status/history 全量→收集尾部 `state=submitted` 且 `name=="AskUser"` 的 tool_calls→整包校验（ID 集合＋question 集合与官方 `AskUserParams` 一致）→云端准入（复用 resume `_acquire_running`）→`ExternalExecutionResultEvent`（`execution_results` 携 `AskUserMetadata` 形状 metadata）→官方 `/chat/`（send/resume/answer 三入口统一带 `client_builtin_tools=["AskUser"]`）→`transition(RESUMED)`；失败重读 applied 分类复用 resume 形制；体态六态同 resume、HTTP 恒 200 |
| POST | `/v1/chat/{session_id}/interrupt` | 官方 interrupt＋统一封账（`RoundCloseCoordinator`；已产生 usage 结算收尾 `finished_reason='interrupted'`；竞态 reply_id 幂等不重复结算，US-CLI-53） |
| GET | `/v1/chat/{session_id}/rounds/{reply_id}` | 内核聚合轮读：校验 session 归属；目标增补本地 `monitor/local_version`（§8.16，云端账务读失败不得伪造或清空本地监控）；nonbillable/admission_rejected 直接返回本地，batch yes 调云端轮读（§5.5.2 协议登记），unknown 返回 syncing（本地 batch yes 而云端 404 时报 syncing/error，不改判 nonbillable） |
| POST/DELETE | `/v1/chat/attachments` · `/v1/chat/attachments/{id}` | 附件登记/移除（引用式落点：main `realpath+lstat` 归一；目录/指向目录的 symlink 返回 `directory_detected` 引导绑定空间；渲染层只收 attachment_id 与安全元数据，路径不出内核/main） |
| POST | `/v1/chat/attachments/space-file` | 工作区文件转附件登记（2026-12-04 登记，行为见聊天窗口重设计 §13.9）：请求体 `{owner_type,owner_id,space_id,rel_path}`——内核按 space_id 解绑定空间根并拼接相对路径后复用 register 编排（realpath+lstat 归一、file_identity 落库、owner 迁移同 register），返回附件视图；路径不出内核/main（渲染层只传 space_id＋rel_path）；越界 403；hard deny 拒绝；错误码同 register：`ATTACHMENT_STALE`/`ATTACHMENT_DENIED`/`ATTACHMENT_LIMIT` |
| GET | `/v1/chat/owners/{owner_type}/{owner_id}/attachments` | owner 附件清单（活跃引用上限 50，§11.6） |
| POST | `/v1/chat/attachments/{id}/validate` | 重验存在性/文件身份/hard deny（结论：hard deny→denied、身份/存在失败→stale、否则 ready；上传即同意无 ask） |
| POST | `/v1/chat/attachments/{id}/grants` | 签发单次授权（attachment_grant：operation 值域 `preview/system_open/preview_network/edit`；nonce 只存哈希、绑定文件身份与 policy_version；preview_network 另绑规范化目标 URL） |
| POST | `/v1/chat/attachments/{id}/grants/consume` | 条件更新原子消费（重复 nonce `ATTACHMENT_GRANT_REPLAY`、文件身份变化 `ATTACHMENT_STALE`、目标 URL 变化 `ATTACHMENT_GRANT_TARGET_MISMATCH`） |
| POST | `/v1/chat/attachments/{id}/preview/resolve` | 校验 preview 授权，返回 main 专用路径/MIME（`uwork-preview` 协议处理器按 preview_session_id 校验该行与文件身份，不重复消费） |
| POST | `/v1/chat/attachments/{id}/system-open/resolve` | 校验 system_open 授权，返回 main 专用 exact path（`shell.openPath` 前消费）；main `attachments:showInFolder` IPC 复用同一单次 grant（消费后 `shell.showItemInFolder` 定位文件，2026-12-04 预览面板「在访达中显示」登记） |
| GET/PUT | `/v1/chat/attachments/{id}/content` | 编辑内容通道（2026-12-04 附件整改登记，行为见聊天窗口重设计 §13.8）：GET 携 `grant_id/nonce` 读全文（仅 text/*，返回 `{content,mime,size,file_identity}`）；PUT body `{grant_id,nonce,content,base_identity}` 校验已消费 edit grant＋身份＋hard deny＋`base_identity` 与当前 `file_identity` 一致后原子写回（tmp＋`os.replace`），返回 `{size,file_identity}`；外部改动 409 `ATTACHMENT_EDIT_CONFLICT` 不静默覆盖；校验失败 422；文件正文进 renderer 仅经此通道与预览协议两个受控开口 |
| DELETE | `/v1/chat/owners/{owner_type}/{owner_id}/attachments` | 清理 owner 附件引用与授权，不删源文件（存在 dispatching/unknown dispatch 的草稿先 reconcile，不直接清理） |
| DELETE | `/v1/sessions/{session_id}` | 任务永久删除（§8.15）：官方删除＋本地关联/附件/授权/dispatch/终态 pending 清理；账单、账本与审计保留；重复删除返回 204；阻塞 409 `SPACE_DELETE_BLOCKED`（reason=in_flight/editing/settling）；外部托管会话 409 `MANAGED_SESSION_DELETE_FORBIDDEN`；官方删除不可达/本地清理失败 503（可重试） |
| DELETE | `/v1/spaces/{space_id}` | 空间永久删除（§8.15）：请求体必须 `{confirm:true}`，级联永久删除其下全部任务/绑定/记忆；重复删除返回 204；请求体未带 `{confirm:true}` 422 `SPACE_DELETE_CONFIRM_REQUIRED`；组织空间 409 `SPACE_DELETE_FORBIDDEN`（reason=organization）；任一任务阻塞 409 `SPACE_DELETE_BLOCKED`（reason=in_flight/editing/settling）；官方删除不可达/本地清理失败 503（可重试） |
| GET | `/v1/spaces/{space_id}/files?path=<相对路径>` | 工作区文件面板目录列举（2026-12-04 附件整改登记，行为见聊天窗口重设计 §13.9）：返回 `{entries:[{name,rel_path,is_dir,size,mime}]}`；相对路径必须落在该空间绑定根内（越界 403，不允许绝对路径与 `..`）；hard deny 路径与条目过滤后不出现；仅元数据，文件正文经 `POST /v1/chat/attachments/space-file` 转已登记附件后走预览链（§11.7），本端点不下发正文 |

**resume 结果以响应体表达（2026-12-01 修复轮登记）**：`POST /v1/chat/{session_id}/resume` 恒 HTTP 200，结果以响应体 `status` 六态表达（`dispatched`／`dispatched_pending_validation`／`waiting_admission`／`already_applied`／`conflict`／`interrupted`），`conflict`／`waiting_admission` 附 `code`（`CHAT_PERMISSION_CONFLICT`／`CHAT_ADMISSION_WAIT`／`CHAT_ADMISSION_UNKNOWN`，实现为 `chat_hitl.HitlResumeResult`）；renderer 须按体态分支处理，不得仅凭 HTTP 200 判成功。`POST /v1/chat/{session_id}/answer` 体态同口径（2026-12-01 五轮反馈登记）。

**附件投影与账号 DB 边界（2026-12-01 五轮反馈登记）**：附件投影单口径——发送期模型侧文本行＝`[附件] {name}（attachment_id={裸id}，{mime}，{size} 字节）`，块 ID 保留 `attref_<attachment_id>`，`business_chat_attachment_ref.source_block_id` 经构造期 `attachment_id→block_id` 显式映射写入（废文本键查找）；`read_attachment` 只认裸 id（带 `attref_` 前缀＝边界错误＋指引文案，不做前缀剥离兼容），`action=text` 为**文本视图**（可解析 mime 桥接官方 `agentscope.rag` 解析器 Text/PDF/Word/Excel/PPT，range 作用于文本视图 UTF-8 字节；`metadata.text_size` 登记文本视图字节数；`action=data` range 仍作用于原始文件字节）；账号 DB hard deny——`accounts/*/platform.db*`、`accounts/*/engine.db*`（含 `-wal`/`-shm`）入路径 deny 模式、Bash 工具子串 deny `platform.db`/`engine.db`，allow 规则不可覆盖（防模型经 Bash sqlite3 dump 附件表＋Read 直读原文件旁路附件可见性门，engine.db 实证）。

`GET /v1/chat/{session_id}/snapshot` 的 `active_edit` 形状为 `{client_message_id, target_message_id, status=dispatching|unknown}` 或 `null`；`GET /v1/chat/sessions` 的会话项带本地 `delete_block_reason=in_flight/editing/settling/null`、空间项带 `session_count`，供侧栏置灰与删除确认展示——两者都是本地投影，不是删除资格的最终裁决（§8.15）。main 对应 IPC 只代理上述产品端点，唯一例外是官方 `/sessions/{session_id}/stream` SSE relay（§8.13；main 在 IPC 出口做渲染层安全投影，原始工具输入/结果、权限请求载荷与未知字段不进渲染层）。

免计费轮（BYOK）：send 按模型来源识别 `byok:` 前缀，本地登记 `billable=false`，不调云端预检并跳过逐调用守卫与云端侧封账（术语表 A.2.4「免计费轮」）；BYOK 轮使用同一官方 `reply_id`，无云端批次。未武装计费的开发运行时同样写 `billable=false/batch_state=no` 后透传。

**统一封账与启动恢复（内核侧，2026-11-29 聊天窗口重设计登记）**：所有轮终态只经 `RoundCloseCoordinator` 与既有 `business_settle_outbox`，不由中间件/interrupt 各自直接 close。coordinator 读 pending，已 terminal/admission_rejected 直接返回；batch unknown 先核对云端，不可达保留 unknown/close_intent 由 outbox worker 再核对；单事务更新 pending 与 outbox；billable 轮尽力以云端最新 state_version 先置 terminal 拒绝新调用，失败由 close outbox 再置；admission_rejected 不创建财务 close，但恢复扫描视其为终态不重复预检。终态映射（官方 `exceed_max_iters` 为受控收尾，按完成映射，不虚构 error 财务事件）：完成=completed/completed/null；用户打断=interrupted/interrupted/null；积分耗尽=stopped/partial_due_to_credit/credit_exhausted；组织额度耗尽=stopped/error/quota_exhausted；权限撤销=stopped/error/permission_revoked；租期过期=expired/interrupted/expired；致命错误=error/error/error；预检拒绝=admission_rejected（批次否/未知，stop_reason=rejection_code）。`RoundRecoveryService` 账号运行时启动执行一次、之后每 30 秒补扫（产品常量，不开放配置面）：扫描非 terminal pending——官方已终态按官方原因收尾；官方 awaiting_permission 置本地 awaiting_permission 并 best-effort 云端 awaiting；云端 closed/stopped/expired 而官方仍 running 先官方 interrupt 再收尾、不重开；admission=in_progress/batch=unknown 且官方无在途调用用同 reply_id 补 precheck（已有批次幂等回读）；官方 idle 无终态证据标 error 不无限挂起；BYOK/expires_at 为空的轮不虚构 expired。所有恢复动作幂等，不重复建轮、不重复 close。outbox 唯一投递器：2xx 标 acked、409 重查权威终态后 acked、401/403/5xx/网络退避保留；轮读 404 不作为「无轮」证据（可能跨账号/设备不符/非成员），保留 unknown 退避、不改判 nonbillable；reply_id 唯一只 close 一次，云端租期扫描兜底。

**错误码登记（聊天域，本节唯一登记，2026-11-29 聊天窗口重设计裁定）**：`CHAT_DISPATCH_CONFLICT`（同 client_message_id 但载荷摘要与既有行不一致）、`CHAT_RESULT_UNKNOWN`（发送/编辑结果无法确认——超时或无官方回执，只能显式 reconcile，不自动重发）、`CHAT_BIND_FAILED`（草稿首轮发送中空间绑定失败：保留 draft owner 与已建官方会话，重试只补绑定）、`CHAT_EDIT_CONFLICT`（编辑目标不存在且无法按 target_created_at 定位，或会话非 idle/有活动轮/在途 dispatch/专家团等外部托管会话不允许编辑，或编辑锁内读取 history）、`CHAT_PERMISSION_CONFLICT`（resume 提交决定与官方持久状态不一致——digest 不符、决定集合不全或既有证据不完整）、`CHAT_ADMISSION_WAIT`（云端执行容量不足，轮置本地 waiting_admission、权限保持 submitting，重试复用已保存的同一组决定）、`CHAT_ADMISSION_UNKNOWN`（云端轮准入状态无法确认——决定不下发、不占容量、不重发，待重查后重试；2026-11-30 Task 6 补登记）、`CHAT_PERMISSION_MODE_INVALID`（`PATCH /v1/chat/{session_id}/permission-mode` 载荷缺 `permission_mode` 字符串或值域外——422；2026-12-01 整改轮补登记）、`CHAT_PERMISSION_MODE_CONFLICT`（官方会话运行中切换权限档 409 透传——「轮次结束后可切换」；2026-12-01 整改轮补登记）、`CHAT_PERMISSION_MODE_FAILED`（官方权限档切换调用失败——502；2026-12-01 整改轮补登记）、`SPACE_DELETE_BLOCKED`（在途会话、dispatching/unknown 编辑重发或未结清计费拒绝删除且零改动）、`SPACE_DELETE_FORBIDDEN`（组织空间只归档、拒绝永久删除——409，detail.reason=organization，语义独立于 `SPACE_DELETE_BLOCKED` 的阻塞三态；2026-12-01 修复轮补登记，本节为唯一权威登记）、`SPACE_DELETE_CONFIRM_REQUIRED`（空间删除请求体未携带 `{confirm:true}`——422）、`MANAGED_SESSION_DELETE_FORBIDDEN`（专家团/标准作业流程/消息渠道外部托管会话拒绝删除——官方删除会级联成员会话、超出产品清理范围；409，detail.reason=managed，语义独立于 `SPACE_DELETE_BLOCKED` 的 in_flight/editing/settling 三态；2026-12-01 Task 17 复审补登记）、`ATTACHMENT_STALE`（文件不存在或文件身份与登记不符）、`ATTACHMENT_DENIED`（路径策略硬拒绝，含 `.pem`，任何确认不可覆盖）、`ATTACHMENT_LIMIT`（同 owner 活跃附件引用超 50 项）、`ATTACHMENT_GRANT_REPLAY`（同 nonce_hash 重复消费授权）、`ATTACHMENT_GRANT_TARGET_MISMATCH`（preview_network 授权消费时目标 URL 与签发不一致）、`ATTACHMENT_NETWORK_DENIED`（preview_network 目标非 http/https、命中 loopback/私网/link-local 或重定向逐跳校验未通过）、`ATTACHMENT_EDIT_CONFLICT`（编辑写回时 `base_identity` 与当前 file_identity 不符——文件已被外部改动，拒绝覆盖、不静默写回；409；2026-12-04 附件整改登记）。

## 8.15 任务与工作空间永久删除（2026-11-29 聊天窗口重设计裁定回写）

> 承接 §8.10 删除行；回收站作废后的唯一删除路径，端点登记见 §8.14。

- **回收站作废**：30 天软删生命周期退役，只保留归档与永久删除；旧软删方法/常量删除，已有墓碑行一次性迁移为归档（§2.7.2 迁移语义），不保留隐形生命周期。
- **空间级联**：删除工作空间级联永久删除其下全部任务，确认弹窗显示任务数、记忆清理说明与「磁盘文件不会删除」提示；同一真实路径可被多个空间绑定，只删本空间绑定行。
- **默认空间随任务删除**：删除任务时其专属默认空间一并永久删除；已转为普通空间的保留；组织空间只归档不永久删除，其下任务可单独删除。
- **前置检查**：在途会话（running/awaiting_permission/awaiting_external_result）、dispatching/unknown 的发送或编辑 dispatch、未结清计费（billable 轮云端批次未达终态 closed/stopped/expired——与聊天窗口重设计 §11.5 域内终态同口径）一律拒绝删除且零改动（`SPACE_DELETE_BLOCKED`）；专家团/标准作业流程/消息渠道外部托管会话拒绝（`MANAGED_SESSION_DELETE_FORBIDDEN`，§8.14），避免官方级联超出产品清理范围。官方 session 不存在视为已删（`already_deleted`）继续本地清理；官方 5xx 后复查不存在同样处理。
- **清理范围**：官方 session/message 删除（官方总线/workspace purge 为 best-effort，产品按记录已不存在即删除成功处理并记审计 warning）；本地删 `business_space_session`、附件引用与授权、dispatch 与终态 pending；保留全部 settle outbox 行、云端批次、账本与审计（pending 由 outbox worker 继续幂等关闭）；端侧写 `session.deleted`/`space.deleted` 元数据审计（唯一 `AuditWriter`，§2.6.1 链协议）。记忆目录在删除对应空间行之前清理；本地清理失败保留尚未完成的空间/会话行供重试，已成功的官方删除不恢复。
- **边界**：不调用官方 `Workspace.reset()`（会清整个 agent 工作区），不承诺删除共享 `data/` 内容寻址 blob（后续如需回收另立引用计数 GC）；用户绑定文件夹永不删除。
- **交互**：任务和空间统一普通危险确认弹窗，不输入名称；入口＝侧栏任务/空间菜单＋设置「归档」页；侧栏删除置灰用本地投影 `delete_block_reason`（§8.14）；删除当前打开任务时关闭 relay、中止传输、清空 store 并回到草稿。

---

## 8.16 当前任务监控与资源归属（US-CLI-53/59/60/71/87，2026-12-04）

本节数据与行为已实施（代码面与隔离库自检见 实施交接；真实账号库升级仍待备份授权）。监控是官方执行与本地证据的投影，不承担调度、不新增前端 store/事件总线/鉴权或策略配置。

### 8.16.1 唯一归属与持久化

- 归属链为账号 → `session_id` → `client_message_id` → 官方 `reply_id` → `tool_call_id`/任务 ID/资源 ID。不得以「当前页面」「最后一条消息」猜迟到事件所属轮。产品 `chat_dispatch_started` 建立幂等键与轮 ID 映射；没有映射的证据先留在其真实归属下，不塞入另一轮。
- `business_pending_reply` 增加可空 `monitor_json TEXT`，仅存本轮监控快照；复用该行 `local_version` 的事务递增/CAS，不设新业务执行状态机。内容为 `{schema_version:1, capability_references[], capabilities[], tasks[], resources[], summary, coverage}`。`summary` 为 `{message_id,block_ids[],kind:"model_final"}` 或 null，正文仍取官方历史，不另存一份模型回答。
- 能力项保留 ID、类型、名称/图标键/版本/摘要快照、组件关系、可用工具映射及装配结果。调用证据单独按 `tool_call_id` 保存 `requested/awaiting_permission/invoked/succeeded/failed/denied/interrupted`，并保留 `executed` 布尔证据；不能用单一「已使用」覆盖失败或未执行。技能加载记录含实际加载版本和摘要，且不自动算成业务工具调用。
- 任务项为官方 Task 的安全投影（ID、名称、pending/in_progress/completed、依赖），另保留本轮首次出现/实际更新证据。官方 `tasks_context` 跨轮留存，本轮只收本轮创建或更新的任务；之前的任务被本轮继续更新时标记「沿用计划」，不复制所有旧完成项当成本轮进度。只读 TaskList 不等于重新执行整份计划。
- 资源项为 `{resource_id,role:source|output,origin:upload|file_read|web_fetch|tool_output,attachment_id?,url?,title,change?,evidence[]}`。每条 evidence 含 `reply_id`、消息/块或 `tool_call_id`、事实类型与结果状态；本地文件定位复用附件登记表，不在 renderer 或监控事件暴露绝对路径。URL 仅保留可安全展示/打开的 http/https 地址，去除用户信息、敏感查询值，无法安全表达则只展示标题并禁打开。
- 本地文件/目录继续用 `business_chat_attachment` 与 `business_attachment_grant`：登记表补 `registration_origin=upload|tool`（缺省 upload）与 `entry_kind=file|directory`（缺省 file）。用户选择/拖拽目录仍只引导绑定空间；仅有已核验工具证据的目录可登记为 tool/directory。目录不走 read_attachment 的 text/data 或 HTML 预览，不伪造大小，系统打开同样须校验根与单次授权。上传额度 50 项只约束 upload；工具登记不得自动进入输入框待发送附件或随下条消息再发。
- 上述三列登记为账号本地库 `user_version=3` 增量；经既有 `db.py`/本地 schema 管线只加列、不重建、不自动清库，v2 升级不重放旧迁移。实施自检仅在显式隔离的 `UWORK_DATA_ROOT` 验证；真实账号库升级仍须既有备份授权流程。旧轮 `monitor_json=null` 表示「历史未记录」，不伪造完整监控；可由已持久化官方调用/结果补建有证据部分，并标明覆盖不完整。

### 8.16.2 事件与快照流程

1. 发送预校验后持久化原命令，官方 REPLY_START 后关联 dispatch/pending；首次模型调用前完成 §3.19 装配并记录结果。装配失败使本轮显式失败，不另开隐藏轮，不停整个内核。
2. 计划复用官方 TaskCreate/TaskUpdate 与 `agent.state.tasks_context`。官方 `StateChangeMiddleware` 已发 `CUSTOM:state_updated`，但值含 `permission_context`，且无 `reply_id`，不能整包开白名单后绑定当前可见轮。产品薄中间件从官方状态与调用上下文提取本轮安全投影，官方 state_updated 只作为同会话失效刷新提示；不新造计划工具或重复维护计划真源。
3. 内部实际执行与结果经公开 `on_acting` 观测；外部回投及后台卸载须从官方已校验结果/持久历史补齐，不只盯 UI 当前连接。每个有变化的监控快照先提交本地事务，再用**现有官方总线**发布 `CustomEvent(name="chat_monitor_updated", value={session_id,reply_id,local_version,monitor})`；main 显式字段白名单安全投影后仍走唯一 `chat:event`。不得把任意工具 metadata 原样投递。
4. 扩充现有 `/v1/chat/{session_id}/snapshot`、`history` 与 `rounds/{reply_id}` 的读响应，带对应轮的 `monitor` 与 `local_version`（包含终态轮）。快照失败保留已有内容并提示待核对；不能以空态掩盖失败。history 分页只附该页相关轮，不全量拉整个工作空间。
5. `useActiveChat` 同一 store 内按会话/轮持有监控投影；面板只派生，不自行订阅另一条 SSE。相同 `local_version` 幂等，较旧版本丢弃；工具/资源按稳定 ID 去重。现有 `event_id` 包含 `stream_id/seq`，只能处理代际内投递身份，不能用它跨重连去重业务事实。业务快照版本与官方 cursor 是不同轴，二者都要校验。
6. 断线与切换复用「关旧代际 → 快照＋cursor → 新代际挂流」；监控事务可能与官方历史游标有时间差，重连后再读目标轮快照收敛，终态同样补读一次。重连追溯粒度为快照级 event_cursor（钉版官方 live 流不发逐事件 SSE id，主进程不做死透传）；不能靠本地 seq 推算丢失事件。A 的异步返回只更新 A，切账号清所有活动引用。
7. `RoundCloseCoordinator`/`RoundRecoveryService` 仍决定轮终态；完成、失败、打断、拒绝均保留已确认资料及能力证据。终态不自动把 pending 计划项改成完成；允许补齐迟到的已发生结果，但不得从终态恢复执行或增长无证据进度。截断重发清理被截断轮的监控/资源关联，永久删除随既有会话清理，不删用户文件。

### 8.16.3 资源证据与安全

| 情形 | 可登记事实 | 不得推断 |
|---|---|---|
| 上传附件 | 原消息受理后的 `attachment_ref` → 本轮来源「已提供」；成功 read_attachment text/data 后转「已读取」 | 选择到草稿即算已读取；把全会话附件自动归本轮 |
| Read / read_attachment | 成功结果＋经过现有策略核验的文件身份 → 来源；metadata-only 仅表示查看元数据 | 读取文件即输出产物；Grep/Glob 列举名称即已读取正文 |
| Write / Edit | 成功调用＋写后存在性/身份核验 → 输出（写入或修改）；本轮首次存在前后的事实区分新建/覆盖，不以 Write 名字等同新建 | 工具失败或只声明将要写入即显示成功 |
| 网站获取/爬取 | 已知工具的机器可读成功结果，含实际获取 URL/标题/获取状态并关联工具调用 → 网页来源 | 从回复 Markdown、参数中的 URL 或搜索候选列表推定网站已读取 |
| MCP/脚本文件或目录产物 | 工具明确返回的结构化交付记录＋实际落盘/存在性与安全核验；目录仅登记已声明且核验的目录 | 从任意 stdout 提取路径、全盘监听变更、递归罗列工作空间冒充产物 |

官方 `ToolChunk/ToolResponse.metadata` 可以承载产品观测元数据，但 AgentScope 2.0.12 的 MCPTool 最终转换并不原样保留所有上游 `structured_content/_meta`；有文本时还不会把 structured_content 追加为 JSON 文本。因此首发适配必须基于**实际能穿透该钉版官方转换的内容**（如工具返回 TextBlock 中有明确 JSON schema 的资料记录）及真实工具语义，不能只规定上游写 `_meta` 就宣称打通。建议产品归一记录形状为 `{role,kind:file|directory|website,target,title?,action:read|write|modify|return,success}`，由内核已知工具适配代码产出，未通过 schema 或事实校验的一律不入已确认列表。无可核验记录时 `coverage` 明示对应工具未提供资料记录，不影响真实工具结果本身；不新增供模型自报成功的通用「登记产物」工具，也不引入配置式字段映射平台。

标准 MCP 首发适配走钉版真实转换：`EmbeddedResource(TextResourceContents)` 的网页正文转为 TextBlock JSON（`uri/text/mime_type`），成功获取后才登记来源；文件/目录 `ResourceLink` 转为 DataBlock URLSource，`file:` URI 经专用解码后核验实体，目录要求 `inode/directory`。Toolkit 会拼接相邻文本块；仅整段可连续解析的 JSON 文档可被结构化适配，不在自由文本中搜路径。普通路径不做 URL 解码，`file:` URI 仅按 URI 规则解码一次；其余结果明示覆盖不足。

去重在同一轮、同一角色内按附件实体/规范化 URL 聚合，保留全部证据；路径与 URL 不混用规范化规则，文件名中的 `%/#` 不作 URL 解码，符号链接目标须实路径复验。来源与产物可指向同一文件，二者角色不互斥。打开动作复用附件授权与 `uwork-preview`/系统打开；主进程以资源归属解析安全 ID，不能接收任意路径。网页仅点击后复用 `chat:openExternal`，来源面限定 http/https，不自动预览联网或带密钥查询。读取/打开失败仅影响该项，禁止全局错误页。

### 8.16.4 界面与组件方向

- 现有 `Chat.tsx` 的聊天工作台内承载唯一右侧监控视图；取证版本尚无独立右侧面板组件，不把计划中的 UI 声称为已实现。只补薄展示组件和布局，复用 ChatView 执行链、顶栏、品牌 token、图标与现有权限卡。
- 五区为进展、总结、输出产物、资料来源、本轮能力；默认当前/最近轮，历史选择不影响执行。无数据给各区诚实空态，加载和失败独立。无需新增百分比进度条；官方 MCP progress/total 只有当二者真实有效且同一工具时才可显示该工具的局部进度，不外推整轮完成率。
- Sender 采用已装 2.10.0 的 `slotConfig` tag/custom ＋ `ref.insert/getValue/clear`；不采用只能承载单一前置项的 `skill` 来模拟多能力混排，不另建富文本编辑器。分类浮层复用官方 AntD 组件：Suggestion 的本版实现为 Cascader，上下/左右是级联导航且无 Tab 完成，不假定原生满足横向三类；用官方 Popover/Tabs/List 组合承载最薄触发/键盘逻辑，不同时叠两套键盘控制器。
- 输出文件优先用已装 FileCard（name/byte/icon/onClick），目录先用同一紧凑资源行与文件夹图标；Sources（items/onClick）只收已校验资料，均经安全打开桥，不让组件默认 href 直通。Folder 是树＋预览组件，不是产物发现器，不为单个输出目录引入全量文件树。XMarkdown 复用现有净化渲染，模型总结不升级成系统核验结论。

# 9. 模型偏好

> 元信息：角色=域设计·模型能力与用户偏好｜状态=基线 v2 修订 3（自包含化：全部设计细节内联于本文）｜更新=2026-11-18
> 上游：design README §2（REQ-MODEL↔US 索引）、本文 §6（参数保真 PoC 门禁）、§2.7.1/§2.7.2（云偏好与本地缓存 DDL）
> 关键裁定：默认档=逐模型配置（D-15）；思考五档+映射表（D-12）；档位/窗口不受套餐约束（D-13）；偏好云端为准+本地缓存（D-14）；模型平台级统一管理，客户端自定义模型（BYOK）按设备本地登记并经独立网关通道，已于 2026-11-28 纳入实现口径。

---

## 9.1 四控件 → 官方字段

| 控件 | 官方字段 | 落点 | 生效时机 |
|---|---|---|---|
| 思考开关 | `Parameters.thinking_enable: bool \| None`（2.0.12 起为三态：未配置即不下发，交回厂商默认）；Anthropic 另有 `thinking_mode: adaptive/enabled/disabled` | 会话聊天模型配置的 parameters | 下一轮（中间件应用，§9.3）；**偏好不发 PATCH**，仅模型切换走 PATCH（运行中 409） |
| 思考强度 | OpenAI `reasoning_effort`；Anthropic 新模型用原生 effort（`thinking_budget` 仅旧模型/兼容端点）；百炼 `thinking_budget`；Kimi `reasoning_effort` | 同上 | 同上 |
| 显示状态 | 客户端过滤官方思考块事件（`ThinkingBlock*`）；Anthropic 新模型开显示须联动厂商参数 `thinking_display=summarized`（否则服务端默认省略，思考块为空） | 客户端 + 厂商参数（必填条件） | 渲染立即；参数下一轮 |
| 上下文窗口 | 官方 `ContextConfig.trigger_ratio`（0.30–0.90，与保留/缓冲比联动钳位） | Agent 上下文配置的**每轮覆盖**（中间件） | 下一轮（运行前） |

**核心结论（源码实证）**：不需要自研「厂商参数注入」——官方模型类已把参数写进请求：百炼把 `enable_thinking` 写进扩展请求体（AgentScope 2.0.9 `model/_dashscope/_model.py:258-267`）、OpenAI 把 `reasoning_effort` 写进请求（`model/_openai_chat/_model.py:242-244`）、Anthropic 把 `thinking/budget_tokens` 写进请求（`model/_anthropic/_model.py:259-264`）。产品要做的只是把「平台五档」翻译成各厂商字段值（§9.9 映射表）+ 经自研网关保真转发。

**语义并不统一，必须逐厂商标注**：
- 2.0.12 复核：思考开关三态化后，「不填即关思考」的隐含语义不再成立——平台五档映射必须显式传值，参数保真回归需覆盖「未配置」用例；ReMe 记忆链的内部模型调用按已裁定口径处理（2026-11-18，2.0.12 升级报告 D-5 / ADR-021）：我方经官方公开字段 `ReMeMiddleware.Parameters.chat_model` 注入网关模型实例，注入时官方不消费内部 config 参数，因此该链的思考档位**由我方注入实例显式钉 `False`**，不跟厂商默认，并纳入参数保真断言；零 monkeypatch。生效性须以一次真实 `auto_memory`/`dream` 请求体确认。
- OpenAI：`reasoning_effort` **只在思考开时发送**（`_openai_chat/_model.py:239-244`）；关闭只是停发强度，部分模型仍可能思考。界面必须把「开关开 + 强度空」视为非法组合。
- Anthropic：新模型**只接受 `thinking_mode=adaptive`**，预算字段会被忽略；关闭必须**同时清空 `thinking_mode`**——它优先于开关字段，只关开关会被覆盖。
- DeepSeek：思考开+强度，原生只支持 `high/max`（官方自带 low/medium→high、更高档→max 映射）。
- Kimi 旗舰（K3）：恒开（能力卡把开关字段标隐藏=强制思考），强度原生 `low/high/max`；上一代仅布尔。
- 智谱 GLM：官方包**无智谱模型类**；只能作为自定义 OpenAI 兼容端点接入，参数无官方保证——界面标注「兼容端点」。

## 9.2 能力注册表：官方能力卡为基线 + 云端覆盖层

官方 `ModelCard`（`model/_model_card.py`）字段与用法：

| 字段 | 用途 |
|---|---|
| `context_size` / `output_size` | 上下文与输出上限；**界面滑杆区间 = [max(8192, min(0.30×context_size, 200000)), 0.90×context_size]**（混合地板 §9.4；不是 0–100%） |
| `input_types` / `output_types` / `parameter_schema` | 含 `application/x-thinking`，或 schema 声明 `reasoning_effort/thinking_enable/thinking_budget/thinking`，即「支持思考」 |
| `parameter_schema` / `parameters_overrides` | 每个模型的参数可用性与范围（如思考预算上限） |
| `status` / `deprecated_at` | 上下线状态 |

每厂商 `_models/*.yaml` 是官方已核实的数据（例：旗舰恒开思考的卡片把开关字段标 `hidden: true`；轻量模型的思考预算上限 393216）。

平台覆盖承载三类业务配置（`business_model_overlay`，DDL 见 §2.7.1）：

| 覆盖字段 | 为什么官方没有 | 内容 |
|---|---|---|
| `is_available` | 商业化规则 | 平台运营上架/下架 |
| `default_level` | 产品默认体验 | 默认思考档；默认窗口按 §9.4 公式由 `context_size` 计算并经 `/v1/models` 下发，不在覆盖表存储 |
| `display_name` | 运营展示口径 | 可空覆盖显示名；空值按模型 ID 的 ASCII 分段规则自动生成，例 `qwen3.8-flash → Qwen3.8-Flash` |

模型展示分组与排序由系统计算；能力、窗口与思考档位映射由客户端官方 `ModelCard` 提供，均不存入覆盖表，也不再由服务端种子维护。用户价格与供应商成本价按 §5.4 双轨维护。渠道目录条目可携带运营标注的 `capabilities` 展示标签（枚举见 §6.9），仅控制台列表展示，不进入覆盖表，也不参与客户端能力判定。

**合并规则**：客户端展示 = 官方能力卡（能力/窗口/思考映射的唯一真源）+ 云端部署与商业覆盖（渠道目录/上架/价格/默认档/显示名）；平台合并视图之后追加本机启用的自定义模型。冲突时平台模型能力以官方卡为准，商业配置与显示名以云端为准；自定义模型只在本机登记，不进入平台覆盖表。云端可达但平台模型未上架或缺就绪条件时不可选；仅云端不可达时沿用既有明确失败口径，不把不可达伪装成可用目录。

**模型为平台级统一管理**（用户裁定 2026-11-03）：不同供应商的平台模型由平台统一目录（网关渠道 `model_catalog` + 覆盖层）管理与计价。自定义模型（BYOK）已于 2026-11-28 实现，来源 `source='custom'`，仅在内核本地登记、经独立 BYOK 网关通道、不进账务；`GET /v1/models` 在平台合并视图之后追加本机启用的自定义模型。

## 9.3 生效时机：中间件每轮应用，不用 PATCH

**官方已给的机制（源码实证）**：聊天服务每次运行都重新构造 Agent（`app/_service/_chat.py:1162-1173`）；会话更新接口在运行中直接返回 **409**，注释写明「Agent 在运行开始时快照配置，中途修改也会被忽略」（`app/_router/_session.py:470-508`）——「在途不打断、下一轮生效」是官方语义，无需自研快照。

**为什么不走 PATCH**（2.0.12 实证口径，2026-11-23 核证回写——原「整对象替换四字段必填」为 2.0.9 旧口径）：官方 ``PATCH /sessions/{id}`` 是 ``exclude_unset`` **字段级部分更新**（省略=保持不变、显式 null=清除），并非整对象替换；但偏好仍不走 PATCH——每轮中间件应用无需持久化会话配置，且避免与运行快照竞争。因此偏好不走 PATCH：

```
偏好存云端（business_model_preference，按账号）
  → 中间件工厂按账号取偏好（60s 缓存；本地缓存表 system_preference_cache）
  → 计费中间件预检（§5.5）
  → 偏好中间件 on_reply：
       agent.model.parameters = merge(当前参数, 本轮偏好)   # 类型保持官方参数类
       agent.context_config.trigger_ratio 等 = 按窗口换算并钳位（§9.4 公式）
  → 官方引擎用改写后的模型/配置执行本轮；本轮内稳定
```

**为什么成立**：官方每轮重建 Agent 与模型实例（`_chat.py:1162`）；模型参数在调用时读取（如 `_dashscope/_model.py:258`）；在 `next_handler()` 之前改写即生效。

**模型切换（用户改选模型）是唯一例外**：仍走官方 PATCH。渲染层只传 `model_id`，内核经 `PATCH /v1/sessions/{session_id}/model`（§8.14）按 `model_id` 解析配置后做官方 PATCH 整对象替换（类型/凭证引用/模型/参数四字段全量）。主进程返回五结果 `applied|conflict|invalid|not_found|failed`，分别对应 200/409/422/404/502。客户端四呈现：`applied`→立即显示新模型、下一轮生效；`conflict`→「本轮不可切换，请结束后重试」并回落实际值；`invalid`→「参数无效」；`not_found/failed`→「切换未生效」及原因。后三类不改本地状态、不排队、不自动重试；下一轮 `REPLY_START` 一律显示实际值。

## 9.4 上下文窗口：换算与钳位

**平台默认窗口（2026-11-29 裁定；云端计算，经 `/v1/models` 下发）**：

```text
default_window_tokens = min(200000, floor(context_size × 0.90))
context_size 未知时返回 null
用户 window_tokens 偏好优先于平台默认值
运行时 trigger_ratio = clamp(window_tokens / context_size, min(0.30, 200000 / context_size), 0.90)
```

运营端不再配置默认窗口比例；`business_model_overlay.default_window_ratio` 已由 `V8__default_window_tokens.sql` 删除，默认体验端点受理 `is_available/default_level` 与可选 `display_name`（缺省保持、空串清空、非空校验后保存）。用户既有 `window_tokens` 偏好不迁移、不覆盖。窗口滑杆/运行时下限采用**混合地板** `max(8192, min(0.30 × context_size, 200000))`（2026-11-29 源码复核裁定：官方 trigger 有效域 `(0, 0.9]`，`0.30×size` 为自设产品地板只对中小模型保留；大窗口模型地板降至出厂默认，名义默认＝运行生效）。

官方 `ContextConfig` 字段（`agent/_config.py:51-192`）与平台用法：

| 字段 | 官方默认 | 平台用法 |
|---|---|---|
| `trigger_ratio` | 0.8 | `有效窗口 / model.context_size`，上限 0.9（官方构造校验：超过即压缩） |
| `reserve_ratio` | 0.1 | 按 `min(0.10, trigger/2)` 计算，不单独手调 |
| `context_buffer_ratio` | 0.2 | 保持默认（提前提示模型接近压缩） |
| `tool_result_limit` | 50000 | 保持默认；可配 |
| `compression_fallback_to_truncation` | True | **设为 False**：压缩失败宁可报错，不静默截断（「调小不静默丢」） |
| `compression_tool_enabled` | False | 可选开启：让 Agent 自行在任务间压缩 |
| `max_image_num` | 5 | 保持默认 |

**换算与钳位公式（必钳位，否则官方构造期校验直接抛错——`agent/_agent.py:248-283`：保留比 ≥ 触发比或缓冲比 ≥ 触发比即失败，每轮重建→每轮失败）**：

```
trigger = clamp(window_tokens / model.context_size, min(0.30, 200000 / context_size), 0.90)
reserve = min(0.10, trigger / 2)
buffer  = min(0.20, trigger - 0.05)
# 界面滑杆下限 = max(8192, min(0.30 × context_size, 200000))；上限 = 0.90 × context_size
```

示例（2026-11-29 混合地板后）：1M 上下文模型出厂默认 200K → trigger=0.20、reserve=0.10、buffer=0.15（恰在下限，合法——官方硬约束仅 `trigger ∈ (0, 0.9]` 且 reserve/buffer < trigger，见 `agent/_config.py:57`、`_agent.py:670`；0.30×size 是自设产品地板，仅对中小模型保留）；设 300K → trigger=0.30；150K 以下 → 抬到 200K 并提示。

**三条硬规则**：

| 规则 | 实现 |
|---|---|
| 调小不静默丢 | 关闭截断回退；压缩失败抛错并映射 `CONTEXT_COMPRESSION_FAILED`，界面提示「请新建会话或调大窗口」 |
| 压缩可见 | 监听官方压缩事件/自定义事件；在消息流插入「已压缩 N 条历史」提示；无官方事件则在中间件压缩钩子前后记日志并推产品事件 |
| 不可行则拒绝 | 压缩后仍超限：返回 413 语义错误，不截断继续 |

> 滑杆区间与置灰说明：滑杆下限＝混合地板 `max(8192, min(0.30 × context_size, 200000))`；低于下限置灰并说明「系统至少保留输出与压缩缓冲」；高于上限说明「保留 10% 给输出」。**保存端与运行前双钳位**（防旧值/多端写入）。

## 9.5 参数不生效：「空正文」防线

背景：旧仓「空输出」工单最初被疑为思考参数未生效；排障定案的**真实根因是超时被官方库吞掉取消**（`model/_base.py:219-224` 捕获取消异常后返回空内容），参数本身端侧已透传、上游认读与否未定证。教训：参数生效与否必须**以事件断言取证**，不接受文档推断；错误按完成原因分型（超时/中断/完成），不断言错因。

另一个必须知道的官方坑：百炼模型类的思考开关默认值是 **False（不是未设）**，而请求组装处判断「非空即写入」扩展体（`_dashscope/_model.py:53-57,258-262`）。含义：① 即使关闭也会发送 `enable_thinking=false`——上游可能不认（历史上空正文的一种形态）；② 无法「不发这个字段」（除非改官方类）；③ 「不支持该参数的模型」只能靠能力卡隐藏界面控件，不能阻止请求携带。因此**必须做响应侧校验**，不能假设参数生效。

**三道防线**：

| # | 机制 | 实现 |
|---|---|---|
| 一 | 思考是否发生，看官方思考块事件，不看请求参数 | 中间件在 `on_reply` 包装事件流，记录 `thinking_seen` |
| 二 | 期望关但出现思考块 → 记 `param_ineffective` 诊断事件（不含正文） | 中间件 |
| 三 | 空正文 → 显式错误：`EMPTY_ASSISTANT_OUTPUT`（有输出 token 但无文本）/ `UPSTREAM_EMPTY`（输出 token≈0） | 回复结束事件判定 + 错误码 |

> 不用重试掩盖：思考挤占导致空正文时重试必复发；仅输出 token≈0 的真偶发允许单次重试。

**诊断事件上送与聚合（Q-5 已裁 2026-11-22；2026-11-23 阶段 5 T01 登记——D-1 闭环）**：端侧（内核 `model_guard` 中间件）产生元数据级诊断事件（防线二 `param_ineffective`、防线三空正文两码等；字段＝事件类型/模型/渠道/完成原因分型/时间，**无正文**，REQ-QUALITY-04），经独立通道 `POST /api/v1/diagnostics/events`（登录态 Bearer＋设备一致校验，形制同 `POST /api/v1/audit/events` 但**不进审计哈希链**；body=批量 events[]；载荷白名单/结构校验失败整批拒 `DIAGNOSTIC_EVENT_INVALID`——本节登记）上送，云端聚合表 `business_diagnostic_event`（DDL §2.7.1）承载。管理面聚合 `GET /api/v1/admin/model-ineffectiveness`（operator；按模型聚合事件率＋`EMPTY_ASSISTANT_OUTPUT`/`UPSTREAM_EMPTY` 两码占比、完成原因分型统计（不断言错因）；时间与模型渠道过滤——US-PLT-17 数据源；告警形态 MVP=聚合视图阈值标记 P-8，不新建通知通道）。

## 9.6 显示状态

| 层 | 行为 |
|---|---|
| 模型调用 | 不受影响（是否思考由开关/模式字段决定；显示状态与思考解耦） |
| 厂商参数 | Anthropic 新模型默认省略思考内容，**开启显示时必须显式设摘要档**；老模型默认摘要、设省略才略省 token——方向随模型而异（§9.9 表） |
| 事件流 | 官方始终发思考块开始/增量/结束事件；客户端按用户开关决定是否渲染 |
| 审计/计费 | 思考正文不入审计；计费按网关取得的最终原生 usage 输出 token（内核事件仅展示/对账）（思考计入输出） |
| 切换时机 | 立即影响渲染；若同时改厂商显示参数，下一轮生效 |

## 9.7 界面规格

设置 → 模型偏好（AntD 5 + AntD X 组件族）：

- **两页签**：默认 / 自定义。
- **表格列**：模型（图标+名称）、思考开关、强度下拉（五档；预算型显示「高 · 16K」）、显示状态开关、窗口滑杆（区间刻度 + 「占模型上限 x%」）。
- **默认档**：逐模型配置（`default_level` 管理端可调 + 默认窗口按 §9.4 平台公式计算，D-15）；三预设（极速=关/off/关、均衡=开/medium/开、深度=开/high/开）降级为**用户可选的批量设置入口**（一键套用后仍可逐模型改；预设不再携带窗口比例）。
- **参考价列**（§5.7）：来自 `GET /api/v1/pricing` 的 `reference_price_credits_per_ktok`，悬浮展开四维单价与分时价。
- **交互**：不可用模型整行置灰 + 原因（套餐不含/组织未授权/模型下线/未配置模型渠道）；保存反馈「已保存，下一轮生效」，在途附「当前轮仍使用旧设置」；非法组合不可提交；强制思考模型开关锁定显示锁图标。

## 9.8 与计费联动（思考档位系数唯一落点）

| 偏好 | 成本影响 | 预检系数 |
|---|---|---|
| 思考开+强度 | 输出 token 增加（思考计入输出） | `effort_factor`：off 0.6 / low 0.8 / medium 1.0 / high 1.8 / max 2.5（可配） |
| 窗口调大 | 输入 token 增加（历史更长） | 预估输入按 `min(有效窗口, 历史+新增)` |
| 厂商显示参数切换 | 输出可能微增/微降（估算，未实测） | 不计入预检系数（实测后修订） |
| 压缩 | 一次模型调用 | 单列压缩计费项 |

预检系数是**成本预估口径，不是约束**（D-13 已决不约束档位与窗口）；偏好面板在强度与窗口控件旁展示成本提示（如「高强度约使输出 token 增加 ~1.8×」）。

## 9.9 厂商思考参数映射表（唯一权威表）

平台档位：`off / low / medium / high / max`。供应商协议映射由官方模型类与现有协议默认表提供，模型族档位映射由客户端按官方 `ModelCard.parameter_schema` 推导；新增模型不再要求维护服务端种子，新增供应商或协议适配仍通过代码评审与上游契约测试发布，不在管理端编辑。经自研网关的保真以白名单透传与 PoC 门禁保证（§6.5.3/§6.7）。

| 厂商（官方字段） | off | low | medium | high | max | 网关映射 |
|---|---|---|---|---|---|---|
| OpenAI `reasoning_effort` | `none` | `low` | `medium` | `high` | `xhigh` | 顶层强度原样透传（官方枚举无 max，平台 max 映射 xhigh——产品取舍非遗漏） |
| Anthropic | 清 `thinking_mode`+关开关 | 自适应+low | 自适应+medium | 自适应+high | 自适应+max（原生更高档归并到 max） | 强度映射 thinking 配置；显示参数白名单透传（PoC 验证） |
| 百炼 `thinking_budget` | `enable_thinking=false` | 4096 | 8192 | 16384 | 32768 | 开关与预算原样透传（兼容模式直发）；超预算即截断出终稿（厂商语义，界面注明） |
| Kimi 旗舰（恒开） | 不可选 | low | high | high | max | 零改写透传；切档可能破坏前缀缓存（厂商语义，帮助文档注明） |
| DeepSeek | 关 | high | high | high | max | 按模型后缀显式设置（映射表驱动；原生仅 high/max，低档由官方映射到 high） |
| 智谱 GLM（兼容端点） | 关 | low | high | high | max | 透传；无官方模型类，参数不保证，界面标「兼容端点」 |
| MiniMax `thinking_enable`（布尔，无档位强度） | `thinking_enable=false`（type='disabled'，能否关取决于模型） | 自适应开 | 自适应开 | 自适应开 | 自适应开 | 开关原样透传（True→`thinking.type='adaptive'`；官方类 `MiniMaxChatModel`，2026-11-19 核证）；布尔语义无档位差异，界面注明。网关路径（2026-11-22 用户裁定网关兼容 Anthropic 协议，§6.9）：官方类直指网关 Anthropic 出口（鉴权双头，钉版 SDK 实发 Authorization Bearer——实测核证），`thinking.type` 经 Anthropic DTO 白名单原样透传 |
| ReMe 记忆链（注入实例，非用户档位） | 恒 `False` | 不适用 | 不适用 | 不适用 | 不适用 | 记忆内部调用不跟随用户五档：构造记忆专用网关模型实例并经公开字段 `ReMeMiddleware.Parameters.chat_model` 注入，实例显式钉 `thinking_enable=False`；官方内部 config 的默认参数在注入路径不被消费（EVIDENCE-15），故档位只由注入实例决定 |

> 未配置语义（2.0.12）：`thinking_enable` 为 `bool | None`，未配置即不下发、交回厂商默认。因此本表每一档都必须是**显式值**，PoC-1 判据集需覆盖「未配置」用例——断言未配置时请求体不含该字段，且产品路径不会出现空值落到厂商默认。

## 9.10 数据与验收

数据：云端 `business_model_preference`（账号主键；默认档、逐模型覆盖、版本号）+ 本地 `system_preference_cache`（缓存，真相在云端）；会话参数以官方会话配置为准。

接口（2026-11-23 阶段 5 Q-1 裁定登记）：`GET/PUT /api/v1/me/model-preferences`（本人登录态；GET 返回 `{pref_version, defaults, overrides}`；PUT 全量替换、`pref_version+1` 后写胜出无 CAS——§3.11.1 缓存与写入契约同型，本地缓存落 `system_preference_cache.payload_json.model` 域）。空态与错误码（2026-11-23 T-c01 登记）：无行 GET 返回 `pref_version=0`＋`defaults/overrides` 空对象（版本语义与 §3.11.1 两端点同型）；PUT 载荷非法（缺 `defaults/overrides` 或非 JSON 对象）拒 `PREFERENCE_INVALID`（400，与 §3.11.1 能力偏好端点共用）——`defaults/overrides` 内部结构由客户端自持（ADR-022 无契约层），云端不做平行校验。

验收：REQ-MODEL-01~07 逐条判据见 design/client.md US-CLI-22~29（全部内联展开）；关键断言——在途 PATCH 409 不中断、下一轮参数生效（会话配置快照断言）、窗口压缩三规则、思考诊断与空正文错误码、经网关的参数保真回归（PoC-1 判据集纳入 CI 冒烟，每渠道关键请求组装断言）；另加两条：①**未配置用例**——思考开关未显式传值时请求体不含该字段，产品路径不得依赖厂商默认；②**记忆链档位**——一次真实 `auto_memory`/`dream` 请求体断言注入实例的 `thinking_enable=False` 生效（§9.9 末行）。

---

# 10. 自动任务（US-CLI-65，P1；2026-11-07 设计轮增补）

> 元信息：角色=域设计·自动任务（定义/触发/执行/报告全链）｜状态=设计轮增补（2026-11-07；完整 DDL 见 §2.7.2，含持久化对账水位与触发幂等约束；已裁值承接 audit-prd-2026-11 §9 队列 #7：每用户 64 上限、错过不自动补跑+手动补跑）｜更新=2026-11-18
> 上游：US-CLI-65｜关联：§8.3/§8.4（执行根与无人值守收缩）、§5.6（三层拦截与优雅收尾）、§11.4/§11.5（通知/防休眠）、architecture §7 OFFICIAL-20、ADR-015

## 10.1 形态与官方复用（A-1 检验）

- **调度=官方 `SchedulerManager`（OFFICIAL-20）承载**：内核启动时把 `enabled=1` 且未墓碑的任务定义注册为官方调度作业；单次/间隔/日历三型全部映射官方调度表达，**不自研 cron**。
- **执行=官方会话（OFFICIAL-02/03）**：每次发生创建**独立会话**，按 §8.3/§8.6 保存业务空间关联及 execution_root，cwd 保持空；复用聊天执行、事件流、结算链路（§5.5.2），不新建执行引擎。
- 自研仅剩薄编排层（SELFBUILD-10：调度作业注册/发生状态机/空间执行锁/错过对账/报告装配，估算见 architecture §9）；ADR-015（architecture §11）记录落位取舍。
- 离线不执行（REQ-QUALITY-03）：内核未运行即无触发、无云端推送唤醒；错过触发走 §10.6 对账。

## 10.2 定义模型（business_automation_task_definition）

- 完整 DDL 见 §2.7.2：定义持久化 revision、schedule_effective_at、reconciled_through_at、next_due_at、once_consumed_at 与 deleted_at；不仅保存调度表达式。watermark 表示该 revision 已完整登记 occurrence 或合并 missed 的区间，不代表执行已成功。occurrence 保存 definition_revision、trigger_key、definition_snapshot_json、missed 区间/数量与执行时间，历史不因改定义或墓碑删除丢失。
- `schedule_json` 三型（触发模型复用旧仓三型概念，不复用旧表）：

```
{"type":"once","at":"<ISO8601>"}                            # 单次
{"type":"interval","every_seconds":<n>}                     # 间隔（n ≥ 600【示例下限，值级遗留】）
{"type":"calendar","cron":"<5 字段表达式>","timezone":"<IANA>"}   # 日历
```

- **每用户上限 64**（已裁 2026-11-06）：每账号**非墓碑**定义数（含停用）≤ 64，超出拒绝 `AUTOMATION_TASK_LIMIT_REACHED`（本节唯一登记错误码）。
- 工作目录=绑定空间执行根（§8.3 主文件夹解析）；`prompt` 为任务指令正文，仅本地存储，不入审计与通知（REQ-QUALITY-04）。

## 10.3 发生状态机（business_automation_task_occurrence）

| 状态 | 迁移 | 触发 |
|---|---|---|
| pending | 创建 | 调度器到点（`planned_at`=应触发时刻）或手动补跑（`planned_at`=now） |
| running | pending→running | 获得空间执行锁且轮前预检通过 |
| done | running→done | 已执行结束，耗尽时仅当前单次模型收尾后 report 标 partial_due_to_credit，不再生成总结调用 |
| failed | pending→failed / running→failed | 排队后预检拒绝可直接 failed；执行异常/重启中断显式记录原因 |
| missed | 对账直接创建 | 从定义与水位发现从未产生 occurrence 的应触发点并合并登记；不是把正常 pending 排队改为 missed |

- 不变量：终态（done/failed/missed）不可再迁移；**补跑=新建 occurrence**（不复活终态行），report 关联原 missed 行。
- **删除任务=墓碑化**（`deleted_at` 置位+二次确认，列表默认隐藏；历史 occurrence 全保留可查——任务面板按墓碑定义名归档展示）；64 上限按非墓碑数计。
- **并发约束**：组织并发上限（US-ENT-10 `max_concurrent_runs`）在预检校验，自动任务计入并发计数；**空间执行锁**——同一空间同时至多一个自动任务运行，后到者保持 pending 排队（锁释放后按 `planned_at` 顺序启动；报告记录排队时长）。

## 10.4 执行会话生命周期

```
调度器到点（planned_at）
  → 写 occurrence(pending)
  → 获取空间执行锁（同空间占用则排队等待）
  → 创建独立会话并保存 space_id/设备/execution_root 快照；专家/模型按当前偏好与启用清单装配
  → 无人值守权限：DONT_ASK 模式 + 工作目录收缩为仅该会话已冻结的执行根（创建时的主文件夹或默认根）（§8.4 已裁口径；
    界面文案遵守措辞禁令：写「自动放行工作目录内写入」，不得称「只读/安全」）
  → 轮前预检（§5.6；计费主体由空间归属解析，带 membership_version 与组织状态校验 §7.11）
  → 执行（事件流/工具调用/结算与常规会话同一链路；US-CLI-58 防休眠引用计数 +1）
  → 完成：occurrence→done + report_json（§10.7）+ 完成通知（US-CLI-57）+ 计数−1 + 释放锁
  → 失败：occurrence→failed（failure_reason 显式）+ 失败通知
```

- 执行会话进入常规会话列表（可回看；任务面板经 `occurrence.session_id` 反查）；执行期路径安全与常规会话完全同规则（§8.5 四层防线+8 样本适用）。

## 10.5 计费联动（US-CLI-46 三层拦截同链路）

- **轮前**：预估提示与余额/额度硬拦截与常规轮完全一致（§5.6）；预检拒绝 → occurrence failed，`failure_reason`=`BILLING_INSUFFICIENT_CREDIT` / `BILLING_QUOTA_EXCEEDED`（组织空间），**不静默、不跳过、不降级为成功**。
- **在途**：实时云端守卫耗尽后立即禁新工具/模型，只有当前已发出的单次模型可完成；禁止额外模型总结，沿已有输出+本地状态文案生成报告。结束后 occurrence done，report 标 partial_due_to_credit（不是完整完成任务）。
- **结算**：与常规轮同链路（`reply_id` 结算批次+明细）；报告的消耗取该会话各轮结算汇总。

## 10.6 错过对账与补跑（已裁 2026-11-06：不自动补跑）

- **调度回调与水位同事务**：官方表达式计算器负责应触发点（不自研 cron）。interval 的锚点为 schedule_effective_at，calendar 含 IANA 时区、落库 UTC；DST 同一瞬间以 UTC 去重。到点在 SQLite 写事务内核验定义 revision/启用状态，以 `scheduled:<revision>:<UTC>` 插 occurrence(pending)，同时推进 reconciled_through_at 与 next_due_at；同事务还须检查回调时刻是否已被 reconciled_through_at 或 missed 区间覆盖，以及 once_consumed_at 是否已消费；已覆盖或 once 已消费的迟到回调直接忽略，不能因 scheduled/missed 键不同再次创建 pending。乱序回调先补齐前面的遗漏点再单调推进水位，水位不得倒退；task_id+trigger_key 仅作为同键防重兜底。
- **启动/休眠恢复 reconciliation**：调度注册前读取定义+持久化水位，计算 (reconciled_through_at,now] 的应触发点，排除已有 scheduled occurrence 和已覆盖 missed 区间；未产生 occurrence 的连续错过点合并成一条 missed，covered_from/covered_through/missed_count 记录准确区间与数量，trigger_key=`missed:<revision>:<from>:<to>`。插入与推进水位同 SQLite 事务；崩溃重跑不得重复补记。next_due_at 是加速位置，水位+定义仍能校验重算；不能只扫描 pending。
- **排队与在途**：已持久化 pending 是合法队列，重启后仍按顺序等待锁/预检，绝不因 planned_at 过去就改 missed。重启发现 running 且无存活执行会话则置 failed（中断，不自动重跑）。睡眠期间缺失的发生点只登记 missed，不启动模型；关机/进程未运行同口径。
- **定义变更与 once**：编辑/启停前先按旧 revision 对账至变更时刻，然后 revision+1、保存新生效时刻/水位与下一触发点；新定义不回填旧历史。已排队项保留旧快照，执行前若任务已停用/墓碑则 failed，不偷偷按新 prompt 执行。停用区间不生成 missed。once 产生 pending 或 missed 后写 once_consumed_at、next_due_at=NULL；重启/重注册不再触发，编辑展示名也不能重触；用户明确更改执行时间才作为新 revision 重置。
- **手动补跑**：不自动补跑 missed。点击「补跑一次」创建 `manual:<idempotency_id>` 新 occurrence（planned_at=now，rerun_of 指原 missed），重复点击重用同一意图 ID 至多创建一次；另一次显式补跑须新 ID。使用原 missed 保存的最近错过点定义快照并重新预检当前权限/余额；不能复活原终态行或重用 scheduled key。

## 10.7 报告、通知与审计

- `report_json` 字段（元数据+任务自述结果，不含工具调用原文）：`status`、`planned_at/started_at/finished_at`（含排队时长）、`credits_consumed`（会话结算汇总）、`failure_reason`（failed 时）、`summary`（从已有回复提取，缺失则本地固定状态文案，禁止为耗尽任务再调用模型总结；长度上限待确认）、`rerun_of`（补跑时）。
- 通知：完成/失败经 §11.4 管线发系统通知（内容=状态+任务名，无正文；US-CLI-65 上线后该事件源启用）。
- 审计：端侧 `business_audit_outbox` 新增三类事件类型 `automation.task_created` / `automation.task_run` / `automation.task_deleted`（元数据级：任务名/空间/occurrence id/状态/消耗；不含 prompt 与输出正文）——本节为事件类型唯一登记处。

## 10.8 场景期望结果表

| # | 场景 | 期望结果 |
|---|---|---|
| SCENARIO-01 | 日历任务每日 09:00 到点 | pending→锁→running→done + 报告 + 通知；会话可回看 |
| SCENARIO-02 | 执行中余额耗尽 | 优雅收尾（§5.6）；done + partial 标注；不静默截断 |
| SCENARIO-03 | 轮前预检拒绝（余额不足/额度用尽） | failed + failure_reason 如实；无消耗 |
| SCENARIO-04 | 休眠/关机错过触发 | 启动对账合并补记一条 missed；不自动补跑；「补跑一次」生成新 occurrence |
| SCENARIO-05 | 两任务绑定同一空间同时到点 | 后到排队（pending），锁释放后依序执行；报告含排队时长 |
| SCENARIO-06 | 创建第 65 个任务 | 拒绝 `AUTOMATION_TASK_LIMIT_REACHED` |
| SCENARIO-07 | 删除任务 | 墓碑化+二次确认；历史执行报告仍可查 |

## 10.9 验收判据（对应 US-CLI-65）

| 判据 | 方式 |
|---|---|
| 七场景（§10.8）逐条自动化 | 集成用例 |
| 无人值守收缩负例：执行期写附加文件夹被拒（§8.4） | 红验 |
| 错过不补跑 + 手动补跑幂等（重复点击至多一个新 occurrence） | 用例 |
| 通知/审计无 prompt/输出正文，报告仅本地保存已有回复摘要，不含工具原文 | 扫描断言（REQ-QUALITY-04）；耗尽后模型调用数不增加 |
| 三类审计事件落哈希链 | outbox 用例 |
| 组织并发上限与空间执行锁（并发注入） | 并发用例 |

---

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
> 上游：design client.md US-CLI-80、US-CLI-81｜关联：§9.5（完成原因分型）、§5.6（预估、拦截与在途耗尽）、client.md US-CLI-53（打断）｜落点：AgentScope 2.0.12 `/chat/queue` 五端点、`SteeringMiddleware`、`SteeringInput`

- **承载**：运行中连续发送、待发项改/删/重排、不打断当前执行的引导，全部复用官方队列与 Steering 面；不自研队列状态机、不自研顺序变更接口、不自研「打断当前调用再注入」的替代实现。
- **入队**：当前已有轮次在跑时，普通发送返回 `queued` 与队列项标识，服务侧按 FIFO 起轮。界面把该项显示为「待发」，不显示为已开始，也不显示进度。
- **状态口径**：队列项三态 `queued / steering / failed` 分别呈现，`failed` 必须带可见原因；不得把 `steering` 当「已发送成功」，也不得把 `queued` 渲染成「思考中」。
- **不打断**：引导只在**下一次推理边界**生效，绝不中断已在跑的模型请求或工具执行；这与既有「打断」（client.md US-CLI-53）是两种动作（打断=结束本轮，引导=追加信息且不改本轮已发出的调用）。界面用不同控件与文案，禁止合并成一个开关。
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
> 上游：design client.md US-CLI-82；README §5.7（R9 改判）｜关联：§5.4.3（辅助调用计量）、§3.10（凭证红线）、US-CLI-77（授权三态先例）、§6.5（自研网关）｜落点：AgentScope 2.0.12 `/asr/transcriptions`、`/asr-model/`、`asr/_dashscope/*`

- **口径限定**：仅「录音转写为输入文本」。会议/访谈纪要与说话人分离仍为不做项——政务场景聚焦裁定「不做访谈纪要类需求、产品侧自打磨标杆场景包」（[research-scenario-focus-2026-11.md](../reports/research-scenario-focus-2026-11.md) v2 修正 ①、§6.3），本节的官方能力不构成重开该裁定的理由。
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

- **消息操作收敛**：用户消息仅「复制」与「重新编辑」两个操作；重新编辑载入原文与可用附件进入编辑模式，确认后按「编辑截断重发」（术语表 A.2.4）执行——截断目标消息及后续上下文，以新发送幂等键重新发送（§8.14 `edit-and-resend`）；unknown 显示「正在核对编辑」、保持旧视图并禁用发送/删除，不自动重发。LLM 回复消息下方不显示操作按钮。
- **消耗明细入口收敛**：聊天窗口不显示「消耗明细」链接，账本查看唯一入口在计费页（§5.9 轮次账本视图）；轮次尾部按 open（观测/估算、余额或等待）／closing（「正在收尾」，可刷新）／closed（最终金额＋精度摘要＋尾差）／mixed（部分明细仍估算）／nonbillable/admission_rejected/syncing/error 各自文案呈现；云端金额、closing 与容量可延迟展示，但不因本地超时或轮询失败推断执行终态。
- **轮次归因**：`RoundSummary.state_version` 对 billable 轮来自云端批次、对免计费轮来自本地，并以 `version_source=cloud|local` 明示；云端 `execution_state`（§5.5.2 枚举）与 `GuardService` 读取口径（§5.5.2 第 4 条）是容量提示与停止判定的唯一权威，仅当前可见聊天轮轮询，旧 `state_version` 响应忽略，不设主进程轮询服务。
- **单 Provider**：渲染层根唯一 XProvider（主题与 zhCN locale 由其传入，不嵌套第二套 ConfigProvider）；同一时刻只持有一个 useXChat store 与一个 Provider，外部切换走 abort→清空→snapshot→attach 屏障（§8.14 snapshot）；活动流代际（术语表 A.2.4 `stream_id`）隔离旧事件。
- **终态提示**：气泡内弱化文字承载终态原因，不用 Alert/顶部横幅；发送/编辑 unknown 只经显式 reconcile 收敛（§8.14），不伪装空态或成功。

---
