package com.uwork.server.it;

import org.junit.jupiter.api.BeforeAll;

/** 集成测试基类：每测试类一次真库重建（ADR-022 直调真实接口）。 */
abstract class ItBase {

    @BeforeAll
    static void resetDatabase() {
        ItDatabase.reset();
    }
}
