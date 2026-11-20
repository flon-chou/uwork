# 阶段 3 平台端管理能力验证报告（2026-11）

> 元信息：报告类型=verify ｜ 阶段=3（平台端管理能力）｜ 计划=[phase-3-platform-console-2026-11.md](../plans/phase-3-platform-console-2026-11.md) ｜ 落盘=2026-11-20（闲时无人值守执行）
> 基线：9051b59（Q-12/Q-13 裁定落盘后）；本阶段全部提交＝9051b59..HEAD（17 笔）。
> 裁定依据：计划「裁定记录（2026-11-20）」Q-1~Q-13 全部落盘后执行。

## 1. 工具链实测版本

| 工具 | 版本 |
|---|---|
| Java | OpenJDK 26.0.2.1（计划环境事实为 25 族；本机当前 26，server 已按此编译运行全绿） |
| Maven | 仓内 wrapper 族（mvn test 全绿） |
| MySQL（dev 容器 uwork-dev-mysql） | 8.4.13（13306→3306） |
| Node / pnpm | v25.5.0 / 10.32.1 |
| console 关键依赖 | react 19.3.1｜antd 6.7.1（Q-4）｜@tanstack/react-query 5.x｜react-router 8.5.1｜typescript 7.0.2｜vite 8.3.8｜vitest 4.1.12｜jsdom 26.1.0 |
| 内核 | AgentScope 2.0.12（钉版，未动） |

## 2. 逐任务状态

| 任务 | 状态 | 关键产出与证据 |
|---|---|---|
| T1 鉴权收口＋审计框架 | ✅ | `AdminAuthInterceptor`（/api/v1/admin/** 统一 operator 校验，403 `ADMIN_FORBIDDEN`＋denied 审计；401 沿用登录态语义）；`AuditQueryService/Controller`（白名单 12 列）；`AuditIngestionController`＋`AuditChainValidator`（断链整批拒 `AUDIT_CHAIN_BROKEN`＋告警审计）；`scripts/dev/operator.sh`；P-8 回归改造 8 个既有 IT＋L5CloudIT（见 §8 偏离 3）。IT：AdminGuardIT 6 例＋AuditIngestionIT 5 例 |
| T2 console 骨架＋登录 | ✅ | uwork-console/ 独立 pnpm 工程（53 文件）；http（RFC 9457 解析＋401 跳转）/session（operator 探测服务端为准）/ConfirmChange/SecretConfiguredTag/AdminLayout；护栏 node_modules/dist 排除接线＋红验（§4）；Makefile `console-check` 入 `check` 链 |
| T3 制品上架流水线 | ✅ | catalog 包：ArtifactStore（P-4 磁盘＋sha256）/ArtifactScanner（P-6 三防＋结构校验，如实「非内容级扫描」披露）/ArtifactSigner（P-5 Ed25519，dev 种子注入）；§3.17 五组管理端点＋三消费端点；下架保制品、回滚纯状态机。IT：CapabilityAdminIT 6＋CapabilityMarketIT 3 |
| T4 console 目录管理页 | ✅ | CapabilitiesPage/VersionUploadWizard/VersionActions；三分类文案映射、发布/下架/回滚二次确认（含「不删除制品」）、同版本冲突呈现 |
| T5 专家发布后端＋五接口 | ✅ | expert 包：管理面 4 端点＋消费五接口（detail 鉴权＋no-store＋ETag 304＋频控 `EXPERT_RATE_LIMITED`）；A 级白名单断言（人设仅 detail）；version-check CONFLICT。IT：ExpertAdminIT 4＋ExpertApiIT 6 |
| T6 console 专家管理页 | ✅ | 分页签编辑器（人设/绑定/权限/授权要求/团队）＋版本 diff＋发布确认（人设内存态下发说明）；§4.8 三禁语断言（「绝对安全/无法提取/加密不可破解」零出现） |
| T7 模型配置面四页＋upcoming | ✅ | Channels/Overlay/Prices/TimeBands 四页（密钥仅「已配置」红线、合并口径提示、跨零点渲染、二选一校验、重叠呈现、精算预览＝§5.10 算例 1 同值 82.25）；server：pricing `upcoming` 字段（Q-8）＋`GET/PUT /api/v1/admin/pricing-config`（Q-13）。IT：PricingPublicIT 增 2 例（共 5） |
| T8 套餐与体验套餐后端 | ✅ | plan 包：管理面＋`GET /api/v1/public/plans`＋`trial-metrics`；`PLAN_VERSION_IMMUTABLE` 红验；TrialGrantService（注册同事务发放，幂等键 `trial:account_id`，种子版本行承载 DECISION-29 值）；RulesResolver 并入套餐限额（`allowed_model:<id>` 键承载模型集——见 §8 偏离 5）；cloud_schema.sql 尾部种子（draft 起——见 §9）。IT：PlanAdminIT 3＋PublicPlansIT 1＋TrialGrantIT 3；`make e2e-l1` 回归绿 |
| T9 console 套餐面 | ✅ | PlansPage（全要素表单＋限额键值编辑）/PlanVersionDiff/TrialPlanPage（发放水位） |
| T10 登录配置管理面 | ✅ | 九项版本化写入（§7.2.1 键名真源）；常量项置关拒 `AUTH_CONSTANT_REQUIRED`＋REQUIRES_NEW denied 审计；impact-preview（GET＋待发布配置体，§7.2.2 登记方法位）；强制下线 policy_version+1（P-10）。IT：AuthConfigAdminIT 4 |
| T11 邮件配置管理面 | ✅ | system_email_config 版本化行（Q-5 表已在案）；MailConfigService 动态装配（未配置回落 dev 投递器；变更立即切通道）；凭证信封加密（复用 ChannelKeyCipher）永不回显；测试发送＋失败 `EMAIL_SEND_FAILED`＋审计。IT：MailConfigIT 4 |
| T12 旧定义转换导入 | ✅ | LegacyDefinitionConverter（取证＝旧仓 agentcore DigitalEmployee 导出结构：identity 分节→persona、skills/tools→bindings、scope=team→team_config；sopFlows/knowledgeBases/agentTasks/triggers/executionKernel/memoryConfig 按缺件标记不臆造）；import-preview/import 两端点；缺件不阻塞。IT：ExpertImportIT 3（脱敏样例落 test/resources/legacy/） |
| T13 组织迁入工具 | ⚠️ 部分 | 看板三列差异/重发 ≤3（审计计数承载——见 §8 偏离 6）/标记完成/越权 403 已落（OrgMigrationIT 5 例）＋console 看板页；**建组织引导、组织套餐/席位开通、CSV 批量邀请与端到端联调随阶段 4 组织域补验（Q-7 裁定；未自行实现组织域半边）** |
| T14 双产品线边界 | ✅ | DualProductLineIT 3 例不存在性负例（定时任务唯一面/唯一数据源/路由⊆已登记端点全集 69 项）；runbook 落 docs/runbooks/dual-product-line.md＋README 导航；红验证据见 §4 |
| T15 对账管理面＋调度 | ✅ | ReconcileQueryService（三口径＋reply_id 三源串联）＋ReconcileAdminController（§5.5.3 六端点）＋AdjustmentService（Q-6：compensation 批次＋adjust 流水，仅正向 `ADJUSTMENT_INVALID`）；P-13 调度补装（@EnableScheduling＋每日 02:30/每小时 :10 UTC cron，存在性断言）。IT：ReconcileAdminIT 5 |
| T16 验收门＋报告 | ✅ | L7PricingIT 3＋AdminPermissionIT 3（Q-10 三点）；`make e2e-l7` 新门；五门全绿（§5）；本报告 |

## 3. 关键链路证据摘录（命令＋结果）

- `make check` → EXIT=0：guardrails 三项通过＋kernel 70 例＋kernel lint＋client typecheck＋**console 49 例**＋server 单测 31 例。
- `make e2e-l1` → EXIT=0（L1FirstHalfIT＋内核 e2e 2 例——注册发放挂点不破坏 L1 前半）。
- `make e2e-l5` → EXIT=0（L5CloudIT/ConcurrencyIT/BillingAcceptanceIT）。
- `make e2e-l7` → EXIT=0（L7PricingIT 3＋AdminPermissionIT 3）。
- `make poc-gateway` → EXIT=0（5 passed, 48 skipped——skip 为真实上游密钥缺失置顶项，先例同阶段 2）。
- 全量 IT：`mvn test -Dtest='*IT' -Dgroups=it -Dsurefire.exclude.it=` → **173 例全绿**。
- console：`pnpm typecheck && pnpm test && pnpm build` → 49 例＋构建过（chunk 警告无碍）。

## 4. 红验证据（架构 §13.7：与自动化分别呈现）

1. **T2 护栏红验**：console 落 pnpm install 后、改造前 `terms.py` 扫 uwork-console/node_modules＋dist 命中第三方内容（de_DE 等被 `\bDE\b` 误报）且耗时 35.4s；排除规则（node_modules/dist/.pnpm/coverage）落地后全绿 0.97s；uwork-console/src 内植入违规样本（含禁用词）仍命中（EXIT=1）后移除复绿。
2. **T14 不存在性红验**：临时注入 `RedOnlyMigrationConfig`（自动迁移 @Scheduled＋legacyOldProductDataSource 第二数据源）→ `DualProductLineIT` 2 例变红（`[自动迁移/未登记定时任务] Expecting empty but was: [".migrateOldProductData"]`；数据源键含 legacy）→ 移除后 3 例复绿。
3. **账本触发器**（阶段 2 既有红验复验）：ReconcileAdminIT 内 UPDATE/DELETE `business_credit_ledger_entry` 均抛 DataAccessException（append-only 触发器拦截）。

## 5. 验收门对照（总纲阶段 3 行）

| 门 | 结果 | 证据 |
|---|---|---|
| L7 后端半边（Q-3） | ✅ | L7PricingIT：发布 v2→pricing/models 同源同值（rate_version＋四维逐字段相等）→旧轮 v1 快照不变、新预检轮取 v2（不追溯）→分时新轮生效旧轮不变→重叠发布 400 拦截→upcoming 公告（Q-8） |
| 运营权限负例（Q-10） | ✅ | AdminPermissionIT：①45 个 admin 端点采样，普通态 403/无凭证与无效令牌 401（multipart 端点走 multipart 构造器）；②组织查询按 organization_id 作用域（迁入看板无跨组织成员数据面）；③审计/对账响应 doesNotContain prompt/session_body/file_body/persona |
| US-PLT P0 16 条 GWT | ✅（2 项延后） | 见 §6 逐条归集 |
| make check 全绿（含 console） | ✅ | §3 |

## 6. US-PLT P0 16 条 GWT 归集（除 Q-12/Q-7 延后项外逐条）

| US | 判据落点（GWT 摘要） | 证据指针 |
|---|---|---|
| 01 管理端鉴权与审计 | 非 operator 拒；变更二次确认＋操作人/对象/前后值入库；审计元数据级；哈希链断链拒＋告警 | AdminGuardIT/AdminPermissionIT；AdminAuditWriter before/after；AuditIngestionIT；console ConfirmChange 全站 |
| 02 制品上架 | 上传→解析→扫描→草稿→发布；同版本拒；发布记录含 sha256/签名/扫描结论；三分类报错 | CapabilityAdminIT.journeyA/parsingThreeCategoryErrors/duplicateVersionUploadAndRepublishAreRejected |
| 03 下架与回滚 | 下架新装不可用；回滚上一已发布版本；不删除制品 | CapabilityAdminIT.retireHidesFromMarketButKeepsArchiveFile/rollbackToPreviousPublishedVersionKeepsContent（P-11 纯状态机） |
| 04 专家定义发布 | 五字段版本化 uq 不可变；五接口同步；人设 detail 鉴权＋no-store＋频控＋304；A 级不下发；`EXPERT_NOT_PURCHASEABLE` 契约位（Q-11：未发布→NOT_FOUND 负例替代） | ExpertAdminIT/ExpertApiIT（responseWhitelistExcludesPersonaOutsideDetail 等） |
| 05 渠道管理 | 密钥信封不回显；param_mapping 白名单；model_catalog；探活不发用户流量 | ChannelAdminIT（阶段 2）＋ChannelsPage 密钥红线组件测试＋probe 文案 |
| 06 能力与默认档 | 四类覆盖；合并口径（能力官方卡/商业云端） | OverlayAdminIT（阶段 2）＋OverlayPage 合并口径提示测试 |
| 07 价格与倍率 | 四维＋倍率物化＋生效预览＋公告（管理端可配） | L7PricingIT＋PricesPage 精算同值测试＋PricingPublicIT.pricingConfigIsOperatorOnlyAndUpdateAudited（Q-13） |
| 08 分时计价 | 跨零点；二选一；重叠服务端拦截；结算按时刻 | TimeBandAdminIT/BillingAcceptanceIT（阶段 2）＋L7PricingIT.timeBandPublish＋TimeBandsPage 组件测试 |
| 09 套餐配置 | 全要素＋限额字段化；状态流转；已售不可改（PLAN_VERSION_IMMUTABLE） | PlanAdminIT.versionFullElementsAndLimitRows/publishedVersionModificationRejected |
| 10 体验套餐 | 配置驱动；注册自动发放一次；DECISION-29 种子承载；水位 | TrialGrantIT.registrationGrantsTrialOnceWithSeedValues/noPublishedTrialVersionMeansNoGrant＋trial-metrics |
| 11 登录配置 | 九项；常量拒；影响预览；≤60s 生效；会话默认保留 | AuthConfigAdminIT 4 例（ETag 变化＋轮询生效＋强制下线 401） |
| 12 组织迁入 | 手册流程；重发 ≤3；不迁旧数据 | OrgMigrationIT（**GWT 验收随阶段 4 组织域联调补验——Q-7**） |
| 13 旧定义导入 | 三要素映射；缺件不阻塞；导入→发布→市场可见；审计 | ExpertImportIT.legacySampleMapsThreeElementsAndMarksMissing/importCreatesDraftAndPublishesToMarketWithAudit |
| 14 双产品线 | 不存在性验证＋runbook | DualProductLineIT＋docs/runbooks/dual-product-line.md |
| 16 计费对账 | 三口径自动运行（P-13 补装）＋差异告警暂停；adjust 仅正向；触发器；恢复语义；**每月口径随阶段 4 支付订单面补验（Q-12）** | ReconcileAdminIT＋MeteringIT（阶段 2 冻结/恢复复验） |
| 17 参数不生效率聚合 | 归阶段 5（客户端上报） | 计划范围外登记 |

## 7. 内核产品层行数台账（预算上限 3500 行）

`uwork-client/backend/uwork_kernel` 产品层＝**442 行，零增量**（阶段 2 基线不变；本阶段全部产出在 uwork-server/ 与 uwork-console/）。内核测试 70 例＋lint 全绿（make check 内含）。唯一内核侧改动＝`tests/poc/conftest.py`（测试设施，非产品层）：admin 面播种改走 operator Bearer（P-2 收口的 PoC 侧回归）。

## 8. 偏离登记（与计划/登记的差别及处置）

1. **P-8 影响面遗漏 L5CloudIT**：计划裁定「L5CloudIT 直插 JDBC 播种、无需改造」，实测其经 `GatewayProvision.seedChannel` POST admin/channels（HTTP 直调）——已随 T1 一并改造（播种 operator）；属计划审核轮事实误记，处置=按实际影响面修复。
2. **提交作用域写法**：计划建议 `feat(server,console)` 与 GUARDRAIL-01 钩子 scope 字符集 `[a-z0-9/-]+` 不符（逗号被拒）——改用 `feat(server/console)`（3 笔双端提交同此）。
3. **impact-preview 方法体**：§7.2.2 登记为 GET；GET 携带待发布配置体实现（Spring 支持），保持登记方法位不另造 POST。
4. **邮件配置无 GET 端点**：§7.13 只登记 PUT＋test——console 摘要由 PUT 响应承载；会话初始无摘要可载入（如实局限，见 §9）。
5. **套餐模型集承载**：`business_plan_version_limit.limit_value` 为 DECIMAL，无法承载 JSON 模型列表——模型集以「每模型一行 `allowed_model:<model_id>`」键值承载（字段化限额的自然集合形态），求值链并入 `RulesResolver`（rules_version=2）；如需单行 JSON 载体须先在 §2.7.1 登记。
6. **迁入重发计数载体**：邀请表无重发列（DDL 冻结）——以 `system_audit_event` 的 `admin.org-migration.resent` 行计数（审计即操作日志）；如需专用列须先登记。
7. **专家同版本重复发布错误码**：§4.9 未登记专属码——按 400（IllegalArgumentException，无码）拒绝，uq_expert_version 兜底；未另造码。
8. **`pricing.announce_lead_days` 持久化**：Q-13 端点已实现，值存内存运行时（`PricingAnnounceConfig`，PUT 即时生效＋审计）——**重启回落部署默认值 7 天**；持久化配置表载体未在 §2.7.1 登记，待登记后切换（等用户终裁）。
9. **AGENTS.md console 节命令速查未回写**：计划 T2 列明随任务提交，但本次任务授权面明示不修改 AGENTS.md——留待用户终裁后补（命令以 Makefile 为真源：`make console-check`）。
10. **DualProductLineIT 白名单补录既有端点**：反向断言首次运行逮到 5 个漏列/基建端点（`/error`、`/healthz`、`POST time-bands`〔§6.9 已登记、白名单编录遗漏〕、`password/reset/confirm`、`auth/refresh`〔阶段 1/2 既有〕）——已补入白名单并注明出处。

## 9. 已知局限

1. **LedgerIT 并发用例单跑可复现死锁（既有）**：`并发同主体扣减不超扣不为负` 在**单独运行** LedgerIT 时稳定死锁（INSERT IGNORE 并发首触同一主体的间隙锁互撞；干净基线 9051b59+T1/T2 同样复现=非本阶段引入）；**全量组合运行通过**（173 例全绿）。产品修复（LedgerService 主体确保行加死锁重试或改写）属阶段 2 资产改动，不在授权面——登记待后续维护轮处置。
2. **dev 库容器重建后的装载口径**：mysql:8 默认开 binlog，非 SUPER 用户装触发器被拒——`scripts/dev/mysql.sh` 已改 root 装载（本轮重建容器时实测修复；PoC 500 的根因）。
3. **console 测试拆除期误报豁免**：react-dom 调度器在模块加载期捕获原生 setImmediate，文件级 jsdom 拆除后残留回调报「window is not defined」——49 例全绿下的拆除期噪音；forks 池与 afterEach 排空均无法消除，按 vitest 官方 `dangerouslyIgnoreUnhandledErrors: true` 豁免并在此登记。
4. **审计哈希链公式**：`entry_hash = SHA-256(prev_hash + \u001f + action + \u001f + occurred_at + \u001f + canonical_json(metadata))`（键排序紧凑序列化）为本阶段值级实现口径——阶段 5 内核上送侧须按同公式实现（设计未登记公式细节，建议届时随实现回写登记）。
5. **trial 种子初始状态 draft**：DECISION-29 数值承载于种子版本行；启用发放须运营经管理面发布（配置驱动；避免 IT 环境注册即发放扰动静默断言）。上线时由运营执行一次发布即可。
6. **邮件摘要无 GET**：见 §8-4。
7. **环境 Java 版本漂移**：本机 26.0.2.1（计划环境事实记 25 族）；全绿但与登记口径有别，如实登记。

## 10. 延后项清单

| 项 | 依据 | 补验时点 |
|---|---|---|
| T13 Step 3 组织迁入端到端联调（真实建组织→CSV→邮件邀请→接受→看板收敛 GWT）＋建组织引导/席位开通/CSV 批量邀请界面 | Q-7（组织域阶段 4 未就绪；未自行实现组织域半边） | 阶段 4 组织域联调 |
| US-PLT-12 全部 GWT 判据 | 同上（看板/重发/完成的后端半边已以直插行驱动验证） | 阶段 4 |
| US-PLT-16 每月口径（订单收入/用户实扣/上游成本/平台承担尾差分列核算毛利） | Q-12（依赖阶段 4/5 支付订单面与上游账单） | 阶段 4 支付订单面闭合后 |
| AGENTS.md console 节命令速查回写 | 任务授权面排除 | 用户终裁 |
| `pricing.announce_lead_days` 持久化载体 | §8-8 | §2.7.1 登记配置表后 |
| 「三处展示同源」UI 收口（US-CLI-45 主责端）、公告条/通知 UI、存量引导 UI 打磨 | Q-3（接口半边已交付：upcoming 数据＋公开配置） | 阶段 5 |
| AUTH_METHOD_DISABLED 逐端点强制负例（手机号/微信 P1 通道） | 计划 T10 注记（结构性不可测；注册侧 REGISTRATION_CLOSED 与常量拒绝已在案） | P1 通道落地 |
| US-PLT-15/17/18（P1/P0 归阶段 5） | 计划范围外 | 各归属阶段 |

## 11. 用户自测清单（闲时不可执行项——人工走查）

1. **console 金路径（`cd uwork-console && pnpm dev`，server 另起 dev profile；`bash scripts/dev/operator.sh promote <email>` 提升 operator）**：
   - 登录：operator 成功进入；非 operator 登录被拒（服务端 403 提示）；退出登录。
   - 目录：上传合法 zip→解析扫描→发布→市场可见；构造缺清单/含链接 zip 观察三分类文案；同版本重复发布观察 409 呈现；下架/回滚二次确认弹层（diff＋影响面）。
   - 专家：分页签编辑→新版本→版本 diff→发布确认（人设内存态下发说明）；下架。
   - 模型四页：渠道新建/编辑（密钥只显「已配置」）、探活结果与最近时间；覆盖配置；价格发布（倍率预览＋精算预览 82.25 基准）＋公告提前天数；分时编辑器（跨零点、二选一、重叠报错呈现）。
   - 套餐：建套餐→建版本（限额行）→发布/退役；体验套餐页水位。
   - 登录配置：关微信登录→影响预览（N 账号）→二次确认→公开面 ≤60s 生效；尝试关常量项观察拒绝。
   - 邮件配置：保存（凭证不回显）→测试发送回显；未配置时 dev 兜底投递。
   - 迁移：旧定义 JSON 导入→预览（缺件标记）→导入草稿→专家页发布；组织迁入看板（输入既有组织 ID）。
   - 对账看板：三口径页签＋reply_id 下钻 JSON＋frozen 恢复/正向调整。
2. **浏览器走查口径**：以上与自动化组件测试分别呈现、互不替代（架构 §13.7）。
3. `pnpm smoke:kernel` 与 GUI 冒烟未在闲时执行（任务剔除项）。

## 12. 复审备注

- 本报告由闲时无人值守执行生成；全部门禁命令可按 §3 复跑。
- 计划复选框已随任务勾选（T13 Step 3 与延后项保留未勾并附延后注记）。
