package com.uwork.server.billing;

import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 对账管理面（§5.5.3 Q-1 登记；operator 鉴权由拦截器收口；恢复/调整写审计）。 */
@RestController
@RequestMapping("/api/v1/admin")
public class ReconcileAdminController {

    private final ReconcileQueryService query;
    private final ReconcileJob job;
    private final AdjustmentService adjustments;
    private final com.uwork.server.admin.AdminAuditWriter audit;

    public ReconcileAdminController(
            ReconcileQueryService query,
            ReconcileJob job,
            AdjustmentService adjustments,
            com.uwork.server.admin.AdminAuditWriter audit) {
        this.query = query;
        this.job = job;
        this.adjustments = adjustments;
        this.audit = audit;
    }

    @GetMapping("/reconcile/daily")
    Map<String, Object> daily(
            @RequestParam(required = false) String from, @RequestParam(required = false) String to) {
        return query.daily(from, to);
    }

    @GetMapping("/reconcile/hourly")
    Map<String, Object> hourly() {
        return query.hourly();
    }

    @GetMapping("/reconcile/unpaired")
    Map<String, Object> unpaired(
            @RequestParam(required = false) String from, @RequestParam(required = false) String to) {
        return query.unpaired(from, to);
    }

    @GetMapping("/reconcile/rounds/{reply_id}")
    Map<String, Object> roundDetail(@PathVariable("reply_id") String replyId) {
        return query.roundDetail(replyId);
    }

    /** frozen 主体恢复（§5.5.3 既有语义 HTTP 化：运营确认、version+1、审计、旧停止轮不复活）。 */
    @PostMapping("/billing/subjects/{owner_type}/{owner_id}/reactivate")
    Map<String, Object> reactivate(
            @PathVariable("owner_type") String ownerType, @PathVariable("owner_id") String ownerId) {
        boolean reactivated = job.reactivateSubject(ownerType, ownerId);
        if (reactivated) {
            audit.write(
                    "admin.reconcile.reactivated",
                    "billing_subject",
                    ownerType + "/" + ownerId,
                    Map.of("status", "frozen"),
                    Map.of("status", "active"));
        }
        return Map.of("reactivated", reactivated);
    }

    /** 仅正向调整（Q-6：compensation 批次＋adjust 流水）。 */
    @PostMapping("/billing/adjustments")
    Map<String, Object> adjust(@RequestBody JsonNode body) {
        return adjustments.adjust(
                body.path("owner_type").asString(null),
                body.path("owner_id").asString(null),
                body.path("credits").asDecimal(null),
                body.path("reason").asString(null),
                body.path("idempotency_key").asString(null));
    }
}
