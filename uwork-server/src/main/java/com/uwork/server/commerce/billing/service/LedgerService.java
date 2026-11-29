package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.billing.model.CreditLotDO;
import com.uwork.server.commerce.billing.model.MemberQuotaDO;
import com.uwork.server.commerce.billing.dao.BillingSubjectRepository;
import com.uwork.server.commerce.billing.dao.CreditLotRepository;
import com.uwork.server.commerce.billing.dao.LedgerRepository;
import com.uwork.server.commerce.billing.dao.MemberQuotaRepository;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.pricing.service.PricingCalculator;
import com.uwork.server.common.ClockHolder;
import java.math.BigDecimal;
import java.util.List;
import java.util.concurrent.atomic.AtomicReference;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/**
 * 账本扣减（软件设计 §5.5.1/§5.5.2-6）：TransactionTemplate 编程式事务（P-6），
 * 固定锁序 主体→成员额度→lot；FIFO 扣减、每 lot 一条 consume 流水同事务、幂等键防重。
 */
@Service
public class LedgerService {

    /** 一次扣减指令（increment＝§5.4.2 本次差额；组织主体需成员额度定位三元组）。 */
    public record ConsumeOrder(
            String replyId,
            String requestId,
            int retrySeq,
            int seq,
            String ownerType,
            String ownerId,
            BigDecimal increment,
            int rateVersion,
            String organizationId,
            String memberAccountId,
            String quotaPeriod) {}

    public record ConsumeResult(BigDecimal userCharge, BigDecimal platformCovered, boolean replayed, int entries) {}

    private final BillingSubjectRepository subjects;
    private final CreditLotRepository lots;
    private final LedgerRepository ledger;
    private final MemberQuotaRepository quotas;
    private final TransactionTemplate tx;
    private final ClockHolder clock;

    public LedgerService(
            BillingSubjectRepository subjects,
            CreditLotRepository lots,
            LedgerRepository ledger,
            MemberQuotaRepository quotas,
            TransactionTemplate tx,
            ClockHolder clock) {
        this.subjects = subjects;
        this.lots = lots;
        this.ledger = ledger;
        this.quotas = quotas;
        this.tx = tx;
        this.clock = clock;
    }

    public ConsumeResult consume(ConsumeOrder order) {
        // 首触初始化在业务锁事务外（T07 F19：不在缺失行锁竞争中补插）
        subjects.ensure(order.ownerType(), order.ownerId());
        AtomicReference<ConsumeResult> out = new AtomicReference<>();
        tx.executeWithoutResult(status -> out.set(doConsume(order)));
        return out.get();
    }

    private ConsumeResult doConsume(ConsumeOrder order) {
        // 锁序第一步：主体行锁（T07 F21：结算不复用 active 拒绝条件——frozen 只阻断新准入，
        // 已发送调用照常记账，实扣封顶、尾差平台承担）
        subjects.lock(order.ownerType(), order.ownerId());
        // 锁序第二步：成员额度行锁（组织主体）
        BigDecimal quotaRemaining = null;
        MemberQuotaDO quota = null;
        if ("organization".equals(order.ownerType())) {
            quota = quotas.lock(order.organizationId(), order.memberAccountId(), order.quotaPeriod())
                    .orElseThrow(() -> new ApiException(
                            ApiError.BILLING_QUOTA_EXCEEDED, HttpStatus.PAYMENT_REQUIRED, "成员月度额度行缺失"));
            quotaRemaining = quota.quotaCredits().subtract(quota.usedCredits());
        }
        // 锁序第三步：lot 行锁（FIFO 序）
        List<CreditLotDO> effective =
                lots.lockEffective(order.ownerType(), order.ownerId(), clock.now());
        BigDecimal balance = BigDecimal.ZERO;
        for (CreditLotDO lot : effective) {
            balance = balance.add(lot.remaining());
        }

        // 回放检测：候选 lot 任一幂等键已存在 → 整单回放零写入（上层 accounted_at 为第一道防线，§5.5.2-6）
        for (CreditLotDO lot : effective) {
            String key = IdempotencyKeys.consume(
                    order.replyId(), order.requestId(), order.retrySeq(), order.seq(), lot.id());
            if (ledger.entryExists(key)) {
                return new ConsumeResult(BigDecimal.ZERO, BigDecimal.ZERO, true, 0);
            }
        }

        BigDecimal userCharge =
                PricingCalculator.userCharge(order.increment(), balance, quotaRemaining);
        BigDecimal toCharge = userCharge;
        int entries = 0;
        for (CreditLotDO lot : effective) {
            if (toCharge.signum() <= 0) {
                break;
            }
            BigDecimal take = lot.remaining().min(toCharge);
            if (take.signum() <= 0) {
                continue;
            }
            BigDecimal after = lot.remaining().subtract(take);
            lots.updateRemaining(lot.id(), after);
            ledger.insertConsume(
                    lot.id(),
                    order.ownerType(),
                    order.ownerId(),
                    take.negate(),
                    after,
                    "usage",
                    order.requestId(),
                    order.rateVersion(),
                    IdempotencyKeys.consume(
                            order.replyId(), order.requestId(), order.retrySeq(), order.seq(), lot.id()));
            toCharge = toCharge.subtract(take);
            entries++;
        }
        if (quota != null) {
            quotas.addUsed(quota.id(), userCharge);
        }
        return new ConsumeResult(
                userCharge, order.increment().subtract(userCharge), false, entries);
    }
}
