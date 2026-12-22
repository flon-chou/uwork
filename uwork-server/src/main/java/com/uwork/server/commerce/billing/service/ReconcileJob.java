package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.billing.controller.ReconcileAdminController;
import com.uwork.server.commerce.billing.dao.BillingSubjectRepository;
import com.uwork.server.commerce.billing.dao.LedgerRepository;
import com.uwork.server.commerce.billing.dao.ReconcileRunRepository;
import com.uwork.server.common.TraceContext;
import com.uwork.server.platform.audit.service.AuditService;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.math.RoundingMode;
import java.time.Duration;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 对账任务（软件设计 §5.5.3）：每日恒等（Σ流水＝Σ批次剩余＝余额，两侧独立断言）；
 * 每小时网关原生 usage 对账，差异 >0.5% 告警（USAGE_UNPAIRED 语义，仅告警不据其收费）并置主体
 * frozen＋version 递增＋审计；frozen 恢复最小面＝service 方法级（HTTP 化随阶段 3 ReconcileAdminController）。
 * 自动运行装配（P-13，T15 补装）：@EnableScheduling＋固定 cron（UTC）；IT 仍直调方法（MeteringIT 形制，
 * 不依赖调度触发免竞态），装配以调度注册存在性断言（ReconcileAdminIT）。
 * T08 恢复装配：recoverPending 扫描全部 accounted_at IS NULL 的待处理调用（含 ended）、超期 open 轮
 * 与收尾中的 closing 批次；启动即触发（UworkServerApplication）＋固定周期调度（间隔为技术参数，
 * 沿用已登记请求超时判定在途，不新增业务配置面）。
 * T09：任务结果持久到 system_reconcile_run（工作领取/租期/同周期不重复）；有界分页扫描
 * （SQL 聚合＋游标，不把全历史流水搬入 Java Map）；冻结前在主体锁内复验（对账-1 不误冻结）。
 */
@Service
public class ReconcileJob {

    private static final DateTimeFormatter DAY_KEY = DateTimeFormatter.ofPattern("yyyy-MM-dd");
    private static final DateTimeFormatter HOUR_KEY = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH");
    /** 每次运行的领取租期（技术参数：远大于单次扫描耗时即可）。 */
    private static final Duration RUN_LEASE = Duration.ofMinutes(10);
    /** 有界扫描页大小与差异引用上限（结果元数据有界）。 */
    private static final int SCAN_PAGE = 500;
    private static final int MAX_REPORTED = 50;

    private final JdbcTemplate jdbc;
    private final BillingSubjectRepository subjects;
    private final AuditService audit;
    private final CallAccountService accounting;
    private final RoundService rounds;
    private final ReconcileRunRepository runs;
    private final LedgerRepository ledger;
    private final TransactionTemplate tx;
    /** 在途判定阈值（秒）：admitted/streaming/ended 且 created_at 早于 now−阈值 视为进程已死；
     * 默认沿用已登记请求超时（120s）；技术参数，恢复测试子进程注入 0 加速。 */
    private final java.time.Duration staleThreshold;

    public ReconcileJob(
            JdbcTemplate jdbc,
            BillingSubjectRepository subjects,
            AuditService audit,
            CallAccountService accounting,
            RoundService rounds,
            ReconcileRunRepository runs,
            LedgerRepository ledger,
            TransactionTemplate tx,
            @org.springframework.beans.factory.annotation.Value(
                    "${uwork.recovery.stale-seconds:120}") long staleSeconds) {
        this.jdbc = jdbc;
        this.subjects = subjects;
        this.audit = audit;
        this.accounting = accounting;
        this.rounds = rounds;
        this.runs = runs;
        this.ledger = ledger;
        this.tx = tx;
        this.staleThreshold = Duration.ofSeconds(staleSeconds);
    }

    /**
     * 恢复扫描（T08）：全部 accounted_at IS NULL 的待处理调用按幂等收尾、超期 open 轮 interrupted
     * 封账、closing 批次在途收尾后写最终 closed。staleBefore 之前的 admitted/streaming 视为进程已死
     * 的发送不确定（只收尾不重发上游）。返回处理条数（观察用）。
     */
    public int recoverPending() {
        int recovered = rounds.sweepExpired();
        recovered += accounting.sweepInterrupted(Instant.now().minus(staleThreshold));
        recovered += rounds.finalizeClosingBatches();
        return recovered;
    }

    /** 恢复调度（默认 60s；GatewayRecoveryIT 以 200ms 独占进程加速恢复，非业务配置面）。 */
    @org.springframework.scheduling.annotation.Scheduled(
            fixedDelayString = "${uwork.recovery.interval-ms:60000}", initialDelayString = "0")
    public void scheduledRecovery() {
        TraceContext.inJob("ReconcileJob.scheduledRecovery", this::recoverPending);
    }

    /**
     * 每日恒等对账（调度＝每日 02:30 UTC；IT 直调＝触发）：运行记录包装——同周期（UTC 日）恰一
     * 实例执行、结果持久、同周期重复调用返回已保存结果（不重复告警）。返回违规清单（空＝通过）。
     */
    @org.springframework.scheduling.annotation.Scheduled(cron = "0 30 2 * * *", zone = "UTC")
    public List<String> dailyIdentity() {
        return TraceContext.inJob("ReconcileJob.dailyIdentity", this::runDailyIdentity);
    }

    private List<String> runDailyIdentity() {
        String periodKey = DAY_KEY.format(Instant.now().atZone(ZoneOffset.UTC));
        String owner = "reconcile-job";
        if (!runs.tryClaim("daily", periodKey, owner, RUN_LEASE)) {
            return violationsFromSaved("daily", periodKey); // 他实例执行中/本周期已完成：读已保存结果
        }
        List<String> violations = new ArrayList<>();
        int scanned = 0;
        String cursor = "";
        try {
            while (true) {
                // 侧一（有界分页）：lot 级 Σ流水 vs remaining（LedgerRepository SQL 聚合，不搬全历史入 Map）
                List<Map<String, Object>> page = ledger.lotLedgerSumsAfter(cursor, SCAN_PAGE);
                for (Map<String, Object> row : page) {
                    scanned++;
                    String lotId = (String) row.get("lot_id");
                    BigDecimal ledgerSum = (BigDecimal) row.get("ledger_sum");
                    BigDecimal remaining = (BigDecimal) row.get("remaining");
                    if (ledgerSum.compareTo(remaining) != 0) {
                        violations.add("流水≠批次剩余：lot=" + lotId
                                + " ledger=" + ledgerSum + " remaining=" + remaining);
                    }
                }
                if (page.isEmpty()) {
                    break;
                }
                cursor = (String) page.get(page.size() - 1).get("lot_id");
                runs.updateCursor("daily", periodKey,
                        "{\"lot_id\":\"" + cursor + "\",\"scanned\":" + scanned + "}");
                if (page.size() < SCAN_PAGE) {
                    break;
                }
            }
            // 孤儿流水引用（聚合面独立断言，有界）
            List<String> orphans = ledger.orphanLotIds(MAX_REPORTED);
            violations.addAll(orphans.stream().map(lotId -> "流水引用未知批次：" + lotId).toList());
            // 侧二：批次累计恒等 accrued＝settled＋platform_covered（DDL CHECK 同型，应用层独立断言）
            jdbc.query(
                    "SELECT reply_id, accrued_credits, settled_credits, platform_covered_credits"
                            + " FROM business_settle_batch",
                    rs -> {
                        BigDecimal accrued = rs.getBigDecimal(2);
                        BigDecimal settled = rs.getBigDecimal(3);
                        BigDecimal platform = rs.getBigDecimal(4);
                        if (accrued.compareTo(settled.add(platform)) != 0) {
                            violations.add("批次三额不恒等：" + rs.getString(1));
                        }
                    });
        } catch (Exception e) {
            runs.finish("daily", periodKey, owner,
                    "{\"error\":\"" + String.valueOf(e.getMessage()).replace("\"", "'") + "\"}", true);
            throw e;
        }
        runs.finish("daily", periodKey, owner, meta(violations, scanned), false);
        return violations;
    }

    /**
     * 每小时 usage 对账（调度＝每小时 10 分；IT 直调＝触发）：差异 >0.5% 的主体先在主体锁内
     * 复验两侧（对账-1：核对两侧之间完成的正常结算不误冻结），仍超阈才冻结一次＋告警审计；
     * 运行记录包装同周期不重复。
     */
    @org.springframework.scheduling.annotation.Scheduled(cron = "0 10 * * * *", zone = "UTC")
    public List<String> hourlyUsage() {
        return TraceContext.inJob("ReconcileJob.hourlyUsage", this::runHourlyUsage);
    }

    private List<String> runHourlyUsage() {
        String periodKey = HOUR_KEY.format(Instant.now().atZone(ZoneOffset.UTC));
        String owner = "reconcile-job";
        if (!runs.tryClaim("hourly", periodKey, owner, RUN_LEASE)) {
            return alertsFromSaved("hourly", periodKey);
        }
        List<String> alerts = new ArrayList<>();
        int checked = 0;
        try {
            // 主体维度：网关侧已计费 measured token 合计 vs 账本侧 usage_record token 合计
            List<Map<String, Object>> rows = jdbc.queryForList(
                    "SELECT c.owner_type, c.owner_id, SUM(c.input_tokens + c.output_tokens) AS gw_tokens"
                            + " FROM business_gateway_call_record c WHERE c.is_billable = 1"
                            + " AND c.usage_precision = 'measured' AND c.accounted_at IS NOT NULL"
                            + " GROUP BY c.owner_type, c.owner_id");
            for (Map<String, Object> row : rows) {
                String ownerType = (String) row.get("owner_type");
                String ownerId = (String) row.get("owner_id");
                BigDecimal gw = row.get("gw_tokens") == null ? BigDecimal.ZERO : new BigDecimal(
                        row.get("gw_tokens").toString());
                checked++;
                if (gw.signum() <= 0) {
                    continue;
                }
                boolean differs = diffBeyondThreshold(ownerType, ownerId, gw);
                if (!differs) {
                    continue;
                }
                // 冻结前主体锁内复验两侧（对账-1）：核对期间完成的正常结算不误冻结
                boolean stillDiffers = tx.execute(status -> {
                    subjects.lock(ownerType, ownerId);
                    BigDecimal gwNow = gatewayTokensOf(ownerType, ownerId);
                    return gwNow.signum() > 0 && diffBeyondThreshold(ownerType, ownerId, gwNow);
                });
                if (!stillDiffers) {
                    continue;
                }
                int frozen = jdbc.update(
                        "UPDATE business_billing_subject SET status = 'frozen', version = version + 1"
                                + " WHERE owner_type = ? AND owner_id = ? AND status = 'active'",
                        ownerType,
                        ownerId);
                if (frozen > 0) {
                    audit.append(
                            "reconcile.usage_unpaired",
                            "admin",
                            "",
                            Map.of(
                                    "owner_type", ownerType,
                                    "owner_id", ownerId,
                                    "gateway_tokens", gatewayTokensOf(ownerType, ownerId),
                                    "recorded_tokens", recordedTokensOf(ownerType, ownerId)));
                    alerts.add("usage 不配对差异>0.5%：" + ownerType + "/" + ownerId
                            + " gw=" + gw + " recorded=" + recordedTokensOf(ownerType, ownerId));
                }
            }
        } catch (Exception e) {
            runs.finish("hourly", periodKey, owner,
                    "{\"error\":\"" + String.valueOf(e.getMessage()).replace("\"", "'") + "\"}", true);
            throw e;
        }
        runs.finish("hourly", periodKey, owner,
                "{\"checked\":" + checked + ",\"alerts\":" + jsonQuotes(alerts) + "}", false);
        return alerts;
    }

    /** 未配对清单对账（T09 持久化）：超期未配对进告警，正常在途（阈值内）不误报。 */
    public List<Map<String, Object>> runUnpaired(Instant from, Instant to) {
        String periodKey = HOUR_KEY.format(to.atZone(ZoneOffset.UTC));
        String owner = "reconcile-job";
        if (!runs.tryClaim("unpaired", periodKey, owner, RUN_LEASE)) {
            return itemsFromSaved("unpaired", periodKey);
        }
        Instant staleBefore = Instant.now().minus(staleThreshold);
        List<Map<String, Object>> items = jdbc.queryForList(
                "SELECT c.request_id, c.retry_seq, c.reply_id, c.owner_type, c.owner_id,"
                        + " c.model_id, c.status, c.created_at FROM business_gateway_call_record c"
                        + " WHERE c.is_billable = 1 AND c.accounted_at IS NULL"
                        + " AND c.created_at < ?" // 正常在途（阈值内）不误报；超期未配对必进告警
                        + " AND NOT EXISTS (SELECT 1 FROM business_usage_record u"
                        + " WHERE u.request_id = c.request_id AND u.retry_seq = c.retry_seq)"
                        + " AND c.created_at BETWEEN ? AND ? ORDER BY c.created_at DESC LIMIT ?",
                Timestamp.from(staleBefore),
                Timestamp.from(from),
                Timestamp.from(to),
                MAX_REPORTED);
        runs.finish("unpaired", periodKey, owner,
                "{\"total\":" + items.size() + ",\"items\":" + rawJsonOf(items) + "}", false);
        return items;
    }

    private boolean diffBeyondThreshold(String ownerType, String ownerId, BigDecimal gw) {
        BigDecimal recorded = recordedTokensOf(ownerType, ownerId);
        BigDecimal diff = gw.subtract(recorded).abs().multiply(BigDecimal.valueOf(1000))
                .divide(gw, 3, RoundingMode.HALF_UP);
        return diff.compareTo(new BigDecimal("5")) > 0; // 0.5%＝千分之五
    }

    private BigDecimal gatewayTokensOf(String ownerType, String ownerId) {
        BigDecimal gw = jdbc.queryForObject(
                "SELECT COALESCE(SUM(input_tokens + output_tokens), 0) FROM business_gateway_call_record"
                        + " WHERE owner_type = ? AND owner_id = ? AND is_billable = 1"
                        + " AND usage_precision = 'measured' AND accounted_at IS NOT NULL",
                BigDecimal.class,
                ownerType,
                ownerId);
        return gw == null ? BigDecimal.ZERO : gw;
    }

    private BigDecimal recordedTokensOf(String ownerType, String ownerId) {
        BigDecimal recorded = jdbc.queryForObject(
                "SELECT COALESCE(SUM(COALESCE(u.input_tokens,0) + COALESCE(u.output_tokens,0)), 0)"
                        + " FROM business_usage_record u JOIN business_gateway_call_record c"
                        + " ON u.request_id = c.request_id AND u.retry_seq = c.retry_seq"
                        + " WHERE c.owner_type = ? AND c.owner_id = ? AND u.is_billable = 1",
                BigDecimal.class,
                ownerType,
                ownerId);
        return recorded == null ? BigDecimal.ZERO : recorded;
    }

    /** frozen 恢复最小面（§5.5.3：service 方法级＋version 递增＋审计；不因充值自动恢复）。 */
    public boolean reactivateSubject(String ownerType, String ownerId) {
        boolean reactivated = subjects.reactivate(ownerType, ownerId) > 0;
        if (reactivated) {
            audit.append(
                    "reconcile.subject_reactivated",
                    "admin",
                    "",
                    Map.of("owner_type", ownerType, "owner_id", ownerId));
        }
        return reactivated;
    }

    /** 本周期已保存结果读取（未保存＝空清单）。 */
    private List<String> violationsFromSaved(String jobKind, String periodKey) {
        return stringsFromMeta(jobKind, periodKey, "violations");
    }

    private List<String> alertsFromSaved(String jobKind, String periodKey) {
        return stringsFromMeta(jobKind, periodKey, "alerts");
    }

    private List<String> stringsFromMeta(String jobKind, String periodKey, String key) {
        return runs.find(jobKind, periodKey)
                .map(row -> {
                    try {
                        var root = new tools.jackson.databind.ObjectMapper()
                                .readTree(row.resultMeta() == null ? "{}" : row.resultMeta());
                        var array = root.path(key);
                        List<String> out = new ArrayList<>();
                        if (array.isArray()) {
                            for (var item : array) {
                                out.add(item.asString());
                            }
                        }
                        return out;
                    } catch (Exception e) {
                        return List.<String>of();
                    }
                })
                .orElse(List.of());
    }

    private List<Map<String, Object>> itemsFromSaved(String jobKind, String periodKey) {
        return runs.find(jobKind, periodKey)
                .map(row -> {
                    try {
                        var root = new tools.jackson.databind.ObjectMapper()
                                .readTree(row.resultMeta() == null ? "{}" : row.resultMeta());
                        var array = root.path("items");
                        List<Map<String, Object>> out = new ArrayList<>();
                        if (array.isArray()) {
                            for (var item : array) {
                                Map<String, Object> map = new java.util.LinkedHashMap<>();
                                map.put("request_id", item.path("request_id").asString(null));
                                map.put("retry_seq", item.path("retry_seq").asInt(0));
                                map.put("reply_id", item.path("reply_id").asString(null));
                                map.put("owner_type", item.path("owner_type").asString(null));
                                map.put("owner_id", item.path("owner_id").asString(null));
                                map.put("model_id", item.path("model_id").asString(null));
                                map.put("created_at", item.path("created_at").asString(null));
                                out.add(map);
                            }
                        }
                        return out;
                    } catch (Exception e) {
                        return List.<Map<String, Object>>of();
                    }
                })
                .orElse(List.of());
    }

    private String meta(List<String> violations, int scanned) {
        return "{\"scanned\":" + scanned + ",\"violations\":" + jsonQuotes(violations) + "}";
    }

    /** 简易 JSON 字符串数组（元数据级；元素为内部告警文案，无双引号注入面）。 */
    private static String jsonQuotes(List<String> items) {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            sb.append('"').append(items.get(i).replace("\"", "'")).append('"');
        }
        return sb.append(']').toString();
    }

    private static String rawJsonOf(List<Map<String, Object>> items) {
        StringBuilder sb = new StringBuilder("[");
        for (int i = 0; i < items.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            Map<String, Object> row = items.get(i);
            sb.append('{');
            boolean first = true;
            for (Map.Entry<String, Object> entry : row.entrySet()) {
                if (!first) {
                    sb.append(',');
                }
                first = false;
                Object value = entry.getValue();
                String encoded = value == null
                        ? "null"
                        : (value instanceof Number
                                ? value.toString()
                                : "\"" + value.toString().replace("\"", "'") + "\"");
                sb.append('"').append(entry.getKey()).append("\":").append(encoded);
            }
            sb.append('}');
        }
        return sb.append(']').toString();
    }
}
