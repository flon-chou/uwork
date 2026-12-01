package com.uwork.server.commerce.billing.controller;

import com.uwork.server.commerce.billing.service.RoundService;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import com.uwork.server.commerce.billing.service.RoundService.Checkpoint;
import com.uwork.server.commerce.billing.model.SettleBatchDO;
import com.uwork.server.commerce.billing.dto.CloseRequest;
import com.uwork.server.commerce.billing.dto.ExecutionStateRequest;
import com.uwork.server.commerce.billing.dto.PrecheckRequest;
import com.uwork.server.commerce.billing.dto.PrecheckResponse;
import java.time.Instant;
import java.util.Map;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/**
 * 轮次端点（§5.6/§6.9 登记：/api/v1/billing/rounds*；登录态）。
 * 2026-11-29 聊天窗口重设计扩展：precheck 请求纳入必填 session_id；新增
 * POST /api/v1/billing/rounds/{reply_id}/execution-state（执行状态转换，CAS 必填）；
 * close 请求体补可选 stop_reason。
 */
@RestController
public class RoundController {

    private final SessionResolver sessionAuth;
    private final RoundService rounds;

    public RoundController(SessionResolver sessionAuth, RoundService rounds) {
        this.sessionAuth = sessionAuth;
        this.rounds = rounds;
    }

    /** 预检登记（PrecheckRequest(reply_id, session_id, space_id, model_id)；四项均必填）。 */
    @PostMapping("/api/v1/billing/rounds")
    PrecheckResponse precheck(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody PrecheckRequest request) {
        if (request.reply_id() == null || request.reply_id().isBlank()
                || request.session_id() == null || request.session_id().isBlank()
                || request.space_id() == null || request.space_id().isBlank()
                || request.model_id() == null || request.model_id().isBlank()) {
            throw new IllegalArgumentException("reply_id/session_id/space_id/model_id 必填");
        }
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        SettleBatchDO row = rounds.precheck(principal, request);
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

    /**
     * 执行状态转换（§5.6 2026-11-29 登记）：ExecutionStateRequest(execution_state,
     * expected_state_version)——CAS 必填（同 reply 已是目标 running 幂等返回）；版本不匹配
     * 409＋当前版本；容量不足 429＋当前版本（批次同事务置 waiting_admission）。
     */
    @PostMapping("/api/v1/billing/rounds/{reply_id}/execution-state")
    Map<String, Object> transitionExecutionState(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("reply_id") String replyId,
            @RequestBody ExecutionStateRequest request) {
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        SettleBatchDO row = rounds.transitionExecution(principal, replyId, request);
        return Map.of(
                "reply_id", row.replyId(),
                "status", row.status(),
                "execution_state", row.executionState(),
                "state_version", row.stateVersion());
    }

    /** 结束报告（CloseRequest(finished_reason, stop_reason)；stop_reason 可空）。 */
    @PostMapping("/api/v1/billing/rounds/{reply_id}/close")
    Map<String, Object> close(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("reply_id") String replyId,
            @RequestBody CloseRequest request) {
        SessionPrincipal principal = sessionAuth.resolve(authorization);
        SettleBatchDO row = rounds.close(principal, replyId, request);
        Map<String, Object> view = new java.util.LinkedHashMap<>();
        view.put("reply_id", row.replyId());
        view.put("status", row.status());
        view.put("execution_state", row.executionState());
        view.put("state_version", row.stateVersion());
        view.put("finished_reason", row.finishedReason() == null ? "" : row.finishedReason());
        view.put("accrued_credits", row.accruedCredits());
        view.put("settled_credits", row.settledCredits());
        view.put("platform_covered_credits", row.platformCoveredCredits());
        view.put("settled_at", row.settledAt() == null ? Instant.EPOCH : row.settledAt());
        return view;
    }

}
