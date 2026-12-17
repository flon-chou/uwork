# 软件设计登记索引

> 软件设计（唯一）。12 章入口：§1 运行时目录 / §2 数据模型（ID、表与初始化 DDL）/ §3 能力安装 / §4 专家同步 / §5 积分计费 / §6 模型网关 / §7 账号与组织 / §8 工作空间、记忆与知识库 / §9 模型偏好 / §10 自动任务 / §11 客户端基础设施 / §12 系统运行日志体系。
> 更新：2026-11-18。关联文档：[需求总纲](../../specs/overview.md)、[三端需求与裁定](../../specs/README.md)、[术语表](../../specs/glossary.md)、[架构总览](../architecture.md)。云端 DDL 唯一落点 §2.7.1（MySQL 8），本地 DDL 唯一落点 §2.7.2（SQLite）。本文不承担实施排期；各章判据是实现前验证或功能验收要求，不代表实现已通过。
> 聊天窗口重设计契约（§8.14/§8.15 等聊天执行域登记）：已实施并验收（2026-12-01，分支 feat/chat-window-redesign-2026-11）。
> 会话运行时整改契约（§8.17 内核侧轮次/游标/状态推送/命名/装配观测，§11.17 主进程订阅与渲染层焦点视图）：契约与错误码已登记（2026-12-07；同日裁定 13 修订命名机制——保留官方自动命名、临时标题为内核显示投影、删除 `CHAT_SESSION_NAMING_FAILED`），实施按 [chat-session-runtime-remediation-2026-12.md](../../plans/chat-session-runtime-remediation-2026-12.md) 阶段推进。
> 本文承载模块设计、表结构、接口、算法与验收落点；未决和未验证项显式标注，历史报告仅保留决策依据，不作为另一份生效设计。
> 九项真机目标设计待独立 architecture_review：[唯一计划](../../plans/chat-walkthrough-remediation-2026-12.md)。新增/修订登记＝§8.14（按调用 ID 回投、送达未知）、§8.17.6（问答结果与终态投影）、§8.17.1（结束时间）、§11.17.8/11.17.11（消息 footer/导航）、§3.2.1（自持技能目录）、§3.3.1/3.11.1/3.19（默认启用/本机启停真源/有效能力与候选隐藏）、§2.7.1/2.7.2（云端偏好表退役与本机 `business_capability_state`）、§4.12（能力发现与提示单源）。不代表实现已交付，不授权数据库重建或云端删表。
> 子 Agent 运行前置登记（2026-12-12，[ADR-025](../architecture.md)）：§2.7.2（本地 DDL 增 `business_space_session.workspace_id` 与唯一索引）、§8.3（执行根按官方工作区实例解析，子 Agent 继承 Leader 实例）、§5.5.2（官方内部唤醒轮的容量拒绝改为同轮有界等待复检）、§8.18（执行根继承与阶段 0 已取证结论）；需求见 [US-CLI-100](../../specs/client/expert.md) 增补两条 GWT。账号库结构变化须用户单独授权后清库重建；不代表实现已交付。
> 子 Agent 与执行清单登记（2026-12-12，[ADR-024](../architecture.md)）：§4.5（子 Agent 模板注册）、§8.14（团队详情与子 Agent 回投端点、错误码）、§8.17.6（团队变更、子 Agent 人机回环、执行清单、附属订阅四类投影）、§8.17.9（错误码索引）、§8.18（子 Agent 执行详情与执行清单）、§11.17.12（附属订阅）；需求见 [US-CLI-100](../../specs/client/expert.md)、[US-CLI-101](../../specs/client/chat.md) 与 [specs §5.11](../../specs/README.md)。不代表实现已交付；实施前须完成 §8.18 末的子 Agent 轮取证。
> 系统运行日志体系登记（2026-12-13 重设计 v2）：§12 按语言（Python 内核 / Electron＋TS 客户端 / Spring Boot 云端 / 浏览器控制台）× 架构（写入者与边界）× 场景（报障、本地调试、值班排障、网关对账、崩溃取证、红验）重新组织；含标识贯通、分栈落地、格式与级别、零正文红线、落盘与诊断包、机械判据 LOG-a～LOG-k；现状缺口逐条列在 §12.12，不代表实现已交付。

---


## 登记索引（§号全局不变，先查本表定位文件再登记）

| 章 | 域 | 文件 |
|---|---|---|
| §1 | 1. 运行时数据目录体系 | [data-root.md](data-root.md) |
| §2 | 2. 数据模型：短 ID、表前缀与初始化脚本 | [data-model.md](data-model.md) |
| §3 | 3. 能力安装与自定义能力 | [capability.md](capability.md) |
| §4 | 4. 专家与专家团实时同步 | [expert.md](expert.md) |
| §5 | 5. 积分计费 | [billing.md](billing.md) |
| §6 | 6. 模型网关（自研设计与借鉴） | [model-gateway.md](model-gateway.md) |
| §7 | 7. 账号与登录 | [account-org.md](account-org.md) |
| §8 | 8. 工作空间与记忆 | [space-chat.md](space-chat.md) |
| §9 | 9. 模型偏好 | [model-preference.md](model-preference.md) |
| §10 | 10. 自动任务（US-CLI-65，P1；2026-11-07 设计轮增补） | [automation.md](automation.md) |
| §11 | 11. 客户端主进程基础设施（US-CLI-55/56/57/58/59/60/62/63/68；2026-11-07 设计轮增补） | [client-infra.md](client-infra.md) |
| §12 | 12. 系统运行日志体系（场景与读取面、标识贯通、分栈落地、格式与级别、零正文红线、落盘与诊断包；REQ-QUALITY-04/06） | [observability.md](observability.md) |

新增表/字段/接口/错误码先在本索引定位域文件、登记后再实现；跨域引用一律带 §号。
