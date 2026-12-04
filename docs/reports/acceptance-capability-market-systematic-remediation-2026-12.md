# 能力市场系统化整改验收报告（2026-12）

- 计划真源：[capability-market-systematic-remediation-2026-12.md](../plans/capability-market-systematic-remediation-2026-12.md)（D1–D11 已裁定，C1–C9 登记于 `42990a7`）
- 执行载体：Qoder 泳道会话＋worktree 双隔离，模型＝自定义 DeepSeek-V4.1-Flash-1017（byok:186ea26b-2325-4c35-b212-9f33675f27c6）；主会话 a69c7336 编排、逐泳道核 diff＋亲跑门禁后合入
- 验收日期：2026-12-04

## 1. 结论

**14/14 任务实施完毕并逐泳道验收通过，已全部合入 main（`3f47995`）。** T1-4/T1-5/T1-6 经集成支 `feat/market-integration-2026-12`（`25a34c2`，已同步 main 全部改动）过渡：装配轮按用户指令先行提交客户端四文件（`63ced6c`）后，主会话将集成支合入 main，四文件 additive 桥面冲突按「双方保留」解消，合并后门禁复验绿（§3）。

集成支全局门禁电池：除两项**基线红**（kernel-test 的 e2e/官方骨架/runtime/哨兵/附件面、doc-links 历史报告断链）外全绿；两项红均完成归因，与本役改动零交集（§4）。真机/浏览器走查按计划 §9 另期。

## 2. 任务验收表

| 任务 | 泳道提交 | 合入位置 | 验收要点（逐条对照计划通过） |
|---|---|---|---|
| T0-1 技能回入口 | M1 泳道 | main `129a929` | 卡片/抽屉「编辑」入口、published 无草稿落 revert 引导、retired 禁用说明、连接器抽屉「编辑连接」；D7 同步后不跳转 |
| T0-2 同步摘要修复 | M1 泳道 | main `129a929` | summary 取 frontmatter description；缺 description 首次入库拒（C5 复用码）逐条计入不中断整批；refresh 不覆盖运营字段 |
| T0-3 发布闸 description | M1 泳道 | main `129a929` | 发布必填 description（C4 与官方 LocalSkillLoader 同判据）；空白创建模板含非空占位；补齐后可重试 |
| T1-1 内容读端点 | `139fa14` | main `f3d3177` | C1/C2 双端点、固定入口文件（D3 无 path）、256KB 截断、消费面仅 published、错误码复用、零凭证/路径泄露 |
| T1-2 清单 summary 组包 | `51d4008`/`3603801` | main `c8c7c80` | C3 构建器空白不写键；四调用点（publish/首次同步/refresh 沿用 DB/MCP 真实描述）；插件 zip 透传字节不变断言 |
| T1-3 抽屉内容预览 | `5db4013`/`01f5242` | main `8890ed2` | MarketMarkdown 自编辑器纯抽取（行为不变）；三类内容区、版本切换、空态/重试/截断、连接器零凭证值、D2 无 changelog 列 |
| T1-4 已安装视图字段 | `d6e1e37` | 集成支 `39ea846` | C8 display_name/summary；清单与安装记录互校；技能 frontmatter 回退；读盘失败不阻断列表；既有断言不回归 |
| T1-5 已安装详情重做 | `964e6ff`/`b4f7f86` | 集成支 `39ea846` | C7 本地详情端点＋C9 桥；D11 分层合并（市场云端覆盖/custom 本地/不可达回退）；技能全文＋截断提示；凭证仅配置态零值 |
| T1-6 市场详情预览 | `f9c28ae`/`bef644e`/`d368b9f` | 集成支 `4349817` | C2 桥补登先行；版本切换（退役回退最新）、空态不发请求、截断提示、连接器/插件结构化零凭证值 |
| T2-1 Markdown 成熟渲染 | M5 泳道 | main `6f3a2cd` | react-markdown＋remark-gfm；表格/嵌套/任务列表/图片；frontmatter 元信息卡分离；原文 HTML 按文本不注入 |
| T2-2 编辑器单工作面 | M5 泳道 | main `6f3a2cd` | 单一描边容器＋内部分隔；返回入口与状态位全页唯一；1280/1440 不错位；保存/revert/发布不回归 |
| T3-1 MCP 注册描述 | `865accc`/`f150a9a` | main `0e2514e` | C6 可选描述（maxLength 1000）；D8 空白→null、硬编码占位删除（含 Modelscope 共享构造点）；注册校验不回归 |
| T3-2 插件上传预填 | `5133fe7`/`c9c091d` | main `bbd0ab1` | 暂存回传 default_summary；预填顺序＝既有回显→清单默认→空，可改；确认仅写 DB、制品透传（D11）；null/空串语义保留 |
| T3-3 六弹窗去卡中卡 | `2278ac1`/`d886573` | main `12d4862` | sectionCard 全删、组标题＋间距；外壳/底栏不动；亮暗对比度静态核算 5.3:1/5.9:1（>AA）；行为不变 |

## 3. 门禁汇总

逐泳道合入前均由主会话亲跑复核（真实退出码）：server 全量 mvn、console tsc/test/build、client tsc/vitest、kernel 本域 pytest＋lint、护栏四项；红先归因再合入。

**集成支 `25a34c2` 全局电池（14 任务齐聚后）**：

| 门 | 退出码 | 说明 |
|---|---|---|
| paths-check | 0 | |
| terms（GUARDRAIL-06） | 0 | |
| doc-links（GUARDRAIL-12） | 1 | **基线红**：92 处断链全为历史报告缺资产与装配轮未跟踪报告链接，本役 docs 改动仅 T1-6 桥补登（无新断链） |
| dep-direction（GUARDRAIL-14） | 0 | |
| kernel-budget（GUARDRAIL-16） | 0 | 单文件最大 400/400 |
| client-retirement | 0 | |
| kernel-lint | 0 | ruff＋mypy strict 86 文件 |
| kernel-test | 2 | **基线红**：747 过 / 16 败＋5 错，归因见 §4；本役内核面（installer/installed_meta/custom_capability）47/47 绿 |
| client-check | 0 | tsc＋vitest 128 文件 / 963 例 |
| console-check | 0 | tsc＋vitest 48 文件 / 390 例（跨泳道组合后全绿） |
| console build | 0 | chunk 警告为既有基线 |
| cloud-test | 0 | mvn 全量 389 例（surefire 计数，泳道日志） |

`make check` 因 doc-links 基线红会在首项中止，故按等价电池逐项跑全（上表），口径与 Makefile 真源一致。

**合并后复验（main `3f47995`，装配战役未提交改动在位的组合态）**：tsc **0**；vitest **129 文件 / 978 例全绿**；内核本域 pytest **47/47**；kernel-lint（ruff＋mypy strict **91 文件**）**0**。四文件冲突解消经逐 hunk 目检＋门禁证实。

## 4. 基线红归因（非本役回归）

**kernel-test（16 败＋5 错）**：失败全集＝`test_e2e_chat_redesign`×11、`test_official_skeleton`×1、`test_official_stream_frames`×1、`test_round_recovery`×1、`test_runtime_auth`×2、`test_attachment_output_calibration` 夹具错×1、`test_sentinel` 夹具错×4。根因：本机 `~/.uwork-dev` 账号库 `business_space` 缺 color/icon 触发 `LocalSchemaError`（db.py:31，夹具在构造 app 前抛出）＋e2e 外部服务依赖缺失。与本役 diff 零交集（失败清单 grep installer/installed_meta/custom_capability/capability 命中 0）；M3 泳道与附件战役独立记录同批基线红。

**doc-links（92 断链）**：全部位于 `docs/reports/` 历史报告缺图资产与 `docs/design/software-design.md` 指向装配轮未跟踪报告的链接；本役零历史报告改动，按纪律不修。

**偶发 flaky 归因留痕**：console `routing.test.tsx`（系统设置路由）在满并发下超时偶发——T3-2 泳道建基线对照 worktree 实测基线自身 5021ms 贴 5s waitFor 上限，单跑 32/32 绿、全量重跑绿；T3-3 泳道同款。判定为负载型边界用例，非回归。

## 5. 裁定与留痕（计划空洞/执行偏差）

1. **queries 顺序**：T1-5 与 T1-6 共享 `queries/capabilities.ts`，按计划「M3 与 M4」顺序裁定 M3 先、T1-6 后。
2. **T1-6 桥面登记空洞**：C9 仅登记 detail 桥，versionContent 桥未登记——按 C9 最接近模式扩展，T1-6 首提交 `f9c28ae` 先登记（§3.17 C2 行尾注＋§3.18 桥段）再实现。
3. **集成支模式**：M3/T1-6 触及装配战役在主树未提交的客户端四文件，直接合 main 会被拒——走 `feat/market-integration-2026-12`，main 合入待装配轮提交。
4. **所有权交接**：原编排会话 39babc5d 完成计划入库（`ee9d247`）与 C1–C9 登记（`42990a7`）后，经用户澄清实施归主会话；其误派的 M3/T1-3 会话停稳，未提交 partial 由接续泳道逐 hunk 审查后保留/修正（T1-4 partial 原样保留；T1-3 partial 修正末尾换行与 styleGuard 裸数字）。M1/M5 合入产物（`129a929`/`6f3a2cd`）门禁绿，保留不回滚。
5. **T1-2 内核条件项**：`installer_guard.CapabilityManifest` 无需扩字段——M3 读取走 installed_meta 原始 JSON 路径，安装校验本就容忍未知字段（泳道核实留痕）。
6. **T3-2 null 语义**：确认时新能力未补录摘要回落清单默认值；既有能力「null＝沿用、空串＝清除」不变。

## 6. 遗留与待办

| 项 | 归属 | 状态 |
|---|---|---|
| 集成支合入 main（T1-4/T1-5/T1-6＋T1-6 桥登记） | 本役 | **已完成**（`3f47995`）：装配轮 `63ced6c` 提交四文件后合入，冲突双方保留解消，合并后门禁绿 |
| 真机/浏览器走查（两端详情、编辑器亮暗、弹窗视觉） | 本役 | 计划 §9 另期；本轮以组件测试＋token 静态核算替代 |
| 存量 `summary='---'` 清理 | 用户 | D10 裁定用户自行清理，判定口径见计划 §6 |
| E 面凭证、v3 迁移备份授权 | 装配战役 | 非本役范围，未触碰 |

**跨战役留痕**：装配轮 `63ced6c` 单独检出不可构建（依赖其未提交的 `main/chat-monitor-projection.ts`、`shared/chat-capabilities.ts`，据其回报）；本役合入在装配完整改动在位的主树执行，组合态门禁绿。装配其余改动归其后续批次，非本役范围。

## 7. 证据索引

- 泳道分支（已合入者保留）：`feat/market-t11/t31/t12/t33/t13/t32-2026-12`、`feat/market-m3-2026-12`、`feat/market-t16-2026-12`、集成支 `feat/market-integration-2026-12`
- 合入链：main `bb99394`（验收报告）← 装配轮 `63ced6c`（四文件）← 集成支合入 `3f47995`（T1-4/T1-5/T1-6）
- 新增测试：`CapabilityContentServiceTest`/`CapabilityContentEndpointTest`、`CapabilityPackageBuilderTest`、`McpImportServiceTest`（T3-1 三例）、`PluginUploadServiceTest`（透传＋预填）、`PluginUploadModal.test.tsx`、`CapabilityFlows.test.tsx`（T1-3 六例）、`test_installed_meta.py`、`CapabilitiesDetail.test.tsx`、`CapabilitiesVersionContent.test.tsx`（六例）、`SkillEditorPage.test.tsx`（M5 扩）
- 门禁日志（临时目录，非长期真源）：/tmp/final-ktest.log、/tmp/final-doclinks.log、/tmp/final-client.log、/tmp/final-console.log、/tmp/final-cloud.log、/tmp/t32-*、/tmp/t33-*、/tmp/t13-*、/tmp/m3-*