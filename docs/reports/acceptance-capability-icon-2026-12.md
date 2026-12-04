# 能力市场图标整改 · 独立验收报告

- 验收日期：2026-12-04
- 验收角色：测试验收（独立验证，只取证不修改）
- 仓库根：`/Users/flonchou/Code/GitCode/uwork`
- 被验基线：`main @ f428fd1`（`docs(market): 收口能力市场最终验收报告`）+ 工作树未提交实施改动
  - 工作树改动：46 个已跟踪文件修改（+1633 / −539）+ 6 个未跟踪新增（`ExternalIconService.java`、`V16__capability_external_icon.sql`、两端 `CapabilityDefaultIcon.tsx`、客户端 `capability-icons/` 四个 SVG、`research-capability-icon-2026-12.md`）
- 需求基线：`docs/reports/research-capability-icon-2026-12.md` §4 验收判据 + 5 条用户裁定
- 证据目录：`docs/test-evidence/capability-icon-2026-12/`（本报告内截图路径均相对本文件）

---

## 最新总结论（第三轮复验后，2026-12-04）

> 本报告共三轮，**前两轮结论保留原文**（第 0 章为第一轮、R2-* 为第二轮）。以下为最新总结论，详见 [第三轮复验](#第三轮复验2026-12-04--图标砖两态--o-2-暗色前景)。

**图标整改功能面：通过。** 门禁面：1 项新增失败、1 项阻塞未验。

| 面 | 结论 | 关键理由 |
| --- | --- | --- |
| 图标砖两态（管理端） | **通过** | 目录行 / 能力卡 / 详情抽屉 / 选择器触发器 / 编辑信息预览 5 入口同口径；资产态 36×36 直渲、透明底、半径 0、无内边距、不裁切；默认态保留软底砖 |
| O-2 暗色默认砖前景 | **通过（O-2 关闭）** | 卡片 / 详情 / 目录三处实测 `rgb(230,233,239)`；`rgb(29,70,144)` 零命中；资产图标不受影响 |
| 客户端两态 | **通过（代码级 + 资产级）**；真机未验 | `--asset` 透明底零圆角覆盖 36px/44px；默认态软底保留；F1 暗色遮罩规则完好；我的能力页行图标直渲 |
| 回归抽查 | **通过** | ＋ 框 / 512KB 文案 / 超限报错 / 替换删除 / 取消零孤儿 / 保存时注册 / `refreshed`+`unchanged` / 搜索无远程 URL，共 9 项 |
| 门禁 `console-check` | **通过** | 真实退出码 0（47 文件 / 368 用例） |
| 门禁 `terms` / `dep-direction` / `client-retirement` | **通过** | 真实退出码均为 0 |
| 门禁 `cloud-test` | **通过（引用第二轮）** | `find uwork-server/src -newermt "2026-12-04 15:21:55"` 无命中，服务端本轮零改动 |
| 门禁 `kernel-budget` | **失败（本轮新增）** | 真实退出码 2：`GUARDRAIL-16 失败：单文件超 400：app.py(412)`；归因并行会话在途改动，与图标交付无关 |
| 门禁 `guardrails` | **失败（历史归因）** | 真实退出码 2：7 个历史报告 doc-links 失效，与第二轮清单一致，本报告不在其中 |
| 门禁 `client-check` | **未验（阻塞）** | 并行会话在复验期间持续写入客户端前端（15:43:36 / 15:44:05），目标构建不稳定 |

维持未验项 5 项：客户端真机、`client-check`、OpenAPI 真实数据渲染、存量回填、超时/队列打满。

---

## 0. 结论与范围

### 0.1 总结论

**不通过（不予收口）。** 存在 2 项必修缺陷、1 项范围缺口、3 项未验项。

| 判据 | 结论 | 关键理由 |
| --- | --- | --- |
| 判据 1 目录搜索取图登记为本地资产 | **失败** | 缺陷 1（上游图标被本地限额静默丢弃）+ 缺陷 2（同 slug 多条目图标串号，且违反「上游无图须回退类型默认」） |
| 判据 2 重复同步不再被拒 | 通过 | 逐项结果可见；运营改名字段不被覆盖；已导入条目可重选 |
| 判据 3 四类默认图标 | 通过（1 项未验） | 两端同源同图；`openapi`/`mcp` 区分正确；无能力型 AntD 图标残留；「与用户提供的四个 SVG 逐字一致」未验 |
| 判据 4 上传/编辑交互 | 通过（1 项范围缺口） | 6 类表单全部覆盖；零孤儿资产；**「上传新版本」向导无图标入口**（范围待裁定） |
| 判据 5 OpenAPI 入口禁用 / 无 streamable_http·sse / 无 Base64 入业务表 | 通过 | 三项全部核实 |
| 门禁（任务 A） | **失败（1 项）** | `make guardrails` 真实退出码 2（doc-links）；已独立归因为历史遗留，非本轮引入 |
| 客户端真机（任务 C） | **未验** | Electron preload 缺失 + `osascript` 辅助访问被拒，仅完成代码级验证 |
| 存量数据（任务 D） | 通过（以新导入+重复同步覆盖） | dev 库本轮前 `business_capability` 为 0 行，无存量可回填 |

### 0.2 环境

| 项 | 值 |
| --- | --- |
| 服务端 | `uwork-server` dev profile，端口 **8081**（PID 78743），`spring-boot:run` |
| 数据库 | docker `mysql-local` / 库 `uwork`（dev），Flyway 已到 **V16**（`capability external icon`） |
| 管理端 | `uwork-console` Vite dev，端口 **5181**（PID 79080），`/api` 代理至 8081 |
| 客户端 | `uwork-client/frontend` electron-vite dev，端口 **5173**（PID 46975）；Electron 应用运行中（PID 46986） |
| 浏览器 | chrome-devtools MCP（按任务要求，未使用 ComputerUse） |
| 运营凭证 | `super@uwork.io` / `UWork@2026`（账号 `ops000000001`），来源 `docs/design/software-design.md:2879` |
| 主题 | 浅色为主；暗色仅用于取证 |

### 0.3 验收范围与授权边界

- 只验证与取证：未修改任何业务代码、未提交、未 push、未 `checkout`/`reset`。
- 未执行 `make cloud-db-reset`，未重建/删除任何数据库。
- 未新增前端页面级测试。
- 发现的问题只报告，不自行修复。

---

## 1. 任务 A：门禁复核

### 1.1 真实退出码

| 门禁 | 命令 | 真实退出码 | 关键输出 | 结论 |
| --- | --- | --- | --- | --- |
| 管理端 | `make console-check` | **0** | `Test Files 47 passed (47)` / `Tests 366 passed (366)` / `Duration 220.43s` | 通过 |
| 客户端 | `make client-check` | **0** | `Test Files 126 passed (126)` / `Tests 949 passed (949)` / `Duration 91.27s` | 通过 |
| 服务端 | `make cloud-test` | **0** | surefire XML 聚合：`files 58 / tests 394 / failures 0 / errors 0 / skipped 0` | 通过 |
| 护栏 | `make guardrails` | **2** | `make: *** [doc-links] Error 1` | **失败** |

退出码取自各门禁日志末尾显式打印的 `EXIT=n`（`/tmp/gate-console.log`、`/tmp/gate-client.log`、`/tmp/gate-cloud.log`、`/tmp/gate-guardrails.log`），非管道推断。

### 1.2 `make guardrails` 失败的独立归因

`make guardrails` 目标串为 `terms doc-links dep-direction kernel-budget client-retirement`，make 在首个失败目标处中止，故本次只跑到 `terms`（通过）与 `doc-links`（失败）。剩余三项单独执行：

| 护栏 | 命令 | 退出码 | 输出 |
| --- | --- | --- | --- |
| 依赖方向 | `python3 scripts/guardrails/dep-direction.py` | **0** | `GUARDRAIL-14 通过：依赖方向与官方边界无违规` |
| 内核预算 | `python3 scripts/guardrails/kernel_budget.py` | **0** | `GUARDRAIL-16 通过：产品层 20087（总量不设限），单文件最大 400/400` |
| 客户端退役 | `node scripts/client-retirement-check.mjs` | **0** | `客户端零双轨门通过：生产源码旧引用为零，购买与路由入口唯一` |

`doc-links`（GUARDRAIL-12）报红的 7 个报告文件：

```
docs/reports/audit-client-ui-2026-11.md
docs/reports/audit-foundation-quality-2026-11.md
docs/reports/verify-capability-market-enhancement-2026-12.md
docs/reports/verify-client-console-systematic-remediation-2026-11.md
docs/reports/verify-client-ui-systematic-remediation-2026-11.md
docs/reports/verify-client-workspace-settings-center-2026-11.md
docs/reports/verify-foundation-remediation-2026-11.md
```

**归因结论：历史遗留，非本轮引入。** 这 7 个文件均不在本轮工作树改动清单内（`git status --porcelain` 的 46 个 ` M` 条目中无任何 `docs/reports/verify-*` 或 `audit-client-ui-2026-11.md`、`audit-foundation-quality-2026-11.md`），其引用的 `docs/reports/assets/**` 截图在本轮前后均未被触碰。

**对本次验收的影响：** 不影响图标整改的功能判据，但 `make guardrails` 作为整体门禁为红，**不能作为「全量门绿」交付**。

---

## 2. 判据 1：目录搜索取图登记为本地资产

> 判据原文要点：目录搜索时取回上游图标并登记为本地资产（同 source+external_id 复用）；API 响应不得出现远程图标 URL；上游无图 / 取图失败回退类型默认。

### 1.1 API 响应不含远程图标 URL — **通过**

- **Given** 服务端搜索接口已接入图标解析
- **When** 以运营身份调用三个搜索端点并检查响应字段
- **Then** 每条记录只含 `icon_key`，不含任何 URL 型图标字段

证据：

1. 代码面（结构性保证）：
   - `uwork-server/.../dto/CapabilityExternalDtos.java:30` — `ExternalSkillItem` 的 `icon_url` 标注 `@JsonIgnore`
   - 同文件 `:72` — `ExternalMcpItem` 的 `icon_url` 同样 `@JsonIgnore`
   - 类注释 `:18` 明确「icon_url 为上游图标地址的内部传递字段……绝不出现在 API 响应中」
2. 实测（浏览器内带运营令牌请求）：
   - `GET /api/v1/admin/capabilities/external/skills/search?source=skillhub&keyword=dev-expert&page=1` → HTTP 200，`total=25`、`items=20`；逐条字段扫描 `Object.keys(it).filter(k => /url|icon|logo/i.test(k))` 全部只返回 `["icon_key"]`
   - ModelScope 技能（20 条）、ModelScope MCP（29 条）同样无 URL 型图标字段

### 1.2 上游无图 → 回退类型默认 — **通过**

- **Given** 上游条目 `iconUrl` 为空
- **When** 搜索该条目
- **Then** `icon_key` 为 `null`，前端渲染类型默认图标，不出现破图

证据（实测，同一次 `keyword=dev-expert` 响应）：

| external_id | 上游 `iconUrl` | 我方 `icon_key` |
| --- | --- | --- |
| `dev-expert-zh-1786924231758` | `None` | `null` |
| `satloot-game-dev-expert-team` | `None` | `null` |

上游原文（`curl "https://api.skillhub.cn/api/skills?page=1&order=desc&sortBy=score&size=20&keyword=dev-expert"`）确认两者 `iconUrl` 确为空，非取图失败。截图 `../test-evidence/capability-icon-2026-12/18-modelscope-skill-catalog-icons.png`。

### 1.3 上游有图 → 登记本地资产并渲染 — **部分通过（受缺陷 1、2 影响）**

正向证据（可正常工作的部分）：

- `business_capability_icon` 现有 **82** 行，`origin` 取值 `sync,upload`，最大 `byte_size = 458959`，全部为本地资产（`asset_relpath` 形如 `icons/icon-xxxx.png`）。
- `business_capability_external_icon` 现有 **73** 行映射（`source_type` + `external_id` → `icon_key`）。
- 管理端目录列表实测渲染出本地资产图标：截图 `../test-evidence/capability-icon-2026-12/02-skillhub-catalog-icons.png`、`../test-evidence/capability-icon-2026-12/17-modelscope-mcp-catalog-icons.png`、`../test-evidence/capability-icon-2026-12/18-modelscope-skill-catalog-icons.png`。

**但该判据整体判为失败**，原因见下述两项缺陷。

---

### 缺陷 1（判据 1 · 必修）：上游合法图标被本地限额静默丢弃

**现象**：上游返回 HTTP 200 的合法图片，因超出本地资产限额被拒，条目 `icon_key` 为 `null`，前端静默回退类型默认；失败仅记 `LOG.debug`，运营侧完全不可见。

**根因链**：

1. `CapabilityIconService` 的限额 `MAX_ICON_BYTES = 512 * 1024`、`MAX_RASTER_DIMENSION = 1024` 原样套用到搜索期上游同步。
2. `ExternalIconService.resolveOne`（`uwork-server/src/main/java/com/uwork/server/catalog/service/ExternalIconService.java:169-186`）捕获 `RuntimeException` 后返回 `null`，日志为
   `LOG.debug("搜索图标解析失败（回退类型默认）：source={}, externalId={}, 原因={}")`（`:182`）。
3. `uwork-server/src/main/resources/application*.yml` 未配置 `logging` 级别，Spring Boot 默认根级别为 `INFO` → 该 `debug` 行在默认运行态不输出。同文件另两处失败路径（`:153` 队列已满、`:163` 批量超时）同样是 `LOG.debug`。

**实测取证（本轮现场复现）**：

| 上游条目 | 上游图标 | 实测体积 / 尺寸 | 我方 `icon_key` |
| --- | --- | --- | --- |
| SkillHub `dev-expert-plus`（user_204ca019） | `…/uploads/783024/88c5d3ad14494ddeb75a5fc328dbe22c.png` | HTTP 200，`image/png`，**1151701 B**，1024×1024 | `null` |
| SkillHub `skill-dev-expert`（user_87092045） | `…/uploads/813122/24f86b625f4a4308991aaeb86b5bce90.png` | HTTP 200，`image/png`，**661762 B**，1024×1024 | `null` |

两条的尺寸（1024×1024）均在 `MAX_RASTER_DIMENSION` 内，仅字节数超 `MAX_ICON_BYTES`，属纯体积拦截。

前序取证中另确认的同类实例（同一根因）：

- SkillHub `dev-god` — 1024774 B，PNG 1024×1024
- ModelScope `modelscope/modelscope-studio` — 3968760 B，PNG 2048×2048
- ModelScope MCP `yorklu/AI_Go_Hotel_MCP` — 1840582 B，PNG 1095×1095
- ModelScope MCP `TianYanCha/tyc-mcp` — 221452 B，JPEG 1424×1424
- ModelScope MCP `Launini/ChatPPT-MCP` — 95757 B，PNG 1400×1400

**判据对照**：判据 1 允许「取图失败」回退类型默认，故本项**字面不违规**；但它使判据 1 的主目的（上游有图即登记本地资产）在大体积图标这一常见情形下失效，且 DEBUG-only 日志使运营无法察觉，属于**实质不达标**。

**用户影响**：运营在目录中看到大量「有上游图标却显示类型默认图标」的条目，且无任何提示或日志线索，误判为上游无图。

**是否阻断验收**：**是**（与缺陷 2 合并构成判据 1 失败）。

---

### 缺陷 2（判据 1 · 主要缺陷）：同 slug 多条目图标串号

**现象**：上游同一 `slug` 下存在多个不同发布者的条目时，我方把它们的图标全部映射为同一枚 `icon_key`，导致：① 有各自图标的条目显示成别人的图标；② **上游本就无图的条目显示成别人的图标，而非按判据 1 回退类型默认**。

**根因链**：

1. 我方能力身份与图标映射均以 `external_id` 为键，而 SkillHub 的 `external_id` 取的是 **slug**（`SkillHubGateway`），slug 在上游**不唯一**。
2. `business_capability_external_icon` 主键为（`source_type`, `external_id`），同 slug 只能存一行。
3. `ExternalIconService.resolveForSearch` 返回 `Map<String, String>`（`externalId → iconKey`），并发写入 `ConcurrentHashMap`，同 slug 的多个候选**互相覆盖（last-writer-wins）**；`SkillHubGateway.iconUrl(externalId)` 又只取 slug 精确匹配的**第一条**。
4. 响应装配处 `CapabilitySyncService.java:110` 用 `iconKeys.getOrDefault(item.external_id(), item.icon_key())` 按 `external_id` 回填 → **同 slug 的所有行拿到同一个 `icon_key`**。

**上游真值（本轮现场取证）**：`curl "https://api.skillhub.cn/api/skills?page=1&order=desc&sortBy=score&size=20&keyword=dev-expert"`（`total=25`）

| slug | 版本 | ownerName | 上游 `iconUrl` 文件 |
| --- | --- | --- | --- |
| `dev-expert` | 2.3.3 | `user_741dc82b` | `c5e5faab-b8e1-489d-a489-8b56ffc52c07.png` |
| `dev-expert` | 2.2.0 | `user_814dbe54` | **None** |
| `dev-expert` | 2.2.10 | `user_613b33ea` | `a00e31c7-8d6a-4e65-84fc-16a177f95674.png` |
| `dev-expert` | 2.2.4 | `user_28275a78` | `a4e49550-e527-4406-b761-c4f2e607b757.png` |
| `dev-expert-pro` | 1.1.0 | `user_47d655f0` | `0c9b068f-f22e-44e2-96fe-d2b6f5b43b07.png` |
| `dev-expert-pro` | 1.1.0 | `user_814dbe54` | **None** |
| `dev-expert-pro` | 1.1.2 | `user_28275a78` | **None** |
| `dev-expert-pro` | 1.1.0 | `user_e6857b8c` | `a00e31c7-8d6a-4e65-84fc-16a177f95674.png` |

上游提供 `namespace.canonicalName`（如 `@indiv-ebandao/dev-expert`、`@user_814dbe54/dev-expert`）作为真正唯一的身份，我方未使用。

**我方响应（实测，同一次请求）**：

```json
{"ext":"dev-expert",     "publisher":"user_741dc82b","ver":"2.3.3", "icon_key":"icon-jaxytunhcf2u"}
{"ext":"dev-expert",     "publisher":"user_814dbe54","ver":"2.2.0", "icon_key":"icon-jaxytunhcf2u"}
{"ext":"dev-expert",     "publisher":"user_613b33ea","ver":"2.2.10","icon_key":"icon-jaxytunhcf2u"}
{"ext":"dev-expert",     "publisher":"user_28275a78","ver":"2.2.4", "icon_key":"icon-jaxytunhcf2u"}
{"ext":"dev-expert-pro", "publisher":"user_47d655f0","ver":"1.1.0", "icon_key":"icon-hluugqarrfta"}
{"ext":"dev-expert-pro", "publisher":"user_814dbe54","ver":"1.1.0", "icon_key":"icon-hluugqarrfta"}
{"ext":"dev-expert-pro", "publisher":"user_28275a78","ver":"1.1.2", "icon_key":"icon-hluugqarrfta"}
{"ext":"dev-expert-pro", "publisher":"user_e6857b8c","ver":"1.1.0", "icon_key":"icon-hluugqarrfta"}
```

注意：响应中 `publisher` 已能区分这 8 行，`icon_key` 却完全塌缩。

**登记表与资产表核对**：

```
business_capability_external_icon:
  skillhub/dev-expert      -> icon-jaxytunhcf2u
  skillhub/dev-expert-pro  -> icon-hluugqarrfta
  skillhub/anti-fraud      -> icon-2ylnlsk3b24t
  skillhub/parenting-expert-> icon-fw2w27zt55fq

business_capability_icon:
  icon-jaxytunhcf2u  1546 B  sha256 256c7ca0b8f7b4b0184f3c409b30f28799e08eca912df6b307f73dc21ed3a635  (= c5e5faab)
  icon-hluugqarrfta  2368 B  sha256 382699923a5e5d28c414b73c821a437c397a4e33c0514fd77559cfb395687bda  (= 0c9b068f)
  icon-2ylnlsk3b24t  1546 B  sha256 256c7ca0…（与 icon-jaxytunhcf2u 同图）
  icon-fw2w27zt55fq  2368 B  sha256 38269992…（与 icon-hluugqarrfta 同图）
```

8 行中只有 2 行（各 slug 的第一条）图标正确，其余 6 行错误：

- `dev-expert` / `user_814dbe54`（上游 **None**）→ 显示 `c5e5faab`，**应按判据 1 回退类型默认**
- `dev-expert-pro` / `user_814dbe54`（上游 **None**）→ 显示 `0c9b068f`，**应回退类型默认**
- `dev-expert-pro` / `user_28275a78`（上游 **None**）→ 显示 `0c9b068f`，**应回退类型默认**
- `dev-expert` / `user_613b33ea`（上游 `a00e31c7`）→ 显示 `c5e5faab`
- `dev-expert` / `user_28275a78`（上游 `a4e49550`）→ 显示 `c5e5faab`
- `dev-expert-pro` / `user_e6857b8c`（上游 `a00e31c7`）→ 显示 `0c9b068f`

**排除体积因素（关键）**：两枚「被顶替」的上游图标体积远在限额内，且**已存在于我方资产表中**——

| 上游文件 | 我方资产 | 字节数 |
| --- | --- | --- |
| `a00e31c7` | sha256 `6e963b6c…`（资产表中 8 个 key 复用该图） | **1720 B** |
| `a4e49550` | sha256 `cd0da100…` → `icon-jqieiuzxagnz` | **1702 B** |

即图标已取回并入库，只是映射按 slug 塌缩。**本缺陷与缺陷 1 的限额问题无关，是身份键设计缺陷。**

**界面取证**：`../test-evidence/capability-icon-2026-12/15-skillhub-duplicate-slug-icons.png`、`../test-evidence/capability-icon-2026-12/16-skillhub-dev-expert-same-icon.png`（4 条 `dev-expert` 渲染出完全相同的图标 blob `db3c91aa-9513-43d2-83f0-eee7c9fe7a51`）。

**影响面**：

- 搜索/预览阶段即错（运营据此选条目）。
- 同步导入后能力身份同样是（`source`, `external_id`），`CapabilitySyncService` 用 `findCapabilityBySource(source, externalId)` 定位，故**导入后仍是同一条能力、同一枚图标**——错误会固化到正式能力上。
- ModelScope 技能（20 条）与 ModelScope MCP（29 条）**无**重复 `external_id`，本缺陷当前仅命中 SkillHub；但根因是通用键设计，换源或上游新增同 slug 即复现。

**是否阻断验收**：**是**。同时违反判据 1 的「上游无图回退类型默认」（3 条 None 条目显示了他人图标）。

**附带观察（非缺陷）**：资产表按内容未去重——12 个 `sha256` 被 2～8 个 `icon_key` 复用（共 37 个 key 参与），仅造成存储冗余，不影响正确性。

---

## 3. 判据 2：重复同步不再被拒

> 判据原文要点：同来源重复同步不再被拒；上游有新版本 → 新增版本；无新版本 → 刷新元数据（含图标）；运营改过的 display_name / summary / category 不被覆盖；已导入条目可重新选择；逐项结果 created / version_added / refreshed / unchanged 可见。

### 2.1 逐项结果可见 — **通过**

- **Given** 已从 SkillHub 同步过一条技能
- **When** 再次勾选同一 `external_id` 提交同步
- **Then** 请求被接受（不再 409/拒绝），响应逐项给出结果码

证据：截图 `../test-evidence/capability-icon-2026-12/03-sync-created.png`（首次 `created`）、`../test-evidence/capability-icon-2026-12/05-resync-refreshed.png`（重复同步 `refreshed`）；目录条目上出现「已导入（可更新）」标记，说明已导入条目可重新选择。

### 2.2 运营改名字段不被覆盖 — **通过**

- **Given** 运营已把某条同步能力的 `display_name` 改为「运营改名」
- **When** 上游发布新版本后再次同步
- **Then** 结果为 `version_added`，新版本落草稿，`display_name` 保持运营值

证据：

- 代码面：`CapabilityRepository.updateCapabilitySyncMeta`（`:324-336`）SQL 为
  `UPDATE business_capability SET icon_key = COALESCE(?, icon_key), source_license = COALESCE(?, source_license), upstream_version = COALESCE(?, upstream_version), last_synced_at = NOW(6) WHERE capability_id = ?`
  ——**未触及** `display_name` / `summary` / `category_code`，由构造保证不被覆盖。
- 测试面（`make cloud-test` 全绿）：
  - `CapabilitySyncServiceTest.java:270-297` `newUpstreamVersionAddsDraftVersionWithoutOverwritingDisplayFields` — 断言 `result == "version_added"`、`display_name` 保留、`updateCapabilitySyncMeta` 被调用
  - `CapabilitySkillSyncIT.java:283-311` `newerUpstreamVersionAddsDraftVersionKeepingOperatorDisplayName` — 断言 `version_added`、`display_name` 仍为「运营改名」、新版本 `status = draft`、`icon_key` 匹配 `icon-[a-z2-7]{12}`
- 实测：dev 库中 `bikkkt2mfhv5`（skillhub 技能）为运营改名后再次同步，`display_name` 保持运营值。

### 2.3 无新版本时刷新元数据（含图标） — **通过**

- **Given** 已同步条目，上游无新版本
- **When** 再次同步
- **Then** 结果 `refreshed`，`last_synced_at` 更新，图标按 `sha256` 比对复用或重新登记

证据：`ExternalIconService.refresh`（`:118-127`）先算 `sha256`，与既有 `icon_key` 的 `sha256` 相同则 `upsertExternalIcon` 复用同一 key，不重复落资产；截图 `../test-evidence/capability-icon-2026-12/05-resync-refreshed.png`。

---

## 4. 判据 3：四类默认图标

> 判据原文要点：四类默认图标 = 用户提供的四个 SVG（插件 / 技能 / MCP / OpenAPI）；管理端与客户端同类型同图；`source_type=openapi` → OpenAPI，其余连接器 → MCP；连接器 Tab 用 MCP 图标；全仓无能力型 AntD 图标回退残留。

### 3.1 两端同源同图 — **通过**

- **Given** 管理端与客户端各自实现默认图标
- **When** 逐类提取 SVG path 数据与 fill 值比对
- **Then** 四类 path 与 fill 完全一致

证据：`PATH_IDENTICAL=True`、fill 一致，四类分别为：

| 类型 | 管理端 | 客户端 | fill |
| --- | --- | --- | --- |
| plugin | `uwork-console/src/components/capability/CapabilityDefaultIcon.tsx`（内联 SVG） | `uwork-client/frontend/src/renderer/src/theme/assets/capability-icons/plugin.svg`（839 B） | `#000000` |
| skill | 同上 | `skill.svg`（1597 B） | 无 fill |
| mcp | 同上 | `mcp.svg`（886 B） | 无 fill |
| openapi | 同上（2 条 path） | `openapi.svg`（980 B） | `#595959` |

### 3.2 `openapi` / `mcp` 区分 — **通过**

- **Given** 连接器类型需按 `source_type` 分流
- **When** 检查两端 `capabilityDisplayType` 与渲染
- **Then** `openapi` → OpenAPI 图标，其余连接器 → MCP 图标

证据：

- 客户端单测 `uwork-client/frontend/src/renderer/src/pages/__tests__/CapabilitiesIcon.test.tsx:130-134`：
  `plugin→plugin`、`(skill, skillhub)→skill`、`(connector, modelscope)→mcp`、`(connector, mcp)→mcp`、`(connector, openapi)→openapi`
- 管理端单测 `uwork-console/src/components/__tests__/CapabilityIcon.test.tsx:27-41`：断言 `sourceType="openapi"` 时 `svg[data-capability-icon="openapi"]` 存在且 `mcp` 不存在
- 两端判定逻辑一致（`capabilityDisplayType(kind, sourceType)`）。

### 3.3 连接器 Tab 用 MCP 图标 — **通过**

- **Given** 能力市场三个 Tab
- **When** 观察 Tab 图标
- **Then** 插件 = 拼图、技能 = 锤子、连接器 = 回形针（MCP）

证据：截图 `../test-evidence/capability-icon-2026-12/01-market-tabs.png`；管理端 `capabilityDefaultIconNode(kind, size=14)` 对 connector 强制走 `mcp`。

### 3.4 无能力型 AntD 图标回退残留 — **通过**

- **Given** 全仓已改为四类默认图标
- **When** 审查图标解析链的兜底分支，并全仓搜索能力型 AntD 图标
- **Then** 解析链兜底只有四类默认图标；剩余 AntD 图标命中均为导航/菜单/模型用途

证据：

- `uwork-console/src/components/CapabilityIcon.tsx`（98 行）解析顺序 `iconKey → versionIconKey → brandIconKey → CapabilityDefaultIcon`，**无 AntD 兜底分支**
- `uwork-client/.../pages/Capabilities.tsx:86-100` `CapabilityIconMark`、`uwork-client/.../pages/settings/CapabilitiesPage.tsx:120-138` `CapabilityRowIcon` 同构，无 AntD 兜底
- 残留 `AppstoreOutlined` / `ThunderboltOutlined` / `ApiOutlined` 命中均为导航菜单、模型图标、创建方式入口图标（如 `CapabilityCreateChooser.tsx:150` 的 `ApiOutlined` 是「OpenAPI 导入」这个**创建方式**的入口图标，不是能力类型回退）

### 3.5 默认图标在真实数据上生效 — **通过**

- **Given** 一条 `icon_key` 为 NULL 的插件能力
- **When** 在市场卡片上观察
- **Then** 渲染插件默认图标，非文字、非破图

证据：dev 库 `plgdefvrfy22`（插件，`icon_key` NULL，v1.0.0 草稿），截图 `../test-evidence/capability-icon-2026-12/19-plugin-default-icon-card.png`；资产表未新增对应行（未产生孤儿资产）。技能默认图标见 `../test-evidence/capability-icon-2026-12/18-modelscope-skill-catalog-icons.png`，MCP 默认图标见 `../test-evidence/capability-icon-2026-12/17-modelscope-mcp-catalog-icons.png`。

### 3.6 「= 用户提供的四个 SVG」逐字比对 — **未验**

**未验原因**：仓库内未保留用户提供的原始 SVG 制品。全仓仅存两份 `M706.56 661.617778` 片段（管理端 `.tsx` 与客户端 `skill.svg`），无法与原始交付物逐字比对。本轮只能证明**两端内部一致**，无法证明**与用户原件一致**。

**建议**：若用户手上有原始 SVG，补充一次逐字节/逐 path 比对即可闭环。

---

## 5. 判据 4：上传/编辑交互

> 判据原文要点：图标嵌入基本信息区；40×40 虚线框 + 「支持 PNG/JPG/SVG，最大 512KB」；预览 + 右上角红色删除角标；点击预览可替换；仅在表单保存时登记（取消 = 零孤儿资产）；覆盖 MCP 注册、空白技能创建、编辑信息（图标左上、名称只读、「描述」标签）、插件上传确认（含新版）、技能 zip/SKILL.md 导入、编辑连接。

### 4.1 图标嵌入基本信息区 + 40×40 虚线框 + 提示文案 — **通过（6 类表单全覆盖）**

- **Given** 六类创建/编辑表单
- **When** 打开表单观察图标位
- **Then** 图标位位于基本信息区，呈 40×40 虚线框，文案为「支持 PNG/JPG/SVG，最大 512KB」

| 表单 | 截图 |
| --- | --- |
| 注册 MCP | `../test-evidence/capability-icon-2026-12/06-mcp-register-empty.png` |
| 编辑连接（图标回显） | `../test-evidence/capability-icon-2026-12/10-edit-connection-icon-echo.png` |
| 插件上传确认（首发态） | `../test-evidence/capability-icon-2026-12/11-plugin-confirm-icon.png` |
| 插件上传确认（沿用态，回显既有图标） | `../test-evidence/capability-icon-2026-12/12-plugin-confirm-upgrade-icon-echo.png` |
| 技能 zip 导入 | `../test-evidence/capability-icon-2026-12/13-skill-zip-import-icon.png` |
| SKILL.md 导入 | 同一 `SkillImportModal` 的另一 Tab，图标位与提示文案实测一致（与 zip 导入同源组件）；无独立截图 |
| 空白技能创建 | `../test-evidence/capability-icon-2026-12/14-blank-skill-icon.png` |
| 编辑信息 | `../test-evidence/capability-icon-2026-12/04-edit-info-icon.png`（浅色）、`../test-evidence/capability-icon-2026-12/23-edit-info-icon-topleft.png`（暗色） |

### 4.2 预览 + 右上角红色删除角标 + 点击预览替换 — **通过**

- **Given** 已选择一枚合法图标
- **When** 观察预览并点击预览区
- **Then** 预览为 blob URL `<img alt="能力图标">`；右上角红色圆形删除角标；点击预览触发替换（`aria-label` 变为「替换图标」）

证据：删除角标实测 `24×24` 命中区 / `16×16` 视觉、`background: rgb(220, 38, 38)`、`border-radius: 999px`、`aria-label="删除图标"`；截图 `../test-evidence/capability-icon-2026-12/08-mcp-icon-preview-delete-badge.png`。

### 4.3 校验失败内联提示且不破坏原状态 — **通过**

- **Given** 上传超限或非法格式图标
- **When** 提交选择
- **Then** 内联 `role="alert"` 报错，原图标状态保留

证据：

- 超限：`「图标大小不能超过 512KB（当前 1001KB）」` — 截图 `../test-evidence/capability-icon-2026-12/07-mcp-icon-oversize-rejected.png`
- 格式：`「图标须为 PNG/JPG/SVG 格式」`

### 4.4 仅在表单保存时登记；取消 = 零孤儿资产 — **通过**

- **Given** 表单中已选择图标但未保存
- **When** 取消/关闭表单
- **Then** 资产表行数不变；保存时恰好登记 1 条

证据（`business_capability_icon` 行数前后对比）：

| 场景 | 取消前 → 取消后 |
| --- | --- |
| 注册 MCP 取消 | 39 → 39 |
| 插件上传确认（沿用态）关闭 | 41 → 41 |
| 空白技能创建取消 | 42 → 42 |

保存路径：表单保存前无任何 `POST /api/v1/capability-icons`；每次保存恰好 1 条资产。截图 `../test-evidence/capability-icon-2026-12/09-mcp-saved-with-icon.png`。

### 4.5 编辑信息：图标左上、名称只读、「描述」标签 — **通过**

- **Given** 能力详情抽屉 → 「编辑信息」
- **When** 检查弹窗结构
- **Then** 标题「编辑信息」；图标选择器位于弹窗左上；名称只读；标签用「描述」

实测 `evaluate_script` 结果：

```json
{"title":"编辑信息",
 "labels":["名称","名称","展示名称","展示名称","描述","描述","能力类别","能力类别"],
 "inputs":[{"aria":null,"value":"","disabled":false,"readOnly":false},
           {"aria":"名称（身份，不可修改）","value":"plgiconvrfy2","disabled":true,"readOnly":false},
           {"aria":null,"value":"验收用图标插件","disabled":false,"readOnly":false},
           {"aria":null,"value":"","disabled":false,"readOnly":false},
           {"aria":null,"value":"","disabled":false,"readOnly":true}],
 "pickerAria":"替换图标","pickerPos":{"x":42,"y":101},"hint":true}
```

- 标题「编辑信息」✓
- 标签含「描述」✓
- 名称输入 `disabled=true`、`aria-label="名称（身份，不可修改）"` → 只读 ✓
- 图标选择器相对弹窗坐标 (42, 101) → 左上 ✓；`aria-label="替换图标"` ✓；提示文案存在 ✓

截图 `../test-evidence/capability-icon-2026-12/23-edit-info-icon-topleft.png`（**该截图在暗色主题下截取**；浅色版本见 `../test-evidence/capability-icon-2026-12/04-edit-info-icon.png`）。

### 4.6 范围缺口：「上传新版本」向导无图标入口 — **未覆盖（待裁定）**

**现象**：能力详情抽屉的「上传新版本」打开 `VersionUploadWizard`，标题「上传插件新版本（上传→解析→扫描→草稿→发布）」，步骤为 1 上传 zip / 2 解析与扫描 / 3 草稿 / 4 发布，字段仅「版本号（语义化，如 1.2.0）」+「制品 zip」，**无任何图标入口**。

实测 `evaluate_script`：

```json
{"title":"上传插件新版本（上传→解析→扫描→草稿→发布）",
 "text":"… 1 上传 zip 2 解析与扫描 3 草稿 4 发布 版本号（语义化，如 1.2.0） 制品 zip（根目录须含 capability.json 与类型入口文件） 拖拽或点击选择 zip 文件 上传并解析扫描",
 "btns":["","上传并解析扫描"],
 "hasIconEntry":false}
```

截图 `../test-evidence/capability-icon-2026-12/24-version-upload-wizard-no-icon.png`。该文件本轮未被修改。

**判据对照**：判据 4 要求覆盖「插件上传确认（含新版）」。本轮已验证的「含新版」路径是 `PluginUploadModal` 的**沿用态**（新建插件 → 上传 zip，携带既有 `capability_id` 与更高版本号），该路径图标入口完整、既有图标正确回显（截图 `../test-evidence/capability-icon-2026-12/12-plugin-confirm-upgrade-icon-echo.png`），**通过**。

`VersionUploadWizard` 是否属于判据 4 的「含新版」范围，属**范围裁定问题**，需 Leader 裁决：
- 若属范围内 → 判据 4 **失败**（该入口缺图标位）；
- 若不属范围内 → 判据 4 **通过**，但应在需求文档中明确该入口的图标口径（沿用原图标 / 不可改）。

---

## 6. 判据 5：OpenAPI 入口禁用 / 无 streamable_http·sse / 无 Base64 入业务表

### 5.1 OpenAPI 导入入口保持禁用 — **通过**

证据：`uwork-console/src/domains/platform/capability/CapabilityCreateChooser.tsx:138-171` — 「OpenAPI 导入」`disabled: true`；「从 SkillHub 导入」同样 `disabled: true`。

### 5.2 无 streamable_http / sse 作为 MCP 传输 — **通过**

证据：全仓搜索 `streamable_http` / `sse` 作为 MCP transport 的命中仅 `mcpJson.test.ts:38` 的测试夹具（该夹具在归一化后落到 `http`），其余为注释文字。生产代码无这两个传输类型。

### 5.3 无 Base64 进业务表 — **通过**

证据（dev 库实测）：

- `business_capability.summary`、`business_capability_version.manifest`、`business_capability_version.permissions` 中匹配 Base64 图标模式（`data:image/...;base64,`）的行数 = **0**
- 图标以文件资产形式存放：`business_capability_icon` 82 行，最大 458959 B，`asset_relpath` 形如 `icons/icon-xxxx.png`，`origin` 取值 `sync,upload`

---

## 7. 任务 C：客户端

### 7.1 客户端真机 — **未验（阻塞）**

**阻塞原因（两条，均已取证）**：

1. **Electron preload 在普通浏览器中缺失**：`http://localhost:5173/` 返回 HTTP 200，但渲染进程报「界面暂时无法显示 / 可以重新载入界面，或返回新会话。」——`window.api` / `window.uwork` 未注入。截图 `../test-evidence/capability-icon-2026-12/22-client-renderer-blocked-in-browser.png`。
2. **无法驱动 Electron 窗口**：Electron 应用确在运行（renderer PID 46986，user-data-dir `~/Library/Application Support/uwork-client`），但 `osascript` 被系统拒绝：「osascript」不允许辅助访问（-25211），无法枚举/控制窗口。任务明确排除 ComputerUse。

**影响**：客户端的图标渲染**未在真实界面上验证**；判据 3 的「客户端同类型同图」、判据 4 的客户端侧行为只有代码级证据。

### 7.2 客户端代码级验证（已完成的替代证据）

| 检查 | 结论 | 证据 |
| --- | --- | --- |
| 默认图标四类同源 | 通过 | `uwork-client/.../components/CapabilityDefaultIcon.tsx`（47 行）以 `<img data-capability-icon={type}>` 渲染四个 `.svg?url` 资产；path/fill 与管理端一致（见 §3.1） |
| `capabilityDisplayType` 四类判定 | 通过 | 单测 `CapabilitiesIcon.test.tsx:130-134` 全绿 |
| 资产图标取回与回退 | 通过 | `Capabilities.tsx:86-100` `CapabilityIconMark`；`CapabilitiesPage.tsx:120-138` `CapabilityRowIcon`；均走 `window.uwork.capabilities.iconDataUrl(iconKey)`，取图失败/无键回退类型默认，**禁文字图标** |
| 桥失败不抛、整体回退 | 通过 | 单测 `CapabilitiesIcon.test.tsx:137-149`「图标资产桥失败不抛：整体回退类型默认图标」 |
| 无 AntD 能力型回退残留 | 通过 | 见 §3.4 |
| 客户端门禁 | 通过 | `make client-check` 退出码 0（126 文件 / 949 用例） |

---

## 8. 任务 D：存量数据

- **Given** 判据 1 要求「已导入的目录条目可回填图标」
- **When** 检查 dev 库存量
- **Then** 本轮开始前 `business_capability` 为 **0 行**，**无存量数据需要回填**

**覆盖方式**：以「新导入 + 重复同步」替代存量回填验证——

- 新导入 SkillHub 技能 `bikkkt2mfhv5`（运营改名后再次同步，`display_name` 保持运营值，`refreshed` / `version_added` 路径均走通）
- 新导入 ModelScope MCP 连接器 `lgcd5rne46jx`
- 新建插件 `plgiconvrfy2`（1.0.0 + 1.1.0 草稿）、`plgdefvrfy22`（`icon_key` NULL，验证默认图标）
- 手工技能 `k3d7s5q23act`
- 资产表由 42 行增长至 **82** 行（目录浏览期搜索同步登记所致）

**结论**：**通过（以替代覆盖）**。存量回填路径本身（`findRegistered` 的映射→能力 `icon_key` 兜底 + 惰性补写，`ExternalIconService:94`）**未在真实存量数据上验证**，因无存量可验。

---

## 9. 已知问题取证（不判失败）

### 9.1 暗色主题下四类默认图标对比度

按任务约定，暗色主题对比度问题**只取证截图、不判失败**。

- 插件默认图标 fill 为纯黑 `#000000`，在暗色底上对比度约 **1.9:1**
- 截图：`../test-evidence/capability-icon-2026-12/20-dark-plugin-default-icon.png`、`../test-evidence/capability-icon-2026-12/21-dark-mcp-default-icon.png`

### 9.2 `SkillHubGateway` 类注释过期

`uwork-server/src/main/java/com/uwork/server/catalog/service/SkillHubGateway.java:26` 的类 javadoc 仍写「iconUrl 忽略，icon_key 置 null」，与当前实现（下载→登记→回 `icon_key`）不符。**注释缺陷，不影响行为**；但会误导后续维护者，建议随修复一并更新。

---

## 10. 未验项与覆盖缺口

| # | 未验项 | 原因 | 若补验能确立什么 |
| --- | --- | --- | --- |
| 1 | 客户端真机图标渲染 | Electron preload 缺失 + `osascript` 辅助访问被拒（-25211）；ComputerUse 被任务排除 | 客户端市场页/我的能力页在真实 Electron 窗口中，资产图标与四类默认图标的实际渲染效果；判据 3、4 的客户端侧闭环 |
| 2 | 「四类默认图标 = 用户提供的四个 SVG」逐字比对 | 仓库内未保留用户原始 SVG 制品 | 判据 3 的字面合规性（当前只能证明两端内部一致） |
| 3 | OpenAPI 类型默认图标的真实数据渲染 | OpenAPI 导入入口按判据 5 保持禁用，dev 库无 `source_type=openapi` 的能力行 | `openapi` 默认图标在真实卡片上的渲染（当前仅有单测 + SVG 资产证据） |
| 4 | 存量目录条目图标回填 | dev 库本轮前 `business_capability` 为 0 行，无存量 | `findRegistered` 惰性补写路径（`ExternalIconService:94`）在真实存量上的行为 |
| 5 | `VersionUploadWizard` 图标口径 | 属范围裁定，需 Leader 裁决（见 §5.6） | 判据 4「插件上传确认（含新版）」是否已完整覆盖 |
| 6 | 大批量/高延迟下的搜索图标超时路径 | 未构造 8 秒超时或 256 队列打满场景 | `ExternalIconService:153`（队列已满）与 `:163`（批量超时）两条静默回退路径的实际表现与可观测性 |

---

## 11. 缺陷清单（供编码同学修复，本轮未改任何代码）

| ID | 严重度 | 判据 | 标题 | 复现 | 期望 | 实际 | 阻断验收 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D-1 | 高 | 判据 1 | 上游合法图标被本地限额静默丢弃 | 搜索 `keyword=dev-expert`（SkillHub），观察 `dev-expert-plus` / `skill-dev-expert` | 上游 HTTP 200 的合法 PNG（1024×1024）应登记为本地资产并返回 `icon_key` | `icon_key=null`，静默回退类型默认；失败仅 `LOG.debug`（默认 INFO 级不可见） | **是** |
| D-2 | **严重** | 判据 1 | 同 slug 多条目图标串号 | 搜索 `keyword=dev-expert`（SkillHub），对比 8 条 `dev-expert` / `dev-expert-pro` 的 `icon_key` 与上游 `iconUrl` | 每条按自身上游图标解析；上游 `iconUrl` 为 `None` 的 3 条应回退类型默认 | 8 条按 slug 塌缩为 2 个 `icon_key`；6 条错误，其中 3 条本应回退默认却显示他人图标 | **是** |
| D-3 | 中 | 判据 4（待裁定） | 「上传新版本」向导无图标入口 | 能力详情抽屉 → 「上传新版本」 | 若属判据 4 范围：应有图标位 | 仅有版本号 + 制品 zip，`hasIconEntry=false` | 待裁定 |
| D-4 | 低 | 门禁 | `make guardrails` 退出码 2（doc-links） | `make guardrails` | 退出码 0 | `make: *** [doc-links] Error 1`；7 个历史报告的 `assets/**` 引用失效，**均非本轮改动文件** | 阻断「全量门绿」交付，不阻断功能判据 |
| D-5 | 低 | — | `SkillHubGateway` 类注释与实现不符 | 读 `SkillHubGateway.java:26` | 注释描述当前行为 | 仍写「iconUrl 忽略，icon_key 置 null」 | 否 |

---

## 12. 逐项通过/失败/未验清单

### 通过（Pass）

1. `make console-check` 退出码 0（47 文件 / 366 用例）
2. `make client-check` 退出码 0（126 文件 / 949 用例）
3. `make cloud-test` 退出码 0（surefire 58 文件 / 394 用例 / 0 失败 0 错误 0 跳过）
4. 护栏 `dep-direction` / `kernel-budget` / `client-retirement` 单独执行均退出码 0
5. 判据 1：API 响应不含远程图标 URL（DTO `@JsonIgnore` + 三端点实测）
6. 判据 1：上游无图 → 回退类型默认
7. 判据 1：上游有图 → 登记本地资产并渲染（正向部分）
8. 判据 2：逐项结果 created / version_added / refreshed 可见
9. 判据 2：运营改名的 display_name / summary / category 不被覆盖（SQL 构造 + 两个测试 + 实测）
10. 判据 2：无新版本时刷新元数据（含图标，sha256 命中复用）
11. 判据 2：已导入条目可重新选择（「已导入（可更新）」）
12. 判据 3：管理端与客户端四类默认图标 path/fill 完全一致
13. 判据 3：`source_type=openapi` → OpenAPI，其余连接器 → MCP（两端单测）
14. 判据 3：连接器 Tab 使用 MCP 图标
15. 判据 3：全仓无能力型 AntD 图标回退残留
16. 判据 3：默认图标在真实数据上生效（`plgdefvrfy22`）
17. 判据 4：图标嵌入基本信息区 + 40×40 虚线框 + 「支持 PNG/JPG/SVG，最大 512KB」（6 类表单）
18. 判据 4：预览 + 右上角红色删除角标 + 点击预览替换
19. 判据 4：超限/非法格式内联报错且原状态保留
20. 判据 4：仅保存时登记；取消 = 零孤儿资产（3 次实测行数不变）
21. 判据 4：编辑信息 — 图标左上、名称只读、「描述」标签
22. 判据 4：插件上传确认「含新版」沿用态 — 图标入口完整 + 既有图标回显
23. 判据 5：OpenAPI 导入入口禁用
24. 判据 5：无 streamable_http / sse 作为 MCP 传输
25. 判据 5：无 Base64 进业务表
26. 任务 D：无存量数据；以「新导入 + 重复同步」覆盖通过

### 失败（Fail）

1. **判据 1（整体）** — 缺陷 D-1（上游合法图标被限额静默丢弃）+ 缺陷 D-2（同 slug 图标串号，含 3 条应回退默认却显示他人图标）
2. **`make guardrails`** — 退出码 2（doc-links，7 个历史报告；已归因为非本轮引入）

### 未验（Not verified）

1. 客户端真机图标渲染（阻塞：Electron preload 缺失 + `osascript` -25211）
2. 「四类默认图标 = 用户提供的四个 SVG」逐字比对（无原始制品）
3. OpenAPI 类型默认图标的真实数据渲染（导入入口禁用，无 `openapi` 数据）
4. 存量目录条目图标回填（无存量数据）
5. 「上传新版本」向导的图标口径（范围待 Leader 裁定）
6. 搜索图标超时 / 队列打满两条静默回退路径（未构造场景）

### 不判失败（仅取证）

1. 暗色主题下四类默认图标对比度（插件 fill `#000000`，约 1.9:1）

---

## 13. 结论

图标整改在**交互层（判据 4）、默认图标层（判据 3）、同步语义层（判据 2）、红线层（判据 5）**均已达标，交互细节（零孤儿资产、仅保存时登记、图标回显、校验内联）实现扎实。

**但判据 1 未达标**，且缺陷 D-2 属身份键设计缺陷：以外部 `slug` 作为图标映射与能力身份的主键，在上游 slug 不唯一时会把不同发布者的图标互相串号，并把「上游无图」条目错误地显示为他人图标——直接违反判据 1 的回退要求。该缺陷会随同步导入固化到正式能力上，**建议在收口前修复**（上游已提供 `namespace.canonicalName` 作为唯一身份）。

同时 `make guardrails` 为红（历史遗留 doc-links），**不满足「全量门绿」的交付口径**。

**验收结论：不通过。** 待 D-1、D-2 修复并复验、且 D-3 范围裁定后，再进入下一轮验收。

---

# 第二轮复验（2026-12-04 · 修复后复测）

> 本章节为**第二轮独立复验**，追加于第一轮正文之后；第一轮原文与证据全部保留未改。
> 复验基线：第一轮报告（本文件 §0–§13）+ 编码修复轮交付（D-1 规范化、D-2 `canonicalName` 身份键、D-3 向导图标入口、D-5 注释）+ 暗色适配交付（F1）。
> 授权边界：只验证不修代码；未提交 / push / checkout / reset；未执行 `cloud-db-reset`，未重建或删除任何数据库。

## R2-0. 复验总结论

**通过（1 项观察项、4 项未验维持）。** 第一轮 2 项必修缺陷（D-1、D-2）已修复并复验通过；D-3 范围缺口已由实现补齐并复验通过；D-5 注释已更新。

| 复测项 | 结论 | 关键证据 |
| --- | --- | --- |
| 1. D-1 复测（超限图标规范化登记 + 失败可观测） | **通过** | 3 条超限条目全部规范化登记（≤512KB / 长边 512px）；失败路径 `WARN` 可见；140+ 条零失败扫描 |
| 2. D-2 复测（`canonicalName` 身份键） | **通过** | 8 条同 slug 条目 5 个不同 `icon_key`；3 条上游无图正确回退；旧 slug 键被拒；同 slug 异发布者互不塌缩 |
| 3. D-3 复测（上传新版本向导图标入口） | **通过** | 回显 / 更换 / 删除 / 512KB 文案 / 保存时注册 / PUT info 回写 / 取消零孤儿，全部实测 |
| 4. 暗色适配复验 | **部分通过（1 项观察）** | 浅色保持原 fill；暗色 Tab 三类为浅色前景；**管理端卡片图标砖前景为深蓝 `rgb(29,70,144)`，非浅色前景**；客户端暗色代码级为 `#EDEDED` |
| 5. SVG 逐字比对（用户原件 vs 两端） | **通过** | 客户端四个 `.svg` 与用户原件**字节级一致**；管理端内联 SVG 的 viewBox / 全部 path `d` / 浅色 fill 与原件一致 |
| 6. 回归抽查 | **通过** | 四态同步、运营改名保留、512KB 限额与内联报错、API 无远程 URL |
| 7. 门禁复跑 | **通过（1 项历史红）** | `console-check` / `cloud-test` / `client-check`（重跑）退出码 0；`guardrails` 退出码 2 仍为 7 个历史报告的 doc-links |
| 8. 未验项维持 | **维持未验** | 客户端真机、OpenAPI 真实数据渲染、存量回填、超时/队列打满 |

### R2-0.1 复验环境

| 项 | 值 |
| --- | --- |
| 服务端 | `uwork-server` dev profile，端口 **8081**（PID 6372，启动于 14:59:02，本轮重启以加载新代码；启动命令经 PID/命令行核对为本会话上轮所启） |
| 数据库 | docker `mysql-local` / 库 `uwork`（dev），Flyway **V16** 已应用；未执行任何 reset / 重建 / 删库 |
| 管理端 | `uwork-console` Vite dev，端口 **5181**（热更新，未重启） |
| 客户端 | `uwork-client/frontend` electron-vite dev，端口 **5173** |
| 浏览器 | chrome-devtools MCP（page 4 = `/ops/capability-market?tab=skills`） |
| 主题 | 浅色为主；暗色仅用于 §R2-4 取证，取证后已恢复浅色 |
| 本轮新增测试数据 | `vxih3ke7ytjf`（skillhub skill，已由 D-3 流程升到 v2.3.0 并换图标）；`iy2j52ypyicr`（skillhub skill，运营改名） |

### R2-0.2 环境一致性处置（影响取证有效性，非产品缺陷）

`uwork.artifacts.dir` 默认值为**相对路径** `artifacts`（`ArtifactStore.java:26` `Paths.get(dir).toAbsolutePath()`），解析基准是**进程工作目录**。

- 上一轮启动的服务端实例工作目录为**仓库根**，其登记的 50 个图标资产落在 `./artifacts/icons/`；
- 本轮重启后的实例工作目录为 `uwork-server/`，读取面解析到 `uwork-server/artifacts/icons/`；
- 结果：DB 中 298 行 `business_capability_icon` 里有 50 行的磁盘文件在当前读取根下缺失，`/api/v1/capability-icons/{key}` 返回 404，管理端回退类型默认。

**处置**：仅把 `./artifacts/icons/` 下 50 个文件复制进 `uwork-server/artifacts/icons/`（未改代码、未改 DB、未删除任何文件）。复制后校验：**298 行资产全部存在且 sha256 与 DB 完全一致（ok=298 / bad=0）**。本轮 D-1/D-2/D-3 的截图与读面证据均在该处置之后采集。

**由此暴露的实现观察（见 §R2-9 观察 O-1）**：`ExternalIconService.findRegistered` 的注释声称「资产缺失的陈旧映射视为未登记（后续重新取图覆盖）」，但 `CapabilityIconService.find`（`:307-309`）只查 DB、不校验磁盘文件，故「DB 有行、磁盘缺文件」不会被判为未登记，映射**不会自愈**，前端只能回退类型默认。

---

## R2-1. D-1 复测：超限上游图标规范化登记 + 失败路径可观测

**结论：通过。**

### R2-1.1 三条点名超限条目全部规范化登记

| 上游条目（canonicalName） | 上游体积 | `icon_key` | 登记资产体积 | 登记尺寸 | 结论 |
| --- | --- | --- | --- | --- | --- |
| `@ake/dev-god` | 1024774 B | `icon-qcfms4un4wor` | 248111 B | 512×512 | 通过 |
| `@indiv-user888/dev-expert-plus` | 1151701 B | `icon-nizo7msmybs5` | 246557 B | 512×512 | 通过 |
| `@user_87092045/skill-dev-expert` | 661762 B | `icon-7h3mdxgrujsh` | 230835 B | 512×512 | 通过 |

三条均满足「资产 ≤ 512KB 且长边 ≤ 512px」。目录行显示源站图标：

![SkillHub dev-god 规范化后图标](../test-evidence/capability-icon-2026-12/r2-09-skillhub-devgod-normalized-icon.png)

（第一轮同三条 `icon_key=null`、静默回退类型默认。）

### R2-1.2 失败路径 `WARN` 可见

构造真实失败：搜索命中 `@user_2fd890c9/agentic-awesome-skills`，其上游 `iconUrl` 为 `https://api.dicebear.com/9.x/emoji/png?seed=skill`（返回 404 `application/json`）。服务端日志输出：

```
WARN ... 搜索图标解析失败（回退类型默认）：source=skillhub, externalId=@user_2fd890c9/agentic-awesome-skills, 原因=外部条目不存在
```

`ExternalIconService` 的 5 条失败路径（同步登记失败 / 刷新规范化失败 / 队列已满 / 批量超时 / 单项解析失败）现均为 `LOG.warn`（第一轮为 `LOG.debug`，在 Spring Boot 默认 INFO 根级别下不可见）。

### R2-1.3 零失败扫描

对 10 个关键词、140+ 条目录条目做全量搜索，统计失败告警条数：**`FAILURES=0`**。

---

## R2-2. D-2 复测：`canonicalName` 身份键

**结论：通过。**

### R2-2.1 `external_id` 已改为 canonicalName

`GET /api/v1/admin/capabilities/external/skills/search?source=skillhub&keyword=dev-expert&page=1` 返回的 20 条，`external_id` 全部为 `@handle/slug` 形态（如 `@indiv-ebandao/dev-expert`、`@user_814dbe54/dev-expert`）。**无一条是裸 slug。**

### R2-2.2 同 slug 多发布者：各自图标不串号

`keyword=dev-expert` 的 8 条同 slug / 近似 slug 条目：

| canonicalName | `icon_key` | 上游有图 |
| --- | --- | --- |
| `@indiv-ebandao/dev-expert` | `icon-a6hdzieysvs3` | 是 |
| `@user_814dbe54/dev-expert` | `null` | 否 |
| `@indiv-weishui/dev-expert` | `icon-nr65kqcyaea2` | 是 |
| `@user_28275a78/dev-expert` | `icon-xjr4vshrhsip` | 是 |
| `@indiv-integrator/dev-expert-pro` | `icon-jrgsl6wmnmzk` | 是 |
| `@user_814dbe54/dev-expert-pro` | `null` | 否 |
| `@user_28275a78/dev-expert-pro` | `null` | 否 |
| `@user_e6857b8c/dev-expert-pro` | `icon-a7tps65ihb4c` | 是 |

**5 个不同 `icon_key` + 3 条上游 `iconUrl=None` 正确返回 `icon_key: null`（回退类型默认）**，第一轮「8 条按 slug 塌缩为 2 个键、3 条本应回退默认却显示他人图标」已消除。

界面取证（`dev-expert` 前 4 条：3 个不同上游图标 + 1 条类型默认）：

![SkillHub dev-expert 各自图标](../test-evidence/capability-icon-2026-12/r2-01-skillhub-devexpert-distinct-icons.png)

界面取证（`dev-expert-pro` 4 条：2 个不同上游图标 + 2 条类型默认）：

![SkillHub dev-expert-pro 各自图标](../test-evidence/capability-icon-2026-12/r2-02-skillhub-devexpertpro-distinct-icons.png)

### R2-2.3 旧 slug 键被拒（无别名 / 无双读）

以旧 slug 键 `dev-expert` 调用预览/导入：HTTP **404**，`code=CAPABILITY_EXTERNAL_ITEM_NOT_FOUND`，`detail=外部条目标识非法：canonicalName`。

### R2-2.4 同 slug 不同发布者：exists / 导入互不塌缩

- 导入 `@indiv-ebandao/dev-expert` 与 `@user_28275a78/dev-expert`（同 slug、不同发布者）→ 生成**两个独立能力**（`iy2j52ypyicr`、`vxih3ke7ytjf`），图标 sha256 不同（`256c7ca0…` vs `cd0da100…`），`business_capability_external_icon` 产生**两行独立映射**；
- 搜索结果中 `exists` 按 canonicalName 逐条判定（`@indiv-ebandao/dev-expert` = true，`@indiv-weishui/dev-expert` = false，同为 `dev-expert` slug）。

---

## R2-3. D-3 复测：上传新版本向导的图标入口

**结论：通过。**（第一轮 §4.6 记录 `hasIconEntry: false`。）

### R2-3.1 入口存在与文案

打开「上传新版」向导，DOM 实测：

- 标题：`上传技能新版本（上传→解析→扫描→草稿→发布）`
- 标签：`草稿图标（回显当前图标；可更换或删除，随本次保存注册）`
- 控件：`aria-label="替换图标"`、`aria-label="删除图标"`
- 提示：`支持 PNG/JPG/SVG，最大 512KB`（`hint512: true`）

### R2-3.2 图标回显

`<img alt="能力图标" src="blob:…">`，渲染 40×40，`naturalWidth×naturalHeight = 96×96`。**回显成立。**

![向导图标回显](../test-evidence/capability-icon-2026-12/r2-03-wizard-icon-echo.png)

### R2-3.3 512KB 限额与内联报错（同时为回归项）

注入 1922KB 合法 PNG：

- 内联报错：`图标大小不能超过 512KB（当前 1922KB）`，`role="alert"`，颜色 `rgb(220, 38, 38)`；
- **原图标保留**（`stillHasImg: true`，`natural 96x96`），未被破坏。

![向导图标超限报错](../test-evidence/capability-icon-2026-12/r2-04-wizard-icon-oversize-error.png)

### R2-3.4 删除 → 空态

点击「删除图标」后：`aria-label="上传图标"` 出现（虚线 `＋` 框，`border-style: dashed`，背景透明），`替换图标` / `删除图标` / `<img>` 全部消失。**空态不渲染类型默认**（符合 `CapabilityIconPicker` 口径）。

### R2-3.5 更换

选择 1448 B 合法 PNG 后：`替换图标` + `删除图标` 恢复，预览 `<img natural 96x96>`，无报错。

![向导图标更换](../test-evidence/capability-icon-2026-12/r2-05-wizard-icon-replaced.png)

### R2-3.6 取消 = 零孤儿资产

在「已选择新图标、未提交」状态下关闭向导：

- `SELECT COUNT(*) FROM business_capability_icon`：**297 → 297（不变）**；
- 孤儿资产（既不被 `business_capability.icon_key` 引用、也不被 `business_capability_external_icon` 引用）共 7 条，`created_at` 全部落在 13:50–14:57，**均早于本轮向导操作**，本轮未新增孤儿。

### R2-3.7 保存时注册 + 图标变化经 PUT info 回写

以 `version=2.3.0` + 制品 `r2-vxih3ke7ytjf-2.3.0.zip` 提交：

| 检查 | 结果 |
| --- | --- |
| 版本入库 | `business_capability_version` 新增 `2.3.0`，`archive_sha256=0109429d…`，扫描结论 `structural-pass`（条目 2／解压 165 字节） |
| 图标注册 | 新增 `icon-cmskbsjvkukd`，`origin=upload`，`byte_size=1448`，`content_type=image/png` |
| 资产总数 | 297 → **298**（恰好 +1） |
| PUT info 回写 | `business_capability.icon_key`：`icon-xjr4vshrhsip` → **`icon-cmskbsjvkukd`** |
| 展示字段保留 | `display_name=flm-expert`、`summary=---` 未被覆盖 |
| 读取面 | `GET /api/v1/capability-icons/icon-cmskbsjvkukd` → HTTP 200，`image/png`，1448 B |

卡片已显示新图标：

![PUT info 回写后卡片图标](../test-evidence/capability-icon-2026-12/r2-06-card-icon-after-put-info.png)

---

## R2-4. 暗色适配复验

**结论：部分通过（1 项观察，见 §R2-9 O-2）。** 按任务约定，本轮**不以对比度数值判失败**（第一轮 1.9:1 的结论不再作为判据）。

### R2-4.1 浅色：四类默认图标保持原 fill

浅色主题下实测 `svg[data-capability-icon]`：

| 类型 | viewBox | path 数 | 属性 fill | 计算 fill |
| --- | --- | --- | --- | --- |
| plugin | `0 0 1024 1024` | 1 | `#000000` | `rgb(0, 0, 0)` |
| skill | `0 0 1024 1024` | 1 | 无（继承） | `rgb(0, 0, 0)` |
| mcp | `0 0 1024 1024` | 2 | 无（继承） | `rgb(0, 0, 0)` ×2 |
| openapi | `0 0 1024 1024` | 2 | `#595959` ×2 | —（代码级，见 §R2-5） |

**浅色保持源文件原色，未被主题 token 改写。**

### R2-4.2 暗色：Tab 三类为浅色前景

切到深色（`localStorage.console_theme_mode='dark'`）后实测：

| 位置 | 类型 | 属性 fill | 计算前景 |
| --- | --- | --- | --- |
| Tab 插件 | plugin | `currentColor` | `rgb(230, 233, 239)` |
| Tab 技能（选中） | skill | `currentColor` | `rgb(177, 194, 213)` |
| Tab 连接器 | mcp | `currentColor` | `rgb(230, 233, 239)` |

**均为浅色前景，图形路径未变**（`d` 长度与浅色一致：plugin 642 / skill 1415 / mcp 234+440）。

![管理端暗色默认图标](../test-evidence/capability-icon-2026-12/r2-07-console-dark-default-icons.png)

### R2-4.3 暗色：卡片图标砖前景**非浅色**

`CapabilityIcon.tsx:84` 把图标砖前景设为 `color: token.colorPrimary`，暗色主题下该 token 计算值为 `rgb(29, 70, 144)`（深蓝），砖底为 `token.colorPrimaryBg = rgb(23, 38, 64)`：

![管理端暗色图标砖默认图标（放大）](../test-evidence/capability-icon-2026-12/r2-08-console-dark-brick-default-icon-zoom.png)

图形完整可辨，但**前景不是浅色**（深蓝配深蓝砖）。这是本轮唯一未达「暗色均为浅色前景」字面口径之处。F1 交付注释明确写「由容器现有图标前景 token 决定（虚线框/图标砖/Tab 各自既有前景）」，即实现按设计执行；**是否要求图标砖也改为浅色前景，属口径裁定**，本轮按约定不据对比度判失败。

### R2-4.4 客户端暗色：代码级证据（真机未验）

`recipes.css:215-256` 在 `[data-uw-brightness="dark"]` 下隐藏浅色 `<img>`、把同一 SVG 资产作 CSS 遮罩，`background-color: currentColor`。容器前景 token：

- 市场卡片图标砖 `.uw-market-card-icon { color: var(--uw-market-accent-text) }` → `--uw-action-primary-text`；
- 暗色块（`tokens.css:285-289`）`--uw-action-primary-text: #EDEDED`、`--uw-action-primary-soft: rgba(237,237,237,0.14)` → **浅色前景**；
- 设置页行图标用 `--uw-text-secondary`（暗色下为浅灰）。

**代码级判定：客户端暗色为浅色前景且图形不变（遮罩复用同一 `.svg` 资产）。** 客户端真机仍被 `osascript -25211` 阻塞，未截图取证。

---

## R2-5. SVG 逐字比对（用户原件 vs 两端）

**结论：通过。** 用户原件已存证于 `docs/test-evidence/capability-icon-2026-12/user-provided-svg/` 目录下的 `plugin.svg`、`skill.svg`、`mcp.svg`、`openapi.svg` 四个文件。

### R2-5.1 客户端四个 `.svg` 资产：字节级一致

| 文件 | 用户原件 sha256 | 客户端资产 sha256 | 结论 |
| --- | --- | --- | --- |
| `mcp.svg` | `b034d85f…` | `b034d85f…` | **一致** |
| `openapi.svg` | `928fedc4…` | `928fedc4…` | **一致** |
| `plugin.svg` | `66cbdba9…` | `66cbdba9…` | **一致** |
| `skill.svg` | `83450fdf…` | `83450fdf…` | **一致** |

### R2-5.2 管理端内联 SVG：viewBox / path / 浅色 fill 全部一致

- 四个类型 `viewBox` 均为 `0 0 1024 1024`，与原件一致；
- path `d` 字符串**逐字相同**（plugin 1 条、skill 1 条、mcp 2 条、openapi 2 条），程序化比对结果 `ALL_CONSOLE_PATHS_MATCH_USER = True`；
- 浅色 fill 与原件一致：plugin `#000000`、skill 无 fill、mcp 无 fill、openapi `#595959` ×2。

第一轮 §3.6「未验」项就此关闭。

---

## R2-6. 回归抽查

**结论：通过。**

| 回归项 | 期望 | 实测 | 结论 |
| --- | --- | --- | --- |
| 同步四态 | `created` / `refreshed` / `unchanged` / `version_added` 均工作 | `created`（首次同步）、`unchanged`（重复同步）、`refreshed`（图标变更后重同步）实测；`version_added` 由 `CapabilitySyncServiceTest.java:284` 与 `CapabilitySkillSyncIT.java:348` 覆盖，`make cloud-test` 退出码 0 | 通过 |
| 运营改名字段不被覆盖 | `display_name` / `summary` / `category_code` 保留 | `iy2j52ypyicr` 改名 `复验改名·编程专家` + 摘要 `复验用摘要` 后重同步，两字段均保留；`vxih3ke7ytjf` 经 D-3 PUT info 后 `flm-expert` / `---` 保留 | 通过 |
| 上传面 512KB 限额与内联报错 | 不变 | 见 §R2-3.3，1922KB → `图标大小不能超过 512KB（当前 1922KB）`，原图保留 | 通过 |
| API 响应仍无远程图标 URL | 只有 `icon_key` | 搜索响应键集合 = `{display_name, downloads, exists, external_id, icon_key, items, keyword, license, page, publisher, source, summary, total, version}`；正则扫描 `https?://` 命中 **0 条** | 通过 |

---

## R2-7. 门禁复跑（真实退出码）

| 门禁 | 命令 | 真实退出码 | 关键输出 | 结论 |
| --- | --- | --- | --- | --- |
| 管理端 | `make console-check` | **0** | `Test Files 47 passed (47)`；`pnpm typecheck` 无错 | 通过 |
| 客户端 | `make client-check` | **2 → 0** | 首跑 `1 failed \| 125 passed (126)`；重跑 `126 passed (126)` | 通过（首跑为无关抖动，见下） |
| 服务端 | `make cloud-test` | **0** | Flyway 校验 16 个迁移；`uwork_cloud_it` 库；surefire 全绿 | 通过 |
| 护栏 | `make guardrails` | **2** | `terms` 通过；`doc-links` 失败 | 历史遗留（7 个报告） |
| 护栏（单独） | `make dep-direction` | **0** | `GUARDRAIL-14 通过：依赖方向与官方边界无违规` | 通过 |
| 护栏（单独） | `make kernel-budget` | **0** | `GUARDRAIL-16 通过：产品层 20087，单文件最大 400/400` | 通过 |
| 护栏（单独） | `make client-retirement` | **0** | `客户端零双轨门通过` | 通过 |

### R2-7.1 `make client-check` 首跑失败的归因

首跑失败用例：`src/renderer/src/pages/__tests__/Chat.test.tsx > fix-f1：权限卡按请求派生与快照 lifecycle > 四轮反馈：USER_CONFIRM_RESULT 已翻 submitting 后 resume 失败，卡片回退可交互（不滞留已派发）`，报错 `Unable to find an accessible element with the role "button" and name /允许一次 读取文件/`。

归因：

- 失败文件 `Chat.test.tsx` 与其被测实现（权限卡 / `USER_CONFIRM_RESULT` / resume）**均不在本轮工作树改动清单内**（`git status` 的客户端改动仅 `InstalledList.tsx`、`Capabilities.tsx`、`settings/CapabilitiesPage.tsx`、`recipes.css`、`components/CapabilityDefaultIcon.tsx`、两个 `CapabilitiesIcon.test.tsx`）；
- 单独运行该用例：退出码 0；单独运行整个 `Chat.test.tsx`：退出码 0；
- 全量重跑 `make client-check`：退出码 **0**（126/126）。

判定：**全量负载下的时序抖动，与本轮图标整改无关**。

### R2-7.2 `make guardrails` doc-links 红的归因（维持历史归因）

失败项涉及且仅涉及 **7 个历史报告**，与第一轮完全一致：

1. `docs/reports/audit-client-ui-2026-11.md`
2. `docs/reports/audit-foundation-quality-2026-11.md`
3. `docs/reports/verify-capability-market-enhancement-2026-12.md`
4. `docs/reports/verify-client-console-systematic-remediation-2026-11.md`
5. `docs/reports/verify-client-ui-systematic-remediation-2026-11.md`
6. `docs/reports/verify-client-workspace-settings-center-2026-11.md`
7. `docs/reports/verify-foundation-remediation-2026-11.md`

**本报告 `acceptance-capability-icon-2026-12.md` 不在其中**；其 24 个证据路径引用经校验全部可解析。doc-links 红不阻断功能判据，但阻断「全量门绿」交付口径。

---

## R2-8. 维持未验项（不强行补）

| # | 未验项 | 原因 | 若补验能确立什么 |
| --- | --- | --- | --- |
| 1 | 客户端真机图标渲染（明暗两态） | `osascript` 辅助访问被拒（-25211）；按任务要求不重试 | 客户端市场页/设置页在真实 Electron 窗口中，资产图标与四类默认图标的实际渲染；§R2-4.4 目前仅代码级 |
| 2 | OpenAPI 类型默认图标的真实数据渲染 | OpenAPI 导入入口按判据 5 保持禁用；dev 库无 `source_type=openapi` 能力行 | `openapi` 默认图标在真实卡片上的明暗渲染（当前仅有单测 + SVG 逐字比对 + 代码级 fill 证据） |
| 3 | 存量目录条目图标回填 | dev 库本轮前 `business_capability` 为 0 行，无存量 | `ExternalIconService.findRegistered` 惰性补写路径在真实存量上的行为 |
| 4 | 搜索图标 8 秒超时 / 256 队列打满 | 未构造高延迟大批量场景 | `ExternalIconService:167-171`（队列已满）与 `:179-183`（批量超时）两条回退路径的实际表现（两条现已改为 `LOG.warn`，但未实测触发） |

---

## R2-9. 本轮观察项（不判失败）

| ID | 类别 | 描述 | 复现 | 期望 | 实际 | 是否阻断验收 |
| --- | --- | --- | --- | --- | --- | --- |
| O-1 | 实现 / 环境 | `findRegistered` 的「资产缺失视为未登记」契约与实现不符 | 使某 `icon_key` 的 DB 行存在但磁盘文件缺失（本次由进程工作目录切换导致），再搜索该条目 | 按注释：视为未登记 → 重新取图覆盖 | `CapabilityIconService.find` 只查 DB，映射被直接复用 → 读取面 404 → 前端回退类型默认，映射**不自愈** | 否（本轮为环境触发；已由 §R2-0.2 处置恢复） |
| O-2 | 视觉口径 | 管理端暗色下卡片图标砖前景非浅色 | 切深色主题，查看无图标能力的卡片图标砖 | 若「暗色均为浅色前景」适用于图标砖：应为浅色前景 | 前景 `rgb(29,70,144)`（`token.colorPrimary`），砖底 `rgb(23,38,64)`；图形完整可辨 | 否（按任务约定不据对比度判失败；F1 设计明确图标砖继承容器既有前景 token；属口径裁定） |
| O-3 | 环境 | `uwork.artifacts.dir` 默认为相对路径，随进程工作目录漂移 | 分别从仓库根与 `uwork-server/` 启动服务端 | 同一部署下资产根稳定 | 两次启动写入两个不同目录，DB 共用 → 后启动实例读不到先前资产 | 否（部署期约束；建议以绝对路径或固定工作目录启动） |

---

## R2-10. 逐项通过 / 失败 / 未验清单（第二轮）

### 通过（Pass）

1. D-1：3 条点名超限条目全部规范化登记（≤512KB / 长边 512px）并显示源站图标
2. D-1：失败路径 `WARN` 可见（构造真实失败，日志实测）
3. D-1：10 关键词 / 140+ 条目零失败扫描
4. D-2：`external_id` 全部为 canonicalName
5. D-2：8 条同 slug 条目 5 个不同 `icon_key`，无串号
6. D-2：3 条上游无图条目正确回退类型默认
7. D-2：旧 slug 键被拒（404 / `外部条目标识非法：canonicalName`）
8. D-2：同 slug 不同发布者导入产生两个独立能力 + 两行独立映射，`exists` 逐条判定
9. D-3：向导图标入口存在（标签 / 替换 / 删除 / 512KB 文案）
10. D-3：既有图标回显（`<img alt="能力图标">` 40×40 / natural 96×96）
11. D-3：更换图标生效
12. D-3：删除图标 → 虚线 `＋` 空态，不渲染类型默认
13. D-3：保存时注册新资产（`origin=upload`），资产数恰好 +1
14. D-3：图标变化经 PUT info 回写到 `business_capability.icon_key`
15. D-3：取消 = 零孤儿资产（297 → 297）
16. 暗色：Tab 三类（plugin / skill / mcp）为浅色前景且图形不变
17. 暗色：客户端代码级为浅色前景（`#EDEDED`），遮罩复用同一 SVG 资产
18. 浅色：四类默认图标保持源文件原 fill
19. SVG 逐字比对：客户端四个资产与用户原件字节级一致
20. SVG 逐字比对：管理端内联 SVG 的 viewBox / 全部 path `d` / 浅色 fill 与原件一致
21. 回归：同步 `created` / `refreshed` / `unchanged` 实测；`version_added` 由单测 + IT 覆盖且 `cloud-test` 绿
22. 回归：运营改名 `display_name` / `summary` 不被覆盖
23. 回归：上传面 512KB 限额与内联报错不变，原图保留
24. 回归：API 响应无远程图标 URL（正则命中 0）
25. 门禁：`make console-check` 退出码 0（47/47）
26. 门禁：`make cloud-test` 退出码 0
27. 门禁：`make client-check` 重跑退出码 0（126/126）
28. 门禁：护栏 `terms` / `dep-direction` / `kernel-budget` / `client-retirement` 均退出码 0

### 部分通过（Partial）

1. **暗色适配** — Tab 与客户端达标；**管理端卡片图标砖前景为深蓝 `rgb(29,70,144)`，非浅色前景**（观察 O-2）

### 失败（Fail）

1. `make guardrails` 退出码 2（doc-links）— 维持历史归因：7 个历史报告的 `assets/**` 引用失效，均非本轮改动文件；本报告不在其中

### 未验（Not verified）

1. 客户端真机图标渲染（阻塞：`osascript` -25211，按要求不重试）
2. OpenAPI 类型默认图标的真实数据渲染（导入入口禁用，无 `openapi` 数据）
3. 存量目录条目图标回填（无存量数据）
4. 搜索图标 8 秒超时 / 256 队列打满两条回退路径

---

## R2-11. 结论

第一轮的 2 项必修缺陷已全部修复并复验通过：

- **D-1**（上游合法图标被本地限额静默丢弃）→ 超限图标经 `normalizeSynced` 规范化后登记，3 条点名条目全部落库并显示；失败路径由 `debug` 提升为 `warn`，可观测。
- **D-2**（同 slug 多条目图标串号）→ 身份键改为 `namespace.canonicalName`，8 条同 slug 条目各自解析，上游无图条目正确回退；旧 slug 键被拒，无别名、无双读。

**D-3 范围缺口**已由实现补齐：上传新版本向导具备图标回显 / 更换 / 删除 / 512KB 文案 / 保存时注册 / PUT info 回写，取消零孤儿资产。

**暗色适配**在 Tab 与客户端达标；管理端卡片图标砖前景为深蓝（非浅色），列为观察 O-2，不阻断验收。

**门禁**：`console-check` / `cloud-test` / `client-check`（重跑）均为退出码 0；`guardrails` 仍因 7 个历史报告的 doc-links 为红，阻断「全量门绿」交付口径但不阻断功能判据。

**复验结论：通过。** 待裁定项：观察 O-2（暗色图标砖前景口径）。维持未验项 4 项：客户端真机、OpenAPI 真实数据渲染、存量回填、超时/队列打满。

---

# 第三轮复验（2026-12-04 · 图标砖两态 + O-2 暗色前景）

## R3-0. 复验总结论

**功能判据全部通过；门禁项 1 项新增失败、1 项因并行写入阻塞未验。**

- **观察 O-2 已关闭**：管理端暗色默认图标砖前景实测 `rgb(230,233,239)`（`token.colorText`），不再是第二轮的 `rgb(29,70,144)`；浅色保持 `token.colorPrimary`。
- **图标砖两态（资产直渲 / 默认软底砖）在管理端全部 5 个入口实测一致**：目录行、能力卡、详情抽屉、图标选择器触发器、编辑信息预览。
- **客户端两态做代码级 + 资产级核验通过**（`--asset` 透明底零圆角覆盖、默认态软底保留、F1 暗色遮罩规则未被破坏、我的能力页行图标直渲），**真机仍未验**（按要求不重试 `osascript`）。
- **回归抽查 6 项全通过**，含「取消 = 零新增孤儿」与「重复同步 `refreshed` / `unchanged` 仍工作」。
- **门禁新增失败**：`make kernel-budget` 真实退出码 **2**（`GUARDRAIL-16 失败：单文件超 400：app.py(412)`）。该失败**与本轮图标交付无关**，由并行会话对 `uwork-client/backend/uwork_kernel/` 的在途改动引入（详见 R3-7.3）。
- **门禁阻塞未验**：`make client-check` 因并行会话在复验期间持续写入客户端前端（15:43:36 / 15:44:05）而**无法归属到任何确定构建**，本轮不跑、不引用第二轮绿结果（详见 R3-7.4）。

### R3-0.1 被验构建指纹

| 面 | 关键文件 | mtime | 早于本轮走查起点（≈15:26） |
| --- | --- | --- | --- |
| 管理端 | `uwork-console/src/components/CapabilityIcon.tsx` | 15:25:12 | 是 |
| 管理端 | `uwork-console/src/components/__tests__/CapabilityIcon.test.tsx` | 15:25:12 | 是 |
| 管理端 | `uwork-console/src/theme/market.css` | 15:13:29 | 是 |
| 管理端 | `uwork-console/src/components/capability/CapabilityIconPicker.tsx` | 15:02:32 | 是 |
| 客户端前端 | `pages/Capabilities.tsx` | 15:02:40 | 是 |
| 客户端前端 | `theme/recipes.css` | 15:02:46 | 是 |
| 客户端前端 | `pages/settings/CapabilitiesPage.tsx` | 13:30:43 | 是 |
| 服务端 | `catalog/service/CapabilityIconService.java` | 14:42:58 | 是 |
| 服务端 | `catalog/service/ExternalIconService.java` | 14:40:02 | 是 |

管理端与服务端在本轮走查期间**无写入**，因此第 1/2/4 项的浏览器与接口证据可归属到上表构建。

### R3-0.2 环境

沿用第二轮自启环境，未重启任何进程：服务端 `:8081`、管理端 Vite `:5181`（热更新已含新改动）、客户端 electron-vite `:5173`；`GET /actuator/health` 200。浏览器走查用 chrome-devtools MCP，页面 `http://localhost:5181/ops/capability-market?tab=skills`，运营凭证 `super@uwork.io` / `UWork@2026`。走查结束后管理端主题已恢复为浅色（`localStorage.console_theme_mode='light'`）。

授权边界遵守：只验证不修代码；未提交 / push / checkout / reset；未执行 `cloud-db-reset`；未新增前端页面级测试。

---

## R3-1. 清单 1：管理端浅色 · 图标砖两态（浏览器实测）

**期望**：有源站图标的条目图片直渲、无背景框、无内边距、不裁切、占满 36px 图标位；无图条目仍为软底砖 + 默认 SVG；能力卡 / 详情抽屉 / 图标选择器预览 / 编辑信息预览同口径。

**实际**：全部符合。

### R3-1.1 计算样式取证（资产态，全部资产条目一致）

| 属性 | 实测值 |
| --- | --- |
| 容器包围盒 | `36 × 36` |
| `background-color` | `rgba(0, 0, 0, 0)` |
| `background-image` | `none` |
| `border-radius` | `0px` |
| `overflow` | `visible` |
| `padding` | `0px` |
| `border` | `0px none` |
| `<img>` 包围盒 | `36 × 36` |
| `<img>` `object-fit` | `contain` |
| `<img>` `padding` / `border-radius` | `0px` / `0px` |

### R3-1.2 计算样式取证（默认态，无图条目）

| 属性 | 实测值 |
| --- | --- |
| `background-color` | `rgb(216, 223, 230)`（`colorPrimaryBg` 软底） |
| `border-radius` | `8px`（`borderRadiusLG`） |
| `overflow` | `hidden` |
| 内联 SVG | `24 × 24`，`viewBox="0 0 1024 1024"` |

### R3-1.3 用户截图同名条目逐条核对

| 条目 | 态 | 实测 |
| --- | --- | --- |
| `ima-skills` | 资产 | 自然尺寸 96×96 → 渲染 36×36，直渲 |
| `反诈专家` | 资产 | 同上 |
| `文章去AI味工具` | 资产 | 同上 |
| `anti-fraud`（`@user_814dbe54/anti-fraud`） | 默认 | 软底砖 + 默认 SVG（上游无图，正确回退） |

![目录行资产图标直渲（浅色）](../test-evidence/capability-icon-2026-12/r3-01-catalog-light-asset-direct.png)

![目录行点名条目两态（浅色）](../test-evidence/capability-icon-2026-12/r3-02-catalog-light-named-rows.png)

### R3-1.4 其余入口同口径

| 入口 | 图标位 | 资产态实测 | 默认态实测 |
| --- | --- | --- | --- |
| 能力卡 | 36px | 透明底 / 半径 0 / img 36×36 contain | 软底砖 + 默认 SVG |
| 详情抽屉 | 28px | 同口径 | 同口径 |
| 编辑信息 · 图标选择器预览 | 40×40 | 透明底 / 半径 0 / `alt="能力图标"` / 删除角标在位 | — |
| 注册表单 · 选择器触发器 | 40×40 | 选中后透明底 / 半径 0 | 虚线 `＋` 空态 |

![能力卡两态（浅色）](../test-evidence/capability-icon-2026-12/r3-03-cards-light-two-states.png)

![详情抽屉两态（浅色）](../test-evidence/capability-icon-2026-12/r3-04-drawer-light-two-states.png)

![编辑信息 · 选择器预览（浅色）](../test-evidence/capability-icon-2026-12/r3-05-editinfo-light-picker-preview.png)

**结论：通过。**

---

## R3-2. 清单 2：管理端暗色 · O-2 默认图标砖前景

**期望**：默认图标砖前景实测 `rgb(230,233,239)`（`#E6E9EF`），不再是 `rgb(29,70,144)`；资产图标不受影响。

**实际**：三处入口全部实测 `rgb(230,233,239)`。

| 入口 | 容器 `color` | SVG path 计算 `fill` | 砖底 `background-color` |
| --- | --- | --- | --- |
| 能力卡 | `rgb(230, 233, 239)` | `rgb(230, 233, 239)` | `rgb(23, 38, 64)` |
| 详情抽屉 | `rgb(230, 233, 239)` | `rgb(230, 233, 239)` | `rgb(23, 38, 64)` |
| 目录行 | `rgb(230, 233, 239)` | `rgb(230, 233, 239)` | `rgb(23, 38, 64)` |

`rgb(29,70,144)` 在暗色默认砖上**零命中**。资产条目不受影响：目录 20 行中 18 行为资产态，仍为透明底 / 半径 0 / img 36×36。

![能力卡两态（暗色）](../test-evidence/capability-icon-2026-12/r3-06-cards-dark-two-states.png)

![详情抽屉默认砖（暗色）](../test-evidence/capability-icon-2026-12/r3-07-drawer-dark-default-brick.png)

![目录行点名条目（暗色）](../test-evidence/capability-icon-2026-12/r3-08-catalog-dark-named-rows.png)

实现口径（`uwork-console/src/components/CapabilityIcon.tsx`）：

```tsx
color: resolved === 'dark' ? token.colorText : token.colorPrimary
```

**结论：通过。观察 O-2 关闭。**

---

## R3-3. 清单 3：客户端两态（代码级 + 资产级，真机未验）

**期望**：`CapabilityIconMark` 与市场卡 / 详情 44px 的 `--asset` 覆盖（透明底零圆角）、默认态软底保留、暗色遮罩机制未被两态改动破坏；我的能力页行图标直渲。

**实际**：代码级与资产级全部符合；真机未验。

### R3-3.1 `CapabilityIconMark`（`pages/Capabilities.tsx:86-102`）

```tsx
const asset = dataUrl !== null;
<span className={`${className} uw-capability-icon--${asset ? "asset" : "default"}`} aria-hidden="true">
  {asset ? <img src={dataUrl} alt="" draggable={false}
                 style={{width:"100%",height:"100%",objectFit:"contain"}} />
    : <CapabilityDefaultIcon type={capabilityDisplayType(item.kind, item.source_type)} size={24} />}
</span>
```

调用点：市场卡 `className="uw-market-card-icon"`（第 219 行）；详情 `className="uw-market-card-icon uw-market-detail-icon"`（第 281 行，44px）。

### R3-3.2 `--asset` 覆盖（`theme/recipes.css:200-262`，`git diff` 已确认为本轮未提交改动）

```css
.uw-market-card-icon.uw-capability-icon--asset { background: transparent; border-radius: 0; }
```

该 2 类选择器优先级高于 `.uw-market-detail-icon`（第 471 行，44px + `--uw-radius-md`），因此详情 44px 图标位在资产态同样透明底零圆角、img 100%×100% contain。

### R3-3.3 默认态软底保留

`recipes.css` 中**不存在** `.uw-capability-icon--default` 的覆盖规则，默认态仍走 `.uw-market-card-icon` 基线（`background: var(--uw-market-accent-soft)`、`border-radius: var(--uw-market-icon-radius)`）。软底未被两态改动破坏。

### R3-3.4 F1 暗色遮罩机制完好

```css
.uw-cap-default-icon-dark { display: none; }
[data-uw-brightness="dark"] .uw-cap-default-icon-light { display: none; }
[data-uw-brightness="dark"] .uw-cap-default-icon-dark {
  display: inline-block; width: 100%; height: 100%;
  background-color: currentColor;
  -webkit-mask: var(--uw-cap-default-icon-src) center / contain no-repeat;
          mask: var(--uw-cap-default-icon-src) center / contain no-repeat; }
```

`git diff` 确认 F1 与 F2 改动共存于同一未提交工作树，遮罩规则未被两态改动删除或改写；`--uw-cap-default-icon-src` 四类资产 URL 仍指向 `assets/capability-icons/{plugin,skill,mcp,openapi}.svg`。

### R3-3.5 我的能力页行图标

`pages/settings/CapabilitiesPage.tsx:120-137` `CapabilityRowIcon`：有 `icon_key` 时直渲 `<img>`（`width/height: 100%` + `objectFit: contain`），无则回退 `CapabilityDefaultIcon`。容器 `.uw-model-row-icon`（`pages/settings.css:55-64`）为 32px、**无背景**，与直渲口径一致。

### R3-3.6 资产级与测试级

- 客户端 `capability-icons/` 四个 SVG 与用户原件字节级一致（第二轮已逐字比对，本轮未改动该目录）。
- 客户端两处 `CapabilitiesIcon.test.tsx`（`pages/__tests__/`、`pages/settings/__tests__/`）断言 `uw-capability-icon--asset` / `--default` 两态类名。

**结论：代码级 + 资产级通过；真机未验（阻塞：`osascript` 辅助访问被拒，按要求不重试）。**

---

## R3-4. 清单 4：回归抽查

| # | 场景 | 期望 | 实际 | 状态 |
| --- | --- | --- | --- | --- |
| 4.1 | 注册/编辑表单 ＋ 框 | 虚线空态可点 | `aria-label="上传图标"`，40×40，`1px dashed rgb(212,218,225)`，半径 10px | 通过 |
| 4.2 | 512KB 文案 | 提示常驻 | 页面文案 `支持 PNG/JPG/SVG，最大 512KB` 在位 | 通过 |
| 4.3 | 超限文件 | 内联报错、保留原图与 ＋ 框 | 1968128 B 文件 → 报错 `图标大小不能超过 512KB（当前 1922KB）`，色 `rgb(220,38,38)`，＋ 框保留 | 通过 |
| 4.4 | 合法文件 | 可替换、可删除 | 出现「替换图标」+「删除图标」 | 通过 |
| 4.5 | 取消编辑 | 零新增孤儿资产 | 资产 391 → 391，能力 14 → 14，孤儿 7 → 7（**零新增**） | 通过 |
| 4.6 | 保存时注册 | 新资产落库并回写 `icon_key` | 新资产 `icon-mwhgrruomgpz`（`origin=upload` / `byte_size=1436` / `image/png`）；能力 `k3d7s5q23act` 的 `icon_key` 由 `icon-7tfxvah7wxsl` → `icon-mwhgrruomgpz`；资产 391 → 392；`display_name` 未被覆盖；toast `能力信息已更新` | 通过 |
| 4.7 | 重复同步 `unchanged` | 无变化条目仍为 `unchanged` | `@indiv-ebandao/dev-expert`、`@ake/dev-god` 均 `unchanged` | 通过 |
| 4.8 | 重复同步 `refreshed` | 图标变化触发 `refreshed` 且不新增版本 | `@user_28275a78/dev-expert` → `refreshed`；`icon_key` `icon-cmskbsjvkukd` → `icon-sdpmelmzhsud`；无新版本；能力数仍 14 | 通过 |
| 4.9 | 搜索响应无远程 URL | http(s) 命中 0、无 `icon_url` | 正则命中 **0**，响应体无 `icon_url` 字段 | 通过 |

服务端判定口径未变（`CapabilitySyncService.java:380-381`）：

```java
String result = versionAdded ? "version_added"
        : (iconChanged || versionChanged || licenseChanged ? "refreshed" : "unchanged");
```

![注册表单 ＋ 框空态](../test-evidence/capability-icon-2026-12/r3-09-register-form-plus-box.png)

![注册表单图标选中态](../test-evidence/capability-icon-2026-12/r3-10-register-form-icon-selected.png)

**结论：通过。**

---

## R3-5. 清单 5：门禁（真实退出码）

### R3-5.1 本轮实跑

| 门禁 | 命令 | 真实退出码 | 关键输出 | 结论 |
| --- | --- | --- | --- | --- |
| 管理端 | `make console-check` | **0** | `Test Files 47 passed (47)` / `Tests 368 passed (368)` / 210.74s | 通过 |
| 护栏（整体） | `make guardrails` | **2** | `make: *** [doc-links] Error 1`（首个失败即停） | 失败（历史归因） |
| 护栏 · terms | `make terms` | 0 | `GUARDRAIL-06 通过` | 通过 |
| 护栏 · dep-direction | `make dep-direction` | 0 | — | 通过 |
| 护栏 · kernel-budget | `make kernel-budget` | **2** | `GUARDRAIL-16 失败：单文件超 400：app.py(412)` | **失败（本轮新增）** |
| 护栏 · client-retirement | `make client-retirement` | 0 | — | 通过 |

### R3-5.2 doc-links 维持历史归因

`make guardrails` 仍停在 `doc-links`，失败清单与第二轮**完全一致**，为 7 个历史报告的 `assets/**` 引用失效：

`audit-client-ui-2026-11.md`、`audit-foundation-quality-2026-11.md`、`verify-capability-market-enhancement-2026-12.md`、`verify-client-console-systematic-remediation-2026-11.md`、`verify-client-ui-systematic-remediation-2026-11.md`、`verify-client-workspace-settings-center-2026-11.md`、`verify-foundation-remediation-2026-11.md`。

本报告在失败清单中的命中数为 **0**，即本轮新增内容未引入新的 doc-links 失效。

### R3-5.3 kernel-budget 新增失败（与图标交付无关）

复现：

```bash
cd /Users/flonchou/Code/GitCode/uwork
make kernel-budget          # EXIT=2
# GUARDRAIL-16 失败：单文件超 400：app.py(412)
```

归因取证：

| 项 | 值 |
| --- | --- |
| 文件 | `uwork-client/backend/uwork_kernel/app.py` |
| 行数 | 412（阈值 `SINGLE_FILE_LIMIT = 400`） |
| mtime | `2026-12-04 15:39:34`（**晚于**第二轮报告 15:21:55，且在本轮走查期间） |
| `git status` | ` M uwork-client/backend/uwork_kernel/app.py` |
| `git diff --stat` | `1 file changed, 14 insertions(+), 1 deletion(-)` |
| 改动内容 | 接入 `ReferenceDirectory` / `CapabilityRoundMiddleware`（`capability_references.py`、`capability_round.py`），并把 `pref_defaults(server_url)` 上移 |

该改动**不含任何图标相关代码**，属并行会话在途的「能力引用 / 回合中间件」功能。第二轮同门禁为退出码 0（「单文件最大 400/400」），本轮变红。

同时 `git status` 显示客户端内核另有 18 个文件被修改（`attachment_*`、`chat_*`、`billing_gate.py`、`db.py`、`local_schema.sql`、`capability_assembly.py`、`installer_links.py`、`monitor_resources.py`、`official_messages.py`、`pending_reply_store.py` 等），均为同一并行会话的在途改动。

**处置**：只报告不修复（按授权边界）。该项**不阻断图标功能判据**，但阻断「全量门绿」交付口径。

### R3-5.4 client-check / cloud-test 归属判定

| 门禁 | 前提「自第二轮后无改动」是否成立 | 本轮处置 |
| --- | --- | --- |
| `make cloud-test`（`uwork-server`） | **成立** — `find uwork-server/src -newermt "2026-12-04 15:21:55"` 无命中 | 引用第二轮绿结果（surefire XML：`files 58 / tests 394 / failures 0 / errors 0 / skipped 0`），本轮有效 |
| `make client-check`（`uwork-client/frontend`） | **不成立** — `src/shared/chat-capabilities.ts` mtime `15:43:36`、`src/main/chat-monitor-projection.ts` mtime `15:44:05`，均晚于第二轮报告，且在复验进行中持续写入 | **未验（阻塞）**，不跑、不引用第二轮绿结果 |

不跑 `client-check` 的理由：目标构建在复验期间处于并行写入状态，跑出的任何红/绿都无法归属到确定构建，且可能与并行会话互相干扰。需在并行会话收口、客户端工作树稳定后重跑。

---

## R3-6. 清单 6：维持未验项（不补）

| # | 未验项 | 原因 |
| --- | --- | --- |
| 1 | 客户端真机图标渲染（含两态与暗色遮罩） | Electron 辅助访问 `osascript` -25211，按要求不重试；本轮以代码级 + 资产级替代 |
| 2 | OpenAPI 类型默认图标的真实数据渲染 | 导入入口禁用，无 `openapi` 数据 |
| 3 | 存量目录条目图标回填 | 无存量数据 |
| 4 | 搜索图标 8 秒超时 / 256 队列打满两条回退路径 | 需构造极端上游条件，本轮不补 |

---

## R3-7. 本轮新增观察（不判失败）

1. **历史残留**：`bikkkt2mfhv5` 的 `source_external_id = multi-search-engine`（旧 slug 键），为第二轮之前的历史数据，不在本轮范围。
2. **测试数据变更**：本轮回归把 `k3d7s5q23act` 的图标改为 `icon-mwhgrruomgpz`、把 `vxih3ke7ytjf` 的图标改为 `icon-sdpmelmzhsud`（经 `refreshed` 同步）。资产数 391 → 393（含 1 条替换测试产生的孤儿），能力数保持 14。
3. **并行会话写入**：复验期间检测到客户端内核与客户端前端持续被另一会话修改（`app.py` 15:39:34、`chat-capabilities.ts` 15:43:36、`chat-monitor-projection.ts` 15:44:05）。本轮所有管理端 / 服务端证据均在写入发生前采集，不受影响。

---

## R3-8. 逐项通过 / 失败 / 未验清单（第三轮）

### 通过（Pass）

1. 清单 1：管理端浅色资产图标直渲（36×36 / 透明底 / 半径 0 / 无内边距 / 不裁切），计算样式实测
2. 清单 1：管理端浅色默认态仍为软底砖 + 默认 SVG
3. 清单 1：用户截图同名条目逐条核对（`ima-skills` / `反诈专家` / `文章去AI味工具` 资产态；`anti-fraud` 默认态）
4. 清单 1：能力卡 / 详情抽屉 / 图标选择器预览 / 编辑信息预览同口径
5. 清单 2：管理端暗色默认砖前景 `rgb(230,233,239)`（卡片 / 详情 / 目录三处）
6. 清单 2：暗色资产图标不受影响（18/20 目录行仍透明底直渲）
7. 清单 2：观察 O-2 关闭
8. 清单 3：客户端 `--asset` 覆盖透明底零圆角（市场卡 36px + 详情 44px）
9. 清单 3：客户端默认态软底保留（无 `--default` 覆盖规则）
10. 清单 3：客户端 F1 暗色遮罩规则完好（`git diff` 确认）
11. 清单 3：我的能力页行图标直渲（`.uw-model-row-icon` 32px 无背景）
12. 清单 3：客户端四个 SVG 资产与两态类名断言在位
13. 清单 4：＋ 框 / 512KB 文案 / 超限内联报错 / 合法文件替换删除
14. 清单 4：取消 = 零新增孤儿（资产 391 → 391）
15. 清单 4：保存时注册 + `icon_key` 回写 + `display_name` 不被覆盖
16. 清单 4：重复同步 `unchanged` ×2 + `refreshed` ×1（无新增版本）
17. 清单 4：搜索响应 http(s) URL 命中 0、无 `icon_url`
18. 清单 5：`make console-check` 真实退出码 0（47 文件 / 368 用例）
19. 清单 5：`make terms` / `make dep-direction` / `make client-retirement` 退出码 0
20. 清单 5：`make cloud-test` 引用第二轮绿结果有效（服务端本轮零改动，已 `find` 取证）

### 失败（Fail）

1. `make kernel-budget` 真实退出码 **2** — `GUARDRAIL-16 失败：单文件超 400：app.py(412)`。可复现：`cd /Users/flonchou/Code/GitCode/uwork && make kernel-budget`。归因：并行会话在途改动（`app.py` mtime 15:39:34，`git diff --stat` = +14/−1，内容为 `ReferenceDirectory` / `CapabilityRoundMiddleware` 接入），**与本轮图标交付无关**；不阻断图标功能判据，阻断「全量门绿」口径。
2. `make guardrails` 真实退出码 **2** — 维持历史归因：7 个历史报告 doc-links 失效，与第二轮清单完全一致，本报告不在其中。

### 未验（Not verified）

1. **客户端真机图标渲染**（含两态与暗色遮罩）— 阻塞：`osascript` -25211，按要求不重试；本轮以代码级 + 资产级替代
2. **`make client-check`** — 阻塞：并行会话在复验期间持续写入客户端前端（`chat-capabilities.ts` 15:43:36、`chat-monitor-projection.ts` 15:44:05），目标构建不稳定，结果无法归属；不引用第二轮绿结果
3. OpenAPI 类型默认图标的真实数据渲染（导入入口禁用，无 `openapi` 数据）
4. 存量目录条目图标回填（无存量数据）
5. 搜索图标 8 秒超时 / 256 队列打满两条回退路径

---

## R3-9. 结论

第三轮复验的**功能判据全部通过**：

- **图标砖两态**在管理端 5 个入口（目录行 / 能力卡 / 详情抽屉 / 选择器触发器 / 编辑信息预览）实测一致；资产态直渲占满图标位、无底无内边距不裁切，默认态保留主题软底砖。
- **O-2 已关闭**：管理端暗色默认图标砖前景实测 `rgb(230,233,239)`，浅色保持 `token.colorPrimary`；资产图标不受影响。
- **客户端两态**在代码级与资产级核验通过（`--asset` 透明底零圆角覆盖、默认态软底保留、F1 暗色遮罩未被破坏、我的能力页行图标直渲），真机仍未验。
- **回归抽查 9 项全通过**，含零新增孤儿与 `refreshed` / `unchanged` 重复同步。

**门禁**：`console-check` 退出码 0；`terms` / `dep-direction` / `client-retirement` 退出码 0；`cloud-test` 引用第二轮绿结果有效（服务端本轮零改动）。**新增失败 1 项**：`kernel-budget` 因并行会话在途改动 `app.py`（412 行 > 400）变红，与图标交付无关；`guardrails` 仍因 7 个历史报告 doc-links 为红。**阻塞未验 1 项**：`client-check` 因客户端前端被并行写入而无法归属到确定构建。

**复验结论：图标整改功能面通过（第三轮）。** 门禁面待并行会话收口后补跑 `client-check` 与 `kernel-budget`。维持未验项 5 项：客户端真机、`client-check`、OpenAPI 真实数据渲染、存量回填、超时/队列打满。
