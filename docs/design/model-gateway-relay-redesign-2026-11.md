# 模型网关中继链路重设计

> 元信息：角色=模型网关中继链路（准入之后的路由、发送、失败处置、用量归一、重放、可观测）重设计｜状态=**已实施并合入 main（2026-11-29，验证证据见 §14）**，实施计划见 [model-gateway-relay-redesign-2026-11.md](../plans/model-gateway-relay-redesign-2026-11.md)｜日期=2026-11-28（2026-11-29 实施）
> 上游真源：[software-design.md](software-design.md) §5.4、§5.5、§6.3、§6.5、§6.9；本文件是重设计真源，实施前须先按 §10 把变更登记回 software-design.md。
> 依据：[模型网关设计审计](../reports/audit-model-gateway-design-2026-11.md) G-01～G-14。
> 范围：`uwork-server` gateway 包中继链路，加内核网关客户端两处配套改动。BYOK 独立通道除用量解析改调归一点外不动；渠道与模型管理面、包结构迁移不在范围（见 [包结构整改计划](../plans/server-package-structure-2026-11.md)）。
> 交付边界：本文件批准后出实施计划；执行排在自定义模型整改并行泳道合并之后。产品尚未发布，不保留新旧两套逻辑，不做兼容期。

---

## 1. 目标与不变量

**目标**：中继链路按职责切分；用量解析全链路只留一处；失败处置有矩阵、有退避、有渠道健康度；重放有可用契约；有指标与访问日志；删掉已退化为全局白名单的逐渠道透传列表。

**不变量（本设计不得改变）**：入口协议与路径；请求头 `X-UWork-Reply-Id`、`X-UWork-Request-Id`；成功响应形态；计费列与结算算法（§5.4）；既有错误码语义；响应侧逐帧原样中继；未登记顶层字段显式拒绝；调用持久化先于上游发送；失败尝试不计费；云端不落会话正文。

---

## 2. 组件与职责

| 组件 | 只负责 | 不负责 | 审计项 |
|---|---|---|---|
| `GatewayRelayService` | 编排时序：解码→预检→准入→重放→尝试环→中继→收尾 | 任何字段解析与失败判定 | 结构 |
| `UsageNormalizer` | 上游用量 JSON → `NormalizedUsage(input, output, cacheRead, cacheWrite, reasoning, precision, sourceForm)`；按字段形态探测，不按供应商标识 | 计价、落库 | G-01 |
| `FailureClassifier` | 阶段×状态码 → `RETRY_SAME / SWITCH / FAIL_USER / FAIL_PLATFORM / FAIL_STREAM` | 退避计时、健康度 | G-03、G-13 |
| `Backoff` | 重试间隔：500 毫秒起倍增、上限 8 秒、抖动 ±20%、尊重 `Retry-After`（上限 30 秒）；常量在代码，不设配置面 | 重试次数 | G-04 |
| `ChannelHealth` | 每渠道 10 分钟滑动窗口；连续失败 3 次冷却 60 秒；401/403 视为计满；探活成功复位；**只影响候选排序，不硬门**（候选全部冷却时按原序放行）；排序在路由阶段、准入之前生效；内存态；状态同步到渠道健康度仪表 | 持久化、告警通道 | G-05 |
| `AttemptRunner` | 候选循环：按准入落库的候选序逐候选编码 → 发送 → 交 `FailureClassifier` 裁决 → 重试或切换；每次尝试独立 `retry_seq` 先落库 | 准入、排序、结算 | G-06 |
| `ReplayResponder` | 重放裁决的响应契约 | 裁决本身（仍在 `AdmissionService`） | G-02 |
| `GatewayMetrics`＋访问日志 | 指标与每次调用一行结构化日志 | 请求级追踪、正文 | G-11 |

现有 `AnthropicUsageAccumulator` 降为 `UsageNormalizer` 的 Anthropic 策略；`ErrorClassifier`、`RetryPolicy` 并入 `FailureClassifier`、`Backoff` 后删除。

---

## 3. 数据流

1. 解码：全局 DTO 白名单（`GatewayChatRequest` 的 28 个字段、`AnthropicMessagesRequest` 的 8 个字段）；未知顶层字段 400 `GATEWAY_PARAM_REJECTED`。
2. 预检：入口协议与候选协议一致；**任一候选可编码**即放行，全部不可编码才 400。
3. 准入：不变（四关联、会话逐调用复查、幂等、守卫与落库同事务、每尝试冻结价格与成本）。候选在准入前按健康度排序，准入记录的首渠道与成本因此等于实际首次发送（软件设计 §6.5.5 既有不变量）。
4. 重放：裁决为重放 → 409 `BILLING_CALL_REPLAYED`（§6）。
5. 尝试环：`AttemptRunner` 按准入落库的候选序逐候选编码并发送；首字节前的失败按 §5 处置；首字节后不再重试、不再切换。
6. 中继：逐帧原样写出；每帧经 `UsageNormalizer` 取累计值做流中观测（无 usage 帧按已收字符估算，现行规则不变）。
7. 收尾：归一最终 usage → `MeteringEndpoint` → 结算；写一行访问日志与指标。尝试环终局失败（上游拒绝用户参数、候选穷尽、均无该模型）同样是已准入的调用，同样写一行访问日志与结果指标。

---

## 4. 用量字段面（唯一登记处）

| 维度 | 识别顺序（按出现先后取第一个命中的字段） | 入账 |
|---|---|---|
| 输入 | `prompt_tokens` → `input_tokens`（Anthropic） | 是 |
| 输出 | `completion_tokens` → `output_tokens`（Anthropic `message_delta`） | 是 |
| 缓存读 | `prompt_tokens_details.cached_tokens` → `prompt_cache_hit_tokens` → `cache_read_input_tokens` | 是（§5.4.2 四维单价） |
| 缓存写 | `cache_write_tokens` → `completion_tokens_details.cached_creation_tokens` → `cache_creation_input_tokens` | 是 |
| 推理 | `completion_tokens_details.reasoning_tokens` | 否，运营参考 |
| 精度 | 输入可识别＝`measured`；否则 `unknown`，不扣用户、平台承担、计数告警（§5.5.3 现行规则） | — |

Anthropic 流式：`message_start` 吸收输入与缓存读写，`message_delta` 归并输出（现行累积逻辑）。流中观测与最终结算消费同一个归一结果；BYOK 路径的用量解析改调本组件。六家预设真实用量帧的字段形态在实施前用 PoC-2 口径各抽一份核实并补进金样本（§11）。

---

## 5. 失败处置矩阵

| 阶段 | 上游表现 | 分类 | 动作 | 候选穷尽后 |
|---|---|---|---|---|
| 首字节前 | 网络、超时、408、429、5xx | `RETRY_SAME` | 同渠道重试一次（`Backoff`）→ `SWITCH` | 503 `GATEWAY_CHANNEL_UNAVAILABLE` |
| 首字节前 | 401、403 | `FAIL_PLATFORM`（渠道） | 渠道计满冷却、立即切换、写渠道故障审计 | 503 同上 |
| 首字节前 | 404 | `FAIL_PLATFORM`（渠道×模型） | 该组合冷却、切换 | 404 `GATEWAY_MODEL_NOT_FOUND` |
| 首字节前 | 400、413、422 | `FAIL_USER` | 不重试、不切换、健康度不动 | 4xx `GATEWAY_UPSTREAM_REJECTED`，附 `http_status` 与脱敏摘要 |
| 首字节后 | 断连、空闲超时 | `FAIL_STREAM` | 现行收尾 | 按已产生用量结算 |

- 同渠道重试上限沿用渠道 `max_retries`；切换前守卫复检不变（PoC-5，含编码失败引起的切换）。
- 失败响应体一律关闭（释放连接并取消体流看守）；只有用户参数错误读取错误体取摘要，其余失败立即处置，不被「已发错误头、错误体停滞」的上游拖到空闲超时。中断不是上游失败：恢复中断标记直接上抛，不进入重试与退避。
- 错误摘要透传：只取上游 `error.message` 首行、截 200 字回给客户端；不落日志、不进审计。
- 体流空闲超时默认由 60 秒提到 180 秒，PoC-3 实测推理模型首 token 静默分布后再定；看守机制本身不变。
- 新增错误码 `GATEWAY_UPSTREAM_REJECTED`、`BILLING_CALL_REPLAYED`；`GATEWAY_UPSTREAM_ERROR` 按新矩阵已无产生路径，随之删除并从 §6.9 登记（产品未发布，不保留旧码；内核无引用）。

---

## 6. 重放契约

- 同 request_id 且摘要与归属一致 → 409 新码 `BILLING_CALL_REPLAYED`；不一致 → 现行 409 `BILLING_CALL_CONFLICT`。不再返回 200 标记体。
- 内核网关客户端关闭 SDK 自动重试：`GatewayChatModel.__init__` 设 `max_retries=0`（官方模型类公开构造参数），Anthropic 协议的网关客户端同步（实施前核对该子类是否存在）。内核自身单次重试是新一轮模型调用、新 request_id，不受影响。
- 用户文案由网关 ProblemDetail 的 `detail` 直接承载（中文可读）；内核没有集中的网关错误码映射层（`errors.py` 只映射内核自产错误），不为此新建映射，SDK 会把 `detail` 原文带出。

---

## 7. 可观测

- 依赖：actuator＋micrometer；指标端点只在既有内网边界暴露，不新增公网面。
- 指标：`uwork.gateway.call.duration`（结果、协议、是否流式）；`uwork.gateway.attempt`（结果、渠道）；`uwork.gateway.retry`、`switch`、`replay`、`conflict`、`reject`（错误码）、`channel_fault`（原因）；`uwork.gateway.channel_health`（渠道）。
- 访问日志：每次调用一行 JSON——request_id、reply_id、model_id、channel_id、protocol、stream、attempts、outcome、http_status、ttfb_ms、total_ms、input/output/cache_read/cache_write tokens、precision；不含任何正文、提示词、上游原始响应。结果取值 `ended／interrupted／rejected（上游拒绝用户参数）／unavailable（候选穷尽或均无该模型）`；`http_status` 为回给客户端的状态；`ttfb_ms` 为上游受理时延，未到达上游受理的失败为空。`reject` 按错误码计（`GATEWAY_PARAM_REJECTED`、`GATEWAY_UPSTREAM_REJECTED`），`conflict` 计同 request_id 异摘要，`channel_health` 由渠道健康度状态变化时登记、按需读取。
- 渠道故障写审计事件（operator 可见），复用 `system_audit_event`。

---

## 8. 减法清单

- 删除逐渠道 `passthrough_fields` 与 `rename`：`ParamMapping`（保留 `protocol` 常量）、`ChannelJson` 的映射解析、种子的 `param_mapping`、`ChannelAdapterService` 的 `CUSTOM_*` 两张表。
- 六家预设的 `thinking` 说明移入 PoC-1 金样本请求测试（每家一组「该渠道已验证字段」的请求体）。
- `ErrorClassifier.SWITCHABLE`、分类时的占位 `Exception`、`GatewayController` 两处 `new ObjectMapper()` 一并清理。
- G-08（模型适配种子的 `context_size`、`level_map` 与官方能力卡重复）本轮只登记不动：它改的是 `/api/v1/models` 跨端字段面，待 BYOK 泳道合并后另议。

---

## 9. 内核配套改动

- `uwork_kernel/billing_round.py` `GatewayChatModel.__init__`：`kwargs.setdefault("max_retries", 0)`；`uwork_kernel/custom_models.py` `ByokAnthropicGatewayModel.__init__` 同样一行（`ByokGatewayChatModel` 继承前者，自动生效）。
- 不新建错误文案映射：网关 `detail` 即用户文案（§6）。
- 过内核门禁：`make kernel-test`、`make kernel-lint`、`make guardrails`。

---

## 10. 设计回写清单（实施前先登记）

| 落点 | 内容 |
|---|---|
| software-design §5.4.2 | 用量字段面登记表（§4） |
| software-design §5.5.2 | 重放契约：409 `BILLING_CALL_REPLAYED`；内核关闭 SDK 自动重试 |
| software-design §6.5.2 | 错误分类矩阵替代「错误码分类决定重试/切换/直传」 |
| software-design §6.5.4 | 删除逐渠道透传白名单与字段改名的口径；白名单＝入口 DTO 字段面 |
| software-design §6.5.5 | 渠道健康度（内存态、仅排序）与退避常量 |
| software-design §6.9 | 新错误码两项；空闲超时 180 秒；指标与访问日志字段面 |
| architecture §13.6 | 可观测护栏：访问日志零正文扫描用例 |

---

## 11. 测试与验收

- 单元：`UsageNormalizer` 金样本向量（OpenAI 标准、DeepSeek、Moonshot、Anthropic 非流式、输入不可识别）与「未知形态→unknown」哨兵，新增字段形态未配向量即红；Anthropic 流式分帧经累积器归一（`AnthropicUsageAccumulatorTest`）；DashScope 与六家真实缓存字段形态待 O-4 核对后补向量；`FailureClassifier` 矩阵全分支；`Backoff` 可注入休眠器；`ChannelHealth` 窗口、计满、复位、全冷却放行；预检「任一候选可编码」。
- 集成（沿用 `FakeUpstreamServer`）：401 切换＋冷却＋审计，且准入记录的首渠道等于实际首次发送；429 带 `Retry-After` 的退避；404 渠道×模型冷却、穷尽 404；400 得 4xx `GATEWAY_UPSTREAM_REJECTED`、不切换、健康度不动、摘要只回客户端，全量日志事件与审计行零正文（GUARDRAIL-GW-01）；重放在流式与非流式下均 409；候选穷尽与上游拒绝同样留访问日志与结果指标；指标随调用落表（reject／conflict／replay／call.duration／attempt／channel_health）；首候选不能编码而次候选能时成功；空闲 180 秒下慢首 token 不被杀；指标端点可达。
- 真实账单字段核对：实施前抽六家预设各一份真实用量帧补金样本。
- 内核：两类网关客户端 `max_retries=0` 单测；两条错误文案映射用例。
- 验收：`make cloud-test`＋全量 `it` 组绿；`make kernel-test`、`make kernel-lint` 绿；`make guardrails` 绿；PoC-1、PoC-3、PoC-5 在新链路上复跑通过。

---

## 12. 实施顺序与门禁

| 步 | 内容 | 门禁 |
|---|---|---|
| 0 | 等并行泳道合并；按 §10 回写设计 | `make check` 基线绿 |
| C | 可观测与测试底座：actuator＋micrometer、访问日志、`FakeUpstreamServer` 补能力 | 指标可达；零正文扫描用例绿 |
| A | `UsageNormalizer` 替换四处解析；真实账单字段核对 | 金样本向量绿；PoC-2 口径核对无差异 |
| B | `FailureClassifier`、`Backoff`、`ChannelHealth`、`AttemptRunner`、`ReplayResponder`、内核配套 | 矩阵集成用例绿；PoC-5 复跑 |
| D | 减法清单 | PoC-1 金样本请求测试绿 |

每步独立提交与验收；新组件先进现有 `gateway` 包，包结构整改合并后再迁入 `modelgateway/relay`。

---

## 13. 开放项

| 编号 | 项 | 处置 |
|---|---|---|
| O-1 | G-08 种子字段与官方能力卡重复 | 登记，待 BYOK 泳道合并后另议 |
| O-2 | 多实例部署下的渠道健康度 | 演进位；当前单部署面，内存态足够 |
| O-3 | 空闲超时 180 秒 | PoC-3 实测后定 |
| O-4 | 六家预设真实缓存字段形态 | 实施前核对 |
| O-5 | Anthropic 协议网关客户端子类是否存在 | 实施前核对 |

---

## 14. 版本与变更

- v1（2026-11-28）：首版。逐节确认中的三处修正：不做新旧双算（产品未发布，不保留两套逻辑）；用户参数错误改 4xx 新错误码；空闲超时默认 180 秒。
- v2（2026-11-29）：已实施（分支 feat/gateway-relay-redesign，17 个任务全部落地；Task A4 真实账单字段核对与 make poc-gateway 因无上游密钥未跑，登记待办）。验证证据（分支末端逐项单跑真实退出码）：make guardrails=0、paths-check=0、kernel-lint=0、kernel-budget=0、client-check=0、console-check=0、cloud-test=0（176 例）；make kernel-test=2 与 make full-it=2 的红均为基线（main=200d398）既有且与本分支改动无关：内核侧＝business_space 缺 color/icon 的本地库迁移缺位（4 ERROR）＋模型适配种子清空引发的 MODEL_NOT_READY 等（6 FAILED，改前后集合逐项一致）；IT 侧＝OpsConsoleFlowIT 迁移链计数 8≠6、DualProductLineIT 未登记 BYOK 四端点、CloudSchemaIT 迁移断言，另 DeviceIT.指纹与公钥不一致拒绝为既有偶发（Ed25519 每轮随机、指纹末字符篡改遇原值末位恰为 0 即恒过，1/16 概率，基点复跑即绿）。make check 因 kernel-test 段既有红中断，故按逐项单跑口径验收；PoC-1 金样本流程门由 GoldenRequestIT 承担。
- v3（2026-11-29，合并前系统化复审）：修正 §2/§3 的候选排序位置——健康度排序在路由阶段、准入之前生效，使准入记录的首渠道与成本恒等于实际首次发送（原稿把排序放在尝试环内，与软件设计 §6.5.5 既有不变量冲突）；§5 补失败响应体与中断处置；§7 补访问日志结果取值、`ttfb_ms` 口径与计数器接线；§11 测试清单按实际覆盖更新（DashScope 与六家真实缓存字段形态仍待 O-4）。发现与处置全表见实施计划「合并前系统化复审处置」。随复审同步适配运营端控制台：供应商预设不再携带 `thinking` 说明、渠道预检/同步失败改 503 `GATEWAY_CHANNEL_UNAVAILABLE`。复审后门禁（最终代码逐项单跑真实退出码）：make guardrails=0、paths-check=0、kernel-lint=0、kernel-budget=0、client-check=0（502 例）、console-check=0（232 例）、cloud-test=0；make kernel-test=2（10 项红与基线失败集合逐字一致）、make full-it=2（529 例 3 失败，即上述基线三红、原因同形；DeviceIT 偶发本轮未触发）——相对基线零新增失败。
