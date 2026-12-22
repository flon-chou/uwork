package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

/** 默认级别（LOG-j/§12.7）：未设置 UWORK_LOG_LEVEL 时自有 logger 保持 INFO，DEBUG 不输出、INFO 可输出。 */
@Tag("it")
@SpringBootTest
@ExtendWith(OutputCaptureExtension.class)
class CloudLogLevelDefaultIT extends ItBase {

    private static final Logger log = LoggerFactory.getLogger(CloudLogLevelDefaultIT.class);

    @Test
    void 默认INFO不输出DEBUG且输出INFO(CapturedOutput output) {
        log.debug("cloud.log.level.debug.probe");
        log.info("cloud.log.level.info.probe");

        assertThat(output.getOut()).contains("cloud.log.level.info.probe");
        assertThat(output.getOut()).doesNotContain("cloud.log.level.debug.probe");
    }
}
