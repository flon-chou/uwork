package com.uwork.server.it;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;

import com.uwork.server.platform.mail.manager.DevLogMailSender;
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
    /** IT 播种账号的统一口令（同包用例经运营登录端点验密时复用）。 */
    static final String IT_PASSWORD = "it-pass-phrase";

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

    /**
     * operator 播种（P-8 回归改造共用）：账号在册则跳过注册、否则注册，随后提为 operator（幂等），
     * 再经运营登录端点换取 **admin 会话域** 令牌——管理端接口自运营端双入口 T2 起只认运营入口会话，
     * 公共登录取得的令牌打管理端即 401（软件设计 §7.10）。
     */
    public static String registerOperator(
            MockMvc mvc, DevLogMailSender mailBox, JdbcTemplate jdbc, String email) throws Exception {
        List<String> existing =
                jdbc.query(
                        "SELECT id FROM business_account WHERE primary_email = ?",
                        (rs, i) -> rs.getString(1),
                        email);
        if (existing.isEmpty()) {
            registerAndLogin(mvc, mailBox, email);
        }
        jdbc.update(
                "UPDATE business_account SET platform_role = 'operator' WHERE primary_email = ?", email);
        return adminLogin(mvc, email);
    }

    /** 运营登录（admin 会话域令牌；密码口径同上）。失败时回显状态与响应体便于定位。 */
    public static String adminLogin(MockMvc mvc, String email) throws Exception {
        MvcResult result =
                mvc.perform(post("/api/v1/admin/auth/login")
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"email\":\"" + email + "\",\"password\":\""
                                        + IT_PASSWORD + "\"}"))
                        .andReturn();
        String body = result.getResponse().getContentAsString();
        Matcher access = ACCESS_PATTERN.matcher(body);
        if (!access.find()) {
            throw new IllegalStateException(
                    "运营登录未返回 access_token：" + email + "（HTTP "
                            + result.getResponse().getStatus() + "：" + body + "）");
        }
        return access.group(1);
    }

    /** Bearer 头快捷拼装。 */
    public static String bearer(String token) {
        return "Bearer " + token;
    }

    /** 组织域播种结果：组织 ID＋owner 登录 token（T01 增，阶段 4 IT 复用）。 */
    public record OrgRig(String organizationId, String ownerToken) {}

    /**
     * 组织域播种（幂等，INSERT IGNORE）：建组织＋owner 成员关系＋audience=organization 套餐（published
     * 版本、seats 席位）＋active 订阅（30 天周期、auto_renew=1）。owner 账号经注册/直登取得 token。
     * 派生 ID 均 ≤12 位：plan/version/subscription/owner-membership 以 orgId 后 9 位拼前缀。
     */
    public static OrgRig seedOrganization(
            MockMvc mvc, DevLogMailSender mailBox, JdbcTemplate jdbc,
            String orgId, String ownerEmail, int seats) throws Exception {
        String ownerToken = registerUser(mvc, mailBox, jdbc, ownerEmail);
        String ownerId = accountId(jdbc, ownerEmail);
        String sfx = orgId.length() > 9 ? orgId.substring(orgId.length() - 9) : orgId;
        jdbc.update(
                "INSERT IGNORE INTO business_organization (id, name, owner_account_id, status)"
                        + " VALUES (?, ?, ?, 'active')",
                orgId, "IT组织-" + sfx, ownerId);
        jdbc.update(
                "INSERT IGNORE INTO business_membership (id, organization_id, account_id, role,"
                        + " status, membership_version, joined_at) VALUES (?, ?, ?, 'owner',"
                        + " 'active', 1, NOW(6))",
                "mw" + sfx, orgId, ownerId);
        Integer planExists = jdbc.queryForObject(
                "SELECT COUNT(*) FROM business_plan WHERE id = ?", Integer.class, "pl" + sfx);
        if (planExists == null || planExists == 0) {
            ItPlans.insertPlan(jdbc, "pl" + sfx, "organization", java.math.BigDecimal.ZERO,
                    "monthly", java.math.BigDecimal.ZERO, java.math.BigDecimal.ZERO, null, seats,
                    "active");
        }
        String snapshotId = "ps" + sfx;
        jdbc.update(
                "INSERT IGNORE INTO business_plan_snapshot (id, plan_id, code, config_version, name,"
                        + " audience, price, currency, billing_cycle, credits_included, bonus_credits,"
                        + " seat_count) SELECT ?, id, code, config_version, name, audience, price,"
                        + " currency, billing_cycle, credits_included, bonus_credits, seat_count"
                        + " FROM business_plan WHERE id = ?",
                snapshotId, "pl" + sfx);
        jdbc.update(
                "INSERT IGNORE INTO business_subscription (id, owner_type, owner_id,"
                        + " plan_snapshot_id, status, period_start, period_end, auto_renew)"
                        + " VALUES (?, 'organization', ?, ?, 'active', NOW(6),"
                        + " NOW(6) + INTERVAL 30 DAY, 1)",
                "sb" + sfx, orgId, snapshotId);
        return new OrgRig(orgId, ownerToken);
    }

    /**
     * 追加组织成员（幂等）：注册/直登账号并建 active membership（role=admin|member），返回成员登录
     * token。成员额度行按周期随测试自种（period 值测试可控）。membership ID="m"+账号 ID 后 11 位（账号
     * 单归属约束下天然不冲突）。
     */
    public static String seedOrgMember(
            MockMvc mvc, DevLogMailSender mailBox, JdbcTemplate jdbc,
            String orgId, String email, String role) throws Exception {
        String token = registerUser(mvc, mailBox, jdbc, email);
        String memberId = accountId(jdbc, email);
        jdbc.update(
                "INSERT IGNORE INTO business_membership (id, organization_id, account_id, role,"
                        + " status, membership_version, joined_at) VALUES (?, ?, ?, ?, 'active',"
                        + " 1, NOW(6))",
                "m" + memberId.substring(1), orgId, memberId, role);
        return token;
    }

    private static String accountId(JdbcTemplate jdbc, String email) {
        List<String> ids =
                jdbc.query(
                        "SELECT id FROM business_account WHERE primary_email = ?",
                        (rs, i) -> rs.getString(1),
                        email);
        if (ids.isEmpty()) {
            throw new IllegalStateException("账号未播种：" + email);
        }
        return ids.get(0);
    }
}

