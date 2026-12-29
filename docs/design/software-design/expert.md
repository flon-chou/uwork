# 4. 专家与专家团实时同步

> 元信息：角色=域设计·专家域｜状态=基线 v2 起草（重写基线 `07`：制品+加密+设备绑定许可模型废止，改为 API 实时同步模型）｜更新=2026-11-18
> 上游：design README §2（REQ-EXPERT↔US 索引）、本文 §3（绑定能力安装共用流程）、glossary.md A.2.1（主 Agent/Leader/委派档案）
> 硬约束（用户原文）：专家/专家团定义通过 API 实时拉取；安装时只写入基本 schema 与绑定关系；只安装其绑定的技能、连接器、插件；需授权的连接器与插件在安装时自动检测。

---

## 4.1 形态定位（相对基线 `07` 的重定义）

| 维度 | 基线 v1.1（废止） | 基线 v2 |
|---|---|---|
| 专家定义载体 | zip 自包含制品（加密载荷） | **云端定义，经 API 实时拉取** |
| 本地留存 | 制品解包 + 技能明文 + 人设加密卷 | **仅基本 schema 与绑定关系** |
| 资产保护 | 分发加密 + 设备绑定许可租约 | 人设等正文**不落盘**（内存态）；API 鉴权与频控；保护边界诚实披露（§4.8） |
| 安装动作 | 下载/验签/解密/解包 | 下发 schema+绑定 → 按绑定装能力（§3.3） |

## 4.2 本地基本 schema（逐字段）

落盘位置：账号级本地库 `business_expert_install`（DDL 见 §2.7.2）。

| 字段 | 含义 | 类型 | 来源 |
|---|---|---|---|
| `expert_id` | 专家标识（short_id，12 字符） | varchar(12) | 云端 |
| `name` / `icon_url` / `summary` | 展示名/图标/一句话简介 | text | 云端 |
| `definition_version` | 定义版本（单调递增） | integer | 云端 |
| `definition_hash` | 定义内容摘要（变更检测） | char(64) | 云端 |
| `bindings` | 绑定清单：`[{kind: skill/connector/plugin, capability_id, compat_range}]` | JSON（SQLite TEXT） | 云端 |
| `permissions` | 权限声明（文件范围/网络域/命令/凭证引用，闭集） | JSON（SQLite TEXT） | 云端 |
| `authorization_requirements` | 需授权项：`[{capability_id, auth_kind: oauth/api_key/…, key_ref 约定}]` | JSON（SQLite TEXT） | 云端 |
| `team_summary` | 若为专家团：成员 expert_id 列表与角色提示（正文不落盘） | JSON（SQLite TEXT） | 云端 |
| `status` | 安装态 `installed/enabled/disabled/pending_authorization/broken` | 枚举 | 本地 |
| `installed_at` / `updated_at` | 时间戳 | UTC ISO8601 TEXT | 本地 |

**不落盘、只在运行时经 API 获取**：人设正文（system prompt）、指令与示例（few-shot）、团队委派规则正文、评估与运营元数据。

**内存生命周期**：会话装配时按需拉取 → 解析注入本轮 `Agent.system_prompt`（经官方 `on_system_prompt` 中间件）→ 会话存续期间驻留内存（TTL 10 分钟无使用即释放，重新使用再拉取）→ 会话结束即释放。约束：不写日志、不写磁盘、不进诊断事件（脱敏红线）；进程内存防护依赖 OS 进程隔离（§4.8 边界如实披露）。

## 4.3 「实时」机制

| 项 | 设计 |
|---|---|
| 拉取时机 | ① 选用专家时拉 `GET /api/v1/experts/{id}/detail`：仅当前进程仍持有有效、同版本内存正文时可带 `If-None-Match`；只有磁盘 hash/schema 或内存已过期/释放时必须无条件请求 200；② 每轮前距上次校验 >60s 发批量版本探测（§4.9），变化则重拉；③ SSE 失效推送是 P1 优化 |
| 缓存策略 | 人设正文**只放内存**（TTL 同上），永不落盘；schema 落盘但每次安装/校验时以云端为准刷新；ETag/`definition_version` 双保险 |
| 拉取失败 | **明确报错不降级**：`EXPERT_SYNC_FAILED`（区分网络失败/鉴权失败/不存在/版本冲突），会话不启动该专家；与「离线不执行」一致（REQ-QUALITY-03）。禁止使用过期人设静默继续 |

收到 304 但内存正文缺失时，必须去掉条件头无条件重取一次；仍未取得 200 正文或请求失败则 `EXPERT_SYNC_FAILED`，不能拿 schema/hash 编造正文。验收覆盖首次启动仅磁盘 hash、TTL 释放、304 后内存丢失、无条件重取失败；扫描确认正文不落盘。展示字段实际存于 §2.7.2 `business_expert_install.name/icon_url/summary`，其余 JSON 对应 `*_json` 列，不依赖未登记的缓存表。

## 4.4 云端定义变更的对账

| 变更 | 本地行为 | 生效时机 |
|---|---|---|
| 人设改版（definition_version ↑） | 会话内提示「专家定义已更新」+ 桌面通知 | **下一轮生效**（在途回复不中断） |
| 绑定新增（新 skill/connector） | 检测未安装 → **市场能力自动补装**（默认开，可在设置关闭；关闭或自定义能力则提示手动安装）；补装完成前该能力调用按「未安装」拒绝（REQ-CAPABILITY-05） | 补装完成后的下一轮 |
| 绑定移除 | 本地对应能力**不自动卸载**（可能被其他专家/插件共享），仅从该专家装配清单移除 | 下一轮 |
| 授权要求新增 | 进入待授权状态并引导（§4.6） | 授权完成即生效 |
| 专家下架 | 云端标记下架 → 本地提示；已安装者可继续使用当前版本（无新更新）；purge 引导 | 提示即达 |

## 4.5 专家团

- **成员展开**：team_summary 中成员 expert_id 列表 → 逐个解析其 bindings；**绑定去重**：跨成员同 capability_id 取并集，版本区间取交集与云端指定版本策略（云端下发即已去重的规范清单，本地不再二次合并）。
- **Leader 来源**：**发起会话的主 Agent 担任 Leader**（glossary.md）；平台提供预置**委派档案**（delegation_profile：委派策略提示词；旧方案「内置委派角色」的归宿，旧词归一关系见 glossary.md A.4），安装专家团时默认装配、用户可关闭。不再存在独立的内置委派角色 Agent。
- 运行时需求：委派事件含成员标识与任务摘要；成员能力边界独立（越权拒并留痕）；成员独立上下文并行不串（负例）；Leader 只读成员汇报（结论/证据/未决固定结构）；任一成员失败不阻断他人、Leader 可重派或降级；全链路按 `reply_id` 归因，任务面板可查每个子任务状态/耗时/消耗积分；每轮预检兜底（团队预算 P2）。
- **子 Agent 与成员的区分**：同属官方团队机制，来源不同——`AgentCreate` 在会话内动态创建子 Agent（随团队删除而销毁），`AgentInvite` 邀请已启用专家的运行实例作为成员。两者产生的非 Leader 会话口径一致（§8.18）。
- **子 Agent 模板注册**（官方 `SubAgentTemplate`，经 `create_app(custom_subagent_templates=…)` 传入；未注册自定义模板时官方 `AgentCreate` 不向模型暴露 `subagent_type` 枚举）：

| `type` | 定位 | 权限上下文 | 继承开关 | 系统提示词要点 |
|---|---|---|---|---|
| `Explore` | 只读调研 | 官方 `PermissionMode.EXPLORE`（修改类操作一律拒绝，且该模式不查 allow 规则） | `override_leader_mode=true`、`extend_leader_permission_rules=false`、`extend_leader_working_directories=true` | 只读检索与汇总，不写文件、不改环境；完成后经 `TeamSay` 汇报结论与证据位置 |
| `GeneralPurpose` | 通用全能力 | 官方默认权限上下文 | `override_leader_mode=false`、`extend_leader_permission_rules=true`、`extend_leader_working_directories=true`（等同官方默认模板） | 按委派任务执行；完成后必须经 `TeamSay` 汇报 |
| `default` | `GeneralPurpose` 的别名 | 同 `GeneralPurpose` | 同 `GeneralPurpose` | 描述写明「等同 GeneralPurpose，未指定类型时使用」 |

  - 提示词模板只用官方占位符 `{team_name}`、`{team_description}`、`{member_name}`、`{member_description}`、`{leader_name}`；不预置 `tasks_context`，不为子 Agent 单独指定模型（子 Agent 继承 Leader 会话模型配置）。
  - `Explore` 的只读保证由官方 `EXPLORE` 模式提供，不叠加自研判定；UWork 空间读黑名单与 ask 规则仍按 §8.4/§8.5 每轮注入并优先生效。

## 4.6 授权检测（与 本文 §3 共用逻辑）

```
安装/变更时：扫描 authorization_requirements
  → 每项生成授权状态：missing（无凭证）/ configured（钥匙串有 key_ref 且校验通过）/ invalid（凭证过期、失效或校验失败）
  → missing/invalid → 安装完成即引导授权（界面步骤条）
用户跳过授权：专家照常安装与启用（status 不阻塞）
  → 会话中调用该连接器/插件：明确报错 CONNECTOR_AUTHORIZATION_MISSING（不静默降级、不跳过）
  → 专家详情与选择器标「缺授权」徽标
```

## 4.7 卸载与共享能力保留

默认卸载=将 `business_expert_install.status` 置 `disabled`，保留展示 schema/绑定与会话，立即释放内存正文并撤销装配；不删除安装记录。只有用户二次确认 purge 才删除该记录及相应官方 AgentRecord（经官方 API），释放其引用；历史会话按明确删除选项处理。绑定能力一律保留，孤儿仍需用户主动确认清理（§3.9）。

## 4.8 基线 `07` 逐项判定与资产保护边界（诚实披露）

| 基线项 | 判定 | 说明 |
|---|---|---|
| zip 制品规范（专家分发） | **废止** | 专家定义走 API；**插件制品 zip 规范保留**（§3.3，仅插件/技能/连接器市场分发用） |
| 加密载荷（XChaCha20 分块、密文条目） | **废止** | 无本地制品即无加密对象；人设不落盘优于加密落盘 |
| 设备绑定许可（license/wrappedKey/X25519 设备密钥对） | **废止** | 资格与授权由云端账号+组织策略承载；API 鉴权（会话令牌）+ 频控替代 |
| 本地人设加密卷表（旧方案遗留表名，不沿用） | **废止**（随制品加密模型一并作废） | 人设内存态 |
| 许可水印（canary 注入） | **可选保留 → P2** | 新模型下可改为 API 响应级水印，非 MVP |
| 打包/验签流水线（专家部分） | **废止**；插件上架流水线保留 | 管理端能力审核保留用于插件/技能/连接器 |
| 历史基线 `07` 的防提取天花板清单 | **保留口径、更新事实** | 见下 |
| 专家团运行时 TR-1~8 | 保留（P1） | §4.5 |

**新模型下资产保护的边界（对外文案口径）**：
> 「专家的人设与指令存储在云端并在会话中实时下发，**不在本地磁盘留存**；本地仅保存名称、图标、绑定关系等基本信息。由于专家需在会话中运行，具备技术能力的用户仍可能从本机进程内存或模型请求中截获其内容，平台不对此做不可提取承诺。对商业价值最高的逻辑，建议以云端服务（工具/API）方式提供。」

禁止表述：「绝对安全」「无法提取」「加密不可破解」。防提取天花板的「防不了」清单（进程内存 dump、请求体截获、对话诱导复述、截屏）继续有效并写入帮助文档。

## 4.9 API 契约

| 方法 | 路径 | 请求/响应要点 |
|---|---|---|
| GET | `/api/v1/experts` | 市场列表（元数据分页，鉴权可选） |
| GET | `/api/v1/experts/{id}/schema` | 基本 schema（§4.2 字段；可缓存，带 `definition_version`） |
| GET | `/api/v1/experts/{id}/detail` | schema + 人设正文 + 委派规则正文；**必须鉴权**（会话令牌）+ `Cache-Control: no-store` + 频控（单账号 60 次/分钟【示例】）；支持 `If-None-Match` |
| GET | `/api/v1/experts/{id}/bindings` | 规范化绑定清单（已去重，含兼容区间与补装提示标记） |
| POST | `/api/v1/experts/version-check` | 批量：`[{expert_id, definition_version}]` → `[{expert_id, changed, latest_version}]`（轮前轻校验用，廉价） |
| POST/GET/PUT | `/api/v1/admin/experts`（建草稿/列表）、`GET /api/v1/admin/experts/{id}`（**管理面详情，2026-11-20 底座整改 T01 登记**：完整定义含人设/绑定/团队配置正文与版本历史摘要，operator 鉴权＋`Cache-Control: no-store`；console 编辑目标 ID 来自该读取，列表保持摘要职责——F36）、`PUT /api/v1/admin/experts/{id}/definitions`（新 definition_version 草稿）、`POST /api/v1/admin/experts/{id}/versions/{v}/publish`、`POST /api/v1/admin/experts/{id}/retire`、（旧定义转换导入 `POST /api/v1/admin/experts/import-preview` / `import` 已于 2026-12 基础设置轮整链退役，US-PLT-13/14；正常专家创建与版本发布端点不变） | 管理面（operator 鉴权＋写审计；2026-11-20 阶段 3 Q-1 裁定登记）。retire=下架：列表不可见、已安装者无新更新（§4.4 表）；同 definition_version 重复发布拒绝（`uq_expert_version` 版本不可变）；导入预览分别返回展示摘要与完整转换定义，确认导入使用完整定义，不从摘要回造原文（2026-11-20 底座整改 T01 登记） |

错误码：`EXPERT_SYNC_FAILED`（网络/服务不可用，附原因分类）、`EXPERT_NOT_FOUND`、`EXPERT_NOT_PURCHASEABLE`（套餐/策略外）、`EXPERT_DEFINITION_CONFLICT`（本地版本高于云端，服务端数据异常）、`EXPERT_RATE_LIMITED`（detail 频控超限；2026-11-20 阶段 3 裁定登记）。响应不含评估集与运营元数据。资产分层口径：制品签名私钥、渠道密钥、评估集与基准答案、内部风控规则与水印映射=**A 级（留云端永不下发）**；许可签发体系已废止，不作为现行密钥类型。公开平台价按 §5.7 下发，不属 A 类内部机密（供应商原价为内部成本，不下发）；人设正文仅经鉴权接口内存态下发；manifest/图标/许可文本可明文下发。

**EXPERT_NOT_PURCHASEABLE 契约位（2026-11-20 阶段 3 Q-11 裁定登记）**：MVP 已发布专家对登录账号均可用（无套餐门控面），该码保留契约位、不在本阶段实现判定；US-PLT-04 对应 GWT 以「未发布→`EXPERT_NOT_FOUND`」负例替代验证；后续引入门控时再落判定源（专家↔套餐/策略关联数据模型与专家自由定价均为 P2 演进位）。

**内核本地端点（专家域；2026-11-23 阶段 5 Q-2 裁定登记——D-3 闭环；命名空间与登记格式见 §3.18 引言）**：

| 方法 | 路径 | 语义 |
|---|---|---|
| GET | `/v1/experts` | 本地安装清单（`business_expert_install` 视图：id/definition_version/授权三态） |
| POST | `/v1/experts/{id}/install` | 安装：拉取 detail（内存正文，§4.3）→schema+绑定落 `business_expert_install`→绑定补装（复用 §3.3 安装器）→授权三态检测（§4.6） |
| POST | `/v1/experts/{id}/uninstall` · `/purge` | 卸载（§4.7：disabled 留 schema/绑定）/purge 二次确认后删记录（界面确认，内核校验） |
| POST | `/v1/experts/version-check` | 批量轻校验（>60s 窗口）：读本地安装版本比对云端 `POST /api/v1/experts/version-check`，返回变更清单（§4.4 对账） |

## 4.10 场景期望结果表（六场景）

| # | 场景 | 期望结果 |
|---|---|---|
| SCENARIO-01 | 首次安装专家 E（绑定 s1、c1、插件 P1） | schema+绑定落本地；s1/c1/P1 按 §3.3 装（未装补装/已装跳过）；c1 需 OAuth → 安装完成进入授权引导；安装记录 `installed` |
| SCENARIO-02 | 云端改人设（definition_version ↑） | 会话内提示+桌面通知；下一轮装配拉取新 detail；本地磁盘无人设文件（断言） |
| SCENARIO-03 | 云端新增绑定 s2 | 检测未装 → 自动补装（市场能力，默认开）；补装完成前调用 s2 返回 `CAPABILITY_NOT_INSTALLED`；完成后下一轮可用 |
| SCENARIO-04 | 需授权连接器 c1 未授权即会话 | 专家可选、会话可开；调用 c1 报 `CONNECTOR_AUTHORIZATION_MISSING`；界面「缺授权」徽标；补授权后当轮即恢复 |
| SCENARIO-05 | 断网时启动专家会话 | detail 拉取失败 → `EXPERT_SYNC_FAILED` 明确报错，会话不启动；不使用过期缓存人设 |
| SCENARIO-06 | 卸载专家 E | 安装记录 disabled、schema/绑定保留、内存释放；s1/c1/P1 保留；purge 二次确认后才删记录并释放引用 |

## 4.11 验收判据（对应 REQ-EXPERT）

| 需求 | 判据 |
|---|---|
| REQ-EXPERT-01 | SCENARIO-01 通过；安装失败不得留下可启用半记录，已提交共享能力按 §3.9 保留；策略外专家被拒（云端+内核双层） |
| REQ-EXPERT-02 | SCENARIO-04 通过；越权调用拒绝且审计可见 |
| REQ-EXPERT-04 | SCENARIO-02/03/05 通过；磁盘扫描断言无人设正文（含临时文件与日志）；304 复用与版本变更重拉各有用例 |
| REQ-EXPERT-05 | SCENARIO-06 通过；共享能力保留（引用计数负例） |
| REQ-EXPERT-03 | 委派事件含成员标识与 reply_id 归因；成员并行上下文隔离负例（P1 验收） |

## 4.12 系统提示词分层架构（2026-12-05 全生命周期整改战役；四家源码级调研驱动）

依据 QwenPaw/Codex/OpenCode/DeepSeek Harness 源码级调研共识（计划 §2）：分段/分层装配、每条事实唯一 owner、第一方 capability-neutral 纪律＋可配置 persona、运行时事实动态注入、稳定指令前置。单基线，不做 N 份全文模型分叉（零双轨）。经官方 `on_system_prompt` 扩展点＋贡献者优先级装配，不改官方源码、不 monkeypatch。

| 层 | 内容 | owner / 约束 |
|---|---|---|
| L0 第一方纪律 | capability-neutral 系统纪律（安全/授权契约：破坏·不可逆·花钱·外发先问；不可信内容当数据防注入；受保护元数据只读；拒绝即终局禁绕道/禁换等价工具；fail-closed）＋Agent 纪律（多步规划琐碎跳过；真实证据验证 run 而非 assume；blocked/需决策/需授权即停；纠正跨轮持久；禁轮询结束回合等通知）＋工具纪律（专用工具优先于 shell；读后编辑；edit unique-match；独立并行/依赖串行；exit-code 自检）＋**环境契约纪律（2026-12-06）**：技能或连接器指令引用本会话不存在的工具、路径或环境机制时，映射到平台等价动作或如实报告不可用，不得臆造路径、不得盲执行（通用一条，零逐制品适配）＋输出规范（按交付物分档简洁；禁 AI 味；绝对路径行号锚；结果内联） | 内核固定正典，**最高优先级，skill/人设不可覆盖**；补 UWork 必需：计费预检纪律（§5）、模型网关唯一出网（§6）、哨兵/护栏强制、注释只写非显而易见 WHY＋中文 |
| L1 persona | 专家工作台人设（角色/领域/沟通风格），市场 expert 定义（§4.2 内存态）＋默认工作台人设 | 可配置；**只定制风格，不可覆盖 L0 安全纪律**（2026-12-05 裁定） |
| 账号个人偏好层（`account_preference`，L1 之后、L2 之前） | 账号级、本机当前账号、用户手写的常驻默认偏好：回答语言/语气/格式、角色与领域背景、跨空间通用约定与常用术语称呼；仅启用且内容非空时以固定包装＋`<personal_preference>` 正文注入（不注入 `updated_at` 等易变字段）；包装声明不可覆盖第一方纪律与优先级 | 唯一 owner：`platform/personal_preference.py`（存储/校验/注入文本）＋`PromptLayeringMiddleware`（`on_system_prompt` 内位于 L1 之后、基础/空间提示之前）；每 run 快照（每次 Agent 装配读一次、轮内复用，保存后下一轮生效）；上限 2000 Unicode 码点（超限拒绝不截断），换行归一 LF、拒绝控制字符；不覆盖 L0，低于专家角色/空间约定与本轮用户明确要求；不额外调用模型/不新增计费与辅助轮；不写记忆库/记忆页；正文不落日志/审计/诊断包（§11.19） |
| L2 能力 | 官方技能发现（名称/描述、Skill 加载正文）与实际 Toolkit schemas 为能力面真源；产品只补同一有效集的显示名/类型及插件组件关系，不重造独立发现清单。默认能力与显式引用分别核证，缺凭证/未就绪不可宣称可调用；工具纪律只针对已装配工具。AskUser 每题须由 LLM 明示唯一推荐项，沿用官方置首＋标签后缀约定；这条产品要求只在此层一个贡献者表达 | 能力装配层（§3.19），不得覆盖 L0；具体工具名/schema 由官方定义，不手写第二份 |
| L3 运行时上下文 | 权限档/可写根/计费态（**当前时间、时区与所在地归官方运行时注入单源，2026-12-25 起本层不再写时间行**；cwd 事实归工作区 instructions 单源，§8.3；2026-12-06 删 L3「产物工作目录」行与 execution_root 传参，禁重复） | 独立 user-role 快照，**不进缓存系统头**；动态注入不写死 |

- **唯一 owner 与防漂移**：每条事实单一 owner；稳定指令（L0/L1）前置利 KV-cache，易变运行时事实（L3）后置独立序列。账号个人偏好层位于 L1 persona 之后、L2 之前（不改写 L0/L1 正文）；专家人设须在偏好层之前（L1）装配，不得以后置追加中间件倒置优先级。
- **软提示≠硬约束**：危险操作落真实沙箱/审批执行（§8.5/权限域）；模型 Bash 在 macOS 走 seatbelt 文件系统沙箱，沙箱探针不可用或非 macOS 按 ADR-048 回落裸机并披露（不拦死），特权动作仍由官方 `PermissionEngine` 审批兜底；提示词文案与执行门一致。
- **隐私**：提示词不含会话正文/凭据；人设内存态不落盘（§4.2）；账号个人偏好正文不落运行日志、访问日志、审计事件、诊断事件与诊断包，读取/保存/注入失败只记错误分类（零正文，§11.19）。
- 验收：分层可核验（L0 不被 skill/人设覆盖断言）；未装工具不注入其纪律；拒绝后不绕道；不可信文档内容不被当指令；环境契约条在场（L0）；产物 cwd 单源在工作区 instructions、L3 无 cwd 重复、合成提示单 workspace 块（§8.3）。**能力自述验收**：回答能对照真实官方技能发现、Toolkit schemas 与插件组件映射；停用/未安装不被宣称可用，显式引用 monitor 为空不等于默认装配为空。首次错名须追调用前提示、技能正文/嵌套指引、请求 schemas 与网关出入：证据定位污染时修唯一源头；未定位不叠加错名禁词补丁、不加兼容别名、不以隐藏/自动重试达标。
- **环境事实（2026-12-25，ADR-041）**：当前时间、时区与所在地由官方 `InjectionConfig` 承载（`timezone` 取主进程推送的 IANA 时区；所在地经 `extra_fields` 随注入挂载，官方模板声明后注入覆盖先注入）。时区未知时整体停用官方运行时注入（`inject_runtime_state=false`），不得回落官方默认 UTC。所在地取数＝云端 `GET /api/v1/me/environment`（§7.8），内核按 30 分钟 TTL 在本轮装配前刷新；取数失败、非 200 或不可解析即不注入该字段，不写「未知」占位、不保留陈旧值、不编造。所在地与 IP 不落运行日志、访问日志与审计事件。调用方为回环地址（同机开发/单机部署）时，云端以自身公网出口 IP（外部回显、缓存 30 分钟、取不到即空）作为同机的公网地址解析（ADR-043）；非回环私网地址仍不注入。
- **账号个人偏好层（2026-12-26，US-CLI-210；单一登记见 §11.19）**：账号级、本机当前账号、用户手写、默认常驻的显式偏好层，独立于记忆与云同步。注入点＝官方 `on_system_prompt`，由 `PromptLayeringMiddleware` 在 L1 persona 之后、基础/空间提示与 L2 之前输出固定包装＋`<personal_preference>` 正文；禁用、空串或全空白不输出偏好段。每 run 快照＝`build_prompt_layering_factory(preference_of=...)` 在每次 Agent 装配调用一次并把结果传入中间件，同轮多次模型调用复用；保存后下一轮生效；读取/解析失败返回 `None` 并仅记零正文告警，不阻断对话、不注入半截内容。覆盖范围＝默认对话、自定义工作空间、组织空间（所有空间统一注入，不按 `owner_type` 过滤）、专家会话与团队子 Agent/worker（同一装配路径）；**不注入**辅助轮（ReMe 整理/索引、知识库摘要/简介等）与 ReMe 记忆检索/写入。优先级（高→低）＝L0 第一方纪律/安全与平台约束（不可覆盖）> 本轮用户明确要求（仅风格/格式且不越 L0）> 专家角色/空间约定（AGENTS.md）> 账号个人偏好 > 默认工作台人设的通用默认；记忆检索命中仅作参考信息、不是指令。边界＝软提示不替代官方 PermissionEngine 与产品策略，偏好不得写入 L0 或工具纪律段，不写会话历史与记忆库/记忆页；功能自身零模型调用、零云端请求、零辅助轮、零独立计费，注入文本随正常对话输入经模型网关传所选模型并按既有口径计 token（与系统提示、AGENTS.md 同口径，不宣称零 token 成本）；存储损坏/超限 fail-safe 跳过本段，日志零正文。
- **账号个人偏好层验收**：偏好段位于 L1 persona 之后、基础/空间提示与 L2 之前且不覆盖 L0；无内容/空白/禁用不输出偏好段、无空标题；工厂每 run 读取一次快照、保存后下一轮生效且轮内稳定；默认对话、自定义空间、组织空间、专家与团队 worker 注入覆盖，辅助轮不注入；不写记忆库/记忆页、不进入 ReMe 写回/整理/检索；损坏或超限 fail-safe 跳过且日志零正文；读取/保存/注入无额外模型调用、云端请求、辅助轮与独立计费；优先级（L0 > 本轮明确要求 > 专家/空间约定 > 个人偏好 > 默认人设；记忆命中仅参考）在包装声明与测试中可核验。

---

