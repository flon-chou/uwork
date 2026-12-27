package com.uwork.server.commerce.billing.model;

import java.math.BigDecimal;
import java.time.Instant;

/**
 * business_settle_batch 行领域模型（V10 轮契约扩列：session_id/execution_state/state_version/
 * closing_since，2026-11-29 聊天窗口重设计；软件设计 §5.5.1）。财务状态机 status 仍为
 * open→closing→closed；execution_state 为顶层执行状态（容量释放以其为准），state_version 为
 * 其乐观锁版本；session_id 为轮所属官方会话（历史行可空），closing_since 为进入 closing 时刻；
 * lastActivityAt 即 last_activity_at（轮读 updated_at 数据源）；roundKind 为轮类型（V30，ADR-032：
 * chat 缺省／auxiliary 辅助轮，辅助轮 session_id 为空、合成轮标识 aux_ 前缀）；
 * concurrencyGroup（V36，§5.5.2）为团队并发组：同非空组的运行中批次共享 1 个顶层并发名额。
 */
public record SettleBatchDO(

            String replyId,
            String accountId,
            String deviceId,
            String authSessionId,
            String sessionId,
            String spaceId,
            String ownerType,
            String ownerId,
            Integer membershipVersion,
            String quotaPeriod,
            String status,
            String executionState,
            long stateVersion,
            Instant closingSince,
            String stopReason,
            int rateVersion,
            int rulesVersion,
            String rulesSnapshot,
            String pricingSnapshot,
            BigDecimal accruedCredits,
            BigDecimal settledCredits,
            BigDecimal platformCoveredCredits,
            String finishedReason,
            Instant openedAt,
            Instant expiresAt,
            Instant lastActivityAt,
            Instant settledAt,
            String roundKind,
            String concurrencyGroup) {}
