# 客户端需求·插件标准化容器与组件治理（US-CLI-216~219）

> 自 2026-12-28 插件标准化重构（S1 地基）增补，无源 REQ 映射（关联 REQ-CAPABILITY-06/07）；端概述、旅程与覆盖率索引见 [README.md](README.md)｜术语见 [glossary.md](../glossary.md)｜设计真源见 [capability.md](../../design/software-design/capability.md) §3.20/§3.3.2/§3.9/§3.12.3。

#### US-CLI-216 标准容器插件安装与共享提取
- **故事**：作为用户，我希望插件按 Agent Plugins 1.1.0 标准自包含容器安装，技能/连接器组件被共享提取为可独立治理的能力，不再维护符号链接映射，以便插件体系可移植、可共享且无链接副作用。
- **优先级 / 交付范围**：P0 · MVP 必须（GA 前）
- **关联**：REQ-CAPABILITY-07；软件设计 §3.20.1、§3.2.3、§3.3.2、§3.4、§3.6、§3.13（SCENARIO-01~03/07）；术语表「标准容器」「共享提取」「原子工具箱」
- **验收标准**：
  - Given 标准插件制品（`capability.json` 治理权威＋`plugin.json` 1.1.0 闭包＋`skills/<name>/SKILL.md`＋`mcp.json`），When 安装，Then 校验签名与三防后：技能/连接器组件按固定位共享提取入 `capabilities/skills|connectors/<确定性短 ID>/`（来源=plugin_component，原由插件 X 补装），插件本体入 `plugins/<plugin_id>/`；插件目录**不存在** `links/` 目录或任何符号链接。
  - Given 标准 `skills/<name>` 与 `mcp.json` server 无短 ID，When 提取，Then 按确定性映射铸造 `capability_id`（`base32(sha256("uwork:plugin-component:{kind}:{name}"))[:12]`，`^[a-z2-7]{12}$`），同名同类型跨插件映射稳定；内容身份＝确定性组件归档 `archive_sha256`。
  - Given 插件清单未知顶层字段，When 解析，Then 报告忽略非致命；Given 缺 `$schema`、`name` 非法、技能 `name` 与目录不同名或缺 description、`mcp.json` server 缺显式 `type`，When 解析或安装，Then 拒 `CAPABILITY_MANIFEST_INVALID` 且插件本体提交前零残留。
  - Given 清单重复安装同版本，When 再装，Then 幂等返回已安装、组件全部 skipped、引用边不重复写。
  - Given 另一插件含同名同类型且版本满足 `compat_range` 的组件，When 安装，Then 跳过重复提取，仅向既有组件行追加该插件引用边 `{kind:plugin, ref_id, account_id, compat_range}`。
  - Given `mcp.json` 的 `env`/`headers`，When 归一化为连接器组件，Then 只保留键名为凭证键引用（`key_ref`）与元数据，**不复制值**（零凭证明文）；`streamable-http`/`sse` 显式保留 `transport` 声明。
- **异常与边界**：旧式非标准组合包（无 `$schema` 的 `plugin.json`）不再兼容，拒 `CAPABILITY_MANIFEST_INVALID`（产品未发布，clean break）；hooks/命令/子代理/CLI 组件（`com.uwork/`）随插件本体保留不提取（S2 运行时）。
- **分场景表**：

| 场景类型 | 场景 | 前置条件 | 操作 | 预期结果 |
|---|---|---|---|---|
| 正常 | 首装标准插件 | 组件未装 | 安装 | 共享提取入固定目录；无 links/；引用边含 account_id |
| 正常 | 重复安装同版本 | 已安装 | 再装 | 幂等；组件 skipped；引用边不重复 |
| 正常 | 共享组件复用 | 另一插件同组件兼容 | 安装 | 跳过提取；追加引用边 |
| 异常 | 非法标准清单 | 缺 $schema/name 非法/技能名不符 | 安装 | `CAPABILITY_MANIFEST_INVALID`，本体零落盘 |
| 边界 | 未知顶层字段 | 标准外字段 | 解析 | 忽略非致命（安装继续） |

#### US-CLI-217 插件组件版本约束与显式冲突态
- **故事**：作为用户，我希望插件对共享组件的版本约束被保留并在冲突时显式呈现，不被静默跳过或覆盖，以便依赖关系可预期。
- **优先级 / 交付范围**：P0 · MVP 必须（GA 前）
- **关联**：REQ-CAPABILITY-07；软件设计 §3.8、§3.20.1、§3.19.3、§3.13（SCENARIO-04）；裁定 DEC-1（2026-12-28 保留版本约束）
- **验收标准**：
  - Given 标准插件的组件未显式声明区间，When 提取登记，Then 组件 `version` 取插件治理版本、`compat_range` 默认精确 pin 该版本；Given `extensions.com.uwork.component_compat` 声明 `"kind:name" → 区间`，Then 以该区间为约束。
  - Given 本机共享组件已装版本不满足插件声明的 `compat_range`（如已装 3.0、要求 `>=1.0 <2.0`），When 安装，Then 不降级不覆盖、不写引用边，插件安装记录 `conflict` 落该组件冲突并继续安装；Given 解析装配，Then 插件 `selectable=False` 且不可用原因为组件缺失、停用、未授权或版本冲突（显式冲突态）。
  - Given 专家绑定以 `compat_range` 定版，When 保留版本约束，Then 专家定版语义不被插件重构破坏。
- **分场景表**：

| 场景类型 | 场景 | 前置条件 | 操作 | 预期结果 |
|---|---|---|---|---|
| 正常 | 版本满足 | 已装 1.0.0，要求 >=1.0 | 安装/解析 | 跳过提取；可装配 |
| 异常 | 版本冲突 | 已装 3.0.0，要求 >=1.0 <2.0 | 安装/解析 | 不覆盖；conflict 记录；selectable=False |
| 边界 | 精确 pin 默认 | 未声明扩展区间 | 安装 | compat_range=组件版本 |

#### US-CLI-218 所有权闭环：卸载去向、孤儿清理、引用边对账与回滚
- **故事**：作为用户，我希望卸载插件时看清组件去向、可按确认清理孤儿组件，安装半写态能自动对账，并且自定义能力可回滚到历史版本，以便能力生命周期可预期且不丢不误删。
- **优先级 / 交付范围**：P0 · MVP 必须（GA 前）
- **关联**：REQ-CAPABILITY-07/06；软件设计 §3.9、§3.7、§3.12.3、§3.18；裁定 DEC-3（2026-12-28）
- **验收标准**：
  - Given 安装插件后卸载，When 卸载完成，Then 仅删 `plugins/<plugin_id>/`，按 `account_id` 释放组件引用边，返回 `kept_components`（仍有其他引用或独立启用）与 `orphaned_components`（无剩余引用成孤儿）；固定目录组件实体保留，提取组件状态行保留；已改写 `origin_ref` 为「独立安装 · 原由插件 X 补装」。
  - Given 插件绑定组件状态行（`plugin:<plugin_id>:<component_path>`，S2 写入），When 卸载插件，Then 清理该前缀状态行，不影响提取组件状态行。
  - Given 孤儿组件，When 查询清理入口，Then `GET /v1/capabilities/orphans` 只读列出清单与磁盘占用，不自动删除；`POST /v1/capabilities/cleanup-orphans` 未确认拒 `CAPABILITY_CONFIRM_REQUIRED`，确认后重扫并逐项卸载删除，非孤儿拒。
  - Given 插件本体已提交但组件引用边未登记（半写态），When 启动/安装前对账，Then 按标准容器清单幂等重派生引用边（含 account_id），不静默丢所有权。
  - Given 自定义能力存在 `.uwork-versions/` 历史版本，When `POST /v1/capabilities/{id}/rollback` 提交版本号，Then 以旧版内容产生新版本号并生效；缺失版本拒 `CAPABILITY_CUSTOM_INVALID`，未安装拒 `CAPABILITY_NOT_INSTALLED`。
- **分场景表**：

| 场景类型 | 场景 | 前置条件 | 操作 | 预期结果 |
|---|---|---|---|---|
| 正常 | 卸载插件 | 组件由其提取 | 卸载 | 释放引用边；返回 kept/orphaned；组件保留 |
| 正常 | 孤儿清理 | 存在孤儿 | 确认清理 | 清单→确认→删除；非孤儿拒 |
| 边界 | 半写态对账 | 本体在、边缺失 | 对账 | 重派生引用边（幂等） |
| 正常 | 版本回滚 | 有历史版本 | 回滚端点 | 产生新版本号，内容为旧版 |

#### US-CLI-219 组织空间能力启用/装配门（OQ-09 反转）
- **故事**：作为个人用户或组织成员，我希望个人创建能力不再受组织禁用开关限制，同时组织空间启用/装配仍须通过组织批准，以便个人面自由与组织治理边界都成立。
- **优先级 / 交付范围**：P0 · MVP 必须（GA 前）
- **关联**：REQ-CAPABILITY-06/07；设计 §3.11、§3.12.3、§3.18；裁定 DEC-4（2026-12-28 翻 OQ-09）；替代旧 OQ-09「治理类策略作用成员账号全域」口径
- **验收标准**：
  - Given 组织策略 `custom_capability_disabled=1`，When 个人发起自定义创建（表单/导入）或启用/装配，Then 不被组织禁用拒绝（个人创建自由，内核 `create_custom` 不再校验组织策略）。
  - Given 启用请求带组织空间上下文（`space_id` 归属 `owner_type=organization` 且组织 active 且与空间归属一致），When 启用策略外或禁用类型能力，Then 拒 `CAPABILITY_POLICY_DENIED`（策略读取失败同样 fail-closed 拒、不写状态行）；个人空间或未带空间上下文不校验治理类组织策略。
  - Given 引用目录查询带组织空间 `space_id` 或组织空间会话轮次装配，When 能力未获组织批准（`allowed_capability_ids` 白名单外或 `custom_capability_disabled` 下的自定义能力及其提取组件），Then 候选不返回/不可选，显式引用拒 `CAPABILITY_POLICY_DENIED`，堵住「个人创建→组织启用/装配」绕过。
  - Given 空间归属判定，When 系统解析组织空间上下文，Then 以空间域 `business_space.owner_type/owner_id` 为唯一真源，不信任调用方自报归属。
- **界面与交互要点**：不新增白名单管理 UI；组织策略页面既有策略继续有效，界面只展示策略结论。
- **分场景表**：

| 场景类型 | 场景 | 前置条件 | 操作 | 预期结果 |
|---|---|---|---|---|
| 正常 | 个人创建自由 | 组织禁用自定义 | 个人创建/启用 | 不被拒 |
| 异常 | 组织空间启用策略外 | 组织 active＋白名单外 | 带组织空间上下文启用 | `CAPABILITY_POLICY_DENIED`，不落状态行 |
| 异常 | 个人创建→组织装配 | 组织禁用自定义，插件由个人创建 | 组织空间引用/装配 | 未批准不可选/显式引用拒 |
| 边界 | 个人空间装配 | 白名单外能力 | 个人空间引用 | 不受治理类组织策略约束 |
