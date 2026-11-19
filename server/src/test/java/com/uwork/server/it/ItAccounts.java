package com.uwork.server.it;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.uwork.server.mail.DevLogMailSender;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** IT 共享：邮箱注册即得会话，返回 access_token（登录态端点用；ADR-022 直调真实接口）。 */
public final class ItAccounts {

    private static final Pattern CODE_PATTERN = Pattern.compile("\\b(\\d{6})\\b");
    private static final Pattern ACCESS_PATTERN = Pattern.compile("\"access_token\":\"([^\"]+)\"");

    private ItAccounts() {}

    public static String registerAndLogin(MockMvc mvc, DevLogMailSender mailBox, String email)
            throws Exception {
        mvc.perform(post("/api/v1/auth/register/email/request-code")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"email\":\"" + email + "\"}"))
                .andReturn();
        String body = mailBox.lastBody();
        Matcher code = CODE_PATTERN.matcher(body == null ? "" : body);
        if (!code.find()) {
            throw new IllegalStateException("验证码邮件未到达：" + email);
        }
        MvcResult registered =
                mvc.perform(post("/api/v1/auth/register/email")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"email\":\""
                                        + email
                                        + "\",\"code\":\""
                                        + code.group(1)
                                        + "\",\"password\":\"it-pass-phrase\"}"))
                        .andReturn();
        Matcher access = ACCESS_PATTERN.matcher(registered.getResponse().getContentAsString());
        if (!access.find()) {
            throw new IllegalStateException("注册未返回 access_token：" + email);
        }
        return access.group(1);
    }
}
