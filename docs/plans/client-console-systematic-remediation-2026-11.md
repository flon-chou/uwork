# 客户端与管理端系统整改实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: 使用 superpowers:executing-plans 按任务逐项实施。步骤使用复选框（`- [ ]`）记录；每批以可独立测试的交付收口。用户已明确不默认派生子代理，因此本计划默认当前会话串行执行。
> 代码基线：`main@2ecb248`（2026-11-27）。本文件只规划，不授权修改数据库、提交、推送或合并。

**Goal:** 修复客户端会话/工作空间/模型可用性阻断，重做管理端固定外壳与系统配置信息架构，分离客户端已安装管理与市场，删除多余页面信息，并统一两端视觉与验收证据。

**Architecture:** 不新增服务、不新增依赖。沿用 Electron/React/AntD、Python/FastAPI/AgentScope、Spring Boot/MySQL 现有边界。按四个可独立回滚的批次推进：先恢复正确性，再改管理端结构，再改客户端信息架构，最后统一视觉与守护测试。所有口径先回写设计正文，再按 TDD 实施。

**Tech Stack:** Electron 45、React 19、AntD 6.7.1、AntD X 2.10.0、TanStack Query 5、Vitest 5；Python 3.12、FastAPI、AgentScope 2.0.12（钉版）；Java 25、Spring Boot 4.1、MySQL 8、Flyway。

**Spec:**
- `docs/design/client-ui.md`、`docs/design/client.md`
- `docs/design/console-ui.md`、`docs/design/platform.md`
- `docs/design/software-design.md` §2.7.2、§8.13、§9.2、§9.4
- `docs/design/glossary.md`
- 前序证据：`docs/reports/verify-client-workspace-settings-center-2026-11.md`

## Global Constraints

- 文档与代码注释一律中文；修改当前口径直接回写需求与设计正文，不叠加平行修订稿。
- 新术语先登记 `docs/design/glossary.md`；界面文案禁止出现 `§`、`US-*`、`REQ-*`、`D-*`、`Q-*`、`P-*` 等内部编号。
- AgentScope 严格钉版 2.0.12；禁止导入官方私有模块、禁止 monkeypatch。
- 渲染层禁止导入 electron；新增 IPC 必须先登记 `software-design.md`，且只经 preload 白名单暴露。
- 本地库改表仍按开发期“改 `local_schema.sql` 并重建库”执行；已有账号库的备份、移动、重建必须由用户明确授权，计划本身不授权删库或改库。
- 云端表结构只改 Flyway 新迁移；本计划默认不改云端表结构。
- 管理端沿用 AntD token 单源；结构性布局样式可写入 `global.css`，业务页不得新增平行主题或硬编码色值。
- 客户端组件层零色值字面量；静态样式进入类与 token，只有数据驱动的动态值允许带标注内联。
- 零双轨：被替代的 Tab、页面、组件直接删除，不留兼容别名或隐藏分支。
- 每项先写失败测试并确认失败原因，再写最小实现；测试命令必须使用仓库真实工具链。
- 提交与推送只在用户显式授权后执行；未授权时保留工作区改动，不 commit。
- 实施前创建独立工作树并复核基线；不得触碰其他会话的未提交文件。
- 证据层级：组件测试 < Chromium 预览审计 < 真实 Electron/真实浏览器。主进程、IPC、滚动和指针问题必须有真实窗口证据。

---

## 0. 范围、追溯与批次

### 0.1 问题追溯

| 编号 | 问题 | 任务 | 验收证据 |
|---|---|---|---|
| R1 | `/v1/spaces` 因旧库缺 `icon/color` 返回 500，连带会话列表失败 | T1 | 旧库被明确拒绝；新库正常；真实 Electron 会话/空间列表恢复 |
| R2 | 云端模型目录不可达时仍把官方卡显示为可用 | T2 | 目录不可达时模型 pill、发送、Enter 全部禁用 |
| R3 | 侧栏展开按钮鼠标点击无效且样式过重 | T3 | 真实指针点击展开；纯图标；无边框/投影 |
| R4 | 管理端侧栏与顶栏随文档滚动 | T4 | 1280/375px 下侧栏、顶栏固定，主内容独立滚动 |
| R5 | “协同配置”命名与双层标题不符合目标结构 | T5 | 单一“系统配置”h1；左侧二级导航；右侧配置卡片 |
| R6 | 专家/能力的已安装管理与市场混在一起 | T6 | 市场无“已安装”Tab；独立“我的能力”页承载管理动作 |
| R7 | 客户端套餐页价格表与精算器多余 | T7 | 套餐页无价格表、精算器、空表头；游客文案同步 |
| R8 | 内部编号、技术字段和占位页泄漏到界面 | T8 | 指定页面无内部编号；审计占位入口退役 |
| R9 | 内容层级、对齐、字重、主次操作、间距、阴影不统一 | T9 | 共享组件/token 测试＋亮暗截图 |
| R10 | 缺少真实浏览器与回归证据 | T10 | `make check`、客户端审计、真实 Electron、管理端浏览器清单 |

### 0.2 合入批次与依赖

| 批次 | 任务 | 出口条件 | 建议提交信息 |
|---|---|---|---|
| 0 | T0 设计回写与工作树准备 | 术语/链接护栏通过；用户确认数据库处置方式 | `docs: 回写客户端与管理端系统整改口径` |
| 1 | T1～T3 P0 正确性 | 内核/客户端目标测试通过；真实 Electron 三项阻断复验通过 | `fix(client): 修复本地数据结构与模型可用性边界` |
| 2 | T4～T5 管理端结构 | 控制台测试/构建通过；1280/375px 浏览器走查通过 | `refactor(console): 固定外壳并重构系统配置` |
| 3 | T6～T8 客户端信息架构 | 客户端测试/构建通过；市场、我的能力、套餐页走查通过 | `refactor(client): 分离能力管理并删除多余页面信息` |
| 4 | T9～T10 视觉与证据收口 | `make check`、界面审计、真实窗口验收全部通过 | `refactor(ui): 统一视觉系统并补齐验收证据` |

依赖：T1～T9 均依赖 T0；T2 与 T3 可在 T1 后并行；T5 依赖 T4；T6 与 T7 可并行；T9 依赖 T6、T7、T8；T10 依赖全部任务。每批完成后停下复核，不把下一批可选清理捆进当前修复。

### 0.3 数据库处置边界

T1 只增加“结构不兼容时明确失败”的保护，不自动迁移、不自动删库。开发账号库恢复需用户在以下两条路径中明确选择：

1. **推荐：备份后重建开发库**。先完整备份 `platform.db`，再移动旧库，重启客户端由初始化脚本创建新库；会丢失该库内未被备份恢复的业务数据。
2. **保留数据：另行编写一次性迁移方案**。仅新增 `icon/color` 两列并回填 `NULL`，先写迁移测试与回滚脚本，经用户批准后执行；本计划不预设生产迁移链。

在用户选择前，T1 只实施保护与测试，不执行任何数据库处置命令。

---

## 1. File Structure

| 单元 | 文件 | 职责 |
|---|---|---|
| 本地结构保护 | `uwork-client/backend/uwork_kernel/db.py`、`tests/test_db_compat.py` | 新库初始化后校验关键列；旧库返回明确 `LOCAL_SCHEMA_INCOMPATIBLE` |
| 模型可用性边界 | `uwork-client/frontend/src/renderer/src/pages/Chat.tsx`、`components/ChatComposer.tsx`、`components/ModelPicker.tsx` 及测试 | `overlay_available=false` 时统一不可选、不可发 |
| 侧栏展开 | `uwork-client/frontend/src/renderer/src/components/AppShell.tsx`、`components/shell.css`、主题守护测试 | 修复拖拽层遮挡，收敛为纯图标 |
| 管理端外壳 | `uwork-console/src/layout/AdminLayout.tsx`、`src/styles/global.css`、路由测试 | 固定侧栏/顶栏，主内容独立滚动 |
| 系统配置 | `uwork-console/src/domains/platform/collaboration/CollaborationConfigPage.tsx`、`authconfig/AuthConfigPage.tsx`、`platform/EmailConfigPage.tsx` | 单一标题＋左侧二级导航＋右侧配置卡片 |
| 我的能力 | `uwork-client/frontend/src/renderer/src/pages/MyCapabilities.tsx`、`components/InstalledExpertsPanel.tsx`、`components/InstalledCapabilitiesPanel.tsx` | 独立承载已安装专家与能力管理 |
| 市场页 | `uwork-client/frontend/src/renderer/src/pages/Experts.tsx`、`pages/Capabilities.tsx` | 只保留发现、安装与已安装状态标识 |
| 路由与入口 | `uwork-client/frontend/src/renderer/src/routes.ts`、`App.tsx`、`components/AccountMenu.tsx` | 注册 `/library`，提供“我的能力”入口 |
| 套餐页 | `uwork-client/frontend/src/renderer/src/pages/billing/PlansTab.tsx`、`BillingPage.tsx` | 删除价格表/精算器并同步游客文案 |
| 共享卡片标题 | `uwork-client/frontend/src/renderer/src/components/ui/CardTitleButton.tsx`、`components/ui/ui.css` | 替换未定义的原生按钮类 |
| 文案与占位页 | `FolderPanel.tsx`、`DefinitionEditor.tsx`、`PolicyPage.tsx`、`IneffectivenessPage.tsx`、`OverviewPage.tsx`、`App.tsx` | 清理内部编号；删除审计占位路由 |
| 视觉 token | 客户端 `theme/tokens.css`、`theme/solids.ts`；控制台 `theme/tokens.ts`、`theme/presets.ts` | 字重、间距、环境色阴影单源 |
| 设计真源 | `docs/design/client-ui.md`、`client.md`、`console-ui.md`、`platform.md`、`software-design.md`、`glossary.md`、`docs/README.md` | 先登记口径、错误码与验收判据 |

---

## 2. 任务

### T0：设计回写与实施准备

**Files:**
- Modify: `docs/design/client-ui.md`
- Modify: `docs/design/client.md`
- Modify: `docs/design/console-ui.md`
- Modify: `docs/design/platform.md`
- Modify: `docs/design/software-design.md`
- Modify: `docs/design/glossary.md`
- Modify: `docs/README.md`

**Interfaces:**
- Produces: 后续任务可引用的当前设计口径；不产生运行时接口。
- Produces: 新错误码 `LOCAL_SCHEMA_INCOMPATIBLE`，语义＝本地账号库结构早于当前代码，需备份后重建或执行经批准的迁移。

- [x] **Step 1: 回写客户端口径**
  - `client-ui.md`：展开按钮为顶栏纯图标、无边框/投影且必须 `no-drag`；套餐页删除价格表与精算器；已安装管理统一到 `/library`“我的能力”；市场页只保留安装状态徽标。
  - `client.md`：US-CLI-35 的已安装管理跳转改为“我的能力”；US-CLI-45 删除计费页价格表/精算器入口，仅保留模型选择器与模型偏好页倍率详情；US-CLI-22 明确 `overlay_available=false` 时不可选、不可发送。
- [x] **Step 2: 回写管理端口径**
  - `console-ui.md`：Sider/Header 固定，主内容独立滚动；“协同配置”更名“系统配置”，页内改为左侧二级导航＋右侧配置卡片；未实现入口不占有效导航；概览指标按供给/商业化/治理分组。
  - `platform.md`：US-PLT-11/19 的界面载体更名“系统配置”，保留原路由。
- [x] **Step 3: 回写结构与错误码**
  - `software-design.md` §2.7.2：登记 `LOCAL_SCHEMA_INCOMPATIBLE` 及启动期校验位置；明确保护只失败、不自动改库。
  - `glossary.md`：将“协同配置”当前口径改为“系统配置”，旧称列为禁用别名。
- [x] **Step 4: 建立索引与工作树**
  - `docs/README.md` 的 plans 行增加本计划链接。
  - 实施时使用独立工作树；基线复核为 `main@2ecb248`，若 HEAD 已变化，先记录差异再开工。
- [x] **Step 5: 验证文档门**

Run: `make terms && make doc-links && make guardrails`
Expected: 全部通过。

---

### T1：本地结构兼容保护与账号库恢复

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/db.py`
- Create: `uwork-client/backend/tests/test_db_compat.py`
- Modify: `docs/design/software-design.md`（T0 已登记，本任务只核对）

**Interfaces:**
- Produces: `assert_local_schema(account_dir: Path) -> None`。
- Produces: `LocalSchemaError`，`code="LOCAL_SCHEMA_INCOMPATIBLE"`，message 指明缺失列与备份/重建要求。
- Consumes: 现有 `connect_db`、`init_databases`。

#### 预算（净零方案已实施；canonical 重建通过）
- 基线：产品层 `9649/9650`，`db.py` 74 行；测试文件不计产品层。不得上调预算。
- 真实 diff 预演为 20 增 20 删：保护类/函数/调用及分隔 16 行，安装库截取 helper 的新三行与目录准备一行，共 20 行；删除模块说明 7 行、三个函数说明 3 行、两个常量 2 行、旧 helper 四行、三处 `mkdir` 与一行多余空行，共 20 行。
- 净额：`74 - 20 + 20 = 74`，产品层仍为 `9649/9650`。实现必须在同一未提交变更内完成新增与减法，不保留触顶的中间版本。
- 自审：错误类仍为 `RuntimeError` 且 `str(exc)` 含错误码；校验只读 `business_space.icon/color`，不补列、不写库；安装库截取区间不变；目录创建改由唯一初始化 helper 承担，两个调用方行为不变。若实测 `git diff --numstat` 或 `make guardrails` 不是净零/通过，立即停止并重做方案，不抬预算。

- [x] **Step 1: 写失败测试**

```python
def test_existing_space_table_without_metadata_is_rejected(tmp_path):
    account_dir = tmp_path / "account"
    account_dir.mkdir()
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute("CREATE TABLE business_space (id TEXT PRIMARY KEY)")

    with pytest.raises(LocalSchemaError, match="LOCAL_SCHEMA_INCOMPATIBLE"):
        assert_local_schema(account_dir)


def test_fresh_database_passes_schema_check(tmp_path):
    account_dir = tmp_path / "account"
    init_databases(account_dir)
    assert_local_schema(account_dir)
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/backend && uv run pytest tests/test_db_compat.py -q`
Expected: `ImportError` 或 `assert_local_schema` 不存在。

- [x] **Step 3: 实现最小保护**

```python
class LocalSchemaError(RuntimeError):
    code = "LOCAL_SCHEMA_INCOMPATIBLE"

    def __init__(self, missing: set[str]) -> None:
        detail = f"business_space 缺少 {', '.join(sorted(missing))}；请备份重建或执行获批迁移"
        super().__init__(f"LOCAL_SCHEMA_INCOMPATIBLE: {detail}")


def assert_local_schema(account_dir: Path) -> None:
    with connect_db(account_dir / "platform.db") as conn:
        columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(business_space)")}
    if missing := {"icon", "color"} - columns:
        raise LocalSchemaError(missing)
```

在 `init_databases` 的 `_ensure_initialized` 之后调用 `assert_local_schema`。不捕获、不自动补列。同一实现变更内完成“预算”小节的 20 行减法，最终净零后再运行门禁。

- [x] **Step 4: 跑绿与内核门**

Run: `cd uwork-client/backend && uv run pytest tests/test_db_compat.py tests/test_spaces.py -q && uv run ruff check uwork_kernel tests/test_db_compat.py && uv run mypy uwork_kernel`
Expected: 全部通过；`test_spaces.py` 使用新临时库，不复用旧账号库。
  - 全量内核测试必须通过临时 `UWORK_DATA_ROOT` 隔离；不得直接对真实开发数据根运行。

- [x] **Step 5: 用户确认后执行开发库恢复**
  - 2026-11-27 使用 T1b canonical 构建重新授权执行并完成：备份目录 `/Users/flonchou/.uwork-dev/backups/20261127-232232-954141-t35mr2rnnqxc-canonical`，目录大小 733243 字节，备份前后 `platform.db` SHA-256 均为 `6f9af0df965b0f6c4ea8c187303d2e3772c96c0fcf36d10ea00d73af1e14c3af`。
  - 旧目录移动到 `backup/old-account`；新库 `icon/color`、`install.db` 与完整性校验通过，真实 Electron 恢复成功。首次默认 Electron 身份失败重建已按授权回滚，历史记录见阶段报告。
  - 用户选择“保留数据迁移”时，停止本任务，另行提交一次性迁移方案，不在本任务中直接 `ALTER TABLE`。
- [x] **Step 6: 真实接口复验**
  - 真实 Electron preload/IPC 验证 `/agent/`、`/v1/spaces`、`/v1/sessions/bindings` 所在会话链均 200，`workspace.list` 200；重启后复验通过。
  - 新库会话与空间显示真实空态，不再加载失败；旧库保护分支仍由自动化测试覆盖。
- [ ] **Step 7: 提交（用户授权后）**

`git commit -m "fix(client): 明确本地数据结构不兼容并恢复空间查询"`

---

### T1b：设备身份链路硬化

**Files:**
- Create: `uwork-client/frontend/src/main/app-identity.ts`
- Create: `uwork-client/frontend/src/main/__tests__/app-identity.test.ts`
- Modify: `uwork-client/frontend/src/main/index.ts`、`src/main/identity-smoke.ts`、`package.json`
- Modify: `uwork-client/frontend/src/main/device.ts`、`auth.ts`
- Create: `uwork-client/frontend/src/main/__tests__/auth-session.test.ts`
- Modify: `uwork-client/frontend/src/main/__tests__/device.test.ts`
- Modify: `uwork-client/backend/uwork_kernel/device.py`、`tests/test_device_identity.py`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayTokenService.java`、`DeviceRepository.java`、`DeviceController.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/it/GatewayTokenIT.java`、`DeviceIT.java`
- Modify: `docs/design/software-design.md`、`docs/reports/investigate-device-identity-409-2026-11.md`

**Interfaces:**
- Produces: `configureAppIdentity(app: App): void`，固定 `name=uwork-client` 与 `userData=<appData>/uwork-client`。
- Produces: `GET /v1/device/identity?account_id=...` 预检响应 `{account_id,public_key_fingerprint,device_id,registered}`；无 `device.json` 仍为 404。
- Produces: `DeviceIdentityError`，字段 `code/detail/trace_id/status`。
- Produces: 本地错误码 `LOCAL_DEVICE_IDENTITY_MISMATCH`、`LOCAL_DEVICE_ACCOUNT_CONFLICT`（均 409，`detail={code,message,trace_id}`）。
- Produces: `DeviceRepository.findByAccountAndFingerprint(accountId, fingerprint)`；删除跨账号 `findByFingerprint`。
- Produces: 网关令牌签发要求 `principal.deviceId == request.device_id`，不一致 403 且不写令牌行。

#### 预算（净减方案）
- 基线：产品层 `9649/9650`，`device.py` 111 行。
- `device.py` 压缩模块说明、函数说明与重复样板，新增预检字段和结构化冲突 helper；预演并实测为 107 行。
- 净额：`9649 - 4 = 9645/9650`；不得抬预算。实现后以 `wc -l`、`git diff --numstat` 与 `make guardrails` 实测，非净减立即停止重做。

- [x] **Step 1: 回写调查裁定、软件设计与本计划**
  - 调查报告记录 canonical userData、保留 `bky3z223zxic`、P0/P1 范围与真实环境后续确认边界。
  - 软件设计 §7.14 登记应用身份、本地预检、结构化错误、失败短路、令牌设备绑定与按账号指纹查询；§6.9 更新 `GATEWAY_TOKEN_INVALID` 状态语义。

- [x] **Step 2: 写应用身份失败测试并跑红**
  - 测试文件导入 `type App` 与 `configureAppIdentity`。

```ts
it("固定 canonical userData 且不使用默认 Electron 目录", () => {
  const calls: string[] = [];
  const app = {
    setName: (name: string) => calls.push(`name:${name}`),
    getPath: () => "/platform/appData",
    setPath: (key: string, value: string) => calls.push(`${key}:${value}`),
  } as unknown as App;
  configureAppIdentity(app);
  expect(calls).toEqual([
    "name:uwork-client",
    "userData:/platform/appData/uwork-client",
  ]);
});
```

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/app-identity.test.ts`
Expected: 模块或 `configureAppIdentity` 不存在，退出码 1。

- [x] **Step 3: 实现官方应用身份并接入所有启动形态**
  - 新增 `app-identity.ts`，使用 Electron 官方 `app.setName/app.setPath`，不硬编码用户绝对路径。
  - `index.ts` 在 ready 与任何 userData 消费前调用；开发、直接构建产物、打包均走同一主进程入口。
  - `identity-smoke.ts` 断言 `app.getName() === "uwork-client"` 且 `path.basename(app.getPath("userData")) === "uwork-client"`。
  - 新增只读 `smoke:app-identity`，真实 Electron 仅校验应用名/userData 后退出，不读取会话、不启动内核；完整 `smoke:identity` 因会消费真实 userData，本阶段不运行。
  - 单元测试通过后运行 `pnpm typecheck`；真实 direct-build 元数据由 `smoke:app-identity` 验证，dev/packaged 未单独运行时如实标注。

- [x] **Step 4: 写本地预检与结构化错误失败测试并跑红**

```py
def test_preflight_returns_global_fingerprint_for_unmapped_account(data_root):
    register_locally(OTHER, "dev000000002", "ab" * 32)
    app = make_app(data_root)
    headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}

    async def scenario():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as client:
            return await client.get("/v1/device/identity", params={"account_id": ACCOUNT}, headers=headers)

    response = asyncio.run(scenario())
    assert response.status_code == 200
    assert response.json()["registered"] is False
    assert response.json()["public_key_fingerprint"] == "ab" * 32


def test_identity_conflict_has_structured_code_and_trace(data_root):
    register_locally(ACCOUNT, "dev000000001", "ab" * 32)
    app = make_app(data_root)
    headers = {"x-uwork-kernel-ticket": sign_ticket(SECRET, ACCOUNT)}

    async def scenario():
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://t") as client:
            return await client.post("/v1/device/identity", headers=headers, json={
                "account_id": ACCOUNT,
                "device_id": "dev000000003",
                "public_key_fingerprint": "ab" * 32,
            })

    response = asyncio.run(scenario())
    assert response.status_code == 409
    assert response.json()["detail"]["code"] == "LOCAL_DEVICE_ACCOUNT_CONFLICT"
    assert response.json()["detail"]["trace_id"].startswith("dev")
```

Run: `UWORK_DATA_ROOT=<临时目录> uv run pytest tests/test_device_identity.py -q`
Expected: 新预检字段/结构化 detail 不存在，退出码 1。

- [x] **Step 5: 实现本地预检与结构化冲突**
  - `GET /v1/device/identity` 有全局记录时返回 `registered/device_id/public_key_fingerprint`；无记录仍 404。
  - `POST /v1/device/identity` 的指纹冲突与账号映射冲突分别返回登记错误码，`detail` 含 `code/message/trace_id`。
  - 按预算压缩 `device.py` 至 107 行；实现后立即核对 `wc -l` 与 `kernel_budget.py`。

- [x] **Step 6: 写客户端预检/短路失败测试并跑红**

```ts
it("本地指纹冲突时云端注册调用次数为 0", async () => {
  const request = vi.fn(async (path: string) => new Response(JSON.stringify(
    path.startsWith("/v1/device/identity")
      ? { public_key_fingerprint: "00".repeat(32), device_id: "old", registered: true }
      : {},
  ), { status: 200 }));
  const supervisor = { ticket: () => "ticket", request } as unknown as KernelSupervisor;
  await expect(ensureDeviceRegistered(supervisor, "account-a", "access"))
    .rejects.toMatchObject({ code: "LOCAL_DEVICE_IDENTITY_MISMATCH" });
  expect(request.mock.calls.some(([path]) => path === "/v1/devices")).toBe(false);
});
```

```ts
it.each(["local", "cloud", "network"])("%s 设备失败不得签发网关令牌", async (kind) => {
  ensureDeviceRegisteredMock.mockRejectedValue(new Error(kind));
  await expect(establishSession({
    account_id: "account-a", email: "a@example.com", access_token: "access",
    refresh_token: "refresh", expires_in: 900,
  })).rejects.toThrow(kind);
  expect(issueGatewayTokenMock).not.toHaveBeenCalled();
});
```

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/device.test.ts src/main/__tests__/auth-session.test.ts`
Expected: 当前实现先调用云端或捕获失败后继续，退出码 1。

- [x] **Step 7: 实现预检与失败短路**
  - `device.ts` 在 `/v1/devices` 前调用 GET 预检；404 表示无本地记录，可继续；指纹不一致抛 `LOCAL_DEVICE_IDENTITY_MISMATCH`。
  - 本地/云端非 200 与网络异常保留 `code/detail/trace_id/status`，不再只抛 `HTTP n`。
  - `auth.ts` 导出现有 `establishSession` 供编排测试；移除设备失败 catch，失败直接终止，不得调用 `establishAccountRuntime` 或 `issueGatewayToken`。

- [x] **Step 8: 写云端 P1 失败测试并跑红**
  - `DeviceIT` 增加 `@Autowired DeviceRepository devices;` 与 `registerDeviceWithKey(access, name, der, fingerprint)` helper；现有 `register()` 复用该 helper。

```java
@Test
void 会话绑定设备A请求设备B拒绝且不写令牌() throws Exception {
    String deviceA = registerDevice("dev-a");
    String deviceB = registerDevice("dev-b");
    mvc.perform(post("/api/v1/gateway-tokens")
            .header("Authorization", "Bearer " + accessToken)
            .contentType(MediaType.APPLICATION_JSON)
            .content("{\"device_id\":\"" + deviceB + "\"}"))
        .andExpect(status().isForbidden())
        .andExpect(jsonPath("$.code").value("GATEWAY_TOKEN_INVALID"));
    Integer count = jdbc.queryForObject("SELECT COUNT(*) FROM business_gateway_token", Integer.class);
    assertThat(count).isZero();
    assertThat(deviceA).isNotEqualTo(deviceB);
}
```

```java
@Test
void 两账号同指纹各查自己的设备行() throws Exception {
    String otherAccess = ItAccounts.registerAndLogin(mvc, mailBox, "same-key-other@example.com");
    KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
    byte[] der = generator.generateKeyPair().getPublic().getEncoded();
    String fingerprint = DigestUtil.sha256Hex(der);
    String deviceA = registerDeviceWithKey(accessToken, "same-key-a", der, fingerprint);
    String deviceB = registerDeviceWithKey(otherAccess, "same-key-b", der, fingerprint);
    String accountA = ItAccounts.accountId(jdbc, "device-user@example.com");
    String accountB = ItAccounts.accountId(jdbc, "same-key-other@example.com");
    assertThat(devices.findByAccountAndFingerprint(accountA, fingerprint).orElseThrow().id())
        .isEqualTo(deviceA);
    assertThat(devices.findByAccountAndFingerprint(accountB, fingerprint).orElseThrow().id())
        .isEqualTo(deviceB);
}
```

Run（隔离 IT 库）：`SPRING_DATASOURCE_URL=jdbc:mysql://127.0.0.1:3306/uwork_cloud_it?connectionTimeZone=UTC ./mvnw -q -Dsurefire.exclude.it= -Dtest=DeviceIT,GatewayTokenIT test`
Expected: 会话设备不一致仍签发、仓库方法不存在，退出码 1。

- [x] **Step 9: 实现云端 P1**
  - `GatewayTokenService.issue` 在写令牌前校验 `principal.deviceId()` 与请求设备一致；不一致 403。
  - `DeviceRepository` 删除 `findByFingerprint`，新增 `findByAccountAndFingerprint`；`DeviceController` 改调新方法。
  - 更新多设备测试：第二个设备使用同账号新登录会话签发，不再用已绑定 A 的会话签发 B。

- [x] **Step 10: 跑绿与全量门**
  - 前端目标测试、`pnpm typecheck`、`pnpm test`、`pnpm build`。
  - 内核临时 `UWORK_DATA_ROOT` 下 `pytest tests/test_device_identity.py`、`make kernel-test`、`make kernel-lint`。
  - 云端隔离库 `DeviceIT/GatewayTokenIT`，再跑 `make cloud-test`。
  - `pnpm smoke:app-identity` 验证 direct-build Electron 的 canonical userData；完整 `smoke:identity` 与 dev/packaged 单独启动不执行，避免读取真实 userData。
  - `make guardrails` 必须实测产品层 `9645/9650` 或更低。

- [x] **Step 11: 更新报告并停批**
  - 更新设备身份调查报告与 T1～T3 阶段报告，记录 T1b 改动、测试退出码、预算和未执行项。
  - 不提交、不推送、不合并；不吊销 `bky3z223zxic`，不动错误 Electron 路径的会话/令牌。
  - 2026-11-27 canonical 账号库重建与真实 Electron 核心验收已通过；备份、哈希、接口、模型、指针、主题与控制台证据见阶段报告。
  - canonical 使用一致链路：会话 `vwiebponazmf` 与令牌 `ew2wkwhxzu57` 均绑定 `mkayrz6qu4vl`；`bky3z223zxic` 链路保持不动且不参与验收。

---

### T2：模型目录不可达时统一 fail-closed

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/Chat.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/ChatComposer.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/ModelPicker.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Chat.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/ChatComposer.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/ModelPicker.test.tsx`

**Interfaces:**
- Consumes: `ModelsCatalogResult.overlay_available: boolean`、`ModelRow.is_available: boolean`。
- Produces: `catalogUnavailable` 成为模型选择与发送的共同前置条件。

- [x] **Step 1: 写失败测试**

```tsx
it("云端目录不可达时官方卡也不可选且不能发送", async () => {
  stub.models.mockResolvedValue({overlay_available: false, models: [model("m-a")]});
  renderChat();
  expect(await screen.findByRole("button", {name: "模型目录暂不可达"})).toBeDisabled();
  expect(screen.getByRole("button", {name: "发送"})).toBeDisabled();
  const input = screen.getByPlaceholderText("输入内容");
  fireEvent.change(input, {target: {value: "测试"}});
  fireEvent.keyDown(input, {key: "Enter"});
  expect(send).not.toHaveBeenCalled();
  expect(await screen.findByText("模型目录暂不可达，请检查网络后重试。")).toBeInTheDocument();
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/Chat.test.tsx src/renderer/src/components/__tests__/ChatComposer.test.tsx src/renderer/src/components/__tests__/ModelPicker.test.tsx`
Expected: 模型仍显示为 `m-a` 或发送按钮可用。

- [x] **Step 3: 实现统一边界**
  - `Chat.tsx`：`catalogUnavailable = modelsQuery.isError || modelsQuery.data?.overlay_available === false`；`visibleModels` 在不可达时取空数组。
  - `Chat.tsx.send`：目录不可达时优先返回“模型目录暂不可达，请检查网络后重试”。
  - `ChatComposer.canSend` 增加 `!catalogUnavailable`。
  - `ModelPicker`：`catalogUnavailable` 时返回禁用按钮“模型目录暂不可达”，不再渲染官方卡选项。
- [x] **Step 4: 跑绿与类型检查**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/Chat.test.tsx src/renderer/src/components/__tests__/ChatComposer.test.tsx src/renderer/src/components/__tests__/ModelPicker.test.tsx && pnpm typecheck`
Expected: 全部通过。

- [ ] **Step 5: 提交（用户授权后）**

`git commit -m "fix(client): 模型目录不可达时禁止选择与发送"`

---

### T3：修复侧栏展开按钮点击与样式

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/AppShell.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css`
- Test: `uwork-client/frontend/src/renderer/src/theme/__tests__/typeLadder.test.ts`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/AppShell.test.tsx`

**Interfaces:**
- Produces: `.uw-sidebar-expand` 为可点击纯图标按钮，固定层级高于会话顶栏拖拽区。
- Consumes: 现有 `toggle(next: boolean)` 与 `sidebarExpandLeft`。

- [x] **Step 1: 写失败样式测试**

```ts
expect(shellCss).toMatch(/\.uw-sidebar-expand\s*\{[^}]*webkit-app-region:\s*no-drag/s);
expect(shellCss).not.toMatch(/\.uw-sidebar-expand\s*\{[^}]*border:\s*1px/s);
expect(shellCss).not.toMatch(/\.uw-sidebar-expand\s*\{[^}]*box-shadow:/s);
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/theme/__tests__/typeLadder.test.ts src/renderer/src/components/__tests__/AppShell.test.tsx`
Expected: 缺少 `no-drag`，或仍存在边框/投影。

- [x] **Step 3: 实现修复**
  - 将展开按钮移动到 `.uw-main` 之后，确保其 DOM 层级不被后续 `drag` 区域覆盖。
  - `.uw-sidebar-expand` 增加 `-webkit-app-region: no-drag`。
  - 删除 `border`、`box-shadow` 和实色 `background`；hover 仅使用 `--uw-nav-item-bg`。
  - 保留 28×28 点击目标、`focus-visible` 焦点环和现有红绿灯避让量。
- [x] **Step 4: 跑绿与真实指针验收**
  - 自动化与真实 Electron 坐标验收通过：展开/折叠各三轮，`no-drag` 与 DOM 顺序正确，窗口坐标前后一致。
  - 键盘 Tab 焦点顺序未覆盖折叠按钮，保留为 T10 无障碍验收风险，不计入本轮指针通过项。

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/AppShell.test.tsx src/renderer/src/theme/__tests__/typeLadder.test.ts && pnpm typecheck`
Expected: 组件测试通过；真实 Electron 中使用坐标点击折叠/展开各三次，侧栏每次切换成功，无窗口拖拽。

- [ ] **Step 5: 提交（用户授权后）**

`git commit -m "fix(client): 修复侧栏展开按钮点击区域与样式"`

---

### T4：管理端固定外壳与独立滚动

**Files:**
- Modify: `uwork-console/src/layout/AdminLayout.tsx`
- Modify: `uwork-console/src/__tests__/routing.test.tsx`
- 既有 `uwork-console/src/styles/global.css` 尺寸/背景重置保留，不新增业务皮肤。

**Interfaces:**
- Produces: 根布局 `height:100dvh; overflow:hidden`；侧栏菜单独立滚动；`Layout.Content` 独立滚动。
- Produces: Sider 使用 `breakpoint="lg"` 在窄屏自动折叠至 64px；品牌文字与分组标题在折叠态移除，桌面维持 240px。
- Produces: `管理端侧栏`、`主导航`、`管理端顶栏`、`管理端主内容` 与 `面包屑` 可区分语义名称；全页仅一个 `main` landmark。
- Consumes: 现有 `PLATFORM_NAV`、`ENTERPRISE_NAV`、`flatMenuItems`。

- [x] **Step 1: 写失败布局测试**
- [x] **Step 2: 跑红**
- [x] **Step 3: 实现固定外壳**
  - 根 `Layout` 使用 `height:'100dvh', overflow:'hidden'`；Sider 使用固定视口高度与独立菜单滚动容器。
  - 菜单与 Content 使用 `overflow:auto`、`overscroll-behavior:contain`、`scrollbar-gutter:stable`；Header 使用 `flex:none`。
  - 侧栏、顶栏、主导航、主内容与面包屑均补可区分语义名称。
  - Sider 增加 `breakpoint="lg"` 与 `collapsedWidth={64}`；`onCollapse` 同步品牌文字显示，折叠态过滤菜单 group 项，避免省略文字溢出。
- [x] **Step 4: 跑绿与构建**
  - 路由目标测试 24 passed；`make console-check` 204 passed；`pnpm build` 退出码 0。
- [x] **Step 5: 浏览器量测**
  - 隔离 Chromium + 假令牌/只读 mock 实测 1280×720：主内容滚动 400px 后，Sider/Header/主导航坐标完全不变；文档无横向溢出。
  - 375×812：Sider 自动折叠为 64px，主内容宽 311px；品牌文字与 7 个菜单分组标题均隐藏，文档、外壳、侧栏、顶栏、主导航与表单均无横向溢出；主内容滚动 200px 后侧栏/顶栏/主导航坐标不变。
- [ ] **Step 6: 提交（用户授权后）**

`git commit -m "refactor(console): 固定管理端外壳与独立滚动"`

---

### T5：系统配置双栏信息架构

**Files:**
- Modify: `uwork-console/src/layout/AdminLayout.tsx`
- Modify: `uwork-console/src/domains/platform/collaboration/CollaborationConfigPage.tsx`
- Modify: `uwork-console/src/domains/platform/authconfig/AuthConfigPage.tsx`
- Modify: `uwork-console/src/domains/platform/platform/EmailConfigPage.tsx`
- Modify: `uwork-console/src/domains/platform/collaboration/__tests__/CollaborationConfigPage.test.tsx`
- Modify: `uwork-console/src/domains/platform/authconfig/__tests__/AuthConfigPage.test.tsx`
- Modify: `uwork-console/src/domains/platform/platform/__tests__/EmailConfigPage.test.tsx`
- Modify: `uwork-console/src/__tests__/routing.test.tsx`

**Interfaces:**
- Produces: `/ops/collaboration`、`/ops/collaboration/auth`、`/ops/collaboration/mail` 路由不变。
- Produces: 页面只有一个 h1“系统配置”；桌面 200px 左侧二级导航，窄屏顶部 Segmented；当前项由 URL 推导。
- Produces: 子页 h2、配置分区 h3；主表单 `aria-labelledby`，测试邮件表单 `aria-label`，凭证提示经 `aria-describedby` 关联。

- [x] **Step 1: 写失败结构测试**
- [x] **Step 2: 跑红**
- [x] **Step 3: 实现双栏壳**
  - `AdminLayout` 菜单组与菜单项统一更名“系统配置”，路由保持不变。
  - `CollaborationConfigPage` 使用 AntD `Grid.useBreakpoint` 媒体查询：桌面 200px 左导航，窄屏顶部 Segmented；不用 CSS order 重排交互控件。
  - 子页删除 h1 PageHeader，改 h2；两个 `ConfigSection` 支持 `level?: 2 | 3`，本场景统一 h3。
  - 保留 URL 深链、刷新恢复、未知子路径回退、独立保存和二次确认。
- [x] **Step 4: 精简重复说明**
  - 登录配置状态摘要只保留版本、最近操作人、常量项；删除重复长句。
  - 邮件配置保留服务商、发件身份、凭证、诊断四区；连接测试与测试邮件边界各一句。
  - 主按钮改为“预览并发布”或“保存”，风险说明留在确认弹层。
- [x] **Step 5: 跑绿与构建**
  - T5 目标测试 24 passed；路由测试 24 passed；`make console-check` 204 passed；`pnpm build` 退出码 0。
  - 隔离 Chromium 深链刷新验证：1280 保持左侧导航选中，375 使用顶部 Segmented 且选中“邮件服务”；两端均保持单一 h1、邮件服务 h2、四区 h3、两个 form 无嵌套、标签/提示/按钮名称正确，控制台无错误。
- [ ] **Step 6: 提交（用户授权后）**

`git commit -m "refactor(console): 系统配置改为双栏结构"`

---

### T6：分离“我的能力”与市场

**Files:**
- Create: `uwork-client/frontend/src/renderer/src/pages/MyCapabilities.tsx`
- Create: `uwork-client/frontend/src/renderer/src/components/InstalledExpertsPanel.tsx`
- Create: `uwork-client/frontend/src/renderer/src/components/InstalledCapabilitiesPanel.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Experts.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Capabilities.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/routes.ts`
- Modify: `uwork-client/frontend/src/renderer/src/App.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/AccountMenu.tsx`
- Modify: `uwork-client/frontend/preview/main.tsx`
- Modify: `scripts/dom-audit.js`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/MyCapabilities.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/__tests__/Capabilities.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/__tests__/Experts.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/__tests__/routes.test.ts`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/AccountMenu.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/ui/__tests__/ui.test.tsx`

**Interfaces:**
- Produces: `/library`，页面标题“我的能力”，页内 Tab 为“专家”“能力”；当前 Tab 由 `?type=expert|capability` 推导并写入 URL。
- Produces: `InstalledExpertsPanel`、`InstalledCapabilitiesPanel`，均自行消费安装查询与动作，不反向依赖市场页。
- Consumes: 现有 `useInstalledExperts`、`useInstalledCapabilities`、`DangerButton`、`DetailDrawer`。

- [x] **Step 1: 写失败路由与页面测试**
  - 在 `Capabilities.test.tsx` 复用现有 `uworkStub`，新增 `renderCapabilities()` helper，使用 `QueryClientProvider` 与 `MemoryRouter` 包装页面。

```tsx
it("市场不再提供已安装 Tab", async () => {
  renderCapabilities();
  expect(await screen.findByRole("radio", {name: /插\\s*件/})).toBeInTheDocument();
  expect(screen.queryByRole("tab", {name: "已安装"})).not.toBeInTheDocument();
  expect(screen.queryByRole("radio", {name: "已安装"})).not.toBeInTheDocument();
});

it("我的能力独立管理专家与能力", async () => {
  render(<MemoryRouter initialEntries={["/library"]}>
    <Routes><Route path="/library" element={<MyCapabilities />} /></Routes>
  </MemoryRouter>);
  expect(await screen.findByRole("heading", {name: "我的能力"})).toBeInTheDocument();
  expect(await screen.findByRole("tab", {name: "专家"})).toHaveAttribute("aria-selected", "true");
  expect(await screen.findByText("已安装专家")).toBeInTheDocument();
});
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/MyCapabilities.test.tsx src/renderer/src/__tests__/Capabilities.test.tsx src/renderer/src/__tests__/Experts.test.tsx src/renderer/src/__tests__/routes.test.ts src/renderer/src/components/__tests__/AccountMenu.test.tsx src/renderer/src/components/ui/__tests__/ui.test.tsx`
Expected: `/library` 不存在；能力市场仍出现“已安装”Tab。

- [x] **Step 3: 抽取已安装面板**
  - 将专家页“已安装”区及停用/移除/检查更新逻辑移入 `InstalledExpertsPanel`。
  - 将能力页 installed 查询、卡片、卸载与详情逻辑移入 `InstalledCapabilitiesPanel`。
  - 面板暴露统一刷新回调；查询键沿用现有账号级键，不新增重复数据源。
- [x] **Step 4: 实现我的能力页**
  - `routes.ts` 增加 `/library`，不占底部导航；`App.tsx` 映射页面；`MyCapabilities` 从 `useSearchParams` 读取 `type`，非法值回退 `expert`。
  - `AccountMenu` 增加“我的能力”入口；`preview/main.tsx` 增加已安装专家/能力种子与空/错/加载桩。
  - 专家与能力市场页头增加“我的能力”次操作；已安装徽标点击跳转 `/library?type=expert|capability`，不再在市场内完成管理。
- [x] **Step 5: 删除旧混排形态**
  - `Capabilities.tsx` 删除第四个“已安装”Tab 与 installed 分支。
  - `Experts.tsx` 删除“已安装”区块，只保留市场列表与安装动作。
  - 不同时保留旧 `?view=installed` 兼容分支；未发布口径直接删除。
- [x] **Step 6: 跑绿与类型检查**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/MyCapabilities.test.tsx src/renderer/src/__tests__/Capabilities.test.tsx src/renderer/src/__tests__/Experts.test.tsx src/renderer/src/__tests__/routes.test.ts src/renderer/src/components/__tests__/AccountMenu.test.tsx src/renderer/src/components/ui/__tests__/ui.test.tsx && pnpm typecheck`
Expected: 全部通过；实际目标测试 31 passed，`pnpm typecheck` 退出码 0。

- [ ] **Step 7: 提交（用户授权后）**

`git commit -m "refactor(client): 分离我的能力与市场管理"`

---

### T7：删除套餐页价格表与精算器

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/billing/PlansTab.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/billing/BillingPage.tsx`
- Delete: `uwork-client/frontend/src/renderer/src/components/PricingTable.tsx`
- Delete: `uwork-client/frontend/src/renderer/src/components/PricingCalculator.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Billing.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/ModelRatio.test.tsx`

**Interfaces:**
- Produces: 套餐页只包含“我的套餐”和“套餐”两个区块。
- Consumes: `usePricing` 仍供模型选择器与模型偏好页使用，不删除共享定价查询。

- [x] **Step 1: 写失败测试**

```tsx
expect(screen.queryByText("价格表")).not.toBeInTheDocument();
expect(screen.queryByTestId("pricing-calculator")).not.toBeInTheDocument();
expect(screen.getByText("登录后查看用量")).toBeInTheDocument();
expect(screen.queryByText(/套餐与价格可公开浏览/)).not.toBeInTheDocument();
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/Billing.test.tsx src/renderer/src/components/__tests__/ModelRatio.test.tsx`
Expected: 仍渲染价格表与精算器。

- [x] **Step 3: 删除区块与无引用组件**
  - `PlansTab` 删除 `PricingCalculator`、`PricingTable`、`usePricing` 及价格表 Card。
  - 全仓确认两个组件无其他生产引用后删除文件。
  - `BillingPage` 游客提示改为“登录后查看余额、Credits 记录与订阅”。
  - `ModelRatio.test.tsx` 删除价格表/精算器专项，保留模型选择器与模型偏好页同源断言。
- [x] **Step 4: 跑绿与退役检查**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/Billing.test.tsx src/renderer/src/components/__tests__/ModelRatio.test.tsx && pnpm typecheck && node ../../scripts/client-retirement-check.mjs`
Expected: 全部通过；实际 11 passed，typecheck 与零双轨门退出码 0。

- [ ] **Step 5: 提交（用户授权后）**

`git commit -m "refactor(client): 删除套餐页价格表与精算器"`

---

### T8：清理内部编号、技术文案与占位入口

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/pages/settings/FolderPanel.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Experts.tsx`
- Modify: `uwork-console/src/domains/platform/expert/DefinitionEditor.tsx`
- Modify: `uwork-console/src/domains/enterprise/policy/PolicyPage.tsx`
- Modify: `uwork-console/src/domains/platform/ineffectiveness/IneffectivenessPage.tsx`
- Modify: `uwork-console/src/domains/platform/migration/OrgMigrationPage.tsx`
- Modify: `uwork-console/src/domains/platform/overview/OverviewPage.tsx`
- Modify: `uwork-console/src/App.tsx`
- Delete: `uwork-console/src/domains/platform/PlaceholderPage.tsx`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/FolderPanel.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/__tests__/Experts.test.tsx`
- Test: `uwork-console/src/domains/platform/expert/__tests__/ExpertsPage.test.tsx`
- Test: `uwork-console/src/domains/enterprise/policy/__tests__/PolicyPage.test.tsx`
- Test: `uwork-console/src/domains/enterprise/__tests__/EnterprisePages.test.tsx`
- Test: `uwork-console/src/domains/platform/ineffectiveness/__tests__/IneffectivenessPage.test.tsx`
- Test: `uwork-console/src/domains/platform/migration/__tests__/OrgMigrationPage.test.tsx`
- Test: `uwork-console/src/domains/platform/overview/__tests__/OverviewPage.test.tsx`

**Interfaces:**
- Produces: 主界面文案只含用户可理解名称；诊断明细中的 `trace_id` 仍保留在技术详情，不提升为主文案。
- Consumes: 现有错误码映射与 `StatusTag`。

- [x] **Step 1: 写失败文案测试**

```tsx
expect(screen.queryByText(/§8\.2/)).not.toBeInTheDocument();
expect(screen.queryByText(/D-13/)).not.toBeInTheDocument();
expect(screen.queryByText(/P-8/)).not.toBeInTheDocument();
expect(screen.queryByText(/rate_version/)).not.toBeInTheDocument();
```

分别在 `FolderPanel`、`PolicyPage`、`IneffectivenessPage`、`OverviewPage` 测试中断言。

- [x] **Step 2: 跑红**

Run: `cd uwork-console && pnpm exec vitest run src/domains/enterprise/policy/__tests__/PolicyPage.test.tsx src/domains/enterprise/__tests__/EnterprisePages.test.tsx src/domains/platform/ineffectiveness/__tests__ src/domains/platform/overview/__tests__`
Expected: 内部编号仍出现。

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/FolderPanel.test.tsx src/renderer/src/__tests__/Experts.test.tsx`
Expected: `§8.2`/`§8.3` 或技术存储说明仍出现。

- [x] **Step 3: 替换文案**
  - `FolderPanel`：空态改为“暂无绑定文件夹；新会话会使用空间默认目录。”成功提示删除 `§8.3`。
  - `Experts`：副标题改为“安装专家，快速复用专业能力。”
  - `DefinitionEditor`：披露改为“人设与指令在会话时从云端读取，不在本地磁盘留存；平台无法承诺内容不可被提取。”
  - `PolicyPage`：删除“预留位（D-13）”标签；不展示未启用字段。
  - `IneffectivenessPage`：阈值说明改为“事件率达到 20% 时标记为异常升高”。
  - `OrgMigrationPage`：延后说明删除 `Q-7`，只写当前可用与暂不可用能力。
  - `OverviewPage`：`rate_version` 改为“价格版本”；内部字段名不进 hint。
- [x] **Step 4: 删除审计占位入口**
  - 从 `PLATFORM_NAV` 删除“审计与报表”。
  - 删除 `/ops/audit` 路由、lazy import 与无其他引用的 `PlaceholderPage.tsx`。
  - 更新路由测试：不再期待该菜单或占位页。
- [x] **Step 5: 跑绿与构建**

Run: `cd uwork-console && pnpm exec vitest run src/__tests__/routing.test.tsx src/domains/enterprise/policy/__tests__/PolicyPage.test.tsx src/domains/enterprise/__tests__/EnterprisePages.test.tsx src/domains/platform/expert/__tests__/ExpertsPage.test.tsx src/domains/platform/ineffectiveness/__tests__ src/domains/platform/overview/__tests__ src/domains/platform/migration/__tests__ && pnpm typecheck && pnpm build`
Expected: 全部通过；实际控制台目标测试 41 passed，typecheck/build 退出码 0。

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/FolderPanel.test.tsx src/renderer/src/__tests__/Experts.test.tsx && pnpm typecheck`
Expected: 全部通过；实际客户端目标测试 5 passed，typecheck 退出码 0。

- [ ] **Step 6: 提交（用户授权后）**

`git commit -m "refactor(ui): 清理内部编号与占位入口"`

---

### T9：统一视觉层级、组件与 token

**Files:**
- Create: `uwork-client/frontend/src/renderer/src/components/ui/CardTitleButton.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/ui/ui.css`
- Modify: `uwork-client/frontend/src/renderer/src/components/shell.css`
- Modify: `uwork-client/frontend/src/renderer/src/components/auth.css`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Capabilities.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/InstalledExpertsPanel.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/theme/tokens.css`
- Modify: `uwork-client/frontend/src/renderer/src/theme/solids.ts`
- Modify: `uwork-console/src/components/PageHeader.tsx`
- Modify: `uwork-console/src/domains/platform/model/ModelsPage.tsx`
- Modify: `uwork-console/src/domains/platform/model/ChannelsPage.tsx`
- Modify: `uwork-console/src/theme/tokens.ts`
- Test: `uwork-client/frontend/src/renderer/src/theme/__tests__/typeLadder.test.ts`
- Test: `uwork-client/frontend/src/renderer/src/theme/__tests__/theme-solids.test.ts`
- Test: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`
- Test: `uwork-console/src/components/__tests__/SharedComponents.test.tsx`

**Interfaces:**
- Produces: `CardTitleButton`，props 为 `children: ReactNode`、`onClick: () => void`、`disabled?: boolean`。
- Produces: 管理端 `PageHeader` 默认 `align='center'`，多行描述需要时显式 `align='start'`。
- Produces: 控制台 `boxShadowTertiary` 使用 petrol/graphite 环境色，客户端继续使用暖纸环境色。

- [x] **Step 1: 写失败组件测试**

```tsx
expect(screen.getByRole("button", {name: "Qwen-Flash"}).closest(".ant-card-head-title"))
  .toContainElement(screen.getByRole("button", {name: "Qwen-Flash"}));
expect(screen.getByRole("button", {name: "Qwen-Flash"})).toHaveClass("uw-card-title-button");
```

```tsx
expect(screen.getByRole("columnheader", {name: "默认窗口"})).toHaveClass("ant-table-cell-align-right");
expect(screen.getByRole("button", {name: "管理"})).toHaveClass("ant-btn-default");
expect(screen.getByRole("button", {name: "探活"})).toHaveClass("ant-btn-link");
expect(screen.getByRole("button", {name: "停用"})).toHaveClass("ant-btn-dangerous");
```

- [x] **Step 2: 跑红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/theme/__tests__/typeLadder.test.ts src/renderer/src/theme/__tests__/theme-solids.test.ts src/renderer/src/__tests__/Capabilities.test.tsx`
Expected: 卡片标题仍是原生按钮；`650` 字重仍存在。

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx src/components/__tests__/SharedComponents.test.tsx`
Expected: 数值列左对齐；渠道主次操作同形。

- [x] **Step 3: 实现共享卡片标题**
  - `CardTitleButton` 使用原生 `button` 但重置 border/background，继承卡片标题字体、颜色与焦点环；点击区域不小于 24×24。
  - `Capabilities` 与 `InstalledExpertsPanel` 替换 `uw-card-title-button` 原生按钮。
  - `ui.css` 删除无归属选择器，不为每个页面复制样式。
- [x] **Step 4: 收敛排版与对齐**
  - 客户端 `650` 统一改为 `600`；`typeLadder.test.ts` 增加禁用 `650` 的断言。
  - 管理端 `PageHeader` 默认居中；仅多行说明场景显式顶对齐。
  - `ModelsPage` 的默认窗口、渠道数量右对齐；其他 DataTable 数值列按同一规则补齐 `align:'right'` 与 `fontVariantNumeric:'tabular-nums'`。
  - 概览指标按“市场供给 / 模型商业化 / 治理风险”三组排列；异常组使用状态色与更强数值，不再十卡等权。
- [x] **Step 5: 收敛主次操作**
  - 渠道卡：管理为默认按钮，探活为链接次操作，停用为危险操作。
  - 已安装专家：停用为默认按钮，移除为危险按钮；不再两者都用危险态。
  - 套餐页主购买按钮保持唯一主操作，其余链接统一次要层级。
- [x] **Step 6: 统一间距与环境色阴影**
  - 客户端共享区域使用 4/8/12/16/24/32 间距阶梯；页面几何 `20/28/36` 保留为具名页面容器值，不再扩散到卡片和表单。
  - 控制台在 `buildLightTokens/buildDarkTokens` 覆盖 `boxShadowTertiary`，亮色使用 `rgba(14,116,144,0.04)` 与 `rgba(16,24,40,0.06)` 的双层柔影；暗色使用低透明黑＋轻微 petrol 环境光。
  - 阴影只进 token，不写页面级 `box-shadow`。
- [x] **Step 7: 跑绿与构建**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/theme/__tests__/typeLadder.test.ts src/renderer/src/theme/__tests__/theme-solids.test.ts src/renderer/src/__tests__/Capabilities.test.tsx src/renderer/src/pages/__tests__/MyCapabilities.test.tsx && pnpm typecheck && pnpm build`
Expected: 全部通过。

Run: `cd uwork-console && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx src/components/__tests__/SharedComponents.test.tsx src/domains/platform/overview/__tests__ && pnpm typecheck && pnpm build`
Expected: 全部通过。

- [ ] **Step 8: 提交（用户授权后）**

`git commit -m "refactor(ui): 统一组件层级与环境色视觉"`

---

### T10：全量回归与真实环境验收

**Files:**
- Create: `docs/reports/verify-client-console-systematic-remediation-2026-11.md`
- Modify: `docs/README.md`（报告索引）
- Modify: `Makefile`（仅在现有命令确实不足时；不得为验收新造假门）

**Interfaces:**
- Produces: 可复现的验证报告，明确通过、阻断、未执行三类状态。
- Consumes: T1～T9 的全部交付。

- [x] **Step 1: 运行静态与自动化门**

Run: `make guardrails && make kernel-test && make kernel-lint && make client-check && make console-check && make cloud-test`
Expected: 每项退出码为 0；记录真实输出，不用管道掩盖退出码。

- [x] **Step 2: 运行全量门**

Run: `make check`
Expected: 退出码 0；若红，先归因本次改动或既有问题，再修，不绕钩子。

Run: `cd uwork-client/frontend && pnpm build && cd ../../uwork-console && pnpm build`
Expected: 两个生产构建均退出码 0。

- [x] **Step 3: 客户端自动界面审计**

Run: `make client-ui-audit`
Expected: 路由覆盖包含 `/library`；亮暗主题、空/错/加载态、卡片标题、按钮尺寸、对比度、控制台错误全部通过。

- [x] **Step 4: 真实 Electron 验收**
  - 使用已按 T1 恢复的账号库；停止其他会话对同一开发服务的热重启。
  - 会话列表、工作空间选择、模型 pill 均不再无限加载。
  - 模型目录不可达时显示禁用态，Enter 不发送。
  - 坐标点击展开/折叠各三次；键盘 Tab＋Enter 可操作；无窗口拖拽。
  - `/library` 可管理已安装专家与能力；市场页无“已安装”Tab。
  - 套餐页无价格表、精算器或空表头。
- [x] **Step 5: 管理端真实浏览器验收**
  - 使用隔离 Chromium＋假令牌＋只读 mock 完成 UI 验收；未读取或代填真实凭证，真实账号登录与云端业务数据走查未执行。
  - 1280px：长页滚动时侧栏和顶栏固定；375px：记录横向溢出与导航折叠行为。
  - “系统配置”只有一个 h1；登录/邮件深链刷新可恢复；保存仍需二次确认。
  - 模型目录空渠道状态有明确说明；概览无 `rate_version` 等内部字段。
  - 亮暗主题、focus-visible、空/错/加载态、危险操作确认逐项记录。
- [x] **Step 6: 输出报告**
  - 每项写命令、退出码、证据路径、结论。
  - 未执行项写原因与下一步，不写成通过。
  - 数据库备份/重建或迁移写用户确认时间与回滚路径。
- [ ] **Step 7: 提交（用户授权后）**

`git commit -m "test: 补齐客户端与管理端系统整改验收"`

---

## 3. 风险与回滚

| 风险 | 预防 | 回滚 |
|---|---|---|
| 旧账号库重建丢数据 | 用户确认前不执行；先完整备份并记录校验值 | 停止客户端，恢复备份文件，重新启动 |
| T1 保护误伤新库 | 新临时库正例；缺列/缺表负例；只校验已登记关键列 | 回滚 T1 提交，不改数据库 |
| 模型 fail-closed 过严 | 仅 `overlay_available=false` 时禁用；云端可达但模型未上架仍按原因展示 | 回滚 T2 提交，不影响后端网关硬校验 |
| 展开按钮层级调整影响布局 | 固定定位不变；只调整 DOM 顺序与交互区域 | 回滚 T3 提交 |
| 固定外壳影响企业域窄屏 | 平台/企业路由同测；1280/375px 真实浏览器量测 | 回滚 T4 提交 |
| 我的能力抽取造成动作回归 | 面板独立测试；保留原查询键与确认组件 | 回滚 T6 整批，不保留双轨 |
| 删除价格表影响定价公示需求 | 先回写 US-CLI-45；保留模型倍率详情与价格变更公告载体 | 回滚 T7 提交并恢复设计口径 |
| 文案清理误删必要风险提示 | 只删内部编号和重复说明；安全/费用/隐私边界保留 | 逐文件回滚文案 hunk |
| 视觉 token 改动影响暗色对比度 | 现有对比度矩阵＋亮暗截图 | 回滚 token hunk，不逐页覆写 |

## 4. 完成定义

- [x] R1～R10 全部有自动化或真实环境证据。
- [x] `make check` 退出码 0，本轮页面无新增控制台错误或弃用告警。
- [x] 客户端会话、空间、模型、侧栏、我的能力、套餐页真实 Electron 走查通过。
- [x] 管理端固定外壳、系统配置、模型目录、概览真实浏览器走查通过；真实账号登录与云端业务数据未执行，已在报告标明。
- [x] 旧价格表、精算器、已安装 Tab、审计占位页、内部编号界面文案全部退役。
- [x] 数据库处置有用户授权、备份与回滚记录；未授权时不声称完成。
- [x] 所有提交由用户明确授权；未推送、未合并前不宣称进入 main。
