package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.billing.dao.BillingSubjectRepository;
import com.uwork.server.commerce.model.OrganizationProvisioningPort;
import com.uwork.server.commerce.model.OrganizationSeatGuardPort;
import com.uwork.server.commerce.payment.controller.PaymentCallbackController;
import com.uwork.server.commerce.plan.dao.PlanRepository;
import cn.hutool.json.JSONConfig;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.platform.audit.service.AuditService;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.commerce.payment.manager.PaymentChannel;
import com.uwork.server.commerce.plan.model.PlanSnapshotDO;
import com.uwork.server.commerce.plan.service.PlanSnapshotService;
import com.uwork.server.common.ClockHolder;
import com.uwork.server.common.ShortId;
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
import java.util.Set;
import org.springframework.core.env.Environment;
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
 * 履约事务→payment_conflict 不退款）；升级差价计价时点＝§5.3 2026-11-23 M-8 裁定：
 * 下单金额仅为预览不锁定，支付回调时点复算剩余天数入账，实付与复算不符置 payment_conflict。
 */
@Service
public class OrderService {

    private static final Set<String> ORDER_STATUSES = Set.of(
            "created", "paid", "payment_conflict", "refunding", "refunded", "closed");
    private static final Set<Integer> ORDER_PAGE_SIZES = Set.of(5, 10, 20, 50, 100);
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final DateTimeFormatter TRADE_NO_TIME =
            DateTimeFormatter.ofPattern("yyyyMMddHHmmss").withZone(java.time.ZoneOffset.UTC);

    private final PlanSnapshotService snapshots;
    private final OrganizationSeatGuardPort seatGuard;
    private final JdbcTemplate jdbc;
    private final BillingSubjectRepository subjects;
    private final FulfillmentService fulfillment;
    private final AuditService audit;
    private final ClockHolder clock;
    private final TransactionTemplate tx;
    private final List<PaymentChannel> channels;
    private final org.springframework.core.env.Environment environment;

    public OrderService(
            JdbcTemplate jdbc,
            BillingSubjectRepository subjects,
            FulfillmentService fulfillment,
            PlanSnapshotService snapshots,
            OrganizationSeatGuardPort seatGuard,
            AuditService audit,
            ClockHolder clock,
            TransactionTemplate tx,
            List<PaymentChannel> channels,
            Environment environment) {
        this.jdbc = jdbc;
        this.subjects = subjects;
        this.fulfillment = fulfillment;
        this.snapshots = snapshots;
        this.seatGuard = seatGuard;
        this.audit = audit;
        this.clock = clock;
        this.tx = tx;
        this.channels = channels;
        this.environment = environment;
    }

    /** POST /api/v1/orders：下单（登录态；受众/判定/幂等/渠道凭据）。 */
    public Map<String, Object> createOrder(
            SessionPrincipal principal,
            String planId,
            Integer expectedConfigVersion,
            String organizationName,
            String creditCode) {
        if (planId == null || planId.isBlank()) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST, "plan_id 必填");
        }
        if (expectedConfigVersion == null) {
            throw new ApiException(
                    ApiError.PLAN_CONFIG_CHANGED, HttpStatus.CONFLICT, "config_version 必填");
        }
        String safeName = organizationName == null ? null : validateOrganizationName(organizationName);
        String safeCreditCode = creditCode == null ? null : validateCreditCode(creditCode);
        String businessKey = businessKey(principal, planId, expectedConfigVersion, safeName,
                safeCreditCode);
        List<Map<String, Object>> existing = jdbc.queryForList(
                "SELECT * FROM business_order WHERE business_key = ? AND status = 'created'",
                businessKey);
        if (!existing.isEmpty()) {
            Map<String, Object> prior = existing.get(0);
            Map<String, Object> context = parsePurchaseContext(prior);
            if (expectedConfigVersion == null) {
                throw requestConflict(businessKey);
            }
            if (samePurchaseIntent(context, principal.accountId(), safeName, safeCreditCode,
                    expectedConfigVersion)) {
                return orderView(prior, credentialFor(prior));
            }
            throw requestConflict(businessKey);
        }

        String outTradeNo = newTradeNo();
        channel().validatePayment();
        Map<String, Object> order;
        try {
            order = tx.execute(status -> {
                PlanSnapshotDO snapshot = snapshots.snapshotForOrder(planId, expectedConfigVersion);
                validateSnapshotAudience(snapshot);
                Map<String, Object> subject = "personal".equals(snapshot.audience())
                        ? personalSubject(principal, safeName, safeCreditCode)
                        : resolveSubject(principal, safeName);
                if ("organization".equals(snapshot.audience())
                        && subject.get("organization_id") != null) {
                    seatGuard.requireTargetSeats(
                            String.valueOf(subject.get("organization_id")), snapshot.seatCount());
                }
                java.util.Optional<SubscriptionRef> accountSub = "personal".equals(snapshot.audience())
                        ? currentAccountSubscription(principal.accountId())
                        : java.util.Optional.empty();
                String orderType = determineOrderType(subject, snapshot, accountSub);
                BigDecimal amount = resolveAmount(orderType, subject, snapshot, accountSub);
                String purchaseContext = buildPurchaseContext(principal, subject, snapshot,
                        safeName, safeCreditCode);
                String trialSubscriptionId = "personal".equals(snapshot.audience())
                        && "first".equals(orderType)
                        && accountSub.filter(SubscriptionRef::trial).isPresent()
                                ? accountSub.get().subscriptionId()
                                : null;
                Integer expectedRevision;
                if ("first".equals(orderType)) {
                    expectedRevision = trialSubscriptionId == null
                            ? null
                            : accountSub.get().revision();
                } else if ("personal".equals(snapshot.audience())) {
                    expectedRevision = accountSub.map(SubscriptionRef::revision).orElse(null);
                } else {
                    expectedRevision = currentSubscriptionRevision(
                            String.valueOf(subject.get("owner_id")));
                }
                String orderId = ShortId.next();
                jdbc.update(
                        "INSERT INTO business_order (id, owner_type, owner_id, plan_snapshot_id,"
                                + " out_trade_no, amount, currency, status, order_type,"
                                + " subscription_id, expected_subscription_revision,"
                                + " business_key, purchase_context)"
                                + " VALUES (?, ?, ?, ?, ?, ?, ?, 'created', ?, ?, ?, ?, ?)",
                        orderId,
                        subject.get("owner_type"),
                        subject.get("owner_id"),
                        snapshot.id(),
                        outTradeNo,
                        amount,
                        snapshot.currency(),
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
        } catch (org.springframework.dao.DuplicateKeyException e) {
            List<Map<String, Object>> winners = jdbc.queryForList(
                    "SELECT * FROM business_order WHERE business_key = ? AND status = 'created'",
                    businessKey);
            if (winners.isEmpty()) {
                throw requestConflict(businessKey);
            }
            Map<String, Object> winner = winners.get(0);
            Map<String, Object> context = parsePurchaseContext(winner);
            if (!samePurchaseIntent(context, principal.accountId(), safeName, safeCreditCode,
                    expectedConfigVersion)) {
                throw requestConflict(businessKey);
            }
            return orderView(winner, credentialFor(winner));
        }
        PaymentChannel.Credential credential = channel().createPayment(
                new PaymentChannel.OrderPayment(
                        String.valueOf(order.get("id")),
                        outTradeNo,
                        (BigDecimal) order.get("amount"),
                        String.valueOf(order.get("currency")),
                        paymentDescription(order)));
        return orderView(order, credential);
    }

    private ApiException requestConflict(String businessKey) {
        return new ApiException(
                ApiError.ORDER_REQUEST_CONFLICT,
                HttpStatus.CONFLICT,
                "同业务意图下单参数与既有订单不同（business_key=" + businessKey + "）");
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

    /** GET /api/v1/me/orders：本人个人订单只读分页（含套餐快照名称/周期/金额/状态/冲突说明）。 */
    public Map<String, Object> listPersonalOrders(
            SessionPrincipal principal, int page, int size, String status) {
        if (page < 0) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST, "page 须为非负整数");
        }
        if (!ORDER_PAGE_SIZES.contains(size)) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST, "size 仅支持 5/10/20/50/100");
        }
        String safeStatus = status == null || status.isBlank() ? null : status.trim();
        if (safeStatus != null && !ORDER_STATUSES.contains(safeStatus)) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST, "status 不在订单状态白名单内");
        }
        StringBuilder where = new StringBuilder(
                " WHERE o.owner_type = 'account' AND o.owner_id = ?");
        List<Object> params = new java.util.ArrayList<>();
        params.add(principal.accountId());
        if (safeStatus != null) {
            where.append(" AND o.status = ?");
            params.add(safeStatus);
        }
        Long total = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_order o" + where, Long.class, params.toArray());
        List<Object> pageParams = new java.util.ArrayList<>(params);
        pageParams.add(size);
        pageParams.add(page * size);
        List<Map<String, Object>> items = jdbc.queryForList(
                "SELECT o.id, o.plan_snapshot_id, ps.name AS plan_name, ps.code AS plan_code,"
                        + " ps.billing_cycle, o.amount, o.currency, o.status, o.order_type,"
                        + " o.created_at, o.paid_at, o.conflict_reason"
                        + " FROM business_order o"
                        + " JOIN business_plan_snapshot ps ON ps.id = o.plan_snapshot_id"
                        + where
                        + " ORDER BY o.created_at DESC, o.id DESC LIMIT ? OFFSET ?",
                pageParams.toArray());
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("page", page);
        view.put("size", size);
        view.put("total", total == null ? 0 : total);
        view.put("items", items);
        return view;
    }

    /**
     * POST /api/v1/orders/{id}/payment：原订单重取支付凭据（US-CLI-203；§5.14.3）。
     *
     * <p>仅本人个人订单、created 状态、原快照仍存在且订阅前置成立时复用原 out_trade_no
     * 调既有渠道凭据；不新建订单/不发放/不改订单；paid/closed/payment_conflict 禁止再取。
     */
    public Map<String, Object> recreatePayment(SessionPrincipal principal, String orderId) {
        Map<String, Object> order = findOrder(orderId);
        if (!"account".equals(String.valueOf(order.get("owner_type")))
                || !String.valueOf(order.get("owner_id")).equals(principal.accountId())) {
            throw new ApiException(
                    ApiError.ORG_ACCESS_DENIED, HttpStatus.FORBIDDEN, "仅下单账号本人可继续支付订单");
        }
        String status = String.valueOf(order.get("status"));
        if (!"created".equals(status)) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE,
                    HttpStatus.CONFLICT,
                    "订单状态不可继续支付：" + status);
        }
        List<Map<String, Object>> snapshots = jdbc.queryForList(
                "SELECT id, audience, billing_cycle FROM business_plan_snapshot WHERE id = ?",
                order.get("plan_snapshot_id"));
        if (snapshots.isEmpty()) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT, "订单套餐快照不存在，不能继续支付");
        }
        Map<String, Object> snapshot = snapshots.get(0);
        if (!"personal".equals(String.valueOf(snapshot.get("audience")))) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT, "仅个人套餐订单支持继续支付");
        }
        Object expectedRaw = order.get("expected_subscription_revision");
        Integer expectedRevision = expectedRaw == null ? null : ((Number) expectedRaw).intValue();
        List<Map<String, Object>> subscriptions = jdbc.queryForList(
                "SELECT id, revision FROM business_subscription WHERE owner_type = 'account'"
                        + " AND owner_id = ? AND status IN ('active','past_due')",
                principal.accountId());
        if (expectedRevision != null) {
            if (subscriptions.isEmpty()) {
                throw new ApiException(
                        ApiError.ORDER_INVALID_STATE,
                        HttpStatus.CONFLICT,
                        "订阅状态已变化，不能继续支付原订单，请重新选择套餐");
            }
            Map<String, Object> current = subscriptions.get(0);
            int revision = ((Number) current.get("revision")).intValue();
            Object subscriptionId = order.get("subscription_id");
            if (revision != expectedRevision
                    || (subscriptionId != null
                            && !String.valueOf(subscriptionId).equals(String.valueOf(current.get("id"))))) {
                throw new ApiException(
                        ApiError.ORDER_INVALID_STATE,
                        HttpStatus.CONFLICT,
                        "订阅版本已变化，不能继续支付原订单，请重新选择套餐");
            }
        } else if (!"one_time".equals(String.valueOf(snapshot.get("billing_cycle")))
                && !subscriptions.isEmpty()) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE,
                    HttpStatus.CONFLICT,
                    "账号已有生效订阅，原订单不再适用，请重新选择套餐");
        }
        PaymentChannel.Credential credential = credentialFor(order);
        return orderView(order, credential);
    }

    /** 回调半边（PaymentCallbackController 调用；验签已过）：状态机幂等→金额比对→履约→冲突留痕。 */
    public void handlePaymentCallback(String outTradeNo, boolean paid, BigDecimal amount) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT * FROM business_order WHERE out_trade_no = ?", outTradeNo);
        if (rows.isEmpty()) {
            audit.appendSystem(
                    "payment-callback",
                    "payment.callback_unknown",
                    "order",
                    outTradeNo,
                    null,
                    Map.of(
                            "paid", paid,
                            "amount", amount == null ? "unknown" : amount.toPlainString()));
            return;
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
            // 金额比对（整改 T03；F-03；§5.12＋M-8 计价时点裁定 §5.3）：应付基准＝
            // payableAtCallback——upgrade 订单以支付回调时点复算差价（下单金额仅预览不锁定，
            // 剩余天数按回调 clock 计、公式不变）；revision 与下单期望不一致的陈旧单不复算
            // （金额面不动，交履约侧 revision_mismatch 处置，防冲突原因被金额面改写）。
            // 渠道回传金额可验证且与应付不等 → payment_conflict 留痕不入账（复算不符携带
            // 应付/实付供人工定差，先例 HAZARD-25 资金显式待人工），受「未处置不得重复发放」约束
            Payable payable = payableAtCallback(locked);
            if (amount != null && payable.amount() != null
                    && amount.compareTo(payable.amount()) != 0) {
                String reason = payable.recalculated()
                        ? "金额不符（差价复算应付=" + payable.amount().toPlainString()
                                + "，实付=" + amount.toPlainString() + "）"
                        : "金额不符";
                jdbc.update(
                        "UPDATE business_order SET status = 'payment_conflict', paid_at = ?,"
                                + " conflict_reason = ? WHERE id = ?",
                        Timestamp.from(clock.now()),
                        reason,
                        locked.get("id"));
                return;
            }
            // 复算一致且异于下单预览：按复算值入账（不按预览值入账，M-8）＋审计留痕
            BigDecimal previewAmount = (BigDecimal) locked.get("amount");
            if (payable.recalculated() && payable.amount().compareTo(previewAmount) != 0) {
                jdbc.update(
                        "UPDATE business_order SET amount = ? WHERE id = ?",
                        payable.amount(),
                        locked.get("id"));
                locked.put("amount", payable.amount());
                audit.append(
                        "order.amount_reconciled",
                        purchaserOf(String.valueOf(locked.get("purchase_context"))),
                        null,
                        Map.of(
                                "order_id", String.valueOf(locked.get("id")),
                                "preview_amount", previewAmount,
                                "paid_amount", payable.amount()));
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
            String planId,
            BigDecimal price,
            String billingCycle,
            Timestamp periodEnd,
            boolean trial) {}

    private java.util.Optional<SubscriptionRef> currentAccountSubscription(String accountId) {
        List<Map<String, Object>> rows = jdbc.queryForList(
                "SELECT s.id, s.revision, ps.plan_id, ps.price, ps.billing_cycle, s.period_end,"
                        + " ps.audience FROM business_subscription s"
                        + " JOIN business_plan_snapshot ps ON ps.id = s.plan_snapshot_id"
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
                String.valueOf(row.get("plan_id")),
                (BigDecimal) row.get("price"),
                String.valueOf(row.get("billing_cycle")),
                (Timestamp) row.get("period_end"),
                "trial".equals(String.valueOf(row.get("audience")))));
    }

    /** 个人订单主体（§5.12 2026-11-23 登记）：主体=下单账号本人；不受理组织参数。 */
    private Map<String, Object> personalSubject(
            SessionPrincipal principal, String organizationName, String creditCode) {
        if (organizationName != null || creditCode != null) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST,
                    "个人套餐不受理组织参数（组织名称/信用代码）");
        }
        Map<String, Object> subject = new LinkedHashMap<>();
        subject.put("owner_type", "account");
        subject.put("owner_id", principal.accountId());
        subject.put("organization_id", null);
        return subject;
    }

    private void validateSnapshotAudience(PlanSnapshotDO snapshot) {
        if (!"organization".equals(snapshot.audience()) && !"personal".equals(snapshot.audience())) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST,
                    "仅受理 organization/personal 受众套餐（trial 不受理下单）");
        }
        if ("organization".equals(snapshot.audience())
                && (snapshot.seatCount() == null || snapshot.seatCount() <= 0)) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT, "组织套餐未配置固定席位");
        }
        if ("organization".equals(snapshot.audience()) && "one_time".equals(snapshot.billingCycle())) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST,
                    "一次性充值包不适用组织订阅");
        }
    }

    /** 订单主体解析（§7.4.7 三项判定）：无归属→account 建团首购；有归属→组织（须 owner/admin）。 */
    private Map<String, Object> resolveSubject(
            SessionPrincipal principal, String organizationName) {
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
        Map<String, Object> subject = new LinkedHashMap<>();
        subject.put("owner_type", "organization");
        subject.put("owner_id", membership.get("organization_id"));
        subject.put("organization_id", membership.get("organization_id"));
        return subject;
    }

    private String determineOrderType(
            Map<String, Object> subject,
            PlanSnapshotDO snapshot,
            java.util.Optional<SubscriptionRef> accountSub) {
        if ("personal".equals(snapshot.audience())) {
            // 个人判定：充值包只发批次；试用转正式首购；同套餐续费；异套餐升级。
            if ("one_time".equals(snapshot.billingCycle())) {
                return "first";
            }
            if (accountSub.isEmpty()) {
                return "first";
            }
            SubscriptionRef current = accountSub.get();
            if (current.trial()) {
                return "first";
            }
            return current.planId().equals(snapshot.planId()) ? "renewal" : "upgrade";
        }
        if ("account".equals(subject.get("owner_type"))) {
            return "first";
        }
        List<Map<String, Object>> subscriptions = jdbc.queryForList(
                "SELECT ps.plan_id, ps.seat_count FROM business_subscription s"
                        + " JOIN business_plan_snapshot ps ON ps.id = s.plan_snapshot_id"
                        + " WHERE s.owner_type = 'organization' AND s.owner_id = ?"
                        + " AND s.status IN ('active','past_due')",
                String.valueOf(subject.get("owner_id")));
        if (subscriptions.isEmpty()) {
            return "first";
        }
        Map<String, Object> current = subscriptions.get(0);
        int currentSeats = current.get("seat_count") == null
                ? 0
                : ((Number) current.get("seat_count")).intValue();
        int targetSeats = snapshot.seatCount() == null ? 0 : snapshot.seatCount();
        return current.get("plan_id").equals(snapshot.planId()) && targetSeats <= currentSeats
                ? "renewal"
                : "upgrade";
    }

    /**
     * 金额（下单半边＝预览，M-8 §5.3 计价时点：不构成锁定）：first/renewal＝版本价；
     * upgrade＝P-6 差价 (新−旧)×剩余天数/周期天数（负值拒）。支付回调时点复算见 payableAtCallback。
     */
    private BigDecimal resolveAmount(
            String orderType,
            Map<String, Object> subject,
            PlanSnapshotDO snapshot,
            java.util.Optional<SubscriptionRef> accountSub) {
        BigDecimal price = snapshot.price();
        if (!"upgrade".equals(orderType)) {
            return price;
        }
        SubscriptionRef current;
        if ("account".equals(subject.get("owner_type"))) {
            current = accountSub.orElseThrow(() -> new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST, "无在期订阅可升级"));
        } else {
            Map<String, Object> row = jdbc.queryForMap(
                    "SELECT s.id, ps.price AS old_price, ps.billing_cycle AS old_cycle,"
                            + " s.period_end, ps.plan_id FROM business_subscription s"
                            + " JOIN business_plan_snapshot ps ON ps.id = s.plan_snapshot_id"
                            + " WHERE s.owner_type = 'organization' AND s.owner_id = ?"
                            + " AND s.status IN ('active','past_due')",
                    String.valueOf(subject.get("owner_id")));
            current = new SubscriptionRef(
                    String.valueOf(row.get("id")),
                    null,
                    String.valueOf(row.get("plan_id")),
                    (BigDecimal) row.get("old_price"),
                    String.valueOf(row.get("old_cycle")),
                    (Timestamp) row.get("period_end"),
                    false);
        }
        BigDecimal oldPrice = current.price();
        BigDecimal diff = price.subtract(oldPrice);
        if (diff.signum() <= 0) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.BAD_REQUEST,
                    "降级不受理（P-6：差价须为正；降级走到期重购）");
        }
        return proratedUpgradeDiff(price, oldPrice, current.billingCycle(), clock.now(),
                current.periodEnd().toInstant());
    }

    /**
     * P-6 差价算式（§5.3 公式，不随计价时点变化；下单预览与回调复算共用同一算式）：
     * (新−旧)×剩余天数/周期总天数，剩余天数=period_end−计价时点（不足一日截断），2 位 HALF_UP，下限 0.01。
     */
    private static BigDecimal proratedUpgradeDiff(
            BigDecimal newPrice,
            BigDecimal oldPrice,
            String oldBillingCycle,
            Instant now,
            Instant periodEnd) {
        long cycleDays = "yearly".equals(oldBillingCycle) ? 365 : 30;
        long remaining = Duration.between(now, periodEnd).toDays();
        if (remaining < 0) {
            remaining = 0;
        }
        return newPrice.subtract(oldPrice)
                .multiply(BigDecimal.valueOf(remaining))
                .divide(BigDecimal.valueOf(cycleDays), 2, RoundingMode.HALF_UP)
                .max(new BigDecimal("0.01"));
    }

    /** 回调应付基准（M-8 §5.3 计价时点）：upgrade＝回调时点复算差价；其余＝订单存续金额。 */
    private record Payable(BigDecimal amount, boolean recalculated) {}

    /** 支付回调时点复算升级差价；价格均取自订单快照与当前订阅快照。 */
    private Payable payableAtCallback(Map<String, Object> order) {
        BigDecimal stored = (BigDecimal) order.get("amount");
        if (!"upgrade".equals(String.valueOf(order.get("order_type")))) {
            return new Payable(stored, false); // first/renewal 无时间依赖，版本价即应付
        }
        List<Map<String, Object>> subs = jdbc.queryForList(
                "SELECT s.revision, s.period_end, ps.price AS old_price, ps.billing_cycle AS"
                        + " old_cycle FROM business_subscription s JOIN business_plan_snapshot ps"
                        + " ON ps.id = s.plan_snapshot_id WHERE s.owner_type = ? AND s.owner_id = ?"
                        + " AND s.status IN ('active','past_due')",
                order.get("owner_type"),
                order.get("owner_id"));
        if (subs.isEmpty()) {
            return new Payable(stored, false);
        }
        Map<String, Object> sub = subs.get(0);
        Integer expected = (Integer) order.get("expected_subscription_revision");
        if (expected == null || ((Number) sub.get("revision")).intValue() != expected) {
            return new Payable(stored, false);
        }
        BigDecimal newPrice = jdbc.queryForObject(
                "SELECT price FROM business_plan_snapshot WHERE id = ?",
                BigDecimal.class,
                order.get("plan_snapshot_id"));
        return new Payable(
                proratedUpgradeDiff(
                        newPrice,
                        (BigDecimal) sub.get("old_price"),
                        String.valueOf(sub.get("old_cycle")),
                        clock.now(),
                        ((Timestamp) sub.get("period_end")).toInstant()),
                true);
    }

    /** 审计 actor＝下单账号（purchase_context.purchaser_account_id，与履约审计同口径）。 */
    private static String purchaserOf(String contextJson) {
        try {
            String purchaser = JSONUtil.parseObj(contextJson).getStr("purchaser_account_id");
            return purchaser == null ? "system" : purchaser;
        } catch (Exception e) {
            return "system"; // 载荷不可解析按系统动作留痕（不阻断入账）
        }
    }

    private String businessKey(
            SessionPrincipal principal,
            String planId,
            Integer configVersion,
            String organizationName,
            String creditCode) {
        String intent = cn.hutool.crypto.digest.DigestUtil.sha256Hex(
                (organizationName == null ? "" : organizationName) + "\u0000"
                        + (creditCode == null ? "" : creditCode));
        return "order-intent:" + principal.accountId() + ":" + planId + ":" + configVersion
                + ":" + intent;
    }

    private String buildPurchaseContext(
            SessionPrincipal principal,
            Map<String, Object> subject,
            PlanSnapshotDO snapshot,
            String organizationName,
            String creditCode) {
        Map<String, Object> context = new LinkedHashMap<>();
        context.put("purchaser_account_id", principal.accountId());
        context.put("plan_id", snapshot.planId());
        context.put("plan_snapshot_id", snapshot.id());
        context.put("config_version", snapshot.configVersion());
        context.put("audience", snapshot.audience());
        if (!"personal".equals(snapshot.audience())) {
            context.put("organization_id", subject.get("organization_id"));
            context.put("seat_count", snapshot.seatCount());
            if (organizationName != null) {
                context.put("organization_name", organizationName);
            }
            if (creditCode != null) {
                context.put("credit_code", creditCode);
            }
        }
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
                paymentDescription(order)));
    }

    static String paymentDescription(Map<String, Object> order) {
        try {
            Object audience = JSONUtil.parseObj(String.valueOf(order.get("purchase_context")))
                    .get("audience");
            if ("personal".equals(audience)) {
                return "UWork 个人套餐";
            }
            if ("organization".equals(audience)) {
                return "UWork 组织套餐";
            }
        } catch (Exception ignored) {
            // 描述不阻断支付凭据重取；未知上下文使用中性名称。
        }
        return "UWork 套餐";
    }

    private Map<String, Object> orderView(Map<String, Object> order, PaymentChannel.Credential credential) {
        Map<String, Object> view = new LinkedHashMap<>();
        view.put("id", order.get("id"));
        view.put("owner_type", order.get("owner_type"));
        view.put("owner_id", order.get("owner_id"));
        view.put("plan_snapshot_id", order.get("plan_snapshot_id"));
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

    private boolean samePurchaseIntent(
            Map<String, Object> context,
            String accountId,
            String organizationName,
            String creditCode,
            Integer configVersion) {
        Object expectedVersion = context.get("config_version");
        return (organizationName == null || organizationName.equals(context.get("organization_name")))
                && (creditCode == null || creditCode.equals(context.get("credit_code")))
                && (configVersion == null
                        || expectedVersion != null && configVersion.equals(((Number) expectedVersion).intValue()))
                && (accountId.equals(context.get("purchaser_account_id"))
                        || !"account".equals(context.get("owner_type")));
    }

    private Map<String, Object> parsePurchaseContext(Map<String, Object> order) {
        try {
            Map<String, Object> context = new LinkedHashMap<>();
            var root = new tools.jackson.databind.ObjectMapper().readTree(
                    String.valueOf(order.get("purchase_context")));
            root.propertyNames().forEach(name -> {
                var value = root.path(name);
                context.put(name, value.isNumber() ? value.numberValue() : value.asText(null));
            });
            return context;
        } catch (Exception e) {
            return Map.of();
        }
    }

}
