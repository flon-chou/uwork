package com.uwork.server.config;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;

/**
 * prod 种子防回填：任一键等于仓库 dev 种子、或签名私钥为空即拒启（GUARDRAIL 同源断言）；
 * 整改 T02（P-R4）扩：prod 渠道缺失/fake、对应渠道密钥为空同样拒启。
 */
class ProdKeySeedGuardTest {

    /** 空白占位（守卫对空白判拒；用于未选中渠道/未注入位的槽位）。 */
    private static final String BLANK = "";

    private static ProdKeySeedGuard guard(
            String masterKey, String signingKey, String channel,
            String w1, String w2, String w3, String w4, String w5, String w6,
            String a1, String a2, String a3, String a4, String a5) {
        return new ProdKeySeedGuard(
                masterKey, signingKey, channel, w1, w2, w3, w4, w5, w6, a1, a2, a3, a4, a5);
    }

    /** wechat 渠道密钥合法形态样例（非真实凭据）。 */
    private static String[] wechatFull() {
        return new String[] {
            "wx-app", "wx-mch", "wx-v3", "wx-serial", "wx-key", "https://callback.example/wechat"
        };
    }

    /** alipay 渠道密钥合法形态样例（非真实凭据）。 */
    private static String[] alipayFull() {
        return new String[] {
            "ali-app", "ali-key", "ali-pub", "https://gw.example/alipay",
            "https://callback.example/alipay"
        };
    }

    @Test
    void rejectsDevMasterKey() {
        String[] w = wechatFull();
        assertThrows(IllegalStateException.class,
                () -> guard(ProdKeySeedGuard.DEV_MASTER_KEY, "fresh-signing", "wechat",
                        w[0], w[1], w[2], w[3], w[4], w[5],
                        BLANK, BLANK, BLANK, BLANK, BLANK));
    }

    @Test
    void rejectsDevSigningKey() {
        String[] w = wechatFull();
        assertThrows(IllegalStateException.class,
                () -> guard("fresh-master", ProdKeySeedGuard.DEV_SIGNING_KEY, "wechat",
                        w[0], w[1], w[2], w[3], w[4], w[5],
                        BLANK, BLANK, BLANK, BLANK, BLANK));
    }

    @Test
    void rejectsBlankSigningKey() {
        String[] w = wechatFull();
        assertThrows(IllegalStateException.class,
                () -> guard("fresh-master", "  ", "wechat",
                        w[0], w[1], w[2], w[3], w[4], w[5],
                        BLANK, BLANK, BLANK, BLANK, BLANK));
    }

    /** T02 扩：prod 渠道缺失/fake/对应密钥为空一律拒启。 */
    @Test
    void rejectsMissingChannel() {
        assertThrows(IllegalStateException.class,
                () -> guard("fresh-master", "fresh-signing", "",
                        BLANK, BLANK, BLANK, BLANK, BLANK, BLANK,
                        BLANK, BLANK, BLANK, BLANK, BLANK));
    }

    @Test
    void rejectsFakeChannel() {
        assertThrows(IllegalStateException.class,
                () -> guard("fresh-master", "fresh-signing", "fake",
                        BLANK, BLANK, BLANK, BLANK, BLANK, BLANK,
                        BLANK, BLANK, BLANK, BLANK, BLANK));
    }

    @Test
    void rejectsBlankWechatKeys() {
        assertThrows(IllegalStateException.class,
                () -> guard("fresh-master", "fresh-signing", "wechat",
                        BLANK, BLANK, BLANK, BLANK, BLANK, BLANK,
                        BLANK, BLANK, BLANK, BLANK, BLANK));
    }

    @Test
    void rejectsBlankAlipayKeys() {
        assertThrows(IllegalStateException.class,
                () -> guard("fresh-master", "fresh-signing", "alipay",
                        BLANK, BLANK, BLANK, BLANK, BLANK, BLANK,
                        BLANK, BLANK, BLANK, BLANK, BLANK));
    }

    @Test
    void acceptsFreshKeysWithFullChannelKeys() {
        String[] w = wechatFull();
        assertDoesNotThrow(
                () -> guard("fresh-master", "fresh-signing", "wechat",
                        w[0], w[1], w[2], w[3], w[4], w[5],
                        BLANK, BLANK, BLANK, BLANK, BLANK));
        String[] a = alipayFull();
        assertDoesNotThrow(
                () -> guard("fresh-master", "fresh-signing", "alipay",
                        BLANK, BLANK, BLANK, BLANK, BLANK, BLANK,
                        a[0], a[1], a[2], a[3], a[4]));
    }
}
