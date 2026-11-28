# BYOK 自定义模型与模型选择器 实施计划

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 用户在客户端添加自带密钥的自定义模型，调用统一经模型网关且不消耗积分；模型选择器分「默认／自定义」两页，偏好收敛到模型管理弹窗。

**Architecture:** 云端新增独立 BYOK 网关端点与只记用量的 `business_byok_call_record`，不进轮次、守卫、结算与清扫；内核新增两个挂官方 `extra_credentials` 的凭证类型与模型子类，密钥只在内存、逐调用以请求头带给网关，开轮时识别自定义模型登记免计费轮；客户端主进程经安全存储保管密钥并在内核就绪时推送。

**Tech Stack:** Java 25 + Spring Boot + JdbcTemplate + Flyway（云端）；Python 3.12 + FastAPI + AgentScope 2.0.12 + sqlite3（内核）；TypeScript + Electron + React + Ant Design + vitest（客户端）。

**Spec:** [../design/byok-and-experience-redesign-2026-11.md](../design/byok-and-experience-redesign-2026-11.md)（§2、§4、§5、§9 G 节触发器样式、§11、§12、§13）

## Global Constraints

- 设计文档 §2 的 15 条裁定与 §3 非目标全部生效；本计划只覆盖子项目 A、B 与 §9 的模型触发器样式，其余子项目见另两份计划。
- 文档与代码注释一律中文；注释不写任务编号与过程叙事。
- AgentScope 严格钉版 2.0.12；禁止导入 `agentscope.*._*` 私有模块、禁止 monkeypatch；改动官方能力调用必跑哨兵测试 `uwork-client/backend/tests/test_sentinel.py`。
- 内核风格：ruff（行宽 100，规则 E/F/I/UP/B）、mypy strict（范围 `uwork_kernel`）、单文件 ≤400 行；产品层总量上限已取消。
- 渲染层禁止导入 electron，须经 preload 暴露的 API。
- 云端：错误体 RFC 9457；通用操作优先 Hutool；已应用的 Flyway 迁移不修改；审计与日志不含密钥与正文。
- 提交信息 Conventional Commits，作用域小写，首行 ≤100 字符；禁止 `--no-verify`。
- 文档禁用词零命中（`make guardrails` 的 GUARDRAIL-06，词表见 `docs/design/glossary.md` A.5）。
- 新增表、接口、错误码先登记进设计正文再实现（本计划 T0）。

---

## 文件结构

| 端 | 文件 | 职责 |
|---|---|---|
| 云端 | `db/migration/V7__byok_call_record.sql` | BYOK 调用记录表 |
| 云端 | `gateway/GatewayTokenAuthenticator.java` | 网关令牌 → 设备 → 账号（两出口共用） |
| 云端 | `gateway/ByokTargetPolicy.java` | 地址格式、私网策略、严格出口选择 |
| 云端 | `gateway/ByokCallRepository.java` | 调用记录落库、失败标记、收尾、幂等回读 |
| 云端 | `gateway/ByokGatewayController.java` | 两个 BYOK 出口：校验 → 落记录 → 重试发送 → 中继 → 收尾 |
| 云端 | `gateway/ByokGatewayCodec.java` | Anthropic BYOK 白名单解码与上游编码 |
| 云端 | `gateway/ByokModelsController.java`、`ByokProviderPresets.java`、`db/byok_provider_presets.json` | 拉取模型列表、供应商预设 |
| 内核 | `uwork_kernel/custom_model_store.py` | 本地表、内存密钥、`/v1/custom-models` 路由 |
| 内核 | `uwork_kernel/custom_models.py` | 两个凭证类型、两个模型类、目录视图 |
| 客户端主进程 | `main/custom-model-secrets.ts`、`main/custom-models-ipc.ts` | 密钥安全存储；IPC 与内核就绪推送 |
| 客户端渲染层 | `pages/settings/ModelsPage.tsx`、`components/models/*.tsx` | 设置模型页、添加／编辑弹窗、选择器面板、管理弹窗 |

---

## 泳道顺序

T0 → T1 → T2 → T3 → T4 → T5 → T6 → T7（云端）；T8 → T9 → T10 → T11 → T12 → T13 → T14（内核）；T14 → T15 → T16 → T17 → T18 → T19 → T20 → T21（客户端）。三条泳道在 T0 完成后可并行；客户端 T18 起依赖内核 T11 的 `GET /v1/models` 字段。

### Task 0: 登记回写与预算门裁定落地

**Files:**
- Modify: `scripts/guardrails/kernel_budget.py:2-15,29-37`
- Modify: `docs/design/software-design.md`（§2.5.1、§2.7.1、§6.9、§8 内核端点与本地表登记处、§9.2、部署配置登记处）
- Modify: `docs/design/client.md`（新增 §3.16）
- Modify: `docs/design/glossary.md`（A.1、A.2）
- Modify: `docs/design/architecture.md`（§11 新增 ADR-023；§9 与 ADR-004 的预算口径）
- Modify: `docs/design/overview.md:48`
- Modify: `docs/design/byok-and-experience-redesign-2026-11.md`（§4.4 错误码清单）

- [ ] **Step 1: 取消内核预算门总量上限**

`scripts/guardrails/kernel_budget.py` 的文档字符串改为：

```python
"""GUARDRAIL-16：内核单文件上限机械门。

口径真源＝架构 §9/ADR-004（2026-11-28 用户裁定取消产品层总量上限；单文件 ≤400 保留）：
- 产品层总量只统计不设限；
- 单文件 ≤400；测试不在包内天然不计。
"""
```

常量与判断改为：

```python
KERNEL_BUDGET_LIMIT: int | None = None  # None＝总量不设限
```

```python
    if KERNEL_BUDGET_LIMIT is not None and total > KERNEL_BUDGET_LIMIT:
        problems.append(f"产品层总量 {total} > 上限 {KERNEL_BUDGET_LIMIT}")
```

输出行改为 `f"GUARDRAIL-16 通过：产品层 {total}（总量不设限），单文件最大 "`。

- [ ] **Step 2: 回写设计正文**

逐项写入（内容取自设计文档 §4，不新增口径）：

1. `software-design.md` §2.5.1 与 §9.2：把「客户端自定义模型为 P2 演进位，本期不实现」改为「自定义模型（BYOK）已于 2026-11-28 实现，来源 `source='custom'`，仅在内核本地登记、经独立 BYOK 网关通道、不进账务；合并规则：`GET /v1/models` 在平台合并视图之后追加本机启用的自定义模型」。
2. `software-design.md` §2.7.1：登记 `business_byok_call_record`（DDL 照设计文档 §4.1），迁移 `V7__byok_call_record.sql`。
3. `software-design.md` §6.9：登记四个端点（`POST /api/v1/model-gateway/byok/v1/chat/completions`、`POST /api/v1/model-gateway/byok/anthropic/v1/messages`、`POST /api/v1/me/byok/models`、`GET /api/v1/me/byok/providers`）、请求头 `X-UWork-Byok-Base-Url`／`X-UWork-Byok-Key`、Anthropic BYOK 白名单 13 字段、错误码沿用网关码面。
4. `software-design.md` 内核端点与本地表登记处：`/v1/custom-models` 组（GET／POST 201／PATCH／DELETE 204／`PUT {id}/secret` 204）、本地表 `business_custom_model`、免计费轮语义（开轮识别 `custom:` 前缀本地登记，不调预检，跳过逐调用守卫与封账）、错误码 `CUSTOM_MODEL_NOT_FOUND`（404）、`CUSTOM_MODEL_SECRET_MISSING`（409）、`CUSTOM_MODEL_CREDENTIAL_REUSED`（409）。
5. `software-design.md` 部署配置登记处：`uwork.byok.allow-private-network`（默认 `false`）。
6. `client.md` 新增 §3.16「自定义模型与模型管理（US-CLI-90～93，2026-11-28）」，四条故事按 Given／When／Then 写：
   - US-CLI-90 添加自定义模型：Given 登录且在个人空间，When 在设置 → 模型点「+ 添加模型」并完成供应商、密钥、模型选择，Then 校验通过后模型出现在自定义列表且可启用；校验失败时明确报错且不写入。
   - US-CLI-91 选择与管理自定义模型：Given 已有启用的自定义模型，When 打开模型选择器，Then 「自定义」页列出它并可切换；组织空间会话不显示「自定义」页。
   - US-CLI-92 免积分且经网关：Given 选中自定义模型，When 发送一轮对话，Then 请求经 BYOK 网关端点、`business_byok_call_record` 有用量记录、轮次与账本无新行、界面显示「不消耗积分」。
   - US-CLI-93 模型管理弹窗：Given 打开模型管理，When 调整任一模型的思考、强度、显示、窗口并保存，Then 下一轮生效；有改动的行可「恢复默认」；未保存点取消不落盘。
7. `glossary.md`：A.1 收录 `BYOK`（Bring Your Own Key，用户自带密钥）；A.2 新增「自定义模型」「免计费轮」「供应商预设」。
8. `architecture.md`：§11 新增 ADR-023「BYOK 走独立网关通道、密钥仅本机、不进账务」（状态：已接受，2026-11-28 用户裁定）；§9 与 ADR-004 补一句「2026-11-28 用户裁定取消产品层总量上限，单文件上限保留」。
9. `overview.md:48`：「客户端自定义模型接入」由 P2 演进位改为「已实现（2026-11-28）」。
10. `docs/plans/implementation-plan-2026-11.md` §2「内核预算」行改为「产品层总量不设限（2026-11-28 用户裁定）、单文件 ≤400 行；机械门＝GUARDRAIL-16 脚本」。

- [ ] **Step 3: 同步设计文档的错误码清单**

把设计文档 §4.4 的错误码一句改为三个码：`CUSTOM_MODEL_NOT_FOUND`（404）、`CUSTOM_MODEL_SECRET_MISSING`（409，主进程尚未推送密钥）、`CUSTOM_MODEL_CREDENTIAL_REUSED`（409，凭证实例已被其他自定义模型占用）。

- [ ] **Step 4: 跑护栏**

Run: `make guardrails`
Expected: 各项全部「通过」，GUARDRAIL-16 输出含「总量不设限」。

- [ ] **Step 5: 提交**

```bash
git add scripts/guardrails/kernel_budget.py docs/design
git commit -m "docs(design): 登记 BYOK 设计口径并取消内核总量上限"
```

### Task 1: BYOK 调用记录表

**Files:**
- Create: `uwork-server/src/main/resources/db/migration/V7__byok_call_record.sql`
- Test: `uwork-server/src/test/java/com/uwork/server/it/CloudSchemaIT.java`（补一个用例）

- [ ] **Step 1: 写失败测试**

在 `CloudSchemaIT` 增加（夹具与同类用例一致，`jdbc` 为该类既有的 `JdbcTemplate`）：

```java
@Test
void BYOK调用记录表不含密钥与完整地址列() {
    List<String> columns = jdbc.queryForList(
            "SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()"
                    + " AND TABLE_NAME = 'business_byok_call_record'",
            String.class);
    assertThat(columns).contains("upstream_host", "model_id", "usage_precision", "request_digest");
    assertThat(columns).noneMatch(name -> name.contains("api_key") || name.contains("base_url"));
}
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-server && mvn -q test -Dtest=CloudSchemaIT -Dsurefire.failIfNoSpecifiedTests=false`
Expected: FAIL，表不存在。

- [ ] **Step 3: 新增迁移**

`V7__byok_call_record.sql` 内容照设计文档 §4.1 的 DDL 原文逐字写入。

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-server/src/main/resources/db/migration/V7__byok_call_record.sql uwork-server/src/test/java/com/uwork/server/it/CloudSchemaIT.java
git commit -m "feat(gateway): 新增 BYOK 调用记录表与迁移 V7"
```

### Task 2: 私网策略与严格出口

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/SafeDns.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ByokTargetPolicy.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/SafeUpstreamHttp.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/UpstreamClient.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/ChannelUpstreamRequestTest.java`、`SafeUpstreamHttpTest.java`

**Interfaces:**
- Produces: `ByokTargetPolicy.requireAllowed(String baseUrl)`（非法或策略拒绝抛 `ApiException(GATEWAY_PARAM_REJECTED, 400)`）；`ByokTargetPolicy.strict()`；`SafeUpstreamHttp.send(Request, Duration, boolean strict)`；`UpstreamClient.send(String, String, byte[], boolean, boolean, Duration, boolean strictUpstream)`。

- [ ] **Step 1: 写失败测试**

`ChannelUpstreamRequestTest` 增加：

```java
@Test
void 私网策略默认拒绝内网与本机地址() {
    ByokTargetPolicy policy = new ByokTargetPolicy(false);
    assertThatThrownBy(() -> policy.requireAllowed("http://192.168.1.10/v1"))
            .isInstanceOf(ApiException.class).hasMessageContaining("内网");
    assertThatThrownBy(() -> policy.requireAllowed("http://127.0.0.1:11434/v1"))
            .isInstanceOf(ApiException.class);
    policy.requireAllowed("https://api.example.com/v1");
}

@Test
void 放开内网后同一地址放行() {
    new ByokTargetPolicy(true).requireAllowed("http://192.168.1.10/v1");
}
```

`SafeUpstreamHttpTest` 增加：

```java
@Test
void 严格出口拒绝解析到回环的主机() {
    SafeDns strict = new SafeDns(host -> List.of(InetAddress.getLoopbackAddress()), true);
    SafeUpstreamHttp http = new SafeUpstreamHttp(strict);
    assertThatThrownBy(() -> http.send(
            new Request.Builder().url("http://example.test/v1/models").build(),
            Duration.ofSeconds(2), true))
            .isInstanceOf(IOException.class);
}
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-server && mvn -q test -Dtest='ChannelUpstreamRequestTest,SafeUpstreamHttpTest' -Dsurefire.failIfNoSpecifiedTests=false`
Expected: 编译失败（类或构造函数不存在）。

- [ ] **Step 3: 实现**

`SafeDns`：新增 `strict` 字段与三参构造，原两参构造委托 `this(lookup, false)`，无参构造委托默认解析器；加包级方法 `Lookup lookupOf() { return lookup; }`。`lookup(...)` 内改为 `validateAddress(address, strict)`。地址校验改为：

```java
private static void validateAddress(InetAddress address) {
    validateAddress(address, false);
}

private static void validateAddress(InetAddress address, boolean strict) {
    if (address instanceof Inet6Address ipv6) {
        validateIpv6(ipv6);
        if (strict && ipv6.isLoopbackAddress()) {
            throw parameterRejected();
        }
        return;
    }
    if (!(address instanceof Inet4Address ipv4)) {
        throw parameterRejected();
    }
    if (strict && (ipv4.isLoopbackAddress() || ipv4.isSiteLocalAddress())) {
        throw parameterRejected();
    }
    byte[] bytes = ipv4.getAddress();
    int first = bytes[0] & 0xff;
    int second = bytes[1] & 0xff;
    if (ipv4.isAnyLocalAddress()
            || ipv4.isMulticastAddress()
            || ipv4.isLinkLocalAddress()
            || first == 0
            || first == 255
            || first == 169 && second == 254
            || first == 100 && second == 100 && (bytes[2] & 0xff) == 100 && (bytes[3] & 0xff) == 200
            || first == 192 && second == 0 && (bytes[2] & 0xff) == 0 && (bytes[3] & 0xff) == 192) {
        throw parameterRejected();
    }
}

/** 字面量主机是否为内网或本机；非字面量返回 false，交由严格 DNS 在解析时裁决。 */
static boolean isPrivateLiteral(String host) {
    String normalized = host == null ? "" : host;
    if (normalized.startsWith("[") && normalized.endsWith("]")) {
        normalized = normalized.substring(1, normalized.length() - 1);
    }
    if (!isNumericHost(normalized)) {
        return false;
    }
    try {
        InetAddress address = InetAddress.getByName(normalized);
        return address.isLoopbackAddress() || address.isSiteLocalAddress();
    } catch (UnknownHostException e) {
        return true;
    }
}
```

`ByokTargetPolicy`：

```java
/** BYOK 目标地址策略：公网部署只放行公网地址，政务网部署经部署配置放开内网。 */
@Component
public class ByokTargetPolicy {

    private final boolean allowPrivate;

    public ByokTargetPolicy(@Value("${uwork.byok.allow-private-network:false}") boolean allowPrivate) {
        this.allowPrivate = allowPrivate;
    }

    public boolean strict() {
        return !allowPrivate;
    }

    public void requireAllowed(String baseUrl) {
        ChannelUpstreamRequest.validateBaseUrl(baseUrl);
        if (allowPrivate) {
            return;
        }
        String host = URI.create(baseUrl).getHost();
        if (host != null && SafeDns.isPrivateLiteral(host)) {
            throw new ApiException(
                    ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST,
                    "自定义模型地址不允许指向内网或本机");
        }
    }
}
```

`SafeUpstreamHttp`：把客户端构造抽成 `private static OkHttpClient build(SafeDns dns)`（原构造函数体原样搬入），字段增加 `strictClient`，构造函数为 `client = build(dns); strictClient = build(new SafeDns(dns.lookupOf(), true));`，`send` 改为：

```java
Handle send(Request request, Duration timeout) throws IOException {
    return send(request, timeout, false);
}

Handle send(Request request, Duration timeout, boolean strict) throws IOException {
    Call call = (strict ? strictClient : client).newBuilder()
            .connectTimeout(timeout)
            .readTimeout(timeout)
            .writeTimeout(timeout)
            .callTimeout(Duration.ZERO)
            .build()
            .newCall(request);
    return new Handle(call.execute(), call);
}
```

`UpstreamClient`：新增七参重载（原六参方法体搬入并末尾调用 `http.send(request, requestTimeout, strictUpstream)`），原六参委托 `return send(baseUrl, apiKey, body, stream, anthropicProtocol, requestTimeout, false);`。

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-server/src/main/java/com/uwork/server/gateway uwork-server/src/test/java/com/uwork/server/gateway
git commit -m "feat(gateway): BYOK 目标地址私网策略与严格出口"
```

### Task 3: 模型列表探测与供应商预设

**Files:**
- Create: `uwork-server/src/main/resources/db/byok_provider_presets.json`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ByokProviderPresets.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ByokModelsController.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/ByokModelsControllerTest.java`

**Interfaces:**
- Consumes: `ByokTargetPolicy.requireAllowed/strict`（T2）、`SafeUpstreamHttp.send(Request, Duration, boolean)`（T2）、`ChannelAdapterService.resolveCustom`、`ChannelUpstreamRequest.preflightRequest`。
- Produces: `POST /api/v1/me/byok/models` → `{models:[{id}]}`；`GET /api/v1/me/byok/providers` → `{providers:[{provider,label,protocol,base_url,key_url}]}`。

- [ ] **Step 1: 写失败测试**

```java
class ByokModelsControllerTest {

    @Test
    void 探测成功返回去重后的模型标识() throws Exception {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/models", exchange -> {
            byte[] body = "{\"data\":[{\"id\":\"m-a\"},{\"id\":\"m-b\"},{\"id\":\"m-a\"}]}"
                    .getBytes(StandardCharsets.UTF_8);
            exchange.getResponseHeaders().add("content-type", "application/json");
            exchange.sendResponseHeaders(200, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            }
        });
        server.start();
        try {
            ByokModelsController controller = controller(new ByokTargetPolicy(true));
            ByokModelsController.ModelsResponse response = controller.probe("Bearer t",
                    new ByokModelsController.ProbeRequest(
                            "http://127.0.0.1:" + server.getAddress().getPort(), "openai", "sk-test"));
            assertThat(response.models()).containsExactly(
                    new ByokModelsController.ModelId("m-a"), new ByokModelsController.ModelId("m-b"));
        } finally {
            server.stop(0);
        }
    }

    @Test
    void 上游不可达时报上游错误并带状态码() {
        ByokModelsController controller = controller(new ByokTargetPolicy(true));
        assertThatThrownBy(() -> controller.probe("Bearer t", new ByokModelsController.ProbeRequest(
                "http://127.0.0.1:9", "openai", "sk-test")))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).extraProperties()).containsKey("http_status"));
    }

    private static ByokModelsController controller(ByokTargetPolicy policy) {
        SessionAuth auth = mock(SessionAuth.class);
        when(auth.resolve(anyString()))
                .thenReturn(new SessionPrincipal("acct", "s", "mail", "d", 1));
        tools.jackson.databind.ObjectMapper mapper = new tools.jackson.databind.ObjectMapper();
        return new ByokModelsController(auth, policy, new ChannelAdapterService(mapper),
                new SafeUpstreamHttp(), new ByokProviderPresets(mapper));
    }
}
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-server && mvn -q test -Dtest=ByokModelsControllerTest -Dsurefire.failIfNoSpecifiedTests=false`
Expected: 编译失败。

- [ ] **Step 3: 实现预设与控制器**

`byok_provider_presets.json`：

```json
{
  "providers": [
    {"provider": "dashscope", "label": "阿里云百炼", "protocol": "openai", "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1", "key_url": "https://bailian.console.aliyun.com/"},
    {"provider": "deepseek", "label": "DeepSeek", "protocol": "openai", "base_url": "https://api.deepseek.com", "key_url": "https://platform.deepseek.com/api_keys"},
    {"provider": "moonshot", "label": "Kimi", "protocol": "openai", "base_url": "https://api.moonshot.cn/v1", "key_url": "https://platform.moonshot.cn/console/api-keys"},
    {"provider": "zhipu", "label": "智谱", "protocol": "openai", "base_url": "https://open.bigmodel.cn/api/paas/v4", "key_url": "https://open.bigmodel.cn/usercenter/apikeys"},
    {"provider": "minimax", "label": "MiniMax", "protocol": "openai", "base_url": "https://api.minimax.chat/v1", "key_url": "https://platform.minimax.chat/user-center/basic-information/interface-key"},
    {"provider": "volcengine", "label": "火山引擎", "protocol": "openai", "base_url": "https://ark.cn-beijing.volces.com/api/v3", "key_url": "https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey"},
    {"provider": "openai", "label": "OpenAI", "protocol": "openai", "base_url": "https://api.openai.com/v1", "key_url": "https://platform.openai.com/api-keys"},
    {"provider": "openrouter", "label": "OpenRouter", "protocol": "openai", "base_url": "https://openrouter.ai/api/v1", "key_url": "https://openrouter.ai/settings/keys"},
    {"provider": "anthropic", "label": "Anthropic", "protocol": "anthropic", "base_url": "https://api.anthropic.com", "key_url": "https://console.anthropic.com/settings/keys"}
  ]
}
```

地址口径：`ChannelUpstreamRequest.chatRequest` 会在地址后拼 `/chat/completions`（OpenAI）或 `/v1/messages`（Anthropic），预设地址按此填写（DeepSeek 官方兼容路径为 `https://api.deepseek.com/chat/completions`，故不带 `/v1`；百炼、Kimi、智谱、MiniMax、火山、OpenAI、OpenRouter 均为「…/v1」或厂商等价前缀）。

`ByokProviderPresets`：

```java
/** BYOK 供应商预设：代码资产，启动时加载校验。 */
@Component
public class ByokProviderPresets {

    public record Preset(
            String provider, String label, String protocol, String base_url, String key_url) {}

    private final List<Preset> presets;

    public ByokProviderPresets(ObjectMapper mapper) {
        try (InputStream input = new ClassPathResource("db/byok_provider_presets.json").getInputStream()) {
            JsonNode root = mapper.readTree(input);
            List<Preset> loaded = new ArrayList<>();
            Set<String> seen = new HashSet<>();
            for (JsonNode node : root.path("providers")) {
                String provider = node.path("provider").asString("");
                if (provider.isBlank() || !seen.add(provider)) {
                    throw new IllegalStateException("BYOK 供应商预设标识缺失或重复：" + provider);
                }
                loaded.add(new Preset(
                        provider,
                        node.path("label").asString(provider),
                        node.path("protocol").asString("openai"),
                        node.path("base_url").asString(""),
                        node.path("key_url").asString("")));
            }
            presets = List.copyOf(loaded);
        } catch (IOException | RuntimeException e) {
            throw new IllegalStateException("BYOK 供应商预设资源加载失败", e);
        }
    }

    public List<Preset> list() {
        return presets;
    }
}
```

`ByokModelsController`：

```java
/** BYOK 模型列表探测与供应商预设：登录态；探测同时承担「校验并添加模型」的校验。 */
@RestController
public class ByokModelsController {

    private static final int MAX_RESPONSE_BYTES = 1024 * 1024;
    private static final int MAX_MODELS = 1000;

    public record ProbeRequest(String base_url, String protocol, String api_key) {}
    public record ModelId(String id) {}
    public record ModelsResponse(List<ModelId> models) {}
    public record ProvidersResponse(List<ByokProviderPresets.Preset> providers) {}

    private final SessionAuth sessionAuth;
    private final ByokTargetPolicy policy;
    private final ChannelAdapterService adapters;
    private final SafeUpstreamHttp http;
    private final ByokProviderPresets presets;
    private final tools.jackson.databind.ObjectMapper mapper = new tools.jackson.databind.ObjectMapper();

    public ByokModelsController(SessionAuth sessionAuth, ByokTargetPolicy policy,
            ChannelAdapterService adapters, SafeUpstreamHttp http, ByokProviderPresets presets) {
        this.sessionAuth = sessionAuth;
        this.policy = policy;
        this.adapters = adapters;
        this.http = http;
        this.presets = presets;
    }

    @PostMapping("/api/v1/me/byok/models")
    public ModelsResponse probe(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody ProbeRequest body) {
        sessionAuth.resolve(authorization);
        if (body == null || body.base_url() == null || body.protocol() == null || body.api_key() == null) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST,
                    "需要 base_url、protocol 与 api_key");
        }
        policy.requireAllowed(body.base_url());
        ChannelUpstreamRequest.validateApiKey(body.api_key());
        ChannelRuntimeConfig config = adapters.resolveCustom(body.base_url(), body.protocol());
        Request request = ChannelUpstreamRequest.preflightRequest(
                config.baseUrl(), body.api_key(), config.protocol());
        int status;
        String text;
        try (SafeUpstreamHttp.Handle response = http.send(
                request, Duration.ofMillis(config.timeoutMs()), policy.strict())) {
            status = response.code();
            if (status < 200 || status >= 300) {
                throw upstream("上游模型列表返回 HTTP " + status, status);
            }
            byte[] bytes = response.body() == null
                    ? new byte[0] : response.body().byteStream().readNBytes(MAX_RESPONSE_BYTES + 1);
            if (bytes.length > MAX_RESPONSE_BYTES) {
                throw upstream("上游模型列表响应超过大小上限", status);
            }
            text = new String(bytes, StandardCharsets.UTF_8);
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw upstream("上游模型列表请求失败，请检查地址、协议与密钥", -1);
        }
        return new ModelsResponse(parseModelIds(text, status));
    }

    @GetMapping("/api/v1/me/byok/providers")
    public ProvidersResponse providers(
            @RequestHeader(value = "Authorization", required = false) String authorization) {
        sessionAuth.resolve(authorization);
        return new ProvidersResponse(presets.list());
    }

    static ApiException upstream(String detail, int httpStatus) {
        return new ApiException(ApiError.GATEWAY_UPSTREAM_ERROR, HttpStatus.BAD_GATEWAY, detail)
                .withProperty("http_status", httpStatus);
    }

    private List<ModelId> parseModelIds(String text, int status) {
        JsonNode root;
        try {
            root = mapper.readTree(text);
        } catch (Exception e) {
            throw upstream("上游模型列表响应格式无效", status);
        }
        if (root == null || !root.path("data").isArray()) {
            throw upstream("上游模型列表响应格式无效", status);
        }
        Set<String> seen = new LinkedHashSet<>();
        for (JsonNode node : root.path("data")) {
            String id = node.path("id").asString("");
            if (!id.isBlank()) {
                seen.add(id.strip());
            }
            if (seen.size() > MAX_MODELS) {
                throw upstream("上游模型列表候选数量超过上限", status);
            }
        }
        return seen.stream().map(ModelId::new).toList();
    }
}
```

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-server/src/main/java/com/uwork/server/gateway uwork-server/src/main/resources/db/byok_provider_presets.json uwork-server/src/test/java/com/uwork/server/gateway
git commit -m "feat(gateway): BYOK 模型列表探测与供应商预设"
```

### Task 4: 抽出网关令牌鉴权

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayTokenAuthenticator.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/AdmissionService.java:51-116`
- Test: 既有 `GatewayTokenIT`、`RoundIT`、`GatewayProxyIT` 覆盖

**Interfaces:**
- Produces: `GatewayTokenAuthenticator.authenticate(String token) → Device(accountId, deviceId)`；静态 `GatewayTokenAuthenticator.bearerOrApiKey(String authorization, String apiKey) → String | null`。

- [ ] **Step 1: 写实现（重构，行为不变）**

```java
/** 网关令牌 → 设备 → 账号；平台出口与 BYOK 出口共用。 */
@Component
public class GatewayTokenAuthenticator {

    public record Device(String accountId, String deviceId) {}

    private final GatewayTokenRepository tokens;
    private final DeviceRepository devices;

    public GatewayTokenAuthenticator(GatewayTokenRepository tokens, DeviceRepository devices) {
        this.tokens = tokens;
        this.devices = devices;
    }

    public Device authenticate(String token) {
        var tokenRow = tokens.findByHash(DigestUtil.sha256Hex(token))
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "网关令牌无效"));
        if (!"active".equals(tokenRow.status())) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "网关令牌已吊销");
        }
        var device = devices.findById(tokenRow.deviceId())
                .orElseThrow(() -> new ApiException(
                        ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "网关令牌设备不存在"));
        if (!"active".equals(device.status())) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED, "设备已吊销");
        }
        return new Device(device.accountId(), device.id());
    }

    /** 鉴权双头：Authorization Bearer 优先，回落 x-api-key。 */
    public static String bearerOrApiKey(String authorization, String apiKey) {
        if (authorization != null && authorization.startsWith("Bearer ")) {
            return authorization.substring("Bearer ".length());
        }
        return apiKey == null || apiKey.isBlank() ? null : apiKey;
    }
}
```

- [ ] **Step 2: `AdmissionService` 改用**

`AdmissionService` 构造函数增参 `GatewayTokenAuthenticator authenticator`，删除 `GatewayTokenRepository tokens` 字段及其构造参数（`DeviceRepository devices` 若同文件别处仍用则保留，否则一并删除）。`admit` 的「1. 网关令牌 → 设备 → 账号」整段替换为：

```java
GatewayTokenAuthenticator.Device device = authenticator.authenticate(token);
```

其后 `device.accountId()` 保持不变，`device.id()` 改为 `device.deviceId()`。

- [ ] **Step 3: 跑既有测试**

Run: `make cloud-test`
Expected: PASS（既有网关与轮次测试全绿）

- [ ] **Step 4: 提交**

```bash
git add uwork-server/src/main/java/com/uwork/server/gateway
git commit -m "refactor(gateway): 抽出网关令牌鉴权供两出口共用"
```

### Task 5: BYOK 调用记录仓储

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ByokCallRepository.java`
- Test: `uwork-server/src/test/java/com/uwork/server/it/ByokCallIT.java`

**Interfaces:**
- Produces:
  - `record ByokCallRepository.Call(String replyId, String accountId, String deviceId, String requestId, String digest, String protocol, String upstreamHost, String modelId, boolean stream)`
  - `record ByokCallRepository.Prior(String digest, String accountId, String replyId)`
  - `Optional<Prior> findByRequestId(String requestId)`
  - `int insertAttempt(Call call, int retrySeq)`
  - `void markFailed(String requestId, int retrySeq, String errorClass, Integer httpStatus)`
  - `void finish(String requestId, int retrySeq, String usageJson)`（usageJson 为 OpenAI 归一名：`prompt_tokens`／`completion_tokens`）
  - `void interrupt(String requestId, int retrySeq)`

- [ ] **Step 1: 写失败测试**

`ByokCallIT`（夹具照 `MeteringIT`：`@SpringBootTest`＋WebEnvironment 与该类一致，`jdbc` 为注入的 `JdbcTemplate`）：

```java
@Test
void 调用记录落库收尾且幂等回读按最后尝试() {
    ByokCallRepository repository = new ByokCallRepository(jdbc);
    ByokCallRepository.Call call = new ByokCallRepository.Call("reply-1", "acct", "dev", "req-1",
            "digest-1", "openai", "api.example.com", "m-a", true);
    repository.insertAttempt(call, 0);
    repository.markFailed("req-1", 0, "IOException", null);
    repository.insertAttempt(call, 1);
    repository.finish("req-1", 1,
            "{\"prompt_tokens\":12,\"completion_tokens\":34,\"prompt_tokens_details\":{\"cached_tokens\":3}}");

    Map<String, Object> failed = jdbc.queryForMap(
            "SELECT status FROM business_byok_call_record WHERE request_id = ? AND retry_seq = 0", "req-1");
    Map<String, Object> ended = jdbc.queryForMap(
            "SELECT status, usage_precision, input_tokens, output_tokens, cache_read_tokens, upstream_host"
                    + " FROM business_byok_call_record WHERE request_id = ? AND retry_seq = 1", "req-1");
    assertThat(failed).containsEntry("status", "failed");
    assertThat(ended).containsEntry("status", "ended").containsEntry("usage_precision", "measured")
            .containsEntry("input_tokens", 12L).containsEntry("output_tokens", 34L)
            .containsEntry("cache_read_tokens", 3L).containsEntry("upstream_host", "api.example.com");

    ByokCallRepository.Prior prior = repository.findByRequestId("req-1").orElseThrow();
    assertThat(prior.digest()).isEqualTo("digest-1");
    assertThat(prior.accountId()).isEqualTo("acct");
}
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-server && mvn -q test -Dtest=ByokCallIT -Dsurefire.failIfNoSpecifiedTests=false`
Expected: 编译失败。

- [ ] **Step 3: 实现**

```java
/** BYOK 调用记录：只记用量，不进轮次、守卫、结算与清扫。 */
@Repository
public class ByokCallRepository {

    public record Call(
            String replyId, String accountId, String deviceId, String requestId, String digest,
            String protocol, String upstreamHost, String modelId, boolean stream) {}

    public record Prior(String digest, String accountId, String replyId) {}

    private static final tools.jackson.databind.ObjectMapper MAPPER =
            new tools.jackson.databind.ObjectMapper();

    private final JdbcTemplate jdbc;

    public ByokCallRepository(JdbcTemplate jdbc) {
        this.jdbc = jdbc;
    }

    public Optional<Prior> findByRequestId(String requestId) {
        return jdbc.query(
                "SELECT request_digest, account_id, reply_id FROM business_byok_call_record"
                        + " WHERE request_id = ? ORDER BY retry_seq DESC LIMIT 1",
                (rs, i) -> new Prior(
                        rs.getString("request_digest"), rs.getString("account_id"), rs.getString("reply_id")),
                requestId).stream().findFirst();
    }

    public int insertAttempt(Call call, int retrySeq) {
        jdbc.update(
                "INSERT INTO business_byok_call_record (id, reply_id, account_id, device_id, request_id,"
                        + " request_digest, retry_seq, protocol, upstream_host, model_id, status,"
                        + " usage_precision, is_stream) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,"
                        + " 'admitted', 'unknown', ?)",
                ShortId.next(), call.replyId(), call.accountId(), call.deviceId(), call.requestId(),
                call.digest(), retrySeq, call.protocol(), call.upstreamHost(), call.modelId(), call.stream());
        return retrySeq;
    }

    public void markFailed(String requestId, int retrySeq, String errorClass, Integer httpStatus) {
        jdbc.update(
                "UPDATE business_byok_call_record SET status = 'failed', error_class = ?,"
                        + " http_status = ?, finished_at = NOW(6) WHERE request_id = ? AND retry_seq = ?",
                errorClass, httpStatus, requestId, retrySeq);
    }

    public void finish(String requestId, int retrySeq, String usageJson) {
        boolean measured = false;
        long input = 0;
        long output = 0;
        long cacheRead = 0;
        long cacheWrite = 0;
        if (usageJson != null) {
            try {
                JsonNode root = MAPPER.readTree(usageJson);
                JsonNode usage = root.has("prompt_tokens") ? root : root.path("usage");
                if (usage.has("prompt_tokens")) {
                    measured = true;
                    input = usage.path("prompt_tokens").asLong(0);
                    output = usage.path("completion_tokens").asLong(0);
                    cacheRead = usage.path("prompt_tokens_details").path("cached_tokens").asLong(0);
                    cacheWrite = usage.path("cache_write_tokens").asLong(0);
                }
            } catch (Exception e) {
                measured = false;
            }
        }
        jdbc.update(
                "UPDATE business_byok_call_record SET status = 'ended', usage_precision = ?,"
                        + " input_tokens = ?, output_tokens = ?, cache_read_tokens = ?, cache_write_tokens = ?,"
                        + " duration_ms = TIMESTAMPDIFF(MICROSECOND, created_at, NOW(6)) DIV 1000,"
                        + " finished_at = NOW(6) WHERE request_id = ? AND retry_seq = ?",
                measured ? "measured" : "unknown", measured ? input : null, measured ? output : null,
                measured ? cacheRead : null, measured ? cacheWrite : null, requestId, retrySeq);
    }

    public void interrupt(String requestId, int retrySeq) {
        jdbc.update(
                "UPDATE business_byok_call_record SET status = 'interrupted',"
                        + " finished_at = NOW(6) WHERE request_id = ? AND retry_seq = ?",
                requestId, retrySeq);
    }
}
```

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-server/src/main/java/com/uwork/server/gateway/ByokCallRepository.java uwork-server/src/test/java/com/uwork/server/it/ByokCallIT.java
git commit -m "feat(gateway): BYOK 调用记录仓储"
```

### Task 6: BYOK 网关出口（OpenAI 协议）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ByokGatewayController.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/ByokGatewayControllerTest.java`

**Interfaces:**
- Consumes: `GatewayTokenAuthenticator`（T4）、`ByokTargetPolicy`（T2）、`ByokCallRepository`（T5）、`ChannelAdapterService.resolveCustom`、`UpstreamClient.send(..., strictUpstream)`（T2）、`ErrorClassifier.classify`、`GatewayCodec.decode/encodeUpstream/digestOf`、`UsageObserver.relayAndObserve`。
- Produces: `POST /api/v1/model-gateway/byok/v1/chat/completions`；包级方法 `ResponseEntity<StreamingResponseBody> serve(String token, String replyId, String requestId, String baseUrl, String byokKey, String protocol, String model, boolean stream, byte[] rawBody, java.util.function.Function<ChannelRuntimeConfig, byte[]> encoder)`（Task 7 的 Anthropic 端点复用）。

- [ ] **Step 1: 写失败测试**

```java
class ByokGatewayControllerTest {

    @Test
    void 缺少BYOK头返回四百() {
        ByokGatewayController controller = controller(mock(UpstreamClient.class));
        assertThatThrownBy(() -> controller.chat("Bearer t", null, "reply", "req", null, "k", "{\"model\":\"m\"}".getBytes(StandardCharsets.UTF_8)))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code()).isEqualTo(ApiError.GATEWAY_PARAM_REJECTED));
    }

    @Test
    void 上游成功则中继正文并以归一用量收尾() throws Exception {
        UpstreamClient upstream = mock(UpstreamClient.class);
        when(upstream.send(anyString(), eq("sk-user"), any(byte[].class), eq(true), eq(false), any(Duration.class), eq(true)))
                .thenReturn(new UpstreamResponse(200, "text/event-stream",
                        new ByteArrayInputStream("data: {\"usage\":{\"prompt_tokens\":5,\"completion_tokens\":6}}\n\n".getBytes(StandardCharsets.UTF_8)),
                        HttpHeaders.of(Map.of("content-type", List.of("text/event-stream")), (n, v) -> true)));
        ByokCallRepository calls = mock(ByokCallRepository.class);
        when(calls.findByRequestId("req")).thenReturn(Optional.empty());
        ArgumentCaptor<String> usage = ArgumentCaptor.forClass(String.class);
        ByokGatewayController controller = controller(upstream, calls);

        ResponseEntity<StreamingResponseBody> response = controller.chat("Bearer t", null, "reply", "req",
                "https://api.example.com/v1", "sk-user",
                "{\"model\":\"m-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"stream\":true}"
                        .getBytes(StandardCharsets.UTF_8));

        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        response.getBody().write(out);
        assertThat(out.toString(StandardCharsets.UTF_8)).contains("prompt_tokens");
        verify(calls).finish(eq("req"), eq(0), usage.capture());
        assertThat(usage.getValue()).contains("\"prompt_tokens\":5");
    }

    @Test
    void 同请求号异摘要返回四零九() {
        ByokCallRepository calls = mock(ByokCallRepository.class);
        when(calls.findByRequestId("req")).thenReturn(Optional.of(new ByokCallRepository.Prior("other", "acct", "reply")));
        ByokGatewayController controller = controller(mock(UpstreamClient.class), calls);
        assertThatThrownBy(() -> controller.chat("Bearer t", null, "reply", "req",
                "https://api.example.com/v1", "sk-user",
                "{\"model\":\"m-a\",\"messages\":[]}".getBytes(StandardCharsets.UTF_8)))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code()).isEqualTo(ApiError.BILLING_CALL_CONFLICT));
    }

    private static ByokGatewayController controller(UpstreamClient upstream) {
        return controller(upstream, mock(ByokCallRepository.class));
    }

    private static ByokGatewayController controller(UpstreamClient upstream, ByokCallRepository calls) {
        GatewayTokenAuthenticator tokens = mock(GatewayTokenAuthenticator.class);
        when(tokens.authenticate("t")).thenReturn(new GatewayTokenAuthenticator.Device("acct", "dev"));
        tools.jackson.databind.ObjectMapper mapper = new tools.jackson.databind.ObjectMapper();
        return new ByokGatewayController(tokens, new ByokTargetPolicy(false), calls,
                new ChannelAdapterService(mapper), mock(ErrorClassifier.class), new GatewayCodec(), upstream);
    }
}
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-server && mvn -q test -Dtest=ByokGatewayControllerTest -Dsurefire.failIfNoSpecifiedTests=false`
Expected: 编译失败。

- [ ] **Step 3: 实现控制器**

```java
/** BYOK 网关出口：校验 → 落记录 → 重试发送 → 中继观测 → 收尾；不进轮次、守卫与结算。 */
@RestController
public class ByokGatewayController {

    private static final tools.jackson.databind.ObjectMapper MAPPER =
            new tools.jackson.databind.ObjectMapper();

    private final GatewayTokenAuthenticator tokens;
    private final ByokTargetPolicy policy;
    private final ByokCallRepository calls;
    private final ChannelAdapterService adapters;
    private final ErrorClassifier classifier;
    private final GatewayCodec codec;
    private final UpstreamClient upstream;

    public ByokGatewayController(GatewayTokenAuthenticator tokens, ByokTargetPolicy policy,
            ByokCallRepository calls, ChannelAdapterService adapters, ErrorClassifier classifier,
            GatewayCodec codec, UpstreamClient upstream) {
        this.tokens = tokens;
        this.policy = policy;
        this.calls = calls;
        this.adapters = adapters;
        this.classifier = classifier;
        this.codec = codec;
        this.upstream = upstream;
    }

    @PostMapping("/api/v1/model-gateway/byok/v1/chat/completions")
    public ResponseEntity<StreamingResponseBody> chat(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader(value = "x-api-key", required = false) String apiKey,
            @RequestHeader(value = "X-UWork-Reply-Id", required = false) String replyId,
            @RequestHeader(value = "X-UWork-Request-Id", required = false) String requestId,
            @RequestHeader(value = "X-UWork-Byok-Base-Url", required = false) String baseUrl,
            @RequestHeader(value = "X-UWork-Byok-Key", required = false) String byokKey,
            @RequestBody byte[] rawBody) {
        String token = GatewayTokenAuthenticator.bearerOrApiKey(authorization, apiKey);
        if (token == null) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED,
                    "需要 Bearer 或 x-api-key 网关令牌");
        }
        GatewayChatRequest request;
        try {
            request = codec.decode(rawBody);
        } catch (IllegalArgumentException e) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }
        return serve(token, replyId, requestId, baseUrl, byokKey, ParamMapping.OPENAI, request.model(),
                Boolean.TRUE.equals(request.stream()), rawBody,
                config -> codec.encodeUpstream(request, config.paramMapping(), request.model()));
    }

    /** 两协议共用主链；encoder 负责按运行配置的参数映射编码上游请求体。 */
    ResponseEntity<StreamingResponseBody> serve(
            String token, String replyId, String requestId, String baseUrl, String byokKey,
            String protocol, String model, boolean stream, byte[] rawBody,
            java.util.function.Function<ChannelRuntimeConfig, byte[]> encoder) {
        GatewayTokenAuthenticator.Device device = tokens.authenticate(token);
        if (replyId == null || replyId.isBlank() || requestId == null || requestId.isBlank()) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED,
                    "需要 X-UWork-Reply-Id 与 X-UWork-Request-Id 头");
        }
        if (baseUrl == null || baseUrl.isBlank() || byokKey == null || byokKey.isBlank()) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST,
                    "需要 X-UWork-Byok-Base-Url 与 X-UWork-Byok-Key 头");
        }
        policy.requireAllowed(baseUrl);
        ChannelUpstreamRequest.validateApiKey(byokKey);
        ChannelRuntimeConfig config = adapters.resolveCustom(baseUrl, protocol);
        String digest = GatewayCodec.digestOf(rawBody);
        Optional<ByokCallRepository.Prior> prior = calls.findByRequestId(requestId);
        if (prior.isPresent()) {
            ByokCallRepository.Prior row = prior.get();
            if (digest.equals(row.digest()) && device.accountId().equals(row.accountId())
                    && replyId.equals(row.replyId())) {
                return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON)
                        .body(out -> out.write(replayMarker(requestId)));
            }
            throw new ApiException(ApiError.BILLING_CALL_CONFLICT, HttpStatus.CONFLICT,
                    "request_id 内容/归属冲突");
        }
        ByokCallRepository.Call call = new ByokCallRepository.Call(replyId, device.accountId(),
                device.deviceId(), requestId, digest, protocol, hostOf(baseUrl), model, stream);
        SentAttempt sent = sendWithRetry(call, config, byokKey, encoder, stream);
        boolean anthropic = ParamMapping.ANTHROPIC.equals(protocol);
        StreamingResponseBody body = out -> relay(call, sent, anthropic, out);
        return ResponseEntity.ok()
                .contentType(stream ? MediaType.TEXT_EVENT_STREAM : MediaType.parseMediaType(sent.contentType()))
                .body(body);
    }

    private record SentAttempt(UpstreamResponse response, int retrySeq) {}

    /** 单目标重试：每次实际尝试独立落记录，失败尝试标记 failed；穷尽显式错误。 */
    private SentAttempt sendWithRetry(
            ByokCallRepository.Call call, ChannelRuntimeConfig config, String apiKey,
            java.util.function.Function<ChannelRuntimeConfig, byte[]> encoder, boolean stream) {
        int maxRetries = config.maxRetries();
        for (int attempt = 0; ; attempt++) {
            int retrySeq = attempt;
            calls.insertAttempt(call, retrySeq);
            UpstreamResponse response = null;
            Integer failureStatus = null;
            String failureName = null;
            try {
                response = upstream.send(config.baseUrl(), apiKey, encoder.apply(config), stream,
                        ParamMapping.ANTHROPIC.equals(config.protocol()),
                        Duration.ofMillis(config.timeoutMs()), policy.strict());
                if (response.statusCode() < 200 || response.statusCode() >= 300) {
                    failureStatus = response.statusCode();
                    failureName = "HTTP_" + failureStatus;
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                failureName = "InterruptedException";
            } catch (Exception e) {
                failureName = e.getClass().getSimpleName();
            }
            if (failureName == null) {
                return new SentAttempt(response, retrySeq);
            }
            calls.markFailed(call.requestId(), retrySeq, failureName, failureStatus);
            Class errorClass = classifier.classify(failureStatus, new IllegalStateException(failureName));
            if (errorClass == Class.PASS_THROUGH) {
                throw new ApiException(ApiError.GATEWAY_UPSTREAM_ERROR, HttpStatus.BAD_GATEWAY,
                        "上游返回 " + failureStatus + "（" + failureName + "）")
                        .withProperty("http_status", failureStatus == null ? -1 : failureStatus);
            }
            if (attempt >= maxRetries) {
                throw new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                        "自定义模型上游不可达（最后一次错误：" + failureName + "）");
            }
        }
    }

    /** 中继：Anthropic 用量分帧经累积器归一；收尾只写 tokens 与状态。 */
    private void relay(ByokCallRepository.Call call, SentAttempt sent, boolean anthropic, java.io.OutputStream out)
            throws IOException {
        AnthropicUsageAccumulator usage = anthropic ? new AnthropicUsageAccumulator() : null;
        try {
            UsageObserver.RelayResult observed = UsageObserver.relayAndObserve(
                    sent.response().body(), out,
                    usage == null ? (line, chars) -> { } : (line, chars) -> usage.onDataFrame(line));
            String finalUsage = observed.usageJson();
            if (usage != null) {
                if (!usage.hasUsage() && finalUsage != null) {
                    usage.onCompleteJson(finalUsage);
                }
                finalUsage = usage.normalizedUsageJson(MAPPER);
            }
            calls.finish(call.requestId(), sent.retrySeq(), finalUsage);
        } catch (IOException e) {
            calls.interrupt(call.requestId(), sent.retrySeq());
            throw e;
        }
    }

    private static String hostOf(String baseUrl) {
        String host = java.net.URI.create(baseUrl).getHost();
        return host == null ? "" : host;
    }

    private static byte[] replayMarker(String requestId) {
        return ("{\"request_id\":\"" + requestId + "\",\"status\":\"in_flight\",\"replayed\":true}")
                .getBytes(StandardCharsets.UTF_8);
    }
}
```

`ByokCallRepository.Call` 的上游地址只取主机名入记录；`X-UWork-Byok-Key` 不得进入任何日志：实现时不打印请求头，并确认云端没有开启会记录请求头的过滤器或调试日志（如有，按请求头名脱敏）。

组织空间限制在内核与客户端执行（选择器不展示、空间策略置不可用）；BYOK 请求不携带轮次上下文，网关不重复强制。

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-server/src/main/java/com/uwork/server/gateway/ByokGatewayController.java uwork-server/src/test/java/com/uwork/server/gateway/ByokGatewayControllerTest.java
git commit -m "feat(gateway): BYOK 网关出口与重试中继"
```

### Task 7: BYOK 网关出口（Anthropic 协议）与集成测试

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ByokAnthropicMessagesRequest.java`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ByokGatewayCodec.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ByokGatewayController.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/ByokGatewayCodecTest.java`、`uwork-server/src/test/java/com/uwork/server/it/ByokGatewayIT.java`

**Interfaces:**
- Consumes: `ByokGatewayController.serve(...)`（T6）。
- Produces: `POST /api/v1/model-gateway/byok/anthropic/v1/messages`；`ByokGatewayCodec.decode(byte[]) → ByokAnthropicMessagesRequest`；`ByokGatewayCodec.encodeUpstream(ByokAnthropicMessagesRequest, String upstreamModelId) → byte[]`。

- [ ] **Step 1: 写失败测试**

```java
class ByokGatewayCodecTest {

    private final ByokGatewayCodec codec = new ByokGatewayCodec();

    @Test
    void 白名单外字段显式拒绝() {
        assertThatThrownBy(() -> codec.decode(
                "{\"model\":\"claude-x\",\"max_tokens\":10,\"messages\":[],\"top_k\":5}"
                        .getBytes(StandardCharsets.UTF_8)))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("top_k");
    }

    @Test
    void 白名单内字段原样透传并替换模型名() {
        ByokAnthropicMessagesRequest request = codec.decode(
                ("{\"model\":\"claude-x\",\"max_tokens\":10,\"stream\":true,\"system\":\"s\","
                        + "\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],"
                        + "\"thinking\":{\"type\":\"enabled\",\"budget_tokens\":2048},"
                        + "\"output_config\":{\"effort\":\"high\"},\"tools\":[{\"name\":\"t\"}],"
                        + "\"tool_choice\":{\"type\":\"auto\"},\"stop_sequences\":[\"END\"],"
                        + "\"metadata\":{\"user_id\":\"u\"}}").getBytes(StandardCharsets.UTF_8));
        byte[] body = codec.encodeUpstream(request, "claude-y");
        assertThat(new String(body, StandardCharsets.UTF_8))
                .contains("\"model\":\"claude-y\"").contains("\"output_config\"").contains("\"tools\"")
                .contains("\"stop_sequences\"");
    }
}
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-server && mvn -q test -Dtest=ByokGatewayCodecTest -Dsurefire.failIfNoSpecifiedTests=false`
Expected: 编译失败。

- [ ] **Step 3: 实现解码与端点**

```java
/** BYOK Anthropic 出口请求 DTO：白名单取自钉版 anthropic 2.10.0 messages.create 签名，另保留 temperature 与 top_p。 */
public record ByokAnthropicMessagesRequest(
        String model,
        List<Map<String, Object>> messages,
        Object system,
        Integer max_tokens,
        Boolean stream,
        Map<String, Object> thinking,
        Map<String, Object> output_config,
        List<Map<String, Object>> tools,
        Object tool_choice,
        List<String> stop_sequences,
        Map<String, Object> metadata,
        Double temperature,
        Double top_p) {}
```

```java
/** BYOK Anthropic 编解码：严格解码（白名单外顶层字段拒绝），上游编码为透传＋模型名替换。 */
@Component
public class ByokGatewayCodec {

    private final tools.jackson.databind.ObjectMapper strict = tools.jackson.databind.json.JsonMapper
            .builder()
            .configure(tools.jackson.databind.DeserializationFeature.FAIL_ON_UNKNOWN_PROPERTIES, true)
            .build();
    private final tools.jackson.databind.ObjectMapper lenient = tools.jackson.databind.json.JsonMapper
            .builder().build();

    public ByokAnthropicMessagesRequest decode(byte[] rawBody) {
        try {
            return strict.readValue(rawBody, ByokAnthropicMessagesRequest.class);
        } catch (tools.jackson.databind.DatabindException e) {
            throw new IllegalArgumentException("请求含未登记字段或类型非法：" + e.getMessage());
        } catch (Exception e) {
            throw new IllegalArgumentException("请求体不是合法 JSON：" + e.getMessage());
        }
    }

    public byte[] encodeUpstream(ByokAnthropicMessagesRequest request, String upstreamModelId) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (request.messages() != null) out.put("messages", request.messages());
        if (request.system() != null) out.put("system", request.system());
        if (request.max_tokens() != null) out.put("max_tokens", request.max_tokens());
        if (request.stream() != null) out.put("stream", request.stream());
        if (request.thinking() != null) out.put("thinking", request.thinking());
        if (request.output_config() != null) out.put("output_config", request.output_config());
        if (request.tools() != null) out.put("tools", request.tools());
        if (request.tool_choice() != null) out.put("tool_choice", request.tool_choice());
        if (request.stop_sequences() != null) out.put("stop_sequences", request.stop_sequences());
        if (request.metadata() != null) out.put("metadata", request.metadata());
        if (request.temperature() != null) out.put("temperature", request.temperature());
        if (request.top_p() != null) out.put("top_p", request.top_p());
        out.put("model", upstreamModelId);
        return lenient.writeValueAsBytes(out);
    }
}
```

控制器构造函数增参 `ByokGatewayCodec byokCodec` 并存为字段（T6 测试里的 `controller(...)` 辅助方法同步补传 `new ByokGatewayCodec()`），新增端点：

```java
    @PostMapping("/api/v1/model-gateway/byok/anthropic/v1/messages")
    public ResponseEntity<StreamingResponseBody> messages(
            @RequestHeader(value = "x-api-key", required = false) String apiKey,
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader(value = "X-UWork-Reply-Id", required = false) String replyId,
            @RequestHeader(value = "X-UWork-Request-Id", required = false) String requestId,
            @RequestHeader(value = "X-UWork-Byok-Base-Url", required = false) String baseUrl,
            @RequestHeader(value = "X-UWork-Byok-Key", required = false) String byokKey,
            @RequestBody byte[] rawBody) {
        String token = GatewayTokenAuthenticator.bearerOrApiKey(authorization, apiKey);
        if (token == null) {
            throw new ApiException(ApiError.GATEWAY_TOKEN_INVALID, HttpStatus.UNAUTHORIZED,
                    "需要 x-api-key 或 Authorization Bearer 网关令牌");
        }
        ByokAnthropicMessagesRequest request;
        try {
            request = byokCodec.decode(rawBody);
        } catch (IllegalArgumentException e) {
            throw new ApiException(ApiError.GATEWAY_PARAM_REJECTED, HttpStatus.BAD_REQUEST, e.getMessage());
        }
        return serve(token, replyId, requestId, baseUrl, byokKey, ParamMapping.ANTHROPIC, request.model(),
                Boolean.TRUE.equals(request.stream()), rawBody,
                config -> byokCodec.encodeUpstream(request, request.model()));
    }
```

- [ ] **Step 4: 写集成测试**

`ByokGatewayIT`（类级注解、数据库与网关令牌夹具照 `AnthropicGatewayIT`，另加 `@TestPropertySource(properties = "uwork.byok.allow-private-network=true")` 以便用本机桩上游）：

```java
@Test
void BYOK调用落用量记录且不产生轮次与账务行() throws Exception {
    HttpServer upstream = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
    upstream.createContext("/chat/completions", exchange -> {
        byte[] body = ("data: {\"choices\":[{\"delta\":{\"content\":\"ok\"}}]}\n\n"
                + "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":4}}\n\ndata: [DONE]\n\n")
                .getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().add("content-type", "text/event-stream");
        exchange.sendResponseHeaders(200, body.length);
        try (OutputStream out = exchange.getResponseBody()) {
            out.write(body);
        }
    });
    upstream.start();
    int beforeBatches = count("business_settle_batch");
    int beforeUsage = count("business_usage_record");
    try {
        ResponseEntity<String> response = rest.postForEntity(
                "/api/v1/model-gateway/byok/v1/chat/completions", byokHeaders("reply-1", "req-1",
                        "http://127.0.0.1:" + upstream.getAddress().getPort(), "sk-user",
                        "{\"model\":\"m-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"stream\":true}"),
                String.class);
        assertThat(response.getStatusCode()).isEqualTo(HttpStatus.OK);
        assertThat(response.getBody()).contains("ok");
    } finally {
        upstream.stop(0);
    }
    assertThat(jdbc.queryForObject(
            "SELECT COUNT(*) FROM business_byok_call_record WHERE request_id = 'req-1'", Integer.class)).isEqualTo(1);
    assertThat(count("business_settle_batch")).isEqualTo(beforeBatches);
    assertThat(count("business_usage_record")).isEqualTo(beforeUsage);

    ResponseEntity<String> replay = rest.postForEntity(
            "/api/v1/model-gateway/byok/v1/chat/completions", byokHeaders("reply-1", "req-1",
                    "http://127.0.0.1:9", "sk-user",
                    "{\"model\":\"m-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}],\"stream\":true}"),
            String.class);
    assertThat(replay.getBody()).contains("\"replayed\":true");
}

private int count(String table) {
    return jdbc.queryForObject("SELECT COUNT(*) FROM " + table, Integer.class);
}
```

`byokHeaders(replyId, requestId, baseUrl, key, body)` 返回带 `Authorization: Bearer <网关令牌>`、两个轮次头、两个 BYOK 头与 JSON 内容头的 `HttpEntity`，令牌取法与 `AnthropicGatewayIT` 相同。

- [ ] **Step 5: 确认通过**

Run: `cd uwork-server && mvn -q test -Dtest='ByokGatewayCodecTest,ByokGatewayControllerTest,ByokGatewayIT' -Dsurefire.failIfNoSpecifiedTests=false`
Expected: PASS

- [ ] **Step 6: 提交**

```bash
git add uwork-server/src/main/java/com/uwork/server/gateway uwork-server/src/test/java/com/uwork/server
git commit -m "feat(gateway): BYOK Anthropic 出口与集成测试"
```

### Task 8: 内核本地表与幂等补建

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/schema/local_schema.sql`（文件末尾追加）
- Modify: `uwork-client/backend/uwork_kernel/db.py:42-47`
- Test: `uwork-client/backend/tests/test_custom_models.py`

- [ ] **Step 1: 写失败测试**

```python
"""自定义模型（BYOK）本地登记判据。"""

from __future__ import annotations

import contextlib
import sqlite3
from pathlib import Path

import pytest

from uwork_kernel.db import init_databases


def test_init_databases_adds_custom_model_table_to_existing_db(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    account_dir = tmp_path / "accounts" / "acct"
    account_dir.mkdir(parents=True)
    with sqlite3.connect(account_dir / "platform.db") as conn:
        conn.execute("CREATE TABLE business_space (id TEXT PRIMARY KEY, icon TEXT, color TEXT)")

    init_databases(account_dir)
    init_databases(account_dir)

    with sqlite3.connect(account_dir / "platform.db") as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(business_custom_model)")}
    assert {"id", "credential_id", "enabled", "base_url"} <= columns
    assert "api_key" not in columns
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_custom_models.py`
Expected: FAIL，表不存在。

- [ ] **Step 3: 实现**

`local_schema.sql` 末尾追加：

```sql
CREATE TABLE business_custom_model (        -- 自定义模型（BYOK）本地登记；密钥不入表，只在内核内存
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  provider TEXT NOT NULL,
  protocol TEXT NOT NULL CHECK (protocol IN ('openai','anthropic')),
  base_url TEXT NOT NULL,
  upstream_model TEXT NOT NULL,
  context_size INTEGER NOT NULL CHECK (context_size >= 1024),
  supports_thinking INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  credential_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

`db.py` 的 `init_databases` 在 `_ensure_initialized(account_dir / "platform.db", script)` 之后加一行 `ensure_custom_model_table(account_dir / "platform.db")`，并新增：

```python
def ensure_custom_model_table(db_path: Path) -> None:
    """既有账号库只在空库时执行整段脚本，后加的表在此幂等补建。"""
    script = _SCHEMA_PATH.read_text(encoding="utf-8")
    start = script.index("CREATE TABLE business_custom_model")
    end = script.index(";", start) + 1
    statement = script[start:end].replace(
        "CREATE TABLE business_custom_model", "CREATE TABLE IF NOT EXISTS business_custom_model", 1
    )
    db_path.parent.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(db_path) as conn:
        conn.executescript(statement)
        conn.commit()
```

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/backend/uwork_kernel/schema/local_schema.sql uwork-client/backend/uwork_kernel/db.py uwork-client/backend/tests/test_custom_models.py
git commit -m "feat(kernel): 自定义模型本地表与幂等补建"
```

### Task 9: 自定义模型登记与内存密钥

**Files:**
- Create: `uwork-client/backend/uwork_kernel/custom_model_store.py`
- Modify: `uwork-client/backend/uwork_kernel/app.py:209-220,264-291`
- Test: `uwork-client/backend/tests/test_custom_models.py`（追加）

**Interfaces:**
- Produces:
  - `BYOK_MODEL_PREFIX = "custom:"`；错误码 `CUSTOM_MODEL_NOT_FOUND`、`CUSTOM_MODEL_SECRET_MISSING`、`CUSTOM_MODEL_CREDENTIAL_REUSED`
  - `@dataclass(frozen=True) CustomModelRow(id, label, provider, protocol, base_url, upstream_model, context_size: int, supports_thinking: bool, enabled: bool, credential_id)`
  - `CustomModelStore(db_path)`: `list(*, enabled_only=False)`, `get(model_id)`, `by_credential_id(credential_id)`, `create(...) → CustomModelRow`, `update(model_id, *, label=None, enabled=None, supports_thinking=None, context_size=None) → CustomModelRow`, `delete(model_id)`
  - `CustomModelSecretStore()`: `put(model_id, api_key)`, `get(model_id) → str | None`, `remove(model_id)`, `ids() → list[str]`
  - `build_custom_models_router(store, secrets) → APIRouter`，`_view(row) → dict`（含 `model_id = "custom:<id>"`）

- [ ] **Step 1: 写失败测试**

在 `tests/test_custom_models.py` 追加（运行时夹具照 `test_model_switch.py` 的 `_runtime`）：

```python
@contextlib.contextmanager
def _runtime(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    import httpx
    import test_official_execution_probe as probe
    from uwork_kernel.app import build_app
    from uwork_kernel.identity import sign_ticket

    monkeypatch.setenv("UWORK_DATA_ROOT", str(tmp_path / "data-root"))
    app = build_app(tmp_path / "data-root", secret=b"c0st0m-model-secret-0123456789ab",
                    server_url="http://127.0.0.1:1", account_id="c0st0m0del00")
    server = probe._start_server(app)
    base = f"http://127.0.0.1:{probe._get_port(server)}"
    yield httpx.Client(base_url=base, trust_env=False, timeout=30,
                       headers={"x-uwork-kernel-ticket": sign_ticket(
                           b"c0st0m-model-secret-0123456789ab", "c0st0m0del00")})
    server.should_exit = True


def test_custom_model_crud_and_secret_lifecycle(tmp_path, monkeypatch) -> None:
    with _runtime(tmp_path, monkeypatch) as c:
        created = c.post("/v1/custom-models", json={
            "label": "我的模型", "provider": "custom", "protocol": "openai",
            "base_url": "https://api.example.com/v1", "upstream_model": "m-a",
            "context_size": 128000, "supports_thinking": False, "credential_id": "cred-1"})
        assert created.status_code == 201, created.text
        model_id = created.json()["model_id"]
        assert model_id.startswith("custom:")

        reused = c.post("/v1/custom-models", json={
            "label": "重复", "provider": "custom", "protocol": "openai",
            "base_url": "https://api.example.com/v1", "upstream_model": "m-b",
            "credential_id": "cred-1"})
        assert reused.status_code == 409
        assert reused.json()["detail"]["code"] == "CUSTOM_MODEL_CREDENTIAL_REUSED"

        invalid = c.post("/v1/custom-models", json={
            "label": "协议非法", "provider": "custom", "protocol": "gemini",
            "base_url": "https://api.example.com/v1", "upstream_model": "m-c",
            "credential_id": "cred-2"})
        assert invalid.status_code == 422

        listed = c.get("/v1/custom-models").json()["custom_models"]
        assert [row["model_id"] for row in listed] == [model_id]
        assert "api_key" not in listed[0]

        patched = c.patch(f"/v1/custom-models/{model_id.split(':', 1)[1]}", json={"enabled": False})
        assert patched.status_code == 200 and patched.json()["enabled"] is False

        missing = c.put("/v1/custom-models/nothing/secret", json={"api_key": "sk"})
        assert missing.status_code == 404
        assert missing.json()["detail"]["code"] == "CUSTOM_MODEL_NOT_FOUND"

        assert c.put(f"/v1/custom-models/{model_id.split(':', 1)[1]}/secret",
                     json={"api_key": "sk-user"}).status_code == 204
        assert c.delete(f"/v1/custom-models/{model_id.split(':', 1)[1]}").status_code == 204
        assert c.get("/v1/custom-models").json()["custom_models"] == []
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_custom_models.py`
Expected: FAIL，路由 404。

- [ ] **Step 3: 实现**

```python
"""自定义模型（BYOK）本地登记：表 business_custom_model 不含密钥；密钥只在内存。"""

from __future__ import annotations

import secrets
import sqlite3
from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, Field

from uwork_kernel.db import connect_db

BYOK_MODEL_PREFIX = "custom:"
CUSTOM_MODEL_NOT_FOUND = "CUSTOM_MODEL_NOT_FOUND"
CUSTOM_MODEL_SECRET_MISSING = "CUSTOM_MODEL_SECRET_MISSING"
CUSTOM_MODEL_CREDENTIAL_REUSED = "CUSTOM_MODEL_CREDENTIAL_REUSED"
_COLUMNS = ("id", "label", "provider", "protocol", "base_url", "upstream_model",
            "context_size", "supports_thinking", "enabled", "credential_id")
BYOK_OPENAI_CREDENTIAL_TYPE = "uwork_byok_credential"
BYOK_ANTHROPIC_CREDENTIAL_TYPE = "uwork_byok_anthropic_credential"


def credential_type_of(protocol: str) -> str:
    return BYOK_ANTHROPIC_CREDENTIAL_TYPE if protocol == "anthropic" else BYOK_OPENAI_CREDENTIAL_TYPE


@dataclass(frozen=True)
class CustomModelRow:
    id: str
    label: str
    provider: str
    protocol: str
    base_url: str
    upstream_model: str
    context_size: int
    supports_thinking: bool
    enabled: bool
    credential_id: str


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _not_found() -> HTTPException:
    return HTTPException(status_code=404, detail={
        "code": CUSTOM_MODEL_NOT_FOUND, "message": "自定义模型不存在或已删除"})


def _view(row: CustomModelRow) -> dict[str, Any]:
    return {
        "model_id": BYOK_MODEL_PREFIX + row.id, "id": row.id, "label": row.label,
        "provider": row.provider, "protocol": row.protocol, "base_url": row.base_url,
        "upstream_model": row.upstream_model, "context_size": row.context_size,
        "supports_thinking": row.supports_thinking, "enabled": row.enabled,
        "credential_id": row.credential_id,
        "credential_type": credential_type_of(row.protocol),
    }


class CustomModelStore:
    def __init__(self, db_path) -> None:
        self._db_path = db_path

    @staticmethod
    def _row(record: tuple) -> CustomModelRow:
        return CustomModelRow(
            id=record[0], label=record[1], provider=record[2], protocol=record[3],
            base_url=record[4], upstream_model=record[5], context_size=int(record[6]),
            supports_thinking=bool(record[7]), enabled=bool(record[8]), credential_id=record[9])

    def list(self, *, enabled_only: bool = False) -> list[CustomModelRow]:
        clause = " WHERE enabled = 1" if enabled_only else ""
        with connect_db(self._db_path) as conn:
            rows = conn.execute(
                f"SELECT {', '.join(_COLUMNS)} FROM business_custom_model{clause}"
                " ORDER BY created_at, id").fetchall()
        return [self._row(row) for row in rows]

    def get(self, model_id: str) -> CustomModelRow | None:
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                f"SELECT {', '.join(_COLUMNS)} FROM business_custom_model WHERE id = ?",
                (model_id,)).fetchone()
        return None if row is None else self._row(row)

    def by_credential_id(self, credential_id: str) -> CustomModelRow | None:
        with connect_db(self._db_path) as conn:
            row = conn.execute(
                f"SELECT {', '.join(_COLUMNS)} FROM business_custom_model WHERE credential_id = ?",
                (credential_id,)).fetchone()
        return None if row is None else self._row(row)

    def create(self, *, label: str, provider: str, protocol: str, base_url: str,
               upstream_model: str, context_size: int, supports_thinking: bool,
               credential_id: str) -> CustomModelRow:
        model_id = secrets.token_hex(6)
        now = _now()
        with connect_db(self._db_path) as conn, conn:
            conn.execute(
                "INSERT INTO business_custom_model (id, label, provider, protocol, base_url,"
                " upstream_model, context_size, supports_thinking, enabled, credential_id,"
                " created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)",
                (model_id, label, provider, protocol, base_url, upstream_model, context_size,
                 int(supports_thinking), credential_id, now, now))
        found = self.get(model_id)
        assert found is not None
        return found

    def update(self, model_id: str, *, label: str | None = None, enabled: bool | None = None,
               supports_thinking: bool | None = None,
               context_size: int | None = None) -> CustomModelRow:
        assignments, values = [], []
        if label is not None:
            assignments.append("label = ?"); values.append(label)
        if enabled is not None:
            assignments.append("enabled = ?"); values.append(int(enabled))
        if supports_thinking is not None:
            assignments.append("supports_thinking = ?"); values.append(int(supports_thinking))
        if context_size is not None:
            assignments.append("context_size = ?"); values.append(context_size)
        if assignments:
            assignments.append("updated_at = ?"); values.append(_now()); values.append(model_id)
            with connect_db(self._db_path) as conn, conn:
                conn.execute(f"UPDATE business_custom_model SET {', '.join(assignments)} WHERE id = ?", values)
        found = self.get(model_id)
        assert found is not None
        return found

    def delete(self, model_id: str) -> None:
        with connect_db(self._db_path) as conn, conn:
            conn.execute("DELETE FROM business_custom_model WHERE id = ?", (model_id,))


class CustomModelSecretStore:
    def __init__(self) -> None:
        self._secrets: dict[str, str] = {}

    def put(self, model_id: str, api_key: str) -> None:
        self._secrets[model_id] = api_key

    def get(self, model_id: str) -> str | None:
        return self._secrets.get(model_id)

    def remove(self, model_id: str) -> None:
        self._secrets.pop(model_id, None)

    def ids(self) -> list[str]:
        return sorted(self._secrets)


class CustomModelCreate(BaseModel):
    label: str = Field(min_length=1, max_length=60)
    provider: str = Field(min_length=1, max_length=64)
    protocol: str = Field(pattern="^(openai|anthropic)$")
    base_url: str = Field(min_length=8, max_length=512)
    upstream_model: str = Field(min_length=1, max_length=200)
    context_size: int = Field(default=128000, ge=1024, le=10_000_000)
    supports_thinking: bool = False
    credential_id: str = Field(min_length=1, max_length=64)


class CustomModelPatch(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=60)
    enabled: bool | None = None
    supports_thinking: bool | None = None
    context_size: int | None = Field(default=None, ge=1024, le=10_000_000)


class SecretPayload(BaseModel):
    api_key: str = Field(min_length=1, max_length=512)


def build_custom_models_router(
    store: CustomModelStore, secrets: CustomModelSecretStore
) -> APIRouter:
    router = APIRouter()

    @router.get("/v1/custom-models")
    async def list_custom_models() -> dict[str, Any]:
        return {"custom_models": [_view(row) for row in store.list()]}

    @router.post("/v1/custom-models", status_code=201)
    async def create_custom_model(payload: CustomModelCreate) -> dict[str, Any]:
        if store.by_credential_id(payload.credential_id) is not None:
            raise HTTPException(status_code=409, detail={
                "code": CUSTOM_MODEL_CREDENTIAL_REUSED,
                "message": "凭证实例已被其他自定义模型占用"})
        return _view(store.create(
            label=payload.label, provider=payload.provider, protocol=payload.protocol,
            base_url=payload.base_url, upstream_model=payload.upstream_model,
            context_size=payload.context_size,
            supports_thinking=payload.supports_thinking, credential_id=payload.credential_id))

    @router.patch("/v1/custom-models/{model_id}")
    async def update_custom_model(model_id: str, payload: CustomModelPatch) -> dict[str, Any]:
        if store.get(model_id) is None:
            raise _not_found()
        return _view(store.update(
            model_id, label=payload.label, enabled=payload.enabled,
            supports_thinking=payload.supports_thinking, context_size=payload.context_size))

    @router.delete("/v1/custom-models/{model_id}", status_code=204)
    async def delete_custom_model(model_id: str) -> Response:
        if store.get(model_id) is None:
            raise _not_found()
        store.delete(model_id)
        secrets.remove(model_id)
        return Response(status_code=204)

    @router.put("/v1/custom-models/{model_id}/secret", status_code=204)
    async def put_secret(model_id: str, payload: SecretPayload) -> Response:
        if store.get(model_id) is None:
            raise _not_found()
        secrets.put(model_id, payload.api_key)
        return Response(status_code=204)

    return router
```

`app.py` 装配：与 `skill_paths: list[str] | None = None` 同级加 `custom_store: CustomModelStore | None = None`；`account_id is not None` 分支内 `skill_paths = ...` 之后加 `custom_store = CustomModelStore(account_dir / "platform.db")`；`app = create_app(...)` 之前加：

```python
    app_state_extras["custom_model_secrets"] = CustomModelSecretStore()
```

`app.include_router(build_billing_router(...))` 之后加：

```python
        assert custom_store is not None
        app.include_router(
            build_custom_models_router(custom_store, app_state_extras["custom_model_secrets"])
        )
```

导入：`from uwork_kernel.custom_model_store import CustomModelSecretStore, CustomModelStore, build_custom_models_router`。

- [ ] **Step 4: 确认通过**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_custom_models.py && make -C ../.. kernel-lint`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/backend/uwork_kernel/custom_model_store.py uwork-client/backend/uwork_kernel/app.py uwork-client/backend/tests/test_custom_models.py
git commit -m "feat(kernel): 自定义模型登记接口与内存密钥"
```

### Task 10: 内核凭证类型与模型类

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/billing_round.py:93-97`
- Create: `uwork-client/backend/uwork_kernel/custom_models.py`
- Test: `uwork-client/backend/tests/test_custom_models.py`（追加）

**Interfaces:**
- Consumes: `CustomModelStore`、`CustomModelSecretStore`、`BYOK_MODEL_PREFIX`、两个错误码（T9）；`GatewayCredential`、`GatewayChatModel`、`GATEWAY_TOKEN_PLACEHOLDER`（`billing_round.py`）。
- Produces:
  - `gateway_headers(reply_hint: str) -> dict[str, str]`（`billing_round.py`）
  - `BYOK_OPENAI_CREDENTIAL_TYPE = "uwork_byok_credential"`、`BYOK_ANTHROPIC_CREDENTIAL_TYPE = "uwork_byok_anthropic_credential"`
  - `configure_custom_models(store: CustomModelStore, secrets: CustomModelSecretStore) -> None`
  - `custom_model_views() -> list[dict[str, Any]]`、`byok_target_of(credential_id: str) -> tuple[CustomModelRow, str]`（`credential_type_of` 与两个类型常量由 T9 的 `custom_model_store.py` 提供，本文件导入使用）
  - `ByokGatewayCredential`（`type="uwork_byok_credential"`）→ `ByokGatewayChatModel`
  - `ByokAnthropicGatewayCredential`（`type="uwork_byok_anthropic_credential"`，继承官方 `AnthropicCredential`）→ `ByokAnthropicGatewayModel`
  - 两个模型类都带 `preference_key: str`（值为 `custom:<id>`）

- [ ] **Step 1: 写失败测试**

```python
def test_byok_target_requires_row_and_secret(tmp_path: Path) -> None:
    from fastapi import HTTPException
    from uwork_kernel.custom_model_store import CustomModelSecretStore, CustomModelStore
    from uwork_kernel.custom_models import (
        BYOK_MODEL_PREFIX, ByokAnthropicGatewayCredential, ByokGatewayCredential,
        byok_target_of, configure_custom_models, custom_model_views,
    )

    db = tmp_path / "platform.db"
    db.parent.mkdir(parents=True, exist_ok=True)
    sqlite3.connect(db).executescript(
        "CREATE TABLE business_custom_model (id TEXT PRIMARY KEY, label TEXT NOT NULL,"
        " provider TEXT NOT NULL, protocol TEXT NOT NULL, base_url TEXT NOT NULL,"
        " upstream_model TEXT NOT NULL, context_size INTEGER NOT NULL,"
        " supports_thinking INTEGER NOT NULL DEFAULT 0, enabled INTEGER NOT NULL DEFAULT 1,"
        " credential_id TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)")
    store = CustomModelStore(db)
    secrets = CustomModelSecretStore()
    configure_custom_models(store, secrets)
    row = store.create(label="我的模型", provider="custom", protocol="openai",
                       base_url="https://api.example.com/v1", upstream_model="m-a",
                       context_size=64000, supports_thinking=True, credential_id="cred-1")

    with pytest.raises(HTTPException) as missing_key:
        byok_target_of("cred-1")
    assert missing_key.value.status_code == 409
    assert missing_key.value.detail["code"] == "CUSTOM_MODEL_SECRET_MISSING"
    with pytest.raises(HTTPException) as unknown:
        byok_target_of("cred-none")
    assert unknown.value.status_code == 404

    secrets.put(row.id, "sk-user")
    assert byok_target_of("cred-1") == (row, "sk-user")

    views = custom_model_views()
    assert views[0]["model_id"] == BYOK_MODEL_PREFIX + row.id
    assert views[0]["source"] == "custom"
    assert views[0]["credential_type"] == "uwork_byok_credential"
    assert views[0]["slider_bounds"] == [19200, 57600]
    assert ByokGatewayCredential.get_chat_model_class().__name__ == "ByokGatewayChatModel"
    assert ByokAnthropicGatewayCredential.get_chat_model_class().__name__ == "ByokAnthropicGatewayModel"
```

滑杆值按 `window_bounds(64000)` 的既有公式：下限 `ceil(max(0.30×size, 8192))` = 19200，上限 `int(0.90×size)` = 57600。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_custom_models.py`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

`billing_round.py`：把 `GatewayChatModel._gateway_headers` 的方法体抽为模块级函数，方法改为委托：

```python
def gateway_headers(reply_hint: str) -> dict[str, str]:
    """网关逐调用归属头（§5.6 协议头）。"""
    return {
        "X-UWork-Request-Id": f"krq{secrets.token_hex(6)}",
        "X-UWork-Reply-Id": reply_hint,
    }
```

```python
    def _gateway_headers(self) -> dict[str, str]:
        return gateway_headers(self.reply_hint)
```

`custom_models.py`：

```python
"""自定义模型（BYOK）凭证与模型类：密钥只在内存，逐调用以请求头带给网关。"""

from __future__ import annotations

from typing import Any, Literal

from agentscope.credential import AnthropicCredential
from agentscope.model import AnthropicChatModel
from fastapi import HTTPException
from pydantic import SecretStr

from uwork_kernel.billing_round import (
    GATEWAY_TOKEN_PLACEHOLDER,
    GatewayChatModel,
    GatewayCredential,
    gateway_headers,
    runtime_auth,
)
from uwork_kernel.custom_model_store import (
    BYOK_MODEL_PREFIX,
    CUSTOM_MODEL_NOT_FOUND,
    CUSTOM_MODEL_SECRET_MISSING,
    CustomModelRow,
    CustomModelSecretStore,
    CustomModelStore,
    credential_type_of,
)
from uwork_kernel.model_preference import window_bounds
from uwork_kernel.runtime_auth import KERNEL_AUTH_UNAVAILABLE

_STORE: CustomModelStore | None = None
_SECRETS: CustomModelSecretStore | None = None


def configure_custom_models(
    store: CustomModelStore, secrets: CustomModelSecretStore
) -> None:
    global _STORE, _SECRETS
    _STORE = store
    _SECRETS = secrets


def _require_store() -> tuple[CustomModelStore, CustomModelSecretStore]:
    if _STORE is None or _SECRETS is None:
        raise HTTPException(
            status_code=503,
            detail={"code": CUSTOM_MODEL_SECRET_MISSING, "message": "自定义模型登记未就绪"},
        )
    return _STORE, _SECRETS


def _row_of(credential_id: str) -> CustomModelRow:
    store, _ = _require_store()
    row = store.by_credential_id(credential_id)
    if row is None:
        raise HTTPException(
            status_code=404,
            detail={"code": CUSTOM_MODEL_NOT_FOUND, "message": "自定义模型不存在或已删除"},
        )
    return row


def byok_target_of(credential_id: str) -> tuple[CustomModelRow, str]:
    row = _row_of(credential_id)
    _, secrets = _require_store()
    api_key = secrets.get(row.id)
    if not api_key:
        raise HTTPException(
            status_code=409,
            detail={
                "code": CUSTOM_MODEL_SECRET_MISSING,
                "message": "自定义模型密钥尚未就绪，请在设置中重新保存",
            },
        )
    return row, api_key


def _byok_headers(credential_id: str) -> dict[str, str]:
    row, api_key = byok_target_of(credential_id)
    return {"X-UWork-Byok-Base-Url": row.base_url, "X-UWork-Byok-Key": api_key}


def custom_model_views() -> list[dict[str, Any]]:
    """本机启用的自定义模型，追加在平台合并视图之后。"""
    if _STORE is None:
        return []
    views: list[dict[str, Any]] = []
    for row in _STORE.list(enabled_only=True):
        views.append({
            "model_id": BYOK_MODEL_PREFIX + row.id,
            "model_class": "",
            "label": row.label,
            "status": "active",
            "context_size": row.context_size,
            "output_size": None,
            "supports_thinking": row.supports_thinking,
            "thinking_forced": False,
            "budget_only": False,
            "is_available": True,
            "unavailable_reason": None,
            "display_group": "自定义",
            "sort_order": 0,
            "default_level": "medium",
            "default_window_ratio": 0.5,
            "level_map": {},
            "thinking_ineffective_risk": False,
            "price": None,
            "slider_bounds": list(window_bounds(row.context_size)),
            "level_labels": {},
            "has_official_card": False,
            "source": "custom",
            "credential_id": row.credential_id,
            "credential_type": credential_type_of(row.protocol),
            "upstream_model": row.upstream_model,
        })
    return views


class ByokGatewayCredential(GatewayCredential):
    """BYOK 凭证（OpenAI 兼容）：api_key 存占位串，真实令牌构造模型时解析。"""

    model_config = {"title": "UWork BYOK Model Gateway"}

    type: Literal["uwork_byok_credential"] = "uwork_byok_credential"  # type: ignore[assignment]

    @classmethod
    def get_chat_model_class(cls) -> Any:
        return ByokGatewayChatModel


class ByokAnthropicGatewayCredential(AnthropicCredential):
    """BYOK 凭证（Anthropic 原生协议）：继承官方凭证以复用其字段面。"""

    type: Literal["uwork_byok_anthropic_credential"] = "uwork_byok_anthropic_credential"  # type: ignore[assignment]

    @classmethod
    def get_chat_model_class(cls) -> Any:
        return ByokAnthropicGatewayModel


class ByokGatewayChatModel(GatewayChatModel):
    type: Literal["uwork_byok_model"] = "uwork_byok_model"  # type: ignore[assignment]
    preference_key: str = ""

    def __init__(self, **kwargs: Any) -> None:
        row = _row_of(getattr(kwargs.get("credential"), "id", ""))
        kwargs.setdefault("context_size", row.context_size)
        super().__init__(**kwargs)
        self.preference_key = BYOK_MODEL_PREFIX + row.id

    def _gateway_headers(self) -> dict[str, str]:
        return {**super()._gateway_headers(), **_byok_headers(self.credential.id)}


class ByokAnthropicGatewayModel(AnthropicChatModel):
    type: Literal["uwork_byok_anthropic_model"] = "uwork_byok_anthropic_model"  # type: ignore[assignment]
    reply_hint: str = "unattributed"
    preference_key: str = ""

    def __init__(self, **kwargs: Any) -> None:
        credential = kwargs.get("credential")
        row = _row_of(getattr(credential, "id", ""))
        if (
            isinstance(credential, AnthropicCredential)
            and credential.api_key.get_secret_value() == GATEWAY_TOKEN_PLACEHOLDER
        ):
            token = runtime_auth.snapshot().gateway_token
            if not token:
                raise HTTPException(
                    status_code=503,
                    detail={"code": KERNEL_AUTH_UNAVAILABLE, "message": "内核未持有网关令牌"},
                )
            kwargs["credential"] = credential.model_copy(update={"api_key": SecretStr(token)})
        kwargs.setdefault("context_size", row.context_size)
        super().__init__(**kwargs)
        self.preference_key = BYOK_MODEL_PREFIX + row.id

    def _gateway_headers(self) -> dict[str, str]:
        return {**gateway_headers(self.reply_hint), **_byok_headers(self.credential.id)}

    async def __call__(
        self, messages: Any, tools: Any = None, tool_choice: Any = None, **kwargs: Any
    ) -> Any:
        return await super().__call__(
            messages, tools=tools, tool_choice=tool_choice,
            extra_headers=self._gateway_headers(), **kwargs,
        )

    async def generate_structured_output(
        self, messages: Any, structured_model: Any, **kwargs: Any
    ) -> Any:
        return await super().generate_structured_output(
            messages, structured_model, extra_headers=self._gateway_headers(), **kwargs,
        )
```

- [ ] **Step 4: 确认通过**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_custom_models.py && uv run mypy`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/backend/uwork_kernel/billing_round.py uwork-client/backend/uwork_kernel/custom_models.py uwork-client/backend/tests/test_custom_models.py
git commit -m "feat(kernel): BYOK 凭证类型与网关模型类"
```

**自研边界与升级口子：** 官方 `openai_credential`／`anthropic_credential` 能直接配用户密钥与地址，但会把密钥持久化进官方凭证库，且无法让用户密钥经我方网关转发，因此自研两个只存占位串的凭证类型。官方若提供网关级凭证路由或加密凭证库，删掉这两个类型与会话配置里的类型名即可切回官方凭证，模型类与本地登记不受影响。模型类以 `credential.id` 反查自定义模型行，前提是官方按 `credential_id` 装配时传入的是同一实例；T13 的运行时用例以「BYOK 配置 PATCH 会话并回读 200」实证官方按 `credential_id` 解析该凭证类型，若后续真实对话显示实例 id 不同，回退方案是把 `custom:<id>` 写进凭证实例的官方 `name` 字段并按 `name` 反查。

### Task 11: 模型目录追加自定义模型

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/capability_registry.py:255-285`
- Test: `uwork-client/backend/tests/test_custom_models.py`（追加）

- [ ] **Step 1: 写失败测试**

```python
def test_models_catalog_appends_enabled_custom_models(tmp_path, monkeypatch) -> None:
    with _runtime(tmp_path, monkeypatch) as c:
        created = c.post("/v1/custom-models", json={
            "label": "目录模型", "provider": "custom", "protocol": "anthropic",
            "base_url": "https://api.anthropic.com", "upstream_model": "claude-x",
            "context_size": 200000, "supports_thinking": True, "credential_id": "cred-9"})
        assert created.status_code == 201, created.text
        bare_id = created.json()["id"]

        catalog = c.get("/v1/models", headers={"authorization": "Bearer t"}).json()
        custom = [row for row in catalog["models"] if row.get("source") == "custom"]
        assert [row["model_id"] for row in custom] == ["custom:" + bare_id]
        assert custom[0]["credential_type"] == "uwork_byok_anthropic_credential"
        assert custom[0]["upstream_model"] == "claude-x"
        assert all(row.get("source", "platform") == "platform"
                   for row in catalog["models"] if row not in custom)

        assert c.patch(f"/v1/custom-models/{bare_id}", json={"enabled": False}).status_code == 200
        catalog = c.get("/v1/models", headers={"authorization": "Bearer t"}).json()
        assert not [row for row in catalog["models"] if row.get("source") == "custom"]
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_custom_models.py -k catalog`
Expected: FAIL，目录里没有 `source` 为 `custom` 的行。

- [ ] **Step 3: 实现**

`capability_registry.py`：导入 `from uwork_kernel.custom_models import custom_model_views`（注意循环导入：`custom_models` 导入 `model_preference` 与 `billing_round`，不导入 `capability_registry`，无环）。`list_models` 的返回改为：

```python
        return {
            "overlay_available": overlay_available,
            "models": [_view_json(v) for v in views] + custom_model_views(),
        }
```

`_view_json` 输出字典追加 `"source": "platform"`。

- [ ] **Step 4: 确认通过**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_custom_models.py tests/test_capability_registry.py`
Expected: PASS
- [ ] **Step 5: 提交**

```bash
git add uwork-client/backend/uwork_kernel/capability_registry.py uwork-client/backend/tests/test_custom_models.py
git commit -m "feat(kernel): 模型目录追加本机启用的自定义模型"
```

### Task 12: 免计费轮

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/billing_round.py:125-153,251-306`
- Modify: `uwork-client/backend/uwork_kernel/billing_gate.py:49-111`
- Test: `uwork-client/backend/tests/test_custom_models.py`（追加）

**Interfaces:**
- Produces: `RoundRef(reply_id, space_id, model_id, state="open", billable=True)`；`RoundRegistry.open(session_id, reply_id, space_id, model_id, billable=True)`；`POST /v1/chat/{session_id}/round` 对 `custom:` 前缀模型返回 `{..., "billable": false}` 且不请求云端。

- [ ] **Step 1: 写失败测试**

```python
def test_custom_model_round_is_local_and_not_billed(tmp_path, monkeypatch) -> None:
    with _runtime(tmp_path, monkeypatch) as c:
        created = c.post("/v1/custom-models", json={
            "label": "免计费", "provider": "custom", "protocol": "openai",
            "base_url": "https://api.example.com/v1", "upstream_model": "m-a",
            "credential_id": "cred-r"})
        assert created.status_code == 201, created.text
        model_id = created.json()["model_id"]

        space = c.post("/v1/spaces", json={"name": "轮次空间"})
        assert space.status_code == 201, space.text
        agent = c.post("/agent/", json={"name": "byok-agent"})
        assert agent.status_code == 201, agent.text
        session = c.post("/sessions/", json={"agent_id": agent.json()["id"], "name": "s"})
        assert session.status_code == 201, session.text
        session_id = session.json()["id"]
        bound = c.post(f"/v1/sessions/{session_id}/bind", json={"space_id": space.json()["id"]})
        assert bound.status_code == 200, bound.text

        opened = c.post(f"/v1/chat/{session_id}/round", json={"model_id": model_id})
        assert opened.status_code == 200, opened.text
        body = opened.json()
        assert body["model_id"] == model_id
        assert body["billable"] is False
        assert "rules_version" not in body
```

开轮接口先要求内核持有登录态（`billing.armed()`）：本用例在进入 `_runtime` 之前，照 `tests/` 下既有计费轮测试的夹具注入 Bearer（`RoundBilling.configure_auth` 或其等价入口）。会话与空间的创建载荷照 `test_model_switch.py` 与 `tests/test_spaces*.py` 的既有写法；若官方 `POST /sessions/` 的字段名不同，以该测试文件为准。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_custom_models.py -k round`
Expected: FAIL，502（预检上游不可达）。

- [ ] **Step 3: 实现**

`billing_round.py`：

```python
@dataclass
class RoundRef:
    """会话在途轮登记项（state：open=已预检未发轮；inflight=轮运行中；done=已封账）。"""

    reply_id: str
    space_id: str
    model_id: str
    state: str = "open"
    billable: bool = True
```

```python
    def open(
        self, session_id: str, reply_id: str, space_id: str, model_id: str,
        billable: bool = True,
    ) -> RoundRef:
        with self._lock:
            ref = RoundRef(
                reply_id=reply_id, space_id=space_id, model_id=model_id, billable=billable
            )
            self._rounds[session_id] = ref
            return ref
```

`open_round` 在 `space = space_status_of(session_id)` 判空之后、`reply_id = ...` 之前插入：

```python
        if payload.model_id.startswith(BYOK_MODEL_PREFIX):
            # 自定义模型免计费轮：只做本地归属登记，不请求云端预检
            ref = registry.open(
                session_id, f"kr{secrets.token_hex(6)}", space[0], payload.model_id,
                billable=False,
            )
            return {
                "session_id": session_id,
                "reply_id": ref.reply_id,
                "space_id": ref.space_id,
                "model_id": ref.model_id,
                "state": ref.state,
                "billable": False,
            }
```

平台模型的返回体追加 `"billable": True`。导入 `BYOK_MODEL_PREFIX`（来自 `custom_model_store`）。

`billing_gate.py`：`on_reply` 的 `finally` 改为

```python
        finally:
            self._registry.set_state(self._session_id, "done")
            if ref.billable:
                await self._billing.close(ref.reply_id, finished)
```

`on_model_call` 在取到 `ref` 并判空之后加：

```python
        if not ref.billable:
            return await next_handler(**input_kwargs)
```

- [ ] **Step 4: 确认通过**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_custom_models.py tests/test_billing_round.py tests/test_billing_gate.py`
Expected: PASS（若计费测试文件名不同，以 `tests/` 下既有 billing 相关测试为准）

- [ ] **Step 5: 提交**

```bash
git add uwork-client/backend/uwork_kernel/billing_round.py uwork-client/backend/uwork_kernel/billing_gate.py uwork-client/backend/tests/test_custom_models.py
git commit -m "feat(kernel): 自定义模型免计费轮"
```

### Task 13: 偏好键与凭证装配

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/model_preference.py:250-253`
- Modify: `uwork-client/backend/uwork_kernel/app.py:204-220`
- Modify: `uwork-client/backend/tests/test_sentinel.py`
- Test: `uwork-client/backend/tests/test_model_preference.py`（追加一个用例）

- [ ] **Step 1: 写失败测试**

`test_model_preference.py` 追加（夹具照该文件既有的中间件用例）：

```python
async def test_preference_uses_model_preference_key_when_present() -> None:
    seen: list[str] = []

    class _Model:
        model = "upstream-name"
        preference_key = "custom:abc"
        context_size = 100000
        parameters = None

    class _Agent:
        model = _Model()

    middleware = PreferenceMiddleware(
        lambda key, size: seen.append(key) or None, lambda key: {key: {} }[key]
    )
    events = [event async for event in middleware.on_reply(_Agent(), {}, _passthrough)]
    assert seen == ["custom:abc"]
```

`_passthrough` 为该文件既有的空事件透传协程；若命名不同以其为准。

`tests/test_custom_models.py` 再追加一条运行时用例，实证 BYOK 凭证类型经官方装配后可被会话配置引用：

```python
def test_session_accepts_byok_model_config(tmp_path, monkeypatch) -> None:
    with _runtime(tmp_path, monkeypatch) as c:
        credential = c.post("/credential/", json={"data": {
            "type": "uwork_byok_credential", "api_key": "uwork-runtime-gateway-token",
            "base_url": "http://127.0.0.1:1/api/v1/model-gateway/byok/v1", "name": "我的模型"}})
        assert credential.status_code == 201, credential.text
        credential_id = credential.json()["credential_id"]
        listed = c.get("/credential/").json()["credentials"]
        assert [row["credential_id"] for row in listed if row["type"] == "uwork_byok_credential"] == [credential_id]

        created = c.post("/v1/custom-models", json={
            "label": "我的模型", "provider": "custom", "protocol": "openai",
            "base_url": "https://api.example.com/v1", "upstream_model": "m-a", "credential_id": credential_id})
        assert created.status_code == 201, created.text
        agent = c.post("/agent/", json={"name": "byok-config-agent"})
        session = c.post("/sessions/", json={"agent_id": agent.json()["id"], "name": "s"})
        assert session.status_code == 201, session.text
        switched = c.patch(f"/v1/sessions/{session.json()['id']}/model", json={
            "agent_id": agent.json()["id"],
            "config": {"type": "uwork_byok_credential", "credential_id": credential_id,
                       "model": "m-a", "parameters": {}}})
        assert switched.status_code == 200, switched.text
        assert switched.json()["effective"]["type"] == "uwork_byok_credential"
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_model_preference.py -k preference_key`
Expected: FAIL，`seen == ["upstream-name"]`。

- [ ] **Step 3: 实现**

`PreferenceMiddleware.on_reply` 前两行改为：

```python
        key = getattr(agent.model, "preference_key", "") or agent.model.model
        pref = self._preference_of(key, agent.model.context_size)
        if pref is not None:
            updates = translate_preference(pref, self._level_map_of(key))
```

`app.py`：`extra_credentials=[GatewayCredential]` 改为

```python
        extra_credentials=[
            GatewayCredential, ByokGatewayCredential, ByokAnthropicGatewayCredential
        ],
```

账号分支内 `custom_store = CustomModelStore(...)` 之后加：

```python
        configure_custom_models(
            custom_store, cast(CustomModelSecretStore, app_state_extras["custom_model_secrets"])
        )
```

（`from typing import cast` 已在文件导入则复用；`app_state_extras["custom_model_secrets"]` 在 T9 装配时写入。）

`test_sentinel.py`：在官方符号清单里补 `agentscope.credential.AnthropicCredential` 与 `agentscope.model.AnthropicChatModel`（后者如已登记则不重复）。

- [ ] **Step 4: 确认通过**

Run: `cd uwork-client/backend && uv run pytest -q tests/test_model_preference.py tests/test_sentinel.py tests/test_custom_models.py && make -C ../.. kernel-lint kernel-budget`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/backend/uwork_kernel uwork-client/backend/tests
git commit -m "feat(kernel): 偏好键与 BYOK 凭证装配"
```

### Task 14: 主进程密钥安全存储

**Files:**
- Create: `uwork-client/frontend/src/main/custom-model-secrets.ts`
- Test: `uwork-client/frontend/src/main/__tests__/custom-model-secrets.test.ts`

**Interfaces:**
- Produces: `type Encrypt = (value: string) => Promise<Buffer>`；`type Decrypt = (value: Buffer) => Promise<string>`；`type CustomModelSecrets = Record<string, string>`；`readCustomModelSecrets(root, accountId, decrypt) → Promise<CustomModelSecrets>`；`writeCustomModelSecrets(root, accountId, secrets, encrypt) → Promise<void>`。

- [ ] **Step 1: 写失败测试**

```ts
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  readCustomModelSecrets,
  writeCustomModelSecrets,
  type Decrypt,
  type Encrypt,
} from "../custom-model-secrets";

const encrypt: Encrypt = async (value) => Buffer.from(value, "utf8");
const decrypt: Decrypt = async (value) => value.toString("utf8");

describe("custom-model-secrets", () => {
  it("缺文件返回空，写入后往返一致", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "uw-secrets-"));
    expect(await readCustomModelSecrets(root, "acct", decrypt)).toEqual({});
    await writeCustomModelSecrets(root, "acct", { "m1": "sk-a", "m2": "sk-b" }, encrypt);
    expect(await readCustomModelSecrets(root, "acct", decrypt)).toEqual({ "m1": "sk-a", "m2": "sk-b" });
  });

  it("解密失败返回空而不抛，空值被过滤", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "uw-secrets-"));
    await writeCustomModelSecrets(root, "acct", { "m1": "sk-a" }, encrypt);
    expect(await readCustomModelSecrets(root, "acct", async () => { throw new Error("bad"); })).toEqual({});
    await writeCustomModelSecrets(root, "acct", { "m1": "", "m2": "sk-b" } as Record<string, string>, encrypt);
    expect(await readCustomModelSecrets(root, "acct", decrypt)).toEqual({ "m2": "sk-b" });
  });
});
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/custom-model-secrets.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

```ts
/** 自定义模型（BYOK）密钥：整文件 safeStorage 密文、原子替换；明文只在内存。 */

import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export type Encrypt = (value: string) => Promise<Buffer>;
export type Decrypt = (value: Buffer) => Promise<string>;
export type CustomModelSecrets = Record<string, string>;

function secretsPath(root: string, accountId: string): string {
  return path.join(root, "custom-model-keys", `${encodeURIComponent(accountId)}.enc`);
}

export async function readCustomModelSecrets(
  root: string, accountId: string, decrypt: Decrypt,
): Promise<CustomModelSecrets> {
  try {
    const parsed = JSON.parse(await decrypt(readFileSync(secretsPath(root, accountId)))) as Record<string, unknown>;
    const secrets: CustomModelSecrets = {};
    for (const [id, key] of Object.entries(parsed)) {
      if (typeof key === "string" && key !== "") secrets[id] = key;
    }
    return secrets;
  } catch {
    return {};
  }
}

export async function writeCustomModelSecrets(
  root: string, accountId: string, secrets: CustomModelSecrets, encrypt: Encrypt,
): Promise<void> {
  const target = secretsPath(root, accountId);
  mkdirSync(path.dirname(target), { recursive: true });
  const tmp = `${target}.tmp`;
  writeFileSync(tmp, await encrypt(JSON.stringify(secrets)));
  renameSync(tmp, target);
}
```

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/main/custom-model-secrets.ts uwork-client/frontend/src/main/__tests__/custom-model-secrets.test.ts
git commit -m "feat(client): 自定义模型密钥安全存储"
```

### Task 15: 自定义模型 IPC 与内核就绪推送

**Files:**
- Create: `uwork-client/frontend/src/main/custom-models-ipc.ts`
- Modify: `uwork-client/frontend/src/main/kernel.ts`（类字段与就绪点）
- Modify: `uwork-client/frontend/src/main/index.ts`（注册调用，与 `registerModelPreferencesIpc` 同处）
- Modify: `uwork-client/frontend/src/preload/index.ts:110-123`
- Modify: `uwork-client/frontend/src/renderer/src/api.ts`（`window.uwork` 类型与导出类型）
- Test: `uwork-client/frontend/src/main/__tests__/custom-models-ipc.test.ts`

**Interfaces:**
- Consumes: `readCustomModelSecrets`、`writeCustomModelSecrets`（T14）；`supervisor.request/ticket`、`authedJsonDirect`、`activeAccountId`、`currentBearerToken`（`auth.ts`）；`GATEWAY_TOKEN_PLACEHOLDER`（`gateway-credential.ts`）。
- Produces（preload `window.uwork.customModels`）：
  - `list() → Promise<{ status: number; body: { custom_models: CustomModelRow[] } }>`
  - `providers() → Promise<{ status: number; body: { providers: ByokProvider[] } }>`
  - `probe(input: { base_url: string; protocol: string; api_key: string }) → Promise<{ status: number; body: { models?: { id: string }[]; detail?: string } }>`
  - `create(input: CustomModelCreateInput) → Promise<{ status: number; body: Record<string, unknown> }>`
  - `update(input: { id: string; patch: Record<string, unknown> }) → Promise<{ status: number; body: Record<string, unknown> }>`
  - `remove(id: string) → Promise<{ status: number; body: Record<string, unknown> }>`
  - `KernelSupervisor.onReady: ((accountId: string | null) => Promise<void>) | null`
- 渲染层类型（`api.ts` 导出）：

```ts
export interface CustomModelRow {
  model_id: string;
  id: string;
  label: string;
  provider: string;
  protocol: string;
  base_url: string;
  upstream_model: string;
  context_size: number;
  supports_thinking: boolean;
  enabled: boolean;
  credential_id: string;
  credential_type: string;
}

export interface ByokProvider {
  provider: string;
  label: string;
  protocol: string;
  base_url: string;
  key_url: string;
}

export interface CustomModelCreateInput {
  label: string;
  provider: string;
  protocol: string;
  base_url: string;
  upstream_model: string;
  context_size: number;
  supports_thinking: boolean;
  api_key: string;
}
```

- [ ] **Step 1: 写失败测试**

```ts
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => {
  const root = mkdtempSync(path.join(tmpdir(), "uw-ipc-"));
  return {
    root,
    handlers: new Map<string, (...args: unknown[]) => unknown>(),
    request: vi.fn(),
    direct: vi.fn(),
    onReady: null as null | ((accountId: string | null) => Promise<void>),
  };
});

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler) },
  app: { getPath: () => mocks.root },
  safeStorage: {
    encryptStringAsync: async (value: string) => Buffer.from(value, "utf8"),
    decryptStringAsync: async (value: Buffer) => ({ result: value.toString("utf8") }),
  },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  currentBearerToken: async () => "bearer",
  authedJsonDirect: (path: string, init?: RequestInit) => mocks.direct(path, init),
  supervisor: {
    request: (path: string, init?: RequestInit) => mocks.request(path, init),
    ticket: () => "ticket",
    get onReady() { return mocks.onReady; },
    set onReady(value) { mocks.onReady = value; },
  },
}));

import { registerCustomModelsIpc } from "../custom-models-ipc";

function response(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function invoke(channel: string, input?: unknown): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return Promise.resolve(handler({}, input) as Record<string, unknown>);
}

describe("custom-models-ipc", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.request.mockReset();
    mocks.direct.mockReset();
    mocks.onReady = null;
    mocks.request.mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === "/credential/" && init?.method === "POST") return response(201, { credential_id: "cred-1" });
      if (path === "/v1/custom-models" && init?.method === "POST") return response(201, { model_id: "custom:m1", id: "m1" });
      if (path === "/v1/custom-models/m1/secret") return response(204, {});
      if (path === "/v1/custom-models/m1" && init?.method === "DELETE") return response(204, {});
      return response(404, {});
    });
    registerCustomModelsIpc();
  });

  it("创建时依次建凭证实例、登记模型、推送密钥，且密钥不进登记载荷", async () => {
    const result = await invoke("customModels:create", {
      label: "我的模型", provider: "custom", protocol: "openai", base_url: "https://api.example.com/v1",
      upstream_model: "m-a", context_size: 128000, supports_thinking: false, api_key: "sk-user",
    });
    expect(result.status).toBe(201);
    const calls = mocks.request.mock.calls.map(([path, init]) => [path, init?.method, init?.body] as const);
    expect(calls[0]?.[0]).toBe("/credential/");
    const credentialBody = JSON.parse(String(calls[0]?.[2])) as { data: Record<string, string> };
    expect(credentialBody.data.type).toBe("uwork_byok_credential");
    expect(credentialBody.data.api_key).toBe("uwork-runtime-gateway-token");
    expect(credentialBody.data.base_url).toBe("http://127.0.0.1:8080/api/v1/model-gateway/byok/v1");
    expect(calls[1]?.[0]).toBe("/v1/custom-models");
    expect(String(calls[1]?.[2])).not.toContain("sk-user");
    expect(calls[2]?.[0]).toBe("/v1/custom-models/m1/secret");
    expect(calls[2]?.[1]).toBe("PUT");
    expect(JSON.parse(String(calls[2]?.[2]))).toEqual({ api_key: "sk-user" });
    expect(readFileSync(path.join(mocks.root, "custom-model-keys", "account-a.enc"), "utf8")).toContain("sk-user");
  });

  it("删除模型后密钥文件不再含该模型", async () => {
    await invoke("customModels:create", {
      label: "我的模型", provider: "custom", protocol: "openai", base_url: "https://api.example.com/v1",
      upstream_model: "m-a", context_size: 128000, supports_thinking: false, api_key: "sk-user",
    });
    const removed = await invoke("customModels:remove", "m1");
    expect(removed.status).toBe(204);
    expect(readFileSync(path.join(mocks.root, "custom-model-keys", "account-a.enc"), "utf8")).toEqual("{}");
  });

  it("内核就绪时把全部密钥推送到内存", async () => {
    await invoke("customModels:create", {
      label: "我的模型", provider: "custom", protocol: "openai", base_url: "https://api.example.com/v1",
      upstream_model: "m-a", context_size: 128000, supports_thinking: false, api_key: "sk-user",
    });
    mocks.request.mockClear();
    expect(mocks.onReady).not.toBeNull();
    await mocks.onReady?.("account-a");
    expect(mocks.request.mock.calls.map(([path]) => path)).toEqual(["/v1/custom-models/m1/secret"]);
    expect(existsSync(path.join(mocks.root, "custom-model-keys", "account-a.enc"))).toBe(true);
  });
});
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/custom-models-ipc.test.ts`
Expected: FAIL，模块不存在。

- [ ] **Step 3: 实现**

`kernel.ts`：`KernelSupervisor` 类增加字段 `onReady: ((accountId: string | null) => Promise<void>) | null = null;`；启动流程里 `if (await this.healthy(port)) return port;` 改为 `if (await this.healthy(port)) { await this.onReady?.(accountId); return port; }`。

`custom-models-ipc.ts`：

```ts
/** 自定义模型 IPC：元数据经内核登记；密钥只经安全存储落盘并推送内核内存。 */

import { app, ipcMain, safeStorage } from "electron";
import {
  readCustomModelSecrets,
  writeCustomModelSecrets,
  type CustomModelSecrets,
} from "./custom-model-secrets";
import { activeAccountId, authedJsonDirect, currentBearerToken, supervisor } from "./auth";
import { GATEWAY_TOKEN_PLACEHOLDER } from "./gateway-credential";

const cloudOrigin = () => process.env.UWORK_SERVER_URL ?? "http://127.0.0.1:8080";
const secretsRoot = () => app.getPath("userData");

function credentialType(protocol: string): string {
  return protocol === "anthropic" ? "uwork_byok_anthropic_credential" : "uwork_byok_credential";
}

function credentialBaseUrl(protocol: string): string {
  return protocol === "anthropic"
    ? `${cloudOrigin()}/api/v1/model-gateway/byok/anthropic`
    : `${cloudOrigin()}/api/v1/model-gateway/byok/v1`;
}

async function kernelJson<T>(
  accountId: string, path: string, init: RequestInit = {},
): Promise<{ status: number; body: T }> {
  const token = await currentBearerToken();
  const response = await supervisor.request(path, {
    ...init,
    headers: {
      accept: "application/json",
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      "x-uwork-kernel-ticket": supervisor.ticket(accountId),
      ...(init.headers ?? {}),
    },
  });
  return { status: response.status, body: (await response.json()) as T };
}

const decrypt = async (value: Buffer) => (await safeStorage.decryptStringAsync(value)).result;
const encrypt = (value: string) => safeStorage.encryptStringAsync(value);

async function loadSecrets(accountId: string): Promise<CustomModelSecrets> {
  return readCustomModelSecrets(secretsRoot(), accountId, decrypt);
}

async function pushSecret(accountId: string, modelId: string, apiKey: string): Promise<boolean> {
  const pushed = await kernelJson(accountId, `/v1/custom-models/${encodeURIComponent(modelId)}/secret`, {
    method: "PUT", body: JSON.stringify({ api_key: apiKey }),
  });
  return pushed.status === 204;
}

async function pushAllSecrets(accountId: string | null): Promise<void> {
  if (accountId === null) return;
  for (const [modelId, apiKey] of Object.entries(await loadSecrets(accountId))) {
    await pushSecret(accountId, modelId, apiKey);
  }
}

export function registerCustomModelsIpc(): void {
  supervisor.onReady = pushAllSecrets;

  ipcMain.handle("customModels:list", async () => {
    const accountId = activeAccountId();
    if (accountId === null) return { status: 401, body: { custom_models: [] } };
    return kernelJson(accountId, "/v1/custom-models");
  });

  ipcMain.handle("customModels:providers", async () => {
    if (activeAccountId() === null) return { status: 401, body: { providers: [] } };
    return authedJsonDirect("/v1/me/byok/providers");
  });

  ipcMain.handle("customModels:probe", async (_e, input: { base_url: string; protocol: string; api_key: string }) => {
    if (activeAccountId() === null) return { status: 401, body: { detail: "未登录" } };
    return authedJsonDirect("/v1/me/byok/models", { method: "POST", body: input });
  });

  ipcMain.handle("customModels:create", async (_e, input: {
    label: string; provider: string; protocol: string; base_url: string; upstream_model: string;
    context_size: number; supports_thinking: boolean; api_key: string;
  }) => {
    const accountId = activeAccountId();
    if (accountId === null) return { status: 401, body: { detail: "未登录" } };
    const credential = await kernelJson<{ credential_id?: string }>(accountId, "/credential/", {
      method: "POST",
      body: JSON.stringify({
        data: {
          type: credentialType(input.protocol),
          api_key: GATEWAY_TOKEN_PLACEHOLDER,
          base_url: credentialBaseUrl(input.protocol),
          name: input.label,
        },
      }),
    });
    const credentialId = credential.body.credential_id;
    if ((credential.status !== 200 && credential.status !== 201) || typeof credentialId !== "string") {
      return { status: 502, body: { detail: `凭证实例创建失败（${credential.status}）` } };
    }
    const { api_key: apiKey, ...meta } = input;
    const stored = await kernelJson<Record<string, unknown>>(accountId, "/v1/custom-models", {
      method: "POST", body: JSON.stringify({ ...meta, credential_id: credentialId }),
    });
    if (stored.status !== 201) return stored;
    const modelId = String(stored.body.id);
    const secrets = await loadSecrets(accountId);
    secrets[modelId] = apiKey;
    await writeCustomModelSecrets(secretsRoot(), accountId, secrets, encrypt);
    const pushed = await pushSecret(accountId, modelId, apiKey);
    return pushed ? stored : { status: 503, body: { ...stored.body, secret_pushed: false } };
  });

  ipcMain.handle("customModels:update", async (_e, input: { id: string; patch: Record<string, unknown> }) => {
    const accountId = activeAccountId();
    if (accountId === null) return { status: 401, body: { detail: "未登录" } };
    return kernelJson(accountId, `/v1/custom-models/${encodeURIComponent(input.id)}`, {
      method: "PATCH", body: JSON.stringify(input.patch),
    });
  });

  ipcMain.handle("customModels:remove", async (_e, id: string) => {
    const accountId = activeAccountId();
    if (accountId === null) return { status: 401, body: { detail: "未登录" } };
    const removed = await kernelJson(accountId, `/v1/custom-models/${encodeURIComponent(id)}`, {
      method: "DELETE",
    });
    if (removed.status !== 204) return removed;
    const secrets = await loadSecrets(accountId);
    delete secrets[id];
    await writeCustomModelSecrets(secretsRoot(), accountId, secrets, encrypt);
    return removed;
  });
}
```

密钥根目录取 Electron userData（凭证红线：凭证不进 UWork 数据根）；若 `auth.ts` 中网关令牌加密用的根路径取法不同，改成与之同源。

`preload/index.ts` 的 `settings` 之后增加：

```ts
  customModels: {
    list: () => ipcRenderer.invoke("customModels:list"),
    providers: () => ipcRenderer.invoke("customModels:providers"),
    probe: (input: { base_url: string; protocol: string; api_key: string }) =>
      ipcRenderer.invoke("customModels:probe", input),
    create: (input: import("../renderer/src/api").CustomModelCreateInput) =>
      ipcRenderer.invoke("customModels:create", input),
    update: (input: { id: string; patch: Record<string, unknown> }) =>
      ipcRenderer.invoke("customModels:update", input),
    remove: (id: string) => ipcRenderer.invoke("customModels:remove", id),
  },
```

preload 不能反向导入渲染层模块：`CustomModelCreateInput` 的类型在 preload 内按上面「渲染层类型」原样声明一份，或放到 preload 与渲染层都能引用的共享类型文件——按仓库既有做法（`preload/index.ts` 里其它方法的参数类型写法）处理。`api.ts` 的 `declare global { interface Window { uwork: {...} } }` 同步补 `customModels` 六个方法的类型。

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/main uwork-client/frontend/src/preload/index.ts uwork-client/frontend/src/renderer/src/api.ts
git commit -m "feat(client): 自定义模型 IPC 与内核就绪密钥推送"
```

### Task 16: 会话模型配置支持自定义模型

**Files:**
- Modify: `uwork-client/frontend/src/main/chat.ts:187-211,287-305`
- Test: `uwork-client/frontend/src/main/__tests__/chat-custom-model.test.ts`

- [ ] **Step 1: 写失败测试**

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  request: vi.fn(),
}));

vi.mock("electron", () => ({
  ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => unknown) => mocks.handlers.set(channel, handler) },
  BrowserWindow: { fromId: () => null },
}));
vi.mock("../auth", () => ({
  activeAccountId: () => "account-a",
  kernelTicketJson: (_url: string, body?: unknown) => body,
  supervisor: { request: mocks.request, ticket: () => "ticket" },
}));
vi.mock("../gateway-credential", () => ({ ensureGatewayCredential: vi.fn().mockResolvedValue("cred-a") }));

import { registerChatIpc } from "../chat";

function response(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function invoke(channel: string, input?: unknown): Promise<Record<string, unknown>> {
  const handler = mocks.handlers.get(channel);
  if (handler === undefined) throw new Error(`未注册 ${channel}`);
  return Promise.resolve(handler({}, input) as Record<string, unknown>);
}

describe("chat custom model config", () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.request.mockReset();
    mocks.request.mockImplementation(async (path: string) => {
      if (path === "/v1/custom-models") {
        return response(200, { custom_models: [{
          model_id: "custom:m1", id: "m1", label: "我的模型", provider: "custom", protocol: "openai",
          base_url: "https://api.example.com/v1", upstream_model: "up-m", context_size: 128000,
          supports_thinking: false, enabled: true, credential_id: "cred-9", credential_type: "uwork_byok_credential",
        }] });
      }
      return response(404, {});
    });
    registerChatIpc(() => null);
  });

  it("自定义模型按凭证类型、凭证实例与上游模型名组装配置", async () => {
    const result = await invoke("chat:modelConfig", "custom:m1");
    expect(result.status).toBe(200);
    expect(result.body).toEqual({
      config: { type: "uwork_byok_credential", credential_id: "cred-9", model: "up-m", parameters: {} },
    });
    expect(mocks.request).not.toHaveBeenCalledWith("/credential/", expect.anything());
  });

  it("不存在的自定义模型返回 503 且不回落平台凭证", async () => {
    const result = await invoke("chat:modelConfig", "custom:none");
    expect(result.status).toBe(503);
  });
});
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/chat-custom-model.test.ts`
Expected: FAIL，第一个用例得到平台凭证配置。

- [ ] **Step 3: 实现**

`chat.ts` 的 `gatewayConfig` 之前加：

```ts
const CUSTOM_MODEL_PREFIX = "custom:";

async function customModelById(
  bareId: string, kernelFetch: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<Record<string, unknown>> {
  const listed = await readJson(await kernelFetch("/v1/custom-models"));
  const row = (Array.isArray(listed.custom_models) ? listed.custom_models : [])
    .find((item) => (item as { id?: string }).id === bareId) as Record<string, unknown> | undefined;
  if (row === undefined) throw new Error(`自定义模型不存在：${bareId}`);
  return row;
}

async function customModelConfig(
  modelId: string, kernelFetch: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<Record<string, unknown>> {
  const row = await customModelById(modelId.slice(CUSTOM_MODEL_PREFIX.length), kernelFetch);
  return {
    type: row.credential_type,
    credential_id: row.credential_id,
    model: row.upstream_model,
    parameters: {},
  };
}
```

`gatewayConfig` 首行加 `if (modelId.startsWith(CUSTOM_MODEL_PREFIX)) return customModelConfig(modelId, kernelFetch);`。

`credential_type` 由内核 `/v1/custom-models` 的 `_view` 输出（T9），此处直接取用。

`chat:history` 里 `body.model_id = config.model` 改为：配置的 `credential_id` 命中某个自定义模型时写 `custom:<id>`，否则维持 `config.model`：

```ts
        if (typeof config?.model === "string") {
          const custom = await customModelByCredential(config.credential_id, kernelFetch);
          body.model_id = custom === null ? config.model : `custom:${custom.id}`;
        }
```

```ts
async function customModelByCredential(
  credentialId: unknown, kernelFetch: (path: string, init?: RequestInit) => Promise<Response>,
): Promise<Record<string, unknown> | null> {
  if (typeof credentialId !== "string") return null;
  const listed = await readJson(await kernelFetch("/v1/custom-models"));
  return (Array.isArray(listed.custom_models) ? listed.custom_models : [])
    .find((item) => (item as { credential_id?: string }).credential_id === credentialId) as
    | Record<string, unknown>
    | undefined ?? null;
}
```

- [ ] **Step 4: 确认通过**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/main/__tests__/chat-custom-model.test.ts src/main/__tests__/chat-send.test.ts src/main/__tests__/chat-sidebar.test.ts`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/main/chat.ts uwork-client/frontend/src/main/__tests__/chat-custom-model.test.ts
git commit -m "feat(client): 会话模型配置支持自定义模型"
```

### Task 17: 渲染层类型、查询与空间策略

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/api.ts:288-310`
- Create: `uwork-client/frontend/src/renderer/src/queries/customModels.ts`
- Modify: `uwork-client/frontend/src/renderer/src/components/ModelPicker.tsx:24-33`
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/ModelPicker.test.tsx`（追加一个用例）

**Interfaces:**
- Produces: `ModelRow` 新增可选字段 `source?: "platform" | "custom"`、`credential_id?: string`、`credential_type?: string`、`upstream_model?: string`；`useCustomModels() → UseQueryResult<CustomModelRow[]>`；`useByokProviders() → UseQueryResult<ByokProvider[]>`；`applySpaceModelPolicy` 对组织空间把 `source === "custom"` 的模型置为不可用（`unavailable_reason = "组织空间不可用自定义模型"`）。

- [ ] **Step 1: 写失败测试**

```tsx
it("组织空间下自定义模型不可用，个人空间照常", () => {
  const custom: ModelRow = { ...model("custom:m1"), source: "custom", label: "我的模型" };
  const org = { id: "sp", name: "组织", owner_type: "organization", owner_id: "o1", allowed_model_ids: null };
  expect(applySpaceModelPolicy([custom], org)[0]).toMatchObject({
    is_available: false, unavailable_reason: "组织空间不可用自定义模型",
  });
  expect(applySpaceModelPolicy([custom], { id: "sp", name: "个人", owner_type: "account" })[0].is_available).toBe(true);
});
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/ModelPicker.test.tsx`
Expected: FAIL，组织空间下仍可用。

- [ ] **Step 3: 实现**

`api.ts` 的 `ModelRow` 末尾追加：

```ts
  source?: "platform" | "custom";
  credential_id?: string;
  credential_type?: string;
  upstream_model?: string;
```

`queries/customModels.ts`：

```ts
import { useQuery } from "@tanstack/react-query";
import { useAuthStore } from "../authStore";
import type { ByokProvider, CustomModelRow } from "../api";
import { accountKey } from "./keys";

export function useCustomModels() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "custom-models"),
    queryFn: async (): Promise<CustomModelRow[]> =>
      (await window.uwork.customModels.list())?.body.custom_models ?? [],
  });
}

export function useByokProviders() {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  return useQuery({
    queryKey: accountKey(accountId, "byok-providers"),
    queryFn: async (): Promise<ByokProvider[]> =>
      (await window.uwork.customModels.providers())?.body.providers ?? [],
  });
}
```

`ModelPicker.tsx` 的 `applySpaceModelPolicy` 改为：

```ts
export function applySpaceModelPolicy(
  models: ModelRow[],
  space?: ModelPolicySpace,
): ModelRow[] {
  const inOrganization = space?.owner_type === "organization";
  return models.map((model) => {
    if (inOrganization && model.source === "custom") {
      return { ...model, is_available: false, unavailable_reason: "组织空间不可用自定义模型" };
    }
    if (!inOrganization || space?.allowed_model_ids == null) return model;
    const allowed = new Set(space.allowed_model_ids);
    return allowed.has(model.model_id) || !model.is_available
      ? model
      : { ...model, is_available: false, unavailable_reason: "组织未授权" };
  });
}
```

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/api.ts uwork-client/frontend/src/renderer/src/queries/customModels.ts uwork-client/frontend/src/renderer/src/components/ModelPicker.tsx uwork-client/frontend/src/renderer/src/components/__tests__/ModelPicker.test.tsx
git commit -m "feat(client): 自定义模型类型、查询与空间策略"
```

### Task 18: 设置 → 模型页

**Files:**
- Create: `uwork-client/frontend/src/renderer/src/pages/settings/ModelsPage.tsx`
- Create: `uwork-client/frontend/src/renderer/src/components/models/CustomModelList.tsx`、`components/models/CustomModelDialog.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/pages/Settings.tsx:1-35`
- Test: `uwork-client/frontend/src/renderer/src/pages/__tests__/Settings.test.tsx`（改写模型段用例）

**Interfaces:**
- Consumes: `useModelCatalog`、`useCustomModels`、`useByokProviders`（T17）；`window.uwork.customModels.update/remove`（T15）。
- Produces: `ModelsPage` 的 props：`addOpen: boolean`、`manageOpen: boolean`、`onDialogChange: (next: null | "add" | "manage") => void`；`Settings` 在模型页头渲染「模型管理」与「+ 添加模型」两个按钮。

- [ ] **Step 1: 写失败测试**

`Settings.test.tsx` 增加（夹具照该文件既有用例，`window.uwork` 用 `vi.stubGlobal` 注入）：

```tsx
it("模型页分默认与自定义两段，页头有模型管理与添加模型", async () => {
  stubGlobal("window", { ...window, uwork: windowUwork({
    models: async () => ({ overlay_available: true, models: [platformModel("p1")] }),
    customModels: {
      list: async () => ({ status: 200, body: { custom_models: [{ ...customModel("m1"), enabled: true }] } }),
      providers: async () => ({ status: 200, body: { providers: [] } }),
      update: async () => ({ status: 200, body: {} }),
      remove: async () => ({ status: 204, body: {} }),
    },
  }) });
  renderSettings("models");
  expect(await screen.findByText("p1")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "模型管理" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "+ 添加模型" })).toBeInTheDocument();
  await userEvent.click(screen.getByRole("radio", { name: "自定义" }));
  expect(await screen.findByText("我的模型")).toBeInTheDocument();
  expect(screen.getByText("不消耗积分")).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "启用 我的模型" })).toBeChecked();
});
```

`windowUwork`、`platformModel`、`customModel` 为该测试文件内的辅助函数（`customModel("m1")` 返回 `label: "我的模型"` 的 `CustomModelRow`）。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/pages/__tests__/Settings.test.tsx`
Expected: FAIL，找不到「模型管理」按钮。

- [ ] **Step 3: 实现**

`CustomModelList.tsx`：

```tsx
import { ApiOutlined, EllipsisOutlined, PlusOutlined } from "@ant-design/icons";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Dropdown, Empty, Switch, Tag, Typography, message } from "antd";
import { useState } from "react";
import type { CustomModelRow } from "../../api";
import { useAuthStore } from "../../authStore";
import { useCustomModels, useByokProviders } from "../../queries/customModels";
import { accountKey } from "../../queries/keys";
import { CustomModelDialog } from "./CustomModelDialog";
import { QueryState } from "../QueryState";

const PROTOCOL_LABEL: Record<string, string> = { openai: "OpenAI 兼容", anthropic: "Anthropic" };

export function hostOf(baseUrl: string): string {
  try { return new URL(baseUrl).host; } catch { return baseUrl; }
}

export function CustomModelList({ onAdd }: { onAdd: () => void }) {
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const customModels = useCustomModels();
  const providers = useByokProviders();
  const [editing, setEditing] = useState<CustomModelRow | null>(null);
  const invalidate = () => void queryClient.invalidateQueries({ queryKey: accountKey(accountId, "custom-models") });
  const setEnabled = useMutation({
    mutationFn: (input: { id: string; enabled: boolean }) =>
      window.uwork.customModels.update({ id: input.id, patch: { enabled: input.enabled } }),
    onSuccess: invalidate,
  });
  const remove = useMutation({
    mutationFn: (id: string) => window.uwork.customModels.remove(id),
    onSuccess: (result) => {
      if (result.status === 204) { message.success("已删除自定义模型"); invalidate(); }
      else message.error("删除失败，请重试");
    },
  });
  const providerLabel = (id: string) => providers.data?.find((item) => item.provider === id)?.label ?? id;
  return (
    <QueryState query={customModels} empty={() => (customModels.data ?? []).length === 0}>{() => (
      <>
        <div className="uw-model-list" role="list">
          {(customModels.data ?? []).map((row) => (
            <div key={row.id} role="listitem" className="uw-model-row">
              <span className="uw-model-row-icon" aria-hidden="true"><ApiOutlined /></span>
              <div className="uw-model-row-main">
                <span className="uw-model-row-name">{row.label}</span>
                <Typography.Text type="secondary">
                  {providerLabel(row.provider)} · {PROTOCOL_LABEL[row.protocol] ?? row.protocol} · {hostOf(row.base_url)}
                </Typography.Text>
              </div>
              <Tag borderless={false}>不消耗积分</Tag>
              <Switch size="small" aria-label={`启用 ${row.label}`} checked={row.enabled} loading={setEnabled.isPending}
                onChange={(enabled) => setEnabled.mutate({ id: row.id, enabled })} />
              <Dropdown trigger={["click"]} menu={{ items: [
                { key: "edit", label: "编辑", onClick: () => setEditing(row) },
                { key: "remove", label: "删除", danger: true, onClick: () => remove.mutate(row.id) },
              ] }}>
                <Button size="small" type="text" icon={<EllipsisOutlined />} aria-label={`操作 ${row.label}`} />
              </Dropdown>
            </div>
          ))}
        </div>
        <CustomModelDialog open={editing !== null} row={editing} onClose={() => setEditing(null)} onSaved={invalidate} />
      </>
    )}</QueryState>
  );
}
```

空态由 `QueryState` 的 `empty` 渲染：`<Empty description="还没有自定义模型"><Button type="primary" icon={<PlusOutlined />} onClick={onAdd}>添加模型</Button></Empty>`（`QueryState` 的 `empty` 入参形态照 `InstalledCapabilitiesPanel` 的用法；若其不支持渲染节点，则在列表为空时直接渲染该 `Empty`）。

`CustomModelDialog.tsx`（编辑：显示名称、上下文窗口、支持思考；不提供改密钥与地址）：

```tsx
export function CustomModelDialog({ open, row, onClose, onSaved }: {
  open: boolean; row: CustomModelRow | null; onClose: () => void; onSaved: () => void;
}) {
  const [label, setLabel] = useState("");
  const [contextSize, setContextSize] = useState(128000);
  const [supportsThinking, setSupportsThinking] = useState(false);
  useEffect(() => {
    if (row !== null) { setLabel(row.label); setContextSize(row.context_size); setSupportsThinking(row.supports_thinking); }
  }, [row]);
  const save = async () => {
    if (row === null) return;
    const result = await window.uwork.customModels.update({ id: row.id, patch: {
      label: label.trim(), context_size: contextSize, supports_thinking: supportsThinking } });
    if (result.status === 200) { message.success("已保存"); onSaved(); onClose(); }
    else message.error("保存失败，请重试");
  };
  return (
    <Modal open={open} title="编辑自定义模型" okText="保存" cancelText="取消" onOk={() => void save()}
      okButtonProps={{ disabled: label.trim() === "" }} onCancel={onClose}>
      <Form layout="vertical">
        <Form.Item label="显示名称"><Input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} /></Form.Item>
        <Form.Item label="上下文窗口（tokens）"><InputNumber value={contextSize} min={1024} step={1024} onChange={(v) => setContextSize(Number(v ?? 128000))} /></Form.Item>
        <Form.Item label="支持思考"><Switch checked={supportsThinking} onChange={setSupportsThinking} /></Form.Item>
      </Form>
    </Modal>
  );
}
```

`ModelsPage.tsx`：

```tsx
import { useState } from "react";
import { Segmented } from "antd";
import { useModelCatalog } from "../../queries/settings";
import { ModelRatioHover } from "../../components/ModelRatioHover";
import { QueryState } from "../../components/QueryState";
import { AddCustomModelModal } from "../../components/models/AddCustomModelModal";
import { CustomModelList } from "../../components/models/CustomModelList";
import { ModelManagementModal } from "../../components/models/ModelManagementModal";

export function ModelsPage({ addOpen, manageOpen, onDialogChange }: {
  addOpen: boolean; manageOpen: boolean; onDialogChange: (next: null | "add" | "manage") => void;
}) {
  const catalog = useModelCatalog();
  const [tab, setTab] = useState<"platform" | "custom">("platform");
  return (
    <>
      <Segmented value={tab} aria-label="模型来源" onChange={(next) => setTab(next as "platform" | "custom")}
        options={[{ label: "默认", value: "platform" }, { label: "自定义", value: "custom" }]} />
      {tab === "platform" ? (
        <QueryState query={catalog}>{() => (
          <div className="uw-model-list" role="list">
            {(catalog.data?.models ?? []).filter((row) => row.source !== "custom").map((row) => (
              <div key={row.model_id} role="listitem" className="uw-model-row">
                <div className="uw-model-row-main">
                  <span className="uw-model-row-name">{row.label || row.model_id}</span>
                  {!row.is_available && <Typography.Text type="secondary">不可用：{row.unavailable_reason ?? "原因未知"}</Typography.Text>}
                </div>
                <ModelRatioHover modelId={row.model_id} />
              </div>
            ))}
          </div>
        )}</QueryState>
      ) : (
        <CustomModelList onAdd={() => onDialogChange("add")} />
      )}
      <AddCustomModelModal open={addOpen} onClose={() => onDialogChange(null)} />
      <ModelManagementModal open={manageOpen} onClose={() => onDialogChange(null)} />
    </>
  );
}
```

`AddCustomModelModal` 与 `ModelManagementModal` 分别在 T19、T21 创建；本任务先放两个最小占位组件文件（只导出接收 `open/onClose` 的空 `Modal`），由后续任务替换为完整实现。

`Settings.tsx`：`section === "models"` 时页头右侧渲染两个按钮并把对话框状态下发：

```tsx
  const [modelDialog, setModelDialog] = useState<null | "add" | "manage">(null);
  ...
        <div className="uw-page-head">
          <div>
            <h1 className="uw-page-title">{current.label}</h1>
            <p className="uw-page-sub">{current.description}</p>
          </div>
          {section === "models" && (
            <div className="uw-page-head-actions">
              <Button onClick={() => setModelDialog("manage")}>模型管理</Button>
              <Button type="primary" onClick={() => setModelDialog("add")}>+ 添加模型</Button>
            </div>
          )}
        </div>
        {section === "models" && (
          <ModelsPage addOpen={modelDialog === "add"} manageOpen={modelDialog === "manage"} onDialogChange={setModelDialog} />
        )}
```

`SettingsNav.tsx` 里模型页的描述改为「平台模型与自定义模型；偏好在模型管理里调整」。

`settings.css` 追加单列模型行样式（「我的能力」「专家」「归档」页复用同一组类）：

```css
.uw-model-list {
  display: flex;
  flex-direction: column;
  margin-top: 12px;
  border: 1px solid var(--uw-border-subtle);
  border-radius: var(--uw-radius-md);
  background: var(--uw-bg-container);
  box-shadow: var(--uw-shadow-xs);
}
.uw-model-row {
  display: flex;
  align-items: center;
  gap: 12px;
  min-height: 48px;
  padding: 8px 12px;
}
.uw-model-row + .uw-model-row {
  border-top: 1px solid var(--uw-border-divider);
}
.uw-model-row-icon {
  width: 16px;
  display: inline-flex;
  justify-content: center;
  color: var(--uw-text-secondary);
  font-size: var(--uw-text-md);
}
.uw-model-row-main {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.uw-model-row-name {
  font-size: var(--uw-text-sm);
  color: var(--uw-text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.uw-page-head-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}
```

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/pages uwork-client/frontend/src/renderer/src/components/models
git commit -m "feat(client): 设置模型页分默认与自定义两段"
```

### Task 19: 添加自定义模型弹窗

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/models/AddCustomModelModal.tsx`（替换占位）
- Test: `uwork-client/frontend/src/renderer/src/components/models/__tests__/AddCustomModelModal.test.tsx`

**Interfaces:**
- Consumes: `useByokProviders`、`useCustomModels`（T17）；`window.uwork.customModels.probe/create`（T15）。
- Produces: `AddCustomModelModal({ open, onClose })`；提交成功后失效 `custom-models` 与 `model-catalog` 两个查询键。

- [ ] **Step 1: 写失败测试**

```tsx
it("选预设、连接、选模型后按预设地址创建且密钥只进创建载荷", async () => {
  const create = vi.fn(async () => ({ status: 201, body: { model_id: "custom:m2", id: "m2" } }));
  stubCustomModels({
    providers: async () => ({ status: 200, body: { providers: [{
      provider: "deepseek", label: "DeepSeek", protocol: "openai",
      base_url: "https://api.deepseek.com", key_url: "https://platform.deepseek.com/api_keys" }] } }),
    list: async () => ({ status: 200, body: { custom_models: [{ ...customModel("m1"), upstream_model: "already" }] } }),
    probe: async () => ({ status: 200, body: { models: [{ id: "already" }, { id: "deepseek-chat" }] } }),
    create,
  });
  renderModal();
  await userEvent.click(screen.getByLabelText("供应商"));
  await userEvent.click(await screen.findByText("DeepSeek"));
  await userEvent.type(screen.getByLabelText("API Key"), "sk-user");
  await userEvent.click(screen.getByRole("button", { name: "连接" }));
  expect(await screen.findByText("已添加")).toBeInTheDocument();
  await userEvent.click(screen.getByText("deepseek-chat"));
  await userEvent.click(screen.getByRole("button", { name: "校验并添加模型" }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  expect(create).toHaveBeenCalledWith(expect.objectContaining({
    provider: "deepseek", protocol: "openai", base_url: "https://api.deepseek.com",
    upstream_model: "deepseek-chat", api_key: "sk-user", context_size: 128000, supports_thinking: false,
  }));
});

it("连接失败时禁止添加并显示原因", async () => {
  stubCustomModels({ probe: async () => ({ status: 502, body: { detail: "上游模型列表返回 HTTP 401" } }) });
  renderModal();
  await userEvent.type(screen.getByLabelText("API Key"), "sk-bad");
  await userEvent.click(screen.getByRole("button", { name: "连接" }));
  expect(await screen.findByText("上游模型列表返回 HTTP 401")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "校验并添加模型" })).toBeDisabled();
});
```

`stubCustomModels`、`customModel`、`renderModal` 为该测试文件的辅助函数（`renderModal` 渲染 `<AddCustomModelModal open onClose={() => {}} />` 并包 `QueryClientProvider`）。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/models/__tests__/AddCustomModelModal.test.tsx`
Expected: FAIL，找不到「供应商」控件。

- [ ] **Step 3: 实现**

```tsx
import { LinkOutlined } from "@ant-design/icons";
import { useQueryClient } from "@tanstack/react-query";
import { Alert, Button, Collapse, Form, Input, InputNumber, Modal, Select, Space, Switch, Tag, Typography, message } from "antd";
import { useMemo, useState } from "react";
import { useAuthStore } from "../../authStore";
import { useByokProviders, useCustomModels } from "../../queries/customModels";
import { accountKey } from "../../queries/keys";

const CUSTOM_OPTIONS = [
  { value: "custom:openai", label: "自定义 · OpenAI 兼容", protocol: "openai", base_url: "" },
  { value: "custom:anthropic", label: "自定义 · Anthropic 兼容", protocol: "anthropic", base_url: "" },
];

export function AddCustomModelModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const queryClient = useQueryClient();
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const providers = useByokProviders();
  const customModels = useCustomModels();
  const [provider, setProvider] = useState<string>("");
  const [protocol, setProtocol] = useState<"openai" | "anthropic">("openai");
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [modelOptions, setModelOptions] = useState<string[]>([]);
  const [probeState, setProbeState] = useState<{ status: "idle" | "pending" | "ok" | "error"; detail?: string }>({ status: "idle" });
  const [selected, setSelected] = useState<string[]>([]);
  const [manual, setManual] = useState("");
  const [advanced] = useState({ label: "", context_size: 128000, supports_thinking: false });
  const [submitting, setSubmitting] = useState(false);

  const added = useMemo(() => new Set((customModels.data ?? []).map((row) => `${row.base_url}|${row.upstream_model}`)), [customModels.data]);
  const preset = providers.data?.find((item) => item.provider === provider);
  const custom = CUSTOM_OPTIONS.find((item) => item.value === provider);
  const effectiveProtocol = preset?.protocol ?? custom?.protocol ?? protocol;
  const effectiveBaseUrl = preset?.base_url ?? baseUrl;

  const chooseProvider = (value: string) => {
    setProvider(value);
    setModelOptions([]); setSelected([]); setProbeState({ status: "idle" }); setApiKey("");
    const presetHit = providers.data?.find((item) => item.provider === value);
    setProtocol(presetHit?.protocol ?? CUSTOM_OPTIONS.find((item) => item.value === value)?.protocol ?? "openai");
    setBaseUrl(presetHit?.base_url ?? "");
  };

  const connect = async () => {
    setProbeState({ status: "pending" });
    const result = await window.uwork.customModels.probe({ base_url: effectiveBaseUrl, protocol: effectiveProtocol, api_key: apiKey });
    if (result.status === 200) {
      setModelOptions((result.body.models ?? []).map((item) => item.id));
      setProbeState({ status: "ok" });
    } else {
      setProbeState({ status: "error", detail: typeof result.body.detail === "string" ? result.body.detail : "连接失败" });
    }
  };

  const canSubmit = probeState.status === "ok" && selected.length > 0 && effectiveBaseUrl.trim() !== "";
  const submit = async () => {
    setSubmitting(true);
    const failures: string[] = [];
    for (const name of selected) {
      const result = await window.uwork.customModels.create({
        label: advanced.label.trim() === "" || selected.length > 1 ? name : advanced.label.trim(),
        provider: preset?.provider ?? "custom", protocol: effectiveProtocol, base_url: effectiveBaseUrl.trim(),
        upstream_model: name, context_size: advanced.context_size, supports_thinking: advanced.supports_thinking,
        api_key: apiKey,
      });
      if (result.status !== 201) failures.push(`${name}：${String(result.body.detail ?? result.status)}`);
    }
    setSubmitting(false);
    void queryClient.invalidateQueries({ queryKey: accountKey(accountId, "custom-models") });
    void queryClient.invalidateQueries({ queryKey: accountKey(accountId, "model-catalog") });
    if (failures.length === 0) { message.success(`已添加 ${selected.length} 个模型`); onClose(); }
    else message.error(failures.join("；"));
  };

  return (
    <Modal open={open} title="添加模型" okText="校验并添加模型" cancelText="取消"
      okButtonProps={{ disabled: !canSubmit, loading: submitting }} onOk={() => void submit()} onCancel={onClose}>
      <Form layout="vertical">
        <Form.Item label="供应商">
          <Select aria-label="供应商" value={provider || undefined} onChange={chooseProvider} placeholder="选择供应商"
            options={[
              { label: "预设", options: (providers.data ?? []).map((item) => ({ value: item.provider, label: item.label })) },
              { label: "自定义", options: CUSTOM_OPTIONS.map((item) => ({ value: item.value, label: item.label })) },
            ]} />
        </Form.Item>
        {custom !== undefined && (
          <Form.Item label="协议">
            <Select aria-label="协议" value={protocol} onChange={setProtocol}
              options={[{ value: "openai", label: "OpenAI 兼容" }, { value: "anthropic", label: "Anthropic 兼容" }]} />
          </Form.Item>
        )}
        {preset === undefined && (
          <Form.Item label="API 地址" required>
            <Input aria-label="API 地址" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com/v1" />
          </Form.Item>
        )}
        <Form.Item label={<span>API Key{preset?.key_url && <Typography.Link href={preset.key_url} target="_blank" rel="noreferrer"> 获取 API Key <LinkOutlined /></Typography.Link>}</span>} required>
          <Input.Password aria-label="API Key" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="请输入 API Key" />
          <Button className="uw-byok-connect" onClick={() => void connect()} loading={probeState.status === "pending"}>连接</Button>
        </Form.Item>
        {probeState.status === "error" && <Alert type="error" showIcon title={probeState.detail} />}
        <Form.Item label="模型" required>
          <Select mode="multiple" aria-label="模型" value={selected} onChange={setSelected} placeholder="选择模型"
            options={modelOptions.map((id) => ({
              value: id, label: added.has(`${effectiveBaseUrl}|${id}`) ? <>{id}<Tag borderless={false}>已添加</Tag></> : id,
              disabled: added.has(`${effectiveBaseUrl}|${id}`),
            }))} />
          <Space><Input aria-label="手填模型名" value={manual} onChange={(e) => setManual(e.target.value)} placeholder="列表里没有？手填模型名" />
            <Button onClick={() => { if (manual.trim() !== "" && !modelOptions.includes(manual.trim())) { setModelOptions([...modelOptions, manual.trim()]); setSelected([...selected, manual.trim()]); setManual(""); } }}>添加到列表</Button></Space>
        </Form.Item>
        <Collapse size="small" items={[{ key: "advanced", label: "高级设置", children: (
          <>
            <Form.Item label="显示名称"><Input value={advanced.label} maxLength={60} onChange={(e) => setAdvanced({ ...advanced, label: e.target.value })} placeholder="默认使用模型名" /></Form.Item>
            <Form.Item label="上下文窗口（tokens）"><InputNumber value={advanced.context_size} min={1024} step={1024} onChange={(v) => setAdvanced({ ...advanced, context_size: Number(v ?? 128000) })} /></Form.Item>
            <Form.Item label="支持思考"><Switch checked={advanced.supports_thinking} onChange={(v) => setAdvanced({ ...advanced, supports_thinking: v })} /></Form.Item>
          </>
        ) }]} />
      </Form>
    </Modal>
  );
}
```

样式：`.uw-byok-connect` 为表单项内的行内次按钮（`margin-top: 8px`），放进 `settings.css`。

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/components/models uwork-client/frontend/src/renderer/src/pages/settings.css
git commit -m "feat(client): 添加自定义模型弹窗"
```

### Task 20: 模型选择器面板

**Files:**
- Modify: `uwork-client/frontend/src/renderer/src/components/ModelPicker.tsx:64-111`
- Modify: `uwork-client/frontend/src/renderer/src/components/ChatComposer.tsx:12-33,79-101`
- Modify: `uwork-client/frontend/src/renderer/src/components/chat-composer.css`（追加触发器与面板样式）
- Modify: `uwork-client/frontend/src/renderer/src/pages/Chat.tsx:192-227`（传 `policySpace` 与 `onManage`，渲染 `ModelManagementModal`）
- Test: `uwork-client/frontend/src/renderer/src/components/__tests__/ModelPicker.test.tsx`（改写前三个用例）

**Interfaces:**
- Consumes: `applySpaceModelPolicy`（T17）；`ModelManagementModal`（T21，`Chat.tsx` 接线；本任务的面板只通过 `onManage` 回调上抛）。
- Produces: `ModelPickerProps` 新增 `space?: ModelPolicySpace`、`onManage?: () => void`；`splitModels(models, space) → { platform: ModelRow[]; custom: ModelRow[] }`；`ChatComposerProps` 新增 `policySpace?: ComposerSpace`、`onManageModels?: () => void`。

- [ ] **Step 1: 写失败测试**

把 `ModelPicker.test.tsx` 的 `wrapper` 改为同时包 `MemoryRouter`，前三个用例改为：

```tsx
const custom = (id: string): ModelRow => ({ ...model(id), source: "custom", label: "我的模型" });

it("默认页列平台模型，自定义页列启用的自定义模型并标免积分", async () => {
  const change = vi.fn();
  wrapper(<ModelPicker models={[model("p1"), custom("custom:m1"), model("m-b", false)]} value="p1" onChange={change} />);
  await userEvent.click(screen.getByRole("button", { name: "模型" }));
  expect(screen.getByRole("option", { name: "p1" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: /我的模型/ })).toBeNull();
  await userEvent.click(screen.getByRole("radio", { name: "自定义" }));
  const option = screen.getByRole("option", { name: /我的模型/ });
  expect(option).toHaveTextContent("不消耗积分");
  await userEvent.click(option);
  expect(change).toHaveBeenCalledWith("custom:m1");
  expect(screen.queryByText("m-b")).toBeNull();
});

it("组织空间不显示自定义页", async () => {
  wrapper(<ModelPicker models={[custom("custom:m1")]} value={null} onChange={vi.fn()}
    space={{ id: "sp", name: "组织", owner_type: "organization", owner_id: "o1", allowed_model_ids: null }} />);
  await userEvent.click(screen.getByRole("button", { name: "模型" }));
  expect(screen.queryByRole("radio", { name: "自定义" })).toBeNull();
});

it("点击模型管理回调上层", async () => {
  const manage = vi.fn();
  wrapper(<ModelPicker models={[model("p1")]} value="p1" onChange={vi.fn()} onManage={manage} />);
  await userEvent.click(screen.getByRole("button", { name: "模型" }));
  await userEvent.click(screen.getByRole("button", { name: "模型管理" }));
  expect(manage).toHaveBeenCalledTimes(1);
});
```

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/__tests__/ModelPicker.test.tsx`
Expected: FAIL，找不到 `option` 角色。

- [ ] **Step 3: 实现**

`ModelPicker.tsx` 的组件部分替换为（`applySpaceModelPolicy`、`resolveComposerModel`、`modelSwitchPresentation` 保留不动）：

```tsx
export interface ModelPickerProps {
  models: ModelRow[];
  value: string | null;
  onChange: (modelId: string) => void;
  disabled?: boolean;
  catalogUnavailable?: boolean;
  loading?: boolean;
  space?: ModelPolicySpace;
  onManage?: () => void;
}

type ModelTab = "platform" | "custom";

export function splitModels(models: ModelRow[], space?: ModelPolicySpace) {
  const usable = applySpaceModelPolicy(models, space).filter((model) => model.is_available);
  return {
    platform: usable.filter((model) => model.source !== "custom"),
    custom: usable.filter((model) => model.source === "custom"),
  };
}

export function ModelPicker({
  models, value, onChange, disabled, catalogUnavailable = false, loading = false, space, onManage,
}: ModelPickerProps) {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<ModelTab>(value?.startsWith("custom:") ? "custom" : "platform");
  const { platform, custom } = splitModels(models, space);
  const customAllowed = space?.owner_type !== "organization";
  if (loading) {
    return <Button size="small" disabled className="uw-model-trigger">模型加载中…</Button>;
  }
  if (catalogUnavailable) {
    return <Button size="small" disabled className="uw-model-trigger" title="模型目录暂不可达，请检查网络后重试">模型目录暂不可达</Button>;
  }
  if (platform.length === 0 && (custom.length === 0 || !customAllowed)) {
    return <Button size="small" disabled className="uw-model-trigger" title="平台尚未配置可用模型">暂无可用模型</Button>;
  }
  const rows = tab === "platform" ? platform : custom;
  const current = [...platform, ...custom].find((model) => model.model_id === value);
  const choose = (modelId: string) => { onChange(modelId); setOpen(false); };
  const content = (
    <div className="uw-model-panel" role="dialog" aria-label="选择模型">
      {customAllowed && (
        <Segmented block size="small" aria-label="模型来源" value={tab}
          onChange={(next) => setTab(next as ModelTab)}
          options={[{ label: "默认", value: "platform" }, { label: "自定义", value: "custom" }]} />
      )}
      <div className="uw-model-panel-list" role="listbox" aria-label="模型列表">
        {rows.map((model) => (
          <button key={model.model_id} type="button" role="option" aria-selected={model.model_id === value}
            className={`uw-model-option-row${model.model_id === value ? " is-selected" : ""}`}
            onClick={() => choose(model.model_id)}>
            <span className="uw-model-option-name">{model.label || model.model_id}</span>
            {model.source === "custom" && <Tag borderless={false}>不消耗积分</Tag>}
          </button>
        ))}
        {rows.length === 0 && (
          <div className="uw-model-panel-empty">{tab === "custom" ? "还没有自定义模型" : "暂无可用模型"}</div>
        )}
      </div>
      <div className="uw-model-panel-foot">
        {tab === "custom" && rows.length === 0 && (
          <Button size="small" type="link" onClick={() => { setOpen(false); navigate("/settings/models"); }}>去添加</Button>
        )}
        <Button size="small" type="text" className="uw-model-manage" icon={<SettingOutlined />}
          onClick={() => { setOpen(false); onManage?.(); }}>模型管理</Button>
      </div>
    </div>
  );
  return (
    <Popover open={open} onOpenChange={setOpen} trigger="click" placement="topRight"
      content={content} rootClassName="uw-model-popover">
      <Button size="small" type="text" className="uw-model-trigger" aria-label="模型" disabled={disabled}>
        {current?.label ?? value ?? "选择模型"}
        <DownOutlined className="uw-model-trigger-caret" />
      </Button>
    </Popover>
  );
}
```

导入：`useNavigate`（`react-router`）、`Popover`、`Segmented`、`Tag`（`antd`）、`DownOutlined`、`SettingOutlined`（`@ant-design/icons`）；移除不再使用的 `Select` 与 `ModelRatioHover` 导入。

`chat-composer.css` 追加：

```css
.uw-model-trigger {
  height: 28px;
  padding: 0 6px;
  color: var(--uw-text-secondary);
  font-size: var(--uw-text-sm);
}
.uw-model-trigger:hover {
  color: var(--uw-text-primary);
}
.uw-model-trigger-caret {
  margin-left: 4px;
  font-size: 10px;
  color: var(--uw-text-quaternary);
}
.uw-model-panel {
  width: 280px;
}
.uw-model-panel-list {
  margin-top: 8px;
  max-height: 320px;
  overflow-y: auto;
}
.uw-model-option-row {
  width: 100%;
  height: 32px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 0 10px;
  border: none;
  border-radius: var(--uw-radius-sm);
  background: transparent;
  color: var(--uw-text-nav);
  font-size: var(--uw-text-sm);
  text-align: left;
  cursor: pointer;
}
.uw-model-option-row:hover {
  background: var(--uw-nav-item-bg);
  color: var(--uw-text-primary);
}
.uw-model-option-row.is-selected {
  background: var(--uw-selected-bg);
  color: var(--uw-selected-fg);
}
.uw-model-option-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.uw-model-panel-empty {
  padding: 12px 10px;
  color: var(--uw-text-tertiary);
  font-size: var(--uw-text-sm);
}
.uw-model-panel-foot {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 4px;
  margin-top: 6px;
  padding-top: 6px;
  border-top: 1px solid var(--uw-border-divider);
}
```

`ChatComposer.tsx`：props 增加 `policySpace?: ComposerSpace`、`onManageModels?: () => void`，透传给 `ModelPicker`（`space={policySpace}`、`onManage={onManageModels}`）。`Chat.tsx`：把现有传给 `resolveComposerModel` 的空间对象作为 `policySpace` 传入 `ChatComposer`，新增 `const [modelManageOpen, setModelManageOpen] = useState(false)` 并渲染 `<ModelManagementModal open={modelManageOpen} onClose={() => setModelManageOpen(false)} />`。

- [ ] **Step 4: 确认通过**

Run: 同 Step 2
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/components uwork-client/frontend/src/renderer/src/pages/Chat.tsx
git commit -m "feat(client): 模型选择器分默认与自定义两页"
```

### Task 21: 模型管理弹窗

**Files:**
- Create: `uwork-client/frontend/src/renderer/src/components/models/PreferenceCells.tsx`
- Modify: `uwork-client/frontend/src/renderer/src/components/models/ModelManagementModal.tsx`（替换占位）
- Delete: `uwork-client/frontend/src/renderer/src/pages/settings/ModelsPreferencesPage.tsx`、`pages/__tests__/ModelPreferences.test.tsx`
- Test: `uwork-client/frontend/src/renderer/src/components/models/__tests__/ModelManagementModal.test.tsx`

**Interfaces:**
- Consumes: `useModelCatalog`、`useModelPreferences`、`useCustomModels`；`window.uwork.settings.savePreferences`；`ModelRow`、`OverrideEntry`。
- Produces: `ModelManagementModal({ open, onClose })`；`toModelRow(custom: CustomModelRow): ModelRow`（把自定义模型行映射为偏好表格行：`model_id = "custom:<id>"`、`slider_bounds = [Math.ceil(Math.max(0.3 × context_size, 8192)), Math.floor(0.9 × context_size)]`）。

- [ ] **Step 1: 写失败测试**

```tsx
it("无改动时保存禁用，改动后保存写入 custom 键并可恢复默认", async () => {
  stubGlobal("window", { ...window, uwork: windowUwork({
    models: async () => ({ overlay_available: true, models: [platformModel("p1", { supports_thinking: true, slider_bounds: [30000, 90000], context_size: 100000 })] }),
    customModels: { list: async () => ({ status: 200, body: { custom_models: [{ ...customModel("m1"), supports_thinking: true, context_size: 64000 }] } }) },
    preferences: async () => ({ status: 200, pref_version: 1, defaults: {}, overrides: {} }),
    savePreferences: async () => ({ status: 200, pref_version: 2, defaults: {}, overrides: {} }),
  }) });
  renderModal();
  expect(screen.getByRole("button", { name: "保存设置" })).toBeDisabled();
  expect(screen.queryByText("极速")).toBeNull();
  await userEvent.click(screen.getByRole("switch", { name: "thinking-p1" }));
  await userEvent.click(screen.getByRole("button", { name: "恢复默认" }));
  expect(screen.getByRole("button", { name: "保存设置" })).toBeDisabled();
  await userEvent.click(screen.getByRole("radio", { name: "自定义" }));
  await userEvent.click(screen.getByRole("switch", { name: "display-custom:m1" }));
  expect(screen.getByRole("button", { name: "保存设置" })).toBeEnabled();
});
```

`renderModal` 渲染 `<ModelManagementModal open onClose={() => {}} />` 并包 `QueryClientProvider`；`windowUwork`、`platformModel`、`customModel` 为该文件辅助函数。

- [ ] **Step 2: 确认失败**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/models/__tests__/ModelManagementModal.test.tsx`
Expected: FAIL，占位组件没有表格。

- [ ] **Step 3: 实现**

`PreferenceCells.tsx`：把 `ModelsPreferencesPage.tsx` 里「思考开关」「强度」「显示状态」「上下文窗口」四列的 `render` 函数体各抽成一个组件，签名统一为 `(row: ModelRow, value: OverrideEntry, onChange: (patch: OverrideEntry) => void)`：

```tsx
export function ThinkingCell({ row, value, onChange }: CellProps) { /* 原「思考开关」列 render 体 */ }
export function LevelCell({ row, value, onChange }: CellProps) { /* 原「强度」列 render 体 */ }
export function DisplayCell({ row, value, onChange }: CellProps) { /* 原「显示状态」列 render 体 */ }
export function WindowCell({ row, value, onChange }: CellProps) { /* 原「上下文窗口」列 render 体 */ }
```

```ts
interface CellProps {
  row: ModelRow;
  value: OverrideEntry;
  onChange: (patch: OverrideEntry) => void;
}
```

`ModelManagementModal.tsx`：

```tsx
import { Button, Modal, Segmented, Space, Table, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useMemo, useState } from "react";
import type { CustomModelRow, ModelRow, OverrideEntry } from "../../api";
import { useCustomModels } from "../../queries/customModels";
import { useModelCatalog, useModelPreferences } from "../../queries/settings";
import { DisplayCell, LevelCell, ThinkingCell, WindowCell } from "./PreferenceCells";

type ModelTab = "platform" | "custom";

const PROTOCOL_LABEL: Record<string, string> = { openai: "OpenAI 兼容", anthropic: "Anthropic" };

export function toModelRow(custom: CustomModelRow): ModelRow {
  return {
    model_id: custom.model_id, model_class: "", label: custom.label, status: "active",
    context_size: custom.context_size, output_size: null, supports_thinking: custom.supports_thinking,
    thinking_forced: false, budget_only: false, is_available: custom.enabled,
    unavailable_reason: custom.enabled ? null : "已停用", display_group: "自定义", sort_order: 0,
    default_level: "medium", default_window_ratio: 0.5, level_map: {}, thinking_ineffective_risk: false,
    price: null,
    slider_bounds: [Math.ceil(Math.max(0.3 * custom.context_size, 8192)), Math.floor(0.9 * custom.context_size)],
    level_labels: {}, has_official_card: false, source: "custom",
  };
}

export function ModelManagementModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const catalog = useModelCatalog();
  const preferences = useModelPreferences();
  const customModels = useCustomModels();
  const [tab, setTab] = useState<ModelTab>("platform");
  const [edits, setEdits] = useState<Record<string, OverrideEntry>>({});
  const [saving, setSaving] = useState(false);
  const prefs = preferences.data;
  const models = useMemo(() => tab === "platform"
    ? (catalog.data?.models ?? []).filter((row) => row.source !== "custom")
    : (customModels.data ?? []).filter((row) => row.enabled).map(toModelRow), [tab, catalog.data, customModels.data]);
  const valueOf = (row: ModelRow): OverrideEntry => ({ ...baseValue(row), ...(prefs?.overrides?.[row.model_id] ?? {}), ...(edits[row.model_id] ?? {}) });
  const dirty = (modelId: string) => edits[modelId] !== undefined || prefs?.overrides?.[modelId] !== undefined;
  const invalidRows = useMemo(() => models.filter((row) => {
    if (!row.is_available) return false;
    const value = valueOf(row);
    return Boolean(value.thinking && (!row.supports_thinking || (edits[row.model_id] !== undefined && (!value.level || value.level === "off"))));
  }), [models, edits, prefs]);
  const applyEdit = (modelId: string, patch: OverrideEntry) => setEdits((previous) => ({ ...previous, [modelId]: { ...(previous[modelId] ?? {}), ...patch } }));
  const resetModel = (modelId: string) => setEdits((previous) => { const next = { ...previous }; delete next[modelId]; return next; });
  const save = async () => {
    if (prefs === undefined) return;
    setSaving(true);
    try {
      const overrides: Record<string, OverrideEntry> = { ...(prefs.overrides ?? {}), ...edits };
      const result = await window.uwork.settings.savePreferences({ defaults: prefs.defaults, overrides });
      if (result.status !== 200) { message.error("保存失败，请稍后重试"); return; }
      setEdits({});
      await preferences.refetch();
      message.success("已保存，下一轮生效");
      onClose();
    } finally { setSaving(false); }
  };
  const columns: ColumnsType<ModelRow> = [
    { title: "模型名称", dataIndex: "label", render: (_: unknown, row) => (
      <Space size={4}><span>{row.label}</span>{row.source === "custom" && <Tag borderless={false}>{PROTOCOL_LABEL[(customModels.data ?? []).find((item) => item.model_id === row.model_id)?.protocol ?? ""] ?? "自定义"}</Tag>}{dirty(row.model_id) && <Button size="small" type="link" onClick={() => resetModel(row.model_id)}>恢复默认</Button>}</Space>
    ) },
    { title: "思考", key: "thinking", render: (_: unknown, row) => <ThinkingCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} /> },
    { title: "思考强度", key: "level", render: (_: unknown, row) => <LevelCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} /> },
    { title: "显示状态", key: "display", render: (_: unknown, row) => <DisplayCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} /> },
    { title: "上下文窗口", key: "window", render: (_: unknown, row) => <WindowCell row={row} value={valueOf(row)} onChange={(patch) => applyEdit(row.model_id, patch)} /> },
  ];
  return (
    <Modal open={open} width={960} onCancel={onClose} footer={null}
      title={<Segmented aria-label="模型来源" value={tab} onChange={(next) => setTab(next as ModelTab)}
        options={[{ label: "默认", value: "platform" }, { label: "自定义", value: "custom" }]} />}>
      <Table<ModelRow> rowKey="model_id" size="small" columns={columns} dataSource={models} pagination={false} scroll={{ x: 860 }} />
      {invalidRows.length > 0 && <Alert type="error" style={{ marginTop: 8 }} title={`存在非法组合（${invalidRows.length} 个模型）`} />}
      <div className="uw-model-savebar">
        <Typography.Text type="secondary">这些偏好对所有任务生效。运行中的回复保持当前设置，下一轮开始使用新设置。</Typography.Text>
        <Space><Button onClick={onClose}>取消</Button>
          <Button type="primary" loading={saving} disabled={Object.keys(edits).length === 0 || invalidRows.length > 0} onClick={() => void save()}>保存设置</Button></Space>
      </div>
    </Modal>
  );
}
```

`baseValue` 从 `ModelsPreferencesPage.tsx` 原样搬入本文件；四个单元格组件的 `aria-label` 保持旧测试用到的写法（`thinking-<model_id>`、`level-<model_id>`、`display-<model_id>`、`window-<model_id>`）。`Alert` 需从 `antd` 导入。`Settings.tsx` 去掉对 `ModelsPreferencesPage` 的引用（T18 已切换到 `ModelsPage`），删除旧页面与其测试文件。`.uw-model-savebar` 已在 `settings.css` 存在则复用，否则补：

```css
.uw-model-savebar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  margin-top: 12px;
}
```

- [ ] **Step 4: 确认通过**

Run: `cd uwork-client/frontend && pnpm exec vitest run src/renderer/src/components/models src/renderer/src/pages/__tests__/Settings.test.tsx && make -C ../.. client-check`
Expected: PASS

- [ ] **Step 5: 提交**

```bash
git add uwork-client/frontend/src/renderer/src/components/models uwork-client/frontend/src/renderer/src/pages/settings.css
git rm uwork-client/frontend/src/renderer/src/pages/settings/ModelsPreferencesPage.tsx uwork-client/frontend/src/renderer/src/pages/__tests__/ModelPreferences.test.tsx
git commit -m "feat(client): 模型管理弹窗取代偏好页并移除预设"
```

---

## 自检（规格覆盖）

| 设计文档条目 | 任务 |
|---|---|
| §4.1 本地表与密钥存放 | T8、T9、T14 || §4.1 `business_byok_call_record` 与迁移 V7 | T1、T5 |
| §4.2 两个 BYOK 端点与请求头 | T6、T7 |
| §4.2 模型列表探测与供应商预设 | T3 |
| §4.2 Anthropic BYOK 白名单 | T7 |
| §4.3 私网策略与严格出口 | T2 |
| §4.4 两个凭证类型与模型类、凭证实例 | T10、T15 |
| §4.4 `/v1/custom-models` 与三个错误码 | T9 |
| §4.4 `GET /v1/models` 追加 | T11 |
| §4.4 免计费轮 | T12 |
| §4.4 偏好键、凭证装配、哨兵 | T13 |
| §4.5 设置模型页与添加模型弹窗 | T18、T19 |
| §5 选择器两页与管理入口 | T20 |
| §5 模型管理弹窗四控件、恢复默认、移除预设 | T21 |
| §9 触发器裸样式 | T20 |
| §12 登记回写 | T0 |

## 收口门

三条泳道合入后、人工验收之前：

Run: `make check`
Expected: 退出码 0（护栏、内核测试与静态检查、客户端与控制台类型检查与组件测试、云端单元测试全绿）；BYOK 集成测试按 Makefile 注释口径的全量 IT 命令另行运行。

## 人工验收（自动化门之后）

1. 真实 Electron：添加一个真实密钥的自定义模型（OpenAI 兼容与 Anthropic 各一），发一轮对话，确认回复正常、账本无变动、`business_byok_call_record` 有记录。
2. 重启客户端后不重新保存密钥，自定义模型仍可用（内核就绪推送生效）。
3. 组织空间会话的选择器不出现「自定义」页。
4. 在默认关闭私网策略的部署上填写内网地址被拒，提示文案可读。
5. 浏览器量测：选择器触发器高 28、无底色；添加模型弹窗在 1280 宽窗口下不溢出。


