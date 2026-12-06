# AGENTS.md

UWork：以通用「专家工作台」为底座、主聚焦政务文档整理的桌面 Agent 平台。三个顶层项目协作：uwork-client（桌面客户端，含本地内核）↔ uwork-server（云端后台服务）↔ uwork-console（企业管理与平台运营共用的前端包）。部署形态为同栈双部署：公网 SaaS 与政务网各一套，非版本分叉。

本文件是项目规约唯一入口，覆盖文档治理、架构、技术、编码与验证提交五域。铁律住本文，细则住 docs/conventions/ 与 docs/specs/、docs/design/ 正典，本文不内联展开；改细则改 conventions/，改铁律改本文，先回写再执行，不在别处平行定义。

## 仓库布局

| 目录 | 技术栈 | 职责 |
|---|---|---|
| uwork-client/frontend/ | TypeScript · Electron · electron-vite | 客户端前端（src/main、src/preload、src/renderer 三层） |
| uwork-client/backend/ | Python 3.12 · uv · AgentScope 2.0.12（钉版） | 客户端后端·本地内核：会话、能力装配、记忆、计费预检；测试按域归位 `tests/<域>/` |
| uwork-server/ | Java 25 · Spring Boot · Maven | 云端后台服务：账号、组织、制品市场、计费、模型网关（平台域与企业域） |
| uwork-console/ | TypeScript · React · Vite · Ant Design | 企业管理与平台运营共用的前端包，业务与权限边界独立 |
| docs/ | Markdown | specs/ 需求、design/ 设计、conventions/ 规约细则、plans/ 计划、reports/ 调研（导航见 [docs/README.md](docs/README.md)） |
| tmp/ | 任意（已 gitignore） | 任务期过程产物：过程报告、日志、截图、会话转储；任务结束即清理 |
| scripts/ | Python · Bash | 护栏脚本与 git 钩子 |

## 环境与命令

首次进入仓库：`make bootstrap`（启用 git 钩子）；uwork-client/frontend 与 uwork-console 首次 `pnpm install`；uwork-client/backend 环境由 uv 管理（`uv run` 即建即用）；uwork-server 用仓库自带 `mvnw` 或全局 `mvn`。

| 命令 | 作用 |
|---|---|
| `make guardrails` | 护栏七项：禁用词（GUARDRAIL-06）、文档链接（GUARDRAIL-12）、文档入库边界（GUARDRAIL-21）、依赖方向（GUARDRAIL-14）、内核预算门（GUARDRAIL-16）、测试映射门（GUARDRAIL-22）、客户端零双轨门（`make client-retirement`） |
| `make kernel-test` / `make kernel-lint` | 内核 pytest（默认不收集 `tests/e2e`、`tests/poc`）/ ruff + mypy |
| `make e2e-python` | 跨端 Python E2E 全量（需 MySQL＋Maven＋JDK；单门见 `make e2e-l1`、`make e2e-foundation`） |
| `make client-check` | 客户端 `tsc --noEmit` |
| `make console-check` | 控制台类型检查与组件测试 |
| `make cloud-test` | 云端 `mvn -q test`（默认不含 `it` 组；全量 IT 见 Makefile 注释口径） |
| `make cloud-migrate` / `make cloud-db-reset` | 云端库 Flyway 迁移 / 清空并重放迁移链（`CLOUD_DB` 默认测试库 `uwork_cloud_it`；dev 库须显式双要素确认，见 Makefile） |
| `make check` | 以上全量门禁 |

命令的完整定义以 [Makefile](Makefile) 为真源；改命令先改 Makefile，本文只做速查。uwork-client/frontend 另有 `pnpm dev`（开发）、`pnpm smoke:kernel`（内核冒烟）。

## 文档治理规约

体裁五分，各司其职，**禁止跨体裁混写**（调研报告不承载当前设计、设计文档不承载需求裁定过程、过程报告不充当当前口径）：

| 体裁 | 位置 | 职责与真源 |
|---|---|---|
| 需求 | docs/specs/ overview.md＋glossary.md＋三端故事（client/ 按域分文件、enterprise/platform.md） | REQ 判据真源＝三端故事 Given/When/Then；改需求只改故事正文；测试用例回指 REQ/US 编号；索引与评审记录在 specs/README.md |
| 设计 | docs/design/ architecture.md＋software-design/（§1–§11 域文件，登记索引见其 README）＋client-ui/console-ui.md | 表、字段、状态机、接口、错误码唯一登记＝software-design/；架构决策（ADR）在 architecture.md；界面规格在两份 ui 文档；派生 html 只是视图 |
| 计划 | docs/plans/ | 实施总纲与阶段/战役计划；设计与计划不混置 |
| 调研 | docs/reports/ research-* | 支撑裁定的证据与建议；裁定拍板后回写需求/设计正典，报告本身不回改。仅长期基线类（战略/选型/钉版/架构裁定）保留入库；战役类调研裁定回写后随任务清理 |
| 过程报告 | **不入库**；任务期间放 tmp/（已 gitignore），任务结束即清理 | 测试、验收、审核的过程证据；不是当前需求、设计或完成状态的替代来源，不长期留存 |
| 规约细则 | docs/conventions/ | 编码分栈、测试与 Git 工作流细则；铁律入口＝本文，细则不得与铁律冲突或重复 |

入库边界与回写纪律：

- **specs/ 与 design/ 只留无日期正典**。带日期的战役文档（需求/设计草案）裁定与登记回写正典后删除（git 历史可追），不叠加平行修订稿；**reports/ 只留长期基线类 research-* 调研报告**。**过程产物有生命周期**：过程报告与测试证据（日志、截图、会话转储）任务期间放 tmp/（已 gitignore），任务结束即清理，不入库、不长期留存；报告引用证据用文字描述，不链接仓外文件（GUARDRAIL-21 扫描）。仓外取证底稿不是交付文档集。
- 新增表/字段/接口/错误码**先登记 software-design 再实现**，不在代码或别处平行定义。
- **§号全局不变**：软件设计按 §1–§11 分域文件，§号不随拆分重编；新增或拆分域文件须同步更新 [software-design/README.md](docs/design/software-design/README.md) 登记索引。改需求只改 specs/，改设计只改 design/，两者不互串。
- 修改当前口径直接回写需求与设计正文；历史报告只是当时证据，不作为当前依据。
- 新术语先登记 docs/specs/glossary.md 再使用；禁用词清单见其 A.5，全文零命中。
- 文档与代码注释一律中文。

命名：需求用功能名或端名（client/enterprise/platform）；设计用内容名；计划总纲 `implementation-plan-YYYY-MM`、阶段计划 `phase-N-主题-YYYY-MM`、战役计划 `主题-YYYY-MM`；报告 `类型-主题-YYYY-MM.md`。

## 架构规约（动代码前先读设计）

- 表、字段、状态机、接口、错误码唯一登记在 docs/design/software-design/（登记索引见其 README）：**新增先登记再实现**，不在代码或别处平行定义。
- 接口无契约层（ADR-022）：后端实现为真源，客户端/内核直接对接、自持类型；兼容性由直调真实接口的集成测试暴露，不手搓平行 mock 契约夹具。
- 模型网关是控制面唯一出网点；任何组件不得自行直连外部模型服务。
- 隐私上限：云端审计与运营报表不含会话正文、提示词或文件正文（REQ-QUALITY-04）。
- 官方能力优先：AgentScope 官方已有机制（端点、中间件、字段）直接装配使用，不自研平行实现；裁定见 docs/design/（ADR-018/019/020/021）。

## 技术规约

各栈细则见 [docs/conventions/](docs/conventions/)：coding-python.md（内核）、coding-typescript.md（客户端前端与控制台）、coding-java.md（云端）。以下为铁律速查。

### uwork-client/backend（客户端后端·本地内核）

- AgentScope 严格钉版 2.0.12，不随手升级；升级须走调研轮并核对哨兵。
- 禁止导入 `agentscope.*._*` 私有模块、禁止 monkeypatch（GUARDRAIL-14 扫描）。

### uwork-client/frontend（客户端前端）

- Electron 三层：主进程 src/main、桥接 src/preload、渲染层 src/renderer。
- 渲染层禁止导入 electron，须经 preload 暴露的 API（GUARDRAIL-14 扫描）。

### uwork-server（云端后台服务）

- 库结构唯一真源＝Flyway 迁移链（`src/main/resources/db/migration`，软件设计 §2.7.1）：改表先登记再新增 `V{n}__x.sql`，已应用迁移不修改；本地库经 `make cloud-db-reset` 重建，服务启动自动迁移。
- 错误体统一 RFC 9457（`{type,title,status,code,detail,trace_id}`，ProblemDetail 实现，`GlobalExceptionHandler` 已落）；成功响应直接返回资源 JSON，无 `{code,message,data}` 包装（架构 §4、ADR-022）。
- 字符串/集合/日期/加密/脱敏等通用操作优先用 Hutool，禁自造工具轮子。
- 禁止引用 uwork-client 资产，跨端只走接口（GUARDRAIL-14 扫描）。

### uwork-console（平台和企业端管理控制台）

- 企业管理与平台运营共用一个前端包、依赖与构建，不另建独立前端包；业务入口与权限边界保持独立。
- 本目录用 `pnpm dev` 开发、`pnpm build` 构建；根目录用 `make console-check` 执行类型检查与组件测试。

## 编码规约

- 风格工具：内核 ruff（行宽 100，规则 E/F/I/UP/B）＋mypy strict（范围=`uwork_kernel` 包）＋pytest；客户端与控制台 TypeScript strict＋`tsc --noEmit`。
- `uwork-client/backend/tests/test_sentinel.py` 锁官方符号面；改动涉及官方能力调用时必跑。
- 优先编辑既有文件；产品未发布，废弃命名/旧字段/旧端点直接删除，不留双轨兼容、别名或回放兜底。
- 注释只写非显而易见的 WHY（隐藏约束、不变量、特定 bug 的 workaround），不复述代码行为；文档与注释一律中文。
- 分栈细则（错误/日志/组件/主题/状态/包结构/数据库）见 docs/conventions/coding-*.md，本文不重复。

## 验证与提交规约

- 提交前跑 `make guardrails` 加所改子项目的测试；全量用 `make check`。涉及内核联调跑 `pnpm smoke:kernel`。
- gate 红先归因（本次改动还是既有问题）再修，禁止 `--no-verify` 绕钩子。
- 提交信息用 Conventional Commits（feat/fix/docs/test/refactor/perf/build/ci/chore/revert），作用域小写，首行 ≤100 字符（GUARDRAIL-01）。
- 测试纪律与证据口径见 [docs/conventions/testing.md](docs/conventions/testing.md)；提交/并行战役/破坏性操作纪律见 [docs/conventions/git-workflow.md](docs/conventions/git-workflow.md)。