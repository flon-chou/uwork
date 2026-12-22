package com.uwork.server.modelgateway.adapter.controller;

import com.uwork.server.common.SessionResolver;
import com.uwork.server.modelgateway.adapter.service.ModelDefaultsService;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;

/** 平台级默认模型配置消费面（§9.11、ADR-034）：登录态只读，客户端不提供设置入口。 */
@RestController
public class ModelDefaultsController {

    private final ModelDefaultsService defaults;
    private final SessionResolver sessionAuth;

    public ModelDefaultsController(ModelDefaultsService defaults, SessionResolver sessionAuth) {
        this.defaults = defaults;
        this.sessionAuth = sessionAuth;
    }

    @GetMapping("/api/v1/model-defaults")
    Map<String, Object> get(
            @RequestHeader(value = "Authorization", required = false) String authorization) {
        sessionAuth.resolve(authorization);
        return defaults.view();
    }
}
