package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.billing.dao.BillingSubjectRepository;
import com.uwork.server.commerce.billing.dao.CreditLotRepository;
import com.uwork.server.commerce.billing.dao.MemberQuotaRepository;
import com.uwork.server.commerce.billing.dao.SettleBatchRepository;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.commerce.billing.service.RulesResolver.ResolvedRules;
import com.uwork.server.commerce.billing.model.SettleBatchDO;
import com.uwork.server.commerce.billing.dto.CloseRequest;
import com.uwork.server.commerce.billing.dto.ExecutionStateRequest;
import com.uwork.server.commerce.billing.dto.GuardVerdict;
import com.uwork.server.commerce.billing.dto.PrecheckRequest;
import com.uwork.server.commerce.pricing.dto.DimensionPrices;
import com.uwork.server.commerce.pricing.model.ModelPriceVersionDO;
import com.uwork.server.commerce.pricing.service.PriceModelCalculator;
import com.uwork.server.commerce.pricing.service.PriceModelQueryService;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 轮次时序（软件设计 §5.5.1/§5.5.2、§5.6；2026-11-29 聊天窗口重设计修订）：
 * 预检登记（session_id 必填；主体锁下插 open 批次 execution_state=running/state_version=1；
 * 同 reply 重复预检先校验 account/device/session/space 归属——closing/closed/stopped/expired
 * 直接拒绝不重开，仍 open 返回冻结快照，不查可变目录/价格、不延长 expires_at）；
 * 执行状态转换（execution-state 端点：running 幂等、其余必填 CAS、容量不足同事务置
 * waiting_admission 返回 429＋当前版本）；守卫查询（checkpoint 与 requireUsableRound 同一判断）；
 * 封账（close 只封账：同事务写 finished/stop/terminal 执行态/closing/closing_since/version+1，
 * terminal 即刻释放顶层执行名额）；超时扫描（原子收敛 expired/interrupted/terminal/closing）。
 */
@Service
public class RoundService {

    /** open 轮租期（超时以 interrupted 封账；值级验证项，保守取 2h；辅助轮固定 2 小时不续期）。 */
    static final Duration ROUND_LEASE = Duration.ofHours(2);

    /** 辅助轮合成轮标识（§5.13.1、ADR-032）：aux_ 前缀＋12 位 base32 小写。 */
    private static final java.util.regex.Pattern AUXILIARY_REPLY_ID =
            java.util.regex.Pattern.compile("^aux_[a-z2-7]{12}$");

    /** 团队并发组最大长度（V36 DDL 列宽；§5.5.2）。 */
    private static final int MAX_CONCURRENCY_GROUP_LENGTH = 64;

    /** 执行状态枚举（§5.6 登记：running/awaiting_permission/waiting_admission/terminal）。 */
    static final Set<String> EXECUTION_STATES =
            Set.of("running", "awaiting_permission", "waiting_admission", "terminal");

    /** close 合法 finished_reason（V1 DDL CHECK 同域）。 */
    private static final Set<String> FINISHED_REASONS =
            Set.of("completed", "error", "interrupted", "partial_due_to_credit");

    /** close 合法 stop_reason（§5.6 登记域＋2026-11-30 审查登记 billing_stopped；可空）。 */
    private static final Set<String> STOP_REASONS =
            Set.of("credit_exhausted", "quota_exhausted", "permission_revoked", "expired",
                    "error", "billing_stopped");

    /** 轮读轮询间隔（§5.6：初版 open 2s、closing 5s，产品常量不开放配置面）。 */
    public static final long POLL_OPEN_MS = 2000L;
    public static final long POLL_CLOSING_MS = 5000L;

    private static final DateTimeFormatter PERIOD_FORMAT = DateTimeFormatter.ofPattern("yyyy-MM");

    private final SettleBatchRepository batches;
    private final BillingSubjectRepository subjects;
    private final CreditLotRepository lots;
    private final MemberQuotaRepository quotas;
    private final PriceModelQueryService prices;
    private final com.uwork.server.commerce.model.ModelReadiness models;
    private final RulesResolver rules;
    private final GuardService guard;
    private final TransactionTemplate tx;
    private final ClockHolder clock;
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;
    private final CallAccountService accounting;

    public RoundService(
            SettleBatchRepository batches,
            BillingSubjectRepository subjects,
            CreditLotRepository lots,
            MemberQuotaRepository quotas,
            PriceModelQueryService prices,
            com.uwork.server.commerce.model.ModelReadiness models,
            RulesResolver rules,
            GuardService guard,
            TransactionTemplate tx,
            ClockHolder clock,
            org.springframework.jdbc.core.JdbcTemplate jdbc,
            CallAccountService accounting) {
        this.batches = batches;
        this.subjects = subjects;
        this.accounting = accounting;
        this.lots = lots;
        this.quotas = quotas;
        this.prices = prices;
        this.models = models;
        this.rules = rules;
        this.guard = guard;
        this.tx = tx;
        this.clock = clock;
        this.jdbc = jdbc;
    }

    public record Subject(String ownerType, String ownerId, String organizationId, Integer membershipVersion,
            String quotaPeriod) {}

    /** 主体解析：个人＝本人；组织＝business_organization_space 行→组织/成员/模型许可（§5.5.2-1）。 */
    public Subject resolveSubject(SessionPrincipal principal, String spaceId, String modelId) {
        List<Map<String, Object>> spaceRows = jdbc.queryForList(
                "SELECT organization_id FROM business_organization_space WHERE id = ? AND status"
                        + " = 'active'",
                spaceId);
        if (spaceRows.isEmpty()) {
            // T10 空间-3：归档/删除空间或伪造 space_id 的自报归属拒（语义错误码，原先 500）
            throw new ApiException(
                    ApiError.ORG_ACCESS_DENIED,
                    HttpStatus.FORBIDDEN,
                    "空间不存在或已归档（组织空间预检拒绝）");
        }
        String organizationId = (String) spaceRows.get(0).get("organization_id");
        // §7.11 方案 A（计划 T02 红验先行落点）：主体解析步骤即读组织状态——单行读取、零写放大、
        // 恢复自动放行；非 active 拒绝新预检/新调用登记（复用主体暂停语义码 §5.6）
        String organizationStatus = jdbc.queryForObject(
                "SELECT status FROM business_organization WHERE id = ?",
                String.class,
                organizationId);
        if (!"active".equals(organizationStatus)) {
            throw new ApiException(
                    ApiError.BILLING_SUBJECT_SUSPENDED,
                    HttpStatus.FORBIDDEN,
                    "组织当前状态 " + organizationStatus + "，组织空间新预检拒绝（§7.11 方案 A）");
        }
        // T03：成员关系读取语义化——移除/退出（leaving/left）或非成员的旧令牌新预检
        // 即拒 ORG_ACCESS_DENIED（原先空结果为 500，非语义拒绝）
        List<Map<String, Object>> memberships = jdbc.queryForList(
                "SELECT membership_version FROM business_membership WHERE organization_id = ?"
                        + " AND account_id = ? AND status = 'active'",
                organizationId,
                principal.accountId());
        if (memberships.isEmpty()) {
            throw new ApiException(
                    ApiError.ORG_ACCESS_DENIED,
                    HttpStatus.FORBIDDEN,
                    "非本组织有效成员（成员已移除/退出或从未加入），组织空间预检拒绝");
        }
        int membershipVersion =
                ((Number) memberships.get(0).get("membership_version")).intValue();
        rules.requireModelAllowed(organizationId, modelId);
        String period = PERIOD_FORMAT.format(clock.now().atZone(ZoneOffset.UTC));
        return new Subject("organization", organizationId, organizationId, membershipVersion, period);
    }

    /**
     * 预检请求形状校验（§5.6 2026-12-23 辅助轮协议扩展；§5.5.2 团队并发组）：chat 四项必填；
     * auxiliary 合成轮标识、会话为空、真实 space/model 标识必填且不得携 concurrency_group；
     * round_kind 缺省 chat、非法值拒绝；concurrency_group 仅 chat 可带、≤64 字符。
     */
    public static void validatePrecheckRequest(PrecheckRequest request) {
        String kind = roundKindOf(request);
        concurrencyGroupOf(request, kind);
        if ("auxiliary".equals(kind)) {
            if (request.reply_id() == null || !AUXILIARY_REPLY_ID.matcher(request.reply_id()).matches()) {
                throw new ApiException(
                        ApiError.GATEWAY_PARAM_REJECTED,
                        HttpStatus.BAD_REQUEST,
                        "辅助轮 reply_id 须匹配 ^aux_[a-z2-7]{12}$");
            }
            if (request.session_id() != null && !request.session_id().isBlank()) {
                throw new ApiException(
                        ApiError.GATEWAY_PARAM_REJECTED,
                        HttpStatus.BAD_REQUEST,
                        "辅助轮 session_id 必须为空");
            }
            if (request.space_id() == null || request.space_id().isBlank()
                    || request.model_id() == null || request.model_id().isBlank()) {
                throw new ApiException(
                        ApiError.GATEWAY_PARAM_REJECTED,
                        HttpStatus.BAD_REQUEST,
                        "space_id/model_id 必填");
            }
            return;
        }
        if (request.reply_id() == null || request.reply_id().isBlank()
                || request.session_id() == null || request.session_id().isBlank()
                || request.space_id() == null || request.space_id().isBlank()
                || request.model_id() == null || request.model_id().isBlank()) {
            throw new IllegalArgumentException("reply_id/session_id/space_id/model_id 必填");
        }
    }

    /** 团队并发组归一：chat 可带（去首尾空白、空串视为无组、≤64 字符）；辅助轮不得携带。 */
    static String concurrencyGroupOf(PrecheckRequest request, String roundKind) {
        String raw = request.concurrency_group();
        if ("auxiliary".equals(roundKind)) {
            if (raw != null && !raw.isBlank()) {
                throw new ApiException(
                        ApiError.GATEWAY_PARAM_REJECTED,
                        HttpStatus.BAD_REQUEST,
                        "辅助轮不允许携 concurrency_group");
            }
            return null;
        }
        if (raw == null) {
            return null;
        }
        String group = raw.trim();
        if (group.isEmpty()) {
            return null;
        }
        if (group.length() > MAX_CONCURRENCY_GROUP_LENGTH) {
            throw new ApiException(
                    ApiError.GATEWAY_PARAM_REJECTED,
                    HttpStatus.BAD_REQUEST,
                    "concurrency_group 超长（上限 " + MAX_CONCURRENCY_GROUP_LENGTH + "）");
        }
        return group;
    }

    /** 轮类型归一：缺省 chat，取值仅 chat/auxiliary（非法值 400 GATEWAY_PARAM_REJECTED）。 */
    static String roundKindOf(PrecheckRequest request) {
        String kind = request.round_kind();
        if (kind == null) {
            return "chat";
        }
        if (!"chat".equals(kind) && !"auxiliary".equals(kind)) {
            throw new ApiException(
                    ApiError.GATEWAY_PARAM_REJECTED,
                    HttpStatus.BAD_REQUEST,
                    "round_kind 仅允许 chat/auxiliary");
        }
        return kind;
    }

    /**
     * 预检登记（§5.5.2-1 修订、§5.6 输出）：session_id 必填；已有批次先校验
     * account/device/session/space——closing/closed/stopped/expired 拒绝不重开；仍 open 只校验
     * 归属并返回冻结快照（不查可变目录/价格、不延长 expires_at）；新轮才解析主体/成员/模型
     * 许可/价格/规则/容量，主体锁内二次查重后插 execution_state='running'/state_version=1。
     * 辅助轮（round_kind=auxiliary）：session_id 为空、合成轮标识，新轮路径不校验会话存在，
     * 并发与租期沿用同一口径。
     */
    public SettleBatchDO precheck(SessionPrincipal principal, PrecheckRequest request) {
        validatePrecheckRequest(request);
        if (principal.deviceId() == null) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID,
                    HttpStatus.CONFLICT,
                    "登录会话未绑定设备（§2.7.1 桌面会话必填）");
        }
        String roundKind = roundKindOf(request);
        String sessionId = "auxiliary".equals(roundKind) ? null : request.session_id();
        String concurrencyGroup = concurrencyGroupOf(request, roundKind);
        Instant now = clock.now();
        // 非锁定预读判定重放路径：已知批次走冻结快照（不查可变目录/价格）；判定竞态由
        // 主体锁内二次查重兜底
        boolean known = batches.findByReplyId(request.reply_id()).isPresent();
        final Subject subject;
        final PriceModelQueryService.EffectivePrice price;
        if (!known) {
            if ("auxiliary".equals(roundKind)) {
                models.requireDefaultReady(request.model_id());
            } else {
                models.requireReady(request.model_id());
            }
            subject = resolveSubjectFor(principal, request.space_id(), request.model_id());
            price = prices
                    .effectiveAt(request.model_id(), now)
                    .filter(candidate -> candidate.platformPrice().billingProfile()
                                    != com.uwork.server.common.BillingProfile.UNKNOWN
                            && candidate.platformPrice().billingProfile()
                                    == candidate.providerPrice().billingProfile()
                            && PriceModelCalculator.isComplete(candidate.providerPrice(),
                                    candidate.platformPrice().billingProfile()))
                    .orElseThrow(() -> new ApiException(
                            ApiError.BILLING_ROUND_INVALID,
                            HttpStatus.CONFLICT,
                            "模型无生效价格：" + request.model_id()));
            subjects.ensure(subject.ownerType(), subject.ownerId()); // 首触初始化在业务锁事务外（T07 F19）
        } else {
            subject = null;
            price = null;
        }
        return tx.execute(status -> {
            if (known) {
                // 重放路径：只持批次行锁（无主体锁、无写），冻结快照回读
                SettleBatchDO row = batches.lockByReplyId(request.reply_id())
                        .orElseThrow(() -> new ApiException(
                                ApiError.BILLING_PRECHECK_REQUIRED,
                                HttpStatus.CONFLICT,
                                "轮不存在（未预检）"));
                return replayCheck(row, principal, request, roundKind, sessionId, now);
            }
            // 新轮路径：固定锁序 主体→轮次（并发预检串行；§5.5.2-1）
            var subjectRow = subjects.lock(subject.ownerType(), subject.ownerId());
            if (!"active".equals(subjectRow.status())) {
                throw new ApiException(
                        ApiError.BILLING_SUBJECT_SUSPENDED, HttpStatus.FORBIDDEN, "计费主体消费准入已暂停");
            }
            // 主体锁内二次查重（§5.5.2-1）：并发同 reply 只建一批次
            Optional<SettleBatchDO> raced = batches.lockByReplyId(request.reply_id());
            if (raced.isPresent()) {
                return replayCheck(raced.get(), principal, request, roundKind, sessionId, now);
            }
            // 顶层执行准入计数（§5.5.2-0 修订：只计 running 且未过期）：仅新轮占用名额
            int occupied = batches.countOccupied(subject.ownerType(), subject.ownerId(), now);
            int limit = "organization".equals(subject.ownerType())
                    ? rules.effectiveMaxConcurrentRunsForOrganization(subject.organizationId())
                    : rules.effectiveMaxConcurrentRunsForAccount(subject.ownerId());
            // 团队并发组：同组已有运行中批次则共享既有名额，加入不再另占席
            boolean groupAlreadyRunning = concurrencyGroup != null
                    && batches.hasOccupiedGroup(
                            subject.ownerType(), subject.ownerId(), concurrencyGroup, now);
            if (!groupAlreadyRunning && occupied >= limit) {
                throw new ApiException(
                        ApiError.BILLING_CONCURRENCY_LIMIT,
                        HttpStatus.TOO_MANY_REQUESTS,
                        "顶层执行并发已达上限（当前占用 " + occupied + "，上限 " + limit + "）")
                        .withProperty("occupied", occupied)
                        .withProperty("limit", limit);
            }
            ResolvedRules resolved = "organization".equals(subject.ownerType())
                    ? rules.resolveForOrganization(subject.organizationId(), request.model_id())
                    : rules.resolveForAccount(subject.ownerId());
            SettleBatchDO row = new SettleBatchDO(
                    request.reply_id(),
                    principal.accountId(),
                    principal.deviceId(),
                    principal.authSessionId(),
                    sessionId,
                    request.space_id(),
                    subject.ownerType(),
                    subject.ownerId(),
                    subject.membershipVersion(),
                    subject.quotaPeriod(),
                    "open",
                    "running",
                    1L,
                    null,
                    null,
                    price.platformPrice().rateVersion(),
                    resolved.version(),
                    resolved.snapshotJson(),
                    fullPricingSnapshotJson(resolved.snapshotJson(), request.model_id(), price, now),
                    BigDecimal.ZERO,
                    BigDecimal.ZERO,
                    BigDecimal.ZERO,
                    null,
                    now,
                    now.plus(ROUND_LEASE),
                    now,
                    null,
                    roundKind,
                    concurrencyGroup);
            batches.insert(row);
            return batches.findByReplyId(request.reply_id()).orElse(row);
        });
    }

    /**
     * 重复预检归属与终态校验（§5.5.2-1 修订、§5.13.1 辅助轮归属含 round_kind）：
     * account/device/round_kind/session/space 归属一致才继续；
     * closing/closed/stopped/expired 一律拒绝（不重开）；仍 open 返回冻结快照——不查可变目录/
     * 价格、不推进 last_activity_at、不延长 expires_at（快照即既有批次行）。主体消费准入状态
     * 不属可变目录/价格（§5.5.2-5：预检均实时检查主体状态）——frozen 主体与 suspended 组织的
     * 重放预检仍拒 BILLING_SUBJECT_SUSPENDED（§7.11 方案 A 红验）。
     */
    private SettleBatchDO replayCheck(
            SettleBatchDO row, SessionPrincipal principal, PrecheckRequest request,
            String roundKind, String sessionId, Instant now) {
        if (!row.accountId().equals(principal.accountId())
                || !row.deviceId().equals(principal.deviceId())
                || !Objects.equals(row.roundKind(), roundKind)
                || !Objects.equals(row.sessionId(), sessionId)
                || !row.spaceId().equals(request.space_id())) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "轮次归属不符，拒绝重放");
        }
        replaySubjectAdmission(row);
        if ("closed".equals(row.status())) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "closed 轮永不重开");
        }
        if ("closing".equals(row.status())) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "closing 轮拒绝重复预检");
        }
        if (row.stopReason() != null) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "轮次已停止：" + row.stopReason());
        }
        if (row.expiresAt().isBefore(now)) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "轮次租期已过（expired）");
        }
        return row;
    }

    /** 重放预检的主体消费准入状态（只读）：billing_subject 行 active；组织主体另查组织 active。 */
    private void replaySubjectAdmission(SettleBatchDO row) {
        List<String> subjectStatus = jdbc.queryForList(
                "SELECT status FROM business_billing_subject WHERE owner_type = ? AND owner_id = ?",
                String.class,
                row.ownerType(),
                row.ownerId());
        if (subjectStatus.isEmpty() || !"active".equals(subjectStatus.get(0))) {
            throw new ApiException(
                    ApiError.BILLING_SUBJECT_SUSPENDED, HttpStatus.FORBIDDEN, "计费主体消费准入已暂停");
        }
        if ("organization".equals(row.ownerType())) {
            String organizationStatus = jdbc.queryForObject(
                    "SELECT status FROM business_organization WHERE id = ?",
                    String.class,
                    row.ownerId());
            if (!"active".equals(organizationStatus)) {
                throw new ApiException(
                        ApiError.BILLING_SUBJECT_SUSPENDED,
                        HttpStatus.FORBIDDEN,
                        "组织当前状态 " + organizationStatus + "，组织空间新预检拒绝（§7.11 方案 A）");
            }
        }
    }

    private Subject resolveSubjectFor(SessionPrincipal principal, String spaceId, String modelId) {
        // 按行存在性路由（非 active 状态行也走组织路径——由 resolveSubject 语义拒绝归档/删除，
        // 不能按 active 过滤把归档组织空间误判为个人空间，T10 空间-3）
        boolean orgSpace = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_organization_space WHERE id = ?",
                Integer.class,
                spaceId) > 0;
        if (orgSpace) {
            return resolveSubject(principal, spaceId, modelId);
        }
        // 个人主体只能本人（§5.5.2-1）；个人空间为本地实体，云端只记录 space_id
        return new Subject("account", principal.accountId(), null, null, null);
    }

    /**
     * 完整价格集（§5.5.2-1 价格集段）：本轮获准模型（许可规则 allowed_model_ids 非空取该集，
     * 否则全部有生效价模型）逐一冻结平台价版本（系数、兑换比例、四维平台价、思考模式输出价、最低费）、
     * 供应商原价版本（真实币种/单位、四维三态、思考模式输出价）、阶梯档与忙闲时段——
     * 结算不重读可变规则；维度未补齐（missing）的模型不入快照（admit 时明确拒绝）。
     */
    private String fullPricingSnapshotJson(
            String resolvedRulesJson, String modelId, PriceModelQueryService.EffectivePrice mainPrice, Instant now) {
        java.util.LinkedHashSet<String> granted = new java.util.LinkedHashSet<>();
        granted.add(modelId);
        java.util.Set<String> allowedModels = java.util.Set.of();
        try {
            var root = new tools.jackson.databind.ObjectMapper().readTree(resolvedRulesJson);
            var allowed = root.path("allowed_model_ids");
            if (allowed.isArray() && !allowed.isEmpty()) {
                java.util.LinkedHashSet<String> fromRules = new java.util.LinkedHashSet<>();
                fromRules.add(modelId); // 预检主模型恒在获准集
                for (var entry : allowed) {
                    fromRules.add(entry.asString());
                }
                allowedModels = fromRules;
                granted.clear();
                granted.addAll(fromRules);
            } else {
                // 无许可收窄（§5.3 个人＝全部公开模型）：获准集＝全部有生效价模型
                for (ModelPriceVersionDO row : prices.listEffective(now)) {
                    granted.add(row.modelId());
                }
            }
        } catch (ApiException e) {
            throw e;
        } catch (Exception e) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "规则快照不可解析");
        }
        // 账号级默认决策模型：轮内决策辅助可能调用，须一并冻结平台价快照（§5.5.2-1，ADR-044）；
        // 组织规则收窄 allowed_model_ids 时同样受该许可集约束，不在许可集内则不冻结（决策辅助降级关闭）。
        List<String> decisionDefaults = jdbc.queryForList(
                "SELECT decision_model_id FROM system_model_defaults ORDER BY version DESC LIMIT 1",
                String.class);
        if (!decisionDefaults.isEmpty()) {
            String decisionModelId = decisionDefaults.get(0);
            if (decisionModelId != null && !decisionModelId.isBlank()
                    && (allowedModels.isEmpty() || allowedModels.contains(decisionModelId))) {
                granted.add(decisionModelId);
            }
        }
        Map<String, PricingSnapshot.ModelPriceSet> models = new java.util.LinkedHashMap<>();
        for (String model : granted) {
            Optional<PriceModelQueryService.EffectivePrice> effective = model.equals(modelId)
                    ? Optional.of(mainPrice)
                    : prices.effectiveAt(model, now);
            if (effective.isEmpty()) {
                continue; // 许可集内无生效价模型：不入价格集（admit 时该模型明确拒绝）
            }
            PricingSnapshot.ModelPriceSet set = toPriceSet(model, effective.get());
            if (set != null) {
                models.put(model, set);
            }
        }
        return PricingSnapshot.toJson(models);
    }

    /** 单模型冻结价格集：原价维度或平台价不完整时返回 null（告警态模型不入快照）。 */
    private static PricingSnapshot.ModelPriceSet toPriceSet(
            String modelId, PriceModelQueryService.EffectivePrice effective) {
        ModelPriceVersionDO platform = effective.platformPrice();
        var profile = platform.billingProfile();
        if (profile == com.uwork.server.common.BillingProfile.UNKNOWN
                || effective.providerPrice().billingProfile() != profile
                || !PriceModelCalculator.isComplete(effective.providerPrice(), profile)) {
            return null; // 历史未知 profile 版本不得用于新调用；适用维度未补齐不入快照
        }
        if ((profile.appliesTo("input_uncached") && platform.inputUncachedCreditsPerMtok() == null)
                || (profile.appliesTo("cache_read") && platform.cacheReadCreditsPerMtok() == null)
                || (profile.appliesTo("cache_write") && platform.cacheWriteCreditsPerMtok() == null)
                || (profile.appliesTo("output") && platform.outputCreditsPerMtok() == null)) {
            return null;
        }
        DimensionPrices prices = new DimensionPrices(
                platform.inputUncachedCreditsPerMtok(), platform.outputCreditsPerMtok(),
                platform.cacheReadCreditsPerMtok(), platform.cacheWriteCreditsPerMtok());
        return new PricingSnapshot.ModelPriceSet(
                modelId,
                platform.rateVersion(),
                platform.coefficient(),
                platform.exchangeRatio(),
                prices,
                platform.thinkingOutputCreditsPerMtok(),
                platform.minChargeCredits(),
                effective.providerPrice(),
                effective.tiers(),
                effective.timeBands(),
                null,
                profile);
    }

    /**
     * 执行状态转换（§5.6 execution-state 端点；2026-11-29 登记）：同 reply 已是目标 running
     * 幂等返回（无 CAS）；其余必填 expected_state_version CAS（不匹配 409＋当前版本）；
     * awaiting/waiting→running 在主体锁内重算 running 数，不足同事务置 waiting_admission
     * 并返回 429＋当前版本；terminal 禁止转换（禁转回 running）。鉴权 account/device；
     * 组织轮校验当前有效成员资格。
     */
    public SettleBatchDO transitionExecution(
            SessionPrincipal principal, String replyId, ExecutionStateRequest request) {
        String target = request.execution_state();
        if (target == null || !EXECUTION_STATES.contains(target)) {
            throw new IllegalArgumentException("execution_state 非法（枚举 running/awaiting_permission/waiting_admission/terminal）");
        }
        // 先在锁外定位并校验归属（account/device＋组织成员资格；主体坐标随行取出供锁序使用）
        SettleBatchDO row = requireOwnedRound(principal, replyId);
        Instant now = clock.now();
        // 转换结果（含拒绝载荷）：429/409 携带写入的须在事务提交后抛出——事务内抛错会回滚
        // waiting_admission 写入（§5.5.2-0「同事务置 waiting_admission 并返回 429」）
        record TransitionOutcome(SettleBatchDO row, ApiException rejection) {}
        TransitionOutcome outcome = tx.execute(status -> {
            // 固定锁序 主体→轮次（§5.5.2-0/§11.3；countOccupied javadoc 前置条件）：
            // 容量重算须持主体行锁——与 precheck 侧同一串行化锚，并发两个 awaiting 轮同时恢复
            // 在主体行锁上串行，第二个看到首个恢复后的 running 数，不超卖 max_concurrent_runs
            subjects.ensure(row.ownerType(), row.ownerId()); // 幂等首触（业务锁前；T07 F19）
            subjects.lock(row.ownerType(), row.ownerId());
            SettleBatchDO current = batches.lockByReplyId(replyId)
                    .orElseThrow(() -> new ApiException(
                            ApiError.BILLING_PRECHECK_REQUIRED, HttpStatus.CONFLICT, "轮不存在（未预检）"));
            // 幂等：同 reply 已是目标 running 直接返回（重复恢复不重复推进版本）
            if ("running".equals(target) && "running".equals(current.executionState())) {
                return new TransitionOutcome(current, null);
            }
            // terminal 终态禁止转换（禁转回 running/awaiting/waiting）
            if ("terminal".equals(current.executionState())) {
                return new TransitionOutcome(current, new ApiException(
                        ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT,
                        "terminal 执行态禁止转换（终态不回退）")
                        .withProperty("current_state_version", current.stateVersion())
                        .withProperty("execution_state", current.executionState()));
            }
            // 辅助轮无 HITL（§5.13.1、ADR-032）：预检即 running，收口即 terminal，不进入等待态
            if ("auxiliary".equals(current.roundKind())
                    && ("awaiting_permission".equals(target) || "waiting_admission".equals(target))) {
                return new TransitionOutcome(current, new ApiException(
                        ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT,
                        "辅助轮无 HITL，不可进入 " + target));
            }
            Long expected = request.expected_state_version();
            if (expected == null) {
                throw new IllegalArgumentException(
                        "expected_state_version 必填（CAS；仅目标 running 且当前已 running 可缺省）");
            }
            // 容量转换（§5.5.2-0）：awaiting/waiting→running 在主体锁内重算 running 数，
            // 不足时同事务置 waiting_admission（CAS），提交后返回 429＋当前版本
            if ("running".equals(target)
                    && ("awaiting_permission".equals(current.executionState())
                            || "waiting_admission".equals(current.executionState()))) {
                int occupied = batches.countOccupied(current.ownerType(), current.ownerId(), now);
                int limit = "organization".equals(current.ownerType())
                        ? rules.effectiveMaxConcurrentRunsForOrganization(current.ownerId())
                        : rules.effectiveMaxConcurrentRunsForAccount(current.ownerId());
                boolean groupAlreadyRunning = current.concurrencyGroup() != null
                        && batches.hasOccupiedGroup(current.ownerType(), current.ownerId(),
                                current.concurrencyGroup(), now);
                if (!groupAlreadyRunning && occupied >= limit) {
                    int written = batches.transitionExecution(replyId, "waiting_admission", expected);
                    if (written == 0) {
                        return new TransitionOutcome(current, casConflict(current));
                    }
                    SettleBatchDO after = batches.findByReplyId(replyId).orElse(current);
                    return new TransitionOutcome(after, new ApiException(
                            ApiError.BILLING_CONCURRENCY_LIMIT,
                            HttpStatus.TOO_MANY_REQUESTS,
                            "执行容量不足，轮次置 waiting_admission（当前占用 " + occupied
                                    + "，上限 " + limit + "）")
                            .withProperty("occupied", occupied)
                            .withProperty("limit", limit)
                            .withProperty("current_state_version", after.stateVersion())
                            .withProperty("execution_state", after.executionState()));
                }
            }
            int written = batches.transitionExecution(replyId, target, expected);
            if (written == 0) {
                return new TransitionOutcome(current, casConflict(current));
            }
            return new TransitionOutcome(batches.findByReplyId(replyId).orElse(current), null);
        });
        if (outcome.rejection() != null) {
            throw outcome.rejection();
        }
        return outcome.row();
    }

    /** CAS 版本不匹配：409＋当前版本/执行态（调用方以当前版本重试）。 */
    private ApiException casConflict(SettleBatchDO current) {
        return new ApiException(
                ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT,
                "state_version 不匹配（expected 与当前版本不一致）")
                .withProperty("current_state_version", current.stateVersion())
                .withProperty("execution_state", current.executionState());
    }

    /**
     * 轮读（GET /api/v1/me/billing/rounds/{reply_id}；§5.6 2026-11-29 登记）：鉴权
     * account/device，跨账号/设备不符一律 404（不泄露存在性）；组织轮额外校验当前有效成员
     * 资格（非成员同 404）。只读端点：不触发守卫标停，余额/额度为只读快照口径。
     */
    public SettleBatchDO round(SessionPrincipal principal, String replyId) {
        SettleBatchDO row = batches
                .findByReplyId(replyId)
                .orElseThrow(() -> roundNotFound());
        if (!row.accountId().equals(principal.accountId())
                || principal.deviceId() == null
                || !row.deviceId().equals(principal.deviceId())) {
            throw roundNotFound();
        }
        requireActiveOrgMembershipOrNotFound(row, principal);
        return row;
    }

    /**
     * 组织轮当前有效成员资格（§5.6 2026-11-29 登记：round/transition/close 均校验）——
     * 非成员/已退出（leaving/left/移除）同 404 同形，不泄露存在性。
     */
    private void requireActiveOrgMembershipOrNotFound(SettleBatchDO row, SessionPrincipal principal) {
        if (!"organization".equals(row.ownerType())) {
            return;
        }
        if (jdbc.queryForList(
                "SELECT 1 FROM business_membership WHERE organization_id = ?"
                        + " AND account_id = ? AND status = 'active'",
                row.ownerId(),
                principal.accountId()).isEmpty()) {
            throw roundNotFound();
        }
    }

    /** 轮读 404（跨账号/设备不符/非成员同形，不区分泄露存在性）。 */
    private ApiException roundNotFound() {
        return new ApiException(
                ApiError.BILLING_ROUND_INVALID, HttpStatus.NOT_FOUND, "轮不存在或不属于当前账号");
    }

    /** 轮内调用观测合计（§5.6 轮读 observed_credits：汇总 gateway call observed）。 */
    public BigDecimal observedCredits(String replyId) {
        BigDecimal observed = jdbc.queryForObject(
                "SELECT COALESCE(SUM(observed_credits), 0) FROM business_gateway_call_record"
                        + " WHERE reply_id = ?",
                BigDecimal.class,
                replyId);
        return observed == null ? BigDecimal.ZERO : observed;
    }

    /**
     * 轮读精度汇总（聊天窗口设计 §12.2 严格口径；final 须「所有可记账明细 measured 且无 unknown」）：
     * 无明细（或 syncing）→unknown；仅 unknown（无可记账明细）→unknown；measured/estimated 任一
     * 与 unknown 并存→mixed；measured 与 estimated 并存→mixed；全 measured 无 unknown→final；
     * 全 estimated 无 unknown→estimated。
     */
    public String precisionSummary(String replyId) {
        List<String> precisions = jdbc.queryForList(
                "SELECT DISTINCT `precision` FROM business_usage_record WHERE reply_id = ?",
                String.class,
                replyId);
        if (precisions.isEmpty()) {
            return "unknown";
        }
        boolean measured = precisions.contains("measured");
        boolean estimated = precisions.contains("estimated");
        boolean unknown = precisions.contains("unknown");
        // 无可记账明细（仅 unknown）＝unknown；unknown 与任一可记账精度并存＝mixed（不冒充 final）
        if (!measured && !estimated) {
            return "unknown";
        }
        if (unknown) {
            return "mixed";
        }
        if (measured && estimated) {
            return "mixed";
        }
        return measured ? "final" : "estimated";
    }

    /**
     * 守卫查询（§5.6 checkpoint 协议输出；T06 F16：与模型准入同一裁决）——
     * 2026-11-29 轮契约修订：与 requireUsableRound 同一判断（status=open AND
     * execution_state=running AND stop_reason IS NULL AND 未过期）；不满足即 should_stop=true
     * （awaiting_permission/waiting_admission/terminal 无登记停止原因，返回空原因靠 should_stop
     * 阻断新调用）。可守护卫走 GuardService 统一裁决，耗尽即标停并返回停止原因。
     */
    public Checkpoint checkpoint(SessionPrincipal principal, String replyId) {
        SettleBatchDO row = requireOwnedOpenOrClosed(principal, replyId);
        if (!isUsable(row, clock.now())) {
            return checkpointOf(row, true, stopReasonOf(row), null);
        }
        subjects.ensure(row.ownerType(), row.ownerId()); // 首触初始化在业务锁事务外（T07 F19）
        GuardVerdict verdict = tx.execute(status -> guard.verdictInTx(row));
        return checkpointOf(row, verdict.should_stop(), verdict.stop_reason(), verdict);
    }

    /** 守卫可用判断（与 GuardService.requireUsableRound 同一四条件，§5.5.2-4 修订）。 */
    static boolean isUsable(SettleBatchDO row, Instant now) {
        return "open".equals(row.status())
                && "running".equals(row.executionState())
                && row.stopReason() == null
                && row.expiresAt().isAfter(now);
    }

    /** 不可用轮的 checkpoint 停止原因（closed/closing/停止/过期取既有语义；等待/终态无登记原因）。
     * 过期边界与 isUsable 同一口径：expires_at<=now 即过期（P2-3 统一）。 */
    private String stopReasonOf(SettleBatchDO row) {
        Instant now = clock.now();
        if (row.stopReason() != null) {
            return row.stopReason();
        }
        if (!row.expiresAt().isAfter(now)) {
            return "expired";
        }
        if ("closed".equals(row.status()) || "closing".equals(row.status())) {
            return row.finishedReason();
        }
        return null; // awaiting_permission/waiting_admission/terminal：无登记停止原因
    }

    private Checkpoint checkpointOf(
            SettleBatchDO row, boolean stopped, String stopReason, GuardVerdict verdict) {
        BigDecimal balance = verdict != null
                ? verdict.effective_balance()
                : sumEffectiveBalance(row.ownerType(), row.ownerId());
        BigDecimal quotaRemaining = verdict != null
                ? verdict.effective_quota()
                : null;
        return new Checkpoint(
                stopped,
                stopReason,
                row.settledCredits(),
                row.platformCoveredCredits(),
                balance,
                quotaRemaining,
                "estimated");
    }

    public record Checkpoint(
            boolean should_stop,
            String stop_reason,
            BigDecimal settled_credits,
            BigDecimal platform_covered_credits,
            BigDecimal effective_balance,
            BigDecimal effective_quota,
            String precision) {}

    /**
     * 结束请求（§5.5.2-7；T08 恢复-3 ＋ 2026-11-29 轮契约修订）——只进入 closing 并拒绝新调用，
     * 同事务写 finished_reason、stop_reason（可空）、terminal 执行态、closing_since 与
     * state_version+1（terminal 即刻释放执行名额）；在途调用各自收尾，全部尝试 accounted 或明确
     * unknown 处理完后由恢复扫描写最终 closed、digest、settled_at（不二次扣减）。重复 close 幂等
     * 返回当前批次。鉴权 account/device。
     */
    public SettleBatchDO close(SessionPrincipal principal, String replyId, CloseRequest request) {
        String finishedReason = request.finished_reason();
        if (finishedReason == null || !FINISHED_REASONS.contains(finishedReason)) {
            throw new IllegalArgumentException("finished_reason 非法");
        }
        String stopReason = request.stop_reason();
        if (stopReason != null && !STOP_REASONS.contains(stopReason)) {
            throw new IllegalArgumentException("stop_reason 非法");
        }
        requireOwnedWithDevice(principal, replyId);
        Instant now = clock.now();
        batches.beginClosing(replyId, finishedReason, stopReason, now);
        return batches.findByReplyId(replyId)
                .orElseThrow(() -> new ApiException(
                        ApiError.BILLING_PRECHECK_REQUIRED, HttpStatus.CONFLICT, "轮不存在（未预检）"));
    }

    /**
     * closing 批次收尾终结（恢复扫描驱动）：全部尝试已 accounted（含明确 unknown 处理完）才写
     * 最终 closed、finished_reason、usage_digest、settled_at——批次行锁内复验，两实例竞争只写一次。
     */
    public int finalizeClosingBatches() {
        int finalized = 0;
        for (String replyId : batches.closingReplyIds(100)) {
            finalized += tryFinalizeClosing(replyId);
        }
        return finalized;
    }

    private int tryFinalizeClosing(String replyId) {
        return tx.execute(status -> {
            SettleBatchDO row = batches.lockByReplyId(replyId).orElse(null);
            if (row == null || !"closing".equals(row.status())) {
                return 0;
            }
            // 终态未结算行先汇入同一收尾（failed/interrupted：is_billable=0 或 unknown 明确终结不扣用户；
            // 原实现只等不结——失败尝试永不写 accounted_at，closing 卡死并泄漏顶层并发名额，T15 实测）
            var unresolved = jdbc.queryForList(
                    "SELECT request_id, retry_seq FROM business_gateway_call_record"
                            + " WHERE reply_id = ? AND accounted_at IS NULL AND finished_at IS NOT NULL",
                    replyId);
            for (var record : unresolved) {
                accounting.settleCall(
                        (String) record.get("request_id"),
                        ((Number) record.get("retry_seq")).intValue());
            }
            Integer pending = jdbc.queryForObject(
                    "SELECT COUNT(*) FROM business_gateway_call_record"
                            + " WHERE reply_id = ? AND accounted_at IS NULL",
                    Integer.class,
                    replyId);
            if (pending != null && pending > 0) {
                return 0; // 仍有非终态在途（streaming 未收尾）：等待恢复扫描下一轮
            }
            batches.finalizeClose(replyId, usageDigest(replyId), clock.now());
            return 1;
        });
    }

    /** 轮 usage 摘要（T08：结算内容确定性摘要；usage 行为空时对空串摘要）。 */
    private String usageDigest(String replyId) {
        List<String> lines = jdbc.queryForList(
                "SELECT CONCAT(request_id, '|', retry_seq, '|', seq, '|', `precision`, '|',"
                        + " COALESCE(raw_credits, ''), '|', COALESCE(charged_credits, ''))"
                        + " FROM business_usage_record WHERE reply_id = ? ORDER BY seq, request_id, retry_seq",
                String.class,
                replyId);
        try {
            java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
            for (String line : lines) {
                digest.update(line.getBytes(java.nio.charset.StandardCharsets.UTF_8));
                digest.update((byte) '\n');
            }
            return java.util.HexFormat.of().formatHex(digest.digest());
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 不可用", e);
        }
    }

    /**
     * open 租期超时扫描（§5.5.2-7 ＋ 2026-11-29 修订）：原子写 expired/interrupted/terminal/
     * closing——先入 closing 让在途调用经恢复扫描统一清算后写 closed（调用方＝云端任务/测试；
     * ReconcileJob.recoverPending 同轮串接 finalizeClosingBatches 完成收敛）。
     */
    public int sweepExpired() {
        Instant now = clock.now();
        int swept = 0;
        for (String replyId : batches.expiredOpenReplyIds(now, 100)) {
            swept += batches.sweepExpiredOpen(replyId, now);
        }
        return swept;
    }

    /** checkpoint 寻址（仅校验 account；§5.6 checkpoint 协议无设备位要求）。 */
    private SettleBatchDO requireOwnedOpenOrClosed(SessionPrincipal principal, String replyId) {
        SettleBatchDO row = batches
                .findByReplyId(replyId)
                .orElseThrow(() -> new ApiException(
                        ApiError.BILLING_PRECHECK_REQUIRED, HttpStatus.CONFLICT, "轮不存在（未预检）"));
        if (!row.accountId().equals(principal.accountId())) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "轮次归属不符");
        }
        return row;
    }

    /** transition/close 鉴权（§5.6 2026-11-29 修订：均校验 account/device；组织轮另校验当前有效成员资格）。 */
    private SettleBatchDO requireOwnedWithDevice(SessionPrincipal principal, String replyId) {
        SettleBatchDO row = requireOwnedOpenOrClosed(principal, replyId);
        if (principal.deviceId() == null || !row.deviceId().equals(principal.deviceId())) {
            throw new ApiException(
                    ApiError.BILLING_ROUND_INVALID, HttpStatus.CONFLICT, "轮次设备归属不符");
        }
        requireActiveOrgMembershipOrNotFound(row, principal);
        return row;
    }

    /** transitionExecution 鉴权（account/device；未预检轮返回既有 BILLING_PRECHECK_REQUIRED）。 */
    private SettleBatchDO requireOwnedRound(SessionPrincipal principal, String replyId) {
        return requireOwnedWithDevice(principal, replyId);
    }

    /** 有效余额只读快照（active 且未过期且剩余>0 的 lot 之和；轮读展示口径，非守卫在途口径）。 */
    public BigDecimal sumEffectiveBalance(String ownerType, String ownerId) {
        BigDecimal sum = BigDecimal.ZERO;
        for (var lot : lots.listAll(ownerType, ownerId)) {
            if ("active".equals(lot.status())
                    && lot.remaining().signum() > 0
                    && (lot.expiresAt() == null || lot.expiresAt().isAfter(clock.now()))) {
                sum = sum.add(lot.remaining());
            }
        }
        return sum;
    }

    /** 组织当前 UTC 周期成员额度余量只读快照（轮读展示口径；个人恒 null）。 */
    public BigDecimal effectiveQuotaSnapshot(String ownerType, String ownerId, String accountId) {
        if (!"organization".equals(ownerType)) {
            return null;
        }
        String period = PERIOD_FORMAT.format(clock.now().atZone(ZoneOffset.UTC));
        List<BigDecimal> remaining = jdbc.query(
                "SELECT quota_credits - used_credits FROM business_organization_member_quota"
                        + " WHERE organization_id = ? AND account_id = ? AND period = ?",
                (rs, i) -> rs.getBigDecimal(1),
                ownerId,
                accountId,
                period);
        return remaining.stream().findFirst().orElse(BigDecimal.ZERO).max(BigDecimal.ZERO);
    }
}
