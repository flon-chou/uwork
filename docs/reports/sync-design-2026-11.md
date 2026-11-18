# 源文档增量同步报告（sync-design-2026-11）

> 历史记录：结论、行号与工作项对应报告时点。现行口径见[需求与裁定](../requirements/README.md)及[设计文档](../design/README.md)；旧实施计划已删除，本报告不作为当前排期或验收证明。

> 同步日期：2026-11-07 ｜ 执行：闲时任务 offpeak-c51802b5（用户指令驱动，全程无人值守、未向用户提问）
> 同步对象：`docs/source/` 三份设计文档——[software-design.md](../design/software-design.md)、[architecture.md](../design/architecture.md)、旧实施计划（已删除）；`prd.md` 本轮**零改动**。
> 同步内容：2026-11-06 refine 轮新增 5 条用户故事（US-ENT-15/16、US-PLT-18、US-CLI-72/73）与 2026-11-07 已裁定的 P-1~P-10 值级决策（[refine-prd-2026-11.md](refine-prd-2026-11.md) §6.1）落入架构/软件设计/实施计划。**只落值不改判**。
> 不确定处处置原则（任务指令给定）：源文档已登记内容优先，缺登记则保守不引入并在本报告登记（见 §6 遗留事项）。

---

## 1. 范围与方法

| 维度 | 方法 | 结果 |
|---|---|---|
| 落点核对 | 逐节核对三份文档实际章节号与既有写法（节内加粗段落/追加小节/表格行），**全部采用追加式，零重编号**（PRD 引用 §2.6.1/§5.3/§7.5 等编号必须保持稳定） | 10 处落点（见 §2） |
| schema 增量 | 对照 §2.7.1 既有 DDL 核对 P-3 所需约束：`business_membership` 原有 `uq_membership(organization_id, account_id)` 与 `uq_membership_one_owner`，缺账号级单归属约束 → 按既有 `owner_unique` 生成列模式补齐 | 1 处 DDL 增量（§3） |
| 已登记字段核对 | `business_subscription`（status 含 active/past_due/canceled/expired、period_start/end、auto_renew、uq_subscription_active）、`credit_code`、`seat_count`、`billing_cycle` 枚举 | 全部已登记，**零新增表、零新增字段、零新增错误码**（增量见 §3） |
| 术语纪律 | prd.md 附录 A.5 九个中文禁用词扫描三份设计文档与全部新增内容 | 三份设计文档**零命中**；命中全部位于 prd.md 附录 A 词表自身（词表自指允许区，同 audit-prd-2026-11 允许区口径）；裸「渠道/网关/令牌」新增内容零命中 |
| 编号稳定性 | 核对 PRD 侧对源文档的全部 § 引用未被重编号破坏 | 零重编号；architecture.md §13 内部引用「GUARDRAIL-07~11 见 §6」随小节头修复同步改为「见 §13.4」（必要的联动修正，见 §3） |

## 2. 变更清单（按文件）

### 2.1 software-design.md（2,337 → 2,387 行，+50）

| 落点 | 变更 | 承载裁定/故事 |
|---|---|---|
| §2.6.1（§2.7.1 DDL `business_membership`） | 追加生成列 `membership_org_unique`（占用态=active/suspended/leaving 时取 account_id）+ 唯一键 `uq_membership_one_org_per_account` | P-3（US-ENT-15） |
| §5.3 套餐实体 | 节内追加「**订阅生命周期与变更生效**」块：上架范围（P-8 MVP 上架订阅型个人套餐）、状态机 `active→past_due→canceled` 与到期即停（P-7，`past_due`=已付费周期内重试中过渡态、无延长权益宽限期、`expired`=已登记保留值不启用）、升级/扩容按天比例折算公式+示例算例（数值标「示例」，对齐 §5.10 风格）、降级同公式反向期末生效可撤销、并发与幂等（uq_subscription_active/out_trade_no） | P-5/P-6/P-7/P-8（US-CLI-73/US-ENT-16） |
| §5.9 表 | 追加「订阅到期与续费失败」一行（到期即停+重试窗口+D-03 批次独立口径，指向 §5.3） | P-7（US-CLI-73/US-ENT-16） |
| §7.4.7（新增小节，追加于 7.4.6 后） | 「自助创建组织（US-ENT-15，P0·M4）」：同事务创建组织+owner 成员关系+审计、credit_code 仅登记（P-4）、单组织归属唯一约束（P-3）、组织名仅长度/字符集校验（P-10）、0 席位 ORG_SEAT_FULL、与迁入并行双路径（P-2）、平台暂停组织预检拒绝 | P-2/P-3/P-4/P-10（US-ENT-15） |
| §7.10（新增小节，追加于 7.9 后） | 「运营账号生命周期（US-PLT-18，P1·M4）」：部署初始化脚本 bootstrap（P-1，审计 `actor_type='system'`）、授权/回收（policy_version 会话失效口径 §7.5）、停用/恢复（两独立动作）、自我保护负例（不能回收自身/最后一名 operator）、单一 operator 模型、审计查询 | P-1（US-PLT-18） |
| §3.11.1（新增小节，追加于 3.11 后） | 「设置存储层级与多端同步（US-CLI-72，P1·M2+）」：账号级=云端单源+`system_preference_cache` 后写胜出／设备级=本地独立（外观/通知=P-9 设备级）、云端不可达缓存标注、优先级指向 §5.3「更严格者胜」、退出登录隔离；声明各设置项判据仍归主责故事 | P-9（US-CLI-72） |

### 2.2 architecture.md（332 → 304 行，-28；净=新增 8 行内容-修复删除 36 行）

| 落点 | 变更 | 说明 |
|---|---|---|
| §2 系统拓扑后 | 追加一行注：管理端首个运营账号由部署初始化脚本写入（P-1，US-PLT-18，审计 `actor_type='system'`），不设人工提升入口 | P-1 |
| §6 云-端边界表 | 追加两行：「设置同步」（账号级云端/设备级本地，P-9 已裁）与「订阅与订单状态机」（云端订阅与订单域，active/past_due/canceled 到期即停 P-7 已裁，客户端只读展示） | P-7/P-9 |
| §13.3~13.6 重复小节头修复 | 删除历史编辑残留的旧编号头与整段重复内容：`## 5. 代码规范`（1 处）、第一份 `## 6. 测试规范` 整块（含内容与 GUARDRAIL-07~11 表，与 §13.4 下副本逐字相同）、`## 7. UI 规范` 第一份（与 §13.5 下副本逐字相同）、`## 6. 测试规范`/`## 7. UI 规范`/`## 8. 护栏清单` 三个残留头；内容统一归位单一 `### 13.3~13.6` 层次 | 任务指令给定修复项；内容零改写，仅去重 |
| §13.6 尾注 | 「GUARDRAIL-07~11 见 §6」→「见 §13.4」（小节头修复的必要联动，否则引用悬空） | 同上 |

### 2.3 旧实施计划（已删除）（537 → 541 行，+4）

| 落点 | 变更 |
|---|---|
| §一 里程碑表 M4 行 | 出口判据补「自助入驻与组织套餐（US-ENT-15 P0/US-ENT-16，2026-11-07 同步增补）」 |
| W8（M2·P0） | 需求范围补挂 US-CLI-72（M2+，注明可随本 W 或顺延）；背景补一句范围说明；实施要点补第 11 条（设置中心总览清单页与同步状态提示） |
| W13（M4·P0） | 需求范围补 US-ENT-15（标注 P-2 升 P0）/US-ENT-16/US-PLT-18；非目标补「企业正式认证审核流（P-4 已裁=P2）」；背景补 P0 增量说明；实施要点补第 7~10 条（自助创建组织/组织套餐与席位变更/运营账号生命周期/订阅型套餐版本就绪）；合并验收判据补 US-ENT-15（P0）/US-ENT-16/US-PLT-18 三条逐条判据 |
| W15（M4·P1） | 需求范围补 US-CLI-73；实施要点补第 8 条（个人订阅生命周期订单面）；合并验收判据补 US-CLI-73 逐条判据（含到期即停重试窗口、批次不提前失效 D-03） |

### 2.4 配套登记

| 文件 | 变更 |
|---|---|
| docs/source/README.md | 快照表更新三份文件行数与日期（2026-11-07）；加注「2026-11-07 起本仓快照为同步后的工作基准（原会话工作区副本为历史基线）」；prd.md 行标注「2026-11-07 零改动」 |
| docs/prd/README.md | 头部「源文档（唯一真相）」指针改为 `docs/source/` 快照（2026-11-07 同步）；文件表追加本报告行 |
| docs/prd/client.md、enterprise.md、platform.md | **零改动**（故事正文不动，红线 5） |

## 3. schema 增量显式清单（任务红线 3 要求逐项列出）

| # | 增量 | 类型 | 依据 |
|---|---|---|---|
| 1 | `business_membership.membership_org_unique`（生成列）+ `UNIQUE KEY uq_membership_one_org_per_account` | 唯一索引（生成列模式，对齐既有 `owner_unique`/`uq_membership_one_owner` 写法） | P-3 裁定（refine §6.1：「business_membership 加账号级唯一约束兜底」）；任务指令明示「新增唯一索引属允许的 schema 设计增量，不算新表」 |
| 2 | 占用态取 `active/suspended/leaving`（`invited`/`left` 不占用） | 设计口径说明 | 按状态语义推导：invited=未成立归属、left=已终止；suspended=归属仍存续仅被暂停。**本口径为本轮设计推导，已列入 §6 遗留事项供复核** |

无其他 schema 变更：未新增表、未新增字段、未新增错误码、未新增事件名；`business_subscription` 生命周期完全使用已登记字段与状态值（`expired` 枚举值已登记，MVP 不启用、不删除）。

## 4. 自检记录（对照任务完成判据逐条）

1. **5 条新故事设计落点**：`grep -l` 于 docs/source/ 命中——US-ENT-15：software-design+implementation-plan；US-ENT-16：同前；US-PLT-18：architecture+software-design+implementation-plan（三份全命中）；US-CLI-72：software-design+implementation-plan；US-CLI-73：software-design+implementation-plan。**全部 ≥2 份**（≥1 判据满足）。
2. **P-1~P-10 值可检索**：bootstrap=「部署初始化脚本写入」（architecture §2 注、software-design §7.10、W13）；按天比例=「按天比例折算」公式+算例（§5.3、W13/W15）；到期前 3 天 3 次=「到期前 3 天开始重试至多 3 次」（§5.3/§5.9/W13/W15）；单归属唯一约束=「uq_membership_one_org_per_account」（DDL、§7.4.7、W13）；设备级本地=「外观/通知=设备级已裁（P-9）」（§3.11.1、architecture §6）；P-2=US-ENT-15 标 P0（§7.4.7 双路径、W13、里程碑表）；P-4=「credit_code 仅登记」（§7.4.7、W13 非目标）；P-5=「owner/admin 均可」（§5.3、W13）；P-8=「MVP 上架订阅型个人套餐」（§5.3、W13 第 10 条、W15）；P-10=「仅长度/字符集校验」（§7.4.7、W13 判据）。
3. **附录 A.5 禁用词**：九个中文禁用词全量扫描 docs/source/ 四文件——三份设计文档零命中；prd.md 命中全部位于附录 A 词表自身与映射表（词表自指允许区，audit-prd-2026-11 §6 E7 同口径）；新增内容零命中。
4. **新增表名/错误码=0**：本轮引入的新标识符仅 `uq_membership_one_org_per_account`、`membership_org_unique`（§3 增量 1）；引用的错误码（`ORG_SEAT_FULL`）、表名、字段名全部为源文档已登记者。
5. **docs/prd/ 除登记处外零改动**：本轮对 docs/prd/ 仅改 README.md（头部指针一处+文件表一行）并新增本报告；client/enterprise/platform/audit/research-legacy-2026-11/refine 正文零改动。
6. **W 编号引用一致性**：implementation-plan W1~W15 结构未变（仅 W8/W13/W15 内部增补），依赖链 W13←W5+W6+W10、W15←W4+W5+W13 与新挂故事的前置（订阅型套餐版本就绪在 W13、订单面在 W15）自洽；docs/prd/README.md §3.2 里程碑表 M2/M4 行已含 5 条新故事（refine 轮写入），与本轮 W 项挂载一致，未改动。
7. **零重编号**：software-design 新增小节号 7.4.7/7.10/3.11.1 均为追加（7.5/8/3.12 等既有编号不动）；architecture 仅删除重复头，13.1~13.7 层次不变。

## 5. 修订前后统计

| 文件 | 修订前 | 修订后 | Δ |
|---|---|---|---|
| software-design.md | 2,337 行 | **2,387 行** | +50 |
| architecture.md | 332 行 | **304 行** | -28（新增内容 8 行，重复残留清理 -36 行） |
| 旧实施计划（已删除） | 537 行 | **541 行** | +4 |
| prd.md | 467 行 | 467 行 | 0 |
| docs/source/ 合计 | 3,673 行 | **3,699 行** | +26 |

## 6. 遗留事项（未决点登记，不自行定值）

| # | 事项 | 现状与建议 |
|---|---|---|
| 1 | `uq_membership_one_org_per_account` 占用态口径（active/suspended/leaving） | 本轮按状态语义推导（§3 增量 2）；若组织侧希望「suspended 成员可被他组织邀请接受」，需把 suspended 移出占用集并补成员冲突处理设计——属值级微调，可在任务拆解时复核 |
| 2 | 降级退补的支付路径（原路退回 vs 抵扣下次续费） | P-6 裁定「同公式反向」未指定结算通道；§5.3 已写明「随实现细化」，任务拆解（W15 订单面）时定值 |
| 3 | 升级时旧版本未用尽批次的展示口径 | 批次不收回（D-03 批次独立，§5.3 已写）；「我的套餐」页是否展示「升级后仍有效的历史批次」明细未定义，属界面细节，随 US-CLI-73 界面任务定 |
| 4 | architecture.md §13.6 尾注「映射见 MAPPING」 | **已处理（2026-11-10）**：全盘检索确认 MAPPING 不存在（本仓、源工作区、磁盘归档位置均无——基线 v1.1 归档未落盘）；活文档 5 处「见 MAPPING」引用已移除，基线沿革由各文档元信息行「重写/细化自基线 xx」承载 |

> 以上均不阻塞任务拆解；全部为值级/实现细节，未擅定。

---

## 7. 第二次同步（2026-11-10，audit-us 整改轮）

> 同步日期：2026-11-10 ｜ 同步内容：[audit-us-2026-11.md](audit-us-2026-11.md) 整改轮的新增故事（US-CLI-74/75/76、US-ENT-17）与裁定（R-C~R-F，Q-1~Q-4）落入软件设计/架构/实施计划。**只落值不改判**；需求侧真源（requirements）已于同日先行落盘，本轮为设计侧承接。

### 7.1 变更清单（按文件）

| 文件 | 落点 | 变更 | 承载 |
|---|---|---|---|
| software-design.md | §5.3 体验套餐 | 发放口径扩为「任何注册通道完成均发放（发放对象=账号）」 | US-CLI-44（B7） |
| software-design.md | §5.9 表 | 追加「公开套餐浏览」行（`GET /api/v1/public/plans` 免登录） | US-CLI-42（B6） |
| software-design.md | §5.9 过期行 | 「站内+邮件」→「系统通知+邮件」（载体登记表引用）——同日上午 A3 修复的补扫遗漏 | A3 |
| software-design.md | §5.7 表 | 同上「站内通知」→「系统通知」 | A3 |
| software-design.md | §7.5 表 | 追加「登录态改密」行（旧密验证+强度规则+`policy_version+1` 全会话失效+无密码账号 `/password/set` 路径） | US-CLI-74（B1） |
| software-design.md | §7.6 | 追加「注销前置增补」（活跃订阅/最后 operator/冷静期可用可撤销）与「修改密码」条目 | US-CLI-10（A2）、US-CLI-74 |
| software-design.md | §7.8 表 | 追加 `POST /api/v1/auth/password/change`、`PATCH /api/v1/organizations/{id}/members/{account_id}/role` 两端点 | US-CLI-74、US-ENT-17 |
| software-design.md | §7.8 错误码行 | 追加 `ORG_ROLE_SELF_CHANGE_FORBIDDEN`、`ORG_LAST_ADMIN_REQUIRED`（2026-11-10 同步轮增补）；`ORG_OWNER_TRANSFER_REQUIRED` 复用扩展语义=owner 角色不可直接变更 | US-ENT-17 |
| software-design.md | §7.9 判据表 | 追加 US-CLI-74 验收行 | US-CLI-74 |
| software-design.md | §7.12（新增小节） | 成员角色变更：操作面/自我保护双拒绝码/生效机制（membership_version+1 下一轮）/并发行锁/审计；OQ-06 落点声明 | US-ENT-17（B2） |
| software-design.md | §8.7 表 | 追加「dream 触发」行（空闲自动+手动按钮双形态；digest/procedure 记忆页可读可删） | Q-1（R-D）、US-CLI-21 |
| software-design.md | §8.9 自研清单 | 追加 KB 句柄注册表与中间件挂接（≈60 行），合计 430→≈490；不做清单加「自研 RAG 管线/向量库适配」 | R-C/R-E |
| software-design.md | §8.11 | 追加备份范围扩展预留行（KB raw+manifest 入备份清单，向量不备） | US-CLI-75/US-CLI-64 联动 |
| software-design.md | §8.12（新增小节） | **个人本地知识库域**：官方 RAG 库模式、目录布局（`data/kb/{kb_id}/raw+manifest`+单实例 `_qdrant/`）、建库锁嵌入模型、状态机、隔离单例、级联删除/重建、检索失败显式化（S-7）、rerank 默认关+统一目录+独立计费（R-F）、计费（D-19 同口径）、清理与备份、验收（含本地档零出网红验） | R-C/R-E/R-F（US-CLI-75/76） |
| architecture.md | §2 拓扑图 | 内核模块列表加 `knowledge_base.py` 行；存储区加知识库 QdrantStore 行 | R-C/R-E |
| architecture.md | §2 尾注 | 追加「内核增补（2026-11-10 同步轮）」注（KB 域/dream 双形态/云端三端点，含 A-1 检验说明） | 同上 |
| 旧实施计划（已删除） | W8 需求范围 | KB 设计落点指向 §8.12（原「待下轮 sync-design」收口） | R-C |
| requirements/enterprise.md | US-ENT-17 判据 | 回填三个拒绝码引用（`ORG_OWNER_TRANSFER_REQUIRED` 复用/`ORG_ROLE_SELF_CHANGE_FORBIDDEN`/`ORG_LAST_ADMIN_REQUIRED`，登记见软件设计 §7.8） | US-ENT-17 |

### 7.2 schema 增量

**零新增表、零新增字段、零 DDL 变更**：本地知识库为目录+manifest 文件承载（非本地库表；engine.db 口径不变）；成员角色变更复用 `business_membership.role` 既有枚举与 `membership_version` 机制；新增均为错误码登记（§7.1 软件设计 §7.8 行）与端点。

### 7.3 自检

① 术语：新增内容使用 glossary 已登记词（本地知识库/重排/知识库两形态/模型渠道/系统通知），A.5 禁用词零新增命中；② 编号稳定性：全部追加式，零重编号（新节号 §7.12/§8.12 为顺序追加）；③ 引用闭环：requirements US-ENT-17↔软件设计 §7.12、US-CLI-75/76↔§8.12、implementation-plan W8↔§8.12 双向在册；④ 「值级遗留」两处显式登记不自行定值（本地嵌入计费单价；KB 备份随 US-CLI-64 P1 落）。

### 7.4 遗留事项

① 本地 Ollama 嵌入调用的计费单价与是否计费【值级遗留，随实现登记】；② KB 备份清单随 US-CLI-64（P1）实现时落地；③ rerank 平台统一目录默认档的具体模型【随模型目录上架登记，裁定 R-F 已定口径（管理端配默认档）】。

---

## 8. OQ-07~09 专项裁定落点（2026-11-10，同日第二轮）

> 三项待裁定经用户选择题逐项裁定（业界对照：飞书管理员自助购买=在线+网银+对公；管理端平台级配置便于维护为用户明示理由；作用域分层为平台内部架构分析决定——账号级装配存在跨空间绕过路径）。需求侧先行落盘（US-PLT-19 新增、判据回填），设计侧承接如下：

| 文件 | 落点 | 变更 | 承载 |
|---|---|---|---|
| requirements/client.md | US-CLI-42 | 追加支付渠道判据（微信支付+支付宝；对公线下） | OQ-07 |
| requirements/client.md | US-CLI-57 登记表 | 引语注明「邮件」类事件统一经 US-PLT-19 管道 | OQ-08 |
| requirements/enterprise.md | US-ENT-16 | 套餐浏览判据补支付渠道口径 | OQ-07 |
| requirements/enterprise.md | US-ENT-09 | 追加「策略作用域」分层判据 | OQ-09 |
| requirements/enterprise.md | US-ENT-10 | 并发上限判据补作用域注记 | OQ-09 |
| requirements/platform.md | 新增 §3.8 + US-PLT-19（P0·M1·W4）+ IA 节点 + 头注/覆盖率表/尾注（18→19，P0×17） | 邮件服务配置与连通性（平台级单配置/信封加密/测试发送/失败观测/统一管道） | OQ-08 |
| requirements/README.md | 头部 111→112、§0 文件表、§2.12（4→5 条）、§3.1 统计、§3.2 M1 行、§5.4 OQ 表改判 | US-PLT-19 索引与三项裁定记录 | OQ-07~09 |
| software-design.md | §7.13（新增小节） | 邮件发送服务：配置键表（email.provider_type/connection/credential_cipher/from_domain/from_display）、两端点、统一管道、`EMAIL_SEND_FAILED` 错误码 | OQ-08 |
| software-design.md | §5.9 表 | 追加「支付渠道」行 | OQ-07 |
| software-design.md | §5.3 求值段 | 追加作用域分层段（组织策略入链前提=主体为组织；治理类例外账号全域） | OQ-09 |
| software-design.md | §3.12.3 | 自定义能力禁用作用域=成员账号全域（含个人空间）及绕过路径说明 | OQ-09 |
| architecture.md | §2 尾注 | 追加「云端增补（OQ 专项裁定轮）」注 | OQ-07~09 |
| 旧实施计划（已删除） | W4 需求范围 | 登记 US-PLT-19（P0·M1·W4，设计=§7.13） | OQ-08 |

**schema 增量**：零新增表零新增字段——邮件配置走平台配置键机制（§7.2.1 同模式），凭证字段信封加密（先例 `api_key_cipher`）；新增错误码 `EMAIL_SEND_FAILED`（软件设计 §7.13 登记）。

**自检**：故事计数 76/17/19=112 与 README §3.1/§2.12/头部三方一致；US-PLT-19 判据 5 条计入 Given 计数；A.5 禁用词与「站内」扫描零新增；编号 US-PLT-19 顺序追加无冲突。

**遗留**：邮件服务商具体选型=部署选型事项不入需求（US-PLT-19 异常与边界已声明）；对公自助核销流为 MVP 后按客户需求另评（OQ-07 裁定记录）。
