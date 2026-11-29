package com.uwork.server.identity.account.service;

import com.uwork.server.identity.account.dao.AuthConfigRepository;
import cn.hutool.crypto.digest.DigestUtil;
import cn.hutool.json.JSONArray;
import cn.hutool.json.JSONObject;
import cn.hutool.json.JSONUtil;
import com.uwork.server.identity.account.dao.AuthConfigRepository.AuthConfigRow;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.springframework.stereotype.Service;

/** 登录/注册配置合成（软件设计 §7.2.1 默认、§7.2.3 邮箱密码恒开常量）。 */
@Service
public class AuthConfigService {

    private final AuthConfigRepository repository;

    public AuthConfigService(AuthConfigRepository repository) {
        this.repository = repository;
    }

    public record AuthConfigView(int version, Map<String, Object> body, String etag) {}

    public AuthConfigView load() {
        AuthConfigRow row = repository.loadLatest().orElse(null);
        JSONObject loginMethods =
                row == null ? defaultLoginMethods() : JSONUtil.parseObj(row.loginMethodsJson());
        JSONObject registration =
                row == null ? defaultRegistration() : JSONUtil.parseObj(row.registrationJson());
        JSONObject loginPage =
                row == null ? defaultLoginPage() : JSONUtil.parseObj(row.loginPageJson());
        int version = row == null ? 0 : row.version();

        loginMethods.set("email_password", true);
        registration.set("email", true);

        Map<String, Object> body = new LinkedHashMap<>();
        body.put("version", version);
        body.put("login_methods", loginMethods);
        body.put("registration", registration);
        body.put("login_page", loginPage);
        String json = JSONUtil.toJsonStr(body);
        return new AuthConfigView(version, body, DigestUtil.sha256Hex(json).substring(0, 16));
    }

    private static JSONObject defaultLoginMethods() {
        JSONObject json = new JSONObject();
        json.set("email_password", true);
        json.set("phone_password", false);
        json.set("wechat", false);
        return json;
    }

    private static JSONObject defaultRegistration() {
        JSONObject json = new JSONObject();
        json.set("email", true);
        json.set("open_registration", true);
        json.set("email_domain_allowlist", new JSONArray());
        json.set("human_verification", "off");
        return json;
    }

    private static JSONObject defaultLoginPage() {
        JSONObject json = new JSONObject();
        json.set("default_method", "email_password");
        json.set("method_order", new JSONArray(List.of("email_password")));
        return json;
    }
}
