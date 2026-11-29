package com.uwork.server.common;

/** 恢复测试探针访问面（T08）：生产探针未装配时注入为 null，业务路径零参与。 */
public interface RecoveryProbeAccessor {

    /** 到达指定注入点则阻塞（闩锁语义：测试以杀停进程放行）；非目标点直接返回。 */
    void blockAt(String point);
}
