package com.uwork.server;

import com.uwork.server.commerce.billing.service.ReconcileJob;
import com.uwork.server.common.RecoveryProbeAccessor;
import com.uwork.server.common.TraceContext;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.ApplicationContext;
import org.springframework.context.annotation.Bean;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.stereotype.Component;

/**
 * @EnableScheduling：对账自动运行装配（P-13/T15；任务面唯一＝ReconcileJob，DualProductLineIT 守护）。
 * 启动即触发恢复扫描（T08 恢复-1：重启从持久化状态恢复，覆盖全部 accounted_at IS NULL 的待处理状态）。
 */
@SpringBootApplication
@EnableScheduling
public class UworkServerApplication {

	public static void main(String[] args) {
		SpringApplication.run(UworkServerApplication.class, args);
	}

	/** 重启即恢复：ApplicationReadyEvent 触发 ReconcileJob.recoverPending（真实装配，非测试钩子）。 */
	@Bean
	org.springframework.context.ApplicationListener<org.springframework.boot.context.event.ApplicationReadyEvent>
			recoveryOnStartup(org.springframework.context.ApplicationContext context) {
		return event -> TraceContext.inJob("startup.recovery",
				() -> context.getBean(com.uwork.server.commerce.billing.service.ReconcileJob.class).recoverPending());
	}

	/**
	 * 恢复测试探针（T08 恢复-1；仅 uwork.recovery-probe.enabled=true 且独立进程注入）：
	 * 到达指定注入点后阻塞直至进程被杀，用于测试独占进程在确定状态处杀停；
	 * 生产缺省不装配，不参与任何业务路径。
	 */
	@Component
	@ConditionalOnProperty(name = "uwork.recovery-probe.enabled", havingValue = "true")
	static class RecoveryProbe implements RecoveryProbeAccessor {

		private final String point;

		RecoveryProbe(@Autowired org.springframework.core.env.Environment env) {
			this.point = env.getProperty("uwork.recovery-probe.point", "");
		}

		@Override
		public void blockAt(String point) {
			if (!this.point.equals(point)) {
				return;
			}
			// 到点即持久化状态确定；阻塞占住线程直至测试杀停（-9），不写任何业务状态
			while (true) {
				try {
					Thread.sleep(1000);
				} catch (InterruptedException e) {
					Thread.currentThread().interrupt();
					return;
				}
			}
		}
	}
}
