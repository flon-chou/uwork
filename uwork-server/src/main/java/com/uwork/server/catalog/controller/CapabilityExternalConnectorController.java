package com.uwork.server.catalog.controller;

import com.uwork.server.catalog.service.McpImportService;
import com.uwork.server.common.SessionResolver;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 连接器外部导入端点（§3.17 目标契约；operator 鉴权由拦截器收口）：
 * 魔搭 MCP 广场搜索/预览/批量导入（仅 stdio）＋手动 MCP 注册（stdio/http）。
 * 幂等操作者＝会话账号（SessionResolver），不信任请求体账号字段；请求/响应零密钥明文。
 */
@RestController
@RequestMapping("/api/v1/admin/capabilities")
public class CapabilityExternalConnectorController {

    private final McpImportService mcpImport;
    private final SessionResolver sessionAuth;

    public CapabilityExternalConnectorController(McpImportService mcpImport, SessionResolver sessionAuth) {
        this.mcpImport = mcpImport;
        this.sessionAuth = sessionAuth;
    }

    @GetMapping("/external/connectors/modelscope/search")
    Object search(
            @RequestParam(value = "keyword", required = false, defaultValue = "") String keyword,
            @RequestParam(value = "page", defaultValue = "1") int page) {
        return mcpImport.search(keyword, page);
    }

    @GetMapping("/external/connectors/modelscope/preview")
    Object preview(@RequestParam("publisher") String publisher) {
        return mcpImport.preview(publisher);
    }

    @PostMapping("/external/connectors/modelscope/import")
    Map<String, Object> importModelScope(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader("Idempotency-Key") String idempotencyKey,
            @RequestBody Map<String, Object> body) {
        String actorAccountId = sessionAuth.resolve(authorization).accountId();
        @SuppressWarnings("unchecked")
        List<Map<String, Object>> items = (List<Map<String, Object>>) body.get("items");
        // 批次分类与 items 同层透传给服务（整批先校验再对成功项落库；§3.17 2026-12-02）
        return mcpImport.importModelScopeMcp(actorAccountId, idempotencyKey, items,
                body.get("categories"));
    }

    @PostMapping("/import/mcp")
    Map<String, Object> importManual(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestHeader("Idempotency-Key") String idempotencyKey,
            @RequestBody Map<String, Object> request) {
        String actorAccountId = sessionAuth.resolve(authorization).accountId();
        return mcpImport.importManualMcp(actorAccountId, idempotencyKey, request);
    }
}
