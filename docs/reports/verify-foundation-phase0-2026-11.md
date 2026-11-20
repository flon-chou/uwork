# 阶段 0 工程底座验证报告（2026-11）

> 记录日期：2026-11-18。本报告为总纲 §4 阶段 0 验收门的证据汇总，同时充当总纲要求的「官方骨架空跑验证报告」。执行载体：docs/plans/phase-0-foundation-2026-11.md Task 1~8 逐任务提交（提交记录见 git log，全程 main 分支）。

## 1. 工具链实测版本

| 工具 | 实测版本 | 备注 |
|---|---|---|
| node | v25.5.0 | |
| pnpm | 12.4.2 | |
| uv | 0.12.15（Homebrew） | |
| python（kernel venv） | 3.12.13 | uv 按 `kernel/.python-version` 管理，对齐钉版 Python 3.12 |
| java | openjdk 26.0.2.1 | cloud 按编译目标 release 25 构建，构建成功 |
| mvn | 3.9.16 | 依赖经 aliyun central 镜像解析 |
| git | 2.50.1（Apple Git-155） | |
| rg | 15.0.0 | |
| electron | 45.3.3 | 二进制经 npmmirror 镜像下载（见 §6 F-11） |
| electron-vite | 6.0.0 | 构建产物 CJS（out/main/index.js） |
| typescript | 7.0.2 | `tsc --noEmit` 严格模式 |
| vite | 8.3.8 | |
| Spring Boot | 4.1.2 | initializr 元数据 id 为 `4.1.2.RELEASE`，Maven 工件真实版本号为 `4.1.2`（见 §6 F-12） |

## 2. 哨兵 37 项

命令：`cd kernel && uv run pytest tests/test_sentinel.py -v`。

结果：**39 passed**（28 符号项 + 2 装配项 + ChatModelBase.Parameters + 计数自检 + N-01~N-07 七项采纳面），覆盖架构 §8 登记的 37 项，0 failed 0 skipped。含私有模块导入项 S-12/S-24/N-01 均按 F-9 口径仅在哨兵测试导入。

红验（架构 §13.7）：临时将 S-01 符号改为 `create_app_x` → `uv run pytest tests/test_sentinel.py::test_symbol_exists -q` → `FAILED ...S-01 - AssertionError: S-01: agentscope.app.create_app_x 不存在`（1 failed / 27 passed，**exit=1**）；恢复原符号后复跑 39 passed（exit=0）。

## 3. 官方骨架空跑

命令：`cd kernel && uv run pytest tests/test_official_skeleton.py -v`。

结果（四判据全过，`test_official_skeleton_lifecycle_and_restart` PASSED）：

1. **lifespan 启动**：uvicorn.Server + `lifespan="on"` 真实拉起，`POST /agent/`（201）→ `POST /sessions/`（201）成功建档建会话。
2. **SSE 通道**：`GET /sessions/{id}/stream?agent_id={agent_id}` → 200，`content-type: text/event-stream; charset=utf-8`。
3. **跨进程重启恢复**：停掉 server1 后以同一数据根新起 server2，`GET /health` → 200 `{"status":"ok","version":"2.0.12","components":{"storage":"ok",...}}`，`GET /sessions/?agent_id=` 列表包含重启前的 session_id。
4. **命令行载体自证**：`uv run python -m uwork_kernel.emptyrun --port 18411 --data-root /tmp/uwork-emptyrun-manual` → `curl /health` 返回含 `"status":"ok"` 与 `"version":"2.0.12"`（F-6 印证）。

## 4. Electron 拉起冒烟

命令：`cd uwork-client/frontend && pnpm smoke:kernel`。

结果：stdout 输出 **`SMOKE_PASS agentscope=2.0.12`**，进程退出码 **0**（2026-11-18 多次复跑一致；终验轮同 `make check` 串联后 `FINAL_EXIT=0`）。判定链：Electron 主进程 spawn `uv run --project <repo>/kernel python -m uwork_kernel.emptyrun` → `/health`（带头）判 `status=ok` → 建档/建会话（201）→ SSE 头校验 `text/event-stream` → 输出 SMOKE_PASS。ADR-003「官方骨架桌面可用性」前置风险在本机 Electron 拉起环境实测消化。

## 5. 护栏红验证据

| 防线 | 违规样本 | 命令 | 预期 | 实际 |
|---|---|---|---|---|
| GUARDRAIL-01 | `git commit --allow-empty -m "bad format message"` | （钩子 scripts/hooks/commit-msg） | 拒绝且不产生提交 | **exit=1**，输出 `GUARDRAIL-01 提交格式不符（须为 Conventional Commits）: bad format message`，HEAD 仍为 2c3bf8f，无新提交 |
| GUARDRAIL-06 | `printf '租户\n' > docs/plans/.redcheck.md` | `python3 scripts/guardrails/terms.py` | exit=1 | **exit=1**，输出 `docs/plans/.redcheck.md:1:租户`；删除样本后复跑 exit=0 |
| GUARDRAIL-12 | `printf '[x](./no-such-file.md)\n' > docs/plans/.redcheck.md` | `python3 scripts/guardrails/doc-links.py` | exit=1 | **exit=1**，输出 `docs/plans/.redcheck.md -> ./no-such-file.md`；删除样本后恢复 |
| GUARDRAIL-14 | `printf 'from agentscope.app._manager import SchedulerManager\n' > kernel/uwork_kernel/redcheck.py` | `python3 scripts/guardrails/dep-direction.py` | exit=1（私有模块导入） | **exit=1**，输出 `kernel/uwork_kernel/redcheck.py:1: 私有模块导入 ...`；删除样本后复跑 exit=0 |

全量终验：`make check && cd uwork-client/frontend && pnpm smoke:kernel` → 串联真实退出码 **0**；四护栏全过、kernel 41 passed（哨兵 + 空跑 + 钉版）、ruff/mypy 零发现、client typecheck 零错误、cloud `mvn test` 3 用例全过。

## 6. 已知事实与约束登记

| # | 事实 | 执行期印证 |
|---|---|---|
| F-1 | `agentscope==2.0.12` extras 组合 `[service,storage-sql,vdb-qdrant,memory-reme,rag,tools]` + 显式 `aiosqlite` | `uv.lock` 锁定 2.0.12；`import agentscope` 输出 2.0.12 |
| F-2 | `create_app(storage, message_bus, workspace_manager)` 三必填 | conftest/emptyrun 按此装配可运行 |
| F-3 | 绝对路径 SQLite URL 四斜杠 `f"sqlite+aiosqlite:///{db}"` | 测试与载体均按此写法，无 `unable to open database file` |
| F-4 | 业务路由依赖 lifespan 注入，须真实 uvicorn + `lifespan="on"` | 空跑测试以真实 uvicorn 线程拉起全过 |
| F-5 | 全部业务端点要求 `x-user-id` 头；建档/建会话/列表序列 | 实测 `/health` 无头返回 422；序列全过 |
| F-6 | `GET /health`（带头）→ 200 `{"status":"ok","version":"2.0.12",...}` | 命令行载体自证与冒烟均按此判定 |
| F-7 | 同一数据根新进程重启后会话仍在；SSE 端点返回 text/event-stream | 重启恢复判据实测通过 |
| F-8 | 本机畸形代理变量，测试内 httpx 须 `trust_env=False` | 空跑测试按此写法通过 |
| F-9 | 公开符号→模块映射；`ChatModel` 实为 `ChatModelBase`；私有项仅哨兵可导 | 28 符号项全命中；dep-direction 拦截产品层私有导入 |
| F-10 | WS 路由须递归 `original_router` 可见 | N-05 递归遍历断言 `/asr/realtime` 命中 |
| F-11（新增） | pnpm 12 默认拦截依赖 postinstall：electron 二进制不会随 `pnpm add` 下载，需 `pnpm-workspace.yaml` 登记 `onlyBuiltDependencies: [electron]` 后重装；GitHub 直下不可达时以 `ELECTRON_MIRROR=https://npmmirror.com/mirrors/electron/ node install.js` 补下 | 本机实测路径；缺二进制时 `electron cli.js` 静默挂起（无输出） |
| F-12（新增） | initializr bootVersion 元数据 id 带 `.RELEASE` 后缀（4.1.2.RELEASE），Maven 工件真实版本为 `4.1.2`；照抄元数据 id 会 Non-resolvable parent POM | pom 已取 `4.1.2`，Central 与 aliyun 均可解析 |
| F-13（新增） | 2.0.12 stream 端点必填 query 参数 `agent_id`：`GET /sessions/{id}/stream` 缺参返回 422 `{"detail":[{"loc":["query","agent_id"],"msg":"Field required"}]}` | 422 响应体实测；带参后 200 + text/event-stream |

## 7. 已知局限

1. **哨兵=符号面**：37 项仅断言存在性/路由面；行为验证（重启恢复、凭证、人设、工具撤权、额度停止、内部模型调用归因、`read_only` 红负例、Steering 语义）按架构 §8 归后续阶段门，本阶段未做。
2. **Electron 冒烟环境依赖**：需本机显示环境（Aqua 会话）；无 GUI 的 CI/SSH 上下文不可复跑。二进制缺省时失败形态为「静默挂起」而非报错，排障成本高（见 F-11）。
3. **端口隔离**：空跑测试用 uvicorn 随机端口（port=0），冒烟用 18100~18900 随机窗口；并行跑多份测试套件需注意端口与 `uwork-client/frontend/.emptyrun` 数据根互斥。
4. **护栏为仓库脚本+提交钩子**：`make check` 依赖本机工具链（uv/pnpm/maven）；未接任何 CI 平台（阶段 0 约束），托管平台确认后另行接线。

## 8. 执行偏离登记

以下偏离均已实施并在对应提交中落盘，属「计划文本与届时的实际不符」的最小必要适配：

| # | 偏离 | 原因与实测依据 |
|---|---|---|
| D-1 | `kernel/pyproject.toml` 增补 `[build-system]`（hatchling）；新增 `kernel/.python-version`=3.12 | 无 build-system 时 uv 视为非包工程，`uwork_kernel` 不入 venv，空跑测试与 Task 5 跨目录 `python -m` 拉起均 ModuleNotFoundError；uv 默认选 3.14，需钉住钉版 Python 3.12 |
| D-2 | `emptyrun.py` 补 `if __name__ == "__main__": main()`；`build_app` 补 `-> Any` 注解；sentinel S-11 行改多行排版 | 计划版载体缺入口调用，`python -m` 静默 exit 0；mypy strict 要求注解；ruff E501（105>100） |
| D-3 | 空跑与冒烟的 stream 调用补 `agent_id` query 参数（F-13） | 计划 F-5 序列未含该必填参数，缺参 422 |
| D-4 | `uwork-client/frontend` 增补 `src/preload/index.ts`（空操作模块）与 `pnpm-workspace.yaml`（electron 构建批准） | electron-vite 6 强制要求 preload 入口；pnpm 12 默认拦截 electron postinstall（F-11） |
| D-5 | `KernelSupervisor.start()` spawn 前 `mkdirSync(dataRoot, {recursive: true})` | 数据根目录不存在时 SQLite lifespan 启动失败、永不健康（stdio:ignore 下完全静默）；对齐空跑测试既有的 `data_root.mkdir()` 行为 |
| D-6 | cloud pom parent 版本取 `4.1.2`；删除 initializr 示例测试后以顶层 `ContextTest.java` 承载 context loads | F-12；JUnit 5 平台扫描不发现静态嵌套测试类，计划原结构 contextLoads 零执行（surefire 仅 2 例） |
| D-7 | `terms.py`：SECTION_ALLOWS 增补 software-design.md `^## (?:2\.5|6\.1) `；SKIP_FILES 增补阶段 0 计划文件；`doc-links.py` 同跳该计划文件 | 计划「存量预检零命中」与实测不符：§6.1 现状取证含旧标识符必要引用（`acgo_metering_record`，设计文档不可改、A.5 不可扩表，防线实现侧收口）；计划文本内嵌词表原文、README 模板样例与红验违规样本（自指内容按活文档正文被误扫，共 13 处术语 + 4 处链接） |
| D-8 | glossary A.5 第 3 条修正的旧文本锚点适配实际行（实际行含「旧→新映射；」前缀），新文本照抄计划 | Task 7 Step 4 允许区内；计划引用的旧文本与文件实际行有微小出入 |

## 9. 验收门对照

| 验收门（总纲 §3/阶段 0） | 证据 |
|---|---|
| 哨兵 37 项全绿 | §2：39 passed，0 failed；红验命中后恢复 |
| 空跑验证报告（重启恢复、SSE 分发兼容） | §3（本报告即总纲要求的空跑验证报告） |
| 每条已落本机护栏的防线完成一次故意违规红验 | §5：GUARDRAIL-01/06/12/14 各命中一次（exit=1）并恢复 |
| （附加）官方骨架桌面可用性（ADR-003） | §4：Electron 拉起 SMOKE_PASS agentscope=2.0.12、退出码 0 |

## 10. 验收后修正（2026-11-18，主会话复核）

| # | 修正 | 证据 |
|---|---|---|
| R-1 | 复核发现本报告 §5 的红验违规样本（行内代码中的断链样例）被 doc-links.py 按真实链接判定，`make check` 假红——证据文档自指污染防线。修法=链接扫描先剔除围栏代码块与行内代码（代码内的链接语法是样例而非链接），并移除 doc-links 对阶段 0 计划文件的逐文件跳过（原则化后不再需要） | 修正后 `make check` 真实退出码 0（日志尾部 Spring Boot 测试横幅+BUILD 输出）；`cd uwork-client/frontend && pnpm smoke:kernel` 重跑 `SMOKE_PASS agentscope=2.0.12`、退出码 0 |
| R-2 | 修正后的 GUARDRAIL-12 重新红验：`.redcheck.md` 样本命中 exit=1，删除后恢复 exit=0 | 主会话 2026-11-18 实测 |
| R-3 | glossary A.5 允许区增补第 8/9 条，把 D-7 的防线侧收口（§6.1、词表原文载体）登记回注册口径 | glossary.md A.5 |
