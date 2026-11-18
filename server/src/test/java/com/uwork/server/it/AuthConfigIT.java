package com.uwork.server.it;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.header;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.HttpHeaders;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;

/** 公开配置接口（US-CLI-05 服务半边；软件设计 §7.2.1-§7.2.3 恒开常量与缓存口径）。 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AuthConfigIT extends ItBase {

    @Autowired MockMvc mvc;

    @Autowired JdbcTemplate jdbc;

    @Test
    void synthesizesDefaultConfigWhenTableEmpty() throws Exception {
        jdbc.update("DELETE FROM system_auth_config");
        mvc.perform(get("/api/v1/public/auth-config"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(0))
                .andExpect(jsonPath("$.login_methods.email_password").value(true))
                .andExpect(jsonPath("$.login_methods.phone_password").value(false))
                .andExpect(jsonPath("$.login_methods.wechat").value(false))
                .andExpect(jsonPath("$.registration.email").value(true))
                .andExpect(jsonPath("$.registration.open_registration").value(true))
                .andExpect(jsonPath("$.registration.email_domain_allowlist").isArray())
                .andExpect(jsonPath("$.registration.human_verification").value("off"))
                .andExpect(jsonPath("$.login_page.default_method").value("email_password"))
                .andExpect(jsonPath("$.login_page.method_order[0]").value("email_password"))
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "max-age=60"))
                .andExpect(header().exists(HttpHeaders.ETAG));
    }

    @Test
    void emailPasswordAndRegistrationEmailStayOnEvenWhenRowSaysOff() throws Exception {
        jdbc.update(
                "INSERT INTO system_auth_config (version, login_methods, registration,"
                        + " login_page, updated_by) VALUES (1, ?, ?, ?, 'it')",
                "{\"email_password\":false,\"phone_password\":true,\"wechat\":true}",
                "{\"email\":false,\"open_registration\":true,"
                        + "\"email_domain_allowlist\":[],\"human_verification\":\"off\"}",
                "{\"default_method\":\"wechat\",\"method_order\":[\"wechat\",\"email_password\"]}");
        mvc.perform(get("/api/v1/public/auth-config"))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.version").value(1))
                .andExpect(jsonPath("$.login_methods.email_password").value(true))
                .andExpect(jsonPath("$.registration.email").value(true))
                .andExpect(jsonPath("$.login_methods.wechat").value(true))
                .andExpect(jsonPath("$.login_page.default_method").value("wechat"));
    }

    @Test
    void etagMatchReturns304() throws Exception {
        MvcResult first =
                mvc.perform(get("/api/v1/public/auth-config"))
                        .andExpect(status().isOk())
                        .andReturn();
        String etag = first.getResponse().getHeader(HttpHeaders.ETAG);
        mvc.perform(get("/api/v1/public/auth-config").header(HttpHeaders.IF_NONE_MATCH, etag))
                .andExpect(status().isNotModified())
                .andExpect(header().string(HttpHeaders.CACHE_CONTROL, "max-age=60"));
        mvc.perform(
                        get("/api/v1/public/auth-config")
                                .header(HttpHeaders.IF_NONE_MATCH, etag)
                                .accept(MediaType.ALL))
                .andExpect(status().isNotModified());
    }
}
