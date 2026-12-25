package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.jayway.jsonpath.JsonPath;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.List;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;

/**
 * 设置中心计费读面与原订单续付（§5.14；US-CLI-203/204）真实库 IT：
 * 扩展余额（含耗尽/过期/多快照来源分组）、结算轮分页（金额/类型/模型/精度/过滤/隔离/边界）、
 * 账本 from/to/type 与命名空间行键、本人个人订单分页、原订单重取支付凭据（不新建/不改单）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class BillingSettingsReadIT extends ItBase {

    private static final String FAKE_SECRET = "it-fake-channel-secret";
    private static final String MONTHLY_V1 = "pl00000se01";
    private static final String MONTHLY_V2 = "pl00000se02";
    private static final String ONE_TIME = "pl00000se0c";

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    @BeforeEach
    void clean() {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_usage_record");
        jdbc.update("DELETE FROM business_settle_batch");
        jdbc.update("DELETE FROM business_gateway_call_record");
        jdbc.update("DELETE FROM business_gateway_token");
        jdbc.update("DELETE FROM business_device");
        ItPlans.clear(jdbc);
        jdbc.update("DELETE FROM business_membership");
        jdbc.update("DELETE FROM business_organization");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        ItPlans.insertPlan(jdbc, MONTHLY_V1, "personal", new BigDecimal("30"),
                "monthly", new BigDecimal("3000"), BigDecimal.ZERO, 30, null, "active");
        ItPlans.insertPlan(jdbc, MONTHLY_V2, "personal", new BigDecimal("90"),
                "monthly", new BigDecimal("9000"), BigDecimal.ZERO, 30, null, "active");
        ItPlans.insertPlan(jdbc, ONE_TIME, "personal", new BigDecimal("10"),
                "one_time", new BigDecimal("1000"), BigDecimal.ZERO, 365, null, "active");
    }

    // ===== 余额读面：有效耗尽/过期/作废/多快照来源分组 =====

    @Test
    void 扩展余额包含有效已耗尽批次且按来源分组() throws Exception {
        String token = ItAccounts.registerUser(mvc, mailBox, jdbc, "bs-balance@example.com");
        String accountId = accountId("bs-balance@example.com");
        insertLot("lt0000000001", accountId, "purchase", "100", "0", "active",
                "NOW(6) + INTERVAL 10 DAY", "ps0000000001");
        insertLot("lt0000000002", accountId, "bonus", "50", "20", "active", null,
                "ps0000000002");
        insertLot("lt0000000003", accountId, "trial", "10", "10", "active",
                "NOW(6) + INTERVAL 5 DAY", null);
        insertLot("lt0000000004", accountId, "grant", "30", "5", "active", null, null);
        // 过期与作废排除
        insertLot("lt0000000005", accountId, "purchase", "40", "40", "active",
                "NOW(6) - INTERVAL 1 DAY", "ps0000000001");
        insertLot("lt0000000006", accountId, "purchase", "20", "20", "void",
                "NOW(6) + INTERVAL 10 DAY", "ps0000000001");

        MvcResult result = mvc.perform(get("/api/v1/me/balance")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.balance").value(35))
                .andExpect(jsonPath("$.lots.length()").value(4))
                .andExpect(jsonPath("$.source_groups.length()").value(4))
                .andReturn();
        String body = result.getResponse().getContentAsString();
        List<String> groups = JsonPath.read(body, "$.lots[*].source_group");
        assertThat(groups).containsExactlyInAnyOrder(
                "plan_purchase", "plan_bonus", "trial", "other");
        List<Boolean> exhausted = JsonPath.read(
                body, "$.lots[?(@.lot_id=='lt0000000001')].exhausted");
        assertThat(exhausted).containsExactly(true);
        List<BigDecimal> planPurchaseRemaining = JsonPath.read(
                body, "$.source_groups[?(@.source_group=='plan_purchase')].remaining");
        assertThat(planPurchaseRemaining).hasSize(1);
        assertThat(planPurchaseRemaining.get(0)).isEqualByComparingTo("0");
        assertThat((List<?>) JsonPath.read(
                        body, "$.lots[?(@.lot_id=='lt0000000005')]"))
                .isEmpty();
    }

    // ===== 结算轮分页：金额/类型真源、模型批量关联、精度规则、过滤与账号隔离 =====

    @Test
    void 结算轮分页金额模型精度过滤与账号隔离() throws Exception {
        String tokenA = ItAccounts.registerUser(mvc, mailBox, jdbc, "bs-rounds-a@example.com");
        ItAccounts.registerUser(mvc, mailBox, jdbc, "bs-rounds-b@example.com");
        String accountA = accountId("bs-rounds-a@example.com");
        String accountB = accountId("bs-rounds-b@example.com");

        insertBatch("rep-rs-1", accountA, "sess-1", "chat", "closed", "10", "2",
                "2026-12-10 02:00:00", "2026-12-10 02:10:00");
        insertUsage("usgrs000001", "rep-rs-1", "req-rs-1a", "model-a", "measured");
        insertUsage("usgrs000002", "rep-rs-1", "req-rs-1b", "model-b", "estimated");
        insertBatch("rep-rs-2", accountA, "sess-2", "chat", "closed", "5", "0",
                "2026-12-10 02:00:00", "2026-12-10 02:10:00");
        insertUsage("usgrs000003", "rep-rs-2", "req-rs-2a", "model-a", "measured");
        insertBatch("rep-rs-3", accountA, "sess-3", "auxiliary", "closed", "3", "1",
                "2026-12-09 02:00:00", "2026-12-09 02:01:00");
        insertBatch("rep-rs-b", accountB, "sess-b", "chat", "closed", "99", "0",
                "2026-12-10 02:00:00", "2026-12-10 02:10:00");

        MvcResult all = mvc.perform(get("/api/v1/me/billing/rounds?page=0&size=5")
                        .header("Authorization", ItAccounts.bearer(tokenA)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(3))
                .andExpect(jsonPath("$.items.length()").value(3))
                .andReturn();
        String body = all.getResponse().getContentAsString();
        // 同一时间按 reply_id 倒序：rep-rs-2 在 rep-rs-1 前
        assertThat((List<String>) JsonPath.read(body, "$.items[*].reply_id"))
                .containsExactly("rep-rs-2", "rep-rs-1", "rep-rs-3");
        assertThat((String) JsonPath.read(body, "$.items[1].round_kind")).isEqualTo("chat");
        assertThat(((Number) JsonPath.read(body, "$.items[1].settled_credits")).doubleValue())
                .isEqualTo(10.0);
        assertThat(((Number) JsonPath.read(body, "$.items[1].platform_covered_credits"))
                .doubleValue()).isEqualTo(2.0);
        assertThat((List<String>) JsonPath.read(body, "$.items[1].models"))
                .containsExactly("model-a", "model-b");
        assertThat((String) JsonPath.read(body, "$.items[1].precision_summary"))
                .isEqualTo("mixed");
        assertThat((String) JsonPath.read(body, "$.items[2].round_kind"))
                .isEqualTo("auxiliary");
        assertThat((List<String>) JsonPath.read(body, "$.items[2].models")).isEmpty();
        assertThat((String) JsonPath.read(body, "$.items[2].precision_summary"))
                .isEqualTo("unknown");

        // 模型过滤：仅 model-a 命中的两轮
        mvc.perform(get("/api/v1/me/billing/rounds?size=20&model_id=model-a")
                        .header("Authorization", ItAccounts.bearer(tokenA)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(2));
        // 类型过滤
        mvc.perform(get("/api/v1/me/billing/rounds?size=20&kind=auxiliary")
                        .header("Authorization", ItAccounts.bearer(tokenA)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].reply_id").value("rep-rs-3"));
        // 时间边界：from 含、to 不含（02:10 UTC = 10:10+08:00 恰在边界）
        mvc.perform(get("/api/v1/me/billing/rounds?size=20"
                                + "&from=2026-12-10T10:10:00%2B08:00"
                                + "&to=2026-12-10T10:10:01%2B08:00")
                        .header("Authorization", ItAccounts.bearer(tokenA)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(2));
        mvc.perform(get("/api/v1/me/billing/rounds?size=20"
                                + "&from=2026-12-10T09:00:00%2B08:00"
                                + "&to=2026-12-10T10:10:00%2B08:00")
                        .header("Authorization", ItAccounts.bearer(tokenA)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(0));
        // 其他账号不可见
        String tokenB = ItAccounts.loginEmail(mvc, "bs-rounds-b@example.com");
        mvc.perform(get("/api/v1/me/billing/rounds?size=20")
                        .header("Authorization", ItAccounts.bearer(tokenB)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].reply_id").value("rep-rs-b"));
    }

    @Test
    void 结算轮分页参数非法明确拒绝() throws Exception {
        String token = ItAccounts.registerUser(mvc, mailBox, jdbc, "bs-rounds-bad@example.com");
        for (String query : List.of(
                "?page=-1&size=20",
                "?page=0&size=7",
                "?page=0&size=20&from=not-a-time",
                "?page=0&size=20&from=2026-12-10T00:00:00Z&to=2026-12-10T00:00:00Z",
                "?page=0&size=20&kind=other")) {
            mvc.perform(get("/api/v1/me/billing/rounds" + query)
                            .header("Authorization", ItAccounts.bearer(token)))
                    .andExpect(status().isBadRequest())
                    .andExpect(jsonPath("$.code").value("BILLING_ROUND_INVALID"));
        }
    }

    // ===== 账本过滤与稳定命名空间行键 =====

    @Test
    void 账本过滤计数同源且行键命名空间稳定() throws Exception {
        String token = ItAccounts.registerUser(mvc, mailBox, jdbc, "bs-ledger@example.com");
        String accountId = accountId("bs-ledger@example.com");
        insertLot("lt00000000l1", accountId, "purchase", "100", "90", "active",
                "NOW(6) + INTERVAL 10 DAY", null);
        jdbc.update(
                "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id,"
                        + " entry_type, delta, balance_after, ref_type, ref_id, rate_version,"
                        + " idempotency_key, created_at) VALUES"
                        + " ('lt00000000l1', 'account', ?, 'grant', 100, 100, 'order', 'ord-1',"
                        + " 1, 'grant:bs-1', '2026-12-08 01:00:00')",
                accountId);
        jdbc.update(
                "INSERT INTO business_credit_ledger_entry (lot_id, owner_type, owner_id,"
                        + " entry_type, delta, balance_after, ref_type, ref_id, rate_version,"
                        + " idempotency_key, created_at) VALUES"
                        + " ('lt00000000l1', 'account', ?, 'consume', -10, 90, 'usage', 'req-l1',"
                        + " 1, 'consume:bs-1', '2026-12-09 01:00:00')",
                accountId);
        insertBatch("rep-lg-1", accountId, "sess-lg", "chat", "closed", "9", "0.5",
                "2026-12-09 01:00:00", "2026-12-09 01:00:00");

        MvcResult all = mvc.perform(get("/api/v1/me/ledger?page=0&size=20")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(3))
                .andReturn();
        String allBody = all.getResponse().getContentAsString();
        assertThat((List<String>) JsonPath.read(allBody, "$.items[*].row_key"))
                .allMatch(key -> key.startsWith("ledger:") || key.startsWith("platform:"));
        assertThat((List<String>) JsonPath.read(allBody, "$.items[*].row_key"))
                .anyMatch(key -> key.startsWith("ledger:"))
                .anyMatch(key -> key.startsWith("platform:"));

        // type 过滤：total 与 items 同过滤
        mvc.perform(get("/api/v1/me/ledger?size=20&type=consume")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items.length()").value(1))
                .andExpect(jsonPath("$.items[0].type").value("consume"));
        // 时间过滤：from 含、to 不含（consume 恰在 01:00:00Z）
        mvc.perform(get("/api/v1/me/ledger?size=20"
                                + "&from=2026-12-09T01:00:00Z&to=2026-12-09T01:00:01Z")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].type").value("consume"));
        // 非法过滤拒
        mvc.perform(get("/api/v1/me/ledger?size=20&type=not-a-type")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isBadRequest());
    }

    // ===== 个人订单分页与原订单续付 =====

    @Test
    void 个人订单分页_原订单重取凭据不新建_非created与订阅变化拒绝() throws Exception {
        String token = ItAccounts.registerUser(mvc, mailBox, jdbc, "bs-orders@example.com");
        String otherToken = ItAccounts.registerUser(mvc, mailBox, jdbc, "bs-orders-other@example.com");
        String accountId = accountId("bs-orders@example.com");
        MvcResult created = mvc.perform(order(token, MONTHLY_V1))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.status").value("created"))
                .andReturn();
        String orderId = JsonPath.read(created.getResponse().getContentAsString(), "$.id");
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        // 重取支付凭据：复用原订单/原 out_trade_no，不新建订单
        mvc.perform(post("/api/v1/orders/" + orderId + "/payment")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.id").value(orderId))
                .andExpect(jsonPath("$.out_trade_no").value(outTradeNo))
                .andExpect(jsonPath("$.status").value("created"))
                .andExpect(jsonPath("$.amount").value(30))
                .andExpect(jsonPath("$.code_url").value("fake://pay/" + outTradeNo));
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM business_order", Integer.class))
                .isEqualTo(1);
        assertThat(jdbc.queryForObject(
                        "SELECT status FROM business_order WHERE id = ?", String.class, orderId))
                .isEqualTo("created");
        // 他人不可重取
        mvc.perform(post("/api/v1/orders/" + orderId + "/payment")
                        .header("Authorization", ItAccounts.bearer(otherToken)))
                .andExpect(status().isForbidden());
        // 个人订单分页：仅本人；含快照名称/周期/金额/状态
        mvc.perform(get("/api/v1/me/orders")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1))
                .andExpect(jsonPath("$.items[0].id").value(orderId))
                .andExpect(jsonPath("$.items[0].plan_name").value("IT套餐-" + MONTHLY_V1))
                .andExpect(jsonPath("$.items[0].billing_cycle").value("monthly"))
                .andExpect(jsonPath("$.items[0].status").value("created"));
        mvc.perform(get("/api/v1/me/orders")
                        .header("Authorization", ItAccounts.bearer(otherToken)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(0));
        mvc.perform(get("/api/v1/me/orders?size=5")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.total").value(1));
        mvc.perform(get("/api/v1/me/orders?size=7")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isBadRequest());
        mvc.perform(get("/api/v1/me/orders?status=bogus")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isBadRequest());

        // 支付后（paid）禁止再取支付凭据
        pay(orderId);
        mvc.perform(post("/api/v1/orders/" + orderId + "/payment")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORDER_INVALID_STATE"));
        // 订阅已生效后续费单：创建后订阅 revision 变化 → 原订单重取被拒
        MvcResult renewal = mvc.perform(order(token, MONTHLY_V1))
                .andExpect(status().isOk())
                .andReturn();
        String renewalId = JsonPath.read(renewal.getResponse().getContentAsString(), "$.id");
        jdbc.update("UPDATE business_subscription SET revision = revision + 1"
                + " WHERE owner_type = 'account' AND owner_id = ?", accountId);
        mvc.perform(post("/api/v1/orders/" + renewalId + "/payment")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORDER_INVALID_STATE"));
        // 新增订阅后原首购空位前置失效：直接播种 created 首购单（expected_revision NULL）
        jdbc.update(
                "INSERT INTO business_order (id, owner_type, owner_id, plan_snapshot_id,"
                        + " out_trade_no, amount, currency, status, order_type, business_key,"
                        + " purchase_context) SELECT 'ordse000002', 'account', ?, id,"
                        + " 'UWSTALE0002', 10, 'CNY', 'created', 'first', 'stale-key',"
                        + " '{\"audience\":\"personal\",\"purchaser_account_id\":\"x\"}'"
                        + " FROM business_plan_snapshot WHERE plan_id = ? ORDER BY id DESC LIMIT 1",
                accountId,
                MONTHLY_V2);
        mvc.perform(post("/api/v1/orders/ordse000002/payment")
                        .header("Authorization", ItAccounts.bearer(token)))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.code").value("ORDER_INVALID_STATE"));
    }

    // ===== 辅助 =====

    private String accountId(String email) {
        return jdbc.queryForObject(
                "SELECT id FROM business_account WHERE primary_email = ?", String.class, email);
    }

    private void insertLot(
            String id, String accountId, String source, String amount, String remaining,
            String status, String expiresExpr, String planSnapshotId) {
        jdbc.update(
                "INSERT INTO business_credit_lot (id, owner_type, owner_id, source, amount,"
                        + " remaining, status, expires_at, rate_snapshot, plan_snapshot_id)"
                        + " VALUES (?, 'account', ?, ?, ?, ?, ?, "
                        + (expiresExpr == null ? "NULL" : expiresExpr)
                        + ", '{}', ?)",
                id, accountId, source, new BigDecimal(amount), new BigDecimal(remaining),
                status, planSnapshotId);
    }

    private void insertBatch(
            String replyId, String accountId, String sessionId, String kind, String status,
            String settled, String platformCovered, String openedAt, String settledAt) {
        BigDecimal settledCredits = new BigDecimal(settled);
        BigDecimal covered = new BigDecimal(platformCovered);
        jdbc.update(
                "INSERT INTO business_settle_batch (reply_id, account_id, device_id,"
                        + " auth_session_id, space_id, session_id, round_kind, owner_type,"
                        + " owner_id, status, execution_state, rate_version, rules_version,"
                        + " rules_snapshot, pricing_snapshot, accrued_credits, settled_credits,"
                        + " platform_covered_credits, opened_at, expires_at, last_activity_at,"
                        + " settled_at, finished_reason) VALUES (?, ?, 'dev000se0001',"
                        + " 'ses000se0001', 'sp000se00001', ?, ?, 'account', ?, ?, 'terminal',"
                        + " 1, 1, '{}', '{}', ?, ?, ?, ?, ?, ?, ?, 'completed')",
                replyId, accountId, sessionId, kind, accountId, status,
                settledCredits.add(covered), settledCredits, covered,
                Timestamp.valueOf(openedAt), Timestamp.valueOf("2026-12-11 00:00:00"),
                Timestamp.valueOf(settledAt), Timestamp.valueOf(settledAt));
    }

    private void insertUsage(
            String id, String replyId, String requestId, String modelId, String precision) {
        jdbc.update(
                "INSERT INTO business_usage_record (id, reply_id, request_id, model_id, seq,"
                        + " source, `precision`, is_billable, non_token_items, pricing_snapshot)"
                        + " VALUES (?, ?, ?, ?, 1, 'model_call', ?, 1, '[]', '{}')",
                id, replyId, requestId, modelId, precision);
    }

    private MockHttpServletRequestBuilder order(String token, String planId) {
        return post("/api/v1/orders")
                .header("Authorization", ItAccounts.bearer(token))
                .contentType(MediaType.APPLICATION_JSON)
                .content(ItPlans.orderJson(planId, 1));
    }

    private void pay(String orderId) throws Exception {
        String outTradeNo = jdbc.queryForObject(
                "SELECT out_trade_no FROM business_order WHERE id = ?", String.class, orderId);
        String amount = String.valueOf(jdbc.queryForObject(
                "SELECT amount FROM business_order WHERE id = ?", BigDecimal.class, orderId));
        String body = "{\"out_trade_no\":\"" + outTradeNo + "\",\"result\":\"SUCCESS\","
                + "\"amount\":\"" + amount + "\"}";
        mvc.perform(post("/api/v1/payments/callback/fake")
                        .header("X-Fake-Signature", sign(body))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body))
                .andExpect(status().isOk());
    }

    private String sign(String body) {
        try {
            Mac mac = Mac.getInstance("HmacSHA256");
            mac.init(new SecretKeySpec(
                    FAKE_SECRET.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
            return java.util.HexFormat.of()
                    .formatHex(mac.doFinal(body.getBytes(StandardCharsets.UTF_8)));
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }
}
