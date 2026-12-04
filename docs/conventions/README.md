# 规约细则索引（conventions）

> 铁律入口＝根 [AGENTS.md](../../AGENTS.md)；本目录只放细则，不与铁律重复或冲突。
> 新增/修改细则须先在仓内取证（配置文件、既有裁定、实测口径），不凭空发明规则；与正典冲突时以正典为准并回写。

| 文件 | 适用栈 | 内容 |
|---|---|---|
| [coding-python.md](coding-python.md) | uwork-client/backend（本地内核） | 依赖钉版、ruff/mypy、单文件预算、错误与日志、官方边界、异步测试 |
| [coding-typescript.md](coding-typescript.md) | uwork-client/frontend、uwork-console | strict 与构建、Electron 分层、组件与主题 token、状态单源、测试口径 |
| [coding-java.md](coding-java.md) | uwork-server（云端） | 包结构与 ArchUnit、RFC 9457 错误体、Flyway 迁移纪律、Hutool、测试分组 |
| [testing.md](testing.md) | 全栈 | 门禁矩阵、测试纪律、证据口径（真实退出码、归因、过程证据生命周期） |
| [git-workflow.md](git-workflow.md) | 全栈 | 提交格式与钩子、并行战役隔离、破坏性操作授权 |

文档治理（体裁/入库边界/命名/回写）与架构铁律见 AGENTS.md，不在本目录重复。