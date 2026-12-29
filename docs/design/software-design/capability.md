# 3. 能力安装与自定义能力

> 元信息：角色=域设计·能力安装面｜状态=基线 v4（2026-12-28 插件标准化重构：Agent Plugins 1.1.0 标准容器、共享提取无链接、版本约束保留、所有权闭环、组织空间门）｜更新=2026-12-28
> 上游：design README §2（REQ-CAPABILITY↔US 索引）、§1.3（目录位置唯一权威）、§2.3（ID 规范）｜关联：§4.3（专家绑定安装共用本流程）
> 本文件是「技能/连接器/插件如何装入本地固定目录并由 Agent 读取」的唯一设计落点。标准容器格式与组件治理登记见 §3.20。

---

## 3.1 固定目录与目录名

### 3.1.1 六个固定目录（位置唯一权威在 §1.3）

| 层级 | 目录 | 内容 |
|---|---|---|
| 设备级 | `<data_root>/capabilities/skills/<capability_id>/` | 市场与组织分发的技能（多账号共享、按 ID 去重） |
| 设备级 | `<data_root>/capabilities/connectors/<capability_id>/` | 市场与组织分发的连接器 |
| 设备级 | `<data_root>/capabilities/plugins/<plugin_id>/` | 插件本体（标准容器：plugin.json＋capability.json＋固定位组件与 com.uwork 扩展；无 links/） |
| 账号级 | `<data_root>/accounts/<account_key>/capabilities/skills/<capability_id>/` | 自定义技能（私有） |
| 账号级 | `<data_root>/accounts/<account_key>/capabilities/connectors/<capability_id>/` | 自定义连接器 |
| 账号级 | `<data_root>/accounts/<account_key>/capabilities/plugins/<plugin_id>/` | 自定义插件 |

- **目录名 = 能力 ID（`capability_id`）**，即 `short_id`（12 字符纯随机小写 base32，`^[a-z2-7]{12}$`，见 §2.3）——大小写不敏感文件系统（Windows/macOS 默认）上安全，URL 安全；人可读名称用 `display_name` 字段。
- 设备级与账号级目录同名不冲突（路径不同）；装配顺序设备级在前（同 ID 时以安装记录判定归属，见 §3.9）。

### 3.1.2 为什么双层

- 市场与组织分发能力可复用（同机多账号不重复下载），且组织策略要求企业能力实体在设备层统一管理。
- 自定义能力可能含私有内容（人设、脚本、数据），必须账号级隔离——同机其他账号不可读。

## 3.2 Agent 如何读取（官方机制实证 + 唯一适配模块）

### 3.2.1 技能：产品自持技能目录

技能不经过官方 `skill_paths` 播种与每 agent 分区副本。官方 `.seed` 模板只增不减、公开面无安全移除组合（特征化测试 `tests/capability/test_seed_revocation_probe.py`），无法兑现「停用后不可见、不可调用」。产品自持账号级技能目录 `accounts/<key>/skills/<capability_id>-<artifact_sha256_12>/`（§1.3）：内容是安装实体的只读物化副本，按内容寻址，不设清单文件。安装实体 `capabilities/skills/<id>` 对模型工具是读黑名单硬拒区（§8.5），技能正文与附属文件只从自持目录暴露给模型。

- **唯一有效集**：安装记录已安装 ∩ 实体可用 ∩ 本机启停真源（无行＝启用，§3.11.1）∩ 组织策略（§3.11）。候选项、默认面、显式引用共用同一解析结果，不得各算各的。已安装技能为空时不读取组织策略。
- **可见性不变量**：模型可见技能只由有效集决定。磁盘上的任何残留（旧 `.seed`、旧分区、自持目录里的多余文件）都不参与判定；自持目录可整目录删除，下次对账重建。
- **对账**：每轮工作区列举技能时幂等执行一次——补缺失或过期的条目（制品摘要变化即新条目）、删除不在有效集的条目；并发对账经目录自身锁串行。安装器对实体的切换是原子改名：切换窗口内物化失败则本轮跳过该技能并记日志，下一轮自动补齐；条目损坏（正文不可读）时删除并重建。组织策略读取失败按装配失败处理（fail-closed），与带显式引用的轮次一致。
- **官方面**：不向 `LocalWorkspace` 传 `skill_paths`，播种自然关闭；产品覆写公开的 `list_skills()` 返回有效集。官方 `add_skill` / `add_skill_archive` / `remove_skill` 在产品中不使用，其分区写入不进入可见面；旧分区 `agents/<agent_id>/skills/` 由内核启动时清理。连接器面 `.mcp` 持久化已关闭（§3.2.2），`initialize()` 不恢复/不写 `.mcp`。
- **生命周期**：停用、卸载后下一轮不可见、不可调用，物化条目一并删除；升级后新摘要即新条目，旧内容不可能残留；重启、换账号无状态，按有效集重建。卸载不删启停状态行（§3.11.1），重装沿用上次显式选择。
- **在途边界**：本轮技能正文是轮初快照，附属文件实时读取；其他会话下一轮对账删除条目后，在途轮读取该文件会失败；升级时在途轮读到新版本附属文件。
- **运行名**：默认面保留 `SKILL.md` 声明的原始名；该名在有效集内不唯一、或恰为其他有效能力的回退名时，冲突各方统一改用 `cap_<capability_id>`；显式引用沿用 `cap_<capability_id>`。
- **连接器面**：`default_mcps` 仅 stateless http 模板；全部 stdio 由会话预热注入（§3.2.2）；`.mcp` 不持久化；停用/卸载由运行时对已跟踪会话移除声明并关闭进程，存活实例窗口由本轮默认面按名过滤兜住。

### 3.2.2 连接器：自研适配模块（唯一、可替换）

官方 MCP 无目录装载机制（`default_mcps` 是 MCPClient 实例列表、`.mcp` 是会话级 JSON 声明）【实证：`workspace/_base.py:932`】。自研**连接器目录适配器**（单一模块 `connector_directory.py`，职责边界：扫描 → 构造 → 注入）：

```
扫描 connectors/ 下每个 <capability_id>/connector.json（清单：MCP 类型 stdio/http、
命令或 URL、启动参数、认证方式 auth_type（none/bearer/custom-header，oauth2 预留）、
所需凭证 key_ref（name→key_ref 映射）与键元数据、权限声明）
  → 构造 StdioMCPConfig / HttpMCPConfig（官方类型）
  → http 经 default_mcps（新工作区播种）与 add_mcp（已分叉会话补齐）注入；
    全部 stdio 经会话预热「锁外并行 connect()（单连接器 30s 硬超时）→ add_mcp(已连接)」注入
  → 凭证运行时从 OS 钥匙串取（§3.10），目录内不落任何凭证
```

- **状态真源与持久化**：连接器声明真源＝启用目录＋启停状态表；`SpaceExecutionWorkspace` 覆写官方 `is_persistent=False`，关闭 `.mcp` 读写，会话声明由运行时按内存跟踪（`workspace → (agent, session) → 声明名集`＋就绪规格快照）按需重建（新会话/缺失声明/规格变更），避免多会话 workspace 实例共享 `agents/<agent_id>/.mcp` 的丢更新竞态；旧 `.mcp` 文件不再读取并于启动时清理。技能自持目录与插件装配不依赖 `.mcp`。
- **会话预热与轮内 join**：会话读路径（快照/发送）与轮内 `ConnectorRoundMiddleware.list_tools()` 触发预热；各连接器单飞异步连接（锁外）并登记独立状态与退避（1s 起 ×2、上限 60s，成功/刷新/spec 变更重置）。轮内 join 共享一个 10s 截止时间（不按连接器累加），到期不取消后台连接，本轮缺失并记 `degraded` 原因（`预热未完成`/`预热超时`/`连接超时`/`凭证未授权`/`连接失败`），后续轮自动恢复；预热任务随 app shutdown `aclose` 取消。规格变更（同 ID 更新）后下一次激活按就绪规格快照对比并重建。
- **失败与刷新语义**：connect 超时/失败关闭新副本（不写声明）；连接/登记后校验 `spec_revision` 与规格，过期即回滚关闭；凭证刷新对已跟踪会话按「移除旧声明 → 新副本 connect → `add_mcp`」重建 stdio 并刷新 http 运行时头，失败带 `refresh` 标记上报；对 SSE 连接器按「移除旧声明 → 按新凭证重建客户端（携带初始 headers）→ `add_mcp`」重连生效（官方 `set_runtime_headers` 拒绝 SSE）。未就绪的连接器不进入官方声明，正常单会话路径下官方 `list_mcps` 不再触发无超时冷连接（团队共享工作区 LRU 淘汰残留边界见 §8.17.8）；显式引用连接器未就绪时能力装配记 `degraded` 快照继续（§3.19.3），其他装配错误仍阻断。

- **传输与认证声明（2026-12-28 S1-B 登记；官方机制实证）**：`connector.json` 的 `mcp_type=stdio` 传输固定为 `stdio`（`transport` 若声明须为 `stdio`）；`mcp_type=http` 增显式 `transport ∈ streamable-http|sse`（缺省按官方 URL 路径启发式归一化为显式值）。官方 `HttpMCPConfig` 无 `transport` 字段，`MCPClient` 仅按 URL 路径后缀（`/sse` 或 `/messages/`）判定是否走 SSE；为避免显式 `sse` 被官方误走 streamable-http（或反向），解析面校验声明 `transport` 与官方 URL 路径启发式一致，不一致即拒 `CONNECTOR_MANIFEST_INVALID`（fail-closed，不改写 URL、不 monkeypatch 官方）。`auth_type` 优先取清单显式值（none/bearer/custom-header，oauth2 预留拒）；清单缺失时由 `headers_key_refs` 推导：含 `Authorization`（大小写不敏感）→`bearer`，其余非空 header →`custom-header`，无 →`none`；标准容器 `mcp.json` 提取时由 `headers` 声明推导：`Authorization` 值以 `Bearer` 开头 →`bearer`，其它自定义头 →`custom-header`，无 →`none`；只存 `key_ref` 与推导结论，不存凭证值。
- **SSE 凭证注入（2026-12-28 S1-B 裁定，官方机制实证）**：官方 `MCPClient.set_runtime_headers` 对 SSE 客户端显式拒绝（`ValueError`：仅 Streamable HTTP 支持运行时头），SSE 的请求头只能在建立连接时经 `HttpMCPConfig.headers` 传入并固定；因此 SSE 连接器凭证在构造客户端时从钥匙串取数写入内存配置（`HttpMCPConfig.headers`，不落盘——产品 `SpaceExecutionWorkspace.is_persistent=False` 关闭 `.mcp` 持久化，目录/日志零明文），凭证轮换/撤销经「移除声明 → 按新凭证重建客户端 → `add_mcp`」重连生效；streamable-http 继续走官方 `set_runtime_headers` 活实例刷新，二者不混用。SSE 仅在 URL 路径以 `/sse` 或 `/messages/` 结尾时可用（官方判定），不满足按上条拒清单。

适配器是**唯一**允许触碰连接器目录结构的模块（对应基线「自研集中在单一可替换模块」要求）；AgentScope 升级只影响此一个文件。

### 3.2.3 插件：标准容器与资源

插件是 Agent Plugins 1.1.0 标准自包含容器：`capability.json` 为治理权威（`version`/`display_name` 以此为准），`plugin.json` 为标准纯净闭包，技能/连接器/hooks 组件位于标准固定位（`skills/<name>/SKILL.md`、`mcp.json`、`hooks.json`），`com.uwork/` 承载标准外组件（命令/子代理/CLI）；未知顶层字段报告忽略非致命，其余 schema 违例致命拒 `CAPABILITY_MANIFEST_INVALID`。格式、短 ID 铸造、扩展命名空间与 PLUGIN_DATA 数据位完整登记见 §3.20。

其中技能/连接器组件在安装时**共享提取**为固定目录一等公民能力（`skills/<capability_id>/`、`connectors/<capability_id>/`），由 `references_json` 引用边承载所有权（含 `account_id` 与 `compat_range`）；插件本体不建 `links/` 目录、不产生符号链接。Agent 永远只读三类固定目录，不直接读插件内组件——保证「由 Agent 直接读取」的路径统一。hooks/命令/子代理/CLI 属插件绑定组件，不提取：命令/子代理/CLI 随插件本体留在 `plugins/<plugin_id>/com.uwork/`，hooks 留在插件根 `hooks.json`（§3.20.8）。

## 3.3 安装流程

### 3.3.1 单个技能/连接器（市场或自定义导入）

**能力包唯一契约（2026-11-30；2026-12-28 补入口清单 `name` 声明与标准插件容器）**：zip 根目录必须包含 `capability.json`，不再接受 `manifest.json` 作为第二清单。必填字段为 `capability_id/kind/version/display_name`；可选字段为 `icon_key/source/permissions`、`summary`（**作者声明面**，2026-12-04 D9：市场能力展示以云端 DB 为准，本字段服务 custom/本机能力与离线回退；`capability_id` 须符合 §2.3 短 ID，`version` 须为语义化版本，`kind` 仅允许 `skill/connector/plugin`。入口文件固定为 skill=`SKILL.md`、connector=`connector.json`、plugin=`plugin.json`。服务端上传扫描、第三方转换器与客户端安装器必须校验同一结构；未发布阶段不做双清单兼容。kind=plugin 时 `plugin.json` 必须是 Agent Plugins 1.1.0 标准容器闭包（§3.20；缺失 `$schema`、name 非法、未知顶层字段忽略、技能 name 与目录同名、mcp.json 显式 transport 等；违例拒 `CAPABILITY_MANIFEST_INVALID`）。

**入口清单 `name` 声明（2026-12-28 登记）**：能力声明名取入口文件——skill=`SKILL.md` frontmatter `name`（必填，既有）；plugin=`plugin.json.name`、connector=`connector.json.name`（可选，缺失回退 `capability.json.display_name`）。`name` 存在时须为字符串、trim 后非空、≤128，畸形拒 `CAPABILITY_MANIFEST_INVALID`（内核解析面拒 `CONNECTOR_MANIFEST_INVALID`／`CAPABILITY_MANIFEST_INVALID`）；服务端 `ArtifactScanner` 扫描与内核安装器同锚。

**两平面所有权与覆盖优先级（2026-12-28 登记）**：`business_capability` 行分两平面——**制品面**（版本不可变，运行时事实源）：SKILL.md(`name`,`description`)、connector.json(连接配置+`name`)、plugin.json(组件+`name`)、capability.json(作者 `summary`)；**目录面**（`business_capability` 行）：身份锚点 `capability_id/kind/publisher` 不可改；**派生镜像** `name`+`summary` 随制品/来源自动刷新（提取单源在服务端 `ArtifactScanner`，经 `uploadBytes` 统一回写，覆盖上传/同步/导入/发布全链路）；**运营覆盖** `summary_override`（nullable）优先于派生 `summary`，制品刷新不清除，经 `PUT /info` 提交空串清除恢复自动；**运营展示** `display_name/category_code/icon_key` 仅经 `PUT /info` 变更，制品写入不覆盖。对外 `summary`＝`COALESCE(summary_override, summary)`；管理面另回 `summary_override` 供判覆盖态；`name` 下发管理面与市场消费面详情，客户端列表/卡片标题仍用 `display_name`、详情页在与展示名不同时展示声明名 `name`。`PUT /info` 的 `summary` 键未携带＝保持既有覆盖，携带空串＝清除，携带非空＝写覆盖；`display_name`/`name` 上限统一 128。`name` 不设唯一键；身份唯一键仍为 `(kind,publisher,display_name)`。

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

**错误码登记（内核安装器域，本节；云端能力管理域码见 §3.17，2026-11-23 阶段 5 T-b01 登记）**：`CAPABILITY_ARCHIVE_INVALID`（制品不可解包/损坏/文件不存在）、`CAPABILITY_ARCHIVE_DEEP_PATH`（zip 深路径/绝对路径/路径逃逸）、`CAPABILITY_ARCHIVE_BOMB`（解包总体积/单文件/压缩比/条目数超限的炸弹判定）、`CAPABILITY_DIGEST_MISMATCH`（制品摘要与预期元数据不符）、`CAPABILITY_SIGNATURE_INVALID`（平台/自签签名验证失败）、`CAPABILITY_SAME_VERSION`（同版本重复安装或更新，US-CLI-38 同版本不可覆盖）、`CAPABILITY_OPERATION_IN_PROGRESS`（同能力存在非终态安装操作，互斥用户可见面）、`CAPABILITY_ARCHIVE_LOCATION_INVALID`（安装端点收到的制品路径不在数据根 cache/ 白名单内）、`CAPABILITY_INSTALL_SWITCH_FAILED`（同卷 rename 切换或回退失败，恢复协议接管前不猜测内容）。复用关系：制品含符号链接＝§3.17 `CAPABILITY_SYMLINK_FOUND`；清单缺失/非法＝§3.17 `CAPABILITY_MANIFEST_MISSING`/`CAPABILITY_MANIFEST_INVALID`（标准插件容器闭包违例同用 `CAPABILITY_MANIFEST_INVALID`）；未安装＝§4.10 `CAPABILITY_NOT_INSTALLED`。内核本地端点按 §3.18 登记消费（安装入口收 `{capability_id, version, archive_path, archive_sha256?, origin?, scope?}`——制品下载由客户端主进程编排入 cache/ 后交内核，属 §3.18 语义的实现分工，非契约分叉）。**签名强制口径（2026-11-23 复审轮 H-2 裁定登记）**：origin=marketplace 的安装必须携带制品 `signature` 且装配已注入平台公钥（env `UWORK_PLATFORM_PUBLIC_KEY`〔Ed25519 公钥 base64〕，主进程启动注入），任一缺失拒 `CAPABILITY_SIGNATURE_REQUIRED`（本节新码；fail-closed 不降级放行）；非市场源（local/custom/organization）不要求签名、按原路径校验。签名覆盖面＝制品 **sha256 摘要字节**（hex→bytes；云端 ArtifactSigner 与内核验签同约定，跨域一致性由两侧测试共锚）。安装入口载荷相应增 `signature?` 字段（marketplace 源必填；客户端下载编排自制品下载响应头 `X-UWork-Signature` 透传）。

### 3.3.2 插件安装（七步）

```
1 校验：平台签名（市场）或自签（自定义导入）+ 清单 schema（capability.json）+ 标准容器
  闭包校验（plugin_manifest 单源：plugin.json/mcp.json/skills 固定位）+ 安全扫描
2 解包：临时目录解包，三防校验
3 共享提取（标准固定位：skills/ 每技能、mcp.json 每 server）：
    确定性铸造组件短 ID（§3.20）；查固定目录同 ID：
      · 未安装 → 共享提取：生成确定性组件归档（技能＝原目录文件＋合成 capability.json；
        连接器＝mcp.json server 归一化合成 connector.json＋capability.json）→ 经核心
        阶段机装入固定目录（origin=plugin_component，origin_ref=plugin:<plugin_id>）
      · 已安装且版本满足 compat_range → 跳过提取（同 ID 兼容复用；同 archive_sha256
        为同内容强判据，只补引用边）
      · 已安装但版本不满足 compat_range（见 §3.8）→ 冲突态：保留本地已装、记录冲突、
        不降级不覆盖，安装继续（不阻断；不写引用边）
4 插件本体 → 原子 rename 到 plugins/<plugin_id>/（标准容器全部文件与 com.uwork 扩展）
5 登记组件清单：无链接（§3.4 无链接机器）；组件清单由标准容器目录推导（skills/mcp.json/
  com.uwork 的 path＋kind），不另设 DB 列
6 写安装记录：插件条目 + 冲突记录；各提取组件的 references_json 追加引用边
  {kind:plugin, ref_id:plugin_id, account_id, compat_range}（幂等去重）
7 通知装配刷新（下一会话/重启内核后生效；运行中会话不中断）
```

标准容器闭包解析发生在第 3 步（本体提交前）：非法标准清单在插件本体与组件落盘前即拒（零残留）；组件先于本体提交，本体提交失败时已提取组件保留为待确认孤儿（§3.3.3）。

### 3.3.3 安装状态与回滚

- 三轴分离：`business_capability_install.status` 仅 `installed/broken/uninstalled`；启停状态来自本机账号库 `business_capability_state`（§2.7.2/§3.11.1，无云端偏好）；授权来自钥匙串凭证有效性与组织策略（组织策略仍读云端），不借物理 status 存启用列表。
- `business_capability_install_operation.stage` 唯一阶段机：`downloading → verifying → staging → installing → committed`，失败恢复旧版或确认无可用版本后才记 `failed`；恢复未完成仍保留当前阶段+error，不能标终态后被清理器扫掉。
- operation 与 install 按 scope 同库：device 在 install.db，account 在 platform.db；两库不假称跨库原子事务。插件每个组件先独立提交，再提交本体与引用；中断后已装组件保留待确认孤儿，不能误删共享组件。插件未完整提交不得装配。
- 更新保留旧版到切换且保留可回滚备份直到 SQL 提交；卸载也先持久化 operation，再移至备份位、写 uninstalled、最后确认回收。启动与安装前按 §3.7 对账。

## 3.4 无链接与所有权（references_json）

- **无链接机器**：插件目录不建 `links/`、不创建符号链接/目录联接/复制副本；原「插件目录内链接 → 固定目录实体」方案与 Windows 复制+mapping 降级已整体退役（2026-12-28 裁定：注销旧链接安装器的建链/自检/逃逸与补装冲突协商能力）。
- **所有权载体**：组件实体只在固定目录；组件安装行 `references_json` 的引用边 `{kind: plugin|expert|direct, ref_id, account_id, compat_range}` 是唯一所有权登记。插件安装写 `kind=plugin` 边（含 `account_id` 与 `compat_range`），卸载按 `account_id` 释放对应边；`direct`/`expert` 边独立保留。
- **Agent 读取路径**：仍只有 §3.1.1 的固定目录；插件详情页与卸载去向确认均从标准容器目录＋引用边推导，不依赖任何链接。
- **固定目录纯净性**：固定目录内禁止出现任何链接（§3.6③ 保留不变量）。

## 3.5 操作系统差异

无链接机器后不再存在链接创建/降级差异：各平台统一「固定目录实体＋references_json 引用边」，无符号链接、目录联接、复制回退或 `links.json`；`CAPABILITY_LINK_FAILED` 随链接创建路径一并退役（不再产生）。

## 3.6 与安全规则的冲突化解（基线 H-11 / UC-WS-04 语义收窄）

| 规则 | 原语义 | 新语义 |
|---|---|---|
| 制品含符号链接即拒 | 解包/上架时发现制品内容含链接 → 拒 | **保留不变**（制品是不可信输入） |
| 写操作遇符号链接必拒 | 工具写路径含链接 → 拒 | Agent 工具的工作区路径校验一律拒绝链接（工作区内不存在安装器链接；插件安装不再创建任何链接） |
| 固定目录禁链接 | — | **保留**：固定目录内禁止出现任何链接（Agent 读取路径纯净性不变量，启动自检强制，`CAPABILITY_LINK_IN_FIXED_DIR`）；引用边是所有权唯一登记，无链接 self-check/逃逸校验面 |

错误码登记（本节，2026-12-28 插件标准化修订）：保留 `CAPABILITY_LINK_IN_FIXED_DIR`（固定目录内出现链接——读取路径纯净性不变量违例）；`CAPABILITY_LINK_ESCAPE`、`CAPABILITY_LINK_UNREGISTERED`、`CAPABILITY_LINK_FAILED` 随链接机器退役删除，不再产生。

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
  · 插件本体已提交（installed）但组件引用边未登记（半写态）→ 按插件标准容器
    discover_components 重派生引用边（幂等；account_id 取安装账号），不静默丢所有权
  · 固定目录内出现链接 → 记不变量违例告警（§3.6③）
```

实现前与功能验收：在每次阶段落库、旧版移备份、新版 rename、SQL 提交前后注入崩溃；重启后只能得到旧版可用/新版可用/明确 broken，不能把混合目录标 installed。无操作表引用且已终态的 staging 才可清理；quarantine 无 TTL 自动删除。

**启动对账与复验排除备份（2026-12-29 登记）**：账号运行时启动（`init_databases` 完成账号库与设备库初始化后）即调用 `recover.reconcile(data_root, account_dir)` 执行本协议，与安装前对账同一单源（不再仅安装前触发）；分支⑦ 内容复验按 `uwork-install.json` 逐文件摘要比对时排除运行时版本备份目录 `.uwork-versions/`（常量单源 `installed.VERSIONS_DIRNAME`，由自定义能力编辑/回滚后留档写入，刻意不进入制品清单）——属运行时备份而非制品纳入清单，避免自定义技能/连接器导入或编辑后下次对账被误标 broken；市场与插件提取组件不受影响。

## 3.8 「已安装」判定与版本冲突

- **判定口径：ID + 兼容版本区间**（不是只比 ID）：组件声明 `capability_id + version + compat_range`（标准容器由 plugin_manifest 推导：组件 version＝插件治理版本，compat_range 默认精确 pin；`extensions.com.uwork.component_compat` 可显式声明区间，§3.20）；固定目录存在同 ID 且其已装版本满足 `compat_range` → 已安装。
- 版本冲突（已装版本不满足插件声明区间）：**不降级、不覆盖**本地已装版本；记录冲突（安装记录 `conflict` 字段 + 界面提示「插件 X 期望 ≥2.0，本机为 1.5，已保留 1.5」）；用户可选「升级组件」（走更新流程，先装新版再切）。冲突态在安装时落 `conflict`，运行时由 `references.resolve()` 判定插件 `selectable=False` 并给显式不可用原因（组件缺失、停用、未授权或版本冲突），不降级不跳过。
- 高版本也必须严格满足 `compat_range`；不能假设向后兼容。不满足则记录冲突并禁止该不兼容绑定装配；插件实体可装完但缺件状态明确。验收包含「已装 3.0、要求 >=1.0 <2.0」不得跳过为兼容。
- **约束保留与波及**：引用边 `compat_range`（含 `account_id`）与运行时装配门（§3.19.3）为版本治理保留面（2026-12-28 裁定 DEC-1）；专家绑定定版（`api/expert.py` 以 binding 的 `compat_range` 选择版本并定版）沿用同一约束语义，不受标准容器迁移影响。
- **内容身份与运行时钉扎**：去重/物化锚＝组件安装行 `archive_sha256`（确定性组件归档摘要；skill_store 物化目录名同源）；运行时在途快照钉扎＝`references.resolve()` 计算的入口文件（marker）摘要 `digest`，两者职责不同。同 ID＋区间满足视为已装复用（不覆盖已装内容）。
- **同版本不同内容去重语义（2026-12-28 S1-B 评估结论，细化接受）**：组件共享复用以「确定性组件短 ID（kind+name）＋已装版本满足 `compat_range`」为准；版本号相同（精确 pin 或已装版本落在区间且与声明版本相同）时，安装器再比对确定性组件归档的 `archive_sha256`：相同＝同内容强判据，只补引用边（skipped）；不同＝同版本内容漂移，按版本冲突态处理（记录 `conflict`、不覆盖已装内容、不写引用边，插件运行时 `selectable=False`），不静默复用其他内容。已装版本与声明版本不同但满足 `compat_range` 时按 DEC-1 版本治理复用（不要求内容一致）；`archive_sha256` 仍是组件内容身份与物化目录名来源。

## 3.9 卸载与孤儿处理

| 操作 | 行为 |
|---|---|
| 卸载插件 | 只删 `plugins/<plugin_id>/`（无内部链接）；按 `account_id` 释放各组件 `references_json` 中该插件的 `kind=plugin` 引用边；固定目录组件实体保留 |
| 组件去向 | 卸载响应返回 `kept_components`（仍有其他引用或独立启用的保留组件）与 `orphaned_components`（无剩余引用即成孤儿的组件）；界面确认后按去向展示（不自动删） |
| 提取组件归属 | 安装记录 `origin=plugin_component`；首次卸载释放全部引用后 `origin_ref` 改写为「独立安装 · 原由插件 X 补装」；能力管理页显示为独立能力（带来源徽标） |
| 孤儿判定 | `origin=plugin_component` 且 `references_json` 无任何 plugin/expert/direct 引用边（`[]`）且用户未单独显式启用（本机状态表无 `source='user'` 的启用行）→ 标记孤儿；多账号未同步/未知引用视为仍引用，禁判孤儿 |
| 孤儿清理 | 不自动删除；内核孤儿清理端点（§3.18 `GET /v1/capabilities/orphans` 列清单与磁盘占用；`POST /v1/capabilities/cleanup-orphans` 确认后逐项走安装器卸载并删固定目录）；执行前重扫，非孤儿拒 |
| 插件绑定组件状态（DEC-3） | 插件绑定组件（hooks/命令/子代理/CLI，S2）启停身份键为 `plugin:<plugin_id>:<component_path>`，与提取组件同存账号级 `business_capability_state`；卸载插件清理该前缀绑定状态行，提取组件的状态行保留（§3.11.1） |
| 卸载单个能力 | 删固定目录 `<capability_id>/` + 安装记录置 `uninstalled`（保留历史）；正在引用该能力的插件/专家详情页提示「组件缺失」 |

**引用存储契约**：安装行 `references_json` 为完整引用登记数组，每项 `{kind: plugin|expert|direct, ref_id, account_id, compat_range}`。plugin 引用边由插件安装写入各提取组件（`{kind:plugin, ref_id:plugin_id, account_id, compat_range}`），卸载按 `account_id` 释放；expert 引用由账号 `business_expert_install.bindings_json` 派生（disabled 仍保留，purge 才释放）；direct 为用户显式安装引用，不能由「插件卸载后来源徽标」伪造。设备级安装行记录各账号引用（按 `account_id` 区分），账号层引用在本账号库；账号未加载/同步状态未知视为仍被引用，禁止猜为孤儿。跨库登记先保守添加、提交引用源后对账移除；清理前重新扫描各已知账号的引用源及云启用清单缓存，未同步/未知即禁止自动判断无引用。卸载只释放对应引用；唯一物理目录被其他引用使用时保留。

## 3.10 凭证（红线）

- 固定目录（技能/连接器/插件）**任何凭证不落盘**：连接器清单只存 `key_ref`（OS 钥匙串条目引用）；运行时由适配器从钥匙串取。
- 官方 `CredentialRecord` 已实证明文落本地库（§1.4）：禁用官方明文存储。网关凭证只存占位串，真实令牌由 `RuntimeAuthState` 在构造模型时解析；连接器凭证仍按 OS 钥匙串引用。
- **key_ref 格式**：逻辑引用固定为 `uwork:connector:{capability_id}:{credential_key}`；`credential_key` 仅允许 `^[A-Z][A-Z0-9_]{0,63}$`。实际钥匙串条目由主进程按 `account_id + device_id + key_ref` 隔离，包内不出现账号或设备标识。`env_key_refs/headers_key_refs` 为 **name→key_ref 的 JSON 对象映射**（环境变量名/请求头名 → key_ref），**不得为 key_ref 字符串数组**（2026-12-02 纠错：服务端生成与内核解析同锚，数组形态在内核扫描面拒 `CONNECTOR_MANIFEST_INVALID`）。**钥匙串载体（2026-12-02 D12）**：主进程 Electron `safeStorage`（OS 级加密，BYOK 先例）按 `account_id + device_id + key_ref` 隔离存储；OS 原生钥匙串条目为演进位。
- **授权状态**：`missing`（未授权）、`configured`（已授权且可用）、`invalid`（凭证无效/过期／本机密文不可读／设备绑定不一致）。撤销密钥后回到 `missing`；轮换覆盖同一 key_ref，不改能力包版本。授权界面只展示键名、用途、状态与更新时间，永不回显值。
- **凭证存储同步与设备绑定（R2）**：safeStorage 密文载荷含 `device_id`＋`pending_push`（待补推标记）；录入/轮换/撤销后全量推送内核，推送失败持久化 `pending_push=true`，内核就绪或下次变更自动补推、补推成功清除标记；设备不一致＝`invalid` 且**禁推送**，撤销返回 `409 SECURE_STORAGE_DEVICE_MISMATCH`（须重新授权覆盖；录入/重新授权可用当前设备覆盖不可信密文，不按本机撤销处理）。
- **跨账号边界（CRED3 B1/M1 修复后口径，2026-12-03 SEC3 登记）**：主进程内核票据签发在 `ensureKernel()` 之后、发起请求之前**同步**复核内核运行时账号＝载荷账号（`expectedAccountId`），不一致即拒签（409）且零请求、零跨账号写入；禁止空账号主体回退签票。就绪补推与退避重试以**内核运行时账号**为锚（登录落定前亦可补推本账号既有凭证），迟到就绪回调（运行时已切走）不推送；凭证刷新失败（活实例列举/请求头注入）由推送端点回 `502` 如实上报，主进程保留 `pending_push` 重试，不以 200 掩盖未注入。
- **退出重启屏障（FINAL M1 修复后口径，2026-12-03 登记）**：普通 IPC 的 `ensureKernel` 必须等待 `runtimeRestart`（退出触发的 stopLocked→引导运行时重启）完成后才发内核请求，避免打到正在退场的旧端口；**仅**账号运行时启动中（`supervisor.start` 内部回调的 onReady 调用链）显式豁免（start 等 onReady、onReady 等排在其后的重启会互锁），不以 account 非空全局跳过等待。
- **刷新/重建失败标记（FINAL M2 修复后口径，2026-12-03 登记；2026-12-25 补充）**：凭证刷新上下文的 stdio 重建（`remove_mcp`→重新 `connect`→`add_mcp`）超时/连接失败与活实例列举/注入失败统一带 `refresh` 标记进装配结果，推送端点据此回 `502`，主进程保留 `pending_push` 退避重试；期望的缺授权拒装配（`CONNECTOR_AUTHORIZATION_MISSING`，无 `refresh` 标记）不触发失败重试。
- **已知另期加固项（FINAL 复核登记，2026-12-03；2026-12-25 连接器预热整改更新）**：① 服务端生成面（`McpImportService`）对 `credential_keys[].prefix` 仍按 `String.valueOf` 强转非字符串，未与内核解析/制品扫描面同锚（非字符串拒绝）——待生成面补齐同判据；② `_refresh_live` 以整批 `list_mcps` 的 `wait_for` 限时，超时会把同批健康客户端一并判失败（误杀）——待改逐客户端限时。（原③ `remove_mcp`／会话 `add_mcp` 未纳入 `op_timeout` 已随 2026-12-25 接口整改收口。）
- **可选凭证（R2 M5）**：`credential_keys.is_required=false` 的键缺失**不阻断装配**，注入时省略该 env/header（不注入空值冒充成功）；未声明元数据的键保守按必填处理。
- **跳过授权**：允许安装和启用，但调用时返回 `CONNECTOR_AUTHORIZATION_MISSING`，不静默降级、不注入空值冒充成功。
- **发布前置 blocker**：第三方 MCP 导入在客户端钥匙串桥、授权界面与主进程 `secret_fetch` 注入链路完成前不得开放可用入口；仅生成 key_ref 不等于连接器已可用。

错误码登记（本节，2026-11-23 阶段 5 T-b07）：`CONNECTOR_CREDENTIAL_IN_MANIFEST`（连接器清单含凭证明文——§3.10 红线在扫描面强制：适配器扫描/装载即拒）；装载不可达沿用 §3.15 `CONNECTOR_ENDPOINT_UNREACHABLE`、缺授权沿用 §4.6 `CONNECTOR_AUTHORIZATION_MISSING`。适配器类型面（2.0.12 实证）：`StdioMCPConfig(type='stdio_mcp', command, args, env, cwd)`／`HttpMCPConfig(type='http_mcp', url, headers, timeout)`／`MCPClient(name, is_stateful, mcp_config=…)`（stdio 强制 stateful）／`LocalWorkspace.add_mcp(client, *, agent_id, session_id)`（异步持久化）——P-10f 核证回写。

## 3.11 多账号可见性（设备级/账号级裁定）

| 对象 | 规则 |
|---|---|
| 设备级能力实体 | 同机所有账号共享磁盘实体（去重） |
| 启用状态 | **客户端本地真源（每设备独立）**：账号库 `business_capability_state`（§2.7.2/§3.11.1）；不读不写云端偏好；设备上存在 ≠ 本账号启用 ≠ 已获授权；无云端同步即无跨设备一致（已知边界，非缺陷） |
| 组织分发能力 | 云端组织策略决定该账号**能否在组织空间启用/装配**（2026-12-28 DEC-4 翻 OQ-09：治理类策略作用域＝组织空间上下文——带组织空间上下文的启用门、组织空间引用目录与轮次装配门校验组织批准；个人空间创建/启用/装配不受治理类组织策略约束，个人创建自由；组织策略读取失败时组织空间门 fail-closed 拒，个人空间启用不依赖组织策略；三层拒绝：① 云端对策略外能力下发拒绝；② 界面过滤并说明；③ 内核组织空间启用/装配门校验组织批准——绕过界面直调内核同样被拒）；同机其他账号不可见的场景不存在「隐藏磁盘文件」承诺——界面只显示本账号可启用项 |

- **空间上下文贯通（2026-12-28 S1-B 登记）**：启停请求的 `space_id` 由客户端能力页透传（页面读取当前 URL 查询参数 `space_id`，缺省 null；渲染层→preload→主进程 IPC→内核 `enable|disable?space_id=`），当前空间为组织空间时触发组织批准门（§3.12.3），个人空间/缺省不校验治理类组织策略。消息发送前预校验与轮次装配使用同一空间上下文：会话消息取 `business_space_session` 绑定的空间 ID（工作区实例空间），新建会话取载荷 `space_id`（缺省为账号默认空间）；组织空间下显式引用策略外能力拒 `CAPABILITY_POLICY_DENIED`，与轮内 `CapabilityRoundMiddleware`（经工作区 `workspace_space_status` 取空间）同口径；空间归属读取校验 `business_space.owner_type/owner_id` 且排除已删除空间（`deleted_at IS NULL`）。
| 自定义能力 | 账号级目录，其他账号不可见（文件系统层面隔离于其账号目录之外） |

### 3.11.1 设置存储层级与多端同步（US-CLI-72，P1；2026-11-07 源文档同步增补）

> 本节只登记统一层级与同步规则；各设置项的判据仍归各主责故事（US-CLI-23/25/37/55/57/66/70/71），不改动其验收口径。

| 层级 | 设置项 | 存储 | 生效 | 同步与冲突 |
|---|---|---|---|---|
| 账号级（云端单源） | 模型偏好（`business_model_preference`） | 云端为准+本地缓存（`system_preference_cache`，表已登记） | 下一轮（各主责故事口径） | 登录时/每日/进入设置页拉取；全值后写胜出 |
| 设备本地（每设备独立，无云端同步） | 能力启停（US-CLI-37/71；2026-12-08 用户裁定） | 账号库 `business_capability_state`（§2.7.2） | 下一轮装配生效（各主责故事口径） | 不参与同步：同账号另一设备各有独立启停，换设备不继承（已知边界，非缺陷） |
| 设备级（本地独立） | 明度（US-CLI-70）、通知（US-CLI-57）、网络（US-CLI-66）、窗口与托盘（US-CLI-55）、侧栏折叠 | 本地配置，不参与同步 | 即时或重连 | 各设备独立；明度按设备系统解析；侧栏折叠为设备级布尔值 |

- **设备键（2026-11-24 客户端整改登记；2026-12 主题库升级）**：`composer.last_model_id`＝按 `account_id` 键控的映射；`sidebar.collapsed`＝设备级布尔值；`auth.last_account_email`＝只存规范化邮箱。旧键域 `migration.hint_dismissed` 已随旧能力导入整链退役（§1.8），不再读写、不转换历史记录。`appearance.selection` 为唯一外观生效键（七值域：light/dark/system＋四壁纸主题 ID；schema v2 起取代 v1 `appearance.mode`——v1 旧 mode 迁移映射为 selection，旧 theme 字段只忽略，不读取、不双轨）。`appearance.font_size`（2026-12-02 六轮反馈）＝小/标准/大三档，仅对话区字号缩放；缺失/非法回退标准档，不标 recovered。

- **云端不可达**：模型偏好等云端单源设置读=用本地缓存并标注「缓存于 <时间>」（不静默假装已同步）、写=本地暂存并明确标注未同步；能力启停为本机真源，无云端可达性依赖、无未同步态。
- **优先级（受约束项）**：组织策略 > 账号设置 > 平台默认（求值顺序与「更严格者胜」见 §5.3，三层拒绝兜底）；纯本地项不受组织策略约束。
- **退出登录/切换账号**：账号级设置随账号（US-CLI-61 隔离），设备级设置保留本机。

**能力启停真源＝客户端本地（2026-12-08 用户裁定；目标登记，待独立 architecture_review 后实施）**：能力启停不再使用云端账号偏好。

- **云端退役范围**：云端 `GET/PUT /api/v1/me/capability-preferences`、`CapabilityPreferenceController`、`business_capability_preference` 表与 `PreferenceIT` 一并退役（消费方穷举见 2026-12 会话真机走查整改轮 §6：仅本客户端内核、其测试与冒烟桩消费；uwork-console 与云端内部无其他消费方）。云端表删除走**新增前向迁移**（已应用迁移不修改）；开发库重建沿用既有受权流程。组织策略仍读云端 `/api/v1/me/organization`，策略外启用拒绝不变。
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
- **错误码**：组织空间策略外启用/装配仍 `CAPABILITY_POLICY_DENIED`（403），组织空间策略读取不可达时启用同样 fail-closed 拒（不静默启用策略外能力）；个人空间启用不校验组织策略（读取可选）；`PREFERENCE_SYNC_FAILED` 随云端能力偏好退役、**不再产生**（引用目录的组织策略读取失败改报 `CAPABILITY_REFERENCE_UNAVAILABLE`，409）；`PREFERENCE_INVALID` 仍由模型偏好端点使用；未安装/引用不可用沿用 `CAPABILITY_NOT_INSTALLED`、`CAPABILITY_REFERENCE_UNAVAILABLE`。
- **插件绑定组件身份键（DEC-3 登记）**：插件绑定组件（hooks/命令/子代理/CLI，S2 启用写入）在 `business_capability_state.capability_id` 以 `plugin:<plugin_id>:<component_path>` 作为身份键，与提取组件的 `capability_id` 行并存同一账号级状态表；插件卸载清理该前缀绑定状态行，提取组件状态行保留（卸载不删）。

## 3.12 自定义能力（REQ-CAPABILITY-06，P0）

### 3.12.1 三类能力 × 两种创建方式

| 方式 | 技能 | 连接器 | 插件 |
|---|---|---|---|
| **界面创建与编辑** | 表单：名称/描述/指令正文（SKILL.md 生成）/脚本上传；校验后生成短 ID（origin=custom） | 表单（客户端 ConnectorRegisterModal 手动 MCP 注册，表单/JSON 粘贴双模式）：展示名、MCP 类型（stdio/http）、命令/参数或 URL、stdio 环境变量凭证键名（仅键名映射为 `env_key_refs` 的 `key_ref`，值走钥匙串）、权限声明；校验后生成短 ID（origin=custom）与 connector.json（内核 `_stage_form`） | 表单：组合已装技能/连接器 + 自身资源上传 → 打包为短 ID 插件（origin=custom）（走 §3.3 安装） |
| **本地导入（zip/目录）** | 导入含 SKILL.md 的 zip/目录 → 自签（本地密钥）→ 标「未验证发布者」→ 装入账号级目录（origin=custom） | 导入含 connector.json 的 zip/目录 → 同上 | 导入插件包 → 自签 → 走插件安装七步 |

**导入解析单源与确认门禁（2026-12-06 生命周期整改裁定）**：导入解析（zip 与目录双形态）单源归内核 `custom_staging.parse_import_manifest`（kind 按入口文件判定、display_name、entries 文件清单、authorization 逐项授权要素）；装配 `_stage_import` 与预览端点共消费同一纯函数，主进程仅传输暂存（选件复制入 cache/，零解析零转换）。预览端点 `POST /v1/capabilities/import/preview`（§3.18）不落盘，且必须先过 cache/ 白名单校验（防任意路径读）。**确认门禁为通用红线**：`create_custom` 任何 origin 须 `confirmed=true` 方可落盘（内核层强制，绕界面直调同样拒），错误码 `CAPABILITY_CONFIRM_REQUIRED`。导入确认披露逐项授权要素：连接器命令/args/URL/凭证键逐项；技能名称/描述/入口与资源清单；插件组件绑定清单；不披露制品正文。导入入口仅能力页「导入」按钮＋Modal（选择→预览逐项披露→确认导入）；确认后的首次安装按 §3.3.1 默认启用；重复导入/升级保留明确停用，授权与组织策略不因默认启用而跳过。**客户端添加分流与导入单一来源（2026-12-29 裁定）**：能力市场「添加插件／添加技能」进入「我的能力」导入 Modal 并按 kind 预选；「添加连接器」打开手动 MCP 注册表单（`ConnectorRegisterModal`，表单/JSON 粘贴双模式：stdio 收展示名/启动命令/参数/环境变量凭证键名，http 收展示名/服务 URL/请求头凭证键名；通用确认门禁不可绕）。导入 Modal 仅保留本地 zip/目录单一来源（移除 git/URL/marketplace 网络来源）；连接器表单经 preload `capabilities.custom`→主进程 IPC `capabilities:custom` 调内核 `POST /v1/capabilities/custom`（`kind=connector`、`origin=custom`、`confirmed=true`、`method=form`），主进程生成 12 字符短 ID 与 `env_key_refs`/`headers_key_refs` 的 `uwork:connector:<短ID>:<KEY>` key_ref 映射（请求头名归一 credential_key；零凭证值），`connector.json` 与 http `auth_type` 推导由内核 `_stage_form` 单源生成（显式声明 none/bearer/custom-header 优先，缺省复用 `connector_normalize` 按请求头键名推导：含 Authorization→bearer，其余→custom-header，无→none；bearer 运行时值自动补 `Bearer ` 前缀）；凭证授权仍走钥匙串（§3.10）。Agent 执行产物落工作空间，安装是用户事后独立产品动作——执行链路零安装/确认机制（原「Agent 经内置能力创建技能」方式已取消，2026-12-06）。

### 3.12.2 来源标识与 ID 冲突（用户裁定 2026-11-03：统一机器 ID）

- 来源枚举（安装记录 `origin`）：`marketplace / organization / custom / plugin_component`（组织分发=设备级市场类）。旧来源 `migration` 随旧能力导入整链退役（§1.8、US-CLI-48）不再写入新记录；历史真实记录保持原样、不自动删改、不转换为其他来源。界面徽标区分。
- **ID 不分命名空间**：全部为机器生成 `short_id`（12 字符随机），随机 60 bit 使市场、自定义、旧仓导入之间冲突概率可忽略；市场 ID 云端唯一（`business_capability` 唯一索引），本地创建 ID 在所在目录查存在性兜底。来源区分靠 `origin` 字段而非 ID 前缀。
- 跨设备同步=非目标（P2 再议）；发布到市场=非目标。

### 3.12.3 企业策略与安全

- **OQ-09 反转（2026-12-28 DEC-4 用户裁定）**：`custom_capability_disabled=1` 不再禁用个人创建——个人 form/import 创建器自由，内核 `create_custom` 不再校验组织策略；治理类组织策略（`custom_capability_disabled`、`allowed_capability_ids`）作用域收窄为**组织空间上下文**：① 组织空间启用门（启用请求带组织空间上下文时校验组织批准，策略外/禁用项拒 `CAPABILITY_POLICY_DENIED`）；② 组织空间装配/引用门（`GET /v1/capabilities/references?space_id=` 与组织空间会话轮次装配按组织批准校验，未批准项不入候选/不可选/显式引用拒）；个人空间（无空间上下文或 `owner_type=account`）不套治理类组织策略。**堵「个人创建→组织启用」绕过由组织空间启用/装配门承担**；不新增其他组织限制、不补白名单管理 UI。
- **组织批准校验判据**：空间归属取空间域 `business_space.owner_type/owner_id`（唯一真源）；仅当空间归属 `organization` 时生效：组织策略须为 active 且空间 `owner_id` 与策略组织一致；`custom_capability_disabled` 为真时 `origin=custom`（及其提取组件父插件）不得进入组织空间；`allowed_capability_ids` 若下发，白名单外能力不得进入组织空间（原休眠门原样保留，仅作用域改为组织空间）。**空间上下文锚点**：`AssemblyInput` 可携带 `space_id`（解析 `business_space` 归属）；组织空间会话轮次经工作区实例 `workspace_space_status` 取 `space_id` 传入引用解析；`POST /v1/capabilities/{id}/enable|disable` 可选 `space_id` 查询参数（见 §3.18）。
- 安全校验：自签+「未验证发布者」标记；导入件执行与市场件同级的安全扫描（脚本静态分析、网络域、敏感路径读取），zip 与目录双形态同一校验路径。
- 编辑产生新版本（版本号自增，旧版可回滚——各版本制品存于能力目录内 `.uwork-versions/`，回滚＝以旧版内容产生新版本号，经回滚端点 §3.18）；删除需确认且被插件/专家引用时提示影响面（§3.9 孤儿规则）。

**错误码登记（本节，2026-11-23 阶段 5 T-b06；2026-12-06 改名升通用门禁）**：`CAPABILITY_CONFIRM_REQUIRED`（创建未经用户确认不落盘——内核层通用红线，任何 origin 须 confirmed=true，先校验后落盘零残留，绕界面直调同样拒；409 映射沿用；孤儿清理确认同用）、`CAPABILITY_CUSTOM_INVALID`（创建/编辑载荷非法：字段缺失、三类形态不符、导入路径越界）、`CAPABILITY_CUSTOM_SCAN_REJECTED`（同级安全扫描拒——载荷含疑似凭证明文，§3.10 红线前置）；组织空间策略外启用/装配复用 §3.11.1 `CAPABILITY_POLICY_DENIED`（内核组织空间门经控制面以调用方令牌核验 /me/organization，`allowed_capability_ids`/`custom_capability_disabled` 对组织空间上下文生效——绕过界面直调内核同样被拒；个人创建不再受 `custom_capability_disabled` 禁止）。**自签实现口径（本节）**：自签＝内核进程密钥 HMAC-SHA256 摘要签名（私钥不入数据根，§1.4；账号级钥匙串签名密钥为主进程基建演进位），安装行 `origin_ref='未验证发布者'`＋随目录清单留签名值。

### 3.12.4 对话式创建器与内置技能 seeding（2026-12-28 S4 登记）

- **不反转 2026-12-06 取消裁定**：取消的是「Agent 经内置机制直装/直写固定目录、绕过用户确认」；对话起草产物落工作空间（Agent 执行产物），安装仍是用户事后经能力页独立发起的确认动作（`create_custom` `origin=custom`、`confirmed=true`、`method=import`）；执行链路不新增安装/确认机制，绕门禁直装/直调仍禁。
- **内置技能 seeding 机制**：客户端内核随包分发只读内置技能资产（`uwork_kernel/assets/skills/<name>/SKILL.md` 及附属文件），由 `uwork_kernel/capability/builtin_skills.py` 枚举为内置技能源（`origin=builtin`，确定性短 ID `base32(sha256("uwork:builtin-skill:{name}"))[:12]`，`^[a-z2-7]{12}$`）。内置技能不写安装记录、不占固定目录（§3.1.1）、不可启停/卸载/编辑；`SkillStore` 有效集并入内置技能，与已安装技能走同一物化与对账路径（同锁串行；物化条目名 `<内置技能ID>-<内容摘要前12位>`，资产内容变化即新条目、旧条目删除）；不向官方 `LocalWorkspace` 传 `skill_paths`，继续由覆写的 `list_skills()` 从有效集提供模型可见技能（§3.2.1）。
- **创建器技能 `plugin-creator`**：内置 prompt 技能（随客户端分发进入模型可见技能面），模型经官方 `SkillViewer` 读取全文后照做；六步对话流＝① 角色/场景询问 → ② 技能×连接器草案表 → ③ MCP 解析（当前已装可用能力直接使用，第三方 MCP 按实际端点写 `mcp.json`，仅有配置页链接时写 `extensions.com.uwork.setup_guide`）→ ④ 参考素材收集 → ⑤ 确认构建（在工作空间起草标准容器）→ ⑥ 导入后演进引导。沟通风格：结果非机制、使用用户用词、一次一题、每条消息给出下一步。
- **起草到导入（导入单一入口）**：创建器只在当前执行根工作空间起草标准容器（§3.20.1：`plugin.json` 1.1.0 闭包＋`skills/<name>/SKILL.md`＋可选 `mcp.json` 与 `com.uwork/` 命令/子代理；不写 `capability.json`、不触碰固定目录、不落安装记录）；凭证零明文（`mcp.json` 的 `env`/`headers` 只保留键名占位，配置引导只写配置页 URL，不写个人配置/凭证值）。创建器产出目录走能力页正常导入：用户在「设置 → 我的能力 → 导入」选择工作空间里的插件目录 → `stageIntoCache` 复制入数据根 `cache/import-staging/` → `POST /v1/capabilities/import/preview` 逐项授权披露 → 用户确认 → `POST /v1/capabilities/custom`（`origin=custom`、`confirmed=true`、`method=import`，通用确认门禁不可绕；`/v1/capabilities/install` 无确认门禁，不用于创建器产物）；不设草稿特殊态与专用导入入口（无产物卡导入按钮、无路径预填深链、无专用草稿暂存/路径预览 IPC）；导入成功后仍按 §3.3.1/§3.11.1 默认启用，连接器凭证由用户经授权面录入钥匙串（§3.10）。
- **组织策略（DEC-4）**：个人空间创建自由，不受 `custom_capability_disabled` 约束；组织空间（`space_id` 归属 `owner_type=organization`）下复用组织空间批准判据（`org_space_denied_reason`：`custom_capability_disabled` 为真或 `allowed_capability_ids` 白名单未批准），内置创建器技能不进该空间有效集（模型不可见、不可经 SkillViewer 读取，引用目录置灰投影记入策略排除集）；组织策略读取失败按既有装配失败 fail-closed；无独立创建器 UI 入口。`com.uwork` 命令/子代理/CLI 与 `hooks.json` 运行时仍属 S2。
- **可发现性（2026-12-29 G3 登记）**：不设独立创建器 UI 入口（裁定不变），可发现性由内置技能可见性承接：`plugin-creator` 经 `references.resolve()` 纳入引用目录（§3.20.2）后进入对话 `/` 技能候选，并经 `GET /v1/capabilities` 读面同源进入「设置 → 我的能力」能力列表（`origin=builtin` 只读行，不提供启停/卸载/编辑/详情动作）；`SKILL.md` 的 description 覆盖创建/定制/修改插件与技能、连接器组合的意图匹配；能力页内置技能行附简短引导文案（在对话中描述需求即可使用/启动创建器），不新增特殊创建按钮。

## 3.13 场景期望结果表（七场景）

| # | 场景 | 期望结果 |
|---|---|---|
| SCENARIO-01 | 首次安装标准插件 P（skills/greet＋mcp.json server，均未装） | 组件按标准固定位共享提取入固定目录（确定性组件短 ID；来源=plugin_component/原由 P 补装）；P 本体入 plugins/；**不建 links/ 目录**；组件 references_json 含 `{kind:plugin, ref_id:P, account_id, compat_range}`；三者分别通过账号启用、授权与组织策略过滤后才可装配使用 |
| SCENARIO-02 | 重复安装插件 P（同版本） | 幂等：目录校验和一致→返回已安装；组件全部 skipped；引用边幂等去重；不重复写 |
| SCENARIO-03 | 安装插件 Q，其技能 greet 已由 P 提取（版本满足区间） | 不重复提取（skipped）；Q 的引用边追加到既有组件行（含 Q 的 account_id/compat_range）；无链接产物 |
| SCENARIO-04 | 插件 Q 声明 greet 需版本区间 `>=1.0 <2.0`，本机已装 3.0 | 不降级不覆盖；记录冲突（conflict）；安装完成但组件绑定不写引用边；运行时插件 `selectable=False` 显式冲突态 |
| SCENARIO-05 | 卸载插件 P（greet 仅由 P 引用） | 仅删 plugins/P/；按 account_id 释放 P 引用边；greet 保留且改标「独立安装 · 原由 P 补装」；无剩余引用判 `orphaned_components`（不自动删，清理端点确认后删）；其他引用方（如 Q）不受影响 |
| SCENARIO-06 | 安装中断（组件已提交、本体未提交） | 下次启动对账：已提取组件保留待确认孤儿；无活跃插件行不可装配；无 quarantine 误报 |
| SCENARIO-07 | 非标准插件制品（缺 plugin.json `$schema` 或技能 name 与目录不同名） | 本体提交前拒 `CAPABILITY_MANIFEST_INVALID`（零残留，不落插件行/不提取组件） |

## 3.14 验收判据（对应 REQ-CAPABILITY）

| 需求 | 判据 |
|---|---|
| REQ-CAPABILITY-02 | 制品含符号链接的 zip 被拒；失败无可装配半版本，操作/备份证据保留到恢复终态，不误删共享组件 |
| REQ-CAPABILITY-06 | 三类×两方式矩阵（§3.12.1）逐格可用；个人创建自由（组织禁用自定义不再拒个人创建）；组织空间启用/装配门拒绝策略外/禁用项（绕过界面直调内核验证）；创建未经确认不落盘（通用门禁） |
| REQ-CAPABILITY-07 | SCENARIO-01~07 全部通过（自动化用例）；卸载后其他插件不受影响（负例）；标准插件共享提取无 links/ 目录；卸载去向（kept/orphaned）、孤儿清理确认、引用边对账、回滚端点均有用例 |
| 安全 | 固定目录内出现链接 → 启动自检告警（红验）；连接器目录无凭证明文（扫描断言）；标准容器非法闭包零残留拒绝（红验） |
| 插件标准化（2026-12-28） | 标准容器解析（plugin.json 闭包＋capability.json 权威＋确定性短 ID＋extensions.com.uwork）；版本约束保留（冲突态非静默跳过）；引用边含 account_id 所有权闭环；组织空间门 OQ-09 反转（个人创建自由＋组织批准校验） |

## 3.15 文档解析连接器与政务场景包（US-CLI-77/78，2026-11-13 第四轮同步）

> 上游：design README §2.13/§5.5（R-J~R-N）、client/ §3.11｜裁定与技术依据：2026-11 OCR 技术调研 §5.2/§5.3（MinerU 选型与许可核实）、2026-11 场景聚焦调研 §6.3。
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
| POST/GET | `/api/v1/admin/capabilities`（建草稿 / 列表） | 能力管理面（operator 鉴权＋写审计；kind/publisher/display_name/summary → draft 行；响应返回能力级 `source_*` 与版本 `capability_json`）。列表扩展 `keyword/source/category/sort(latest\|name)`（category 哨兵 `unclassified`＝IS NULL），响应 items 增 `category_code/requires_credential`（2026-12-02）；items 增 `name` 与 `summary_override`，`summary` 回有效值 `COALESCE(summary_override, summary)`（2026-12-28） |
| POST | `/api/v1/admin/capabilities/{id}/versions` | 版本草稿上传（multipart zip：根清单 `capability.json` + 类型入口文件；落盘→sha256→解析三分类→结构校验→Ed25519 签名→draft 版本行，§3.3.1 verifying 口径） |
| POST | `/api/v1/admin/capabilities/{id}/versions/{v}/publish` | 版本发布（发布记录含 sha256/签名/扫描结论/published_at） |
| POST | `/api/v1/admin/capabilities/{id}/versions/{v}/retire` | 版本行退役 |
| POST | `/api/v1/admin/capabilities/{id}/retire` | 能力下架（`business_capability.status→retired`，市场接口不再返回；版本行与制品文件不动，§3.3.3） |
| GET | `/api/v1/capabilities`（`?kind=` 分页） | 消费面市场列表（仅 published 能力与其 published 版本，元数据分页；返回能力级 `source_*` 与版本 `capability_json`；**消费面分类下发（2026-12-25）**：items 增 `category_code`（分类单值，与分类字典同源；未分类为 null）＋`requires_credential`（连接器需授权标记，非连接器恒 false）） |
| GET | `/api/v1/capabilities/{id}` | 能力详情＋版本列表；返回能力级 `source_*` 与版本 `capability_json`；增能力级 `name` 与有效 `summary`（`COALESCE(summary_override, 派生)`，2026-12-28 V38） |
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
| GET | `/api/v1/capability-categories`（`?kind=`） | **消费面分类字典读面（2026-12-25）**：仅 published 分类；`kind` 非空时按 `applies_to` 覆盖过滤，为空返回全部 published 分类；`sort_order`/`code` 升序；响应 `{categories:[{code,label,sort_order}]}`，零管理面字段（不含 `reference_count`、不含 unpublished）；供客户端市场发现页分组与筛选（D10e） |
| GET | `/api/v1/admin/capability-categories?appliesTo=` | 分类字典读面（仅 published；侧栏与表单选择器消费；2026-12-02 登记） |
| GET | `/api/v1/admin/capability-categories/manage` | 字典维护读面（全量含 unpublished＋referenceCount；平台运营专属） |
| POST/PUT/DELETE | `/api/v1/admin/capability-categories`、`/{code}` | 字典新建/编辑（code 不可改）/逻辑下架；写面 operator 鉴权＋审计 |
| POST | `/api/v1/admin/capability-categories/{code}/restore` | 字典恢复 |
| POST | `/api/v1/admin/capabilities/plugins/upload` | 插件两阶段之一：multipart zip→扫描解析预览＋暂存 `staging/{uuid}.zip`，**不落库**；回 `staging_key/parse_result/existing_capability`（V38 2026-12-28：`parse_result` 增 `name`＝入口清单声明名，缺失回退 capability.json display_name；`existing_capability` projection 增 `name` 与 `summary_override`，`summary` 回有效值） |
| POST | `/api/v1/admin/capabilities/plugins/confirm` | 插件两阶段之二：`staging_key/publisher/category_code?/display_name?/summary?`→建能力＋draft 版本（复用扫描/签名链路）→删暂存；同版本拒 `CAPABILITY_VERSION_EXISTS`（不覆盖线上）。body 增可选 `icon_key`（2026-12-04 R4）：新建能力随确认一次写入；既有能力携带即改（空串＝清除，缺省＝不变），须命中本地注册表。 |
| POST | `/api/v1/admin/capabilities/skills/draft` | 技能草稿创建：`skill_md_raw?/display_name?/category_code?/icon_key?`；空白生成占位 frontmatter；建能力＋草稿工作区；`icon_key` 随创建一次写入（可选，须命中本地注册表）。 |
| POST | `/api/v1/admin/capabilities/skills/import-zip` | 技能 zip 导入：multipart file＋category_code＋可选 icon_key；≤100MB、剥共同顶层包装目录、必含 frontmatter 开头 SKILL.md；建草稿工作区不建版本；`icon_key` 随导入一次写入。 |
| GET/POST/PUT/DELETE | `/api/v1/admin/capabilities/{id}/draft/files…` | 草稿文件树/读/写/建/删；仅草稿态（published 须先 revert）；路径越界与扩展名白名单校验 |
| POST | `/api/v1/admin/capabilities/{id}/draft/revert` | published→草稿基线：解最新 published 版本制品回工作区 |
| POST | `/api/v1/admin/capabilities/{id}/draft/publish` | `version/changelog?`：读工作区→建包→扫描→签名→draft 版本→发布→清草稿；SemVer 严格递增；扫描/签名失败不清草稿。**发布必填 frontmatter `description`（C4，2026-12-04 D4）**：与官方 LocalSkillLoader 同判据（name 与 description 缺一即跳过技能），缺任一复用 `CAPABILITY_SKILL_MD_INVALID`；空白创建模板生成非空 description 占位 |
| GET | `/api/v1/admin/capabilities/{id}/versions/{v}/content` | **管理端内容读（C1，2026-12-04）**：响应与约束同 C2；`/api/v1/admin/**` 受 AdminAuthInterceptor 保护（仅平台运营） |
| PUT | `/api/v1/admin/capabilities/{id}/info` | 编辑信息：运营面仅能力级 `display_name/summary/category_code/icon_key`（icon_key 须命中注册表，D5）；其中 `summary` 写 `summary_override`（空串＝清除覆盖恢复自动派生，2026-12-28），不再直接写派生 `summary`；身份锚点（capability_id/kind/publisher/manifest）与派生 `name/summary` 禁改 |
| DELETE | `/api/v1/admin/capabilities/{id}` | 能力删除（D3）：前置看**能力级 status**（draft/retired 可删、published 拒 409 `CAPABILITY_DELETE_STATE_INVALID`）并在 M3 能力行锁事务内重读；物理删＝版本行＋能力行＋制品＋草稿工作区；不触碰客户端已安装实体；写审计（元数据级）；制品清理失败逐项 warning（行已删、另行对账）。**当前不要求全部版本退役**（并发口径与待裁决见下） |
| POST | `/api/v1/admin/capability-icons` | 图标上传（multipart image，D4）：png/jpg/svg；技术安全界（2026-12-02 口径化登记）：体积 1B–512KB、栅格单边 ≤1024px（SVG 矢量不设像素上限、体积同口径）、SVG 严格 XML/元素/属性白名单校验（禁 DOCTYPE/外部实体/script/style/image/foreignObject/a/animate/事件属性/style 属性/外部引用；以拒绝方式执行、不改写字节，R1）；校验通过→base64 存 `business_capability_icon.content_base64`（V17，不落盘）→回 `icon_key`；非法拒 `CAPABILITY_ICON_UPLOAD_INVALID` |
| GET | `/api/v1/capability-icons/{key}` | 图标资产读取面（登录态，三端同源消费）：从 DB `content_base64` 解码回字节（V17）；已发布能力图标消费面可读；仅草稿引用的图标仅运营可见；未注册键或空内容 404；响应带 `X-Content-Type-Options: nosniff` 与沙箱 `Content-Security-Policy: default-src 'none'; sandbox`（2026-12-02 R1 登记：直接打开图标 URL 不执行脚本、不加载外部资源） |
| POST | `/api/v1/admin/capabilities/{id}/draft/files/upload` | 草稿二进制单文件上传（multipart file＋path，D7）：字节无损写工作区（复用扩展名白名单与路径越界校验）；文件夹上传由前端逐文件调本端点；仅草稿态 |

> 管理端信息架构：平台运营端使用「能力市场」单入口，按 `kind` 分为插件／技能／连接器三个 Tab；API、`business_capability` 与版本表保持统一，不按类型拆端点或拆表。「制品」仅指上传与下载的 zip 包。
>
> **两平面派生与预填（2026-12-28 登记）**：管理面 list/detail、技能草稿 `skills/draft` listFiles 与插件 `confirm` projection 均回 `name` 与 `summary_override`，`summary` 回有效值 `COALESCE(summary_override, summary)`。同步/导入首次预填规则：技能展示名＝上游 name/slug、派生 `summary`＝SKILL.md frontmatter description、`name`＝frontmatter name；MCP 导入展示名＝上游 ChineseName→Name→publisher、`name`＝上游 Name、派生 `summary`＝上游 AbstractCN→Abstract（补上现状漏接）；手动注册 MCP 的 `name` 缺省回退 display_name。重复同步/导入不覆盖运营字段（`display_name/summary_override/category_code`）。插件 `confirm` 的 `summary` 输入写运营覆盖 `summary_override`。
>
> **能力包唯一契约**：zip 根清单为 `capability.json`，必填 `capability_id/kind/version/display_name`，可选 `icon_key/source/permissions`；入口文件按 §3.3.1。`business_capability_version.manifest` 列存该清单的规范化 JSON，API 字段名为 `capability_json`。不再接受 `manifest.json` 作为第二清单。
>
> **插件标准容器扫描、预览与组包（2026-12-28 S1-B 登记）**：`ArtifactScanner` 的 plugin 分支按 Agent Plugins 1.1.0 标准容器闭包校验（与内核 `plugin_manifest` 单源同锚）：`plugin.json` 必填 `$schema=...1.1.0/plugin.schema.json` 与合法 `name`（1–64、首尾字母数字、禁 `--`/`..`），已知字段类型违例致命、未知顶层字段忽略；`skills/<name>/SKILL.md` 固定位（frontmatter `name` 须与目录同名、`description` 必填）；`mcp.json` 固定位（`$schema` 1.1.0、`mcpServers` 对象、每项显式 `type ∈ stdio|streamable-http|sse` 且按类型含合法 `command`/`url`）；非法闭包拒 `CAPABILITY_MANIFEST_INVALID`。旧 `skills[]`/`connectors[]` 数组格式拒（clean break，不留双轨）。`PluginUploadService.componentsOf` 按标准固定位发现组件（`skills/` 子目录名＋`mcp.json` server 名）并投影 `{kind,name,version,path,compat_range}`；`CapabilityPackageBuilder.plugin` 组装标准容器（`capability.json`＋`plugin.json` 闭包＋`skills/`＋`mcp.json`）。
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
| GET | `/v1/capabilities` | 本地安装清单（`business_capability_install` 视图：id/版本/origin/status/引用）；响应行 `enabled` 取自本机状态表 `business_capability_state`（§2.7.2/§3.11.1），缺行按启用并幂等初始化，不依赖云端；行增 `display_name`、`name` 与 `summary`（C8，2026-12-04；V38 2026-12-28 增 `name`：读安装目录清单 display_name 缺失回退 capability_id，`name` 取入口声明——skill=SKILL.md frontmatter name、connector/plugin=入口 json name，缺失回退 display_name 不回退能力 ID；summary 优先清单值，技能回退 SKILL.md frontmatter description，插件/连接器留空；与安装记录互校，读盘失败不阻断列表）；同源自 `builtin_skills.builtin_skill_sources()` 追加内置技能只读行（`kind=skill`、`origin=builtin`、`version` 取资产内容摘要前 12 位、`archive_sha256` 取资产内容摘要、`enabled=true`、`directory` 空串、无安装记录/不占固定目录；不提供启停/卸载/编辑/详情动作）；**双域聚合（2026-12-29 N1 登记）**：未传 `scope` 时聚合 device 与 account 两域安装行并逐行附 `scope=device|account`（内置技能行无安装记录、不带 scope），显式 `scope` 仍按单域过滤；主进程不传 scope 即得全量（同孤儿清单双域合并先例） |
| GET | `/v1/capabilities/{id}/detail` | **已安装详情（C7，2026-12-04；2026-12-29 补绑定组件/版本清单）**：name/display_name/summary/version/origin/installed_at＋入口文件内容（固定入口文件、大小上限、truncated）＋连接器凭证键态（键名/描述/是否必填/是否已配置，零凭证值）＋插件组件清单（含共享提取件与 com.uwork 命令/子代理/CLI/hooks 绑定件：`capability_id/kind/version/name/display_name/path/binding`；提取件可跳组件详情，绑定件标明「插件绑定」去向）＋自定义能力留档版本 `versions`（`.uwork-versions/*.zip` 版本号，新版本在前）；内容一律读本地安装目录（制品不可变 ⇒ 本地≡云端），不依赖云端可达；渲染层经 preload `capabilities.detail`→主进程 IPC `capabilities:detail` 消费（C9，沿用能力桥票据口径）；`name` 口径同列表行（V38 2026-12-28）；内置技能无安装记录，不走本端点；**跨域解析（2026-12-29 N1 登记）**：未传 `scope` 时按 device 优先定位安装行（device 无该能力再看 account），显式 `scope` 仍按单域 |
| GET | `/v1/capabilities/hooks` | **hooks 统一清单（2026-12-29 G2 登记、同日裁定升级；§3.20.8）**：投影 `hooks_registry` 双源单源（用户级＋插件，与运行时加载共用解析与启停判定）——按来源返回行（用户级行＋插件行：`plugin_id/plugin_name/display_name/plugin_enabled/binding_enabled/binding_id`）＋事件→handler 明细（command/args/matcher/timeout/async/enabled）＋来源标注＋整体 `skipped`（外层非法附 `error_code`）；本地设置 UI 可展示命令，零正文红线仍约束日志/审计/诊断/云端；渲染层经 preload `capabilities.hooks`→主进程 IPC `capabilities:hooks` 消费 |
| GET | `/v1/capabilities/hooks/user` | **用户级 hooks 读面（§3.20.8）**：返回用户配置（Claude 方言 hooks 对象）与顶层 `state`（逐 handler 启停位置键）；缺失＝空态 |
| PUT | `/v1/capabilities/hooks/user` | **用户级整份保存（§3.20.8）**：服务端校验（事件闭集/matcher 语法/command 非空/args 字符串数组/timeout 正整数≤600/state 键闭包）→原子写＋位置键重算；失败 `USER_HOOKS_CONFIG_INVALID`＋字段标识；账号级 mutation_lock 互斥 |
| GET | `/v1/capabilities/{plugin_id}/hooks` | **插件 hooks 正文只读预览（§3.20.8）**：该插件 hooks.json 解析产物（事件→handler command/args/extensions＋skipped），供插件详情页；不含启停写面 |
| POST | `/v1/capabilities/install` | 发起安装 `{capability_id, version}`：经云端制品端点下载→`InstallerGuard` 三防校验→固定目录落位→operation 先持久化（§3.3.1/§3.3.3 状态机） |
| POST | `/v1/capabilities/{id}/uninstall` | 卸载（§3.9；界面二次确认；内核校验引用影响面；插件走 `uninstall_plugin`：删插件目录＋按 account_id 释放引用边＋返回组件去向 `kept_components`/`orphaned_components`＋清理绑定组件状态行 `plugin:<id>:*`；提取组件状态行不删除；不做云端偏好收敛）；技能副本随下一轮自持目录对账删除（§3.2.1）；**跨域解析（2026-12-29 N1 登记）**：未传 `scope` 时按 device 优先跨域定位安装行后卸载 |
| POST | `/v1/capabilities/{id}/enable` · `/disable` | 启停：写本机状态表 `business_capability_state`（§3.11.1）＋组织空间门（可选 `space_id` 查询参数；仅当空间归属为组织空间时校验组织批准：`allowed_capability_ids`/`custom_capability_disabled`，策略外/读取失败拒 `CAPABILITY_POLICY_DENIED`；个人空间/无 space_id 不校验治理类组织策略，2026-12-28 DEC-4）；技能下一轮按自持目录有效集生效，连接器经公开面增量注入/撤销（§3.2.1、§3.2.2）；身份键支持插件绑定组件 `plugin:<plugin_id>:<component_path>`（§3.20.7/§3.20.8 DEC-3），启用前校验插件实体与组件声明存在，绑定启停不触发连接器同步 |
| POST | `/v1/capabilities/{id}/rollback` | 回滚自定义能力版本：`{version}`；以 `.uwork-versions/<version>.zip` 旧版内容产生新版本号（`CustomCapabilityManager.rollback`；confirmed 门禁内建）；响应 `{capability_id,kind,version,origin,directory}`；渲染层详情页版本历史行给「回滚到此版」（经 preload `capabilities.rollback`→主进程 IPC `capabilities:rollback` 消费） |
| GET | `/v1/capabilities/orphans` | 孤儿组件清单（§3.9；`scope=device|account`）：`{orphans:[{capability_id,kind,version,origin,size_bytes,directory}]}`；只读不删、不自动清理；渲染层「我的能力」清理孤儿弹窗经 preload `capabilities.orphans`→主进程 IPC 合并 device/account 两域消费 |
| POST | `/v1/capabilities/cleanup-orphans` | 确认清理孤儿组件：`{capability_ids:[...], confirmed:true}`；未确认拒 `CAPABILITY_CONFIRM_REQUIRED`；执行前重扫孤儿判定，非孤儿拒 `CAPABILITY_CUSTOM_INVALID`；逐项走安装器卸载并删固定目录；渲染层经 preload `capabilities.cleanupOrphans`→主进程 IPC 消费 |
| POST | `/v1/capabilities/custom` | 创建自定义能力 `{kind, payload, origin:'custom', confirmed, method:'form'|'import'}`（§3.12；**通用确认门禁**：任何 origin 未经 confirmed=true 不落盘，红线在内核层强制；编辑＝同 `capability_id` 再创建走更新语义新版本；删除影响面经 GET /v1/capabilities 的 references 视图；2026-11-23 T-b06 语义回写、2026-12-06 门禁升通用）；客户端分流：导入 Modal 走 preload `capabilities.import`→IPC `capabilities:import`（`method=import`，仅本地 zip/目录暂存），连接器注册表单走 preload `capabilities.custom`→IPC `capabilities:custom`（`kind=connector`、`method=form`，主进程生成短 ID 与 `env_key_refs`/`headers_key_refs` key_ref 映射（请求头名归一 credential_key），零凭证值；http `auth_type` 由内核 `_stage_form` 推导，数组形态映射拒 `CONNECTOR_MANIFEST_INVALID`） |
| POST | `/v1/capabilities/import/preview` | **导入预览（2026-12-06 生命周期整改；2026-12-28 S1-B 增方言/跳过披露；S3 增方言归一化）**：`{archive_path}` → `{kind, display_name, entries, authorization[], dialect, skipped[]}`；`dialect` 为方言识别结论（`standard`/`claude-code`/`qoder`/`workdeck`，§3.20.5；skill/connector 单包恒 `standard`）、`skipped` 为不支持组件逐项跳过清单（方言导入的 `hooks`/`bin`/`cli`/`mcp-extension` 与不支持组件目录，§3.20.5；标准导入空表）；不可识别方言拒 `CAPABILITY_DIALECT_INVALID`（422）；消费内核 `parse_import_manifest` 纯函数（zip/目录同治），方言经 `normalize_to_standard` 归一化为标准容器后解析，不落盘；必须先过 cache/ 白名单校验；authorization 逐项授权要素（连接器命令/args/URL/凭证键；技能名称/描述/入口与资源清单；插件组件绑定清单＋配置引导；零制品正文）；渲染层经 preload `capabilities.importPreview`→主进程 IPC `capabilities:importPreview`（主进程仅传输暂存＋转发，零解析） |
| GET | `/v1/capabilities/migration/scan` · POST `/v1/capabilities/migration/import` | **已退役（2026-12 基础设置轮；US-CLI-48、§1.8）**：旧能力导入整链下线，内核不再装配该路由、不存在旧实现模块；正常 zip/目录导入端点照常可用 |
| GET | `/v1/capabilities/operations` | 安装操作对账视图（§3.7 恢复协议状态：非终态操作/隔离区/quarantine）；**双域聚合（2026-12-29 N1 登记）**：未传 `scope` 时聚合 device+account 操作并逐行附 `scope`，显式 `scope` 仍按单域 |
| PUT · POST | `/v1/connector-secrets` | 钥匙串桥内核端点（C2，§3.10 D12）：主进程全量推送 `{secrets: key_ref→值}`；只接受已声明 key_ref（未声明丢弃）；空值＝撤销；内核仅内存持有（不落盘/不写日志/零回显）；推送后触发装配刷新回调（http 活实例 `set_runtime_headers`）；POST 与 PUT 同义（主进程票据通道以 body 存在判定 POST）；单值上限 8KB |
| GET | `/v1/connector-secrets` | 声明键＋授权状态：逐连接器 `{capability_id, mcp_type, injectable, keys[]}`；keys 只含 key/name/description/is_required/is_secret/key_ref/target(env/header)/status(configured/missing)；零凭证值；injectable＝http 或无凭证键或 stdio 间接层可用（产品装配面经 cli 注 `kernel_base_url`→true）；未注内核地址的构造面 stdio 声明凭证仍 false＋`CONNECTOR_SECRET_INJECTION_UNSUPPORTED`；响应另含 `kernel_sync_pending`（本机已变更、内核待补推）与 `device_mismatch`（密文设备不一致，三态按 invalid 且禁推送） |
| POST | `/v1/connector-secrets/spawn-env` | stdio spawn-env 间接层取数（已实施，见下）：启动器凭一次性 spawn 令牌＋内核票据换 `{command, args, env}` 内存副本；令牌单次消费＋短 TTL；凭证值不落盘 |
| POST | `/v1/cli-spawn-env` | CLI managed-bin 启动器取数（2026-12-30 登记，§3.20.7）：无内核票据路径（票据中间件开放前缀），凭 `cli:<plugin_id>:<component_path>` 作用域令牌换该 CLI `{command, args, env}` 内存副本（env 含非密钥环境变量与凭证值）；令牌按启用/凭证状态同步撤销，停用/卸载/缺凭证即拒；不写内核环境、不落盘 |

**能力市场详情内容读客户端桥（T1-6，2026-12-04 补登；计划登记空洞按 C9 最接近模式扩展）**：渲染层经 preload `capabilities.versionContent(capabilityId, version)`→主进程 IPC `capabilities:versionContent` 代理云端 C2 消费面端点 `GET /api/v1/capabilities/{id}/versions/{v}/content`（§3.17；沿用能力桥登录态口径，令牌只留主进程、渲染层零凭据）；响应 `capability_id/version/kind/entry_file/content/size/truncated`，只含制品公开材料——技能入口全文按 Markdown 渲染并带截断提示，连接器/插件入口 JSON 结构化呈现（键名/key_ref、组件清单），零凭证值。

**能力分类字典客户端桥（D10e，2026-12-25 补登）**：渲染层经 preload `capabilities.marketCategories(kind)`→主进程 IPC `capabilities:marketCategories` 代理云端消费面端点 `GET /api/v1/capability-categories?kind=`（§3.17；沿用能力桥登录态口径，令牌只留主进程、渲染层零凭据）；响应 `categories[]`＝`code/label/sort_order`，零管理面字段（不含 `reference_count`、不含 unpublished 分类）。

**平台公钥注入（2026-12-05 补登记）**：`UWORK_PLATFORM_PUBLIC_KEY` 由客户端主进程 spawn 内核时注入，值取主进程内置常量 `ARTIFACT_PUBLIC_KEY`（Ed25519 raw 32 字节 base64），可用同名环境变量覆盖；与更新包公钥（`updater.ts` 的 SPKI DER 常量）不是同一密钥，禁止复用。

**装配运行时增量与卸载影响面（2026-12-02 D11；2026-12-25 连接器口径更新）**：技能无官方装配/撤销动作，下一轮由自持技能目录按有效集对账生效（§3.2.1）。连接器经 `ConnectorDirectory.scan`→`build_clients` 构造：http 模板经 `default_mcps` 播种，全部 stdio 由会话预热在激活或规格变更时按需「锁外 connect → add_mcp(已连接)」注入；运行时按内存跟踪的已会话声明（`workspace → (agent, session) → 声明名集`）在停用/卸载时移除对应声明并关闭进程，必须覆盖真实会话工作区实例而非仅管理实例（验收见 §3.19.3）。连接器装配按启用∩安装∩组织策略交集逐能力构造，凭证运行时经钥匙串取数器注入（http 经 `set_runtime_headers`，stdio 刷新按移除旧声明→新副本 connect→`add_mcp` 重建进程）。`.mcp` 不落盘（`SpaceExecutionWorkspace.is_persistent=False`），旧文件不再读取并于启动清理。卸载前内核校验 `references_json` 引用影响面并在确认文案展示；卸载不删除本机启停状态行，重装沿用用户上次显式选择；装配一律按本机有效集过滤，不静默装配停用能力。**安装路径单源（2026-12-08）**：插件一律经 `PluginInstaller` 七步（共享提取/引用登记），技能与连接器经核心阶段机；`POST /v1/capabilities/install` 与自定义创建共用同一分派，市场与自定义不再分叉。

**账号级变更锁（R2 M2）**：`app` 创建单一 `asyncio.Lock` 并注入安装/卸载/启停路由；安装、启停、卸载串行执行，锁内复核启用集合与安装实体后再装配；卸载按事前元数据强制撤销（避免卸载后实体已清空而找不到副本漏撤销）。

**连接器凭证钥匙串桥（C2 已实施；2026-12-02 登记）**：主进程为凭证唯一真源（Electron safeStorage 密文落 userData `connector-secrets/{account_id}.enc`，载荷含 device_id＋key_ref 条目，按 account＋device＋key_ref 隔离；安全存储不可用不落盘、拒明文）；渲染层经 preload `capabilities:secrets:list/set/revoke` 只见键名/用途/授权三态（missing/configured/invalid）与更新时间，零回显；变更即全量推送内核内存（PUT /v1/connector-secrets），内核就绪补推。内核 `ConnectorSecretStore` 仅内存副本；http 经官方 `set_runtime_headers` 注入活实例（不入 `.mcp` 持久化）；缺授权拒装配报 `CONNECTOR_AUTHORIZATION_MISSING`（§4.6 复用）。错误码（本节登记）：`CONNECTOR_SECRET_INJECTION_UNSUPPORTED`（仅未注内核地址的构造面：stdio 声明凭证而间接层不可用，装配面逐项 fail-closed 上报，不静默注入；产品装配面已走启动器间接层）。

**stdio spawn-env 间接层（2026-12-02 拍板本期实施；已实施，真实边界登记）**：官方 `add_mcp` 会把 `StdioMCPConfig.env` 写入工作区声明文件，与 §1.4 数据根零明文红线冲突；产品已关闭 `.mcp` 持久化（§3.2.2）且 stdio 凭证仍不经 config env 面传递。间接层口径：

- 装配面为声明凭证的 stdio 连接器构造**启动器命令**（产品随客户端分发的 `uwork-connector-launch`）替代真实 command 写入 `StdioMCPConfig`；`env` 置空；args 携 `capability_id`＋**一次性 spawn 令牌**（非凭证值、单次消费、短 TTL 120s、绑定 capability）＋**60s loopback 内核票据**＋`--kernel-url`。票据按非凭证处理、TTL 仅覆盖「add_mcp 建连→启动器取数」窗口，过期即无害；落盘面（`.mcp` 已不写）零长期凭据、零凭证值。
- **stdio 客户端不进 default_mcps 模板**：全部 stdio（含无凭证默认连接器）都由会话预热统一注入；凭证 stdio 走启动器、无凭证 stdio 直接按清单构造；http 才进模板。
- **LRU 淘汰/重启恢复边界**：`.mcp` 已关闭持久化，工作区实例重建或重启无残留声明；运行时按当前启用集通过会话预热重新建立 stdio 进程（凭证 stdio 重新走启动器取新令牌）；每 workspace 实例会话跟踪为弱引用，不依赖进程级去重、不私改官方 `.mcp`。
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
- 目录读面复用安装记录、`capability.json`、`plugin.json`、本机启停状态、组织策略和连接器凭证状态，不以市场列表（目前限 100 条）代替本机可用目录。设备级与账号级安装都覆盖；同 ID 按既有设备级优先规则取实体并校验记录与目录一致。内置技能源同样纳入该只读目录（§3.20.2 G1 单源：`builtin_skills.builtin_skill_sources()`，`origin=builtin`、无安装记录、不占固定目录；个人空间可见，组织空间按组织批准过滤并记入策略排除集）。
- 新增只读 `GET /v1/capabilities/references?owner_type=draft|session&owner_id=…&space_id=…`：校验 owner/空间归属，返回安全候选 `capability_id/kind/display_name/summary/icon_key/version/origin/publisher?/selectable/unavailable_code?`；技能或组件运行名、磁盘路径、命令、URL 凭证与密钥不交 renderer。搜索和分类可在该安全目录内完成，不触发 MCP 业务调用。`space_id` 归属为组织空间时按组织批准校验（`allowed_capability_ids`/`custom_capability_disabled`）过滤候选并在显式引用时拒 `CAPABILITY_POLICY_DENIED`；个人空间/缺省 `space_id` 不套治理类组织策略（§3.12.3）。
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

- **技能**：经自持技能目录物化后由产品覆写的 `LocalWorkspace.list_skills()` 返回真实 `Skill`（官方 `Skill` dataclass ＋ 公开 `LocalSkillLoader`），按能力 ID 关联，校验后装入该 Agent 实例的官方 Toolkit（§3.2.1）。
- **插件**：复用 `PluginInstaller` 安装登记与标准容器解析（`plugin_manifest`：`skills/`＋`mcp.json` 组件声明、确定性组件短 ID 与版本约束）；组件实体从固定目录解析，不依赖任何链接映射；提示级（技能/命令/子代理）与工具级（连接器/CLI）组件不直接执行插件脚本，hooks 处理器以用户/插件授权信任子进程执行（可联网、继承父环境＋凭证 scrub，§3.20.8／ADR-047）。组件解析单点落 **`references.resolve()`**（固定目录有效集：安装∩实体可用∩本机启停∩组织策略＋版本约束门），`round_assembly` 仅聚合调用。插件本体及所需组件分别通过安装、启停（本机状态表）、策略（组织空间门）、凭证门；共享组件按 ID＋版本约束去重，并保留父插件引用边（含 `account_id`）。零可装配组件、缺件或冲突必须可解释，不把插件误报成「未安装技能」；越权/缺失组件按显式冲突态 `selectable=False` 呈现。安装/卸载/启停的现有三类识别缺口须在同一能力域内补通；卸载插件不得删除组件（提取组件）的本机启停状态行。
- **连接器**：复用唯一 `ConnectorDirectory` → 官方 MCPClient → `ConnectorRuntime` 凭证注入；以真实 `list_tools` 与本轮 Toolkit schema 验证装配结果，不以 `add_mcp` 返回或进程启动即宣称工具可用。保留 http 运行时头与 stdio 一次性 spawn-env，不另建凭证路径。连接器未就绪（预热超时/失败）时本轮记 `degraded` 快照继续、不阻断整轮；连接成功后的工具发现失败显式报告，不自动调用业务工具测试「已使用」。
- **实例隔离**：每个官方 Agent 实例的能力输入固定为本轮快照；用户引用不修改工作区/会话/账号的持久启停设置。续接时按 `reply_id` 回读原快照；当前凭证撤销、组织禁用及安全硬拒仍即时阻止新执行。不能通过全局 `add/remove` 的临时来回切换实现本轮引用。装配快照应含版本/摘要及工具到能力的映射；正在运行的实体更新/卸载必须避免让快照悄悄指向新版本，无法保留原实体时明确失败。
- **同名**：展示名不是身份。官方 Toolkit 对同名 Skill 有后者覆盖行为，产品在进入 Toolkit 前确定唯一运行名：默认面保留 `SKILL.md` 声明的原始名，该名在有效集内不唯一时冲突各方统一改用 `cap_<capability_id>`；显式引用沿用 `cap_<capability_id>`（Skill 为公开 dataclass，按其字段构造实例副本，不改安装文件）；不依赖目录扫描顺序。同一连接器使用能力 ID 作为 MCP 名，保留工具真实命名映射，不能只按末尾工具名归因。
- **实际调用证据**：`TOOL_CALL_START` 是模型生成请求，不是执行；`TOOL_RESULT_START` 在拒绝/参数错误路径也存在，仍不能单独证明执行。内部工具以官方 `on_acting` 进入真实工具执行链的持久记录为准，结果结合同 `tool_call_id` 的 ToolResponse/ToolResultBlock；拒绝留为「已拒绝，未执行」。外部执行须匹配已提交调用和已校验回投，不能以请求到达冒充远端成功。
- 技能「已加载」与工具「已调用」是不同事实；插件显示已使用组件及其真实调用，不生成虚假的插件函数调用。已装配未使用是合法终态。所有真实执行保持原审批、计费和路径策略；严禁通过直接 `Toolkit.call_tool` 绕过普通工具权限检查。
- **全部能力路径使用同一有效集**：默认能力、显式引用与候选项共用同一解析结果（§3.2.1 唯一有效集：安装 ∩ 实体可用 ∩ 本机启停 ∩ 组织策略），不能只重验引用项。技能面已无分区副本，不存在装配侧撤销；连接器面按其公开撤销组合维护。下一轮停用隐藏与不可调用同时成立；当前在途快照沿用既定边界，凭证撤销/组织禁用仍即时阻止新调用。
- **新轮默认面过滤只保留连接器**：技能不再按摘要过滤（可见性由自持目录有效集决定，§3.2.1）；连接器按 `MCPClient.name`（＝`capability_id`）过滤停用项，覆盖停用/卸载与预热切换窗口；无停用连接器时不重建 Toolkit。
- **「停用后再卸载」已根治**：该场景曾因过滤身份取自安装实体而失效（卸载后实体消失、官方 `.seed` 仍装备该技能）。自持技能目录按有效集求值，卸载后该技能不进入任何 agent 的可发现面，旧 `.seed` 与旧分区不再被读取；特征化测试见 `tests/capability/test_skill_store.py`。
- **能力自述**：优先消费官方已提供的技能名称/描述发现与 `Toolkit.get_tool_schemas()`，仅把已核实的能力 ID/显示名/插件组件关系投影为产品语义，不另造独立发现服务/能力表。默认能力也在有效面中，显式引用的 monitor 为空不表示未装配。已安装但未就绪、缺凭证须区分，不能声称可调用；插件是组件组合而非虚构函数。
- **参数与观测边界**：官方负责工具参数修复、schema 校验、权限与执行。我方 `on_acting` 的能力归属、产物观测不得对全部工具原始 input 再做无保护严格解析而改变执行结果。安全校验在其所属边界继续失败即拒；非安全观测无法取得参数则不输出虚假证据、补 DEBUG 元数据，不能把观测失败升级为整轮失败。仅复用公开可得的规范化数据；公开面不足须在实施设计审核中明确，禁私有导入/二次修复器。

能力域新增错误码：`CAPABILITY_REFERENCE_INVALID`（parts/类型/身份非法，422）、`CAPABILITY_REFERENCE_UNAVAILABLE`（停用、零组件、组件缺件/冲突、发送后状态变化，**或引用目录读取组织策略失败**，409，安全 detail 指明引用与原因）、`CAPABILITY_ASSEMBLY_FAILED`（本轮目录解析/工具发现/技能加载失败，执行前阻断并记录失败项；**连接器本轮未就绪不在其列**——预热超时/失败记 `CONNECTOR_DEGRADED` 的 `degraded` 快照并继续，§8.17.8）。未安装、策略拒绝、连接器缺授权复用已有 `CAPABILITY_NOT_INSTALLED`、`CAPABILITY_POLICY_DENIED`、`CONNECTOR_AUTHORIZATION_MISSING` 等码，不输出原始异常、目录或凭证值。

## 3.20 插件标准容器格式与组件治理（Agent Plugins 1.1.0 地基）

> 元信息：角色=域设计·插件容器与组件治理｜状态=基线 v1（2026-12-28 插件标准化重构 S1）｜上游：用户裁定 D1–D8/DEC-1–DEC-4｜关联：§3.2.3/§3.3.2/§3.4/§3.8/§3.9/§3.12.3/§3.19.3、data-root §1.3、data-model §2.7.2

### 3.20.1 制品格式、双清单与短 ID 铸造

- **双清单职责与优先级**：`capability.json` 为**治理权威**（`capability_id/kind=plugin/version/display_name`＋`icon_key/source/permissions/summary`，安装记录/runtime 版本展示以它为准）；`plugin.json` 为 **Agent Plugins 1.1.0 标准纯净闭包**：必填 `$schema = https://agent-plugins.org/schemas/1.1.0/plugin.schema.json` 与 `name`（1–64 字符，`^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$`，禁 `--` 与 `..`）；可选 `displayName/version/description/author/homepage/repository/license/privacyPolicyUrl/termsOfServiceUrl/keywords/extensions`（`author` 须对象；`extensions` 须对象）。**未知顶层字段报告忽略（非致命），已知字段类型违例与 `$schema`/`name` 缺失致命拒 `CAPABILITY_MANIFEST_INVALID`**。`plugin.json` 的 `displayName/version` 仅可移植展示元数据，与 `capability.json` 同名时以 `capability.json` 为准。
- **标准固定位**（缺失不报错，类型违例该类拒 `CAPABILITY_MANIFEST_INVALID`）：`skills/<name>/SKILL.md`（Agent Skills 规范：frontmatter `name` 必填且须与目录同名、`description` 必填）；`mcp.json`（`$schema = https://agent-plugins.org/schemas/1.1.0/mcp.schema.json`，`mcpServers` 对象，每项显式 `type ∈ stdio|streamable-http|sse`）；`hooks.json`（标准五事件配置，解析与失败边界见 §3.20.8）。
- **短 ID 铸造（确定性映射，不随机不另设登记表）**：标准 `skills/<name>` 与 `mcp.json` server 无短 ID → 提取时铸造 `capability_id = base32(sha256("uwork:plugin-component:{kind}:{name}"))[:12].lower()`（`^[a-z2-7]{12}$`，与默认空间 ID 同法；60 bit 碰撞可忽略）。同名同类型跨插件稳定映射到同一固定目录能力 ID，装配解析（`references.resolve`）与恢复对账（`recover`）均可从插件目录重算组件身份，无需额外映射表；若同 ID 已装但版本不满足声明区间按 §3.8 冲突态处理，不覆盖已装内容。
- **内容身份＝archive_sha256**：共享提取生成**确定性组件归档**（相对路径排序＋固定时间戳/权限/压缩参数，同内容同字节），安装记录 `archive_sha256` 即组件内容身份（与 skill_store 物化目录名同源）；运行时在途快照钉扎 `digest` 仍为入口文件（marker）摘要（§3.8）。
- **组件版本与版本约束（DEC-1 保留）**：组件 `version` 取插件治理版本（`capability.json.version` 优先，缺省 `plugin.json.version`，缺省 `0.0.0`）；`compat_range` 默认精确 pin（＝该版本）；可选扩展 `extensions.com.uwork.component_compat`＝映射 `"skill:<name>"|"connector:<name>" → 区间`（如 `">=1.0 <2.0"`，经 `satisfies_range` 校验）声明跨插件共享组件兼容区间。引用边写入 `compat_range`，运行时 `references.resolve()` 校验已装组件版本满足区间，不满足→插件 `selectable=False` 显式冲突态（不降级不跳过）。
- **mcp.json 归一化为连接器组件**：`stdio` → `connector.json` `mcp_type=stdio`（`command/args/cwd`）；`streamable-http`/`sse` → `mcp_type=http`（`url/timeout`）并写显式 `transport` 字段保留原类型（登记口径；SSE 运行时传输映射沿既有连接器行为，后续接入适配）；`env`/`headers` 只保留键名为凭证键（`env_key_refs`/`headers_key_refs` 映射 `uwork:connector:{cid}:{KEY}` 与 `credential_keys` 元数据），**值不复制**（§3.10 零明文，用户授权后经钥匙串注入）；`name` 为 server 名（≤128）。
- **技能组件提取**：组件目录文件（SKILL.md 与资源）＋合成 `capability.json`（`capability_id=组件短 ID, kind=skill, version, display_name=技能名`）组成确定性组件归档；原技能目录若含旧 `capability.json` 以合成治理清单为准。
- **com.uwork 扩展（D7）**：标准外组件走标准 §8 扩展命名空间 `com.uwork`——声明进 `extensions.com.uwork`，文件放顶层 `com.uwork/`：`commands/*.md`（命令）、`agents/*.md`（子代理）、`cli/(bin/＋cli.json)`（CLI 工具）；`extensions.com.uwork.component_compat` 为上述版本区间声明扩展位，`source`/`commands`/`agents`/`setup_guide` 为方言归一化声明位（§3.20.5）。命名空间与代码包同域（`com.uwork`）。

### 3.20.2 组件面与安全三分口径（S2 详设占位登记）

| 组件类型 | 执行性质 | 落点与 S1 状态 |
|---|---|---|
| 技能 `skills/` | 提示级（Markdown，不执行脚本） | 共享提取为固定目录技能（S1 已实施） |
| 连接器 `mcp.json` | 工具级（审批＋路径策略＋凭证间接，**无沙箱**） | 共享提取为固定目录连接器（S1 已实施） |
| 命令 `com.uwork/commands/*.md` | 提示级 | 插件绑定不提取（S2a 已实施，§3.20.7） |
| 子代理 `com.uwork/agents/*.md` | 提示级 | 插件绑定不提取（S2a 已实施，§3.20.7） |
| CLI `com.uwork/cli/` | 工具级（审批＋capabilities/ 可执行豁免＋启动器按需注入凭证，无沙箱；出网按数据面登记） | 插件绑定不提取（S2a 已实施，§3.20.7） |
| hooks `hooks.json` | 生命周期级（授权信任子进程：可联网＋凭证 scrub＋失败隔离，ADR-047） | 插件绑定不提取（S2b 已实施，§3.20.8） |

- **安全三分口径**（按执行性质分界，不混称）：① 提示级＝技能/命令/子代理（Markdown，不执行脚本）；② 工具级＝MCP/CLI（审批＋路径策略＋凭证间接，**无沙箱**；不得宣称已沙箱）；③ 生命周期级＝hooks（用户/插件授权信任子进程，可联网、继承父环境＋凭证 scrub、失败隔离三级，§3.20.8／ADR-047）。模型生成的 Bash/PowerShell 命令由官方权限引擎审批＋`path_policy` 路径权限，并在 macOS 经官方 `BackendBase` 接缝注入 seatbelt 文件系统沙箱（执行根读写＋敏感路径 deny＋网络放行；不可用/非 macOS 回落裸机并披露，§3.20.8／ADR-048；不属插件组件三分）。
- **组件解析落点**：`references.resolve()` 是组件可用性唯一解析点（固定目录实体＋kind 匹配＋本机启停＋组织空间门＋`satisfies_range(version, compat_range)`）；`round_assembly` 只做聚合快照；插件详情与卸载去向由标准容器目录推导。**插件绑定组件（hooks/命令/子代理/CLI）可用性同源派生**：`references.usable_plugins()`/`plugin_gate()` 从唯一解析结果给出当前空间可用插件集，hooks 加载、命令目录与 slash 展开、CLI 注册表、子代理加载与 AgentCreate 均按该集过滤（组织空间策略外插件的绑定组件不加载/不展开/不注册；组织策略读取失败 fail-closed 按空集处理）。
- **内置技能引用面（2026-12-29 G1 登记）**：`references.resolve()` 在安装记录解析后并入 `builtin_skills.builtin_skill_sources()` 单源（与 `SkillStore` 共用同一枚举；构造 `origin=builtin` 技能引用，无安装记录、不占固定目录，`selectable` 套本机启停与组织空间批准门，组织空间未批准项记入 `policy_excluded` 不暴露）；`GET /v1/capabilities` 读面同源纳入内置技能只读行（不伪造安装记录）；`SkillStore` 有效集从同一解析结果取内置技能（不再另立第二枚举）。

### 3.20.3 PLUGIN_DATA 数据位

- 登记独立数据位 `<data_root>/plugin-data/<plugin_id>/`（data-root §1.3；`runtime_paths.plugin_data_dir` 生成物）：位于插件目录外（插件更新 rename 不丢数据）、避开 `capabilities/` 工具读硬拒树；跨插件更新保留；由插件绑定组件（S2b hooks 等）按最小权限读写（写仅 PLUGIN_DATA），插件卸载默认保留数据位（清理由用户确认）。S2b 起 hooks 执行以 `PLUGIN_DATA` 环境变量注入并在启动前创建该目录（§3.20.8）。

### 3.20.4 迁移与 clean break 验收口径（2026-12-28 S1-B）

- 产品未发布，旧组合包（`plugin.json` 的 `skills[]`/`connectors[]` 数组格式）不兼容：云端 `ArtifactScanner` 扫描与内核安装器（`plugin_manifest` 闭包校验）均拒 `CAPABILITY_MANIFEST_INVALID`，零残留、不自动转换为标准容器；旧插件须显式重打包为标准容器后上传/导入（`reconcile` 只收敛安装操作，不做格式迁移）。
- 本地库清库重建：`local_schema.sql` 已删 `links_json` 列（§2.7.2）；旧库重建沿用受权流程（停内核进程→账号库整目录备份并登记 SHA-256→移走旧库→重启按 `local_schema.sql` 新建；失败从备份完整恢复；不自动迁移、不增量补列）。清库须用户显式授权后执行。
- 验收：旧格式制品扫描拒用例（云端/内核双端）；SCENARIO-07 零残留；dev 数据根实测无旧插件实体（`capabilities/plugins` 不存在）；S1-B 自动化门（kernel-test/kernel-lint/client-check/console-check/guardrails/paths-check＋云端单测）全绿，真机走查在合入 dev 前单独完成。

### 3.20.5 第三方方言识别与归一化（2026-12-28 S3 登记；2026-12-29 移除网络导入来源）

- **解析单源（C1）**：方言识别与归一化集中在 `uwork_kernel/capability/dialect.py`（内核 staging 层）；主进程只做本地选件传输暂存入数据根 `cache/`（零解析零转换），预览端点与导入装配共用同一归一化结论。
- **方言闭集**：`standard`（Agent Plugins 1.1.0 标准容器）、`claude-code`、`qoder`、`workdeck`。识别按序判定：`.qoder-plugin/plugin.json` 存在 → `qoder`；`.claude-plugin/plugin.json` 存在 → `claude-code`；根 `plugin.json` 且 `$schema` 为 1.1.0 规范标识 → `standard`；根 `plugin.json` 且 `$schema` 为 1.0.0 规范标识且 `extensions["io.workdeck"]` 为对象 → `workdeck`；其余插件清单情形不可识别，拒 `CAPABILITY_DIALECT_INVALID`（422）。skill/connector 单包不走方言识别，`dialect` 恒为 `standard`。
- **归一化目标（标准容器）**：始终产出标准容器——`plugin.json`（`$schema` 1.1.0 闭包：`name` 保留，`displayName`/`version`/`description`/`author`/`homepage`/`repository`/`license`/`keywords` 按方言字段映射——`qoder` 的 `displayName`/`descriptionZh`/`tags`，`workdeck` 的 `extensions["io.workdeck"].displayName`，`claude-code` 的 `displayName`/`repository` 对象取 `url`；未知字段与方言专有字段不进入标准字段）＋`skills/` 直拷（Agent Skills 一致）＋`mcp.json`（如有可加载 server）＋`com.uwork/commands|agents/*.md`（如有）＋`extensions.com.uwork`。归一化产物必须通过 `plugin_manifest.parse_plugin_manifest` 校验：方言清单不可识别或结构非法拒 `CAPABILITY_DIALECT_INVALID`，归一化产物违标拒 `CAPABILITY_MANIFEST_INVALID`。导入路径在 `_stage_import` 以归一化产物重打包（合成 `capability.json` 走既有七步安装），必须走 `create_custom` 且 `confirmed=true`（`/v1/capabilities/install` 无确认门禁不可用）；自签与「未验证发布者」沿用既有口径。
- **`.mcp.json`/`mcp.json` 补 type**：server 含 `command` → `type=stdio`；含 `url` → URL 路径以 `/sse` 或 `/messages/` 结尾判 `sse`，否则 `streamable-http`（与官方客户端 URL 启发式及 `ConnectorDirectory` 解析校验同锚）；输出标准 `mcp.json`（`$schema` 1.1.0）。`env` 只保留键名、值置空字符串；`headers` 只保留键名与认证方案前缀（值以 `Bearer` 开头置 `Bearer `，其余置空）——提取器只按键名生成 `key_ref` 并据方案前缀推导 `auth_type=bearer`，凭证值不复制（§3.10 零明文）。
- **com.uwork 映射与声明**：`commands/*.md` → `com.uwork/commands/<relpath>.md`、`agents/*.md` → `com.uwork/agents/<relpath>.md`，并在 `extensions.com.uwork.commands` / `extensions.com.uwork.agents` 登记去 `.md` 的相对路径名称清单（排序）；方言来源记 `extensions.com.uwork.source = {"dialect": "<方言>"}`。命令/子代理运行时属 S2a 占位：本阶段只落文件与声明，不执行。
- **跳过组件披露（skipped）**：方言归一化未映射的组件不进入归一化产物，逐项记入 `skipped` 随预览与导入披露：`hooks`（`hooks.json` 或 `hooks/` 目录；方言导入跳过，标准容器 hooks 运行时见 §3.20.8）、`bin`（顶层 `bin/` 目录）、`cli`（WorkDeck `io.workdeck/{cli,install,auth}.json` 声明）、`mcp-extension`（WorkDeck `io.workdeck/mcp-extension.json`），以及不支持的组件目录逐条 `output-styles:<name>` / `workflows:<name>` / `lsp:<name>` / `themes:<name>` / `monitors:<name>`（`.lsp.json` 按键名逐条 `lsp:<server>`，缺键则 `lsp`）。**裁定**：`bin/` 与 CLI 声明不映射到 `com.uwork/cli/`——方言导入统一 skipped 披露（Claude Code `bin/` 无声明元数据可裁剪，WorkDeck CLI 声明与标准 CLI 容器形态不同），标准容器 hooks/CLI 运行时分别见 §3.20.8/§3.20.7。除上述组件与声明外其余顶层文件（README/LICENSE 等）忽略，不进入归一化产物。
- **Qoder guided-setup → 授权引导**：`type=guided-setup` 的 server 不写入标准 `mcp.json`（`_setup.url` 是配置页而非 MCP 端点，不伪造可连端点），写入 `extensions.com.uwork.setup_guide[<server>]`＝`{url, description?, descriptionZh?, capability_id, credential_keys}`：`url`（须 http/https）、`description`/`descriptionZh` 原样保留；`capability_id` 为确定性连接器组件短 ID（§3.20.1）；`credential_keys` 含占位键 `CONFIG`（`key = CONFIG`、`key_ref = uwork:connector:<cid>:CONFIG`、`is_required=true`、`is_secret=true`、描述指向配置页生成的个人配置）；不复制任何凭证值。预览授权要素披露「配置引导」（server 名＋配置页 URL）与「配置凭证键」（server:CONFIG），零凭证值；占位 `key_ref` 与既有连接器授权面同格式（`uwork:connector:<cid>:<KEY>`），供后续引导式连接器落地时直接对接；S3 不伪造成可加载 MCP server（无真实端点，装配必失败），也不新增引导式连接器运行时。
- **导入来源收敛（2026-12-29 裁定）**：客户端导入只保留本地 zip/目录单一来源（主进程 `stageIntoCache` 复制入 `cache/import-staging/<token>/`，再走 import/preview → `create_custom` `confirmed=true` `method=import`）；移除 `git`/`URL`/`marketplace.json` 网络来源及其主进程实现、IPC、UI 与测试，不再有 `source_skipped` 披露。方言识别与归一化（`dialect.py`）独立于来源保留（zip/目录方言插件仍归一化为标准容器）；内核零来源感知、零改动。

### 3.20.6 对话式创建器起草与导入（2026-12-28 S4 登记）

- 创建器是内置 prompt 技能（§3.12.4），只在工作空间起草标准容器（§3.20.1 闭包：`plugin.json` 1.1.0＋`skills/<name>/SKILL.md`＋可选 `mcp.json`；`com.uwork/commands|agents/*.md` 可随容器起草并在 `extensions.com.uwork` 声明的文件落位与 S3 归一化产物一致，运行时仍属 S2a）；不写 `capability.json`、不直接写固定目录；仅支持用户经能力页预览确认走 `create_custom confirmed=true` 导入。
- MCP 解析落点：已知端点/命令的第三方 MCP 写标准 `mcp.json`（显式 `type`；`env`/`headers` 仅键名占位，凭证值不落盘，§3.10）；仅有配置页链接时写 `extensions.com.uwork.setup_guide[<server>]`（与 §3.20.5 同结构，仅配置页声明，不伪造可连端点）；当前已装可用连接器/能力直接使用，不重复声明。
- 导入（单一入口）：创建器产出目录在「设置 → 我的能力 → 导入」点「选择目录」选中，`stageIntoCache` 复制入 `cache/import-staging/`（落点 cache/ 白名单校验）→ `ImportCapabilityModal` 预览授权要素与文件清单 → 确认导入（`create_custom` `confirmed=true`）；不设草稿特殊态或专用导入入口（无产物卡导入按钮、无 `?path=` 深链预填、无草稿专用暂存/路径预览 IPC）；暂存目录白名单（`cache/import-staging/`）由主进程导入落盘校验与内核 `cache/` 白名单共同约束。

### 3.20.7 com.uwork 组件运行时（2026-12-28 S2a 登记）

- **组件发现与绑定身份**：`plugin_manifest.discover_components` 解析标准容器内 `com.uwork/`：`commands/*.md`（kind=command，name=相对路径去 `.md`）、`agents/*.md`（kind=agent，name=相对路径去 `.md`）、`cli/cli.json`（kind=cli，name=`cli.json.name`）。三者均为插件绑定组件，**不共享提取**，实体随插件本体留在 `plugins/<plugin_id>/com.uwork/`；组件治理身份＝`(plugin_id, component_path)`（`component_path` 如 `com.uwork/commands/status.md`、`com.uwork/cli/cli.json`），启停键 `plugin:<plugin_id>:<component_path>` 存账号级状态表（无行＝启用），插件停用同时令其全部绑定组件不可用，插件卸载清理绑定状态行（DEC-3）。提取组件（skill/connector）仍按固定位提取并写引用边；绑定组件不参与提取组件校验与引用边，仅含绑定组件的插件在引用目录中仍可选中。
- **命令（提示级，不执行代码）**：`com.uwork/commands/<name>.md` 为 YAML frontmatter（`description`、`argument-hint`、`allowed-tools`）＋Markdown 正文。可用命令随 `GET /v1/capabilities/references` 的 `commands` 字段下发（仅 `key`（`插件名:命令名`）/`plugin`/`name`/`description`/`argument_hint`/`allowed_tools`，零正文）。slash 语法 `/插件名:命令名 [参数]`（插件名＝`plugin.json.name`；仅消息起始命中）：发送/编辑截断重发时由内核检索已启用插件命令并展开——Markdown 正文注入用户消息（`$ARGUMENTS` 替换为参数；正文无占位且带参数时正文末追加参数段），官方消息 `metadata.command` 记 `{plugin_id, plugin, name, source_path, allowed_tools}`；未命中保持普通文本。`allowed-tools` 解析为工具级规则（`Tool` 或 `Tool(pattern)`）：当轮由策略中间件以官方 `PermissionRule`（ALLOW，`source=command:<plugin>:<name>`）写入会话权限上下文，下一轮重建时清理；官方求值序 deny→ask→allow 不变，硬拒与安全 ASK 不被覆盖。frontmatter `model` 不应用（模型由会话统一决定，如实登记限制）。
- **子代理（提示级）**：`com.uwork/agents/<name>.md` 为 frontmatter（`description`）＋系统提示正文；聚合为官方 `SubAgentTemplate`：`type=<plugin_name>:<agent_name>`、`description`、`system_prompt_template`＝对 Markdown 正文做 `{`/`}` 转义后的字面模板（防止官方 `str.format` 因正文花括号失败），权限继承 leader（`override_leader_mode=False`、`extend_leader_permission_rules=True`、`extend_leader_working_directories=True`）。**官方边界与静态限制**：官方 `SubAgentTemplate` 无 `model`/`tools` 字段，两字段解析但不映射（worker 继承 leader 模型与工具面/权限；无法借模板收窄工具白名单）；模板仅在 `create_app` 启动装配时一次注入，**运行期插件安装/启停只影响下一次内核构建，不动态注册**（不臆测动态重载）；模板 `type` 全局唯一，重复类型按插件 ID 排序取首个并跳过其余（避免官方 `create_app` 重复类型报错）；非法代理文件跳过并记安全日志（零正文），不阻断内核启动。
- **CLI（工具级·DEC-2 首版无沙箱）**：`com.uwork/cli/`＝随插件分发的 `bin/` 可执行＋`cli.json`：`name`（`^[a-z0-9][a-z0-9._-]{0,63}$`，PATH 命令名）、`command`（相对 `com.uwork/cli/` 的 bin 路径，须在插件目录内且为普通文件，禁符号链接逃逸）、`args`（可选字符串数组，默认参数追加在调用参数之后）、`env`（可选非密钥键值对）、`credentials`（可选 `环境变量名 → key_ref` 映射；`key_ref=uwork:cli:<plugin_name>:<KEY>`，`KEY∈^[A-Z][A-Z0-9_]{0,63}$`，只存引用零明文）。
  - **managed-bin 注册表与 shim（2026-12-30 修订：shim 即启动器）**：内核 `cli_runtime` 从已启用插件（插件启用 ∩ 绑定组件状态非停用 ∩ bin 存在 ∩ 凭证齐全）产出 CLI 注册表（同名冲突双方都不注册并显式列 conflicts；`GET /v1/capabilities/cli` 响应附 `launch{kernel_url, command[]}` 与逐项作用域 `spawn_token`）；主进程 `managed-bin.ts` 把注册表物化为 `<data_root>/managed-bin/` 下稳定 shim（POSIX wrapper／Windows `.cmd`；原子写、全量重建清理停用/卸载残留）并写 `registry.json` 快照（0600，只含声明与路径，**不存启动令牌与凭证值**）。shim 不直接 exec 真 bin，而是调用产品启动器 `uwork-connector-launch --cli --kernel-url … --spawn-token … -- "$@"`：启动器换取本 CLI 载荷后以凭证 env exec 真 bin（默认 args 来自载荷，追加在用户参数之后）；非密钥 env 与默认 args 不再编译进 shim。shim 仅含内核地址与作用域启动令牌（非凭证明文，随停用/撤销失效），零凭证值。内核启动 spawn 时把 `<data_root>/managed-bin/` 前置到 `PATH`（稳定目录，装/卸/启停只重写 shim，不改 PATH、不重启内核）；停用/卸载/凭证不足即撤 shim 并同步撤销启动令牌。Agent 经终端工具以裸命令名调用。**模型 Bash 沙箱例外（§3.20.8）**：seatbelt profile 为已登记 CLI 基础设施增加受控只读＋可执行例外，仅覆盖 managed-bin shim 目录、`registry.json` 登记 bin 精确 realpath（不含兄弟文件/前缀/相似名）、以及启动器最小运行时（venv、解释器访问别名与真实安装前缀、可编辑包目录、httpx 所需公共 CA 束精确文件）；capabilities/ 其余文件与敏感路径 deny 清单仍拒（`.ssh`/`.aws`/`*.pem` 等仅公共 CA 束精确例外）。例外使模型可读取被放行 bin 正文（exec 所需），bin 为插件代码非秘密、零凭证值；凭证仍仅经 `/v1/cli-spawn-env` 注入 CLI 进程内存。
  - **凭证管道与按需注入（复用 spawn-env 机制；不经内核进程 env）**：内核新增 `/v1/cli-secrets`（GET 声明键与状态，零值；PUT/POST 只接受已声明 CLI `key_ref`，主进程复用 safeStorage 密文读面推送，主进程就绪补推与连接器凭证同链）；内核 `CliRuntime` 用 `SecretFetch`（复用 `connector/secrets.py` 读接口，独立内存存储实例）解析 `key_ref → env`，**仅保存在内存并按需经 `POST /v1/cli-spawn-env` 下发**，不写入内核 `os.environ`（Bash/MCP/其他子进程不继承）。`/v1/cli-spawn-env` 复用 `SpawnTokenRegistry`、启动器与 spawn-env 载荷形状：CLI 启动器持 `cli:<plugin_id>:<component_path>` 作用域令牌（常驻可撤销，按当前有效快照校验；停用/卸载/撤销/缺凭证即失效：凭证推送刷新时同步撤销失效令牌，交换端点每次刷新快照校验），无内核票据（该路径在票据中间件开放前缀内，端点自身验令牌且交换前刷新快照）；启动器换取 `{command, args, env}` 内存副本后 exec 真 bin，凭证只存活于该 CLI 子进程内存环境。连接器 stdio 仍走 `/v1/connector-secrets/spawn-env` 的内核票据＋一次性令牌（ADR-047 口径不变；两路径共用同一令牌表/启动器/载荷形状，不造第二套凭证管道）。缺凭证不出 shim 且运行时标 `CLI_CREDENTIAL_MISSING`（不注空值冒充成功）；`cli.json`、shim、`registry.json`、日志均零凭证值。CLI 凭证授权录入界面不在 S2a 范围（后端管道与零明文已就绪，如实登记限制）。
  - **Bash capabilities/ 可执行豁免**：内核 `HooksMiddleware.on_check_permission`（全部工具调用必经官方权限钩子）对 Bash/PowerShell 命令提取路径 token，命中硬拒树（capabilities、managed-bin 及敏感路径）须经 `path_policy.executable_allowed` 精确豁免（读 `managed-bin/registry.json` 注册表：仅登记的 CLI bin realpath 精确相等）否则 `DENY`；同目录兄弟文件、前缀/相似名、其他 capabilities 文件仍拒；不做 `capabilities` 子串全豁免；`managed-bin/` 纳入硬拒树（文件工具读写硬拒，防自我豁免）；读/写/附件等工具的硬拒判定不变（可执行豁免仅限执行面，CLI bin 正文仍不可被文件工具读取）。
  - **治理口径**：CLI 首版无沙箱，经官方 `PermissionEngine` 审批、`BASH_SUBSTRING_DENY` 硬拒与上述执行路径门；出网属数据面（非模型控制面唯一出网点红线），按蓝图 §4.3 登记鉴权/域约束；跨平台 bin 分发与运行时依赖探测（如 Office 本机依赖）与缺依赖用户态仍为后续项。
  - 错误码（本节登记）：`CLI_CREDENTIAL_MISSING`（CLI 必填凭证未授权；运行时不可用且不注册 shim）、`CLI_COMPONENT_CONFLICT`（多插件 CLI 同名，双方不注册）、`CLI_BINARY_MISSING`（声明的 bin 不存在或越界）、`CLI_ENV_CONFLICT`（多 CLI 注入同名环境变量且值不同，相关项不激活）。

### 3.20.8 hooks 生命周期组件与执行模型（2026-12-28 S2b 登记；2026-12-29 ADR-047 执行模型对齐业界与事件扩展）

- **解析单源与失败边界**：`hooks.json` 按 Agent Plugins 1.1.0 §7.3 由 `capability/hooks_manifest.py` 解析：顶层闭包（`$schema = https://agent-plugins.org/schemas/1.1.0/hooks.schema.json`＋`hooks` 对象，无其他顶层字段）；外层非 JSON/版本不符/结构非法 → 该插件 hooks 组件禁用（`HOOKS_CONFIG_INVALID`，不使插件失效，安全日志零正文）；`hooks` 成员仅五事件闭集 `SessionStart`/`UserPromptSubmit`/`PreToolUse`/`PostToolUse`/`Stop`，未知事件、空数组或非数组成员跳过；单个 handler 为闭包对象 `{command, args?, extensions?}`，`command` 为单 token（bare 可执行名或 `./` 插件根内相对路径，禁占位符展开；realpath 须留在插件根内，符号链接逃逸/越界/含空白或非法字段 → 跳过该 handler 并继续其他 handler 与事件）；`args` 字符串数组仅在此单遍、非递归展开 `${PLUGIN_ROOT}`/`${PLUGIN_DATA}`（不展开 `command`、`extensions`）；`extensions` 各命名空间值须为对象，违例仅跳过该 handler。组件按插件启停＋绑定启停键 `plugin:<plugin_id>:hooks.json` 加载（DEC-3）；组件实体随插件本体留在插件根，不提取。
- **子进程执行契约（`capability/hooks_runtime.py`）**：每次事件调用每个 handler 均启动全新进程，执行后端＝官方 `LocalBackend` 普通子进程（ADR-047：hook 为用户/插件安装授权的扩展代码，**可联网**，不再套 OS 沙箱）；工作目录＝插件根（用户源＝用户 hooks 根）；环境变量注入 `PLUGIN_ROOT`（插件根 realpath）与 `PLUGIN_DATA`（启动前创建该目录，可写，跨更新保留），**环境继承父进程并 scrub 内核凭证键**（网关令牌等不向 hook 泄漏，业界做法），`HOME`/`TMPDIR` 指向 PLUGIN_DATA；标准输入写入单一 UTF-8 JSON 对象后立即关闭；标准输出与标准错误并发消费（标准错误不阻塞退出）；标准输出为空/仅空白＝无意见，状态 0 且输出单一 JSON 对象须通过该事件输出闭包校验（`{}` 非法；`additional_context`/`reason` 须非空字符串），其他输出＝非法输出；非零退出、超时（单次上限 30s，超时杀进程组）、输出超过 1 MiB、启动失败均判 handler 失败且不产出任何结果（错误码 `HOOK_HANDLER_FAILED`，安全 detail 仅失败类别、零正文/零 stderr）。失败隔离三级：组件级（外层非法仅禁用该插件 hooks）、事件级（非法成员仅跳过该事件）、handler 级（非法/失败仅影响该 handler）；成功结果由调用方按事件语义合并，`deny` 优先于 `allow`，`allow` 优先于无意见。
- **执行沙箱与凭证暴露两轴口径（2026-12-30 登记，ADR-048；修订 ADR-047 模型 Bash 无 OS 沙箱部分）**：
  - **轴 A（围堵档）**：不可信的模型生成代码 → 沙箱档；用户/插件授权扩展（hooks/MCP/CLI）与产品自身代码（WebFetch）→ 裸机档，不套沙箱（hooks 可联网、继承父环境＋凭证 scrub，见上；MCP/CLI 审批＋路径策略；WebFetch 走产品 SSRF 校验）。模型 Bash/PowerShell 经官方 `BackendBase` 接缝（`SpaceExecutionWorkspace.list_tools` 覆写，仅 shell 工具注入）走文件系统沙箱：macOS seatbelt `SandboxedBackend`（执行根读写挂载＋系统运行只读＋敏感路径 deny 复用 `platform/path_policy.py` 清单＋env 白名单不含内核秘密）；**只管文件系统、不禁网**（`(allow network*)`，对齐 QwenPaw 的 pip/git/npm/curl 可用性理由）；受控只读＋可执行例外仅覆盖已登记 CLI 基础设施（managed-bin shim 目录、`registry.json` 登记 bin 精确 realpath、启动器最小运行时与公共 CA 束精确文件；镜像 `path_policy.executable_allowed` 精确豁免语义，capabilities/ 其余路径与敏感路径 deny 清单仍拒，仅允许模型读取被放行 bin 正文作为 exec 所需）；凭证不进入 env 白名单或 bin/shim/registry。Windows 平台经 AppContainer 实现同类 deny-default 读隔离（`WindowsAppContainerSandbox`：`CreateAppContainerProfile` 建容器 SID `S-1-15-2-*`（Win10 build 10240+、无需管理员）；对执行根读写 ACE、系统运行路径与已登记 CLI 基础设施只读 ACE、敏感路径 deny ACE，其余默认拒；网络放行授 `internetClient`/`internetClientServer`/`privateNetworkClientServer` capability SID `S-1-15-3-1/-2/-3`；进程以 `PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES` 带 AppContainer SID 创建并挂 kill-on-close Job Object 回收；探针按 build≥10240 与关键 API 存在判定，旧 Windows/缺 API 回落裸机并披露，**不使用 WRITE_RESTRICTED 冒充沙箱**）。**Windows AppContainer 已实现、真机验证待 Windows 环境；真机 Windows 走查为必需后续项**（开发机 macOS 仅 mocked 单测）。平台探针不可用（旧 Windows/缺 API 或 Linux 等其他平台）回落官方 `LocalBackend` 裸机并如实披露（告警日志 `bash_sandbox.unavailable`＋文档登记），**不 fail-closed 拦死**；Linux 覆盖为后续项。文件工具（Read/Write/Edit/Glob/Grep）保持官方后端与官方权限引擎路径策略；不自研 shell 解析器/政策引擎（ADR-006 官方 `PermissionEngine` 唯一权威，§8.5 R-1 残留裁定不变）。
  - **轴 B（凭证暴露）**：任何档都不把内核秘密放进子进程 env。内核启动读入 `UWORK_KERNEL_SECRET` 解码进内存后即从 `os.environ` 移除；`RuntimeAuthState.from_env` 读入 `UWORK_KERNEL_BEARER`/`UWORK_GATEWAY_TOKEN` 后同样移除（消费走内存 `RuntimeAuthState`/传入 secret）；hooks 凭证 scrub 键集补 `UWORK_KERNEL_BEARER`（`UWORK_GATEWAY_TOKEN`/`UWORK_KERNEL_SECRET` 同列）；CLI 凭证不再写内核环境，仅经 `/v1/cli-spawn-env` 启动器按需注入 CLI 自身进程（§3.20.7）；沙箱 env 白名单仅 `PATH`/`LANG`/`LC_ALL`/`TZ` 与 `HOME`/`TMPDIR`（指向执行根）。裸机（hooks/MCP/CLI/WebFetch）≠ 拿得到内核秘密。
  - 保留 `sandbox/base.py::run_process`（独立进程组、stdin 写入关闭、stdout/stderr 并发增量收集、输出 1 MiB 上限即 killpg、超时/取消按进程组强杀）供 hook 与沙箱复用；沙箱后端＝macOS seatbelt（`SeatbeltSandbox`）＋Windows AppContainer（`WindowsAppContainerSandbox`，Win32 封装见 `sandbox/windows_api.py`/`windows_ctypes.py`），**不恢复旧 Windows WRITE_RESTRICTED 受限令牌实现**；探针不可用平台回落裸机并披露，Linux 覆盖列后续项；Windows AppContainer 真机验证待 Windows 环境。
- **事件挂点与语义（`capability/hooks_middleware.py`／`hooks_product.py`；标准五事件＋ADR-047 扩展）**：
  - `PreToolUse`＝官方 `on_check_permission`（先例 `space/decision_permission.py`；先 `base = await next_handler(**input_kwargs)` 委托引擎与组织策略/空间策略/风险辅助，再合并 hook 决策替换 `PermissionDecision`）：事件输入含公共字段 `hook_event_name`/`session_id`/`cwd`/`tool_use_id`/`tool_name`/`tool_input` 与可选 `tool_profile`；任一 handler `deny` → 返回官方 `PermissionDecision(DENY, message=合并原因)`（原因到达模型工具结果，零执行）；`allow` 仅将**非安全、非策略**的 `ASK`（`bypass_immune=False` 且非 `Rule:`/`Safety check:` 约束）转 `ALLOW`，不短路引擎 `DENY`、组织/空间策略规则、`bypass_immune` 安全 `ASK` 或已拒绝结果；无意见沿用 `base`；handler 失败/超时不产生决策、沿用 `base`（ADR-047 对齐业界失败放行，取代原 fail-closed 阻断；沙箱不可用触发亦移除）。
  - `PostToolUse`＝官方 `on_acting` 观测（先例 `capability/round.py`）：在 `next_handler` 产出完成的 `ToolResponse` 后、Agent 继续前调用 handlers（`INTERRUPTED`/未完成结果不触发；`DENY` 走审批层不进入 `on_acting`）；事件输入含 `tool_use_id`/`tool_name`/`tool_input`/`tool_result` 与可选 `tool_profile`（含输入与结果投影）；成功返回的 `additional_context` 以官方 `HintBlock` 追加到 Agent 上下文（`state.append_context`），原工具结果不改写；handler 失败不阻断（规范要求），仅记安全日志；**终态缓冲（2026-12-29 登记）**：`on_acting` 收到终态 `ToolResponse` 时先缓冲，待 PostToolUse handlers 执行并注入上下文后再 yield——外层官方 `ToolOffloadMiddleware` 收到终态 `ToolResponse` 即取消内层 drain 任务（仅 state-injected 的 Read/Write/Edit 同步直通绕过），缓冲确保 Bash/Glob/MCP 等非 state-injected 工具同样完成 PostToolUse，不改官方钉版。
  - `Stop`＝官方 `on_reply` 吞 `ReplyEndEvent` 强制续轮：仅对根 Agent 正常完成边界（`finished_reason` 为 `COMPLETED`，或 `EXCEED_MAX_ITERS`）调用 handlers；事件输入含 `continuation_active`（本次 root-agent 工作是否在履行此前 Stop 续接请求，连续续接保持 true，新用户请求/挂起恢复重置 false）；任一成功 `continue` → 吞该 `ReplyEndEvent` 并把全部 `reason` 以 `HintBlock` 注入续轮上下文；**官方限制处置**：`INTERRUPTED`（及 `ERROR`）不可吞也不触发 Stop；吞 `EXCEED_MAX_ITERS` 前先解阻下一轮（调低 `state.cur_iter` 至 `max_iters` 以下）；连续续接受有限上限（代码常量 3 次）约束，超限不吞并放行终态；连续吞事件须确保轮间存在真实推理/执行进度（官方在无进度连吞时抛 `RuntimeError`）；计费预检仅首轮在 `on_reasoning` 执行一次，Stop 续轮不重跑预检，由既有逐调用 `checkpoint`（`on_model_call` 与 `TOOL_CALL_START` 前）守卫在余额/策略不足时阻断后续调用；handler 失败不产生 `continue`、不触发续轮。
  - `SessionStart` / `UserPromptSubmit`：官方七钩子无对应点，产品层自挂于发送链路 `dispatch/send.py`（非平行实现）。`SessionStart` 仅在新根会话建立后、首次模型请求提交前运行一次（续用/重开既有会话不触发；handler 成功返回的 `additional_context` 注入当条消息上下文准备；失败不阻断请求，规范要求）；`UserPromptSubmit` 在每次外部用户提交（首条与后续，含程序化提交）进入官方 `/chat/` 前运行，事件输入含当前请求文本 `prompt`；任一成功 `deny` → 抛 `HOOKS_REQUEST_DENIED`（403，携带安全拒绝原因）阻断整请求（含附件）且不投递任何 `additional_context`；handler 失败/超时不阻断（ADR-047 失败放行）；通过时全部成功 `additional_context` 随消息上下文注入接收 Agent。
- **扩展事件挂点（ADR-047，仅用户源；插件源恒标准五事件）**：
  - **官方接缝直接挂**：`PostToolUseFailure`＝`on_acting` 工具失败终态（`ToolResultState.ERROR`；`INTERRUPTED`/`DENIED` 不触发），输入同 PostToolUse 附失败结果，`additional_context` 注入、不阻断；`PermissionRequest`＝`on_check_permission` 引擎判定为 `ASK` 即将询问时触发（与 PreToolUse 同源不同时机，桌面标准事件），可 `allow`/`deny`/`ask`（allow 约束同 PreToolUse 口径，不短路引擎 DENY/策略/安全 ASK）；`PreCompact`/`PostCompact`＝官方 `on_compress_context` 前/后（先例 `model/preference.py`），`additional_context` 注入（压缩后重注入约定）；`StopFailure`＝`on_reply` 终态 `ERROR`、`Interrupt`＝终态 `INTERRUPTED`，观测性 `additional_context` 注入、不吞终态。
  - **产品层挂点（先例 SessionStart/UserPromptSubmit）**：`SessionEnd`＝会话删除＋归档（`space/delete.py` 删除完成后与 `api/spaces.py` 归档路由，reason 区分 delete/archive；清理/归档副作用、无决策控制，观测失败放行）；`Notification`＝官方挂起事件观测（`turn/admission.py` 流中 `REQUIRE_USER_CONFIRM` → notification_type=permission_prompt、`REQUIRE_EXTERNAL_EXECUTION` → notification_type=needs_input，可选安全固定文案 message，无决策控制；任务完成通知属 Stop 用例）；`PreModelSwitch`/`PostModelSwitch`＝`model/switch.py` 切换前/后（输入含 from_model/to_model；Pre 可 `allow`/`deny`，显式 deny 返回 `denied` 403＋原因且不修改会话配置、handler 失败放行，Post 在 applied 后观测）。
  - **待接缝/不接**：`SubagentStart`/`SubagentStop` 为桌面标准事件（Qoder 有），经核实**延期**（2026-12-29）：官方 AgentScope 无子代理生命周期钩子/事件，`AgentCreate` 工具成功仅返回成员名文本、不含 worker agent_id/类型，创建行为已可经 PostToolUse `matcher=AgentCreate` 覆盖；UWork 子代理为官方团队成员（持久 worker 会话，可多次续轮，仅 `TeamDelete` 整队解散，无单成员终态事件），worker 的 `ReplyEndEvent` 是单轮回复结束而非子代理生命周期终态，且中间件工厂仅传 user_id/agent_id/session_id、未暴露 worker/leader 角色——不造平行接缝，`SubagentStart`/`SubagentStop` 暂入 skipped 披露，待官方提供子代理生命周期事件后接；UWork 无对应物的 CLI/UI 专有事件（ConfigChange/CwdChanged/FileChanged/Worktree*/MessageDisplay/Task*/TeammateIdle/Elicitation*/Setup 等）不接。
  - 扩展事件 matcher 随 Claude 方言（工具事件含 PermissionRequest 按工具名；SessionStart/SessionEnd/PreCompact/PostCompact/Notification 按 source/reason/type；其余忽略）；输出契约随事件（`additional_context`／`deny`／`allow`／`continue`），失败隔离三级复用。
- **tool_profile 操作语义投影（`capability/tool_profile.py`）**：按官方 `ToolBase` 的 defined operation 与 `is_read_only`/`check_read_only` 判定（查询工具类型/官方动态只读面，**禁止仅凭工具名或同名字段判定**）：`mcp`（官方 MCP 工具：`{name, arguments}`，`arguments` 缺省为空对象）；`shell`（官方 `Bash`/`PowerShell` 等以 shell 解释命令串的非 MCP 工具：`{command}`）；`file.read`（官方 `Read`：`{path}` 绝对路径）；`file.modify`（官方 `Write`/`Edit`：`{operations:[{kind:write|edit,path}]}`）；`web.fetch`（产品只读网页抓取工具 `WebFetch`：`{url}`）；`web.search` 无原生工具不映射（五投影）。`PostToolUse` 结果投影按官方 `ToolResponse` 内容与状态生成（`shell` 缺退出码时整份 `tool_profile` 省略；`file.modify` 成功 `{}`/失败 `{error}`；`file.read` 文本/二进制内容或 `{error}`；`mcp` 原生结果对象）。未匹配任何操作语义的工具省略 `tool_profile`（不伪造）。
- **hooks 读面与设置页（2026-12-29 G2 登记）**：新增只读 `GET /v1/capabilities/hooks`（§3.18）投影 `hooks_registry` 单源（与运行时加载共用 `inspect_hook_plugins` 解析与启停判定）：按已安装且含 `hooks.json` 的插件返回 `plugin_id/plugin_name/display_name/plugin_enabled/binding_enabled/binding_id/events[{event,count}]/skipped`（外层非法附 `error_code=HOOKS_CONFIG_INVALID`）及整体 `skipped`，不含 handler 命令/参数/扩展与正文。写面无新机制：绑定启停复用 `business_capability_state` 身份键 `plugin:<plugin_id>:hooks.json`（DEC-3）与既有 `/v1/capabilities/{id}/enable|disable`（支持绑定身份键的存在性校验）；设置中心新增 `HooksPage`（`/settings/hooks`）按五事件分组展示已配置 hooks 与插件/绑定启停开关（插件停用时开关禁用并说明），含 loading/empty/error/disabled 态，不提供创建/编辑写面。
- **用户级 hooks 与统一聚合（2026-12-29 裁定登记，取代 G2 读面形态）**：hooks 双配置来源、存储分离、运行时统一。插件源不变（上文）；用户源＝账号级自配，配置位 `accounts/<key>/hooks/hooks.json`、数据位 `accounts/<key>/hook-data/`（§1.3/§1.4），格式随 Claude Code hooks 方言（官方文档 code.claude.com/docs/en/hooks 为语义源，与 Qoder settings hooks 块同构、可整块粘贴迁移）：顶层 `hooks` 对象，事件→matcher 组数组 `{matcher?, hooks:[handler]}`；handler 首版仅消费 `type:"command"`（`http`/`mcp_tool`/`prompt`/`agent` 逐项跳过并披露）。command 双形态：无 args＝shell 形态（命令串交平台 shell `sh -c`／Windows PowerShell）；有 args＝exec 形态（command 单可执行 token＋args 直 spawn 无 shell，校验复用插件源 command 闭包，`./` 解析留在用户 hooks 根内）。`matcher` 三档语义（`*`/空/省略＝全部；纯字母数字`_`/`-`/空格/`,`/`|`＝精确或列表；其余＝未锚定正则），仅 PreToolUse/PostToolUse 按工具名匹配，其余事件 matcher 忽略；`timeout` 秒逐 handler 可覆写，默认随 Claude（command 600、UserPromptSubmit 30）；`async:true` 后台运行不阻塞且**不参与 deny/allow/additional_context 决策**（Claude 语义），后台任务集进程退出 abort+join（2026-12-29 复审裁定：挂内核 lifespan，async hook 独立跑完、不被会话退出打断，贴近 Claude 后台语义）。占位符 `${HOOK_ROOT}`/`${HOOK_DATA}` 单遍非递归展开（args 与 shell 命令串），env 注入 HOOK_ROOT/HOOK_DATA，cwd＝用户 hooks 根；执行与插件源同走授权信任子进程（ADR-047：`LocalBackend` 可联网、继承父环境＋凭证 scrub），用户源信任来自用户配置（取代原独立进程沙箱＋「不引入信任门」口径）。
- **可执行事件闭集与失败隔离（ADR-047 扩展）**：插件源运行时恒标准五事件（Agent Plugins 1.1.0）；用户源可执行事件扩为标准五＋`PostToolUseFailure`/`PermissionRequest`/`PreCompact`/`PostCompact`/`StopFailure`/`Interrupt`（官方接缝）＋`SessionEnd`/`Notification`/`PreModelSwitch`/`PostModelSwitch`（产品挂点）；`SubagentStart`/`SubagentStop`（延期，理由见上）及其余识别的 Claude 事件名暂入 skipped 并页面披露，不静默执行。用户文件外层非法→整个用户源禁用并披露（不影响插件源）；单 handler 非法/不支持类型逐项跳过；三级隔离复用既有范式；handler 失败/超时失败放行（ADR-047）。
- **管理态与写面（编辑时校验）**：逐 handler 启停存同文件顶层 `state`（Codex hooks.state 先例），键＝`event:group:handler` 位置键；**唯一写者为用户级保存端点**，写时随配置原子重算位置键（os.replace 原子写，personal_preference 先例），外部手改的位置漂移如实容忍。`GET/PUT /v1/capabilities/hooks/user`（§3.18）：GET 返回用户配置与 state；PUT 整份提交，服务端校验（事件闭集/matcher 语法/command 非空/args 字符串数组/timeout 正整数且≤600/state 键闭包），失败固定错误码＋字段标识（不回显命令正文），成功原子写；账号级 mutation_lock 互斥。页表单与服务端同规则双重校验，字段级错误展示，保存失败保留草稿＋可重试原因。
- **加载与 dispatch 单源**：`hooks_registry.load` 合并两源为规范化 `HookBinding`（source/source_id/root/data/argv 形态/matcher/timeout/async）；插件源照旧 plugin_gate 空间语义，**用户源账号级全空间生效**；matcher 过滤＋async 调度收敛单一 dispatch 层（hooks_runtime），middleware/hooks_product 只消费该层，不逐路径散检。读面 `GET /v1/capabilities/hooks` 升级统一清单：按来源（用户级行＋插件行）返回事件→handler 明细（command/args/matcher/timeout/async/enabled）＋来源标注＋启停态＋skipped；本地设置 UI 可展示命令（用户自配/插件向本地用户披露），零正文红线仍约束日志/审计/诊断/云端。插件 hooks 正文只读 `GET /v1/capabilities/{plugin_id}/hooks` 供插件详情预览。
- **UI 协同（client-ui 登记）**：HooksPage 统一聚合（按事件分组含 ADR-047 扩展事件，用户级条目可编辑/删除/启停＋插件条目标来源/启停/展开正文/跳详情），页头「新增钩子」表单（事件/matcher/命令/参数/超时/后台）；插件详情页只读 hooks 预览；不支持/跳过集中「未生效」披露区带原因。
- **错误码（本节登记，均零正文）**：`HOOKS_CONFIG_INVALID`（hooks.json 外层非法，组件禁用）、`USER_HOOKS_CONFIG_INVALID`（用户级配置外层非法或保存校验失败，用户源禁用/保存拒绝）、`HOOK_HANDLER_FAILED`（单 handler 启动失败/超时/非零/输出非法/超限，无结果；ADR-047 失败放行不阻断）、`HOOKS_REQUEST_DENIED`（UserPromptSubmit 显式 deny 拒绝整请求的 HTTP 域错误码，403）。`HOOKS_UNAVAILABLE` 随 ADR-047 退役（hooks 专用 OS 沙箱已删除；模型 Bash 沙箱不可用按 ADR-048 回落裸机并披露，不设探针错误码）。


