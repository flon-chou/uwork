package com.uwork.server.commerce.payment.manager;

import java.math.BigDecimal;
import java.util.Map;

/**
 * 支付渠道抽象（计划 T07；Q-3a：官方 SDK＋Fake 双轨；P-11：Fake 驱动全量 IT）。
 * 下单返回渠道支付凭据（code_url，P-12 console 渲染二维码）；回调验签→业务结果（§5.12）。
 */
public interface PaymentChannel {

    /** 渠道名（路径段）：fake / wechat / alipay。 */
    String name();

    /** 下单支付凭据请求（订单快照只读）。 */
    record OrderPayment(
            String orderId,
            String outTradeNo,
            BigDecimal amount,
            String currency,
            String description) {}

    /** 渠道支付凭据（code_url 二维码内容；P-12）。 */
    record Credential(String codeUrl, Map<String, Object> extras) {}

    /** 下单：返回支付凭据；渠道不可用/超时抛 PAYMENT_CHANNEL_UNAVAILABLE（不冒充成功）。 */
    Credential createPayment(OrderPayment order);

    /** 下单前确认渠道可用，不创建渠道侧支付单。 */
    default void validatePayment() {}

    /** 回调验签结果：valid=false 拒 PAYMENT_CALLBACK_INVALID；业务结果含 out_trade_no 与是否支付成功。 */
    record CallbackVerdict(
            boolean valid, String outTradeNo, boolean paid, BigDecimal amount, String failReason) {}

    /** 回调验签（无登录态公开端点；重放/伪造由幂等与验签共同兜底）。 */
    CallbackVerdict verifyCallback(Map<String, String> headers, String body);

    /** 渠道期望的回调应答体（如微信/支付宝规范 ACK）。 */
    default String callbackAck() {
        return "{\"received\":true}";
    }
}
