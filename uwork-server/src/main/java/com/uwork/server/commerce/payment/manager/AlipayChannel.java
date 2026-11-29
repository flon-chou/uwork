package com.uwork.server.commerce.payment.manager;

import com.alipay.api.AlipayClient;
import com.alipay.api.DefaultAlipayClient;
import com.alipay.api.internal.util.AlipaySignature;
import com.alipay.api.request.AlipayTradePrecreateRequest;
import com.alipay.api.response.AlipayTradePrecreateResponse;
import java.math.BigDecimal;
import java.util.Map;
import java.util.TreeMap;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/**
 * 支付宝渠道（Q-3a：官方 alipay-sdk-java 4.40.272.ALL；开放平台沙箱联调，Q-3b）。
 * 密钥经 env 注入：ALIPAY_APP_ID/PRIVATE_KEY/ALIPAY_PUBLIC_KEY/GATEWAY_URL/NOTIFY_URL。
 * 任一缺失即渠道不可用（PAYMENT_CHANNEL_UNAVAILABLE）；密钥不落日志。
 */
@Component
public class AlipayChannel implements PaymentChannel {

    private final String appId;
    private final String privateKey;
    private final String alipayPublicKey;
    private final String gatewayUrl;
    private final String notifyUrl;

    public AlipayChannel(
            @Value("${ALIPAY_APP_ID:}") String appId,
            @Value("${ALIPAY_PRIVATE_KEY:}") String privateKey,
            @Value("${ALIPAY_PUBLIC_KEY:}") String alipayPublicKey,
            @Value("${ALIPAY_GATEWAY_URL:}") String gatewayUrl,
            @Value("${ALIPAY_NOTIFY_URL:}") String notifyUrl) {
        this.appId = appId;
        this.privateKey = privateKey;
        this.alipayPublicKey = alipayPublicKey;
        this.gatewayUrl = gatewayUrl;
        this.notifyUrl = notifyUrl;
    }

    @Override
    public String name() {
        return "alipay";
    }

    private boolean configured() {
        return !appId.isBlank() && !privateKey.isBlank() && !alipayPublicKey.isBlank()
                && !gatewayUrl.isBlank() && !notifyUrl.isBlank();
    }

    private AlipayClient client() {
        return new DefaultAlipayClient(gatewayUrl, appId, privateKey, "json", "UTF-8",
                alipayPublicKey, "RSA2");
    }

    @Override
    public void validatePayment() {
        if (!configured()) {
            throw FakePaymentChannel.unavailable("支付宝渠道未配置密钥（env 注入缺失）");
        }
    }

    @Override
    public Credential createPayment(OrderPayment order) {
        if (!configured()) {
            throw FakePaymentChannel.unavailable("支付宝渠道未配置密钥（env 注入缺失）");
        }
        try {
            AlipayTradePrecreateRequest request = new AlipayTradePrecreateRequest();
            request.setNotifyUrl(notifyUrl);
            request.setBizContent("{\"out_trade_no\":\"" + order.outTradeNo()
                    + "\",\"total_amount\":\"" + order.amount().toPlainString()
                    + "\",\"subject\":\"" + order.description() + "\"}");
            AlipayTradePrecreateResponse response = client().execute(request);
            if (!response.isSuccess()) {
                throw FakePaymentChannel.unavailable("支付宝预下单失败：" + response.getSubMsg());
            }
            return new Credential(response.getQrCode(), Map.of("channel", "alipay"));
        } catch (com.alipay.api.AlipayApiException e) {
            throw FakePaymentChannel.unavailable("支付宝下单异常：" + e.getErrMsg());
        }
    }

    @Override
    public CallbackVerdict verifyCallback(Map<String, String> headers, String body) {
        if (!configured()) {
            return new CallbackVerdict(false, null, false, null, "支付宝渠道未配置");
        }
        try {
            // 支付宝异步通知为 form-urlencoded 参数集
            Map<String, String> params = new TreeMap<>();
            for (String pair : body.split("&")) {
                int eq = pair.indexOf('=');
                if (eq > 0) {
                    params.put(
                            java.net.URLDecoder.decode(pair.substring(0, eq),
                                    java.nio.charset.StandardCharsets.UTF_8),
                            java.net.URLDecoder.decode(pair.substring(eq + 1),
                                    java.nio.charset.StandardCharsets.UTF_8));
                }
            }
            if (!AlipaySignature.rsaCheckV1(params, alipayPublicKey, "UTF-8", "RSA2")) {
                return new CallbackVerdict(false, null, false, null, "支付宝回调验签失败");
            }
            String outTradeNo = params.get("out_trade_no");
            boolean paid = "TRADE_SUCCESS".equals(params.get("trade_status"))
                    || "TRADE_FINISHED".equals(params.get("trade_status"));
            BigDecimal amount = params.get("total_amount") != null
                    ? new BigDecimal(params.get("total_amount"))
                    : null;
            return new CallbackVerdict(true, outTradeNo, paid, amount, null);
        } catch (Exception e) {
            return new CallbackVerdict(false, null, false, null, "支付宝回调载荷不可解析");
        }
    }

    @Override
    public String callbackAck() {
        return "success";
    }
}
