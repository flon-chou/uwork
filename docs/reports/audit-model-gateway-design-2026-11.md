# 模型网关设计审计（2026-11）

> 元信息：日期=2026-11-28｜类型=设计审计（证据级）｜状态=**审计交付，待用户选定要处理的问题子集**；本报告不改代码与设计文档。
> 触发：用户认为「现在的模型网关需要重新评估实现和设计，太多自定义的功能」，要求深入调研、不要片面。
> 范围：`uwork-server` gateway 包主链——设备与网关令牌、渠道与模型管理、准入、路由、中继、计量；**不含** BYOK 独立通道（`ByokCallRepository`、`ByokGatewayIT`）与内核侧。
> 方法：① 软件设计 §5.4、§5.5、§6.3、§6.5、§6.9、§9.2 对网关的职责逐条对照代码；② 以设计 §6.2、§6.4 已取证的 new-api、LiteLLM、Higress 能力面作为业界基线；③ 通读 `GatewayController`、`AdmissionService`、`MeteringEndpoint`、`UsageObserver`、`GuardService`、`ChannelRouter`、`ErrorClassifier`、`SafeUpstreamHttp`、`UpstreamClient`、`ChannelAdapterService`、`GatewayCodec` 与两份种子；④ 测试覆盖关键词扫描。
> 证据纪律：【实证】＝读到源码或原文；【推断】＝基于资料推理；【待实测】＝需真实上游或 PoC 验证。每条发现标注归类：**设计如此**（有裁定依据）、**实现漂移**（偏离设计）、**设计缺口**（设计与代码都没考虑）。

---

## 1. 结论速览

| # | 结论 | 等级 |
|---|---|---|
| A | **资金守卫与幂等这条主轴实现扎实**：四关联准入、登录会话逐调用复查、request_id 唯一键兜底、守卫与落库同事务、持久化先于发送、失败尝试不计费、候选快照切换前守卫复检。这部分是产品刚需，不是过度自定义。 | 实证 |
| B | **问题集中在四类**：计费口径（缓存字段识别面窄）、失败路径语义（重放无可用响应、上游 4xx 一律不切换、无退避、无渠道健康度）、可运维与可观测（零指标、探活仅手动）、重复与过度机制（逐渠道白名单已退化为全局白名单、种子字段与官方能力卡重复、干跑与多候选不对称）。 | 实证＋待实测 |
| C | 「太多自定义」的直觉有一半成立：准入、守卫、计量、SSRF 出口没有现成实现可替；而逐渠道透传白名单、模型适配种子里的能力字段、错误分类器属于可减或应重做的部分。 | 实证 |

---

## 2. 应保持（审计确认正确的部分）

| 职责 | 实现 | 设计依据 |
|---|---|---|
| 四关联准入 | `AdmissionService.admit`：网关令牌→设备→账号；轮次状态（closed、closing、stopped、过期）逐项拒绝；归属比对；按轮次 auth_session_id 复查会话未撤销未过期且设备一致 | §6.3.3、§5.5.2-1 |
| 幂等与并发 | request_id 快路径回读＋唯一键兜底，冲突在事务内回读裁决为回放或 `BILLING_CALL_CONFLICT`；重试序号同型 | §5.5.2-2、§5.5.3 |
| 守卫原子 | 守卫裁决与 admitted 落库同一主体事务；网络等待全在事务外；切换候选前 `guard.admitCall` 复检 | §5.5.2-4、PoC-5 |
| 成本与计价冻结 | 每次尝试冻结该模型用户价格子集与该渠道供应商成本；缺失即显式失败不零价兜底 | §5.5.2-1 |
| 失败不计费 | `markAttemptFailed` 置 `is_billable=0`；失败成本照实记录 | §5.4.3「重试」 |
| 中继保真 | 响应侧 SSE 逐帧原样中继；Anthropic 用量分帧经累积器归一 | §6.5、§6.9 |
| SSRF 出口 | 禁重定向、禁代理、连接与读写超时按渠道、体流空闲看守；地址变更须换密钥 | §6.5.4 |
| 密钥 | 信封加密（随机数据密钥＋主钥包裹，AES-GCM），密钥只写不回显 | §6.5.4 |

---

## 3. 发现清单

严重度：P0＝资金或安全错误；P1＝契约或可用性缺陷；P2＝设计缺口或可运维性；P3＝瑕疵。

| 编号 | 严重度 | 发现 | 证据 | 归类 |
|---|---|---|---|---|
| G-01 | P1·待实测（命中即 P0） | **缓存读 token 字段识别面窄**：计量、流中观测、计费三处只认 `prompt_tokens_details.cached_tokens` 与 `cache_write_tokens`（回退 `completion_tokens_details.cached_creation_tokens`），全仓无代码读取 `prompt_cache_hit_tokens`、`prompt_cache_miss_tokens`。只回这两种字段的供应商其缓存读记 NULL，按全价输入计费；若用户价表为该供应商配置了更低的缓存读价，用户永远享受不到。 | `MeteringEndpoint.java:69-74`、`GatewayController.java:285-290`、`CallAccountService.java:249`；agentscope-java 的解析器显式映射 `prompt_cache_hit_tokens`（标注为 DashScope 风格），说明该形态真实存在 | 设计缺口（§5.4.2 只写「按厂商归一」，未登记字段面）。**【处置：已处置（UsageNormalizer 字段面金样本＋全链路唯一归一点，2026-11-29 中继链路重设计）】** |
| G-02 | P1 | **重放没有可用的响应契约**：同 request_id 重放返回 200＋`application/json` 的标记体 `{"request_id","status":"in_flight","replayed":true}`，对 `stream=true` 的请求不是 SSE；记录已 `failed` 时标记仍写 in_flight；内核侧 `uwork_kernel` 没有任何处理 `replayed` 的代码。官方 OpenAI 模型类默认 `max_retries=3`，SDK 自动重试带同一 request_id 再打就会命中。 | `GatewayController.java:150-153`、`AdmissionService.java:166-173、226-248`；内核 `grep replayed` 零命中；`agentscope/model/_openai_chat/_model.py:131` | 设计缺口（§5.5.2-1 只规定「回读不重发」，未规定响应形态）。**【处置：已处置（重放改 409 BILLING_CALL_REPLAYED＋内核 max_retries=0）】** |
| G-03 | P1 | **上游 401、403、404 被归为「直传用户」**：`classify` 只把 408、429、5xx 判为可重试，其余 4xx 一律 PASS_THROUGH→502。渠道密钥失效、渠道目录缺模型这类平台侧故障会让用户直接失败，不切换候选、不禁用渠道、不告警。 | `ErrorClassifier.java:18-26`、`GatewayController.java:355-362` | 设计缺口（§6.5.2 只写「错误码分类决定重试/切换/直传」，未定义 4xx 细分）。**【处置：已处置（FailureClassifier 矩阵＋GATEWAY_UPSTREAM_REJECTED 脱敏摘要）】** |
| G-04 | P1 | **重试无退避、不读 Retry-After**：可重试错误在同渠道立即 `continue`，429 立即重试大概率再次 429，并放大上游限流。 | `GatewayController.java:363-369`；测试中 `Retry-After`、`backoff` 零命中 | 设计缺口。**【处置：已处置（Backoff 500ms 起倍增、上限 8s、抖动 ±20%、Retry-After 上限 30s）】** |
| G-05 | P1 | **无渠道健康度与熔断**：探活只有管理端手动触发；路由只看启用位与价格生效。坏渠道按 1/n 概率被首先命中，用户承担失败延迟，直到运营手动停用。业界基线（设计 §6.2 取证）：new-api 渠道优先级/权重/重试、LiteLLM cooldowns、Higress 熔断。 | `ChannelProbeService` 仅被 `AdminControllers:106` 与 BYOK 探活调用；无 `@Scheduled` 探活 | 设计缺口（§6.5.5 裁定「等权随机不暴露权重」，但未定义健康度）。**【处置：已处置（ChannelHealth 内存态滑动窗口，仅排序）】** |
| G-06 | P1 | **干跑与多候选不对称**：准入前用**首候选**的白名单干跑编码，失败直接 400；而候选循环内才按候选各自处理编码失败；路由不看字段兼容。同一平台模型挂在两家字段面不同的渠道上时，首候选不支持的字段会让整个请求失败，而不是路由到支持的候选。 | `GatewayController.java:143-148` 对比 `sendWithFailover` 的 `313-330`；`ChannelRouter.route` 只筛协议、价格、目录 | 实现漂移（§6.5.5 要求候选快照贯穿，未规定干跑候选项）。**【处置：已处置（删除准入前干跑，逐候选编码、编码失败切下一候选）】** |
| G-07 | P2 | **逐渠道透传白名单已退化为全局白名单**：六家预设的 `rename` 全为空，`passthrough_fields` 全是全局 DTO 字段的子集；运行时效果与「全局白名单」相同，只多出「该渠道未登记字段→400」。代价：`ParamMapping` 110 行、`ChannelJson` 解析、种子结构、干跑分支与 G-06 的不对称。 | `channel_param_mapping_seeds.json` 六条；`GatewayCodec.java:88-103` | 设计如此（§6.5.2 借鉴 DTO 白名单；逐渠道白名单为 2026-11-25 重构引入）→ 减法候选。**【处置：已处置（删除逐渠道透传白名单，白名单即入口 DTO 字段面，PoC-1 金样本 GoldenRequestIT）】** |
| G-08 | P2 | **模型适配种子与官方能力卡重复**：`context_size` 只被管理面与目录接口消费，内核按规则只取官方卡；`level_map` 内核只做展示文案，与内核官方参数注入同源。10 条种子里 9 条对应的模型有官方能力卡。 | `ModelsController.java:60`、`AdminModelController.java:103`；内核 `capability_registry.py:123、159` | 设计如此（§9.2 覆盖层定义）→ 字段面过宽，减法候选。**【处置：登记未处置（设计 §8：改跨端字段面，待 BYOK 泳道合并后另议）】** |
| G-09 | P2 | **流中观测假定 usage 帧为累计值**：`observe` 取最新一帧的应计覆盖写入，与 §5.5.2-3「取其累计值」一致；若某兼容服务按增量上报 usage，在途观测会低估（最终结算不受影响）。 | `GuardService.java:62-70` | 设计如此（风险登记）。**【处置：已登记风险（终版维持累计口径，最终结算不受影响）】** |
| G-10 | P2·待实测 | **体流空闲 60 秒可能误杀慢首 token 的推理模型**：`body-idle-ms` 默认 60000，无配置覆盖，无慢首 token 测试。 | `UpstreamClient.java:47`；`application.yml` 无覆盖；测试 `slowFirst` 零命中 | 待实测（PoC-3 范围）。**【处置：已调整默认值（body-idle-ms 默认 60s→180s，GatewayIdleIT 补慢首 token/超时断流用例）】** |
| G-11 | P2 | **网关零可观测**：无 actuator、micrometer、MDC、访问日志；没有延迟、错误率、切换次数、渠道维度的任何指标；PoC-4 的延迟门槛没有度量手段。 | `pom.xml` 无相关依赖；Logger 仅 3 个文件 | 设计缺口。**【处置：已处置（actuator＋micrometer 指标＋GATEWAY_ACCESS 访问日志）】** |
| G-12 | P2 | **上游错误体不透传**：PASS_THROUGH 只带 `http_status`，用户看不到厂商的「上下文超限」「参数非法」等原因。 | `GatewayController.java:357-361` | 设计如此（§6.5.4 不记录原始上游响应），可讨论脱敏透传首行。**【处置：已处置（上游错误体首行脱敏摘要透传，不落日志）】** |
| G-13 | P3 | 瑕疵：`SWITCHABLE` 枚举从未返回；分类时传 `new Exception()` 丢失异常类型；干跑白名单失败走 `IllegalArgumentException`→400 且无错误码；两处 `new ObjectMapper()`；路由对每个渠道逐个查价（N+1）；会话行缺失时 `queryForMap` 抛空结果→500。 | `ErrorClassifier.java:13`、`GatewayController.java:355、273`、`ChannelRouter.java:45`、`AdmissionService.java:125` | 实现漂移。**【处置：已处置（ErrorClassifier SWITCHABLE 删除；控制器静态 MAPPER 删除；旧 502 码删除）】** |
| G-14 | P2 | **测试盲区**：`prompt_cache_hit_tokens`、`Retry-After`、退避、慢首 token、`in_flight` 标记在测试里零命中；401/403 相关测试文件是鉴权用例，不是「上游 401 切换候选」。 | 关键词扫描 `src/test` | 设计缺口。**【处置：已处置（401/429/404/400、Retry-After 退避、慢首 token、重放 409、金样本向量与金样本请求测试补齐）】** |

---

## 4. 与业界基线的差距

以软件设计 §6.2、§6.4 已取证的三款网关为基线，只列与自研相关的维度：

| 能力 | new-api | LiteLLM | Higress | 本网关现状 |
|---|---|---|---|---|
| 重试与退避 | 渠道重试（有退避） | 有 | 熔断＋重试 | 同渠道立即重试，无退避（G-04） |
| 故障转移 | 渠道优先级/权重 | 路由策略＋cooldown | 熔断 | 等权随机候选快照，无健康度（G-05） |
| 上游错误处理 | 透传并分类 | 细 | 透传 | 4xx 一律直传 502，不透传原因（G-03、G-12） |
| 用量字段面 | 四类缓存明细 | 细 | — | 只认 `cached_tokens` 形态（G-01） |
| 可观测 | 请求日志＋查询接口 | 有 | Envoy 指标 | 无（G-11） |
| 幂等重放 | 令牌级 | — | — | 有幂等，但重放响应不可用（G-02） |
| 计费守卫与轮次归属 | 无 | 预算限流 | 无 | **独有且实现扎实**（§2） |

---

## 5. 「过度自定义」去留初判（供裁定）

| 处置 | 项 | 理由 |
|---|---|---|
| 必须保留 | 准入与四关联、守卫与落库同事务、幂等键、计量收尾、候选快照与切换前复检、SSRF 出口、密钥信封、设备与网关令牌 | 产品刚需，业界网关都没有轮次归属与资金守卫 |
| 应补 | G-01 缓存字段面、G-02 重放契约、G-03 上游 4xx 细分、G-04 退避、G-05 健康度、G-11 可观测、G-14 测试 | 契约与可用性缺口 |
| 可减 | G-07 逐渠道白名单降为全局白名单（保留 PoC-1 作字段验证门禁）；G-08 种子只留商业字段（上架、默认档、窗口比例、展示、风险）；G-13 瑕疵 | 减法，减少概念与代码 |
| 可讨论 | G-06 干跑改为「任一候选可编码即放行」；G-10 空闲超时按模型族区分或提高默认值；G-12 厂商错误首行脱敏透传 | 需要你定口径 |

---

## 6. 未核实项

| # | 项 | 原因 |
|---|---|---|
| 1 | 六家预设真实 usage 中缓存字段的确切形态（是否都带 `prompt_tokens_details.cached_tokens`） | 需真实账单样本（PoC-2 口径） |
| 2 | 内核 SDK 自动重试是否确实带同一 request_id 命中重放 | 读到默认 `max_retries=3` 与网关重放实现，未做端到端复现 |
| 3 | 推理模型首 token 前的静默时长分布 | 需真实上游实测 |
| 4 | BYOK 独立通道与内核侧 | 不在本次范围 |
| 5 | §5.5.2 第 5～7 条与 §5.5.3 对账路径的逐项核对 | 本次只核到调用收尾 |

## 7. 来源

- 代码：`uwork-server/src/main/java/com/uwork/server/gateway/{GatewayController,AdmissionService,MeteringEndpoint,GuardService 调用点,ChannelRouter,ErrorClassifier,UpstreamClient,SafeUpstreamHttp,ChannelAdapterService,GatewayCodec,ChannelProbeService}.java`；`billing/{GuardService,UsageObserver,CallAccountService}.java`；`api/GlobalExceptionHandler.java`；`resources/db/*.json`；`uwork_kernel/capability_registry.py`；`agentscope/model/_openai_chat/_model.py`。
- 设计：[software-design.md](../design/software-design.md) §5.4、§5.5、§6.2～§6.5、§6.9、§9.2。
- 测试：`uwork-server/src/test/java/com/uwork/server/it/*{Gateway,Channel,Model,Device}IT.java` 与关键词扫描。
- 外部参照：agentscope-java v2.0.5 `OpenAIResponseParser` 的用量字段映射（见 [调研报告](research-cloud-architecture-agentscope-java-2026-11.md) §4）。

## 8. 版本与变更

- v1（2026-11-28）：首版，14 项发现；待用户选定问题子集后进入方案设计。
