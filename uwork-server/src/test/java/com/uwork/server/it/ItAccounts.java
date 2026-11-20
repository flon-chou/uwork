package com.uwork.server.it;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.uwork.server.mail.DevLogMailSender;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** IT 共享：邮箱注册即得会话，返回 access_token（登录态端点用；ADR-022 直调真实接口）。 */
public final class ItAccounts {

    private static final Pattern CODE_PATTERN = Pattern.compile("\\b(\\d{6})\\b");
    private static final Pattern ACCESS_PATTERN = Pattern.compile("\"access_token\":\"([^\"]+)\"");
    private static final String IT_PASSWORD = "it-pass-phrase";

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
                                        + "\",\"password\":\"" + IT_PASSWORD + "\"}"))
                        .andReturn();
        Matcher access = ACCESS_PATTERN.matcher(registered.getResponse().getContentAsString());
        if (!access.find()) {
            throw new IllegalStateException("注册未返回 access_token：" + email);
        }
        return access.group(1);
    }

    /** 邮箱密码直登（重复播种用；dev 播种脚本同口径）。 */
    public static String loginEmail(MockMvc mvc, String email) throws Exception {
        MvcResult result =
                mvc.perform(post("/api/v1/auth/login/email")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"email\":\"" + email + "\",\"password\":\""
                                        + IT_PASSWORD + "\"}"))
                        .andReturn();
        Matcher access = ACCESS_PATTERN.matcher(result.getResponse().getContentAsString());
        if (!access.find()) {
            throw new IllegalStateException("登录未返回 access_token：" + email);
        }
        return access.group(1);
    }

    /** 普通账号播种（幂等）：在册则直登、否则注册（IT @BeforeEach 重复调用安全）。 */
    public static String registerUser(
            MockMvc mvc, DevLogMailSender mailBox, JdbcTemplate jdbc, String email) throws Exception {
        List<String> existing =
                jdbc.query(
                        "SELECT id FROM business_account WHERE primary_email = ?",
                        (rs, i) -> rs.getString(1),
                        email);
        return existing.isEmpty()
                ? registerAndLogin(mvc, mailBox, email)
                : loginEmail(mvc, email);
    }

    /** operator 播种（P-8 回归改造共用）：账号在册则直登、否则注册，随后提为 operator（幂等）。 */
    public static String registerOperator(
            MockMvc mvc, DevLogMailSender mailBox, JdbcTemplate jdbc, String email) throws Exception {
        List<String> existing =
                jdbc.query(
                        "SELECT id FROM business_account WHERE primary_email = ?",
                        (rs, i) -> rs.getString(1),
                        email);
        String token =
                existing.isEmpty()
                        ? registerAndLogin(mvc, mailBox, email)
                        : loginEmail(mvc, email);
        jdbc.update(
                "UPDATE business_account SET platform_role = 'operator' WHERE primary_email = ?", email);
        return token;
    }

    /** Bearer 头快捷拼装。 */
    public static String bearer(String token) {
        return "Bearer " + token;
    }
}

