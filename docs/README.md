# UWork 文档集导航

| 目录 | 内容与权威来源 |
|---|---|
| [design/](design/README.md) | 需求与设计：需求总纲、唯一术语表、三端用户故事与裁定（REQ 判据真源=三端故事 GWT）、架构与软件设计及其派生图示；表、字段、状态与接口在软件设计登记。 |
| [plans/](plans/implementation-plan-2026-11.md) | 实施计划总纲与阶段级任务计划；范围映射与验收门在总纲。[客户端界面系统化整改](plans/client-ui-systematic-remediation-2026-11.md)已实施收口（2026-11-27，自动化门、亮暗界面审计与隔离 Electron 聊天冒烟通过；账号库真机走查仍受前置条件阻断，报告见 [verify-client-ui-systematic-remediation](reports/verify-client-ui-systematic-remediation-2026-11.md)）；[阶段 4：企业端管理能力](plans/phase-4-enterprise-2026-11.md)已实施完毕（2026-11-22 单代理轮，验收门全绿、报告见 [verify-phase4](reports/verify-phase4-enterprise-2026-11.md)；真实支付渠道联调阻断待密钥注入）；[运营端双入口与运营账号管理整改](plans/ops-console-dual-entrance-2026-11.md)已实施并并入 main（2026-11-23，验收门全绿、报告见 [verify-ops-console-dual-entrance](reports/verify-ops-console-dual-entrance-2026-11.md)；dev 库重建与真机浏览器走查移交）；[阶段 0～3 底座整改与真实链路复验](plans/phase-0-3-foundation-remediation-2026-11.md)已完结留档。 |
| reports/ | 调研与过程记录，保留形成决策的证据；不是当前需求、设计或完成状态的替代来源。[阶段 1～6 全量审核](reports/audit-phase1-6-full-2026-11.md)（2026-11-23 闲时轮：79 条 P0 逐条核对、验收门复跑、阶段 6 就绪度；用户点名三处客户端缺陷已修复；成果在分支 `feat/phase1-6-audit-2026-11` 未合并未推送，待用户审）。[客户端外壳与对话工作台整改验证](reports/verify-client-shell-chat-redesign-2026-11.md)（2026-11-24：T0～T13 自动化门通过；Electron 真实窗口聊天逐键冒烟未执行，报告列明）。[客户端工作空间与设置中心修订验证](reports/verify-client-workspace-settings-center-2026-11.md)（2026-11-25：T0～T12 已实施、T13 自动化门通过；真实 Electron 七步因既有账号库缺 `icon/color` 列阻断，未改库）。 |
| runbooks/ | 运营操作手册级文档（Q-9 裁定载体，2026-11-20 起）：[双产品线边界](runbooks/dual-product-line.md)。 |

旧实施计划已按用户要求删除；新实施计划总纲见 [plans/implementation-plan-2026-11.md](plans/implementation-plan-2026-11.md)，阶段以验收门推进、不设日历排期。历史报告中的旧工作项、里程碑和完成声明仅对应当时范围，不能据此开工或认定当前方案已验证。2026-11-18 需求目录（原 requirements/）并入 design/，全仓路径已对齐。

命名：需求用功能名或端名（client / enterprise / platform），设计用内容名，计划总纲用 `implementation-plan-YYYY-MM`、阶段计划用 `phase-N-主题-YYYY-MM`；报告用 `类型-主题-YYYY-MM.md`。修改当前口径直接回写需求与设计，不继续叠加一份平行修订稿。仓外取证底稿不是交付文档集。
