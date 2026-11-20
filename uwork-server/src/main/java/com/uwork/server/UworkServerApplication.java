package com.uwork.server;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.scheduling.annotation.EnableScheduling;

/** @EnableScheduling：对账自动运行装配（P-13/T15；任务面唯一＝ReconcileJob，DualProductLineIT 守护）。 */
@SpringBootApplication
@EnableScheduling
public class UworkServerApplication {

	public static void main(String[] args) {
		SpringApplication.run(UworkServerApplication.class, args);
	}

}
