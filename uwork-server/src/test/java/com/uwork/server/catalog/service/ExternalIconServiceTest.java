package com.uwork.server.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.uwork.server.catalog.dao.CapabilityRepository;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

@ExtendWith(OutputCaptureExtension.class)
class ExternalIconServiceTest {

    private final CapabilityRepository capabilities = mock(CapabilityRepository.class);
    private final CapabilityIconService icons = mock(CapabilityIconService.class);
    private final ExternalIconService service = new ExternalIconService(capabilities, icons);

    @Test
    void registerImportedLogsErrorClassWithoutRawMessage(CapturedOutput output) {
        when(icons.registerSynced(any())).thenThrow(new RuntimeException("icon-marker-secret"));
        assertThatThrownBy(() -> service.registerImported("skill", "ext-1", new byte[] {1}))
                .isInstanceOf(RuntimeException.class);
        assertThat(output.getOut())
                .contains("同步图标登记失败")
                .contains("RuntimeException")
                .doesNotContain("icon-marker-secret");
    }

    @Test
    void refreshLogsErrorClassWithoutRawMessage(CapturedOutput output) {
        when(icons.normalizeSynced(any()))
                .thenThrow(new IllegalArgumentException("refresh-marker-secret"));
        assertThatThrownBy(() -> service.refresh("skill", "ext-1", null, new byte[] {1}))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(output.getOut())
                .contains("刷新图标规范化失败")
                .contains("IllegalArgumentException")
                .doesNotContain("refresh-marker-secret");
    }
}
