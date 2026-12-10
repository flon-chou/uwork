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
  → 创建独立会话并保存 space_id/设备/execution_root 快照；专家/模型按当前偏好与本机能力启停状态装配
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

