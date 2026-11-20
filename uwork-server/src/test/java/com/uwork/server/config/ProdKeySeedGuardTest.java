package com.uwork.server.config;

import static org.junit.jupiter.api.Assertions.assertDoesNotThrow;
import static org.junit.jupiter.api.Assertions.assertThrows;

import org.junit.jupiter.api.Test;

/** prod 种子防回填：任一键等于仓库 dev 种子、或签名私钥为空即拒启（GUARDRAIL 同源断言）。 */
class ProdKeySeedGuardTest {

    @Test
    void rejectsDevMasterKey() {
        assertThrows(IllegalStateException.class,
                () -> new ProdKeySeedGuard(ProdKeySeedGuard.DEV_MASTER_KEY, "fresh-signing"));
    }

    @Test
    void rejectsDevSigningKey() {
        assertThrows(IllegalStateException.class,
                () -> new ProdKeySeedGuard("fresh-master", ProdKeySeedGuard.DEV_SIGNING_KEY));
    }

    @Test
    void rejectsBlankSigningKey() {
        assertThrows(IllegalStateException.class,
                () -> new ProdKeySeedGuard("fresh-master", "  "));
    }

    @Test
    void acceptsFreshKeys() {
        assertDoesNotThrow(() -> new ProdKeySeedGuard("fresh-master", "fresh-signing"));
    }
}
