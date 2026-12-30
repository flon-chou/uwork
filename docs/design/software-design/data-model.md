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

`capability_id`、`expert_id` 与其他 ID 同格式（12 字符），云端（市场发布）或内核（自定义）生成。来源区分靠安装记录 `origin` 字段（marketplace / organization / custom / plugin_component / migration）。兼作目录名（12 字符小写，文件系统安全）。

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
| 辅助轮合成轮标识 | `aux_qz4m2xk7ab3c` | `^aux_[a-z2-7]{12}$` | 16 | 内核 | 全局（`business_settle_batch.reply_id` 主键与计费幂等键；仅 `round_kind='auxiliary'`，ADR-032） |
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

### 2.6.1 云端（53 张，MySQL 8）

| 域 | 表 |
|---|---|
| 系统 | system_auth_config、system_audit_event（含链校验列）、system_email_config（2026-11-20 阶段 3 Q-5 裁定登记）、system_pricing_config（公告配置，2026-11-20 底座整改 T12 登记）、system_reconcile_run（对账任务结果，2026-11-20 底座整改 T09 登记）、system_exchange_ratio（平台积分兑换比例，2026-12-22 用户裁定登记）、system_usage_profile（平台用量画像，2026-12-22 ADR-030 登记）、system_model_defaults（平台级默认模型配置：记忆/向量/重排/决策模型，2026-12-23 登记 ADR-034；决策模型 2026-12 登记 ADR-044/045） |
| 身份 | business_account、business_account_identity、business_registration_ticket、business_auth_session、business_auth_refresh_token（轮换历史，2026-11-20 底座整改 T02 登记）、business_account_deletion_request、business_email_reuse_blocklist、business_account_merge_log |
| 组织 | business_organization、business_membership、business_organization_invitation、business_organization_policy、business_organization_member_quota、business_organization_space |
| 计费 | business_plan、business_plan_snapshot、business_subscription、business_order、business_refund、business_invoice、business_billing_subject、business_credit_lot、business_credit_ledger_entry、business_settle_batch（status 含 closing）、business_usage_record |
| 定价 | business_provider_price_version（供应商原价版本）、business_provider_price_tier（阶梯原价）、business_provider_price_time_band（忙闲时段价）、business_model_price_version（平台价版本：模型系数/兑换比例/平台价）、business_model_overlay（含 default_level；default_window_ratio 已由 V8 删除）、business_model_preference、business_billing_item；新价格表 V23 新建独立表 business_provider_price_version、business_provider_price_tier、business_provider_price_time_band、business_model_price_version；旧价格表（~~business_provider_price~~、~~business_model_price~~）与死表 ~~business_model_time_band~~、~~business_discount_rule~~、~~business_exchange_rate~~ 已由 V24 守卫清空并 DROP TABLE 退役 |
| 模型网关 | business_model_sync_snapshot（上游同步快照）、business_model_sync_diff（重新同步差异）、business_model_channel、business_gateway_token、business_gateway_call_record、business_byok_call_record、business_device |
| 目录与专家 | business_capability、business_capability_version、business_capability_import_request、business_capability_icon（图标资产注册表，2026-12-02 能力市场完善 D4 登记）、business_expert、business_expert_version；~~business_capability_preference~~（**退役**，2026-12-08 能力启停真源改客户端本地，见 §3.11.1；由新增前向迁移删除） |
| 诊断 | business_diagnostic_event（参数不生效聚合，US-PLT-17；2026-11-23 阶段 5 Q-5 裁定登记——D-1 闭环） |

**审计查询与端侧上送关联（2026-11-20 阶段 3 Q-1 裁定登记；`system_audit_event` 唯一承载）**：管理面 `GET /api/v1/admin/audit-events`（operator 鉴权；按时间/操作人/对象筛选，响应只读元数据列白名单——不含提示词、会话与文件正文，元数据级上限 REQ-QUALITY-04）；端侧上送 `POST /api/v1/audit/events`（登录态 Bearer＋设备一致校验，形制同 §7.14 设备注册；body=设备批次 events[]，逐条校验 entry_hash/prev_hash 哈希链——断链批次整体拒绝并写告警审计）。错误码（审计域，本段登记，2026-11-20 阶段 3 裁定登记）：`AUDIT_CHAIN_BROKEN`（端侧链断链批次拒绝）。**链协议与写入边界（2026-11-20 底座整改 T01/T04 登记）**：链作用域为账号在该设备上的连续链，创世前哈希为 64 个零、`chain_index` 从 1 递增；采用明确字节协议 `SHA-256(hex_decode(prev_hash) || uint64_be(chain_index) || UTF8(payload_json))`，`payload_json` 为原始传输字符串——服务端按同一字节串验摘要，再以标准 JSON 解析器做 action 字段/类型/嵌套白名单校验与重复键检查，不手写第二套跨语言规范化算法；批次传输 `chain_index/prev_hash/entry_hash/payload_json`，在对应设备行锁下校验跨批续接并整批写入（`uq_audit_chain (source_device, chain_index)` 数据库兜底链位置唯一）；完全相同的重传只确认不追加，不同摘要占同链位置整批拒绝；白名单外的 metadata/嵌套正文整批拒绝（`AUDIT_PAYLOAD_INVALID`）且零正文落库。

### 2.6.2 本地（23 张逻辑表，SQLite；安装表与操作表按 scope 分库）

business_space、business_space_folder、business_space_session、business_space_kb、business_kb_doc_summary、business_space_member（P1 位）、business_custom_model、business_capability_install、business_capability_install_operation、business_capability_state（能力启停本机真源，2026-12-08 裁定，§3.11.1）、business_expert_install、business_chat_dispatch（发送/编辑重发幂等，2026-11-29 聊天窗口重设计登记）、business_pending_reply、business_settle_outbox、business_chat_attachment、business_chat_attachment_ref、business_attachment_grant（附件与单次授权，2026-11-29 聊天窗口重设计登记，§8.14）、business_session_branch（消息级分支来源与幂等，2026-12-28 登记，US-CLI-215）、business_branch_inherited_round（分支继承轮只读终态证据，2026-12-28 登记，US-CLI-215）、**business_audit_outbox（审计哈希链）**、system_preference_cache、business_automation_task_definition（P1）、business_automation_task_occurrence（P1）。

## 2.7 初始化与迁移（云端 Flyway 迁移链；本地每库一个脚本）

### 2.7.1 云端建库：Flyway 迁移链（MySQL 8 方言；迁移目录为唯一真源）

**建库方式（2026-11-23 运营端双入口计划 T1 改判）**：云端库结构由 Flyway 迁移链建立，迁移目录 `uwork-server/src/main/resources/db/migration/` 为唯一结构真源（原 `cloud_schema.sql` 删除，不留平行副本）；服务启动自动迁移（`spring.flyway.locations=classpath:db/migration`），**不开 baseline-on-migrate**——未发布，全环境自净库起，存量 dev/test 库一次性重建。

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

下列 DDL 为非商业化域的目标态镜像；商业化域以 V5＋V6 落地后的 §2.7.1.1 与下列目标表为准。改表一律新增 `V{n}__x.sql` 迁移，**已应用迁移不得修改**（`flyway_schema_history` 校验和即变更记录；开发期净库重建走 `make cloud-db-reset`，迁移冒烟门禁=`CloudSchemaIT`）。能力来源字段与 `business_capability_import_request` 的目标迁移为 `V12__capability_external_source.sql`；若实施前迁移号变化顺延，本次设计不创建或修改 SQL 文件。能力市场完善（图标资产注册表 `business_capability_icon`＋能力级 `icon_key` 列）目标迁移为 `V15__capability_icon_asset.sql`（2026-12-02 登记；迁移目录实际最大 V14 顺延，单迁移覆盖两变更，号段与用途见下方 DDL 镜像 V15 注释）。第三方条目图标登记表 `business_capability_external_icon` 目标迁移为 `V16__capability_external_icon.sql`（2026-12-04 图标整改 D1 登记）。图标资产改 DB base64 存储（`content_base64` 列＋删 `asset_relpath`）目标迁移为 `V17__capability_icon_db_storage.sql`（2026-12-05 裁定登记）。**能力启停真源改客户端本地后，`business_capability_preference` 退役登记为下一号前向迁移 `V18__drop_capability_preference.sql`（2026-12-08 裁定；迁移目录当前最大 V17，实施前以目录实际最大号顺延）**：删除该表与其数据属破坏性操作，须用户单独授权后由实施阶段落地，本轮只登记不执行；`V1__init_schema.sql` 中该表定义不改（已应用迁移不得修改）。框架表 `flyway_schema_history` 的豁免见 §2.8。

**V27 平台积分兑换比例（2026-12-22 登记，迁移目录当前最大 V26 顺延）**：`V27__exchange_ratio_setting.sql` 新增 `system_exchange_ratio`（DDL 见下方 §2.7.1 系统段）：版本化行、最新行即当前生效比例；并为 `business_plan` 新增 `credits_source` 列（存量行按 `manual` 回填——既有积分视为运营手工值，不被比例重估静默改写；新写入由服务端按提交值与派生值判定）。本迁移只新增表与列，不改写既有数据、不触碰历史账务与价格快照；不建种子行——未设置态由无行表达，发布平台价或创建/编辑非体验套餐前须先在系统设置维护比例。

**V28 平台价单位改每百万 token 与用量画像（2026-12-22 ADR-030 登记，迁移目录当前最大 V27 顺延）**：`V28__platform_price_per_mtok_and_usage_profile.sql` 做四件事（幂等 DDL、单迁移顺序执行）：① 将 `business_model_price_version` 五个平台价四维列（含思考模式输出）由 `*_credits_per_ktok` 改名为 `*_credits_per_mtok`（先 `ALTER TABLE ... RENAME COLUMN` 改名，再 `MODIFY COLUMN` 扩到 `DECIMAL(16,6)`——整数位 6→10 位以容纳 ×1000 后的值域，小数位 6 位不变故换算精度无损——最后 `UPDATE` 存量值 ×1000），把存量平台价从「积分/千 token」换算为「积分/百万 token」；② 规范化 `business_provider_price_version.price_unit` 的非空取值（去首尾空白后的 `每百万tokens` 统一为该标准字面量；存量实测仅此一种）；③ 新增 `system_usage_profile` 表（DDL 见 §2.7.1 系统段）并写入初始种子行 `version=1`（输入 0.60 / 输出 0.40 / 缓存读 0 / 缓存写 0，`updated_by='system-seed'`）——画像只影响展示派生值，故直接给种子；④ 不动 `business_provider_price_version` 原价数值、不动 `system_exchange_ratio`、不动历史账务与调用记录。已封账批次的冻结价格快照仍为旧单位语义，由运行时拒绝旧格式快照保证不被重算（见 V29）。

**V29 清理 per-ktok 运行态定价快照（2026-12-22 ADR-030 登记）**：`V29__cleanup_per_ktok_pricing_snapshots.sql` 仿照 V26：仅清理 `business_settle_batch` 中非终态（`open`/`closing`）且 `pricing_snapshot` 不含 `$.models.*.input_uncached_credits_per_mtok` 的旧格式快照行；以 Flyway placeholder `per_ktok_pricing_snapshot_cleanup_authorized`（默认 `false`）守卫，存在待清理行且未授权时在任何改写前失败；若这些行存在非零账务金额或关联 `business_usage_record`/`business_gateway_call_record`，即使授权也中止报告、不触碰账务与调用记录；已封账轮次与历史账务/调用记录快照一律不动；运行时 `PricingSnapshot.fromJson` 同步拒绝不含新单位字段的旧格式快照。

**V30 平台默认模型配置与辅助轮标识（候选，2026-12-23 登记，迁移目录当前最大 V29，实施前重核顺延）**：候选 `V30__model_defaults_and_auxiliary_round_kind.sql`（只登记候选，不创建迁移文件）：① 新增 `system_model_defaults` 表（DDL 见下方 §2.7.1 系统段），版本化行保存平台级默认记忆模型与向量模型，无种子行；② `business_settle_batch` 新增 `round_kind VARCHAR(16) NOT NULL DEFAULT 'chat' CHECK (round_kind IN ('chat','auxiliary'))`，存量行按默认 `chat` 回填，辅助轮标识口径见 §5.13 与 §2.3.4（ADR-032）；③ 仅新增表与列，不改写其他表结构、不触碰既有数据、历史账务、调用记录与价格快照。本地 `business_custom_model` 的用途维度（`purpose`）随 §2.7.2 本地 schema 清库重建落地，不占 Flyway 迁移号。

**V31 向量模型维度运营补齐（候选，2026-12-23 登记，迁移目录当前最大 V30，实施前重核顺延）**：候选 `V31__snapshot_embedding_dimensions.sql`（只登记候选，不创建迁移文件）：`business_model_sync_snapshot` 新增可空列 `embedding_dimensions INT`（上游同步的向量维度；`NULL`＝上游未提供）。运营补齐值存快照 `operator_overrides.embedding_dimensions`（与 `context_window`/`max_output_tokens` 同构：正整数，显式 `null` 清除运营值；`operator_overrides` 为既有 JSON 列，无需 DDL）。只增列，不改写既有数据、历史账务、调用记录与价格快照；不写种子行。

**V32 平台默认重排模型（2026-12 模型描述/计价形态/重排纠正版登记，迁移目录当前最大 V31，V32/V33 实施前重核未被占用）**：`V32__default_rerank_model.sql` 只给 `system_model_defaults` 新增 `rerank_model_id VARCHAR(96) NOT NULL DEFAULT ''`（空串＝未配置，不改写既有行、历史账务、调用记录与价格快照）。

**V33 价格版本计价形态与不适用状态（2026-12 模型描述/计价形态/重排纠正版登记）**：`V33__billing_profile_and_not_applicable.sql` 做三件事：① `business_provider_price_version` 新增可空列 `billing_profile VARCHAR(32)`（历史版本保留 NULL，仅保留回放、不得用于新调用）；② 重建四个维度状态 CHECK 约束（`business_provider_price_version_chk_1`～`_chk_4`），允许 `not_applicable`（与 `priced`/`missing`/`declared_free` 语义分离）；③ `business_model_price_version` 新增可空列 `billing_profile VARCHAR(32)`（新发布版本必须非空）。

**V34 平台默认决策模型（2026-12 决策模型接入登记，ADR-044/045，迁移目录当前最大 V33 顺延）**：`V34__default_decision_model.sql` 只给 `system_model_defaults` 新增列 `decision_model_id VARCHAR(96) NOT NULL DEFAULT '' AFTER rerank_model_id`（空串＝未配置，不改写历史行/账务/调用记录/价格快照）。

**V35 决策用量明细来源（2026-12 决策模型接入登记，ADR-044）**：`V35__usage_source_decision.sql` 重建 `business_usage_record.source` CHECK 约束（原名 `business_usage_record_chk_1` 替换为 `business_usage_record_source_chk`），在既有 source 值域中新增 `decision`（§5.4.3/§5.13.3）；只改约束，不改写既有行与历史账务。本地 `business_custom_model.purpose` 增 `decision`、`protocol` 允许 `systemone` 随 §2.7.2 本地 schema 清库重建落地，不占 Flyway 迁移号。

**V36 团队并发组（2026-12-27 登记，§5.5.2）**：`V36__team_concurrency_group.sql` 给 `business_settle_batch` 新增可空列 `concurrency_group VARCHAR(64) NULL AFTER round_kind`；只增列，不改写既有表结构与数据，存量行保持 NULL（各自独立占席）。
**V37 顶层执行并发上限移除（2026-12-28 产品裁定，§5.5.2）**：`V37__drop_concurrency_limits.sql` 删除 `business_organization_policy.max_concurrent_runs` 与 `business_settle_batch.concurrency_group`；以 Flyway placeholder `concurrency_limit_drop_authorized` 守卫（默认 false，两表任一存在行且未授权时在任何结构改写前失败，空库可直接迁移）。
**V38 能力名称与描述覆盖（2026-12-28 能力名称/展示名称语义整正登记，迁移目录当前最大 V37 顺延）**：`V38__capability_name.sql` 给 `business_capability` 加 `name VARCHAR(128) NOT NULL AFTER publisher` 与 `summary_override TEXT NULL`；回填 `name`：有 `source_external_id` 取 `SUBSTRING_INDEX(source_external_id, '/', -1)`，其余＝`display_name`（空值再按 display_name 兜底）后置 NOT NULL；`summary_override` 默认 NULL＝无运营覆盖；既有 `summary` 列语义转为派生值（随制品/来源自动刷新），对外有效描述＝`COALESCE(summary_override, summary)`。

**阶段 5 价格模型迁移（2026-12-21 登记，迁移目录当前最大 V22 顺延）**：`V23__price_three_layer_tables.sql` 只新增独立命名的新价格四表 `business_provider_price_version`（供应商原价版本）、`business_provider_price_tier`（阶梯原价）、`business_provider_price_time_band`（忙闲时段原价）、`business_model_price_version`（平台价版本）（DDL 见下方 §2.7.1 定价段）；旧表 `business_provider_price`、`business_model_price` 保持原名、原结构、原数据不动（随后由 V24 守卫清空并退役，见下）。本迁移不改写或删除任何既有数据，不触碰历史账务与调用记录；本批不动 `business_model_time_band`、`business_discount_rule`、`business_exchange_rate`。
**V24 旧价格表退役迁移（2026-12-21 登记，迁移目录当前最大 V23 顺延）**：`V24__retire_legacy_price_tables.sql` 清空 `business_model_price`、`business_provider_price`、`business_model_time_band` 并 DROP TABLE 五张旧/死表（含 `business_discount_rule`、`business_exchange_rate`）；以 Flyway placeholder `price_legacy_reset_authorized` 守卫（默认 false，旧价格表或死表存在数据且未授权时在任何数据改写前失败，空库可直接迁移）；历史账单、调用记录、账本与价格快照不动。
**V25 忙闲时段移除节假日列（2026-12-21 登记，迁移目录当前最大 V24 顺延）**：`V25__drop_time_band_holiday.sql` 删除 `business_provider_price_time_band.holiday_as_idle` 列（本阶段不实现法定节假日按空闲，另立事项）；以 Flyway placeholder `price_time_band_holiday_drop_authorized` 守卫（默认 false，表内存在时段行且未授权时在任何结构或数据改写前失败，空库可直接迁移）；仅删列，保留时段行与其它列。
**V26 运行态旧格式定价快照清理（2026-12-21 登记，迁移目录当前最大 V25 顺延）**：`V26__cleanup_legacy_pricing_snapshots.sql` 仅清理 `business_settle_batch` 中非终态运行轮次（open/closing）的旧格式定价快照（无 `$.models.*.provider_price` 新三层结构）；以 Flyway placeholder `legacy_pricing_snapshot_cleanup_authorized` 守卫（默认 false，存在旧格式运行态快照且未授权时在任何改写前失败，空库可直接迁移）；若旧格式运行态轮次存在非零账务金额或关联 `business_usage_record`/`business_gateway_call_record`，即使授权也中止报告、不触碰账务与调用记录；已封账轮次、历史账务与调用记录的价格快照一律不动；运行时继续拒绝旧格式快照。
**阶段 4 思考档位适配迁移（2026-12-21 登记，迁移目录当前最大 V20 顺延）**：`V21__model_thinking_levels.sql` 为 `business_model_sync_snapshot` 新增可空列 `thinking_levels`（支持档位）与 `default_level`（预置默认档），`business_model_overlay.default_level` 改可空（`DEFAULT NULL`，NULL＝不设默认档）。`V22__reset_legacy_model_levels.sql` 将默认档取值收敛为平台五档 `low/medium/high/xhigh/max` 加 NULL（思考关闭由开关承担）：升级前遗留的自动默认档值（`medium` 及设计未登记的 `off` 等非平台档位值）视为未配置，改写为 NULL 属破坏性数据操作；迁移以 Flyway placeholder `model_level_reset_authorized` 守卫（默认 false），存在遗留值且未授权时在任何数据改写前失败，无遗留值的新库可直接迁移；授权后的改写只置 NULL，不改写其他列，不触碰历史账务、调用记录与价格快照。
**模型与渠道配置目标迁移（2026-12-19 登记，[ADR-026](../architecture.md)/ADR-027/ADR-028）**：新增迁移自目录实际最大号顺延（登记时最大 `V18`，候选自 `V19` 起，实施前重新核号）：`business_model_channel` 加 `provider` 唯一键（渠道与供应商一对一）；平台模型 ID 一次性回填为 `{provider}/{upstream_model_id}`（回填规则：所在渠道供应商标识 + "/" + 原平台模型 ID；全部校验先于写入，以下任一情况迁移中止并列出明细、不猜测处理：供应商标识已有多个渠道、目录条目缺字段、原平台模型 ID 与上游模型 ID 不一致、同一平台模型 ID 出现在多个渠道目录、加前缀后超过 96 字符或冲突、当前配置表存在渠道目录之外的模型 ID；只改当前配置表：渠道目录、`business_model_overlay`、价格版本表；历史账单、调用记录、诊断事件与账单价格快照保留当时模型 ID；不留别名）；新增 `business_model_sync_snapshot`、`business_model_sync_diff`；价格三层重建（`business_provider_price`、`business_provider_price_tier`、`business_provider_price_time_band`、`business_model_price`）；`business_discount_rule`、`business_exchange_rate` 死表 DROP TABLE；`business_model_time_band` 退役；存量价格清空（`business_model_price`、`business_provider_price`、分时价）属破坏性操作，实施时先备份并单独授权；参考价相关计算与字段全部删除。本次只做设计登记，不创建或修改 SQL 文件，不执行数据操作。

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

CREATE TABLE system_exchange_ratio (            -- 平台积分兑换比例（US-PLT-20；2026-12-22 用户裁定登记）
  version INT PRIMARY KEY,                      -- 版本化行：version 递增，最新行即当前生效比例，立即生效
  ratio DECIMAL(18,8) NOT NULL,                 -- 积分/元；必填正数，不设缺省值；发布平台价时冻结进价格版本；变更即平台级重估（批量重发模型平台价并重算派生态套餐；手工优惠套餐保留）
  updated_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK (ratio > 0)
) ENGINE=InnoDB;

CREATE TABLE system_usage_profile (              -- 平台用量画像（US-PLT-21；ADR-030 登记，只用于推导相对消耗参考，不参与计费）
  version INT PRIMARY KEY,                      -- 版本化行：version 递增，最新行即当前生效画像
  input_weight DECIMAL(9,6) NOT NULL,           -- 输入权重（非负，四维之和为 1）
  output_weight DECIMAL(9,6) NOT NULL,          -- 输出权重
  cache_read_weight DECIMAL(9,6) NOT NULL,      -- 缓存读权重
  cache_write_weight DECIMAL(9,6) NOT NULL,     -- 缓存写权重
  updated_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  CHECK (input_weight >= 0 AND output_weight >= 0 AND cache_read_weight >= 0 AND cache_write_weight >= 0),
  CHECK (ABS(input_weight + output_weight + cache_read_weight + cache_write_weight - 1) < 0.000001)
) ENGINE=InnoDB;

CREATE TABLE system_model_defaults (             -- 平台级默认模型配置（2026-12-23 登记，ADR-034；账号级有效值默认取本表最新行，客户端暂不提供设置入口）
  version INT PRIMARY KEY,                       -- 版本化行：version 递增，最新行即当前生效配置；无行＝未配置（不写种子行）
  memory_model_id VARCHAR(96) NOT NULL,          -- 默认记忆模型（对话模型，平台模型 ID）；记忆写回与记忆整理的默认对话模型
  embedding_model_id VARCHAR(96) NOT NULL,       -- 默认向量模型（平台模型 ID，descriptor purpose=embedding）；记忆与知识库共用同一向量模型（M6）
  rerank_model_id VARCHAR(96) NOT NULL DEFAULT '', -- 默认重排模型（平台模型 ID，descriptor purpose=rerank；V32；空串＝未配置，关闭重排）
  decision_model_id VARCHAR(96) NOT NULL DEFAULT '', -- 默认决策模型（平台模型 ID，descriptor purpose=decision；V34；空串＝未配置，关闭决策辅助）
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
  credits_included DECIMAL(20,4) NOT NULL,      -- 默认由价格 × 当前兑换比例派生；运营可手工覆盖（优惠），来源见 credits_source
  credits_source VARCHAR(16) NOT NULL DEFAULT 'manual' CHECK (credits_source IN ('derived','manual')), -- derived=按比例派生（比例变更时重算）；manual=手工值（优惠，比例变更不动；体验套餐恒为 manual）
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
  round_kind VARCHAR(16) NOT NULL DEFAULT 'chat' CHECK (round_kind IN ('chat','auxiliary')), -- 轮类型（V30 候选，ADR-032）：chat=聊天轮（含官方内部唤醒/委派轮，默认），auxiliary=轮外辅助轮（合成轮标识与专用行为见 §5.13）
  owner_type VARCHAR(16) NOT NULL CHECK (owner_type IN ('account','organization')),
  owner_id VARCHAR(12) NOT NULL,
  membership_version INT, quota_period CHAR(7),
  status VARCHAR(16) NOT NULL DEFAULT 'open' CHECK (status IN ('open','closing','closed')),  -- closing：结束请求后拒绝新调用、在途收尾中（T08；§3.4 整改计划）
  stop_reason VARCHAR(32) CHECK (stop_reason IN ('credit_exhausted','quota_exhausted','permission_revoked','expired','error','billing_stopped')), -- 非 NULL 禁止新调用/工具
  rate_version INT NOT NULL CHECK (rate_version >= 1),
  rules_version INT NOT NULL CHECK (rules_version >= 1),
  rules_snapshot JSON NOT NULL,          -- 许可、重试收费、一次轮次最低费规则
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

-- ===== 定价（价格三层：供应商原价 → 模型系数 → 平台价；2026-12-19 目标态，见 ADR-027/§5.4；V23 落地为独立命名新表，旧表保持原样由 V24 守卫清空并退役）=====
CREATE TABLE business_provider_price_version (        -- 供应商原价版本（模型级；不记录来源；生效区间随同版本 business_model_price_version）
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  rate_version INT NOT NULL,
  currency CHAR(3) NOT NULL,                  -- 原价真实币种（不写死 CNY，不做无凭据换算）
  price_unit VARCHAR(32) NOT NULL,            -- 受控单位：仅受理「每百万tokens」（2026-12-22 ADR-030 起拒绝其它值），平台价推导按此口径不再硬编码换算
  billing_profile VARCHAR(32),                 -- 计价形态（V33）：chat_token/embedding_input/rerank_input；历史 NULL 仅保留回放，不得用于新调用
  input_uncached_state VARCHAR(16) NOT NULL CHECK (input_uncached_state IN ('priced','missing','declared_free','not_applicable')),
  input_uncached_price DECIMAL(20,8),         -- priced 时非空且可为 0（0 只表示真免费）；missing/declared_free/not_applicable 为 NULL
  cache_read_state VARCHAR(16) NOT NULL CHECK (cache_read_state IN ('priced','missing','declared_free','not_applicable')),
  cache_read_price DECIMAL(20,8),
  cache_write_state VARCHAR(16) NOT NULL CHECK (cache_write_state IN ('priced','missing','declared_free','not_applicable')),
  cache_write_price DECIMAL(20,8),
  output_state VARCHAR(16) NOT NULL CHECK (output_state IN ('priced','missing','declared_free','not_applicable')),
  output_price DECIMAL(20,8),
  thinking_output_price DECIMAL(20,8),        -- 思考模式输出价（可选；NULL＝无模式差价，按普通输出价计）
  CHECK ((input_uncached_state='priced') = (input_uncached_price IS NOT NULL)),
  CHECK ((cache_read_state='priced') = (cache_read_price IS NOT NULL)),
  CHECK ((cache_write_state='priced') = (cache_write_price IS NOT NULL)),
  CHECK ((output_state='priced') = (output_price IS NOT NULL)),
  UNIQUE KEY uq_provider_price (model_id, rate_version)
) ENGINE=InnoDB;
-- 维度状态（V33 起四态）：priced=有价（含明确 0＝真免费）；missing=未提供/待补齐（告警，模型不可用）；declared_free=运营显式声明不收费（带版本，按 0 计）；not_applicable=该维度对该 billing_profile 不适用（price 为 null、平台价推导为 null、不参与就绪判定，不得写成 declared_free）。

CREATE TABLE business_provider_price_tier (   -- 阶梯原价：按单次请求输入长度分档
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  rate_version INT NOT NULL,
  up_to_input_tokens BIGINT NOT NULL,
  input_uncached_price DECIMAL(20,8) NOT NULL,
  cache_read_price DECIMAL(20,8) NOT NULL,
  cache_write_price DECIMAL(20,8) NOT NULL,
  output_price DECIMAL(20,8) NOT NULL,
  UNIQUE KEY uq_provider_price_tier (model_id, rate_version, up_to_input_tokens)
) ENGINE=InnoDB;
-- 平台价由同版本 business_model_price_version 的系数与兑换比例按 §5.4.2 推导；智谱二维阶梯不在已选计费范围。

CREATE TABLE business_provider_price_time_band (  -- 忙闲时段原价：时段（按北京时间 UTC+8 匹配）+ 星期
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  rate_version INT NOT NULL,
  band_name VARCHAR(32) NOT NULL,
  band_start TIME NOT NULL,                   -- 时段起（支持跨零点：band_start > band_end）
  band_end TIME NOT NULL,
  weekdays JSON NOT NULL,                     -- 星期范围 [1..7]，空数组=每天
  input_uncached_price DECIMAL(20,8) NOT NULL,
  cache_read_price DECIMAL(20,8) NOT NULL,
  cache_write_price DECIMAL(20,8) NOT NULL,
  output_price DECIMAL(20,8) NOT NULL,
  INDEX ix_provider_time_band_model (model_id, rate_version)
) ENGINE=InnoDB;
-- 同一 model_id + rate_version 下时段带不得重叠（含跨零点展平后比较）——重叠检测在发布服务端做。

CREATE TABLE business_model_price_version (           -- 平台价版本（模型级；系数与兑换比例随版本固化，版本可回放）
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  rate_version INT NOT NULL,
  billing_profile VARCHAR(32),                 -- 计价形态（V33）：新发布版本必须非空（chat_token/embedding_input/rerank_input）；历史 NULL 版本仅保留回放
  coefficient DECIMAL(12,6) NOT NULL,          -- 模型级系数：必填、无缺省值、无全局默认；改系数生成新版本
  exchange_ratio DECIMAL(18,8) NOT NULL,       -- 元→积分兑换比例：发布时按 system_exchange_ratio 当前版本冻结进版本（历史回放用冻结值）
  input_uncached_credits_per_mtok DECIMAL(16,6), -- 平台价（积分/百万 token）= 原价 × 兑换比例 × 系数；原价维度 missing 时为 NULL；整数位 10 位以容纳每千→每百万 ×1000 后的值域
  cache_read_credits_per_mtok DECIMAL(16,6),
  cache_write_credits_per_mtok DECIMAL(16,6),
  output_credits_per_mtok DECIMAL(16,6),
  thinking_output_credits_per_mtok DECIMAL(16,6), -- 思考模式输出价（可选）
  min_charge_credits DECIMAL(12,4) NOT NULL DEFAULT 0,
  effective_from TIMESTAMP(6) NOT NULL, effective_to TIMESTAMP(6),
  UNIQUE KEY uq_model_price (model_id, rate_version)
) ENGINE=InnoDB;
-- declared_free 维度平台价按 0 计；priced 维度按公式推导（0 只表示原价真免费）；not_applicable 维度平台价为 NULL 且不参与就绪判定（就绪按 billing_profile 只检查适用维度）。

CREATE TABLE business_model_overlay (
  model_id VARCHAR(96) PRIMARY KEY,
  is_available TINYINT(1) NOT NULL DEFAULT 0,
  default_level VARCHAR(8),                      -- 默认思考档（平台五档 low/medium/high/xhigh/max；无思考强度或无深度思考能力时为 NULL 不设档位；由 §9.9 适配规则/官方文档预置，运营可改）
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

-- business_discount_rule、business_exchange_rate 为死表（V1 建表、V5 仅清数据、开发库 0 行、代码零引用）：
-- 目标态退役，由前向迁移（迁移号自 V19 起，实施前核目录最大号）DROP TABLE；目标态镜像不再保留表定义。
-- 旧 business_model_time_band（multiplier/absolute 分时计价）随价格三层重构退役：忙闲时段价改由
-- business_provider_price_time_band 承载（绝对原价；按北京时间 UTC+8 匹配时段/星期，跨零点环绕，起止不得相同；法定节假日按空闲未实现、另立事项）；存量分时价随存量价格清空。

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

CREATE TABLE business_model_sync_snapshot (   -- 上游同步快照（展示与下发真源；不参与路由、计费与就绪判定）
  model_id VARCHAR(96) PRIMARY KEY,           -- 平台模型 ID：{provider}/{upstream_model_id}
  upstream_model_id VARCHAR(96) NOT NULL,
  name VARCHAR(128),
  description TEXT,
  provider VARCHAR(64), inference_provider VARCHAR(64),
  capabilities_raw JSON,                      -- 上游原始能力取值；NULL＝未提供，[]＝明确无能力
  capabilities_norm JSON,                     -- 平台统一能力标签集（14 项标识）；未知原值不映射
  thinking_levels JSON,                       -- 支持档位：平台五档 low/medium/high/xhigh/max 升序子集（上游档位字段或供应商官方文档预置）；NULL＝上游未提供/未知，[]＝明确无档位
  default_level VARCHAR(8),                   -- 由上游/文档预置推导的默认档（含回落规则）；NULL＝无默认档；仅作推导兜底，运营不覆盖
  operator_overrides JSON NOT NULL DEFAULT (JSON_OBJECT()), -- 运营维护 context_window/max_output_tokens/thinking_levels/model_purpose/billing_profile/embedding_dimension_options/embedding_dimension_default/embedding_dimensions；缺省 {}（不含默认档：默认档只在覆盖层设置）
  embedding_dimensions INT,                    -- 上游 model_info.embedding_dimensions 若返回仅作原始诊断保留；不进入目录与就绪判定（维度规格以模型元数据登记与 operator_overrides 为准）
  context_window BIGINT, max_input_tokens BIGINT, max_output_tokens BIGINT, -- NULL＝上游未提供
  max_reasoning_tokens BIGINT, reasoning_max_input_tokens BIGINT, reasoning_max_output_tokens BIGINT,
  request_modality JSON NOT NULL, response_modality JSON NOT NULL,
  features JSON NOT NULL,
  published_time VARCHAR(64), equivalent_snapshot JSON, offline_info JSON,
  prices_raw JSON NOT NULL,                   -- 上游原始价格（仅作原价同步输入，不是计费真源）
  synced_at TIMESTAMP(6) NOT NULL
) ENGINE=InnoDB;

CREATE TABLE business_model_sync_diff (       -- 重新同步差异（待确认；确认后才生效）
  id VARCHAR(12) PRIMARY KEY,
  model_id VARCHAR(96) NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','applied','discarded')),
  candidate_snapshot JSON NOT NULL,
  diff_json JSON NOT NULL,                    -- 逐项差异（价格/窗口/能力）
  created_by VARCHAR(64) NOT NULL,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  decided_by VARCHAR(64), decided_at TIMESTAMP(6),
  INDEX ix_sync_diff_model (model_id, status)
) ENGINE=InnoDB;

CREATE TABLE business_model_channel (
  id VARCHAR(12) PRIMARY KEY,
  name VARCHAR(64) NOT NULL,
  provider VARCHAR(32) NOT NULL,
  custom_base_url VARCHAR(512),
  custom_protocol VARCHAR(16) CHECK (custom_protocol IN ('openai','anthropic')),
  api_key_cipher VARBINARY(1024) NOT NULL,
  model_catalog JSON NOT NULL,                -- [{model_id, upstream_model_id, capabilities?}]；model_id={provider}/{upstream_model_id}；capabilities 为运营维护的 14 项标签，缺省/空数组跟随快照，非空覆盖上游
  -- 展示值＝运营维护值优先，否则取上游快照；窗口运营值在快照 operator_overrides，PATCH null 清除。存量 capabilities 全部清空，其他目录字段不变；库中确有已标注的能力标签时属破坏性操作，须 commercial_reset_authorized 显式授权，无可清标签时无须授权。
  status VARCHAR(16) NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  last_probe_at TIMESTAMP(6),
  last_probe_ok TINYINT(1),
  last_probe_http_status INT,
  last_probe_latency_ms INT,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  updated_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
  CHECK ((custom_base_url IS NULL AND custom_protocol IS NULL)
      OR (custom_base_url IS NOT NULL AND custom_protocol IS NOT NULL)),
  UNIQUE KEY uq_model_channel_provider (provider)   -- 渠道与供应商一对一：禁止重复添加相同供应商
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
  pricing_snapshot JSON NOT NULL,        -- 调用时刻命中平台价（系数、兑换比例、三态）及供应商原价版本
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
-- business_capability_preference 退役（2026-12-08 用户裁定：能力启停真源改为客户端本地，§3.11.1）：
-- V1 已应用迁移不修改；实施时新增前向迁移 V18__drop_capability_preference.sql（迁移目录当前最大 V17，实施前顺延）
-- 删除本表与其数据（破坏性，须单独授权，本轮只登记不执行）。
-- 目标态镜像不再保留本表定义；云端不再提供 /api/v1/me/capability-preferences。

CREATE TABLE business_capability (
  capability_id VARCHAR(12) PRIMARY KEY,
  kind VARCHAR(16) NOT NULL CHECK (kind IN ('skill','connector','plugin')),
  publisher VARCHAR(32) NOT NULL,
  name VARCHAR(128) NOT NULL,                    -- 声明名（V38）：入口清单 name，制品写入刷新；缺失回退 display_name；不唯一
  display_name VARCHAR(128) NOT NULL,            -- 展示名称：运营维护，制品写入不覆盖
  summary TEXT,                                  -- 派生摘要：随制品/来源自动刷新；对外有效值=COALESCE(summary_override, summary)
  summary_override TEXT NULL,                    -- 运营覆盖描述（V38，NULL＝无覆盖）；PUT /info 空串清除恢复自动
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

-- V14：技能草稿工作区登记（文件本体落 ArtifactStorage 下 drafts/{capability_id}/ 相对键）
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
-- 资产本体落 ArtifactStorage icons/{icon_key}.{ext} 相对键（键校验在 ArtifactKeys），不入库正文。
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
-- 导入/同步下载上游图标→base64 注册 business_capability_icon（V17，不落盘）→记本表（同 source+external_id 复用去重）；
-- 浏览直显上游 icon_url，不写本表（2026-12-05 裁定）；
-- 导入/刷新侧先查本表，再查 business_capability(icon_key)，命中即复用，不重复下载。
-- 保留口径（本轮不做定时回收）：本表行与资产随引用长期保留；后续回收须同时排除能力级 icon_key、
-- 版本 capability_json.icon_key 与本表引用，且仅清理无引用且超过保留期的资产（另期登记后实施）。

-- V17：图标资产改 DB base64 存储（2026-12-05 裁定）；资产本体不再落 ArtifactStorage。
ALTER TABLE business_capability_icon
  ADD COLUMN content_base64 MEDIUMTEXT NULL AFTER icon_key,
  DROP COLUMN asset_relpath;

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

- **配置归属**：供应商地址、协议、重试默认值由代码拥有的模型适配器提供；上游模型的能力、上下文窗口、最大输出、向量维度与原价由上游同步快照承载（展示与下发真源；能力、窗口与档位不参与路由、计费与就绪判定，向量维度进入向量用途就绪判定且维度取值本身不参与路由与计费），上游缺的由运营补齐维护（能力标签、窗口、档位、向量维度、价格）；服务端拥有渠道目录、上游同步快照（含重新同步差异）、业务覆盖层、价格版本与就绪状态。管理接口不受理 `level_map`、展示分组、排序与风险标记。
- **渠道**：`business_model_channel` 仅保留 `id/name/provider/custom_base_url/custom_protocol/api_key_cipher/model_catalog/status/last_probe_*/created_at/updated_at`。删除 `base_url/priority/weight/retry_policy/param_mapping`；预设渠道运行配置由适配器解析，自定义渠道使用统一默认重试与超时。渠道与供应商一对一：`provider` 加唯一键 `uq_model_channel_provider`，创建时校验（含自定义渠道供应商标识）。`model_catalog` 条目为 `{model_id, upstream_model_id, capabilities?}`，`model_id` 按 `{provider}/{upstream_model_id}` 生成。
- **模型覆盖**：`business_model_overlay` 仅保留 `model_id/is_available/default_level/display_name/updated_at`；`default_level` 为可空业务默认档（NULL＝不设默认档；取值平台五档含 `xhigh`，V21 起可空）；支持档位与预置默认档在同步快照（`thinking_levels/default_level`；支持档位的运营维护值在快照 `operator_overrides.thinking_levels`，预置默认档仅作推导兜底、不在快照层覆盖），不新增到覆盖层；模型用途、计价形态与向量维度规格以规范化模型描述（运营覆盖 > 供应商模型元数据登记 > unknown）为唯一真源，覆盖值存快照 `operator_overrides`（`model_purpose`/`billing_profile`/`embedding_dimension_options`/`embedding_dimension_default`/`embedding_dimensions`），不新增到覆盖层；上游同步快照 `embedding_dimensions` 仅作诊断保留，不进入目录与就绪判定；`display_name` 为可空运营显示名覆盖，空值按模型 ID 自动命名。默认窗口不落库，由客户端按模型上下文窗口（上游同步快照优先）计算 `default_window_tokens = min(200000, floor(context_size × 0.90))`（§9.4），服务端不下发该字段。展示分组与排序由系统计算。
- **套餐当前配置**：`business_plan` 直接保存商品要素与 `config_version`，状态仅 `active/disabled`，币种固定 `CNY`；`seat_count` 仅组织套餐允许非空且必须大于零。不同席位是不同套餐，下单不接收 `seats`。V6 增加生成列 `active_trial` 与唯一索引 `uq_plan_active_trial`，数据库强制同一时间最多一个在售体验套餐；激活第二个返回 409 `ORDER_INVALID_STATE`。
- **套餐快照**：下单、续费、升级与体验发放在同一事务内锁定当前配置并生成 `business_plan_snapshot`；快照保存内部稳定 `code`，V6 按 `plan_id` 回填当前套餐 `code` 后改为非空。订单、订阅与积分批次引用 `plan_snapshot_id`，非套餐来源批次该字段为空。快照创建后不可变，UPDATE/DELETE 由触发器拒绝，仓储只暴露插入与查询。
- **删除结构**：删除 `business_plan_version` 与 `business_plan_version_limit`；不保留旧字段兼容、旧接口回放、双写或历史迁移逻辑。
- **价格三层**：供应商原价（`business_provider_price_version`＋阶梯 `business_provider_price_tier`＋忙闲时段 `business_provider_price_time_band`，模型级、按 `rate_version` 版本化，真实币种与单位，四维三态，不记录来源）→ 模型系数（落 `business_model_price_version.coefficient`，模型级、必填、无缺省值、无全局默认）→ 平台价（`business_model_price_version` 四维平台价、思考模式输出价、最低计费与生效区间，按 原价 × 兑换比例 × 系数 推导（积分/百万 token）；兑换比例取平台级设置 `system_exchange_ratio` 并在发布时冻结进版本；比例变更即平台级重估：批量重发全部已有平台价版本的模型并重算 `credits_source='derived'` 的非体验套餐包含积分，手工覆盖的优惠套餐保留）。全平台只有供应商原价与平台价两套价格，不提供参考结构单价（客户端相对消耗参考为 ADR-030 展示派生值，非第三套价格，不入库于价格版本）；未补齐价格维度或未填系数的模型为告警态不可用。
- **迁移守卫**：V5 位于默认迁移目录，通过 Flyway placeholder `commercial_reset_authorized` 强制守卫；普通启动与普通迁移该值为 `false`，V5 必须报错退出且不清数据。仅专用 `cloud-commercial-reset` 命令在停机窗口、目标库与环境确认、备份与恢复方案齐备后允许授权执行；dev 库同时满足 `UWORK_DEV_DB_CONFIRM` 守卫。
- **清空范围**：模型渠道、覆盖、偏好、用户价格、分时价、供应商成本价、计费项、折扣与汇率；套餐、快照、订单、退款、发票、订阅、结算批次；积分批次、账本、计费主体缓存、用量；网关调用、模型诊断与 `system_reconcile_run`。组织策略旧模型白名单清空，成员额度行保留但 `used_credits` 清零。
- **保留范围**：账号、身份、登录会话、注册与账号治理数据；组织、成员、邀请、空间、组织策略与成员额度；设备与网关令牌；能力、专家与制品；系统配置、引导管理员与审计链。重置后账号余额、组织席位均为 0，净库不自动写入体验套餐。
- **未知支付回调**：重置前关闭所有未决支付单。未知但验签合法的回调只写审计/告警并返回成功 ack，不触发履约；非法签名仍拒绝。MySQL DDL 非事务化，执行与恢复步骤见 Task 14 runbook。

### 2.7.2 本地 `local_schema.sql`（SQLite 方言；platform.db 全量，install.db 裁剪规则见下）

本段为本地逻辑表完整 DDL。platform.db 创建全部表，其中 install/operation 仅写 account scope；install.db 仅提取 `business_capability_install`、`business_capability_install_operation` 及其 `uq_capability_active`、`uq_install_operation_active` 索引，且仅写 device scope；`business_capability_state` 只在 platform.db（启停为账号本机真源，不进 install.db 裁剪）。应用层按库校验 scope，禁止跨库外键；每个 SQLite 连接均须执行 `PRAGMA foreign_keys=ON`，包括 install.db 裁剪脚本的执行连接；官方 engine.db 不在本脚本中。

启动期结构保护：`init_databases` 完成新库初始化后必须调用 `assert_local_schema(account_dir)`，校验 `business_space.icon`、`business_space.color`、`business_space_session.title_source`、`business_space_session.workspace_id`、`business_pending_reply.round_kind`、`business_settle_outbox.round_kind`、`business_custom_model.purpose`、`business_custom_model.dimensions` 与 `business_capability_state` 表存在性（2026-12-08 启停真源改本地后新增；2026-12-12 增执行根键列；2026-12-23 增辅助轮标识列与自定义模型用途/向量维度列；2026-12-25 增 `business_space_kb` 与 `business_kb_doc_summary` 表存在性；2026-12-28 增 `business_session_branch` 与 `business_branch_inherited_round` 表存在性）。账号库缺表或缺少任一新列时抛出 `LocalSchemaError`，`code=LOCAL_SCHEMA_INCOMPATIBLE`，消息列出缺失项并要求备份后按 `local_schema.sql` 清库重建。该保护只明确失败，不自动补列、迁移、备份、移动或删除既有账号库；不保留 `user_version` 增量段或经批准的迁移路径；真实账号库处置须由用户单独授权。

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
  workspace_id TEXT NOT NULL,             -- 官方工作区实例身份（SessionConfig.workspace_id）；执行根按实例解析，团队内子 Agent 继承 Leader 的实例（§8.3，2026-12-12 修订）
  space_id TEXT NOT NULL REFERENCES business_space(id) ON DELETE CASCADE,
  execution_root TEXT NOT NULL,
  archived_at TEXT,                      -- 2026-11-07 设计轮增补（US-CLI-54，用户已确认）：归档软标记；置空即恢复
  title_source TEXT NOT NULL DEFAULT 'temp' CHECK (title_source IN ('temp','auto','manual')), -- 会话标题来源（2026-12 会话运行时整改，2026-12-07 裁定 13 修订）：temp=官方名仍占位（官方 naming.auto=True，投影显示临时标题），auto=官方命名已落地，manual=用户手动改名；temp→auto 由内核读路径更新，manual 不降级；官方 name 为唯一真源（§8.17.5）
  device_id TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE INDEX ix_space_session_space ON business_space_session (space_id);
CREATE UNIQUE INDEX uq_space_session_workspace ON business_space_session (workspace_id);

CREATE TABLE business_space_kb (          -- 空间↔知识库多对多绑定（§8.12／§8.19.2 保留件 8，2026-12-25）
  space_id TEXT NOT NULL REFERENCES business_space(id) ON DELETE CASCADE,
  kb_id TEXT NOT NULL,                    -- 官方知识库记录标识（engine.db，跨库不建外键）
  added_at TEXT NOT NULL,
  PRIMARY KEY (space_id, kb_id)
);
CREATE INDEX ix_space_kb_kb ON business_space_kb (kb_id);

CREATE TABLE business_kb_doc_summary (    -- 知识库文档摘要（§8.19.2 保留件 7，2026-12-25）
  kb_id TEXT NOT NULL,                    -- 官方知识库记录标识（engine.db，跨库不建外键）
  doc_id TEXT NOT NULL,                   -- 官方文档记录标识；文档重试后标识变更，旧行随旧文档删除
  summary TEXT NOT NULL,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY (kb_id, doc_id)
);

CREATE TABLE business_custom_model (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  provider TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol IN ('openai','anthropic','systemone')),
  base_url TEXT NOT NULL,
  upstream_model TEXT NOT NULL,
  context_size INTEGER NOT NULL CHECK (context_size >= 1024),
  supports_thinking INTEGER NOT NULL DEFAULT 0,
  purpose TEXT NOT NULL DEFAULT 'chat' CHECK (purpose IN ('chat','embedding','decision')), -- 用途维度（2026-12-23，ADR-034；2026-12 决策用途扩展）：chat=对话模型，embedding=向量模型（含本地档），decision=决策模型（协议仅 systemone）
  dimensions INTEGER CHECK (dimensions IS NULL OR dimensions > 0), -- 向量维度（2026-12-23，ADR-034）：向量用途本地档必填正整数，对话用途为 NULL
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
  origin TEXT NOT NULL CHECK (origin IN ('marketplace','organization','custom','plugin_component','migration')),
  origin_ref TEXT,
  scope TEXT NOT NULL CHECK (scope IN ('device','account')),
  status TEXT NOT NULL CHECK (status IN ('installed','broken','uninstalled')), -- 仅物理安装态
  directory TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL CHECK (length(archive_sha256)=64),
  references_json TEXT NOT NULL DEFAULT '[]', -- 完整引用来源：数组项 {kind: plugin|expert|direct, ref_id, account_id, compat_range}（§3.9）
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

CREATE TABLE business_capability_state (      -- 能力启停本机真源（§3.11.1，2026-12-08 用户裁定；每设备独立，无云端同步）
  capability_id TEXT PRIMARY KEY,             -- 账号库内唯一；账号隔离由库文件承担，设备级安装实体共享但状态按账号
  enabled INTEGER NOT NULL CHECK (enabled IN (0,1)), -- 1=启用（安装成功/首次发现幂等初始化）；0=用户显式停用
  source TEXT NOT NULL CHECK (source IN ('install_default','discovery_default','user')),
  updated_at TEXT NOT NULL
);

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
  status TEXT NOT NULL CHECK (status IN ('prepared','dispatching','accepted','unknown','failed')),
  session_id TEXT,                        -- 草稿建会话进度：官方 session_id（创建后立即持久化）
  agent_id TEXT,
  bind_status INTEGER,                    -- 空间绑定进度（§8.3）；空间解析/默认空间/设备身份已前置到会话创建之前，剩余 session_id 回填按确定性 workspace_id 幂等补齐（2026-12 会话运行时整改）
  queue_item_id TEXT,                     -- 官方 /chat/ queued 受理标识
  error_code TEXT,                        -- 失败/未知原因码；失活受理对账置 CHAT_DISPATCH_ORPHANED／CHAT_DISPATCH_SETUP_FAILED 并配套 status='failed'（§8.17.7）
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE INDEX ix_chat_dispatch_owner ON business_chat_dispatch (account_id, owner_type, owner_id, status, created_at);
-- 同 ID 同摘要幂等返回既有状态、异摘要拒绝（CHAT_DISPATCH_CONFLICT）；accepted 历史行不阻止新发送；
-- 仅 dispatching/unknown 的 edit_resend 阻止会话删除；unknown 只显式 reconcile（§8.14），不自动重发；
-- failed 为终态（失活受理对账落值：状态扫描＋读取路径），不阻塞新发送；派发不承载轮次 ID（2026-12 会话运行时整改）。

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
  worked_ms INTEGER NOT NULL DEFAULT 0,     -- 净执行时长累计毫秒（术语表 A.2.4，2026-12-01 五轮反馈登记）：挂起等待不计
  segment_started_at TEXT,                  -- 当前段起点墙钟（执行段内为段起点；段外挂起/终态为 NULL）
  monitor_json TEXT,                        -- 本轮监控证据快照（§8.16）；NULL=历史未记录
  close_intent TEXT,                        -- 统一封账（RoundCloseCoordinator）意图标记；batch unknown 不可达时保留
  close_finished_reason TEXT,
  started_at TEXT NOT NULL,
  committed_at TEXT,                        -- 财务封账完成时刻（settle outbox ack 后）
  terminal_at TEXT,                         -- 终态落定时刻
  owner_pid INTEGER,                        -- 轮次归属内核进程 pid（§11.8 恢复扫描跨进程防护）；NULL=未登记，恢复按可接管处理
  owner_epoch TEXT,                         -- 归属进程启动墙钟，鉴别 pid 复用；非本进程存活持有者的轮次不标 terminal
  round_kind TEXT NOT NULL DEFAULT 'chat' CHECK (round_kind IN ('chat','auxiliary')) -- 轮类型（§8.19.6）：chat=聊天轮（含官方内部唤醒/委派轮，默认），auxiliary=轮外辅助轮
);

CREATE TABLE business_settle_outbox (
  id TEXT PRIMARY KEY,
  reply_id TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','acked','dead')),
  attempt_count INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TEXT NOT NULL, created_at TEXT NOT NULL,
  round_kind TEXT NOT NULL DEFAULT 'chat' CHECK (round_kind IN ('chat','auxiliary'))
);

CREATE TABLE business_chat_attachment (   -- 附件元数据按 owner（draft/session）登记；引用式落点不复制文件（2026-11-29 聊天窗口重设计登记，§11.6）
  account_id TEXT NOT NULL,
  owner_type TEXT NOT NULL CHECK (owner_type IN ('draft','session')),
  owner_id TEXT NOT NULL,
  attachment_id TEXT PRIMARY KEY,
  registration_origin TEXT NOT NULL DEFAULT 'upload' CHECK (registration_origin IN ('upload','tool')), -- 登记来源，§8.16：upload=用户上传会话附件；tool=非上传本地引用（工具资源／工作区文件预览），不进本会话附件清单与活跃上限
  entry_kind TEXT NOT NULL DEFAULT 'file' CHECK (entry_kind IN ('file','directory')), -- 条目类型，§8.16；目录不作正文预览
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

CREATE TABLE business_session_branch (      -- 消息级分支来源与幂等（2026-12-28 登记，US-CLI-215，§8.14.1）
  branch_request_id TEXT PRIMARY KEY,       -- 分支请求幂等键（renderer 生成 UUID）
  account_id TEXT NOT NULL,
  source_session_id TEXT NOT NULL,
  source_agent_id TEXT NOT NULL,
  source_message_id TEXT NOT NULL,
  source_title TEXT NOT NULL,               -- 分支时刻源任务显示标题快照（源删除后回链仍可显示）
  target_session_id TEXT,                   -- 官方新会话 ID（创建后立即回填）
  target_agent_id TEXT,
  status TEXT NOT NULL CHECK (status IN ('preparing','created')),
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX uq_session_branch_target ON business_session_branch (target_session_id)
  WHERE target_session_id IS NOT NULL;
-- 幂等：同 branch_request_id 同来源同目标返回既有 created 新会话；异来源/异目标或仍 preparing 拒绝（CHAT_BRANCH_CONFLICT）；
-- 新会话创建失败清理本次行；分支来源回链读 target_session_id 对应行，不另建第二来源表。

CREATE TABLE business_branch_inherited_round ( -- 分支继承历史的只读终态证据（2026-12-28 登记，US-CLI-215，§8.14.1）
  session_id TEXT NOT NULL,
  message_id TEXT NOT NULL,                 -- 继承消息 ID（与源会话同 ID；本表按新会话隔离，不撞源轮表主键）
  terminal_at TEXT NOT NULL,                -- 来源轮终态时刻（原样继承）
  worked_ms INTEGER NOT NULL DEFAULT 0 CHECK (worked_ms >= 0), -- 来源轮净执行耗时（原样继承）
  created_at TEXT NOT NULL,
  PRIMARY KEY (session_id, message_id)
);
-- 只读继承结束时间与耗时；不复制任务监控、计费、结算与授权；快照/历史 rounds[] 合并投影并合成
-- run_state=terminal、monitor=null 的只读轮；同一 session_id+message_id 幂等覆盖。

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
  payload_json TEXT NOT NULL,             -- {model:{pref_version,value}}；capability 域随云端能力偏好退役移除（§3.11.1，2026-12-08）
  pref_version INTEGER NOT NULL,         -- 本地缓存修订号，不混作两个云端版本
  pending_write_json TEXT NOT NULL DEFAULT '{}', -- model 域存待覆盖值与本地写入 ID/时间；capability 域随云端能力偏好退役不再使用（§3.11.1，2026-12-08）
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
  -- 2026-12-30 定义域扩展（用户裁定四项全做，automation §10.2）：
  model_id TEXT,                         -- 空＝沿用账号当前默认模型
  expires_at TEXT,                       -- 到期日期（当天结束后失效，存次日 00:00 本地时区对应 UTC）；空＝不到期
  output_mode TEXT NOT NULL DEFAULT 'new_session' CHECK (output_mode IN ('new_session','merged')), -- 独立／合并任务输出
  merged_session_id TEXT,                -- 合并输出模式的任务会话（首次执行写入；改空间或改回独立清空）
  unattended INTEGER NOT NULL DEFAULT 1 CHECK (unattended IN (0,1)), -- 执行授权：1＝无人值守自动放行（dont_ask）；0＝沿用账号默认权限档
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

**`business_capability_state` 的隔离边界**：本表只表达**本机启停意图**；停用或卸载后下一轮是否可见、是否可调用，由自持技能目录的唯一有效集决定（§3.2.1），不依赖安装实体是否存在。本表不新增列、不新增状态值，卸载不删除既有停用行（保留停用意图），重装沿用上次显式选择。

**插件标准化登记（2026-12-28；§3.20）**：
- `business_capability_install` **删除 `links_json` 列**（无链接机器；本地 schema 唯一真源 `local_schema.sql` 同步删除，清库重建口径）；`references_json` 契约补全 `account_id`：每项 `{kind: plugin|expert|direct, ref_id, account_id, compat_range}`，`kind=plugin` 边由插件安装写入提取组件行，卸载按 `account_id` 释放，孤儿判定以 `origin=plugin_component`＋引用边为空＋未显式启用为准（§3.9）。
- **组件清单不设 DB 列**：由插件标准容器目录推导——`skills/<name>`（kind=skill）、`mcp.json` 每 server（kind=connector）、`com.uwork/{commands,agents,cli}`（S2a 已实施：kind∈command/agent/cli，path＝容器内相对路径，绑定身份 `(plugin_id, component_path)`，启停键 `plugin:<plugin_id>:<component_path>`，不共享提取；仅 skill/connector 铸造短 ID 并写引用边）；解析单源 `plugin_manifest.discover_components`（含 `{kind,name,version,path,compat_range}`，§3.20.1/§3.20.7）。插件相关字段：`plugin.json` 标准 1.1.0 闭包＋`extensions.com.uwork`；连接器 `connector.json` 的 `transport`（stdio/streamable-http/sse；`mcp_type=http` 显式声明且须与官方 URL 路径启发式一致，缺省归一化）与 `auth_type`（none/bearer/custom-header；显式优先，缺失由 `headers_key_refs` 推导：`Authorization`→bearer、其它头→custom-header、无→none；`mcp.json` 提取时由 `headers` 声明值推导且只存 key_ref，§3.2.2）；`cli.json`（S2a，§3.20.7）字段 `name/command/args/env/credentials`（`credentials` 为 `环境变量名→key_ref` 映射，`key_ref=uwork:cli:<plugin_name>:<KEY>`，零明文）；主进程 `<data_root>/managed-bin/` 为 CLI shim 注册表目录（`managed-bin.ts` 维护 shim＋`registry.json` 0600 快照，零凭证值；内核 `cli_runtime.py` 消费已启用 CLI 声明，凭证仅经 `/v1/cli-spawn-env` 启动器按需注入 CLI 自身进程，不写内核 env，§3.20.7）。
- `business_capability_state.capability_id` 可取值：能力短 ID（提取组件/独立能力）或插件绑定组件身份键 `plugin:<plugin_id>:<component_path>`（DEC-3，S2 写入；卸载插件清理该前缀行，提取组件行保留）。


**本地库 schema 唯一真源与清库重建口径（2026-12-07 会话运行时整改前置登记，取代全部历史迁移段）**：本地 schema 唯一真源＝本节的 `local_schema.sql`（与其运行期同源常量），不保留 `PRAGMA user_version` 增量段与任何历史升级函数（含 `_upgrade_pending_reply_v2`、`_upgrade_monitor_v3`、`_upgrade_attachment_v4`、`_upgrade_owner_v5`）。开发环境改表＝直接修改 `local_schema.sql` 并清库重建：停内核 → 账号库整目录备份并登记 SHA-256 → 移走旧库 → 重启按 `local_schema.sql` 新建；失败从备份完整恢复，不自动迁移、不增量补列、不保留旧字段读取路径。存量数据按计划 §6/§8 裁定 1 一次性清理（孤儿会话、prepared 残留派发行、历史失败轮次与无用会话一并删除）。产品未发布，不做旧库兼容。

## 2.8 第三方与官方表的豁免边界

| 对象 | 豁免内容 | 边界 |
|---|---|---|
| 官方组件表（engine 库；2.0.11 为 13 张，2.0.12 新增 `voice_profiles` 成 14 张） | 不改名、不改结构、不加前缀 | 平台只经官方接口读写；本地脚本不含；库文件名中性 `engine.db`。表数属版本相关事实，钉版升级须按官方 `app/storage/_sql/_tables.py` 重数，不沿用旧计数 |
| 模型网关 | 无第三方表（自研裁定） | — |
| `flyway_schema_history`（Flyway 迁移历史，2026-11-23 §2.7.1 改判登记） | 不改名、不改结构、不加前缀 | 由 Flyway 独占读写；与业务表同库；不计入 §2.6.1 的 49 张业务表，测试库表级重建随表一并 DROP 后重放迁移 |

## 2.9 演进策略与规约联动

- 开发期：云端改表=新增 `V{n}__x.sql` 迁移并重建库（§2.7.1；已应用迁移不修改，校验和即变更记录）；本地改表=改 `local_schema.sql`（SQLite）并清库重建（§2.7.2）。本地不保留 `user_version` 增量段与历史升级函数，不做旧库兼容；清库前整目录备份＋SHA-256 登记，失败从备份完整恢复（2026-12-07 会话运行时整改裁定）。
- 首个生产版本后（DECISION-28 已决）：初始化脚本冻结为「新建库专用」，演进走增量迁移链（每库一条，重启往返/幂等门禁=GUARDRAIL-10）——云端部分已随 2026-11-23 §2.7.1 改判提前落地为 Flyway 迁移链；本地在进入该阶段前维持「单脚本＋清库重建」。
- 初始化脚本验证：从本文 SQL 围栏提取 DDL，分别在 SQLite 内存库执行 platform.db 全量与 install.db 裁剪脚本，验证状态、唯一键、外键、事务回滚、`integrity_check` 和 `foreign_key_check`。内存验证不覆盖 WAL 持久性、磁盘 rename 崩溃恢复或调度器实现；实际结果随验证记录报告，不在设计正文维护检查项计数副本。
- 云端迁移链（MySQL 方言）以真库迁移冒烟为门禁：`CloudSchemaIT` 自净库重放 `V1`～`V3`，断言表集、`business_auth_session.channel` 列与首个运营账号种子行；MySQL 8 空库建表、主体/成员行锁与并发记账、支付回调、官方框架钩子及真实供应商用量均以集成测试实测为据，不把 SQLite 或公式检查当成这些机制已实测的证据。
- **忙闲时段价与原价承载**：供应商原价以 `business_provider_price_version` 版本行承载；上游返回的阶梯与忙闲时段价按 `business_provider_price_tier`（按单次请求输入长度分档）与 `business_provider_price_time_band`（时段＋星期，按北京时间 UTC+8 匹配；法定节假日按空闲未实现，另立事项）承载，平台价由同版本系数与兑换比例推导；不再另设按生效区间多行近似时段的成本表，也不再保留 multiplier/absolute 双模式的分时表。

## 2.10 验收判据

| 判据 | 方式 |
|---|---|
| 旧表映射覆盖率 100% | 对照取证清单脚本核对 |
| 建表脚本与关键约束可执行 | SQLite 两库执行、状态/唯一键/外键/回滚探针及完整性检查；MySQL 空库与并发事务须单独实测（边界见 §2.9） |
| 忙闲时段规则（REQ-BILLING-11） | 时段带发布重叠检测拦截（红验）；跨零点时段匹配用例（按北京时间 UTC+8，23:30 发起、00:10 返回的调用按各自时刻分价）；起止相同校验拒绝；法定节假日按空闲未实现（另立事项）；无命中回落标准价 |
| 全部业务表 business_/system_ 前缀；官方表经公开接口管理且在 engine.db | 扫描+diff+文件名断言 |
| ID 规范落进接口层 | short_id 正则进接口校验；生成函数单测覆盖格式与唯一性 |
| 底座不可见 | 数据根与库文件名扫描无技术底座名称 |
| 账本只追加 | UPDATE/DELETE 被 SIGNAL 触发器拦（MySQL 红验） |
| 审计链完整 | 端侧链断链注入用例被云端 ingest 校验拒绝（红验） |

---

