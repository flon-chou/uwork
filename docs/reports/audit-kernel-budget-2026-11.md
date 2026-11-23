# 内核预算超限审核报告（TC-1 裁定支撑轮）

- **类型**：审核报告（只审不改；除台账数字勘误外零代码改动）
- **日期**：2026-11-23
- **范围**：TC-1「内核预算超限待裁」——产品层实测 vs 总上限 3,500 行（单文件 ≤400 已达标）的数字复核、口径审计、可瘦身处识别与裁定选项包
- **方法**：`wc -l` 重测＋git 历史考证＋真源逐条对照＋官方 2.0.12 源码独立复核＋逐文件静态扫描；全程未改任何 `.py`/`.java`/`.ts` 产品与测试代码、未勾选任何复选框、未改写已有提交、未 push

## 1. 开工守卫（2026-11-23 亲验）

| 项 | 结果 | 证据 |
|---|---|---|
| 工作树 | 干净（`git status --porcelain` 空输出） | main@8b4a850 |
| make guardrails | 三项全绿（GUARDRAIL-06 禁用词零命中／-12 链接可解析／-14 依赖方向无违规） | 退出码 0 |
| 真源清单 | 架构 §9（A-3/GUARDRAIL-16/ADR-004）、总纲 §2 内核预算行、计划 §7＋P-1/P-4/P-10/R-1、验证报告 §2/§4、设计 §8.9 自研清单 | 本文各节逐条引用 |

## 2. 第一步·数字复核

### 2.1 重测（口径声明：`wc -l`，全部文件以换行符结尾、无尾行歧义；`__init__.py` 0 行不影响合计）

```
$ wc -l uwork_kernel/*.py | tail -1
    9582 total    # 38 个 .py（含 __init__.py 0 行、runtime_paths.py 42 行生成物）
```

产品层 = 9,582 − 42（runtime_paths.py 生成物，计划 §7 基线声明口径）− 0（`__init__.py`）= **9,540 行**。

### 2.2 台账 9,003 的构成还原（git 考证）

| 构成项 | 行数 | 考证 |
|---|---|---|
| 基线（2026-11-22 HEAD=6280512 六产品文件） | 509 | `git show 6280512` 逐文件：identity 137＋device 111＋proxy 116＋app 102＋db 43＝509，与计划 §7「7 文件 551−生成物 42＝509」精确一致 |
| 计划 §7 台账 28 个新增文件 | 8,258 | 泳道 a 2,133＋泳道 b 3,640＋泳道 c 2,485（逐文件实测求和，见 §2.4） |
| 基线扩写：app.py 102→338 | ＋236 | 已计入 9,003 |
| **漏计①：billing_round.py（T-a08 新增）** | 313 | 4390a85 时 355 行；2c16bfd 瘦身至 313 后未再变 |
| **漏计②：billing_gate.py（T-d06 新增）** | 217 | 2c16bfd 引入即 217（验证报告 §3 原登记「355 行」为笔误） |
| **漏计③：db.py 43→50** | ＋7 | 基线扩写增量未入账；identity/device/proxy 三文件零变化 |

- 台账声明式：9,003 ＝ 509 ＋ 8,258 ＋ 236（**缺 530＋7**）。
- 真实式：**9,540 ＝ 509 ＋ 8,258 ＋ 236 ＋ 7 ＋ 530**（精确闭合）。
- 任务指令核对式「9,003＝总计−生成物 42」**不成立**：9,582−42＝9,540≠9,003——9,003 为 T-z 时点漏加，非口径差异。

### 2.3 billing 双文件时间线

| 提交 | billing_round | billing_gate | app.py | db.py |
|---|---|---|---|---|
| 4390a85（T-a08） | 355 | —（未建） | 328 | 50 |
| 2c16bfd（T-d06） | 313（−42 瘦身） | 217（新建） | 338 | 50 |
| 33c0863／8b4a850（HEAD） | 313 | 217 | 338 | 50 |

### 2.4 逐文件对照（wc -l 实测 vs 计划 §7 台账）

31 个新增文件中 29 个与台账逐文件一致；不一致项与未登记项如下，其余全对（含拆分四件套 spaces 364／crud 394／folders 400／router 149 等）：

| 差异 | 台账 | 实测 | 定性 |
|---|---|---|---|
| billing_round＋billing_gate | 无行（泳道 d 写「零增量」） | 530 | **漏登**（统筹任务新增，T-z 未回写计划 §7——违 P-4「任务收口即回写」，勘误补登） |
| 验证报告 §4 泳道 b 小计 | 3,638 | 3,640 | 求和笔误（明细各数均对） |
| 验证报告 §3 T-d06「billing_gate 355 行」 | 355 | 217 | 笔误（与 billing_round 登记值串写） |
| 验证报告 §4 合计 | 9,003 | 9,540 | 漏计（§2.2 式） |

单文件 ≤400 达标复核：最大值 400×3（spaces_folders／installer_recover／expert_sync），无超限文件——GUARDRAIL-16 单文件门维持绿。

## 3. 第二步·口径审计

### 3.1 真源原文摘录

- **架构 §9（A-3 同口径）**：「内核产品层硬上限仍为 **3,500 行**，测试和纯生成物不计；不得把同一职责拆到预算外规避。……超限先削减重复自研，仍无法满足时另行裁定，不擅自上调上限。」（architecture.md:185）；「云端承担……主进程承担 Electron 平台能力。两者不计入内核预算」（:187，豁免面仅此两项）。
- **ADR-004**：「内核产品层上限 3,500 行、单文件 400 行｜已接受；旧估算不作为满足证明」（architecture.md:227）。
- **总纲 §2**：「内核产品层 ≤3,500 行、单文件 ≤400 行；超限先削减重复自研，仍超限另行裁定不上调｜架构 §9/ADR-004」（implementation-plan:22）。
- **历史出处**：2026-11-07 交互轮用户裁定 3,200→3,500（「参考官方、不过度收紧」；design-pass-prd-2026-11.md:228/238/298），当时语境＝SELFBUILD 明细旧区间求和 3,310–3,940 的封顶；架构 §9 同步声明旧估算不再作承诺。
- **设计 §8.9**：「自研（属 SELFBUILD-08 口径）：spaces.py ≈300……ASGI 过滤器（≈30 行）……合计 ≈490 行」（software-design.md:2694）——**端点/过滤器面在设计口径内属自研清单、计入预算**，只是预期极薄（≈30）。

### 3.2 口径裁决表

| # | 争议项 | 行数 | 裁定 | 原文依据 |
|---|---|---|---|---|
| 1 | 路由/端点层：installer_api（309）、expert_api（138）、spaces_router（149）、kb_service 内 /v1/kb 路由面 | 596＋kb 内含 | **计入** | 架构 §9 豁免面仅「测试/纯生成物/云端/主进程」四项，无「桥接薄层不计」条款；设计 §8.9 把 ASGI 过滤器（≈30）列入自研清单＝端点面属核算范围；P-1 落位清单原文不含独立路由文件（三件均为实施期拆分报备），但 kb_service 在 P-1 清单内且验证报告 §4 自注「kb_service 含 /v1/kb 路由面」——台账自身口径亦为计入 |
| 2a | 拆分产物 8 文件（spaces_crud/folders/router、installer_api、custom_staging、expert_api、preference_store、kb_import）回溯原估算位 | （并入原模块行） | **计入——已入账 ✓** | 架构 §9「不得把同一职责拆到预算外规避」；计划 §7 已按合并行登记（如 custom_capability＋custom_staging＝498） |
| 2b | model_switch（183，T-c04） | 183 | **计入——已入账 ✓（估算列「—」）** | P-1 清单外新增报备；计划 §7 有行、估算「—」、如实登记 |
| 2c | billing_round＋billing_gate（530，T-a08/T-d06） | 530 | **计入——漏登，勘误补登** | 属内核产品代码（SELFBUILD-02「消费状态展示、停止信号与轮次归因：内核只适配执行」范畴）；P-4 要求任务收口即回写——违规漏登非口径豁免 |
| 3 | 基线扩写：app.py 102→338（＋236 已入）、db.py 43→50（＋7 漏） | 243 | **计入——db 7 勘误补** | 基线六文件属产品层；「增量是否入账」无口径争议，仅登记完整性问题 |
| 4 | 3,500 上限的范围口径 | — | **＝uwork_kernel 包产品层**（该包内与「自研清单范围」同义） | 架构 §9/总纲 §2/ADR-004 三处一致；豁免=测试（tests/ 不在包内）＋纯生成物（runtime_paths.py）＋云端＋主进程。先例边界：runtime_paths.py 为唯一被认定的「纯生成物」（计划 §7 基线声明） |

**口径冲突待裁**：无——总纲 §2 与架构 §9 表述一致不互斥，不触发阻塞处置。

### 3.3 候选口径总额

| 口径 | 内容 | 总额 | 与上限差 |
|---|---|---|---|
| 甲·现行口径全量（推荐基线） | 包内产品代码全计（仅剔生成物 42） | **9,540** | ＋6,040（272%） |
| 乙·剔除纯路由三文件 | 甲 −（installer_api 309＋expert_api 138＋spaces_router 149） | **8,944** | ＋5,444（255%） |
| 丙·再剔混合文件内路由面 | 乙 − kb_service 内路由相关 ≈126（路由 313-396 共 84＋模型 288-311 共 24＋错误映射 ≈18，行段见 §4.3） | **≈8,818** | ＋5,318（约 252%） |

（口径乙/丙**非**现行口径——架构 §9 无薄层豁免条款，采纳任一须先修 §9 与总纲 §2，属裁定动作。）

**结构性结论**：口径之争解决不了超限——最宽松候选口径仍为上限的约 2.5 倍；3,500 与实际功能面的差距是量级问题（43＋1 条故事全闭合的客观成本 vs 设计期 ≈3,309 估算），非归类技术性差异。设计期估算为何偏低见 §4（官方复用面语义修正、拆分洪泛、统筹任务计划外）。

## 4. 第三步·可瘦身处识别

### 4.1 R-1 削减序①②复核（官方 2.0.12 源码独立取证）

**①skill_paths 官方粒度——核证成立、「已耗尽」成立。** P-10 核证（验证报告 §2）与本轮独立复核一致：`WorkspaceBase.__init__(skill_paths: list[str])`（`workspace/_base.py:338`）逐技能目录播种。R-1 ①「官方粒度满足则 capability_assembly 显著下降」预期未兑现的根因＝P-10 语义修正：skill_paths 仅为**种子模板**（`.seed`，`_setup_skills` 对既有实例不重播），不能充当既有工作区实例的停用过滤器——增量维护必须走公开 `list_skills`/`add_skill`/`remove_skill`（产品 capability_assembly 已在用，`revoke_skill_copies` 建于其上）。其 302 行主体是「云端偏好同步＋组织策略门＋启停路由＋启用∩安装∩策略交集」（官方无账号/组织概念，无等价）——属产品语义而非可削减重复自研。

**②installer_guard「无共享安装器可复用」——表述过强，如实修正。** 官方公开面确有一个共享技能归档安装器：`WorkspaceBase.add_skill_archive(stream, fmt, dir_name, max_extracted_bytes=500MB, agent_id)`（`workspace/_base.py:1388-1487`）——流式 zip/tar 解包、体积炸弹上限、realpath 路径逃逸检查、tar 链接目标检查、staging＋原子 mv、失败零残留、frontmatter 强制校验；配套 `add_skill`（frontmatter 强校验＋`LocalWorkspace` 哈希去重＋取消回滚，`_local_workspace.py:774-903`）、`purge_agent`/`purge_session` 分区 GC、`agentscope.app.hub` 的 `ClawSkillHub.download → SkillArchive` 下载面。此前核证漏看此面。

**但**就产品口径而言，官方安装器与 installer_guard/installer_core 的差异面为语义鸿沟而非简单复用：

| installer_guard 职责（产品） | 官方等价 | 判定 |
|---|---|---|
| 整档 sha256 与市场元数据比对（:95-101） | 仅 SKILL.md 单文件哈希去重 | 语义不同 |
| 条目四防＋深度 16/名长 255（:104-118） | realpath 包含性＋dir_name 纯名校验（部分等价） | 语义不同 |
| 炸弹四限：总量/单文件/压缩比/条目数（:60-69, 239-276） | 仅总量上限 | 语义不同（官方缺三项） |
| 符号链接必拒（:251-255） | tar 链接仅查目标不拒、zip 不查链接属性 | **官方不满足**（§3.6「制品不可信输入」口径） |
| Ed25519 验签（:177-188） | 无 | 无 |
| capability.json 多 kind 清单校验（:278-320） | 无（connector/plugin kind 官方不存在） | 无 |
| semver 区间判定（:125-148）、verify-only 报告 | 无 | 无 |

且 `add_skill_archive` 只装进**工作区分区布局**，产品安装是**固定目录布局**（SELFBUILD-05）——真接官方安装器须迁移布局，属架构级再设计（动 SELFBUILD-05 判据与 EVIDENCE-11 红验），非预算瘦身轮手段。

**本轮发现的低风险官方替换点（未试过）**：capability_assembly 的 `skill_name_of`（:39, 51-57，自研 frontmatter 取名）可换公开 `agentscope.skill.LocalSkillLoader(directory).list_skills()`（返回 `Skill.name`，语义等价）——预计净减 ≈15 行、低风险。

**R-1 复核结论**：①成立；②「已耗尽」结论**部分推翻**——存在一个语义不同的共享安装器与一个低风险小替换点；削减序若重跑，②的准确表述应为「官方有工作区技能归档安装器（add_skill_archive），与固定目录制品安装语义不同，不可直接复用；差异化安全面（验签/清单/多限/摘要/semver/verify-only）官方无等价」。

### 4.2 非代码行占比（AST 统计）

全包 docstring 869＋空行 1,247＋注释 173＝非代码占比 23.9%。异常偏高（>30%）且体量可观点位：model_preference 33.9%（doc 50）、rag_hooks 34.6%（doc 37）、billing_round 31.6%（doc 40）、kb_service 空行 63 行。压 docstring/空行属「数字游戏」——GUARDRAIL-16 无非代码行豁免、也不应靠删注释达标，仅作记录不列为瘦身手段；memory_registry 51.0% 系模块 docstring 详尽（102 行中 doc 32），同口径记录。

### 4.3 重复逻辑与薄层合并清单（逐文件静态扫描；每项=文件:行段｜可减行数(保守)｜风险｜判据/测试影响）

**(a) 跨文件重复（可抽公共 helper）**

| # | 点位 | 可减 | 风险 | 判据/测试影响 |
|---|---|---|---|---|
| 1 | `_space_http`＋状态表重复两份：spaces_crud.py:331-335,390-394／spaces_router.py:54-59,62-66 | 5 | 低 | test_spaces 断言状态码/detail.code，行为等价不动断言 |
| 2 | except 链建 detail 块 ×7：spaces_folders.py:46-53,362-368,392-398／spaces_router.py:90-101,130-140／spaces_crud.py:383-388 → 抽 `error_to_http(exc,status_map)`（kb_service._guard:318-331 为现成范本） | 25 | 低 | test_spaces 断言 detail 含 occupied_by extra，须保形 |
| 3 | LookupError→404 ×3：dream.py:191-226 | 6 | 低 | test_dream 走 HTTP，保状态码 |
| 4 | 同形错误类（code+message）×9：spaces_crud:48-61、installer_core:59-65、installer_guard:51-56、installer_links:36-42、expert_sync:54-60、connector_directory:35-41、capability_assembly:42-47、custom_staging:34-40、kb_service:70-76 → 共享 `CodeMessageError` 基类 | 40 | 低 | 测试 import 类名，类名与 .code/.message 面不变 |
| 5 | `_connect()`＋PRAGMA ×4＋`contextlib.closing+with conn` 双层包裹约 30 处 → 共享 `connect_fk()`/`tx()` | 20 | 低 | 纯机械，无私有名直引 |
| 6 | base32 短 ID 生成 ×6＋`_utc_now` ×3+内联 → 抽 `ids.py`/`times.py` | 22 | 低 | 无测试直引私有名 |
| 7 | staging 落盘样板 ×5＋目录重打包＋合成 capability.json ×3 → 抽 `staging.py` | 12 | 低 | test_migration_import/test_custom_capability 只断言结果 |
| 8 | httpx 默认云通道闭包 ×3：expert_api.py:34-77（44）／capability_assembly.py:169-210（42）／installer_api.py:234-257（24）→ 抽通用 GET/POST 传输 helper | 25 | 低-中 | 两个 /me/organization fetch 语义不同（CAPABILITY_POLICY_DENIED vs OSError），**不合流**仅抽传输层；app.py:42-47,55-59 直引私有名须保 import 面 |
| 9 | `_crash` 钩子 ×2：installer_core:331-336／installer_links:191-196 | 4 | 低 | crash_hooks 注入签名不变 |
| 10 | 活跃安装行加载器同 SQL ×3：installer_core:350-358／installer_links:206-213／custom_capability:185-195；installer_links:198-201 `_plugin_row` 开连接即弃死代码 | 20 | 低 | 收敛为单一 `active_row()` |
| 11 | ASGI 体缓冲回放 ×2＋裸 JSON 拒绝响应器 ×2：space_policy:287-308,321-343／billing_gate:148-167,191-217 → 抽共享 asgi util | 25 | 低-中 | test_space_policy 断言 403 文案；billing_gate 由 e2e-l1b/l5 覆盖 |

**(b) 薄层合并判定（多为「不建议」，如实列理由）**

| # | 点位 | 判定 | 理由 |
|---|---|---|---|
| 12 | expert_api.py:84-138 路由壳（55 行）＝expert_sync 的 HTTP 壳 | **不合并** | expert_sync 已满 400（单文件上限），合并即破纪律；该壳与默认云通道**零测试覆盖**，是最安全重构面（仅做第 8 项抽取 −30）；如动先补端点烟测 |
| 13 | installer_api.py:231-309 custom 段（79 行）薄包 CustomCapabilityManager | **不搬家** | 搬 custom_capability.py 仅省 6 行重复 import；test_custom_capability.py:30 锁 import 面，须保 re-export——收益不抵 |
| 14 | spaces_router.py（149） | 非纯薄层 | 含 migrate 钩子/会话锁探测语义；仅适用第 1/2 项去重 |
| 15 | kb_service.py:30-56 重导出门面 | **不删** | test_kb_service.py:22-28、test_rag_hooks.py:29 从此导入 ImportFile 等；文档声明「保持既有接口不变」 |

**(c) 单文件内冗长**

| # | 点位 | 可减 | 风险 | 判据/测试影响 |
|---|---|---|---|---|
| 16 | installer_api.py:71-130 视图函数逐字段 dict ×2（60 行）→ 列名驱动 `_row_view` | 25 | 低 | list_installed_view 被 test_custom_capability 锁函数名与输出键 |
| 17 | spaces_crud.py:125-139,288-308 SpaceRow 13 字段映射 ×2 → `_row_to_space` | 10 | 低 | test_spaces 断言响应字段 |
| 18 | model_guard.py:123-164 事件回灌块 ×3 → `_requeue(events)` | 12 | 低 | 断言 sent/kept 计数 |
| 19 | installer_guard.py:167-204 GuardReport 位置参数构造 ×6 → 局部 `_report()` | 10 | 低 | 断言 code 面 |
| 20 | model_switch.py:152-183 五分支 SwitchResult 同形构造 → 表驱动 | 12 | 中 | test_model_switch 断言 status/message 映射，需回归 |
| 21 | capability_registry.py:150-177,181-210 MergedModelView ~18 字段构造 ×2 | 15 | 中 | T-c03 判据 10 测试逐字段断言，需回归 |
| 22 | space_policy.py:80-119 PermissionRule 列表推导 ×4 段 → `_rule()` | 10 | 低 | 断言规则集内容 |
| 23 | app.py:188 与 196 `billing_factory` 被 extend 两次（疑似合并残留：轮中间件重复注册/双重封账） | 2 | 中-高 | 属语义修正非纯瘦身；删前须跑 e2e-l1b/l5；**建议单列缺陷交实施轮归因** |
| 24 | app.py:207 与 269 `init_databases` 同分支调用两次 | 3 | 中 | 幂等冗余；test_green 可能锁挂接序 |
| 25 | billing_round.py:209 遗留 debug `print("DIAG checkpoint")`；SPACE_SESSION_UNBOUND 与 spaces_crud.py:37 重复定义 | 3 | 低 | 无断言引用 DIAG 输出 |
| 26 | interrupt.py:134 `reply_id if settled else (reply_id if ... else None)` 恒等式 | 1 | 低 | 唯一测试经 HTTP，响应不变 |
| 27 | 31 文件头部设计文档锚式 docstring（billing_round:1-21、model_guard:1-22 等，合计约 45 行可压） | 40 | 低 | 行内含 §/GWT 判据编号引用（与 tests 首行对应），压缩损失可追溯性——仅在上限时计入，不建议 |

**路由面行段定量**（口径丙依据＋瘦身参考）：spaces_router 三类（端点/模型/错误映射）≈124 行；installer_api ≈100 行（另有视图 60＋云通道 24）；expert_api ≈64 行（另 48 行为云通道实现）；kb_service ≈126 行（业务体 KbService 101-285 共 185 行）。

**不建议项**（证据留档）：expert_api 合并（P-1 上限阻塞）、installer_api custom 段搬家（净零）、kb_service 门面删除（破测试导入面）、两个 org-fetch 语义合并（语义不同，高风险）、installer_recover.py:210-212 补丁式二次 UPDATE（疑似业务语义）。

### 4.4 瘦身总盘子

| 档 | 内容 | 行数 |
|---|---|---|
| 低风险下限 | (a)1-11＋(c)16-19/22/25-26＋§4.1 官方替换点（LocalSkillLoader ≈15） | **≈285** |
| 中风险上限 | ＋(c)20/21/23/24（≈32）＋docstring 压缩（≈40） | **≈355** |

即：瘦身盘子 ≈**285~355 行**——相对超限量 6,040 属零头（4.7%~5.9%），瘦身轮能改善维护性但**不可能**靠瘦身达标 3,500。

## 5. 勘误记录（本轮已执行，单独一笔 docs 提交）

| # | 文件:位置 | 原 | 改 | 依据 |
|---|---|---|---|---|
| 1 | 计划 §7 表 | 无 billing 行 | 补「统筹｜billing_round＋billing_gate｜—｜530（313＋217）｜T-a08/T-d06」 | §2.2 漏计①② |
| 2 | 计划 §7 累计行 | 9,003（509＋8,494） | 9,540（509＋9,031） | §2.2 真实式 |
| 3 | 计划 §10 T-z 复选框行 | 9,003 | 9,540（注明勘误） | 同上；未勾选复选框 |
| 4 | 验证报告 §3 T-d06 行 | billing_gate 355 | 217（注明笔误与瘦身时间线） | §2.3 |
| 5 | 验证报告 §4 表 | 泳道 b 3,638／无 billing 行／合计 9,003 | 3,640／补 billing 行／9,540 | §2.2/§2.4 |
| 6 | 验证报告 §5 TC-1 行、§8 预算行 | 9,003 | 9,540 | 同步引用面 |
| 7 | 总纲头部注记、docs/design/README.md 索引 | 9,003 | 9,540（注明勘误出处） | 消除平行旧数字 |

## 6. 第四步·裁定选项包（裁定权在用户；推荐见 §6.5）

前置事实（选项共同背景）：实测 9,540 为上限 272%；瘦身盘子仅 ≈285~355；R-1 削减序①成立、②部分推翻但官方安装器语义不同不可直接复用；本轮暴露两处机制缺陷——人工台账漏登 530 行（T-z 未按 P-4 回写统筹任务增量）、GUARDRAIL-16 无机械化检查（`scripts/guardrails/` 仅 06/12/14 三项）。

### 6.1 选项 A：上调上限至实测值并回写真源

- **动作**：上限 3,500 → 9,600（实测 9,540＋60 余量；如需为阶段 6 留增量空间可议 9,900/10,000，值由用户定）。
- **改动面（全文档，零代码）**：architecture.md §9:185＋A-3:12＋ADR-004:227；总纲 §2:22 内核预算行＋头部注记；计划 §7 累计行注记；验证报告 §5 TC-1 行（裁定后实施轮勾选 T-z 复选框）。
- **验收门影响**：TC-1 可闭合（9,540≤9,600、单文件已达标）；其余门零变化。
- **风险**：上限=实测的「追认式上调」——设计期估算 3,309 与实测 9,540 的 2.9 倍偏差无机制收敛；漏登先例已证明人工台账不可靠，未来阶段增量仍会无感膨胀直至再触限。

### 6.2 选项 B：上调至 9,600＋GUARDRAIL-16 机械化＋轻量瘦身轮（**推荐**）

- **动作三件**：①上限上调同选项 A；②新增 `scripts/guardrails/kernel_budget.py`（`wc -l` 双门：产品层总量 ≤上限、单文件 ≤400，生成物与测试剔除规则内置）挂入 Makefile `guardrails` 目标——把「可核对」变 CI 硬门，根治漏登；③瘦身轮执行 §4.3 低风险清单（(a)1-11＋(c)16-19/22/25-26＋LocalSkillLoader 替换，预期 −285 → 落位 ≈9,255，对 9,600 留 ≈345 余量），中风险项与 docstring 压缩不做。
- **改动面**：选项 A 全部文档＋scripts/guardrails 新脚本＋Makefile 一行＋内核重构一轮（保 import 面与测试断言：`build_spaces_router`/`list_installed_view`/`ImportFile` 等已被 tests 锁定）。
- **验收门影响**：guardrails 变四项；重构轮须 kernel 全量 pytest＋ruff/mypy＋e2e-l1/l5（billing_gate/space_policy 触及）回归全绿；app.py:188/196 双注册疑似缺陷单列归因后处置（§4.3-23，中高风险不入本轮瘦身清单）。
- **回写点清单**：架构 §9/A-3/ADR-004、总纲 §2、计划 §7、报告 §5 TC-1、GUARDRAIL-16 行（architecture §GUARDRAIL 表:312 措辞「可核对」→「脚本门禁」）、AGENTS.md 护栏清单、Makefile。

### 6.3 选项 C：维持 3,500 强制瘦身（列影响面，不推荐）

- **差距**：口径甲 6,040／乙 5,444／丙 ≈5,318；瘦身盘子上限 ≈355——**数学上不可达**。
- **实质**：须删除约三分之二产品面（如泳道 b 全部 3,640＋泳道 c 大半），等价推翻阶段 5 验收：43＋1 条 GWT 核对表、L1~L6/L10 e2e 门、EVIDENCE-11 双阶段撤销红验、BV-1~5 补验全部重做；SELFBUILD-02/05/07/11 的已落地判据回退为「未实现」。
- **结论**：如用户确要 3,500，须先裁定砍哪些故事（另一轮值级裁定），本审计不支持在不砍功能前提下达成。

### 6.4 选项 D：分层口径重定义（架构级，仅作 A/B 的附加修饰）

- **动作**：修架构 §9 把单一大上限改为分栏台账——「官方装配薄层」（路由/端点桥接 ≈700~850，口径乙/丙范围）与「产品语义层」各设子上限；上限值另定。
- **评价**：即便按最宽松口径丙（≈8,818）产品语义层仍超 2.5 倍，分层本身不解决超限，只提高台账可解释性；且引入「桥接层」新边界需防「不得把同一职责拆到预算外规避」被反向利用。若采纳建议只作为 B 的附加项（台账分栏），不替代上限裁定。

### 6.5 推荐与理由

**推荐选项 B。** 理由：①功能面 43＋1 条全闭合、全门绿是客观成本，上限必须回到与事实相容的量级（A/B 共识，C 不可达）；②本轮漏登 530 行＋无脚本门禁两个机制缺陷，只有 B 同时修复——否则上调只是把下一次失控推迟到阶段 6；③瘦身 285 行不阻断任何判据（全部低风险项保 import 面与断言），改善维护性并回收部分重复自研（架构 §9 削减序本意）；④用户 2026-11-07 裁定口径「参考官方、不过度收紧」与 9,600＋分栏台账＋机械门的组合一致。裁定后由实施轮回写并在 T-z 勾选。

## 7. 完成判据核对（本轮）

| 判据 | 结果 |
|---|---|
| make guardrails | 三项全绿（定稿提交前复跑） |
| 报告定稿并提交 | 本文件，docs 作用域 Conventional Commits |
| 勘误单独一笔 | 计划 §7×2＋验证报告×4＋总纲注记＋design/README 索引（§5 勘误表），单独 docs 提交 |
| 不改产品与测试代码 | 零 `.py`/`.java`/`.ts` 改动（`git diff --stat` 核对仅 7 文档文件） |
| 不勾选复选框 | 计划 §10 T-z 预算行维持 `- [ ]` 未勾（仅勘误数字） |
| 不改写已有提交／不 push | 本轮仅新增提交两笔，无 rebase/amend/push |

## 8. 实施轮记录（2026-11-23 用户裁定选项 B 后同日落地）

**裁定**：用户采纳选项 B（上调 9,600＋GUARDRAIL-16 脚本化＋轻量瘦身轮）。

**瘦身轮实际落地**（全部低风险项；280/280 pytest＋mypy 零错＋ruff 全绿验证）：

| 项 | 内容 | 实际效果 |
|---|---|---|
| a4 | 八域错误类收敛 `CodeMessageError` 基类（errors.py）＋SpaceError 特殊形制 | 9 类去构造型 |
| a5 | `connect_db`/`tx_db` 连接样板（db.py）替换 29 处双层包裹＋删 4 个 `_connect`；installer_core `db_connect` 直连内联 | 最大单项 |
| a1/a2 | `error_to_http` 公共映射（errors.py）统一 spaces_crud/spaces_router/spaces_folders 三处两函数＋两内联块；空间域两状态表合一 | 重复映射消除 |
| c16/c17 | installer_api 两视图字典推导化；spaces_crud `_row_to_space`＋`asdict` 视图 | 视图层收敛 |
| c18/c19/c22 | model_guard `_requeue`×3；installer_guard `_report`×6；space_policy `_rule`×4 段 | 构造器收敛 |
| c25/c26 | billing_round DIAG print 残留与 SPACE_SESSION_UNBOUND 双定义去重；interrupt 恒等式 | 残留清除 |
| §4.1 | capability_assembly `skill_name_of` 换官方 `LocalSkillLoader`（frontmatter 严格解析；协程面适配） | 官方复用 |
| a10 | installer_links `_plugin_row` 死连接块 | 死代码清除 |
| c23 | app.py:188/196 `billing_factory` 双注册＝T-d06 合并残留（196 处位置违反「计费中间件最先」顺序语义），归因后删除 | **语义缺陷修复**（轮中间件重复注册/潜在双重封账） |

**数字**：产品层 9,540 → **9,449**（−91）；单文件最大 400（installer_recover）≤400 达标。

**与 §4.4 估算的偏差说明**：估算 −285 未计入公共件新文件成本（errors.py＋31/db.py＋35）与跳过项——a3（dream ×3 结构动）、a6（ids/times 净 −4）、a7（staging 负收益）、a8（云通道净 −5 且 org-fetch 语义敏感）、a9（installer_core 无容量）、a11（ASGI util 净 0）、c20/c21（中风险不入）、c23/c24（c23 已作缺陷修复单独处置、c24 幂等冗余保守保留）、c27（docstring 压缩损判据追溯性）。净 −91 为诚实口径。

**门禁落地**：`scripts/guardrails/kernel_budget.py`（上限 9,600/单文件 400/生成物剔除内置）挂入 `make guardrails` 第四项；架构 §9/A-3/ADR-004/GUARDRAIL-16、总纲 §2 与头部注记、计划 §7/§10、验证报告 §5/§8、AGENTS.md 已同步；TC-1 复选框已勾选收口。
