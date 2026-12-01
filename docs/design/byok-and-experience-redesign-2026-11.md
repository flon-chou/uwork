# 自定义模型与客户端、控制台体验整改设计

> 元信息：角色=BYOK 自定义模型端到端设计，以及客户端设置中心、模型选择器、对话输入区、外壳分层与控制台菜单、系统设置页的重设计｜状态=已批准（2026-11-28 分节评审）｜日期=2026-11-28
> 上游真源：[software-design.md](software-design.md)、[client-ui.md](client-ui.md)、[console-ui.md](console-ui.md)、[client.md](client.md)、[platform.md](platform.md)、[glossary.md](glossary.md)、[architecture.md](architecture.md)
> 关联故事：US-CLI-22～29（模型偏好）、US-CLI-42～45（计费与套餐）、US-PLT-05～10（模型渠道、配置与套餐）
> 交付边界：本文件是本轮整改的设计真源，代码尚未实施。§12 登记回写清单须在动代码前完成（新增先登记再实现）；实施计划另见 [../plans/](../plans/implementation-plan-2026-11.md)。

## 1. 背景与目标

本轮整改来自 2026-11-28 的逐项反馈，覆盖两类工作：

- 新能力：用户在客户端添加自带密钥的自定义模型（BYOK），调用统一经模型网关，不消耗积分。
- 体验整改：客户端设置中心、账户浮窗、侧栏、对话输入区、外壳分层，以及控制台菜单与系统设置页。

| 子项目 | 覆盖反馈 | 端 |
|---|---|---|
| A. BYOK 自定义模型 | 支持自定义模型；免积分且经网关 | 云端＋内核＋客户端 |
| B. 模型选择器与模型管理弹窗 | 选择器分默认／自定义；管理弹窗四控件 | 客户端 |
| C. 设置中心重排 | 设置页版式；「我的能力」「专家」入设置；记忆页；工作空间页移除、增归档页 | 客户端＋内核 |
| D. 账户浮窗与侧栏对齐 | 浮窗去技术信息、显示用户名、加外观快捷设置；侧栏左对齐 | 客户端 |
| E. 控制台菜单 | 分组过细、排列混乱；缩进与分组对齐 | 控制台 |
| F. 控制台系统设置页 | 样式、布局、排版 | 控制台 |
| G. 对话输入区 | 内边距过大；工作空间与模型选择器、发送钮样式 | 客户端 |
| H. 外壳分层 | 侧栏与内容区色差；底层主窗口＋上层内容卡 | 客户端 |

## 2. 已确认裁定

1. BYOK 的密钥只在本机保存，调用时随请求带给网关；云端不落盘、不保管第三方密钥；自定义模型按设备各配各的，不跨设备同步。
2. 网关接入采用独立通道：专用端点、专用调用记录表、内核独立凭证类型；计费主链零改动。
3. 首版同时支持 OpenAI 兼容协议与 Anthropic 原生协议。
4. 「添加模型」首版含供应商预设，并由网关代为拉取模型列表；不做「类型（Token plan／Coding plan）」维度。
5. 地址策略：公网部署只放行公网地址，政务网部署可通过部署配置放开内网；不做运营配置界面。
6. 自定义模型只在个人空间可用；组织空间不展示「自定义」页，网关不存在组织轮次的 BYOK 路径。
7. 「我的能力」「专家」搬进设置中心，分组名「集成」，各自独立成页；「专家团」将来作为该组新条目加入。
8. 设置里的「工作空间」页删除；在用的空间操作由侧栏节点承接；设置新增「归档」页。
9. 「我的能力」页行尾放开关，沿用既有的能力启停机制。
10. 模型偏好的「极速／均衡／深度」预设移除。
11. 平台运营端菜单改为「运营概览」顶级项＋供给／模型／运营／系统四组；分组标题与菜单项左对齐。
12. 控制台「系统设置」单入口，页内左侧分节导航。
13. 「工作空间」选择器移到输入卡下方外侧；发送钮禁用灰色、启用主色。
14. 输入卡内边距取上下 8、左右 10（Sender 内层归零后）。
15. 外壳采用两层模型：侧栏底色铺满整窗为底层，内容卡为上层。

## 3. 非目标

- 不做自定义模型的跨设备同步、云端代管密钥与运营端可见性。
- 不做 BYOK 专用限流与配额；依赖每设备网关令牌（仅登录设备可发、可追溯），出现滥用再立项。
- 不做 Anthropic 原生协议的平台渠道接入（内核现有网关模型类仍只有 OpenAI 协议一种用于平台模型）。
- 不新增附件入口、权限选择器；不做「专家团」页面。
- 不改模型偏好接口、计费轮次接口与结算链路。

## 4. 子项目 A：BYOK 自定义模型

### 4.1 数据与存放

- 内核账号库新增表 `business_custom_model`：`id`、`label`、`provider`、`protocol`（openai／anthropic）、`base_url`、`upstream_model`、`context_size`、`supports_thinking`、`enabled`（默认 1）、`credential_id`、`created_at`、`updated_at`。不含密钥。
- 密钥只由客户端主进程经系统安全存储加密落盘；内核启动与变更时由主进程经 `PUT /v1/custom-models/{id}/secret` 推入内核内存，内核不落盘、不写日志。
- 云端新增表 `business_byok_call_record`（迁移 `V7__byok_call_record.sql`），只记用量，不进轮次、不进账务、不进中断清扫：

```sql
CREATE TABLE business_byok_call_record (
  id VARCHAR(12) PRIMARY KEY,
  reply_id VARCHAR(64) NOT NULL,
  account_id VARCHAR(12) NOT NULL, device_id VARCHAR(12) NOT NULL,
  request_id VARCHAR(64) NOT NULL, request_digest CHAR(64) NOT NULL,
  retry_seq INT NOT NULL DEFAULT 0,
  protocol VARCHAR(16) NOT NULL CHECK (protocol IN ('openai','anthropic')),
  upstream_host VARCHAR(255) NOT NULL,
  model_id VARCHAR(96) NOT NULL,
  status VARCHAR(16) NOT NULL CHECK (status IN ('admitted','streaming','ended','failed','interrupted')),
  usage_precision VARCHAR(12) NOT NULL CHECK (usage_precision IN ('measured','unknown')),
  input_tokens BIGINT, output_tokens BIGINT, cache_read_tokens BIGINT, cache_write_tokens BIGINT,
  is_stream TINYINT(1) NOT NULL DEFAULT 0,
  error_class VARCHAR(32), http_status INT, duration_ms INT,
  created_at TIMESTAMP(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
  finished_at TIMESTAMP(6),
  UNIQUE KEY uq_byok_call (request_id, retry_seq),
  INDEX ix_byok_call_account (account_id, created_at)
) ENGINE=InnoDB;
```

- 偏好沿用 `/v1/me/model-preferences`，自定义模型的键为 `custom:<id>`。

### 4.2 云端接口

| 方法 | 路径 | 说明 |
|---|---|---|
| POST | `/api/v1/model-gateway/byok/v1/chat/completions` | OpenAI 协议 BYOK 出口 |
| POST | `/api/v1/model-gateway/byok/anthropic/v1/messages` | Anthropic 协议 BYOK 出口 |
| POST | `/api/v1/me/byok/models` | 登录态；入参 `{base_url, protocol, api_key}`，返回 `{models:[{id}]}`；同时承担拉取模型列表与校验 |
| GET | `/api/v1/me/byok/providers` | 供应商预设，代码资产 `db/byok_provider_presets.json` |

BYOK 出口必需头：`X-UWork-Request-Id`、`X-UWork-Reply-Id`、`X-UWork-Byok-Base-Url`、`X-UWork-Byok-Key`；鉴权与现有网关出口的双头一致。处理顺序：

1. 网关令牌 → 设备 → 账号（从 `AdmissionService` 抽出共用，不复制）。
2. 校验地址与密钥格式（复用 `validateBaseUrl`、`validateApiKey`），再按部署配置 `uwork.byok.allow-private-network`（默认 `false`）执行私网策略。
3. 运行配置取 `ChannelAdapterService.resolveCustom`：沿用默认重试、超时与自定义字段映射。
4. 解码：OpenAI 口复用 `GatewayCodec.decode`；Anthropic 口用独立白名单 `model, messages, system, max_tokens, stream, thinking, output_config, tools, tool_choice, stop_sequences, metadata, temperature, top_p`（取自钉版 anthropic 2.10.0 `messages.create` 签名，并保留平台端点已有的 `temperature`、`top_p`；平台端点的 8 字段白名单不动）。
5. 先落 `business_byok_call_record`（admitted）再发送；`request_id` 幂等沿用现有语义（同摘要回放在途标记，异摘要 409）。
6. 失败重试沿用 `ErrorClassifier` 与默认重试次数；SSE 中继与用量观测复用 `UsageObserver.relayAndObserve`，不接守卫；收尾只更新 tokens、状态与结束时间。

错误沿用网关码面，云端不新增错误码：`GATEWAY_TOKEN_INVALID`、`GATEWAY_PARAM_REJECTED`（地址或密钥非法、私网策略拒绝）、`GATEWAY_UPSTREAM_ERROR`、`GATEWAY_CHANNEL_UNAVAILABLE`。

供应商预设首版：阿里云百炼、DeepSeek、Kimi、智谱、MiniMax、火山引擎、OpenAI、OpenRouter、Anthropic；每条含标识、名称、协议、地址、获取密钥的链接。

### 4.3 安全边界

- 私网策略为部署配置，默认关闭：BYOK 请求走独立严格出口，拒绝回环、私网、链路本地、云元数据、别名与转换地址；DNS 校验后直连同一地址列表防重绑定；管理员渠道维持现有口径。
- 密钥不落云端、不进日志与审计；网关如启用统一请求日志，须对 `X-UWork-Byok-Key` 脱敏。
- 调用记录只存上游主机名，不存完整地址与正文。

### 4.4 内核

- 两个凭证类型挂官方 `extra_credentials` 扩展点（`app.py` 现有登记处追加）：
  - `uwork_byok_credential`（继承 `CredentialBase`）→ `ByokGatewayChatModel`，继承现有 `GatewayChatModel`；base_url 为 `{cloud}/api/v1/model-gateway/byok/v1`。
  - `uwork_byok_anthropic_credential`（继承官方 `AnthropicCredential`）→ `ByokAnthropicGatewayModel`，继承官方 `AnthropicChatModel`；base_url 为 `{cloud}/api/v1/model-gateway/byok/anthropic`。
- 两个模型类沿用 `GatewayChatModel` 的做法，覆写 `__call__` 与 `generate_structured_output`，逐调用注入 `X-UWork-Request-Id`、`X-UWork-Reply-Id`、`X-UWork-Byok-Base-Url`、`X-UWork-Byok-Key`；`api_key` 仍存网关令牌占位串。目标地址取自凭证实例对应的自定义模型行，密钥取自内存。
- 每个自定义模型经官方 `POST /credentials` 建一个凭证实例，主进程保存返回的 `credential_id`。
- 本地接口：`GET／POST /v1/custom-models`、`PATCH／DELETE /v1/custom-models/{id}`、`PUT /v1/custom-models/{id}/secret`（仅内存）。新增内核错误码 `CUSTOM_MODEL_NOT_FOUND`（404）、`CUSTOM_MODEL_SECRET_MISSING`（409，主进程尚未推送密钥）、`CUSTOM_MODEL_CREDENTIAL_REUSED`（409，凭证实例已被其他自定义模型占用）。
- `GET /v1/models` 追加启用的自定义模型：`model_id = custom:<id>`、`source = "custom"`、`credential_id`、`credential_type`、`upstream_model`、`context_size`、`supports_thinking`；`slider_bounds` 按声明的上下文窗口推导；`price = null`；`display_group = "自定义"`。
- 会话模型配置：`{type: <凭证类型>, credential_id, model: <上游模型名>, parameters: {}}`，由主进程在用户选择自定义模型时组装。
- 免计费轮（2026-11-29 聊天窗口重设计修订：单次 send，旧 `/round` 开轮端点已删）：`POST /v1/chat/send` 识别 `model_id` 的 `custom:` 前缀后以官方 `reply_id` 本地登记 `billable=false` 的轮，不调云端预检；`BillingRoundMiddleware` 对免计费轮跳过逐调用守卫与封账；发送无入口门，免计费轮不占用计费容量。
- 偏好：`PreferenceMiddleware` 对 BYOK 模型以 `custom:<id>` 为键取偏好；思考档位沿用默认映射。
- 哨兵测试补登 `AnthropicCredential` 的符号面，并核对 `AnthropicChatModel` 的既有登记。

### 4.5 客户端界面

- 设置 → 模型：页头右侧两个动作「模型管理」「+ 添加模型」；正文分「默认／自定义」两段。默认段只读列出平台模型（名称、倍率、可用性，偏好去模型管理里调）；自定义段每行＝图标＋名称＋「供应商 · 协议 · 主机」＋「不消耗积分」＋启用开关＋「…」（编辑／删除）；空态「还没有自定义模型」＋「添加模型」。
- 添加模型弹窗：供应商（预设＋「自定义」组）→ 自定义时填协议与 API 地址 → API Key（密文、显隐切换、预设带「获取 API Key」外链）→ 点「连接」拉模型列表 → 模型多选（已添加的置灰标「已添加」，列表里没有时可手填）→ 高级设置折叠（显示名称／上下文窗口默认 128K／支持思考默认关）→ 底部「取消／校验并添加模型」。列表拉取失败时明确报错且不允许添加。
- 主进程：探测与预设读取直连云端（沿用 `authedJsonDirect`）；创建时依次完成建凭证实例、写自定义模型、密钥入安全存储、推送密钥；内核重启后重新推送。

## 5. 子项目 B：模型选择器与模型管理弹窗

- 选择器触发器样式见 §9；面板顶部「默认｜自定义」分段（组织空间不显示自定义）；列表行＝图标＋模型名（自定义模型带「不消耗积分」弱标签），当前项高亮；底部分隔线＋「模型管理」入口。保留加载中／目录不可达／暂无可用三态与空间策略过滤；上次选的是自定义模型时默认停在自定义页；自定义页空态「还没有自定义模型」＋「去添加」。
- 模型管理弹窗：顶部「默认｜自定义」分段＋关闭；表格五列 模型名称／思考／思考强度／显示状态／上下文窗口；有改动的行显示「恢复默认」；底部左侧生效说明，右侧「取消／保存设置」。默认页写现有偏好接口；自定义页以 `custom:<id>` 为键，未声明支持思考的行后三列置灰。入口两个：选择器底部、设置 → 模型页头。
- 设置 → 模型页不再承载偏好表格；预设「极速／均衡／深度」移除。

## 6. 子项目 C：设置中心重排

- 布局：设置内容靠左通栏（容器最大宽 1080，不再居中 760）；页头＝标题＋说明靠左、动作靠右；正文卡片撑满容器；所有设置页统一。
- 导航：偏好（外观、模型）｜集成（我的能力、专家）｜工作空间（记忆、归档）｜应用（数据与迁移、关于与更新）。「工作空间」页与 `/library` 页删除。
- 我的能力：页头右侧「能力市场」；分段「插件 N／技能 N／连接器 N」＋搜索＋「+ 添加」（去市场）；单列列表＝图标＋名称＋一行描述（截断）＋右侧开关＋「…」（详情／卸载）。开关接既有机制：云端偏好 `enabled_capability_ids` 为单源，内核 `POST /v1/capabilities/{id}/enable|disable`，下一轮生效，启用时组织策略校验沿用。
- 专家：同版式；行右侧开关（启用／停用）＋「…」（详情／卸载）。
- 记忆：保留左右分栏但撑满通栏；没有任何空间时整页只显示一个空态（「还没有工作空间」＋「新建工作空间」）；右栏空态改为「该空间暂无记忆」；两栏同底色；折叠箭头统一用共享细箭头图标。
- 归档（新页）：两组「已归档的工作空间」「已归档的任务」，每行名称＋归档时间＋「恢复」。空间归档已有（状态置 archived）；会话已有 `archived_at` 软标记；内核补齐恢复接口与会话归档接口，按现有 `/v1/spaces`、`/v1/sessions` 路由风格登记。
- 侧栏空间操作：「自定义空间」分组标题行右侧「+」新建；节点「…」菜单＝重命名／图标与颜色／文件夹／归档（默认空间多一项「转为普通空间」），删掉「在设置中管理」；会话行「…」菜单增加「归档」。

## 7. 子项目 D：账户浮窗与侧栏对齐

- 浮窗：用户名（加粗）＋邮箱（次要）→「外观」三档分段（浅色／深色／跟随系统，仅本设备）→ 分隔线 → 我的组织（有组织时）→ 退出登录。移除账号 ID、数据根、我的能力、设置。
- 侧栏底部触发行显示用户名；登录态补 `display_name`（账号表已有字段），为空回落邮箱。
- 侧栏对齐：全栏只有两条线——图标线（距侧栏左缘 12px）与文字线（图标线＋16px 图标＋8px 间距）。标题行补品牌图标、会话行预留图标位、分组标题贴图标线、空间行／底部导航／账户行按此对齐；设置导航同样适用。

## 8. 子项目 E、F：控制台

- 菜单结构：「运营概览」为无分组顶级项；分组 供给（能力市场〔插件／技能／连接器三 Tab〕、专家定义）｜模型（模型渠道、模型配置、套餐管理）｜运营（运营账号、对账看板、模型不生效率）｜系统（系统设置、智能体定义导入、组织迁入）。原「系统配置」条目与页面标题改称「系统设置」，路由改为 `/ops/settings`，子路由 `/ops/settings/auth`、`/ops/settings/mail`；旧路由不保留。
- 对齐：分组标题与菜单项图标共用同一条左线，分组内条目不再缩进；图标 16px、与文字间距 8px；折叠态只留图标。企业端菜单套用同一对齐规则，分组不动。面包屑沿用「域／分组／页」。
- 系统设置页：页内左侧分节导航（登录与注册、邮件服务，后续可加）。每个分节三段式：顶部状态摘要（现有指标卡组件）→ 若干设置卡片（标题＋一句说明，卡片内两列表单栅格，控件统一最大宽度，窄屏单列）→ 分节底部固定操作条（「保存」＋未保存提示），破坏性开关沿用二次确认。接口与数据模型不变；视觉全部走现有主题令牌；浅色与深色主题同时校验。

## 9. 子项目 G：对话输入区

量测（CSS 像素，2 倍屏截图折算）：

| 位置 | 我方现状 | 参考产品 |
|---|---|---|
| 卡片顶边 → 首行文字 | 33.5 | 17.5 |
| 卡片左边 → 首字 | 25 | 17 |
| 工具条 → 卡片底边 | 21.5 | 12 |
| 发送钮 → 卡片右边 | 22.5 | 12.5 |
| 发送钮 | 32 方形（圆角 6） | 32 正圆 |

多出的间距来自 `Sender` 内层内边距与行高留白，因此只改卡片内边距无效。

- 内边距：`Sender` 内层归零；卡片上下 8、左右 10；工具条与文本域间距 4。验收按可视间隙：顶 ≤ 12、左 ≤ 10、底 ≤ 8、右 ≤ 8（浏览器量测）。自动增高 3～6 行不变；行高与字号不在本轮调整范围，如仍显松再议。
- 「工作空间」选择器：移到输入卡下方外侧、靠左；图标＋名称＋细箭头的裸样式，高 28；未选择时文案「选择工作空间」。弹层保留搜索、不指定、新建、重命名，删掉「在设置中管理」。
- 模型选择器触发器：去掉胶囊，名称＋细箭头的裸样式，高 28；「暂无可用模型」「模型目录暂不可达」用次要色文字。
- 发送／停止按钮：正圆 32，图标 14 居中；禁用灰色实心，可发送主色实心；生成中同一位置换停止图标，同尺寸同形。
- 卡内工具条只剩右侧一组（模型选择器＋发送），左侧留空；不新增附件入口。

## 10. 子项目 H：外壳分层

现状三种相近底色并排：侧栏 `#e7e2d8`、内容区 `#f3f0e9`、卡片 `#f8f6ef`，且主卡四周缝隙露出的是比侧栏更浅的 `--uw-bg-sunken`，主卡没有「浮起」的证据。改为两层模型：

| 角色 | 亮色 | 暗色 | 令牌与落点 |
|---|---|---|---|
| 底层主窗口（整窗底，含侧栏） | `#e7e2d8` | `#1d231c` | `--uw-bg-sidebar`；`.uw-shell` 改用 |
| 上层内容卡 `.uw-main` | `#f8f6ef` | `#2b332a` | `--uw-bg-container`，保留纸面纹理 |
| 凹陷元素（输入框、代码块、用户气泡、悬停） | `#f3f0e9`／`#ece8df` | `#232921`／`#131813` | `--uw-bg-canvas`／`--uw-bg-sunken` |
| 描边 | `#e8e3d7` | `#2d372e` | `--uw-border-subtle` |
| 投影 | `0 4px 12px` | 暗轴对应值 | `--uw-shadow-md` |

- `.uw-main` 四周缝隙统一 8（原 6）；圆角 16（原 14），不小于卡内卡片；`client-ui.md` 圆角单源同步改为「窗口主卡与悬浮输入卡 16」。
- 卡内卡片与内容卡同底色，靠描边与投影区分；只有凹陷元素用中间色。
- 暗色主题按同一角色映射；亮暗两套全页面审计。

## 11. 测试与验收

- 云端：直调真实接口的集成测试覆盖两端点的鉴权、必需头、地址与密钥校验、私网策略（默认拒绝内网、放开后放行）、幂等、重试、用量落表；断言轮次、`business_usage_record` 与账本无新行；`/api/v1/me/byok/models` 的成功与上游失败；Anthropic 白名单对未登记字段 400。
- 内核：pytest 覆盖自定义模型增删改查、密钥仅内存、`/v1/models` 追加、免计费轮（不调预检、跳过守卫与封账）、偏好键；哨兵测试补符号；`make kernel-lint`。
- 客户端：组件测试覆盖添加模型弹窗流程、选择器两页、管理弹窗、设置导航、能力开关、归档页、浮窗；`make client-check`；真实 Electron 下量测输入区内边距与侧栏对齐线；BYOK 全链路需真实密钥，列入人工验收。
- 控制台：路由测试随 `/ops/settings` 更新；`make console-check`；浏览器走查浅深主题。
- 护栏：`make guardrails`。

## 12. 登记回写清单（动代码前完成）

| 文件 | 回写内容 |
|---|---|
| software-design.md | §2.5.1 与 §9.2 的「客户端自定义模型为 P2 演进位」改为已实现口径，并补自定义模型来源与合并规则；§2.7.1 登记 `business_byok_call_record`；§6.9 登记四个端点、BYOK 请求头与 Anthropic BYOK 白名单；内核端点与本地表登记处补 `/v1/custom-models` 组、`business_custom_model`、两个内核错误码与免计费轮语义；部署配置项 `uwork.byok.allow-private-network` |
| client.md | 新增故事组 US-CLI-90～99（无源 REQ 映射，2026-11-28 裁定）：添加自定义模型、选择与管理自定义模型、免积分且经网关、模型管理弹窗、设置中心导航与版式、归档页、侧栏空间操作、账户浮窗与侧栏对齐、对话输入区、外壳分层 |
| client-ui.md | §2 应用外壳改两层模型；§5 输入区规格（内边距、工作空间选择器外置、触发器裸样式、发送钮正圆）与设置中心版式；§7 圆角单源；§10 验收判据增补 |
| console-ui.md | §5.2 菜单表改为顶级项＋四组；§5.7 系统配置域改系统设置域与新路由；§5.5 配置形态补左分节与三段式；§7 逐页规格增补 |
| platform.md | 登录配置与邮件服务故事中的页面名称同步为「系统设置」 |
| glossary.md | A.1 收录 BYOK；A.2 新增「自定义模型」「免计费轮」「供应商预设」 |
| architecture.md | 新增 ADR-023：BYOK 走独立网关通道、密钥仅本机、不进账务 |
| overview.md | 「客户端自定义模型接入」由 P2 演进位改为已实现 |
| [README.md](README.md) | §0 文件表增加本文件；故事数统计同步 |

## 13. 风险

- 内核预算门（GUARDRAIL-16）当前产品层 9645/9650，仅余 5 行；BYOK 内核侧必然超限，须在计划阶段提请预算裁定后再动代码。
- BYOK 中继占用我方带宽且首版无专门限流，依赖网关令牌的可追溯性。
- 第三方 Anthropic 兼容端点可能不认 `output_config` 等字段；白名单以钉版 SDK 为准，兼容性差异在真实联调中暴露。
- 主进程向内核推送密钥失败或内核重启后未重推时，自定义模型不可用，界面须给出明确提示。
- `Sender` 内层样式若依赖组件内部类名，升级时易失效；实现须用组件公开的样式入口。
- 外壳分层是全局令牌重映射，须做亮暗双主题全页面审计。
- 会话归档在内核只有软标记列，归档与恢复接口须在实现前按现有路由逐项核证后补齐。
