# 设计同步报告：场景聚焦与文档解析（sync-design-scenario-2026-11）

> 日期：2026-11-13 ｜ 类型：同步报告（一次性体裁）｜ 性质：requirements→design 增量同步记录（第四轮：US-CLI-77/78 与栈内文档解析服务）。
> 上游裁定：[README.md](../requirements/README.md) §5.5（R-J~R-N）；故事：[client.md](../requirements/client.md) §3.11（US-CLI-77/78）；技术依据：[research-ocr-tech-2026-11.md](research-ocr-tech-2026-11.md) §5.2/§5.3。

---

## 1. 同步清单（requirements → design）

| # | 项 | 落点 | 状态 |
|---|---|---|---|
| S1 | 栈内文档解析服务（MinerU 工具容器·双栈各一套）进系统拓扑 | [architecture.md](../design/architecture.md) §2 增补注记（同栈双部署、connector_directory 装载、控制面唯一出网点不变、政务网栈内闭环） | 已同步 |
| S2 | 文档解析连接器制品形态（官方 MCP Server 打包、connector.json=http+key_ref） | [software-design.md](../design/software-design.md) §3.15 | 已同步 |
| S3 | 错误码 `CONNECTOR_ENDPOINT_UNREACHABLE` 登记 | software-design.md §3.15（capability-installation 域唯一落点，architecture §4 口径）；requirements README §5.5 新增登记 | 已同步 |
| S4 | 可达性观测（详情页提示+轻量探活） | software-design.md §3.15（薄层自研，复用 US-PLT-05 探活先例思路）；口径细化列下轮设计轮待办 | 已同步（细化待办） |
| S5 | 场景包插件=纯制品组合零新机制 | software-design.md §3.15（复用 §3.3.2 插件七步/§3.9 卸载孤儿） | 已同步 |
| S6 | 计费口径（随轮结算无独立计费项，R-N） | software-design.md §3.15 引 US-CLI-43；billing 域无改动 | 已同步（零机制） |
| S7 | 端侧 OCR 不做（R-L） | software-design.md §3.15 与架构增补注记（无端侧运行时登记） | 已同步 |

## 2. 明确不改的既有设计（防重开）

- 安装/启用/授权三态/补装/链接映射/卸载孤儿：全部复用 software-design.md §3.1~§3.12 既有机制，零豁免（US-CLI-78 验收引用 SCENARIO-01~07 既有断言）。
- 计费域（§5）：无新表、无新计费项、无新出网点。
- overview §5 非目标表、glossary.md：无改动（README §5.5 防重开清单口径）。

## 3. 遗留待办

| # | 项 | 去向 |
|---|---|---|
| T1 | 栈内容器部署清单（镜像/版本/资源档位）与观测口径（探活参数/告警面）细化 | 下轮设计轮（政务首发设计轮） |
| T2 | overview §1 定位修订（主聚焦政务） | 政务首发评审一并处理（README §5.5 R-J） |
| T3 | MinerU 验收基线测试（HO-2） | 测试任务进行中（任务清单 #1~#4）；结论回填 OCR 报告 §6 |
| T4 | 平台端是否增设栈内服务观测故事（US-PLT-20 候选） | 下轮设计轮裁定（本轮不预设） |

## 4. 一致性自检

- 术语：全文用「插件/连接器/技能/工作空间/组织」标准词；「场景包」仅括注出现（README §5.5 防重开口径：故事与设计正文一律用「插件」）。
- 错误码：`CONNECTOR_ENDPOINT_UNREACHABLE` 全文档集两处（§5.5 登记+§3.15 判据），无第三处；`CONNECTOR_AUTHORIZATION_MISSING` 为既有码复用未改口径。
- 编号：US-CLI-77/78 自 client.md 序列 76 顺延无冲突；裁定编号 R-J~R-N 接续 §5.4；architecture.md/software-design.md 增补注记沿用「日期+轮次+落点」既有体例。
