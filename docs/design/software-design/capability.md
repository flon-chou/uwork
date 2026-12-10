# 3. 能力安装与自定义能力

> 元信息：角色=域设计·能力安装面｜状态=基线 v3（2026-11-30 统一能力包、第三方来源与连接器凭证授权）｜更新=2026-11-30
> 上游：design README §2（REQ-CAPABILITY↔US 索引）、§1.3（目录位置唯一权威）、§2.3（ID 规范）｜关联：§4.3（专家绑定安装共用本流程）
> 本文件是「技能/连接器/插件如何装入本地固定目录并由 Agent 读取」的唯一设计落点。

---

## 3.1 固定目录与目录名

### 3.1.1 六个固定目录（位置唯一权威在 §1.3）

| 层级 | 目录 | 内容 |
|---|---|---|
| 设备级 | `<data_root>/capabilities/skills/<capability_id>/` | 市场与组织分发的技能（多账号共享、按 ID 去重） |
| 设备级 | `<data_root>/capabilities/connectors/<capability_id>/` | 市场与组织分发的连接器 |
| 设备级 | `<data_root>/capabilities/plugins/<plugin_id>/` | 插件本体（含自身资源与入口） |
| 账号级 | `<data_root>/accounts/<account_key>/capabilities/skills/<capability_id>/` | 自定义技能（私有） |
| 账号级 | `<data_root>/accounts/<account_key>/capabilities/connectors/<capability_id>/` | 自定义连接器 |
| 账号级 | `<data_root>/accounts/<account_key>/capabilities/plugins/<plugin_id>/` | 自定义插件 |

- **目录名 = 能力 ID（`capability_id`）**，即 `short_id`（12 字符纯随机小写 base32，`^[a-z2-7]{12}$`，见 §2.3）——大小写不敏感文件系统（Windows/macOS 默认）上安全，URL 安全；人可读名称用 `display_name` 字段。
- 设备级与账号级目录同名不冲突（路径不同）；装配顺序设备级在前（同 ID 时以安装记录判定归属，见 §3.9）。

### 3.1.2 为什么双层

- 市场与组织分发能力可复用（同机多账号不重复下载），且组织策略要求企业能力实体在设备层统一管理。
- 自定义能力可能含私有内容（人设、脚本、数据），必须账号级隔离——同机其他账号不可读。

## 3.2 Agent 如何读取（官方机制实证 + 唯一适配模块）

### 3.2.1 技能：官方 `skill_paths`【实证】

`LocalWorkspaceManager(basedir, isolation, default_mcps, skill_paths, ttl)` 的 `skill_paths` 参数即官方「技能固定目录」机制：构造时把列表内目录的技能种子拷入工作区 `skills/.seed`，Agent 首次技能调用经分区装载整拷到 `skills/{agent_id}`（AgentScope 2.0.9：`app/workspace_manager/_local_workspace_manager.py:24-56`、`workspace/_local_workspace.py:164-281`；技能识别 `SKILL.md` frontmatter，`skill/_local_loader.py:16`）。2.0.12 已复核 `skill_paths`/`default_mcps` 形参面仍在，且官方把 `SKILL.md` 统一按 `utf-8-sig` 读、frontmatter 校验下沉到共享安装器；旧行号不得沿用为 2.0.12 行号（见 [research-kernel-upgrade-2.0.12-2026-11.md](../../reports/research-kernel-upgrade-2.0.12-2026-11.md)）。

**装配输入**：先以本机启停真源（§3.11.1）、物理安装状态、授权状态与组织策略求交集，再按每个合格 `capability_id` 的**具体目录**构造输入。不得只传设备/账号两个全根后声称完成过滤；全根播种会把未启用能力一起复制。每轮使用固定快照，启停/授权撤销后经官方公开装配/移除 API 撤销工作区中既有播种副本与 Agent 副本，再于下一轮重建快照，不能只过滤下次输入而留旧副本可调用。装配输入不得仅内核启动快照（2026-12-02 D11）：安装/启用/停用/卸载须经官方公开 `add_skill`/`remove_skill`/`add_mcp`/移除 MCP 对既有工作区增量维护并兑现「下一轮生效」，启动 `skill_paths` 仅作新工作区播种面。**装配前校验口径（2026-12-08 启停真源改本机后修订）**：启用集由本机安装面派生（`business_capability_state` 只表达停用），「启用未安装」在装配面结构性不存在，故不再设 `build_or_raise` 整轮拒绝；未安装启用改由启停端点以 404 `CAPABILITY_NOT_INSTALLED` 拒（§3.18）。**账号级变更锁（R2 M2）**：账号运行时以单一 `asyncio.Lock` 串行安装/启停/卸载；各变更在锁内复核启用集合与安装实体后再装配，卸载按事前元数据强制撤销，避免「先检查后变更」竞态。

**实现前验证（未核证，不是官方 API 承诺）**：锁定版本的 `skill_paths` 是否支持逐能力目录、公开 API 如何移除已播种/已装载副本、TTL 缓存如何驱逐，必须用双能力负例取证。若公开路径粒度不满足，暂停该装配方案并回评官方支持方式；不虚构函数名、不扫描后私改官方私有存储、不 fork。连接器同样仅按合格能力逐项构造官方配置；撤销权限立即阻止新的工具执行，既有副本的重建不延迟云端守卫。

**`.seed` 播种撤销探针（2026-12-08 登记；实施阶段执行，结论决定停用隔离分支）**：

- **探针对象**：停用某已装配能力后，**旧副本是否仍可发现/可调用**——覆盖真实会话工作区（每会话执行根工作区实例，非仅空 session 管理实例）、已装备分区（default 与各 `agent_id` 分区）、连接器 MCP 缓存与 `default_mcps`/`.mcp` 持久面，以及官方 `.seed` 播种模板（无公开移除面）的复活影响；同时核 `remove_skill`/`remove_mcp` 公开面的实际覆盖范围。
- **方法**（钉版 2.0.12、隔离数据根与账号目录、不触碰用户库）：
  1. 经官方 `LocalWorkspaceManager(skill_paths=[<能力目录>], default_mcps=…)` 建工作区并真实跑通一轮，使技能/连接器完成装备；记录逐分区 `list_skills()` 与 `list_tools()` 基线。
  2. 按产品停用路径只用官方公开面撤销：`remove_skill(name, agent_id=…)` 逐分区；连接器经 `ConnectorRuntime` 移除 MCP（含 `default_mcps` 与 `.mcp`）；管理器 `close`/驱逐缓存。
  3. 复测：①同一会话工作区实例逐分区 `list_skills()`/`list_tools()` 不含该项；②新建工作区实例（含新会话执行根）不复活；③新建分区（`agent_id`）不复活；④重建管理器（等同内核重启）后不复活；⑤真实一轮模型调用的工具 schema 不出现该能力、技能指令不注入（不可发现/不可调用）。
- **判定与两分支**：
  - **残留不可达**（①–⑤全部满足）→ 按现有官方公开面（`remove_skill`/`remove_mcp`＋新轮有效集）实施停用撤销；不改官方源码、不私删官方目录。
  - **残留可达**（任一项仍可发现/可调用，含 `.seed` 无公开移除面导致的复活）→ **停设计门**：不实施绕过、不私删官方目录；在此之前产品不得宣称「停用即不可装配/不可调用」，候选隐藏与新轮不装配仍按本节生效，既有运行副本缺口如实登记。复现材料只留存过程产物，**不向上游（AgentScope）提交 issue**（2026-12-08 用户裁定）。
- 两分支都不得以「先隐藏界面」代替隔离；探针结论与证据随实施报告归档。

**钉版判定（2026-12-09 官方公开面穷举核证，结论＝分支 B「残留可达」，装配侧撤销不实施）**：

技能面穷举（钉版 2.0.12 官方源码逐项核实，非命名推测）：

| 公开面 | 位置 | 真实语义 |
|---|---|---|
| `WorkspaceBase.reset()` | `workspace/_base.py:540` | 基类为**空实现**（docstring 明写「The default implementation is a no-op」） |
| `LocalWorkspace.reset()` | `workspace/_local_workspace.py:430` | 关闭并清空全部 MCP 实例与 `.mcp` 声明，删除 `skills/`（含 `.seed`）整棵树、`sessions/`、`data/`；**不重播种** `skill_paths`；**不清 `is_alive`**（同一实例再 `initialize()` 早退、不重播种）；执行根内其它文件不动 |
| 管理器重建/驱逐 | `app/workspace_manager/_base.py`、`_local_workspace_manager.py` | 公开面只有 `get_workspace`/`close`/`close_all`/`assign_workspace_id`/`bind_storage`（`create_workspace` 已 deprecated）；**无** `rebuild_workspace`/`delete_workspace`/驱逐入口，TTL 淘汰是内部 `_pop_expired` |
| `remove_skill(name, *, agent_id=None)` | `workspace/_local_workspace.py:972` | **只作用于该 agent 分区**：按分区 `.index` 的 agent-facing `skill_name`（可能带 `(n)` 后缀）删目录并更新该分区 `.index`；**不触及 `.seed`**；找不到只记警告。`agent_id=None` 是 default 分区（基类 docstring 的「searches every partition」与实现不符） |
| 种子重建/关闭播种入口 | — | **不存在**。`skill_paths` 只在 `WorkspaceBase.__init__`/`LocalWorkspace.__init__`/`LocalWorkspaceManager.__init__` 构造期给定；`LocalWorkspace.initialize()` 按 SHA-256 增量播种（未调用基类 `_setup_skills`）；全量符号扫描（seed/reseed/rebuild/evict/refresh）无任何相关公开符号；`purge_agent(agent_id)` 只删分区不碰 `.seed`；`_skill_partition` 拒绝以 `.` 开头的 `agent_id`，故无法把 `.seed` 当分区操作 |
| 技能身份去重 | `workspace/_local_workspace.py:389`（`_validate_and_hash_skill`） | 工作区层＝`raw.decode("utf-8-sig")` 后 `sha256(content_str.encode("utf-8")).hexdigest()`，用于播种、`add_skill`、`_reconcile_skills_dir` 去重——**与我方 `references.py` 的 `_skill_md_digest`/`disabled_skill_digests` 逐字节一致**。Toolkit 层另按 `skill.name` 去重（`tool/_toolkit.py:415`，后者覆盖） |

因此公开面上唯一能清掉 `.seed` 的入口只有 `LocalWorkspace.reset()`，而它**不构成安全组合**：

1. **连带删除 offload 面**：官方 `app/_service/_chat.py:1335` 以 `offloader=workspace` 构造 Agent（我方经官方 `create_app` 走同一路径），`offload_context`（`sessions/<sid>/context.jsonl`）、`offload_tool_result`（`sessions/<sid>/tool_result-<id>.txt`）、`offload_data_block`（`data/<sha256>.<ext>`，历史消息以 `workspace://` URL 引用）均活跃。内部状态根按 **agent** 共享（`ExecutionWorkspaceManager` → `basedir/agents/<agent_id>`），reset 会波及该 agent 的**全部会话**。
2. **连带删除 `.mcp`**：该 agent 全部 (agent, session) 连接器声明丢失并回落 `default_mcps`。
3. **时序脆弱**：`_EQUIP_PARTITION_SHIM`（`workspace/_base.py:145`）以「分区目录已存在即视为已装备、种子缺失时只建空目录」为语义；`reset()` 之后、重建之前任何一次 `list_skills`/`add_skill` 都会把分区**永久毒化为空**——被停用技能确实消失，但**有效技能也一并消失**（实测：种子已按有效集重建为 `[.index, probe-skill-b]`，三个分区 `list_skills()` 全为空）。

实测（隔离数据根、只用公开面）：`reset()` → `close()` → 按有效集重建后，default/agent-1/**新分区 agent-2** 均为 `["probe-skill-b"]`，`.seed` 只含 `probe-skill-b`——**探针③④可转绿**；但不 reset 的对照组新分区仍为 `["probe-skill-a","probe-skill-b"]`。转绿的代价即上述三点，故判定为**无安全公开组合**，走分支 B。

**连接器面（2026-12-09 补齐探针，结论与技能面不同）**：连接器**没有**与 `.seed` 等价的模板复活路径——持久面只有 `.mcp` 的逐 (agent_id, session_id) 声明（可枚举、可逐个 `remove_mcp`），`default_mcps` 只在构造期给定。实测：

- 只过滤 `default_mcps` **不够**：已分叉 (agent, session) 的 `.mcp` 声明继续返回被停用连接器（残留可达）。
- **完整公开组合成立**：过滤 `default_mcps` ＋ 对 `.mcp` 每个 (agent, session) 逐个 `remove_mcp` → 未分叉会话、已分叉会话、新会话、重建管理器后均不复活；清空声明且 `default_mcps=[]` 时含全新会话在内零复活。
- `purge_session` 忘掉声明后回落 `default_mcps`：`default_mcps` 已过滤则干净，未过滤即复活。
- **边界**：`remove_mcp` 在管理实例上生效**不跨实例**——共享同一 `.mcp` 的存活会话实例仍按内存 `_mcp_specs` 返回被撤销连接器，直到该实例被驱逐重建（实测：管理实例 `[conn-b]`、存活会话实例仍 `[conn-a, conn-b]`、驱逐重建后 `[conn-b]`）。该窗口由本轮 Toolkit 默认面过滤兜住（§3.19.3），**不是**装配侧撤销。

特征化测试：`tests/capability/test_seed_revocation_probe.py`（技能面含 `reset()` 三项）、`tests/capability/test_mcp_revocation_probe.py`（连接器面五项）。官方若补上 `.seed` 公开移除面，`test_new_partition_revives_from_seed` 会失败，届时按新结论重走设计门。

### 3.2.2 连接器：自研适配模块（唯一、可替换）

官方 MCP 无目录装载机制（`default_mcps` 是 MCPClient 实例列表、`.mcp` 是会话级 JSON 声明）【实证：`workspace/_base.py:932`】。自研**连接器目录适配器**（单一模块 `connector_directory.py`，职责边界：扫描 → 构造 → 注入）：

```
扫描 connectors/ 下每个 <capability_id>/connector.json（清单：MCP 类型 stdio/http、
命令或 URL、启动参数、认证方式 auth_type（none/bearer/custom-header，oauth2 预留）、
所需凭证 key_ref（name→key_ref 映射）与键元数据、权限声明）
  → 构造 StdioMCPConfig / HttpMCPConfig（官方类型）
  → 经 default_mcps（新工作区播种）与 add_mcp（已存在工作区，逐 agent 装配）注入
  → 凭证运行时从 OS 钥匙串取（§3.10），目录内不落任何凭证
```

适配器是**唯一**允许触碰连接器目录结构的模块（对应基线「自研集中在单一可替换模块」要求）；AgentScope 升级只影响此一个文件。

### 3.2.3 插件：入口与资源

插件本体（入口脚本、资源、额外声明）由插件目录自持；其中技能/连接器组件一律按 §3.1.1 装入 skills/connectors 目录后对 Agent 生效（Agent 永远只读三类固定目录，不直接读插件内组件——保证「由 Agent 直接读取」的路径统一）。

## 3.3 安装流程

### 3.3.1 单个技能/连接器（市场或自定义导入）

**能力包唯一契约（2026-11-30）**：zip 根目录必须包含 `capability.json`，不再接受 `manifest.json` 作为第二清单。必填字段为 `capability_id/kind/version/display_name`；可选字段为 `icon_key/source/permissions`、`summary`（**作者声明面**，2026-12-04 D9：市场能力展示以云端 DB 为准，本字段服务 custom/本机能力与离线回退；`capability_id` 须符合 §2.3 短 ID，`version` 须为语义化版本，`kind` 仅允许 `skill/connector/plugin`。入口文件固定为 skill=`SKILL.md`、connector=`connector.json`、plugin=`plugin.json`。服务端上传扫描、第三方转换器与客户端安装器必须校验同一结构；未发布阶段不做双清单兼容。

`source` 仅保存非敏感溯源元数据 `{type,external_id,url,license}`；能力级来源真源仍为 `business_capability.source_*` 列。`icon_key` 只允许本地注册表键，禁远程 URL。`permissions` 沿用能力权限声明，不含凭证值。

**第三方同步资源保留（2026-12-02 D8）**：同步下载上游 zip 后保留 SKILL.md 与包内资源（scripts/references/assets 等，扩展名白名单内）入草稿工作区／组包 extraFiles，与 zip 导入同口径，不再只打包 SKILL.md；上游图标字段（iconUrl/logo_url/FromSiteIcon）另行下载落图标资产注册表（§3.17），不随资源打包、不以远程 URL 入 `icon_key`。

```
同 scope 库事务：取得能力安装互斥，建/关联安装行，先持久化 operation 意图
  → downloading → verifying（签名/摘要/清单/安全扫描）
  → staging（tmp/；zip 深路径/炸弹/符号链接三防，制品含链接必拒）
  → installing（先持久化旧/新摘要、目标/staging/备份路径，再改磁盘）
  → 同卷 rename 切换（更新保留旧版备份；装配暂停切换窗口）
  → SQL 事务写 installed 的版本/目录/archive_sha256 + operation committed
```

初装在意图事务创建 `uninstalled` 占位安装行（不代表可用）；更新期间安装行仍指向旧版，直到切换提交。每次磁盘变更前先落操作阶段；rename 与 SQL **不是同一事务**，靠 §3.7 日志恢复协议收敛。`archive_sha256` 保存压缩制品摘要；解包目录复验使用与该制品绑定的签名清单及逐文件摘要，不能直接用压缩包摘要比较目录字节流。

**首次安装默认启用（2026-12-08 用户裁定：启停真源改为客户端本地，每设备独立）**：市场安装、自定义导入与插件新补装组件共用安装完成编排；实体提交成功后在**本机账号库**写一次启停状态初始化（`business_capability_state`，§2.7.2/§3.11.1），仅当该 `capability_id` 无状态行时写 `enabled=1`，已有行一律不动。安装失败不初始化；组织策略拒绝时保留安装实体并如实标启用未完成，调用仍受启用门约束。启动、重复安装、升级只读既有状态，不把已安装集合写回启用集合；初始化为幂等插入，重放不覆盖明确停用。卸载不删除状态行，重装沿用用户上次显式选择。

**插件父子边界**：本体与各组件在同一本机状态表分别判断；新补装组件首次初始化可启用，已有停用组件不被父项强开。父项 enabled 不等于组件全可用，引用插件逐件核对版本、子项启停与凭证，受限则解释且阻止该显式引用。父项停用不关闭独立启用的共享组件，也不删除实体；通过停用父项不能再引用或宣称整个插件可用。插件安装统一经 `PluginInstaller`（§3.3.2），市场与自定义导入不得分叉。

**错误码登记（内核安装器域，本节；云端能力管理域码见 §3.17，2026-11-23 阶段 5 T-b01 登记）**：`CAPABILITY_ARCHIVE_INVALID`（制品不可解包/损坏/文件不存在）、`CAPABILITY_ARCHIVE_DEEP_PATH`（zip 深路径/绝对路径/路径逃逸）、`CAPABILITY_ARCHIVE_BOMB`（解包总体积/单文件/压缩比/条目数超限的炸弹判定）、`CAPABILITY_DIGEST_MISMATCH`（制品摘要与预期元数据不符）、`CAPABILITY_SIGNATURE_INVALID`（平台/自签签名验证失败）、`CAPABILITY_SAME_VERSION`（同版本重复安装或更新，US-CLI-38 同版本不可覆盖）、`CAPABILITY_OPERATION_IN_PROGRESS`（同能力存在非终态安装操作，互斥用户可见面）、`CAPABILITY_ARCHIVE_LOCATION_INVALID`（安装端点收到的制品路径不在数据根 cache/ 白名单内）、`CAPABILITY_INSTALL_SWITCH_FAILED`（同卷 rename 切换或回退失败，恢复协议接管前不猜测内容）。复用关系：制品含符号链接＝§3.17 `CAPABILITY_SYMLINK_FOUND`；清单缺失/非法＝§3.17 `CAPABILITY_MANIFEST_MISSING`/`CAPABILITY_MANIFEST_INVALID`；未安装＝§4.10 `CAPABILITY_NOT_INSTALLED`；链接创建失败＝§3.5 `CAPABILITY_LINK_FAILED`。内核本地端点按 §3.18 登记消费（安装入口收 `{capability_id, version, archive_path, archive_sha256?, origin?, scope?}`——制品下载由客户端主进程编排入 cache/ 后交内核，属 §3.18 语义的实现分工，非契约分叉）。**签名强制口径（2026-11-23 复审轮 H-2 裁定登记）**：origin=marketplace 的安装必须携带制品 `signature` 且装配已注入平台公钥（env `UWORK_PLATFORM_PUBLIC_KEY`〔Ed25519 公钥 base64〕，主进程启动注入），任一缺失拒 `CAPABILITY_SIGNATURE_REQUIRED`（本节新码；fail-closed 不降级放行）；非市场源（local/custom/migration）不要求签名、按原路径校验。签名覆盖面＝制品 **sha256 摘要字节**（hex→bytes；云端 ArtifactSigner 与内核验签同约定，跨域一致性由两侧测试共锚）。安装入口载荷相应增 `signature?` 字段（marketplace 源必填；客户端下载编排自制品下载响应头 `X-UWork-Signature` 透传）。

### 3.3.2 插件安装（七步）

```
1 校验：平台签名（市场）或自签（自定义导入）+ 清单 schema + 安全扫描
2 解包：临时目录解包，三防校验
3 逐组件检查（插件清单声明的 skills[]、connectors[]）：
    对每个组件 → 查固定目录同 ID：
      · 未安装 → 补装：组件实体装入对应固定目录（新安装记录，来源=「由插件 X 补装」）
      · 已安装且版本兼容（semver 区间满足）→ 跳过
      · 已安装但版本冲突（见 §3.8）→ 保留本地已装，记录冲突，安装继续（不阻断）
4 插件本体 → 原子 rename 到 plugins/<plugin_id>/
5 建立软链接（方向见 §3.4）：插件目录内 links/ 下为每个「已存在的组件实体」建链接
6 写安装记录：插件条目 + 组件清单 + 链接清单（target/类型）+ 冲突记录
7 通知装配刷新（下一会话/重启内核后生效；运行中会话不中断）
```

### 3.3.3 安装状态与回滚

- 三轴分离：`business_capability_install.status` 仅 `installed/broken/uninstalled`；启停状态来自本机账号库 `business_capability_state`（§2.7.2/§3.11.1，无云端偏好）；授权来自钥匙串凭证有效性与组织策略（组织策略仍读云端），不借物理 status 存启用列表。
- `business_capability_install_operation.stage` 唯一阶段机：`downloading → verifying → staging → installing → committed`，失败恢复旧版或确认无可用版本后才记 `failed`；恢复未完成仍保留当前阶段+error，不能标终态后被清理器扫掉。
- operation 与 install 按 scope 同库：device 在 install.db，account 在 platform.db；两库不假称跨库原子事务。插件每个组件先独立提交，再提交本体与引用；中断后已装组件保留待确认孤儿，不能误删共享组件。插件未完整提交不得装配。
- 更新保留旧版到切换且保留可回滚备份直到 SQL 提交；卸载也先持久化 operation，再移至备份位、写 uninstalled、最后确认回收。启动与安装前按 §3.7 对账。

## 3.4 软链接方向（两方案比较，选定 A）

| 方案 | 描述 | 评价 |
|---|---|---|
| **A（选定）** | **插件目录内建链接 → 指向固定目录实体**（`plugins/<pid>/links/<component_id>` → `../../skills/<component_id>`，相对链接） | ✅ 卸载=只删插件目录（链接随目录消失，固定目录无残留）；固定目录永远是实体，Agent 读取路径稳定、无链接逃逸面；版本升级=替换实体，链接自动跟随。代价：插件目录不可脱离固定目录单独迁移（相对链接约束，可接受） |
| B（否决） | 固定目录内建链接 → 指向插件目录内组件 | ❌ 卸载插件即在固定目录留下死链接（需逐链接清理，违背「仅卸载插件目录」）；Agent 读取路径含链接，安全校验面扩大；「补装组件保留」语义含糊（链接还是实体？） |

**Agent 读取路径**：只有 §3.1.1 的固定目录；插件目录链接仅是插件自身的引用登记（供插件详情页展示组件去向、卸载时确认影响面），Agent 装配不经过这些链接。

## 3.5 操作系统差异

| 平台 | 链接实现 | 失败处理 |
|---|---|---|
| macOS / Linux | 符号链接（`os.symlink`，相对路径） | 创建失败（罕见）→ 安装失败显式报错 `CAPABILITY_LINK_FAILED`，不静默降级 |
| Windows | **目录联接 junction**（`mklink /J` 等价 API，无需管理员权限） | 联接创建失败（策略/权限）→ 回退「**复制 + 链接清单**」模式：`links/` 改为 `links.json`（组件→固定目录路径映射）+ 组件副本入插件目录；卸载按清单清理固定目录中**由本插件补装且无其他引用**的组件提示（用户确认）；界面提示「本机链接降级为复制，卸载需确认组件清理」 |

链接创建统一封装在安装器单点（§3.2.2 同模块族），禁止散落。

## 3.6 与安全规则的冲突化解（基线 H-11 / UC-WS-04 语义收窄）

| 规则 | 原语义 | 新语义 |
|---|---|---|
| 制品含符号链接即拒 | 解包/上架时发现制品内容含链接 → 拒 | **保留不变**（制品是不可信输入） |
| 写操作遇符号链接必拒 | 工具写路径含链接 → 拒 | 收窄为「**未登记**符号链接必拒」：安装器自建的链接全部登记在安装记录（类型=插件组件引用，且位于插件目录内、不在用户工作区）；Agent 工具的工作区路径校验仍一律拒绝链接（工作区内本就不应有安装器链接） |
| 链接逃逸防护 | — | ① 安装器只创建「插件目录内 → 数据根内固定目录」的**相对**链接，target 解析后必须仍在数据根内（越界即拒绝并告警）；② 运行时启动自检：插件目录内发现**未登记**链接或登记 target 已变更 → 该插件置 `broken` 并告警（`CAPABILITY_LINK_UNREGISTERED`）；③ 固定目录内**禁止**出现任何链接（Agent 读取路径纯净性不变量，启动自检强制） |

错误码登记（本节，2026-11-23 阶段 5 T-b02）：`CAPABILITY_LINK_ESCAPE`（①：链接 target 解析越出数据根——创建即拒绝，自检发现即告警）；`CAPABILITY_LINK_IN_FIXED_DIR`（③：固定目录内出现链接——Agent 读取路径纯净性不变量违例）；② 与链接创建失败沿用既有 `CAPABILITY_LINK_UNREGISTERED`/`CAPABILITY_LINK_FAILED`。

## 3.7 中断恢复与幂等修复

触发：内核启动、每次安装前。

```
先扫描 business_capability_install_operation 的非终态操作，再扫描安装记录：
  · 下载/校验/staging 中断 → 校验暂存摘要后重入，不误认成无主目录
  · installing 且目标符合新摘要 → 重放 SQL 提交，唯一操作键保证不重复安装
  · 目标符合旧摘要且 staging 符合新摘要 → 可重放切换；失败还原旧版
  · 目标缺失而备份符合旧摘要 → 恢复旧版，记录 failed 与原因
  · 旧新目标均不可信 → 标 broken、保留操作与证据，不猜测内容
  · 无任何安装/操作记录归属的目录 → 移至设备级 quarantine/，只准用户确认清理
  · 已提交安装内容与制品内容清单不符 → broken + 告警
  · 插件链接清单 vs 实际链接 → 按 §3.6 检查；未登记/逃逸先阻断，不静默信任
```

实现前与功能验收：在每次阶段落库、旧版移备份、新版 rename、SQL 提交前后注入崩溃；重启后只能得到旧版可用/新版可用/明确 broken，不能把混合目录标 installed。无操作表引用且已终态的 staging 才可清理；quarantine 无 TTL 自动删除。

## 3.8 「已安装」判定与版本冲突

- **判定口径：ID + 兼容版本区间**（不是只比 ID）：组件声明 `capability_id + version + compat_range`；固定目录存在同 ID 且其已装版本满足 `compat_range` → 已安装。
- 版本冲突（已装版本不满足插件声明区间）：**不降级、不覆盖**本地已装版本；记录冲突（安装记录 `conflict` 字段 + 界面提示「插件 X 期望 ≥2.0，本机为 1.5，已保留 1.5」）；用户可选「升级组件」（走更新流程，先装新版再切）。
- 高版本也必须严格满足 `compat_range`；不能假设向后兼容。不满足则记录冲突并禁止该不兼容绑定装配；插件实体可装完但缺件状态明确。验收包含「已装 3.0、要求 >=1.0 <2.0」不得跳过为兼容。

## 3.9 卸载与孤儿处理

| 操作 | 行为 |
|---|---|
| 卸载插件 | 只删 `plugins/<plugin_id>/`（含内部链接/链接清单）；固定目录组件**不动** |
| 补装组件的归属 | 安装记录改写来源为「独立安装 · 原由插件 X 补装」；能力管理页显示为独立能力（带来源徽标） |
| 孤儿判定 | 组件无任何安装记录引用（本插件卸载后无其他插件/专家/用户直装引用）且用户未单独启用 → 标记「未引用」 |
| 孤儿清理 | 不自动删除；能力管理页「清理未引用组件」入口，用户确认后删除（列出清单与磁盘占用）；删除走回收站确认 |
| 卸载单个能力 | 删固定目录 `<capability_id>/` + 安装记录置 `uninstalled`（保留历史）；正在引用该能力的插件/专家详情页提示「组件缺失」 |

**引用存储契约**：安装行 `references_json` 为完整引用登记数组，每项 `{kind: plugin|expert|direct, ref_id, account_id, compat_range}`。plugin 引用与其 `links_json`/组件清单对应；expert 引用由账号 `business_expert_install.bindings_json` 派生（disabled 仍保留，purge 才释放）；direct 为用户显式安装引用，不能由「插件卸载后来源徽标」伪造。设备级安装行记录各账号引用，账号层引用在本账号库；账号未加载/同步状态未知视为仍被引用，禁止猜为孤儿。跨库登记先保守添加、提交引用源后对账移除；清理前重新扫描各已知账号的引用源及云启用清单缓存，未同步/未知即禁止自动判断无引用。卸载只释放对应引用；唯一物理目录被其他引用使用时保留。

## 3.10 凭证（红线）

- 固定目录（技能/连接器/插件）**任何凭证不落盘**：连接器清单只存 `key_ref`（OS 钥匙串条目引用）；运行时由适配器从钥匙串取。
- 官方 `CredentialRecord` 已实证明文落本地库（§1.4）：禁用官方明文存储。网关凭证只存占位串，真实令牌由 `RuntimeAuthState` 在构造模型时解析；连接器凭证仍按 OS 钥匙串引用。
- **key_ref 格式**：逻辑引用固定为 `uwork:connector:{capability_id}:{credential_key}`；`credential_key` 仅允许 `^[A-Z][A-Z0-9_]{0,63}$`。实际钥匙串条目由主进程按 `account_id + device_id + key_ref` 隔离，包内不出现账号或设备标识。`env_key_refs/headers_key_refs` 为 **name→key_ref 的 JSON 对象映射**（环境变量名/请求头名 → key_ref），**不得为 key_ref 字符串数组**（2026-12-02 纠错：服务端生成与内核解析同锚，数组形态在内核扫描面拒 `CONNECTOR_MANIFEST_INVALID`）。**钥匙串载体（2026-12-02 D12）**：主进程 Electron `safeStorage`（OS 级加密，BYOK 先例）按 `account_id + device_id + key_ref` 隔离存储；OS 原生钥匙串条目为演进位。
- **授权状态**：`missing`（未授权）、`configured`（已授权且可用）、`invalid`（凭证无效/过期／本机密文不可读／设备绑定不一致）。撤销密钥后回到 `missing`；轮换覆盖同一 key_ref，不改能力包版本。授权界面只展示键名、用途、状态与更新时间，永不回显值。
- **凭证存储同步与设备绑定（R2）**：safeStorage 密文载荷含 `device_id`＋`pending_push`（待补推标记）；录入/轮换/撤销后全量推送内核，推送失败持久化 `pending_push=true`，内核就绪或下次变更自动补推、补推成功清除标记；设备不一致＝`invalid` 且**禁推送**，撤销返回 `409 SECURE_STORAGE_DEVICE_MISMATCH`（须重新授权覆盖；录入/重新授权可用当前设备覆盖不可信密文，不按本机撤销处理）。
- **跨账号边界（CRED3 B1/M1 修复后口径，2026-12-03 SEC3 登记）**：主进程内核票据签发在 `ensureKernel()` 之后、发起请求之前**同步**复核内核运行时账号＝载荷账号（`expectedAccountId`），不一致即拒签（409）且零请求、零跨账号写入；禁止空账号主体回退签票。就绪补推与退避重试以**内核运行时账号**为锚（登录落定前亦可补推本账号既有凭证），迟到就绪回调（运行时已切走）不推送；凭证刷新失败（活实例列举/请求头注入）由推送端点回 `502` 如实上报，主进程保留 `pending_push` 重试，不以 200 掩盖未注入。
- **退出重启屏障（FINAL M1 修复后口径，2026-12-03 登记）**：普通 IPC 的 `ensureKernel` 必须等待 `runtimeRestart`（退出触发的 stopLocked→引导运行时重启）完成后才发内核请求，避免打到正在退场的旧端口；**仅**账号运行时启动中（`supervisor.start` 内部回调的 onReady 调用链）显式豁免（start 等 onReady、onReady 等排在其后的重启会互锁），不以 account 非空全局跳过等待。
- **刷新/重建失败标记（FINAL M2 修复后口径，2026-12-03 登记）**：凭证刷新上下文的 stdio 重建（`remove_mcp`→`add_mcp`）超时/连接失败与活实例列举/注入失败统一带 `refresh` 标记进装配结果，推送端点据此回 `502`，主进程保留 `pending_push` 退避重试；期望的缺授权拒装配（`CONNECTOR_AUTHORIZATION_MISSING`，无 `refresh` 标记）不触发失败重试。
- **已知另期加固项（FINAL 复核登记，2026-12-03；本期不实施）**：① 服务端生成面（`McpImportService`）对 `credential_keys[].prefix` 仍按 `String.valueOf` 强转非字符串，未与内核解析/制品扫描面同锚（非字符串拒绝）——待生成面补齐同判据；② `_refresh_live` 以整批 `list_mcps` 的 `wait_for` 限时，超时会把同批健康客户端一并判失败（误杀）——待改逐客户端限时；③ `remove_mcp` 与 `ensure_session` 内的 `add_mcp` 尚未纳入 `op_timeout` 单能力限时——待补。
- **可选凭证（R2 M5）**：`credential_keys.is_required=false` 的键缺失**不阻断装配**，注入时省略该 env/header（不注入空值冒充成功）；未声明元数据的键保守按必填处理。
- **跳过授权**：允许安装和启用，但调用时返回 `CONNECTOR_AUTHORIZATION_MISSING`，不静默降级、不注入空值冒充成功。
- **发布前置 blocker**：第三方 MCP 导入在客户端钥匙串桥、授权界面与主进程 `secret_fetch` 注入链路完成前不得开放可用入口；仅生成 key_ref 不等于连接器已可用。

错误码登记（本节，2026-11-23 阶段 5 T-b07）：`CONNECTOR_CREDENTIAL_IN_MANIFEST`（连接器清单含凭证明文——§3.10 红线在扫描面强制：适配器扫描/装载即拒）；装载不可达沿用 §3.15 `CONNECTOR_ENDPOINT_UNREACHABLE`、缺授权沿用 §4.6 `CONNECTOR_AUTHORIZATION_MISSING`。适配器类型面（2.0.12 实证）：`StdioMCPConfig(type='stdio_mcp', command, args, env, cwd)`／`HttpMCPConfig(type='http_mcp', url, headers, timeout)`／`MCPClient(name, is_stateful, mcp_config=…)`（stdio 强制 stateful）／`LocalWorkspace.add_mcp(client, *, agent_id, session_id)`（异步持久化）——P-10f 核证回写。

## 3.11 多账号可见性（设备级/账号级裁定）

| 对象 | 规则 |
|---|---|
| 设备级能力实体 | 同机所有账号共享磁盘实体（去重） |
| 启用状态 | **客户端本地真源（每设备独立）**：账号库 `business_capability_state`（§2.7.2/§3.11.1）；不读不写云端偏好；设备上存在 ≠ 本账号启用 ≠ 已获授权；无云端同步即无跨设备一致（已知边界，非缺陷） |
| 组织分发能力 | 云端组织策略决定该账号**能否启用**（策略外启用被拒，三层拒绝：① 云端对策略外能力下发拒绝；② 界面过滤并说明；③ 内核装配前校验本机启停状态与安装实体——绕过界面直调内核同样被拒）；同机其他账号不可见的场景不存在「隐藏磁盘文件」承诺——界面只显示本账号可启用项 |
| 自定义能力 | 账号级目录，其他账号不可见（文件系统层面隔离于其账号目录之外） |

### 3.11.1 设置存储层级与多端同步（US-CLI-72，P1；2026-11-07 源文档同步增补）

> 本节只登记统一层级与同步规则；各设置项的判据仍归各主责故事（US-CLI-23/25/37/55/57/66/70/71），不改动其验收口径。

| 层级 | 设置项 | 存储 | 生效 | 同步与冲突 |
|---|---|---|---|---|
| 账号级（云端单源） | 模型偏好（`business_model_preference`） | 云端为准+本地缓存（`system_preference_cache`，表已登记） | 下一轮（各主责故事口径） | 登录时/每日/进入设置页拉取；全值后写胜出 |
| 设备本地（每设备独立，无云端同步） | 能力启停（US-CLI-37/71；2026-12-08 用户裁定） | 账号库 `business_capability_state`（§2.7.2） | 下一轮装配生效（各主责故事口径） | 不参与同步：同账号另一设备各有独立启停，换设备不继承（已知边界，非缺陷） |
| 设备级（本地独立） | 明度（US-CLI-70）、通知（US-CLI-57）、网络（US-CLI-66）、窗口与托盘（US-CLI-55）、侧栏折叠 | 本地配置，不参与同步 | 即时或重连 | 各设备独立；明度按设备系统解析；侧栏折叠为设备级布尔值 |

- **设备键（2026-11-24 客户端整改登记；2026-12 主题库升级）**：`composer.last_model_id`＝按 `account_id` 键控的映射；`migration.hint_dismissed`＝本设备所有账号一次性布尔值；`sidebar.collapsed`＝设备级布尔值；`auth.last_account_email`＝只存规范化邮箱。`appearance.selection` 为唯一外观生效键（七值域：light/dark/system＋四壁纸主题 ID；schema v2 起取代 v1 `appearance.mode`——v1 旧 mode 迁移映射为 selection，旧 theme 字段只忽略，不读取、不双轨）。`appearance.font_size`（2026-12-02 六轮反馈）＝小/标准/大三档，仅对话区字号缩放；缺失/非法回退标准档，不标 recovered。

- **云端不可达**：模型偏好等云端单源设置读=用本地缓存并标注「缓存于 <时间>」（不静默假装已同步）、写=本地暂存并明确标注未同步；能力启停为本机真源，无云端可达性依赖、无未同步态。
- **优先级（受约束项）**：组织策略 > 账号设置 > 平台默认（求值顺序与「更严格者胜」见 §5.3，三层拒绝兜底）；纯本地项不受组织策略约束。
- **退出登录/切换账号**：账号级设置随账号（US-CLI-61 隔离），设备级设置保留本机。

**能力启停真源＝客户端本地（2026-12-08 用户裁定；目标登记，待独立 architecture_review 后实施）**：能力启停不再使用云端账号偏好。

- **云端退役范围**：云端 `GET/PUT /api/v1/me/capability-preferences`、`CapabilityPreferenceController`、`business_capability_preference` 表与 `PreferenceIT` 一并退役（消费方穷举见 [唯一计划](../../plans/chat-walkthrough-remediation-2026-12.md) §6：仅本客户端内核、其测试与冒烟桩消费；uwork-console 与云端内部无其他消费方）。云端表删除走**新增前向迁移**（已应用迁移不修改）；开发库重建沿用既有受权流程。组织策略仍读云端 `/api/v1/me/organization`，策略外启用拒绝不变。
- **本地持久化**：账号库 `business_capability_state(capability_id PK, enabled, source, updated_at)`（§2.7.2）；每账号一库、每设备独立；不引入第二启停表或启用清单。

| 项 | 目标契约 |
|---|---|
| 语义 | 无行＝未初始化＝已安装即启用；安装成功或首次发现已安装时幂等插入 `enabled=1`；用户显式停用写 `enabled=0` 并持久化 |
| 不覆盖 | 重复安装、升级、重启、换账号、初始化重放都不改已有行；卸载不删状态行 |
| 单写者 | 内核能力域在既有账号级变更锁内单事务写入；不做「读全集合→改→写全集合」；`enabled` 显式 `CHECK (enabled IN (0,1))` |
| 读面 | 候选、装配、引用校验统一读该表；缺行按启用处理并触发幂等初始化 |
| 三轴 | 安装实体（`business_capability_install`）、启停（本表）、凭证与组织策略仍相互独立；策略与凭证不因默认启用被跳过 |
| 边界 | 无云端同步＝无跨设备一致（已知边界，非缺陷）；旧云端偏好**不导入**（意图不可推断），旧显式停用在本设备不自动继承 |

- **R3 旧取舍理由的处置**：R3 否决「缺键＝隐式启用」的理由是旧云端数组存量无法区分「从未设置」与「被全量 PUT/卸载收敛掉的明确停用」。本次真源改为本机新表且不导入云端存量，该歧义不存在于新表（无行即未初始化，默认启用无歧义）；云端旧停用意图无法恢复，按上一行边界披露，不得声称已保留。
- **错误码**：策略外启用仍 `CAPABILITY_POLICY_DENIED`（403），组织策略读取不可达时启用同样 fail-closed 拒（不静默启用策略外能力）；`PREFERENCE_SYNC_FAILED` 随云端能力偏好退役、**不再产生**（引用目录的组织策略读取失败改报 `CAPABILITY_REFERENCE_UNAVAILABLE`，409）；`PREFERENCE_INVALID` 仍由模型偏好端点使用；未安装/引用不可用沿用 `CAPABILITY_NOT_INSTALLED`、`CAPABILITY_REFERENCE_UNAVAILABLE`。

## 3.12 自定义能力（REQ-CAPABILITY-06，P0）

### 3.12.1 三类能力 × 两种创建方式

| 方式 | 技能 | 连接器 | 插件 |
|---|---|---|---|
| **界面创建与编辑** | 表单：名称/描述/指令正文（SKILL.md 生成）/脚本上传；校验后生成短 ID（origin=custom） | 表单：MCP 类型/命令或 URL/参数/所需凭证（存钥匙串）/权限声明；生成短 ID（origin=custom）与 connector.json | 表单：组合已装技能/连接器 + 自身资源上传 → 打包为短 ID 插件（origin=custom）（走 §3.3 安装） |
| **本地导入（zip/目录）** | 导入含 SKILL.md 的 zip/目录 → 自签（本地密钥）→ 标「未验证发布者」→ 装入账号级目录（origin=custom） | 导入含 connector.json 的 zip/目录 → 同上 | 导入插件包 → 自签 → 走插件安装七步 |

**导入解析单源与确认门禁（2026-12-06 生命周期整改裁定）**：导入解析（zip 与目录双形态）单源归内核 `custom_staging.parse_import_manifest`（kind 按入口文件判定、display_name、entries 文件清单、authorization 逐项授权要素）；装配 `_stage_import` 与预览端点共消费同一纯函数，主进程仅传输暂存（选件复制入 cache/，零解析零转换）。预览端点 `POST /v1/capabilities/import/preview`（§3.18）不落盘，且必须先过 cache/ 白名单校验（防任意路径读）。**确认门禁为通用红线**：`create_custom` 任何 origin 须 `confirmed=true` 方可落盘（内核层强制，绕界面直调同样拒），错误码 `CAPABILITY_CONFIRM_REQUIRED`。导入确认披露逐项授权要素：连接器命令/args/URL/凭证键逐项；技能名称/描述/入口与资源清单；插件组件绑定清单；不披露制品正文。导入入口仅能力页「导入」按钮＋Modal（选择→预览逐项披露→确认导入）；确认后的首次安装按 §3.3.1 默认启用；重复导入/升级保留明确停用，授权与组织策略不因默认启用而跳过。Agent 执行产物落工作空间，安装是用户事后独立产品动作——执行链路零安装/确认机制（原「Agent 经内置能力创建技能」方式已取消，2026-12-06）。

### 3.12.2 来源标识与 ID 冲突（用户裁定 2026-11-03：统一机器 ID）

- 来源枚举（安装记录 `origin`）：`marketplace / organization / custom / plugin_component / migration`（组织分发=设备级市场类；migration=旧仓能力导入，REQ-MIGRATION-02）；界面徽标区分。
- **ID 不分命名空间**：全部为机器生成 `short_id`（12 字符随机），随机 60 bit 使市场、自定义、旧仓导入之间冲突概率可忽略；市场 ID 云端唯一（`business_capability` 唯一索引），本地创建 ID 在所在目录查存在性兜底。来源区分靠 `origin` 字段而非 ID 前缀。
- 跨设备同步=非目标（P2 再议）；发布到市场=非目标。

### 3.12.3 企业策略与安全

- 组织策略 `custom_capability_disabled=1` 时：两种创建方式全部关闭（服务端+内核双层强制，内核校验安装来源），界面入口隐藏并说明。**作用域=该组织成员账号全域（含个人空间；OQ-09 已裁 2026-11-10）**——能力安装/启用为设备/账号级（§3.11），仅组织空间禁用会留下「个人空间创建→组织空间启用」的跨空间装配绕过路径。
- 安全校验：自签+「未验证发布者」标记；导入件执行与市场件同级的安全扫描（脚本静态分析、网络域、敏感路径读取），zip 与目录双形态同一校验路径。
- 编辑产生新版本（版本号自增，旧版可回滚——各版本制品存于能力目录内 `.uwork-versions/`，回滚＝以旧版内容产生新版本号）；删除需确认且被插件/专家引用时提示影响面（§3.9 孤儿规则）。

**错误码登记（本节，2026-11-23 阶段 5 T-b06；2026-12-06 改名升通用门禁）**：`CAPABILITY_CONFIRM_REQUIRED`（创建未经用户确认不落盘——内核层通用红线，任何 origin 须 confirmed=true，先校验后落盘零残留，绕界面直调同样拒；409 映射沿用）、`CAPABILITY_CUSTOM_INVALID`（创建/编辑载荷非法：字段缺失、三类形态不符、导入路径越界）、`CAPABILITY_CUSTOM_SCAN_REJECTED`（同级安全扫描拒——载荷含疑似凭证明文，§3.10 红线前置）；组织策略禁用复用 §3.11.1 `CAPABILITY_POLICY_DENIED`（内核层：经控制面以调用方令牌核验 /me/organization，`custom_capability_disabled=1` 时两方式全拒——绕过界面直调内核同样被拒）。**自签实现口径（本节）**：自签＝内核进程密钥 HMAC-SHA256 摘要签名（私钥不入数据根，§1.4；账号级钥匙串签名密钥为主进程基建演进位），安装行 `origin_ref='未验证发布者'`＋随目录清单留签名值。

## 3.13 场景期望结果表（七场景）

| # | 场景 | 期望结果 |
|---|---|---|
| SCENARIO-01 | 首次安装插件 P（含技能 s1、连接器 c1，均未装） | s1、c1 补装实体入固定目录（来源=插件 P 补装）；P 本体入 plugins/；P/links 含 s1、c1 链接；三者分别通过账号启用、授权与组织策略过滤后才可装配使用（安装成功不等于启用或授权） |
| SCENARIO-02 | 重复安装插件 P（同版本，组件已装） | 幂等：组件全部跳过；插件目录已存在且校验和一致 → 返回已安装，不重复写 |
| SCENARIO-03 | 安装插件 Q，其技能 s1 已由 P 补装（版本兼容） | s1 跳过不重复装；Q/links 增加对既有 s1 的链接；安装记录标注共享 |
| SCENARIO-04 | 插件 Q 声明 `s1>=2.0`，本机 s1=1.5 | 不降级不覆盖；记录冲突；安装完成；界面提示版本冲突与升级入口 |
| SCENARIO-05 | 卸载插件 P（s1、c1 由 P 补装） | 仅删 plugins/P/；s1、c1 保留（来源改「独立安装·原由 P 补装」）；Q 的链接失效场景不存在（Q 引用的是固定目录实体而非 P） |
| SCENARIO-06 | 安装中断（staging 后进程被杀） | 下次启动对账：半装目录回滚/重放；安装记录终态一致；无 quarantine 误报 |
| SCENARIO-07 | Windows 无链接权限 | junction 失败 → 自动回退复制+links.json；安装成功；界面提示降级；卸载按清单提示组件清理 |

## 3.14 验收判据（对应 REQ-CAPABILITY）

| 需求 | 判据 |
|---|---|
| REQ-CAPABILITY-02 | 制品含符号链接的 zip 被拒；失败无可装配半版本，操作/备份证据保留到恢复终态，不误删共享组件 |
| REQ-CAPABILITY-06 | 三类×两方式矩阵（§3.12.1）逐格可用；组织禁用时内核层拒绝（绕过界面直调内核验证）；创建未经确认不落盘（通用门禁） |
| REQ-CAPABILITY-07 | SCENARIO-01~07 全部通过（自动化用例）；卸载后其他插件不受影响（负例） |
| 安全 | 固定目录内出现链接 → 启动自检告警（红验）；链接 target 越出数据根 → 拒绝（红验）；连接器目录无凭证明文（扫描断言） |

## 3.15 文档解析连接器与政务场景包（US-CLI-77/78，2026-11-13 第四轮同步）

> 上游：design README §2.13/§5.5（R-J~R-N）、client/ §3.11｜裁定与技术依据：[research-ocr-tech-2026-11.md](../../reports/research-ocr-tech-2026-11.md) §5.2/§5.3（MinerU 选型与许可核实）、[research-scenario-focus-2026-11.md](../../reports/research-scenario-focus-2026-11.md) §6.3。
> 本节只登记新增设计落点；安装/启用/授权/补装/卸载全部复用本章既有机制（§3.1~§3.12），零新机制。

| 项 | 落点 |
|---|---|
| 文档解析连接器制品 | 官方文档解析 MCP Server 打包（MinerU 生态开源版；平台发布，市场「连接器」Tab）；`connector.json` 清单=MCP 类型 `http`、URL=栈内文档解析服务端点、凭证 `key_ref`（服务令牌）→ OS 钥匙串（§3.10 红线：目录不落任何凭证） |
| 栈内文档解析服务本体 | MinerU 工具容器（无状态批处理组件，非中间件平台件）：**公网 SaaS 栈与政务网栈各部署一套**（同栈双部署口径，README §5.5 R-J）；政务网栈内闭环、不依赖公网 |
| 装载与调用路径 | 内核连接器目录适配器（§3.2.2 唯一可替换模块）构造 `HttpMCPConfig` 注入；运行时数据面按 `connector.json` 端点（既有机理），产品控制面唯一出网点（kernel → cloud controlplane）不变；解析产物写工作空间（REQ-WORKSPACE-04 路径安全边界口径） |
| 可达性观测 | 连接器详情页展示栈内服务依赖与可达状态提示；实现=安装/启用时轻量探活（复用 US-PLT-05 渠道探活先例思路，薄层自研） |
| 计费 | 无新机制：随所属轮次结算与明细（US-CLI-43；README §5.5 R-N 无独立计费项） |
| 场景包插件 | 纯制品组合（连接器+技能+模板资源），走 §3.3.2 插件七步与 §3.9 卸载/孤儿规则，零新机制；内容（著录规则/模板版式）属制品运营层不锁死于设计 |
| 端侧 OCR | 不做（README §5.5 R-L）：无端侧解析运行时，所有解析一律经栈内服务 |

**服务责任契约（P1，GA 后）**：MinerU 官方 MCP + 双栈工具容器仍为唯一方案，端侧不做 OCR。① 客户端先按 §8.5 检查输入路径和授权，向用户告知上传对象/目标栈；② 内核经连接器上传到所属栈的临时处理区，服务端鉴权、限额、任务关联与临时生命周期由容器服务负责；③ 服务返回产物与校验元数据，内核下载到 staging，校验后经工作空间写权限确认回写（原文件不覆盖，失败不宣称完成）；④ 成功确认或任务失败/超时后服务端清理临时输入与中间产物，内核清理本次无引用 staging；⑤ 失败重试显式发起并关联原任务，已成功回写产物不得重复覆盖。清理失败必须告警并可重试，不能以「无状态」代替清理责任。镜像来源/版本、依赖模型、CPU/GPU、存储额度、上传上限、TTL、幂等支持与端点参数均待实际部署验证；本文不捏造已部署或实测结果。

- **错误码登记（capability-installation 域唯一落点，architecture §4 口径）**：`CONNECTOR_ENDPOINT_UNREACHABLE`——栈内文档解析服务端点未部署/不可达；处置=显式报错＋重试入口与依赖说明，不静默降级、不编造内容（缺授权仍为既有 `CONNECTOR_AUTHORIZATION_MISSING`，US-CLI-31）。
- **验收判据增补（US-CLI-77/78，对应 client/ §3.11 分场景表）**：①未部署服务的环境调用 → `CONNECTOR_ENDPOINT_UNREACHABLE`（负例红验）；②解析输入/产物不经公网第三方（SaaS 栈=平台自有栈、政务网栈=栈内闭环，抓包断言）；③场景包补装/复用/缺件/卸载全链引用 SCENARIO-01~07 既有断言（零豁免）。

---

---

## 3.16 端侧工具与澄清式追问（官方客户端声明通道，OFFICIAL-29 / ADR-018 / 2026-11-18）

> 元信息：角色=域设计·端侧执行与追问｜状态=基线 v3 修订｜更新=2026-11-18
> 上游：design client/ US-CLI-79｜关联：§8.4（每轮注入权限目录）、US-CLI-14（路径安全边界与 bypass 403 负例）、§5.4.3（辅助调用计量）、§9.5（完成原因分型）｜落点：AgentScope 2.0.12 `app/_client_external_tool.py`、`ChatRequest.client_external_tools`

| 项 | 官方/产品落点 | 约束与生效边界 |
|---|---|---|
| 声明通道 | `ChatRequest.client_external_tools`（每轮随请求声明） | 唯一通道。禁止自研 IPC、自定义 WebSocket 方法或第二套「客户端工具」协议（ADR-018）；产品 `/v1/**` 不新增端侧工具契约。 |
| 命名 | 强制 `^client__[A-Za-z0-9_-]+$` | 名称冲突与非法前缀由官方校验拒绝；产品侧展示名用术语表标准词，不暴露 `client__` 前缀给用户。 |
| 数量上限 | 单轮 ≤16 项，去重由官方校验 | 超限即请求校验失败并显式提示「本轮端侧工具超出上限」，不得静默丢弃超出部分（A-5）。装配层在发送前按实际启用能力计数，不预留占位。 |
| 权限取态 | `read_only=true`→官方 ALLOW；否则 ASK | **声明由客户端自报，不是安全边界**。客户端只对自身确实只读的动作声明 `read_only=true`；任何写操作、外部发送、消费类动作必须走 ASK 确认（沿用官方权限引擎与 US-CLI-14 既有确认口径，不新增第二套确认交互）。实现前红验：故意以 `read_only=true` 声明一个写动作，必须被产品侧拦截或暴露为缺陷，不得借只读绕过确认（architecture §12）。 |
| 执行与回填 | 客户端执行，结果经 `ExternalExecutionResultEvent` 回填官方会话 | 端侧执行失败、超时或用户取消必须回填为显式失败结果，不得回填空字符串或成功占位；未回填时该轮停在等待态，界面显示「端侧操作未完成」而非「完成」。 |
| 澄清式追问 | 内置客户端工具当前仅 `AskUser` | 用于 Agent 缺少必要信息时向用户补问，回答经同一回填通道进入会话。**与工具执行确认（§8.4/US-CLI-14）是两种语义**：确认回答「是否允许执行」，追问回答「补充内容是什么」；两者共用同一确认呈现规范（图标形状+颜色表达状态，architecture.md §13.5），不新增第二套问答组件。 |
| 计量 | 端侧执行本身不是模型调用，不产生独立收费项 | 追问等待与用户回答不额外收费；因追问产生的后续模型推理仍按 §5.4.3 走网关计量，归因到同一 `reply_id`。 |
| 离线 | 声明通道是本机 HTTP | 端侧工具本身可离线执行，但一轮的模型调用仍需云端资格校验（§4.2）；离线时不得只跑端侧半截动作冒充完成。 |

**错误码登记（capability-installation 相邻域唯一落点，architecture §4 口径）**：`CLIENT_TOOL_LIMIT_EXCEEDED`（本轮端侧工具声明超过 16 项）、`CLIENT_TOOL_EXECUTION_FAILED`（端侧执行失败、超时或取消，含未回填结果）、`ASK_USER_DISMISS`（用户关闭追问未作答，本轮按缺少必要信息显式收尾）。

**验收判据增补（2026-11-18）**：

| # | 判据 | 断言 |
|---|---|---|
| 3.16-a | 无自研 IPC | 代码与契约目录扫描不到端侧工具私有协议；端侧工具仅经官方声明字段进入。 |
| 3.16-b | `read_only` 如实性 | 写动作声明为只读的红负例被拦截或产生缺陷单，不出现「绕过确认直接执行」的通过态。 |
| 3.16-c | 失败显式 | 端侧执行失败时界面与执行链显示失败原因，会话不显示为成功完成。 |
| 3.16-d | 追问语义区分 | 工具执行确认与澄清追问在状态机上为不同事件类型，同一卡片组件渲染；回答内容进入官方会话记录。 |

## 3.17 接口登记（能力管理域端点唯一登记处；2026-11-30 补第三方导入/同步目标契约）

| 方法 | 路径 | 说明 |
|---|---|---|
| POST/GET | `/api/v1/admin/capabilities`（建草稿 / 列表） | 能力管理面（operator 鉴权＋写审计；kind/publisher/display_name/summary → draft 行；响应返回能力级 `source_*` 与版本 `capability_json`）。列表扩展 `keyword/source/category/sort(latest\|name)`（category 哨兵 `unclassified`＝IS NULL），响应 items 增 `category_code/requires_credential`（2026-12-02） |
| POST | `/api/v1/admin/capabilities/{id}/versions` | 版本草稿上传（multipart zip：根清单 `capability.json` + 类型入口文件；落盘→sha256→解析三分类→结构校验→Ed25519 签名→draft 版本行，§3.3.1 verifying 口径） |
| POST | `/api/v1/admin/capabilities/{id}/versions/{v}/publish` | 版本发布（发布记录含 sha256/签名/扫描结论/published_at） |
| POST | `/api/v1/admin/capabilities/{id}/versions/{v}/retire` | 版本行退役 |
| POST | `/api/v1/admin/capabilities/{id}/retire` | 能力下架（`business_capability.status→retired`，市场接口不再返回；版本行与制品文件不动，§3.3.3） |
| GET | `/api/v1/capabilities`（`?kind=` 分页） | 消费面市场列表（仅 published 能力与其 published 版本，元数据分页；返回能力级 `source_*` 与版本 `capability_json`） |
| GET | `/api/v1/capabilities/{id}` | 能力详情＋版本列表；返回能力级 `source_*` 与版本 `capability_json` |
| GET | `/api/v1/capabilities/{id}/versions/{v}/archive` | 制品下载（登录态流式返回，响应头含 Content-Length 与 sha256；响应头 `X-UWork-Signature` 与版本 DTO `signature` 随制品下发，内核 marketplace 源凭其验签） |
| GET | `/api/v1/capabilities/{id}/versions/{v}/content` | **消费面内容读（C2，2026-12-04）**：仅 published 能力与版本；打开制品 zip 只读固定入口文件（skill=SKILL.md、connector=connector.json、plugin=plugin.json，判据以 ArtifactScanner.ENTRY_FILES 为准）；响应 `capability_id/version/kind/entry_file/content/size/truncated`；单文件上限 256KB 超限截断并置 truncated；不接受 path 参数（D3，不开放任意条目读取）；能力/版本不存在或未发布复用 `CAPABILITY_NOT_FOUND`；制品对象缺失改用 `CAPABILITY_ARTIFACT_MISSING`（500），入口缺失复用 `CAPABILITY_MANIFEST_MISSING`；公开口径与市场 list/detail 一致（内容为公开制品材料，非会话数据）；客户端市场详情经 preload `capabilities.versionContent`→主进程 IPC `capabilities:versionContent` 代理本端点消费（T1-6，桥登记见 §3.18） |
| GET | `/api/v1/admin/capabilities/external/skills/search` | **目标**：`source=skillhub\|modelscope`，后端代理搜索外部技能市场；`keyword/page` 分页，返回 `icon_key`、名称、发布者、版本、简介、许可、可同步状态与已存在标记；条目附 `downloads`（上游下载/安装量，缺省 0；2026-12-02 目录行元信息登记）。**图标（2026-12-05 裁定·直显）**：搜索**零下载**——条目直回上游 `icon_url`（公网 CDN 直链），前端 `<img>` 直渲、`onError` 回退类型默认；服务端不取图、不缓存、不代理；`icon_key` 浏览恒 null（已导入能力亦直显上游图）。**SkillHub 身份键（2026-12-04 D-2）**：`external_id`＝`namespace.canonicalName`（形如 `@handle/slug`，上游唯一；同 slug 不同发布者不同条目）；slug 不作身份键。 |
| GET | `/api/v1/admin/capabilities/external/skills/preview` | **目标**：按 `source/external_id` 返回技能元信息与 SKILL.md 原文；SkillHub 的 `external_id` 为 `namespace.canonicalName`（按 publicSlug 召回并匹配该身份）；前端渲染前必须净化 |
| POST | `/api/v1/admin/capabilities/external/skills/sync` | **目标**：批量同步技能，`Idempotency-Key` 必填，单批 ≤20；服务端下载包→转换为 UWork 能力包→复用扫描/签名/草稿链路，逐项返回成功/失败/警告，默认落草稿；上游无有效 SemVer 时首次同步回退 `1.0.0`，非法版本号不静默改写。body 增 `categories`（批次单选分类，整批先校验再对成功项落库；2026-12-02）；结果页「发布所选」走既有 publish 端点逐项发布；保留上游包内资源入草稿（D8，§3.3.1）；上游图标字段下载后以 base64 入图标注册表（V17，不落盘）并写 `icon_key`（D4，导入复用已登记键）。**重复同步语义（2026-12-04 D2）**：同 `source+external_id` 已存在不再拒绝——上游版本与已登记 `upstream_version` 不同且同版本行不存在时按既有版本机制新增 draft 版本（含新图标）；否则刷新元数据（图标/许可/上游版本/最近同步时间，上游图标非空才更新）；运营维护的 `display_name/summary/category_code` 不被覆盖，批次分类只对新导入项落库。逐项结果增 `result`∈`created/version_added/refreshed/unchanged`，`status` 仍为 `succeeded/failed`。旧 `CAPABILITY_EXTERNAL_DUPLICATE` 拒绝分支删除，不保留双路径。**首次入库缺 description 拒绝（C5，2026-12-04 D4）**：summary 取 SKILL.md frontmatter `description`（不再取首行）；缺 frontmatter 或缺 description 拒入库并复用 `CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED`（语义扩展注明「含技能缺 description」），逐条计入结果、不中断整批；已存在能力的重复同步走 refresh 路径不受本闸影响。 |
| GET | `/api/v1/admin/capabilities/external/connectors/modelscope/search` | **目标**：后端代理搜索魔搭 MCP 广场，返回 `icon_key`、发布者、连接配置可用性、EnvSchema 键、算子数、许可与已存在标记；条目附 `call_count`（上游 CallVolume，缺省 0；2026-12-02 目录行元信息登记）。**图标（2026-12-05 裁定·直显）**：同技能搜索——直回 `FromSiteIcon` 为 `icon_url`，前端直渲、失败回退；服务端零下载。 |
| GET | `/api/v1/admin/capabilities/external/connectors/modelscope/preview` | **目标**：按 `publisher` 返回 Readme 与权威 stdio 配置摘要；前端渲染前必须净化 |
| POST | `/api/v1/admin/capabilities/external/connectors/modelscope/import` | **目标**：批量导入 MCP 连接器，`Idempotency-Key` 必填，单批 ≤20；请求只含 `publisher/display_name/env_keys` 等非敏感元数据，服务端生成 `env_key_refs`，逐项返回结果，默认落草稿。body 增 `categories`（批次单选分类，整批先校验再对成功项落库；2026-12-02）。**重复导入语义（2026-12-04 D2）**：同来源已存在时刷新元数据（上游图标非空才更新；展示名/分类不动），结果 `result`∈`created/refreshed/unchanged`，不再报 `CAPABILITY_EXTERNAL_DUPLICATE`。 |
| POST | `/api/v1/admin/capabilities/import/mcp` | **目标**：手动注册 MCP，`Idempotency-Key` 必填；只接收命令/URL/参数/权限与环境变量键名；生成 `key_ref` 清单，不接收凭证值。body 增 `categories`（批次单选分类，校验口径同技能同步；2026-12-02）；body 增认证声明 `auth_type`（none/bearer/custom-header，oauth2 置灰预留）与键元数据（header/env 名、description、isRequired、isSecret；D9）；`env_key_refs/headers_key_refs` 落 name→key_ref 映射（§3.10 纠错）。body 增可选 `icon_key`（2026-12-04 R4：随注册一次保存，须命中本地注册表；空/缺省＝无图标）。body 增可选 `summary`（C6，2026-12-04 D8：描述文本，空白→null；删除服务端硬编码占位摘要；该值同时作为连接器组包清单 `summary` 来源） |
| POST | `/api/v1/admin/capabilities/import/openapi` | **目标且阻塞**：内核当前只支持 MCP `stdio/http`，须先补 OpenAPI 连接器适配与制品契约，未满足前管理端不得开放可点击入口 |
| GET | `/api/v1/admin/capability-categories?appliesTo=` | 分类字典读面（仅 published；侧栏与表单选择器消费；2026-12-02 登记） |
| GET | `/api/v1/admin/capability-categories/manage` | 字典维护读面（全量含 unpublished＋referenceCount；平台运营专属） |
| POST/PUT/DELETE | `/api/v1/admin/capability-categories`、`/{code}` | 字典新建/编辑（code 不可改）/逻辑下架；写面 operator 鉴权＋审计 |
| POST | `/api/v1/admin/capability-categories/{code}/restore` | 字典恢复 |
| POST | `/api/v1/admin/capabilities/plugins/upload` | 插件两阶段之一：multipart zip→扫描解析预览＋暂存 `staging/{uuid}.zip`，**不落库**；回 `staging_key/parse_result/existing_capability` |
| POST | `/api/v1/admin/capabilities/plugins/confirm` | 插件两阶段之二：`staging_key/publisher/category_code?/display_name?/summary?`→建能力＋draft 版本（复用扫描/签名链路）→删暂存；同版本拒 `CAPABILITY_VERSION_EXISTS`（不覆盖线上）。body 增可选 `icon_key`（2026-12-04 R4）：新建能力随确认一次写入；既有能力携带即改（空串＝清除，缺省＝不变），须命中本地注册表。 |
| POST | `/api/v1/admin/capabilities/skills/draft` | 技能草稿创建：`skill_md_raw?/display_name?/category_code?/icon_key?`；空白生成占位 frontmatter；建能力＋草稿工作区；`icon_key` 随创建一次写入（可选，须命中本地注册表）。 |
| POST | `/api/v1/admin/capabilities/skills/import-zip` | 技能 zip 导入：multipart file＋category_code＋可选 icon_key；≤100MB、剥共同顶层包装目录、必含 frontmatter 开头 SKILL.md；建草稿工作区不建版本；`icon_key` 随导入一次写入。 |
| GET/POST/PUT/DELETE | `/api/v1/admin/capabilities/{id}/draft/files…` | 草稿文件树/读/写/建/删；仅草稿态（published 须先 revert）；路径越界与扩展名白名单校验 |
| POST | `/api/v1/admin/capabilities/{id}/draft/revert` | published→草稿基线：解最新 published 版本制品回工作区 |
| POST | `/api/v1/admin/capabilities/{id}/draft/publish` | `version/changelog?`：读工作区→建包→扫描→签名→draft 版本→发布→清草稿；SemVer 严格递增；扫描/签名失败不清草稿。**发布必填 frontmatter `description`（C4，2026-12-04 D4）**：与官方 LocalSkillLoader 同判据（name 与 description 缺一即跳过技能），缺任一复用 `CAPABILITY_SKILL_MD_INVALID`；空白创建模板生成非空 description 占位 |
| GET | `/api/v1/admin/capabilities/{id}/versions/{v}/content` | **管理端内容读（C1，2026-12-04）**：响应与约束同 C2；`/api/v1/admin/**` 受 AdminAuthInterceptor 保护（仅平台运营） |
| PUT | `/api/v1/admin/capabilities/{id}/info` | 编辑信息：仅能力级 `display_name/summary/category_code/icon_key`（icon_key 须命中注册表，D5）；身份锚点（capability_id/kind/publisher/manifest）禁改 |
| DELETE | `/api/v1/admin/capabilities/{id}` | 能力删除（D3）：前置看**能力级 status**（draft/retired 可删、published 拒 409 `CAPABILITY_DELETE_STATE_INVALID`）并在 M3 能力行锁事务内重读；物理删＝版本行＋能力行＋制品＋草稿工作区；不触碰客户端已安装实体；写审计（元数据级）；制品清理失败逐项 warning（行已删、另行对账）。**当前不要求全部版本退役**（并发口径与待裁决见下） |
| POST | `/api/v1/admin/capability-icons` | 图标上传（multipart image，D4）：png/jpg/svg；技术安全界（2026-12-02 口径化登记）：体积 1B–512KB、栅格单边 ≤1024px（SVG 矢量不设像素上限、体积同口径）、SVG 严格 XML/元素/属性白名单校验（禁 DOCTYPE/外部实体/script/style/image/foreignObject/a/animate/事件属性/style 属性/外部引用；以拒绝方式执行、不改写字节，R1）；校验通过→base64 存 `business_capability_icon.content_base64`（V17，不落盘）→回 `icon_key`；非法拒 `CAPABILITY_ICON_UPLOAD_INVALID` |
| GET | `/api/v1/capability-icons/{key}` | 图标资产读取面（登录态，三端同源消费）：从 DB `content_base64` 解码回字节（V17）；已发布能力图标消费面可读；仅草稿引用的图标仅运营可见；未注册键或空内容 404；响应带 `X-Content-Type-Options: nosniff` 与沙箱 `Content-Security-Policy: default-src 'none'; sandbox`（2026-12-02 R1 登记：直接打开图标 URL 不执行脚本、不加载外部资源） |
| POST | `/api/v1/admin/capabilities/{id}/draft/files/upload` | 草稿二进制单文件上传（multipart file＋path，D7）：字节无损写工作区（复用扩展名白名单与路径越界校验）；文件夹上传由前端逐文件调本端点；仅草稿态 |

> 管理端信息架构：平台运营端使用「能力市场」单入口，按 `kind` 分为插件／技能／连接器三个 Tab；API、`business_capability` 与版本表保持统一，不按类型拆端点或拆表。「制品」仅指上传与下载的 zip 包。
>
> **能力包唯一契约**：zip 根清单为 `capability.json`，必填 `capability_id/kind/version/display_name`，可选 `icon_key/source/permissions`；入口文件按 §3.3.1。`business_capability_version.manifest` 列存该清单的规范化 JSON，API 字段名为 `capability_json`。不再接受 `manifest.json` 作为第二清单。
>
> **SkillHub 身份键与图标映射（2026-12-04 D-2）**：SkillHub 条目的 `external_id` 统一取上游 `namespace.canonicalName`（`@handle/slug`），用于图标映射键、`exists`/去重、同步定位与能力级 `source_external_id`；slug 仅用于召回/展示，不唯一。下载地址以 `slug={canonicalName}&source=dsh` 调用（上游接受 canonicalName）；预览/图标召回按 publicSlug 分页检索并匹配 canonicalName（最多 5 页）。开发期未发布口径：不做 slug 旧键双读、别名或迁移；dev 库既有 slug 行为历史残留，不删不迁。ModelScope 技能与 MCP 的 `external_id` 本已唯一，不变。
>
> **同步图标规范化（2026-12-04 D-1）**：同步 ingestion 与上传限额分离——上游栅格图标超过 512KB 或单边 >1024px 时，先以 Hutool `ImgUtil` 缩放并重编码为长边 ≤512px 且 ≤512KB（仍超体积/损坏/非图片才回退 null）；SVG 上游不做栅格化，仍走既有严格白名单校验。取图失败日志为 `warn`（含 source/externalId/原因）。上传面仍严格按 512KB/1024px 拒绝。
>
> **浏览直显与图标 DB 存储（2026-12-05 裁定）**：外部目录浏览零下载——搜索直回上游 `icon_url`，前端 `<img>` 直渲＋`onError` 回退类型默认（政务网/离线控制台加载不到远程图即回退，固有代价）。同步/导入/上传的图标字节**以 base64 存 `business_capability_icon.content_base64`（V17，MEDIUMTEXT）**，不再落 ArtifactStorage（`asset_relpath` 列删除，无文件补偿逻辑）；读取面 `GET /api/v1/capability-icons/{key}` 从 DB 解码回字节，`icon_key` 契约/能力包清单/内核消费面不变。裁定理由：图标彻底脱离制品目录，根除目录漂移致全量 404 一类故障；浏览不为永不导入的条目做任何服务端取图。2026-12-04 D1 浏览登记与同日代理预热方案均作废。
>
> **图标与来源**：`icon_key` 只命中本地图标注册表（动态表 `business_capability_icon`，V15），禁远程 URL；卡片图标解析顺序为 能力级 `icon_key` → 版本 `capability_json.icon_key` → 已知发布者品牌图标 → 类型默认图标（2026-12-02 D1/D5，禁文字图标）。**四类默认图标（2026-12-04 D3）**＝两端内置静态 SVG 资产（插件/技能/MCP 连接器/OpenAPI 连接器，不经上传校验链路）；判定口径：`source_type=openapi` → OpenAPI 图标，其余 connector → MCP 图标；连接器 Tab 用 MCP 图标。来源真源为能力级 `source_type/source_external_id/source_url/source_license/upstream_version/last_synced_at`，`(source_type,source_external_id)` 唯一；`(kind,publisher,display_name)` 唯一，重复导入拒绝覆盖。目录条目图标映射 `business_capability_external_icon`（V16）仅导入/同步写入、刷新复用（浏览不写，2026-12-05 裁定）；保留口径见 §2.7.1 V16 注释。
>
> **图标保存时机（2026-12-04 R4）**：表单内选择图标只生成本地对象 URL 预览；保存时先上传注册资产再随创建/导入/confirm/编辑信息请求提交 `icon_key`，取消表单不产生资产。上传失败停留在表单并可见报错，不得静默丢弃图标或留下「已创建但无图标」的能力；创建请求失败时已注册的图标资产不回滚（无删除端点，按无引用资产保留）。服务端隐藏约束（栅格单边 ≤1024px、SVG 白名单）以 `CAPABILITY_ICON_UPLOAD_INVALID` 的可读 `detail` 返回，前端在控件附近呈现并保留原图标。
>
> **凭证边界**：平台运营端只管理插件、技能、连接器及其非敏感配置；连接器密钥全部走客户端 OS 钥匙串。同步/导入请求、`capability.json`、响应、日志与审计均不得包含凭证值，只允许 `env_key_refs/headers_key_refs`。key_ref 格式与授权生命周期见 §3.10；客户端钥匙串桥未完成前，连接器第三方入口保持 blocker。
>
> **凭证键元数据与前缀（D9；2026-12-03 SEC3 M2 登记）**：`credential_keys[]` 元素＝`key/name/description/isRequired/isSecret/prefix`（`prefix` 默认空串；仅 http 声明使用，stdio 恒空）。`prefix` 合法域＝**无 CR/LF、可见 ASCII（0x20–0x7E）、长度 ≤32**；服务端生成面拒 CR/LF/超长（`CAPABILITY_CONNECTOR_CONFIG_INVALID`），制品扫描面（`ArtifactScanner`，非法制品拒入库 `CAPABILITY_MANIFEST_INVALID`）与内核解析面（`connector_directory`，拒 `CONNECTOR_MANIFEST_INVALID`）按同一前缀域 fail-closed（非字符串前缀同拒）。注入语义：`auth_type=bearer` 前缀强制 `Bearer `（忽略键元数据 `prefix`；已含同一前缀大小写不敏感不重复拼接）；`custom-header` 按声明前缀拼接一次；前缀仅在 http 运行时请求头组装时生效（stdio 声明恒空，不参与 spawn env），不改写条目值、不落清单/`.mcp`/日志。
>
> **上游请求 SSRF 边界（R1）**：来源代理目标主机须命中部署配置 `uwork.capability.sources.allowed-hosts`（政务内网镜像显式放行），回环地址仅在 `allow-loopback=true` 时放行（默认 false）；重定向手动跟随（最多 5 跳），每一跳重新校验目标，前端不直连外部域名。
>
> **删除与发布并发口径（R2 M3）**：上传/发布/删除共用能力行 `SELECT … FOR UPDATE` 锁并在锁内重读。串行结局：①删除先获锁→行删除，后发布/上传得 `CAPABILITY_NOT_FOUND`；②发布先获锁→版本 draft/retired→published（能力级仅 draft→published，**retired 保持 retired**），后删除按能力级 retired 仍可删该版本。**当前删除只判能力级 status、不要求全部版本退役**。是否加严「全部版本须 retired」或「retired 能力再发布应恢复能力级 published」＝**待裁决**；本次只登记现状，不改语义。
>
> **上传补偿边界（FINAL M3 修复后口径，2026-12-03 登记）**：上传失败（回调异常）或事务提交失败的归档补偿在**探针事务的能力行锁内**完成——锁行→重读 `versionExists`→确认不存在即删，删除发生在 `versionExists=false` 之后、行锁释放之前；并发同内容重传被同一把锁串行，不会在赢家提交后误删其归档。提交结果不明（重读为存在/探针事务失败）一律保留文件待对账，不误删已提交行引用的制品。
>
> **幂等与结果**：同步/导入请求必须携带 `Idempotency-Key`，服务端按“操作者 + key”写入 `business_capability_import_request`。请求哈希为去除 `Idempotency-Key` 后的规范化 JSON 的 SHA-256：对象键按字典序、数组保序、UTF-8、无空白；请求体不得含凭证值。同 key 同请求哈希返回首次结果；同 key 不同哈希返回 `CAPABILITY_IDEMPOTENCY_CONFLICT`；处理中重复请求返回 `CAPABILITY_IMPORT_IN_PROGRESS`。逐项独立事务，单项失败不中断整批；响应逐项给出 `success/error/warning`，已成功草稿按真实状态保留。

错误码（能力管理域，本节唯一登记）：`CAPABILITY_MANIFEST_MISSING`（制品缺 `capability.json`）、`CAPABILITY_MANIFEST_INVALID`（`capability.json` 字段非法或入口文件缺失）、`CAPABILITY_SYMLINK_FOUND`（制品含符号链接）、`CAPABILITY_VERSION_EXISTS`（同版本重复发布，版本不可变）、`CAPABILITY_NOT_FOUND`（能力或版本不存在/未发布）、`CAPABILITY_ICON_KEY_INVALID`（图标键不在本地注册表）、`CAPABILITY_EXTERNAL_SOURCE_UNAVAILABLE`（第三方来源不可用）、`CAPABILITY_EXTERNAL_ITEM_NOT_FOUND`（第三方条目不存在）、`CAPABILITY_EXTERNAL_ITEM_UNSUPPORTED`（条目缺可导入连接配置或形态不受支持）、`CAPABILITY_EXTERNAL_DUPLICATE`（名称已存在：`(kind,publisher,display_name)` 唯一冲突；同来源条目重复同步自 2026-12-04 起按更新/刷新处理，不再返回本码）、`CAPABILITY_EXTERNAL_IMPORT_FAILED`（单项导入失败，detail 给脱敏原因）、`CAPABILITY_CONNECTOR_CONFIG_INVALID`（连接器非敏感配置非法）、`CAPABILITY_IDEMPOTENCY_CONFLICT`（同一幂等键对应不同请求哈希）、`CAPABILITY_IMPORT_IN_PROGRESS`（同一幂等请求仍在处理中）、`CAPABILITY_CATEGORY_INVALID`（分类非法：多选/不存在/未发布/appliesTo 不覆盖，存量持有豁免）、`CAPABILITY_STAGING_NOT_FOUND`（插件暂存制品不存在或已消费）、`CAPABILITY_DRAFT_NOT_FOUND`（技能草稿工作区不存在）、`CAPABILITY_DRAFT_PATH_INVALID`（草稿文件路径越界或扩展名不在白名单）、`CAPABILITY_DRAFT_STATE_INVALID`（草稿态不符：published 未 revert 即编辑/非草稿即发布）、`CAPABILITY_SKILL_MD_INVALID`（SKILL.md 缺 frontmatter 或 name 非法）、`CAPABILITY_DELETE_STATE_INVALID`（能力含 published 版本未下架即删，409）、`CAPABILITY_ICON_UPLOAD_INVALID`（图标类型/尺寸/体积非法，400）、`CAPABILITY_ARTIFACT_MISSING`（制品对象缺失或不可读，500；存储后端返回缺失即映射，detail 只给 `capability_id@version`，不回显存储路径或对象键；服务端记 WARN）。

**制品存储口径（2026-12-05 登记）**：归档、图标、插件暂存、技能草稿工作区统一经 `ArtifactStorage` SPI 以**相对 POSIX 键**读写（键形态不变：`{capability_id}/{version}/{sha256}.zip`、`icons/{icon_key}.{ext}`、`staging/{uuid}.zip`、`drafts/{capability_id}/{path}`；无 DB 迁移）。后端由运行配置二选一：`uwork.artifacts.storage.type=local`（缺省）或 `oss`。
- local：`uwork.artifacts.local.dir` **必须为绝对路径**，启动即校验可创建/可写并记 INFO；空值或相对路径启动失败（相对路径随启动工作目录漂移，2026-12-05 审核实证导致制品与图标全量 404）。dev profile 不设默认目录（`UWORK_ARTIFACTS_DIR` 必填），建议落点为仓内 gitignore 目录（如 `uwork-server/artifacts/`）；服务端数据不占用客户端数据根族 `~/.uwork*`（data-root.md §1.3，2026-12-05 裁定）。
- oss：`uwork.artifacts.oss.endpoint` / `access-key-id` / `access-key-secret` / `bucket` / `key-prefix`（可选，桶内命名空间）/ `internal-endpoint`（可选，VPC 优先）；仅 `type=oss` 时绑定，缺凭证启动即失败，不降级到本地。
- 键校验：空键、绝对路径、反斜杠、盘符、`.`/`..`/空路径段一律拒（两后端同口径）；本地后端另做根目录包含性断言。
- 异常翻译：仅对象真缺失（本地非常规文件／OSS `NoSuchKey`）映射 `CAPABILITY_ARTIFACT_MISSING`；其余存储故障（IO／网络／凭证／非缺失服务端错）统一 500 `INTERNAL_ERROR`，不误报缺失、不回显对象键。OSS 前缀删除按 1000 键分批（SDK 单请求上限）；`key-prefix` 去首尾斜杠后经键校验，非法启动即拒；`storage.type` 仅允许 `local`/`oss`，非法值启动即失败。
- 内容预览与归档下载一律流式读（不整档入内存）；内容预览按顺序扫描 zip 定位入口文件。

## 3.18 内核本地端点登记（能力安装域；2026-11-23 阶段 5 Q-2 裁定登记——D-3 闭环）

> 内核 `uwork_kernel` 产品面在本地 HTTP（Unix 域套接字/回环）暴露 `/v1/**`，仅本机渲染层经 preload 白名单通道消费；与云端 `/api/v1/**` 端点分属两套命名空间，同受「先登记再实现」铁律约束。登记格式＝方法＋路径＋语义。

| 方法 | 路径 | 语义 |
|---|---|---|
| GET | `/v1/capabilities` | 本地安装清单（`business_capability_install` 视图：id/版本/origin/status/引用）；响应行 `enabled` 取自本机状态表 `business_capability_state`（§2.7.2/§3.11.1），缺行按启用并幂等初始化，不依赖云端；行增 `display_name` 与 `summary`（C8，2026-12-04：读安装目录清单 display_name 缺失回退 capability_id；summary 优先清单值，技能回退 SKILL.md frontmatter description，插件/连接器留空；与安装记录互校，读盘失败不阻断列表） |
| GET | `/v1/capabilities/{id}/detail` | **已安装详情（C7，2026-12-04）**：display_name/summary/version/origin/installed_at＋入口文件内容（固定入口文件、大小上限、truncated）＋连接器凭证键态（键名/描述/是否必填/是否已配置，零凭证值）＋插件组件清单；内容一律读本地安装目录（制品不可变 ⇒ 本地≡云端），不依赖云端可达；渲染层经 preload `capabilities.detail`→主进程 IPC `capabilities:detail` 消费（C9，沿用能力桥票据口径） |
| POST | `/v1/capabilities/install` | 发起安装 `{capability_id, version}`：经云端制品端点下载→`InstallerGuard` 三防校验→固定目录落位→operation 先持久化（§3.3.1/§3.3.3 状态机） |
| POST | `/v1/capabilities/{id}/uninstall` | 卸载（§3.9；界面二次确认；内核校验引用影响面并撤销装配副本；**不删除本机启停状态行**、不做云端偏好收敛，2026-12-08 裁定） |
| POST | `/v1/capabilities/{id}/enable` · `/disable` | 启停：写本机状态表 `business_capability_state`（§3.11.1）＋组织策略只读校验（策略外启用仍拒 `CAPABILITY_POLICY_DENIED`）；装配变化下一轮生效（§3.2.1）；经官方公开面增量装配/撤销既有工作区副本兑现下一轮生效（D11，撤销边界见 §3.2.1 探针） |
| POST | `/v1/capabilities/custom` | 创建自定义能力 `{kind, payload, origin:'custom', confirmed, method:'form'|'import'}`（§3.12；**通用确认门禁**：任何 origin 未经 confirmed=true 不落盘，红线在内核层强制；编辑＝同 `capability_id` 再创建走更新语义新版本；删除影响面经 GET /v1/capabilities 的 references 视图；2026-11-23 T-b06 语义回写、2026-12-06 门禁升通用） |
| POST | `/v1/capabilities/import/preview` | **导入预览（2026-12-06 生命周期整改）**：`{archive_path}` → `{kind, display_name, entries, authorization[]}`；消费内核 `parse_import_manifest` 纯函数（zip/目录同治），不落盘；必须先过 cache/ 白名单校验；authorization 逐项授权要素（连接器命令/args/URL/凭证键；技能名称/描述/入口与资源清单；插件组件绑定清单），零制品正文；渲染层经 preload `capabilities.importPreview`→主进程 IPC `capabilities:importPreview`（主进程仅传输暂存＋转发，零解析） |
| GET | `/v1/capabilities/migration/scan` · POST `/v1/capabilities/migration/import` | 旧根只读扫描/导入（§1.8；origin=migration；范围红线负例在内核层强制） |
| GET | `/v1/capabilities/operations` | 安装操作对账视图（§3.7 恢复协议状态：非终态操作/隔离区/quarantine） |
| PUT · POST | `/v1/connector-secrets` | 钥匙串桥内核端点（C2，§3.10 D12）：主进程全量推送 `{secrets: key_ref→值}`；只接受已声明 key_ref（未声明丢弃）；空值＝撤销；内核仅内存持有（不落盘/不写日志/零回显）；推送后触发装配刷新回调（http 活实例 `set_runtime_headers`）；POST 与 PUT 同义（主进程票据通道以 body 存在判定 POST）；单值上限 8KB |
| GET | `/v1/connector-secrets` | 声明键＋授权状态：逐连接器 `{capability_id, mcp_type, injectable, keys[]}`；keys 只含 key/name/description/is_required/is_secret/key_ref/target(env/header)/status(configured/missing)；零凭证值；injectable＝http 或无凭证键或 stdio 间接层可用（产品装配面经 cli 注 `kernel_base_url`→true）；未注内核地址的构造面 stdio 声明凭证仍 false＋`CONNECTOR_SECRET_INJECTION_UNSUPPORTED`；响应另含 `kernel_sync_pending`（本机已变更、内核待补推）与 `device_mismatch`（密文设备不一致，三态按 invalid 且禁推送） |
| POST | `/v1/connector-secrets/spawn-env` | stdio spawn-env 间接层取数（已实施，见下）：启动器凭一次性 spawn 令牌＋内核票据换 `{command, args, env}` 内存副本；令牌单次消费＋短 TTL；凭证值不落盘 |

**能力市场详情内容读客户端桥（T1-6，2026-12-04 补登；计划登记空洞按 C9 最接近模式扩展）**：渲染层经 preload `capabilities.versionContent(capabilityId, version)`→主进程 IPC `capabilities:versionContent` 代理云端 C2 消费面端点 `GET /api/v1/capabilities/{id}/versions/{v}/content`（§3.17；沿用能力桥登录态口径，令牌只留主进程、渲染层零凭据）；响应 `capability_id/version/kind/entry_file/content/size/truncated`，只含制品公开材料——技能入口全文按 Markdown 渲染并带截断提示，连接器/插件入口 JSON 结构化呈现（键名/key_ref、组件清单），零凭证值。

**平台公钥注入（2026-12-05 补登记）**：`UWORK_PLATFORM_PUBLIC_KEY` 由客户端主进程 spawn 内核时注入，值取主进程内置常量 `ARTIFACT_PUBLIC_KEY`（Ed25519 raw 32 字节 base64），可用同名环境变量覆盖；与更新包公钥（`updater.ts` 的 SPKI DER 常量）不是同一密钥，禁止复用。

**装配运行时增量与卸载影响面（2026-12-02 D11）**：安装/启用成功后经官方公开 `add_skill`（技能）/`add_mcp`（连接器，`ConnectorDirectory.scan`→`build_clients` 产物）把合格能力注入既有工作区；停用/卸载经 `remove_skill`/移除 MCP 撤销播种与 Agent 副本（必须覆盖真实会话工作区而非仅管理实例；种子/分区的公开撤销能力以钉版探针为准，未核证不能宣称全量撤销，验收见 §3.19.3）。连接器装配按启用∩安装∩组织策略交集逐能力构造，凭证运行时经钥匙串取数器注入（http 经 `set_runtime_headers`，stdio 更新触发进程重建）。卸载前内核校验 `references_json` 引用影响面并在确认文案展示；卸载不删除本机启停状态行，重装沿用用户上次显式选择；装配一律按本机有效集过滤，不静默装配停用能力。**安装路径单源（2026-12-08）**：插件一律经 `PluginInstaller` 七步（组件补装/链接/引用登记），技能与连接器经核心阶段机；`POST /v1/capabilities/install` 与自定义创建共用同一分派，市场与自定义不再分叉。

**账号级变更锁（R2 M2）**：`app` 创建单一 `asyncio.Lock` 并注入安装/卸载/启停路由；安装、启停、卸载串行执行，锁内复核启用集合与安装实体后再装配；卸载按事前元数据强制撤销（避免卸载后实体已清空而找不到副本漏撤销）。

**连接器凭证钥匙串桥（C2 已实施；2026-12-02 登记）**：主进程为凭证唯一真源（Electron safeStorage 密文落 userData `connector-secrets/{account_id}.enc`，载荷含 device_id＋key_ref 条目，按 account＋device＋key_ref 隔离；安全存储不可用不落盘、拒明文）；渲染层经 preload `capabilities:secrets:list/set/revoke` 只见键名/用途/授权三态（missing/configured/invalid）与更新时间，零回显；变更即全量推送内核内存（PUT /v1/connector-secrets），内核就绪补推。内核 `ConnectorSecretStore` 仅内存副本；http 经官方 `set_runtime_headers` 注入活实例（不入 `.mcp` 持久化）；缺授权拒装配报 `CONNECTOR_AUTHORIZATION_MISSING`（§4.6 复用）。错误码（本节登记）：`CONNECTOR_SECRET_INJECTION_UNSUPPORTED`（仅未注内核地址的构造面：stdio 声明凭证而间接层不可用，装配面逐项 fail-closed 上报，不静默注入；产品装配面已走启动器间接层）。

**stdio spawn-env 间接层（2026-12-02 拍板本期实施；已实施，真实边界登记）**：官方 `add_mcp` 会把 `StdioMCPConfig.env` 写入工作区 `.mcp`（数据根），与 §1.4 数据根零明文红线冲突，故 stdio 凭证不得经官方 env 面持久化。间接层口径：

- 装配面为声明凭证的 stdio 连接器构造**启动器命令**（产品随客户端分发的 `uwork-connector-launch`）替代真实 command 写入 `StdioMCPConfig`；`env` 置空；args 携 `capability_id`＋**一次性 spawn 令牌**（非凭证值、单次消费、短 TTL 120s、绑定 capability）＋**60s loopback 内核票据**＋`--kernel-url`。票据按非凭证处理、TTL 仅覆盖「add_mcp 建连→启动器取数」窗口，过期即无害；`.mcp` 落盘面零长期凭据、零凭证值。
- **stdio 凭证客户端不进 default_mcps 模板**（模板令牌会被多会话复用）：由每轮首见会话经 `ensure_session` 按会话播种启动器客户端（已有同名先 `remove_mcp` 换新令牌）；http 与无凭证 stdio 才进模板。
- **LRU 淘汰/重启恢复边界**：管理器淘汰重建工作区后，`.mcp` 恢复的声明含已消费令牌，官方重连会 skip/失败；每 workspace 实例首见会话集合为弱引用，重建后 `ensure_session` 自动重新播种（新实例新令牌，同名先 remove 再 add），重启经 `bootstrap`/启用面重签令牌恢复；不依赖进程级去重、不私改官方 `.mcp`。
- 内核内存 spawn 令牌登记 `{token, capability_id, issued_at, ttl, consumed}`；状态 pending→consumed/expired；重放/过期拒。
- 启动器 spawn 时调 `POST /v1/connector-secrets/spawn-env`（内核票据＋一次性令牌）换 `{command, args, env}` 内存副本（env＝name→凭证值），令牌即消费；随后以该 env **exec 真实命令**（command/args 来自 connector.json 非敏感面），凭证只存活于子进程内存环境。
- 凭证更新＝撤销旧 spawn 令牌＋经官方 `remove_mcp`/`add_mcp` 重建 stdio 客户端→新 spawn 取新 env（兑现需求 §8.5「stdio 凭证更新触发进程重建」）；撤销授权＝清空内存副本＋令牌失效，下一轮装配报 `CONNECTOR_AUTHORIZATION_MISSING`。
- 官方边界：仅用官方公开 `add_mcp`/`remove_mcp`/`StdioMCPConfig`（command 替换为启动器属公开配置面），不 monkeypatch、不私改官方 `.mcp` 写入逻辑、不导入私有模块（GUARDRAIL-14）；启动器与 spawn-env 端点为产品自研单一可替换模块族（同 §3.2.2 适配器口径）。
- 退役条件（保留）：间接层通过「stdio 凭证注入后数据根/`.mcp`/日志零明文」红验＋spawn 令牌重放拒负例（内核定向测试已覆盖，真机/浏览器走查待补）后，`CONNECTOR_SECRET_INJECTION_UNSUPPORTED` 退役（移除构造面 fail-closed 兜底，装配适用性判定统一走启动器）；在此之前构造面保持 fail-closed 如实上报。
- 验收 GWT（回指 US-CLI-36/37、需求 §8.5）：Given 声明凭证的 stdio 连接器已授权，When 装配并首轮调用，Then 经启动器 spawn 注入 env 成功调用且 `.mcp`/数据根/日志扫描零凭证明文；Given spawn 令牌已消费或过期，When 重放 spawn-env，Then 拒绝；Given 凭证轮换，When 推送新值，Then 旧令牌失效、stdio 进程重建后取新 env（下一轮生效）；Given 未授权，When 装配，Then 拒 `CONNECTOR_AUTHORIZATION_MISSING` 不静默。

---

## 3.19 消息能力引用与本轮装配（US-CLI-37/39/41/71/98，2026-12-04）

本节契约已实施（代码面与隔离库自检见 实施交接）；不改变 AgentScope 2.0.12、Electron/TS、Python/uv；启停真源为客户端本地（§3.11.1，2026-12-08 裁定）。验收真源为 [客户端故事](../../specs/client/README.md) 对应 GWT，取证见 能力装配与任务监控调研。

### 3.19.1 引用范围与目录

- `/` 是消息编辑入口，三类为技能、插件、连接器，不是市场导航或账号启停入口。引用只属于该消息对应的官方 `reply_id`；发送前用 `client_message_id` 关联，禁止另造 `run_id`。
- 保留既有合格默认能力集合；显式引用表示本轮必须完成该项装配校验，技能必须加载正文，不表示其他默认能力被禁用。下一条消息不自动带上引用；resume/answer 延续原 `reply_id` 的装配快照，不按当前输入框或当前目录重新选项。
- 目录读面复用安装记录、`capability.json`、`plugin.json`、本机启停状态、组织策略和连接器凭证状态，不以市场列表（目前限 100 条）代替本机可用目录。设备级与账号级安装都覆盖；同 ID 按既有设备级优先规则取实体并校验记录与目录一致。
- 新增只读 `GET /v1/capabilities/references?owner_type=draft|session&owner_id=…&space_id=…`：校验 owner/空间归属，返回安全候选 `capability_id/kind/display_name/summary/icon_key/version/origin/publisher?/selectable/unavailable_code?`；技能或组件运行名、磁盘路径、命令、URL 凭证与密钥不交 renderer。搜索和分类可在该安全目录内完成，不触发 MCP 业务调用。
- 已安装但停用、缺授权、组件冲突的候选：**停用项在内核响应层隐藏**——`GET /v1/capabilities/references` 不返回该候选，禁止前端 filter 或「隐藏/置灰二选一」（2026-12-07 走查裁定，2026-12-08 真源改本地后仍生效）；缺授权/组件冲突仍只读置灰并解释（能力已启用但当前不可用）；未安装不作为候选，策略外不暴露。选中后到发送/起轮前均须重验；任何显式引用失效（含引用后被停用）时阻止该次执行并保留草稿，不静默丢项继续回答。不影响普通目录读取、无关会话或内核启动。

### 3.19.2 消息数据与编辑边界

| 落点 | 目标契约 |
|---|---|
| send/edit-and-resend 的 `payload.content_parts` | 可选有序数组：文本项 `{type:"text",text}`；引用项 `{type:"capability",capability_id,kind}`，kind 仅 skill/plugin/connector；不接收客户端提供的路径、工具 schema、密钥或执行命令。未带此字段的普通文本消息不变。 |
| `payload.text` | 保留既有正文通道；带 `content_parts` 时必须等于其全部文本项按原顺序拼接的正文，引用名称不混进正文真源；空白正文不能仅靠标签发送。内核按已解析名称生成模型侧可读引用提示，不能用这个提示替代真实装配。 |
| `business_chat_dispatch.payload_json/payload_digest` | 有序 parts 与引用身份参与现有幂等摘要；同键异引用冲突。接受前校验结果和失败理由不得丢失；unknown 保留原命令只对账。 |
| 官方用户 `Msg.metadata` | 沿用 `client_message_id`，加入安全 `content_parts` 与内核生成的 `capability_references` 展示快照（ID、类型、发送时名称、图标键、版本、组件引用关系）。只作为历史展示/追溯，不把历史 metadata 当成下一轮授权。 |
| renderer 草稿 | 在现有 ChatWorkspace/useActiveChat 所有者内保存正文、parts、选中附件及发送状态；按账号＋owner 隔离，不新增消息 store。Sender 的词槽配置只用于初始化，变化回调取值，不把每次 onChange 返回数组重新灌回 slotConfig 导致重建光标。 |

发送确认受理后只清理原 owner 的对应草稿；明确失败完整保留；unknown 锁定原发送意图供核对，禁止自动换键重试。会话切换不把标签带到另一会话；退出/切账号清内存草稿，未发送内容不新增磁盘持久化。历史展示与最新用户消息编辑均恢复 parts 与选中附件；编辑确认仍走既有截断重发锁与新发送幂等键，提交即在渲染层乐观截断目标及其后消息并补本地用户行与助手占位，失败不回退、错误落在新消息（内核明确拒绝时对账一次权威快照显示真实历史；2026-12-05 编辑截断重发整改登记）。

### 3.19.3 官方装配与执行证据

- **技能**：经公开 `LocalSkillLoader.list_skills()` / `LocalWorkspace.list_skills()` 取得真实 `Skill` 与 Markdown，按能力 ID 关联，校验后装入该 Agent 实例的官方 Toolkit。显式引用在首次模型推理前实际读取正文，经公开中间件上下文面交给模型，记录「已加载」；只是列出名称/描述不算加载。只读加载不执行技能脚本，技能后续动作仍为普通工具调用。恢复原轮重用固定版本与加载证据，不能改用同名新内容。
- **插件**：复用 `PluginInstaller` 安装登记和 `plugin.json` 的 skills/connectors 组件声明、兼容版本与链接映射；组件实体仍从固定目录解析，不直接运行插件任意入口脚本。插件本体及所需组件分别通过安装、启停（本机状态表）、策略、凭证门；共享组件按 ID＋解析版本去重，并保留父插件引用边。零可装配组件、缺件或冲突必须可解释，不把插件误报成「未安装技能」。安装/卸载/启停的现有三类识别缺口须在同一能力域内补通；卸载插件不得删除组件的本机启停状态行。
- **连接器**：复用唯一 `ConnectorDirectory` → 官方 MCPClient → `ConnectorRuntime` 凭证注入；以真实 `list_tools` 与本轮 Toolkit schema 验证装配结果，不以 `add_mcp` 返回或进程启动即宣称工具可用。保留 http 运行时头与 stdio 一次性 spawn-env，不另建凭证路径。连接/工具发现失败显式报告，不自动调用业务工具测试「已使用」。
- **实例隔离**：每个官方 Agent 实例的能力输入固定为本轮快照；用户引用不修改工作区/会话/账号的持久启停设置。续接时按 `reply_id` 回读原快照；当前凭证撤销、组织禁用及安全硬拒仍即时阻止新执行。不能通过全局 `add/remove` 的临时来回切换实现本轮引用。装配快照应含版本/摘要及工具到能力的映射；正在运行的实体更新/卸载必须避免让快照悄悄指向新版本，无法保留原实体时明确失败。
- **同名**：展示名不是身份。官方 Toolkit 对同名 Skill 有后者覆盖行为，产品必须在进入 Toolkit 前确定唯一运行名并保存 `capability_id → 运行名` 映射（Skill 为公开 dataclass，可按其字段构造实例副本，不改安装文件）；不得依赖目录扫描顺序选择。同一连接器使用能力 ID 作为 MCP 名，保留工具真实命名映射，不能只按末尾工具名归因。
- **实际调用证据**：`TOOL_CALL_START` 是模型生成请求，不是执行；`TOOL_RESULT_START` 在拒绝/参数错误路径也存在，仍不能单独证明执行。内部工具以官方 `on_acting` 进入真实工具执行链的持久记录为准，结果结合同 `tool_call_id` 的 ToolResponse/ToolResultBlock；拒绝留为「已拒绝，未执行」。外部执行须匹配已提交调用和已校验回投，不能以请求到达冒充远端成功。
- 技能「已加载」与工具「已调用」是不同事实；插件显示已使用组件及其真实调用，不生成虚假的插件函数调用。已装配未使用是合法终态。所有真实执行保持原审批、计费和路径策略；严禁通过直接 `Toolkit.call_tool` 绕过普通工具权限检查。
- **全部能力路径使用同一有效集**：默认能力与显式引用都经过本机启停/安装/策略门，不能只重验引用项。新轮实例按有效集经公开 Toolkit/技能加载器构造实际可发现面，既有运行工作区不得保留可绕过停用的分区或 MCP。原 `workspaces()` 只枚举空 session 管理实例的撤销路径不能充当每会话工作区撤销；撤销是否覆盖种子、已装备分区和缓存以 §3.2.1 探针结论为准，不能以直接删官方私有目录补洞。下一轮停用隐藏与不可调用必须同时成立；当前在途快照沿用既定边界，凭证撤销/组织禁用仍即时阻止新调用。
- **新轮默认面过滤（2026-12-09 已实施，边界如实）**：本轮中间件按本机状态表重建该轮 Toolkit 的默认组——技能按官方去重身份（`SKILL.md` 去 BOM 后 UTF-8 的 SHA-256）识别、连接器按 `MCPClient.name`（＝`capability_id`）识别，停用项不进本轮可发现面；无停用项时不重建 Toolkit。该过滤只作用于**本轮实例的可发现面**，不做装配侧撤销、不碰官方 `skills/.seed`、不私删官方目录：`.seed` 探针已判定残留可达，故**不得据此宣称「停用即不可装配/不可调用」**。
- **过滤是当前唯一的隔离边界（2026-12-09 公开面穷举确认）**：官方 `app/_service/_toolkit.py:313/316` 把 `workspace.list_skills(agent_id)` 与 `workspace.list_mcps(agent_id, session_id)` 直接装进 basic 组，故 `.seed` 复活的分区副本**会**进入模型面，全靠本过滤拦下；装配侧撤销因公开面无安全组合而不实施（§3.2.1 钉版判定）。连接器面已有完整公开撤销组合（过滤 `default_mcps` ＋ 逐 (agent, session) `remove_mcp`），但存活会话实例的内存 `_mcp_specs` 不随 `.mcp` 更新，该窗口同样由本过滤兜住。
- **过滤已知失效边界（代码核对，未单独实跑，须在实现评审复核）**：①技能在分区内可写（`_base.py:420` 注释「Skills are writable in place」），agent 就地改写分区副本的 `SKILL.md` 后摘要变化 → 按摘要识别失效；②`ReferenceDirectory.disabled_skill_digests()` 以安装实体目录算摘要，卸载后安装实体不在（`installed_capability` 返回 `None` 即 `continue`）→ 新分区从旧种子复活的副本无摘要可匹配，不被过滤。两条都只影响「本轮可发现面」，不改变装配侧判定。
- **卸载后过滤身份丢失（2026-12-09 实跑核证，代号 B2）**：上条②已由探针实证。`references.py:284-296` 的 `disabled_skill_digests()` 对每个停用 ID 取 `installed_capability(cid)`，**卸载后安装实体不存在即 `continue`**，指纹集为空 → `filter_default_face` 返回 `None` → 本轮不重建 Toolkit。而官方 `skills/.seed` 独立于安装目录、只增不减（`LocalWorkspace.initialize()` 按 SHA-256 增量播种，不删除），卸载不清理种子 → **任何新出现或从未装备过的 `agent_id` 分区仍从种子整拷装备该技能**。实测（隔离数据根、只用公开面）：停用态下 `digests=1`、可发现面为空、`tool_schemas` 无 `Skill`；卸载后 `digests=0`、`action=未重建`、新分区 `list_skills()` 含该项、`tool_schemas` 出现 `Skill`、技能指令进入系统提示——**模型可见且可调用**。`on_acting` 的能力复核只覆盖 `self.fixed`（显式引用项），默认面不受其约束。**触发条件**：该技能曾在某个工作区实例 `initialize()` 时处于有效集（进过 `.seed`）。**反例**：从未进过 `.seed`（只经 `add_skill` 装进既有分区）的技能，卸载后新分区不复活。状态行按 §3.11.1 保留停用意图（`api/installer.py:313`），但该意图当前无法转化为过滤身份。特征化测试：`tests/capability/test_uninstall_revocation_probe.py`。
- **能力自述**：优先消费官方已提供的技能名称/描述发现与 `Toolkit.get_tool_schemas()`，仅把已核实的能力 ID/显示名/插件组件关系投影为产品语义，不另造独立发现服务/能力表。默认能力也在有效面中，显式引用的 monitor 为空不表示未装配。已安装但未就绪、缺凭证须区分，不能声称可调用；插件是组件组合而非虚构函数。
- **参数与观测边界**：官方负责工具参数修复、schema 校验、权限与执行。我方 `on_acting` 的能力归属、产物观测不得对全部工具原始 input 再做无保护严格解析而改变执行结果。安全校验在其所属边界继续失败即拒；非安全观测无法取得参数则不输出虚假证据、补 DEBUG 元数据，不能把观测失败升级为整轮失败。仅复用公开可得的规范化数据；公开面不足须在实施设计审核中明确，禁私有导入/二次修复器。

能力域新增错误码：`CAPABILITY_REFERENCE_INVALID`（parts/类型/身份非法，422）、`CAPABILITY_REFERENCE_UNAVAILABLE`（停用、零组件、组件缺件/冲突、发送后状态变化，**或引用目录读取组织策略失败**，409，安全 detail 指明引用与原因）、`CAPABILITY_ASSEMBLY_FAILED`（本轮目录解析/工具发现/技能加载失败，执行前阻断并记录失败项）。未安装、策略拒绝、连接器缺授权复用已有 `CAPABILITY_NOT_INSTALLED`、`CAPABILITY_POLICY_DENIED`、`CONNECTOR_AUTHORIZATION_MISSING` 等码，不输出原始异常、目录或凭证值。

