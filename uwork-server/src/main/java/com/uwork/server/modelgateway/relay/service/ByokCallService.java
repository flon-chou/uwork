package com.uwork.server.modelgateway.relay.service;

import com.uwork.server.modelgateway.relay.service.ByokCallService;
import com.uwork.server.modelgateway.relay.dao.ByokCallRepository;
import com.uwork.server.modelgateway.relay.model.ByokCallDO;
import com.uwork.server.modelgateway.relay.model.ByokCallPriorDO;
import com.uwork.server.modelgateway.relay.model.NormalizedUsage;
import java.util.Optional;
import org.springframework.stereotype.Service;

/**
 * BYOK 调用记录服务（包结构整改 T5 门面）：控制器不直用仓库；用量归一化在此层完成，
 * 仓库只接已归一化的四维用量（dao 不再反向依赖 service）。
 */
@Service
public class ByokCallService {

    private final ByokCallRepository calls;
    private final UsageNormalizer normalizer;

    public ByokCallService(ByokCallRepository calls, UsageNormalizer normalizer) {
        this.calls = calls;
        this.normalizer = normalizer;
    }

    /** request_id 幂等回读。 */
    public Optional<ByokCallPriorDO> findByRequestId(String requestId) {
        return calls.findByRequestId(requestId);
    }

    /** 落一条尝试记录。 */
    public int insertAttempt(ByokCallDO call, int retrySeq) {
        return calls.insertAttempt(call, retrySeq);
    }

    /** 尝试失败收尾。 */
    public void markFailed(String requestId, int retrySeq, String errorClass, Integer httpStatus) {
        calls.markFailed(requestId, retrySeq, errorClass, httpStatus);
    }

    /** 调用收尾：归一化 usage 后落定（usage 缺失＝unknown 不当 0）。 */
    public void finish(String requestId, int retrySeq, String usageJson) {
        calls.finishNormalized(requestId, retrySeq, normalizer.normalize(usageJson));
    }

    /** 调用中断收尾。 */
    public void interrupt(String requestId, int retrySeq) {
        calls.interrupt(requestId, retrySeq);
    }
}
