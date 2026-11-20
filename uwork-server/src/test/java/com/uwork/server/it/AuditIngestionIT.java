package com.uwork.server.it;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.uwork.server.audit.AuditChainValidator;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.webmvc.test.autoconfigure.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.MvcResult;
import com.uwork.server.mail.DevLogMailSender;

/**
 * 端侧审计哈希链上送（T04/F12；§2.6.1 链协议段）：字节协议
 * SHA-256(hex_decode(prev) || uint64_be(chain_index) || UTF8(payload_json))——
 * 合法合成链整批入库；续批续接；完全相同重传只确认不追加；冲突/断链整批拒绝；
 * 白名单（隐私-2）非法 payload 整批拒绝 AUDIT_PAYLOAD_INVALID 且零正文落库。
 * 合成链由本 IT 按同一字节公式就地构造（与端侧内核阶段 5 同口径）。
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

    // 隐私-2/F10：payload 合法摘要但 metadata 夹带嵌套正文/超长文本 → 整批拒绝且零正文落库
    @Test
    void metadataWithProseIsRejectedAndNothingWritten() throws Exception {
        String prose = "这是一段夹带的会话正文，绝不允许进入审计域。".repeat(30);
        List<Map<String, Object>> events = buildChain(
                Map.of("k", "v"), Map.of("note", prose));
        // 构造时本地重算通过（摘要合法）；服务端白名单拒绝超长文本
        mvc.perform(post("/api/v1/audit/events")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(deviceId, events)))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("AUDIT_PAYLOAD_INVALID"));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE batch_id IS NOT NULL", Integer.class);
        assertThat(rows).isZero();
        Integer proseHits = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE metadata LIKE ?",
                Integer.class, "%会话正文%");
        assertThat(proseHits).isZero();
    }

    // 隐私-4/F12：合法链入库（链位置连续、字节摘要一致）
    @Test
    void validChainIsIngestedAsBatch() throws Exception {
        List<Map<String, Object>> events = buildChain(
                Map.of("k", "v"), Map.of("tool", "grep"), Map.of("note", "ok"));
        MvcResult result = postEvents(events).andDo(org.springframework.test.web.servlet.result.MockMvcResultHandlers.print())
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.accepted").value(3))
                .andReturn();
        String batchId =
                com.jayway.jsonpath.JsonPath.read(
                        result.getResponse().getContentAsString(), "$.batch_id");
        List<Map<String, Object>> rows =
                jdbc.queryForList(
                        "SELECT chain_index, entry_hash, prev_hash FROM system_audit_event"
                                + " WHERE batch_id = ? ORDER BY chain_index",
                        batchId);
        assertThat(rows).hasSize(3);
        assertThat(rows.get(0).get("prev_hash")).isEqualTo(AuditChainValidator.GENESIS_HASH);
        assertThat(rows.get(0).get("chain_index")).isEqualTo(1);
        assertThat(rows.get(2).get("chain_index")).isEqualTo(3);
        assertThat(rows.get(1).get("prev_hash")).isEqualTo(rows.get(0).get("entry_hash"));
    }

    // 隐私-4/F12：续批在库内链位置续接（同一 payload_bytes 摘要跨语言一致由 Python 侧验证）
    @Test
    void subsequentBatchContinuesChainFromDatabasePosition() throws Exception {
        postEvents(buildChain(Map.of("k", "v"), Map.of("k2", "v2")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.accepted").value(2));
        postEvents(buildChain(3L, lastHashOf(), Map.of("k3", "v3")))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.accepted").value(1));
        Long maxIndex = jdbc.queryForObject(
                "SELECT MAX(chain_index) FROM system_audit_event WHERE source_device = ?",
                Long.class, deviceId);
        assertThat(maxIndex).isEqualTo(3);
    }

    // 隐私-4/F12：完全相同的重传只确认不追加
    @Test
    void identicalReplayIsConfirmedWithoutAppend() throws Exception {
        List<Map<String, Object>> events = buildChain(Map.of("k", "v"));
        postEvents(events).andExpect(status().isOk()).andExpect(jsonPath("$.accepted").value(1));
        postEvents(events)
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.duplicate").value(true))
                .andExpect(jsonPath("$.accepted").value(0));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE source_device = ?",
                Integer.class, deviceId);
        assertThat(rows).isEqualTo(1);
    }

    // 隐私-4/F12：不同摘要占同链位置 → 整批拒绝
    @Test
    void conflictingPayloadAtSameChainPositionIsRejected() throws Exception {
        postEvents(buildChain(Map.of("k", "v"))).andExpect(status().isOk());
        // 从同一起点（位置 1/创世）重造不同内容的链 → chain_index=1 冲突
        List<Map<String, Object>> conflicting =
                buildChain(1L, AuditChainValidator.GENESIS_HASH, Map.of("k", "changed"));
        mvc.perform(post("/api/v1/audit/events")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(deviceId, conflicting)))
                .andExpect(status().isConflict());
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE source_device = ?",
                Integer.class, deviceId);
        assertThat(rows).isEqualTo(1);
    }

    // 隐私-4/F12：断链（相邻 prev_hash 不衔接）整批拒绝＋告警审计
    @Test
    void brokenChainIsRejectedAsWholeBatchWithAlertAudit() throws Exception {
        List<Map<String, Object>> events = new ArrayList<>(buildChain(Map.of("k", "v"), Map.of("k2", "v2")));
        // 篡改第二条 prev_hash（与第一条 entry_hash 断链）；条目为不可变 Map，重建后改
        events.set(1, new java.util.HashMap<>(events.get(1)));
        events.get(1).put("prev_hash", AuditChainValidator.GENESIS_HASH);
        events.get(1).put("entry_hash", recompute(
                AuditChainValidator.GENESIS_HASH, 2L,
                (String) events.get(1).get("payload_json")));
        postEvents(events)
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("AUDIT_CHAIN_BROKEN"));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE batch_id IS NOT NULL", Integer.class);
        assertThat(rows).isZero();
        Integer alerts = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE action = 'audit.chain.broken'",
                Integer.class);
        assertThat(alerts).isEqualTo(1);
    }

    // 隐私-2/F10：重复键 payload（标准 JSON 严格解析拒绝）整批拒绝
    @Test
    void duplicateJsonKeysAreRejected() throws Exception {
        String payload = "{\"action\":\"session.open\",\"occurred_at\":\""
                + Instant.now().toString()
                + "\",\"metadata\":{\"k\":\"v\",\"k\":\"v2\"}}";
        String hash = recompute(AuditChainValidator.GENESIS_HASH, 1L, payload);
        String eventJson = "{\"chain_index\":1,\"prev_hash\":\""
                + AuditChainValidator.GENESIS_HASH
                + "\",\"entry_hash\":\"" + hash
                + "\",\"payload_json\":" + cn.hutool.json.JSONUtil.quote(payload) + "}";
        mvc.perform(post("/api/v1/audit/events")
                        .header("Authorization", ItAccounts.bearer(accessToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"device_id\":\"" + deviceId
                                + "\",\"events\":[" + eventJson + "]}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.code").value("AUDIT_PAYLOAD_INVALID"));
        Integer rows = jdbc.queryForObject(
                "SELECT COUNT(*) FROM system_audit_event WHERE batch_id IS NOT NULL", Integer.class);
        assertThat(rows).isZero();
    }

    // T04 隐私-4：golden 向量（Python 同源生成）经服务端同公式逐一匹配——跨语言一致实证
    @Test
    void auditPayloadGoldenVectorsMatch() throws Exception {
        String raw = new String(
                new org.springframework.core.io.ClassPathResource("audit_golden_vectors.json")
                        .getInputStream()
                        .readAllBytes(),
                StandardCharsets.UTF_8);
        var root = new cn.hutool.json.JSONUtil().parseObj(raw);
        for (var vector : root.getJSONArray("vectors")) {
            cn.hutool.json.JSONObject v = (cn.hutool.json.JSONObject) vector;
            String prev = v.getStr("prev_hash");
            long index = v.getLong("chain_index");
            String payload = v.getStr("payload_json");
            String expected = v.getStr("expected_entry_hash");
            assertThat(AuditIngestionIT.recomputeStatic(prev, index, payload))
                    .isEqualTo(expected);
        }
    }

    /** 与 AuditChainValidator 同公式（供 golden 校验复用；公式唯一实现口径在 validator）。 */
    static String recomputeStatic(String prevHash, long chainIndex, String payloadJson) {
        try {
            byte[] prevBytes = HexFormat.of().parseHex(prevHash);
            byte[] head = new byte[prevBytes.length + 8];
            System.arraycopy(prevBytes, 0, head, 0, prevBytes.length);
            for (int shift = 56, b = 0; shift >= 0; shift -= 8, b++) {
                head[prevBytes.length + b] = (byte) (chainIndex >>> shift);
            }
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            digest.update(head);
            digest.update(payloadJson.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest.digest());
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    @Test
    void deviceMismatchIsRejected() throws Exception {
        // 他账号设备：注册第二个账号与设备
        String otherToken = ItAccounts.registerAndLogin(mvc, mailBox, "ingest-other@example.com");
        String otherDevice = registerDeviceFor(otherToken, "ingest-other");
        List<Map<String, Object>> events = buildChain(Map.of("k", "v"));
        mvc.perform(post("/api/v1/audit/events")
                        .header("Authorization", ItAccounts.bearer(otherToken))
                        .contentType(MediaType.APPLICATION_JSON)
                        .content(body(deviceId, events)))
                .andExpect(status().isBadRequest());
        Integer rows =
                jdbc.queryForObject(
                        "SELECT COUNT(*) FROM system_audit_event WHERE batch_id IS NOT NULL", Integer.class);
        assertThat(rows).isZero();
    }

    @Test
    void ingestionRequiresLogin() throws Exception {
        List<Map<String, Object>> events = buildChain(Map.of("k", "v"));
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
            sb.append("{\"chain_index\":").append(e.get("chain_index"))
                    .append(",\"prev_hash\":\"").append(e.get("prev_hash"))
                    .append("\",\"entry_hash\":\"").append(e.get("entry_hash"))
                    .append("\",\"payload_json\":")
                    .append(cn.hutool.json.JSONUtil.quote((String) e.get("payload_json")));
            sb.append('}');
        }
        return sb.append("]}").toString();
    }

    private String lastHashOf() {
        return jdbc.queryForObject(
                "SELECT entry_hash FROM system_audit_event WHERE source_device = ?"
                        + " ORDER BY chain_index DESC LIMIT 1",
                String.class, deviceId);
    }

    /** 合成链：与 AuditChainValidator 同字节公式（首条自动从库内续接位置起）。 */
    private List<Map<String, Object>> buildChain(Map<String, String>... metadataList) {
        Long max = jdbc.queryForObject(
                "SELECT MAX(chain_index) FROM system_audit_event WHERE source_device = ?",
                Long.class, deviceId);
        long start = max == null ? 1 : max + 1;
        String prev = max == null
                ? AuditChainValidator.GENESIS_HASH
                : lastHashOf();
        return buildChain(start, prev, metadataList);
    }

    @SafeVarargs
    private List<Map<String, Object>> buildChain(
            long startIndex, String startPrev, Map<String, String>... metadataList) {
        String now = Instant.now().toString();
        long index = startIndex;
        String prev = startPrev;
        List<Map<String, Object>> events = new ArrayList<>();
        for (Map<String, String> metadata : metadataList) {
            StringBuilder md = new StringBuilder("{");
            int i = 0;
            for (Map.Entry<String, String> entry : metadata.entrySet()) {
                if (i++ > 0) md.append(',');
                md.append('"').append(entry.getKey()).append("\":\"")
                        .append(entry.getValue()).append('"');
            }
            md.append('}');
            String payload = "{\"action\":\"session.open\",\"occurred_at\":\"" + now
                    + "\",\"metadata\":" + md + "}";
            events.add(event(index, prev, "session.open", payload));
            prev = recompute(prev, index, payload);
            index++;
        }
        return events;
    }

    private Map<String, Object> event(long index, String prev, String action, String payload) {
        String hash = recompute(prev, index, payload);
        return Map.of(
                "chain_index", index,
                "prev_hash", prev,
                "entry_hash", hash,
                "payload_json", payload,
                "action", action);
    }

    /** 与 AuditChainValidator 同字节公式就地重算（hex_decode(prev) || uint64_be(idx) || UTF8(payload)）。 */
    private static String recompute(String prevHash, long chainIndex, String payloadJson) {
        try {
            byte[] prevBytes = HexFormat.of().parseHex(prevHash);
            byte[] head = new byte[prevBytes.length + 8];
            System.arraycopy(prevBytes, 0, head, 0, prevBytes.length);
            for (int shift = 56, b = 0; shift >= 0; shift -= 8, b++) {
                head[prevBytes.length + b] = (byte) (chainIndex >>> shift);
            }
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            digest.update(head);
            digest.update(payloadJson.getBytes(StandardCharsets.UTF_8));
            return HexFormat.of().formatHex(digest.digest());
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private String registerDevice(String emailLocalPart) throws Exception {
        return registerDeviceFor(accessToken, emailLocalPart);
    }

    private String registerDeviceFor(String token, String emailLocalPart) throws Exception {
        var generator = java.security.KeyPairGenerator.getInstance("Ed25519");
        var keyPair = generator.generateKeyPair();
        byte[] der = keyPair.getPublic().getEncoded();
        String fingerprint = cn.hutool.crypto.digest.DigestUtil.sha256Hex(der);
        MvcResult result = mvc.perform(post("/api/v1/devices")
                        .header("Authorization", "Bearer " + token)
                        .contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"dev-" + emailLocalPart + "\",\"platform\":\"darwin\","
                                + "\"public_key\":\"" + java.util.Base64.getEncoder().encodeToString(der)
                                + "\",\"public_key_fingerprint\":\"" + fingerprint + "\"}"))
                .andExpect(status().isOk())
                .andReturn();
        return com.jayway.jsonpath.JsonPath.read(
                result.getResponse().getContentAsString(), "$.device_id");
    }
}
