package com.uwork.server.commerce.billing.service;

import com.uwork.server.commerce.billing.service.OrderService;
import static org.assertj.core.api.Assertions.assertThat;

import java.util.Map;
import org.junit.jupiter.api.Test;

class OrderServiceTest {

    @Test
    void 支付凭据描述按订单快照受众生成且重取保持一致() {
        assertThat(OrderService.paymentDescription(Map.of(
                "purchase_context", "{\"audience\":\"personal\"}")))
                .isEqualTo("UWork 个人套餐");
        assertThat(OrderService.paymentDescription(Map.of(
                "purchase_context", "{\"audience\":\"organization\"}")))
                .isEqualTo("UWork 组织套餐");
    }
}
