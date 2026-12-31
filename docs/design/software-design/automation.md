# 10. 自动任务（US-CLI-65，P1；2026-11-07 设计轮增补）

> 元信息：角色=域设计·自动任务（定义/触发/执行/报告全链）｜状态=设计轮增补（2026-11-07；完整 DDL 见 §2.7.2，含持久化对账水位与触发幂等约束；已裁值承接 audit-prd-2026-11 §9 队列 #7：每用户 64 上限、错过不自动补跑+手动补跑）；2026-12-30 Phase 0 裁定：调度层与执行会话层分离，uwork 自持 APScheduler 调度薄编排＋发送链新建会话，官方 SchedulerManager 不承载触发；2026-12-30 定义域与页面扩展（用户裁定四项全做）：新增模型设置、设置到期日期、任务输出方式（独立／合并）、执行授权与「保持本机唤醒」设备开关，本地表增列见 §2.7.2；界面统一称「定时任务」｜更新=2026-12-30
> 上游：US-CLI-65｜关联：§8.3/§8.4（执行根与无人值守收缩）、§8.6（草稿会话绑定）、§5.6（三层拦截与优雅收尾）、§11.4/§11.5（通知/防休眠）、architecture §7（OFFICIAL-20 仅作官方触发路径对照，不承载调度）、ADR-015

## 10.1 形态与分层（A-1 检验）

- **调度与会话分层（2026-12-30 用户裁定，Phase 0 实测＋QwenPaw／官方示例对照）**：
  - **调度层＝uwork 自持**：使用 agentscope 已依赖的 APScheduler 库计算应触发点（`CronTrigger`/`DateTrigger`/`IntervalTrigger`，不自研 cron 解析）；计时作业只作到点信号，触发登记、发生状态机、水位对账、空间执行锁、补跑与报告编排全部在 `uwork_kernel/automation/` 薄编排层（SELFBUILD-10），以 `business_automation_task_definition/occurrence` 两张本地表为唯一真源。该分层对齐 QwenPaw 的 CronManager（调度层）＋会话执行层分离做法，不自建执行引擎。
  - **官方 SchedulerManager 关闭**：装配 `create_app(enable_scheduler=False)` 关闭官方计时器（不注册作业、不 reconcile）；官方四个调度工具（`schedule_tools` 工具组）经官方 `custom_agent_cls` 公开接缝（`TracedAgent` 构造前过滤 `toolkit.tool_groups`）不进入 Agent 工具面；官方 `/schedule` 路由不对产品面开放（装配层 ASGI 中间件对 `/schedule` 前缀返回 404）。目的＝杜绝 Agent 或旁路绕过 `business_automation_task_definition` 建出无 occurrence、无报告的定时任务；不导入 `agentscope.*._*` 私有模块、不 monkeypatch（GUARDRAIL-14）。
  - **执行层＝官方会话＋uwork 发送链**：默认每次发生新建**独立会话**，`output_mode=merged` 时同一任务所有发生写入同一「任务会话」（2026-12-30 用户裁定新增，§10.4）。经 `ChatSendService` 草稿路径（`draft_workspace_id` 产品工作区实例 `uwdraft_` 前缀）完成空间/执行根/设备预检并落 `business_space_session`，创建官方会话并冻结 execution_root，随后按常规发送链执行；复用官方会话、模型、中间件、事件流、结算与权限引擎（§5.5.2／§8.3／§8.6），不新建执行引擎。
- 离线不执行（REQ-QUALITY-03）：内核未运行即无触发、无云端推送唤醒；错过触发走 §10.6 对账。设备开关「保持本机唤醒」（§11.5/§11.18.1）开启时主进程持 `powerSaveBlocker` 阻止系统自动休眠，减少错过计划。
- 界面统一称「定时任务」（术语表 A.2.4；文档与代码实体仍为自动任务 `automated_task`）。

## 10.2 定义模型（business_automation_task_definition）

- 完整 DDL 见 §2.7.2（2026-12-30 修订：增列 `model_id`、`expires_at`、`output_mode`、`merged_session_id`、`unattended` 五列，`local_schema.sql` 与 `assert_local_schema` 同步；本地库无自动迁移，既有账号库按「备份后清库重建」处置）：定义持久化 revision、schedule_effective_at、reconciled_through_at、next_due_at、once_consumed_at 与 deleted_at；不仅保存调度表达式。watermark 表示该 revision 已完整登记 occurrence 或合并 missed 的区间，不代表执行已成功。occurrence 保存 definition_revision、trigger_key、definition_snapshot_json、missed 区间/数量与执行时间，历史不因改定义或墓碑删除丢失。
- `schedule_json` 三型（触发模型复用旧仓三型概念，不复用旧表）：

```
{"type":"once","at":"<ISO8601>"}                            # 单次
{"type":"interval","every_seconds":<n>}                     # 间隔（n ≥ 600【示例下限，值级遗留】）
{"type":"calendar","cron":"<5 字段表达式>","timezone":"<IANA>"}   # 日历
```

- 时区与时间：calendar 必带 IANA `timezone`；创建/编辑时缺省时区由内核按本机系统时区补齐（不要求用户或模型提供）；once 的 `at` 为带偏移的 ISO8601，内核规范化为 UTC 存储与比较；日历/单次落库与水位比较统一 UTC，界面按本机本地时间显示。
- **计划人读回显（`schedule_text`，界面唯一显示来源，不显示表达式/字段名）**：once→「YYYY年M月D日 HH:mm（仅一次）」；interval→按 `every_seconds` 折算「每隔 N 分钟／每隔 N 小时／每隔 N 天」（能整除为整小时/整天用大单位，否则分钟）；calendar→按 5 字段 cron 的常见形态回显「每天 HH:mm／工作日 HH:mm／每周X HH:mm／每月D日 HH:mm」，其余按字段人读组合。界面计划选择器只提供「每天／工作日／每周某天／每月某日／每隔 N 小时／指定日期时间」＋时间选择，保存时映射三型（每日/工作日/每周/每月→calendar；每隔 N 小时→interval，N×3600 秒；指定日期时间→once）。
- **模型设置 `model_id`**：空＝沿用账号当前默认模型（与新建任务草稿同一解析规则）；非空须为可用模型目录中的 `model_id`，不存在或不可用拒绝 `AUTOMATION_MODEL_INVALID`（422）。执行时解析失败显式落 failed（§10.4）。
- **设置到期日期 `expires_at`**：可空（不到期）。界面按本地日期选择，语义为「当天结束后失效」：存该日本地次日 00:00 换算的 UTC 时刻；早于当前时刻拒绝 `AUTOMATION_TASK_INVALID`（422）。到期后不再创建任何 scheduled 或 missed 发生，任务显示「已到期」（不属状态机五态）；改到未来即恢复。
- **任务输出方式 `output_mode`**：`new_session`（默认，独立任务输出，每次发生新建独立会话）／`merged`（合并任务输出，同一任务的所有发生写入同一任务会话 `merged_session_id`，首次执行时创建，会话标题取任务名）；改 `space_id` 或改回 `new_session` 时清空 `merged_session_id`，下次执行按新口径重建。
- **执行授权 `unattended`**：1（默认，无人值守运行：会话权限档落 `dont_ask`，自动放行工作目录内写入，工作目录收缩到该会话已冻结的执行根）；0 沿用账号当前默认权限档（与常规新建会话同一解析）。
- **保持本机唤醒（设备开关，非任务字段）**：`settings.device.json` 键 `automation.keep_awake`（默认 true，§11.18.1）；开启时主进程持 `powerSaveBlocker`（`prevent-app-suspension`）阻止系统自动休眠，关闭或退出即释放。
- **每用户上限 64**（已裁 2026-11-06）：每账号**非墓碑**定义数（含停用）≤ 64，超出拒绝 `AUTOMATION_TASK_LIMIT_REACHED`（422）。
- 工作目录=绑定空间执行根（§8.3 主文件夹解析）；`space_id` 必须为当前账号存在且未删除的空间（缺失/不可用拒绝 `AUTOMATION_SPACE_REQUIRED`，422）；`prompt` 为任务指令正文，仅本地存储，不入审计、通知与日志（REQ-QUALITY-04）；名称（1–80 字）与指令（1–8000 字）为空或超限拒绝 `AUTOMATION_TASK_INVALID`（422）。
- **创建来源 `source`**（`blank`＝空白创建／`template`＝从模板创建／`conversation`＝在会话中创建）：仅作为创建请求与审计事件的来源标注（不入定义表、不改变任务语义），三条创建路径最终都调同一创建服务；模板路径由客户端取内置模板预填后提交同等字段，创建后与模板无关联、不持久化模板 ID。
- **自动任务域错误码（本节统一登记）**：`AUTOMATION_TASK_LIMIT_REACHED`（422，非墓碑定义数超 64）、`AUTOMATION_TASK_INVALID`（422，名称/指令为空、删除未带二次确认等字段校验失败）、`AUTOMATION_SCHEDULE_INVALID`（422，三型计划结构/值域非法、timezone 非法或 cron 非 5 字段）、`AUTOMATION_SPACE_REQUIRED`（422，空间缺失、不存在、非当前账号或已删除）、`AUTOMATION_TASK_NOT_FOUND`（404，任务或执行记录不存在）、`AUTOMATION_RERUN_CONFLICT`（409，补跑幂等键被异任务/异执行记录占用，或目标执行记录不是 missed）、`AUTOMATION_MODEL_INVALID`（422，模型不存在或不可用）。错误语义沿用 problem-detail 口径（稳定 `code`＋中文 `message`，成功响应直接返回资源 JSON、无 `{code,message,data}` 包装）；内核端点沿用既有 `HTTPException(detail={code,message,...})` 形制（与 §8.2/§8.13 内核端点一致）。

## 10.3 发生状态机（business_automation_task_occurrence）

| 状态 | 迁移 | 触发 |
|---|---|---|
| pending | 创建 | 调度层到点（`planned_at`=应触发时刻）或手动补跑（`planned_at`=now） |
| running | pending→running | 获得空间执行锁且轮前预检通过 |
| done | running→done | 已执行结束，耗尽时仅当前单次模型收尾后 report 标 partial_due_to_credit，不再生成总结调用 |
| failed | pending→failed / running→failed | 排队后预检拒绝可直接 failed；执行异常/重启中断显式记录原因 |
| missed | 对账直接创建 | 从定义与水位发现从未产生 occurrence 的应触发点并合并登记；不是把正常 pending 排队改为 missed |

- 不变量：终态（done/failed/missed）不可再迁移；**补跑=新建 occurrence**（不复活终态行），report 关联原 missed 行。
- **删除任务=墓碑化**（`deleted_at` 置位+二次确认，列表默认隐藏；历史 occurrence 全保留可查——任务面板按墓碑定义名归档展示）；64 上限按非墓碑数计。
- **到期**：`now ≥ expires_at` 后不再创建 scheduled/missed 发生（对账窗口截断到该时刻，§10.6），任务显示「已到期」；不改既有 occurrence 行状态。
- **并发约束**：顶层执行不设并发上限（US-ENT-10，2026-12-28 移除并发上限，自动任务不因并发名额被拒绝）；**空间执行锁**——同一空间同时至多一个自动任务运行，后到者保持 pending 排队（调度层按 `planned_at` 顺序从 pending 队列取件并获取进程内空间锁；锁释放后依次启动；报告记录排队时长）。

## 10.4 执行会话生命周期

```
调度层到点（planned_at）
  → 同事务核验定义 revision/启用状态/到期并写 occurrence(pending)（§10.6）
  → 空间执行锁（同空间占用则保持 pending 排队等待）
  → 轮前预检（§5.6；计费主体按绑定空间归属解析，带 membership_version 与组织状态校验 §7.11）
  → 发送链创建独立会话：ChatSendService 草稿路径落 space_id/设备/execution_root 快照，专家/模型按当前偏好与本机能力启停状态装配
  → 无人值守权限：会话权限档落 dont_ask（直接经官方会话接口写入；界面三档白名单不放行 dont_ask，不走发送载荷）＋
    SpacePolicyMiddleware 在 DONT_ASK 下把工作目录收缩为仅该会话已冻结的执行根（§8.4 已裁口径；
    界面文案遵守措辞禁令：写「自动放行工作目录内写入」，不得称「只读/安全」）；`unattended=0` 时改落账号当前默认权限档（与常规新建会话同一解析，不写 dont_ask）
  → 发送任务指令并执行（事件流/工具调用/结算与常规会话同一链路；US-CLI-58 防休眠引用计数 +1）
  → 完成：occurrence→done + report_json（§10.7）+ 完成通知（US-CLI-57）+ 计数−1 + 释放锁
  → 失败：occurrence→failed（failure_reason 显式）+ 失败通知
  → 预检拒绝：直接 failed（BILLING_INSUFFICIENT_CREDIT / BILLING_QUOTA_EXCEEDED；不静默、不跳过）
```

- **输出方式**：`new_session`（默认，独立任务输出）每次发生新建独立会话，不同 occurrence 的 `session_id` 各不相同；`merged`（合并任务输出）同一任务所有发生写入同一任务会话（`merged_session_id`，首次执行经发送链创建并落 `space_id`/`execution_root` 快照，会话标题取任务名；同一时刻仅一条执行由空间执行锁保证）。两种方式的执行会话都进入常规会话列表（可回看；任务面板经 `occurrence.session_id` 反查）；执行期路径安全与常规会话完全同规则（§8.5 四层防线+8 样本适用）；定义编辑或墓碑删除不改变既有会话。
- 一次 occurrence 为单会话单轮任务指令发送；模型取任务 `model_id`（空则按账号当前默认模型，与新建任务草稿同一解析规则），解析失败显式落 failed；不得为报告额外发起模型调用。

## 10.5 计费联动（US-CLI-46 三层拦截同链路）

- **轮前**：预估提示与余额/额度硬拦截与常规轮完全一致（§5.6）；预检拒绝 → occurrence failed，`failure_reason`=`BILLING_INSUFFICIENT_CREDIT` / `BILLING_QUOTA_EXCEEDED`（组织空间），**不静默、不跳过、不降级为成功**。
- **在途**：实时云端守卫耗尽后立即禁新工具/模型，只有当前已发出的单次模型可完成；禁止额外模型总结，沿已有输出+本地状态文案生成报告。结束后 occurrence done，report 标 partial_due_to_credit（不是完整完成任务）。
- **结算**：与常规轮同链路（`reply_id` 结算批次+明细）；报告的消耗取该会话各轮结算汇总。

## 10.6 错过对账与补跑（已裁 2026-11-06：不自动补跑）

- **调度触发与水位同事务（uwork 调度层）**：应触发点由 APScheduler 触发器计算（`CronTrigger`/`DateTrigger`/`IntervalTrigger`，官方同一底层库，不自研 cron 解析）；计时作业仅是到点信号，触发入口重新读取定义与持久化水位，不信任作业闭包里的旧快照。interval 的锚点为 schedule_effective_at，calendar 含 IANA 时区、落库 UTC；DST 同一瞬间以 UTC 去重。到点在 SQLite 写事务内核验定义 revision/启用状态/到期，以 `scheduled:<revision>:<UTC>` 插 occurrence(pending)，同时推进 reconciled_through_at 与 next_due_at；同事务还须检查触发时刻是否已被 reconciled_through_at 或 missed 区间覆盖，以及 once_consumed_at 是否已消费；已覆盖或 once 已消费的迟到触发直接忽略，不能因 scheduled/missed 键不同再次创建 pending。乱序触发先补齐前面的遗漏点再单调推进水位，水位不得倒退；task_id+trigger_key 仅作为同键防重兜底。
- **启动/休眠恢复 reconciliation**：调度层注册计时前读取定义+持久化水位，计算 (reconciled_through_at,now] 的应触发点（窗口上界截断到 `expires_at`，到期后不登记 missed），排除已有 scheduled occurrence 和已覆盖 missed 区间；未产生 occurrence 的连续错过点合并成一条 missed，covered_from/covered_through/missed_count 记录准确区间与数量，trigger_key=`missed:<revision>:<from>:<to>`。插入与推进水位同 SQLite 事务；崩溃重跑不得重复补记。next_due_at 是加速位置，水位+定义仍能校验重算；不能只扫描 pending。
- **排队与在途**：已持久化 pending 是合法队列，重启后仍按顺序等待锁/预检，绝不因 planned_at 过去就改 missed。重启发现 running 且无存活执行会话则置 failed（中断，不自动重跑）。睡眠期间缺失的发生点只登记 missed，不启动模型；关机/进程未运行同口径。
- **定义变更与 once**：编辑/启停前先按旧 revision 对账至变更时刻，然后 revision+1、保存新生效时刻/水位与下一触发点；新定义不回填旧历史。已排队项保留旧快照，执行前若任务已停用/墓碑则 failed，不偷偷按新 prompt 执行。停用区间不生成 missed。once 产生 pending 或 missed 后写 once_consumed_at、next_due_at=NULL；重启/重注册不再触发，编辑展示名也不能重触；用户明确更改执行时间才作为新 revision 重置。
- **手动补跑**：不自动补跑 missed。点击「补跑一次」创建 `manual:<idempotency_id>` 新 occurrence（planned_at=now，rerun_of 指原 missed），重复点击重用同一意图 ID 至多创建一次；另一次显式补跑须新 ID。使用原 missed 保存的最近错过点定义快照并重新预检当前权限/余额；不能复活原终态行或重用 scheduled key；仍遵守空间执行锁与每次发生新建独立会话。目标执行记录不是 missed，或幂等键被异任务/异执行记录占用时拒绝 `AUTOMATION_RERUN_CONFLICT`（409）。

## 10.7 报告、通知与审计

- occurrence 的 `definition_snapshot_json` 快照含名称、指令、计划、空间、模型、输出方式、执行授权与到期日期；补跑沿用原快照（§10.6）。
- `report_json` 字段（元数据+任务自述结果，不含工具调用原文）：`status`（done/failed）、`partial_due_to_credit`（布尔，耗尽收尾为 true，SCENARIO-02）、`planned_at`/`started_at`/`finished_at`、`queued_ms`（排队时长）、`credits_consumed`（会话结算汇总；预检拒绝/无消耗为 0）、`failure_reason`（failed 时）、`summary`（从已有回复提取，缺失则本地固定状态文案，禁止为耗尽任务再调用模型总结；本地截断上限 500 字符）、`rerun_of`（补跑时）。
- 通知：完成/失败经 §11.4 管线发系统通知（内容=状态+任务名，无正文；US-CLI-65 上线后该事件源启用）。
- 审计：端侧 `business_audit_outbox` 新增三类事件类型 `automation.task_created` / `automation.task_run` / `automation.task_deleted`（元数据级：任务名/空间/occurrence id/状态/消耗；创建事件可含 source∈{blank,template,conversation}；不含 prompt 与输出正文）——本节为事件类型唯一登记处。

## 10.8 场景期望结果表

| # | 场景 | 期望结果 |
|---|---|---|
| SCENARIO-01 | 日历任务每日 09:00 到点 | pending→锁→running→done + 报告 + 通知；独立会话可回看 |
| SCENARIO-02 | 执行中余额耗尽 | 优雅收尾（§5.6）；done + partial_due_to_credit 标注；不静默截断 |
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
| 空间执行锁（并发注入） | 并发用例 |
| 官方调度器关闭：enable_scheduler=False 无官方作业、Agent 工具面无 schedule_tools、/schedule 返回 404 | 装配用例 |

## 10.10 内核端点（`/v1/automation`，票据门后；本节为接口唯一登记处）

任务定义视图字段：`id`、`name`、`prompt`、`schedule`（三型 JSON 原样）、`schedule_text`（人读文案，界面只显示本字段）、`space_id`、`enabled`、`revision`、`next_due_at`（UTC ISO8601 或空）、`model_id`（可空）、`expires_at`（UTC ISO8601 或空）、`output_mode`（`new_session`｜`merged`）、`unattended`（bool）、`created_at`、`updated_at`；不返回内部列 `merged_session_id`。执行记录视图字段：`id`、`task_id`、`task_name`、`task_deleted`（任务是否已墓碑）、`trigger_type`（scheduled/manual/reconciliation）、`planned_at`、`started_at`、`finished_at`、`status`、`session_id`、`rerun_of`、`missed_count`、`covered_from`、`covered_through`、`report`（`report_json` 解析对象或空）；不返回触发键与指令快照。

| 方法 | 路径 | 请求与响应 |
|---|---|---|
| GET | `/v1/automation/tasks` | 定义列表（默认隐藏墓碑；`include_deleted=true` 时返回已删除任务归档视图）；响应 `{tasks:[任务定义视图]}` |
| POST | `/v1/automation/tasks` | 创建：`{name, prompt, schedule, space_id, enabled?=true, source?="blank", model_id?, expires_at?, output_mode?="new_session", unattended?=true}`（source∈blank/template/conversation）；校验与上限见 §10.2；响应 201 任务定义视图；审计 `automation.task_created` |
| PATCH | `/v1/automation/tasks/{task_id}` | 编辑/启停：`{name?, prompt?, schedule?, space_id?, enabled?, model_id?, expires_at?, output_mode?, unattended?}`（至少一项出现；`model_id`/`expires_at` 出现且为 null 表示清除，不出现表示不变）；先按旧 revision 对账至变更时刻，再 revision+1、重置 schedule_effective_at/reconciled_through_at 与 next_due_at；改 `space_id`/`output_mode` 清空 `merged_session_id`；响应 200 任务定义视图 |
| DELETE | `/v1/automation/tasks/{task_id}` | 墓碑化：请求体 `{confirm:true}`（缺失→`AUTOMATION_TASK_INVALID`）；置 `deleted_at`，历史 occurrence 与会话保留；响应 204；审计 `automation.task_deleted` |
| GET | `/v1/automation/occurrences` | 执行记录（全局，倒序按 planned_at/created_at/id DESC；参数 `limit` 默认 50、最大 200，`before` 复合游标，`task_id` 可选，`status` 可选；墓碑任务仍可查；**已被补跑接替的错过记录（存在 `rerun_of` 指向它的 occurrence）不列出、也不计入 `total`**（原行留库不删，补跑可追溯；未补跑的错过照常列出，是「补跑一次」的入口）；响应 `{occurrences:[执行记录视图], total, next_cursor}`；`next_cursor` 为空表示没有更多；游标非法或状态越界拒绝 `AUTOMATION_TASK_INVALID`） |
| POST | `/v1/automation/tasks/{task_id}/rerun` | 手动补跑：`{occurrence_id, idempotency_id}`；目标须为 missed；建 `manual:<idempotency_id>` 新 occurrence（planned_at=now，rerun_of=occurrence_id），响应 200 执行记录视图；同任务同幂等键重复请求返回既有记录，异任务/异目标占用→`AUTOMATION_RERUN_CONFLICT` |

注：原按任务的 `GET /v1/automation/tasks/{task_id}/occurrences` 自 2026-12-30 起由全局执行记录端点取代，不留双轨。
| GET | `/v1/automation/templates` | 内置模板目录：响应 `{templates:[{id,title,description,icon,default_schedule,default_schedule_text,default_prompt}]}`；`default_schedule` 为空表示单次模板需用户选择时间 |

## 10.11 创建路径与内置模板

- 三条创建路径（空白创建／从模板创建／在会话中创建）最终都落到同一创建服务与 `POST /v1/automation/tasks`；`source` 仅作来源标注（§10.2）。
- **内置模板目录**：单一真源＝内核 `uwork_kernel/automation/templates.py`（只读、随产品分发，不联网、无云端下发；客户端不内置副本），经 `GET /v1/automation/templates` 提供；字段＝`id`、`title`、`description`（一行说明）、`icon`、`default_schedule`（三型 JSON 或空）、`default_schedule_text`、`default_prompt`（自足指令：触发时新会话只有该指令）。首版内置 18 条：每日 AI 新闻推送、每日 5 个英语单词、每日儿童睡前故事、每周工作周报、经典电影推荐、历史上的今天、每日一个为什么、父母联系提醒、体检预约提醒（单次，时间由用户选择）、面试准备提醒、会议前准备、可爱萌宠手机壁纸、每日天气与出行提醒、每周竞品动态追踪、每日下载文件夹清理、午间充电站、每日数据报表更新、每月账单与订阅盘点（各项标题/说明/图标/默认计划/默认指令以 `templates.py` 为唯一真源）。
- 模板内容与任务指令均属本地数据，不入审计、通知与日志；从模板创建只做表单预填，用户可修改名称/指令/计划/空间，保存后任务与模板无关联、不记录模板 ID。

## 10.12 在会话中创建（内置技能与创建工具）

- **入口**：定时任务页页头「新建定时任务」菜单的「在会话中创建」（2026-12-30 修订：空态不再重复该入口）进入新建会话草稿并预填引导语（只填入不发送，用户可修改）；引导语界面文案：「我想创建一个定时任务。和我聊聊想自动完成什么、何时运行，再和我确认任务名称、指令、运行时间和工作空间，确认后帮我创建。」菜单文案统一称「在会话中创建」；由当前会话主 Agent 引导，不引入专属专家形象。
- **内置技能 `automation-creator`**：`uwork_kernel/assets/skills/automation-creator/SKILL.md`（内置只读技能，`origin=builtin`，seed 机制同 `plugin-creator`）。引导顺序：①自动完成什么（指令）→②何时运行（时间/周期，不替用户猜时间）→③工作空间（缺省当前会话绑定空间）→④复述名称/指令/时间/空间并获用户明确同意→⑤调用创建工具→⑥回执任务名与下次执行时间并提示可在「定时任务」列表查看与停用。禁止未经用户明确同意直接创建；对用户话术不使用 cron、表达式、调度器、触发器、模型等技术词。
- **创建工具 `CreateAutomationTask`**（`uwork_kernel/automation/tool.py`）：官方 `agentscope.tool.ToolBase`，经 `create_app(extra_agent_tools=...)` 与 `AskUser`／`WebFetchTool` 同级装配（仅账号运行时）；入参＝`name`、`prompt`、`schedule`（三型 JSON；时区缺省由内核按本机系统时区补齐，不要求模型提供）、`space_id`（缺省当前会话绑定空间，无绑定→`AUTOMATION_SPACE_REQUIRED`）、`enabled`（缺省 true）、`model_id`（缺省账号默认模型）、`expires_at`（缺省不到期）、`output_mode`（缺省 new_session）、`unattended`（缺省 true）；`check_permissions` 返回 ALLOW（不弹权限卡，复述确认纪律由技能约束）；内部调用同一创建服务并以 `source=conversation` 标注与审计 `automation.task_created`（prompt 仅本地）；返回任务 ID、名称、人读计划、下次执行时刻与绑定空间。创建后默认启用，用户可随时在列表停用/编辑/删除。
- 官方 `schedule_tools` 不进入 Agent 工具面（§10.1），创建入口唯一。

---

