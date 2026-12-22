package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import com.uwork.server.identity.organization.service.InvitationExpiryJob;
import java.util.List;
import java.util.regex.Pattern;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.slf4j.MDC;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

/** 定时任务入口上下文（LOG-e/§12.3.2）：入口生成 trace_id 并记录 job，结束后清理 MDC；开始/结束行为 DEBUG。 */
@Tag("it")
@SpringBootTest(properties = "logging.level.com.uwork=DEBUG")
@ExtendWith(OutputCaptureExtension.class)
class TraceScheduledIT extends ItBase {

    private static final Pattern TRACE_ID = Pattern.compile("trace_id=tr[a-z2-7]{10}");

    @Autowired InvitationExpiryJob invitationExpiryJob;

    @Test
    void 定时任务入口生成trace_id并记录job(CapturedOutput output) {
        invitationExpiryJob.scheduledExpiry();

        List<String> startLines = output.getOut().lines()
                .filter(line -> line.contains("定时任务开始"))
                .filter(line -> line.contains("job=InvitationExpiryJob.scheduledExpiry"))
                .toList();
        assertThat(startLines).isNotEmpty();
        assertThat(startLines).anyMatch(line -> TRACE_ID.matcher(line).find());
        assertThat(MDC.get("trace_id")).isNull();
        assertThat(MDC.get("job")).isNull();
    }
}
