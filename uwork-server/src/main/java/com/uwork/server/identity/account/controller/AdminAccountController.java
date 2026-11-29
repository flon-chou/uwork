package com.uwork.server.identity.account.controller;

import com.uwork.server.identity.account.service.AdminAccountService;
import com.uwork.server.platform.audit.OperatorAuditWriter;
import com.uwork.server.platform.audit.OperatorContext;
import java.util.List;
import java.util.Map;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * 运营账号管理端点（US-PLT-18；软件设计 §7.8/§7.10；运营端双入口计划 T3）：列表检索、授权/回收、
 * 停用/恢复。operator＋admin 会话域鉴权由拦截器收口；全部写操作落审计（OperatorAuditWriter）。
 */
@RestController
@RequestMapping("/api/v1/admin/accounts")
public class AdminAccountController {

    private final AdminAccountService accounts;

    public AdminAccountController(AdminAccountService accounts) {
        this.accounts = accounts;
    }

    @GetMapping
    Map<String, Object> list(@RequestParam(value = "query", required = false) String query) {
        List<Map<String, Object>> items = accounts.list(query);
        return Map.of("items", items);
    }

    @PostMapping("/{id}/platform-role")
    Map<String, Object> grantPlatformRole(@PathVariable("id") String accountId) {
        return accounts.grantPlatformRole(OperatorContext.operatorIdOrNull(), accountId);
    }

    @DeleteMapping("/{id}/platform-role")
    Map<String, Object> revokePlatformRole(@PathVariable("id") String accountId) {
        return accounts.revokePlatformRole(OperatorContext.operatorIdOrNull(), accountId);
    }

    @PostMapping("/{id}/disable")
    Map<String, Object> disable(@PathVariable("id") String accountId) {
        return accounts.disable(OperatorContext.operatorIdOrNull(), accountId);
    }

    @PostMapping("/{id}/restore")
    Map<String, Object> restore(@PathVariable("id") String accountId) {
        return accounts.restore(OperatorContext.operatorIdOrNull(), accountId);
    }
}
