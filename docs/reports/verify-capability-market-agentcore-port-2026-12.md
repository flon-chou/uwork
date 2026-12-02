# 能力市场 AgentCore 移植整改验收报告（2026-12）

> 类型：验收｜对象：uwork-console 平台能力市场＋uwork-server 能力管理域｜计划：[capability-market-agentcore-port-2026-12](../plans/capability-market-agentcore-port-2026-12.md)｜移植源：lthink/agentcore（源码级映射，非截图搬迁）

## 1 范围与终裁

- 布局对齐目标态：搜索/来源/状态筛选进 URL 命名空间键、技能 Tab 排序（latest/name）、卡片四段（需授权/制品ID/上传新版/下架）、2x2 新建弹窗、retired 文案「已下架」、能力类别侧栏。
- 分类字典全链路：V13 可维护字典表＋15 项种子＋appliesTo＋单选校验（存量豁免）＋维护页。
- 插件两阶段上传：staging 解析预览不落库→confirm 补录 publisher/分类→草稿；zip/目录（前端 JSZip）；同版本拒覆盖。
- 技能：Monaco 在线编辑器＋草稿工作区（V14）、zip/单 SKILL.md 导入、同步批次分类＋结果页「发布所选」（默认草稿，不搬 AC 同步即发布）。
- 连接器：MCP 表单/JSON 双模式注册、魔搭导入（EnvSchema 键名 chips 只读）、四卡分流（OpenAPI/SkillHub 导入禁用）、编辑连接＝声明随新版本制品落库＋分类 PUT info。
- 外部同步修复：SkillHub `/api/skills`＋`/api/v1/download`（302→CDN 跟随重定向、禁 https→http 降级）；魔搭技能 `/openapi/v1/skills`＋archive/zip/master；魔搭 MCP `PUT /api/v1/dolphin/mcpServers`（PascalCase）；SourceHttpClient 增 PUT。
- 保留铁律：Ed25519 签名 fail-closed、key_ref/客户端钥匙串零密钥值、icon_key 本地注册表、capability.json 唯一清单、版本不可变、三态状态机。

## 2 泳道与提交（合并序 L1→L2→L3→L4→L6→L5）

| 泳道 | 任务提交 | 合入 main |
|---|---|---|
| L1 上游契约 | f30cdf7/a886477/2306f5d/ed5889c/d96dcad | 329ae1d |
| L2 分类字典 | f4b5ef2/49b6c12/67fbdbc | 04c9d5e |
| L3 市场壳 | 4485e32/c9e7528 | 79aad85 |
| L4 插件/编辑信息 | 0881d24/0c0aa2f/7d04d01 | 7e5e0b4 |
| L6 连接器 | 695e939/1092d83/2c61d66/5deac61 | 22c66bb |
| L5 技能 | 13c4d15/4851f33/4687d91/ca681a0/388f70f/ada5f61 | bda6d6b |

前置登记：1d45a5f（计划）、5720eae（Task 0 设计回写）、02fcb8c（连接器导入 categories）。

## 3 门禁证据（控制方亲跑，真实退出码）

- 各泳道合入前：server 全量与 console tsc/全量逐泳道亲跑均 exit 0（L1 229 例、L2 294 例、L3 295 例、L4 254+299、L6 252+308、L5 280+320）。
- 合入后 main 终门：`make cloud-test` exit 0；`make console-check` exit 0（40 文件/320 例）。
- `make guardrails`：terms/dep-direction/kernel-budget 绿；**doc-links 红＝基线既有债**（历史报告引用的 assets 目录从未入库，HEAD 基线即红，与本战役无关，未修历史报告）。
- 真实上游联调（L1，免鉴权只读）：三条搜索 curl 均 200 且响应形状与映射一致；SkillHub 下载 302→CDN 实证后修复重定向策略；魔搭下载/召回、MCP 按 Publisher 召回实证符合预期。

## 4 留痕裁定与必要连带

- L2：routing 守卫断言随菜单新增重锚；ApiError 增已登记码常量。
- L4：ApiError 落 §3.17 已登记 STAGING_NOT_FOUND；CapabilityRepository 增 info/草稿版本删除三方法；application.yml multipart 200MB（未触 sources 段）；parse_result additive components。
- L6：控制器 categories 一行透传（登记契约最小接线）；CapabilityConnectorImportIT 假上游随 L1 dolphin 契约重锚；编辑连接语义裁定（无声明读写端点且禁新增→新版本制品重声明＋PUT info 分类）；resetHeaders 关即不提交认证声明。
- L5：CapabilityPackageBuilder 资源扩展重载（草稿多文件发布必需）；styleGuard token 化补丁 ada5f61。
- 编排：L6 首回合结束未提交 Task 21，控制方发接续消息收口（不重跑）；迟到旧回合回调核实后不动作。

## 5 移交清单（未跑/另期）

- **浏览器走查（待补）**：1440/1024×深/浅；三 Tab 筛选/URL/卡片/2x2 弹窗/下架确认；插件 zip＋目录两阶段；技能空白→编辑→保存→发布、zip/单 md 导入、同步→草稿→发布所选；连接器双模式/魔搭导入/四卡/编辑连接；分类侧栏与维护页 CRUD。需运营登录态，凭据输入边界保留人工或协调会话补做。
- 另期：OpenAPI 可点击导入（内核适配）、健康/探活/调试/算子管理、最热排序（安装上报）、插件/技能需授权标签（manifest credentialKeys 面）、AC 云端凭证保管/env 值/同步即发布/覆盖线上版本/plugin.json schema（铁律排除）。
- 既有债：doc-links 历史报告 assets 未入库（独立立项修复，不混入本战役）。

## 6 二轮 UI 重做与连接器发布收口（2026-12-02 追加）

**连接器同步「不能发布」根因与修复**：隔离库探针 `ConnectorPublishIT`（e209a3d）实证「手动 MCP 导入→draft 版本→同一发布端点→published」服务链全通；真根因＝界面发布入口缺失（同步结果页无「发布所选」、草稿卡片无「发布」按钮，唯一入口埋于抽屉版本表）。修复＝草稿卡片「发布」＋魔搭导入结果页「发布所选」（10c7797），合入 53235bf。

**UI 重做（参考 workdeck 只读取证＋用户细化规格终裁）**：
- L-C 客户端市场页：b2a8258（9fe5642/22d2e11）——渲染层 theme/tokens.css 增 market token 块（动作/选中/链接族别名接入既有主题机制，壁纸主题联动保留）＋recipes.css 市场配方；Capabilities.tsx 四列卡片网格；tsc＋882 例绿。
- L-A 管理端设计系统＋壳：7fd1e50（a6a7cd0/9a2f23e/06af38b/1c21a89）——theme/market.css 单源（--mk-* 浅/暗双声明＋recipe）＋components/market 六件＋StatusTag 胶囊；三 Tab 4 列网格（1280/900/640→3/2/1）卡片五段＋虚线新建卡；188px 分类 pill 侧栏；h32/r7 搜索＋凸起白丸分段工具栏；空/载/错态；tsc/325 例/build 绿、dev curl 200。
- L-B 弹窗与编辑页：b78aa0f（14d355f/95463e9/1dd34a0/1ef30c6）——目录/导入弹窗行结构（图标/chips/两行描述/「@来源 调用次数 详情」/分页/右下下一步）、SkillHub 可读名＋ID 小字、技能编辑页工具栏＋固定底栏＋分区表单、其余弹窗同 recipe；server downloads/call_count additive（已登记 a219449；SyncService/McpImportService 仅 DTO 构造实参连带，亲核 diff 确认）。
- 总验收：main `make cloud-test`/`make console-check`/`make client-check` 均 exit 0（console 40 文件/325 例）。

**二轮移交**：浏览器视觉走查待用户观感验收（管理端三 Tab/弹窗/编辑页＋客户端市场页，亮暗×壁纸主题）；健康/算子数/URL 无后端数据省略不虚构；一轮另期项不变。