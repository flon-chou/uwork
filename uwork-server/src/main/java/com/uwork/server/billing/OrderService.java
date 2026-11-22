package com.uwork.server.billing;

import cn.hutool.json.JSONConfig;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;
import com.uwork.server.api.ApiError;
import com.uwork.server.api.ApiException;
import com.uwork.server.audit.AuditService;
import com.uwork.server.auth.dto.SessionPrincipal;
import com.uwork.server.payment.PaymentChannel;
import com.uwork.server.shared.ClockHolder;
import com.uwork.server.shared.ShortId;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.security.SecureRandom;
import java.sql.Timestamp;
import java.time.Duration;
import java.time.Instant;
import java.time.format.DateTimeFormatter;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.core.env.Environment;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 订单下单半边（计划 T07；US-ENT-16/OQ-07；§5.12/§7.4.7；阶段 5 T-d01 扩个人受理）：
 * 受理 organization 与 personal 受众（§5.12 2026-11-23 登记段——个人主体=下单账号本人
 * owner_type='account'，first/renewal/upgrade 同一机制参数化扩展；一次性充值包沿 first 批次
 * 路径不写 subscription_id；trial 仍不受理下单）；组织侧建团首购/续购/升级按三项判定；
 * purchase_context 同事务持久化；business_key 幂等（同参回读、异参 ORDER_REQUEST_CONFLICT）；
 * 返回渠道支付凭据（code_url，P-12）。回调半边＝handlePaymentCallback（验签后幂等→
 * 履约事务→payment_conflict 不退款）。
 */
@Service
public class OrderService {

    private static final SecureRandom RANDOM = new SecureRandom();
    private static final DateTimeFormatter TRADE_NO_TIME =
            DateTimeFormatter.ofPattern("yyyyMMddHHmmss").withZone(java.time.ZoneOffset.UTC);

    private final JdbcTemplate jdbc;
    private final BillingSubjectRepository subjects;
    private final FulfillmentService fulfillment;
    private final AuditService audit;
    private final ClockHolder clock;
    private final TransactionTemplate tx;
    private final List<PaymentChannel> channels;
    private final org.springframework.core.env.Environment environment;
    private final com.uwork.server.mail.MailConfigService mail;

    public OrderService(
            JdbcTemplate jdbc,
            BillingSubjectRepository subjects,
            FulfillmentService fulfillment,
            AuditService audit,
            ClockHolder clock,
            TransactionTemplate tx,
            List<PaymentChannel> channels,
            Environment environment,
            com.uwork.server.mail.MailConfigService mail) {
        this.jdbc = jdbc;
        this.subjects = subjects;
        this.fulfillment = fulfillment;
        this.audit = audit;
        this.clock = clock;
        this.tx = tx;
        this.channels = channels;
        this.environment = environment;
        this.mail = mail;
    }

    private List<String> managerEmails(String organizationId) {
        return jdbc.query(
                "SELECT a.primary_email FROM business_membership m JOIN business_account a ON"
                        + " a.id = m.account_id WHERE m.organization_id = ? AND m.status ="
                        + " 'active' AND m.role IN ('owner','admin')",
                (rs, i) -> rs.getString(1),
                organizationId);
    }

    /** POST /api/v1/orders：下单（登录态；受众/判定/幂等/渠道凭据）。 */
    public Map<String, Object> createOrder(
            SessionPrincipal principal,
            String planVersionId,
            Integer seats,
            String organizationName,
            String creditCode) {
        Map<String, Object> version = loadVersion(planVersionId);
        String audience = String.valueOf(version.get("audience"));
        // 建团资料校验（整改 T04；F-11 半边）：名称/信用代码按既有约束校验后进快照，
        // 控制字符不再进入手拼/落库链路（P-10 口径：仅长度/字符集，不做内容审核）
        String safeName = organizationName == null ? null : validateOrganizationName(organizationName);
        String safeCreditCode = creditCode == null ? null : validateCreditCode(creditCode);
        Map<String, Object> subject = "personal".equals(audience)
                ? personalSubject(principal, seats, safeName, safeCreditCode)
                : resolveSubject(principal, safeName, seats);
        java.util.Optional<SubscriptionRef> accountSub = "personal".equals(audience)
                ? currentAccountSubscription(principal.accountId())
                : java.util.Optional.empty();
        String orderType = determineOrderType(subject, version, seats, accountSub);
        BigDecimal amount = resolveAmount(orderType, subject, version, accountSub);
        String businessKey = businessKey(subject, audience, orderType, planVersionId, seats);
        String purchaseContext = buildPurchaseContext(principal, subject, version, seats,
                safeName, safeCreditCode);
        // 试用转正式 first 订单登记试用订阅锚点（§5.3：下单存 subscription_id＋expected_revision）
        String trialSubscriptionId = "personal".equals(audience) && "first".equals(orderType)
                && accountSub.filter(SubscriptionRef::trial).isPresent()
                        ? accountSub.get().subscriptionId()
                        : null;

        // business_key＝未决购买意图（整改 T04；F-04；P-R1）：回读仅命中 status='created'
        // 未支付单；同参回读（含渠道凭据重取）；异参支付前拒绝可换参重下单
        List<Map<String, Object>> existing = jdbc.queryForList(
                "SELECT * FROM business_order WHERE business_key = ? AND status = 'created'",
                businessKey);
        if (!existing.isEmpty()) {
            Map<String, Object> prior = readMatchingOrder(existing, purchaseContext, amount,
                    planVersionId);
            if (prior == null) {
                throw new ApiException(
                        ApiError.ORDER_REQUEST_CONFLICT,
                        HttpStatus.CONFLICT,
                        "同业务意图下单参数与既有订单不同（business_key=" + businessKey + "）");
            }
            return orderView(prior, credentialFor(prior));
        }

        String outTradeNo = newTradeNo();
        PaymentChannel.Credential credential = channel().createPayment(
                new PaymentChannel.OrderPayment(
                        null,
                        outTradeNo,
                        amount,
                        String.valueOf(version.get("currency") == null ? "CNY" : version.get("currency")),
                        "UWork 组织套餐"));
        Integer expectedRevision;
        if ("first".equals(orderType)) {
            // 无占用订阅 first 为 NULL 预期空位；试用转正式 first＝试用订阅当前 revision（§5.3）
            expectedRevision = trialSubscriptionId == null
                    ? null
                    : accountSub.get().revision();
        } else if ("personal".equals(audience)) {
            expectedRevision = accountSub.map(SubscriptionRef::revision).orElse(null);
        } else {
            expectedRevision = currentSubscriptionRevision(
                    String.valueOf(subject.get("owner_id")));
        }
        Map<String, Object> order;
        try {
            order = tx.execute(status -> {
                String orderId = ShortId.next();
                jdbc.update(
                        "INSERT INTO business_order (id, owner_type, owner_id, plan_version_id,"
                                + " out_trade_no, amount, currency, status, order_type,"
                                + " subscription_id, expected_subscription_revision,"
                                + " business_key, purchase_context)"
                                + " VALUES (?, ?, ?, ?, ?, ?, 'CNY', 'created', ?, ?, ?, ?, ?)",
                        orderId,
                        subject.get("owner_type"),
                        subject.get("owner_id"),
                        planVersionId,
                        outTradeNo,
                        amount,
                        orderType,
                        trialSubscriptionId,
                        expectedRevision,
                        businessKey,
                        purchaseContext);
                Map<String, Object> row = jdbc.queryForMap(
                        "SELECT * FROM business_order WHERE id = ?", orderId);
                audit.append(
                        "order.created",
                        principal.accountId(),
                        null,
                        Map.of(
                                "order_id", orderId,
                                "order_type", orderType,
                                "amount", amount,
                                "business_key", businessKey));
                return row;
            });
        } catch (DuplicateKeyException e) {
            // 并发同键兜底（整改 T04；P-R1：uq_order_business）→ 回读未决单；
            // 无未决单＝键被未处置冲突单占用 → ORDER_REQUEST_CONFLICT（同意图防重复下单）
            List<Map<String, Object>> winners = jdbc.queryForList(
                    "SELECT * FROM business_order WHERE business_key = ? AND status = 'created'",
                    businessKey);
            if (winners.isEmpty()) {
                throw new ApiException(
                        ApiError.ORDER_REQUEST_CONFLICT,
                        HttpStatus.CONFLICT,
                        "同业务意图存在未处置订单（business_key=" + businessKey + "）");
            }
            Map<String, Object> winner = readMatchingOrder(winners, purchaseContext, amount,
                    planVersionId);
            if (winner == null) {
                throw new ApiException(
                        ApiError.ORDER_REQUEST_CONFLICT,
                        HttpStatus.CONFLICT,
                        "同业务意图下单参数与既有订单不同（business_key=" + businessKey + "）");
            }
            return orderView(winner, credentialFor(winner));
        }
        return orderView(order, credential);
    }

    /** GET /api/v1/orders/{id}：状态轮询（下单账号本人或本组织 owner/admin）。 */
    public Map<String, Object> getOrder(SessionPrincipal principal, String orderId) {
        Map<String, Object> order = findOrder(orderId);
        String ownerType = String.valueOf(order.get("owner_type"));
        String ownerId = String.valueOf(order.get("owner_id"));
        if ("account".equals(ownerType)) {
            if (!ownerId.equals(principal.accountId())) {
                throw new ApiException(
                        ApiError.ORG_ACCESS_DENIED, HttpStatus.FORBIDDEN, "仅下单账号本人可读订单");
            }
        } else {
            List<String> roles = jdbc.queryForList(
                    "SELECT role FROM business_membership WHERE organization_id = ?"
                            + " AND account_id = ? AND status = 'active'"
                            + " AND role IN ('owner','admin')",
                    String.class,
                    ownerId,
                    principal.accountId());
            if (roles.isEmpty()) {
                throw new ApiException(
                        ApiError.ORG_ACCESS_DENIED, HttpStatus.FORBIDDEN, "仅本组织 owner/admin 可读订单");
            }
        }
        return orderView(order, null);
    }

    /** 回调半边（PaymentCallbackController 调用；验签已过）：状态机幂等→金额比对→履约→冲突留痕。 */
    public void handlePaymentCallback(String outTradeNo, boolean paid, BigDecimal amount) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT * FROM business_order WHERE out_trade_no = ?", outTradeNo);
        if (rows.isEmpty()) {
            throw new ApiException(
                    ApiError.PAYMENT_CALLBACK_INVALID, HttpStatus.BAD_REQUEST, "回调指向不存在的订单");
        }
        Map<String, Object> order = rows.get(0);
        if (!paid) {
            // 失败回执仅在关单实际生效（status created→closed 恰一行）时才翻 past_due/revision+1
            // （整改 T03；F-05：重放失败回执在已关单上不再重复 bump）
            int closed = jdbc.update(
                    "UPDATE business_order SET status = 'closed', business_key ="
                            + " CONCAT(business_key, '#', id) WHERE id = ? AND status = 'created'",
                    order.get("id"));
            if (closed == 1) {
                // 自动续费尝试失败：订阅 past_due（仍在已付费周期）＋revision+1（§5.12）；
                // 催缴通知随尝试在任务建单时发送（每尝试一封，≤3/周期），此处不重复发信
                Object subscriptionId = order.get("subscription_id");
                if ("renewal".equals(String.valueOf(order.get("order_type")))
                        && subscriptionId != null) {
                    jdbc.update(
                            "UPDATE business_subscription SET status = 'past_due', revision ="
                                    + " revision + 1 WHERE id = ? AND status IN ('active','past_due')",
                            subscriptionId);
                }
            }
            return;
        }
        tx.executeWithoutResult(status -> {
            Map<String, Object> locked = jdbc.queryForMap(
                    "SELECT * FROM business_order WHERE id = ? FOR UPDATE", order.get("id"));
            // 回调入账＝订单状态机判定（整改 T03；F-02；P-R2）：仅 created 可入账；
            // paid/payment_conflict/closed 终态一律幂等 ack——不重跑履约、不改判、不复活
            if (!"created".equals(String.valueOf(locked.get("status")))) {
                return;
            }
            // 金额比对（整改 T03；F-03；§5.12）：渠道回传金额可验证且与应付不等 → payment_conflict
            // 留痕不入账（保留 paid_at、原 conflict_reason 语义「金额不符」），受「未处置不得重复发放」约束
            BigDecimal expected = (BigDecimal) locked.get("amount");
            if (amount != null && expected != null && amount.compareTo(expected) != 0) {
                jdbc.update(
                        "UPDATE business_order SET status = 'payment_conflict', paid_at = ?,"
                                + " conflict_reason = '金额不符' WHERE id = ?",
                        Timestamp.from(clock.now()),
                        locked.get("id"));
                return;
            }
            if (locked.get("fulfillment_at") != null) {
                return; // 幂等：已履约只回读（重复回调/迟到重放不二次入账、不改判）
            }
            String ownerId = String.valueOf(locked.get("owner_id"));
            String ownerType = String.valueOf(locked.get("owner_type"));
            if ("organization".equals(ownerType)) {
                subjects.ensure("organization", ownerId);
                subjects.lock("organization", ownerId); // 主体锁内履约（§5.12）
            } else {
                subjects.ensure("account", ownerId);
                subjects.lock("account", ownerId);
            }
            String conflict = fulfillment.fulfillInTx(locked);
            Instant now = clock.now();
            if (conflict == null) {
                // 终态释放键（整改 T04；P-R1）：paid 为终态，business_key 改写「原键#订单ID」，
                // 同意图再购＝新订单
                jdbc.update(
                        "UPDATE business_order SET status = 'paid', paid_at = ?, fulfillment_at = ?,"
                                + " business_key = CONCAT(business_key, '#', id) WHERE id = ?",
                        Timestamp.from(now),
                        Timestamp.from(now),
                        locked.get("id"));
            } else {
                // 已收款未履约冲突态：留痕不退款、转人工（Q-1b：未处置不得重复发放）
                jdbc.update(
                        "UPDATE business_order SET status = 'payment_conflict', paid_at = ?,"
                                + " conflict_reason = ? WHERE id = ?",
                        Timestamp.from(now),
                        conflict,
                        locked.get("id"));
            }
        });
    }

    // ===== 内部装配 =====

    /** 在期账号订阅引用（个人受众判定/差价/试用锚点共用；§5.3/§5.12）。 */
    private record SubscriptionRef(
            String subscriptionId,
            Integer revision,
            String planVersionId,
            BigDecimal price,
            String billingCycle,
            Timestamp periodEnd,
            boolean trial) {}

    private java.util.Optional<SubscriptionRef> currentAccountSubscription(String accountId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT s.id, s.revision, s.plan_version_id, pv.price, pv.billing_cycle,"
                        + " s.period_end, p.audience AS plan_audience FROM business_subscription s"
                        + " JOIN business_plan_version pv ON pv.id = s.plan_version_id"
                        + " JOIN business_plan p ON p.id = pv.plan_id"
                        + " WHERE s.owner_type = 'account' AND s.owner_id = ?"
                        + " AND s.status IN ('active','past_due')",
                accountId);
        if (rows.isEmpty()) {
            return java.util.Optional.empty();
        }
        Map<String, Object> row = rows.get(0);
        return java.util.Optional.of(new SubscriptionRef(
                String.valueOf(row.get("id")),
                ((Number) row.get("revision")).intValue(),
                String.valueOf(row.get("plan_version_id")),
                (BigDecimal) row.get("price"),
                String.valueOf(row.get("billing_cycle")),
                (Timestamp) row.get("period_end"),
                "trial".equals(String.valueOf(row.get("plan_audience")))));
    }

    /** 个人订单主体（§5.12 2026-11-23 登记）：主体=下单账号本人；不受理组织参数。 */
    private Map<String, Object> personalSubject(
            SessionPrincipal principal, Integer seats, String organizationName,
            String creditCode) {
        if (seats != null || organizationName != null || creditCode != null) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST,
                    "个人套餐不受理组织参数（席位/组织名称/信用代码）");
        }
        Map<String, Object> subject = new LinkedHashMap<>();
        subject.put("owner_type", "account");
        subject.put("owner_id", principal.accountId());
        subject.put("organization_id", null);
        return subject;
    }

    private Map<String, Object> loadVersion(String planVersionId) {
        if (planVersionId == null || planVersionId.isBlank()) {
            // code=null 补码（F-14）：下单请求不合法走既有订单域码（§5.12 登记）
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST, "plan_version_id 必填");
        }
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT pv.id, pv.price, pv.billing_cycle, pv.credits_included, pv.bonus_credits,"
                        + " pv.validity_days, pv.seat_count, p.audience FROM business_plan_version pv"
                        + " JOIN business_plan p ON p.id = pv.plan_id"
                        + " WHERE pv.id = ? AND pv.status = 'published'",
                planVersionId);
        if (rows.isEmpty()) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.NOT_FOUND, "套餐版本不存在或未发布");
        }
        String audience = String.valueOf(rows.get(0).get("audience"));
        if (!"organization".equals(audience) && !"personal".equals(audience)) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST,
                    "仅受理 organization/personal 受众套餐（trial 不受理下单）");
        }
        return rows.get(0);
    }

    /** 订单主体解析（§7.4.7 三项判定）：无归属→account 建团首购；有归属→组织（须 owner/admin）。 */
    private Map<String, Object> resolveSubject(
            SessionPrincipal principal, String organizationName, Integer seats) {
        List<Map<String, Object>> memberships = jdbc.queryForList(
                "SELECT m.organization_id, m.role FROM business_membership m"
                        + " WHERE m.account_id = ? AND m.status IN ('active','suspended','leaving')",
                principal.accountId());
        if (memberships.isEmpty()) {
            if (organizationName == null || organizationName.isBlank()) {
                throw new ApiException(
                        ApiError.ORG_NAME_INVALID, HttpStatus.BAD_REQUEST,
                        "建团首购须携带 organization_name（组织名称必填）");
            }
            Map<String, Object> subject = new LinkedHashMap<>();
            subject.put("owner_type", "account");
            subject.put("owner_id", principal.accountId());
            subject.put("organization_id", null);
            return subject;
        }
        Map<String, Object> membership = memberships.get(0);
        if (organizationName != null && !organizationName.isBlank()) {
            throw new ApiException(
                    ApiError.ACCOUNT_ALREADY_IN_ORGANIZATION,
                    HttpStatus.CONFLICT,
                    "该账号已归属组织（P-3 单归属），不能再次建团");
        }
        String role = String.valueOf(membership.get("role"));
        if (!"owner".equals(role) && !"admin".equals(role)) {
            throw new ApiException(
                    ApiError.ORG_ACCESS_DENIED,
                    HttpStatus.FORBIDDEN,
                    "组织套餐续购/升级仅限 owner/admin（US-ENT-16）");
        }
        if (seats != null) {
            // 席位缩减占用校验（履约-5；§7.11）：目标 ≥ active 成员＋pending 邀请，低于占用拒
            String orgId = String.valueOf(membership.get("organization_id"));
            Integer occupancy = jdbc.queryForObject(
                    "SELECT (SELECT COUNT(*) FROM business_membership WHERE organization_id = ?"
                            + " AND status = 'active') + (SELECT COUNT(*) FROM"
                            + " business_organization_invitation WHERE organization_id = ?"
                            + " AND status = 'pending')",
                    Integer.class,
                    orgId,
                    orgId);
            if (occupancy != null && seats < occupancy) {
                throw new ApiException(
                        ApiError.ORG_SEAT_REDUCE_BLOCKED,
                        HttpStatus.CONFLICT,
                        "席位缩减低于占用（active 成员＋pending 邀请=" + occupancy + "），须先处理成员/邀请");
            }
        }
        Map<String, Object> subject = new LinkedHashMap<>();
        subject.put("owner_type", "organization");
        subject.put("owner_id", membership.get("organization_id"));
        subject.put("organization_id", membership.get("organization_id"));
        return subject;
    }

    private String determineOrderType(
            Map<String, Object> subject,
            Map<String, Object> version,
            Integer seats,
            java.util.Optional<SubscriptionRef> accountSub) {
        if ("personal".equals(String.valueOf(version.get("audience")))) {
            // 个人判定（§5.12 2026-11-23 登记）：one_time 充值包沿 first 批次路径（无订阅语义）；
            // 试用占位→转正式 first；同版本→renewal；异版本→upgrade（差价正负由 resolveAmount 校验）
            if ("one_time".equals(String.valueOf(version.get("billing_cycle")))) {
                return "first";
            }
            if (accountSub.isEmpty()) {
                return "first"; // 无占用订阅首购（预期空位）
            }
            SubscriptionRef current = accountSub.get();
            if (current.trial()) {
                return "first"; // 试用转正式（§5.3：同事务取消用行建正式行）
            }
            if (current.planVersionId().equals(String.valueOf(version.get("id")))) {
                return "renewal"; // 同版本续费
            }
            return "upgrade"; // 版本升级（P-6 差价为正；降级走到期重购）
        }
        if ("account".equals(subject.get("owner_type"))) {
            return "first"; // 三项判定：account 主体＋first＋org 受众 → 建团首购
        }
        List<Map<String, Object>> subscriptions = jdbc.queryForList(
                "SELECT s.plan_version_id, pv.seat_count FROM business_subscription s"
                        + " JOIN business_plan_version pv ON pv.id = s.plan_version_id"
                        + " WHERE s.owner_type = 'organization' AND s.owner_id = ?"
                        + " AND s.status IN ('active','past_due')",
                String.valueOf(subject.get("owner_id")));
        if (subscriptions.isEmpty()) {
            return "first"; // 到期后重新首购（存续态恢复）
        }
        Map<String, Object> current = subscriptions.get(0);
        boolean sameVersion = String.valueOf(current.get("plan_version_id"))
                .equals(String.valueOf(version.get("id")));
        int currentSeats = current.get("seat_count") == null
                ? 0
                : ((Number) current.get("seat_count")).intValue();
        int targetSeats = seats == null
                ? (version.get("seat_count") == null ? 0
                        : ((Number) version.get("seat_count")).intValue())
                : seats;
        if (sameVersion && targetSeats <= currentSeats) {
            return "renewal"; // 同版本再购一月
        }
        return "upgrade"; // 版本升级或席位扩容（P-6 差价为正）
    }

    /** 金额：first/renewal＝版本价；upgrade＝P-6 差价 (新−旧)×剩余天数/周期天数（负值拒）。 */
    private BigDecimal resolveAmount(
            String orderType,
            Map<String, Object> subject,
            Map<String, Object> version,
            java.util.Optional<SubscriptionRef> accountSub) {
        BigDecimal price = (BigDecimal) version.get("price");
        if (!"upgrade".equals(orderType)) {
            return price;
        }
        SubscriptionRef current;
        if ("account".equals(subject.get("owner_type"))) {
            current = accountSub.orElseThrow(() -> new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST, "无在期订阅可升级"));
        } else {
            Map<String, Object> row = jdbc.queryForMap(
                    "SELECT s.id, pv.price AS old_price, pv.billing_cycle AS old_cycle,"
                            + " s.period_end, s.plan_version_id FROM business_subscription s"
                            + " JOIN business_plan_version pv ON pv.id = s.plan_version_id"
                            + " WHERE s.owner_type = 'organization' AND s.owner_id = ?"
                            + " AND s.status IN ('active','past_due')",
                    String.valueOf(subject.get("owner_id")));
            current = new SubscriptionRef(
                    String.valueOf(row.get("id")),
                    null,
                    String.valueOf(row.get("plan_version_id")),
                    (BigDecimal) row.get("old_price"),
                    String.valueOf(row.get("old_cycle")),
                    (Timestamp) row.get("period_end"),
                    false);
        }
        BigDecimal oldPrice = current.price();
        long cycleDays = "yearly".equals(current.billingCycle()) ? 365 : 30;
        long remaining = Duration.between(clock.now(), current.periodEnd().toInstant()).toDays();
        if (remaining < 0) {
            remaining = 0;
        }
        BigDecimal diff = price.subtract(oldPrice);
        if (diff.signum() <= 0) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST,
                    "降级不受理（P-6：差价须为正；降级走到期重购）");
        }
        return diff.multiply(BigDecimal.valueOf(remaining))
                .divide(BigDecimal.valueOf(cycleDays), 2, RoundingMode.HALF_UP)
                .max(new BigDecimal("0.01"));
    }

    private String businessKey(
            Map<String, Object> subject,
            String audience,
            String orderType,
            String planVersionId,
            Integer seats) {
        String ownerKey = subject.get("owner_type") + ":" + subject.get("owner_id");
        String scope = "personal".equals(audience) ? "me" : "org";
        return switch (orderType) {
            case "first" -> scope + "-first:" + ownerKey + ":" + planVersionId;
            case "upgrade" -> "personal".equals(audience)
                    ? scope + "-upgrade:" + ownerKey + ":" + planVersionId
                    : scope + "-upgrade:" + ownerKey + ":" + planVersionId + ":" + seats;
            default -> scope + "-renewal:" + ownerKey + ":" + planVersionId;
        };
    }

    private String buildPurchaseContext(
            SessionPrincipal principal,
            Map<String, Object> subject,
            Map<String, Object> version,
            Integer seats,
            String organizationName,
            String creditCode) {
        // Hutool 统一 JSON 写入（整改 T04；F-11 半边；P-R5）：LinkedHashMap 保序、
        // 引号/控制字符安全转义，不再手拼（不可转义字符由下单前校验拦截）
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("purchaser_account_id", principal.accountId());
        if ("account".equals(subject.get("owner_type"))
                && subject.get("organization_id") == null
                && organizationName == null
                && "personal".equals(String.valueOf(version.get("audience")))) {
            // 个人购买快照：主体=下单账号本人（§5.12 2026-11-23 登记段）
            context.put("plan_version_id", String.valueOf(version.get("id")));
            return JSONUtil.toJsonStr(
                    new JSONObject(context, JSONConfig.create().setOrder(true)));
        }
        int seatCount = seats != null
                ? seats
                : (version.get("seat_count") == null
                        ? 0
                        : ((Number) version.get("seat_count")).intValue());
        context.put("organization_id", subject.get("organization_id"));
        context.put("seat_count", seatCount);
        if (organizationName != null) {
            context.put("organization_name", organizationName);
        }
        if (creditCode != null) {
            context.put("credit_code", creditCode);
        }
        context.put("plan_version_id", String.valueOf(version.get("id")));
        return JSONUtil.toJsonStr(new JSONObject(context, JSONConfig.create().setOrder(true)));
    }

    private Integer currentSubscriptionRevision(String organizationId) {
        List<Integer> revisions = jdbc.queryForList(
                "SELECT revision FROM business_subscription WHERE owner_type = 'organization'"
                        + " AND owner_id = ? AND status IN ('active','past_due')",
                Integer.class,
                organizationId);
        return revisions.isEmpty() ? null : revisions.get(0);
    }

    /** 渠道装配选择（整改 T02；P-R4）：uwork.payment.channel 必填显式配置，缺省 fake 全删。 */
    private PaymentChannel channel() {
        String name = environment.getRequiredProperty("uwork.payment.channel");
        return channels.stream()
                .filter(c -> c.name().equals(name))
                .findFirst()
                .orElseThrow(() -> new ApiException(
                        ApiError.PAYMENT_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE,
                        "支付渠道未装配：" + name));
    }

    private PaymentChannel.Credential credentialFor(Map<String, Object> order) {
        return channel().createPayment(new PaymentChannel.OrderPayment(
                String.valueOf(order.get("id")),
                String.valueOf(order.get("out_trade_no")),
                (BigDecimal) order.get("amount"),
                String.valueOf(order.get("currency")),
                "UWork 组织套餐"));
    }

    private Map<String, Object> orderView(Map<String, Object> order, PaymentChannel.Credential credential) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("id", order.get("id"));
        view.put("owner_type", order.get("owner_type"));
        view.put("owner_id", order.get("owner_id"));
        view.put("plan_version_id", order.get("plan_version_id"));
        view.put("out_trade_no", order.get("out_trade_no"));
        view.put("amount", order.get("amount"));
        view.put("currency", order.get("currency"));
        view.put("status", order.get("status"));
        view.put("order_type", order.get("order_type"));
        view.put("expected_subscription_revision", order.get("expected_subscription_revision"));
        view.put("paid_at", order.get("paid_at"));
        view.put("fulfillment_at", order.get("fulfillment_at"));
        view.put("conflict_reason", order.get("conflict_reason"));
        if (credential != null) {
            view.put("code_url", credential.codeUrl());
            view.put("payment", credential.extras());
        }
        return view;
    }

    private Map<String, Object> findOrder(String orderId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT * FROM business_order WHERE id = ?", orderId);
        if (rows.isEmpty()) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.NOT_FOUND, "订单不存在：" + orderId);
        }
        return rows.get(0);
    }

    private String newTradeNo() {
        return "UW" + TRADE_NO_TIME.format(clock.now())
                + "%06d".formatted(RANDOM.nextInt(1_000_000));
    }

    /** 组织名称校验（整改 T04；P-10 既有口径：1~128 字符、拒绝控制字符；不做内容审核）。 */
    private String validateOrganizationName(String name) {
        String trimmed = name.trim();
        if (trimmed.isEmpty() || trimmed.length() > 128) {
            throw new ApiException(
                    ApiError.ORG_NAME_INVALID, HttpStatus.BAD_REQUEST, "组织名称须为 1~128 字符");
        }
        return rejectControlChars(trimmed, "组织名称");
    }

    /** 信用代码校验（整改 T04；登记约束 VARCHAR(32)＋控制字符拒绝；P-4：不做真实性校验）。 */
    private String validateCreditCode(String code) {
        String trimmed = code.trim();
        if (trimmed.isEmpty() || trimmed.length() > 32) {
            throw new ApiException(
                    ApiError.ORG_NAME_INVALID, HttpStatus.BAD_REQUEST, "信用代码须为 1~32 字符");
        }
        return rejectControlChars(trimmed, "信用代码");
    }

    private String rejectControlChars(String value, String field) {
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            if (Character.isISOControl(c) || c == 0x7F) {
                throw new ApiException(
                        ApiError.ORG_NAME_INVALID, HttpStatus.BAD_REQUEST, field + "含非法控制字符");
            }
        }
        return value;
    }

    /**
     * 未决单意图比对（整改 T04；P-R1）：同参（意图剔除 purchaser 后一致＋金额＋版本一致）返回
     * 未决单回读；异参返回 null（调用方抛 ORDER_REQUEST_CONFLICT）。
     */
    private Map<String, Object> readMatchingOrder(
            List<Map<String, Object>> candidates,
            String purchaseContext,
            BigDecimal amount,
            String planVersionId) {
        Map<String, Object> prior = candidates.get(0);
        // 意图比对剔除 purchaser_account_id：business_key 表达组织级购买意图，
        // 不同管理角色代下单的同参请求＝同一意图（回读），非冲突
        boolean sameParams = intentOf(String.valueOf(prior.get("purchase_context")))
                .equals(intentOf(purchaseContext))
                && ((BigDecimal) prior.get("amount")).compareTo(amount) == 0
                && String.valueOf(prior.get("plan_version_id")).equals(planVersionId);
        return sameParams ? prior : null;
    }

    /** 意图键（剔除 purchaser；TreeMap 键序规范化规避 JSON 列存储的键重排差异）。 */
    private String intentOf(String contextJson) {
        Map<String, Object> context = new java.util.TreeMap<>();
        try {
            var root = new tools.jackson.databind.ObjectMapper().readTree(contextJson);
            root.propertyNames().forEach(
                    name -> {
                        if (!"purchaser_account_id".equals(name)) {
                            context.put(name, root.path(name).asString(""));
                        }
                    });
        } catch (Exception e) {
            // 不可解析＝非同参
        }
        return context.toString();
    }
}
