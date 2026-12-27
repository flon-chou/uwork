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

账号、积分账本、价格均在平台 MySQL 8。网关原生上游 usage 为实际收费依据，内核官方事件只用于展示与归因对账；平台价唯一来自 §5.4 的价格版本（供应商原价 → 模型系数 → 平台价），不沿用美元 quota。

### 6.3.3 设备、会话与轮次鉴权

每设备既有网关令牌存 OS 钥匙串，结合当前有效登录会话绑定账号/设备。每请求必须携带已登记 reply_id 与 request_id；网关从轮次记录读取主体，不信任客户端自报 owner。查设备吊销、会话撤销、轮 open/有效期/stop_reason、组织成员资格与模型许可；不通过不得触达上游。无预检轮、伪造归属、closed 轮重放均拒绝（错误登记 §5.6）。不恢复已废止云端票据准入/收据体系。同 request_id 且摘要与归属一致的重复请求返回 409 `BILLING_CALL_REPLAYED`（不再返回 200 标记体）；内核网关客户端关闭 SDK 自动重试（模型层 `max_retries=0` 且底层 SDK client `max_retries=0`），每次实际尝试生成新 `X-UWork-Request-Id`；上游重试唯一由网关渠道层承担，不叠加内核层重试。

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
   ├─ 模型路由：模型标识 → 该模型唯一渠道（上架/协议/启用/平台价/供应商原价过滤；渠道与供应商一对一，每个模型只属于一个渠道）
   ├─ 上游适配：入口报文 → 模型适配器提供的上游端点与协议（白名单即入口 DTO 字段面）
   ├─ 重试：失败处置矩阵＋退避＋重试前守卫复检；只在渠道内重试，不跨渠道切换
   ├─ 密钥管理：渠道密钥（云端 KMS/加密存储）、轮换
   └─ 计量与守卫：持久化尝试、实时观测、统一并发/余额守卫、每调用幂等记账
   同库（MySQL 8）：账号/组织/登录配置、积分账本+四维价格（business_model_price_version）、管理端
```

- 预检走既有控制面，模型调用走既有网关；网关不是只转发，必须校验有效轮与权限、守卫余额/额度/并发并驱动实际用量扣减（§5.5）；三个真源（账号、积分账本、四维计价）天然全部在平台侧，**不存在双真源问题**。
- 起点复用：旧 agentcore 出口网关（OpenAI 报文编解码、严格模型身份、调用留痕、归因三键）**代码平移**（overview.md §6.4）；**新建**：渠道聚合模型、模型唯一渠道路由、适配器错误分类的渠道内重试、密钥轮换、渠道管理界面。
- 部署：无额外 Go 服务，运维面比集成方案更简；管理端「模型渠道」配置页对平台运营开放（内网与权限控制）。
- BYOK 私网策略由部署配置 `uwork.byok.allow-private-network` 控制，默认 `false`：公网部署只放行公网地址，政务网部署可显式放开内网；不设运营配置界面。

### 6.5.2 从 new-api 借鉴的能力清单（对照源码实证）

| 借鉴项 | 参照（new-api 实证） | 自研落点 |
|---|---|---|
| 强类型请求 DTO + 字段白名单透传 | 入口反序列化为 DTO 再重序列化，已声明字段保真（`relaykit/dto/openai_request.go:39-136`） | 网关入口同样的 DTO 白名单：`reasoning_effort`、`enable_thinking`、`thinking_budget`、嵌套 `reasoning`、`think` 等全部声明，杜绝「未知字段静默丢弃」 |
| 故障转移与重试 | 参照 new-api 的渠道优先级/权重/重试【实证】 | 自研落点=模型适配器提供重试默认值；渠道与供应商一对一，每个模型只有一个渠道，只做渠道内重试、不跨渠道切换；不暴露优先级/权重 |
| 请求级日志字段面 | prompt/completion tokens、渠道、令牌、request_id、upstream_request_id、缓存明细入 other（`model/log.go:57-79`） | `business_gateway_call_record`（承旧仓留痕表演进）：加缓存四类 token 明细列（不塞 JSON）、错误分类、时长 |
| 注册/登录配置的开关形态 | 注册设置（开放注册、白名单、人机验证）整页开关 | 平台登录配置（REQ-ACCOUNT-08/REQ-ADMIN-08）的配置项形态参照 |
| 倍率配置的版本化思想 | 模型倍率按输入/输出分设 | 已有 `business_model_price_version` 版本化设计（§5.4），不需要其美元倍率语义 |
| 上游报错透传与错误分类 | 渠道错误码分类决定是否渠道内重试 | 网关失败处置矩阵：每个模型只有一个渠道，不跨渠道切换。首字节前——网络/超时/408/429/5xx 渠道内重试一次（500 毫秒起倍增、上限 8 秒、抖动 ±20%、尊重 Retry-After 上限 30 秒），重试前复检轮次/余额/额度；401/403 渠道故障（冷却、审计，不重试）；404 渠道×模型故障（该组合冷却，不重试）；400/413/422 用户参数错误不重试，返回 400 `GATEWAY_UPSTREAM_REJECTED` 附 `http_status` 与脱敏首行摘要（不落日志）。首字节后一律现行收尾。重试用尽或渠道故障：503 `GATEWAY_CHANNEL_UNAVAILABLE`；渠道×模型故障：404 `GATEWAY_MODEL_NOT_FOUND`。失败响应体一律关闭，仅用户参数错误读取错误体取摘要，其余失败立即处置、不被停滞的错误体拖到空闲超时 |

**不借鉴**：其用户/令牌/额度/订阅体系（与积分制冲突）、美元 quota 口径、多协议入口聚合（内核统一以 OpenAI 兼容形态调用，跨协议转换由上游适配层按厂商映射表处理）。

### 6.5.3 思考参数保真（自研方案设计约束）

- 请求字段面即入口 DTO（`GatewayChatRequest`、`AnthropicMessagesRequest`），上游编码不做逐渠道过滤与字段改名；OpenAI 兼容路径的 `max` 档经 OpenAI SDK 公开 `extra_body` 并入请求顶层 `reasoning_effort`（参数类 `reasoning_effort` 的 Literal 不含 `max`）；`thinking_budget` 与 `reasoning_effort` 不同时发送（百炼 qwen3.8 系列互斥；`deepseek-v4.1-flash` 只走 `reasoning_effort`）；未配置思考参数时请求体不含相应字段；思考档位按平台五档与供应商适配规则（§9.9）确定，支持档位与默认档由上游接口字段或供应商官方文档预置、运营可改；管理端不编辑协议映射、透传白名单或原始限额键值。经网关的档位保真以白名单透传与 PoC 门禁保证（§6.7）：OpenAI 兼容路径由 `GatewayChatRequest` 的 `reasoning_effort` 透传，Anthropic 路径按 `output_config.effort` 透传。
- 不做「非特定模型族强制丢弃参数」的全局门；入口协议与候选渠道协议必须一致，不做跨协议转换；未登记字段显式拒绝，不静默丢弃。
- 适配器变更通过代码评审与上游契约测试发布；验收仍以 PoC 实测为准，不接受文档推断。

### 6.5.4 模型适配器与渠道运行配置（2026-11-25 重构）

- 六家预设百炼、DeepSeek、智谱、Kimi、MiniMax、OpenAI 收口为代码资产，由 `ChannelAdapterService` 加载；适配器定义供应商标识、显示名、默认地址、协议、重试默认值与原生模型同步端点（端点按供应商登记在代码资产里，不新增渠道级可配置端点或配置面），不含密钥。服务端保存上游同步快照（展示与下发真源，不参与路由、计费与就绪判定）；`ModelCatalogService` 从渠道目录、覆盖层、上游同步快照与价格版本合并部署视图。
- 预设渠道创建只提交供应商、名称与密钥，服务端解析适配器生成运行配置；自定义渠道提交地址与协议，服务端补统一默认策略。删除渠道表的 `priority/weight/retry_policy/param_mapping`，管理端不提供这些字段。渠道与供应商一对一：同一供应商标识（含自定义渠道的供应商标识）只允许存在一个渠道，创建时校验并由唯一键兜底，禁止重复添加相同供应商。
- 自定义地址允许政务私网与本地回环部署；应用层校验 URL 语法、用户信息、查询串、片段、链路本地、云元数据、IPv4/IPv6 别名与转换地址。DNS 解析后对全部结果逐一校验，并由 HTTP 客户端直连同一地址列表，禁止二次解析造成的 rebinding；重定向与代理明确关闭，生产 SSRF 边界继续由 egress ACL/网络策略共同保证。地址变化必须同时提供新密钥，旧密钥不得转发到新地址。
- 密钥只写不回显，不进入日志、审计 metadata、异常响应或前端持久化。连接预检、创建复检、同步与探活均不记录密钥或原始上游响应。
- 白名单即入口 DTO 字段面（`GatewayChatRequest` 与 `AnthropicMessagesRequest` 的全部字段）；不再维护逐渠道透传列表与字段改名。各渠道已验证字段以 PoC-1 金样本请求测试登记。
- **决策端点（2026-12 决策模型接入，ADR-044/045）**：`ChannelAdapterDefinition` 与 `ChannelRuntimeConfig` 增可空 `decisionUrl`（完整原生决策端点，不从 `baseUrl` 拼接；同既有独立端点范式）；百炼预置适配器登记决策端点模板（`https://{WorkspaceId}.{region}.maas.aliyuncs.com/compatible-mode/v1/systemone`），由部署配置解析：JVM 系统属性 `uwork.dashscope.workspace-id`/`uwork.dashscope.region` 或环境变量 `UWORK_DASHSCOPE_WORKSPACE_ID`/`UWORK_DASHSCOPE_REGION`（缺失时 `decisionUrl` 为空、渠道不承载决策调用）；首期不提供渠道级决策端点配置字段；`{WorkspaceId}` 不进日志与错误摘要。仅支持决策协议（首期 `systemone`，预留 `openai_decisions`）的渠道可承载决策调用；无 `decisionUrl` 或不支持决策协议的渠道不承载。URL 语法与 SSRF 校验沿用既有 `validateBaseUrl` 与自定义地址校验规则（用户信息、查询串、片段、链路本地、云元数据、IPv4/IPv6 别名与转换地址、DNS 全结果逐一校验并直连、禁重定向与代理）。

### 6.5.5 模型同步、单请求候选与可用性（2026-11-25 重构）

- 同步只读上游模型列表（能力、上下文窗口与原价取自供应商原生端点；OpenAI 兼容端点只用于推理）；添加请求只受理 `upstream_model_id` 与可选能力标签，平台模型 ID 由服务端按 `{provider}/{upstream_model_id}` 生成（`{provider}` 为渠道供应商标识，上游模型 ID 本身可含斜杠），请求携带 `model_id` 按未登记字段拒收；生成结果超过 96 字符返回 400，不截断；创建后只读。幂等身份为上游模型 ID：目录中已有同一上游模型 ID（含改过上游 ID 的条目）即跳过；生成的平台模型 ID 已被改过上游 ID 的条目占用时返回 400。添加模型时同步一次上游快照并保存；之后仅由运营手动「重新同步」，逐项列出差异（价格、窗口、能力），确认后才生效；运营维护过的字段（档位、补齐的价格等）不被覆盖；价格变化生成新价格版本。编辑请求受理上游 ID、能力标签及窗口运营值，不出现平台模型 ID，因此不需要 `CHANNEL_MODEL_ID_LOCKED` 错误码。
- 上游同步快照（`business_model_sync_snapshot`）按平台模型保存：名称/描述、上游原始能力取值与平台能力标签映射、上下文窗口/最大输入/最大输出/思考上限、向量维度（上游 `model_info.embedding_dimensions` 若返回只作原始诊断保留，不进入目录与就绪判定；维度规格见 §6.5.7）、请求与响应模态、特性、发布时间、下线信息、`prices_raw`（仅作原价同步输入，不是计费真源）与 `synced_at`；上游未提供的能力、窗口与向量维度字段为 `null`/缺省（与「上游明确不支持」可区分）。同步快照另存支持档位 `thinking_levels`（平台五档升序子集；`null`＝上游未提供/未知，`[]`＝明确无档位）与预置默认档 `default_level`（含回落规则；`null`＝无默认档）：上游接口返回档位字段（DeepSeek `effort.supported_levels/default_level`）取与平台五档交集并按回落规则定默认档；接口不返回但官方文档有档位时按模型族预置（2026-12-22 百炼 OpenAI 兼容-Chat 文档口径：qwen4-max/qwen4-35b-a3b `low/high/xhigh` 默认 `high`；qwen3.8 系列 `low/medium/xhigh` 默认 `xhigh`；deepseek-v4.1-flash `low/high/max` 默认 `high`、deepseek-v4-flash-0731 与 deepseek-v4-pro-0813 `low/high/max` 默认 `high`、deepseek-v4-pro `high/max` 默认 `high`；kimi-k3.1-pro（百炼部署）`low/medium/high/max` 默认 `max`、kimi-k3（阿里云直供）`low/high/max` 默认 `max`；MiniMax-M4 与 MiniMax-M3.1-Flash 五档默认 `max`、MiniMax-M3 无档位；moonshot 渠道 kimi-k3 系 `low/high/max` 默认 `max`），聚合渠道（百炼）按上游模型族套用，不设全渠道统一默认；两个百炼 DeepSeek 快照（`-1017/-1214`）按族预置属推断，管理接口以 `thinking_levels_hint` 提示且不表述为已证实；文档预置只在走已登记原生端点时按模型族套用（百炼渠道含其接入的 Kimi、MiniMax）；OpenAI 兼容端点（含自定义地址）只取 `id`，档位保持未知 `null`，不套用文档预置。支持档位的运营覆盖存快照 `operator_overrides.thinking_levels`（重新同步不冲掉）；运营对模型用途/计价形态/向量维度规格的覆盖存快照 `operator_overrides`（`model_purpose`/`billing_profile`/`embedding_dimension_options`/`embedding_dimension_default`/`embedding_dimensions`，重新同步不冲掉，校验规则见 §6.5.7）。快照预置默认档仅作推导兜底，不接受运营在渠道层覆盖，模型默认档只在覆盖层 `default_level` 设置（唯一入口，须属支持档位）。能力、窗口与档位均用于展示与下发，不参与路由、计费与就绪判定；模型用途、计价形态、向量维度规格与价格 type 绑定以 §6.5.7 模型描述为唯一真源。平台能力标签集共 14 项（后续可覆盖上游已有能力扩充）：文本模型 `text`、深度思考 `thinking`、视觉理解 `vision`、全模态 `omni`、语音识别 `speech-recognition`、语音合成 `speech-synthesis`、实时语音交互 `realtime-voice`、图像生成 `image`、视频生成 `video`、3D 生成 `3d-generation`、世界模型 `world-model`、音频理解 `audio-understanding`、向量模型 `embedding`、重排模型 `rerank`；标签只用于展示、筛选与识别上游模型，不代表新增调用或计费能力。
- 运营维护能力标签沿用渠道目录条目的 `capabilities`：缺省/空数组跟随快照，非空为运营覆盖；窗口、最大输出、支持档位与向量维度的运营维护值保存在快照的 `operator_overrides` JSON（`context_window`/`max_output_tokens`/`thinking_levels`/`embedding_dimensions`，缺省 `{}`；不含 `default_level`，读时过滤历史残留键）。展示与下发优先取运营值，否则取上游值；重新同步只更新确认的上游字段，不改运营值。重新同步仅对存在差异的模型生成待确认差异（无差异模型不落 `business_model_sync_diff` 记录、不出现在结果中）；差异项为 `capabilities`（原值与映射一并确认）、`thinking_levels`、`context_window`、`max_input_tokens`、`max_output_tokens`、`embedding_dimensions` 及其他非价格快照字段，以及 `prices`（由 `prices_raw` 映射为供应商原价输入后生成差异，确认后发布新原价版本）。`prices_raw` 映射规则（2026-12 纠正版）：由供应商价格适配器按机器可读 `type` 与登记的 `price_type_bindings` 映射（§6.5.7）；币种 `CNY`、单位 `每百万tokens`（百炼官方价目）。DashScope 向量/重排 `embedding_token` → 实时输入（`input_uncached`）；`embedding_token_batch` → Batch 输入，保留原始快照并标记 `batch_unsupported`，不进入当前平台价；对话 `input_token`/`output_token`/缓存/`thinking_output_token` 沿用既有四维映射（缓存命中取 `input_token_cache` 与 `input_token_cache_read` 较高价、缓存写入取 `input_token_cache_creation_5m` 与 `input_token_cache_creation_1h` 较高价，单档保守口径）；对话 Batch type（`input_token_batch`/`output_token_batch`/`input_token_batch_chat`/`output_token_batch_chat`）保留原始快照并标记 `batch_unsupported`，不进入当前平台价。未登记 type 同步显式失败并列出未知项（错误含模型 ID），不发布价格版本；`range_name=Default` 为单一价目，否则按 `...<=Nk|m` 上限解析为阶梯（各档思考输出价不一致时不自动映射）；`time_band=offpeak/peak` 以 offpeak 为基础价、peak 生成北京时间工作日两时段带（09:00–12:00、14:00–18:00，周一至周五）；非每百万 tokens 或无法承载的价目结构不自动映射，交运营补齐。价格差异 `before` 为当前最新原价摘要（无则 `null`），`after` 为合并结果摘要；当前最新原价版本 `billing_profile` 为历史 NULL 时不按当前描述回填，形态差异计入差异并在确认后发布带当前描述形态的新原价版本；合并以「当前库中原价」与「快照 `prices_raw` 最近一次上游映射」比对推出运营维护维度（与最近映射不等的维度及被运营改过的阶梯/时段/思考输出价保留当前值，其余采用新上游映射），原价不记录来源；`operator_maintained` 标识是否存在保留的运营维护值；若该模型已有平台价版本，确认价格差异时同步按原系数/最低计费与当前平台兑换比例（`system_exchange_ratio`）发布新平台价版本。添加模型时若尚无原价版本则按候选快照 `prices_raw` 自动发布原价版本（已有原价不覆盖）；移除渠道模型时同事务清理该模型的覆盖层、同步快照与待确认差异、全部当前价格版本（历史账务与调用记录的价格快照不动）。
- 平台模型目录成员只由渠道目录（`business_model_channel.model_catalog`）决定；覆盖层与价格版本只做补充，不单独成为目录成员——移除渠道模型后不再出现「缺渠道 0 渠道」幽灵行；「缺渠道」仅在模型仍属某渠道目录但渠道未启用时出现。默认档是支持档位的推导值，不作为独立可确认项：`thinking_levels` 差异项的 `before/after` 为 `{levels, default}`，上游仅默认档变化也并入该项生成差异；确认 `thinking_levels` 时一并应用候选快照的支持档位与推导默认档（更新快照 `default_level` 列），覆盖层 `default_level` 的运营设置不受影响。差异响应含 `id/model_id/status/items[{field,before,after,operator_maintained}]`；确认请求 `{fields:[字段名]}`，空数组表示放弃，非空只应用选中项并结束本条差异；过期差异或上游 ID 已改变须拒绝并重新同步。
- 添加模型与重新同步时，上游列表请求在渠道行锁与数据库事务之外先行完成，再持锁写入目录、快照或差异。请求上游前先按写入规则校验：添加批次（空元素、上游 ID、生成 ID 96 字符上限、能力标签、渠道内平台 ID 占用）非法、或重新同步指定的模型不在目录中时直接拒绝，不请求上游；持锁后按当时目录再校验一次。拉取结果绑定拉取时的渠道连接（渠道、供应商、自定义地址与协议、密钥），持锁时连接已变更则拒绝写入并提示重新同步，旧连接的结果不写入快照或差异。
- 确认差异与其他目录写入同一锁顺序：渠道 → 差异 → 快照；持锁后差异与快照以当前读取得，结束差异只对仍待确认的行生效，重复或并发确认只有一次生效，其余拒绝；确认只写所选上游字段，不改运营维护值。
- 原生端点为适配器代码资产（`ChannelAdapterDefinition` 增可选 `native_models_url`，值登记在 `db/channel_param_mapping_seeds.json`，不新增渠道级配置项）：百炼 `GET https://dashscope.aliyuncs.com/api/v1/models?page_no=1&page_size=100`，按 `output.total` 翻页；DeepSeek 原生 `/models` 解析 `context_window/max_output_tokens/input_modalities/output_modalities/effort.supported_levels`；Kimi 原生 `/models` 解析 `context_length/supports_reasoning/supports_image_in/supports_video_in`。MiniMax、自定义渠道及其余供应商只取 ID，能力与窗口为 `null`。未知能力原值保留、不映射；原生请求失败显式报错，不退回空列表；添加时取不到快照仍保存空字段，不阻断添加。
- 每个请求只解析一次该模型的唯一渠道，筛选模型 ID、入口协议、渠道启用、模型上架、平台价与渠道供应商原价（价格版本就绪），不满足即 `GATEWAY_CHANNEL_UNAVAILABLE`。渠道与供应商一对一、平台模型 ID 带供应商前缀，同一模型不存在多个渠道，失败只在渠道内重试、不跨渠道切换（网关中多候选与切换的遗留实现另批删除）；准入记录的渠道、上游 ID 与供应商原价必须等于实际发送。编码失败时立即把该尝试标记为 `failed/is_billable=0` 并显式返回 `GATEWAY_CHANNEL_UNAVAILABLE`，不得遗留永久 `admitted`。
- 模型状态按 `disabled → pending_config → missing_channel → missing_price（缺价格；含生效平台价存在但缺少同版本供应商原价）→ price_profile_mismatch（价格版本待重发：生效价格版本计价形态与当前描述不一致或为历史空值）→ price_incomplete（价格维度未补齐）→ missing_coefficient（系数未填）→ embedding_dimension_incomplete（向量维度未补齐，仅向量模型）→ ready` 顺序推导；告警态（`price_profile_mismatch`/`price_incomplete`/`missing_coefficient`/`embedding_dimension_incomplete`）模型不可用。向量模型（能力标签 `embedding`）的有效维度＝运营覆盖值（`operator_overrides.embedding_dimensions`）优先，否则上游同步快照 `embedding_dimensions`，两者皆缺即 `embedding_dimension_incomplete` 告警态，不可用于向量用途（预检拒绝、网关不路由、不计费）；非向量模型不因维度缺失进入该状态。展示分组与排序由系统计算；能力标签、上下文窗口与最大输出以上游同步快照为展示与下发真源（上游缺的由运营补齐维护），思考档位按平台五档适配（§9.9）；向量维度用于向量用途就绪判定与内核嵌入模型构造（维度取值本身不参与路由与计费）。覆盖层只保存上架状态、默认思考档与显示名；默认窗口 tokens 按 §9.4 公式计算，`context_size` 取同步快照优先。2026-12 纠正版：模型状态中的向量维度判定按 §6.5.7 维度规格（允许值/默认值/有效值），不再读取未登记的 `model_info.embedding_dimensions`；非适用价格维度为 `not_applicable`，不参与就绪判定。
- **默认用途就绪与上架解耦（2026-12-23 修订）**：管理端模型视图另出 `default_state`（默认用途就绪状态）——按启用渠道、生效平台价/供应商原价完整与向量维度推导，不要求上架覆盖层；仅显式下架（覆盖层 `is_available=false`）记为 `disabled`。平台默认模型配置读写与辅助轮预检按 `default_state=ready` 判定（不要求上架）；普通对话轮预检与用户目录仍要求上架且运行就绪。向量模型（能力标签 `embedding`）不参与上架：其 `state` 直接按 `default_state` 推导（不因缺上架覆盖层显示 `pending_config`；未补齐维度为 `embedding_dimension_incomplete`，显式下架仍为 `disabled`），就绪后随 `GET /api/v1/models` 下发 `is_available=true` 供内核与默认模型使用；用户端目录、聊天选择器、模型偏好与组织授权展示排除向量模型。
- 模型上架状态进入预检与每次新调用准入：预检返回 `MODEL_NOT_READY`，网关返回 `GATEWAY_MODEL_NOT_FOUND` 并标注下线原因。已打开轮次的下一次新调用同样检查；已发出的单次上游请求按既有收尾规则完成，不中断在途响应。

渠道健康度（2026-11-28）：内存态，每渠道 10 分钟滑动窗口，连续失败 3 次冷却 60 秒，401/403 视为计满，探活成功复位；404 只冷却渠道×模型组合。只影响候选排序，候选全部冷却时按原序放行。排序在路由阶段、准入之前完成——准入记录的首渠道、上游 ID 与供应商原价因此恒等于实际首次发送，尝试环按准入落库的候选序发送、不另行排序。

### 6.5.6 统一嵌入出口（2026-12-23 目标态，ADR-031）

- **单一出口**：`POST /api/v1/model-gateway/v1/embeddings`，OpenAI 兼容形态、非流式；入口 DTO 白名单 `model/input/encoding_format/dimensions`（`input` 为非空字符串或非空字符串数组，`encoding_format` 可选 `float`/`base64`，`dimensions` 可选正整数），白名单外字段 400 `GATEWAY_PARAM_REJECTED`。不按供应商另设出口、不设 Anthropic 嵌入出口；供应商差异收敛在渠道适配器（按渠道协议组装上游嵌入端点与请求/响应编解码），只有 `openai` 协议渠道承载嵌入出口，入口协议与渠道协议不一致显式拒绝、不做跨协议转换。模型仍按唯一渠道与健康度路由（§6.5.5）；能力标签只用于展示、筛选与识别，不参与路由、就绪与计费判定。入口按模型描述校验 `purpose=EMBEDDING`、`billing_profile=EMBEDDING_INPUT`，类型不符按 `GATEWAY_MODEL_NOT_FOUND` 且 `model_state=kind_mismatch` 拒绝，不触达上游。
- **准入与用量归一**：与对话两口同一链路——网关令牌＋有效登录会话鉴权、四关联准入（账号/设备/有效轮/计费主体）、`X-UWork-Reply-Id`（聊天轮或辅助轮，见 §5.13）与 `X-UWork-Request-Id`、逐调用守卫（余额/额度/并发/主体状态/轮 open、执行态 running、未停止、未过期）、`request_id` 重放 409 `BILLING_CALL_REPLAYED`、渠道内失败重试沿用 §6.5.2 处置矩阵；调用落 `business_gateway_call_record`（`is_stream=0`）与逐调用访问日志、指标（`protocol=embeddings`），用量明细 `business_usage_record.source='embedding'`。嵌入用量归一走全链路唯一 `UsageNormalizer`：**嵌入只有输入用量**——输入取 `prompt_tokens`（缺则 `total_tokens`），嵌入无输出、无缓存读/写、无思考，`output_tokens/cache_read_tokens/cache_write_tokens/reasoning_tokens` 明确记 0（不冒充未知）；上游未返回 usage 时按既有 `unknown` 口径（不扣用户、平台承担并告警），不估算、不补造 token；不触发思考模式输出价判定。嵌入出口不新增错误码，沿用 `GATEWAY_TOKEN_INVALID`／`GATEWAY_PARAM_REJECTED`／`GATEWAY_MODEL_NOT_FOUND`／`GATEWAY_CHANNEL_UNAVAILABLE`／`GATEWAY_UPSTREAM_REJECTED`／`BILLING_CALL_REPLAYED`／`MODEL_NOT_READY`。
- **平台价要求**：向量模型（descriptor `purpose=EMBEDDING`、`billing_profile=EMBEDDING_INPUT`）须发布生效平台价方可就绪与调用；价格维度按 profile 判定（§5.4/§6.5.7）：仅输入维度适用（须有有效平台价），缓存读/缓存写/输出为 `not_applicable`（price 为 null、平台价推导为 null、不参与就绪判定），不得写成 `declared_free`；任一适用维度 `missing` 即 `price_incomplete` 告警态不可用。向量模型还须维度规格有效（`effective_dimension` 非空且属于允许值）：未补齐为 `embedding_dimension_incomplete` 告警态，不可用于向量用途，不参与路由与计费。未配平台价或维度未补齐时预检拒绝（`MODEL_NOT_READY`；无生效价格时 `BILLING_ROUND_INVALID`，detail 含「模型无生效价格」）、网关 `GATEWAY_MODEL_NOT_FOUND`（附 `reason` 与 `model_state`），不发起上游请求；计价公式见 §5.13.2。
- **目录下发**：`GET /api/v1/models` 对平台模型下发 `model_purpose`、`billing_profile`、`capabilities`（平台 14 项能力标签，仅展示与筛选；`TR`/`ME` 只映射 `embedding`，登记重排模型补 `rerank`）、`embedding_dimension_options`、`embedding_dimension_default` 与 `embedding_dimensions`（effective dimension；仅向量模型有值，`null`＝未补齐），`is_available` 表示目录可用就绪（向量模型不参与上架，按运行就绪下发）；客户端与内核按 `model_purpose` 筛选并取得有效维度（内核 `/v1/models` 透出由内核侧登记，用户端聊天选择器与模型列表排除非 chat 模型）；内核以目录有效维度构造平台向量模型，不按官方嵌入模型卡解析平台模型维度；本地档向量模型维度取自定义模型登记值（§8.19.3）；`capabilities` 仅用于展示、筛选与识别，不参与路由、计费与就绪判定；向量维度用于向量用途就绪判定与嵌入模型构建，维度取值本身不参与路由与计费。
- **重排出口**：`POST /api/v1/model-gateway/v1/reranks`（§6.5.7）：请求白名单 `model/query/documents/top_n`，响应统一 `results[{index,relevance_score}]` 与 `usage`，按 `source=rerank` 结算；与嵌入出口同链路（令牌、四关联准入、重放、访问日志 protocol=rerank、指标、结算）。

### 6.5.7 模型描述、计价形态与重排出口（2026-12 纠正版）

> 来源：模型描述、计价形态、向量维度与重排接入纠正版（2026-12 模型描述与计价纠正版）。本节为模型用途、计价形态、向量维度规格、供应商价格 type 映射与重排出口的唯一登记；与既有段落冲突处以本节为准。

- **规范化模型描述（ModelDescriptor）**：字段面为 `model_id / upstream_model_id / purpose / billing_profile / capabilities / dimension_options / dimension_default / effective_dimension / price_type_bindings / source`。`purpose` 枚举 `CHAT/EMBEDDING/RERANK/DECISION/UNKNOWN`；`billing_profile` 枚举 `CHAT_TOKEN/EMBEDDING_INPUT/RERANK_INPUT/DECISION_INPUT/UNKNOWN`；`source` 枚举 `REGISTRY/OPERATOR/UNKNOWN`；`price_type_bindings` 为供应商 type → `(mode=REALTIME|BATCH, platform_dimension)` 映射。解析优先级固定为 **运营覆盖 > 供应商模型元数据登记 > unknown**；`unknown` 一律 fail-closed，不得回退为 chat，不得作为默认模型、不进入用户可选模型。`capabilities` 只用于展示与筛选（14 项平台标签），**不参与**用途、计价形态、就绪、路由、默认模型选择；供应商原始能力 `TR`/`ME` 只映射为展示能力 `embedding`，不得映射为 `rerank`；重排模型的展示能力 `rerank` 由登记补齐。决策模型能力标签不增 `decision`，不参与用途判定。
- **供应商模型元数据登记**：代码资产 `uwork-server/src/main/resources/db/model_metadata_registry.json`，按 `provider + upstream_model_id` 登记已知模型；上游 `capabilities` 与 `prices_raw` 只作原始证据与登记输入，不直接决定用途或计价形态。DashScope 首批登记：`qwen3.7-text-embedding`（embedding/embedding_input；维度 256/512/768/1024/1536/2048/2560，默认 1024）、`qwen3.7-text-embedding-flash`（embedding/embedding_input；维度 256/512/768/1024，默认 1024）、`text-embedding-v4`（embedding/embedding_input；维度 64/128/256/512/768/1024/1536/2048，默认 1024）、`qwen3.7-text-rerank`/`qwen3-rerank`/`gte-rerank-v2`（rerank/rerank_input，无维度规格）——向量模型实时价格 type `embedding_token`、Batch type `embedding_token_batch`，重排模型实时价格 type `embedding_token`；对话模型 `qwen4-max`、`qwen4-35b-a3b`、`deepseek-v4.1-flash-1214`、`kimi-k3.1-pro`、`MiniMax/MiniMax-M4`、`MiniMax/MiniMax-M3.1-Flash` 显式登记 chat/chat_token，价格绑定沿用对话价格 type（`input_token`/`output_token`/`input_token_cache`/`input_token_cache_read`/`input_token_cache_creation_5m`/`input_token_cache_creation_1h`/`thinking_output_token`）；决策模型 `decision-model` 登记 decision/decision_input，`price_type_bindings` 首期以 `input_token` 绑定 `REALTIME` + `input_uncached`（与对话输入价 type 同型；上线前须以真实百炼价格同步输出复核，若上游 type 不同则同步修改适配器与登记）。未登记模型为 unknown。
- **运营覆盖**：快照 `operator_overrides` 可写 `model_purpose`、`billing_profile`、`embedding_dimension_options`、`embedding_dimension_default`、`embedding_dimensions`（`embedding_dimensions` 表示当前有效维度）；覆盖值必须通过枚举、非空正整数数组与正整数校验，重新同步不得冲掉。
- **向量维度规格**：不再读取未登记的 `model_info.embedding_dimensions`（上游若返回仅保留在快照作诊断，不进入目录下发与就绪判定）。已知模型按登记自动带出默认维度与允许值；运营只能从 `dimension_options` 选择 `effective_dimension`（PATCH `embedding_dimensions` 必须属于允许值；空值回落登记默认维度）。未知模型没有维度规格时保持不可用（`embedding_dimension_incomplete`），直到运营补齐 `embedding_dimension_options` 与 `embedding_dimension_default`；无允许值时禁止自由输入。知识库建库锁定有效维度，不新增每库自由选维度；切换模型或维度仍须新建库/重建索引。
- **价格维度与不适用状态**：价格维度状态新增 `not_applicable`（与 `priced/missing/declared_free` 语义分离）：`chat_token` 四维均适用；`embedding_input`/`rerank_input`/`decision_input` 仅 `input_uncached` 适用，缓存读/缓存写/输出为 `not_applicable`，思考输出价、阶梯、忙闲时段不适用。`not_applicable` 的 price 必须为 null、平台价推导为 null、不参与就绪判定；不得把不适用写成 `declared_free`。价格版本持久化 `billing_profile`（新发布版本必须非空；历史 NULL 版本不得用于新调用，仅保留回放）；平台价/原价就绪判定按 profile 只检查适用维度；生效平台价版本或其同版本供应商原价版本的 `billing_profile` 为 NULL 或与当前描述不一致时状态为 `price_profile_mismatch`（价格版本待重发），须由运营按当前描述重新发布平台价：发布平台价时历史 NULL 形态的供应商原价版本不得直接沿用，须复制为新共享版本并按当前描述固化 `billing_profile`（显式形态不一致仍拒绝，须先重新发布供应商原价），不得归并为「价格维度未补齐」提示补齐维度。对话模型四维、思考输出价、阶梯与忙闲时段保持不变。
- **供应商价格 type 映射**：由 provider price adapter 按登记 `price_type_bindings` 或供应商机器可读 `type` 映射，不再假设全局 `input_token`：DashScope `embedding_token` → 实时输入 token（`input_uncached`）；`embedding_token_batch` → Batch 输入，保留原始快照并标记 `batch_unsupported`（平台当前无 Batch 调用链路，不进入平台价）；对话 type 沿用既有四维映射，对话 Batch type `input_token_batch`/`output_token_batch`（Batch File）与 `input_token_batch_chat`/`output_token_batch_chat`（Batch Chat）保留原始快照并标记 `batch_unsupported`，不进入平台价；未登记 type 必须显式失败并列出未知项与模型 ID，不得静默跳过或只 continue 返回成功；存在未知 type 时不发布价格版本。
- **统一重排出口**：`POST /api/v1/model-gateway/v1/reranks`，请求白名单 `model/query/documents/top_n`（`top_n` 可选正整数且不大于 documents 数量）；沿用网关令牌＋四关联准入、重放 409、访问日志（protocol=rerank）、指标与结算（用量明细 `source=rerank`）。入口按 descriptor 校验 `purpose=RERANK`、`billing_profile=RERANK_INPUT`，类型不符按 `GATEWAY_MODEL_NOT_FOUND` 且 `model_state=kind_mismatch` 拒绝。渠道适配：DashScope 预设走原生重排端点，自定义渠道走 `{custom_base_url}/reranks`；响应统一为 `results[{index, relevance_score}]` 与 `usage`；`UsageNormalizer` 对重排输入取 `prompt_tokens`（缺则 `total_tokens`），输出/缓存/思考明确记 0。
- **重排失败与默认重排模型**：平台默认重排模型（`system_model_defaults.rerank_model_id`）只接受 `purpose=rerank` 且 `billing_profile=rerank_input` 的模型；平台默认重排模型驱动检索，未配置时关闭；目录不可达、模型不可用或调用失败时必须记录 `rerank_failed` 或审计原因，保留向量序结果，不得静默关闭。内核 `GatewayRerankModel` 适配官方 `RAGMiddleware.rerank_model` 的 `ChatModelBase.generate_structured_output` 公开契约，解析官方 `<user-query>` 与 `<candidate id="cN">` 消息并经网关返回有序 id。

### 6.5.8 统一决策出口（2026-12 目标态，ADR-044/045）

- **单一出口**：`POST /api/v1/model-gateway/v1/decisions`（非流式整包 `byte[]`），对内统一采用 System One 形状，首期衔接百炼 `decision-model`；不按供应商另设出口、不做跨协议转换（入口协议与渠道决策协议必须一致）。
- **入口 DTO 白名单**：仅受理 `model`（非空字符串，平台模型 ID）、`state`（字符串/对象/数组，必填）、`questions`（非空对象且 ≤16 题）与可选图片字段 `image`/`images`/`assets`（三者至多一个）。每道题含 `type∈{noul,choice,score}`、`instructions`（字符串/对象/数组，可选）与 `criteria`（`choice` 为对象 1–255 项、`score` 为数组 2–255 级、`noul` 为可选对象）；未定义字段 400 `GATEWAY_PARAM_REJECTED`。图片仅允许 Base64 载荷：`image`/`images` 元素为对象（可含可选 `type:"image"`，并二选一提供 `data_base64` 纯 Base64 或 `url` 为 `data:image/...` Data URL），`assets` 为 `assetId → 图片对象` 映射且每个对象必填 `type:"image"`；禁止任意外部 `http(s)://` URL、字符串图片与非标准 `data` 字段；单请求总字节上限 8 MiB、图片张数上限 4 张（均为代码常量，非配置面）。`state`、`questions`、图片字节、`answers`、`probabilities` 为判定正文，零正文（不写运行日志、访问日志、审计、指标、错误摘要与诊断包，§12.9）。
- **类型与渠道校验**：入口按归一模型描述校验 `purpose=DECISION` 且 `billing_profile=DECISION_INPUT`，不符按 `GATEWAY_MODEL_NOT_FOUND` + `model_state=kind_mismatch` 拒绝且不触达上游；渠道须支持决策协议并配置有效 `decisionUrl`（§6.5.4），否则 `GATEWAY_CHANNEL_UNAVAILABLE`；模型须平台价生效且仅输入维度适用（§5.13.3），未就绪不发起上游请求。
- **链路复用**：沿用网关令牌＋有效登录会话鉴权、四关联准入（账号/设备/有效轮/计费主体）、`X-UWork-Reply-Id` 与 `X-UWork-Request-Id`、逐调用守卫、`request_id` 重放 409 `BILLING_CALL_REPLAYED`、调用落 `business_gateway_call_record`（`is_stream=0`）、逐调用访问日志（`protocol=decisions`，字段沿用 §6.9 既有字段集，无 `state`/`questions`/`answers`/图片）与指标；`GatewayCallKind` 增 `DECISION`。
- **上游适配与错误分流**：首期 `systemone`：`POST {decisionUrl}`（Bearer 上游密钥），请求去除 UWork 内部附加字段并将 `model` 替换为渠道 `upstream_model_id`；上游 `400` 参数/超长不重试（`GATEWAY_UPSTREAM_REJECTED`，附脱敏摘要）；`503`/网络/超时最多 1 次切换健康渠道重试（`GATEWAY_CHANNEL_UNAVAILABLE` 耗尽）；网关上游超时常量为代码常量（初值 5 秒，非配置面）；响应原样透传上游 `answers`/`model`/`usage`/`latency_ms` 等 JSON，只提取 usage 计量，不落正文。预留 `openai_decisions`（`/v1/decisions`，`input`＋`questions` 数组，题型 `predicate/choice/score`，usage 双字段）为后续适配器，不进入首期范围；不改变内核对内契约去迎合单家供应商。
- **用量归一与计费**：`UsageNormalizer.normalizeDecision` 认 `usage.input_tokens`（缺则 `prompt_tokens`，缺则 `total_tokens`），输出/缓存读/缓存写/思考明确 0，`precision=MEASURED`、来源标签 `decision`；上游未返回可用输入记 `unknown`（不当 0、不扣用户、平台承担并告警）；用量明细 `source=decision`，按平台价快照仅 `input_uncached` 维度计费（§5.13.3）；`source=decision` 纳入辅助调用 source 清单（§5.4.3）。
- **默认配置投影**：`GET /v1/model-defaults` 与 `GET/PUT /api/v1/admin/model-defaults` 增 `decision_model_id`（空串＝未配置）与只读 `decision_model` 状态（来源/就绪/原因），登记见 §9.12 与 §6.9；客户端不可见、不提供设置入口。
- **错误码**：不新增错误码，复用 `GATEWAY_TOKEN_INVALID`／`GATEWAY_PARAM_REJECTED`／`GATEWAY_MODEL_NOT_FOUND`（`model_state=kind_mismatch`）／`GATEWAY_CHANNEL_UNAVAILABLE`／`GATEWAY_UPSTREAM_REJECTED`／`BILLING_CALL_REPLAYED`／`MODEL_NOT_READY`／`BILLING_ROUND_INVALID`（§5.13.3）。政务/内网部署仅准栈内端点由部署面将渠道 `decisionUrl` 配置为栈内端点保证，内核与网关不按部署形态加特殊分支。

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
| PoC-5 | 渠道内重试 | 渠道注入 5xx/超时 | 重试前重新检查轮次/余额/额度；只在渠道内重试、不跨渠道切换，每次实际尝试独立 retry_seq，重复用量不重复计费；已停止不得重试，错误显式 |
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
| POST | `/api/v1/model-gateway/v1/embeddings` | 统一嵌入出口（§6.5.6、ADR-031）：OpenAI 兼容、非流式；请求白名单 `model/input/encoding_format/dimensions`；按 descriptor 校验 `purpose=EMBEDDING`/`billing_profile=EMBEDDING_INPUT`；沿用四关联准入、轮归属头、调用记录、访问日志与用量归一（仅输入用量）；仅 `openai` 协议渠道承载；平台价未就绪不触达上游 |
| POST | `/api/v1/model-gateway/v1/reranks` | 统一重排出口（§6.5.7）：请求白名单 `model/query/documents/top_n`；按 descriptor 校验 `purpose=RERANK`/`billing_profile=RERANK_INPUT`；DashScope 预设走原生重排端点、自定义渠道走 `{custom_base_url}/reranks`；响应统一 `results[{index,relevance_score}]` 与 `usage`；访问日志/指标 `protocol=rerank`，用量明细 `source=rerank` |
| POST | `/api/v1/model-gateway/v1/decisions` | 统一决策出口（§6.5.8、ADR-044）：非流式整包；请求白名单 `model/state/questions`（`noul/choice/score`，题数 ≤16）与可选 `image/images/assets`（至多一个，仅 Base64/Data URL，单请求 ≤8 MiB、图片 ≤4 张）；按 descriptor 校验 `purpose=DECISION`/`billing_profile=DECISION_INPUT`，不符 `GATEWAY_MODEL_NOT_FOUND` + `model_state=kind_mismatch`；首期上游协议 `systemone`（`decisionUrl` 完整端点、Bearer 上游密钥），预留 `openai_decisions`；上游 400 不重试、503/超时最多切渠道 1 次、短超时常量；响应原样透传 `answers/usage/latency_ms`；访问日志/指标 `protocol=decisions`（无 `state/questions/answers`），用量明细 `source=decision`（仅输入计费） |
| POST | `/api/v1/model-gateway/byok/v1/chat/completions` | OpenAI 协议 BYOK 独立出口；只记用量，不进轮次、守卫、结算与清扫 |
| POST | `/api/v1/model-gateway/byok/anthropic/v1/messages` | Anthropic 协议 BYOK 独立出口；白名单与上游编码见本节末 |
| POST | `/api/v1/me/byok/models` | 登录态；入参 `{base_url, protocol, api_key}`，返回 `{models:[{id}]}`；同时承担模型列表拉取与校验 |
| GET | `/api/v1/me/byok/providers` | 登录态返回供应商预设；代码资产 `db/byok_provider_presets.json`，不含密钥；返回 `icon_url` 品牌图标绝对地址 |
| POST / DELETE | `/api/v1/devices`、`/api/v1/gateway-tokens`、`/api/v1/gateway-tokens/{id}` | 设备注册、网关令牌签发与吊销；签发要求登录会话绑定设备与请求 `device_id` 一致 |
| GET | `/api/v1/models` | 登录态模型目录：业务默认值、descriptor 字段（`model_purpose`、`billing_profile`、`embedding_dimension_options`、`embedding_dimension_default`、`embedding_dimensions`＝effective dimension）、上游同步快照展示字段（`capabilities`、`embedding_dimensions`、`context_window`、`max_output_tokens`、`thinking_levels`、`default_level`，运营维护值优先，`null`＝上游未提供；`embedding_dimensions` 仅 `purpose=embedding` 有值、未补齐为 `null`；不含管理信息）、思考档位字段与生效平台价；返回 `provider/icon_url`，模型复用所属供应商品牌图标 |
| GET | `/api/v1/model-defaults` | 登录态读取平台级默认模型配置（ADR-034；§9.12）：`{version, memory_model_id, embedding_model_id, rerank_model_id, decision_model_id, updated_at}`；无行＝未配置（`version=0`、其余字段 `null`）；`rerank_model_id`/`decision_model_id` 空串/`null`＝未配置（关闭重排/决策辅助）；平台管理端另提供只读 `decision_model` 状态（来源/就绪/原因）；客户端只读不提供设置入口、不展示决策模型 |
| GET / PUT | `/api/v1/admin/model-defaults` | 管理端维护平台级默认记忆模型、向量模型、默认重排模型与默认决策模型（operator 鉴权＋写审计）：GET 返回同形状（含只读 `decision_model` 状态）；PUT 受理 `{memory_model_id, embedding_model_id, rerank_model_id, decision_model_id}`（可空＝未配置），返回更新后视图；未登记字段 400 `GATEWAY_PARAM_REJECTED`；记忆模型须 `purpose=CHAT`、向量模型须 `purpose=EMBEDDING`（且维度规格有效）、重排模型须 `purpose=RERANK`、决策模型须 `purpose=DECISION` 且 `billing_profile=DECISION_INPUT`，profile 不匹配、模型不在目录、显式下架或运行未就绪 409 `MODEL_NOT_READY`（按 `default_state` 判定，不要求上架；`unknown` 一律拒绝）；并发写入版本冲突 409 `MODEL_DEFAULTS_VERSION_CONFLICT`（刷新后重试） |
| GET / POST | `/api/v1/admin/channels` | 渠道卡片列表与创建；创建落库前强制连接预检；返回 `provider_label/icon_url` |
| POST | `/api/v1/admin/channels/preflight` | 保存密钥前的一次性连接预检，不落库、不保存密钥 |
| PATCH | `/api/v1/admin/channels/{id}` | 重命名、轮换密钥、启停；自定义渠道可改地址与协议 |
| POST | `/api/v1/admin/channels/{id}/probe` | 探活并持久化时间、结果、HTTP 状态与耗时 |
| POST | `/api/v1/admin/channels/{id}/models/sync` | 只读同步候选（取供应商原生模型端点），不自动写目录或上架；候选含平台能力标签、上下文窗口与最大输出；成功后刷新进程内候选缓存 |
| GET | `/api/v1/admin/channels/{id}/models/candidates` | 最近一次成功同步的候选内存缓存（按渠道连接指纹校验，连接变更即失效）：返回 `{channel_id, synced_at, candidates}`；未同步或失效时 `synced_at=null`、`candidates=[]`；添加成功后把本次请求的上游模型 ID 标记为已添加 |
| POST | `/api/v1/admin/channels/{id}/models` | 批量添加；重复提交幂等跳过；添加时同步一次上游快照并保存，且模型尚无原价版本时按快照 `prices_raw` 自动发布供应商原价版本（无法映射时 `snapshot_warning` 提示）；返回 `{channel_id, added, skipped, snapshot_warning}`，`snapshot_warning` 在快照或原价未取得时为提示文案，否则为 `null`（模型仍添加） |
| POST | `/api/v1/admin/channels/{id}/models/resync` | 运营手动触发重新同步（可选查询参数 `model_id` 只同步一个模型）：按供应商原生端点拉取并逐项列出差异（能力、思考档位、窗口、向量维度等非价格快照字段；默认档变化并入 `thinking_levels` 项的 `default` 展示），生成待确认差异，不立即生效；返回 `{diffs:[差异], missing_models:[{model_id, upstream_model_id}]}`。整渠道同步时上游未返回的模型列入 `missing_models`，不生成差异、不改其快照与运营值；指定 `model_id` 而上游未返回时 503 `GATEWAY_CHANNEL_UNAVAILABLE`，不在目录中时 404 `GATEWAY_MODEL_NOT_FOUND`（均不写入）；拉取期间渠道连接被修改时 400 `GATEWAY_PARAM_REJECTED` |
| POST | `/api/v1/admin/model-sync-diffs/{id}/confirm` | 确认待生效差异并应用：只应用确认项；运营维护过的字段（支持档位、窗口、能力标签、补齐的价格等）不被覆盖；确认 `thinking_levels` 时一并应用候选快照的推导默认档；确认 `prices` 时按 §6.5.5 合并规则发布新原价版本并同步快照 `prices_raw`，若模型已有平台价版本则同时按原系数/最低计费与当前平台兑换比例发布新平台价版本（生效于后续调用，历史账单不追溯；确认前以当前最新原价摘要校验差异未过期；平台兑换比例未设置时以 `EXCHANGE_RATIO_UNSET` 拒绝且不写入）；差异已处理（含重复与并发确认）返回 400 `GATEWAY_PARAM_REJECTED`，不重复生效与审计 |
| DELETE | `/api/v1/admin/channels/{id}/models?model_id=<编码后的平台模型 ID>` | 单条移除，无请求体，返回 `{channel_id, model_id, remaining_models, routing_enabled, warning?}`；`model_id` 缺失或空白返回 400，不存在返回 404 `GATEWAY_MODEL_NOT_FOUND`；同事务清理该模型的覆盖层、同步快照/待确认差异与当前价格版本（不涉历史账务快照与调用记录的价格快照） |
| PATCH | `/api/v1/admin/channels/{id}/models?model_id=<编码后的平台模型 ID>` | 受理 `upstream_model_id`、`capabilities`、`context_window`、`max_output_tokens`、`thinking_levels`、`model_purpose`、`billing_profile`、`embedding_dimension_options`、`embedding_dimension_default`、`embedding_dimensions`（至少一项，缺省字段不修改）；`model_purpose`/`billing_profile` 必须为已登记枚举值（含 `decision`/`decision_input`），`embedding_dimension_options` 为非空正整数数组、`embedding_dimension_default` 为正整数且属于允许值（这些覆盖字段进入快照 `operator_overrides`，不属于 `capabilities`）；窗口两字段为正整数；`embedding_dimensions` 为当前有效维度，必须属于允许值（无允许值时拒绝），显式 `null` 清除运营值并回落登记/覆盖默认维度；`thinking_levels` 为平台五档子集数组或 `null`（清除覆盖回「跟随预置」），`[]` 为明确无档位；不受理 `default_level`（默认档只在模型配置设置）；平台模型 ID 不在请求体中出现；`model_id` 缺失或空白返回 400，不存在返回 404 `GATEWAY_MODEL_NOT_FOUND` |
| GET | `/api/v1/admin/channel-presets` | 六家供应商适配器摘要，不含连接技术字段编辑能力；返回 `icon_url` |
| GET | `/api/v1/admin/models` | 聚合模型状态（含「价格版本待重发」「价格维度未补齐」「系数未填」「向量维度未补齐」告警态）、descriptor 字段（`model_purpose`、`billing_profile`、`dimension_options`、`dimension_default`、`effective_dimension`、`descriptor_source`、`price_type_bindings`）、业务默认值、最终显示名与可空 `display_name` 覆盖、上游同步快照（能力标签、窗口、最大输出、向量维度）及管理信息（`capabilities_raw` 上游原始能力取值、`synced_at` 最近同步时间、`operator_overrides` 运营维护值（窗口、`thinking_levels`、`embedding_dimensions`；不含 `default_level`）、`field_sources` 为 `capabilities/context_window/max_output_tokens/thinking_levels/embedding_dimensions/default_level` 各标 `upstream`/`preset`/`operator`/`unknown`、`default_level_override` 为覆盖层实际存储值（可空；`default_level` 为生效值＝覆盖层存储值属支持档位时取之，否则取快照预置推导值）、`thinking_levels_hint` 文档仅点名基础名而快照按同族推断时的提示）、思考档位字段与三态、供应商原价、模型系数与平台价；返回 `provider/icon_url`、`default_state`（默认用途就绪状态）与 `state_reason`/`default_reason`（对应就绪状态原因，ready 时为 null） |
| PUT | `/api/v1/admin/models/defaults?model_id=<编码后的平台模型 ID>` | 受理 `is_available/default_level`（五档 `low/medium/high/xhigh/max` 之一或 `null`＝不设默认档；非空值须属于该模型有效支持档位，否则 400 `GATEWAY_PARAM_REJECTED`）与可选 `display_name`；缺省不修改显示名，空字符串清空覆盖，`default_window_ratio` 为已删除字段，请求携带即 400；平台模型 ID 不出现在路径或请求体中，`model_id` 缺失或空白返回 400 标准错误体（RFC 9457，含 `trace_id`） |
| GET | `/api/v1/pricing` | 公开只读、免登录；响应含 `rate_version`、`generated_at`、`models[]`（`model_id`、`provider`、`rate_version`、`effective_from`、`effective_to`、平台价四维 `input_uncached_credits_per_mtok`/`cache_read_credits_per_mtok`/`cache_write_credits_per_mtok`/`output_credits_per_mtok`、可选 `thinking_output_credits_per_mtok`、`min_charge_credits`、`reference_multiplier`（相对消耗参考，无平台价或画像缺失时为 `null`）、阶梯与忙闲时段平台价条目）与 `upcoming[]`（未来生效版本与新旧平台价对照）；不含供应商原价、模型系数、兑换比例、币种原价、画像权重与锚及网关成本参数；无生效平台价时客户端显示「价格未配置」，不填假值。模型目录与 `/api/v1/admin/models` 的平台价子对象字段同名（`*_credits_per_mtok`），不保留 `_ktok` 旧名 |
| POST | `/api/v1/admin/provider-prices` | 发布供应商原价版本（版本号服务端递增）：`model_id`、`currency`（真实币种）、`price_unit`（受控单位，当前仅受理 `每百万tokens`，其它值 400 `GATEWAY_PARAM_REJECTED`）、四维各自 `*_state`（`priced`/`missing`/`declared_free`/`not_applicable`）与 `*_price`（`priced` 时非空且可为 0＝真免费；`declared_free` 按 0 计且显式记录；`not_applicable` 必须为 null 且不参与就绪判定）、`billing_profile` 随价格版本持久化（由 descriptor 写入，`UNKNOWN` 拒绝发布）、可选 `thinking_output_price`（思考模式输出价）、可选 `tiers[]`（`up_to_input_tokens`＋四维原价，按单次请求输入长度分档）、可选 `time_bands[]`（`band_name`/`band_start`/`band_end`/`weekdays`＋四维原价，按北京时间 UTC+8 匹配、跨零点环绕、起止不得相同不按全天处理；法定节假日按空闲未实现，另立事项）；不记录来源；原价版本本身不携带生效区间，生效区间随同版本平台价版本（由 `/api/v1/admin/model-prices` 指定 `effective_from`，新版本生效时间必须严格晚于现有最新版本并封口旧开放版本） |
| POST | `/api/v1/admin/model-prices` | 发布平台价版本（版本号服务端递增）：`model_id`、`coefficient`（模型系数，必填，无缺省值、无全局默认；改系数生成新版本）、`min_charge_credits`、生效区间（立即或指定时间生效）；**兑换比例不随请求传入**——服务端读取 `system_exchange_ratio` 当前版本并冻结进价格版本，未设置时拒绝（409 `EXCHANGE_RATIO_UNSET`），请求携带 `exchange_ratio` 按已删除字段拒绝（400 `GATEWAY_PARAM_REJECTED`）；由服务端按 `原价 × 兑换比例 × 系数` 推导的四维平台价（积分/百万 token）与可选 `thinking_output_credits_per_mtok`；原价维度 `missing` 时对应平台价为空并触发 `price_incomplete` 告警态；平台价版本持久化 `billing_profile`，就绪判定按 profile 只检查适用维度，`not_applicable` 维度平台价为空且不视为告警 |
| GET | `/api/v1/admin/exchange-ratio` | 读平台积分兑换比例（operator）：`{ratio, version, updated_by, updated_at, affected{models_to_republish, models_pending_future, derived_plans, manual_plans}}`；未设置时 `ratio=null`、`version=0`；`affected` 为按当前库存计算的重估影响面，供保存确认弹窗展示 |
| PUT | `/api/v1/admin/exchange-ratio` | 写平台积分兑换比例（operator）：受理 `ratio`（必填正数，`DECIMAL(18,8)`，超精度拒绝），立即生效；**变更即平台级重估（单事务、失败整体回滚）**——插入新版本行；为所有已有平台价版本的模型按既有系数/最低计费与供应商原价 × 新比例发布新平台价版本（冻结新比例与推导价；已有更晚待生效版本的模型跳过并报告，不静默覆盖）；`credits_source='derived'` 的非体验套餐按新比例重算包含积分并递增 `config_version`（`manual` 手工优惠套餐保持不变）；写审计（前后比例、重发模型清单、跳过清单、重算派生套餐数、保留手工套餐数）；响应返回 `{ratio, version, updated_by, updated_at, models_republished, models_skipped[{model_id, reason}], plans_rederived, plans_manual_kept}` |
| GET | `/api/v1/admin/usage-profile` | 读平台用量画像（operator）：`{input_weight, output_weight, cache_read_weight, cache_write_weight, version, updated_by, updated_at}`；取自 `system_usage_profile` 最新版本行（V28 写入种子行，故恒有值） |
| PUT | `/api/v1/admin/usage-profile` | 写平台用量画像（operator）：受理四维权重（可携带 `expected_version` 做并发乐观锁，冲突 409）与四维非负、和为 1 校验（偏差容忍 1e-6），违规 400 `GATEWAY_PARAM_REJECTED`；版本化插入新行并写审计（前后四值与版本）；**只影响后续相对消耗参考下发**，不重发平台价版本、不改冻结平台价、不重算套餐积分、不追溯历史账单 |
| POST | `/api/v1/admin/billing-items` | 计费项发布与维护（非 token 计费项；忙闲时段并入原价版本的 `time_bands[]`） |
| GET / POST / PATCH | `/api/v1/admin/plans`、`/api/v1/admin/plans/{id}` | 当前套餐商品要素与上下架；PATCH 必须携带 `expected_config_version` |
| GET | `/api/v1/admin/trial-metrics` | 体验发放摘要 |
| GET | `/api/v1/public/plans` | 免登录返回当前在售套餐平铺字段与 `plan_id/config_version`，不返回版本集合 |
| POST | `/api/v1/orders` | 提交 `plan_id + config_version`；组织首购另提交组织名称与可选信用代码，不提交 `seats/channel` |

请求头沿用 `X-UWork-Reply-Id` 与 `X-UWork-Request-Id`。全平台只保留供应商原价与平台价两套价格：客户端常显摘要展示相对消耗参考、详情按需展示平台价（口径见 §5.7，ADR-030），管理端不提供参考结构单价（§5.4/§5.7）。渠道管理响应包含非敏感的 `base_url/custom_base_url/custom_protocol/model_catalog/last_probe_*`；`base_url` 为按供应商适配器或自定义配置解析后的生效 API 地址（只读，不落库），不返回优先级、权重、重试策略；`model_catalog` 为 `{model_id, upstream_model_id, capabilities?}` 对象数组，`model_id` 按 `{provider}/{upstream_model_id}` 生成，`capabilities` 取平台统一能力标签集 14 项标识（文本模型/深度思考/视觉理解/全模态/语音识别/语音合成/实时语音交互/图像生成/视频生成/3D 生成/世界模型/音频理解/向量模型/重排模型），非空时按固定顺序落库，仅用于展示、筛选与识别，不参与路由、计费与就绪判定；能力与窗口的完整展示字段来自上游同步快照。平台模型 ID 创建后不可修改；存量模型 ID 一次性回填为 `{provider}/{upstream_model_id}`，不留别名，回填只改当前配置（渠道目录、显示名与上架覆盖层、价格版本、忙闲时段价），历史账单、调用记录、诊断事件与账单价格快照保留当时模型 ID。按平台模型 ID 寻址的修改与移除一律以查询参数 `model_id` 传完整 ID（可含多个斜杠，如 `dashscope/MiniMax/MiniMax-M4`），不作路径段——含编码斜杠的路径段请求会被拒绝（实测 400，拒绝层未定）；`/models/{model_id}` 映射已删除，不留兼容端点。服务端路由层错误（缺必填参数、参数类型不匹配、请求体不可读、未知路径 404、方法不允许 405、媒体类型不支持等）统一返回架构 §4 的 RFC 9457 标准错误体并带 `trace_id`，不新增错误码。

供应商与模型品牌图标由服务端 `static/model-icons` 统一提供，公开路径为 `/model-icons/{asset}`；接口返回按当前请求源生成的绝对 `icon_url`。模型图标复用所属供应商品牌图标，未知供应商返回 `null`，客户端与管理端使用通用模型图标回退，不缓存或推断模型 ID 前缀。管理端本地 Vite 代理与生产同源反向代理必须转发 `/model-icons` 到服务端，避免图片请求落入前端应用入口。

Anthropic 出口鉴权双头兼容：`x-api-key` 优先，回落 `Authorization: Bearer`；两类请求头在两口同义。上游协议由模型适配器解析，`openai` 转发至 `{base_url}/chat/completions`，`anthropic` 转发至 `{base_url}/v1/messages` 并附 `anthropic-version: 2023-06-01`，鉴权使用渠道密钥。入口协议与候选渠道协议必须一致，不一致显式 400 拒绝。Anthropic 请求 DTO 白名单为 `model/messages/system/max_tokens/stream/thinking/output_config/temperature/top_p`，白名单外顶层字段显式拒绝。用量映射为 `input_tokens/output_tokens → prompt_tokens/completion_tokens`、`cache_read_input_tokens/cache_creation_input_tokens → 缓存读/写`；流式在 `message_start` 吸收输入与缓存字段，在 `message_delta` 归并输出字段。

BYOK 出口必需头为 `X-UWork-Request-Id`、`X-UWork-Reply-Id`、`X-UWork-Byok-Base-Url`、`X-UWork-Byok-Key`，鉴权与现有网关出口的双头一致。密钥只随请求交给网关，云端不落盘、不保管、不进日志与审计；调用记录只存上游主机名，不存完整地址与正文。Anthropic BYOK 请求白名单为 `model/messages/system/max_tokens/stream/thinking/output_config/tools/tool_choice/stop_sequences/metadata/temperature/top_p` 共 13 字段，白名单外顶层字段显式拒绝；平台端点白名单为 `model/messages/system/max_tokens/stream/thinking/output_config/temperature/top_p` 共 9 字段（思考档位按 `output_config.effort` 透传）。BYOK 错误码沿用网关码面，不新增错误码：`GATEWAY_TOKEN_INVALID`、`GATEWAY_PARAM_REJECTED`、`GATEWAY_CHANNEL_UNAVAILABLE`。

错误码（唯一登记）：`GATEWAY_TOKEN_INVALID`（401/403/404，会话无效、设备不属于当前账号/会话绑定设备不一致、设备或令牌不存在）、`GATEWAY_MODEL_NOT_FOUND`（404，模型不在可用目录或已下架并附原因）、`GATEWAY_CHANNEL_UNAVAILABLE`（503，无可用渠道或切换穷尽）、`GATEWAY_PARAM_REJECTED`（400，白名单外字段）、`GATEWAY_UPSTREAM_REJECTED`（400，上游拒绝用户参数，附 `http_status` 与脱敏摘要）、`BILLING_CALL_REPLAYED`（409，同 request_id 重放）、`MODEL_NOT_READY`（409，模型未就绪：用户面要求上架且运行就绪；平台默认与辅助轮按 `default_state` 判定不要求上架；显式下架或缺启用渠道、平台价、价格维度未补齐、系数未填或向量模型维度未补齐）、`MODEL_DEFAULTS_VERSION_CONFLICT`（409，默认模型配置并发写入版本冲突，刷新后重试）、`PLAN_CONFIG_CHANGED`（409，套餐配置在浏览与下单或编辑之间变化）、`EXCHANGE_RATIO_UNSET`（409，平台兑换比例未设置时发布平台价版本或创建/编辑非体验套餐被拒）。

可观测（2026-11-28）：actuator＋micrometer，指标 `uwork.gateway.call.duration`（结果、协议、是否流式）、`uwork.gateway.attempt`（结果、渠道）、`uwork.gateway.retry/switch/replay/conflict/reject/channel_fault`、`uwork.gateway.channel_health`；每次调用一行访问日志（request_id、reply_id、model_id、channel_id、protocol、stream、attempts、outcome、http_status、ttfb_ms、total_ms、四类 token、precision），`protocol` 取值含对话/嵌入/重排/决策（`decisions`，§6.5.8），不含正文、提示词、上游原始响应与决策判定正文（`state`/`questions`/`answers`/`probabilities`/图片字节）；结果取值 `ended／interrupted／rejected（上游拒绝用户参数）／unavailable（候选穷尽或均无该模型）`，尝试环终局失败同样留一行；`http_status` 为回给客户端的状态，`ttfb_ms` 为上游受理时延；`reject` 按错误码计（`GATEWAY_PARAM_REJECTED`、`GATEWAY_UPSTREAM_REJECTED`），`conflict` 计同 request_id 异摘要；指标端点只在既有内网边界暴露。体流空闲超时默认 180 秒（PoC-3 实测后再定）。流式中继响应不套用容器默认异步超时：下游响应的存活只由上游读写超时、体流空闲看守与下游断开约束；容器默认到期会把超过该时长的流在半途正常收尾，客户端读到无异常的 EOF 并把半截响应当成完整响应。

- **流式中继保真（2026-12-25 走查修订）**：流式对话请求显式 `Accept-Encoding: identity`，不向供应商协商压缩——OkHttp 默认自动加 `Accept-Encoding: gzip` 并透明解压，上游对 SSE 压缩时 zlib 按块缓冲会把 token 流攒成数秒一块的大突发（对齐 AgentCore 出口 JDK HttpClient 不发送 Accept-Encoding）；仅流式请求使用，非流式（嵌入/重排/预检/非流式对话）保留 OkHttp 透明解压兜底。流式响应回写 `Cache-Control: no-cache`、`X-Accel-Buffering: no`，上游帧到达即 flush。流中守卫观测（§5.5.2-4）不得阻塞中继读循环：读循环只登记最新应计（`StreamGuardObserver.offer` 非阻塞），有界守护调度线程池（4）按固定 200ms 节奏把最新值写入 `GuardService`（覆盖滞后旧值；等值应计不重复落库），流收尾（含中断与运行时异常）同步冲刷欠账，保证调用收尾（metering/accessLog 前）观测已落地；观测落库失败按守卫尽力路径只记 WARN（仅 request_id 与异常类名），不中断已获准的在途流（最终结算才是收费真源）。中继读循环内不做同步数据库写入。

---

