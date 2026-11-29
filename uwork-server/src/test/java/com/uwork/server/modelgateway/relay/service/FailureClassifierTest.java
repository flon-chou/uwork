package relay.service;

import com.uwork.server.modelgateway.relay.service.FailureClassifier;
import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** 失败处置矩阵（软件设计 §6.5.2）：每个分支至少一例。 */
class FailureClassifierTest {

    private final FailureClassifier classifier = new FailureClassifier();

    @Test
    void 首字节前可重试类() {
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 429))
                .isEqualTo(FailureClassifier.Action.RETRY_SAME);
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 408))
                .isEqualTo(FailureClassifier.Action.RETRY_SAME);
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 503))
                .isEqualTo(FailureClassifier.Action.RETRY_SAME);
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.NETWORK, null))
                .isEqualTo(FailureClassifier.Action.RETRY_SAME);
    }

    @Test
    void 首字节前渠道与模型故障() {
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 401))
                .isEqualTo(FailureClassifier.Action.FAIL_PLATFORM_CHANNEL);
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 403))
                .isEqualTo(FailureClassifier.Action.FAIL_PLATFORM_CHANNEL);
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, 404))
                .isEqualTo(FailureClassifier.Action.FAIL_PLATFORM_CHANNEL_MODEL);
    }

    @Test
    void 首字节前用户参数错误() {
        for (int status : new int[] {400, 413, 422}) {
            assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.HTTP, status))
                    .as("status " + status).isEqualTo(FailureClassifier.Action.FAIL_USER);
        }
    }

    @Test
    void 编码失败切换且首字节后一律流失败() {
        assertThat(classifier.classify(FailureClassifier.Phase.BEFORE_FIRST_BYTE, FailureClassifier.Cause.ENCODE, null))
                .isEqualTo(FailureClassifier.Action.SWITCH);
        assertThat(classifier.classify(FailureClassifier.Phase.AFTER_FIRST_BYTE, FailureClassifier.Cause.NETWORK, null))
                .isEqualTo(FailureClassifier.Action.FAIL_STREAM);
    }
}
