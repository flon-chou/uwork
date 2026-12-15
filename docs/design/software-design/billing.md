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

**内部唤醒轮的容量等待（2026-12-12 登记，ADR-025）**：容量拒绝（`BILLING_CONCURRENCY_LIMIT`，429）对**官方内部唤醒/委派轮**（无 `client_message_id`、不经内核派发入口）不立即结束回复——内核在同一轮内按 500ms→5s 退避、上限 60 秒复检预检，拿到名额继续执行；额度终态（积分/额度耗尽、主体冻结、轮终态）照旧收尾，超时仍无名额按既有 `billing_stopped` 结束。交互轮语义不变（明确拒绝即结束并告知原因）。云端容量语义不变：名额只在预检申请时占用、释放以 `execution_state` 为准；该等待只改变内核对容量拒绝的处置时机，不新增云端状态、不新增错误码、不放宽逐调用守卫。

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

**内核云端轮客户端边界语义（2026-12-06 权限契约整改登记，D1/D2）**：`RoundBilling.get_round` 按 HTTP 语义三分——404 抛 `CloudRoundUnavailable`（存在性未知，可能跨账号/设备不符/非成员，不得据此推断无轮）；**401 抛 `CloudCredentialInvalid`（凭证失效，认证域）**；其余非 2xx/网络失败/未持有登录态返回 `None`（不可达语义，传输域）。`chat_hitl._acquire_running` 据此映射：`CloudCredentialInvalid`→`credential_invalid`、云端轮终态→`round_terminal`、`None`×2→`admission_unknown`、429→`waiting_admission`。恢复扫描 `round_recovery` 对 `CloudCredentialInvalid` 按不可达降级（不标终态、不虚构 expired），CAS 用读到的 `state_version`（删硬编码 1），已处目标执行态则跳过转换。

## 5.7 参考结构单价的客户端可见（REQ-BILLING-09）

| 项 | 设计 |
|---|---|
| 展示位置 | ① 模型偏好页（表格列与展开详情）；② 模型偏好页顶公告条。2026-12-01 整改轮裁定：发送框模型选择器**不再显示悬浮参考价**（含「价格未配置」缺价文案），价格展示收敛到模型偏好页；套餐页不设价格表或精算器 |
| 数据来源与刷新 | 云端 `GET /api/v1/pricing`（公开只读接口，含 `rate_version`、生效时间与 `reference_price_credits_per_ktok`）；登录时、每日、进入相关页面时拉取 |
| 变更生效与通知 | 管理端发布新 `rate_version` → 新轮次按新价计费（历史批次不追溯）；模型偏好页顶公告条+变更前系统通知（默认提前 7 天，管理端可配，载体见 client/ US-CLI-57 通知事件登记表） |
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
| 过期 | 粒度=按批次 `expires_at`（到期日 00:00 用户时区）；顺序=先到期先扣（FIFO，避免「新积分先用、老积分烂掉」）；提醒=到期前 7 天/1 天各一次（系统通知+邮件，载体见 client/ US-CLI-57 通知事件登记表）；过期任务分批加锁执行（跳过被锁行），写 `expire` 流水并把剩余量扣至 0 |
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

