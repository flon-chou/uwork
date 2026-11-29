package adapter.service;

import com.uwork.server.modelgateway.adapter.service.ModelWindowPolicy;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNull;

import org.junit.jupiter.api.Test;

/** 平台默认窗口唯一计算规则（software-design §9.4；2026-11-29 裁定）。 */
class ModelWindowPolicyTest {

    @Test
    void defaultWindowUses200KUntilModelSafetyCeiling() {
        assertEquals(200_000, ModelWindowPolicy.defaultWindowTokens(1_000_000L));
        assertEquals(115_200, ModelWindowPolicy.defaultWindowTokens(128_000L));
        assertNull(ModelWindowPolicy.defaultWindowTokens(null));
    }

    @Test
    void rejectsNonPositiveContextSize() {
        assertNull(ModelWindowPolicy.defaultWindowTokens(0L));
        assertNull(ModelWindowPolicy.defaultWindowTokens(-1L));
    }
}
