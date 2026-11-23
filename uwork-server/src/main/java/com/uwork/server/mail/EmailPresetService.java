package com.uwork.server.mail;

import java.util.List;
import org.springframework.stereotype.Service;

/** 邮件服务商预设注册表；数值按 2026-11-23 官方文档核验，不含用户名、发件邮箱或凭证。 */
@Service
public class EmailPresetService {

    private static final List<EmailPreset> PRESETS = List.of(
            new EmailPreset("qq", "QQ 邮箱", "smtp.qq.com", 465, "ssl"),
            new EmailPreset("163", "163 邮箱", "smtp.163.com", 465, "ssl"),
            new EmailPreset("outlook", "Outlook / Microsoft 365", "smtp.office365.com", 587, "starttls"),
            new EmailPreset("custom", "自定义 SMTP", null, null, null));

    public List<EmailPreset> presets() {
        return PRESETS;
    }
}
