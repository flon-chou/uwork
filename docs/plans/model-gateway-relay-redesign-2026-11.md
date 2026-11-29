# 模型网关中继链路重设计实施计划

> **For agentic workers:** 执行方式＝Qoder 新会话按任务顺序串行（中继链路互相牵连，不并行）；步骤用 checkbox（`- [x]`）跟踪。**开工前置：自定义模型整改的并行泳道全部合并 main，且 `make check` 基线绿。** 执行者对仓库零上下文：每个任务写明了文件、接口、测试代码与真实命令；「计划里的代码会被逐字转录」，不要临场改签名。

**Goal:** 按 [设计稿](../design/model-gateway-relay-redesign-2026-11.md) 把网关中继链路按职责重切：用量归一点、失败分类＋退避＋渠道健康度、候选尝试环、重放 409 契约、指标与访问日志，并删除已退化的逐渠道透传白名单。

**Architecture:** 现有 `GatewayController.serve`＋`sendWithFailover` 里的解析与判定逻辑抽到六个只管一件事的组件，控制器只剩编排；响应侧仍逐帧原样中继；准入与结算不动。内核侧两处 `__init__` 各加一行关闭 SDK 自动重试。

**Tech Stack:** Java 25、Spring Boot 4.1（MVC、actuator）、Micrometer、Jackson 3（`tools.jackson`）、JUnit 5＋AssertJ＋Mockito、MockMvc 集成测试直连真实 MySQL；内核 Python 3.12＋pytest。

**Spec:** [docs/design/model-gateway-relay-redesign-2026-11.md](../design/model-gateway-relay-redesign-2026-11.md)；审计依据 [audit-model-gateway-design-2026-11.md](../reports/audit-model-gateway-design-2026-11.md)。

## Global Constraints

- 不变量：入口协议与路径、请求头、成功响应形态、计费列与结算算法、既有错误码语义、响应侧逐帧原样中继、未知顶层字段显式拒绝、调用持久化先于发送、失败尝试不计费、云端不落会话正文。
- 产品未发布：不保留新旧两套逻辑，不做兼容期，废弃的类与错误码直接删。
- 策略参数（退避常量、健康度阈值、空闲超时默认值）写在代码里，不新增配置面；空闲超时沿用既有属性 `uwork.upstream.body-idle-ms` 供测试注入。
- 文档与代码注释一律中文；新错误码、字段面、阈值先回写 software-design.md 再实现（Task 0）。
- 提交信息用 Conventional Commits，作用域小写（`gateway`、`kernel`、`docs`），首行不超过 100 字符；每任务一次提交；禁止 `--no-verify`。
- 服务端 JSON 一律 `tools.jackson.databind.*`；日志只用 SLF4J 门面。
- 单元测试命令：`cd uwork-server && mvn -q test -Dtest=<类名>`；集成测试命令：`cd uwork-server && mvn -q test -Dtest='<类名>' -Dgroups=it -Dsurefire.exclude.it=`（必须带 `-Dtest=`，否则 0 选中假绿）；全量 IT：`make full-it`；PoC：`make poc-gateway`（需上游密钥经 env 注入）。
- 既有夹具（`uwork-server/src/test/java/com/uwork/server/it/support/GatewayProvision.java`）：`seedPrice(jdbc, minCharge)` 只为模型 `deepseek-chat` 播种用户价、供应商成本价与覆盖层；`seedChannel(mvc, jdbc, operatorToken, baseUrl[, protocol][, provider, baseUrl, protocol])` 经管理端建渠道并把 `deepseek-chat` 映射到上游 ID `deepseek-chat-upstream`；`precheck(mvc, accessToken, replyId, spaceId)` 用 **accessToken**、模型固定 `deepseek-chat`。新用例一律挂到 `FailoverIT`（它已有 `seedCustomChannel`、`call`、`callExpectStatus`、`precheck(replyId)`）。

---

## 文件结构

新建（均在 `uwork-server/src/main/java/com/uwork/server/gateway/`）：

| 文件 | 职责 |
|---|---|
| `NormalizedUsage.java` | 归一后的用量记录 |
| `UsageNormalizer.java` | 唯一用量归一点（按字段形态探测） |
| `FailureClassifier.java` | 阶段×原因×状态码 → 动作 |
| `Backoff.java` | 重试间隔与休眠 |
| `ChannelHealth.java` | 渠道健康度（内存态、仅排序） |
| `AttemptRunner.java` | 候选尝试环（含错误摘要读取、渠道故障审计） |
| `ReplayResponder.java` | 重放响应契约 |
| `GatewayMetrics.java` | 指标 |
| `GatewayCallLog.java`、`GatewayAccessLogger.java` | 每次调用一行结构化访问日志 |
| `Protocol.java` | 入口协议常量（Task D1） |

修改：`GatewayController`、`GatewayCodec`、`MeteringEndpoint`、`AnthropicUsageAccumulator`、`ByokCallRepository`、`ByokGatewayController`、`ByokModelsController`、`ChannelAdapterService`、`ChannelAdapterDefinition`、`ChannelRuntimeConfig`、`ChannelUpstreamRequest`、`UpstreamClient`、`ChannelModelSyncService`、`ModelAdapterService`、`ChannelJson`、`api/ApiError.java`、`pom.xml`、`application.yml`；删除 `ErrorClassifier`、`ParamMapping`、`ChannelJson` 的映射解析方法；`RetryPolicy` 只保留两个默认常量。种子 `channel_param_mapping_seeds.json` 去掉 `param_mapping` 与 `thinking`。

测试：新增 `UsageNormalizerTest`、`FailureClassifierTest`、`BackoffTest`、`ChannelHealthTest`、`AttemptRunnerTest`（替代并删除 `GatewayControllerTest`）、`GatewayMetricsTest`、`GatewayIdleIT`、`GatewayObservabilityIT`、`GoldenRequestIT`、`src/test/resources/usage_golden_vectors.json`、`src/test/resources/poc1_golden_requests.json`；扩展 `FailoverIT`、`FakeUpstreamServer`；内核新增 `uwork-client/backend/tests/test_gateway_model_retries.py`。

---

## Task 0：设计回写（动代码前先登记）

**Files:**
- Modify: `docs/design/software-design.md`（锚点：§5.4.2「厂商口径归一」代码块、§6.3.3「无预检轮、伪造归属、closed 轮重放均拒绝」、§6.5.2 表行「上游报错透传与错误分类」、§6.5.4「适配器定义供应商标识…」要点、§6.5.5、§6.9「请求头沿用」段与「错误码（唯一登记）」段）
- Modify: `docs/design/architecture.md` §13.6 护栏清单

- [x] **Step 1：§5.4.2 在「厂商口径归一」代码块后追加用量字段面登记**

```markdown
用量字段面（唯一登记，2026-11-28 中继链路重设计）：缓存读按 `prompt_tokens_details.cached_tokens → prompt_cache_hit_tokens → cache_read_input_tokens` 顺序取第一个命中字段；缓存写按 `cache_write_tokens → completion_tokens_details.cached_creation_tokens → cache_creation_input_tokens`；输入 `prompt_tokens → input_tokens`；输出 `completion_tokens → output_tokens`；`completion_tokens_details.reasoning_tokens` 仅运营参考不入账。输入不可识别记 `unknown`，不扣用户、平台承担并告警。归一实现全链路唯一（`UsageNormalizer`），流中观测、最终结算与 BYOK 路径共用。
```

- [x] **Step 2：§6.3.3 该段末尾追加重放契约**

```markdown
同 request_id 且摘要与归属一致的重复请求返回 409 `BILLING_CALL_REPLAYED`（不再返回 200 标记体）；内核网关客户端关闭 SDK 自动重试（`max_retries=0`），重试策略只保留内核自身一层。
```

- [x] **Step 3：§6.5.2 把表行「上游报错透传与错误分类」的第三格替换为**

```markdown
网关失败处置矩阵（2026-11-28 中继链路重设计）：首字节前——网络/超时/408/429/5xx 同渠道重试一次（500 毫秒起倍增、上限 8 秒、抖动 ±20%、尊重 Retry-After 上限 30 秒）后切换；401/403 渠道故障（冷却、切换、审计）；404 渠道×模型故障（该组合冷却、切换）；400/413/422 用户参数错误不重试不切换，返回 400 `GATEWAY_UPSTREAM_REJECTED` 附 `http_status` 与脱敏首行摘要（不落日志）。首字节后一律现行收尾。候选穷尽：503 `GATEWAY_CHANNEL_UNAVAILABLE`；全部为渠道×模型故障时 404 `GATEWAY_MODEL_NOT_FOUND`
```

- [x] **Step 4：§6.5.4 把「适配器定义供应商标识、显示名、默认地址、协议、重试默认值与参数映射」改为「适配器定义供应商标识、显示名、默认地址、协议、重试默认值」，并在该节要点末尾追加**

```markdown
- 白名单即入口 DTO 字段面（`GatewayChatRequest` 与 `AnthropicMessagesRequest` 的全部字段）；不再维护逐渠道透传列表与字段改名。各渠道已验证字段以 PoC-1 金样本请求测试登记。
```

- [x] **Step 5：§6.5.5 末尾追加渠道健康度**

```markdown
渠道健康度（2026-11-28）：内存态，每渠道 10 分钟滑动窗口，连续失败 3 次冷却 60 秒，401/403 视为计满，探活成功复位；只影响候选排序，候选全部冷却时按原序放行。
```

- [x] **Step 6：§6.9 错误码段**：在「错误码（唯一登记）」段中删除 `GATEWAY_UPSTREAM_ERROR（502，附 http_status）`，追加 `GATEWAY_UPSTREAM_REJECTED（400，上游拒绝用户参数，附 http_status 与脱敏摘要）`、`BILLING_CALL_REPLAYED（409，同 request_id 重放）`；同节「不返回运行地址、优先级、权重、重试策略或参数映射」删去「或参数映射」。在该节末尾追加

```markdown
可观测（2026-11-28）：actuator＋micrometer，指标 `uwork.gateway.call.duration`（结果、协议、是否流式）、`uwork.gateway.attempt`（结果、渠道）、`uwork.gateway.retry/switch/replay/conflict/reject/channel_fault`、`uwork.gateway.channel_health`；每次调用一行访问日志（request_id、reply_id、model_id、channel_id、protocol、stream、attempts、outcome、http_status、ttfb_ms、total_ms、四类 token、precision），不含正文、提示词与上游原始响应；指标端点只在既有内网边界暴露。体流空闲超时默认 180 秒（PoC-3 实测后再定）。
```

- [x] **Step 7：architecture §13.6 表格追加一行**

```markdown
| GUARDRAIL-GW-01 | 网关访问日志与渠道故障审计零正文：集成测试用唯一标记提示词调用后扫描日志事件与审计行，命中即红 |
```

- [x] **Step 8：运行 `make guardrails`，预期「GUARDRAIL-06 通过」「GUARDRAIL-12 通过」**

- [x] **Step 9：提交** `docs(design): 登记模型网关中继链路重设计的字段面、错误码与健康度口径`

---

## Task C1：可观测依赖与 `GatewayMetrics`

**Files:**
- Modify: `uwork-server/pom.xml`、`uwork-server/src/main/resources/application.yml`
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayMetrics.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/GatewayMetricsTest.java`、`uwork-server/src/test/java/com/uwork/server/it/GatewayObservabilityIT.java`

**Interfaces:**
- Produces: `GatewayMetrics`（Spring `@Component`）：`recordCall(String outcome, String protocol, boolean stream, Duration duration)`、`attempt(String outcome, String channelId)`、`retry()`、`switchChannel()`、`replay()`、`conflict()`、`reject(String code)`、`channelFault(String reason)`、`health(String channelId, boolean isHealthy)`。

- [x] **Step 1：pom.xml 在 `spring-boot-starter-jdbc` 依赖之后追加**

```xml
		<dependency>
			<groupId>org.springframework.boot</groupId>
			<artifactId>spring-boot-starter-actuator</artifactId>
		</dependency>
		<!-- 网关指标（软件设计 §6.9 可观测）：版本随 Spring Boot BOM -->
		<dependency>
			<groupId>io.micrometer</groupId>
			<artifactId>micrometer-registry-prometheus</artifactId>
		</dependency>
```

- [x] **Step 2：application.yml 在 `spring:` 段之后追加（端点只在既有内网边界暴露，不新增公网面）**

```yaml
management:
  endpoints:
    web:
      exposure:
        include: health,info,prometheus
```

- [x] **Step 3：写失败测试 `GatewayMetricsTest`**

```java
package com.uwork.server.gateway;

import static org.assertj.core.api.Assertions.assertThat;

import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import java.time.Duration;
import org.junit.jupiter.api.Test;

class GatewayMetricsTest {

    @Test
    void 指标按标签落表且计数累加() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        GatewayMetrics metrics = new GatewayMetrics(registry);

        metrics.recordCall("ended", "openai", true, Duration.ofMillis(120));
        metrics.attempt("failed", "channel-a");
        metrics.attempt("ended", "channel-a");
        metrics.retry();
        metrics.retry();
        metrics.switchChannel();
        metrics.replay();
        metrics.conflict();
        metrics.reject("GATEWAY_PARAM_REJECTED");
        metrics.channelFault("auth");
        metrics.health("channel-a", false);

        assertThat(registry.find("uwork.gateway.call.duration").timer().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.attempt").tag("outcome", "failed").tag("channel", "channel-a").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.retry").counter().count()).isEqualTo(2);
        assertThat(registry.find("uwork.gateway.switch").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.replay").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.conflict").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.reject").tag("code", "GATEWAY_PARAM_REJECTED").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.channel_fault").tag("reason", "auth").counter().count()).isEqualTo(1);
        assertThat(registry.find("uwork.gateway.channel_health").tag("channel", "channel-a").gauge().value()).isZero();
    }
}
```

- [x] **Step 4：运行 `cd uwork-server && mvn -q test -Dtest=GatewayMetricsTest`，预期编译失败（类不存在）**

- [x] **Step 5：实现 `GatewayMetrics`**

```java
package com.uwork.server.gateway;

import io.micrometer.core.instrument.Counter;
import io.micrometer.core.instrument.Gauge;
import io.micrometer.core.instrument.MeterRegistry;
import io.micrometer.core.instrument.Timer;
import java.time.Duration;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import org.springframework.stereotype.Component;

/** 网关指标（软件设计 §6.9 可观测）：标签只取低基数值，渠道以 ID 为标签。 */
@Component
public class GatewayMetrics {

    private final MeterRegistry registry;
    private final Map<String, Boolean> healthy = new ConcurrentHashMap<>();

    public GatewayMetrics(MeterRegistry registry) {
        this.registry = registry;
    }

    public void recordCall(String outcome, String protocol, boolean stream, Duration duration) {
        Timer.builder("uwork.gateway.call.duration")
                .tag("outcome", outcome)
                .tag("protocol", protocol)
                .tag("stream", Boolean.toString(stream))
                .register(registry)
                .record(duration);
    }

    public void attempt(String outcome, String channelId) {
        Counter.builder("uwork.gateway.attempt")
                .tag("outcome", outcome)
                .tag("channel", channelId)
                .register(registry)
                .increment();
    }

    public void retry() {
        Counter.builder("uwork.gateway.retry").register(registry).increment();
    }

    public void switchChannel() {
        Counter.builder("uwork.gateway.switch").register(registry).increment();
    }

    public void replay() {
        Counter.builder("uwork.gateway.replay").register(registry).increment();
    }

    public void conflict() {
        Counter.builder("uwork.gateway.conflict").register(registry).increment();
    }

    public void reject(String code) {
        Counter.builder("uwork.gateway.reject").tag("code", code).register(registry).increment();
    }

    public void channelFault(String reason) {
        Counter.builder("uwork.gateway.channel_fault").tag("reason", reason).register(registry).increment();
    }

    /** 渠道健康度仪表：1 健康、0 冷却。 */
    public void health(String channelId, boolean isHealthy) {
        healthy.put(channelId, isHealthy);
        Gauge.builder("uwork.gateway.channel_health", () -> Boolean.TRUE.equals(healthy.get(channelId)) ? 1 : 0)
                .tag("channel", channelId)
                .register(registry);
    }
}
```

- [x] **Step 6：运行 `mvn -q test -Dtest=GatewayMetricsTest`，预期 PASS**

- [x] **Step 7：写集成测试 `GatewayObservabilityIT`（指标端点可达）**

```java
package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** 指标端点在内网边界内可达；本用例只验证端点，不触发真实调用。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class GatewayObservabilityIT extends ItBase {

    @Autowired MockMvc mvc;

    @Test
    void 指标端点可达() throws Exception {
        MvcResult result = mvc.perform(get("/actuator/prometheus")).andExpect(status().isOk()).andReturn();
        assertThat(result.getResponse().getContentAsString()).contains("jvm_");
    }
}
```

- [x] **Step 8：运行 `mvn -q test -Dtest='GatewayObservabilityIT' -Dgroups=it -Dsurefire.exclude.it=`，预期 PASS**

- [x] **Step 9：提交** `feat(gateway): 增加网关指标与 actuator 端点`

---

## Task C2：假上游补注入口

**Files:**
- Modify: `uwork-server/src/test/java/com/uwork/server/it/support/FakeUpstreamServer.java`

- [x] **Step 1：在 `failStatus` 字段之后新增两个字段，并新增方法 `setFailResponse`**

```java
    private volatile String failBody = "{\"error\":{\"message\":\"injected\"}}";
    private volatile Map<String, List<String>> failHeaders = Map.of();

    /** 指定状态码、错误体与响应头的失败响应（Retry-After、脱敏摘要用例）。 */
    public void setFailResponse(int status, String body, Map<String, List<String>> headers) {
        this.failStatus = status;
        this.failBody = body;
        this.failHeaders = headers;
    }
```

- [x] **Step 2：`setFailStatus` 方法体末尾追加复位两行**

```java
        this.failBody = "{\"error\":{\"message\":\"injected\"}}";
        this.failHeaders = Map.of();
```

- [x] **Step 3：`handleChat` 的失败分支（`if (responseFailureStatus > 0) {` 块）改为**

```java
        if (responseFailureStatus > 0) {
            failHeaders.forEach((name, values) -> exchange.getResponseHeaders().put(name, values));
            byte[] body = failBody.getBytes(StandardCharsets.UTF_8);
            exchange.sendResponseHeaders(responseFailureStatus, body.length);
            try (OutputStream out = exchange.getResponseBody()) {
                out.write(body);
            }
            return;
        }
```

- [x] **Step 4：运行 `mvn -q test-compile`，预期 PASS**

- [x] **Step 5：提交** `test(gateway): 假上游支持指定状态码、错误体与响应头`

---

## Task A1：`NormalizedUsage` 与 `UsageNormalizer`

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/NormalizedUsage.java`、`UsageNormalizer.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/UsageNormalizerTest.java`、`uwork-server/src/test/resources/usage_golden_vectors.json`

**Interfaces:**
- Produces: `record NormalizedUsage(Long input, Long output, Long cacheRead, Long cacheWrite, Long reasoning, Precision precision, String sourceForm)`，`enum Precision { MEASURED, UNKNOWN }`，`static NormalizedUsage unknown()`，`boolean measured()`。
- `UsageNormalizer`（`@Component`，无状态）：`NormalizedUsage normalize(String json)`（完整帧或裸 usage 对象）、`NormalizedUsage normalize(JsonNode usage)`、`BigDecimal credits(NormalizedUsage usage, DimensionPrices prices, boolean cacheInPrompt)`、`BigDecimal observeCredits(String dataLine, DimensionPrices prices, boolean cacheInPrompt)`、`static String toOpenAiJson(NormalizedUsage usage)`。

- [x] **Step 1：写金样本向量 `src/test/resources/usage_golden_vectors.json`**

```json
{
  "vectors": [
    {"name": "openai-standard", "usage": {"prompt_tokens": 120, "completion_tokens": 45, "total_tokens": 165,
      "prompt_tokens_details": {"cached_tokens": 96}, "completion_tokens_details": {"reasoning_tokens": 20}},
      "expect": {"input": 120, "output": 45, "cacheRead": 96, "cacheWrite": null, "reasoning": 20, "precision": "MEASURED", "sourceForm": "openai"}},
    {"name": "deepseek-cache-hit", "usage": {"prompt_tokens": 11990, "completion_tokens": 12, "total_tokens": 12002,
      "prompt_cache_hit_tokens": 11800, "prompt_cache_miss_tokens": 190},
      "expect": {"input": 11990, "output": 12, "cacheRead": 11800, "cacheWrite": null, "reasoning": null, "precision": "MEASURED", "sourceForm": "openai-cache-hit-tokens"}},
    {"name": "moonshot-cached-creation", "usage": {"prompt_tokens": 50, "completion_tokens": 5, "total_tokens": 55,
      "prompt_tokens_details": {"cached_tokens": 40}, "completion_tokens_details": {"cached_creation_tokens": 10}},
      "expect": {"input": 50, "output": 5, "cacheRead": 40, "cacheWrite": 10, "reasoning": null, "precision": "MEASURED", "sourceForm": "openai"}},
    {"name": "anthropic-non-stream", "usage": {"input_tokens": 100, "output_tokens": 30,
      "cache_read_input_tokens": 60, "cache_creation_input_tokens": 25},
      "expect": {"input": 100, "output": 30, "cacheRead": 60, "cacheWrite": 25, "reasoning": null, "precision": "MEASURED", "sourceForm": "anthropic"}},
    {"name": "full-frame-wrapper", "frame": {"id": "x", "choices": [], "usage": {"prompt_tokens": 7, "completion_tokens": 2}},
      "expect": {"input": 7, "output": 2, "cacheRead": null, "cacheWrite": null, "reasoning": null, "precision": "MEASURED", "sourceForm": "openai"}},
    {"name": "unknown-form", "usage": {"tokens_in": 1, "tokens_out": 2},
      "expect": {"input": null, "output": null, "cacheRead": null, "cacheWrite": null, "reasoning": null, "precision": "UNKNOWN", "sourceForm": "unknown"}}
  ]
}
```

- [x] **Step 2：写失败测试 `UsageNormalizerTest`**

```java
package com.uwork.server.gateway;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.InputStream;
import java.math.BigDecimal;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 用量字段面金样本（软件设计 §5.4.2 登记）：新增字段形态必须补向量，否则哨兵失败。 */
class UsageNormalizerTest {

    private final ObjectMapper mapper = new ObjectMapper();
    private final UsageNormalizer normalizer = new UsageNormalizer();

    @Test
    void 金样本向量全部按登记字段面归一() throws Exception {
        for (JsonNode vector : vectors()) {
            String name = vector.path("name").asText();
            String json = vector.has("frame") ? vector.path("frame").toString() : vector.path("usage").toString();
            NormalizedUsage usage = normalizer.normalize(json);
            JsonNode expect = vector.path("expect");
            assertThat(usage.input()).as(name + " input").isEqualTo(longOrNull(expect, "input"));
            assertThat(usage.output()).as(name + " output").isEqualTo(longOrNull(expect, "output"));
            assertThat(usage.cacheRead()).as(name + " cacheRead").isEqualTo(longOrNull(expect, "cacheRead"));
            assertThat(usage.cacheWrite()).as(name + " cacheWrite").isEqualTo(longOrNull(expect, "cacheWrite"));
            assertThat(usage.reasoning()).as(name + " reasoning").isEqualTo(longOrNull(expect, "reasoning"));
            assertThat(usage.precision().name()).as(name + " precision").isEqualTo(expect.path("precision").asText());
            assertThat(usage.sourceForm()).as(name + " sourceForm").isEqualTo(expect.path("sourceForm").asText());
        }
    }

    @Test
    void 识别不了的形态记unknown不扣费() {
        assertThat(normalizer.normalize("{\"tokens_in\":1}").measured()).isFalse();
        assertThat(normalizer.normalize(null).precision()).isEqualTo(NormalizedUsage.Precision.UNKNOWN);
        assertThat(normalizer.observeCredits("{\"usage\":{\"tokens_in\":1}}", null, false)).isEqualByComparingTo(BigDecimal.ZERO);
    }

    @Test
    void 转回OpenAI形态只保留已知键() {
        String json = UsageNormalizer.toOpenAiJson(new NormalizedUsage(3L, 1L, 2L, null, null,
                NormalizedUsage.Precision.MEASURED, "openai"));
        assertThat(json).contains("\"prompt_tokens\":3").contains("\"completion_tokens\":1")
                .contains("\"cached_tokens\":2").doesNotContain("cache_write_tokens");
    }

    @Test
    void 哨兵_向量文件至少覆盖五种形态() throws Exception {
        List<String> names = new ArrayList<>();
        for (JsonNode vector : vectors()) {
            names.add(vector.path("name").asText());
        }
        assertThat(names).contains("openai-standard", "deepseek-cache-hit", "moonshot-cached-creation",
                "anthropic-non-stream", "unknown-form");
    }

    private static Long longOrNull(JsonNode node, String field) {
        return node.path(field).isNumber() ? node.path(field).asLong() : null;
    }

    private List<JsonNode> vectors() throws Exception {
        try (InputStream in = getClass().getResourceAsStream("/usage_golden_vectors.json")) {
            List<JsonNode> out = new ArrayList<>();
            for (JsonNode v : mapper.readTree(in).path("vectors")) {
                out.add(v);
            }
            return out;
        }
    }
}
```

- [x] **Step 3：运行 `mvn -q test -Dtest=UsageNormalizerTest`，预期编译失败**

- [x] **Step 4：实现 `NormalizedUsage`**

```java
package com.uwork.server.gateway;

/** 归一后的用量：四维 token 加推理参考值；输入不可识别即 UNKNOWN（不扣用户，软件设计 §5.5.3）。 */
public record NormalizedUsage(
        Long input,
        Long output,
        Long cacheRead,
        Long cacheWrite,
        Long reasoning,
        Precision precision,
        String sourceForm) {

    public enum Precision {
        MEASURED,
        UNKNOWN
    }

    public static NormalizedUsage unknown() {
        return new NormalizedUsage(null, null, null, null, null, Precision.UNKNOWN, "unknown");
    }

    public boolean measured() {
        return precision == Precision.MEASURED;
    }
}
```

- [x] **Step 5：实现 `UsageNormalizer`**

```java
package com.uwork.server.gateway;

import com.uwork.server.pricing.PricingCalculator;
import com.uwork.server.pricing.dto.DimensionPrices;
import com.uwork.server.pricing.dto.TokenUsage;
import java.math.BigDecimal;
import java.util.List;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.node.ObjectNode;

/** 全链路唯一的用量归一点：按字段形态探测，不按供应商标识（软件设计 §5.4.2 字段面登记）。 */
@Component
public class UsageNormalizer {

    private static final ObjectMapper MAPPER = new ObjectMapper();

    /** 接受完整响应帧（含 choices 外壳）或裸 usage 对象；不可解析返回 UNKNOWN。 */
    public NormalizedUsage normalize(String json) {
        if (json == null) {
            return NormalizedUsage.unknown();
        }
        try {
            JsonNode root = MAPPER.readTree(json);
            JsonNode usage = root.path("usage");
            return normalize(usage.isMissingNode() ? root : usage);
        } catch (Exception e) {
            return NormalizedUsage.unknown();
        }
    }

    public NormalizedUsage normalize(JsonNode usage) {
        if (usage == null || !usage.isObject()) {
            return NormalizedUsage.unknown();
        }
        if (usage.has("input_tokens")) {
            return new NormalizedUsage(first(usage, "input_tokens"), first(usage, "output_tokens"),
                    first(usage, "cache_read_input_tokens"), first(usage, "cache_creation_input_tokens"),
                    first(usage.path("completion_tokens_details"), "reasoning_tokens"),
                    NormalizedUsage.Precision.MEASURED, "anthropic");
        }
        Long input = first(usage, "prompt_tokens");
        if (input == null) {
            return NormalizedUsage.unknown();
        }
        Long cacheRead = first(usage.path("prompt_tokens_details"), "cached_tokens");
        String form = "openai";
        if (cacheRead == null) {
            cacheRead = first(usage, "prompt_cache_hit_tokens");
            form = cacheRead == null ? "openai" : "openai-cache-hit-tokens";
        }
        Long cacheWrite = first(usage, "cache_write_tokens");
        if (cacheWrite == null) {
            cacheWrite = first(usage.path("completion_tokens_details"), "cached_creation_tokens");
        }
        return new NormalizedUsage(input, first(usage, "completion_tokens"), cacheRead, cacheWrite,
                first(usage.path("completion_tokens_details"), "reasoning_tokens"),
                NormalizedUsage.Precision.MEASURED, form);
    }

    /** 按冻结价计价：未 measured 或无价格返回 0（估算走既有路径）。 */
    public BigDecimal credits(NormalizedUsage usage, DimensionPrices prices, boolean cacheInPrompt) {
        if (usage == null || !usage.measured() || prices == null) {
            return BigDecimal.ZERO;
        }
        return PricingCalculator.rawCredits(
                new TokenUsage(usage.input(), usage.output(), usage.cacheRead(), usage.cacheWrite()),
                prices, List.of(), cacheInPrompt);
    }

    public BigDecimal observeCredits(String dataLine, DimensionPrices prices, boolean cacheInPrompt) {
        return credits(normalize(dataLine), prices, cacheInPrompt);
    }

    /** 转回 OpenAI 形态，供 final_usage_json 与旧消费者使用（只写已知键）。 */
    public static String toOpenAiJson(NormalizedUsage usage) {
        ObjectNode node = MAPPER.createObjectNode();
        if (usage.input() != null) {
            node.put("prompt_tokens", usage.input());
        }
        if (usage.output() != null) {
            node.put("completion_tokens", usage.output());
        }
        if (usage.cacheRead() != null) {
            node.putObject("prompt_tokens_details").put("cached_tokens", usage.cacheRead());
        }
        if (usage.cacheWrite() != null) {
            node.put("cache_write_tokens", usage.cacheWrite());
        }
        return node.toString();
    }

    private static Long first(JsonNode node, String... keys) {
        if (node == null) {
            return null;
        }
        for (String key : keys) {
            JsonNode value = node.path(key);
            if (value.isNumber()) {
                return value.asLong();
            }
        }
        return null;
    }
}
```

- [x] **Step 6：运行 `mvn -q test -Dtest=UsageNormalizerTest`，预期 PASS**

- [x] **Step 7：提交** `feat(gateway): 用量归一点与字段面金样本`

---

## Task A2：流中观测改调归一点

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayController.java`（删除 `measuredObservedCredits`；构造器注入 `UsageNormalizer usageNormalizer`）
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/AnthropicUsageAccumulator.java`
- Test: 既有 `AnthropicGatewayIT`、`GatewayProxyIT`

- [x] **Step 1：`AnthropicUsageAccumulator` 删除 `normalizedUsageJson(ObjectMapper)`，新增**

```java
    /** 当前累计用量；尚无输入与输出事实时返回 null。 */
    public NormalizedUsage current() {
        if (!hasUsage()) {
            return null;
        }
        return new NormalizedUsage(input, output, cacheRead, cacheWrite, null,
                input == null ? NormalizedUsage.Precision.UNKNOWN : NormalizedUsage.Precision.MEASURED, "anthropic");
    }
```

- [x] **Step 2：`GatewayController` 流中观测回调替换**

OpenAI 分支原 `observedCredits = measuredObservedCredits(dataLine, attemptPrice);` 改为：

```java
                                    observedCredits = usageNormalizer.observeCredits(dataLine, attemptPrice.prices(),
                                            attemptPrice.cacheInPromptTokens());
```

Anthropic 分支原 `String partial = anthropicUsage.normalizedUsageJson(MAPPER); if (partial != null) { observedCredits = measuredObservedCredits(partial, attemptPrice); }` 改为：

```java
                                    anthropicUsage.onDataFrame(dataLine);
                                    NormalizedUsage partial = anthropicUsage.current();
                                    if (partial != null && partial.measured()) {
                                        observedCredits = usageNormalizer.credits(partial, attemptPrice.prices(),
                                                attemptPrice.cacheInPromptTokens());
                                    } else if (receivedChars - lastEstimatedChars[0] < 512) {
```

收尾处原 `finalUsage = anthropicUsage.normalizedUsageJson(MAPPER);` 改为：

```java
                    NormalizedUsage finalAnthropic = anthropicUsage.current();
                    finalUsage = finalAnthropic == null ? null : UsageNormalizer.toOpenAiJson(finalAnthropic);
```

删除整个 `measuredObservedCredits` 方法与静态字段 `MAPPER`（若只被它使用）。

- [x] **Step 3：运行 `mvn -q test -Dtest='AnthropicGatewayIT,GatewayProxyIT' -Dgroups=it -Dsurefire.exclude.it=`，预期 PASS**

- [x] **Step 4：提交** `refactor(gateway): 流中观测改调用量归一点`

---

## Task A3：结算与 BYOK 用量解析改调归一点

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/MeteringEndpoint.java`（`onCallFinished` 与 `appendLateUsage` 的解析段）
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/ByokCallRepository.java:58-76`

- [x] **Step 1：`MeteringEndpoint` 构造器注入 `UsageNormalizer normalizer`；`onCallFinished` 中从 `Long input = null;` 到 `usageOnlyJson = mapper.writeValueAsString(usage);` 的解析块替换为**

```java
        NormalizedUsage usage = normalizer.normalize(usageJson);
        Long input = usage.measured() ? usage.input() : null;
        Long output = usage.measured() ? usage.output() : null;
        Long cacheRead = usage.cacheRead();
        Long cacheWrite = usage.cacheWrite();
        String precision = usage.measured() ? "measured" : "unknown";
        String usageOnlyJson = extractUsageJson(usageJson);
```

并新增私有方法（保持 F09：只存原生 usage 对象）：

```java
    /** 只保留原生 usage 对象（无外壳）；不可解析返回 null。 */
    private String extractUsageJson(String usageJson) {
        if (usageJson == null) {
            return null;
        }
        try {
            JsonNode root = mapper.readTree(usageJson);
            JsonNode usage = root.path("usage");
            return (usage.isMissingNode() ? root : usage).toString();
        } catch (Exception e) {
            return null;
        }
    }
```

`appendLateUsage` 的解析段同样替换为 `NormalizedUsage usage = normalizer.normalize(usageJson);` 并以其 `measured()` 决定是否视为可用证据（原逻辑：解析失败返回 false）。

- [x] **Step 2：`ByokCallRepository` 构造器注入 `UsageNormalizer`，解析段替换为**

```java
        NormalizedUsage usage = normalizer.normalize(usageJson);
        boolean measured = usage.measured();
        long input = measured ? usage.input() : 0;
        long output = measured ? usage.output() : 0;
        long cacheRead = usage.cacheRead() == null ? 0 : usage.cacheRead();
        long cacheWrite = usage.cacheWrite() == null ? 0 : usage.cacheWrite();
```

- [x] **Step 3：运行 `mvn -q test -Dtest='LedgerIT,ByokGatewayIT' -Dgroups=it -Dsurefire.exclude.it=`，预期 PASS**

- [x] **Step 4：提交** `refactor(gateway): 结算与 BYOK 用量解析改调归一点`

---

## Task A4：真实账单字段核对（人工步骤）

**Files:**
- Modify: `uwork-server/src/test/resources/usage_golden_vectors.json`

- [ ] ※未执行（无上游密钥，待办登记见执行审核记录） **Step 1：对六家预设各取一份真实用量帧**：在 dev 环境用已配置密钥的渠道经网关各发起一次非流式文本调用，然后查询

```bash
mysql -u root -h 127.0.0.1 -P 3306 uwork_cloud -e "SELECT channel_id, final_usage_json FROM business_gateway_call_record WHERE final_usage_json IS NOT NULL ORDER BY finished_at DESC LIMIT 6"
```

只取 `final_usage_json`（usage 对象，无正文），把键名形态（`prompt_cache_hit_tokens`、`cached_creation_tokens` 等）与现有向量对照；出现新形态就补一条向量（名称用供应商名），`expect` 写全。

- [ ] ※未执行（无上游密钥，待办登记见执行审核记录） **Step 2：运行 `mvn -q test -Dtest=UsageNormalizerTest`，预期 PASS**

- [ ] ※未执行（无上游密钥，待办登记见执行审核记录） **Step 3：提交** `test(gateway): 补六家预设真实用量帧金样本`

---

## Task A5：访问日志（依赖 Task A1 的归一点与 A2 的控制器注入，紧随 A 系执行）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayCallLog.java`、`GatewayAccessLogger.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayController.java`（构造器注入 `GatewayAccessLogger`、`GatewayMetrics`；收尾与中断各记一行）
- Test: `uwork-server/src/test/java/com/uwork/server/it/FailoverIT.java`（新增用例）

**Interfaces:**
- Produces: `record GatewayCallLog(...)`、`GatewayAccessLogger.log(GatewayCallLog)`、常量 `GatewayAccessLogger.LOGGER_NAME = "GATEWAY_ACCESS"`。

- [x] **Step 1：在 `FailoverIT` 新增常量与用例（import `ch.qos.logback.classic.Logger`、`ch.qos.logback.classic.spi.ILoggingEvent`、`ch.qos.logback.core.read.ListAppender`、`org.slf4j.LoggerFactory`、`com.uwork.server.gateway.GatewayAccessLogger`）**

```java
    private static final String MARKER = "SECRET-PROMPT-MARKER-7f3a";

    @Test
    void 访问日志每次调用一行且零正文() throws Exception {
        seedCustomChannel("log", "deepseek", upstream.baseUrl(), "openai");
        upstream.setSseScript(java.util.List.of(
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"hi\"},\"finish_reason\":null}]}", "",
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[],\"usage\":{\"prompt_tokens\":3,\"completion_tokens\":1}}", "",
                "data: [DONE]", ""));
        Logger accessLogger = (Logger) LoggerFactory.getLogger(GatewayAccessLogger.LOGGER_NAME);
        ListAppender<ILoggingEvent> appender = new ListAppender<>();
        appender.start();
        accessLogger.addAppender(appender);
        try {
            precheck(replyId);
            String response = call(gatewayToken, replyId, "req-fo-log",
                    "{\"model\":\"deepseek-chat\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"" + MARKER + "\"}]}");
            assertThat(response).contains("[DONE]");
        } finally {
            accessLogger.detachAppender(appender);
        }
        assertThat(appender.list).hasSize(1);
        String line = appender.list.get(0).getFormattedMessage();
        assertThat(line).contains("\"request_id\":\"req-fo-log\"").contains("\"outcome\":\"ended\"").doesNotContain(MARKER);
    }
```

- [x] **Step 2：运行 `mvn -q test -Dtest='FailoverIT#访问日志每次调用一行且零正文' -Dgroups=it -Dsurefire.exclude.it=`，预期编译失败**

- [x] **Step 3：实现 `GatewayCallLog`**

```java
package com.uwork.server.gateway;

/** 一次网关调用的访问日志载荷（软件设计 §6.9）：只有标识与计量，不含正文。 */
public record GatewayCallLog(
        String request_id,
        String reply_id,
        String model_id,
        String channel_id,
        String protocol,
        boolean stream,
        int attempts,
        String outcome,
        Integer http_status,
        Long ttfb_ms,
        long total_ms,
        Long input_tokens,
        Long output_tokens,
        Long cache_read_tokens,
        Long cache_write_tokens,
        String precision) {}
```

- [x] **Step 4：实现 `GatewayAccessLogger`**

```java
package com.uwork.server.gateway;

import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/** 访问日志：每次调用一行 JSON，专有 logger 名便于采集；不记录任何正文。 */
@Component
public class GatewayAccessLogger {

    public static final String LOGGER_NAME = "GATEWAY_ACCESS";

    private static final Logger logger = LoggerFactory.getLogger(LOGGER_NAME);
    private static final ObjectMapper MAPPER = new ObjectMapper();

    public void log(GatewayCallLog call) {
        logger.info(MAPPER.writeValueAsString(call));
    }
}
```

- [x] **Step 5：`GatewayController` 接入**：构造器追加 `GatewayAccessLogger accessLog, GatewayMetrics metrics` 两个字段；`serve(...)` 在解码前记 `long startedAt = System.nanoTime();`；`SentAttempt` 记录改为 `private record SentAttempt(UpstreamResponse response, int retrySeq, ChannelRepository.ChannelRow channel) {}`，`sendWithFailover` 返回处改为 `new SentAttempt(response, retrySeq, candidate)`。在 lambda 内 `metering.onCallFinished(adm.requestId(), sent.retrySeq(), finalUsage);` 之后追加

```java
                accessLog.log(callLog(adm, sent, stream, anthropic, "ended", 200, startedAt, finalUsage));
                metrics.recordCall("ended", anthropic ? "anthropic" : "openai", stream, Duration.ofNanos(System.nanoTime() - startedAt));
```

在 `catch (java.io.IOException relayFailure)` 分支的 `metering.onCallInterrupted(...)` 之后追加同样两行，`"ended"` 改为 `"interrupted"`、`200` 改为 `null`。新增私有方法：

```java
    private GatewayCallLog callLog(Admission adm, SentAttempt sent, boolean stream, boolean anthropic,
            String outcome, Integer httpStatus, long startedAt, String usageJson) {
        NormalizedUsage usage = usageNormalizer.normalize(usageJson);
        return new GatewayCallLog(adm.requestId(), adm.replyId(), adm.modelId(), sent.channel().id(),
                anthropic ? "anthropic" : "openai", stream, sent.retrySeq() + 1, outcome, httpStatus, null,
                (System.nanoTime() - startedAt) / 1_000_000, usage.input(), usage.output(), usage.cacheRead(),
                usage.cacheWrite(), usage.precision().name().toLowerCase());
    }
```

- [x] **Step 6：运行 `mvn -q test -Dtest='FailoverIT' -Dgroups=it -Dsurefire.exclude.it=`，预期 PASS**

- [x] **Step 7：提交** `feat(gateway): 网关访问日志每次调用一行且零正文`

---

## Task B1：`FailureClassifier`

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/FailureClassifier.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/FailureClassifierTest.java`

**Interfaces:**
- Produces: `enum FailureClassifier.Phase { BEFORE_FIRST_BYTE, AFTER_FIRST_BYTE }`、`enum Cause { NETWORK, HTTP, ENCODE }`、`enum Action { RETRY_SAME, SWITCH, FAIL_USER, FAIL_PLATFORM_CHANNEL, FAIL_PLATFORM_CHANNEL_MODEL, FAIL_STREAM }`；`Action classify(Phase phase, Cause cause, Integer httpStatus)`。

- [x] **Step 1：写失败测试 `FailureClassifierTest`**

```java
package com.uwork.server.gateway;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** 失败处置矩阵（软件设计 §6.5.2）：每个分支至少一例。 */
class FailureClassifierTest {

    private final FailureClassifier classifier = new FailureClassifier();

    @Test
    void 首字节前可重试类() {
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 429))
                .isEqualTo(FailureClassifier.Action.RETRY_SAME);
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 408))
                .isEqualTo(FailureClassifier.Action.RETRY_SAME);
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 503))
                .isEqualTo(FailureClassifier.Action.RETRY_SAME);
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.NETWORK, null))
                .isEqualTo(FailureClassifier.Action.RETRY_SAME);
    }

    @Test
    void 首字节前渠道与模型故障() {
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 401))
                .isEqualTo(FailureClassifier.Action.FAIL_PLATFORM_CHANNEL);
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 403))
                .isEqualTo(FailureClassifier.Action.FAIL_PLATFORM_CHANNEL);
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 404))
                .isEqualTo(FailureClassifier.Action.FAIL_PLATFORM_CHANNEL_MODEL);
    }

    @Test
    void 首字节前用户参数错误() {
        for (int status : new int[] {400, 413, 422}) {
            assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, status))
                    .as("status " + status).isEqualTo(FailureClassifier.Action.FAIL_USER);
        }
    }

    @Test
    void 编码失败切换且首字节后一律流失败() {
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.ENCODE, null))
                .isEqualTo(FailureClassifier.Action.SWITCH);
        assertThat(classifier.classify(FailureClassifier.Phase.AFTER_FIRST_BYTE, FailureClassifier.Cause.NETWORK, null))
                .isEqualTo(FailureClassifier.Action.FAIL_STREAM);
    }
}
```

- [x] **Step 2：运行 `mvn -q test -Dtest=FailureClassifierTest`，预期编译失败**

- [x] **Step 3：实现 `FailureClassifier`**

```java
package com.uwork.server.gateway;

/** 失败处置矩阵（软件设计 §6.5.2）：阶段×原因×状态码 → 动作；不含退避与健康度。 */
public final class FailureClassifier {

    public enum Phase {
        BEFORE_FIRST_BYTE,
        AFTER_FIRST_BYTE
    }

    public enum Cause {
        NETWORK,
        HTTP,
        ENCODE
    }

    public enum Action {
        RETRY_SAME,
        SWITCH,
        FAIL_USER,
        FAIL_PLATFORM_CHANNEL,
        FAIL_PLATFORM_CHANNEL_MODEL,
        FAIL_STREAM
    }

    public Action classify(Phase phase, Cause cause, Integer httpStatus) {
        if (phase == Phase.AFTER_FIRST_BYTE) {
            return Action.FAIL_STREAM;
        }
        if (cause == Cause.ENCODE) {
            return Action.SWITCH;
        }
        if (cause == Cause.NETWORK) {
            return Action.RETRY_SAME;
        }
        int status = httpStatus == null ? 0 : httpStatus;
        if (status == 401 || status == 403) {
            return Action.FAIL_PLATFORM_CHANNEL;
        }
        if (status == 404) {
            return Action.FAIL_PLATFORM_CHANNEL_MODEL;
        }
        if (status == 408 || status == 429 || status >= 500) {
            return Action.RETRY_SAME;
        }
        return Action.FAIL_USER;
    }
}
```

- [x] **Step 4：运行 `mvn -q test -Dtest=FailureClassifierTest`，预期 PASS**

- [x] **Step 5：提交** `feat(gateway): 失败处置分类器`

---

## Task B2：`Backoff`

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/Backoff.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/BackoffTest.java`

**Interfaces:**
- Produces: `interface Backoff.Sleeper { void sleep(Duration d) throws InterruptedException; }`；构造 `Backoff()`（Spring 用，`Thread::sleep`＋随机抖动）与 `Backoff(Sleeper sleeper, DoubleSupplier jitter)`（测试用，jitter 取 0～1）；`Duration delayFor(int attempt, String retryAfterHeader)`（attempt 从 0 起）；`void pause(int attempt, String retryAfterHeader) throws InterruptedException`。常量 `BASE=500ms`、`MAX=8s`、`RETRY_AFTER_MAX=30s`。

- [x] **Step 1：写失败测试 `BackoffTest`**

```java
package com.uwork.server.gateway;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.Test;

class BackoffTest {

    @Test
    void 指数退避带抖动且封顶() {
        Backoff backoff = new Backoff(d -> {}, () -> 0.5);
        assertThat(backoff.delayFor(0, null)).isEqualTo(Duration.ofMillis(500));
        assertThat(backoff.delayFor(1, null)).isEqualTo(Duration.ofSeconds(1));
        assertThat(backoff.delayFor(2, null)).isEqualTo(Duration.ofSeconds(2));
        assertThat(backoff.delayFor(3, null)).isEqualTo(Duration.ofSeconds(4));
        assertThat(backoff.delayFor(4, null)).isEqualTo(Duration.ofSeconds(8));
        assertThat(backoff.delayFor(9, null)).isEqualTo(Duration.ofSeconds(8));
    }

    @Test
    void RetryAfter优先不抖动封顶三十秒且非法值回退退避() {
        Backoff backoff = new Backoff(d -> {}, () -> 0.5);
        assertThat(backoff.delayFor(0, "2")).isEqualTo(Duration.ofSeconds(2));
        assertThat(backoff.delayFor(3, "120")).isEqualTo(Duration.ofSeconds(30));
        assertThat(backoff.delayFor(1, "later")).isEqualTo(Duration.ofSeconds(1));
        assertThat(backoff.delayFor(0, "-5")).isEqualTo(Duration.ofMillis(500));
    }

    @Test
    void pause把延迟交给休眠器() throws Exception {
        List<Duration> slept = new ArrayList<>();
        Backoff backoff = new Backoff(slept::add, () -> 0.5);
        backoff.pause(0, null);
        backoff.pause(1, "3");
        assertThat(slept).containsExactly(Duration.ofMillis(500), Duration.ofSeconds(3));
    }

    @Test
    void 抖动落在正负百分之二十内() {
        assertThat(new Backoff(d -> {}, () -> 0.0).delayFor(0, null)).isEqualTo(Duration.ofMillis(400));
        assertThat(new Backoff(d -> {}, () -> 1.0).delayFor(0, null)).isEqualTo(Duration.ofMillis(600));
    }
}
```

- [x] **Step 2：运行 `mvn -q test -Dtest=BackoffTest`，预期编译失败**

- [x] **Step 3：实现 `Backoff`**

```java
package com.uwork.server.gateway;

import java.security.SecureRandom;
import java.time.Duration;
import java.util.function.DoubleSupplier;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

/** 重试间隔：500 毫秒起倍增、上限 8 秒、抖动 ±20%，尊重 Retry-After（上限 30 秒）；常量不设配置面。 */
@Component
public class Backoff {

    public static final Duration BASE = Duration.ofMillis(500);
    public static final Duration MAX = Duration.ofSeconds(8);
    public static final Duration RETRY_AFTER_MAX = Duration.ofSeconds(30);

    /// 休眠器抽象：生产用 Thread.sleep，测试注入记录器
    public interface Sleeper {
        void sleep(Duration duration) throws InterruptedException;
    }

    private final Sleeper sleeper;
    private final DoubleSupplier jitter;

    @Autowired
    public Backoff() {
        this(Thread::sleep, new SecureRandom()::nextDouble);
    }

    public Backoff(Sleeper sleeper, DoubleSupplier jitter) {
        this.sleeper = sleeper;
        this.jitter = jitter;
    }

    /** attempt 从 0 起；retryAfter 为非负秒数时优先（不抖动、封顶 30 秒），否则回退指数退避。 */
    public Duration delayFor(int attempt, String retryAfterHeader) {
        if (retryAfterHeader != null) {
            try {
                long seconds = Long.parseLong(retryAfterHeader.strip());
                if (seconds >= 0) {
                    return Duration.ofSeconds(Math.min(seconds, RETRY_AFTER_MAX.toSeconds()));
                }
            } catch (NumberFormatException ignored) {
                // 非 RFC 秒数格式（如 HTTP-date）按指数退避处理
            }
        }
        Duration base = BASE;
        for (int i = 0; i < attempt && base.compareTo(MAX) < 0; i++) {
            base = base.multipliedBy(2);
        }
        if (base.compareTo(MAX) > 0) {
            base = MAX;
        }
        return Duration.ofMillis(Math.round(base.toMillis() * (0.8 + 0.4 * jitter.getAsDouble())));
    }

    public void pause(int attempt, String retryAfterHeader) throws InterruptedException {
        sleeper.sleep(delayFor(attempt, retryAfterHeader));
    }
}
```

- [x] **Step 4：运行 `mvn -q test -Dtest=BackoffTest`，预期 PASS**

- [x] **Step 5：提交** `feat(gateway): 重试退避与 Retry-After`

---

## Task B3：`ChannelHealth`

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ChannelHealth.java`
- Test: `uwork-server/src/test/java/com/uwork/server/gateway/ChannelHealthTest.java`

**Interfaces:**
- Produces: `ChannelHealth(ClockHolder clock)`；`void recordFailure(String channelId, String upstreamModelId, boolean authFault)`（`upstreamModelId` 为 null 表示渠道级）、`void recordSuccess(String channelId)`、`boolean isCooling(String channelId)`、`boolean isCooling(String channelId, String upstreamModelId)`、`<T> List<T> order(List<T> candidates, Function<T, String> channelId, Function<T, String> modelId)`（健康在前，组内保持原序）。常量 `WINDOW=10min`、`THRESHOLD=3`、`COOLDOWN=60s`。

- [x] **Step 1：写失败测试 `ChannelHealthTest`（自带可推进时钟）**

```java
package com.uwork.server.gateway;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneId;
import java.time.ZoneOffset;
import java.util.List;
import org.junit.jupiter.api.Test;
import com.uwork.server.shared.ClockHolder;

class ChannelHealthTest {

    private static final class MutableClock extends Clock {
        private Instant now = Instant.parse("2026-11-28T00:00:00Z");

        void advance(Duration d) {
            now = now.plus(d);
        }

        @Override public ZoneId getZone() { return ZoneOffset.UTC; }
        @Override public Clock withZone(ZoneId zone) { return this; }
        @Override public Instant instant() { return now; }
    }

    private final MutableClock clock = new MutableClock();
    private final ChannelHealth health = new ChannelHealth(new ClockHolder(clock));

    @Test
    void 连续失败三次进入冷却且成功复位() {
        health.recordFailure("c1", null, false);
        health.recordFailure("c1", null, false);
        assertThat(health.isCooling("c1")).isFalse();
        health.recordFailure("c1", null, false);
        assertThat(health.isCooling("c1")).isTrue();
        health.recordSuccess("c1");
        assertThat(health.isCooling("c1")).isFalse();
    }

    @Test
    void 鉴权故障直接计满且六十秒后自动恢复() {
        health.recordFailure("c1", null, true);
        assertThat(health.isCooling("c1")).isTrue();
        clock.advance(Duration.ofSeconds(61));
        assertThat(health.isCooling("c1")).isFalse();
    }

    @Test
    void 模型级故障只冷却该组合() {
        health.recordFailure("c1", "m-404", false);
        health.recordFailure("c1", "m-404", false);
        health.recordFailure("c1", "m-404", false);
        assertThat(health.isCooling("c1", "m-404")).isTrue();
        assertThat(health.isCooling("c1", "m-other")).isFalse();
        assertThat(health.isCooling("c1")).isFalse();
    }

    @Test
    void 排序只把冷却候选后移且不剔除() {
        health.recordFailure("c2", null, true);
        List<String> ordered = health.order(List.of("c1", "c2", "c3"), c -> c, c -> "m");
        assertThat(ordered).containsExactly("c1", "c3", "c2");
    }
}
```

- [x] **Step 2：运行 `mvn -q test -Dtest=ChannelHealthTest`，预期编译失败**

- [x] **Step 3：实现 `ChannelHealth`**

```java
package com.uwork.server.gateway;

import com.uwork.server.shared.ClockHolder;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.Function;
import org.springframework.stereotype.Component;

/** 渠道健康度（软件设计 §6.5.5）：内存态滑动窗口，只影响候选排序，不做硬门。 */
@Component
public class ChannelHealth {

    public static final Duration WINDOW = Duration.ofMinutes(10);
    public static final int THRESHOLD = 3;
    public static final Duration COOLDOWN = Duration.ofSeconds(60);

    private final ClockHolder clock;
    private final Map<String, Deque<Instant>> failures = new ConcurrentHashMap<>();
    private final Map<String, Instant> coolingUntil = new ConcurrentHashMap<>();

    public ChannelHealth(ClockHolder clock) {
        this.clock = clock;
    }

    /** 记一次失败；authFault 为真直接进入冷却，否则窗口内累计到阈值进入冷却。 */
    public void recordFailure(String channelId, String upstreamModelId, boolean authFault) {
        String key = key(channelId, upstreamModelId);
        Instant now = clock.now();
        Deque<Instant> window = failures.computeIfAbsent(key, k -> new ArrayDeque<>());
        window.addLast(now);
        while (!window.isEmpty() && window.peekFirst().isBefore(now.minus(WINDOW))) {
            window.removeFirst();
        }
        if (authFault || window.size() >= THRESHOLD) {
            coolingUntil.put(key, now.plus(COOLDOWN));
        }
    }

    /** 成功（含探活成功）复位该渠道及其全部模型级状态。 */
    public void recordSuccess(String channelId) {
        String prefix = channelId + "\u0000";
        failures.keySet().removeIf(k -> k.equals(channelId) || k.startsWith(prefix));
        coolingUntil.keySet().removeIf(k -> k.equals(channelId) || k.startsWith(prefix));
    }

    public boolean isCooling(String channelId) {
        return isCooling(channelId, null);
    }

    public boolean isCooling(String channelId, String upstreamModelId) {
        Instant until = coolingUntil.get(key(channelId, upstreamModelId));
        return until != null && until.isAfter(clock.now());
    }

    /** 健康候选在前、冷却候选在后，两组内部保持传入顺序；全部冷却时顺序不变。 */
    public <T> List<T> order(List<T> candidates, Function<T, String> channelId, Function<T, String> modelId) {
        List<T> healthy = new ArrayList<>();
        List<T> cooling = new ArrayList<>();
        for (T candidate : candidates) {
            String id = channelId.apply(candidate);
            (isCooling(id) || isCooling(id, modelId.apply(candidate)) ? cooling : healthy).add(candidate);
        }
        healthy.addAll(cooling);
        return List.copyOf(healthy);
    }

    private static String key(String channelId, String upstreamModelId) {
        return upstreamModelId == null ? channelId : channelId + "\u0000" + upstreamModelId;
    }
}
```

- [x] **Step 4：运行 `mvn -q test -Dtest=ChannelHealthTest`，预期 PASS**

- [x] **Step 5：`ChannelProbeService.probe` 在 `admin.recordProbe(channel.id(), result);` 之后追加 `if (result.ok()) { health.recordSuccess(channel.id()); }`，构造器注入 `ChannelHealth`**

- [x] **Step 6：运行 `mvn -q test -Dtest='ChannelAdminIT' -Dgroups=it -Dsurefire.exclude.it=`，预期 PASS**

- [x] **Step 7：提交** `feat(gateway): 渠道健康度（内存态、仅排序）`

---

## Task B4：`AttemptRunner` 候选尝试环（含错误摘要与新错误码）

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/AttemptRunner.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/api/ApiError.java`（新增 `GATEWAY_UPSTREAM_REJECTED`，删除 `GATEWAY_UPSTREAM_ERROR`）
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayController.java`（删除 `sendWithFailover`、`replayMarker` 暂不动、`SentAttempt` 迁入 `AttemptRunner`；构造器注入 `AttemptRunner`）
- Delete: `uwork-server/src/main/java/com/uwork/server/gateway/ErrorClassifier.java`
- Modify: `uwork-server/src/test/java/com/uwork/server/it/FailoverIT.java`（改写「上游直传类错误不切换」，新增 401/429/404 用例）
- Create: `uwork-server/src/test/java/com/uwork/server/gateway/AttemptRunnerTest.java`；Delete: `GatewayControllerTest.java`

**Interfaces:**
- Consumes: `FailureClassifier.classify`、`Backoff.pause`、`ChannelHealth`、`AdmissionService.{markAttemptFailed, recordSwitchAttempt, decryptKey}`、`GuardService.admitCall(String replyId, String requestId)`、`UpstreamClient.send(String baseUrl, String apiKey, byte[] body, boolean stream, boolean anthropicProtocol, Duration timeout)`、`ChannelAdapterService.resolve(ChannelRow)`、`AuditService.appendSystem(String actorId, String action, String subjectType, String subjectId, Map before, Map after)`、`GatewayMetrics`。
- Produces: `record AttemptRunner.SentAttempt(UpstreamClient.UpstreamResponse response, int retrySeq, ChannelRepository.ChannelRow channel)`；`SentAttempt run(Admission adm, List<ChannelRouter.Candidate> candidates, Function<ChannelRouter.Candidate, byte[]> encoder, boolean stream, boolean anthropicProtocol) throws InterruptedException`。

- [x] **Step 1：`ApiError` 新增 `public static final String GATEWAY_UPSTREAM_REJECTED = "GATEWAY_UPSTREAM_REJECTED"; // §6.9（2026-11-28）`，删除 `GATEWAY_UPSTREAM_ERROR` 常量行**

- [x] **Step 2：写失败测试 `AttemptRunnerTest`**

```java
package com.uwork.server.gateway;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.uwork.server.api.ApiException;
import com.uwork.server.api.ApiError;
import com.uwork.server.audit.AuditService;
import com.uwork.server.billing.GuardService;
import java.io.ByteArrayInputStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;

class AttemptRunnerTest {

    private AdmissionService admission = mock(AdmissionService.class);
    private ChannelAdapterService adapters = mock(ChannelAdapterService.class);
    private UpstreamClient upstream = mock(UpstreamClient.class);
    private GuardService guard = mock(GuardService.class);
    private AuditService audit = mock(AuditService.class);
    private GatewayMetrics metrics = mock(GatewayMetrics.class);
    private ChannelHealth health = new ChannelHealth(new com.uwork.server.shared.ClockHolder(java.time.Clock.systemUTC()));
    private List<Duration> slept = new ArrayList<>();
    private AttemptRunner runner = new AttemptRunner(admission, adapters, new FailureClassifier(),
            new Backoff(slept::add, () -> 0.5), health, upstream, guard, audit, metrics);
    private AdmissionService.Admission adm;

    @BeforeEach
    void setup() {
        adm = new AdmissionService.Admission("acct", "dev", "sess", "reply-1", "req-1", null, "up-m", "key",
                false, "deepseek-chat", "account", "acct", null, "digest", "{}");
        when(admission.recordSwitchAttempt(any(), any(), anyString())).thenReturn(1, 2, 3, 4);
        when(adapters.resolve(any())).thenReturn(new ChannelRuntimeConfig("https://up.invalid/v1", "openai", 1, 120_000, null));
    }

    @Test
    void 编码失败立即标记不计费并切到下一候选() throws Exception {
        ChannelRepository.ChannelRow first = channel("first");
        ChannelRepository.ChannelRow second = channel("second");
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any())).thenReturn(ok());
        AttemptRunner.SentAttempt sent = runner.run(adm, List.of(new ChannelRouter.Candidate(first, "up-m"), new ChannelRouter.Candidate(second, "up-m")),
                c -> "first".equals(c.channel().id()) ? throwEncode() : "{}".getBytes(StandardCharsets.UTF_8), true, false);
        assertThat(sent.channel().id()).isEqualTo("second");
        verify(admission).markAttemptFailed(eq("req-1"), eq(0), eq("ENCODE"), eq(null));
        verify(metrics).switchChannel();
    }

    @Test
    void 上游401冷却渠道写审计并切换() throws Exception {
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any()))
                .thenReturn(fail(401, "{\"error\":{\"message\":\"bad key\"}}", Map.of()))
                .thenReturn(ok());
        AttemptRunner.SentAttempt sent = runner.run(adm, List.of(new ChannelRouter.Candidate(channel("a"), "up-m"), new ChannelRouter.Candidate(channel("b"), "up-m")),
                c -> "{}".getBytes(StandardCharsets.UTF_8), false, false);
        assertThat(sent.channel().id()).isEqualTo("b");
        assertThat(health.isCooling("a")).isTrue();
        verify(audit).appendSystem(eq("gateway"), eq("gateway.channel_fault"), eq("model_channel"), eq("a"), any(), any());
        verify(metrics).channelFault("auth");
    }

    @Test
    void 上游429按RetryAfter退避后同渠道重试() throws Exception {
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any()))
                .thenReturn(fail(429, "{}", Map.of("retry-after", List.of("2"))))
                .thenReturn(ok());
        runner.run(adm, List.of(new ChannelRouter.Candidate(channel("a"), "up-m")), c -> "{}".getBytes(StandardCharsets.UTF_8), false, false);
        assertThat(slept).containsExactly(Duration.ofSeconds(2));
        verify(metrics).retry();
    }

    @Test
    void 上游400返回用户参数错误并透传脱敏摘要() throws Exception {
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any()))
                .thenReturn(fail(400, "{\"error\":{\"message\":\"context length exceeded: 9000 > 8192\",\"type\":\"invalid_request_error\"}}", Map.of()));
        assertThatThrownBy(() -> runner.run(adm, List.of(new ChannelRouter.Candidate(channel("a"), "up-m")), c -> "{}".getBytes(StandardCharsets.UTF_8), false, false))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> {
                    ApiException api = (ApiException) e;
                    assertThat(api.code()).isEqualTo(ApiError.GATEWAY_UPSTREAM_REJECTED);
                    assertThat(api.status()).isEqualTo(HttpStatus.BAD_REQUEST);
                    assertThat(api.getMessage()).contains("context length exceeded");
                });
        verify(upstream).send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any());
    }

    @Test
    void 全部候选404返回模型不存在() throws Exception {
        when(upstream.send(anyString(), anyString(), any(), anyBoolean(), anyBoolean(), any()))
                .thenReturn(fail(404, "{}", Map.of()));
        assertThatThrownBy(() -> runner.run(adm, List.of(new ChannelRouter.Candidate(channel("a"), "up-m")), c -> "{}".getBytes(StandardCharsets.UTF_8), false, false))
                .isInstanceOf(ApiException.class)
                .satisfies(e -> assertThat(((ApiException) e).code()).isEqualTo(ApiError.GATEWAY_MODEL_NOT_FOUND));
    }

    private static byte[] throwEncode() {
        throw new IllegalArgumentException("字段未登记");
    }

    private static ChannelRepository.ChannelRow channel(String id) {
        // record 是 final 类：Spring Boot 4 自带的 Mockito 内联 mock maker 可直接 mock
        ChannelRepository.ChannelRow row = mock(ChannelRepository.ChannelRow.class);
        when(row.id()).thenReturn(id);
        return row;
    }

    private static UpstreamClient.UpstreamResponse ok() {
        return new UpstreamClient.UpstreamResponse(200, "application/json",
                new ByteArrayInputStream("{}".getBytes(StandardCharsets.UTF_8)), java.net.http.HttpHeaders.of(Map.of(), (a, b) -> true));
    }

    private static UpstreamClient.UpstreamResponse fail(int status, String body, Map<String, List<String>> headers) {
        return new UpstreamClient.UpstreamResponse(status, "application/json",
                new ByteArrayInputStream(body.getBytes(StandardCharsets.UTF_8)), java.net.http.HttpHeaders.of(headers, (a, b) -> true));
    }
}
```

说明：`ChannelRuntimeConfig` 在 Task D1 之前仍是五参（含 `paramMapping`），测试里传 `null`；D1 之后改为四参并同步修改本测试的 `when(adapters.resolve(any()))` 行。

- [ ] ※未按原步骤达成 **Step 3：运行 `mvn -q test -Dtest=AttemptRunnerTest`，预期编译失败**（执行轮测试与实现同批落地，未单独跑红；复审轮补 4 例守护用例）

- [x] **Step 4：实现 `AttemptRunner`**

```java
package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.audit.AuditService;
import com.uwork.server.billing.GuardService;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.util.List;
import java.util.Map;
import java.util.function.Function;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

/** 候选尝试环：按健康度排序 → 逐候选编码发送 → 交失败分类器裁决；每次实际尝试独立 retry_seq 且先落库。 */
@Component
public class AttemptRunner {

    private static final ObjectMapper MAPPER = new ObjectMapper();
    private static final int ERROR_BRIEF_BYTES = 2048;
    private static final int ERROR_BRIEF_CHARS = 200;

    public record SentAttempt(UpstreamClient.UpstreamResponse response, int retrySeq, ChannelRepository.ChannelRow channel) {}

    public record Deps(AdmissionService admission, ChannelAdapterService adapters, FailureClassifier classifier,
            Backoff backoff, ChannelHealth health, UpstreamClient upstream, GuardService guard, AuditService audit,
            GatewayMetrics metrics) {}

    private final Deps deps;

    public AttemptRunner(AdmissionService admission, ChannelAdapterService adapters, FailureClassifier classifier,
            Backoff backoff, ChannelHealth health, UpstreamClient upstream, GuardService guard, AuditService audit,
            GatewayMetrics metrics) {
        this.deps = new Deps(admission, adapters, classifier, backoff, health, upstream, guard, audit, metrics);
    }

    public SentAttempt run(AdmissionService.Admission adm, List<ChannelRouter.Candidate> candidates,
            Function<ChannelRouter.Candidate, byte[]> encoder, boolean stream, boolean anthropicProtocol)
            throws InterruptedException {
        List<ChannelRouter.Candidate> ordered = deps.health().order(candidates, c -> c.channel().id(), ChannelRouter.Candidate::upstreamModelId);
        int index = 0;
        int sameChannelRetries = 0;
        int retrySeq = 0;
        boolean onlyModelFault = true;
        String lastError = null;
        while (true) {
            ChannelRouter.Candidate candidate = ordered.get(index);
            ChannelRuntimeConfig config = deps.adapters().resolve(candidate.channel());
            byte[] body;
            try {
                body = encoder.apply(candidate);
            } catch (RuntimeException e) {
                // 编码失败没有发生上游调用：不守卫复检，标记失败后直接切下一候选
                deps.admission().markAttemptFailed(adm.requestId(), retrySeq, "ENCODE", null);
                onlyModelFault = false;
                lastError = "ENCODE";
                index++;
                if (index >= ordered.size()) {
                    throw unavailable(lastError);
                }
                retrySeq = deps.admission().recordSwitchAttempt(adm, ordered.get(index).channel(), ordered.get(index).upstreamModelId());
                continue;
            }
            UpstreamClient.UpstreamResponse response = null;
            FailureClassifier.Cause cause = null;
            Integer status = null;
            String errorName = null;
            try {
                response = deps.upstream().send(config.baseUrl(), deps.admission().decryptKey(candidate.channel()), body,
                        stream, anthropicProtocol, Duration.ofMillis(config.timeoutMs()));
                status = response.statusCode();
                if (status < 200 || status >= 300) {
                    cause = FailureClassifier.Cause.HTTP;
                }
            } catch (Exception e) {
                cause = FailureClassifier.Cause.NETWORK;
                errorName = e.getClass().getSimpleName();
            }
            String channelId = candidate.channel().id();
            if (cause == null) {
                deps.health().recordSuccess(channelId);
                deps.metrics().attempt("ended", channelId);
                return new SentAttempt(response, retrySeq, candidate.channel());
            }
            String retryAfter = response == null ? null : response.headers().firstValue("retry-after").orElse(null);
            String brief = response == null ? null : readErrorBrief(response);
            int httpStatus = status == null ? -1 : status;
            deps.admission().markAttemptFailed(adm.requestId(), retrySeq, errorName == null ? "HTTP_" + status : errorName, status);
            deps.metrics().attempt("failed", channelId);
            lastError = errorName == null ? "HTTP_" + status : errorName;
            FailureClassifier.Action action = deps.classifier().classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, cause, status);
            switch (action) {
                case FAIL_USER -> throw new ApiException(ApiError.GATEWAY_UPSTREAM_REJECTED, HttpStatus.BAD_REQUEST,
                        "上游拒绝了请求" + (brief == null ? "" : "：" + brief)).withProperty("http_status", httpStatus);
                case FAIL_PLATFORM_CHANNEL -> {
                    deps.health().recordFailure(channelId, null, true);
                    deps.audit().appendSystem("gateway", "gateway.channel_fault", "model_channel", channelId, null,
                            Map.<String, Object>of("http_status", httpStatus, "reason", "auth"));
                    deps.metrics().channelFault("auth");
                    onlyModelFault = false;
                }
                case FAIL_PLATFORM_CHANNEL_MODEL -> {
                    deps.health().recordFailure(channelId, candidate.upstreamModelId(), false);
                    deps.audit().appendSystem("gateway", "gateway.channel_fault", "model_channel", channelId, null,
                            Map.<String, Object>of("http_status", httpStatus, "reason", "model",
                                    "upstream_model_id", candidate.upstreamModelId()));
                    deps.metrics().channelFault("model");
                }
                case RETRY_SAME -> {
                    onlyModelFault = false;
                    if (sameChannelRetries < config.maxRetries()) {
                        deps.metrics().retry();
                        deps.backoff().pause(sameChannelRetries, retryAfter);
                        retrySeq = deps.admission().recordSwitchAttempt(adm, candidate.channel(), candidate.upstreamModelId());
                        sameChannelRetries++;
                        continue;
                    }
                }
                default -> onlyModelFault = false;
            }
            index++;
            if (index >= ordered.size()) {
                throw onlyModelFault
                        ? new ApiException(ApiError.GATEWAY_MODEL_NOT_FOUND, HttpStatus.NOT_FOUND,
                                "候选渠道均无该上游模型（最后一次错误：" + lastError + "）")
                        : unavailable(lastError);
            }
            // 切换前重新检查轮次/余额/额度（PoC-5：已停止不得重试，耗尽不切换直接拒）
            deps.guard().admitCall(adm.replyId(), adm.requestId());
            deps.metrics().switchChannel();
            retrySeq = deps.admission().recordSwitchAttempt(adm, ordered.get(index).channel(), ordered.get(index).upstreamModelId());
        }
    }

    private static ApiException unavailable(String lastError) {
        return new ApiException(ApiError.GATEWAY_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                "无可用渠道/切换穷尽（最后一次错误：" + lastError + "）");
    }

    /** 读上游错误体首行的 message（截 200 字）；只用于回给客户端，绝不写日志。 */
    static String readErrorBrief(UpstreamClient.UpstreamResponse response) {
        try (InputStream in = response.body()) {
            byte[] buffer = new byte[ERROR_BRIEF_BYTES];
            int read = in.readNBytes(buffer, 0, ERROR_BRIEF_BYTES);
            JsonNode root = MAPPER.readTree(new String(buffer, 0, read, StandardCharsets.UTF_8));
            String message = root.path("error").path("message").isTextual() ? root.path("error").path("message").asString()
                    : root.path("message").isTextual() ? root.path("message").asString() : null;
            if (message == null) {
                return null;
            }
            String firstLine = message.lines().findFirst().orElse("");
            return firstLine.length() > ERROR_BRIEF_CHARS ? firstLine.substring(0, ERROR_BRIEF_CHARS) : firstLine;
        } catch (Exception e) {
            return null;
        }
    }
}
```

`Deps` 是私有记录，只承载九个依赖；record 分量在方法里以 `deps.guard()`、`deps.metrics()` 形式访问。循环末尾的切换（守卫复检＋记切换＋落新尝试）就是唯一的 `advance` 逻辑，直接内联在 `run` 里，不另设方法。

- [x] **Step 5：`GatewayController` 改用尝试环**：删除 `sendWithFailover` 方法、`SentAttempt` 记录、`ErrorClassifier`/`RetryPolicy` 字段；构造器参数 `ErrorClassifier classifier` 改为 `AttemptRunner attemptRunner`；原 `SentAttempt sent = sendWithFailover(adm, candidates, encodeCandidate, stream);` 改为 `AttemptRunner.SentAttempt sent = attemptRunner.run(adm, candidates, encodeCandidate, stream, anthropic);`；`callLog` 与 lambda 中对 `sent.channel()` 的引用保持不变。删除文件 `ErrorClassifier.java`（`RetryPolicy` 保留常量）。

- [x] **Step 6：`FailoverIT` 改写与新增用例**

把「上游直传类错误不切换」整段替换为：

```java
    @Test
    void 上游用户参数错误返回4xx不切换且透传脱敏摘要() throws Exception {
        seedCustomChannel("first", "deepseek", upstream.baseUrl(), "openai");
        seedCustomChannel("second", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        upstream.setFailResponse(400, "{\"error\":{\"message\":\"context length exceeded: 9000 > 8192\",\"type\":\"invalid_request_error\"}}", java.util.Map.of());

        MvcResult result = callExpectStatus(gatewayToken, replyId, "req-fo-4",
                "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", 400);
        assertThat(result.getResponse().getContentAsString()).contains("GATEWAY_UPSTREAM_REJECTED").contains("context length exceeded");
        assertThat(upstream.requestCount()).isEqualTo(1);
        Integer attempts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-fo-4'", Integer.class);
        assertThat(attempts).isEqualTo(1);
    }

    @Test
    void 上游401切换候选并冷却渠道写审计() throws Exception {
        try (FakeUpstreamServer bad = FakeUpstreamServer.start(); FakeUpstreamServer good = FakeUpstreamServer.start()) {
            bad.setFailResponse(401, "{\"error\":{\"message\":\"bad key\"}}", java.util.Map.of());
            seedCustomChannel("bad", "deepseek", bad.baseUrl(), "openai");
            seedCustomChannel("good", "deepseek", good.baseUrl(), "openai");
            precheck(replyId);
            String response = call(gatewayToken, replyId, "req-fo-401",
                    "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}");
            assertThat(response).contains("\"content\":\"hi\"");
            List<Map<String, Object>> records = jdbc.queryForList(
                    "SELECT retry_seq, status FROM business_gateway_call_record WHERE request_id = 'req-fo-401' ORDER BY retry_seq");
            assertThat(records).hasSize(2);
            assertThat(String.valueOf(records.get(0).get("status"))).isEqualTo("failed");
            Integer faults = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM system_audit_event WHERE action = 'gateway.channel_fault' AND subject_id = "
                            + "(SELECT id FROM business_model_channel WHERE name = 'bad')", Integer.class);
            assertThat(faults).isEqualTo(1);
        }
    }

    @Test
    void 上游429按RetryAfter退避后穷尽返回503() throws Exception {
        seedCustomChannel("only", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        upstream.setFailResponse(429, "{}", java.util.Map.of("retry-after", java.util.List.of("1")));
        long started = System.nanoTime();
        callExpectStatus(gatewayToken, replyId, "req-fo-429",
                "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}", 503);
        assertThat(java.time.Duration.ofNanos(System.nanoTime() - started)).isGreaterThanOrEqualTo(java.time.Duration.ofSeconds(1));
        assertThat(upstream.requestCount()).isEqualTo(2);
    }
```

（同渠道重试一次后切换，候选只有一个 → 穷尽 503；两次上游请求之间至少等 1 秒，证明 `Retry-After` 生效。）

- [x] **Step 7：运行 `mvn -q test -Dtest='AttemptRunnerTest'` 与 `mvn -q test -Dtest='FailoverIT,GatewayRecoveryIT,GatewayProxyIT,ByokGatewayIT,AnthropicGatewayIT' -Dgroups=it -Dsurefire.exclude.it=`，预期 PASS**

- [x] **Step 8：提交** `feat(gateway): 候选尝试环、上游错误分类处置与脱敏摘要`

---

## Task B5：重放 409 契约

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/api/ApiError.java`（新增 `BILLING_CALL_REPLAYED`）
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/ReplayResponder.java`
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/GatewayController.java`、`ByokGatewayController.java`（重放分支）
- Test: `FailoverIT` 新增用例；修正 `GatewayProxyIT`、`ByokGatewayIT`、`LedgerIT`、`ByokGatewayControllerTest` 中的重放断言

**Interfaces:**
- Produces: `ReplayResponder.replayed()` → `ApiException(BILLING_CALL_REPLAYED, 409)`。

- [x] **Step 1：`ApiError` 新增 `public static final String BILLING_CALL_REPLAYED = "BILLING_CALL_REPLAYED"; // §6.9（2026-11-28 重放契约）`**

- [x] **Step 2：在 `FailoverIT` 新增用例**

```java
    @Test
    void 同request_id重放返回409() throws Exception {
        seedCustomChannel("first", "deepseek", upstream.baseUrl(), "openai");
        precheck(replyId);
        String body = "{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}";
        call(gatewayToken, replyId, "req-fo-replay", body);
        MvcResult replayed = callExpectStatus(gatewayToken, replyId, "req-fo-replay", body, 409);
        assertThat(replayed.getResponse().getContentAsString()).contains("BILLING_CALL_REPLAYED");
        assertThat(upstream.requestCount()).isEqualTo(1);
    }
```

- [x] **Step 3：运行 `mvn -q test -Dtest='FailoverIT#同request_id重放返回409' -Dgroups=it -Dsurefire.exclude.it=`，预期 FAIL（当前返回 200）**

- [x] **Step 4：实现 `ReplayResponder`**

```java
package com.uwork.server.gateway;

import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import org.springframework.http.HttpStatus;

/** 重放响应契约（软件设计 §6.3.3）：同 request_id 重放一律 409，不再返回 200 标记体。 */
public final class ReplayResponder {

    private ReplayResponder() {}

    public static ApiException replayed(String requestId) {
        return new ApiException(ApiError.BILLING_CALL_REPLAYED, HttpStatus.CONFLICT,
                "该请求已受理，拒绝重放：" + requestId);
    }
}
```

- [x] **Step 5：`GatewayController.serve` 把 `if (adm.replayed()) { ... return ResponseEntity.ok()...replayMarker... }` 整段替换为**

```java
        if (adm.replayed()) {
            metrics.replay();
            throw ReplayResponder.replayed(adm.requestId());
        }
```

删除 `replayMarker` 方法。`ByokGatewayController` 的同型分支同样替换（其 `metrics` 若未注入则只抛异常）。

- [x] **Step 6：运行 `mvn -q test -Dtest='FailoverIT,GatewayProxyIT,ByokGatewayIT,LedgerIT' -Dgroups=it -Dsurefire.exclude.it=` 与 `mvn -q test -Dtest='ByokGatewayControllerTest'`；把仍按 200 标记体断言的重放用例改为 409＋`BILLING_CALL_REPLAYED`（`grep -rn "replayed" uwork-server/src/test`），预期全部 PASS**

- [x] **Step 7：提交** `feat(gateway): 重放改回 409 显式错误码`

---

## Task B6：空闲超时默认 180 秒

**Files:**
- Modify: `uwork-server/src/main/java/com/uwork/server/gateway/UpstreamClient.java:47`（默认值）
- Create: `uwork-server/src/test/java/com/uwork/server/it/GatewayIdleIT.java`

- [x] **Step 1：`UpstreamClient` 的 `@Value("${uwork.upstream.body-idle-ms:60000}")` 改为 `@Value("${uwork.upstream.body-idle-ms:180000}")`**

- [x] **Step 2：写 `GatewayIdleIT`（属性注入 1000 毫秒空闲阈值）**

```java
package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.asyncDispatch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import java.util.List;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.TestPropertySource;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import com.uwork.server.mail.DevLogMailSender;

/** 体流空闲看守：阈值内慢首 token 不被杀，超阈值断流并按中断收尾。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
@TestPropertySource(properties = "uwork.upstream.body-idle-ms=1000")
class GatewayIdleIT extends ItBase {

    private static final String URL = "/api/v1/model-gateway/v1/chat/completions";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    private FakeUpstreamServer upstream;
    private String accessToken;
    private String gatewayToken;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        jdbc.update("DELETE FROM business_account");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        upstream = FakeUpstreamServer.start();
        var provisioned = GatewayProvision.registerLoginDeviceToken(mvc, jdbc, mailBox, "idle@example.com");
        accessToken = provisioned.accessToken();
        gatewayToken = provisioned.gatewayToken();
        String operatorToken = GatewayProvision.bootstrapOperator(mvc, jdbc);
        GatewayProvision.seedPrice(jdbc, 0.1);
        String accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        GatewayProvision.seedLot(jdbc, "lot00000000i", "account", accountId, "1000", false);
        GatewayProvision.seedChannel(mvc, jdbc, operatorToken, upstream.baseUrl());
    }

    @AfterEach
    void teardown() {
        upstream.stop();
    }

    @Test
    void 阈值内的慢首token不被杀() throws Exception {
        upstream.setSlowScript(frames(), 300);
        String response = relay("req-idle-1");
        assertThat(response).contains("[DONE]");
        assertThat(jdbc.queryForObject("SELECT status FROM business_gateway_call_record WHERE request_id = 'req-idle-1'", String.class))
                .isEqualTo("ended");
    }

    @Test
    void 超过阈值的空闲断流并按中断收尾() throws Exception {
        upstream.setSlowScript(frames(), 1500);
        String response = relay("req-idle-2");
        assertThat(response).doesNotContain("[DONE]");
        assertThat(jdbc.queryForObject("SELECT status FROM business_gateway_call_record WHERE request_id = 'req-idle-2'", String.class))
                .isEqualTo("interrupted");
    }

    private static List<String> frames() {
        return List.of(
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"a\"},\"finish_reason\":null}]}", "",
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{\"content\":\"b\"},\"finish_reason\":null}]}", "",
                "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"choices\":[{\"index\":0,\"delta\":{},\"finish_reason\":\"stop\"}]}", "",
                "data: [DONE]", "");
    }

    private String relay(String requestId) throws Exception {
        GatewayProvision.precheck(mvc, accessToken, "reply-" + requestId, "spc000000007");
        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", "reply-" + requestId)
                        .header("X-UWork-Request-Id", requestId)
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"deepseek-chat\",\"stream\":true,\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
                .andExpect(status().isOk()).andReturn();
        result = mvc.perform(asyncDispatch(result)).andReturn();
        return result.getResponse().getContentAsString();
    }
}
```

- [x] **Step 3：运行 `mvn -q test -Dtest='GatewayIdleIT' -Dgroups=it -Dsurefire.exclude.it=`，预期 PASS（第二条用例在改默认值前也会通过，因为属性覆盖了默认值；改默认值的验证由 `grep` 确认）**

- [x] **Step 4：`grep -n "body-idle-ms" uwork-server/src/main/java/com/uwork/server/gateway/UpstreamClient.java`，预期含 `180000`**

- [x] **Step 5：提交** `feat(gateway): 体流空闲超时默认 180 秒并补慢首 token 测试`

---

## Task B7：内核关闭 SDK 自动重试

**Files:**
- Modify: `uwork-client/backend/uwork_kernel/billing_round.py`（`GatewayChatModel.__init__`）、`uwork-client/backend/uwork_kernel/custom_models.py`（`ByokAnthropicGatewayModel.__init__`）
- Create: `uwork-client/backend/tests/test_gateway_model_retries.py`

- [x] **Step 1：写失败测试**

```python
"""网关模型客户端关闭 SDK 自动重试（软件设计 §6.3.3 重放契约的前提）。"""

from __future__ import annotations

from typing import Any

import pytest

from uwork_kernel import billing_round, custom_models
from uwork_kernel.billing_round import GatewayChatModel, GatewayCredential


def test_gateway_chat_model_defaults_max_retries_to_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(billing_round.OpenAIChatModel, "__init__", fake_init)
    GatewayChatModel(credential=GatewayCredential(api_key="sk-not-placeholder"), model_name="m")
    assert captured["max_retries"] == 0


def test_gateway_chat_model_keeps_explicit_max_retries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(billing_round.OpenAIChatModel, "__init__", fake_init)
    GatewayChatModel(credential=GatewayCredential(api_key="sk-not-placeholder"), model_name="m", max_retries=2)
    assert captured["max_retries"] == 2


def test_byok_anthropic_gateway_model_defaults_max_retries_to_zero(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, Any] = {}
    monkeypatch.setattr(custom_models, "_row_of", lambda _id: _StubRow())

    def fake_init(self: Any, **kwargs: Any) -> None:
        captured.update(kwargs)

    monkeypatch.setattr(custom_models.AnthropicChatModel, "__init__", fake_init)
    credential = custom_models.ByokAnthropicGatewayCredential(api_key="sk-not-placeholder")  # type: ignore[call-arg]
    custom_models.ByokAnthropicGatewayModel(credential=credential)
    assert captured["max_retries"] == 0


class _StubRow:
    context_size = 100000
    id = "row-1"
```

- [x] **Step 2：运行 `cd uwork-client/backend && uv run pytest tests/test_gateway_model_retries.py -q`，预期前两条与第三条 FAIL（`KeyError: 'max_retries'`）**

- [x] **Step 3：`billing_round.py` 的 `GatewayChatModel.__init__` 在 `kwargs.setdefault("context_size", 100000)` 之后追加**

```python
        kwargs.setdefault("max_retries", 0)
```

`custom_models.py` 的 `ByokAnthropicGatewayModel.__init__` 在 `kwargs.setdefault("context_size", row.context_size)` 之后追加同一行。

- [x] **Step 4：运行 `uv run pytest tests/test_gateway_model_retries.py -q`，预期 PASS；再运行 `make kernel-test`、`make kernel-lint`，预期绿**

- [x] **Step 5：提交** `fix(kernel): 网关模型客户端关闭 SDK 自动重试`

---

## Task D1：删除逐渠道白名单

**Files:**
- Create: `uwork-server/src/main/java/com/uwork/server/gateway/Protocol.java`
- Delete: `uwork-server/src/main/java/com/uwork/server/gateway/ParamMapping.java`
- Modify: `GatewayCodec`（`encodeUpstream`/`encodeAnthropicUpstream` 去掉 `ParamMapping` 参数，删除 `whitelistEncode`）、`ChannelJson`（删除 `readParamMapping`、`validateParamMappingInput` 及相关解析）、`ChannelAdapterService`（删 `CUSTOM_OPENAI_FIELDS`、`CUSTOM_ANTHROPIC_FIELDS`，`resolveCustom` 不再构造 `ParamMapping`）、`ChannelAdapterDefinition`（删 `paramMapping` 与 `thinking`）、`ChannelRuntimeConfig`（删 `paramMapping`）、`ChannelUpstreamRequest`、`UpstreamClient`、`ChannelModelSyncService`、`ByokModelsController`、`ByokGatewayController`、`GatewayController`（编码闭包与干跑）、`ModelAdapterService`（删 `providerFields` 检查）、`AttemptRunner`（删干跑相关分支无需：它本就逐候选编码）、`src/main/resources/db/channel_param_mapping_seeds.json`（每条去掉 `param_mapping` 与 `thinking`）
- Test: 更新 `GatewayCodecTest`、`ChannelAdapterServiceTest`、`ChannelModelSyncServiceTest`、`AttemptRunnerTest`（`ChannelRuntimeConfig` 四参）；`FailoverIT` 删除「六供应商paramMapping种子数据结构合法」，新增 `GoldenRequestIT`

**Interfaces:**
- Produces: `final class Protocol { public static final String OPENAI = "openai"; public static final String ANTHROPIC = "anthropic"; }`；`GatewayCodec.encodeUpstream(GatewayChatRequest request, String upstreamModelId)`、`encodeAnthropicUpstream(AnthropicMessagesRequest request, String upstreamModelId)`；`ChannelRuntimeConfig(String baseUrl, String protocol, int maxRetries, int timeoutMs)`；`ChannelAdapterDefinition(provider, label, baseUrl, protocol, maxRetries, timeoutMs)`。

- [x] **Step 1：写 `src/test/resources/poc1_golden_requests.json`（六家各一组已验证字段的请求体）**

```json
{
  "dashscope": {"model": "qwen-plus", "messages": [{"role": "user", "content": "hi"}], "stream": true, "enable_thinking": true, "thinking_budget": 4096, "tools": [{"type": "function", "function": {"name": "f", "parameters": {"type": "object"}}}]},
  "deepseek": {"model": "deepseek-chat", "messages": [{"role": "user", "content": "hi"}], "stream": true, "reasoning_effort": "high"},
  "zhipu": {"model": "glm-4-flash", "messages": [{"role": "user", "content": "hi"}], "stream": true, "enable_thinking": true, "thinking_budget": 4096, "reasoning_effort": "high"},
  "moonshot": {"model": "kimi-k2", "messages": [{"role": "user", "content": "hi"}], "stream": true, "reasoning_effort": "high", "enable_thinking": true},
  "minimax": {"model": "MiniMax-M2", "messages": [{"role": "user", "content": "hi"}], "stream": true, "thinking_enable": true, "thinking": {"type": "adaptive"}},
  "openai": {"model": "gpt-4o-mini", "messages": [{"role": "user", "content": "hi"}], "stream": true, "reasoning_effort": "high", "response_format": {"type": "json_object"}}
}
```

- [x] **Step 2：写 `GoldenRequestIT`（纯编解码，不打上游；标记 it 以便与网关用例同门运行）**

```java
package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;
import com.uwork.server.gateway.GatewayCodec;
import com.uwork.server.gateway.GatewayChatRequest;

/** PoC-1 金样本：六家预设已验证字段经入口白名单与上游编码后全部保留（替代逐渠道白名单的流程门）。 */
@Tag("it")
class GoldenRequestIT {

    @Test
    void 六家金样本请求字段全部保留() throws Exception {
        ObjectMapper mapper = new ObjectMapper();
        GatewayCodec codec = new GatewayCodec();
        List<String> providers = new ArrayList<>();
        try (InputStream in = getClass().getResourceAsStream("/poc1_golden_requests.json")) {
            JsonNode root = mapper.readTree(in);
            for (Map.Entry<String, JsonNode> entry : root.properties()) {
                providers.add(entry.getKey());
                GatewayChatRequest request = codec.decode(entry.getValue().toString().getBytes(java.nio.charset.StandardCharsets.UTF_8));
                byte[] encoded = codec.encodeUpstream(request, "upstream-" + entry.getKey());
                JsonNode body = mapper.readTree(encoded);
                for (Map.Entry<String, JsonNode> field : entry.getValue().properties()) {
                    if (!"model".equals(field.getKey())) {
                        assertThat(body.has(field.getKey())).as(entry.getKey() + "." + field.getKey()).isTrue();
                        assertThat(body.path(field.getKey())).as(entry.getKey() + "." + field.getKey()).isEqualTo(field.getValue());
                    }
                }
                assertThat(body.path("model").asText()).isEqualTo("upstream-" + entry.getKey());
            }
        }
        assertThat(providers).containsExactlyInAnyOrder("dashscope", "deepseek", "zhipu", "moonshot", "minimax", "openai");
    }
}
```

- [ ] ※未按原步骤达成 **Step 3：运行 `mvn -q test -Dtest='GoldenRequestIT' -Dgroups=it -Dsurefire.exclude.it=`，预期编译失败（`encodeUpstream` 仍为三参）**（测试与实现同批落地，未单独跑红）

- [x] **Step 3a：`GatewayController.serve` 删除准入前的干跑块（`codec.encodeAnthropicUpstream(...)`/`encodeUpstream(...)` 对首候选的两行与 `firstConfig` 变量），编码闭包改为**

```java
        java.util.function.Function<Candidate, byte[]> encodeCandidate = anthropic
                ? candidate -> codec.encodeAnthropicUpstream(anthropicReq, candidate.upstreamModelId())
                : candidate -> codec.encodeUpstream(openaiReq, candidate.upstreamModelId());
```

- [x] **Step 4：实现 `Protocol`**

```java
package com.uwork.server.gateway;

/** 网关入口协议（软件设计 §6.5.4）：只有两种，精确匹配。 */
public final class Protocol {

    public static final String OPENAI = "openai";
    public static final String ANTHROPIC = "anthropic";

    private Protocol() {}
}
```

- [x] **Step 5：`GatewayCodec` 改签名并删白名单**

```java
    /** 上游请求体：DTO 已登记字段（非 null）＋上游模型名替换；白名单即 DTO 字段面。 */
    public byte[] encodeUpstream(GatewayChatRequest request, String upstreamModelId) {
        Map<String, Object> out = new LinkedHashMap<>(presentFields(request));
        out.put("model", upstreamModelId);
        return lenient.writeValueAsBytes(out);
    }

    /** Anthropic 上游请求体：同一语义。 */
    public byte[] encodeAnthropicUpstream(AnthropicMessagesRequest request, String upstreamModelId) {
        Map<String, Object> out = new LinkedHashMap<>();
        if (request.messages() != null) out.put("messages", request.messages());
        if (request.system() != null) out.put("system", request.system());
        if (request.max_tokens() != null) out.put("max_tokens", request.max_tokens());
        if (request.stream() != null) out.put("stream", request.stream());
        if (request.thinking() != null) out.put("thinking", request.thinking());
        if (request.temperature() != null) out.put("temperature", request.temperature());
        if (request.top_p() != null) out.put("top_p", request.top_p());
        out.put("model", upstreamModelId);
        return lenient.writeValueAsBytes(out);
    }
```

删除 `whitelistEncode` 方法与 `ParamMapping` 的 import。

- [x] **Step 6：其余引用逐个替换**（用 `grep -rn "ParamMapping" uwork-server/src` 清零为准）

- `ChannelRuntimeConfig` → `record ChannelRuntimeConfig(String baseUrl, String protocol, int maxRetries, int timeoutMs) {}`
- `ChannelAdapterDefinition` → 删去 `ParamMapping paramMapping, String thinking` 两个分量
- `ChannelAdapterService`：删两张 `CUSTOM_*` 表；`resolve(...)` 构造 `ChannelRuntimeConfig` 时去掉 `adapter.paramMapping()`；`resolveCustom` 改为 `new ChannelRuntimeConfig(baseUrl, protocol, RetryPolicy.DEFAULT_MAX_RETRIES, RetryPolicy.DEFAULT_TIMEOUT_MS)`；加载种子的循环删去 `ParamMapping mapping = ChannelJson.readParamMapping(...)`、协议一致性检查与 `mapping`、`thinking` 实参
- `ChannelJson`：删除 `readParamMapping`、`validateParamMappingInput`（及其私有辅助）
- `ChannelUpstreamRequest`、`UpstreamClient`、`ChannelModelSyncService`、`ByokModelsController`、`ByokGatewayController`：`ParamMapping.OPENAI/ANTHROPIC` → `Protocol.OPENAI/ANTHROPIC`；`config.paramMapping()` 实参删除
- `ModelAdapterService`：删除 `Set<String> providerFields = …` 与 `if (!providerFields.contains(field)) { throw … }` 块（保留 `GATEWAY_REQUEST_FIELDS` 检查）
- `AttemptRunnerTest.channel()` 无需改；`new ChannelRuntimeConfig(..., null)` 改为四参
- 种子 JSON：每条删去 `"param_mapping": {...}` 与 `"thinking": "..."`（注意逗号）
- 删除 `ParamMapping.java`

- [x] **Step 7：更新单测**：`GatewayCodecTest` 的 `encodeUpstream` 调用改为两参并删去 `new ParamMapping(...)`；`ChannelAdapterServiceTest` 的 `config.paramMapping().protocol()` 改为 `config.protocol()`；`ChannelModelSyncServiceTest` 的 `new ChannelRuntimeConfig(..., new ParamMapping(...))` 改为四参；`FailoverIT` 删除「六供应商paramMapping种子数据结构合法」整段

- [x] **Step 8：运行 `mvn -q test -Dtest='GatewayCodecTest,ChannelAdapterServiceTest,ChannelModelSyncServiceTest,AttemptRunnerTest,UsageNormalizerTest'`、`mvn -q test -Dtest='GoldenRequestIT,FailoverIT,ChannelAdminIT,ChannelModelSyncIT,ModelAdminIT,ByokGatewayIT,AnthropicGatewayIT' -Dgroups=it -Dsurefire.exclude.it=`，预期 PASS**

- [x] **Step 9：有上游密钥的环境运行 `make poc-gateway`，预期 PASS；无密钥环境在提交信息里注明「PoC 未跑」**

- [x] **Step 10：提交** `refactor(gateway): 删除逐渠道透传白名单，白名单即入口 DTO 字段面`

---

## Task E1：收口验收

**Files:**
- Modify: `docs/design/model-gateway-relay-redesign-2026-11.md`（状态行与 §14）、`docs/reports/audit-model-gateway-design-2026-11.md`（§3 各 G 项末尾标注处置状态）、`docs/design/README.md`（设计稿状态）

- [ ] ※未按原步骤达成 **Step 1：`make check`，预期全绿**（kernel-test 段为 main 既有红，`make check` 在该段中断，按逐项单跑替代；见执行审核记录与设计稿 §14）

- [ ] ※未按原步骤达成 **Step 2：`make full-it`，预期全绿**（红全部为 main 既有与既有偶发，相对基线零新增；见执行审核记录与设计稿 §14）

- [x] **Step 3：有密钥环境 `make poc-gateway`（PoC-1/3/5 在新链路上复跑）；无密钥环境在收口报告里注明**

- [x] **Step 4：设计稿状态改为「已实施，验证证据见 §14」；审计报告 G-01～G-07、G-11～G-14 标「已处置」，G-08 标「登记未处置」，G-09、G-10 标「已登记风险／已调整默认值」；README 对应行同步**

- [x] **Step 5：提交** `docs(gateway): 中继链路重设计收口与审计处置状态`

---

## Self-Review

**1. Spec coverage**（对照设计稿）

| 设计稿节 | 覆盖任务 |
|---|---|
| §2 六组件 | C1（Metrics）、A5（访问日志）、A1（Normalizer）、B1（Classifier）、B2（Backoff）、B3（Health）、B4（AttemptRunner）、B5（ReplayResponder） |
| §3 数据流（任一候选可编码预检） | D1 Step 3a 删除干跑后由逐候选编码天然覆盖；编码失败切下一候选由 B4 覆盖 |
| §4 用量字段面 | A1＋A4 |
| §5 失败矩阵、脱敏摘要、空闲 180 秒、新错误码 | B4、B6、Task 0 Step 6 |
| §6 重放契约 | B5＋B7 |
| §7 可观测 | C1＋A5 |
| §8 减法清单（含 G-13 瑕疵） | B4 删 `ErrorClassifier`/占位异常；A2 删控制器静态 `MAPPER`；D1 删白名单；G-08 登记不动 |
| §9 内核改动 | B7 |
| §10 回写清单 | Task 0 |
| §11 测试 | 各任务测试＋E1 |
| §12 顺序 | 0→C1→C2→A1→A2→A3→A4→A5→B1→B2→B3→B4→B5→B6→B7→D1→E1（A5 依赖 A1，已排在 A 系之后） |

**2. Placeholder scan**：无 TBD/TODO；B4 Step 6 只保留最终用例（两个假上游的 401 切换、429 退避后穷尽），无草稿痕迹。

**3. Type consistency**：`SentAttempt` 在 A5 Step 5 扩为三分量（含 `channel`），B4 Step 5 迁入 `AttemptRunner` 时保持同名同分量，`callLog` 不需改；`ChannelRuntimeConfig` 在 B4 测试里是五参，D1 Step 7 改为四参并同步修改 `AttemptRunnerTest`；`AttemptRunner` 不再有 `advance` 方法，切换逻辑内联在 `run` 末尾。

---

## 执行审核记录（2026-11-29，基线停车轮）

> 本节由执行轮写入：§0 基线门红属 main，按任务书停车，17 个任务未开工。以下审核结论供恢复轮直接使用。

### 基线取证（阻断原因）
- `make check` 退出码 2，红在内核 pytest：6 failed + 4 errors（test_e2e_l1b / test_e2e_l5_client×2 / test_official_skeleton / test_runtime_auth×2；ERROR＝test_sentinel×4）。在主区自有环境复跑同批用例，失败集合逐项一致 → main 既有，非工作树环境假红。
  - ERROR 根因：`uwork_kernel.db.LocalSchemaError: business_space 缺少 color, icon`（200d398 合入的 UI 整改新增列，存量本地库未迁移）。
  - FAILED 根因（部分）：`MODEL_NOT_READY 缺少平台模型适配元数据`（test_e2e_l1b.py:430）——对应 main 提交 e283e7e/a3e49f1 清空模型适配种子。
- `make full-it` 退出码 2：519 例 3 失败＝OpsConsoleFlowIT.acceptanceFlowFromCleanDatabase（OpsConsoleFlowIT.java:71，迁移链计数 8≠6）、DualProductLineIT.noUnregisteredOrPushEndpoints、CloudSchemaIT.startupMigrationBuildsAllTables。均与中继链路无关。

### 计划核对结论（签名级全部命中）
- 已逐项核对并确认：GatewayController（replayMarker/sendWithFailover/SentAttempt(2)/measuredObservedCredits/干跑块/静态 MAPPER）、FakeUpstreamServer（failStatus/setFailStatus/handleChat 失败分支/setSseScript/setSlowScript/requestCount）、GatewayProvision（seedPrice/seedChannel 三重载/precheck/registerLoginDeviceToken/bootstrapOperator/seedLot）、Admission 15 分量、recordSwitchAttempt/markAttemptFailed/decryptKey、GuardService.admitCall(replyId,requestId)、AuditService.appendSystem(6 参)、UpstreamClient 六参 send＋UpstreamResponse(4 分量)＋body-idle-ms 默认 60000、ApiError（GATEWAY_UPSTREAM_ERROR 在，两个新码未占用）、ApiException（code/status/withProperty）、ChannelRouter.Candidate(2)、MeteringEndpoint（A3 替换块与行号吻合）、AnthropicUsageAccumulator（normalizedUsageJson(MAPPER) 等）、ByokCallRepository.finish 解析块、ChannelRuntimeConfig 五参、ChannelAdapterDefinition（含 paramMapping/thinking）、RetryPolicy 常量、ChannelAdapterService（CUSTOM_*_FIELDS/resolveCustom/种子加载循环）、GATEWAY_REQUEST_FIELDS 由 DTO 反射派生、ModelAdapterService providerFields 块、ChannelJson.validateParamMappingInput 仅被 ParamMapping 自身调用。
- 非阻断差异两处（恢复轮按此落地）：
  1. `GatewayChatRequest` 无 `thinking` 分量（旧白名单 minimax 的 thinking 实际不可达——解码先行拒绝）；D1 金样本 minimax 含 `"thinking":{"type":"adaptive"}`，GoldenRequestIT 要过必须给 DTO 补 `Map<String,Object> thinking` 并加进 presentFields（GATEWAY_REQUEST_FIELDS 反射自动跟随）。
  2. D1 文件清单漏列 `ChannelPresetService`（消费 `adapter.thinking()`）与 `ChannelPresetView`、`ChannelAdminIT` 预设断言（containsExactlyInAnyOrder("provider","label","thinking")）：删 thinking 分量时三处同步收窄。

### 用户裁定（2026-11-29，停车后）
- 上一轮因基线门红停车；用户裁定：基线红属 main 且与本任务无关（在途改动为客户端 UI），**不再作为停车条件，完整实施全部 17 个任务**，仍以闲时任务（GLM-5.3）执行。原任务书「基线红属 main → 停止」条款作废，其余条款（终裁不翻案、歧义处置、人工环节剔除、提交纪律）全部有效。
- 由此派生的验收口径：基线红清单（见上节）登记为「既有红，未处置」；通过判据＝相对基线无新增失败，且已在清单内的用例其失败原因不得因本次改动而扩大（如 DualProductLineIT.noUnregisteredOrPushEndpoints 需确认未把新增 actuator 端点计为未登记端点）。`make check` 会在 kernel-test 处中断，收口时逐项单跑 guardrails、paths-check、kernel-test、kernel-lint、client-check、console-check、cloud-test、full-it 并记录真实退出码。
- 现场补证：提交钩子只有 commit-msg（GUARDRAIL-01 格式检查），无 pre-commit；GUARDRAIL-16 现行口径为总量不设限、单文件 ≤400，billing_round.py 345 行、custom_models.py 206 行，B7 各加一行不触线。
- Task 0 落地时的补充留痕（2026-11-29）：`GATEWAY_UPSTREAM_ERROR` 在主代码有六处使用，B4 只覆盖 GatewayController 一处；其余五处（ChannelModelSyncService 两处、ChannelPreflightService、ByokGatewayController、ByokModelsController）在 B4 删除常量的同一提交里最小等价替换为已登记的 `GATEWAY_CHANNEL_UNAVAILABLE`（保持 502→503 与 http_status 附加属性语义），相应测试断言（ByokGatewayIT、ChannelAdminIT、ChannelModelSyncIT 等）同步改码不改口径；software-design §6.9 BYOK 段错误码清单同步去掉该码（计划漏列，设计自洽性修正）。
- Task C1 落地时的补充留痕（2026-11-29）：①Boot 4.1 的 actuator 端点在 management 子上下文，MockMvc（主上下文）无该映射（404 实证），GatewayObservabilityIT 改用 RANDOM_PORT＋JDK HttpClient 直打真实端口，断言不变（200＋含 jvm_）；②TestRestTemplate 需引 spring-boot-restclient 模块（项目用 OkHttp 不引），弃用；③`src/test/resources/application.yml` 整体遮蔽主配置，management 暴露面须在测试配置同步登记，已加同块；④@AutoConfigureMockMvc 的包路径按本仓 FailoverIT 用 org.springframework.boot.webmvc.test.autoconfigure（后因①改为 RANDOM_PORT 形制，该注解不再需要）。
- Task A1/A2 落地时的补充留痕（2026-11-29）：①UsageNormalizerTest 里 `normalize(null)` 在 (String)/(JsonNode) 两重载间歧义，改为 `normalize((String) null)`；②计划漏列 `ByokGatewayController:226` 的 Anthropic 用量归并（normalizedUsageJson 调用），A2 已同语义替换为 `current()`＋`UsageNormalizer.toOpenAiJson`（BYOK 用量解析改调归一点属设计既定范围）；③A2 给 GatewayController 构造器新增 UsageNormalizer 参数后，`GatewayControllerTest` 的旧 10 参构造调用以 `new UsageNormalizer()` 最小适配（该测试由 B4 删除，届时消失）。
- Task A3 落地时的补充留痕（2026-11-29）：①appendLateUsage 的 measured 判据加 `usage.input() == null` 防御（anthropic 分支在 input_tokens 非数值时会 MEASURED＋null input，直进 long 解箱会 NPE，与设计「输入不可识别记 unknown」同向）；②ByokCallRepository.finish 同理加 `usage.input() != null` 守卫；③构造器注入 UsageNormalizer 后，`ByokCallIT` 两处 `new ByokCallRepository(jdbc)` 补 `new UsageNormalizer()` 适配；④A3 验证集外补跑 GatewayRecoveryIT（appendLateUsage 直接消费者）通过。
- Task A5 落地时的补充留痕（2026-11-29）：①计划 Step 5 的 `new SentAttempt(response, retrySeq, candidate)` 与三分量记录（第三分量 ChannelRow）不符，按候选实际类型改为 `candidate.channel()`；②GatewayControllerTest 构造调用随 13 参构造器补 `null, null`（accessLog/metrics 在该单测路径不触达，测试本体仍由 B4 删除）；③访问日志 ttfb_ms 暂记 null（PoC-3/延迟口径由 PoC 轮补测），与计划字段面一致。
- Task B4 落地时的补充留痕（2026-11-29）：①`GATEWAY_UPSTREAM_ERROR` 删除后全仓六处使用同步迁移为已登记的 `GATEWAY_CHANNEL_UNAVAILABLE`＋503（ChannelModelSyncService×2、ChannelPreflightService、ByokGatewayController、ByokModelsController），三测试文件断言与两处方法名（Returns502→Returns503 等）同步，ByokGatewayIT 探测用例 502→503；②计划写「删除 ErrorClassifier.java」与设计 §8（只删 SWITCHABLE＋占位 Exception）及 §范围（BYOK 不动）冲突：按设计保留该类、仅删死枚举 SWITCHABLE，BYOK 分类语义不变；③AttemptRunnerTest setup 补 `when(admission.decryptKey(any())).thenReturn("sk-it")`（漏桩致 anyString() 不匹配 null、send 返回 null 被 NPE 当网络错误）；④计划实现 ENCODE 分支缺 `metrics.switchChannel()`（与计划自身测试矛盾，按断言为准补上）；⑤计划实现切渠道时未重置 `sameChannelRetries`（恢复每渠道满预算的既有语义，候选穷尽 IT 期望 4 次失败的口径得以保持）；⑥FailureClassifier 补 `@Component`（AttemptRunner 注入需要）；⑦serve 对 `AttemptRunner.run` 的 InterruptedException 捕获（恢复中断标记＋503），计划未提及；⑧401 IT 因候选等权随机洗牌（ChannelRouter.route 内 Collections.shuffle）天然不定序：改为「good 先指 401 服务冷却→管理端 PATCH 换址恢复→再种 bad」，借健康度「冷却排尾」获得确定性 bad 首位，中继内 401→切换→成功与审计断言全保留；⑨401 的中继内切换语义另由 AttemptRunnerTest（mock、确定性）覆盖。
- Task B5 落地时的补充留痕（2026-11-29）：①GatewayProxyIT 的 callExpectStatus 返回 void，重放断言改手工 perform＋状态/正文双断言；②「相同request_id并发投递恰一次真实发送」按旧 200 回放契约写死（conflicts==0、ok==2N），按 B5 Step 6 的新契约口径改为 ok==N、conflicts==N（一方真实发送、另一方 409 BILLING_CALL_REPLAYED），上游恰 N 次不变；③ByokGatewayControllerTest「并发同请求落库冲突时回放在途标记」改为 assertThatThrownBy 断言 BILLING_CALL_REPLAYED＋409；④LedgerIT 的 replayed() 是账本服务层幂等标志（ConsumeResult 字段，非网关 200 标记体），不属于本任务改造面，保持不动。
- Task B6 落地时的补充留痕（2026-11-29）：①计划 setup 里 accountId 查询排在 bootstrapOperator 之后（此时已有 idle＋ops 两个账号，queryForObject 取到 2 行报错），挪到 bootstrapOperator 之前（与 FailoverIT 同序）；②@AutoConfigureMockMvc 用 Boot 4 的 org.springframework.boot.webmvc.test.autoconfigure 包路径（同 C1 留痕④）。
- Task B7 落地时的补充留痕（2026-11-29）：①改前后 make kernel-test 失败集合逐项一致（4 ERROR＋6 FAILED 全为登记的既有红），新增 test_gateway_model_retries.py 3 例全绿，零新增失败；②计划测试行 111 字符超 ruff 行宽 100，按仓库风格折行；两处 `kwargs.setdefault("max_retries", 0)` 的行内注释超宽改为上一行独立注释；③D1 偏差①的前置核实结论：已装 agentscope 2.0.12 的 OpenAI-chat 官方类把 thinking_enable 映射为 reasoning_effort（`_openai_chat/_model.py:277`），从不输出顶层 `thinking` 键；顶层 `thinking` 仅出现在 MiniMax 官方 Anthropic 协议类（走 /anthropic/v1/messages，AnthropicMessagesRequest 已有该字段）。给 GatewayChatRequest 补 thinking 分量不影响任何既有内核路径，只为 PoC-1 金样本的 minimax 已验证字段面保留入口容量。
- Task D1 落地时的补充留痕（2026-11-29）：①`GatewayChatRequest` 按 B7 留痕③结论补 `Map<String,Object> thinking` 分量＋presentFields 项，minimax 金样本按计划原文通过（GoldenRequestIT 绿）；②D1 漏列三处（ChannelPresetService、ChannelPresetView、ChannelAdminIT 预设断言 provider/label/thinking）已同步收窄为 provider/label；③ChannelAdapterService 种子加载循环改用 Protocol 常量做协议合法性检查（原协议一致性检查随 param_mapping 删除，非 openai/anthropic 仍拒绝）；④ChannelJson 仅保留 model_catalog 校验面（param_mapping 校验随消费方删除）；⑤ParamMapping 全仓引用清零后整文件删除；⑥种子 JSON 每条去掉 param_mapping 与 thinking（json 重写为两空格缩进）。
- Task E1 落地时的补充留痕（2026-11-29）：①cloud-test 首跑红＝ModelAdapterServiceTest.metadataFieldMissingFromProviderWhitelistFailsStartup（守卫对象即 D1 删除的供应商白名单）：按「不删用例、不改语义」改写为 metadataFieldMissingFromGatewayRequestFieldsFailsStartup（top_k 不在入口 DTO 面则启动失败，断言「网关入口」报错），随 b85363d 提交；②full-it 首跑较基线扩大两项、均属本任务引入并已修：DualProductLineIT 三例 ERROR＝@Autowired RequestMappingHandlerMapping 撞上 actuator 的 controllerEndpointHandlerMapping（改 @Qualifier("requestMappingHandlerMapping") 只扫业务映射），GatewayProxyIT.白名单外顶层字段显式400 的 n:2 子项守卫的是已删白名单旧行为（n 本就在 DTO 面，新契约应放行）改用 top_k 断言（4864768）；③修复后 DualProductLineIT.noUnregisteredOrPushEndpoints 恢复基线同形断言失败（未登记端点＝BYOK 四端点，先于本任务存在，登记为既有红未处置）；④收口门逐项单跑记录见设计稿 §14。

### 合并前系统化复审处置（2026-11-29）
用户要求「系统化复审一遍，没问题合并到 main」。复审以设计稿 §1～§14 为准逐条对照主源码全量 diff，并核查不变量、并发/资源/中断/隐私、跨端影响与文档陈旧表述。发现与处置如下（全部已修复并补守护用例；修复前对应断言均会红）。

| # | 级别 | 发现 | 处置 |
|---|---|---|---|
| R-1 | 正确性 | 健康度排序在准入之后（尝试环内）执行，而 retry_seq=0 的调用记录在准入时已绑定洗牌后的首候选：首候选冷却时实际先发给别的渠道，记录的渠道与冻结的供应商成本都对不上，违反 software-design §6.5.5「准入记录的首渠道、上游 ID 与成本必须等于实际首次发送」 | 排序前移到 `ChannelRouter.route`（洗牌后、准入前），尝试环按准入落库的候选序发送、不另行排序；FailoverIT 401 用例断言 retry_seq 0/1 的 channel_id |
| R-2 | 计量回归 | 流在最终 usage 帧前中断时，`"usage":null` 占位帧被 `extractUsageJson` 写成字面量 `"null"` 进 `final_usage_json`，挡住迟到用量回填 | 只存 JSON 对象形态的 usage，其余返回 null；MeteringIT 新增回归用例 |
| R-3 | 计量回归 | 实测行缺输出维度（如 Anthropic 流缺 message_delta 即 EOF）时 output 由旧口径的 0 变成 NULL，成本核算因 NULL 放弃 | MeteringEndpoint 实测行输出缺省记 0（与旧解析一致）；同上用例覆盖 |
| R-4 | 并发 | `ChannelHealth` 在 `computeIfAbsent` 之后裸改 `ArrayDeque`（非线程安全） | 窗口的追加/裁剪/计数收敛到 `ConcurrentHashMap.compute` 原子段；补并发与窗口用例 |
| R-5 | 时延 | 尝试环对所有失败都先读 2048 字节错误体：上游发完错误头后错误体停滞时，切换被拖到空闲超时（B6 后为 180 秒） | 失败响应体一律关闭；只有 FAIL_USER 读取错误体取摘要，其余立即处置；补「不读错误体」用例 |
| R-6 | 中断 | `InterruptedException` 被 `catch (Exception)` 当作网络错误吞掉后进入重试与退避 | 单独捕获、恢复中断标记、直接上抛；补用例 |
| R-7 | 不变量 | 编码失败引起的切换漏了守卫复检（设计 §5「切换前守卫复检不变」） | 恢复 `guard.admitCall`；补 verify |
| R-8 | 设计 §7 未交付 | `conflict`／`reject` 计数器、`channel_health` 仪表在生产中从不触发；`ttfb_ms` 恒为 null；尝试环终局失败（上游 400、候选穷尽）无访问日志与 `call.duration` | 控制器接通 conflict（准入冲突）与 reject（解码拒绝、上游拒绝）；健康度状态变化登记按需读取的仪表（`strongReference` 防 NaN）；`ttfb_ms`＝上游受理时延；`AttemptRunner.Failure` 携带尝试次数与最后渠道供访问日志使用；FailoverIT 补指标落表用例 |
| R-9 | 职责边界 | `UsageNormalizer` 承担了计价（设计 §2「不负责计价、落库」） | `credits/observeCredits` 移回控制器 `measuredObservedCredits`；归一点只识别与转换 |
| R-10 | 精度口径 | Anthropic 分支 `input_tokens` 在场但非数值时记 MEASURED＋null 输入（设计 §4「输入可识别＝measured」） | 输入非数值记 UNKNOWN；补两条金样本向量 |
| R-11 | 跨端 | 控制台供应商卡片渲染 `preset.thinking`（已删字段，说明静默变空）；控制台测试夹具仍用已删的 `GATEWAY_UPSTREAM_ERROR`/502 | `ChannelPreset` 去掉 thinking、卡片改为可选说明、夹具改 503＋`GATEWAY_CHANNEL_UNAVAILABLE`；`make console-check` 232 测试绿 |
| R-12 | 测试缺陷 | 既有「访问日志」用例的 SSE 脚本缺换行终止符，usage 帧从未被解析（precision 恒 unknown，旧断言只看 `[DONE]`） | 脚本补空行终止，断言 measured 与 token 数 |
| R-13 | 设计 §11 缺口 | 缺 404 契约与组合冷却、流式重放、零日志零审计扫描、指标落表等集成用例；缺 Anthropic 流式、健康度窗口/全冷却/仪表等单测 | 已补（FailoverIT 11 例、MeteringIT 8 例、网关单测 54 例） |
| R-14 | 文档 | 术语表「模型适配器」仍含参数映射、新术语未登记；software-design §6.5.1 图示/§6.5.3/§9 配置归属仍写「参数映射」；设计稿 §2/§3 的排序位置与本轮修正不符；计划 4 个步骤勾选失真 | 均已回写；本节登记 |

保留不动（已在执行审核记录登记、属设计范围裁定）：BYOK 通道沿用 `ErrorClassifier`（仅删死枚举 `SWITCHABLE`），因设计范围写明 BYOK 除用量解析外不动；`GATEWAY_UPSTREAM_ERROR` 的五处非中继用法迁移为 `GATEWAY_CHANNEL_UNAVAILABLE`＋503。
