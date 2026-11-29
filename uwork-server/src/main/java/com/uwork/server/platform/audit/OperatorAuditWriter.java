package com.uwork.server.platform.audit;

import com.uwork.server.audit.AuditService;
import java.util.Map;
import org.springframework.stereotype.Service;

/**
 * operator 审计写入助手（P-3）：admin 写操作在服务内落 system_audit_event
 * （actor_type='operator'、subject_type/subject_id、metadata 内 before/after 前后值——元数据级），
 * 操作人取拦截器上下文，不依赖前端自觉。
 */
@Service
public class OperatorAuditWriter {

    private final AuditService audit;

    public OperatorAuditWriter(AuditService audit) {
        this.audit = audit;
    }

    public void write(
            String action,
            String subjectType,
            String subjectId,
            Map<String, Object> before,
            Map<String, Object> after) {
        String operator = OperatorContext.operatorIdOrNull();
        if (operator != null) {
            audit.appendOperator(action, operator, subjectType, subjectId, before, after);
        } else {
            // 非 HTTP 管理面直调（IT 播种/内部装配）：如实记 system 直调，不冒认 operator
            audit.appendSystem("direct", action, subjectType, subjectId, before, after);
        }
    }

    /** 非 operator 访问被拒的留痕（独立提交，越权发生即记录）。 */
    public void deniedAccess(String accountId, String path) {
        audit.appendDenied("admin.access.denied", accountId, "", Map.of("path", path));
    }

    /** operator 操作被拒的留痕（独立提交，业务事务回滚不影响——如常量项置关被拒）。 */
    public void denied(String action, String subjectType, String subjectId, Map<String, Object> detail) {
        String operator = OperatorContext.operatorIdOrNull();
        audit.appendOperatorDenied(action, operator == null ? "unknown" : operator, subjectType, subjectId, detail);
    }
}
