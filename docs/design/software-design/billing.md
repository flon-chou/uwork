# 5. 积分计费

> 元信息：角色=域设计·套餐与积分｜状态=已批准，商业化域重构 v3｜更新=2026-11-25
> 上游：design README §2（REQ-BILLING↔US 索引）、本文 §6（自研网关边界）｜下游：§2.7（DDL 唯一落点）、workspace（计费主体解析）、§9.8（档位系数唯一落点）
> 本文不含最终定价数值：供应商原价、模型系数与兑换比例为商业决策（DECISION-29），数值用标注「示例」的占位演示口径；元→积分兑换比例为平台级唯一设置（`system_exchange_ratio`，2026-12-22 用户裁定），测试使用明确示例值、不写入业务默认值。

---

## 5.1 设计目标与不变量

| # | 目标 | 不变量 |
|---|---|---|
| B-1 | 用户可预期 | 轮前预估，运行中标实际/估算；结束展示用户实扣、平台承担与余额，未知用量不冒充精确值 |
| B-2 | 账实一致 | 任意时刻 `Σ流水 = 余额`；冲正只追加不改历史 |
| B-3 | 成本可消化 | 价格三层：供应商原价 → 模型系数 → 平台价；全平台只有供应商原价与平台价两套价格；新价格只影响后续调用，历史账单不变 |
| B-4 | 个人/组织分账 | 双主体物理分账，互不侵占 |
| B-5 | 拦截在服务端 | 云端预检、网关每调用/重试与内核每工具前守卫，前端仅展示 |
| B-6 | 并发安全 | 同主体并发扣减不超扣不双扣 |

## 5.2 积分单位与锚定

### 5.2.1 单位与锚定

- **1 积分 = ¥0.01（100 积分 = 1 元）【示例锚定，基线 D-07 确认】**；不支持积分→法币逆向兑换（2026-11-07 用户裁定：**购买后不允许退费退款**，原「退款按未使用部分实付金额」口径废止）。
- 展示层整数积分向上取整；账本 `DECIMAL(20,4)` 四位小数（`ceil4` = 向上保留 4 位）；币种人民币，海外支付按订单汇率快照折算。

> §5.2.2（参考结构单价）与 §5.2.3（参考价与实际消耗的偏差解释）随参考价全平台删除而撤销，编号不复用；价格三层模型见 §5.4，平台价的客户端可见口径见 §5.7。

## 5.3 套餐当前配置、快照与个人/组织差异

**实体与不变量**：`business_plan` 保存当前可编辑商品配置；`business_plan_snapshot` 保存下单、续费、升级或体验发放时锁定的不可变权益；`business_subscription` 是计费主体与快照的订购关系；`business_order` 与 `business_credit_lot` 通过 `plan_snapshot_id` 归因。运营编辑套餐只影响新订单与后续续费，当前周期、已发放批次和历史账单不变。

| 差异轴 | 个人 | 组织 | 体验 |
|---|---|---|---|
| 计费主体 | 账号 | 组织（可再分成员额度） | 账号 |
| 席位 | 无 | 固定为套餐要素；不同席位做成不同套餐 | 无 |
| 商品字段 | 名称、价格、周期、赠送、有效期、上下架；包含积分默认按「价格 × 兑换比例」派生，可手工覆盖（优惠），来源显式记录 | 同个人，另含固定席位 | 仅积分、有效期与上下架（无价格，积分手填） |
| 积分有效期 | 按批次配置；一次性充值包 12 个月 | 按套餐配置，合同约定走线下 | 按体验套餐配置 |
| 赠送策略 | 活动赠送 | 首购/续费赠送 | 不配置赠送 |
| 思考档位/窗口上限 | 不限制（D-13） | 预留位不启用（D-13） | 不限制（D-13） |
| 模型权限 | 模型上架状态与就绪检查 | 模型上架状态、就绪检查与组织策略收窄 | 同个人 |
| 并发上限 | 平台默认 2 | 套餐快照席位为基础值，组织策略只可收窄 | 平台默认 2 |
| 耗尽边界 | 余额归零即停止新调用/工具 | 组织余额或成员月度额度任一归零即停止 | 同个人 |
| 退款 / 发票 | 不支持退款；电子普票 | 产品面不支持退款，合同约定走线下；专票 | 不适用 |

规则求值顺序为 `platform_default → plan_snapshot.seat_count（仅组织） → organization_policy → member_quota`，冲突时更严格者胜；套餐不再承载模型白名单或并发限额键值。求值结果带 `rules_version` 快照下发预检，内核不自行合并规则。组织策略仅作用于组织计费主体；能力白名单与自定义能力禁用为成员账号全域治理规则。

**组织策略配置面**：`GET/PUT /api/v1/organizations/{id}/policy`（owner/admin；受理 `allowed_capability_ids/allowed_model_ids/custom_capability_disabled/max_concurrent_runs`；`max_effort_level/max_window_ratio` 为 D-13 预留位，不受理、界面不展示）。变更递增 `rules_version`，下一轮新快照生效，在途轮不热更；审计前后值，无效载荷拒 `ORG_POLICY_INVALID`。member 不可读本端点，成员可见授权模型集经 `GET /api/v1/me/organization` 摘要下发。

**套餐管理面（operator 鉴权＋写审计）**：`GET/POST /api/v1/admin/plans` 返回与创建当前商品配置，`code` 由服务端自动生成；`PATCH /api/v1/admin/plans/{id}` 必须携带 `expected_config_version`，不一致返回 409 `PLAN_CONFIG_CHANGED`。创建与编辑严格拒绝 `versions/version/limits/limit_key/seats/plan_version_id` 等旧字段；`audience` 创建后不可修改；已有订单或订阅引用的套餐不可修改 `billing_cycle`，未售套餐可改。状态仅 `active/disabled`，新建默认下架；删除版本创建、发布、退役与限额接口。`GET /api/v1/admin/trial-metrics` 的 `active_lots` 仅统计 `status='active'`、`remaining>0` 且未过期的体验批次。公开面 `GET /api/v1/public/plans` 平铺返回 `plan_id/config_version` 与当前商品要素，不返回 `plan_version_id` 或 `versions`。**包含积分（2026-12-22 用户裁定，含优惠改判）**：非体验套餐默认由服务端按「价格 × 当前兑换比例」（§5.4，4 位小数、四舍五入）派生；运营可手工覆盖以表达优惠。创建时未提交积分记派生值（`derived`），提交值与派生值不等记 `credits_source='manual'`（写入 `business_plan.credits_source`），相等记 `derived`。更新为部分更新：未提交（或为 null）时 `manual` 套餐保留原积分值与来源、不重算且不读取比例，`derived` 套餐按当时价格与当前比例重算并保持 `derived`；提交值时与派生值相等记 `derived`、不等记 `manual`。列表与详情响应返回 `credits_included` 与 `credits_source`，界面展示折算参考值。`manual` 套餐不随价格或比例自动改写（编辑改价时仅更新折算提示）。创建非体验套餐及需读取比例判定的更新在比例未设置时拒绝（`EXCHANGE_RATIO_UNSET`）；体验套餐无价格，积分手工配置（恒为 `manual`）。赠送积分保持手工配置（独立让利字段）。比例变更时仅重算 `derived` 非体验套餐并递增 `config_version`，`manual` 优惠套餐保持不变并计入变更报告；已购快照不变。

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

## 5.4 计价模型：供应商原价 → 模型系数 → 平台价

### 5.4.1 价格表（DDL 见 §2.7.1）

| 表 | 用途 |
|---|---|
| `business_provider_price_version` | 供应商原价版本（模型级、按 `rate_version` 版本化）：原价真实币种与单位、四维绝对单价三态、可选思考模式输出价；原价作为平台价推导输入，不记录来源；阶梯档见 `business_provider_price_tier`，忙闲时段见 `business_provider_price_time_band` |
| `business_model_price_version` | 平台价版本（模型级）：模型系数（必填、无缺省值、无全局默认）、兑换比例（发布时按平台级设置冻结进版本）与推导出的四维平台价（积分/百万 token）、可选思考模式输出价、最低计费与生效区间；改原价或改系数生成新 `rate_version`，按立即/指定时间生效 |
| `system_usage_profile` | 平台用量画像（平台级、按 `version` 版本化行，最新行即当前生效）：输入/输出/缓存读/缓存写四维非负权重、和为 1；系统设置「计费设置」维护；**只用于推导相对消耗参考**（§5.7），不参与计费、不冻结进价格版本、变更不触发重估 |
| `system_exchange_ratio` | 平台积分兑换比例（平台级、按 `version` 版本化，最新行即当前生效比例，立即生效）：`ratio`（积分/元，必填正数、无缺省值）；发布平台价时读取并冻结进平台价版本；**变更即平台级重估**——同一事务内批量重发全部已有平台价版本的模型，并重算全部 `credits_source='derived'` 的非体验套餐包含积分（`manual` 优惠套餐保持不变并报告），失败整体回滚 |
| `business_billing_item` | 非 token 计费项（统一折点：联网搜索、按次计费模型、工具调用若计费） |

**价格三层**：

1. **供应商原价**：按上游 `price_unit` 与币种原样入库（不写死 CNY、不做无凭据换算）；`0` 只表示真免费；四维（输入/缓存未命中、缓存命中、缓存写入、输出）各有状态——有价（含明确 `0`＝真免费）、未提供/待补齐（上游未返回且运营未补：告警，模型不可用）、运营显式声明「不收费」（显式记录并带版本，该维度按 0 计、可计费），以及 2026-12 纠正版新增的 `not_applicable`（不适用：该维度对该 `billing_profile` 不适用，price 必须为 null、平台价推导为 null、不参与就绪判定）；未提供不得自动视作免费或不适用，「不收费」须运营显式声明，不适用不得写成 `declared_free`。状态随价格版本落库并随快照固化，版本可回放。上游缺省的维度允许运营补齐（D10）。价格版本持久化 `billing_profile`（`chat_token`/`embedding_input`/`rerank_input`；新发布版本必须非空，历史 NULL 版本仅保留回放、不得用于新调用）：`chat_token` 四维均适用；`embedding_input`/`rerank_input` 仅 `input_uncached` 适用，缓存读/缓存写/输出为 `not_applicable`，思考输出价、阶梯、忙闲时段不适用；`PriceModelCalculator.isComplete` 按 profile 只检查适用维度，对话模型四维、思考输出价、阶梯与忙闲时段保持不变。
2. **模型系数**：`coefficient` 落库、模型级；新添加的模型必须填写系数，没填则告警、模型不可用；不设缺省值，不设全局默认系数；改系数生成新价格版本并按「立即 / 指定时间」生效。
3. **平台价**：`平台价 = 原价 × 兑换比例 × 系数`（积分/百万 token；原价单位为 `每百万tokens` 时，`原价` 数值即「元/百万 token」，直接乘兑换比例与系数）。原价单位是**单一真源**：`price_unit` 为受控值，当前仅受理 `每百万tokens`（上游同步器也只映射该单位），其它单位拒绝发布原价版本，平台价推导不再硬编码 `÷1000`。兑换比例是**平台级唯一设置**（`system_exchange_ratio` 版本化行，系统设置「计费设置」维护，2026-12-22 用户裁定，取代 D16 逐模型显式输入占位）：发布平台价版本时服务端读取当前比例并随版本冻结，历史版本与账单按冻结值回放、不追溯；**未设置时拒绝发布平台价**（`EXCHANGE_RATIO_UNSET`）。**变更比例即平台级重估**（同一事务、立即生效、失败整体回滚）：为新比例插入版本行；对所有已有平台价版本的模型按「既有系数、最低计费与供应商原价 × 新比例」发布新平台价版本（新版本冻结新比例与推导价；已有更晚待生效版本的模型跳过并在响应中报告，不静默覆盖）；全部 `credits_source='derived'` 的非体验套餐按新比例重算包含积分（§5.3；手工覆盖的优惠套餐保持不变并报告）；写审计（前后比例、重发的模型清单、跳过的模型清单、重算的派生套餐数与保留的手工套餐数）；响应返回影响面报告。重估即当前生效，不设逐模型重新发布步骤；如需提前告知用户，运营在变更前用公告配置发布公告。原价币种不是 CNY 时的币种换算仍没有依据，继续待定，不无据换算。

### 5.4.2 计价公式（单轮结算批次）

**前置步骤：计费形态匹配**——对结算批次内每次模型调用：

```
t = business_gateway_call_record.created_at（调用发生时刻，UTC）
（a）阶梯价（按单次请求输入长度）：命中 business_provider_price_tier 中 up_to_input_tokens 覆盖该次请求输入长度的档位；请求输入长度全链路口径统一为 计费输入（缓存未命中）＋缓存读＋缓存写（OpenAI 形态 prompt_tokens 含缓存读与缓存写时先扣减，Anthropic 形态 input_tokens 不含缓存读/写时直接相加）；无阶梯或未命中用基础价
（b）忙闲时段价：按 business_provider_price_time_band 的时段、星期与跨零点环绕匹配（统一按北京时间 UTC+8 匹配调用发生时刻与星期；时段起止不得相同、不按全天处理；无命中用标准价；存量异常行中若存在起止相同的时段行——录入校验已拒绝且新库不产生——匹配按防御性拒绝，不静默按全天或标准价处理）
   法定节假日按空闲**本阶段未实现，另立事项**（不提供 `holiday_as_idle` 字段与分支，不计为已满足）
（c）思考模式输出价：本轮输出了思考过程时，全部输出 token 按思考模式输出价计（模式价），未输出思考过程按非思考输出价计｜判定以上游可证「输出了思考过程」的字段为准
平台单价（积分/百万 token）= 命中档位/时段/模式的原价 × 兑换比例（版本冻结值）× 系数；未命中任何阶梯/时段时用基础价
```

- **思考模式价是模式价**：按本轮是否处于思考模式对**全部输出 token** 取价，不是「仅对思考 token 单独计价」，不混用按 reasoning token 单独计价的供应商口径。
- **是否输出思考过程的判定**：以上游可证「输出了思考过程」的字段为准（OpenAI 兼容 `usage.completion_tokens_details.reasoning_tokens` 与响应 `reasoning_content`；Anthropic 流式 `content_block_start` 的 thinking/redacted_thinking 块与 `thinking_delta`、非流式响应 `content` 数组的 thinking/redacted_thinking 块）；**不得把「请求开了思考」等同于「输出了思考过程」**。判定标记落入 `business_gateway_call_record.reasoning_tokens`（Anthropic 记为 1）并随 `final_usage_json` 固化。
- 一轮内多次模型调用**各自匹配各自的输入长度档位、发生时刻时段与思考模式**（23:30 发起、00:10 返回的两段调用分属两个时段，分算后合并同一结算批次）；预检（轮前）按当前时刻所在时段的价格估算。
- 全部单价取当轮快照 `rate_version`（预检返回，结算沿用，事后调价不影响历史）。

```
# 厂商口径归一（cache_in_prompt_tokens=true 的厂商先扣减，防双计：prompt_tokens 含缓存读与缓存写）
input_billable = input_tokens − cache_read_tokens − cache_write_tokens   #=true 时
input_billable = input_tokens                                           #=false 时

output_price = 本轮输出思考过程 ? 思考模式输出单价（未配置则基础输出单价） : 基础输出单价
raw_i = input_billable/1000000 × input_price + output_tokens/1000000 × output_price
      + cache_read_tokens/1000000 × cache_read_price + cache_write_tokens/1000000 × cache_write_price
      + Σ(已确认非 token 项 × 快照单价)       # 未取整；思考与回复 token 同按模式输出单价计，不重复相加
cumulative_due_k = ceil4(max(Σ raw_i（本轮已确认且可收费的调用/项）, round_min_charge))
increment_k = cumulative_due_k - previous_cumulative_due
user_charge_k = min(increment_k, 有效批次余额, 成员月度剩余额度（个人忽略）)
platform_tail_k = increment_k - user_charge_k
# 有可计费用量时 round_min_charge 取本轮已计费模型最低费的最大值，否则为 0；按轮累计取整避免逐调用重复收费。
```

用量字段面（唯一登记，2026-11-28 中继链路重设计；2026-12-22 验收补齐显式缓存）：缓存读按 `prompt_tokens_details.cached_tokens → prompt_cache_hit_tokens → cache_read_input_tokens` 顺序取第一个命中字段；缓存写按 `cache_write_tokens → prompt_tokens_details.cache_write_tokens → prompt_tokens_details.cache_creation_input_tokens → prompt_tokens_details.cache_creation.ephemeral_5m_input_tokens + ephemeral_1h_input_tokens → completion_tokens_details.cached_creation_tokens → cache_creation_input_tokens → cache_creation.ephemeral_5m_input_tokens + ephemeral_1h_input_tokens` 取第一个命中字段（百炼 Chat Completions 的缓存写与读取同在 `prompt_tokens_details`，`prompt_tokens` 含缓存读与缓存写；Anthropic 形态 `input_tokens` 不含缓存读/写）；输入 `prompt_tokens → input_tokens`；输出 `completion_tokens → output_tokens`；`completion_tokens_details.reasoning_tokens` 仅用于判定本轮是否输出了思考过程（决定思考模式输出价），不单独计费。输入不可识别记 `unknown`，不扣用户、平台承担并告警。归一实现全链路唯一（`UsageNormalizer`），流中观测、最终结算与 BYOK 路径共用。

### 5.4.3 计费维度全覆盖

| 维度 | 口径 |
|---|---|
| 输入 / 输出 / 缓存读 / 缓存写 | 四维绝对单价，每维三态（有价含 0＝真免费 / 未提供待补齐 / 显式不收费）；缓存口径按厂商 `cache_in_prompt_tokens` 归一（§5.4.2） |
| 缓存写入两档有效期 | **原价口径单档**（2026-12-22 验收裁定）：百炼显式缓存创建按 TTL `5m`/`1h` 两个单价计费（qwen4-max 12.5/20 元每百万 tokens、kimi-k3.1-pro 13/26 元），平台价格模型保留单一缓存写入维度，同步取两档中**较高价**（保守口径，5m 用量按较高价计）；用量侧合并统计缓存写入 token（见 §5.4.2 字段面）。显式缓存可由消息内容块里的 `cache_control`/`prompt_cache_breakpoint` 触发（请求 DTO 顶层虽不接收缓存参数，但 `messages` 内容块原样透传）；上游价目无缓存写入项的模型（DeepSeek、MiniMax）该维度同步记 0 |
| 思考模式输出价 | 模式价：本轮输出了思考过程则全部输出 token 按思考模式输出价计，否则按非思考输出价计；判定字段见 §5.4.2 |
| 阶梯价 | 计费真实支持（按单次请求输入长度）；智谱二维阶梯（输入区间 × 输出区间）不在已选计费范围，登记为真实差异，不扩范围 |
| 忙闲时段价 | 计费真实支持（按北京时间 UTC+8 匹配；跨零点环绕；时段起止相同校验拒绝）；法定节假日按空闲未实现，另立事项；时段定义见 §5.4.2 |
| Batch、优先档、并发限制 | 不纳入计费 |
| 非 token 项 | `business_billing_item`：联网搜索（按次）、按次计费模型（按次）、其他按需登记；明细单列 |
| 失败/空输出/中断 | 沿用基线 `04` §4.5：上游已产生 token 按实际计（空正文标注 `empty_output=true`）；平台侧错误（装配失败/参数非法/预检拒绝）不计费；中断按已产生 usage 结算并标注原因 |
| 重试 | 平台自动重试的失败尝试 is_billable=false，成功尝试计一次；失败上游成本由平台承担；每次尝试仍受余额/权限/并发守卫 |
| 辅助调用（D-19：计入用户积分） | 压缩、记忆、标题、嵌入、重排、决策、语音转写的收费调用同样必须登记 reply_id/request_id 并经过既有网关，source 分别为 compaction/memory/title/embedding/rerank/decision/asr。收费以网关取得的原生 usage 或已登记按次项为准；内核事件只关联展示，不能按压缩释放量或可篡改 token 差集扣款。后台独立整理（记忆整理、文档嵌入与检索等轮外调用）建独立辅助轮（§5.13.1，ADR-032）。耗尽后这些调用也禁止。**嵌入分档（2026-12-23，M3/M4，ADR-031/ADR-034）**：平台向量模型经统一嵌入出口按输入维度计费（§5.13.2）；向量模型本地档属自定义模型、本机直连不经云端中继、不建轮不收费；原「本地 Ollama 嵌入当前不支持、留演进位」口径废止，本地嵌入能力以自定义模型向量用途与本地档为准。**决策模型（2026-12 决策模型接入，ADR-044）**：平台决策模型经统一决策出口按输入维度计费（§5.13.3，`source=decision`）；自定义决策模型本机直连、不经云端中继、不收费、不建轮不计费（§8.19.3）。**语音转写（§11.13）的可用计量维度与是否计入积分同样未核证**：转写以音频为单位而非 token，官方事件是否给出可核对用量须实测；在取得可核对口径前不得按估算扣费，也不得把未计量调用显示为已计费。 |
| 最低计费 | `min_charge_credits` 兜底（§5.4.2） |
| 取整 | 账本 `ceil4` 四位小数；**展示层**向上取整到整数积分（仅展示，账本保留精度） |

## 5.5 账本与结算时序

### 5.5.1 账本与轮次载体

- `business_billing_subject` 只存主体状态与串行化版本，不存余额/欠款；余额权威值为有效 `business_credit_lot.remaining` 之和。无预扣、无冻结、无充值抵债路径。
- lot 为唯一可变余额载体：消费/过期/已裁定划拨必须与对应追加流水同事务；remaining 不得负数。refund/reverse 结构保留但不启用，不能以对账为名新增退款业务。账本只准 SELECT/INSERT，触发器拒 UPDATE/DELETE。
- consume 幂等键=`consume:` + SHA-256 十六进制值，散列输入为 `[reply_id,request_id,retry_seq,seq,lot_id]` 的无空白 UTF-8 JSON 数组（ID 为字符串、序号为整数），固定 72 字符，不将两个最长 64 字符 ID 直接拼入 VARCHAR(128)。订单 grant 幂等键=`order_id:lot_kind`；试用 grant 幂等键=`trial:account_id`；管理面过渡套餐代开 grant 幂等键=`transition:{subscription_id}:{lot_kind}`（2026-11-22 阶段 4 T08 登记——§7.4.6 线下代开无订单行，以代开订阅行锚定幂等；kind∈first/bonus）。跨主体划拨以 transfer_group_id 成对登记，账号合并历史不改写。
- 一轮仅一个 `business_settle_batch`：预检成功先建 open（2026-11-29 登记扩列：`execution_state=running`、`state_version=1`、`session_id`、`closing_since`），保存账号/设备/会话/空间/主体、成员版本/月度周期、规则与价格快照；每调用推进 accrued/settled/platform_covered 累计；close 只封账（状态机 open→closing→closed 见 §5.5.2 第 7 条）。一轮 1 批次 + N usage 明细，未产生用量的轮也保留零额生命周期记录。
- `accrued_credits`=确认应计，`settled_credits`=用户实扣，`platform_covered_credits`=因硬边界等由平台承担的应计差额；三者恒等，平台承担不生成用户 consume、不计入成员 used。上游 `upstream_cost/currency` 照实记录（包括平台承担的失败重试），与平台价积分分离，不伪造成本为零。

### 5.5.2 预检、调用、实时守卫与封账

0. **顶层执行准入与并发默认（2026-11-20 底座整改 T01/T06 登记）**：顶层执行（一次 reply 级运行）只在预检申请时占用一个 `max_concurrent_runs` 名额，同 reply_id 重复不重复占用；释放以云端批次 `execution_state` 为准——转 awaiting_permission/waiting_admission/terminal 即释放（2026-11-29 聊天窗口重设计修订，语义见本条末）；过期轮由恢复任务收敛。内部推理、工具、重试、标题与压缩不占顶层名额，不因并发限额截断已启动任务。有效值按平台默认→套餐→组织策略取更严格者；**初始业务默认值**：个人默认 2（取设计「1–2」上界，避免额外串行化）、组织默认=有效订阅席位数（系数 1，一席一个）；无个人订阅但有有效积分沿用个人默认 2，试用未配置该键继承 2；组织策略缺省继承有效套餐席位/限额，缺有效组织订阅或席位时拒绝组织新执行（`ORG_ENTITLEMENT_NOT_READY`）。null 仅表示继承，0/负数为非法配置（`GATEWAY_PARAM_REJECTED`），不表示无限。以上为随整改计划获准的初始业务方案，不是实测容量结论；不新增系数或调用并发配置面（错误码 `BILLING_CONCURRENCY_LIMIT`，detail 含当前占用与上限）。**执行容量语义（2026-11-29 聊天窗口重设计登记）**：容量按 `execution_state=running` 且未过期（`expires_at>now`）的轮次计数实现——新轮预检插入 `execution_state=running/state_version=1`；running→awaiting_permission/waiting_admission 只改执行状态并递增 `state_version`，财务仍 open；awaiting/waiting→running 在主体锁内重算 running 数，不足时同事务置 waiting_admission 并返回 429＋当前版本；terminal 禁止转回，close 同事务写 terminal/closing/stop_reason/finished_reason/closing_since。容量不是分布式锁、不是财务预占（术语表 A.2.6「执行容量」），崩溃残留随 `expires_at` 过期释放。容量计数按并发组去重（见下「团队并发组」）：同非空 `concurrency_group` 的 running 批次共享 1 个名额。
1. **登记**：内核提交官方 reply_id、session_id、space_id 与必要运行元数据（预检请求 `PrecheckRequest(reply_id, session_id, space_id, model_id)`，session_id 于 2026-11-29 聊天窗口重设计纳入必填），云端用设备网关令牌+有效登录会话确认 account/device；个人主体只能本人，组织主体从云 `business_organization_space` 解析并校验组织/成员/模型许可。校验通过且主体消费状态为 active 时，在主体锁下插入 open 轮；**同 reply_id 重复预检（2026-11-29 修订）**：先校验 account/device/session/space 归属——closing/closed/stopped/expired 轮直接拒绝、不重开；仍 open 轮只校验归属并返回冻结快照，不查可变目录/价格、不延长 `expires_at`。返回快照而非新票据，不恢复旧准入票据/收据体系。**预检冻结本轮获准模型的完整平台价集（2026-11-20 底座整改 T05 登记）**：各模型平台价版本（模型系数、兑换比例、四维平台价与三态、思考模式输出价、最低费、缓存口径）、阶梯档与忙闲时段规则随快照固化，结算不重读可变规则；每次实际调用按最终选择的实际 model_id 从冻结许可集取该模型的完整定价（换模型/辅助调用不允许沿用他模型价格，也不得一律禁止合法辅助模型）；**冻结模型集合含本轮内可能调用的账号级决策模型（2026-12 决策模型接入登记，ADR-044）**——预检入参主模型 `model_id` 之外，将平台默认决策模型（如已配置就绪）的平台价快照一并固化进同一 `pricing_snapshot`（组织规则 `allowed_model_ids` 非空时决策模型须在该许可集内才冻结，否则不冻结、决策辅助按降级关闭），不改变四关联准入、不新建副批次或第二套轮表；每个实际尝试按最终选择的渠道冻结供应商原价版本（币种、四维原价与三态），measured 用量按该快照计算 `upstream_cost/upstream_currency`，未知成本保持 NULL 不写零；原价非 CNY 的币种换算与元→积分兑换比例一同待定，不无据换算；汇率只在报表展示时按既有口径引用，不改原币成本事实。升级前生成的旧格式定价快照运行时一律拒绝；V26 守卫只清理运行态 open/closing 轮次中的旧格式快照（无关联账务/调用记录时），历史账务（`business_usage_record`）、调用记录（`business_gateway_call_record`）与已封账轮次的快照不动，存在关联账务/调用记录时中止报告、不触碰账务。
3. **实时观测**：供应商流中有 usage 则取其累计值；否则按输入与已收到输出估算 `observed_credits`、标 `estimated`，结束用最终原生 usage 校正，不能承诺逐 token 精确计量。最终原生 usage 未知用 NULL/unknown，不把缺失当 0；客户端事件绝不是收费真源。
4. **统一守卫**：每次新模型调用和工具执行前云端检查；流式观测更新也触发停止判定（流中观测经网关 `StreamGuardObserver` 异步合流落库：非阻塞登记、200ms 固定节奏、等值去重、收尾前同步冲刷；停止判定相对观测存在 ≤200ms 节奏窗口，高并发下随调度队列延长，窗口内新调用/工具检查点准入仍按旧在途应计判定；最终结算为收费真源）。`GuardService.requireUsableRound` 与 checkpoint 必须同时要求 `status=open AND execution_state=running AND stop_reason IS NULL AND expires_at>now`——terminal/awaiting_permission/waiting_admission 一律拒绝新调用（2026-11-29 聊天窗口重设计登记）。实时有效余额=`max(0,有效 lot 余额−本主体所有尚未记账调用的在途已观测应计)`，成员有效额度同样扣除该成员本周期全部在途观测（并考虑该轮尚未覆盖的一次最低费）。不扣未来预算，不预占；并发 admitted/streaming 计入云端统一计数，不靠端侧计数。消费结束移除观测与扣款同事务，防双减。不同轮/设备/重试均不能绕过。月边界按调用准入时云端 UTC 月份记录 quota_period，旧调用结算锁旧周期，新调用守卫新周期。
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

**辅助轮协议扩展（2026-12-23 登记，ADR-032；细则 §5.13）**：`PrecheckRequest` 增可选 `round_kind`（缺省 `chat`，取值 `chat`/`auxiliary`）；`auxiliary` 时 `reply_id` 为合成轮标识（`aux_` 前缀＋12 位短 ID）、`session_id` 为空，新轮路径只校验主体、模型就绪与生效价格、并发容量，不校验会话存在；`RoundReadResponse` 增 `round_kind` 供恢复扫描与消费方区分。不新增错误码，沿用既有 `BILLING_ROUND_INVALID`／`BILLING_PRECHECK_REQUIRED`／`BILLING_CONCURRENCY_LIMIT` 等。

**团队并发组（2026-12-27 登记；细则 §5.5.2）**：`PrecheckRequest` 增可选 `concurrency_group`（仅 `round_kind=chat` 可带，去首尾空白后 1–64 字符；空串视为无组；`auxiliary` 携带即 400 `GATEWAY_PARAM_REJECTED`）；`business_settle_batch` 增同名可空列（V36，只增不改），预检新轮持久化。顶层执行占用数按 `COUNT(DISTINCT COALESCE(concurrency_group, reply_id))` 计数：同非空并发组的运行中批次共享 1 个 `max_concurrent_runs` 名额（团队内会话轮共占 1 席，各轮仍独立计量封账），无组批次按 `reply_id` 各自占 1 席；同组已有运行中批次时，新成员预检与暂停轮恢复共享既有组名额、不另占席；进入 awaiting_permission/waiting_admission/terminal 仍按执行态释放（组内全部批次离开 running 才释放该组名额）。重复预检按既有归属校验回读冻结快照，`concurrency_group` 不参与归属一致性判定、不改写既有批次。内核在预检与恢复补预检时按官方会话 `team_id` 解析该组（本地库不增列）；轮并发容量与容量等待（§8.18）语义不变。

**内核云端轮客户端边界语义（2026-12-06 权限契约整改登记，D1/D2）**：`RoundBilling.get_round` 按 HTTP 语义三分——404 抛 `CloudRoundUnavailable`（存在性未知，可能跨账号/设备不符/非成员，不得据此推断无轮）；**401 抛 `CloudCredentialInvalid`（凭证失效，认证域）**；其余非 2xx/网络失败/未持有登录态返回 `None`（不可达语义，传输域）。`chat_hitl._acquire_running` 据此映射：`CloudCredentialInvalid`→`credential_invalid`、云端轮终态→`round_terminal`、`None`×2→`admission_unknown`、429→`waiting_admission`。恢复扫描 `round_recovery` 对 `CloudCredentialInvalid` 按不可达降级（不标终态、不虚构 expired），CAS 用读到的 `state_version`（删硬编码 1），已处目标执行态则跳过转换。

## 5.7 平台价的客户端可见（REQ-BILLING-09）

| 项 | 设计 |
|---|---|
| 展示口径 | 全平台只有供应商原价与平台价两套价格（ADR-030 补充边界：相对消耗参考是展示派生值，不是第三套价格）。客户端展示：**常显摘要＝相对消耗参考**（`reference_multiplier`，形如 `0.28×`），悬浮/点击**精简卡片＝模型名＋相对消耗参考＋「仅供比较，实际按用量计费」**；不展开四维平台价、思考模式输出价、最低计费、阶梯与忙闲时段平台价；客户端不显示模型系数、供应商原价、兑换比例、美元价或模型网关成本参数，不出现参考结构单价；套餐页不设价格表或精算器 |
| 展示位置 | 发送框模型选择器**触发器**只显示模型名与箭头，不带价格；**下拉列表每行右侧**显示相对消耗参考；精简卡片在悬浮/点击弹出层中展示；设置中心「模型」页只承载自定义模型、不展示平台模型与平台价（2026-12-24）；无生效平台价时摘要位置显示「价格未配置」 |
| 数据来源与刷新 | 云端 `GET /api/v1/pricing`（公开只读接口，含 `rate_version`、生效时间、四维平台价（字段 `*_credits_per_mtok`）与 `reference_multiplier`，不含供应商原价、画像权重与锚）；登录时、每日、进入相关页面时拉取 |
| 变更生效与通知 | 管理端发布新 `rate_version` → 新轮次按新价计费（历史批次不追溯）；模型偏好页顶公告条+变更前系统通知（默认提前 7 天，管理端可配，载体见 client/ US-CLI-57 通知事件登记表）。平台用量画像变更只改变后续拉取的相对消耗参考，不改变平台价与账单 |
| 数据缺失 | 无生效平台价时显示「价格未配置」，**禁止填假值**（不显示倍率数值）；缺平台价、价格维度未补齐或系数未填时模型不可用，预检返回 `MODEL_NOT_READY`，网关返回 `GATEWAY_MODEL_NOT_FOUND`，不得发起上游请求 |
| 计费形态（REQ-BILLING-11） | 平台价可按阶梯价（按单次请求输入长度）、忙闲时段价（按北京时间 UTC+8 匹配时段/星期）与思考模式输出价计费；法定节假日按空闲未实现，另立事项；客户端不展示阶梯/忙闲时段/思考模式输出价明细，摘要旁不加轻标记，只展示相对消耗参考 |

### 5.7.1 相对消耗参考推导（ADR-030；只用于展示，不参与计费）

- **公式**：`综合价 = input_base×w_in + output_base×w_out + cache_read_base×w_cr + cache_write_base×w_cw`（积分/百万 token）；`reference_multiplier = 综合价 ÷ 锚`。其中 `*_base` 为模型当前生效平台价版本的**四维基础平台价**（未命中任何阶梯/忙闲时段的标准价平台价，积分/百万 token），不含阶梯、忙闲时段与思考模式输出价。
- **权重（平台用量画像 `usage_profile`）**：平台级唯一设置，存 `system_usage_profile` 版本化行（最新 `version` 即当前生效），系统设置「计费设置」维护，管理端 `GET/PUT /api/v1/admin/usage-profile`（operator 鉴权、写审计、可选 `expected_version` 乐观锁）。四组权重非负、和为 1（偏差容忍 `1e-6`），不满足返回 400 `GATEWAY_PARAM_REJECTED`。初始种子行（V28 写入）：`w_in=0.60, w_out=0.40, w_cr=0, w_cw=0`（**综合评估预设，非实测标定**：假设未缓存输入 token 约为输出 4 倍、输出单价约为输入 3～4 倍，费用比约 4:3≈57:43，考虑长上下文文档场景向输入侧微调取整为 60:40；缓存维度权重取 0，因命中率取决于用户负载而非模型固有属性）。
- **锚（固定绝对锚）**：`1.0× ≡ 800 积分/百万 token`（综合价常量，设计登记、不做运营配置面）。含义：综合价为 800 积分/百万 token 的模型倍率恰为 1.0×；当前更贵旗舰模型可大于 1.0×。
- **计算与舍入**：服务端 `reference_multiplier = 综合价 ÷ 800`，保留 4 位小数（`HALF_UP`）随 `GET /api/v1/pricing` 下发；前端展示格式化为最多两位小数并去末尾零（如 `0.2×`、`0.18×`）。若下发值 `> 0` 但保留两位小数后为 0（极小倍率），界面显示 `<0.01×`，**不得显示 `0×` 冒充免费**。四维平台价任一维度为 `null`（原价 missing）时 `reference_multiplier` 为 `null`（公开端点已过滤不完整模型，此为防御性口径）。
- **生效语义**：实时读取最新画像权重计算，**不冻结进价格版本、不进价格快照**；画像保存后不触发平台价重发、套餐重算或历史账单调整（与兑换比例的全量重估严格区分）。变更权重会使全列表相对消耗参考整体变化，属预期行为；同理，兑换比例变更触发的平台级重估会**等比**改变全部模型的相对消耗参考（锚是绝对值，不随比例浮动），也属预期行为。
- **公开端点容错**：`GET /api/v1/pricing` 是免登录公共接口，读不到画像行（V28 已写种子行，属数据异常）时**不得让整个接口失败**——对所有模型下发 `reference_multiplier = null`（客户端按「价格未配置」展示），只有管理端 `GET /api/v1/admin/usage-profile` 才按数据异常报错。
- **边界**：相对消耗参考体现平台价相对差异，因而会间接反映各模型系数差异；但接口与界面均不暴露权重、锚、原价、系数与兑换比例。它不是扣费承诺，悬浮卡须注明「仅供比较，实际按用量计费」。

**价格公告数据半边（2026-11-20 阶段 3 Q-8 裁定登记）**：`GET /api/v1/pricing` 响应含 `upcoming` 字段——未来生效版本（生效时间＋新旧平台价对照）；公告提前天数落配置键 `pricing.announce_lead_days`（管理端可改，默认 7 天）。`pricing.announce_lead_days` 的管理端改值载体＝`GET/PUT /api/v1/admin/pricing-config`（2026-11-20 Q-13 裁定登记；operator 鉴权＋写审计，错误码随实现登记）。`pricing.base_model_id` 与旧相对计价倍率（`rate_multiplier`）不启用；客户端相对消耗参考为 ADR-030 定义的展示派生值，不引用上述已废止概念。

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

**通用设定**：1 积分=¥0.01；模型系数与平台兑换比例用「示例」占位（比例由平台级设置维护，算例数值均为示例），平台价（积分/百万 token）= 原价 × 兑换比例 × 系数；对轮次累计应计使用 `ceil4`，各算例最低费均不超过应计，展示层向上取整。

### 5.10.1 算例 1：缓存命中 + 开启思考（模型 A，国产旗舰示例价）

模型 A 平台价四维单价：输入 1700 / 输出 5100 / 缓存读 170 / 缓存写 2000（积分/百万 token）；`cache_in_prompt_tokens=true`。

一轮实际 usage：`input_tokens=50000`（含缓存读 35000 与缓存写 5000）、`output_tokens=8000`（含思考，`has_thinking=true`）、`cache_write_tokens=5000`：

```
input_billable = 50000 − 35000 − 5000 = 10000
cost = ceil4(10000/1000000×1700 + 8000/1000000×5100 + 35000/1000000×170 + 5000/1000000×2000)
     = 17 + 40.8 + 5.95 + 10 = 73.75 积分
```

说明：缓存命中 70% 使输入侧低于无缓存粗估；思考输出按输出单价计（若配置思考模式输出价则按模式价计）——实际结算以四维平台价为准。

### 5.10.2 算例 2：工具调用循环 + 联网搜索（模型 C，轻量示例价）

模型 C：输入 210 / 输出 840（积分/百万 token），无缓存计价；联网搜索计费项 2 积分/次。
一轮两次模型调用（工具循环）：调用 1 `input=12000,output=600`；端侧工具执行不计费；联网搜索 3 次；调用 2 `input=13000,output=900`。合并为**一个结算批次**：

```
cost = ceil4((12000+13000)/1000000×210 + (600+900)/1000000×840 + 3×2)
     = 5.25 + 1.26 + 6 = 12.51 积分 → 展示 13 积分（向上取整）
明细：两次请求分别 request_id（各 retry_seq=0、seq=1，同一 reply_id），非 token 搜索明细记 non_token_items；每项完成推进累计差额，不等轮末才扣
```

### 5.10.3 算例 3：组织额度硬边界 + 平台尾差 + FIFO

成员本月额度 10000、已用 9950、余量 50；组织 lot 1 剩 30、lot 2 剩 100。预估 99.7 仅提示，实际有效余量大于 0 可发出一次模型调用，不预扣。该调用在流中观测达到 50 时停止所有新调用/工具；已发出的本次模型最终应计 73.75。
- 锁主体与成员额度后用户实扣 min(73.75,130,50)=50，lot 1 扣 30、lot 2 扣 20，组织余额 80，成员 used=10000。
- 平台承担 23.75，批次 accrued=73.75、settled=50、platform_covered=23.75；用户 consume 合计仅 50，额度与余额均不为负。上游实际成本照实单列，不等于平台价尾差。
- 回复标 partial_due_to_credit，无工具循环、无额外模型总结；下次守卫返回 BILLING_QUOTA_EXCEEDED。后续调额或充值不追扣 23.75。
- 个人对照：无成员额度边界且余额 130 时，FIFO 扣 30+43.75，余额 56.25；若个人仅剩 50，实扣仍仅 50，尾差同样平台承担。

### 5.10.4 算例 4：忙闲时段计价（跨时段一轮，REQ-BILLING-11）

模型 A（同算例 1 基础平台价：输入 1700 / 输出 5100 / 缓存读 170 / 缓存写 2000）配置忙闲时段价【示例数值】：闲时（每日 00:00–08:00，weekdays=[]，北京时间 UTC+8）输入 850 / 输出 2550（积分/百万 token）。某轮会话 23:30 发起、跨零点返回：

| 调用 | 发生时刻（网关记录） | 命中时段 | 采用单价 |
|---|---|---|---|
| 调用 1（输入 20000 / 输出 3000，无缓存） | 23:35 | 未命中闲时 → 标准价 | 1700 / 5100 |
| 调用 2（输入 30000 / 输出 5000，无缓存） | 00:10 | 00:00–08:00 闲时 | 850 / 2550 |

```
调用 1 raw = 20000/1000000×1700 + 3000/1000000×5100 = 49.30；累计应计=ceil4(49.30)
调用 2 raw = 30000/1000000×850 + 5000/1000000×2550 = 38.25；累计=ceil4(49.30+38.25)=87.55，本次差额=38.25
合计   = 87.55 积分（同一结算批次；对照无忙闲时段价 = ceil4(20000/1000000×1700+3000/1000000×5100+30000/1000000×1700+5000/1000000×5100)=34+15.3+51+25.5=125.80，节省 30.4%【示例】）
```

要点：一轮内两段调用**各自按调用发生时刻（北京时间 UTC+8）匹配**；预检发生在 23:30（标准价）故预检金额高于实际结算，差额属预估口径偏差，不构成多扣。

## 5.11 验收判据（对应 REQ-BILLING）

| 需求 | 判据 |
|---|---|
| REQ-BILLING-02 | 预检先 open，每调用推进，轮末 closed；始终 1 批次+N 明细。两调用 raw=0.10001/0.10001、轮最低费=1 时累计应计均为 1，第二次差额为 0，封账不再扣；跨价时段/调价回算只用快照 |
| REQ-BILLING-03 | 绕过客户端直调网关：无轮、伪账号/设备/主体、closed 重放各拒绝且上游请求数为 0；耗尽只完成已发单次调用，后续工具/重试/总结/记忆调用数为 0 |
| REQ-BILLING-04 | 100 并发注入共享主体和成员额度：用户累计实扣不超过初始余额/余量，剩余额度不负；其他在途已观测消耗影响新准入。重复终态、流断、网关重启、事件漏报/伪造均无双扣；账本 UPDATE/DELETE 拒绝（MySQL 待实测） |
| REQ-BILLING-05 | 个人/组织互不侵占；组织余额为 0 或成员月额度为 0 独立阻断。算例 3 实扣 50、平台 32.25、used=10000；充值不补扣，平台承担不混用户 consume/额度，实际成本独立可查 |
| REQ-BILLING-09 | 客户端常显摘要为相对消耗参考（`reference_multiplier`）；悬浮卡只给模型名＋相对消耗参考＋「仅供比较，实际按用量计费」，不展开四维平台价与计费形态明细；不显示模型系数/原价/兑换比例/画像权重/锚，不出现参考结构单价；缺失显示「价格未配置」且不显示倍率数值，禁假值；变更公告与新版本生效时点断言 |
| REQ-BILLING-10 | 注册即自动发放体验批次一次；重复注册（同邮箱）不重复发放；体验额度限额（模型集/档位）在预检生效；用尽走常规拦截与转化引导 |
| REQ-BILLING-11 | 忙闲时段规则发布重叠被拦截（红验）；时段按北京时间（UTC+8）匹配、起止相同被拒绝；跨零点两段调用按各自时刻分价（算例 4 固化为单测）；无命中回落标准价；预检按当前时段估价；客户端不展示阶梯/时段平台价明细（见 §5.7）；法定节假日按空闲未实现，另立事项 |
| 模型定价（无源 REQ） | 供应商原价四维三态与 0 语义（0 只表示真免费，未提供不视作免费/不适用）；`price_unit` 仅受理 `每百万tokens`；新添加模型缺系数不可用、改系数生成新版本；平台价 = 原价 × 兑换比例 × 系数（积分/百万 token）；阶梯按单次请求输入长度生效；思考模式输出价按是否输出思考过程判定；缓存写入两档有效期不支持；Batch/优先档/并发限制不纳入计费 |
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

## 5.13 轮外调用：辅助轮与向量模型计价（2026-12-23 目标态，ADR-031/ADR-032/ADR-034）

### 5.13.1 辅助轮（M5）

- **适用与归属**：轮外模型调用（记忆整理、文档嵌入与检索）建独立辅助轮；记忆写回仍在聊天轮内归属当前轮，不另建轮；聊天轮内的压缩、标题等既有辅助调用归属当前轮的口径不变；自定义模型（含本地档，M3）不建轮、不计费（沿用免计费口径）。
- **标识与建轮**：辅助轮以合成轮标识 `reply_id`（`aux_`＋12 位 base32 小写，`^aux_[a-z2-7]{12}$`，内核生成）＋真实 `space_id`＋真实 `model_id` 建轮，`session_id` 为空；批次 `round_kind='auxiliary'`，聊天轮（含官方内部唤醒/委派轮）`round_kind='chat'`（缺省）。复用 `POST /api/v1/billing/rounds`：`PrecheckRequest` 增可选 `round_kind`；辅助轮新轮路径只校验主体（账号/设备、组织空间主体与成员资格、模型许可）、模型就绪与生效价格、并发容量，不校验会话存在；同 reply_id 重复预检沿用归属校验（account/device/space/round_kind，session 为空）并返回冻结快照、不延长租期；closing/closed/stopped/expired 拒绝不重开。
- **生命周期与租期**：建轮（预检）→ 逐调用带 `X-UWork-Reply-Id`（合成轮标识）与 `X-UWork-Request-Id` 经网关（按调用类型走对话补全或统一嵌入出口）→ 显式收口（`POST /api/v1/billing/rounds/{reply_id}/close`）。租期固定 2 小时（`expires_at = opened_at + 2 小时`），**不续期**，无续期端点或参数；超长任务须分批新建辅助轮或按文档分轮。过期沿用既有租期扫描收敛（`stop_reason=expired`、`finished_reason=interrupted`、`execution_state=terminal`、`status=closing`）。辅助轮无 HITL，不进入 `awaiting_permission`；预检成功即 `execution_state=running`，收口即 `terminal`。
- **并发**：辅助轮占用主体并发名额，与聊天轮共用同一 `max_concurrent_runs` 计数（`execution_state=running` 且未过期的批次计数，不设独立并发池或专用配额）；满额按既有 `BILLING_CONCURRENCY_LIMIT`（429，detail 含当前占用与上限）拒绝；记忆整理与文档导入的调度由内核避免与对话并发抢占上限（内核侧登记）。
- **与聊天轮的区分口径（实施前定稿口径）**：`business_settle_batch.round_kind`（`chat`/`auxiliary`）为权威区分，随 `GET /api/v1/me/billing/rounds/{reply_id}` 轮读响应 `round_kind` 下发；`reply_id` 的 `aux_` 前缀与 `session_id` 为空为第二判据。辅助轮没有官方会话与官方回复：内核恢复扫描只对 `round_kind='chat'` 轮做官方探测，不得对 `auxiliary` 轮按官方终态推断收口；辅助轮仅按云端轮读状态与租期过期收敛，并由创建方显式 close；云端租期扫描照常兜底。
- **账务同构**：辅助轮与聊天轮使用同一 `business_settle_batch`／`business_gateway_call_record`／`business_usage_record`／`business_credit_ledger_entry` 结构（一轮 1 批次＋N 明细，按 `reply_id` 归属与出账），usage 明细 `source` 取既有值（记忆整理 `memory`、嵌入 `embedding` 等）；不新建第二套轮表。错误码不新增，沿用 `BILLING_ROUND_INVALID`（归属不符/终态/过期）、`BILLING_PRECHECK_REQUIRED`、`BILLING_CONCURRENCY_LIMIT`、`BILLING_SUBJECT_SUSPENDED`、`MODEL_NOT_READY`、`BILLING_CALL_REPLAYED` 与网关码面。

### 5.13.2 向量模型计价（M2/M3/M4）

- **范围与收费归属**：平台向量模型（descriptor `purpose=embedding`、`billing_profile=embedding_input`）经统一嵌入出口（§6.5.6，ADR-031）调用并按模型价格计费；记忆写回、记忆整理、文档嵌入与检索的平台模型调用均纳入计费（写回在聊天轮内归属当前轮；记忆整理与文档嵌入/检索在辅助轮内归属该辅助轮）。自定义模型（含本地档向量模型）本机直连、不经云端中继、不建轮、不收费（M2/M3，ADR-034）。
- **计价维度（不新增维度）**：沿用 §5.4 现有四维价格结构，不新增计价维度；向量模型只按输入维度计费：`input_tokens` 取归一后的嵌入输入 token（§6.5.6 用量归一），`raw_i = input_tokens / 1,000,000 × input_uncached_credits_per_mtok`；缓存读、缓存写、输出维度为 `not_applicable`（不参与就绪判定、平台价为 null），思考模式输出价、阶梯与忙闲时段不适用（嵌入无输出、不触发思考模式）。其余规则（每轮累计差额、`ceil4`、最低计费 `min_charge_credits`、封账与对账）全部沿用 §5.4.2/§5.5。
- **平台价要求**：向量模型须有生效平台价（§6.5.6）：输入维度有有效平台价，其余无用量三维为 `not_applicable`（不得写成 `declared_free`）；任一适用维度 `missing` 即告警态 `price_incomplete` 不可用，未配平台价时预检拒绝（`MODEL_NOT_READY`；无生效价格时 `BILLING_ROUND_INVALID`，detail 含「模型无生效价格」）。重排模型（`billing_profile=rerank_input`）价格口径同向量模型：仅输入维度适用、按 `source=rerank` 的输入用量结算。价格版本新发布时必须携带非空 `billing_profile`；历史 NULL profile 版本不得用于新调用（状态 `price_profile_mismatch`，按当前描述重新发布平台价后恢复）。
- **预检与切换**：辅助轮预检冻结本轮获准模型的完整平台价集（§5.5.2-1，快照携带 `billing_profile`），换模型不沿用他模型价格；账号级向量模型切换后既有计费批次按各自冻结快照结算，不追溯历史账单（切换语义与索引重建由内核侧登记）。

### 5.13.3 决策模型计价（2026-12，ADR-044/045）

- **范围与收费归属**：平台决策模型（descriptor `purpose=decision`、`billing_profile=decision_input`）经统一决策出口（§6.5.8）调用并按模型价格计费；自定义决策模型（含内网端点，§8.19.3）本机直连、不经云端中继、不建轮、不收费。轮内判断（知识库检索相关性过滤、权限确认风险辅助）归属当前聊天轮 `reply_id`，不新建辅助轮；轮外批量决策（后续阶段）按 §5.13.1 建独立辅助轮；决策调用计费与其触发的后续辅助轮（如未来记忆整理 `auto_dream`）计费相互独立。
- **计价维度（不新增维度）**：沿用 §5.4 四维价格结构，不新增计价维度；决策模型只按输入维度计费：`input_tokens` 取归一后的决策输入 token（§6.5.8 `UsageNormalizer.normalizeDecision`，认 `input_tokens`，缺则 `prompt_tokens`/`total_tokens`；输出/缓存/思考明确 0），`raw_i = input_tokens / 1,000,000 × input_uncached_credits_per_mtok`；缓存读、缓存写、输出维度为 `not_applicable`（不参与就绪判定、平台价为 null），思考模式输出价、阶梯与忙闲时段不适用（不得写成 `declared_free`）；无可用输入记 `unknown`（不扣用户、平台承担并告警，§5.4.2）。其余规则（每轮累计差额、`ceil4`、最低计费 `min_charge_credits`、封账与对账）全部沿用 §5.4.2/§5.5。
- **平台价要求**：决策模型须有生效平台价且仅输入维度适用，否则预检拒绝 `MODEL_NOT_READY`（无生效价格时 `BILLING_ROUND_INVALID`，detail 含「模型无生效价格」）、网关 `GATEWAY_MODEL_NOT_FOUND`（附 `reason` 与 `model_state`），不发起上游请求；价格版本新发布必须携带非空 `billing_profile`，历史 NULL 版本不得用于新调用（§6.5.7）。
- **用量明细与来源**：`business_usage_record.source='decision'`（§5.4.3 D-19 与 §5.13.1 source 清单新增 `decision`）；预检冻结本轮获准模型（含账号级决策模型）平台价快照（§5.5.2-1）；`source` 清单与辅助调用归因口径沿用既有网关链路，不新增第二套结算表。

---


## 5.14 设置中心计费读面与原订单续付（US-CLI-203/204；2026-12 基础设置补齐轮）

> 本节是客户端「套餐与积分」设置页读面与续付链的唯一登记处。**不新建账本、支付或任务运行机制**：余额概览扩展既有余额读面，不新增 summary 余额真源；续付只重取原订单渠道凭据，不再次创建订单。

### 5.14.1 读面端点登记

| 端点 | 参数 | 数据来源与返回 |
|---|---|---|
| `GET /api/v1/me/balance`（扩充既有读取） | 无；本人账号 | 同一读取内返回有效批次 `amount/remaining/source/plan_snapshot_id` 与来源分组；**有效已耗尽批次包含**，作废/过期排除；`balance` 仍为有效 `remaining` 之和。所有余额消费者同源，不新增概览余额真源 |
| `GET /api/v1/me/billing/rounds` | `page=0`、`size=20`（`size∈{5,10,20,50,100}`；页面缺省传 5）、`from`/`to`/`model_id`/`kind` 可选 | 本人 account 主体结算批次分页；返回 `reply_id/session_id`/时间、状态、模型列表、`round_kind`、用户实扣与平台承担、精度摘要 |
| `GET /api/v1/me/ledger`（扩充既有读取） | 原 `page/size`；新增 `from`/`to`/`type` | 既有账本＋平台尾差读面；同过滤用于 `items` 与 `count`；行键命名空间为 `ledger:{id}` 与 `platform:{reply_id}`，不改变 `delta` |
| `GET /api/v1/me/orders` | `page/size/status`（`size∈{5,10,20,50,100}`） | 仅本人个人订单；返回订单与套餐快照名称、周期、金额/币种、状态、`created_at`/`paid_at` 与冲突说明；不含组织总账或他人订单 |
| `GET /api/v1/orders/{id}`（保持） | 原 `id` | 只读状态与金额；不请求渠道支付凭据，不改订单 |
| `POST /api/v1/orders/{id}/payment`（保持） | 原订单 `id`，**无商品/金额参数** | 校验本人、`created`、原快照与订阅前置后调用既有 `credentialFor`，返回原订单金额/币种与渠道二维码；`paid`/`closed`/`payment_conflict` 禁止再取；不替换 `out_trade_no` |

- **来源分组**：有 `plan_snapshot_id` 的 `purchase` 为套餐基础、有 `plan_snapshot_id` 的 `bonus` 为套餐赠送、`trial` 为体验，其余有效批次为其他；不只比较当前订阅快照。
- **概览同源**：概览、余额与来源分组使用扩展 `balance` 的同一快照；读取失败不拼旧余额或假分母。

### 5.14.2 金额、类型与精度口径

- **轮金额真源**：轮总实扣直接读 `settled_credits`，平台承担直接读 `platform_covered_credits`；主/辅助类型只取 `batch.round_kind`；模型按本页 `reply_ids` 批量关联 usage 去重，精度复用 `RoundService.precisionSummary` 的同一规则并批量计算。**不逐行 SQL/N+1，不对累计 usage 重算金额**；同一轮跨模型/批次只一行，辅助轮独立成行。
- **无 usage 的真实轮**为零实扣、空模型、`unknown`；混合来源不改变 `round_kind`。
- **日期边界**：明确带时区时间，`from` 含、`to` 不含；页面日期结束日转换为下一日零点。参数绑定、枚举白名单，不用字符串拼 SQL。
- **分页与排序**：页码非负、`size` 白名单、`from<to`；轮列表按时间与 `reply_id` 倒序，账本按来源排序位与事件唯一键稳定排序；`items`/`count` 使用相同过滤与读取快照。**新数据插入不承诺 offset 历史快照**；固定数据集必须无重行/丢行，刷新后越界页回最后有效页。
- **非法参数**按既有 RFC 9457 拒绝，前端不裁剪不合法参数冒充成功。

### 5.14.3 原订单继续支付

- 续付**不得**用新 `createOrder` 模拟（不同配置版本/订阅变化会产生错误意图）；只复用原渠道能力与原 `out_trade_no`。
- 有效期有真实字段才下发 `expires_at`，否则为未知且**不画倒计时**；重取失败显示实际错误，不改未支付状态、不自动生成替代订单。
- 所有非 `created` 状态停止轮询。现行升级回调复算与 `payment_conflict` 处置保持；扫码前明示金额可能复算，**不能承诺锁价**。
- 客户端删除本地差价自算（`upgradeDue`）与「按价格相等猜续费商品」的分支；金额一律取服务端订单，不新增本地精算器。

### 5.14.4 本机任务名关联（不上云）

- 任务名称只在本机按页批量关联：内核 `POST /v1/chat/sessions/lookup`（本页去重 `session_ids`，上限 100）以本机票据与当前账号校验，一次查询已存在的 `session_id`/`agent_id`/`title`，只回存在项；不读文件、不对云上传、不拉全量侧栏。
- 客户端**不上传会话标题、请求正文或文件路径**到云端账单；`lookup` 失败只保留费用并提供重试，不拿最近任务名或其他账号缓存替代。点击前仍校验本机会话存在，不恢复或自动运行。

### 5.14.5 本轮不提供的入口

不提供积分单购、资源包入口、虚假奖励、折扣、盲盒或不存在的权益；不删除云端其他商品类型与组织购买规则，不变更扣费、退订、退款规则。
