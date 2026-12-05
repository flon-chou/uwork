# Agent 全生命周期系统化重构计划（2026-12）

## 0. 触发与裁定

dev 环境四会话「发送没反应」报障，坐实系统性根因：**多内核进程共用同一账号 SQLite，孤儿进程恢复扫描毒杀当前进程轮次**；叠加 BYOK 供应商错误被官方通用化、前端无「原因＋建议」提示。审核轮补充四问题：产物不在工作空间、默认空间名应为 `YYYYMMDDHHMM-X`、系统提示词缺成体系纪律、任务监控按轮而非会话整体。

用户裁定（本计划最高约束）：
- **系统化重构，不在现有代码上打补丁**；产品**未发版，不留双轨兼容/别名/回放兜底**，废弃路径直接删。
- **通用「专家工作台」桌面 Agent 平台框定**：政务文档只是场景之一，纪律与文案 capability-neutral，不绑死单一场景/OS/路径。
- **调研先行**：QwenPaw/Codex/OpenCode/DeepSeek Harness 四家源码级调研已完成（§2），据此重构计划与设计。
- 待确认项**逐个**咨询用户；授权清理孤儿；先出计划/设计再执行代码。

本计划覆盖七域重构。延迟机制未坐实部分先取证再修（§4），不靠猜改码。

## 1. 根因与证据（已坐实）

### 1.1 孤儿进程毒杀（主根因）
- 现场 5 内核进程，4 绑账号 `t35mr2rnnqxc`；`lsof` 证实当前 app 仅连 18818，37802/46912/6465 为无客户端孤儿（另无账号 72548）。
- 四会话共用 agent `524188874d9d4da389f03260703b91ad`；用户消息 18:34:58–18:37:15 落库，四回复 18:39:55–56 的 0.8s 内一起开始、18:39:57.8 的 74ms 内一起标 terminal error——批量外部收口特征。
- 机制：官方 `get_session_status` RUNNING 判定依赖 message bus 会话运行锁（`agentscope/app/_service/_session.py:147`）；内核用 `InMemoryMessageBus`（`app.py:119`），锁进程内私有。孤儿看不到当前进程锁 → 判 idle → `round_recovery.py:244` idle→error 标 error，写共享 platform.db。
- 「换有 Token 模型仍失败」：qwen 轮次本已跑出 thinking/text，孤儿收口触发云端封账 → 当前进程计费守卫下一工具调用前查云端轮次＝已关闭 → should_stop 中止（`billing_round.py:207`）落 unknown。与 Token 无关。

### 1.2 进程生命周期缺陷（按阶段）
| 阶段 | 现状 | 缺陷 |
|---|---|---|
| spawn | `kernel.ts:96` spawn("uv")，`stdio=["ignore","ignore","pipe"]`（:97） | stdin=ignore → 内核无法感知父死亡；uv 再 spawn python 孙进程 |
| 异常父死亡 | 无看门狗 | 崩溃/强退/dev 重载 → python 孙进程存活成孤儿（主因） |
| 单例 | 无账号级锁 | 多进程共服务同账号、共写 SQLite |
| 优雅停止 | stopLocked 只 child.kill() 杀 uv(:180) | python 孙进程残留 |
| 启动回收 | 仅端口预检(:70-79) | 不回收 stale 内核 |
| 恢复扫描 | round_recovery 每 30s | 跨进程误收口 |
| 存储 | engine.db journal_mode=delete | 多进程共写单写者阻塞全部读写 |

### 1.3 错误信息三层丢失
官方 `_classify_error` 有意以通用文案替换供应商原文（`agentscope/app/_service/_errors.py`，ErrorInfo 仅 type＋generic message）→ BYOK 2056「Token Plan 上限」→ invalid_request 通用英文 → 前端 `model.ts:120`「本轮失败，可安全重试。」。聊天域无「原因＋建议」错误卡。

### 1.4 工作空间模型缺陷（产物落点）
设计已保证执行根恒存在：`bind_session` 未指定空间自动建每会话默认空间（D-09，`spaces.py:87`），执行根＝用户主文件夹或默认 `account/spaces/<id>`（`spaces.py:280`）。**「未绑定」场景不存在**。bug 在于官方 `LocalWorkspaceManager.get_workspace` 把 workdir 定为 `basedir/agent_id`（`_local_workspace_manager.py:129`），Bash backend getcwd 返回该 workdir（`_backend.py:931`），**无视已存在的 execution_root**；execution_root 仅被注入为权限面附加目录（`space_policy.py:104`）。内部状态/能力根（agent 目录）与用户产物工作空间（execution_root）混淆 → 相对路径写文件落 agent 目录而非空间文件夹。

### 1.5 命名
默认空间名＝`_DEFAULT_SPACE_NAME · {count+1}`（`spaces_crud.py:299`）。用户裁定改为 `YYYYMMDDHHMM-X`（X 同前缀从 0 递增）；**命名面＝默认空间名**（已确认），会话标题不动。

### 1.6 系统提示词缺成体系纪律
现状＝官方默认 sys_prompt＋市场人设（expert_sync，仅内存）＋skill 注入（`capability_round.py:289`）＋AGENTS.md 附加（space_policy）。无第一方 authored 的系统/Agent/工具纪律主体，无分层/唯一 owner/运行时注入。

### 1.7 任务监控按轮
`TaskMonitorPanel.tsx:46` 取单轮 monitor（rounds.find(selectedReplyId) ?? last）＋「第 N 轮」下拉(:63)；数据源＝每 reply 的 monitor_json。非会话整体监控。

### 1.8 UI 两点
用户气泡黑底＝`--uw-action-primary:#202020`（tokens.css:129）被气泡背景复用（chat.css:305）；能力 chip 比例失衡（chat-composer.css:376，brick 18×18 套 14px 图标）。

## 2. 业界共识与 UWork 取舍（调研结论，重构设计依据）

四家源码级取证（克隆/镜像在 tmp/research-competitors/，过程产物任务结束清）：QwenPaw@09b2bb7、Codex@582e5f8、OpenCode(anomalyco/opencode@dev)、DeepSeek Harness(deepseek-ai/deepseek-harness@master)。

### 2.1 提示词架构共识（4/4 收敛）
1. **分段/分层装配，非单块巨文**；每条事实唯一 owner（DSH index.ts:191-242）／贡献者按 priority（QwenPaw prompt_manager.py:61-135）／base＋动态片段（Codex）／短基线＋按装配工具条件注入＋模型小补丁（OpenCode system-prompt.ts:9-27）。
2. **第一方＝capability-neutral 纪律**；角色/沟通风格＝可配置 persona 层（DSH 明确分离）。
3. **运行时事实**（沙箱态/审批策略/cwd/可写根）动态注入独立上下文，不写死（Codex permissions_instructions.rs；DSH user-role 快照）。
4. **稳定指令前置**利 KV-cache（DSH）；工具纪律只注入已装配工具（OpenCode）。

### 2.2 纪律共识
- 系统：沙箱优先/deny-default/fail-closed；受保护元数据只读；**拒绝即终局禁绕道/禁换等价工具**；allowed-once 唯一授权；不可信内容当数据防注入；破坏/不可逆/花钱/外发先问。
- Agent：persist 但 blocked/需决策/需授权即停；多步规划琐碎跳过；真实证据验证（run 而非 assume）；纠正跨轮持久；禁轮询（结束回合等通知）。
- 工具：专用工具优先于 shell；读后编辑；edit unique-match；独立并行/依赖串行；exit-code 自检；禁 echo 噪声。
- 输出：按交付物分档简洁；禁 AI 味；绝对路径行号锚；结果内联；禁播报例行读取。

### 2.3 UWork 必须补（竞品缺）
计费预检纪律（花钱＝预检/先问）；模型网关唯一出网（禁直连供应商/递归联网绕过）；审批拒绝禁绕行；哨兵测试/护栏强制（禁跳过测试）；注释只写非显而易见 WHY＋中文。

### 2.4 必须回避
N 份全文模型 override（双轨债，OpenCode 目录 AGENTS.md 自认）；沙箱默认关/不可用降级 ALLOW（QwenPaw resource_governor.py:241-269，须 fail-closed）；人格化/emoji/让 agent 自改人设（QwenPaw「Make It Yours」）；强制递归联网（OpenCode beast.txt）；自动建 .env；全局「<4 行」；跳过测试；OS 级沙箱实现（借策略模型非 Rust/seatbelt 实现）；第三方提示词转储当正典。

## 3. 目标与边界

目标（系统化重构，非补丁）：
1. 进程全生命周期重建：单账号单进程；异常父死亡/优雅退出/重启均无孤儿；孤儿可回收。
2. 错误生命周期重建：供应商业务码＋公开原文经内核扩展点透传，聊天域「原因＋建议」错误卡。
3. 存储并发：engine.db WAL＋恢复扫描跨进程防护。
4. 工作空间模型重建：内部状态根与用户产物空间分离，产物落用户空间。
5. 默认空间名 `YYYYMMDDHHMM-X`。
6. 系统提示词架构重建：分层装配＋唯一 owner＋capability-neutral 第一方纪律＋可配置 persona＋运行时注入。
7. 任务监控重建：会话任务整体监控。
8. UI：用户气泡去黑底；能力 chip 比例协调。

边界：
- 不改官方 AgentScope 源码、不 monkeypatch、不引私有模块（GUARDRAIL-14）；提示词/错误/cwd 走官方扩展点。
- 不引契约层/平行 mock（ADR-022）；集成测试直调真实接口。
- 未发版零双轨；废弃路径直接删。
- 隐私：错误透传只带业务码＋公开文案，零凭据/零正文（REQ-QUALITY-04）；提示词不含会话正文。
- 同栈双部署非分叉；文案 capability-neutral。

## 4. 延迟机制取证（W0，先于延迟修复）

已排除串行 dispatcher 被单慢 run 阻塞（spawn 是 create_task，`_wakeup_dispatcher.py:491`）。主假设：多进程共写 engine.db（rollback journal）锁竞争。

实验：清理孤儿（R1-1）＋加持久日志（R1-4）后真机复现，量测「send 落库→REPLY_START」时延。清理后延迟消失 → 与毒杀同根因（R1/R3 覆盖）；仍在 → 进程内阻塞，按日志定位 run 前置阶段阻塞点立 R3b 定向修复。取证产物放 tmp/，结论回写 §4 与设计。

## 5. 重构泳道

### R1 进程生命周期重建（根因）
设计登记：软件设计 §11.8 重建「单账号单进程＋父存活看门狗＋进程组回收」；新错误码 KERNEL_ALREADY_RUNNING 先登记。
- R1-1 清理现场孤儿（已授权 kill 37802/46912/6465/72548，留 18818）。
- R1-2 **父存活看门狗**：spawn 改 stdin 为 pipe（或专用 fd）父持有；内核 watchdog 监听 EOF 自退（macOS 无 PDEATHSIG，pipe-EOF 可移植）。覆盖崩溃/强退/dev 重载。
- R1-3 **进程组 spawn＋组 kill**：建进程组，stopLocked 杀整组（uv＋python）。
- R1-4 **账号单例锁＋启动回收＋持久日志**：内核启动取账号独占锁（pidfile＋存活校验），拒绝重复服务（fail-closed 仅限启动边界）；app 启动回收 stale；stderr 落账号级滚动日志（零正文）。
- R1-5 **退出钩子**：app will-quit/before-quit 确保 stop。
验收：kill -9 父进程内核数秒自退；优雅退出/重启无孤儿；同账号第二内核被拒给明确码；日志含 run 前置时间戳。

### R2 错误生命周期重建
设计登记：新内核事件 model_provider_error（字段＝稳定类型/供应商业务码/公开 detail/建议）＋聊天错误卡规格（client-ui.md）；术语先登记 glossary。
- R2-1 **模型层截获**：内核模型子类 override `_call_api`（`_openai_chat/_model.py:232`，官方扩展点）包装 super() 调用，捕获 APIStatusError 提取响应体业务码＋公开文案，经注入 sink 发内核事件后抛原异常（保留官方分类）。GatewayChatModel/BYOK 模型同点。spike 已确认 override 可行。
- R2-2 **事件入流＋轮监控**：bus 投影到前端（chat-event-projection.ts 白名单扩项）＋落轮 monitor 供快照重读。
- R2-3 **前端错误卡**：终态 error 渲染「标题＋建议行＋供应商原文行＋业务码」（对齐参照卡），按稳定 type 本地化，BYOK 业务码直显；重建 model.ts 终态文案映射。
- R2-4 集成测试直调真实内核断言事件白名单与错误卡数据（零凭据/零正文）。
验收：2056 会话显示可操作卡；网络错误仍通用文案。

### R3 存储并发与恢复防护
- R3-1 engine.db 启动置 WAL（官方存储建库后）。
- R3-2 **恢复扫描跨进程防护**：收口前复核轮次归属进程（pid/启动 epoch），非本进程轮次不标 terminal。
- R3b（条件触发）：W0 判定进程内阻塞时按取证立定向修复。

### R4 工作空间模型重建（产物落点）
设计登记：软件设计登记「内部状态根 vs 用户产物工作空间」分离模型与会话主 cwd 语义。前提：执行根恒存在（D-09 自动默认空间），无「未绑定」分支。
- R4-1 **模型分离**：内部状态/能力根（账号/agent，skills/mcps 分区）与用户产物工作空间（execution_root）解耦。spike 确认官方扩展点（WorkspaceManager.get_workspace workdir／Bash backend cwd／PermissionContext 主目录），官方优先选定注入点。
- R4-2 **会话主 cwd＝execution_root**（恒存在：用户主文件夹或默认 account/spaces/<id>）：相对路径写文件落空间文件夹；能力分区仍在内部根。
- R4-3 装配/不装配能力两路径产物均落工作空间（集成＋真机）。
验收：真机让 Agent 写文件，产物出现在空间文件夹（默认空间或用户绑定文件夹）。

### R5 默认空间命名
设计登记：glossary/软件设计登记默认命名规则。
- R5-1 默认空间名（spaces_crud.py:299）改 `YYYYMMDDHHMM-X`，X 按同前缀既有数量从 0 递增；会话标题不动（已确认命名面）。
验收：新建默认空间名形如 202612051837-0/-1，碰撞递增正确。

### R6 系统提示词架构重建（调研驱动）
设计登记：软件设计登记提示词分层架构、唯一 owner、注入顺序与运行时上下文契约；persona 与第一方纪律边界。
- R6-1 **分层架构**（基于 §2.1 共识，经官方 on_system_prompt 扩展点＋贡献者优先级装配，单基线无 N 份分叉）：
  - L0 第一方 capability-neutral 纪律（最高优先级、skill 不可覆盖）：系统纪律（安全/授权契约/不可信数据/受保护元数据只读/拒绝禁绕道/fail-closed）＋Agent 纪律（规划/真实证据验证/停-问/纠正持久/禁轮询）＋工具纪律（专用工具优先/读后编辑/unique-match/并行/exit-code 自检）＋输出规范（分档简洁/禁 AI 味/路径行号锚）。**补 UWork 必需**：计费预检纪律、模型网关唯一出网、哨兵/护栏强制、注释 WHY＋中文。
  - L1 persona 层：专家工作台人设（可配置，市场 expert 定义），角色/沟通风格；第一方不硬编角色。
  - L2 能力层：skill/connector 注入（现有）；工具纪律按已装配工具条件注入。
  - L3 运行时上下文（独立 user-role 快照，不进缓存系统头）：cwd/工作空间、沙箱/审批态、可写根、计费态、当前时间。
- R6-2 **唯一 owner 与防漂移**：每条事实单一 owner；稳定指令前置利 KV-cache；skill/人设不得覆盖 L0。
- R6-3 **安全文案落真实执行**：软提示≠硬约束，危险操作落真实沙箱/审批（与 R4/权限域一致）；fail-closed（禁 QwenPaw 式降级放行）。
- R6-4 实施＋真机行为对比（工具纪律/越界拒绝/输出规范）；零正文/凭据泄露。
验收：提示词分层可核验；未装工具不注入其纪律；拒绝后不绕道；不可信文档内容不被当指令。

### R7 任务监控重建（会话整体）
设计登记：client-ui.md 纠正监控语义＝当前会话任务整体监控。
- R7-1 **会话级聚合**：聚合该会话全部轮 monitor（能力并集、产物/来源并集、调用时间线），默认视图＝会话整体；数据源沿用各轮 monitor_json，前端聚合优先（必要时内核会话投影）。
- R7-2 **去除「第 N 轮」主框架**：轮选择降为可选下钻；空态/加载/错误态按会话整体重述。
验收：多轮会话监控显示整体产物/能力；单轮亦正确。

### R8 聊天 UI 两点
- R8-1 用户气泡去黑底：背景改非 action-primary 实底 token（遵循「材质差异不在底色」「面级品牌淡染」、单默认主题），文字色保对比度；必要时新增气泡专用 token。
- R8-2 能力 chip 比例：brick/icon/文字比例与内衬协调（气泡内与输入区一致）；不引入文字图标。

## 6. 设计登记清单（已登记，先登记再实现）

| 域 | 登记位置 | 内容 |
|---|---|---|
| 进程生命周期 | software-design §11.8（client-infra.md） | 账号级单进程＋父存活看门狗＋进程组回收＋启动孤儿回收＋KERNEL_ALREADY_RUNNING |
| 错误事件 | software-design §8.16.2（space-chat.md） | model_provider_error 事件＋字段白名单（零凭据/正文） |
| 错误卡 | client-ui.md §4 | 气泡内「类型标题＋建议＋供应商原文＋业务码」，守禁 Alert 口径 |
| 存储并发 | software-design §1（data-root.md） | engine.db WAL |
| 工作空间模型 | software-design §8.3（space-chat.md） | 产物 cwd＝execution_root（实现 diverge 修正）＋能力分区根解耦 |
| 命名 | software-design §8.6（space-chat.md） | 默认空间名 YYYYMMDDHHMM-X（X 从 0） |
| 提示词架构 | software-design §4.12（expert.md，新增节） | L0 第一方纪律/L1 persona/L2 能力/L3 运行时＋唯一 owner＋注入顺序 |
| 监控语义 | software-design §8.16.4＋client-ui.md §5 | 会话任务整体监控（聚合全部轮），轮选择降为可选下钻 |
| UI | client-ui.md §2/§5 | 用户气泡品牌淡染实底（去黑底）＋能力 chip 比例协调 |

术语登记（glossary）：model_provider_error、第一方纪律层/persona 层、默认空间命名规则——实现前补登。

## 7. 排序与依赖

W0 ⇄ R1（互为验证）→ R3；R2/R4/R5/R7/R8 可并行泳道（零文件重叠）；R6 独立泳道（调研已就绪）。R6 与 R4/权限域安全文案须一致。设计登记（§6）先于各泳道实现。W5 终验：guardrails＋kernel-test/lint＋client-check＋smoke:kernel；真机走查四会话场景＋父死亡/退出/重启无孤儿＋产物落空间＋整体监控＋UI；回写设计/glossary；tmp/ 清理；提交前询问授权。

## 8. 风险与回滚
- 进程护栏误杀：pidfile 校验存活＋账号匹配，stale 保守；看门狗 pipe 父可靠持有；回滚＝移除护栏。
- 错误透传泄露：字段白名单＋集成断言零凭据/正文；回滚＝关闭透传回落通用文案。
- WAL：幂等；回滚＝恢复 journal_mode（不删数据）。
- 工作空间分离影响能力分区：R4-1 先区分两类目录；回滚＝恢复原 workdir。
- 提示词分层影响行为：L0 不覆盖人设/skill；真机对比回归；回滚＝移除 authored 主体。
- 监控聚合性能：会话轮数有限，前端聚合可接受。
- UI token 影响他处：气泡专用 token 隔离；真机走查回归。

## 9. 待确认项（逐个咨询，均已确认）
- [x] R5 命名面＝默认空间名，`YYYYMMDDHHMM-X`（X 从 0 递增）。
- [x] R4 无「未绑定」分支：设计自动建默认空间（D-09），执行根恒存在；统一 cwd＝execution_root。
- [x] R6 L0 第一方纪律固定正典；人设（L1）只定制角色/领域/沟通风格，不可覆盖安全纪律。
- [x] R8 用户气泡＝品牌淡染实底（面级品牌淡染口径），文字深色保对比度，材质差异靠投影。
- W2-1/R4-1 官方扩展点 spike 已坐实（_call_api／workdir 链路）；W3b 取决于 W0。