package com.uwork.server.platform.mail.service;

import com.uwork.server.platform.mail.model.EmailPreset;
import com.uwork.server.platform.mail.service.EmailPresetService;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

class EmailPresetServiceTest {

    private final EmailPresetService service = new EmailPresetService();

    @Test
    void listsOfficialPresetsWithoutCredentialsOrDefaultCustomHost() {
        List<EmailPreset> presets = service.presets();
        assertThat(presets).extracting(EmailPreset::provider).containsExactly("qq", "163", "outlook", "custom");
        assertThat(presets.get(0))
                .extracting(EmailPreset::host, EmailPreset::port, EmailPreset::securityMode)
                .containsExactly("smtp.qq.com", 465, "ssl");
        assertThat(presets.get(1))
                .extracting(EmailPreset::host, EmailPreset::port, EmailPreset::securityMode)
                .containsExactly("smtp.163.com", 465, "ssl");
        assertThat(presets.get(2))
                .extracting(EmailPreset::label, EmailPreset::host, EmailPreset::port, EmailPreset::securityMode)
                .containsExactly("Microsoft 365 / Office 365", "smtp.office365.com", 587, "starttls");
        assertThat(presets.get(3)).extracting(EmailPreset::host, EmailPreset::port, EmailPreset::securityMode)
                .containsExactly(null, null, null);
    }
}
