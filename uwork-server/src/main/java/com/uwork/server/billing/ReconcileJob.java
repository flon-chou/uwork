package com.uwork.server.billing;

import com.uwork.server.audit.AuditService;
import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;

/**
 * 对账任务（软件设计 §5.5.3）：每日恒等（Σ流水＝Σ批次剩余＝余额，两侧独立断言）；
 * 每小时网关原生 usage 对账，差异 >0.5% 告警（USAGE_UNPAIRED 语义，仅告警不据其收费）并置主体
 * frozen＋version 递增＋审计；frozen 恢复最小面＝service 方法级（HTTP 化随阶段 3 ReconcileAdminController）。
 * 自动运行装配（P-13，T15 补装）：@EnableScheduling＋固定 cron（UTC）；IT 仍直调方法（MeteringIT 形制，
 * 不依赖调度触发免竞态），装配以调度注册存在性断言（ReconcileAdminIT）。
 * T08 恢复装配：recoverPending 扫描全部 accounted_at IS NULL 的待处理调用（含 ended）、超期 open 轮
 * 与收尾中的 closing 批次；启动即触发（UworkServerApplication）＋固定周期调度（间隔为技术参数，
 * 沿用已登记请求超时判定在途，不新增业务配置面）。
 */
@Service
public class ReconcileJob {

    private final JdbcTemplate jdbc;
    private final BillingSubjectRepository subjects;
    private final AuditService audit;
    private final CallAccountService accounting;
    private final RoundService rounds;
    /** 在途判定阈值（秒）：admitted/streaming/ended 且 created_at 早于 now−阈值 视为进程已死；
     * 默认沿用已登记请求超时（120s）；技术参数，恢复测试子进程注入 0 加速。 */
    private final java.time.Duration staleThreshold;

    public ReconcileJob(
            JdbcTemplate jdbc,
            BillingSubjectRepository subjects,
            AuditService audit,
            CallAccountService accounting,
            RoundService rounds,
            @org.springframework.beans.factory.annotation.Value(
                    "${uwork.recovery.stale-seconds:120}") long staleSeconds) {
        this.jdbc = jdbc;
        this.subjects = subjects;
        this.audit = audit;
        this.accounting = accounting;
        this.rounds = rounds;
        this.staleThreshold = java.time.Duration.ofSeconds(staleSeconds);
    }

    /**
     * 恢复扫描（T08）：全部 accounted_at IS NULL 的待处理调用按幂等收尾、超期 open 轮 interrupted
     * 封账、closing 批次在途收尾后写最终 closed。staleBefore 之前的 admitted/streaming 视为进程已死
     * 的发送不确定（只收尾不重发上游）。返回处理条数（观察用）。
     */
    public int recoverPending() {
        int recovered = rounds.sweepExpired();
        recovered += accounting.sweepInterrupted(java.time.Instant.now().minus(staleThreshold));
        recovered += rounds.finalizeClosingBatches();
        return recovered;
    }

    /** 恢复调度（默认 60s；GatewayRecoveryIT 以 200ms 独占进程加速恢复，非业务配置面）。 */
    @org.springframework.scheduling.annotation.Scheduled(
            fixedDelayString = "${uwork.recovery.interval-ms:60000}", initialDelayString = "0")
    public void scheduledRecovery() {
        recoverPending();
    }

    /** 每日恒等：返回违规清单（空＝通过）。两侧独立：流水侧 Σdelta vs 批次剩余侧。调度＝每日 02:30 UTC。 */
    @org.springframework.scheduling.annotation.Scheduled(cron = "0 30 2 * * *", zone = "UTC")
    public List<String> dailyIdentity() {
        List<String> violations = new ArrayList<>();
        // 侧一：每 lot Σ流水 delta＝remaining（grant/consume/expire 全部入流水）
        Map<String, BigDecimal> ledgerSumByLot = new HashMap<>();
        jdbc.query(
                "SELECT lot_id, delta FROM business_credit_ledger_entry WHERE lot_id IS NOT NULL",
                rs -> {
                    String lotId = rs.getString(1);
                    ledgerSumByLot.merge(lotId, rs.getBigDecimal(2), BigDecimal::add);
                });
        Map<String, Object[]> lots = new HashMap<>();
        jdbc.query(
                "SELECT id, remaining, owner_type, owner_id FROM business_credit_lot",
                rs -> {
                    lots.put(rs.getString(1), new Object[] {rs.getBigDecimal(2), rs.getString(3), rs.getString(4)});
                });
        for (Map.Entry<String, Object[]> lot : lots.entrySet()) {
            BigDecimal ledger = ledgerSumByLot.getOrDefault(lot.getKey(), BigDecimal.ZERO);
            if (ledger.compareTo((BigDecimal) lot.getValue()[0]) != 0) {
                violations.add("流水≠批次剩余：lot=" + lot.getKey() + " ledger=" + ledger
                        + " remaining=" + lot.getValue()[0]);
            }
        }
        for (String lotId : ledgerSumByLot.keySet()) {
            if (!lots.containsKey(lotId)) {
                violations.add("流水引用未知批次：" + lotId);
            }
        }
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
        return violations;
    }

    /** 每小时 usage 对账：网关原生 usage 对已记账 usage_record，差异 >0.5% 置 frozen＋告警审计。调度＝每小时 10 分。 */
    @org.springframework.scheduling.annotation.Scheduled(cron = "0 10 * * * *", zone = "UTC")
    public List<String> hourlyUsage() {
        List<String> alerts = new ArrayList<>();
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
            BigDecimal recorded = jdbc.queryForObject(
                    "SELECT COALESCE(SUM(COALESCE(u.input_tokens,0) + COALESCE(u.output_tokens,0)), 0)"
                            + " FROM business_usage_record u JOIN business_gateway_call_record c"
                            + " ON u.request_id = c.request_id AND u.retry_seq = c.retry_seq"
                            + " WHERE c.owner_type = ? AND c.owner_id = ? AND u.is_billable = 1",
                    BigDecimal.class,
                    ownerType,
                    ownerId);
            if (gw.signum() > 0) {
                BigDecimal diff = gw.subtract(recorded).abs().multiply(BigDecimal.valueOf(1000))
                        .divide(gw, 3, RoundingMode.HALF_UP);
                if (diff.compareTo(new BigDecimal("5")) > 0) { // 0.5%＝千分之五
                    jdbc.update(
                            "UPDATE business_billing_subject SET status = 'frozen', version = version + 1"
                                    + " WHERE owner_type = ? AND owner_id = ? AND status = 'active'",
                            ownerType,
                            ownerId);
                    audit.append(
                            "reconcile.usage_unpaired",
                            "admin",
                            "",
                            Map.of(
                                    "owner_type", ownerType,
                                    "owner_id", ownerId,
                                    "gateway_tokens", gw,
                                    "recorded_tokens", recorded));
                    alerts.add("usage 不配对差异>0.5%：" + ownerType + "/" + ownerId
                            + " gw=" + gw + " recorded=" + recorded);
                }
            }
        }
        return alerts;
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
}
