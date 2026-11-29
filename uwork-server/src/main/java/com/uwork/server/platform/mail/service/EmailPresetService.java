package com.uwork.server.platform.mail.service;

import com.uwork.server.platform.mail.model.EmailPreset;
import java.util.List;
import org.springframework.stereotype.Service;

/**
 * 邮件服务商预设注册表；预设数据版本：2026-11-23.1，不含用户名、发件邮箱或凭证。
 *
 * <p>官方来源（核验日期 2026-11-23）：
 * QQ：https://service.mail.qq.com/detail/0/318 与
 * https://cloud.tencent.com/document/product/583/35399（smtp.qq.com、强制 SSL、465）；
 * 163：https://help.mail.163.com/faqDetail.do?code=d7a5dc8471cd0c0e8b4b8f4f8e49998b374173cfe9171305fa1ce630d7f67ac2805b28cd2f014c3c
 * （smtp.163.com、SSL、465）；
 * Microsoft 365 / Office 365：https://learn.microsoft.com/en-us/exchange/mail-flow-best-practices/how-to-set-up-a-multifunction-device-or-application-to-send-email-using-microsoft-365-or-office-365
 * （smtp.office365.com、587、STARTTLS）。outlook 标识保留 Task 3 已登记兼容值，展示名明确不包含个人 Outlook.com。
 */
@Service
public class EmailPresetService {

    private static final List<EmailPreset> PRESETS = List.of(
            new EmailPreset("qq", "QQ 邮箱", "smtp.qq.com", 465, "ssl"),
            new EmailPreset("163", "163 邮箱", "smtp.163.com", 465, "ssl"),
            new EmailPreset("outlook", "Microsoft 365 / Office 365", "smtp.office365.com", 587, "starttls"),
            new EmailPreset("custom", "自定义 SMTP", null, null, null));

    public List<EmailPreset> presets() {
        return PRESETS;
    }
}
