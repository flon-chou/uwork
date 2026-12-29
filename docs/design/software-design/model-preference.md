# 9. 模型偏好

> 元信息：角色=域设计·模型能力与用户偏好｜状态=基线 v2 修订 3（自包含化：全部设计细节内联于本文）｜更新=2026-11-18
> 上游：design README §2（REQ-MODEL↔US 索引）、本文 §6（参数保真 PoC 门禁）、§2.7.1/§2.7.2（云偏好与本地缓存 DDL）
> 关键裁定：默认档=逐模型配置（D-15）；思考五档+映射表（D-12）；档位/窗口不受套餐约束（D-13）；偏好云端为准+本地缓存（D-14）；模型平台级统一管理，客户端自定义模型（BYOK）按设备本地登记并经独立网关通道，已于 2026-11-28 纳入实现口径。

---

## 9.1 四控件 → 官方字段

| 控件 | 官方字段 | 落点 | 生效时机 |
|---|---|---|---|
| 思考开关 | `Parameters.thinking_enable: bool \| None`（2.0.12 起为三态：未配置即不下发，交回厂商默认）；Anthropic 另有 `thinking_mode: adaptive/enabled/disabled` | 会话聊天模型配置的 parameters | 下一轮（中间件应用，§9.3）；**偏好不发 PATCH**，仅模型切换走 PATCH（运行中 409） |
| 思考强度 | 平台五档 `low/medium/high/xhigh/max`，映射见 §9.9：OpenAI 兼容 `reasoning_effort`；Anthropic `output_config.effort`（`thinking_budget` 仅旧模型/兼容端点）；百炼按 `reasoning_effort` / `thinking_budget`（互斥规则见 §9.9）；Kimi `reasoning_effort` | 同上 | 同上 |
| 显示状态 | 无（客户端偏好，不联动厂商参数） | 客户端模型选择器下拉列表：`display=false` 的模型不显示（默认显示） | 保存并刷新偏好后立即 |
| 上下文窗口 | 官方 `ContextConfig.trigger_ratio`（0.30–0.90，与保留/缓冲比联动钳位） | Agent 上下文配置的**每轮覆盖**（中间件） | 下一轮（运行前） |

**核心结论（源码实证）**：不需要自研「厂商参数注入」——官方模型类已把参数写进请求：百炼把 `enable_thinking` 写进扩展请求体（AgentScope 2.0.9 `model/_dashscope/_model.py:258-267`）、OpenAI 把 `reasoning_effort` 写进请求（`model/_openai_chat/_model.py:242-244`）、Anthropic 把 `thinking/budget_tokens` 写进请求（`model/_anthropic/_model.py:259-264`）。产品要做的只是把「平台五档」翻译成各厂商字段值（§9.9 映射表）+ 经自研网关保真转发。

**语义并不统一，必须逐厂商标注**：
- 2.0.12 复核：思考开关三态化后，「不填即关思考」的隐含语义不再成立——平台五档映射必须显式传值，参数保真回归需覆盖「未配置」用例；ReMe 记忆链的内部模型调用按已裁定口径（2026-11-18，2.0.12 升级报告 D-5 / ADR-021）由我方经官方公开字段 `ReMeMiddleware.Parameters.chat_model` 注入账号级记忆模型专用实例并显式钉 `thinking_enable=False`；**2026-12 记忆与向量模型能力补齐裁定（记忆默认开启）取代 2026-12-21「本阶段不接线、另立事项」状态：目标态接线注入（登记 §9.11），实施与验收前不得声称已满足——生效性仍以一次真实 `auto_memory`/`dream` 请求体断言确认（§9.10）**。
- OpenAI：`reasoning_effort` **只在思考开时发送**（`_openai_chat/_model.py:239-244`）；关闭只是停发强度，部分模型仍可能思考。界面必须把「开关开 + 强度空」视为非法组合。
- Anthropic：新模型**只接受 `thinking_mode=adaptive`**，预算字段会被忽略；关闭必须**同时清空 `thinking_mode`**——它优先于开关字段，只关开关会被覆盖。
- DeepSeek：思考开+强度，原生只支持 `high/max`（官方自带 low/medium→high、更高档→max 映射）。
- Kimi 旗舰（K3）：恒开（能力卡把开关字段标隐藏=强制思考），强度原生 `low/high/max`；上一代仅布尔。
- 智谱 GLM：官方包**无智谱模型类**；只能作为自定义 OpenAI 兼容端点接入，参数无官方保证——界面标注「兼容端点」。

## 9.2 能力注册表：官方能力卡为基线 + 云端覆盖层

官方 `ModelCard`（`model/_model_card.py`）字段与用法：

| 字段 | 用途 |
|---|---|
| `context_size` / `output_size` | 上下文与输出上限；**界面窗口控件只提供 200K / 400K / 1M 三档**（用户裁定 2026-12-24；超过 `context_size` 的档位不可选，见 §9.4） |
| `input_types` / `output_types` / `parameter_schema` | 含 `application/x-thinking`，或 schema 声明 `reasoning_effort/thinking_enable/thinking_budget/thinking`，即「支持思考」 |
| `parameter_schema` / `parameters_overrides` | 每个模型的参数可用性与范围（如思考预算上限） |
| `status` / `deprecated_at` | 上下线状态 |

每厂商 `_models/*.yaml` 是官方已核实的数据（例：旗舰恒开思考的卡片把开关字段标 `hidden: true`；轻量模型的思考预算上限 393216）。

平台覆盖承载三类业务配置（`business_model_overlay`，DDL 见 §2.7.1）：

| 覆盖字段 | 为什么官方没有 | 内容 |
|---|---|---|
| `is_available` | 商业化规则 | 平台运营上架/下架 |
| `default_level` | 产品默认体验 | 默认思考档；默认窗口按 §9.4 公式由 `context_size` 计算并经 `/v1/models` 下发，不在覆盖表存储 |
| `display_name` | 运营展示口径 | 可空覆盖显示名；空值按模型 ID 的 ASCII 分段规则自动生成，且**去掉供应商标识前缀**（平台模型 ID = 供应商标识 + "/" + 上游模型 ID，ADR-028），例 `qwen3.8-flash → Qwen3.8-Flash`、`dashscope/deepseek-v4.1-flash-1214 → Deepseek-V4.1-Flash-1214` |

模型展示分组与排序由系统计算；模型能力标签、上下文窗口与最大输出以上游同步快照为展示与下发真源（上游缺的由运营补齐维护，不参与路由、计费与就绪判定），思考档位按平台五档与供应商适配规则（§9.9）确定，均不存入覆盖表；模型用途、计价形态与向量维度规格由规范化模型描述（运营覆盖 > 供应商模型元数据登记 > unknown）决定（§6.5.7、§9.11）；向量模型的维度允许值/默认值由登记带出、运营只能从允许值中选择有效维度并随云端目录下发，维度是否补齐进入向量用途就绪判定，维度取值本身不参与路由与计费。供应商原价、模型系数与平台价按 §5.4 三层维护。渠道目录条目的 `capabilities` 取平台统一能力标签集（14 项标识见 §6.9），仅用于展示、筛选与识别，不进入覆盖表，也不参与路由、计费与就绪判定。

**合并规则**：客户端展示 = 上游同步快照（能力与窗口的展示与下发真源）+ 云端部署与商业覆盖（渠道目录/上架/档位/价格/默认档/显示名）；平台合并视图之后追加本机启用的自定义模型。快照缺失的能力/窗口以官方 `ModelCard` 兜底，商业配置与显示名以云端为准；自定义模型只在本机登记，不进入平台覆盖表。云端可达但平台模型未上架或缺就绪条件时不可选；仅云端不可达时沿用既有明确失败口径，不把不可达伪装成可用目录。

**模型描述与 `capabilities` 下发（2026-12 纠正版）**：云端 `GET /api/v1/models` 对平台模型下发 `model_purpose`、`billing_profile`、`embedding_dimension_options`、`embedding_dimension_default`、`embedding_dimensions`（有效维度）与展示用 14 项能力标签 `capabilities`（`TR`/`ME` 只映射 `embedding`、不得映射为重排；登记重排模型补 `rerank`）。客户端与内核按 `model_purpose` 筛选：对话选择器/偏好表与组织授权展示只收 `chat`，排除 `embedding`/`rerank`/`unknown`（设置中心「模型」页只承载自定义模型、不展示平台模型，2026-12-24）；`unknown` 一律 fail-closed。`capabilities` 只用于展示、筛选与识别，不参与用途、计价、就绪、路由或默认模型选择（§6.5.7、§9.11）。

**模型为平台级统一管理**（用户裁定 2026-11-03）：不同供应商的平台模型由平台统一目录（网关渠道 `model_catalog` + 覆盖层）管理与计价。自定义模型（BYOK）已于 2026-11-28 实现，来源 `source='custom'`，仅在内核本地登记、经独立 BYOK 网关通道、不进账务；`GET /v1/models` 在平台合并视图之后追加本机启用的自定义模型。

## 9.3 生效时机：中间件每轮应用，不用 PATCH

**官方已给的机制（源码实证）**：聊天服务每次运行都重新构造 Agent（`app/_service/_chat.py:1162-1173`）；会话更新接口在运行中直接返回 **409**，注释写明「Agent 在运行开始时快照配置，中途修改也会被忽略」（`app/_router/_session.py:470-508`）——「在途不打断、下一轮生效」是官方语义，无需自研快照。

**为什么不走 PATCH**（2.0.12 实证口径，2026-11-23 核证回写——原「整对象替换四字段必填」为 2.0.9 旧口径）：官方 ``PATCH /sessions/{id}`` 是 ``exclude_unset`` **字段级部分更新**（省略=保持不变、显式 null=清除），并非整对象替换；但偏好仍不走 PATCH——每轮中间件应用无需持久化会话配置，且避免与运行快照竞争。因此偏好不走 PATCH：

```
偏好存云端（business_model_preference，按账号）
  → 中间件工厂按账号取偏好（60s 缓存；本地缓存表 system_preference_cache）
  → 计费中间件预检（§5.5）
  → 偏好中间件 on_reply：
       agent.model.parameters = merge(当前参数, 本轮偏好)   # 类型保持官方参数类
       agent.context_config.trigger_ratio 等 = 按窗口换算并钳位（§9.4 公式）
  → 官方引擎用改写后的模型/配置执行本轮；本轮内稳定
```

**为什么成立**：官方每轮重建 Agent 与模型实例（`_chat.py:1162`）；模型参数在调用时读取（如 `_dashscope/_model.py:258`）；在 `next_handler()` 之前改写即生效。

**模型切换（用户改选模型）是唯一例外**：仍走官方 PATCH。渲染层只传 `model_id`，内核经 `PATCH /v1/sessions/{session_id}/model`（§8.14）按 `model_id` 解析配置后做官方 PATCH 整对象替换（类型/凭证引用/模型/参数四字段全量）。主进程返回五结果 `applied|conflict|invalid|not_found|failed`，分别对应 200/409/422/404/502；`PreModelSwitch` hook 显式 `deny` 另返回 `denied`（403，携带拒绝原因，不改会话配置、不落排队）。客户端四呈现：`applied`→立即显示新模型、下一轮生效；`conflict`→「本轮不可切换，请结束后重试」并回落实际值；`invalid`→「参数无效」；`not_found/failed`→「切换未生效」及原因。后三类不改本地状态、不排队、不自动重试；下一轮 `REPLY_START` 一律显示实际值。

## 9.4 上下文窗口：换算与钳位

**平台默认窗口（2026-11-29 裁定；云端计算，经 `/v1/models` 下发；`context_size` 取上游同步快照优先）**：

```text
default_window_tokens = min(200000, floor(context_size × 0.90))
context_size 未知时返回 null
用户 window_tokens 偏好优先于平台默认值
运行时 trigger_ratio = clamp(window_tokens / context_size, min(0.30, 200000 / context_size), 0.90)
```

运营端不再配置默认窗口比例；`business_model_overlay.default_window_ratio` 已由 `V8__default_window_tokens.sql` 删除，默认体验端点受理 `is_available/default_level` 与可选 `display_name`（缺省保持、空串清空、非空校验后保存）。用户既有 `window_tokens` 偏好不迁移、不覆盖。运行时下限采用**混合地板** `max(8192, min(0.30 × context_size, 200000))`（2026-11-29 源码复核裁定：官方 trigger 有效域 `(0, 0.9]`，`0.30×size` 为自设产品地板只对中小模型保留；大窗口模型地板降至出厂默认，名义默认＝运行生效）。

官方 `ContextConfig` 字段（`agent/_config.py:51-192`）与平台用法：

| 字段 | 官方默认 | 平台用法 |
|---|---|---|
| `trigger_ratio` | 0.8 | `有效窗口 / model.context_size`，上限 0.9（官方构造校验：超过即压缩） |
| `reserve_ratio` | 0.1 | 按 `min(0.10, trigger/2)` 计算，不单独手调 |
| `context_buffer_ratio` | 0.2 | 保持默认（提前提示模型接近压缩） |
| `tool_result_limit` | 50000 | 保持默认；可配 |
| `compression_fallback_to_truncation` | True | **设为 False**：压缩失败宁可报错，不静默截断（「调小不静默丢」） |
| `compression_tool_enabled` | False | 可选开启：让 Agent 自行在任务间压缩 |
| `max_image_num` | 5 | 保持默认 |

**换算与钳位公式（必钳位，否则官方构造期校验直接抛错——`agent/_agent.py:248-283`：保留比 ≥ 触发比或缓冲比 ≥ 触发比即失败，每轮重建→每轮失败）**：

```
trigger = clamp(window_tokens / model.context_size, min(0.30, 200000 / context_size), 0.90)
reserve = min(0.10, trigger / 2)
buffer  = min(0.20, trigger - 0.05)
# 界面只提供 200K / 400K / 1M 三档（超过 context_size 的档位不可选）；运行时仍按上式钳位
```

示例（2026-11-29 混合地板后）：1M 上下文模型出厂默认 200K → trigger=0.20、reserve=0.10、buffer=0.15（恰在下限，合法——官方硬约束仅 `trigger ∈ (0, 0.9]` 且 reserve/buffer < trigger，见 `agent/_config.py:57`、`_agent.py:670`；0.30×size 是自设产品地板，仅对中小模型保留）；设 300K → trigger=0.30；150K 以下 → 抬到 200K 并提示。

**三条硬规则**：

| 规则 | 实现 |
|---|---|
| 调小不静默丢 | 关闭截断回退；压缩失败抛错并映射 `CONTEXT_COMPRESSION_FAILED`，界面提示「请新建会话或调大窗口」 |
| 压缩可见 | 监听官方压缩事件/自定义事件；在消息流插入「已压缩 N 条历史」提示；无官方事件则在中间件压缩钩子前后记日志并推产品事件 |
| 不可行则拒绝 | 压缩后仍超限：返回 413 语义错误，不截断继续 |

> 界面档位与运行钳位：界面只提供 200K / 400K / 1M 三档（用户裁定 2026-12-24，新增档位另议），超过模型 `context_size` 的档位不可选；三档都容不下的模型不提供选择，按模型最大窗口走。档位值即**整段上下文**：系统提示词、工具 schema 与全部对话历史都计入（官方 `_prepare_model_input()` 全量计 token），不做任何扣除。运行时仍按上式钳位到 `(0, 0.90]`——官方为输出与压缩缓冲预留 10%，故 1M 档在 1M 上下文模型上的实际触发点为 900K。**保存端与运行前双钳位**（防旧值/多端写入）。

## 9.5 参数不生效：「空正文」防线

背景：旧仓「空输出」工单最初被疑为思考参数未生效；排障定案的**真实根因是超时被官方库吞掉取消**（`model/_base.py:219-224` 捕获取消异常后返回空内容），参数本身端侧已透传、上游认读与否未定证。教训：参数生效与否必须**以事件断言取证**，不接受文档推断；错误按完成原因分型（超时/中断/完成），不断言错因。

另一个必须知道的官方坑：百炼模型类的思考开关默认值是 **False（不是未设）**，而请求组装处判断「非空即写入」扩展体（`_dashscope/_model.py:53-57,258-262`）。含义：① 即使关闭也会发送 `enable_thinking=false`——上游可能不认（历史上空正文的一种形态）；② 无法「不发这个字段」（除非改官方类）；③ 「不支持该参数的模型」只能靠能力卡隐藏界面控件，不能阻止请求携带。因此**必须做响应侧校验**，不能假设参数生效。

**三道防线**：

| # | 机制 | 实现 |
|---|---|---|
| 一 | 思考是否发生，看官方思考块事件，不看请求参数 | 中间件在 `on_reply` 包装事件流，记录 `thinking_seen` |
| 二 | 期望关但出现思考块 → 记 `param_ineffective` 诊断事件（不含正文） | 中间件 |
| 三 | 空正文 → 显式错误：`EMPTY_ASSISTANT_OUTPUT`（有输出 token 但无文本）/ `UPSTREAM_EMPTY`（输出 token≈0） | 回复结束事件判定 + 错误码 |

> 不用重试掩盖：思考挤占导致空正文时重试必复发；仅输出 token≈0 的真偶发允许单次重试。

**诊断事件上送与聚合（Q-5 已裁 2026-11-22；2026-11-23 阶段 5 T01 登记——D-1 闭环）**：端侧（内核 `model_guard` 中间件）产生元数据级诊断事件（防线二 `param_ineffective`、防线三空正文两码等；字段＝事件类型/模型/渠道/完成原因分型/时间，**无正文**，REQ-QUALITY-04），经独立通道 `POST /api/v1/diagnostics/events`（登录态 Bearer＋设备一致校验，形制同 `POST /api/v1/audit/events` 但**不进审计哈希链**；body=批量 events[]；载荷白名单/结构校验失败整批拒 `DIAGNOSTIC_EVENT_INVALID`——本节登记）上送，云端聚合表 `business_diagnostic_event`（DDL §2.7.1）承载。管理面聚合 `GET /api/v1/admin/model-ineffectiveness`（operator；按模型聚合事件率＋`EMPTY_ASSISTANT_OUTPUT`/`UPSTREAM_EMPTY` 两码占比、完成原因分型统计（不断言错因）；时间与模型渠道过滤——US-PLT-17 数据源；告警形态 MVP=聚合视图阈值标记 P-8，不新建通知通道）。

## 9.6 显示状态

| 层 | 行为 |
|---|---|
| 模型调用 | 不受影响（是否思考由开关/模式字段决定；显示状态只控制模型选择器展示） |
| 厂商参数 | 不联动（不写 `thinking_display` 等厂商参数；思考内容展示不随该开关变化） |
| 客户端模型选择器 | 偏好覆盖显式 `display=false` 的模型不出现在下拉列表（平台/自定义两页签一致）；未设置或偏好读取失败按显示处理 |
| 模型管理弹窗 | 仍列出全部可用模型（开关默认开，无思考能力的模型同样可开关），供用户重新开启显示 |
| 已有会话 | 会话内正在使用的模型被关闭显示后仍可继续发送，触发器继续回显当前模型；草稿默认模型解析跳过隐藏模型 |
| 切换时机 | 保存成功后立即生效（偏好刷新即过滤）；不弹成功提示 |

> 思考正文不进审计；计费按网关最终原生 usage 输出 token（思考计入输出），与显示状态开关无关。

## 9.7 界面规格

模型偏好弹窗（入口＝聊天侧模型选择器「模型管理」；设置中心「模型」页只承载自定义模型、不承载该弹窗，2026-12-24）：

- **两页签**：默认 / 自定义。
- **表格列**：模型（图标+名称，单行省略）、思考开关、强度下拉（平台五档 低/中/高/极高/最大，选项取模型支持档位；当前值仅显档位名，平台默认档在下拉选项内以「默认」轻标记标出）、显示状态开关（默认开＝在模型选择器下拉列表显示；关闭只隐藏模型，不联动思考展示，无思考能力的模型也可开关）、窗口三档控件（200K / 400K / 1M，刻度即档位；只容得下一档或三档都容不下的模型不提供选择，按模型最大窗口走）。显示状态列头带 `?` 帮助说明；表格不因编辑而改变宽高：行内不出现随编辑态显隐的操作按钮。
- **默认档**：逐模型配置（`default_level` 管理端可调 + 默认窗口按 §9.4 平台公式计算，D-15）；支持档位与默认档按 §9.9 由上游档位字段或供应商官方文档预置、运营可改，无深度思考能力的模型不设档位；三预设（极速=关/off/关、均衡=开/medium/开、深度=开/high/开）降级为**用户可选的批量设置入口**（一键套用后仍可逐模型改；预设不再携带窗口比例）。
- **不设平台价列**：平台价与相对消耗参考只在模型选择器下拉列表按 §5.7/§5.7.1 展示（常显摘要＝相对消耗参考，悬浮卡＝模型名＋相对消耗参考＋比较说明，不展开平台价明细）；本表列＝模型（图标+名称）、思考开关、思考强度、显示状态、上下文窗口。
- **交互**：不可用模型整行置灰 + 原因（套餐不含/组织未授权/模型下线/未配置模型渠道）；保存成功直接关闭弹窗并回显新设置，不弹成功提示（客户端不做此类 tip）；思考/强度/窗口下一轮生效，显示状态在保存刷新后立即生效，在途附「当前轮仍使用旧设置」；非法组合不可提交；强制思考模型开关锁定显示锁图标。

## 9.8 与计费联动（思考档位系数唯一落点）

| 偏好 | 成本影响 | 预检系数 |
|---|---|---|
| 思考开+强度 | 输出 token 增加（思考计入输出） | `effort_factor`：思考关 0.6 / low 0.8 / medium 1.0 / high 1.8 / xhigh 待校准（可配）/ max 2.5（可配） |
| 窗口调大 | 输入 token 增加（历史更长） | 预估输入按 `min(有效窗口, 历史+新增)` |
| 厂商显示参数切换 | 输出可能微增/微降（估算，未实测） | 不计入预检系数（实测后修订） |
| 压缩 | 一次模型调用 | 单列压缩计费项 |

预检系数是**成本预估口径，不是约束**（D-13 已决不约束档位与窗口）；偏好面板在强度与窗口控件旁展示成本提示（如「高强度约使输出 token 增加 ~1.8×」）。

## 9.9 思考档位适配与厂商参数映射表（唯一权威表）

**平台统一五档（后续可扩）**：低 `low`、中 `medium`、高 `high`、极高 `xhigh`、最大 `max`；强弱顺序 `low < medium < high < xhigh < max`。模型本身无思考强度或无深度思考能力时不设档位；思考关闭由思考开关承担。

**档位来源与适配规则**：

| 情形 | 规则 |
|---|---|
| 上游接口返回支持档位（如 DeepSeek `effort.supported_levels`/`effort.default_level`、OpenRouter `reasoning.supported_efforts`/`reasoning.default_effort`） | 取与平台五档的交集；有上游默认档且属交集则用之为默认。默认档回落：上游未给默认档且支持档位里没有「高」时，取比「高」强的最近一档；没有更强的取支持档位里最强的一档。运营可改 |
| 接口不返回档位、官方文档有档位 | 按供应商官方文档各自预置（不设全渠道统一默认），**按上游模型族匹配**（2026-12-22 百炼 OpenAI 兼容-Chat 文档口径；聚合渠道如百炼接入的第三方模型同口径），运营可改：qwen4-max / qwen4-35b-a3b `low/high/xhigh` 默认 `high`；qwen3.8 系列 `low/medium/xhigh` 默认 `xhigh`；deepseek-v4.1-flash（含 `-1017`/`-1214` 按同族推断）`low/high/max` 默认 `high`、deepseek-v4-flash-0731 与 deepseek-v4-pro-0813 `low/high/max` 默认 `high`、deepseek-v4-pro `high/max` 默认 `high`；kimi-k3.1-pro（百炼部署）`low/medium/high/max` 默认 `max`、kimi-k3（阿里云直供）`low/high/max` 默认 `max`、moonshot 渠道 kimi-k3 系 `low/high/max` 默认 `max`；MiniMax-M4 与 MiniMax-M3.1-Flash `low/medium/high/xhigh/max` 默认 `max`，MiniMax-M3 不支持深度调节 |
| 上游模型本身无思考强度（旧模型） | 不设档位 |
| 无深度思考能力 | 不设档位 |
| 上游列表只返回模型 ID（如 MiniMax） | 能力、窗口、档位与价格全部走运营补齐维护 |
| DeepSeek 快照（`-1017`/`-1214`） | 官方文档只点名基础名 `deepseek-v4.1-flash`（`low`/`high`/`max` 默认 `high`），未点名快照；按族预置仅依据同族推断，不是已证实事实——运营配置处给提示「该族文档为低/高/最大、默认高」，是否对快照生效列为未取证 |

**存储与来源**：支持档位与上游/文档预置默认档存上游同步快照（`thinking_levels`/`default_level`），支持档位的运营维护值存快照 `operator_overrides.thinking_levels`（重新同步不冲掉）；文档预置只在已登记原生端点套用，OpenAI 兼容端点（含自定义地址）只取 ID、档位保持未知 `null`。**默认档单一权威**：模型默认思考强度只在模型配置的覆盖层 `default_level` 设置（可空，取值五档 `low/medium/high/xhigh/max` 加 `null`，非空须属支持档位）；快照预置默认档仅作推导兜底，不接受运营在渠道层覆盖。生效默认档＝覆盖层 `default_level`（已设置且属支持档位）否则快照预置推导值（经回落规则）。未配置思考参数时请求体不含该字段。**记忆链档位钉 `thinking_enable=False` 目标态接线**（2026-12 记忆与向量模型能力补齐裁定：账号级记忆模型专用实例经公开字段 `ReMeMiddleware.Parameters.chat_model` 注入，登记 §9.11；实施与验收前不得声称已满足）。

**档位传递通道（公开面，不修改钉版、不 monkeypatch、不导入私有模块）**：

| 渠道/模型类 | 传递规则 |
|---|---|
| OpenAI 兼容（`GatewayChatModel` → `OpenAIChatModel.Parameters.reasoning_effort`） | 平台五档写入 `reasoning_effort`；官方 Literal 为 `none/minimal/low/medium/high/xhigh`，不含 `max`，`max` 档经官方公开 `extra_body` 写入 `reasoning_effort=max`（公开属性赋值）；`level_map` 的字段面取实际运行参数类（`OpenAIChatModel.Parameters`），而非官方卡 schema。百炼 `deepseek-v4.1-flash` 忽略 `thinking_budget`，走 `reasoning_effort`；qwen3.8 系列 `reasoning_effort` 与 `thinking_budget` 不可同设，走 `reasoning_effort` 后不得同时带 `thinking_budget` |
| Anthropic（`AnthropicChatModel.Parameters.reasoning_effort`，Literal 含 `max`） | 写入请求体 `output_config.effort`（不是顶层 `reasoning_effort`）；平台网关 Anthropic 入口白名单含 `output_config`（§6.9） |
| 平台默认映射（`LEVEL_PARAM_DEFAULT`） | 五档 `reasoning_effort` 即档位名（`low/medium/high/xhigh/max`），`max` 不再降为 `xhigh` 且不再附带 `thinking_budget`；`merge_parameters` 丢弃与 `reasoning_effort` 同时出现的 `thinking_budget` |
| 其他供应商 | 按各自实际字段（`reasoning_effort` / 开关字段）映射；不支持档位的模型不设档位 |
| ReMe 记忆链（注入实例，非用户档位） | 恒 `thinking_enable=False`：构造账号级记忆模型专用网关模型实例并经公开字段 `ReMeMiddleware.Parameters.chat_model` 注入，不跟随用户五档（ADR-021）；记忆向量模型经 `ReMeMiddleware.Parameters.embedding_model` 注入（缺失或不可用时：会话轮装配降级为空装配并写审计事件，主动操作与 API 面显式拒绝，§8.19.1、§9.11）；2026-12 记忆与向量模型能力补齐裁定目标态接线，实施与验收前不得声称已满足 |

> 未配置语义（2.0.12）：`thinking_enable` 为 `bool | None`，未配置即不下发、交回厂商默认。因此产品路径每一档都必须是**显式值**，PoC-1 判据集需覆盖「未配置」用例——断言未配置时请求体不含该字段，且产品路径不会出现空值落到厂商默认。

模型支持档位与默认档由上游接口或供应商官方文档预置、运营可改；新增供应商或协议适配仍通过代码评审与上游契约测试发布，不在管理端编辑协议映射。经自研网关的保真以白名单透传与 PoC 门禁保证（§6.5.3/§6.7）。

## 9.10 数据与验收

数据：云端 `business_model_preference`（账号主键；默认档、逐模型覆盖、版本号）+ 本地 `system_preference_cache`（缓存，真相在云端）；会话参数以官方会话配置为准。

接口（2026-11-23 阶段 5 Q-1 裁定登记）：`GET/PUT /api/v1/me/model-preferences`（本人登录态；GET 返回 `{pref_version, defaults, overrides}`；PUT 全量替换、`pref_version+1` 后写胜出无 CAS——§3.11.1 缓存与写入契约同型，本地缓存落 `system_preference_cache.payload_json.model` 域）。空态与错误码（2026-11-23 T-c01 登记）：无行 GET 返回 `pref_version=0`＋`defaults/overrides` 空对象（版本语义与 §3.11.1 两端点同型）；PUT 载荷非法（缺 `defaults/overrides` 或非 JSON 对象）拒 `PREFERENCE_INVALID`（400，与 §3.11.1 能力偏好端点共用）——`defaults/overrides` 内部结构由客户端自持（ADR-022 无契约层），云端不做平行校验。

验收：REQ-MODEL-01~07 逐条判据见 specs/client/ US-CLI-22~29（全部内联展开）；关键断言——在途 PATCH 409 不中断、下一轮参数生效（会话配置快照断言）、窗口压缩三规则、思考诊断与空正文错误码、经网关的参数保真回归（PoC-1 判据集纳入 CI 冒烟，每渠道关键请求组装断言）；另加两条：①**未配置用例**——思考开关未显式传值时请求体不含该字段，产品路径不得依赖厂商默认；②**记忆链档位**——目标为一次真实 `auto_memory`/`dream` 请求体断言注入实例的 `thinking_enable=False` 生效（§9.9 末行）；**2026-12 裁定目标态接线（§9.11），实施与验收前不得声称已满足**。

## 9.11 账号级记忆模型与向量模型（2026-12-23 登记）

> 来源：记忆与向量模型能力补齐裁定（M3 向量模型支持本地档、M6 记忆与知识库共用向量模型、M9 模型选择账号级一套）。本节登记账号级选择、取值与展示；记忆装配与知识库切换语义见 §8.19，计费见 §5，网关嵌入出口见 §6（各由对应域登记）。

| 项 | 规则 |
|---|---|
| 账号级一套 | 账号级各一套：**记忆模型**（对话，供记忆写回与记忆整理调用）、**向量模型**（嵌入，供记忆索引与知识库建库/检索共用）、**默认重排模型**（重排，驱动知识库检索重排）与 **默认决策模型**（决策，驱动决策辅助场景，见 §9.12）；术语见 glossary A.2.4 |
| 默认来源 | 默认值取平台管理端配置（平台级「记忆模型」「向量模型」「重排模型」「决策模型」默认项，管理端维护；候选按 descriptor `model_purpose` 筛选：记忆模型 `chat`、向量模型 `embedding` 且维度规格有效、重排模型 `rerank`、决策模型 `decision` 且 `billing_profile=decision_input`；`unknown` 不进入任何候选；profile 不匹配或未就绪拒绝设置）；默认项就绪按运行条件判定（启用渠道、生效平台价与供应商原价按 profile 完整、向量模型有效维度存在），不要求模型已上架；显式下架（覆盖层 `is_available=false`）的模型不可选；云端只读下发当前生效值（含 `rerank_model_id` 与 `decision_model_id`，空＝未配置关闭） |
| 客户端展示 | 客户端不提供设置入口（M9）：记忆页与知识库任何界面均不展示模型提示区；客户端任何位置不展示向量模型（名称、来源、维度、配置版本、就绪状态），不提供选择、切换或保存控件（2026-12-24，取代原「仅新建知识库弹窗只读展示」口径）；账号级向量模型未配置或不可用时，新建知识库弹窗只提示「暂时无法创建知识库，请联系管理员完成平台配置后重试」并禁用「创建」，不显示假模型名、不解释技术原因 |
| 记忆模型 | 独立于会话聊天模型实例：构造时经官方公开字段 `ReMeMiddleware.Parameters.chat_model` 注入，恒 `thinking_enable=False`，不跟随用户逐模型思考档位偏好（§9.9）；缺失或不可用时：会话轮记忆装配降级为空装配并写审计事件（不阻断整轮、不发产品事件、不做界面提示，§8.19.1），记忆整理与索引重建等主动操作及 API 面仍显式拒绝（`MEMORY_MODEL_REQUIRED`）；不回落官方环境变量默认模型（第二出网点） |
| 向量模型 | 来源两类：①平台向量模型——descriptor `purpose=embedding`、`billing_profile=embedding_input` 的模型，须配平台价（仅实时输入维度适用，其余维度 `not_applicable`，否则预检报无生效价格）且须维度规格有效（允许值/默认值来自供应商模型元数据登记，运营只能从允许值中选择有效维度；不再读取 `model_info.embedding_dimensions`；未知模型须补齐允许值与默认值；无有效维度为 `embedding_dimension_incomplete` 告警态，不可用于向量用途，不参与路由与计费），经网关统一嵌入出口按输入计费；内核以云端目录 `embedding_dimensions`（有效维度）构造嵌入模型，**不按官方嵌入模型卡解析平台模型维度**；②本地档——属于自定义模型（§8.19.3），本机直连官方本地凭证与本地嵌入模型类，不经云端中继、不收费，维度取自定义模型登记值（`dimensions`）。必配（M6）：缺失或不可用时，会话轮记忆装配降级为空装配并写审计事件（§8.19.1），记忆整理、重建索引与知识库建库/导入/重建/检索等主动操作及 API 面仍显式拒绝（`VECTOR_MODEL_REQUIRED`），不降级关键词检索、不静默回落其他模型 |
| 默认重排模型 | 平台级默认重排模型（`system_model_defaults.rerank_model_id`，空＝未配置）只接受 descriptor `purpose=rerank`、`billing_profile=rerank_input`；未配置时关闭重排；已配置时驱动知识库检索重排（内核 `GatewayRerankModel` 经网关 `/api/v1/model-gateway/v1/reranks` 调用）；目录不可达、模型不可用或调用失败必须记录 `rerank_failed` 或审计原因并保留向量序，不得静默关闭或回退 |
| 切换语义 | 切换账号级向量模型后：记忆侧须重建索引（经辅助轮重建任务，§8.19.1）；既有知识库保持建库锁定的旧模型，不重嵌入、不迁移；换模型须新建库；旧自研库数据不迁移（§8.19.2） |
| 归属与计费 | 记忆写回归属当前轮；记忆整理、文档嵌入与检索走辅助轮（M5，§8.19.1）；平台模型经模型网关按模型价格计费，自定义模型（含本地档）不收费、不建轮不计费 |
| 自定义模型用途 | 自定义模型登记新增用途维度（对话／向量，§8.19.3）：向量用途模型只进入向量模型候选，不进入聊天模型选择器；平台向量模型与本地档在设置与展示上区分来源 |
| 验收 | 平台向量模型经网关可嵌入且计费可见（维度取云端目录有效值，未补齐维度不可用于向量用途、不进默认候选；本地档维度取自定义模型登记值）；重排默认模型配置后驱动检索、失败记录 `rerank_failed`；本地档可嵌入且不收费；记忆与知识库使用同一向量模型；切换后记忆侧重建索引、既有知识库保持旧模型；客户端不提供设置入口，客户端任何位置不展示向量模型与维度（US-CLI-102～106、US-CLI-205；2026-12-24） |

## 9.12 账号级决策模型（2026-12，ADR-044/045）

> 来源：决策模型接入裁定（供应商托管决策模型；平台决策模型经网关按输入计费、自定义决策模型本机直连不收费；首期两场景；客户端不可见）。设计真源见 §6.5.8、§5.13.3、§8.4/§8.19；术语见 glossary A.2.4。

| 项 | 规则 |
|---|---|
| 账号级第四项 | `system_model_defaults.decision_model_id`（平台级默认决策模型，空串＝未配置，关闭决策辅助）；与记忆/向量/重排并列（§9.11、§2.7.1 V34）；客户端不提供设置入口、客户端任何位置不展示决策模型（名称、来源、配置版本与就绪状态），不进聊天模型选择器、模型偏好表与组织授权展示 |
| 默认来源与候选 | 默认值取平台管理端配置；候选按 descriptor `model_purpose=decision` 且 `billing_profile=decision_input` 且默认用途就绪（启用渠道、生效平台价与供应商原价按 profile 完整），不要求模型已上架；显式下架（`is_available=false`）不可选；`unknown` fail-closed 不入候选；用途/计价形态不符或未就绪拒绝设置（`MODEL_NOT_READY`）；并发写入版本冲突 409 `MODEL_DEFAULTS_VERSION_CONFLICT`；`GET /v1/model-defaults` 增只读 `decision_model` 状态（可用/来源/原因），未配置显式表示未配置、不编造假模型名 |
| 平台与自定义 | 平台决策模型经模型网关统一决策出口（§6.5.8）调用并按输入维度计费（§5.13.3，`source=decision`）；自定义决策模型（§8.19.3，`purpose=decision`、协议 `systemone`）本机直连、不收费、不建轮不计费；**本机存在已启用的自定义决策模型时优先于平台默认（本机覆盖；本机最多启用一条决策用途自定义模型，新建/启用一条自动停用其他决策用途自定义模型；客户端不新增控件，由自定义模型列表既有启用开关控制），未启用时使用平台默认 `decision_model_id`，均无则关闭**；`GET /v1/model-defaults` 只读投影如实反映生效来源（custom/platform）与可用性 |
| 消费场景 | 首期用于知识库检索相关性过滤（§8.19.2 保留件 10）与普通权限确认风险辅助（§8.4）；未配置/不可用/超时静默降级并按场景写零正文审计 `decision.assist_degraded`（§8.19.1）；未配置＝关闭，不阻断、不改既有检索与权限判定语义 |
| 验收 | 管理端可配置 `decision_model_id` 且仅接受 `decision`+`decision_input` 就绪模型；内核只读投影如实返回 `decision_model` 状态；决策调用按输入计费 `source=decision`；未配置/不可用按矩阵降级并写 `decision.assist_degraded` 审计（US-PLT-24、US-CLI-211～213） |

---

