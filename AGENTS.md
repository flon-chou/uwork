# AGENTS.md

UWork：以通用「专家工作台」为底座、主聚焦政务文档整理的桌面 Agent 平台。三个顶层项目协作：uwork-client（桌面客户端，含本地内核）↔ uwork-server（云端后台服务）↔ uwork-console（企业管理与平台运营共用的前端包）。部署形态为同栈双部署：公网 SaaS 与政务网各一套，非版本分叉。

本文件是项目规约唯一入口，覆盖红线与本地调试路径、文档治理、架构、技术、编码与验证提交。铁律住本文，细则住 docs/conventions/ 与 docs/specs/、docs/design/ 正典，本文不内联展开；改细则改 conventions/，改铁律改本文，先回写再执行，不在别处平行定义。

## 仓库布局

| 目录 | 技术栈 | 职责 |
|---|---|---|
| uwork-client/frontend/ | TypeScript · Electron · electron-vite | 客户端前端（src/main、src/preload、src/renderer 三层） |
| uwork-client/backend/ | Python 3.12 · uv · AgentScope 2.0.12（钉版） | 客户端后端·本地内核：会话、能力装配、记忆、计费预检；测试按域归位 `tests/<域>/` |
| uwork-server/ | Java 25 · Spring Boot · Maven | 云端后台服务：账号、组织、制品市场、计费、模型网关（平台域与企业域） |
| uwork-console/ | TypeScript · React · Vite · Ant Design | 企业管理与平台运营共用的前端包，业务与权限边界独立 |
| docs/ | Markdown | 入库面只有 specs/ 需求、design/ 设计、conventions/ 规约细则、runbooks/ 运营手册（导航见 [docs/README.md](docs/README.md)）；计划与调研为本地工作资产，不入库（同 tmp/ 通道，GUARDRAIL-21 扫描） |
| tmp/ | 任意（已 gitignore） | 任务期过程产物：过程报告、日志、截图、会话转储；任务结束即清理 |
| scripts/ | Python · Bash | 护栏脚本与 git 钩子 |
| tools/ | Python | 运行时路径生成器（GUARDRAIL-05；生成物见红线） |

## 环境与命令

首次进入仓库：`make bootstrap`（启用 git 钩子）；uwork-client/frontend 与 uwork-console 首次 `pnpm install`；uwork-client/backend 环境由 uv 管理（`uv run` 即建即用）；uwork-server 用仓库自带 `mvnw` 或全局 `mvn`。

| 命令 | 作用 |
|---|---|
| `make guardrails` | 护栏八项：禁用词（GUARDRAIL-06）、文档链接（GUARDRAIL-12）、文档入库边界（GUARDRAIL-21）、依赖方向（GUARDRAIL-14）、内核预算门（GUARDRAIL-16）、测试映射门（GUARDRAIL-22）、客户端零双轨门（`make client-retirement`）、日志安全静态门（GUARDRAIL-LOG-01，`scripts/guardrails/log_policy.py`） |
| `make paths-check` | 运行时路径生成物与 software-design/data-root.md §1.3 目录树一致（GUARDRAIL-05） |
| `make kernel-test` / `make kernel-lint` | 内核 pytest（默认不收集 `tests/e2e`、`tests/poc`）/ ruff + mypy |
| `make e2e-python` | 跨端 Python E2E 全量（需 MySQL＋Maven＋JDK）；单门 `make e2e-l1`～`e2e-l10`、`make e2e-foundation`，PoC 用 `make poc-gateway` |
| `make client-check` | 客户端 tsc＋vitest |
| `make console-check` | 控制台类型检查与组件测试 |
| `make cloud-test` | 云端单测 `mvn -q test`（默认不含 `it` 组）；全量 IT 用 `make full-it`（含前置 `cloud-db-reset`） |
| `make cloud-migrate` / `make cloud-db-reset` | 云端库 Flyway 迁移 / 清空并重放迁移链（`CLOUD_DB` 默认测试库 `uwork_cloud_it`；库名白名单与 dev 库限制见红线） |
| `make check` | 护栏＋paths-check＋内核两门＋客户端＋控制台＋云端单测 |

命令的完整定义以 [Makefile](Makefile) 为真源；改命令先改 Makefile，本文只做速查。uwork-client/frontend 另有 `pnpm dev`（开发）与 `pnpm smoke:kernel` / `smoke:chat` / `smoke:identity` / `smoke:app-identity`（各含 `electron-vite build` 前置，冒烟即先构建）。

## 红线（破坏性操作与验证声明）

- **库名白名单**：`scripts/dev/mysql.sh` 只接受 `uwork_cloud_it`、`uwork_e2e_*`、`uwork_poc_*`；禁止操作 agentcore 及一切非白名单库名。dev 库 `uwork` 的普通 reset 一律拒绝，仅双要素通道可达：`UWORK_DEV_DB_CONFIRM=uwork UWORK_COMMERCIAL_RESET_CONFIRM=uwork make cloud-commercial-reset CLOUD_DB=uwork`。
- **迁移链只增不改**：已应用迁移不修改；破坏性迁移走 placeholder 守卫＋专用重置命令，普通启动/迁移必须拒绝执行。重建库先授权（停进程→整目录备份＋SHA-256→失败从备份完整恢复），步骤见 coding-java.md。
- **生成物勿手改**：`uwork_kernel/platform/runtime_paths.py` 与 `uwork-client/frontend/src/main/paths.ts` 由 `tools/gen_runtime_paths.py` 生成，真源＝software-design/data-root.md §1.3；新增目录先改设计正文与生成器清单再重新生成，`make paths-check` 校验。
- **验证声明以真实产物为准**：没跑过的验证不声称通过；云端以 surefire XML 为权威（管道退出码不可信），scoped 验证必须带 `-am`；IT 过滤必须带 `-Dtest=`——单独 `-Dgroups=it` 会 0 选中仍 BUILD SUCCESS（假绿）。
- **Git**：未经用户授权不提交、不 push；force push 到 main 禁止；`reset --hard`／`checkout` 覆盖／`clean` 未经批准不用。

## 本地调试与日志

跨端日志口径唯一登记＝[software-design/observability.md](docs/design/software-design/observability.md) §12（v2 按语言×架构×场景组织：四类留痕通道、场景与读取面、标识贯通、分栈落地、格式与级别、零正文红线、落盘与诊断包）；排障场景速查见 §12.2，验收状态与未关闭缺口见 §12.11/§12.12。

- 内核：日志落 `<UWORK_DATA_ROOT 或 ~/.uwork-dev>/logs/kernel.log`（单文件，INFO、标准库 `RotatingFileHandler` 5MB×3 滚动、零正文）并双写 stderr；`account_id` 取 `--account` 或 `UWORK_ACTIVE_ACCOUNT`，缺省为引导运行时；`TraceIdMiddleware` 采信/生成 `X-UWork-Trace-Id` 并经 contextvar 注入日志，不读取 `reply_id`；`UWORK_LOG_LEVEL` 控制级别（非法值回落 INFO 并记固定 WARN，仅记长度）；未捕获异常钩子只记类名与安全栈帧，`faulthandler` 写 `crash/kernel-fatal-<key>.txt`；内核启动后由 `platform/crash_cleanup.py` 后台线程按 7 天/100MB 清理 `crash/`；`UWORK_DATA_ROOT` 覆盖数据根（开发与测试用，生产由主进程显式设 env）。
- 客户端主进程：userData 固定 `<appData>/uwork-client`；`logging.ts` 写 `logs/main.log`（5MB×3、端侧单行格式、只接受标量字段），`diagnostics.ts` 装配官方 `crashReporter`（`uploadToServer: false`，转储落 `crash/`）与上次异常退出判定（不做日志/崩溃目录扫描清理）；内核异常退出写单文件 `logs/kernel-exit.log`（覆盖单份：时间、`account_key`、退出码/信号、stderr 字节数与 SHA-256 摘要，不落 stderr 原文）；渲染层只经 preload `diagnostics.reportRendererError` 上报错误名/帧首/路由模板白名单；出站调用由 `trace.ts` 生成 `X-UWork-Trace-Id`。
- 云端：Spring Boot 4.1 官方日志配置；`logging.level.com.uwork` 绑 `UWORK_LOG_LEVEL`（默认 INFO；产品部署只注入 DEBUG/INFO/WARN/ERROR，Boot 枚举另接受 TRACE/FATAL/OFF 且绑定宽松大小写不敏感，边界见 §12.7）；dev 控制台人读 pattern 含 `%clr` 配色与 `trace_id`/`job` 槽位；dev 与非 dev 均启用 Boot 官方文件滚动 `logs/uwork-server.log`（`max-file-size=5MB`、`max-history=7`、`total-size-cap=100MB`、`clean-history-on-start=true`，dev 文件人读、非 dev 文件与 stdout 均用 Boot 内置 ECS，字段集见 §12.6 冻结表）；只读文件部署可用 `logging.console.enabled=false` 关闭 stdout；`TraceIdFilter` 入口采信/生成 `X-UWork-Trace-Id` 写 MDC 并回写响应头，`GlobalExceptionHandler` 与邮件域读 `TraceContext.current()` 同源；`@Scheduled` 与启动恢复经 `TraceContext.inJob` 生成 `trace_id`＋`job`（开始/结束仅 DEBUG）；网关每次调用另有一行 JSON 访问日志（logger `GATEWAY_ACCESS`）。
- 待裁定与延期：清理已按官方能力收敛（端侧 `main.log`/`kernel.log` 单文件各 5MB×3、`crash/` 100MB/7 天由内核后台清理；云端 Boot 官方文件滚动 5MB/7 天/总量 100MB、stdout 保留时由部署面限额）；LOG-a 全链路唯一标记红验在未获付费模型调用授权前保持待验收；US-CLI-63 诊断包导出与设置页 UI（LOG-h）明确延期。

## 文档治理规约

体裁五分（需求/设计/规约细则与运营手册／计划／调研与过程报告），入库面只有前三类，位置与导航见 [docs/README.md](docs/README.md)；**禁止跨体裁混写**——调研报告不承载当前设计、设计文档不承载需求裁定过程、过程报告不充当当前口径、设计与计划不混置。

真源与回写纪律：

- **判据与登记真源**：REQ 判据＝三端故事 Given/When/Then（改需求只改故事正文，测试回指 REQ/US 编号）；表、字段、状态机、接口、错误码唯一登记＝software-design/，ADR 在 architecture.md，界面规格在两份 ui 文档，派生 html 只是视图。
- **§号全局不变**：软件设计按 §1–§12 分域文件，§号不随拆分重编；新增或拆分域文件须同步更新 [software-design/README.md](docs/design/software-design/README.md) 登记索引。
- **只留无日期正典**：specs/ 与 design/ 不留带日期的战役稿，裁定与登记回写正典后删除（git 历史可追），不叠加平行修订稿；调研报告本身不回改。
- **计划与调研不入库**：实施计划与调研报告（含过程报告与测试证据）是本地工作资产，放各自本地目录与 tmp/（均已 gitignore），不进版本库；入库文档不引用它们，裁定与结论以 specs/ 与 design/ 正文为准，来源用文字描述（日期＋轮次）而非路径链接（GUARDRAIL-21 扫描跟踪状态与引用）。
- 改需求只改 specs/、改设计只改 design/，两者不互串；改当前口径直接回写正文，历史报告只是当时证据，不作为当前依据。
- 新术语先登记 docs/specs/glossary.md 再使用；禁用词清单见其 A.5，全文零命中。
- 文档与代码注释一律中文。

命名：需求用功能名或端名（client/enterprise/platform）；设计用内容名；计划总纲 `implementation-plan-YYYY-MM`、阶段计划 `phase-N-主题-YYYY-MM`、战役计划 `主题-YYYY-MM`；报告 `类型-主题-YYYY-MM.md`。

## 架构规约（动代码前先读设计）

- 表、字段、状态机、接口、错误码唯一登记在 docs/design/software-design/（登记索引见其 README）：**新增先登记再实现**，不在代码或别处平行定义。
- 接口无契约层（ADR-022）：后端实现为真源，客户端/内核直接对接、自持类型；兼容性由直调真实接口的集成测试暴露，不手搓平行 mock 契约夹具。
- 模型网关是控制面唯一出网点；任何组件不得自行直连外部模型服务。
- 隐私上限：云端审计与运营报表不含会话正文、提示词或文件正文（REQ-QUALITY-04）。
- 四类留痕通道各自唯一（§12.1）：运行日志／访问日志／诊断事件／审计事件不得互相充当；日志与诊断包导出物一律零正文。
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

- 风格工具：内核 ruff（行宽 100，规则 E/F/I/UP/B）＋mypy strict（范围=`uwork_kernel` 包）＋pytest；客户端与控制台 TypeScript strict＋`tsc --noEmit`＋vitest。
- `uwork-client/backend/tests/test_sentinel.py` 锁官方符号面；改动涉及官方能力调用时必跑。
- 优先编辑既有文件；产品未发布，废弃命名/旧字段/旧端点直接删除，不留双轨兼容、别名或回放兜底。
- 注释只写非显而易见的 WHY（隐藏约束、不变量、特定 bug 的 workaround），不复述代码行为；文档与注释一律中文。
- 分栈细则（错误/日志/组件/主题/状态/包结构/数据库）见 docs/conventions/coding-*.md，本文不重复。

## 验证与提交规约

- 提交前跑 `make guardrails` 加所改子项目的测试；全量用 `make check`。涉及内核联调跑 `pnpm smoke:kernel`。
- gate 红先归因（本次改动还是既有问题）再修，禁止 `--no-verify` 绕钩子。
- 提交信息用 Conventional Commits（feat/fix/docs/test/refactor/perf/build/ci/chore/revert），作用域小写，首行 ≤100 字符（GUARDRAIL-01）。
- 测试纪律与证据口径见 [docs/conventions/testing.md](docs/conventions/testing.md)；提交/并行战役/破坏性操作纪律见 [docs/conventions/git-workflow.md](docs/conventions/git-workflow.md)。