package com.uwork.server.commerce.billing.controller;

import com.uwork.server.commerce.billing.service.OrderService;
import com.uwork.server.common.ApiError;
import com.uwork.server.common.ApiException;
import com.uwork.server.common.SessionResolver;
import com.uwork.server.common.SessionPrincipal;
import java.util.Map;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

/** 订单端点（§5.12 Q-1 登记：POST /api/v1/orders、GET /api/v1/orders/{id}；登录态）。 */
@RestController
public class OrderController {

    private final SessionResolver sessionAuth;
    private final OrderService orders;

    public OrderController(SessionResolver sessionAuth, OrderService orders) {
        this.sessionAuth = sessionAuth;
        this.orders = orders;
    }

    @PostMapping("/api/v1/orders")
    Map<String, Object> create(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @RequestBody JsonNode body) {
        for (String field : body.propertyNames()) {
            if (!java.util.Set.of("plan_id", "config_version", "organization_name", "credit_code")
                    .contains(field)) {
                throw new ApiException(
                        ApiError.ORDER_INVALID_STATE,
                        org.springframework.http.HttpStatus.BAD_REQUEST,
                        "下单请求含未受理字段：" + field);
            }
        }
        JsonNode configVersion = body.path("config_version");
        return orders.createOrder(
                principal(authorization),
                textOrNull(body, "plan_id"),
                configVersion.isNumber() ? configVersion.asInt() : null,
                textOrNull(body, "organization_name"),
                textOrNull(body, "credit_code"));
    }

    @GetMapping("/api/v1/orders/{id}")
    Map<String, Object> get(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id) {
        return orders.getOrder(principal(authorization), id);
    }

    /** 原订单重取支付凭据（§5.14.3）：无商品/金额参数，只复用原订单凭据。 */
    @PostMapping("/api/v1/orders/{id}/payment")
    Map<String, Object> payment(
            @RequestHeader(value = "Authorization", required = false) String authorization,
            @PathVariable("id") String id) {
        return orders.recreatePayment(principal(authorization), id);
    }

    private SessionPrincipal principal(String authorization) {
        return sessionAuth.resolve(authorization);
    }

    private String textOrNull(JsonNode body, String field) {
        JsonNode node = body.path(field);
        return node.isMissingNode() || node.isNull() ? null : node.asString();
    }
}
