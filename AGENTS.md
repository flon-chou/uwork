# AGENTS.md

UWork：以通用「专家工作台」为底座、主聚焦政务文档整理的桌面 Agent 平台。三个顶层项目协作：uwork-client（桌面客户端，含本地内核）↔ uwork-server（云端后台服务）↔ uwork-console（企业管理与平台运营共用的前端包）。部署形态为同栈双部署：公网 SaaS 与政务网各一套，非版本分叉。

## 仓库布局

| 目录 | 技术栈 | 职责 |
|---|---|---|
| uwork-client/frontend/ | TypeScript · Electron · electron-vite | 客户端前端（src/main、src/preload、src/renderer 三层） |
| uwork-client/backend/ | Python 3.12 · uv · AgentScope 2.0.12（钉版） | 客户端后端·本地内核：会话、能力装配、记忆、计费预检 |
| uwork-server/ | Java 25 · Spring Boot · Maven | 云端后台服务：账号、组织、制品市场、计费、模型网关（平台域与企业域） |
| uwork-console/ | TypeScript · React · Vite · Ant Design | 企业管理与平台运营共用的前端包，业务与权限边界独立 |
| docs/ | Markdown | 需求、设计、计划、报告（导航见 [docs/README.md](docs/README.md)） |
| scripts/ | Python · Bash | 护栏脚本与 git 钩子 |

## 环境与命令

首次进入仓库：`make bootstrap`（启用 git 钩子）；uwork-client/frontend 与 uwork-console 首次 `pnpm install`；uwork-client/backend 环境由 uv 管理（`uv run` 即建即用）；uwork-server 用仓库自带 `mvnw` 或全局 `mvn`。

| 命令 | 作用 |
|---|---|
| `make guardrails` | 护栏四项：禁用词（GUARDRAIL-06）、文档链接（GUARDRAIL-12）、依赖方向（GUARDRAIL-14）、内核预算门（GUARDRAIL-16，2026-11-23 TC-1 裁定后脚本化） |
| `make kernel-test` / `make kernel-lint` | 内核 pytest / ruff + mypy |
| `make client-check` | 客户端 `tsc --noEmit` |
| `make console-check` | 控制台类型检查与组件测试 |
| `make cloud-test` | 云端 `mvn -q test`（默认不含 `it` 组；全量 IT 见 Makefile 注释口径） |
| `make cloud-migrate` / `make cloud-db-reset` | 云端库 Flyway 迁移 / 清空并重放迁移链（`CLOUD_DB` 默认测试库 `uwork_cloud_it`；dev 库须显式双要素确认，见 Makefile） |
| `make check` | 以上全量门禁 |

命令的完整定义以 [Makefile](Makefile) 为真源；改命令先改 Makefile，本文只做速查。uwork-client/frontend 另有 `pnpm dev`（开发）、`pnpm smoke:kernel`（内核冒烟）。

## 各子项目约定

### uwork-client/backend（客户端后端·本地内核）

- AgentScope 严格钉版 2.0.12，不随手升级；升级须走调研轮并核对哨兵。
- 风格：ruff（行宽 100，规则 E/F/I/UP/B）、mypy strict（范围=`uwork_kernel` 包）、pytest。
- `uwork-client/backend/tests/test_sentinel.py` 锁官方符号面；改动涉及官方能力调用时必跑。
- 官方能力优先：官方已有机制（端点、中间件、字段）直接装配使用，不自研平行实现；裁定见 docs/design/（ADR-018/019/020/021）。
- 禁止导入 `agentscope.*._*` 私有模块、禁止 monkeypatch（GUARDRAIL-14 扫描）。

### uwork-client/frontend（客户端前端）

- Electron 三层：主进程 src/main、桥接 src/preload、渲染层 src/renderer。
- 渲染层禁止导入 electron，须经 preload 暴露的 API（GUARDRAIL-14 扫描）。
- 提交前 `make client-check`；涉及内核联调跑 `pnpm smoke:kernel`。

### uwork-server（云端后台服务）

- Java 25 + Spring Boot；测试 `make cloud-test`。
- 库结构唯一真源＝Flyway 迁移链（`src/main/resources/db/migration`，软件设计 §2.7.1）：改表先登记再新增 `V{n}__x.sql`，已应用迁移不修改；本地库经 `make cloud-db-reset` 重建，服务启动自动迁移。
- 错误体统一 RFC 9457（`{type,title,status,code,detail,trace_id}`，ProblemDetail 实现，`GlobalExceptionHandler` 已落）；成功响应直接返回资源 JSON，无 `{code,message,data}` 包装（架构 §4、ADR-022）。
- 字符串/集合/日期/加密/脱敏等通用操作优先用 Hutool，禁自造工具轮子。
- 禁止引用 uwork-client 资产，跨端只走接口（GUARDRAIL-14 扫描）。

### uwork-console（平台和企业端管理控制台）

- 企业管理与平台运营共用一个前端包、依赖与构建，不另建独立前端包；业务入口与权限边界保持独立。
- React、TypeScript、Vite、Ant Design；当前平台运营功能已落地，企业管理功能按阶段 4 计划在本包内补充。
- 本目录用 `pnpm dev` 开发、`pnpm build` 构建；根目录用 `make console-check` 执行类型检查与组件测试。

## 架构铁律（动代码前先读设计）

- 表、字段、状态机、接口、错误码唯一登记在 docs/design/software-design.md：**新增先登记再实现**，不在代码或别处平行定义。
- 接口无契约层（ADR-022）：后端实现为真源，客户端/内核直接对接、自持类型；兼容性由直调真实接口的集成测试暴露，不手搓平行 mock 契约夹具。
- 模型网关是控制面唯一出网点；任何组件不得自行直连外部模型服务。
- 隐私上限：云端审计与运营报表不含会话正文、提示词或文件正文（REQ-QUALITY-04）。
- 需求判据真源=三端故事 Given/When/Then（docs/design/ 下 client / enterprise / platform.md）；测试用例回指 REQ/US 编号。

## 文档纪律

- 文档与代码注释一律中文。
- 修改当前口径直接回写需求与设计正文，不叠加平行修订稿；历史报告（docs/reports/）只是当时证据，不作为当前依据。
- 新术语先登记 docs/design/glossary.md 再使用；禁用词清单见其 A.5，全文零命中。
- 报告命名 `类型-主题-YYYY-MM.md`，放 docs/reports/。

## 提交与验证

- 提交前跑 `make guardrails` 加所改子项目的测试；全量用 `make check`。
- gate 红先归因（本次改动还是既有问题）再修，禁止 `--no-verify` 绕钩子。
- 提交信息用 Conventional Commits（feat/fix/docs/test/refactor/perf/build/ci/chore/revert），作用域小写，首行 ≤100 字符（GUARDRAIL-01）。
