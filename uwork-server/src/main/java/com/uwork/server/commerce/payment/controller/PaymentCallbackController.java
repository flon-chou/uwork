package com.uwork.server.commerce.payment.controller;

import com.uwork.server.commerce.payment.manager.PaymentChannel;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.commerce.billing.service.OrderService;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/**
 * 支付回调端点（§5.12：唯一新增公开入站支付端点，无登录态；渠道验签→幂等→履约事务）。
 * 验签失败/重放拒 PAYMENT_CALLBACK_INVALID；重复回调只回读（fulfillment_at 幂等）。
 */
@RestController
public class PaymentCallbackController {

    private final OrderService orders;
    private final List<PaymentChannel> channels;

    public PaymentCallbackController(OrderService orders, List<PaymentChannel> channels) {
        this.orders = orders;
        this.channels = channels;
    }

    @PostMapping(value = "/api/v1/payments/callback/{channel}", produces = MediaType.APPLICATION_JSON_VALUE)
    ResponseEntity<String> callback(
            @PathVariable("channel") String channel,
            @RequestHeader Map<String, String> headers,
            @RequestBody String body) {
        PaymentChannel payment = channels.stream()
                .filter(c -> c.name().equals(channel))
                .findFirst()
                .orElseThrow(() -> new ApiException(
                        ApiError.PAYMENT_CALLBACK_INVALID, HttpStatus.BAD_REQUEST,
                        "未知支付渠道：" + channel));
        Map<String, String> lowerHeaders = new HashMap<>();
        headers.forEach((key, value) -> lowerHeaders.put(key.toLowerCase(), value));
        PaymentChannel.CallbackVerdict verdict = payment.verifyCallback(lowerHeaders, body);
        if (!verdict.valid()) {
            throw new ApiException(
                    ApiError.PAYMENT_CALLBACK_INVALID, HttpStatus.BAD_REQUEST,
                    "回调验签失败：" + verdict.failReason());
        }
        orders.handlePaymentCallback(verdict.outTradeNo(), verdict.paid(), verdict.amount());
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON)
                .body(payment.callbackAck());
    }
}
