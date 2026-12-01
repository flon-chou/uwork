# 验证报告：能力市场与第三方导入整改（剩余任务无人值守轮）

- 日期：2026-12-01
- 执行形态：单代理无人值守轮（ZCode 闲时），计划文件为唯一真源：[capability-market-redesign-2026-11](../plans/capability-market-redesign-2026-11.md)
- worktree：`/Users/flonchou/Code/GitCode/uwork-capability-redesign-2026-11`，分支 `feat/capability-redesign-2026-11`（基于 main `aa0a651`）
- 范围：T0、T1～T6、T10、T11（T7～T9 已由 1bcb76d 合入 main，本轮只复核不重做）；禁止修改 `uwork-client/**`（全轮零改动）

## 1. 提交清单（按任务）

| 任务 | 提交 | 内容 |
|---|---|---|
| T0 | 73e7ed0 | 迁移号 V10→V12（software-design §2.7.1、console-ui §12）＋计划副本实施前审核 |
| T1 | 1cba7da | V12__capability_external_source.sql、CapabilityImportRequestDO/Repository、CapabilityDO 六来源字段 |
| T2 | 3c375d6 | ArtifactScanner 重写为 capability.json 唯一根清单＋类型入口＋plugin.json 组件校验；Admin/Market 控制器 capability_json/source_*；ApiError 增 §3.17 九码；控制台类型与文案 |
| T3 | a6facb0 | CanonicalJson（键排序/数组保序/UTF-8 无空白＋Hutool sha256）＋幂等请求服务（重放/409 冲突/409 处理中/partial 声明） |
| T4 | 6ad50b0 | SkillHub/魔搭技能网关＋SourceHttpClient（超时分级/100MB 上限/脱敏）＋门面＋application.yml 来源配置 |
| T5 | e2486ca | CapabilityPackageBuilder、CapabilitySyncService（逐项事务/幂等/DUPLICATE 映射/1.0.0 回退）、外部技能端点、uploadBytes 统一入口 |
| T6 | fdd4ea5 | ModelScopeMcpGateway、McpImportService（仅 stdio/key_ref/零密钥）、连接器导入 4 端点 |
| T7～T9 | 950e64d | 只复核留痕（96 用例全绿，零代码改动） |
| T10 | dd9cf30 | 控制台：Tab 图标、卡片图标回退、新建方式分流 chooser、ExternalMarketModal（多选/禁选原因/行内预览/逐项结果/Idempotency-Key）、详情来源 Tag |
| T11 | 本次 | CapabilityPackageContractIT（三类包上传→发布→下载 E2E）＋验收报告＋docs/README＋计划收口 |

## 2. 门禁与测试证据（真实退出码）

| 门禁 | 退出码 | 证据 |
|---|---|---|
| `make terms` | 0 | GUARDRAIL-06 禁用词零命中 |
| `make guardrails` | 2（仅 doc-links 子门红） | GUARDRAIL-06 通过；doc-links 红为既有基线，归因见 §3 |
| `make console-check` | 0 | typecheck 0 错；vitest 36 文件 294 用例全绿 |
| `make cloud-test` | 0 | surefire XML 汇总 246 用例，failures=0 errors=0（默认不含 it 组） |
| `(cd uwork-console && pnpm build)` | 0 | vite 构建成功 |
| `git diff --check` | 0 | 无空白错误 |

能力域定向测试（另跑，surefire XML 为证，共 29 用例 0 失败）：

| 测试 | 用例数 | 覆盖 |
|---|---|---|
| ArtifactScannerTest（单测） | 9 | capability.json 契约、入口文件、icon_key 白名单、source 校验、插件组件声明、zip 炸弹/深路径/符号链接/损坏目录、受限子进程内存 |
| CapabilitySchemaIT | 2 | V12 六来源列、来源/名称唯一键、幂等请求表结构与状态机 |
| CapabilityAdminIT | 7 | 上架全链/解析三分类/版本不可变/并发发布/下架保留/回滚/鉴权（capability_json＋source_* 断言） |
| CapabilityMarketIT | 5 | 市场可见性/下载签名/Ed25519 签名确定性 |
| CapabilitySkillSyncIT | 7 | 搜索 icon_key、同步落 draft、来源/许可可见、同来源重复拒绝、幂等重放、部分失败不中断、1.0.0 回退、非法版本拒绝 |
| CapabilityConnectorImportIT | 7 | hosted-only 禁选、EnvSchema 白名单、key_ref 格式（uwork:connector:{id}:{KEY}）、包内零密钥明文、审计零 env 值、来源/名称重复、逐项结果、手动 stdio/http 两分支 |
| CapabilityPackageContractIT | 1 | 三类能力包上传→发布→市场下载：字节逐位一致、sha256/签名一致、根清单唯一 capability.json、无 manifest.json |
| SkillMarketGatewayTest（单测） | 6 | 本地 HttpServer 假上游：分页参数、@ owner、非 2xx/缺数组/超限/坏 JSON 脱敏、未知 source/路径穿越拒绝 |
| CapabilityImportIdempotencyServiceTest（单测） | 4 | 同 key 同哈希重放、不同哈希 409、处理中 409、failed/partial 落库 |
| 控制台 capability 组件测试 | 28 | 图标回退、Tab 图标、chooser 按 kind 分流、OpenAPI 禁用、多选/禁选原因/行内预览/逐项结果/Idempotency-Key 头/手动 MCP 零凭证值 |

## 3. 既有基线红归因（非本次引入）

`make guardrails` 中 doc-links 退出 1，对照 main 基线逐条 diff：

- 64 条既有断链中 62 条完全一致（均为 `docs/reports/*.md → assets/` 历史附件断链）。
- 其余 2 条（`verify-client-ui-systematic-remediation-2026-11.md → electron-chat-smoke.json/png`）的资产文件实际存在于主树但是 **untracked**（`?? docs/reports/assets/client-ui-systematic-remediation-2026-11/`），worktree 检出不含未跟踪文件所致的伪红。
- 本轮对 `docs/reports/` **零改动**（`git diff --name-only main -- docs/reports/` 为空）；未改阈值绕过。

## 4. 未执行项（如实登记，不得视为通过）

- **真实运营账号登录与浏览器交互走查**：未执行（无人值守无凭证/无真机）。只做组件级（vitest 294 用例）、静态级（typecheck）与构建级（vite build）核对；1440/1024/375 视口与深浅色的目检移交人工。
- **真实外部服务联调**：未执行（SkillHub/魔搭均为本地 `com.sun.net.httpserver` 假上游）；上游响应契约以网关注释登记，真实上游字段名以部署联调为准。
- **客户端安装/授权/调用**：未执行，移交后续独立计划。连接器导入成功仅表示草稿与 key_ref 已生成，**不宣称客户端可用**；客户端钥匙串桥、safeStorage 凭证仓库、授权 IPC 与内核注入均不在本轮范围。

## 5. 环境与残余风险

- 数据库：本地测试库 `uwork_cloud_it`（Flyway 迁移链重放，V12 已随 IT 应用验证）；未运行 `make cloud-db-reset`、未清库、未改已应用迁移。
- T7～T9 复核结论：1bcb76d 交付全部在 main 且 96 用例全绿，无缺口。
- 网关上游契约（SkillHub `/v1/skills`、魔搭 `/skills`、`/mcps`）为部署侧固定约定，真实上游可用后如字段有出入，仅需调网关映射层，控制器/服务/幂等链路不受影响。
- MCP 来源 `external_id` 统一 `mcp/` 前缀（与技能 `owner/name` 命名空间隔离）；手动 MCP 注册 `source_type='mcp'` 且 `external_id` 为 NULL（capability.json 不写 source 节，扫描要求 source.type/external_id 非空）。
- OpenAPI 连接器保持禁用态（内核仅支持 MCP stdio/http），chooser 中不可点击并说明原因。

## 6. 后续人工步骤

1. 浏览器走查：运营令牌登录 → 能力市场三 Tab 图标/新建分流/第三方目录（SkillHub、魔搭技能、魔搭 MCP、手动 MCP）/详情来源 Tag/上传文案；1440/1024/375 × 深/浅。
2. 部署配置：`UWORK_SKILLHUB_BASE_URL`、`UWORK_MODELSCOPE_BASE_URL`、`UWORK_MODELSCOPE_ARCHIVE_BASE_URL` 按真实上游注入并与网关契约核对。
3. 客户端接线独立计划：技能/插件/连接器安装、钥匙串授权（key_ref 轮换/撤销）、内核注入与端侧市场展示。
