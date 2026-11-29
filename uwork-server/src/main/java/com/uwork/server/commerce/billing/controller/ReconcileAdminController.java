package com.uwork.server.commerce.billing.controller;

import com.uwork.server.commerce.billing.service.AdjustmentService;
import com.uwork.server.commerce.billing.service.ReconcileJob;
import com.uwork.server.commerce.billing.service.ReconcileQueryService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.platform.audit.OperatorAuditWriter;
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
    private final OperatorAuditWriter audit;
    private final org.springframework.jdbc.core.JdbcTemplate jdbc;

    public ReconcileAdminController(
            ReconcileQueryService query,
            ReconcileJob job,
            AdjustmentService adjustments,
            OperatorAuditWriter audit,
            org.springframework.jdbc.core.JdbcTemplate jdbc) {
        this.query = query;
        this.job = job;
        this.adjustments = adjustments;
        this.audit = audit;
        this.jdbc = jdbc;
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

    /** 每月口径报表（§5.5.3 Q-1/Q-5 登记：UTC 月；只读、元数据级）。 */
    @GetMapping("/reconcile/monthly")
    Map<String, Object> monthly(@RequestParam("month") String month) {
        return query.monthly(month);
    }

    /**
     * payment_conflict 人工处置（Q-1b：仅线下处置确认）——运营线下完成退款/客户协商后标记
     * 已处置（终态 closed）＋审计；平台侧零资金操作、无手动履约分支；未处置不得重复发放。
     */
    @PostMapping("/orders/{id}/conflict-resolution")
    Map<String, Object> resolveConflict(@PathVariable("id") String orderId) {
        Map<String, Object> order = jdbc.queryForMap(
                "SELECT id, status, paid_at, amount, conflict_reason FROM business_order WHERE"
                        + " id = ?",
                orderId);
        if (!"payment_conflict".equals(String.valueOf(order.get("status")))) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE,
                    org.springframework.http.HttpStatus.CONFLICT,
                    "仅 payment_conflict 订单可处置（当前 " + order.get("status") + "）");
        }
        // 处置关闭＝终态（整改 T04；P-R1）：同步释放 business_key（改写「原键#订单ID」），
        // 防同意图重复下单被未处置冲突单永久占键；终态 closed 不得复活（P-R2）。
        // 终态释放键共四处：履约成功/失败关闭/处置关闭（此处）/在途超时关闭——超时关闭随 T05 落。
        jdbc.update(
                "UPDATE business_order SET status = 'closed', business_key ="
                        + " CONCAT(business_key, '#', id) WHERE id = ? AND status = 'payment_conflict'",
                orderId);
        audit.write(
                "admin.order.conflict_resolved",
                "business_order",
                orderId,
                Map.of("status", "payment_conflict", "paid_at", String.valueOf(order.get("paid_at")),
                        "amount", String.valueOf(order.get("amount")),
                        "conflict_reason", String.valueOf(order.get("conflict_reason"))),
                Map.of("status", "closed", "resolution", "线下处置确认（平台侧零资金操作）"));
        return Map.of("id", orderId, "status", "closed");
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
