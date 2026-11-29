package com.uwork.server.commerce.plan.service;

import com.uwork.server.commerce.plan.dao.PlanRepository;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.plan.model.PlanDO;
import com.uwork.server.commerce.plan.model.PlanSnapshotDO;
import com.uwork.server.common.ShortId;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;
import org.springframework.transaction.support.TransactionTemplate;

/** 在订单或体验发放事务内锁定当前套餐并生成不可变快照。 */
@Service
public class PlanSnapshotService {

    private final PlanRepository plans;
    private final TransactionTemplate tx;

    public PlanSnapshotService(PlanRepository plans, TransactionTemplate tx) {
        this.plans = plans;
        this.tx = tx;
    }

    public PlanSnapshotDO snapshotForOrder(String planId, Integer expectedConfigVersion) {
        return tx.execute(status -> snapshot(planId, expectedConfigVersion, true));
    }

    public PlanSnapshotDO snapshotCurrent(String planId) {
        return tx.execute(status -> snapshot(planId, null, false));
    }

    private PlanSnapshotDO snapshot(String planId, Integer expectedConfigVersion, boolean checkVersion) {
        PlanDO plan = plans.lockById(planId)
                .orElseThrow(() -> new ApiException(
                        ApiError.ORDER_INVALID_STATE, HttpStatus.NOT_FOUND, "套餐不存在"));
        if (!"active".equals(plan.status())) {
            throw new ApiException(
                    ApiError.ORDER_INVALID_STATE, HttpStatus.CONFLICT, "套餐已下架");
        }
        if (checkVersion && (expectedConfigVersion == null || expectedConfigVersion != plan.configVersion())) {
            throw new ApiException(
                    ApiError.PLAN_CONFIG_CHANGED, HttpStatus.CONFLICT, "套餐配置已变更");
        }
        return plans.insertSnapshot(ShortId.next(), plan);
    }

    /** 套餐列表（T5 门面：控制器不直用仓库）。 */
    public java.util.List<PlanDO> listPlans(String audience) {
        return plans.listPlans(audience);
    }
}
