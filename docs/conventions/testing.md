# 测试规约

> 门禁命令真源＝Makefile；本文件登记测试纪律与证据口径。

## 门禁矩阵

| 门 | 命令 | 范围 |
|---|---|---|
| 护栏 | `make guardrails` | 禁用词/文档链接/入库边界/依赖方向/内核预算/测试映射/客户端零双轨 |
| 生成物一致性 | `make paths-check` | 运行时路径常量与设计目录树一致（GUARDRAIL-05） |
| 内核 | `make kernel-test` / `make kernel-lint` | pytest（默认不收集 `tests/e2e`、`tests/poc`）/ ruff＋mypy strict |
| 客户端 | `make client-check` | tsc＋vitest |
| 控制台 | `make console-check` | tsc＋组件测试 |
| 云端 | `make cloud-test` | 单测（默认不含 it 组；全量 IT 见 Makefile） |
| 全量 | `make check` | 以上全部 |
| 真实链路 | `make e2e-python`、`make e2e-l1`～`e2e-l10`、`pnpm smoke:kernel`、`pnpm smoke:chat` | 跨端链路走查、内核冒烟与聊天冒烟 |

## 目录与收集

- 测试按域归位：`tests/<域>/` 与 `uwork_kernel/<域>/` 同名同源，跨域复用的夹具与路径锚点放 `tests/support/`。
- 跨端 E2E（`tests/e2e/`，需 MySQL＋Maven＋JDK）与 PoC（`tests/poc/`）默认不收集，经 `make e2e-python` / `make poc-gateway` 显式运行；`tests/e2e/conftest.py` 对前置栈做 2 秒快速失败。
- E2E/PoC 的验证码与重置令牌经本地 SMTP 收件箱（`tests/support/mail_inbox.py`）＋官方 `PUT /api/v1/admin/email-config` 真实投递获取，不从日志抓正文；非空 `default_level` 前置先经渠道 PATCH `thinking_levels` 维护支持档位；PoC 真实上游用例缺密钥按「未执行·待密钥」skip，不以全密钥缺失阻断（2026-11-22 裁定一），本地仿真判据须全过；PoC 窗口库 `uwork_poc_*` 仅 0 表空库首建放行 V5 结构落地，已建表窗口库全窗保留、破坏性守卫保持未授权。
- 每个源模块须被同域测试直接导入；确经装配/上层模块间接覆盖的，在 `tests/coverage_map.py` 登记覆盖测试与机制（GUARDRAIL-22）。

## 纪律

- 行为变更红测先行（TDD）：先写失败测试，再实现转绿；缺陷修复有修复前失败的回归证据（GUARDRAIL-07）。
- 测试直调真实接口/真实库（ADR-022），不手搓平行 mock 契约；mock 底层服务而非消费它的 hook。
- 断言消费者行为与真实契约，不镜像源码字面量/翻译串/类名；最小用例数覆盖意图行为与边界。
- 内核哨兵 `test_sentinel.py` 锁官方符号面，涉及官方能力调用必跑；预算门（GUARDRAIL-16）超限先裁定再动代码。
- 前端默认不新增页面级测试；显式 TDD 写定向测试，小 UI 迭代不反复跑全量。
- 进程内注册表/异步胶水不默认写测试，准入由用户把门。

## 证据口径

- 以真实退出码与权威产物为准：云端看 surefire XML（管道退出码不可信），scoped 验证带 `-am`。
- gate 红先归因：与基线失败集合做差集，分清本次改动还是既有问题，再修；禁 `--no-verify` 绕钩子。
- 没有跑过的验证不声称通过；受限项（真机/密钥/环境）如实登记移交，不用自动化门冒充真机走查。
- 过程证据（日志/截图/会话转储）任务期间放 tmp/，任务结束即清理，不入库（GUARDRAIL-21）。