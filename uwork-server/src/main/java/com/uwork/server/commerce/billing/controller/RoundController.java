package com.uwork.server.commerce.billing.controller;

import com.uwork.server.commerce.billing.dao.SettleBatchRepository;
import com.uwork.server.commerce.billing.service.RoundService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.commerce.billing.service.RoundService.Checkpoint;
import com.uwork.server.commerce.billing.dao.SettleBatchRepository.BatchRow;
import com.uwork.server.commerce.billing.dto.CloseRequest;
import com.uwork.server.commerce.billing.dto.PrecheckRequest;
import com.uwork.server.commerce.billing.dto.PrecheckResponse;
import java.time.Instant;
import java.util.Map;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/** 轮次端点（§5.6/§6.9 登记：/api/v1/billing/rounds*；登录态）。 */
@RestController
public class RoundController {

    private final SessionResolver sessionAuth;
    private final RoundService rounds;

    public RoundController(SessionResolver sessionAuth, RoundService rounds) {
        this.sessionAuth = sessionAuth;
        this.rounds = rounds;
    }

    @PostMapping("/api/v1/billing/rounds")
    PrecheckResponse precheck(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody PrecheckRequest request) {
        if (request.reply_id() == null || request.reply_id().isBlank()
                || request.space_id() == null || request.space_id().isBlank()
                || request.model_id() == null || request.model_id().isBlank()) {
            throw new IllegalArgumentException("reply_id/space_id/model_id 必填");
        }
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        BatchRow row = rounds.precheck(principal, request.reply_id(), request.space_id(), request.model_id());
        return new PrecheckResponse(
                row.replyId(),
                row.status(),
                row.rulesVersion(),
                row.rateVersion(),
                row.rulesSnapshot(),
                row.pricingSnapshot(),
                row.expiresAt());
    }

    @PostMapping("/api/v1/billing/rounds/{reply_id}/checkpoint")
    Checkpoint checkpoint(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("reply_id") String replyId) {
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        return rounds.checkpoint(principal, replyId);
    }

    @PostMapping("/api/v1/billing/rounds/{reply_id}/close")
    Map<String, Object> close(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("reply_id") String replyId,
            @RequestBody CloseRequest request) {
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        BatchRow row = rounds.close(principal, replyId, request.finished_reason());
        return Map.of(
                "reply_id", row.replyId(),
                "status", row.status(),
                "finished_reason", row.finishedReason() == null ? "" : row.finishedReason(),
                "accrued_credits", row.accruedCredits(),
                "settled_credits", row.settledCredits(),
                "platform_covered_credits", row.platformCoveredCredits(),
                "settled_at", row.settledAt() == null ? Instant.EPOCH : row.settledAt());
    }

}
