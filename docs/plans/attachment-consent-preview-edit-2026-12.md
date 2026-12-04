# 附件上传即同意 · 预览/编辑面板 · 显示披露 整改实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.
> 本仓执行约定：实施走 Qoder 新会话＋worktree 泳道隔离（见「泳道与所有权」），**不用子代理实施**；每泳道独立 worktree、独立提交，越界即停。

**Goal:** 附件「上传即同意」免确认、附件域退出 PermissionEngine（HITL 只面向工具执行）、QwenPaw 式右侧预览面板＋text/* Monaco 编辑、显示层零字节截断（全文可达）。

**Architecture:** 两条正交轴分离——轴 B（LLM 执行正文）维持「结构行＋read_attachment 按需分页」单一投影；轴 A（客户端显示）文件卡＋预览面板＋工具结果限高滚动全文。附件域只保留身份门（登记可见性/account/owner/文件身份/hard deny），权限判定全交官方 PermissionEngine 只读快路径。预览/编辑经 uwork-preview 协议与单次 grant 受控通道，main 侧预渲染静态 HTML 保 CSP。

**Tech Stack:** Python 3.12 · uv · AgentScope 2.0.12（钉版）· FastAPI 内核；Electron 三层（main/preload/renderer）· electron-vite · React · Ant Design X · vitest；main 侧新增 highlight.js＋markdown-it；renderer 新增 @monaco-editor/react（懒加载）。

**Spec:** docs/design/chat-window-redesign-2026-11.md（§5.4/§13/§19.7）、docs/design/software-design.md（§8.14＋附件投影段）、docs/design/client.md（附件 GWT）。Task 1 先回写这三处作为实施真源。

## Global Constraints

- AgentScope 严格钉版 2.0.12；禁 import `agentscope.*._*` 私有模块、禁 monkeypatch（GUARDRAIL-14）。
- 渲染层禁 import electron，一律经 preload 桥（GUARDRAIL-14）。
- 内核 ruff（行宽 100，E/F/I/UP/B）＋mypy strict（范围 uwork_kernel）＋pytest；客户端 `tsc --noEmit`＋`vitest run`（**不是** node --test）。
- 文档与代码注释一律中文；代码注释禁编号/叙事/任务引用，只写非显然的 WHY。
- 表/字段/状态机/接口/错误码唯一登记 docs/design/software-design.md：新增先登记再实现（Task 1 先行）。
- 错误体内核沿用 `{code,message}` detail 风格；grant/身份/hard deny 语义不降级。
- 提交 Conventional Commits、作用域小写、首行 ≤100 字符；禁 `--no-verify`；gate 红先归因。
- 策略常量不开放配置面；无实证依据的常量须标注「经验值」。
- 每泳道 worktree 隔离、所有权清单内改动；越界→BLOCKED 登记后停。

## 设计基线（回写真源，Task 1 落地）

1. **上传即同意**：`registration_origin=upload` 的附件，添加/读取/预览/系统打开四道询问全免；hard deny 不可覆盖。状态机删除 `ask_required`；登记/重验结论＝hard deny→denied、身份/存在失败→stale、否则 ready。
2. **附件域退出 PermissionEngine**：删除 `AttachmentPolicyMiddleware` 的规则注入（ASK＋DENY 面）与 `on_reply`，仅留 `on_system_prompt` 附件用法段。`read_attachment` 作为只读工具由官方引擎只读快路径全档放行；HITL 确认卡回归纯工具执行面。附件域保留身份门（工具内每次重验 account/owner/身份/hard deny/removed/denied）。
3. **tool 来源根策略仅作用于预览/系统打开**（`_resolve_view`），读取与 upload 同走全局只读放行；与 QwenPaw「读取默认 allow、预览 API 根外 403」同构。
4. **轴 B 投影维持结构行＋read_attachment**（不采纳 WebUI 全文 inline）：理由仅体积/分页/office 解析（政务大文档画像）；「无正文/隐私」不作为反对 inline 的理由（范畴错误，已撤回）。
5. **轴 A 显示披露**：零字节截断、全文可达、边界视觉化。工具结果＝全文＋限高滚动代码块；用户消息＝clamp＋渐隐＋「消息详情」弹窗（**已存在，不改**）；附件文件全文＝预览面板。删除 `RESULT_TEXT_BYTE_LIMIT` 与截断逻辑。
6. **预览面板**：Chat 页右侧可拖宽（min 420px）；标题行＝文件名＋系统打开图标＋关闭；内容＝沙箱 iframe 加载 uwork-preview://；打开 issue+consume preview grant、关闭/切换 revoke。main 预渲染：文本/代码 highlight.js 静态 HTML、Markdown markdown-it＋sanitize 静态 HTML、HTML 原文直出、图片/PDF 原始字节；CSP `script-src 'none'` 不变；主窗 `will-frame-navigate` 只放行 uwork-preview:；主窗 `plugins:true`（PDF）；删除 HTML 独立沙箱窗。
7. **编辑**：text/* 可编辑；Monaco 懒加载；`edit` grant＋IPC 内容通道（正文进 renderer 的唯一受控开口，登记例外）；写端点校验已消费 edit grant＋file_identity 重验（外部改动→冲突不静默覆盖）＋hard deny→原子写回；Markdown 源码/预览切换；图片/PDF/office 只读。
8. **减法链**：`ask_required` 状态、`attachment_add` grant 操作、`confirmAdd/confirmPreview/confirmSystemOpen` IPC 与 `requires_confirm` 分支、卡片 ask 三动作、HTML 独立窗、`RESULT_TEXT_BYTE_LIMIT` 全删；v4 迁移归一存量 ask_required→ready 并重建 CHECK。

## 泳道与所有权

| 泳道 | worktree 分支 | 所有权（只改这些） | 依赖 |
|---|---|---|---|
| D | feat/attach-design-2026-12 | docs/design/{chat-window-redesign-2026-11,software-design,client,glossary}.md | 无（先行） |
| K | feat/attach-kernel-2026-12 | uwork-client/backend/uwork_kernel/{attachment_service,attachment_store,attachment_policy,attachment_router,attachment_tool,grant_store,db}.py、schema/local_schema.sql、backend/tests/test_attachment_*.py | D |
| M | feat/attach-main-2026-12 | uwork-client/frontend/src/main/{attachments,chat-event-projection,index}.ts、src/preload/index.ts、frontend/package.json、main/__tests__/attachments.test.ts | D、K |
| R | feat/attach-render-2026-12 | uwork-client/frontend/src/renderer/src/pages/chat/{AttachmentList.tsx,blocks/Blocks.tsx,blocks/ProcessBlocks.tsx}、pages/Chat.tsx、新增 components/AttachmentPanel.tsx／AttachmentEditor.tsx、theme/chat.css、renderer 对应 __tests__ | D、K、M |

越界（改到非所有权文件）→BLOCKED 登记后停，回主会话裁决。

---

### Task 1: 设计回写（登记先于实现）

**Files:**
- Modify: docs/design/chat-window-redesign-2026-11.md（§5.4/§219/§13.2/§13.3/§13.4/§13.5/§13.6/§19.7）
- Modify: docs/design/software-design.md（§8.14 附件端点组＋附件投影段＋迁移登记 v4）
- Modify: docs/design/client.md（附件 GWT：上传免确认/点击预览/编辑保存/工具结果全文）
- Modify: docs/design/glossary.md（登记「上传即同意」「显示披露」术语；A.5 禁用词零命中）

- [ ] **Step 1: 回写状态机与 profile**

§13.2 状态机删除 `ask_required` 节点与全部入边/出边（`selected/validating→ask_required`、`checking→ask_required`、`ready→ask_required`、`ask_required→validating`）；登记/重验结论改「hard deny→denied；身份/存在失败→stale；否则 ready」。§13.3 profile 表 `attachment_add` 行删除；`read_attachment` 行改「身份门＋官方只读快路径，无规则注入」。§13.4 删除 attachment_add grant 与「add ask 不授权模型读取」句；新增 `edit` grant 操作（TTL 同 preview 5 分钟，经验值）。§13.5 删除「每轮注入 tool-specific deny/ask」「ask 先于只读快路径」「用户允许仅本次」句，改「附件域不注入规则；hard deny 工具内重验」。

- [ ] **Step 2: 回写显示披露与预览/编辑**

§5.4/§219「设字节上限，超限截断标注」改述「视觉边界（限高滚动／行数 clamp／弹窗）＋全文可达，零字节截断」；删除 RESULT_TEXT_BYTE_LIMIT 登记。§19.7「renderer 无原始工具结果」改述「工具结果全文回传、视觉限高；附件块仅元数据」。新增 §13.7 预览面板（右拖宽 min420／沙箱 iframe／main 预渲染／CSP／frame 守卫／plugins）与 §13.8 编辑（text/*／Monaco／edit grant／写端点身份冲突／正文进 renderer 唯一开口）。

- [ ] **Step 3: 回写端点与迁移**

software-design §8.14：删除 confirm 类端点与 `attachment_add` 值域；新增 `POST /v1/chat/attachments/{id}/content`（GET 读全文供编辑、PUT 写回，校验 edit grant＋身份＋hard deny）；登记 v4 迁移（ask_required→ready、CHECK 重建、grant operation 值域去 attachment_add）。client.md 增 GWT：上传后读取无确认卡／点击文件卡右面板预览／text 编辑保存回写／工具结果展开滚动看全文。

- [ ] **Step 4: 护栏与提交**

Run: `make guardrails`
Expected: 禁用词/文档链接/依赖方向/内核预算全绿。
```bash
git add docs/design/
git commit -m "docs(design): 附件上传即同意/预览编辑面板/显示披露回写"
```

---

### Task 2: 内核·来源同意与状态减法＋v4 迁移

**Files:**
- Modify: uwork-client/backend/uwork_kernel/attachment_service.py:45-49,128,148-162,293-298
- Modify: uwork-client/backend/uwork_kernel/attachment_store.py:37
- Modify: uwork-client/backend/uwork_kernel/schema/local_schema.sql:175,190
- Modify: uwork-client/backend/uwork_kernel/db.py:14,94-130
- Test: uwork-client/backend/tests/test_attachment_api.py

**Interfaces:**
- Produces: `classify_attachment(policy, record, *, operation) -> PolicyDecision`（hard deny→DENY 否则 ALLOW）；`_CHAT_SCHEMA_VERSION=4`；`_upgrade_attachment_v4(conn)`。

- [ ] **Step 1: 写失败测试（登记即 ready、无 ask_required）**

```python
async def test_upload_outside_root_registers_ready(tmp_path):
    outside = tmp_path / "outside.md"
    outside.write_text("hi", encoding="utf-8")
    service = _service(tmp_path, execution_root=None)  # 本文件既有 fixture helper:103
    outcome = await service.register(("session", "s1"), str(outside), "dev")
    assert outcome.record is not None and outcome.record.status == "ready"
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd uwork-client/backend && uv run pytest tests/test_attachment_api.py::test_upload_outside_root_registers_ready -q`
Expected: FAIL（现状根外→ask_required）。

- [ ] **Step 3: 实现来源同意单点与状态减法**

attachment_service.py 增模块函数并替换 `_apply_policy`/`classify_read` 的判定：
```python
def classify_attachment(
    policy: AttachmentPolicy, record: AttachmentRecord, *, operation: str
) -> PolicyDecision:
    """附件身份门单点：hard deny 优先，其余视为已同意（读取走官方只读快路径）。"""
    if policy.hard_denied(record.real_path):
        return PolicyDecision(PermissionBehavior.DENY, f"hard-deny:{operation}")
    return PolicyDecision(PermissionBehavior.ALLOW, f"consent:{operation}")
```
`_BEHAVIOR_STATUS` 删 `"ASK"` 行；`_apply_policy` 与 `classify_read` 改调 `classify_attachment`。attachment_store.py:37 活跃集合删 `ask_required`。local_schema.sql:175 status CHECK 删 `ask_required`、:190 grant operation CHECK 删 `attachment_add`。

- [ ] **Step 4: v4 迁移（归一存量＋CHECK 重建）**

db.py `_CHAT_SCHEMA_VERSION=4`，迁移事务内调 `_upgrade_attachment_v4(conn)`：
```python
def _upgrade_attachment_v4(conn: sqlite3.Connection) -> None:
    """存量 ask_required 归一 ready；CHECK 值域去 ask_required/attachment_add 需重建表。"""
    conn.execute(
        "UPDATE business_chat_attachment SET status='ready' WHERE status='ask_required'"
    )
    _rebuild_table(conn, "business_chat_attachment", _ATTACHMENT_DDL_V4)
    _rebuild_table(conn, "business_attachment_grant", _GRANT_DDL_V4)
```
`_rebuild_table`＝CREATE 新表→INSERT SELECT→DROP 旧→RENAME（SQLite 改 CHECK 唯一途径）；DDL 常量与 local_schema.sql 新定义同源。

- [ ] **Step 5: 跑测试确认绿＋迁移用例**

Run: `cd uwork-client/backend && uv run pytest tests/test_attachment_api.py -q`
Expected: PASS（含新增 v4 迁移用例：旧库 ask_required 行升级后 ready）。

- [ ] **Step 6: 提交**

```bash
git add uwork-client/backend/uwork_kernel/ uwork-client/backend/tests/test_attachment_api.py
git commit -m "feat(kernel): 附件上传即同意与 ask_required 减法+v4 迁移"
```

---

### Task 3: 内核·grant/中间件/端点减法

**Files:**
- Modify: uwork-client/backend/uwork_kernel/grant_store.py:28-33
- Modify: uwork-client/backend/uwork_kernel/attachment_router.py:50,79
- Modify: uwork-client/backend/uwork_kernel/attachment_policy.py:39-137
- Modify: uwork-client/backend/uwork_kernel/attachment_tool.py:13-15
- Test: uwork-client/backend/tests/test_attachment_tool.py:339-460

**Interfaces:**
- Consumes: Task 2 `classify_attachment`。
- Produces: `AttachmentPolicyMiddleware` 仅余 `on_system_prompt`；grant 值域＝preview/system_open/preview_network/edit。

- [ ] **Step 1: 写失败测试（无规则注入）**

```python
async def test_middleware_no_longer_injects_rules(tmp_path):
    mw = AttachmentPolicyMiddleware(
        store=AttachmentStore(tmp_path / "a.db"),
        policy=PathPolicy(execution_root=None),
        account_id=ACCOUNT, session_id="s1",
    )
    assert not hasattr(mw, "_apply") and not hasattr(mw, "on_reply")
    prompt = await mw.on_system_prompt(agent=None, current_prompt="base")
    assert prompt.startswith("base") and "附件使用" in prompt
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd uwork-client/backend && uv run pytest tests/test_attachment_tool.py -q`
Expected: FAIL（现状注入 ASK/DENY）。

- [ ] **Step 3: 删除注入与 attachment_add**

attachment_policy.py 删 `ATTACHMENT_RULE_SOURCE`/`_drop_round_rules`/`on_reply`/`_apply`/`_active_records` 与 PermissionEngine/PermissionRule import；保留 `on_system_prompt` 与 `ATTACHMENT_USAGE_PROMPT`、`build_attachment_assembly`（policy 工厂仍返回 middleware 供 system prompt）。grant_store.py `_GRANT_TTL_SECONDS` 删 attachment_add、增 `"edit": 300`。attachment_service.py `consume_grant` 删 attachment_add 特判分支（:238-246，消费前重验回 ready 改为对所有 operation 统一）。attachment_router.py IssueGrantRequest Literal 删 attachment_add 增 edit；删 confirm 类路由（若存在）与「draft 一律 ask_required」注释改述。attachment_tool.py docstring 删「ask 语义由中间件注入」句。

- [ ] **Step 4: 重写注入断言测试**

test_attachment_tool.py:339-460 原「ask_rules/deny_rules 含 read_attachment」断言改为「context 无 read_attachment 规则；hard deny 记录工具调用返回 DENIED」。

- [ ] **Step 5: 跑测试＋lint 确认绿**

Run: `cd uwork-client/backend && uv run pytest tests/test_attachment_tool.py tests/test_attachment_api.py -q && uv run ruff check . && uv run mypy uwork_kernel`
Expected: PASS。

- [ ] **Step 6: 提交**

```bash
git add uwork-client/backend/uwork_kernel/ uwork-client/backend/tests/
git commit -m "refactor(kernel): 附件域退出 PermissionEngine 与 attachment_add 减法"
```

---

### Task 4: 内核·编辑内容端点

**Files:**
- Modify: uwork-client/backend/uwork_kernel/attachment_router.py（新增 content GET/PUT）
- Modify: uwork-client/backend/uwork_kernel/attachment_service.py（新增 read_content/write_content）
- Test: uwork-client/backend/tests/test_attachment_content.py（新建）

**Interfaces:**
- Produces: `GET /v1/chat/attachments/{id}/content?grant_id&nonce`→`{content,mime,size,file_identity}`；`PUT .../content` body `{grant_id,nonce,content,base_identity}`→`{size,file_identity}`；错误码 `ATTACHMENT_GRANT_REPLAY/STALE/DENIED/EDIT_CONFLICT`。

- [ ] **Step 1: 写失败测试（写回＋身份冲突）**

```python
async def test_write_content_conflict_on_external_change(tmp_path):
    db = tmp_path / "a.db"
    ensure_chat_schema(db)
    service = AttachmentService(db_path=db, account_id="acc")
    target = tmp_path / "doc.md"
    target.write_text("old", encoding="utf-8")
    outcome = await service.register(("session", "s1"), str(target), "dev")
    rec = outcome.record
    issued = await service.issue_grant(rec.attachment_id, "edit", "n1")
    consumed = await service.consume_grant(issued.grant_id, "n1")
    assert consumed.ok
    target.write_text("external", encoding="utf-8")
    with pytest.raises(AttachmentServiceError) as exc:
        await service.write_content(
            rec.attachment_id, issued.grant_id, "new", base_identity=rec.file_identity
        )
    assert exc.value.code == "ATTACHMENT_EDIT_CONFLICT"
```
（新测试文件导入：`ensure_chat_schema`、`AttachmentService`、`AttachmentServiceError`、`pytest`。）

- [ ] **Step 2: 跑测试确认红**

Run: `cd uwork-client/backend && uv run pytest tests/test_attachment_content.py -q`
Expected: FAIL（方法不存在）。

- [ ] **Step 3: 实现 read_content/write_content**

read_content：校验已消费 edit grant＋身份＋hard deny→读全文（text/* 限 mime，非 text 拒 `ATTACHMENT_PREVIEW_UNSUPPORTED`）。write_content：校验已消费 edit grant＋hard deny＋`base_identity==当前 file_identity`（不等→EDIT_CONFLICT）→原子写（tmp＋os.replace）→重算 file_identity 返回。路由薄封装＋错误映射（冲突 409、校验 422）。

- [ ] **Step 4: 跑测试确认绿**

Run: `cd uwork-client/backend && uv run pytest tests/test_attachment_content.py -q && uv run mypy uwork_kernel`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add uwork-client/backend/uwork_kernel/ uwork-client/backend/tests/test_attachment_content.py
git commit -m "feat(kernel): 附件编辑内容端点与身份冲突保护"
```

---

### Task 5: main·预览渲染升级＋frame 守卫＋删 HTML 窗

**Files:**
- Modify: uwork-client/frontend/src/main/attachments.ts:485-543,935-993
- Modify: uwork-client/frontend/src/main/index.ts:204
- Modify: uwork-client/frontend/package.json（增 highlight.js、markdown-it、dompurify＋types）
- Test: uwork-client/frontend/src/main/__tests__/attachments.test.ts

**Interfaces:**
- Produces: `handlePreviewRequest` 对 text/markdown 返回预渲染静态 HTML（CSP script-src 'none'）；html 原文直出；image/pdf 原始字节；主窗 plugins:true＋will-frame-navigate 守卫。

- [ ] **Step 1: 写失败测试（markdown 预渲染＋CSP＋无脚本）**

```typescript
it("markdown 预览返回渲染 HTML 且 CSP 禁脚本", async () => {
  const res = await handlePreviewRequest({ url: _previewUrl(attMd) });
  const body = await res.text();
  expect(body).toContain("<h1>");
  expect(res.headers.get("content-security-policy")).toContain("script-src 'none'");
  expect(body).not.toContain("<script");
});
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/attachments.test.ts`
Expected: FAIL（现状 markdown 返回原始字节）。

- [ ] **Step 3: 实现预渲染与守卫**

attachments.ts 增 `renderTextHtml(name, text, lang)`（highlight.js 高亮→静态 HTML＋内联 CSS）与 `renderMarkdownHtml(text)`（markdown-it render→dompurify sanitize→静态 HTML＋CSS）；handlePreviewRequest 按 mime 分派：text/*→renderTextHtml、markdown→renderMarkdownHtml、html→原文＋现 CSP、image/pdf→原始字节。删除 `openHtmlPreviewWindow` 与 openPreview 的 html 分支（html 统一返回 preview_url 进面板 iframe）。index.ts:204 webPreferences 增 `plugins: true`；主窗 webContents 挂 `will-frame-navigate` 仅放行 `uwork-preview:` 否则 preventDefault。

- [ ] **Step 4: 跑测试确认绿**

Run: `cd uwork-client/frontend && pnpm install && pnpm exec vitest run src/main/__tests__/attachments.test.ts && pnpm exec tsc --noEmit`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/main/ uwork-client/frontend/package.json
git commit -m "feat(main): 预览 main 侧预渲染与 frame 守卫,删 HTML 独立窗"
```

---

### Task 6: main·confirm* 减法＋edit 通道＋显示截断删除

**Files:**
- Modify: uwork-client/frontend/src/main/attachments.ts:449,556-588,1063-1077
- Modify: uwork-client/frontend/src/main/chat-event-projection.ts:22,143-160,294-300
- Modify: uwork-client/frontend/src/preload/index.ts:329-338
- Test: uwork-client/frontend/src/main/__tests__/attachments.test.ts

**Interfaces:**
- Produces: preload `attachments.editContent(id)/saveContent(id,content,baseIdentity)/preview(id)/openSystem(id)`；删 confirmAdd/confirmPreview/confirmSystemOpen；`toolResultTextOf` 返回全文（无截断）。

- [ ] **Step 1: 写失败测试（toolResultTextOf 不截断）**

```typescript
it("工具结果全文回传不截断", () => {
  const big = "x".repeat(20000);
  expect(toolResultTextOf({ content: [{ type: "text", text: big }] })).toBe(big);
});
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/`
Expected: FAIL（现状截断 8192）。

- [ ] **Step 3: 删截断与 confirm*、增 edit 通道**

chat-event-projection.ts 删 `RESULT_TEXT_BYTE_LIMIT` 与 toolResultTextOf 截断分支、累积缓冲字节上限（改为全量累积）；attachments.ts 删 confirmAdd/confirmPreview/confirmSystemOpen 与 checkBeforeSensitiveOp 的 requires_confirm 分支（preview/openSystem 直接执行）；增 `editContent`（issue+consume edit grant→kernel GET content→IPC 返回全文）与 `saveContent`（kernel PUT content）；ipcMain 注册增删对应通道；preload 同步增删。

- [ ] **Step 4: 跑测试确认绿**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/ && pnpm exec tsc --noEmit`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/main/ uwork-client/frontend/src/preload/
git commit -m "refactor(main): 删 confirm* 与字节截断,增 edit 内容通道"
```

---

### Task 7: renderer·预览面板＋卡片纯卡化

**Files:**
- Create: uwork-client/frontend/src/renderer/src/components/AttachmentPanel.tsx
- Modify: uwork-client/frontend/src/renderer/src/pages/chat/AttachmentList.tsx:51-112
- Modify: uwork-client/frontend/src/renderer/src/pages/Chat.tsx:678-683,790-827
- Modify: uwork-client/frontend/src/renderer/src/theme/chat.css
- Test: uwork-client/frontend/src/renderer/src/pages/chat/__tests__/attachments.test.tsx

**Interfaces:**
- Consumes: preload `attachments.preview/openSystem/closePreview`（Task 6）。
- Produces: `<AttachmentPanel attachmentId onClose onSystemOpen/>`（沙箱 iframe src=preview_url、拖宽 min420、标题行）；`MessageAttachmentActions` 删 onConfirmAdd/onPreview/onSystemOpen，增 `onOpenPanel(id)`。

- [ ] **Step 1: 写失败测试（纯卡点击开面板、无 ask 按钮）**

```typescript
it("ready 卡点击开面板且无允许添加按钮", () => {
  render(<MessageAttachmentList attachments={[readyAtt]} actions={actions} />);
  expect(screen.queryByRole("button", { name: /允许添加/ })).toBeNull();
  fireEvent.click(screen.getByText(readyAtt.name));
  expect(actions.onOpenPanel).toHaveBeenCalledWith(readyAtt.attachment_id);
});
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/attachments.test.tsx`
Expected: FAIL。

- [ ] **Step 3: 实现面板与纯卡**

AttachmentList.tsx 删 ask_required 三动作分支与 onConfirmAdd/onPreview/onSystemOpen；PLAIN_CARD_STATUSES 扩为全部非 stale/denied；卡 onClick＝onOpenPanel。AttachmentPanel.tsx：调 preview 取 preview_url→`<iframe sandbox="" src={url}>`；标题行文件名＋系统打开 icon（openSystem）＋关闭（closePreview+onClose）；pointer 拖宽 min420。Chat.tsx attachmentActions 改 onOpenPanel=setPanelAtt；uw-chat-body 改 flex row 挂面板。chat.css 增面板/拖宽/iframe 样式。

- [ ] **Step 4: 跑测试确认绿**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/ && pnpm exec tsc --noEmit`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/renderer/
git commit -m "feat(renderer): 附件右预览面板与卡片纯卡化"
```

---

### Task 8: renderer·Monaco 编辑流

**Files:**
- Create: uwork-client/frontend/src/renderer/src/components/AttachmentEditor.tsx
- Modify: uwork-client/frontend/src/renderer/src/components/AttachmentPanel.tsx（编辑入口/态切换）
- Modify: uwork-client/frontend/package.json（增 @monaco-editor/react）
- Test: uwork-client/frontend/src/renderer/src/components/__tests__/AttachmentEditor.test.tsx（新建）

**Interfaces:**
- Consumes: preload `attachments.editContent/saveContent`（Task 6）。
- Produces: `<AttachmentEditor attachmentId mime baseIdentity onSaved onCancel/>`（Monaco 懒加载、保存/取消、Markdown 源码/预览切换）。

- [ ] **Step 1: 写失败测试（text 可编辑、保存回写、冲突提示）**

```typescript
it("保存调用 saveContent 并透传 baseIdentity", async () => {
  const save = vi.fn().mockResolvedValue({ status: 200, body: { size: 3, file_identity: "i2" } });
  render(<AttachmentEditor attachmentId="a1" mime="text/plain" baseIdentity="i1"
    bridge={{ editContent: vi.fn().mockResolvedValue({ status: 200, body: { content: "old" } }), saveContent: save }}
    onSaved={vi.fn()} onCancel={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: /保存/ }));
  expect(save).toHaveBeenCalledWith("a1", expect.any(String), "i1");
});
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/AttachmentEditor.test.tsx`
Expected: FAIL（组件不存在）。

- [ ] **Step 3: 实现编辑器**

AttachmentEditor.tsx：挂载调 editContent 取全文＋baseIdentity；`lazy(() => import("@monaco-editor/react"))` 渲染 Monaco（language 按 mime/扩展名、theme 跟随）；保存调 saveContent(content, baseIdentity)，409→冲突提示不覆盖；Markdown 增源码/预览切换（预览复用面板 iframe）。AttachmentPanel 标题行对 text/* 增「编辑」入口切编辑态。

- [ ] **Step 4: 跑测试确认绿**

Run: `cd uwork-client/frontend && pnpm install && pnpm exec vitest run src/renderer/src/components/__tests__/ && pnpm exec tsc --noEmit`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/renderer/ uwork-client/frontend/package.json
git commit -m "feat(renderer): text/* 附件 Monaco 编辑与冲突保护"
```

---

### Task 9: renderer·工具结果限高滚动全文

**Files:**
- Modify: uwork-client/frontend/src/renderer/src/pages/chat/blocks/ProcessBlocks.tsx:94-97,285-320
- Modify: uwork-client/frontend/src/renderer/src/theme/chat.css
- Test: uwork-client/frontend/src/renderer/src/pages/chat/__tests__/ChatView.test.tsx

**Interfaces:**
- Consumes: Task 6 全文 `result_text`。
- Produces: 工具行展开＝限高（max-height）＋overflow 滚动代码块装全文。

- [ ] **Step 1: 写失败测试（展开渲染全文且容器可滚动）**

```typescript
it("工具结果展开渲染全文不限字节", () => {
  const big = "y".repeat(20000);
  render(<ProcessBlocks blocks={[toolBlock(big)]} />);
  fireEvent.click(screen.getByRole("button", { name: /展开/ }));
  expect(screen.getByText(big)).toBeInTheDocument();
});
```

- [ ] **Step 2: 跑测试确认红**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/ChatView.test.tsx`
Expected: FAIL（现状上游已截断，全文不在）。

- [ ] **Step 3: 改展开为限高滚动**

ProcessBlocks.tsx 展开 detail 代码块加 className `uw-tool-result-scroll`；chat.css `.uw-tool-result-scroll{max-height:320px;overflow:auto;}`（高度经验值）；删除任何 renderer 侧再截断。用户消息 clamp+弹窗已存在不改。

- [ ] **Step 4: 跑测试确认绿**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/chat/__tests__/ && pnpm exec tsc --noEmit`
Expected: PASS。

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/renderer/
git commit -m "feat(renderer): 工具结果限高滚动全文,零字节截断"
```

---

### Task 10: 集成验证与真机走查

**Files:** 无新增（验证泳道，跨 worktree 合并后跑）

- [ ] **Step 1: 全量门禁**

Run: `make guardrails && make kernel-test && make kernel-lint && make client-check`
Expected: 全绿；红先归因（本次改动 vs 既有）。

- [ ] **Step 2: 内核冒烟**

Run: `cd uwork-client/frontend && pnpm smoke:kernel`
Expected: 上传→发送→读取全链无确认卡。

- [ ] **Step 3: 真机走查清单**

上传根外文件→卡片纯卡无按钮→发送→模型读取无授权卡；点击卡→右面板预览（md 渲染/代码高亮/html 沙箱/pdf/图片）；拖宽/系统打开/关闭；text 编辑→保存回写→外部改动再保存→冲突提示；工具结果展开滚动看全文（>8KiB 不丢）；长用户消息 clamp+弹窗（回归）。

- [ ] **Step 4: 合并与收尾提交**

各泳道复审通过后合入 main（条件式授权，push 另确认）；清理 worktree。
```bash
git commit -m "chore: 合入附件上传即同意/预览编辑/显示披露整改"
```

## Self-Review 结论

- 规格覆盖：设计基线 1-8 逐条对应 Task 1-9；显示轴用户消息已存在不改（Task 9 注明）；轴 B 投影维持不变（无任务＝正确，不改）。
- 占位符：无 TBD/TODO；代码步均含实现或精确编辑指令＋测试代码。
- 类型一致：`classify_attachment`/`onOpenPanel`/`editContent/saveContent`/`AttachmentPanel/Editor` 跨任务签名一致；grant 值域 preview/system_open/preview_network/edit 全链统一。