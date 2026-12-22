package com.uwork.server.platform.mail.manager;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.platform.mail.model.MailMessage;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

@ExtendWith(OutputCaptureExtension.class)
class DevLogMailSenderTest {

    @Test
    void devMail日志不写收件人主题与正文(CapturedOutput output) {
        DevLogMailSender sender = new DevLogMailSender();
        sender.send(new MailMessage("recipient@example.com", "验证码主题", "body-marker token=secret"));
        assertThat(output.getOut())
                .contains("dev-mail.sent")
                .doesNotContain("recipient@example.com")
                .doesNotContain("验证码主题")
                .doesNotContain("body-marker")
                .doesNotContain("secret");
        assertThat(sender.lastBody()).contains("body-marker");
    }
}
