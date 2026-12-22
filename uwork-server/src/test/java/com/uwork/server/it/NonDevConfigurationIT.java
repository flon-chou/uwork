package com.uwork.server.it;

import com.uwork.server.platform.audit.service.AuditService;
import com.uwork.server.platform.mail.service.MailConnectionTester;
import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.common.AuditPort;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.ChannelKeyCipher;
import com.uwork.server.common.TraceContext;
import com.uwork.server.platform.mail.manager.DevLogMailSender;
import com.uwork.server.platform.mail.service.MailConfigService;
import com.uwork.server.platform.mail.dao.MailConfigRepository;
import com.uwork.server.platform.mail.model.MailMessage;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.slf4j.MDC;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.mock.env.MockEnvironment;
import org.springframework.beans.factory.ObjectProvider;

/**
 * T12 配置-1（非开发装配语义）：未配置邮件通道在非 dev profile 显式失败（不回落日志投递器、
 * 不冒充成功）；dev profile 回落日志投递器。ProdKeySeedGuardTest 覆盖密钥防护（单元面）；
 * 真实 prod 独立启动随部署验收登记。
 */
class NonDevConfigurationIT {

    private static final String TRACE_ID = "tra2bcdefghj";

    @BeforeEach
    void bindTraceContext() {
        MDC.put(TraceContext.MDC_TRACE_ID, TRACE_ID);
    }

    @AfterEach
    void clearTraceContext() {
        MDC.clear();
    }

    private MailConfigService serviceFor(String... profiles) {
        MockEnvironment environment = new MockEnvironment();
        environment.setActiveProfiles(profiles);
        DevLogMailSender devSender = new DevLogMailSender();
        var dataSource = new org.springframework.jdbc.datasource.DriverManagerDataSource(
                ItDatabase.dbUrl(), "uwork", "uwork");
        return new MailConfigService(
                new MailConfigRepository(new JdbcTemplate(dataSource)),
                new ObjectProvider<>() {
                    @Override
                    public DevLogMailSender getObject(Object... args) {
                        return devSender;
                    }

                    @Override
                    public DevLogMailSender getObject() {
                        return devSender;
                    }

                    @Override
                    public DevLogMailSender getIfAvailable() {
                        return devSender;
                    }

                    @Override
                    public DevLogMailSender getIfUnique() {
                        return devSender;
                    }
                },
                environment,
                new ChannelKeyCipher("cEctvwGLXtPnMQ2sJh3Nq1bF0yTaWzDeRkVmQ9HgLmQ="),
                new com.uwork.server.platform.audit.service.AuditService(new JdbcTemplate(dataSource), null),
                new tools.jackson.databind.ObjectMapper(),
                new com.uwork.server.platform.mail.service.MailConnectionTester());
    }

    @Test
    void 非dev未配置发送显式失败不冒充成功() {
        MailConfigService prod = serviceFor("prod");
        ApiException failure = org.assertj.core.api.Assertions.catchThrowableOfType(
                () -> prod.send(new MailMessage("to@example.com", "s", "b")), ApiException.class);
        assertThat(failure).isNotNull();
        assertThat(failure.code()).isEqualTo(ApiError.EMAIL_SEND_FAILED);
        assertThat(failure.status()).isEqualTo(org.springframework.http.HttpStatus.SERVICE_UNAVAILABLE);
        assertThat(failure.getMessage()).contains("邮件通道未配置");
        assertThat(failure.extraProperties())
                .containsEntry("stage", "config")
                .containsEntry("retryable", false)
                .containsEntry("trace_id", TRACE_ID);
    }

    @Test
    void dev未配置回落日志投递器不抛错() {
        MailConfigService dev = serviceFor("default", "dev");
        // dev 形态：send 不抛（由 dev 投递器兜底；信箱内容经真实 IT 流程在 MailConfigIT 覆盖）
        dev.send(new MailMessage("to@example.com", "s", "body-marker"));
        assertThat(true).isTrue();
    }
}
