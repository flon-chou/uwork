package com.uwork.server.config;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

/**
 * prod 密钥种子防回填：仓库 dev 种子已入库视为已泄露，prod profile 下任一键等于种子、
 * 或签名私钥缺省（将随机生成致签名不可验证）即拒启。dev/test 不受影响；
 * master-key 缺值由消费方占位符 fail-fast 承担，本类只拦「配了但配成已知/空种子」。
 */
@Component
@Profile("prod")
public class ProdKeySeedGuard {

    static final String DEV_MASTER_KEY = "cEctvwGLXtPnMQ2sJh3Nq1bF0yTaWzDeRkVmQ9HgLmQ=";
    static final String DEV_SIGNING_KEY = "MC4CAQAwBQYDK2VwBCIEIG1Wmts2AdFmVnknLqMQXy34EAZXyyrvTCT3inkSKl+4";

    public ProdKeySeedGuard(
            @Value("${uwork.gateway.master-key:}") String masterKey,
            @Value("${uwork.artifacts.signing-key:}") String signingKey,
            @Value("${uwork.payment.channel:}") String channel,
            @Value("${WECHAT_PAY_APP_ID:}") String wechatAppId,
            @Value("${WECHAT_PAY_MCH_ID:}") String wechatMchId,
            @Value("${WECHAT_PAY_API_V3_KEY:}") String wechatApiV3Key,
            @Value("${WECHAT_PAY_SERIAL_NO:}") String wechatSerialNo,
            @Value("${WECHAT_PAY_PRIVATE_KEY:}") String wechatPrivateKey,
            @Value("${WECHAT_PAY_NOTIFY_URL:}") String wechatNotifyUrl,
            @Value("${ALIPAY_APP_ID:}") String alipayAppId,
            @Value("${ALIPAY_PRIVATE_KEY:}") String alipayPrivateKey,
            @Value("${ALIPAY_PUBLIC_KEY:}") String alipayPublicKey,
            @Value("${ALIPAY_GATEWAY_URL:}") String alipayGatewayUrl,
            @Value("${ALIPAY_NOTIFY_URL:}") String alipayNotifyUrl) {
        if (DEV_MASTER_KEY.equals(masterKey) || DEV_SIGNING_KEY.equals(signingKey)) {
            throw new IllegalStateException(
                    "prod 检测到仓库 dev 种子密钥（已入库视为已泄露），须替换为经 env 注入的全新密钥");
        }
        if (signingKey.isBlank()) {
            throw new IllegalStateException(
                    "prod 必须显式注入 uwork.artifacts.signing-key（缺省将随机生成，签名不可验证）");
        }
        // 整改 T02（P-R4）：prod 渠道须显式为 wechat/alipay（fake 仅测试载体），缺省/缺失即拒启；
        // 对应渠道密钥（WECHAT_PAY_*/ALIPAY_* env 注入位）任一为空即拒启（真实渠道缺钥＝不可用，
        // 不允许 prod 以缺省/半配置形态启动）
        if (!"wechat".equals(channel) && !"alipay".equals(channel)) {
            throw new IllegalStateException(
                    "prod 必须显式注入 uwork.payment.channel=wechat|alipay（当前："
                            + (channel.isBlank() ? "未配置" : channel) + "）");
        }
        String[] required = "wechat".equals(channel)
                ? new String[] {wechatAppId, wechatMchId, wechatApiV3Key, wechatSerialNo,
                        wechatPrivateKey, wechatNotifyUrl}
                : new String[] {alipayAppId, alipayPrivateKey, alipayPublicKey, alipayGatewayUrl,
                        alipayNotifyUrl};
        for (int i = 0; i < required.length; i++) {
            if (required[i] == null || required[i].isBlank()) {
                throw new IllegalStateException(
                        "prod 渠道 " + channel + " 密钥未注入（env 注入位第 " + (i + 1) + " 项为空）");
            }
        }
    }
}
