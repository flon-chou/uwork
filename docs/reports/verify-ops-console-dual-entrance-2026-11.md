# 运营端双入口与运营账号管理整改验证报告

> **类型**：验证报告（收尾）　**日期**：2026-11-23
> **范围**：[计划](../plans/ops-console-dual-entrance-2026-11.md) T0～T7、D-1～D-3 全部批次；分支 `feat/ops-dual-entrance`（基于 main `c0144ee`），未合并、未推送。
> **计划与代码事实的偏差**（X-1～X-7、Y-1～Y-20）及处置登记于计划 §10。

## 1. 批次 × 提交 × 证据

| 批次 | 提交 | 验证 |
|---|---|---|
| 1 设计回写 | `f6e67d4` | guardrails EXIT=0 |
| 2 Flyway＋首个运营账号＋去体验套餐种子 | `19d2ffb` | cloud-test 51 例；全量 IT 365 例 |
| 3 运营登录端点＋会话域 | `2dd9cc1` | cloud-test 51 例；全量 IT 373 例 |
| 4 账号管理端点＋改密 | `33e59c3` | cloud-test 51 例；全量 IT 385 例 |
| 5 控制台双入口 | `9e817b4` | console-check 119 例；build EXIT=0 |
| 6 运营账号页＋改密弹层 | `238202d` | console-check 130 例；build EXIT=0 |
| 7 D-3＋终验 | 本提交 | 见下 |

各批所列门禁均 EXIT=0、0 失败 0 跳过；mvn 结论取 surefire 报告计数行。

**终验**：`make check` EXIT=0（护栏四项、路径检查、内核 296 例、ruff＋mypy、客户端 125 例、控制台 130 例、云端单测）；`make e2e-l1` EXIT=0（L1 前半 IT 1 例＋跨端链 3 例）；云端单测 11 类 51 例；全量 IT 71 类 386 例（清空报告目录后的纯净计数）。`make check` 首跑在内核测试红 2 例（`test_e2e_l5_client.py` 以 operator 公共令牌调管理端，被会话域校验拒），改为经运营登录端点取令牌后复跑通过。

## 2. V-终验（IT 层）

`OpsConsoleFlowIT`：净库→上下文启动自动迁移→首个运营账号经运营入口登录→改密→授权新注册账号→新运营账号登录可管→回收后管理端 403→审计链齐备。

## 3. 需用户知悉的偏离（X-1）

计划 V3 写 BCrypt；代码与软件设计 §7.5 为 Argon2id（无 BCrypt 路径），落 BCrypt 则首个运营账号不可登。已按 §7.5 落 Argon2id，D-1 凭证与「开箱可登」不变。回退成本＝V3 一行哈希＋重建库。

## 4. 未执行与移交

- 真机浏览器走查；merge／push（移交用户裁定）。
- dev 库重建未执行：`UWORK_DEV_DB_CONFIRM=uwork_cloud make cloud-db-reset CLOUD_DB=uwork_cloud`。存量 dev、e2e、PoC 库无迁移历史，重建前服务启动迁移会拒。
- 首个运营账号初始口令随迁移入库，生产同样生效，首登前须改密。
- 运营改密旧密尝试未限流（Y-17）；operator 行锁为无索引短事务（Y-16）。

## 5. BLOCKED 登记

无停线项。
