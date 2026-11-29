package com.uwork.server.commerce.billing.service;

import cn.hutool.crypto.digest.DigestUtil;

/** 幂等键构造（软件设计 §5.5.1：consume＝五元组无空白 JSON 数组 SHA-256，固定 72 字符；grant 键随型登记）。 */
public final class IdempotencyKeys {

    private IdempotencyKeys() {}

    /** consume 键：散列输入＝[reply_id,request_id,retry_seq,seq,lot_id]（ID 字符串、序号整数，无空白）。 */
    public static String consume(String replyId, String requestId, int retrySeq, int seq, String lotId) {
        String json = "[\"" + replyId + "\",\"" + requestId + "\"," + retrySeq + "," + seq + ",\"" + lotId + "\"]";
        return "consume:" + DigestUtil.sha256Hex(json);
    }

    /** 订单 grant 键（§5.5.1：`order_id:lot_kind`；本阶段不调用、随型落位）。 */
    public static String orderGrant(String orderId, String lotKind) {
        return orderId + ":" + lotKind;
    }

    /** 试用 grant 键（§5.5.1：`trial:account_id`；阶段 3 套餐面调用）。 */
    public static String trialGrant(String accountId) {
        return "trial:" + accountId;
    }
}
