# 管理配置域结构性整改实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 修复邮件发送闭环，并将管理端配置域重构为扁平导航、协同配置、供应商预设、模型同步与强类型结构化表单。

**Architecture:** 沿用现有 React/AntD 控制台与 Spring Boot 云端，不新增服务。邮件配置继续版本化落库，新增完整发件邮箱与分阶段连接测试；模型渠道继续使用现有 JSON 存储，但管理接口改为强类型 DTO，并增加只读模型同步与选择性批量添加。

**Tech Stack:** TypeScript、React 19、AntD 6、Vite 8、Vitest；Java 25、Spring Boot 4.1、Jakarta Mail/Angus Mail、MySQL 8、Flyway、Maven/Surefire。

**Spec:**
- `docs/design/console-ui.md` §5、§7、§11
- `docs/design/software-design.md` §2.7.1、§6.5.4、§6.5.5、§6.9、§7.13
- `docs/design/platform.md` US-PLT-05、US-PLT-11、US-PLT-19
- `docs/design/glossary.md` A.2.8

## Global Constraints

- 文档与代码注释一律中文；新增术语先登记 `docs/design/glossary.md`。
- 表、字段、接口、错误码只登记在 `docs/design/software-design.md`；改表新增 Flyway 迁移，不修改已应用迁移。
- 凭证不明文回显，不进入日志、审计metadata 或导出；留空编辑不误清空。
- 管理面前端不平行手搓后端 mock 契约；集成测试直调真实接口。
- 原生 JSON 只作高级逃生口，默认配置面必须使用强类型结构化控件。
- 新增策略字段必须同轮实现运行时消费与测试，禁止“有写无读”。
- 邮件成功只称「服务商已受理」；没有回执/webhook 不宣称收件箱送达。
- 真实 SMTP 授权码、API Key 与登录凭证不得由自动化读取或代填；真实外发由用户手动验收。
- 每阶段先红后绿；提交与推送仅在用户明确授权后执行，本计划不授权提交。
- 门禁命令：`make guardrails`、`make console-check`、`make cloud-test`、`pnpm build`；IT 必须带 `-Dtest` 与 `-Dgroups=it`。

---

## File Structure

| 单元 | 文件 | 职责 |
|---|---|---|
| 全局外壳 | `uwork-console/src/styles/global.css`、`src/main.tsx`、`src/layout/AdminLayout.tsx` | 重置浏览器默认边距，扁平分组菜单 |
| 协同配置壳 | `src/domains/platform/collaboration/CollaborationConfigPage.tsx`、`src/App.tsx` | 单入口、页内 Tab、URL 可恢复 |
| 邮件接口 | `uwork-console/src/api/email.ts` | 邮件预设、配置、连接测试、测试发送类型与请求 |
| 邮件页面 | `src/domains/platform/platform/EmailConfigPage.tsx` | 服务商预设、完整发件邮箱、分阶段测试 |
| 登录配置 | `src/domains/platform/authconfig/AuthConfigPage.tsx` | 移入协同配置 Tab，去整页 Card |
| 邮件迁移 | `uwork-server/src/main/resources/db/migration/V4__email_from_address.sql` | `from_domain` 迁移为 `from_email` |
| 邮件配置 | `mail/MailConfigRepository.java`、`mail/MailConfigService.java`、`mail/MailConfigAdminController.java` | 版本化配置、完整发件邮箱、凭证管理 |
| 邮件预设/诊断 | `mail/EmailPresetService.java`、`mail/MailConnectionTester.java`、`mail/MailTestResult.java` | 非密钥预设与分阶段连接测试 |
| SMTP 测试夹具 | `uwork-server/src/test/java/com/uwork/server/mail/SmtpTestServer.java` | 本地脚本化 SMTP 对话，验证认证阶段而不外发 |
| 渠道契约 | `gateway/dto/ChannelPresetView.java`、`gateway/RetryPolicy.java`、`gateway/ParamMapping.java`、`gateway/CatalogEntry.java` | 强类型渠道配置 |
| 渠道预设 | `gateway/ChannelPresetService.java` | 生产加载六家映射种子 |
| 模型同步 | `gateway/ChannelModelSyncService.java`、`gateway/ChannelModelController.java` | 同步候选、批量添加、移除 |
| 渠道运行时 | `gateway/UpstreamClient.java`、`gateway/GatewayController.java` | 消费渠道请求超时 |
| 渠道页面 | `src/domains/platform/model/ChannelsPage.tsx`、`ChannelDrawer.tsx`、`ModelPicker.tsx`、`ParamMappingFields.tsx` | 短创建、分步编辑、结构化策略、模型选择 |
| 渠道 API | `src/api/model.ts` | 强类型渠道、预设、同步与批量添加接口 |

---

## Phase 1：外壳与邮件闭环

### Task 1：全局重置、扁平菜单与协同配置路由壳

**Files:**
- Create: `uwork-console/src/styles/global.css`
- Create: `uwork-console/src/domains/platform/collaboration/CollaborationConfigPage.tsx`
- Modify: `uwork-console/src/main.tsx`
- Modify: `uwork-console/src/layout/AdminLayout.tsx:45-153,228-296`
- Modify: `uwork-console/src/App.tsx`
- Test: `uwork-console/src/__tests__/routing.test.tsx`
- Test: `uwork-console/src/domains/platform/collaboration/__tests__/CollaborationConfigPage.test.tsx`

**Interfaces:**
- Produces: `/ops/collaboration`、`/ops/collaboration/auth`、`/ops/collaboration/mail`；`PLATFORM_NAV` 的“协同配置”项指向 `/ops/collaboration`。
- Produces: `flatMenuItems(nav)`，分组使用 AntD `type: 'group'`，不再生成 `SubMenu`/openKeys。

- [x] **Step 1: 写失败路由测试**

```tsx
it('协同配置为单入口且页内 Tab 可恢复', async () => {
  render(
    <MemoryRouter initialEntries={['/ops/collaboration/mail']}>
      <Routes>
        <Route path="/ops/collaboration" element={<CollaborationConfigPage />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByRole('tab', {name: '邮件服务'})).toHaveAttribute('aria-selected', 'true');
});
```

- [x] **Step 2: 跑红**

Run: `pnpm exec vitest run src/__tests__/routing.test.tsx`
Expected: 路由不存在或仍出现 `.ant-menu-submenu`。

- [x] **Step 3: 实现全局重置与扁平菜单**

```css
html,
body,
#root {
  width: 100%;
  height: 100%;
  margin: 0;
}

body {
  background: var(--ant-color-bg-layout, #f6f7f9);
}
```

在 `main.tsx` 引入该文件；`menuItems` 返回分组标签与平铺菜单项；删除 `defaultOpenKeys` 及二级展开状态。同步更新 `routing.test.tsx` 中旧“账号与访问”组名与“当前组已展开”断言。

- [x] **Step 4: 实现协同配置页**

`CollaborationConfigPage` 只负责 Tab 与路由：`auth`、`mail` 两个子路由；Tab key 写入 URL，不使用组件内部临时选中态。

- [x] **Step 5: 跑绿与构建**

Run: `pnpm typecheck && pnpm exec vitest run src/__tests__/routing.test.tsx && pnpm build`
Expected: 全部通过。

- [ ] **Step 6: 浏览器验收**（待真实外部验证）

在 1280px 与 375px 下确认：页面外围无白边；菜单无二级箭头；刷新 `/ops/collaboration/mail` 后仍停在邮件 Tab。

> 状态：路由存在性与协同 Tab 刷新恢复已由组件测试断言；真实浏览器 1280/375px 走查待服务接管后与 Task 11 Step 3 一并执行（375px 既有外壳 268px 横向溢出为延期既有问题，非本轮引入）。

- [x] **Step 7: 提交（用户授权后）**

`git commit -m "refactor(console): 扁平导航并新增协同配置路由壳"`

### Task 2：邮件完整发件邮箱与 V4 迁移

**Files:**
- Create: `uwork-server/src/main/resources/db/migration/V4__email_from_address.sql`
- Modify: `uwork-server/src/main/java/com/uwork/server/mail/MailConfigRepository.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/mail/MailConfigService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/mail/MailConfigAdminController.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/MailConfigIT.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/CloudSchemaIT.java`

**Interfaces:**
- Produces: `MailConfigRow.fromEmail()` 替代 `fromDomain()`。
- Produces: `save(String providerType, JsonNode connection, String credential, String fromEmail, String fromDisplay, Integer expectedVersion)`；`summary()` 返回 `from_email` 与安全 `connection`。
- Migration: 旧 `from_domain` 不含 `@` 时迁移为 `noreply@from_domain`；已含 `@` 时原样迁移。
- Test helper: `configBody(String fromEmail, String host, int port, String securityMode)`。

- [x] **Step 1: 写失败 IT**

```java
@Test
void savesFullSenderEmailAndEchoesItWithoutCredential() throws Exception {
    mvc.perform(put("/api/v1/admin/email-config")
                    .header("Authorization", ItAccounts.bearer(operatorToken))
                    .contentType(MediaType.APPLICATION_JSON)
                    .content(configBody("463467022@qq.com", "smtp.qq.com", 587, "starttls")))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.from_email").value("463467022@qq.com"));
    assertThat(configs.loadLatest().orElseThrow().fromEmail()).isEqualTo("463467022@qq.com");
}
```

- [x] **Step 2: 跑红**

Run: `mvn -q test -Dtest=MailConfigIT#savesFullSenderEmailAndEchoesItWithoutCredential -Dgroups=it -Dsurefire.exclude.it=`
Expected: 编译失败或 JSON 路径 `from_email` 不存在。

- [x] **Step 3: 新增 V4 迁移**

```sql
UPDATE system_email_config
SET from_domain = CASE
    WHEN from_domain LIKE '%@%' THEN from_domain
    ELSE CONCAT('noreply@', from_domain)
END;

ALTER TABLE system_email_config
    CHANGE COLUMN from_domain from_email VARCHAR(320) NOT NULL;
```

- [x] **Step 4: 改仓储、服务与控制器**

`InternetAddress` 严格解析 `from_email`；`MimeMessage.setFrom(new InternetAddress(fromEmail))` 不再拼 `noreply@`。所有响应、审计与测试改用 `from_email`。

- [x] **Step 5: 跑绿**

Run: `mvn -q test -Dtest=MailConfigIT,CloudSchemaIT -Dgroups=it -Dsurefire.exclude.it=`
Expected: 邮件 IT 与当前态 schema 断言通过。

- [x] **Step 6: 提交（用户授权后）**

`git commit -m "feat(mail): 迁移完整发件邮箱并严格校验"`

### Task 3：邮件服务商预设、安全模式与分阶段连接测试

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/mail/EmailPresetService.java`
- Create: `uwork-server/src/main/java/com/uwork/server/mail/MailConnectionTester.java`
- Create: `uwork-server/src/main/java/com/uwork/server/mail/MailTestResult.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/mail/MailConfigService.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/mail/MailConfigAdminController.java`
- Test: `uwork-server/src/test/java/com/uwork/server/mail/SmtpTestServer.java`
- Test: `uwork-server/src/test/java/com/uwork/server/mail/MailConnectionTesterTest.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/MailConfigIT.java`

**Interfaces:**
- Produces: `record EmailConnection(String provider, String host, int port, String securityMode, String username)`。
- Produces: `record MailTestResult(boolean ok, String stage, long latencyMs, String traceId, boolean retryable, String detail)`。
- Produces: `List<EmailPreset> presets()`；`MailTestResult testConnection(EmailConnection connection, String credential)`。
- Endpoints: `GET /api/v1/admin/email-presets`、`POST /api/v1/admin/email-config/connection-test`。

- [x] **Step 1: 写失败单测**

```java
@Test
void classifiesMissingAuthAsAuthStageWithoutLeakingCredential() {
    try (SmtpTestServer smtp = SmtpTestServer.noAuth()) {
        MailTestResult result = tester.testConnection(
                new EmailConnection("custom", "127.0.0.1", smtp.port(), "none", "user"),
                "secret-never-printed");
        assertThat(result.stage()).isEqualTo("auth");
        assertThat(result.retryable()).isFalse();
        assertThat(result.detail()).doesNotContain("secret-never-printed");
    }
}
```

- [x] **Step 2: 跑红**

Run: `mvn -q test -Dtest=MailConnectionTesterTest`
Expected: 类或方法不存在。

- [x] **Step 3: 实现预设注册表**

预设资源只含 `provider/label/host/port/security_mode`；QQ、163、Outlook 的值以官方文档核准后录入，`custom` 不填默认主机。`provider_type` 管理面只允许 `smtp`。

- [x] **Step 4: 实现连接测试与 SMTP 夹具**

`SmtpTestServer.noAuth()` 在随机本地端口返回 `220`，对 `EHLO` 返回不带 `AUTH` 的 `250`，对 `MAIL FROM` 返回 `503 Error: need EHLO and AUTH first !`，并正确响应 `QUIT`；测试结束后关闭 socket 与线程。

使用显式 `Transport.connect()` 获取阶段；设置 `mail.smtp.auth=true`、STARTTLS 时 `mail.smtp.starttls.required=true`、SSL 时 `mail.smtp.ssl.enable=true` 与 `mail.smtp.ssl.checkserveridentity=true`。异常按 `UnknownHostException`、`ConnectException`、`SSLException`、`AuthenticationFailedException`、`SendFailedException` 映射阶段。

- [x] **Step 5: 实现脱敏错误与日志**

`EMAIL_SEND_FAILED` 附加 `stage/retryable/trace_id`；WARN 只含 trace_id、stage、host、port 与异常类型，不含凭证、正文或完整邮件地址。

- [x] **Step 6: 跑绿**

Run: `mvn -q test -Dtest=MailConnectionTesterTest`
Expected: 本地 SMTP 阶段分类通过。

Run: `mvn -q test -Dtest=MailConfigIT -Dgroups=it -Dsurefire.exclude.it=`
Expected: 预设列表与连接测试 IT 通过。

- [x] **Step 7: 提交（用户授权后）**

`git commit -m "feat(mail): 增加服务商预设与分阶段连接测试"`

### Task 4：邮件配置页结构化整改

**Files:**
- Create: `uwork-console/src/api/email.ts`
- Modify: `uwork-console/src/domains/platform/platform/EmailConfigPage.tsx`
- Test: `uwork-console/src/domains/platform/platform/__tests__/EmailConfigPage.test.tsx`

**Interfaces:**
- Consumes: Task 3 的预设与连接测试端点。
- Produces: `EmailConfigSummary.from_email`、`EmailConnection.security_mode`、`MailTestResult` 前端类型；摘要 `configured=false` 时展示 `missing_fields` 并阻止发送。

- [x] **Step 1: 写失败组件测试**

```tsx
it('选择 QQ 预设回填安全连接并保留凭证不可见', async () => {
  render(<EmailConfigPage />);
  await userEvent.click(screen.getByText('QQ 邮箱'));
  expect(screen.getByLabelText('SMTP 主机')).toHaveValue('smtp.qq.com');
  expect(screen.getByLabelText('端口')).toHaveValue('465');
  expect(screen.getByLabelText('安全模式')).toHaveValue('ssl');
  expect(screen.getByLabelText(/凭证/)).toHaveValue('');
});
```

- [x] **Step 2: 跑红**

Run: `pnpm exec vitest run src/domains/platform/platform/__tests__/EmailConfigPage.test.tsx`
Expected: 预设或安全模式控件不存在。

- [x] **Step 3: 重构页面**

删除整页 Card 与 API 形态选项；分区展示「服务商与连接」「发件身份」「凭证」「诊断」；`configured=false` 时展示 `missing_fields` 并禁用测试发送；连接测试与测试邮件分开；结果显示 stage、耗时、trace_id、retryable。

- [x] **Step 4: 跑绿与构建**

Run: `pnpm typecheck && pnpm exec vitest run src/domains/platform/platform/__tests__/EmailConfigPage.test.tsx && pnpm build`
Expected: 全部通过。

- [ ] **Step 5: 真实验收**（待真实外部验证）

用户手动填入 QQ 授权码，先跑连接测试，再发测试邮件；确认日志含 trace_id 但不含授权码。

> 状态：待真实外部验证——真实 QQ 授权码由用户手动执行，自动化不得读取或代填凭证。

- [x] **Step 6: 提交（用户授权后）**

`git commit -m "refactor(console): 重构邮件预设与诊断页面"`

### Task 5：登录注册配置移入协同配置

**Files:**
- Modify: `uwork-console/src/domains/platform/authconfig/AuthConfigPage.tsx`
- Modify: `uwork-console/src/domains/platform/collaboration/CollaborationConfigPage.tsx`
- Test: `uwork-console/src/domains/platform/authconfig/__tests__/AuthConfigPage.test.tsx`

**Interfaces:**
- Consumes: 现有 `GET/PUT /api/v1/admin/auth-config` 与 `impact-preview`，不改后端契约。

- [x] **Step 1: 写失败测试**

```tsx
it('协同配置登录 Tab 不渲染整页 Card', () => {
  const {container} = render(<AuthConfigPage />);
  expect(container.querySelector('.ant-card-body')).toBeNull();
});
```

- [x] **Step 2: 跑红**

Run: `pnpm exec vitest run src/domains/platform/authconfig/__tests__/AuthConfigPage.test.tsx`
Expected: 仍存在 `.ant-card-body`。

- [x] **Step 3: 去 Card 并分区**

保留九项配置、影响预览与高风险发布确认；改为状态摘要、登录方式、注册规则、登录页四个分区。

- [x] **Step 4: 跑绿**

Run: `pnpm typecheck && pnpm exec vitest run src/domains/platform/authconfig/__tests__/AuthConfigPage.test.tsx`
Expected: 通过。

- [x] **Step 5: 提交（用户授权后）**

`git commit -m "refactor(console): 登录注册配置并入协同配置"`

---

## Phase 2：渠道预设与结构化策略

### Task 6：渠道强类型契约与供应商预设 API

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelPresetService.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ChannelPresetView.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/RetryPolicy.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ParamMapping.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/CatalogEntry.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelJson.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/AdminControllers.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/ChannelAdminIT.java`

**Interfaces:**
- Produces: `GET /api/v1/admin/channel-presets`。
- Produces: `RetryPolicy(Integer maxRetries, Integer timeoutMs)`（创建补默认，PATCH 缺省保留）；`ParamMapping(List<String> passthroughFields, Map<String,String> rename, String protocol)`；`CatalogEntry(String modelId, String upstreamModelId)`。
- `ChannelCreateRequest`/`ChannelPatchRequest` 的三个 JSON 字段改为上述强类型 record。

- [x] **Step 1: 写失败 IT**

```java
@Test
void listsSixProductionPresetsWithoutCredentials() throws Exception {
    mvc.perform(get("/api/v1/admin/channel-presets")
                    .header("Authorization", ItAccounts.bearer(operatorToken)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.length()").value(6))
            .andExpect(jsonPath("$[0].provider").value("dashscope"));
}
```

- [x] **Step 2: 跑红**

Run: `mvn -q test -Dtest=ChannelAdminIT#listsSixProductionPresetsWithoutCredentials -Dgroups=it -Dsurefire.exclude.it=`
Expected: 404。

- [x] **Step 3: 生产加载种子并加 DTO**

`ChannelPresetService` 读取现有 `channel_param_mapping_seeds.json`；响应不含任何凭证。`ChannelJson` 增加 record ↔ JsonNode 转换，保留现有结构约束并补 `rename` 值类型校验。

- [x] **Step 4: 跑绿**

Run: `mvn -q test -Dtest=ChannelAdminIT -Dgroups=it -Dsurefire.exclude.it=`
Expected: 预设与既有渠道 CRUD/探活通过。

- [x] **Step 5: 提交（用户授权后）**

`git commit -m "feat(channel): 生产化供应商预设与强类型配置契约"`

### Task 7：渠道短创建 Modal 与结构化 Drawer

**Files:**
- Create: `uwork-console/src/domains/platform/model/ChannelDrawer.tsx`
- Create: `uwork-console/src/domains/platform/model/ParamMappingFields.tsx`
- Modify: `uwork-console/src/domains/platform/model/ChannelsPage.tsx`
- Modify: `uwork-console/src/api/model.ts`
- Test: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`

**Interfaces:**
- Consumes: Task 6 的预设与强类型 DTO。
- Produces: `ChannelDrawer` 的 `open/channel/onClose/onSaved`；`ParamMappingFields` 的 `passthroughFields/rename` 受控值。

- [x] **Step 1: 写失败组件测试**

```tsx
it('新建渠道先选预设且策略区无 JSON TextArea', async () => {
  render(<ChannelsPage />);
  await userEvent.click(screen.getByRole('button', {name: '新建渠道'}));
  await userEvent.click(screen.getByText('DeepSeek'));
  expect(screen.getByLabelText('API 地址')).toHaveValue('https://api.deepseek.com/v1');
  expect(document.querySelector('textarea')).toBeNull();
});
```

- [x] **Step 2: 跑红**

Run: `pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx`
Expected: 预设不存在或仍出现 TextArea。

- [x] **Step 3: 拆分交互**

新建 Modal 只收名称、供应商、API 地址（字段名 `base_url`）、API Key、优先级、权重；创建成功后打开 Drawer。Drawer 分「连接」「模型」「策略」；重试用 InputNumber，透传字段用 Select mode=tags，rename 用 Form.List 键值行，模型目录用表格。

- [x] **Step 4: 去嵌套确认**

普通编辑在 Drawer 内展示变更摘要并单次提交；仅密钥轮换、停用、批量删除使用 ConfirmChange。

- [x] **Step 5: 跑绿与构建**

Run: `pnpm typecheck && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx && pnpm build`
Expected: 通过。

- [x] **Step 6: 提交（用户授权后）**

`git commit -m "refactor(console): 渠道预设与结构化配置抽屉"`

### Task 8：消费渠道请求超时

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/UpstreamClient.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayController.java:327-332`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/RetryPolicy.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/GatewayProxyIT.java`

**Interfaces:**
- Produces: `UpstreamClient.send(String baseUrl, String apiKey, byte[] body, boolean stream, boolean anthropicProtocol, Duration requestTimeout)`。
- Produces: `RetryPolicy.timeoutMs(String retryPolicyJson)`，缺省 120000，范围 1000..120000。

- [x] **Step 1: 写失败 IT**

在 `GatewayProxyIT` 的上游测试服务增加延迟响应端点，渠道 `retry_policy.timeout_ms=1000`，断言请求在 1 秒级失败并进入既有重试/切换分类，而不是固定等待 120 秒。

- [x] **Step 2: 跑红**

Run: `mvn -q test -Dtest=GatewayProxyIT -Dgroups=it -Dsurefire.exclude.it=`
Expected: 未按渠道超时失败。

- [x] **Step 3: 实现超时消费**

`HttpRequest.Builder.timeout(requestTimeout)` 使用渠道值；`max_retries` 继续由既有 `RetryPolicy` 消费。不同时新增未实现的退避、抖动或重试码字段。

- [x] **Step 4: 跑绿**

Run: `mvn -q test -Dtest=GatewayProxyIT,FailoverIT -Dgroups=it -Dsurefire.exclude.it=`
Expected: 超时与故障转移均通过。

- [x] **Step 5: 提交（用户授权后）**

`git commit -m "fix(gateway): 消费渠道请求超时配置"`

---

## Phase 3：模型同步与选择性添加

### Task 9：模型同步、批量添加与移除 API

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelModelSyncService.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelModelController.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ModelCandidate.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/dto/ModelBatchRequest.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelAdminService.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/ChannelModelSyncIT.java`

**Interfaces:**
- Produces: `POST /api/v1/admin/channels/{id}/models/sync` → `{channel_id, synced_at, candidates:[{upstream_model_id, already_added}]}`。
- Produces: `POST /api/v1/admin/channels/{id}/models`，body=`{models:[{model_id,upstream_model_id}]}`。
- Produces: `DELETE /api/v1/admin/channels/{id}/models/{model_id}`。
- `syncModels` 只读上游；`addModels` 幂等；移除写审计。Origin 变更必须重填密钥；URL/密钥/响应大小受控；上游失败 502 并附 `http_status`。

- [x] **Step 1: 写失败 IT**

沿用 `ItBase`/`ItAccounts`，在 `@BeforeEach` 创建 active 渠道并启动本地 `/models` 测试服务；测试服务返回 `{"data":[{"id":"model-a"}]}`，渠道密钥使用测试值。

```java
@Test
void syncReturnsCandidatesWithoutWritingCatalog() throws Exception {
    mvc.perform(post("/api/v1/admin/channels/{id}/models/sync", channelId)
                    .header("Authorization", ItAccounts.bearer(operatorToken)))
            .andExpect(status().isOk())
            .andExpect(jsonPath("$.candidates[0].upstream_model_id").value("model-a"));
    assertThat(channelAdmin.find(channelId).modelCatalogJson()).isEqualTo("[]");
}
```

- [x] **Step 2: 跑红**

Run: `mvn -q test -Dtest=ChannelModelSyncIT -Dgroups=it -Dsurefire.exclude.it=`
Expected: 404。

- [x] **Step 3: 实现只读同步**

首批只对 OpenAI 兼容渠道复用渠道密钥请求 `{base_url}/models`，解析 `data[].id`；Anthropic 等未核证列表接口的渠道显示手动添加，不猜测同步端点。非 2xx、空列表、非法 JSON 均显式失败，不静默返回空成功。

- [x] **Step 4: 实现批量添加/移除**

添加前校验 `CatalogEntry`，同 `model_id` 或同 `upstream_model_id` 已存在时幂等跳过；返回 added/skipped；移除写审计，若渠道因此无模型，响应显式提示该渠道将不再参与路由，不静默成功。

- [x] **Step 5: 跑绿**

Run: `mvn -q test -Dtest=ChannelModelSyncIT,ChannelAdminIT -Dgroups=it -Dsurefire.exclude.it=`
Expected: 通过。

- [x] **Step 6: 提交（用户授权后）**

`git commit -m "feat(channel): 模型同步与选择性批量添加"`

### Task 10：模型选择器与渠道 Drawer 接线

**Files:**
- Create: `uwork-console/src/domains/platform/model/ModelPicker.tsx`
- Modify: `uwork-console/src/domains/platform/model/ChannelDrawer.tsx`
- Modify: `uwork-console/src/api/model.ts`
- Test: `uwork-console/src/domains/platform/model/__tests__/ModelPages.test.tsx`

**Interfaces:**
- Consumes: Task 9 的同步与批量添加接口。
- Produces: `ModelPicker` 的 `channelId/candidates/onAdded`；候选项支持搜索、全选当前筛选、已添加禁用、幂等结果反馈。

- [x] **Step 1: 写失败组件测试**

```tsx
it('同步后只添加勾选模型且已添加项不可重复添加', async () => {
  render(<ModelPicker channelId="chan-1" />);
  await userEvent.click(screen.getByRole('button', {name: '同步模型'}));
  await userEvent.click(screen.getByRole('checkbox', {name: 'model-a'}));
  await userEvent.click(screen.getByRole('button', {name: '添加所选'}));
  expect(screen.getByText('已添加 1，跳过 0')).toBeInTheDocument();
  expect(screen.getByRole('checkbox', {name: 'model-a'})).toBeDisabled();
});
```

- [x] **Step 2: 跑红**

Run: `pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx`
Expected: 选择器不存在。

- [x] **Step 3: 实现选择器**

同步按钮展示 loading/错误；候选表支持搜索与筛选；批量添加后刷新渠道目录；无 `/models` 的供应商显示“手动添加”入口，不伪造同步成功。

- [x] **Step 4: 跑绿与构建**

Run: `pnpm typecheck && pnpm exec vitest run src/domains/platform/model/__tests__/ModelPages.test.tsx && pnpm build`
Expected: 通过。

- [x] **Step 5: 提交（用户授权后）**

`git commit -m "feat(console): 模型同步与选择性添加界面"`

### Task 11：配置域全量验收与文档收口

**Files:**
- Modify: `docs/design/console-ui.md` §11 验收记录
- Modify: `docs/design/software-design.md` §6.5、§7.13 实施回写
- Modify: `docs/design/platform.md` US-PLT-05、US-PLT-19 验证结论
- Modify: `docs/plans/config-domain-remediation-2026-11.md` 勾选完成项

**Interfaces:**
- Produces: 可复现的验证记录，明确真实 SMTP 与真实供应商模型同步是否由用户完成。

- [x] **Step 1: 数据库迁移验证**

Run: `make cloud-db-reset && mvn -q test -Dtest=CloudSchemaIT,MailConfigIT,ChannelModelSyncIT -Dgroups=it -Dsurefire.exclude.it=`
Expected: 迁移链、邮件 IT、模型同步 IT 通过。

> 证据（2026-11-24）：`make cloud-db-reset` 重放迁移链至 v4；CloudSchemaIT 6/6、MailConfigIT 28/28、ChannelModelSyncIT 33/33 全部通过。

- [x] **Step 2: 全量门禁**

Run: `make guardrails && make console-check && make cloud-test && pnpm --dir uwork-console build`
Expected: 全部通过；IT 单独执行，不把 `mvn test` 默认排除 IT 误当全量。

> 证据（2026-11-24）：`make guardrails` 四项通过；`make console-check` tsc＋Vitest 181/181；`mvn -q test`（默认排除 it 组）exit 0；`pnpm --dir uwork-console build` exit 0；`git diff --check` 无空白错误。

- [ ] **Step 3: 浏览器验收**（待真实外部验证）

1280px 与 375px 检查：无白边、无二级菜单、协同 Tab 可刷新恢复、邮件预设与阶段诊断可用、渠道 Drawer 无 JSON 主编辑面、模型同步后可选择性添加；控制台无本轮新增 error。

> 状态：待真实外部验证——浏览器验收待服务接管（云端服务真实启动）后执行。

- [ ] **Step 4: 真实外部验收**（待真实外部验证）

用户手动使用 QQ 授权码完成连接测试与测试邮件；至少一个真实供应商完成模型同步并添加模型。未完成则明确标注“待真实外部验证”，不洗成通过。

> 状态：待真实外部验证——真实 QQ SMTP 授权码连接测试/测试邮件与真实供应商模型同步均待用户手动执行，未完成不视为通过。

- [x] **Step 5: 文档回写**

把实际接口、字段、错误阶段与验证证据回写设计文档；删除计划中未采用的方案，不保留兼容别名。

> 状态：随本提交回写——§2.7.1/§6.5.4/§6.5.5/§7.13、US-PLT-05/US-PLT-19、console-ui §5/§7/§11、glossary A.2.8 已按实现核对；§7.13 修正一处文档口径（不设独立「移除凭证」端点，凭证以再次保存轮换）。Step 3/4 外部证据待真实验证后补录。

- [x] **Step 6: 提交（用户授权后）**

`git commit -m "docs: 回写配置域整改验证结论"`

---

## Self-Review

- **Spec coverage:** Task 1/5 覆盖全局重置、扁平菜单与协同配置；Task 2/3/4 覆盖完整发件邮箱、预设、安全模式、分阶段诊断与发送语义；Task 6/7/8 覆盖渠道预设、强类型结构与运行时消费；Task 9/10 覆盖模型同步与选择性添加；Task 11 覆盖门禁与真实验收。
- **Type consistency:** 邮件统一使用 `from_email`、`security_mode`、`MailTestResult`；渠道统一使用 `RetryPolicy`、`ParamMapping`、`CatalogEntry`、`ModelCandidate`，后续任务不再引入自由 JSON 字符串契约。
- **Scope control:** 不在本轮新增 Schema 配置引擎、API 邮件适配器、AgentCore 未核证接口、退信 webhook 或高级重试策略；这些能力在官方契约与需求明确后另立计划。
- **Placeholder scan:** 无 TODO/TBD；所有测试命令均使用仓库现有 Maven/Vitest/Make 入口。
