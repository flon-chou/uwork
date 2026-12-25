# UWork 文档集导航

项目规约唯一入口＝根 [AGENTS.md](../AGENTS.md)（文档治理/架构/技术/编码/验证提交）；本文件只做导航，不承载规约与任务状态。下表为**入库文档**全集。

| 目录 | 内容 |
|---|---|
| [specs/](specs/README.md) | 需求正典：需求总纲、唯一术语表、三端用户故事（REQ 判据真源＝GWT；客户端按域分文件）、REQ↔US 索引与评审记录。 |
| [design/](design/README.md) | 设计正典：架构与 ADR、软件设计（§1–§12 域文件＋登记索引）、客户端/控制台界面规格及派生视图。表、字段、状态与接口在软件设计登记。 |
| [conventions/](conventions/) | 规约细则：编码分栈（Python/TypeScript/Java）、测试、Git 工作流；铁律入口＝根 AGENTS.md。 |
| [runbooks/](runbooks/dual-product-line.md) | 运营操作手册级文档：双产品线边界。 |

实施计划、调研报告、过程报告与测试证据属本地工作资产，不入库（边界与回写纪律见 AGENTS.md 文档治理规约）；本表所列文档不引用它们，结论一律以 specs/ 与 design/ 正文为准。历史报告中的旧工作项、里程碑和完成声明仅对应当时范围，不能据此开工或认定当前方案已验证。