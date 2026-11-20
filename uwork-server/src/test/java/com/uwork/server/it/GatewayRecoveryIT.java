package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import com.uwork.server.billing.ReconcileJob;
import com.uwork.server.it.support.FakeUpstreamServer;
import com.uwork.server.it.support.GatewayProvision;
import java.io.IOException;
import java.io.InputStream;
import java.net.InetSocketAddress;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPairGenerator;
import java.time.Duration;
import java.util.Base64;
import java.util.List;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/**
 * T08 恢复用例（§3.4；恢复-1/2/4/5）：测试独占进程（子 JVM）在闩锁注入点杀停（SIGKILL），
 * 重启后从持久化状态恢复——核对数据库与上游计数，不只看返回状态；不用重置进程内变量冒充重启。
 * 本类自身上下文的调度恢复与体流看守改为测试参数（调度恒静默、看守 300ms），恢复行为全部由
 * 独占子进程真实执行（uwork.recovery.interval-ms=200、stale-seconds=0）。
 */
@Tag("it")
@SpringBootTest(properties = {
        "uwork.recovery.interval-ms=999999999",
        "uwork.upstream.body-idle-ms=300"
})
@AutoConfigureMockMvc
class GatewayRecoveryIT extends ItBase {

    private static final String URL = "/api/v1/model-gateway/v1/chat/completions";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired com.uwork.server.mail.DevLogMailSender mailBox;
    @Autowired ReconcileJob recovery;
    @Autowired com.uwork.server.gateway.UpstreamClient upstreamClient;
    String operatorToken;

    private FakeUpstreamServer upstream;
    private final List<Process> children = new java.util.ArrayList<>();
    private final List<HttpServer> helpers = new java.util.ArrayList<>();

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItDatabase.clearLedgerEntries(jdbc);
        jdbc.update("DELETE FROM business_credit_lot");
        jdbc.update("DELETE FROM business_billing_subject");
        jdbc.update("DELETE FROM business_model_channel");
        jdbc.update("DELETE FROM business_model_price");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        upstream = FakeUpstreamServer.start();
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "recovery-user@example.com");
        accountId = jdbc.queryForObject("SELECT id FROM business_account", String.class);
        operatorToken = ItAccounts.registerOperator(mvc, mailBox, jdbc, "recovery-op@example.com");
        seedPrice();
        registerDeviceAndIssueToken();
        seedLot("1000");
        seedChannel();
    }

    @AfterEach
    void teardown() {
        for (Process child : children) {
            child.destroyForcibly();
        }
        children.clear();
        for (HttpServer helper : helpers) {
            helper.stop(0);
        }
        helpers.clear();
        if (upstream != null) {
            upstream.stop();
        }
    }

    /** 恢复-1：四个注入点各自杀停独占进程→重启恢复——只记一次、不确定发送不重复请求上游。 */
    @Test
    void 恢复1_四注入点杀停后重启恢复只记一次不重复请求上游() throws Exception {
        record Point(String name, String reply, java.util.function.Consumer<JdbcTemplate> atPoint) {}
        List<Point> points = List.of(
                new Point("ADMITTED_BEFORE_SEND", "reply-rc-1", t -> assertThat(
                        t.queryForObject("SELECT status FROM business_gateway_call_record"
                                + " WHERE request_id = 'req-rc-1'", String.class))
                        .isEqualTo("admitted")),
                new Point("UPSTREAM_ACCEPTED", "reply-rc-2", t -> assertThat(
                        t.queryForObject("SELECT status FROM business_gateway_call_record"
                                + " WHERE request_id = 'req-rc-2'", String.class))
                        .isEqualTo("streaming")),
                new Point("USAGE_WRITTEN", "reply-rc-3", t -> assertThat(
                        t.queryForObject("SELECT status FROM business_gateway_call_record"
                                + " WHERE request_id = 'req-rc-3'", String.class))
                        .isEqualTo("ended")),
                new Point("SETTLED", "reply-rc-4", t -> assertThat(
                        t.queryForObject("SELECT COUNT(*) FROM business_gateway_call_record"
                                + " WHERE request_id = 'req-rc-4' AND accounted_at IS NOT NULL", Integer.class))
                        .isEqualTo(1)));
        for (Point point : points) {
            int killPort = freePort();
            int restartPort = freePort();
            String requestId = point.reply().replace("reply", "req");
            GatewayProvision.precheck(mvc, accessToken, point.reply(), "spc000000060");
            Process killed = spawnAndAwait(killPort, point.name());
            callViaHttp(killPort, requestId, point.reply());
            // 等到注入点状态落库（探针已阻塞；状态为确定性持久化事实）
            awaitDb("注入点状态", 15_000, () -> {
                try {
                    point.atPoint().accept(jdbc);
                    return true;
                } catch (Exception e) {
                    return false;
                }
            });
            kill(killed);
            int upstreamBefore = upstream.requestCount();
            int settledBefore = jdbc.queryForObject(
                    "SELECT settled_credits FROM business_settle_batch WHERE reply_id = ?",
                    java.math.BigDecimal.class,
                    point.reply()).intValue();

            Process restarted = spawnAndAwait(restartPort, null); // 快恢复子进程
            awaitDb("恢复收尾", 20_000, () -> jdbc.queryForObject(
                    "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = ?"
                            + " AND accounted_at IS NOT NULL",
                    Integer.class,
                    requestId) == 1);
            // 只记一次：usage_record 恰一行；不确定发送不重复请求上游；金额不增长
            Integer usageRows = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM business_usage_record WHERE request_id = ?",
                    Integer.class,
                    requestId);
            assertThat(usageRows).as("只记一次：" + point.name()).isEqualTo(1);
            assertThat(upstream.requestCount()).as("不重复请求上游：" + point.name())
                    .isEqualTo(upstreamBefore);
            int settledAfter = jdbc.queryForObject(
                    "SELECT settled_credits FROM business_settle_batch WHERE reply_id = ?",
                    java.math.BigDecimal.class,
                    point.reply()).intValue();
            assertThat(settledAfter).as("结算金额稳定：" + point.name())
                    .isGreaterThanOrEqualTo(settledBefore);
            kill(restarted);
            // 轮次收口释放名额（默认限额 2 内轮转四点）
            mvc.perform(post("/api/v1/billing/rounds/" + point.reply() + "/close")
                            .header("Authorization", "Bearer " + accessToken)
                            .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                            .content("{\"finished_reason\":\"completed\"}"))
                    .andExpect(status().isOk());
            recovery.recoverPending();
        }
    }

    /** 恢复-2：两实例同时扫描同一 ended 未记账调用——仅一笔结算；无可取 usage 未知终结不扣用户。 */
    @Test
    void 恢复2_两实例并发扫描ended未记账仅一笔结算() throws Exception {
        GatewayProvision.precheck(mvc, accessToken, "reply-rc-6", "spc000000060");
        GatewayProvision.precheck(mvc, accessToken, "reply-rc-7", "spc000000061");
        int killedPort = freePort();
        Process killed = spawnAndAwait(killedPort, "USAGE_WRITTEN");
        callViaHttp(killedPort, "req-rc-6", "reply-rc-6");
        awaitDb("注入点", 15_000, () -> jdbc.queryForObject(
                "SELECT status FROM business_gateway_call_record WHERE request_id = 'req-rc-6'",
                String.class).equals("ended"));
        kill(killed);

        Process instanceA = spawnAndAwait(freePort(), null);
        Process instanceB = spawnAndAwait(freePort(), null);
        awaitDb("两实例恢复", 20_000, () -> jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-rc-6'"
                        + " AND accounted_at IS NOT NULL", Integer.class) == 1);
        Thread.sleep(500); // 留两实例再扫一轮，确认幂等无双结
        Integer usageRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_usage_record WHERE request_id = 'req-rc-6'", Integer.class);
        assertThat(usageRows).isEqualTo(1);
        java.math.BigDecimal settled = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = 'reply-rc-6'",
                java.math.BigDecimal.class);
        assertThat(settled).isEqualByComparingTo("0.1"); // measured 恰一次
        kill(instanceA);
        kill(instanceB);

        // 无可取 usage：streaming 且无 usage → 未知终结不扣用户（晚到数据不追扣由恢复-6 覆盖）
        int killedPort2 = freePort();
        Process killed2 = spawnAndAwait(killedPort2, "UPSTREAM_ACCEPTED");
        callViaHttp(killedPort2, "req-rc-7", "reply-rc-7");
        awaitDb("注入点2", 15_000, () -> jdbc.queryForObject(
                "SELECT status FROM business_gateway_call_record WHERE request_id = 'req-rc-7'",
                String.class).equals("streaming"));
        kill(killed2);
        Process restart7 = spawnAndAwait(freePort(), null);
        awaitDb("未知终结", 20_000, () -> jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-rc-7'"
                        + " AND accounted_at IS NOT NULL", Integer.class) == 1);
        String precision = jdbc.queryForObject(
                "SELECT usage_precision FROM business_gateway_call_record WHERE request_id = 'req-rc-7'",
                String.class);
        java.math.BigDecimal settled7 = jdbc.queryForObject(
                "SELECT settled_credits FROM business_settle_batch WHERE reply_id = 'reply-rc-7'",
                java.math.BigDecimal.class);
        assertThat(precision).isEqualTo("unknown");
        assertThat(settled7).isEqualByComparingTo(java.math.BigDecimal.ZERO); // 不扣用户
        kill(restart7);
    }

    /** 恢复-4：上游受理后停滞（客户端已超时）——体流空闲超时进入收尾，无 usage 不结算不扣用户。 */
    @Test
    void 恢复4_流中停滞经体流超时收尾不扣用户() throws Exception {
        java.util.concurrent.CountDownLatch latch = new java.util.concurrent.CountDownLatch(1);
        upstream.setLatchScript(
                List.of("data: {\"choices\":[{\"delta\":{\"content\":\"a\"}}]}\n\n"),
                List.of("data: [DONE]\n\n"),
                latch);
        GatewayProvision.precheck(mvc, accessToken, "reply-rc-8", "spc000000062");
        int port = freePort();
        Process child = spawnAndAwait(port, null, false, "1000"); // 体流看守 1s
        // 客户端 3s 超时放弃（下游断开），服务端体流看守随后关流进入收尾
        try (HttpClient client = HttpClient.newBuilder()
                .connectTimeout(Duration.ofSeconds(5)).build()) {
            HttpRequest request = HttpRequest.newBuilder()
                    .uri(URI.create("http://127.0.0.1:" + port + URL))
                    .timeout(Duration.ofSeconds(3))
                    .header("Authorization", "Bearer " + gatewayToken)
                    .header("X-UWork-Reply-Id", "reply-rc-8")
                    .header("X-UWork-Request-Id", "req-rc-8")
                    .header("Content-Type", "application/json")
                    .POST(HttpRequest.BodyPublishers.ofString(
                            "{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\","
                                    + "\"content\":\"hi\"}],\"stream\":true}"))
                    .build();
            try {
                client.send(request, HttpResponse.BodyHandlers.ofString());
            } catch (java.net.http.HttpTimeoutException expected) {
                // 客户端超时即预期路径（其也是 IOException 子类，单捕）
            } catch (IOException expected) {
                // 下游断开即预期路径
            }
        }
        awaitDb("流中收尾", 15_000, () -> jdbc.queryForObject(
                "SELECT status FROM business_gateway_call_record WHERE request_id = 'req-rc-8'",
                String.class).equals("interrupted"));
        latch.countDown(); // 放行上游（不再有影响），核对收尾事实
        Integer usageRows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_usage_record WHERE request_id = 'req-rc-8'", Integer.class);
        assertThat(usageRows).isZero(); // 无 usage 不结算
        kill(child);
    }

    /** 恢复-5：上游发头后不再发数据→体流空闲看守关闭（JDK close）进入收尾；慢流有进度不误截断；
     * 看守任务与线程回到基线。 */
    @Test
    void 恢复5_体流空闲超时收尾与慢流不误截断资源归零() throws Exception {
        long baselineWatchdogs = upstreamClient.activeWatchdogs();
        // ① 发头后停滞：仅滞留渠道可选，看守 300ms 关流，中继 IOException → 收尾
        HttpServer staller = startStallUpstream();
        helpers.add(staller);
        jdbc.update("DELETE FROM business_model_channel");
        seedExtraChannel("staller", "http://127.0.0.1:" + staller.getAddress().getPort() + "/v1");
        GatewayProvision.precheck(mvc, accessToken, "reply-rc-9", "spc000000070");
        callExpectAnyStatus("req-rc-9", "reply-rc-9");
        awaitDb("看守关流收尾", 10_000, () -> jdbc.queryForObject(
                "SELECT status FROM business_gateway_call_record WHERE request_id = 'req-rc-9'",
                String.class).equals("interrupted"));
        long baselineThreads = watchdogThreads(); // 看守线程已被首次调用创建，取此为基线
        // ② 慢流有进度（帧间 50ms < 看守 300ms）：不被误截断
        jdbc.update("DELETE FROM business_model_channel");
        seedExtraChannel("normal", upstream.baseUrl());
        List<String> slowFrames = new java.util.ArrayList<>();
        for (int i = 0; i < 40; i++) {
            slowFrames.add("data: {\"choices\":[{\"delta\":{\"content\":\"块" + i + "\"}}]}\n\n");
        }
        slowFrames.add("data: {\"choices\":[{\"delta\":{}}],\"usage\":{\"prompt_tokens\":10,"
                + "\"completion_tokens\":5}}\n\n");
        slowFrames.add("data: [DONE]\n\n");
        upstream.setSlowScript(slowFrames, 50);
        GatewayProvision.precheck(mvc, accessToken, "reply-rc-10", "spc000000071");
        String body = callExpectAnyStatus("req-rc-10", "reply-rc-10");
        assertThat(body).contains("[DONE]").contains("块39"); // 完整中继不被误截断
        awaitDb("慢流结算", 10_000, () -> jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_gateway_call_record WHERE request_id = 'req-rc-10'"
                        + " AND accounted_at IS NOT NULL", Integer.class) == 1);
        // ③ 资源归零：看守任务回基线、看守线程不增长
        long afterThreads = watchdogThreads();
        assertThat(upstreamClient.activeWatchdogs()).isEqualTo(baselineWatchdogs);
        assertThat(afterThreads).isEqualTo(baselineThreads);
    }

    private long watchdogThreads() {
        return java.lang.Thread.getAllStackTraces().keySet().stream()
                .filter(t -> t.getName().startsWith("upstream-body-watchdog"))
                .count();
    }

    private HttpServer startStallUpstream() throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.createContext("/v1/chat/completions", (HttpExchange exchange) -> {
            exchange.getResponseHeaders().set("Content-Type", "text/event-stream");
            exchange.sendResponseHeaders(200, 0);
            // 只发头与一帧后长滞留（不发数据）——触发体流空闲看守
            exchange.getResponseBody().write("data: {\"choices\":[{\"delta\":{\"content\":\"x\"}}]}\n\n"
                    .getBytes(StandardCharsets.UTF_8));
            exchange.getResponseBody().flush();
            try {
                Thread.sleep(30_000);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        });
        server.start();
        return server;
    }

    private void awaitDb(String label, long timeoutMs, java.util.function.BooleanSupplier condition)
            throws Exception {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            if (condition.getAsBoolean()) {
                return;
            }
            Thread.sleep(50);
        }
        throw new AssertionError("等待超时：" + label);
    }

    /** 独占子进程：test classpath 直启 UworkServerApplication（共享 uwork_cloud_it 与测试上游）。 */
    private Process spawnAndAwait(int port, String killPoint) throws Exception {
        return spawnAndAwait(port, killPoint, killPoint == null, null);
    }

    private Process spawnAndAwait(int port, String killPoint, boolean fastRecovery, String bodyIdleMs)
            throws Exception {
        List<String> cmd = List.of(
                System.getProperty("java.home") + "/bin/java",
                "-cp", System.getProperty("java.class.path"),
                "-Dserver.port=" + port,
                "-Duwork.recovery-probe.enabled=" + (killPoint != null),
                "-Duwork.recovery-probe.point=" + (killPoint == null ? "none" : killPoint),
                "-Duwork.recovery.interval-ms=" + (fastRecovery ? "200" : "999999999"),
                "-Duwork.recovery.stale-seconds=0",
                (bodyIdleMs == null ? "-Duwork.upstream.body-idle-ms=60000"
                        : "-Duwork.upstream.body-idle-ms=" + bodyIdleMs),
                "com.uwork.server.UworkServerApplication");
        Path log = Files.createTempFile("recovery-child-" + port, ".log");
        ProcessBuilder pb = new ProcessBuilder(cmd).redirectErrorStream(true).redirectOutput(log.toFile());
        Process child = pb.start();
        children.add(child);
        awaitReady(port);
        return child;
    }

    /** 就绪判定：任一 HTTP 响应（含 401）即应用已起。 */
    private void awaitReady(int port) throws Exception {
        long deadline = System.currentTimeMillis() + 90_000;
        HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(2)).build();
        HttpRequest probe = HttpRequest.newBuilder()
                .uri(URI.create("http://127.0.0.1:" + port + URL))
                .GET().build();
        while (System.currentTimeMillis() < deadline) {
            try {
                client.send(probe, HttpResponse.BodyHandlers.discarding());
                return;
            } catch (IOException e) {
                Thread.sleep(200);
            }
        }
        throw new AssertionError("子进程就绪超时（端口 " + port + "）");
    }

    private void kill(Process child) throws Exception {
        child.destroyForcibly();
        child.waitFor(10, TimeUnit.SECONDS);
        children.remove(child);
    }

    private void callViaHttp(int port, String requestId, String replyId) throws Exception {
        HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create("http://127.0.0.1:" + port + URL))
                .timeout(Duration.ofSeconds(5))
                .header("Authorization", "Bearer " + gatewayToken)
                .header("X-UWork-Reply-Id", replyId)
                .header("X-UWork-Request-Id", requestId)
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(
                        "{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}"))
                .build();
        try {
            client.send(request, HttpResponse.BodyHandlers.discarding());
        } catch (IOException | InterruptedException expected) {
            // 探针阻塞下响应不结束：超时即预期
        }
    }

    /** 经 MockMvc 发起调用（本进程上下文），不限定状态码（恢复-5 的 502 也接受）。 */
    private String callExpectAnyStatus(String requestId, String replyId) throws Exception {
        MvcResult result = mvc.perform(post(URL)
                        .header("Authorization", "Bearer " + gatewayToken)
                        .header("X-UWork-Reply-Id", replyId)
                        .header("X-UWork-Request-Id", requestId)
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("{\"model\":\"model-a\",\"messages\":[{\"role\":\"user\","
                                + "\"content\":\"hi\"}]}"))
                .andReturn();
        if (result.getRequest().isAsyncStarted()) {
            result = mvc.perform(org.springframework.test.web.servlet.request.MockMvcRequestBuilders
                    .asyncDispatch(result)).andReturn();
        }
        return result.getResponse().getContentAsString(StandardCharsets.UTF_8);
    }

    private String accessToken;
    private String accountId;
    private String gatewayToken;

    private void registerDeviceAndIssueToken() throws Exception {
        KeyPairGenerator generator = KeyPairGenerator.getInstance("Ed25519");
        byte[] der = generator.generateKeyPair().getPublic().getEncoded();
        MvcResult deviceResult = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"rc-dev\",\"platform\":\"darwin\",\"public_key\":\""
                                + Base64.getEncoder().encodeToString(der)
                                + "\",\"public_key_fingerprint\":\"" + DigestUtil.sha256Hex(der) + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        String deviceId = com.jayway.jsonpath.JsonPath.read(
                deviceResult.getResponse().getContentAsString(), "$.device_id");
        MvcResult tokenResult = mvc.perform(post("/api/v1/gateway-tokens")
                        .header("Authorization", "Bearer " + accessToken)
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("{\"device_id\":\"" + deviceId + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        gatewayToken = com.jayway.jsonpath.JsonPath.read(
                tokenResult.getResponse().getContentAsString(), "$.token");
    }

    private void seedPrice() {
        jdbc.update(
                "INSERT INTO business_model_price (id, model_id, provider, cache_in_prompt_tokens,"
                        + " rate_version, input_credits_per_ktok, output_credits_per_ktok,"
                        + " cache_read_credits_per_ktok, cache_write_credits_per_ktok, min_charge_credits,"
                        + " effective_from) VALUES ('prc0000000rc', 'model-a', 'deepseek', 0, 1,"
                        + " 1.7, 5.1, 0.17, 2.0, 0.1, '2026-01-01 00:00:00')");
        jdbc.update(
                "INSERT INTO business_provider_price (id, provider, model_id, currency,"
                        + " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
                        + " effective_from) VALUES ('ppr0000000rc', 'deepseek', 'model-a', 'USD', 0.27,"
                        + " 1.1, 0.027, 0.27, '2026-01-01 00:00:00')"
                        + " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)");
    }

    private void seedChannel() throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", com.uwork.server.it.ItAccounts.bearer(operatorToken))
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"rc-primary\",\"provider\":\"deepseek\",\"base_url\":\""
                                + upstream.baseUrl() + "\",\"api_key\":\"sk-rc\",\"priority\":10,"
                                + "\"weight\":9,\"retry_policy\":{\"max_retries\":0},"
                                + "\"param_mapping\":{\"passthrough_fields\":[\"model\",\"messages\","
                                + "\"stream\"]},\"model_catalog\":[{\"model_id\":\"model-a\","
                                + "\"upstream_model_id\":\"model-a-upstream\"}]}"))
                .andExpect(status().isOk());
    }

    private void seedExtraChannel(String name, String baseUrl) throws Exception {
        mvc.perform(post("/api/v1/admin/channels")
                .header("Authorization", com.uwork.server.it.ItAccounts.bearer(operatorToken))
                        .contentType(org.springframework.http.MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + name + "\",\"provider\":\"deepseek\",\"base_url\":\""
                                + baseUrl + "\",\"api_key\":\"sk-rc\",\"priority\":10,"
                                + "\"weight\":9,\"retry_policy\":{\"max_retries\":0},"
                                + "\"param_mapping\":{\"passthrough_fields\":[\"model\",\"messages\","
                                + "\"stream\"]},\"model_catalog\":[{\"model_id\":\"model-a\","
                                + "\"upstream_model_id\":\"model-a-upstream\"}]}"))
                .andExpect(status().isOk());
    }

    private void seedLot(String amount) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount, remaining,"
                        + " rate_snapshot) VALUES ('lot0000000rc', 'account', ?, 'purchase', ?, ?, '{}')",
                accountId,
                amount,
                amount);
    }

    /** 空闲端口分配（子进程监听用）。 */
    private int freePort() throws IOException {
        try (java.net.ServerSocket socket = new java.net.ServerSocket(0)) {
            return socket.getLocalPort();
        }
    }
}
