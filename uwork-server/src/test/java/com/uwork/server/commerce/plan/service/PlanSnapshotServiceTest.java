package com.uwork.server.commerce.plan.service;

import com.uwork.server.commerce.plan.dao.PlanRepository;
import com.uwork.server.commerce.plan.service.PlanSnapshotService;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;

import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.plan.dao.PlanRepository.PlanRow;
import com.uwork.server.commerce.plan.dao.PlanRepository.PlanSnapshotRow;
import java.math.BigDecimal;
import java.sql.Timestamp;
import java.time.Instant;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.support.TransactionCallback;
import org.springframework.transaction.support.TransactionTemplate;

class PlanSnapshotServiceTest {

    private final InMemoryPlanRepository plans = new InMemoryPlanRepository();
    private final PlanSnapshotService service = new PlanSnapshotService(plans, directTransactions());

    @Test
    void orderSnapshotLocksPlanAndCopiesCurrentCommercialFields() {
        plans.row = plan("active", 3);
        PlanSnapshotRow snapshot = service.snapshotForOrder("plan-1", 3);

        assertThat(plans.lockCalls).isEqualTo(1);
        assertThat(plans.inserted).isNotNull();
        assertThat(snapshot.id()).isNotBlank();
        assertThat(snapshot.planId()).isEqualTo("plan-1");
        assertThat(snapshot.code()).isEqualTo("code-1");
        assertThat(snapshot.configVersion()).isEqualTo(3);
        assertThat(snapshot.name()).isEqualTo("组织套餐");
        assertThat(snapshot.audience()).isEqualTo("organization");
        assertThat(snapshot.price()).isEqualByComparingTo("99.00");
        assertThat(snapshot.currency()).isEqualTo("CNY");
        assertThat(snapshot.billingCycle()).isEqualTo("monthly");
        assertThat(snapshot.creditsIncluded()).isEqualByComparingTo("3000.0000");
        assertThat(snapshot.bonusCredits()).isEqualByComparingTo("300.0000");
        assertThat(snapshot.validityDays()).isEqualTo(365);
        assertThat(snapshot.seatCount()).isEqualTo(8);
    }

    @Test
    void orderSnapshotRejectsMissingOrStaleExpectedVersion() {
        plans.row = plan("active", 3);
        ApiException missingVersion = catchThrowableOfType(
                () -> service.snapshotForOrder("plan-1", null), ApiException.class);
        ApiException staleVersion = catchThrowableOfType(
                () -> service.snapshotForOrder("plan-1", 2), ApiException.class);

        assertThat(missingVersion.code()).isEqualTo(ApiError.PLAN_CONFIG_CHANGED);
        assertThat(missingVersion.status()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(staleVersion.code()).isEqualTo(ApiError.PLAN_CONFIG_CHANGED);
        assertThat(staleVersion.status()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(plans.inserted).isNull();
    }

    @Test
    void orderSnapshotRejectsDisabledOrMissingPlan() {
        plans.row = plan("disabled", 1);
        ApiException disabled = catchThrowableOfType(
                () -> service.snapshotForOrder("plan-1", 1), ApiException.class);
        plans.row = null;
        ApiException missing = catchThrowableOfType(
                () -> service.snapshotForOrder("plan-1", 1), ApiException.class);

        assertThat(disabled.code()).isEqualTo(ApiError.ORDER_INVALID_STATE);
        assertThat(disabled.status()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(missing.code()).isEqualTo(ApiError.ORDER_INVALID_STATE);
        assertThat(missing.status()).isEqualTo(HttpStatus.NOT_FOUND);
        assertThat(plans.inserted).isNull();
    }

    @Test
    void currentSnapshotDoesNotRequireClientVersionButStillRequiresActivePlan() {
        plans.row = plan("active", 4);
        PlanSnapshotRow snapshot = service.snapshotCurrent("plan-1");
        assertThat(snapshot.configVersion()).isEqualTo(4);
        assertThat(plans.inserted).isNotNull();

        plans.inserted = null;
        plans.row = plan("disabled", 4);
        ApiException disabled = catchThrowableOfType(
                () -> service.snapshotCurrent("plan-1"), ApiException.class);
        assertThat(disabled.code()).isEqualTo(ApiError.ORDER_INVALID_STATE);
        assertThat(disabled.status()).isEqualTo(HttpStatus.CONFLICT);
        assertThat(plans.inserted).isNull();
    }

    private static PlanRow plan(String status, int configVersion) {
        return new PlanRow(
                "plan-1",
                "code-1",
                "组织套餐",
                "organization",
                status,
                new BigDecimal("99.00"),
                "CNY",
                "monthly",
                new BigDecimal("3000.0000"),
                new BigDecimal("300.0000"),
                365,
                8,
                configVersion,
                Timestamp.from(Instant.parse("2026-11-25T00:00:00Z")),
                Timestamp.from(Instant.parse("2026-11-25T00:00:00Z")));
    }

    private static TransactionTemplate directTransactions() {
        return new TransactionTemplate() {
            @Override
            public <T> T execute(TransactionCallback<T> action) {
                return action.doInTransaction(null);
            }
        };
    }

    private static final class InMemoryPlanRepository extends PlanRepository {
        private PlanRow row;
        private PlanSnapshotRow inserted;
        private int lockCalls;

        private InMemoryPlanRepository() {
            super(null);
        }

        @Override
        public Optional<PlanRow> lockById(String planId) {
            lockCalls++;
            return Optional.ofNullable(row);
        }

        @Override
        public PlanSnapshotRow insertSnapshot(String snapshotId, PlanRow plan) {
            inserted = new PlanSnapshotRow(
                    snapshotId,
                    plan.id(),
                    plan.code(),
                    plan.configVersion(),
                    plan.name(),
                    plan.audience(),
                    plan.price(),
                    plan.currency(),
                    plan.billingCycle(),
                    plan.creditsIncluded(),
                    plan.bonusCredits(),
                    plan.validityDays(),
                    plan.seatCount(),
                    Timestamp.from(Instant.parse("2026-11-25T00:00:00Z")));
            return inserted;
        }
    }
}
