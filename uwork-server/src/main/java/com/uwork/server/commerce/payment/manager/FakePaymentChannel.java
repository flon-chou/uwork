package com.uwork.server.commerce.payment.manager;

import cn.hutool.crypto.digest.HMac;
import cn.hutool.crypto.digest.HmacAlgorithm;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import java.math.BigDecimal;
import java.nio.charset.StandardCharsets;
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Component;
import tools.jackson.databind.ObjectMapper;

/**
 * 测试渠道（P-11：FakePaymentChannel 驱动全量 IT，可控成功/失败/迟到回调）。
 * 凭据＝fake://pay/{out_trade_no}；回调签名＝HmacSHA256(body, secret)（X-Fake-Signature 头）。
 * 整改 T02（P-R4）：仅当 uwork.payment.channel=fake 显式装配（@ConditionalOnProperty，
 * 缺省 fake 全删）；密钥必填无缺省值，缺配置启动失败；dev/test 显式配置（fake 不入 prod——
 * prod 由 ProdKeySeedGuard 拒启 fake）。密钥经配置注入（dev/test 固定值纪律；不进日志）。
 */
@Component
@ConditionalOnProperty(name = "uwork.payment.channel", havingValue = "fake")
public class FakePaymentChannel implements PaymentChannel {

    private final String secret;

    public FakePaymentChannel(@Value("${uwork.payment.fake.secret}") String secret) {
        this.secret = secret;
    }

    @Override
    public String name() {
        return "fake";
    }

    @Override
    public Credential createPayment(OrderPayment order) {
        Map<String, Object> extras = new LinkedHashMap<>();
        extras.put("channel", "fake");
        return new Credential("fake://pay/" + order.outTradeNo(), extras);
    }

    @Override
    public CallbackVerdict verifyCallback(Map<String, String> headers, String body) {
        String signature = headers.getOrDefault("x-fake-signature", "");
        if (signature.isBlank() || !signature.equals(sign(body))) {
            return new CallbackVerdict(false, null, false, null, "签名校验失败");
        }
        try {
            var root = new ObjectMapper().readTree(body);
            String outTradeNo = root.path("out_trade_no").asString("");
            boolean paid = "SUCCESS".equalsIgnoreCase(root.path("result").asString(""));
            // 金额：数值或文本形态都解析为 BigDecimal（文本形态强转保证金额比对不被形态差异绕过；
            // 解析失败按不可验证处理＝null）
            BigDecimal amount = null;
            var amountNode = root.path("amount");
            if (amountNode.isNumber()) {
                amount = amountNode.decimalValue();
            } else if (amountNode.isString()) {
                try {
                    amount = new BigDecimal(amountNode.asString().trim());
                } catch (NumberFormatException ignored) {
                    amount = null;
                }
            }
            if (outTradeNo.isBlank()) {
                return new CallbackVerdict(false, null, false, null, "回调缺少 out_trade_no");
            }
            return new CallbackVerdict(true, outTradeNo, paid, amount, null);
        } catch (Exception e) {
            return new CallbackVerdict(false, null, false, null, "回调载荷不可解析");
        }
    }

    private String sign(String body) {
        HMac mac = new HMac(HmacAlgorithm.HmacSHA256,
                secret.getBytes(StandardCharsets.UTF_8));
        return HexFormat.of().formatHex(mac.digest(body.getBytes(StandardCharsets.UTF_8)));
    }

    static ApiException unavailable(String message) {
        return new ApiException(
                ApiError.PAYMENT_CHANNEL_UNAVAILABLE, HttpStatus.SERVICE_UNAVAILABLE, message);
    }
}
