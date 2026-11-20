package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import cn.hutool.crypto.digest.DigestUtil;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.mail.DevLogMailSender;

/**
 * 端侧审计哈希链上送（US-PLT-01 GWT④）：合法合成链整批入库；断链批次整体拒绝
 * AUDIT_CHAIN_BROKEN＋告警审计；设备一致校验（批次设备须为登录账号名下 active 设备）。
 * 摘要公式与 AuditChainValidator 相同（合成链由本 IT 就地构造）。
 */
@Tag("it")
@SpringBootTest
@AutoConfigureMockMvc
class AuditIngestionIT extends ItBase {

    @Autowired MockMvc mvc;
    @Autowired JdbcTemplate jdbc;
    @Autowired DevLogMailSender mailBox;

    String accessToken;
    String deviceId;

    @BeforeEach
    void setup() throws Exception {
        jdbc.update("DELETE FROM system_audit_event");
        jdbc.update("DELETE FROM business_device");
        jdbc.update("DELETE FROM business_auth_refresh_token");
        jdbc.update("DELETE FROM business_auth_session");
        jdbc.update("DELETE FROM business_registration_ticket");
        jdbc.update("DELETE FROM business_account");
        accessToken = ItAccounts.registerAndLogin(mvc, mailBox, "ingest-user@example.com");
        deviceId = registerDevice("ingest-user");
    }

    @Test
    void validChainIsIngestedAsBatch() throws Exception {
        List<Map<String, Object>> events = buildChain("session.open", "session.close");
        postEvents(events).andExpect(status().isOk()).andExpect(jsonPath("$.accepted").value(2));
        Integer rows =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE batch_id IS NOT NULL"
                                + " AND source_device = ? AND actor_type = 'account'",
                        Integer.class,
                        deviceId);
        assertThat(rows).isEqualTo(2);
        var chainRow =
                jdbc.queryForMap(
                        "SELECT chain_index, entry_hash, prev_hash FROM system_audit_event"
                                + " WHERE batch_id IS NOT NULL AND chain_index = 1");
        assertThat(chainRow.get("prev_hash")).isNotNull();
    }

    @Test
    void brokenChainIsRejectedAsWholeBatchWithAlertAudit() throws Exception {
        List<Map<String, Object>> events = buildChain("session.open", "session.close");
        // 篡改第二条 prev_hash（与第一条 entry_hash 断链）
        events.get(1).put("prev_hash", DigestUtil.sha256Hex("tampered"));
        postEvents(events)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("AUDIT_CHAIN_BROKEN"));
        Integer rows =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE batch_id IS NOT NULL", Integer.class);
        assertThat(rows).isZero();
        Integer alerts =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE action = 'audit.chain.broken'"
                                + " AND outcome = 'denied'",
                        Integer.class);
        assertThat(alerts).isEqualTo(1);
    }

    @Test
    void tamperedEntryHashIsRejected() throws Exception {
        List<Map<String, Object>> events = buildChain("session.open");
        events.get(0).put("entry_hash", DigestUtil.sha256Hex("not-the-entry"));
        postEvents(events)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("AUDIT_CHAIN_BROKEN"));
    }

    @Test
    void deviceMismatchIsRejected() throws Exception {
        String otherToken = ItAccounts.registerAndLogin(mvc, mailBox, "ingest-other@example.com");
        String otherDevice = registerDevice("ingest-other");
        List<Map<String, Object>> events = buildChain("session.open");
        mvc.perform(post("/api/v1/audit/events")
                        .header("Authorization", ItAccounts.bearer(otherToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(otherDevice, events)))
                .andExpect(status().isBadRequest());
        Integer rows =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE batch_id IS NOT NULL", Integer.class);
        assertThat(rows).isZero();
    }

    @Test
    void ingestionRequiresLogin() throws Exception {
        List<Map<String, Object>> events = buildChain("session.open");
        mvc.perform(post("/api/v1/audit/events")
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(deviceId, events)))
                .andExpect(status().isUnauthorized());
    }

    private org.springframework.test.web.servlet.ResultActions postEvents(
            List<Map<String, Object>> events) throws Exception {
        return mvc.perform(post("/api/v1/audit/events")
                .header("Authorization", ItAccounts.bearer(accessToken))
                .contentType(MediaType.APPLICATION_JSON)
                .content(body(deviceId, events)));
    }

    private String body(String device, List<Map<String, Object>> events) {
        StringBuilder sb = new StringBuilder("{\"device_id\":\"" + device + "\",\"events\":[");
        for (int i = 0; i < events.size(); i++) {
            if (i > 0) {
                sb.append(',');
            }
            Map<String, Object> e = events.get(i);
            sb.append("{\"action\":\"").append(e.get("action"))
                    .append("\",\"occurred_at\":\"").append(e.get("occurred_at"))
                    .append("\",\"metadata\":").append(e.get("metadata_json"))
                    .append(",\"entry_hash\":\"").append(e.get("entry_hash"))
                    .append("\",\"prev_hash\":")
                    .append(e.get("prev_hash") == null ? "null" : "\"" + e.get("prev_hash") + "\"");
            sb.append('}');
        }
        return sb.append("]}").toString();
    }

    /** 合成链：与 AuditChainValidator 同公式就地计算 entry_hash。 */
    private List<Map<String, Object>> buildChain(String... actions) {
        String now = Instant.now().toString();
        String prev = "";
        List<Map<String, Object>> events = new ArrayList<>();
        for (String action : actions) {
            String canonical = canonical(new TreeMap<>(Map.of("k", "v")));
            String hash = DigestUtil.sha256Hex(
                    prev + "\u001f" + action + "\u001f" + now + "\u001f" + canonical);
            Map<String, Object> event = new java.util.HashMap<>();
            event.put("action", action);
            event.put("occurred_at", now);
            event.put("metadata_json", canonical);
            event.put("entry_hash", hash);
            event.put("prev_hash", prev.isEmpty() ? null : prev);
            events.add(event);
            prev = hash;
        }
        return events;
    }

    /** 与 AuditChainValidator.canonical 同口径（键排序紧凑序列化；本 IT 元数据为扁平字符串值）。 */
    private static String canonical(TreeMap<String, String> flat) {
        StringBuilder sb = new StringBuilder("{");
        int i = 0;
        for (Map.Entry<String, String> entry : flat.entrySet()) {
            if (i++ > 0) {
                sb.append(',');
            }
            sb.append('"').append(entry.getKey()).append("\":\"").append(entry.getValue()).append('"');
        }
        return sb.append('}').toString();
    }

    private String registerDevice(String prefix) throws Exception {
        byte[] publicKey = (prefix + "-public-key-32-bytes-xxxxx").getBytes();
        String fingerprint = DigestUtil.sha256Hex(publicKey);
        MvcResult result =
                mvc.perform(post("/api/v1/devices")
                                .header("Authorization", ItAccounts.bearer(accessToken))
                                .contentType(MediaType.APPLICATION_JSON)
                                .content("{\"name\":\""
                                        + prefix
                                        + "\",\"platform\":\"macos\",\"public_key\":\""
                                        + java.util.Base64.getEncoder().encodeToString(publicKey)
                                        + "\",\"public_key_fingerprint\":\""
                                        + fingerprint
                                        + "\"}"))
                        .andExpect(status().isOk())
                        .andReturn();
        return new tools.jackson.databind.ObjectMapper()
                .readTree(result.getResponse().getContentAsString())
                .path("device_id")
                .asText();
    }
}
