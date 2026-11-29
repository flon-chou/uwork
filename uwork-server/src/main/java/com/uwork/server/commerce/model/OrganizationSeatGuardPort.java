package com.uwork.server.commerce.model;

/**
 * 席位守卫端口（包结构整改 T3 倒置）：下单与履约的席位校验只依赖本端口；
 * 实现＝identity 的席位守卫服务（identity→commerce 单向保留）。
 */
public interface OrganizationSeatGuardPort {

    /** 变更目标席位校验（非事务态）；不足抛 ORDER_SEAT_INSUFFICIENT 语义。 */
    void requireTargetSeats(String organizationId, int targetSeats);

    /** 行锁下的席位校验；不足返回冲突标记，足够返回 null。 */
    String validateLocked(String organizationId, int targetSeats);
}
