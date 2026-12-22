# 模型与渠道配置五项问题需求分析与方案（修订版·2026-12）

> 本文件是「模型与渠道配置五项问题」的需求分析收口稿。全部口径以用户已定裁定 D1–D24 为准，**不再保留已被取代的旧选项表**（历史见 git）。
> 本次修订日期 2026-12-19；文内一手实测/抓取日期均为 2026-12-18（沿用，不冒充修订当日）。
> 本轮只做需求与方案归拢与只读核实：不改代码、不改 `docs/design/` 与 `docs/specs/`、不建分支、不提交。实施前须先完成 §5 的设计/规约/ADR 回写；ADR 与迁移编号为候选（并行会话可能占用），执行前须重新全仓核号。
> 证据一律文字归拢（§4），不引用仓外文件；不记录任何令牌或 Cookie。

## 1. 裁定清单（D1–D24）

| 编号 | 裁定 | 对应问题 |
|---|---|---|
| D1 | 平台模型 ID = 供应商标识 + "/" + 上游模型 ID（上游 ID 本身可含斜杠，如 `MiniMax/MiniMax-M4`） | 模型 ID |
| D2 | 渠道与供应商一对一，禁止重复添加相同供应商 | 渠道 |
| D3 | 存量模型 ID 一次性全部回填，不留别名；须修订 `docs/design/software-design/model-gateway.md:229`「平台模型 ID 创建后不可修改」 | 模型 ID |
| D4 | 按模型寻址的接口（移除模型、改能力标签等）模型 ID 改走请求体或查询参数，不再作路径段；失败必须显示真实原因（既有 UI-9）；补一条经真实容器 URI 解码的用例（MockMvc 覆盖不到） | 问题四 |
| D5 | 能力、上下文窗口、原价从上游原生端点同步（百炼 `/api/v1/models`；兼容端点只用于推理） | 能力/价格 |
| D6 | 服务端存一份同步快照，仅用于展示与下发，不参与路由、计费与就绪判定；推翻已实施的「删除服务端能力种子」 | 能力 |
| D7 | 能力标签用平台统一中文标签集（可扩充），各供应商原始取值映射过来；原始值留在同步快照 | 能力 |
| D8 | 候选列表（「所有可用模型」）展示能力标签、上下文窗口与最大输出；修订 `docs/design/console-ui.md:393` | 能力 |
| D9 | 同步时机：添加时同步一次；之后运营手动「重新同步」，逐项列出差异（价格、窗口、能力），确认后才生效；运营维护过的字段（档位、补齐的价格等）不被覆盖；价格变化生成新价格版本 | 能力/价格 |
| D10 | 通用原则：上游优先，上游缺的由运营补齐和维护（能力、窗口、档位、价格）；MiniMax 列表只返回 ID，其能力/窗口/档位/价格全部走运营补齐 | 通用 |
| D11 | 平台统一 5 档：低/中/高/极高/最大 = `low/medium/high/xhigh/max`（后续可扩） | 档位 |
| D12 | 上游接口给档位（如 DeepSeek `effort.supported_levels`/`default_level`）则适配到 5 档；上游有默认档用默认档，没有用「高」；上游模型本身无思考强度则不设档位 | 档位 |
| D13 | 接口不返回档位的供应商，按各自官方文档预置默认档位，运营可改（按供应商官方文档各自预置，不设全渠道统一默认）；无深度思考能力的模型不设档位 | 档位 |
| D14 | 价格流程：先配供应商原价 → 系数 → 平台价；原价录入提到主区首步 | 价格 |
| D15 | 系数落库、模型级；改系数生成新价格版本并按现有「立即 / 指定时间」生效；推翻 2026-11-30「删除相对倍率」 | 价格 |
| D16 | 元→积分兑换比例暂缓，与套餐定价一起重做；不得写入任何测试值，只作显式输入占位 | 价格 |
| D17 | 价格模型按重构思路设计，不受现有四维字段与结算链路约束 | 价格 |
| D18 | 输入（缓存未命中）、缓存命中、缓存写入、输出各存绝对单价；0 只表示真免费；「未提供/待补齐」不得自动视作免费或「不适用」，「不收费」须运营显式声明 | 价格 |
| D19 | 上游缺省的维度允许运营补齐；未补齐则告警，运营须补齐单价或显式声明「该维度不收费」后模型才可用 | 价格 |
| D20 | 原价不记录来源 | 价格 |
| D21 | 计费真实支持：阶梯价（按单次请求输入长度；智谱二维阶梯需说明覆盖还是登记差异）、忙闲时段价（法定节假日按空闲）、思考 / 非思考输出差价（现状注：法定节假日按空闲本阶段未实现，另立事项，见 `docs/design/software-design/billing.md` §5.4.2/§5.4.3） | 价格 |
| D22 | 缓存写入两档有效期（5 分钟 / 1 小时）不支持，登记折算口径；须先只读核实平台当前是否使用显式缓存 | 价格 |
| D23 | Batch、优先档、并发限制不纳入计费 | 价格 |
| D24 | 问题四定论（Network 证据）：`DELETE http://localhost:5180/api/v1/admin/channels/z3sixsslgaof/models/MiniMax%2FMiniMax-M4` → **400 Bad Request**（远程 `[::1]:5180`，dev 代理）；含斜杠的模型 ID 编码进路径段导致 400；具体拒绝层未取证（见 §2.3 分级） | 问题四 |
| D25 | 新增平台能力标签「3D 生成」，百炼 `3D-generation` 映射到它；只用于展示、筛选和识别上游模型，**不代表平台新增 3D 调用或计费能力** | 能力 |
| D26 | 上游出现平台还不认识的能力值 → 完善平台能力标签集，覆盖上游已有能力；标签集见 §2.1.2，按 D32 确认 | 能力 |
| D27 | 平台模型 ID 回填**只改当前配置**（渠道目录、显示名与上架覆盖层、价格、分时价）；历史账单、调用记录、诊断事件、账单里的价格快照保留当时模型 ID；**不提供旧 ID 别名** | 模型 ID |
| D28 | 存量价格（用户价格、供应商成本价、分时价）**清掉**，按新流程从上游重新同步原价、填系数；历史账单里的价格快照不动；属破坏性数据操作，实施时须先备份、再单独授权 | 价格 |
| D29 | 默认档回落：上游没给默认档、支持档位里又没有「高」时，取比「高」强的最近一档；没有更强的取支持档位里最强的一档；运营可改。强弱顺序 `low < medium < high < xhigh < max` | 档位 |
| D30 | **全平台删除参考价**（参考结构单价）：客户端不再显示，只显示平台价；管理端「参考结构单价（服务端计算）」与服务端计算一并删除；全平台只有「供应商原价」与「平台价」两套价格；客户端平台价展示形式属界面设计阶段待定 | 价格 |
| D31 | 新添加的模型**必须填写系数**；没填则告警、模型不可用；不设缺省值，不设全局默认系数 | 价格 |
| D32 | 平台能力标签集按 §2.1.2 的 14 个确认（含「多模态模型」拆为视觉理解 + 全模态、「语音模型」拆为语音识别 / 语音合成 / 实时语音交互、「图像模型」「视频模型」改名图像生成 / 视频生成、新增 3D 生成 / 世界模型 / 音频理解）；标签只用于展示、筛选与识别，不代表新增调用或计费能力 | 能力 |

## 2. 各问题目标态

### 2.1 模型 ID、渠道、能力同步与思考档位

#### 2.1.1 平台模型 ID 与渠道一对一（D1 / D2 / D3）

- 平台模型 ID 格式：`{provider}/{upstream_model_id}`，其中 `{provider}` 是渠道预设的供应商标识（`dashscope`、`deepseek`、`zhipu`、`moonshot`、`minimax`、`openai` 等）。示例：`dashscope/deepseek-v4.1-flash-1017`、`dashscope/MiniMax/MiniMax-M4`（上游 ID 自带斜杠时 ID 含两段斜杠）。
- 存量：dev 库 `business_model_channel` 现有 5 条模型（`qwen3.8-flash`、`qwen4-max`、`deepseek-v4.1-flash-1017`、`deepseek-v4.1-flash-1214`、`MiniMax/MiniMax-M4`）→ 一次性回填加 `dashscope/` 前缀；**不留别名**。回填范围与历史不可改边界见 §6.1（只回填当前配置表，不重写历史账务/审计记录）。
- **D2 只读核实**：
  - 代码：`ChannelAdminService.create`（`uwork-server/src/main/java/com/uwork/server/modelgateway/channel/service/ChannelAdminService.java:52-80`）无 provider 唯一性校验；`ChannelRepository` 无按 provider 的查询。
  - DDL：`V5__rebuild_commercial_domain.sql` 的 `business_model_channel` 表无 `provider` 唯一键（该迁移仅两条 `UNIQUE KEY`：`uq_ledger_idempotency`、`uq_plan_code`）。
  - 结论：**现状允许重复添加同一供应商**；dev 库实查 `SELECT provider, COUNT(*) ... GROUP BY provider` → 仅 `dashscope` × 1，**存量无重复渠道**。
  - 目标态：应用层在创建渠道时校验 provider 唯一（含自定义渠道的 provider 标识）；新增迁移加 `UNIQUE KEY (provider)`；对存量先查重（本次为 0）。

#### 2.1.2 上游能力/窗口同步快照（D5–D10）

**数据来源（D5）**：百炼原生 `GET https://dashscope.aliyuncs.com/api/v1/models`（2026-12-18 实测 HTTP 200，400 条，分页 `page_no`/`page_size`，`page_size` 上限小于 400）。兼容端点 `GET https://dashscope.aliyuncs.com/compatible-mode/v1/models` 返回 200 但条目只有 `id`/`object`/`created`/`owned_by` 四个字段 → **只用于推理**，不作同步源。原生端点地址按供应商登记在**适配器代码资产**里（现有 `ChannelAdapterDefinition` 仅 `provider/label/base_url/protocol/max_retries/timeout_ms` 六字段，`ChannelAdapterDefinition.java:4-11`，由 `channel_param_mapping_seeds.json` 加载），**不新增渠道级可配置端点 / 配置面**。原生端点的 15 个顶层字段：`model`、`name`、`description`、`features`、`prices`、`provider`、`capabilities`、`published_time`、`inference_metadata`、`model_info`、`equivalent_snapshot`、`inference_provider`、`inference_offline_info`、`deploy_offline_info`、`ft_offline_info`。

**同步快照字段草案（D6）**（**能力与窗口部分**仅展示与下发，不参与路由、计费、就绪）；`prices_raw` 为**原价同步输入**（不是计费真源；计费真源是运营确认后发布的价格版本，见 §2.2）：

| 字段 | 来源（百炼原生） | 说明 |
|---|---|---|
| `model` / `name` / `description` | 同名 | 上游 ID 与展示名 |
| `provider` / `inference_provider` | 同名 | 模型作者与推理服务商 |
| `capabilities_raw[]` | `capabilities` | 原始取值（保留） |
| `capabilities_norm[]` | 按平台中文标签集映射（见下表） | 展示与筛选 |
| `context_window` / `max_input_tokens` / `max_output_tokens` | `model_info.*` | 窗口展示；`null` 表示上游未提供 |
| `max_reasoning_tokens` / `reasoning_max_input_tokens` / `reasoning_max_output_tokens` | `model_info.*` | 思考上限，仅展示 |
| `request_modality[]` / `response_modality[]` | `inference_metadata.*` | 模态 |
| `features[]` | `features` | 上游特性 |
| `published_time` / `equivalent_snapshot` / 下线信息 | 同名 | 展示与提示 |
| `prices_raw[]` | `prices[]` | 原始价格（`type`/`price`/`price_unit`/`price_name`/`time_band`/`range_name`），**仅作原价同步输入**；不是计费真源（计费真源是运营确认后发布的原价/平台价版本，见 §2.2） |
| `synced_at` | 服务端 | 最近同步时间，用于差异与提示 |

**平台能力标签集（D7 / D25 / D26 / D32）**：在现有 8 个标签（`uwork-console/src/domains/platform/model/modelCapabilities.ts`）基础上扩到 14 个；标签只用于展示、筛选与识别，不代表新增调用或计费能力（D25）。

| 中文名 | 标识 | 简短业务定义 |
|---|---|---|
| 文本模型 | `text` | 文本输入→文本输出的对话/生成模型 |
| 深度思考 | `thinking` | 能在回答前输出思考过程的推理模型 |
| 视觉理解 | `vision` | 能看懂图片或视频输入的模型（原「多模态模型」拆分改名） |
| 全模态 | `omni` | 文本、图像、音频、视频等统一输入输出（原「多模态模型」拆分） |
| 语音识别 | `speech-recognition` | 音频→文本（含实时语音识别） |
| 语音合成 | `speech-synthesis` | 文本→音频（含实时语音合成） |
| 实时语音交互 | `realtime-voice` | 实时流式语音对话 / 实时语音翻译 |
| 图像生成 | `image` | 文本/图像→图像（原「图像模型」改名，避免与视觉理解混淆） |
| 视频生成 | `video` | 文本/图像/视频→视频（原「视频模型」改名） |
| 3D 生成 | `3d-generation` | 3D 模型/场景生成（D25 新增） |
| 世界模型 | `world-model` | 实时可交互、可探索的场景/世界生成（新增） |
| 音频理解 | `audio-understanding` | 音频输入→文本的音频理解（识别/转写/音频问答）（新增） |
| 向量模型 | `embedding` | 文本/多模态向量化 |
| 重排模型 | `rerank` | 结果重排序 |

**拆分/改名与理由（D32 已确认）**：「多模态模型」拆为「视觉理解」+「全模态」（百炼 `VU` 与 `Multimodal-Omni`/`Realtime-Omni` 分列）；「语音模型」拆为「语音识别」「语音合成」「实时语音交互」（百炼 `ASR`/`TTS` 与实时项分列）；「图像模型」「视频模型」改名「图像生成」「视频生成」（避免与视觉理解混淆）。粒度取舍：不为每种模态方向造标签（`file` 文件输入不单列）；「实时」不按模态再细分，合并为 1 个标签。

**百炼 `capabilities` 18 种 → 标签映射**（官方《查询模型列表》的 `capabilities` 可选值枚举共 16 项，含全部 Realtime-*/Omni 项；未列 `World-Model`、`AU`）：

| 百炼取值（实测计数） | 官方释义 | 平台标签 |
|---|---|---|
| `TG`（116） | 文本生成 | 文本模型 |
| `Reasoning`（90） | 深度思考 | 深度思考 |
| `VU`（64） | 视觉理解 | 视觉理解 |
| `Multimodal-Omni`（7） | 全模态 | 全模态 |
| `Realtime-Omni`（6） | 实时全模态 | 全模态 + 实时语音交互 |
| `ASR`（14）、`Realtime-ASR`（10） | 语音识别 / 实时语音识别 | 语音识别 |
| `TTS`（61）、`Realtime-Text-to-Speech`（4） | 语音合成 / 实时语音合成 | 语音合成 |
| `Realtime-Chatting`（5）、`Realtime-Audio-Translate`（3） | 实时语音对话 / 实时语音翻译 | 实时语音交互 |
| `IG`（48） | 图片生成 | 图像生成 |
| `VG`（91） | 视频生成 | 视频生成 |
| `3D-generation`（12） | 3D 生成 | 3D 生成（D25） |
| `World-Model`（1） | 官方枚举未列；模型 `happyoyster-1.0-adventure` 描述直称「开放式世界模型」 | 世界模型 |
| `AU`（1） | 官方枚举未列；模型 `qwen-audio-3.1-understanding` 是「音频语言模型」 | 音频理解（推断，§8） |
| `ME`（7） | 多模态向量 | 向量模型 |
| `TR`（12） | 文本向量 | 向量模型 |

**跨供应商映射**：DeepSeek `input_modalities`（`text`/`image`）→ 文本模型/视觉理解，`effort.supported_levels` 非空 → 深度思考；Kimi `supports_reasoning`/`supports_image_in`/`supports_video_in` → 深度思考/视觉理解；OpenRouter `architecture.input_modalities`（`text/image/audio/video/file`）与 `output_modalities`（`text/audio/image/video`）按同规则映射（`audio` 输入→音频理解/语音识别，`audio` 输出→语音合成，`image` 输出→图像生成，`video` 输出→视频生成），`reasoning.supported_efforts` 非空 → 深度思考，`file` 不单列。

**同步时机与差异确认（D9）**：添加模型时同步一次；之后由运营手动触发「重新同步」，逐项列出差异（价格 / 窗口 / 能力）→ 运营确认后才生效；运营维护过的字段（档位、补齐的价格等）不被覆盖；价格变化生成新价格版本。

**D10 通用原则**：上游优先；上游缺的由运营补齐与维护。MiniMax 的 `/v1/models` 只返回 ID（官方 OpenAPI 仅 `id`/`object`/`created`/`owned_by`），其能力/窗口/档位/价格**全部走运营补齐**。

#### 2.1.3 思考档位适配（D11–D13）

**平台 5 档（D11）**：低 = `low`、中 = `medium`、高 = `high`、极高 = `xhigh`、最大 = `max`（后续可扩）。

**上游档位来源（一手证据归拢，§4）**：

| 供应商 | 接口是否返回档位 | 接口字段与示例 | 默认档 | 档位文档处 |
|---|---|---|---|---|
| DeepSeek | **是** | `effort.supported_levels`、`effort.default_level`；示例 `["low","high","max"]` / `"high"` | 接口 `default_level` | 同接口 |
| OpenRouter | **是** | `reasoning.supported_efforts`、`reasoning.default_effort`（258 条）；取值并集含 `minimal`、`none` | `default_effort` | 同接口 |
| MiniMax | 否（接口仅 4 字段） | — | 文档：`max` | 官方「模型对比」：`reasoning_effort` = `low/medium/high/xhigh/max`（M4 系）；M3 不支持深度调节 |
| Kimi | 否（有 `supports_reasoning` 布尔） | — | 文档：`max` | 官方「推理强度」：`reasoning_effort` = `low/high/max`（`kimi-k3.1-pro`） |
| 百炼 | 否（仅 `capabilities` 含 `Reasoning`） | — | 文档按族 | 官方 DashScope 参考：DeepSeek-V4 系列 `high/max` 默认 `high`；qwen3.8 系列 `low/medium/xhigh` 默认 `xhigh` |
| 智谱 / OpenAI / 火山引擎 / Anthropic | 未取证 | — | — | 未取证 |

**适配规则表（D12/D13，按用户最新口径：按供应商官方文档各自预置、运营可改）**：

| 情形 | 规则 |
|---|---|
| 上游接口返回 `supported_levels` | 取与平台 5 档的交集；有 `default_level` 且属交集则用之为默认。**默认档回落（D29）**：上游未给默认档、且支持档位里没有「高」时，取比「高」强的最近一档；没有更强的取支持档位里最强的一档；运营可改。强弱顺序 `low < medium < high < xhigh < max`。 |
| 接口不返回、但官方文档有档位 | 按**该供应商官方文档**各自预置（不设全渠道统一默认），运营可改：百炼按模型族（DeepSeek-V4 系列 `high/max` 默认 `high`；qwen3.8 系列 `low/medium/xhigh` 默认 `xhigh`）；MiniMax 按文档（M4 系 `low/medium/high/xhigh/max` 默认 `max`；M3 不支持深度调节）；Kimi 按文档（`low/high/max` 默认 `max`，`kimi-k3.1-pro`）。 |
| 上游模型本身无思考强度（旧模型） | 不设档位 |
| 无深度思考能力 | 不设档位 |
| 两个 DeepSeek 快照（`-1017`/`-1214`） | 官方文档只点名基础名 `deepseek-v4.1-flash`（DeepSeek-V4 系列 `high`/`max`，默认 `high`），**未点名快照** → 按族预置仅依据「同族」推断，**不是已证实事实**；在运营配置处以提示给出（「该族文档为高/最大」），是否对快照生效列入未取证（§8）。 |

**档位传递通道（2026-12-19 只读核实；结论：存在公开通道，非工程选项）**：

- 内核平台模型类是 `GatewayChatModel(ProviderErrorCapture, OpenAIChatModel)`（`uwork-client/backend/uwork_kernel/model/gateway.py:66`）；AgentScope 用 `model_cls.Parameters(**config.parameters)` 构造参数（`agentscope/app/_service/_model.py:61-70`，`model_cls = credential.get_chat_model_class()`）→ 参数类型是钉版 `OpenAIChatModel.Parameters`。
- 该参数类**已有官方字段** `reasoning_effort: Literal["none","minimal","low","medium","high","xhigh"] | None`（`agentscope/model/_openai_chat/_model.py:69-83`），另有 `thinking_enable`（`:57-66`）。
- 发送：`thinking_enable is False` → `reasoning_effort="none"`；否则 `reasoning_effort` 非空 → 写入请求体顶层 `reasoning_effort`（`_openai_chat/_model.py:277-280`）。
- 内核合并：`merge_parameters` 按 `type(parameters).model_fields` 过滤（`uwork-client/backend/uwork_kernel/model/preference.py:211-226`）→ `reasoning_effort` 是 GatewayChatModel 参数类的字段，**不会被丢弃**。
- 网关：`GatewayChatRequest` 白名单含 `reasoning_effort`（`GatewayChatRequest.java:31`），`GatewayCodec.java:111` 透传；严格解码拒绝白名单外字段（`GatewayCodec.java:41-73`）。
- **结论**：存在**无需升级钉版、无需 monkeypatch/私有模块、无需网关按模型名翻译**的公开通道——把 `reasoning_effort` 放进内核 `agent.model.parameters`（经 `level_map` 产出即可）。
- **真正的阻断点在 `catalog.py:117-163`**：`level_map_for_card` 按 `card.parameter_schema.properties`（来自 `DashScopeChatModel.Parameters`，无 `reasoning_effort`）过滤，导致 `reasoning_effort` 被丢弃、五档只剩 `thinking_enable` + `thinking_budget`。修复方向：`level_map` 的字段面取**实际运行参数类**（`GatewayChatModel` → `OpenAIChatModel.Parameters`），而不是 DashScope 卡 schema。
- **`max` 档的公开通道（2026-12-19 复核）**：`OpenAIChatModel.Parameters.reasoning_effort` 的 Literal **不含 `max`**（最大到 `xhigh`）→ D11「最大 = `max`」不能经该字段发出。`extra_body` 是 `OpenAIChatModel.__init__` 的**公开命名参数**（`_openai_chat/_model.py:136`），存为公开属性 `self.extra_body`（`:190`），发送时写入 `kwargs["extra_body"]`（`:294-295`）；SDK 把它并入请求顶层（注释 `:317-318`）→ 若 `extra_body` 里放 `reasoning_effort: "max"`，**覆盖** `parameters.reasoning_effort`（后写入、SDK 顶层合并；随后 `kwargs.update(generate_kwargs)` 仍可再覆盖）。经官方 `get_model` 工厂传不进（`ChatModelConfig` 仅 `type/credential_id/model/model_class/parameters`，`agentscope/app/storage/_model/_session.py:111-128`；工厂只传 `credential/model/parameters`，`app/_service/_model.py:61-70`）；内核可用**公开属性赋值**（与 `preference.py:265` 已有的 `agent.model.parameters = …` 同手法）设置 `agent.model.extra_body`，无需升级、无需 monkeypatch、无需私有导入。是否采用属实施选型，不设为用户决策。
- **「最大」档对齐**：`LEVEL_PARAM_DEFAULT` 的 `max → reasoning_effort: xhigh`（`preference.py:153-176`）与 D11「最大 = `max`」不一致，须改。
- **Anthropic 协议真实契约**：钉版 `AnthropicChatModel.Parameters` 有 `reasoning_effort: Literal["low","medium","high","xhigh","max"]`（`agentscope/model/_anthropic/_model.py:108-112`），发送时放入 **`output_config: {"effort": ...}`**（`:260-263`；`:312` 注释「Effort travels inside `output_config`, not as a top-level field」）——**不是顶层 `reasoning_effort`**。UWork 网关 `AnthropicMessagesRequest` 白名单只有 `thinking` Map，**缺 `output_config`**（`AnthropicMessagesRequest.java:10-19`），需按协议补 `output_config` 并透传（`GatewayCodec.encodeAnthropicUpstream:78-89`）。Anthropic 官方文档页在本机被 307 到区域不可用页，官方原文未复取（依据为钉版源码，§8）。
- **百炼经网关时的互斥**：百炼文档明示 `deepseek-v4.1-flash` 忽略 `thinking_budget`，只能用 `reasoning_effort`；qwen3.8 系列 `reasoning_effort` 与 `thinking_budget` **不可同设**（同设报错）→ 走 `reasoning_effort` 后不得同时带 `thinking_budget`。
- **两个 DeepSeek 快照**：仅「高、最大」的提示来自族文档，不是快照点名（见上表）。

#### 2.1.4 候选列表展示（D8）

「所有可用模型」候选列表展示：能力标签、上下文窗口、最大输出（来自同步快照）；「上游未提供」与「上游明确不支持」需可区分（快照字段为 `null`/缺省＝未提供）。

### 2.2 价格（D14–D23）

#### 2.2.1 新价格数据模型草案（D17）

按重构思路设计，不受现有四维字段与结算链路约束（D17）。三层：

**① 供应商原价（模型级，保留供应商原价的真实币种与单位）**

| 字段 | 说明 |
|---|---|
| `model_id` | 平台模型 ID（`{provider}/{upstream_model_id}`） |
| `currency` / `unit` | **按原价的真实币种与单位**（供应商官方价可为 CNY、USD 等，如 OpenRouter 用美元/token）；不写死 `CNY`，不做无凭据换算 |
| 四维绝对单价 | `input_uncached`（输入/缓存未命中）、`cache_read`（缓存命中）、`cache_write`（缓存写入）、`output`（输出）；**0 只表示真免费**；「未提供/待补齐」与「运营显式不收费」见下三态 |
| `thinking_output`（可选） | 思考模式输出价（**模式价**，见 §2.2.3；不是「仅思考 token 单价」） |
| `tiers[]`（可选） | 阶梯价：按**单次请求输入长度**分档（`up_to_input_tokens` + 该档四维价）；智谱二维输入×输出阶梯不在已选范围（§2.2.3） |
| `time_bands[]`（可选） | 忙闲时段价：时段 + 星期 + **法定节假日按空闲**（D21；现状注：法定节假日按空闲本阶段未实现，另立事项，正典见 `docs/design/software-design/billing.md` §5.4.3） |
| 生效区间 | `effective_from` / `effective_to` |

- 原价**不记录来源**（D20）。
- **维度三态（D18/D19）**：模型必须区分以下三态；**未提供不得自动视作免费或「不适用」**：

| 状态 | 来源 | 发布/就绪 |
|---|---|---|
| 有价（含明确 `0`＝真免费） | 上游原价 / 运营补齐 | 可计费、可就绪 |
| 未提供 / 待补齐 | 上游未返回且运营未补 | 告警；运营须补齐单价或显式声明不收费后才可用（D19） |
| 运营显式声明「不收费」 | 运营动作（记为「不收费」，带版本） | 可计费（该维度按 0 计）、可就绪 |

  - 三态都随价格版本落库并随快照固化（版本可回放）；「不收费」是显式记录，不是缺省的推论。

**② 模型系数（D15 / D31）**：`model_id` → `coefficient`（decimal），**落库、模型级**；**新添加的模型必须填写系数，没填则告警、模型不可用；不设缺省值，不设全局默认系数（D31）**；改系数**生成新价格版本**并按现有「立即生效 / 指定时间」生效（D15）。

**③ 平台价（推导结果，积分/千 token）**：`平台价 = 原价 ÷ 1000 × 兑换比例 × 系数`。兑换比例是**显式输入占位**，与套餐定价一起重做，**不得写入任何测试值**（D16）。**原价币种不是 CNY 时的币种换算同样没有依据，与兑换比例一起待定**（不无据换算、不借用套餐测试值）。

#### 2.2.2 流程与录入（D14）

先配供应商原价 → 系数 → 平台价；原价录入提到主区首步（D14）。上游可提供原价（百炼原生 `prices[]`：129 种 `type`、9 种 `range_name` 阶梯、`time_band` 含 `standard/offpeak/peak`）→ 作为同步来源（D5），缺的由运营补齐（D10）。原价按上游 `price_unit`/币种原样入库；跨币种换算与元→积分兑换比例一同待定（D16）。

#### 2.2.3 能力覆盖（D21 / D22 / D23）

| 形态 | 处置 |
|---|---|
| 阶梯价（按单次请求输入长度） | **计费真实支持**（D21）；**智谱二维阶梯（输入区间 × 输出区间）不在本次已选计费范围**（用户已选「按单次请求输入长度」），登记为真实差异，不扩范围 |
| 忙闲时段价 | **计费真实支持**；法定节假日按空闲（D21；现状注：本阶段未实现，另立事项）；百炼 `time_band` 的 `offpeak/peak` 具体时间定义未取证（§8） |
| 思考 / 非思考输出差价 | **计费真实支持**（D21），按真实供应商规则为**模式价**（见下） |
| 缓存写入两档有效期（5 分钟 / 1 小时） | **不支持**（D22）；当前平台无显式缓存请求（见下），暂无折算动作；待有显式缓存场景再定折算口径 |
| Batch、优先档、并发限制 | **不纳入计费**（D23） |

**D22 只读核实（2026-12-19，按调用链逐层核查，非单一关键词）**：

- 网关两个入口 DTO 白名单均**无**缓存控制字段：`GatewayChatRequest`（`GatewayChatRequest.java:11-40`）、`AnthropicMessagesRequest`（`:10-19`）→ 任何 `cache_control` 顶层字段在严格解码即被拒（`GatewayCodec.java:41-73`）。
- 钉版模型参数类：`OpenAIChatModel.Parameters` 与 `AnthropicChatModel.Parameters` 均无缓存控制字段；模型包内无 `cache_control` 字段（只从上游 usage 读 `cached_tokens`、`cache_creation_input_tokens`）。
- 内核未设置 `extra_body`（`uwork_kernel` 内 `extra_body` 零调用）。
- 服务端只在 `UsageNormalizer`（`UsageNormalizer.java:40,54,59`）解析上游返回的 `cache_creation_input_tokens`、`cache_write_tokens`、`cached_tokens`、`reasoning_tokens`。
- 结论：**当前平台调用链不会发送显式缓存参数（`cache_control` 等）**；Anthropic 的 `cache_creation_input_tokens` 需显式缓存语义才产生，OpenAI 兼容侧自动缓存只产生 `cached_tokens`（缓存读取）。
- 已有能力：非 TTL 语义的缓存写入单价字段已存在（`business_model_price.cache_write_*`；`UsageNormalizer` 解析 `cache_write_tokens`/`cache_creation_input_tokens`），可承接缓存写入计价。
- 因此两档 TTL 只登记为**不支持的范围**，**当前没有需要用户选择的折算动作**（不凭空折算收费）。

**思考 / 非思考输出差价（D21，按真实供应商规则）**：

- 官方文档（百炼《深度思考》）原文：「模型输出了思考过程时，所有输出 Token（包括思考 Token 和回复 Token）均按思考模式的输出价格计费；若模型在思考模式下未输出思考过程，则按非思考模式价格计费。」→ 这是**模式价**（按本轮是否处于思考模式对**全部输出 token** 取价），**不是**「只对思考 token 单独计价」。
- 与另一类「单独收费 reasoning token」区分：如 OpenRouter `pricing.internal_reasoning`（37 条模型）属另一类供应商口径，**不混用**。
- 用量判断（2026-12-19 复核）：上游可证「输出了思考过程」的字段＝OpenAI 兼容 `usage.completion_tokens_details.reasoning_tokens`（`UsageNormalizer.java:41,59` 已解析为 `NormalizedUsage.reasoning`）与响应 `reasoning_content`；Anthropic 的思考体现在响应 `content` 的 thinking 块（解析点未核）。现状：`NormalizedUsage.reasoning` **未被任何 Java 代码消费/落库**；`business_gateway_call_record.reasoning_tokens` 列已存在（`V1__init_schema.sql:587`）但**无读写**；`final_usage_json` 存原生 usage 对象（`MeteringEndpoint.java:54-69`），OpenAI 兼容的 `reasoning_tokens` 原文可能已在其中但未解析成列；`business_usage_record.has_thinking`（`V1:425`）**零读零写**。最小链路：把 `NormalizedUsage.reasoning` 写入 `business_gateway_call_record.reasoning_tokens`（列已存在）并透出到用量记录，或从 `final_usage_json` 判定 `reasoning_tokens > 0`；Anthropic 需另识别 thinking 块。**不得把「请求开了思考」等同于「输出了思考过程」**。

#### 2.2.4 参考价（参考结构单价）全平台删除（D30）

- 全平台只保留「供应商原价」与「平台价」两套价格；**删除参考结构单价**：客户端不再显示相关价格信息、只显示平台价；管理端「参考结构单价（服务端计算）」与服务端计算一并删除。
- 属**需求变更**（参考价原为 P0 需求 `REQ-BILLING-09`，`docs/specs/README.md:79`）→ 回写清单须同步改需求条目（§5）。
- 客户端平台价展示形式（是否展开阶梯/时段/思考模式价）属**界面设计阶段待定**，不擅定。
- 代码落点 21 个文件（含 9 个测试）：服务端 `ReferencePriceMaterializer`、`PricingController`、`PricingView`、`AdminModelController`、`AdminModelView`；管理端 `pricingMath.ts`（`structurePrice`/`referencePriceDisplay`）、`ModelPriceForm.tsx`、`ModelsPage.tsx`、`api/model.ts`；客户端 `api.ts`、`pricing.ts`、`ModelPriceHover.tsx`；清单与行号见 §4.5 与 §5。

### 2.3 问题四：按模型寻址与错误可见性（D4 / D24）

**证据分级（D24）**：

- **已确证（Network 面板截图，2026-12-18）**：`DELETE http://localhost:5180/api/v1/admin/channels/z3sixsslgaof/models/MiniMax%2FMiniMax-M4` → **400 Bad Request**，远程地址 `[::1]:5180`（dev 前端代理），发起自控制台 `/ops/model/channels`；界面同时提示「渠道模型移除失败，请稍后重试」。
- **静态证据（支持「编码斜杠在容器/代理层被拒」）**：前端以 `encodeURIComponent(modelId)` 拼路径段（`uwork-console/src/api/model.ts:275-288`）；后端 `@PathVariable` 路径段寻址（`ChannelModelController.java:52-69`）；容器 `UDecoder` 对路径编码斜杠默认拒绝（Tomcat 11 `UDecoder` 反编译：路径分支固定 `EncodedSolidusHandling.REJECT`；仓内无放宽配置）；受控异常会返回带 `detail`/`trace_id` 的 ProblemDetail 且前端会拼接 code/trace_id（`http.ts:37-52`），而截图提示无后缀。
- **尚不能确认**：**响应体未保存、服务端日志未取** → 不能断定拒绝发生在 dev 代理、Tomcat 还是 Spring 路由层，也不能只凭 UI 文案断言「绝对没进业务层」；「无斜杠行曾 PATCH 成功」只见于 UI 标签，属间接旁证，**不作事实断言**。
- **不影响修法**：无论拒绝层在哪，D4 的新寻址（请求体/查询参数）都消除该路径形态；不再向用户索取已提供的截图。

**目标态（D4）**：

- 按模型寻址的接口（`PATCH`/`DELETE /api/v1/admin/channels/{id}/models/{model_id}`，`ChannelModelController.java:52-69`）模型 ID 改走**请求体或查询参数**，不再作路径段；前端 `uwork-console/src/api/model.ts:275-288` 的 `encodeURIComponent` 路径拼接同步移除。
- 失败必须显示真实原因（既有 UI-9：`docs/design/console-ui.md:488`）；非 ProblemDetail 响应至少展示 HTTP 状态码；服务端路由层错误（400/404/405）统一 ProblemDetail。
- 补一条**经真实容器 URI 解码**的集成用例（现 `ChannelModelSyncIT.java:450-456` 用 MockMvc，不经容器 URI 解码，覆盖不到此类问题）。

## 3. 影响面

### 3.1 管理端（uwork-console）

- 候选列表（`ModelPicker.tsx`）：展示能力标签、上下文窗口、最大输出（D8）；「上游未提供」与「不支持」可区分。
- 已添加模型表（`ChannelSetupDrawer.tsx`）：能力标签改为平台中文标签集（D7）；移除/改标签走新寻址（D4）；错误展示真实原因。
- 价格表单（`ModelPriceForm.tsx` / `ProviderCostForm.tsx` / `ModelConfigDrawer.tsx`）：原价提到主区首步（D14）；系数录入（D15/D31）；阶梯 / 忙闲时段 / 思考模式输出价（D21）；维度三态（有价 / 未提供待补齐 / 显式不收费）与告警（D18/D19）；原价按真实币种录入；**删除「参考结构单价（服务端计算）」（D30）**。
- 模型列表（`ModelsPage.tsx`）：价格摘要与「参考价」列/文案删除（D30），只显示平台价。
- `api/model.ts`：寻址改查询参数或请求体（D4）；新增同步/重新同步与差异确认接口；新增档位字段；删除参考价字段（`reference_price_credits_per_ktok`）。

### 3.2 客户端（uwork-client/frontend）

- 模型偏好弹窗（`PreferenceCells.tsx` / `ModelManagementModal.tsx`）：5 档（低/中/高/极高/最大）标签；「未知」与「不支持」区分。
- 客户端模型数据源改为服务端同步快照 + 档位。
- **删除参考价展示（D30）**：`ModelPriceHover.tsx`、`pricing.ts`、`api.ts` 中参考结构单价相关展示与字段删除；只显示平台价（展示形式属界面设计阶段待定）。

### 3.3 客户端内核（uwork-client/backend）

- `uwork_kernel/model/catalog.py`：能力与窗口来源从「钉版官方卡」改为「服务端同步快照优先」（D6）；`level_map_for_card` 的档位按 D11/D12/D13 适配（含 `reasoning_effort` 通道，见 §2.1.3 阻断点）。
- `uwork_kernel/model/preference.py:153-176`：`LEVEL_PARAM_DEFAULT` 中 `max` 档的 `reasoning_effort` 由 `xhigh` 改为 `max`（对齐 D11）。
- `uwork_kernel/api/models.py`：返回快照字段（能力、窗口、档位）。
- 档位传递走已核实的公开通道（§2.1.3）：`reasoning_effort` 由 `level_map` 写入 `agent.model.parameters`（`OpenAIChatModel.Parameters` 已有该字段），经网关 `GatewayChatRequest` 透传；`level_map_for_card` 的字段面改按**实际运行参数类**（`GatewayChatModel` → `OpenAIChatModel.Parameters`）取，而非 DashScope 卡 schema；`max` 档缺口与 Anthropic `output_config` 见 §2.1.3；不得 monkeypatch、不得导入官方私有模块。

### 3.4 网关（uwork-server/modelgateway）

- `GatewayChatRequest:31` 已含 `reasoning_effort`（OpenAI 出口透传，无需网关翻译）；`AnthropicMessagesRequest:10-19` 白名单需补 **`output_config`**（Anthropic 真实契约是 `output_config.effort`，按钉版 `AnthropicChatModel` 发送行为），`GatewayCodec.encodeAnthropicUpstream:78-89` 同步透传。
- `UsageNormalizer` 的缓存用量字段解析保持；思考模式输出价（模式价）的计费需先确定「本轮是否思考模式」的判定字段（§2.2.3、§8）。

### 3.5 后端（uwork-server）

- 渠道：`ChannelAdminService.create` 补 provider 唯一校验（D2）；`ChannelRepository` 增按 provider 查询；迁移加唯一键。
- 渠道模型：`ChannelModelController` 寻址改查询参数/请求体（D4）；`ChannelModelSyncService` 新增原生端点同步（分页）、差异预览、确认生效、运营维护字段保护（D9）。
- 能力快照：新增存储（扩展 `model_catalog` 条目或新表）与 `/api/v1/models` 透传（D6）；`AdminModelView`/`ModelView` 增字段。
- 价格：新价格数据模型（§2.2.1）；`PriceAdminService`、`PriceRepository`、`PricingCalculator`、`PricingSnapshot`、`RoundService.fullPricingSnapshotJson`、`TimeBandMatcher`、`CallAccountService` 按 D17/D21 重构（阶梯、忙闲+法定节假日、思考模式价）；系数与价格版本（D15），系数必填、无缺省（D31）；维度三态落库与快照（D18/D19）；就绪判定改按 D19/D31（未补齐/未填系数→告警）。（现状注：法定节假日按空闲本阶段未实现，另立事项）
- **删除参考价（D30）**：删 `ReferencePriceMaterializer`；`PricingController`/`PricingView`、`AdminModelController`/`AdminModelView` 去掉 `reference_price_credits_per_ktok` 与计算；相关测试同步改。
- `ModelCatalogService` 状态机增加「价格维度未补齐」「系数未填」告警态。
- 用量侧：`business_gateway_call_record.reasoning_tokens` 列已存在但无读写——如需支撑思考模式价计费，补写 `NormalizedUsage.reasoning`（§2.2.3）。

### 3.6 DB（迁移从 V19 起）

- 平台模型 ID 回填（含关联表）、`business_model_channel` 的 `provider` 唯一键、能力快照存储、价格模型新表/字段、系数表、死表处置（§6）；存量价格清空重同步（D28）与参考价相关列/字段删除（D30）。

## 4. 证据归拢（一手，2026-12-18）

### 4.1 上游接口（百炼，只读实测）

- 原生 `GET https://dashscope.aliyuncs.com/api/v1/models` → **200**，400 条，`output.total=400`；`page_size=100` 可用、`page_size=400` 被拒（`code=10110400`，`Pagination parameter page_size exceeds the length limit`）。
- 兼容 `GET https://dashscope.aliyuncs.com/compatible-mode/v1/models` → **200**，197 条，条目仅 `id`/`object`/`created`/`owned_by`；`has_more=false`。
- `GET https://dashscope.aliyuncs.com/compatible-mode/v1/v1/models` → **404**（空体）。
- `GET https://dashscope.aliyuncs.com/api/v1/models?model=<id>` → **200**，`total=1`，字段与列表一致；`/api/v1/models/{id}`、`/detail`、`/api/v1/model-market/models` → **404**。
- `GET https://dashscope.aliyuncs.com/compatible-mode/v1/models/{id}` → **200**，`extra_info.default_envs`（`num_beams`/`seed`/`max_tokens`/`temperature`/`top_p`/`top_k`/`max_input_tokens`/`max_output_tokens` 等采样默认值，无思考字段）。
- 百炼 `capabilities` 18 种、`features` 27 种、`model_info` 6 字段、`inference_metadata` 3 字段（§2.1.2 表）；`prices[]`：`type` 129 种、`range_name` 9 种、`time_band` 含 `standard`/`offpeak`/`peak`、`price_unit` 含 `每百万tokens`/`每秒`/`每张`/`每万字符`/`每次`/`每积分`。
- 目标三条：`deepseek-v4.1-flash-1017`/`-1214` 与 `qwen3.8-flash` 的 `capabilities` 均含 `Reasoning`；`context_window` 均为 1000000；`max_output_tokens` 为 393216 / 393216 / 131072；`max_reasoning_tokens` 为 393216 / 393216 / 262144。

### 4.2 官方文档（URL 与关键原文）

- 百炼《查询模型列表》`https://help.aliyun.com/zh/model-studio/list-models`：返回参数枚举与实测一致（无档位字段）；`capabilities` 可选值枚举共 **16 项**（含 `Realtime-Omni`/`Multimodal-Omni`/`Realtime-Text-to-Speech`/`Realtime-ASR`/`Realtime-Audio-Translate`/`Realtime-Chatting` 等全部实时/全模态项），**未列** `World-Model`、`AU`。
- 百炼《深度思考》`https://help.aliyun.com/zh/model-studio/deep-thinking` 与 DashScope 参考 `https://www.alibabacloud.com/help/zh/model-studio/qwen-api-via-dashscope`：`enable_thinking`、`thinking_budget`、`reasoning_effort`、`preserve_thinking`、`thinking_display`；`deepseek-v4.1-flash` 忽略 `thinking_budget`；DeepSeek-V4 系列 `high/max` 默认 `high`；qwen3.8 系列 `low/medium/xhigh` 默认 `xhigh` 且不可与 `thinking_budget` 同设；`-1017`/`-1214` 仅列为「支持深度思考」。
- DeepSeek `https://api-docs.deepseek.com/zh-cn/api/list-models/`：`effort.supported_levels`（required）、`effort.default_level`（可选）；示例 `deepseek-flash` / `deepseek-v4-pro` 均 `["low","high","max"]` / `"high"`；同时返回 `context_window`、`max_output_tokens`、`input_modalities`、`output_modalities`、`api_capabilities`。
- MiniMax `https://platform.minimax.cn/docs/api-reference/models/openai/list-models`、`.../retrieve-model`：响应仅 `id`/`object`/`created`/`owned_by`；`https://platform.minimax.cn/docs/guides/text-models-matrix.md`：`reasoning_effort` = `low/medium/high/xhigh/max`，默认 `max`（M4 系）；M3 不支持深度调节；三方 `DeepSeek-Flash` 默认 `high`。
- Kimi `https://platform.kimi.com/docs/api/list-models.md`：`context_length`、`supports_reasoning`、`supports_image_in`、`supports_video_in`（无档位）；`https://platform.kimi.com/docs/guide/use-reasoning-effort.md`：`reasoning_effort` = `low/high/max`，默认 `max`（`kimi-k3.1-pro`）。
- OpenRouter `https://openrouter.ai/api/v1/models`（472 条，实测）：`reasoning.supported_efforts`（258）、`default_effort`（258）、`mandatory`（366）、`default_enabled`（211）；取值并集含 `minimal`、`none`。
- 智谱 `https://docs.bigmodel.cn/cn/guide/start/concept-param#reasoning_effort`：`reasoning_effort` 控制思维链推理程度，类型字符串；支持 GLM-5.2 及以上；`max`/`high`/`low`（`low` 轻量思考、`high` 增强思考、`max` 深度思考且为默认值）；GLM-5.2 还支持 `xhigh/medium/minimal/none`。**模型列表接口是否返回档位：未取证**（旧记录：官方 OpenAPI 无模型列表路径）。
- 火山引擎 `https://docs.volcengine.com/docs/ark/deep-thinking`：字段 `reasoning_effort`（Chat API）、`reasoning.effort`（Responses API）、`output_config.effort`（Messages API）；取值 `none/minimal/low/medium/high/xhigh/max/ultra`（`ultra` 仅 Chat/Messages）；按模型默认与映射不同（如 `doubao-seed-2-2-turbo` 默认 `high`，`medium`→`high`，`xhigh/ultra`→`max`）。**模型列表接口是否返回档位：未取证**。
- Anthropic：官方 SDK（`github.com/anthropics/anthropic-sdk-typescript`，`src/resources/messages/messages.ts:5419,7943,8245`）类型 `effort?: 'low' | 'medium' | 'high' | 'xhigh' | 'max' | null`，位于 `output_config` 内；官方文档页本机 307 到区域不可用页（未取证原文）。**模型列表接口是否返回档位：未取证**。
- OpenAI：官方页面本机 403（`developers.openai.com/api/docs/guides/reasoning` 未取证）；钉版 `OpenAIChatModel.Parameters.reasoning_effort` 的 Literal 为 `none/minimal/low/medium/high/xhigh`（不含 `max`，`_openai_chat/_model.py:69-83`）。**模型列表接口是否返回档位：未取证**。
- 百炼《模型调用价格》（`https://help.aliyun.com/zh/model-studio/model-pricing`，2026-12-18 抓取）原文：「部分模型按峰谷价格计费（见下表标注的忙时、闲时单价）：忙时为 UTC+8 周一至周五 9:00–12:00、14:00–18:00，其余时段为闲时。周末（含调休补班的周末）及中国法定节假日全天为闲时。」「系统以响应结束时刻所属时段确定适用单价。」带 `offpeak`/`peak` 的模型仅 DeepSeek 系 5 个（`deepseek-v4.1-flash-1214`/`-1017`、`deepseek-v4.1-flash`、`deepseek-v4-pro-0813`、`deepseek-v4-flash-0731`）。⚠️ 2026-12-18 有「DeepSeek 模型闲时策略调整」公告（`aliyun.com/notice/118983`），公告页抓取 404，调整后口径未取官方原文（§8）。
- 能力取值：百炼 `World-Model` 对应模型 `happyoyster-1.0-adventure`（描述直称「开放式世界模型」，输出 Video，features `derived-world`/`real-time-interaction`）；`AU` 对应模型 `qwen-audio-3.1-understanding`（「音频语言模型」）；OpenRouter 模态并集：输入 `text/image/audio/file/video`、输出 `text/audio/image/video`。

### 4.3 仓内现状（文件:行）

- 网关白名单：`uwork-server/src/main/java/com/uwork/server/modelgateway/relay/model/GatewayChatRequest.java:11-40`（`reasoning_effort` 在列）；`AnthropicMessagesRequest.java:10-19`（无）；严格解码见 `GatewayCodec.java:26-73`。
- 渠道模型接口：`ChannelModelController.java:52-69`（`@PathVariable` 路径段）；`ChannelModelSyncService.java:155-264`；前端 `uwork-console/src/api/model.ts:275-288`。
- 错误体：`GlobalExceptionHandler.java:13-57`；前端 `uwork-console/src/api/http.ts:37-52`。
- 钉版参数类：`uwork-client/backend/.venv/.../agentscope/model/_dashscope/_model.py:48-110,284-296`；`catalog.py:117-163`；`preference.py:153-176`。
- 渠道与价格：`ChannelAdminService.java:52-80`；`V5__rebuild_commercial_domain.sql` 的 `business_model_channel` / `business_model_price` / `business_provider_price`；`PriceAdminService.java:33-113`。

### 4.4 本轮（2026-12-19）只读复核：钉版公开面与仓内资产

- **钉版模型工厂**：`agentscope/app/_service/_model.py:61-70`（`model_cls = credential.get_chat_model_class()`，`model_cls.Parameters(**config.parameters)`）。
- **`OpenAIChatModel.Parameters`**：`reasoning_effort` Literal 字段 `agentscope/model/_openai_chat/_model.py:69-83`（不含 `max`）；`thinking_enable` `:57-66`；发送逻辑 `:277-280`；`extra_body` 构造参数 `:136,190,294-295`。
- **`AnthropicChatModel.Parameters`**：`reasoning_effort`（含 `max`）`:108-119`；发为 `output_config.effort` `:260-263,312`。
- **内核**：`GatewayChatModel(ProviderErrorCapture, OpenAIChatModel)` `uwork_kernel/model/gateway.py:66`；`ByokAnthropicGatewayModel(ProviderErrorCapture, AnthropicChatModel)` `uwork_kernel/model/custom.py:160`；`merge_parameters` `uwork_kernel/model/preference.py:211-226`；`level_map_for_card` `uwork_kernel/model/catalog.py:117-163`。
- **网关 DTO**：`GatewayChatRequest.java:11-40`；`AnthropicMessagesRequest.java:10-19`；`GatewayCodec.java:41-124`。
- **适配器定义**：`ChannelAdapterDefinition.java:4-11`（`provider/label/base_url/protocol/max_retries/timeout_ms`，无元数据端点字段）。
- **DB 实查（dev 库）**：含 `model_id` 列的表＝`business_byok_call_record`、`business_diagnostic_event`、`business_discount_rule`、`business_gateway_call_record`、`business_model_overlay`、`business_model_price`、`business_model_time_band`、`business_provider_price`、`business_usage_record`；`business_model_preference` 列＝`account_id/default_preset/defaults/overrides/pref_version/updated_at`（**无 `model_id` 列**，1 行，`overrides` 键为 `custom:f87ab5aadf75`）；`has_thinking` 仅在 `V1__init_schema.sql:425`（代码零读零写）。
- **请求体缓存字段**：`OpenAIChatModel` / `AnthropicChatModel` 参数类均无缓存控制字段；`uwork_kernel` 无 `extra_body` 调用；网关入口 DTO 无缓存控制字段。
- **`extra_body`**：公开构造参数 `_openai_chat/_model.py:136`、公开属性 `:190`、发送 `:294-295`、SDK 顶层合并注释 `:317-318`；工厂不传（`app/_service/_model.py:61-70`；`ChatModelConfig` 仅 5 字段 `app/storage/_model/_session.py:111-128`）；内核已有 `agent.model.parameters = …` 先例（`preference.py:265`）。
- **思考用量落库**：`NormalizedUsage.reasoning`（`NormalizedUsage.java:9`，`UsageNormalizer.java:41,59`）；`business_gateway_call_record.reasoning_tokens`（`V1:587`）列存在但代码零读写；`final_usage_json`（`V1:589`）由 `MeteringEndpoint.java:54-69` 写原生 usage；`has_thinking`（`V1:425`）零读写；`ByokCallRepository.finishNormalized:50-63` 不写 reasoning。

### 4.5 参考价登记与代码落点（只读检索，2026-12-19）

- **文档 12 个文件**：`docs/specs/README.md:79`（REQ-BILLING-09，P0）、`:143`（REQ-ADMIN-03）、`:285`（L7）；`docs/specs/client/billing.md:81-94`（US-CLI-45）；`docs/specs/client/model.md:8,12,159`；`docs/specs/client/README.md:138`；`docs/specs/platform.md:52-53,177,187,240-257,571`（US-PLT-07）；`docs/specs/glossary.md:187-188,264,286`；`docs/design/software-design/billing.md:5,20-51,205-214,243-258`；`docs/design/software-design/model-gateway.md:58,221,229`；`docs/design/software-design/model-preference.md:156`；`docs/design/client-ui.md:103,108,174`；`docs/design/console-ui.md:403,472`；`docs/design/software-design/expert.md:120`。
- **代码 21 个文件（含 9 个测试）**：服务端 `commerce/pricing/service/ReferencePriceMaterializer.java`、`commerce/pricing/controller/PricingController.java`、`commerce/pricing/dto/PricingView.java`、`modelgateway/adapter/controller/AdminModelController.java`、`modelgateway/adapter/dto/AdminModelView.java`；管理端 `uwork-console/src/domains/platform/model/pricingMath.ts`（`structurePrice`/`referencePriceDisplay`）、`ModelPriceForm.tsx`、`ModelsPage.tsx`、`src/api/model.ts`；客户端 `uwork-client/frontend/src/renderer/src/api.ts`、`pricing.ts`、`components/ModelPriceHover.tsx`；测试 `ReferencePriceMaterializerTest`、`L7PricingIT`、`ModelAdminIT`、`PriceAdminIT`、`PricingPublicIT`、`AdminModelControllerTest`、`ModelPrice.test.tsx`、`http.test.ts`、`ModelPages.test.tsx`。
- **性质**：参考价是 P0 需求（REQ-BILLING-09）→ 删除属**需求变更**，须在回写清单改需求条目（§5）。

## 5. 需回写的设计、规约与 ADR 清单（本轮只列，不修改）

| # | 文件:行 | 现登记 | 回写要点 |
|---|---|---|---|
| 1 | `docs/design/software-design/model-gateway.md:229` | 「平台模型 ID 创建后不可修改」 | 改为 D1/D3：`{provider}/{upstream_model_id}` + 一次性回填（D3） |
| 2 | `docs/design/software-design/model-gateway.md:229` | `model_catalog` 只有 `{model_id, upstream_model_id, capabilities?}`，`capabilities` 为运营标注、仅展示 | 改为同步快照字段（§2.1.2）；`capabilities` 改中文标签集映射 |
| 3 | `docs/design/software-design/model-gateway.md:221,223` | 管理端模型/价格接口登记 | 增：模型寻址改请求体/查询参数、重新同步与差异确认接口、档位字段 |
| 4 | `docs/design/console-ui.md:393` | 「候选表不展示能力」 | 改为 D8：候选表展示能力标签/上下文窗口/最大输出；平台模型 ID 默认改为 `{provider}/…` |
| 5 | `docs/design/console-ui.md:403-404` | 用户价格四维 2×2、首屏必须出现「用户价格」、高级折叠藏成本价 | 改为 D14：原价主区首步 → 系数 → 平台价；D21 形态 |
| 6 | `docs/design/console-ui.md:488` | UI-9 mutation 失败不静默 | 维持；补非 ProblemDetail 响应展示状态码（D4） |
| 7 | `docs/design/software-design/billing.md:27-39` | §5.2.2 参考结构单价（3:1 结构） | **删除（D30，需求变更）**；§5.2.3 偏差解释一并删 |
| 8 | `docs/design/software-design/billing.md:99-100` | 表职责：`business_provider_price` 仅供成本与毛利核算 | 改为原价作为平台价推导输入（D14/D17） |
| 9 | `docs/design/software-design/billing.md:109,205,214` | 分时规则匹配、客户端可见 | 按阶梯/忙闲+法定节假日/思考模式价重写（D21；现状注：法定节假日按空闲本阶段未实现，另立事项） |
| 10 | `docs/design/software-design/data-model.md:164,722` | 定价表清单仍列死表 `business_discount_rule`、`business_exchange_rate` | 死表处置（§6） |
| 11 | `docs/design/software-design/data-model.md:647-690,755` | 价格表、`model_catalog` DDL | 新价格模型与快照存储 DDL（D17/D6） |
| 12 | `docs/design/software-design/data-model.md:999,1339` | 价格双轨；上游成本时段价按生效区间多行承载 | 按新模型修订（D17/D21） |
| 13 | `docs/specs/platform.md` | US-PLT-06/07/08（模型配置、价格、分时价） | 按 D14/D21 修订；US-PLT-07 删除参考价（D30） |
| 14 | `docs/specs/client/`（`model.md` 等） | US-CLI-22/23/24/26（能力三态）、US-CLI-45（参考价） | 按 D6/D11 修订能力与档位来源；US-CLI-45 删除参考价（D30，REQ-BILLING-09 同步改） |
| 15 | `docs/design/architecture.md:251`（ADR 登记表） | 截至本稿全仓最大已用 **ADR-025** | 新增候选 ADR-026（能力/窗口以服务端上游同步快照为展示与下发真源，修订「删除服务端能力种子」）；ADR-027（价格改为「原价 → 模型级系数 → 平台价」，恢复并重定义系数，修订「删除相对倍率」；含删除参考价）；ADR-028（平台模型 ID 规则 `{provider}/{upstream_model_id}` 与渠道 provider 唯一）。**编号为候选：并行会话可能占用，执行前重新全仓核号** |
| 16 | `docs/specs/glossary.md:187-188` | 「倍率」条目禁用同义词含「系数（计费语境）」 | D15 重新启用「系数」→ 须修订该条目；**「参考结构单价」词条按 D30 删除**；登记新词（§10） |
| 17 | `docs/design/software-design/billing.md`（新增条目） | 现无 | 维度三态（有价/未提供待补齐/显式不收费）；思考模式价与「是否思考模式」判定；币种与兑换比例依赖（D16）；阶梯/忙闲+法定节假日；系数必填（D31）（现状注：法定节假日按空闲本阶段未实现，另立事项） |
| 18 | 参考价文档登记（12 文件，行号见 §4.5） | REQ-BILLING-09（P0）、US-CLI-45、US-PLT-07、`billing.md` §5.2.2/§5.7、`glossary` 及多处 | **按 D30 全量删除/改写**：`docs/specs/README.md:79,143,285`；`docs/specs/client/billing.md:81-94`；`docs/specs/client/model.md:8,12,159`；`docs/specs/client/README.md:138`；`docs/specs/platform.md:52-53,177,187,240-257,571`；`docs/specs/glossary.md:187-188,264,286`；`docs/design/software-design/billing.md:5,20-51,205-214,243-258`；`model-gateway.md:58,221,229`；`model-preference.md:156`；`docs/design/client-ui.md:103,108,174`；`console-ui.md:403,472`；`expert.md:120` |
| 19 | 参考价代码落点（21 文件，含 9 测试，见 §4.5） | 服务端 `ReferencePriceMaterializer` 等 5 文件；管理端 `pricingMath.ts`/`ModelPriceForm.tsx`/`ModelsPage.tsx`/`api/model.ts`；客户端 `api.ts`/`pricing.ts`/`ModelPriceHover.tsx` | 按 D30 删除计算、字段与展示，测试同步改 |
| 20 | 能力标签集（`uwork-console/src/domains/platform/model/modelCapabilities.ts` 与 `docs/design/console-ui.md:393`） | 现 8 标签 | 按 §2.1.2（D32）替换为 14 标签；`console-ui.md:393` 同步（D8） |

## 6. 迁移与存量数据处置

### 6.1 平台模型 ID 回填（D3 / D27）

- 一次性：`{provider}/{upstream_model_id}`；dev 现有 5 条 → `dashscope/deepseek-v4.1-flash-1017`、`dashscope/deepseek-v4.1-flash-1214`、`dashscope/qwen3.8-flash`、`dashscope/qwen4-max`、`dashscope/MiniMax/MiniMax-M4`。**不留别名。**
- **当前配置表（随 ID 回填）**：`business_model_overlay.model_id`、`business_model_price.model_id`、`business_model_time_band.model_id`、`business_provider_price.model_id`、`business_model_channel.model_catalog`（JSON 内 `model_id`）。这些是当前配置/当前价，回填后即按新 ID 生效。
- **历史与账务（不回填、保持原样）**：`business_usage_record.model_id`（含 `pricing_snapshot` JSON 内的 `model_id` 键；历史结算引用）、`business_gateway_call_record.model_id`、`business_byok_call_record.model_id`、`business_diagnostic_event.model_id`。这些是历史记录，重写会破坏历史结算与对账引用；**不提供旧 ID 别名**（D27）——新 ID 按规则可由旧 ID 推出（`{provider}/` + 旧 ID），不需要持久化旧→新对照。
- **不按 `model_id` 键（不涉及）**：`business_model_preference`（列 `account_id/default_preset/defaults/overrides/pref_version/updated_at`，无 `model_id` 列；1 行，`overrides` 键为 `custom:…` 自定义模型，不含平台模型 ID）。
- **死表（随 §6.3 清理）**：`business_discount_rule`（含 `model_id` 列）、`business_exchange_rate`。
- 迁移前置：备份（整库或相关表）；迁移走 Flyway 新增脚本（迁移链只增不改）。

### 6.2 存量价格处置（D28）

- 存量价格（用户价格 `business_model_price`、供应商成本价 `business_provider_price`、分时价 `business_model_time_band`）**清掉**，按新流程从上游重新同步原价、填系数（不再人工复核旧价回填）。
- 历史账单里的价格快照（`business_usage_record.pricing_snapshot`、`business_gateway_call_record.pricing_snapshot`）**不动**。
- 这是**破坏性数据操作**：实施时须按仓内纪律先备份、再**单独授权**执行；本轮不执行。
- 现状参考（清库前核对）：`business_model_price` 4 行 / 3 模型（`deepseek-v4.1-flash-1017`、`-1214` 各 1 版，`qwen3.8-flash` 两版）、`business_provider_price` 3 行；其中 `deepseek-v4.1-flash-1017` 供应商成本价与平台价数值相同、`-1214` 的 `cache_write` 等于输入高峰价，仅 `qwen3.8-flash` 与上游 `standard` 档一致——这些口径问题随「清掉重同步」一并消除。

### 6.3 死表处置

- `business_discount_rule`、`business_exchange_rate`：V1 建表（`V1__init_schema.sql:518-532`），V5 只 `DELETE FROM` 未 `DROP TABLE`；dev 库两表**仍在且 0 行**，Java 代码零引用。→ 新增迁移 `DROP TABLE`；同步 `data-model.md:164,722` 登记。

### 6.4 重复渠道处置（D2）

- 现状：dev 库 `GROUP BY provider` 仅 `dashscope` × 1 → **存量无重复**，无需清理。
- 代码与 DDL 均无约束 → 新增迁移加 `UNIQUE KEY (provider)`；应用层在创建渠道时校验（含自定义渠道的 provider 标识）。

### 6.5 迁移编号

- 截至本稿全仓最大迁移号 **V18**（`V18__drop_capability_preference.sql`）→ 新增从 **V19** 起（候选编号；并行会话可能占用，执行前重新全仓核号）。

## 7. 分阶段实施建议（按依赖顺序，仅建议）

| 阶段 | 范围 | 依赖 | 验收要点 |
|---|---|---|---|
| 阶段 0 | 设计回写（§5 清单 + ADR-026/027/028） | 无 | 文档护栏通过 |
| 阶段 1 | 问题四：按模型寻址改查询参数/请求体 + 错误透出 + 容器级用例（D4/D24） | 阶段 0 | `MiniMax/MiniMax-M4` 可移除/改标签；失败显示真实原因 |
| 阶段 2 | 平台模型 ID 规则 + 渠道唯一 + 存量回填（D1/D2/D3） | 阶段 1（否则带 `/` 的 ID 全部不可寻址） | 回填后所有模型可寻址；重复渠道被拒 |
| 阶段 3 | 上游快照同步 + 候选列表展示（D5–D10） | 阶段 2 | 候选表显示能力/窗口/最大输出；重新同步差异确认 |
| 阶段 4 | 思考档位适配 + 合规通道（D11–D13） | 阶段 3（通道已核实，见 §2.1.3） | 5 档可见可用；DeepSeek 走 `reasoning_effort` |
| 阶段 5 | 价格模型重构 + 删除参考价 + 存量清空重同步（D14–D23、D28、D30、D31） | 阶段 0；原价同步依赖阶段 3 | 阶梯 / 忙闲+法定节假日 / 思考模式价可计费；0 只表示真免费，有价/未提供待补齐/显式不收费三态可区分；系数必填；参考价全平台删除（现状注：法定节假日按空闲本阶段未实现，另立事项） |

- **验收时待授权项（非当前授权）**：两个 DeepSeek 快照是否支持 `reasoning_effort`，以及思考档位是否真正生效，只能靠真实推理请求验证（会产生费用）；实施验收时再向用户申请授权。

## 8. 遗留未取证项

1. 智谱 / OpenAI / 火山引擎 / Anthropic 的**模型列表接口是否返回档位**未取证（智谱/火山/Anthropic 的档位文档/SDK 证据已补，§4.2；OpenAI 官方页面 403 未取证，仅钉版 `OpenAIChatModel` 源码可佐证其取值面）。
2. 百炼「DeepSeek 闲时策略调整」公告（`aliyun.com/notice/118983`）抓取 404：调整后的时段口径未取官方原文（§4.2 为 2026-12-18 价格页原文）。
3. DeepSeek 官方接口未实测（dev 无 DeepSeek 渠道，仅文档佐证）。
4. `deepseek-v4.1-flash-1017` / `-1214` 是否适用 `reasoning_effort`（文档只点名基础名 `deepseek-v4.1-flash`），以及档位是否真正生效——需真实推理请求验证，属验收时待授权项（§7）。
5. `AU` 的官方释义：官方《查询模型列表》枚举未列；由模型 `qwen-audio-3.1-understanding` 的名称/描述推断为「音频理解」。
6. 百炼原生分页 `page_size` 上限的准确值（400 被拒、100 可用）。
7. `extra_info.default_envs` 的 `max_tokens`/`max_output_tokens` 与原生 `model_info` 不一致（语义未取证）。
8. 非百炼供应商是否有等价原生模型目录端点（同步源目前只确认了百炼）。
9. Anthropic `output_config.effort` 的官方页面原文（`platform.claude.com` 本机 307；依据为官方 SDK 类型与钉版源码）。
10. Anthropic 响应中 thinking 块的解析点未核；`reasoning_content` 是否进入 `final_usage_json`（该字段只存 usage，不含 choices）。
11. 币种换算依据：非 CNY 原价（如 USD）的换算比例与元→积分兑换比例一同待定（D16），不无据换算。

## 9. 无待用户裁定项；仍在暂缓/等待的事项（非裁定项）

本轮需求分析**无待用户裁定项**（原 Q-1～Q-4 均已收敛或确认）。

- 元→积分兑换比例与外币换算随套餐定价重做（D16）。
- 两个 DeepSeek 快照的思考档位是否生效，需实施验收时申请付费推理授权（§7）。
- D28 清存量价格属破坏性数据操作，需实施时单独授权（§6.2）。

## 10. 需登记 `docs/specs/glossary.md` 的术语清单（本轮不改）

- **待删除**：「参考结构单价」（`glossary.md:188`，D30）。
- 「模型系数」（D15 落库的模型级系数）——注意 `glossary.md:187` 的「倍率」条目把「系数（计费语境）」列为禁用同义词，须先修订该条目再登记。
- 「上游同步快照」（D6 服务端持有的展示/下发快照）。
- 「供应商原价」（D14 原价层）、「平台价」（D30 起唯一展示价）。
- 「兑换比例」（D16 元→积分，显式输入占位）。
- 「思考档位」（D11 五档）。
- 「阶梯价」「忙闲时段价」（D21）。
- 能力标签新词：「3D 生成」「世界模型」「视觉理解」「全模态」「音频理解」「语音识别」「语音合成」「实时语音交互」（§2.1.2）。

## 11. 验收整改（2026-12-22）

验收反馈五项问题经数据库、审计日志与官方文档取证后裁定：

| 编号 | 裁定 | 归属 |
|---|---|---|
| D33 | 上游原价自动同步：添加模型时若尚无原价版本，按快照 `prices_raw` 自动发布供应商原价版本（已有原价不覆盖）；重新同步差异新增 `prices` 项，确认后发布新原价版本；合并时以「当前原价」与「快照 `prices_raw` 最近一次上游映射」比对推出运营维护维度并保留，原价仍不记录来源。映射：币种 CNY、单位每百万 tokens；`input_token`→输入、`output_token`→输出、缓存命中取 `input_token_cache`/`input_token_cache_read` 较高价、缓存写入取 `input_token_cache_creation_5m`/`_1h` 较高价（单档）、`thinking_output_token`→思考模式输出价；上游价目缺项自动记 0；Batch 不纳入；阶梯按 `range_name` 上限解析；`offpeak/peak` 以 offpeak 为基准 + 工作日 09:00–12:00/14:00–18:00 忙时时段带 | 原价/同步 |
| D34 | 缓存写入只保留一档，取官方 5m/1h 中**最高价**（qwen4-max 20、kimi-k3.1-pro 26 元/百万 tokens）；用量归一化补齐百炼 `prompt_tokens_details.cache_write_tokens` / `cache_creation_input_tokens` / `cache_creation.ephemeral_5m_input_tokens+ephemeral_1h_input_tokens` 与 Anthropic `cache_creation` 明细；`cache_in_prompt_tokens=true` 时输入基数同时扣减缓存读与缓存写（billing §5.4/§5.10.1 同步回写） | 计费 |
| D35 | 价格表单去掉「状态」字段：每维仅一个原价输入框，留空＝未提供待补齐（告警）、填 0＝不收费、正数＝有价；上游 priced 0 保持 priced；高级价格选项折叠默认收起（已有规则常显） | 界面 |
| D36 | 渠道抽屉加宽至 1120（内容区 1072，表列宽合计相等）；「已添加模型」改为本地草稿＋独立「保存修改」按钮批量 PATCH（失败行回退已保存值、其余行保留草稿；关窗未保存需确认）；移除模型二次确认；候选优先读服务端内存缓存（GET candidates，连接指纹失效）、分页（20/页）、无缓存才自动同步；候选表与手动添加不展示平台模型 ID | 交互 |
| D37 | 模型目录成员只由渠道目录决定（覆盖层/价格只做补充）；移除渠道模型同事务清理覆盖层、同步快照/待确认差异与当前价格版本；修复移除后残留覆盖层造成的「0 渠道」幽灵行，缺渠道仅在渠道停用时出现 | 目录 |
| D38 | 思考档位官方文档预置按模型族匹配（百炼聚合渠道上的 Kimi/MiniMax 同样套用），并按 2026-12-22 百炼文档更新：qwen4-max `low/high/xhigh` 默认 `high`、kimi-k3.1-pro（百炼部署）`low/medium/high/max` 默认 `max`、MiniMax-M4/M3.1-Flash 五档默认 `max`、deepseek-v4.1-flash `low/high/max` 默认 `high`；`null`（未知）与 `[]`（明确无档位）文案区分 | 档位 |
| D39 | 2026-12-22 用户裁定（按最优方案、不为兼容打补丁；套餐积分支持优惠覆盖）：兑换比例收敛为平台级唯一设置（`system_exchange_ratio` 版本化行，系统设置「计费设置」维护，立即生效），取代 D16 逐模型显式输入占位；发布模型平台价时冻结当前比例进版本、未设置拒绝发布（`EXCHANGE_RATIO_UNSET`）；非体验套餐包含积分默认按「价格 × 当前比例」派生，可手工覆盖优惠（`business_plan.credits_source` 标记 `derived/manual`，`manual` 不被自动改写），体验套餐手工；比例变更即平台级重估——单事务批量重发全部已有平台价版本的模型（更晚待生效版本跳过并报告）并重算 `derived` 非体验套餐（`manual` 保留），失败整体回滚。登记：ADR-029、billing.md §5.3/§5.4、data-model.md §2.6.1/§2.7.1、model-gateway.md §6.5.5、console-ui.md §5.7/§7.3、platform.md US-PLT-07/09/20 | 价格/套餐 |

**二轮界面复核（2026-12-22）**：差异确认弹窗限高滚动并支持「全选 / 全选该模型」，差异值改为可读摘要（原价摘要、支持档位与默认档）；渠道抽屉表格紧凑化（平台模型 ID 只读省略文本、能力/档位标签单行折叠、档位提示收入 Tooltip）+ 抽屉体锁定、仅表格数据行滚动；编辑连接弹窗收紧字段与按钮间距；价格配置抽屉币种/单位改为标题右侧只读信息不占行，分区以分隔线区分、栅格与预览面板统一间距。

**三轮界面复核（2026-12-22）**：已添加模型表移除平台模型 ID 列，默认只读单行文本（省略＋Tooltip），点击行内「编辑」才出现控件，「移除」缩为两字；表格列宽合计内容区宽且无横向滚动；修复 AntD v6 表格 Spin 外层类名变化（`.ant-spin` 纳入 flex 链）导致的列表无法内滚；基础配置改单行状态元信息＋紧凑两列；平台价改 `Descriptions bordered` 五列一格并在右上标注单位/当前生效版本。

**四轮界面复核（2026-12-22）**：①已添加模型表改为**单击单元格进入行内编辑**（去掉常驻「编辑」按钮；同一时刻仅一行编辑，操作列仅编辑态出现「完成」＋常驻两字「移除」）；②思考档位前端统一中文（支持档位与默认档显示「低/中/高/极高/最大」，下拉选项、列表默认思考列、展示态 Tooltip、二次确认行均用中文档名；`thinkingLevels.ts` 单源）；③模型配置抽屉去掉上架状态，将行内上架开关移至模型列表「上架」列（关闭需二次确认，开启直接生效）；④「显示名称」与「默认思考档」合并同一行两列；⑤统一「平台价格设置」区块名并重排：供应商原价四维四列一行、系数/兑换比例/最低计费/生效方式四列一行、平台价改五格等宽预览栅格（输入/缓存命中/缓存写入/输出/思考模式输出，右上角当前生效版本/未发布），分区以细线＋紧凑间距衔接消除过大上下留白。
