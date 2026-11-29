package com.uwork.server.commerce.model;

import com.uwork.server.commerce.plan.dao.PlanRepository.PlanSnapshotRow;
import java.util.Map;

/**
 * 组织供给端口（包结构整改 T3 倒置）：订单履约向组织域开通席位与发放额度只依赖本端口；
 * 实现＝identity 的组织供给服务（identity→commerce 单向保留，消 commerce↔identity 包级环）。
 */
public interface OrganizationProvisioningPort {

    /** 建团首购开通组织与 owner 成员；返回冲突标记（如 account_already_in_organization）或 null。 */
    String provisionFromFirstPurchase(String purchaser, Map<String, Object> context, PlanSnapshotRow snapshot, String orderId);

    /** 既有组织订单发放组织额度批次。 */
    void grantPurchaseLots(String organizationId, String orderId, PlanSnapshotRow snapshot);
}
