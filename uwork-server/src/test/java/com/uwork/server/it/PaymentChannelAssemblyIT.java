package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.uwork.server.config.ProdKeySeedGuard;
import com.uwork.server.commerce.payment.manager.FakePaymentChannel;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

/**
 * 渠道装配面（整改 T02；F-01；P-R4）：Fake 渠道仅显式装配（@ConditionalOnProperty=uwork.payment.channel=fake）
 * 且密钥必填（无缺省值）；prod 守卫拒绝 fake/缺失渠道与空渠道密钥。红验以单元承载
 * （ProdKeySeedGuard 构造器断言＋channel 属性装配断言），不起 prod 全上下文；
 * 「test 显式 fake 装配正常」由全量 IT（test yml 显式配置）与③共同回归。
 */
@Tag("it")
class PaymentChannelAssemblyIT {

    /** 非 dev 种子的合法形态样例（守卫仅做等值/空白判定，不校验内容真实性）。 */
    private static final String FRESH_MASTER = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8=";
    private static final String FRESH_SIGNING = "MC4CAQAwBQYDK2VwBCIEIA0ODxAREhMUFRYXGBkaGxwdHh8AAAA";

    /** prod 合法形态密钥组样例（仅用于守卫放行断言，非真实凭据）。 */
    private static final String[] WECHAT_FULL = {
        "wx-app", "wx-mch", "wx-v3", "wx-serial", "wx-key", "https://callback.example/wechat"
    };
    private static final String[] ALIPAY_FULL = {
        "ali-app", "ali-key", "ali-pub", "https://gw.example/alipay", "https://callback.example/alipay"
    };

    // ===== ①prod 守卫：渠道缺失/fake/对应密钥为空一律拒启 =====

    @Test
    void prod守卫渠道缺失拒启() {
        assertThatThrownBy(
                        () ->
                                new ProdKeySeedGuard(
                                        FRESH_MASTER, FRESH_SIGNING, "", "", "", "", "", "", "",
                                        "", "", "", "", ""))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("uwork.payment.channel");
    }

    @Test
    void prod守卫fake渠道拒启() {
        assertThatThrownBy(
                        () ->
                                new ProdKeySeedGuard(
                                        FRESH_MASTER, FRESH_SIGNING, "fake",
                                        "", "", "", "", "", "", "", "", "", "", ""))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("uwork.payment.channel");
    }

    @Test
    void prod守卫wechat密钥为空拒启() {
        assertThatThrownBy(
                        () ->
                                new ProdKeySeedGuard(
                                        FRESH_MASTER, FRESH_SIGNING, "wechat",
                                        "", "", "", "", "", "", "", "", "", "", ""))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("wechat");
    }

    @Test
    void prod守卫alipay密钥为空拒启() {
        assertThatThrownBy(
                        () ->
                                new ProdKeySeedGuard(
                                        FRESH_MASTER, FRESH_SIGNING, "alipay",
                                        "", "", "", "", "", "", "", "", "", "", ""))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("alipay");
    }

    /** 行为锁：dev 种子密钥在 prod 仍拒启（既有断言随 T02 扩参保留）。 */
    @Test
    void prod守卫dev种子仍拒启_合法形态放行() {
        assertThatThrownBy(
                        () ->
                                new ProdKeySeedGuard(
                                        "cEctvwGLXtPnMQ2sJh3Nq1bF0yTaWzDeRkVmQ9HgLmQ=", FRESH_SIGNING, "wechat",
                                        WECHAT_FULL[0], WECHAT_FULL[1], WECHAT_FULL[2],
                                        WECHAT_FULL[3], WECHAT_FULL[4], WECHAT_FULL[5],
                                        "", "", "", "", ""))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("dev 种子");
        assertThatCode(
                        () ->
                                new ProdKeySeedGuard(
                                        FRESH_MASTER, FRESH_SIGNING, "wechat",
                                        WECHAT_FULL[0], WECHAT_FULL[1], WECHAT_FULL[2],
                                        WECHAT_FULL[3], WECHAT_FULL[4], WECHAT_FULL[5],
                                        "", "", "", "", ""))
                .doesNotThrowAnyException();
        assertThatCode(
                        () ->
                                new ProdKeySeedGuard(
                                        FRESH_MASTER, FRESH_SIGNING, "alipay",
                                        "", "", "", "", "", "",
                                        ALIPAY_FULL[0], ALIPAY_FULL[1], ALIPAY_FULL[2],
                                        ALIPAY_FULL[3], ALIPAY_FULL[4]))
                .doesNotThrowAnyException();
    }

    // ===== ②Fake 渠道显式装配（@ConditionalOnProperty）＋密钥必填 =====

    /** 占位符解析器（ApplicationContextRunner 无自动装配，须显式注册使 @Value 走 Environment）。 */
    @org.springframework.context.annotation.Configuration
    static class PlaceholderConfig {
        @org.springframework.context.annotation.Bean
        static org.springframework.context.support.PropertySourcesPlaceholderConfigurer sources() {
            return new org.springframework.context.support.PropertySourcesPlaceholderConfigurer();
        }
    }

    @Test
    void fake渠道未显式选择不装配() {
        new ApplicationContextRunner()
                .withUserConfiguration(PlaceholderConfig.class, FakePaymentChannel.class)
                .withPropertyValues("uwork.payment.channel=wechat")
                .run(context -> org.assertj.core.api.Assertions.assertThat(context)
                        .doesNotHaveBean(FakePaymentChannel.class));
        // 渠道未配置同样不装配（缺省 fake 全删，P-R4）
        new ApplicationContextRunner()
                .withUserConfiguration(PlaceholderConfig.class, FakePaymentChannel.class)
                .run(context -> org.assertj.core.api.Assertions.assertThat(context)
                        .doesNotHaveBean(FakePaymentChannel.class));
    }

    @Test
    void fake渠道缺密钥拒启() {
        new ApplicationContextRunner()
                .withUserConfiguration(PlaceholderConfig.class, FakePaymentChannel.class)
                .withPropertyValues("uwork.payment.channel=fake")
                .run(context -> org.assertj.core.api.Assertions.assertThat(context).hasFailed());
    }

    /** test/dev 口径：显式 fake＋显式密钥 → 装配正常（既有 IT 全量回归依赖此态）。 */
    @Test
    void fake渠道显式密钥装配正常() {
        new ApplicationContextRunner()
                .withUserConfiguration(PlaceholderConfig.class, FakePaymentChannel.class)
                .withPropertyValues(
                        "uwork.payment.channel=fake", "uwork.payment.fake.secret=it-fake-channel-secret")
                .run(context -> org.assertj.core.api.Assertions.assertThat(context)
                        .hasSingleBean(FakePaymentChannel.class));
    }
}
