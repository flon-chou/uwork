package com.uwork.server.commerce.payment.manager;

import com.wechat.pay.java.core.RSAAutoCertificateConfig;
import com.wechat.pay.java.core.notification.NotificationParser;
import com.wechat.pay.java.core.notification.RequestParam;
import com.wechat.pay.java.service.payments.model.Transaction;
import com.wechat.pay.java.service.payments.nativepay.NativePayService;
import com.wechat.pay.java.service.payments.nativepay.model.Amount;
import com.wechat.pay.java.service.payments.nativepay.model.PrepayRequest;
import com.wechat.pay.java.service.payments.nativepay.model.PrepayResponse;
import java.math.BigDecimal;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

/**
 * 微信支付渠道（Q-3a：官方 wechatpay-java 0.2.17；无公开沙箱——商户号真实小额验证，Q-3b）。
 * 密钥经 env 注入：WECHAT_PAY_APP_ID/MCH_ID/API_V3_KEY/SERIAL_NO/PRIVATE_KEY(PEM)/NOTIFY_URL。
 * 任一缺失即渠道不可用（PAYMENT_CHANNEL_UNAVAILABLE，不冒充成功）；密钥不落日志。
 * 真实联调＝验证报告证据（T14 汇总），不进 CI、不以 Fake 门冒称通过。
 */
@Component
public class WechatPayChannel implements PaymentChannel {

    private final String appId;
    private final String mchId;
    private final String apiV3Key;
    private final String serialNo;
    private final String privateKeyPem;
    private final String notifyUrl;

    public WechatPayChannel(
            @Value("${WECHAT_PAY_APP_ID:}") String appId,
            @Value("${WECHAT_PAY_MCH_ID:}") String mchId,
            @Value("${WECHAT_PAY_API_V3_KEY:}") String apiV3Key,
            @Value("${WECHAT_PAY_SERIAL_NO:}") String serialNo,
            @Value("${WECHAT_PAY_PRIVATE_KEY:}") String privateKeyPem,
            @Value("${WECHAT_PAY_NOTIFY_URL:}") String notifyUrl) {
        this.appId = appId;
        this.mchId = mchId;
        this.apiV3Key = apiV3Key;
        this.serialNo = serialNo;
        this.privateKeyPem = privateKeyPem;
        this.notifyUrl = notifyUrl;
    }

    @Override
    public String name() {
        return "wechat";
    }

    private boolean configured() {
        return !appId.isBlank() && !mchId.isBlank() && !apiV3Key.isBlank()
                && !serialNo.isBlank() && !privateKeyPem.isBlank() && !notifyUrl.isBlank();
    }

    private RSAAutoCertificateConfig config() {
        // RSAAutoCertificateConfig 自带平台证书自动下载（官方推荐装配）；构建失败即渠道不可用
        return new RSAAutoCertificateConfig.Builder()
                .merchantId(mchId)
                .privateKey(privateKeyPem)
                .merchantSerialNumber(serialNo)
                .apiV3Key(apiV3Key)
                .build();
    }

    @Override
    public void validatePayment() {
        if (!configured()) {
            throw FakePaymentChannel.unavailable("微信支付渠道未配置商户密钥（env 注入缺失）");
        }
    }

    @Override
    public Credential createPayment(OrderPayment order) {
        if (!configured()) {
            throw FakePaymentChannel.unavailable("微信支付渠道未配置商户密钥（env 注入缺失）");
        }
        try {
            NativePayService service = new NativePayService.Builder().config(config()).build();
            PrepayRequest request = new PrepayRequest();
            request.setAppid(appId);
            request.setMchid(mchId);
            request.setDescription(order.description());
            request.setOutTradeNo(order.outTradeNo());
            request.setNotifyUrl(notifyUrl);
            Amount amount = new Amount();
            amount.setTotal(order.amount().movePointRight(2).intValueExact());
            request.setAmount(amount);
            PrepayResponse response = service.prepay(request);
            return new Credential(response.getCodeUrl(), Map.of("channel", "wechat"));
        } catch (Exception e) {
            // 渠道调用失败/超时＝明确失败（订单-3），不冒充成功
            throw FakePaymentChannel.unavailable("微信支付下单失败：" + e.getClass().getSimpleName());
        }
    }

    @Override
    public CallbackVerdict verifyCallback(Map<String, String> headers, String body) {
        if (!configured()) {
            return new CallbackVerdict(false, null, false, null, "微信支付渠道未配置");
        }
        try {
            NotificationParser parser = new NotificationParser(config());
            RequestParam params = new RequestParam.Builder()
                    .serialNumber(headers.getOrDefault("wechatpay-serial", ""))
                    .nonce(headers.getOrDefault("wechatpay-nonce", ""))
                    .signature(headers.getOrDefault("wechatpay-signature", ""))
                    .timestamp(headers.getOrDefault("wechatpay-timestamp", ""))
                    .body(body)
                    .build();
            Transaction transaction = parser.parse(params, Transaction.class);
            boolean paid = transaction.getTradeState() == Transaction.TradeStateEnum.SUCCESS;
            BigDecimal amount = transaction.getAmount() != null
                    && transaction.getAmount().getTotal() != null
                    ? BigDecimal.valueOf(transaction.getAmount().getTotal(), 2)
                    : null;
            return new CallbackVerdict(true, transaction.getOutTradeNo(), paid, amount, null);
        } catch (Exception e) {
            return new CallbackVerdict(false, null, false, null, "微信回调验签失败");
        }
    }

    @Override
    public String callbackAck() {
        return "{\"code\":\"SUCCESS\",\"message\":\"成功\"}";
    }
}
