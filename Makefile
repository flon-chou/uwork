.PHONY: bootstrap guardrails client-retirement client-ui-audit console-ui-audit terms doc-links doc-boundary dep-direction kernel-budget kernel-test-map log-policy kernel-test kernel-lint client-check console-check cloud-test cloud-migrate cloud-db-reset cloud-commercial-reset check paths-check e2e-l1 e2e-l2 e2e-l4 e2e-l5 e2e-l6 e2e-l7 e2e-l3 e2e-l8 e2e-l9 e2e-l10 e2e-foundation e2e-python foundation-check full-it poc-gateway

bootstrap:
	git config core.hooksPath scripts/hooks

paths-check:
	python3 tools/gen_runtime_paths.py --check

# IT 过滤必须带 -Dtest=：surefire 3.5.6 下单独 -Dgroups=it 会选中 0 例且仍 BUILD SUCCESS（假绿）
# 阶段 5 T-a08：L1 扩全链（后半＝体验套餐→默认空间会话→首轮对话→尾部消耗→Σ流水=余额）
e2e-l1:
	cd uwork-server && mvn -q test -Dtest=L1FirstHalfIT -Dgroups=it -Dsurefire.exclude.it=
	cd uwork-client/backend && uv run pytest tests/e2e/test_e2e_l1.py tests/e2e/test_e2e_l1b.py -q

# 阶段 5 验收门：L2 市场安装链（市场端点 IT＋内核装配：CAPABILITY_NOT_INSTALLED 负例/阶段扣减）。
# IT 过滤必须带 -Dtest=（同 e2e-l1 注释口径）
e2e-l2:
	cd uwork-server && mvn -q test -Dtest='CapabilityMarketIT,CapabilityAdminIT' -Dgroups=it -Dsurefire.exclude.it=
	cd uwork-client/backend && uv run pytest tests/capability/test_capability_assembly.py tests/installer/test_installer_core.py -q

# 阶段 5 验收门：L4 专家链（发布→同步→生效；人设不落盘磁盘扫描红验＋EXPERT_SYNC_FAILED 不降级）
e2e-l4:
	cd uwork-server && mvn -q test -Dtest='ExpertApiIT,ExpertAdminIT' -Dgroups=it -Dsurefire.exclude.it=
	cd uwork-client/backend && uv run pytest tests/expert/test_expert_sync.py -q

# 验收门：L6 旧能力导入整链退役不存在性（内核无旧路由/旧模块/旧来源枚举；正常导入链保持可用）
# 2026-12 基础设置轮：旧能力迁移导入已取消，正向门改为退役负例门，验收链不断档
e2e-l6:
	cd uwork-client/backend && uv run pytest tests/capability/test_legacy_retirement.py -q

# 阶段 5 验收门：L10 个人半边订阅生命周期（升级折算/无降级入口/past_due 重试→canceled/批次独立）
e2e-l10:
	cd uwork-server && mvn -q test -Dtest='PersonalSubscriptionIT,RenewalRetryIT,TrialConversionIT' -Dgroups=it -Dsurefire.exclude.it=

# 阶段 2 验收门：L5 云端层＋§5.11 自动化（Q-3 子集）＋REQ-BILLING-04 并发（形制对齐 e2e-l1）
# IT 过滤必须带 -Dtest=：surefire 3.5.6 下单独 -Dgroups=it 会选中 0 例且仍 BUILD SUCCESS（假绿）
e2e-l5:
	cd uwork-server && mvn -q test -Dtest='L5CloudIT,ConcurrencyIT,BillingAcceptanceIT' -Dgroups=it -Dsurefire.exclude.it=

# 阶段 3 验收门：L7 后端半边（Q-3 子集：发布→同源同值→新轮新 rate_version 不追溯＋重叠拦截＋upcoming）
# ＋平台运营权限负例（Q-10 三点清单）。IT 过滤必须带 -Dtest=（同上）
e2e-l7:
	cd uwork-server && mvn -q test -Dtest='L7PricingIT,AdminPermissionIT' -Dgroups=it -Dsurefire.exclude.it=

# 阶段 4 验收门：L3 邀请链（单个/CSV→一步注册加入→额度生效；US-ENT-02/03→US-CLI-04→US-ENT-08）。
# IT 过滤必须带 -Dtest=（同上）
e2e-l3:
	cd uwork-server && mvn -q test -Dtest='InvitationIT,InvitedRegisterIT,QuotaIT,MemberQuotaGuardIT' -Dgroups=it -Dsurefire.exclude.it=

# 阶段 4 验收门：L8 策略链（策略变更→三层拒绝〔网关403＋预检拒＋客户端置灰视图数据源〕＋更严格者胜＋在途快照/耗尽立即停）
e2e-l8:
	cd uwork-server && mvn -q test -Dtest='PolicyIT,L8PolicyChainIT' -Dgroups=it -Dsurefire.exclude.it=

# 阶段 4 验收门：L9 建团链（建团首购→席位即时→邀请→额度生效＋单归属负例与 payment_conflict 人工处置〔HAZARD-25〕＋催缴〔HAZARD-24〕）
e2e-l9:
	cd uwork-server && mvn -q test -Dtest='OrgProvisioningIT,FulfillmentIT,RenewalRetryIT,MonthlyReportIT' -Dgroups=it -Dsurefire.exclude.it=

# PoC 判据（§6.7；P-11）：显式路径运行不受 norecursedirs 排除影响；上游密钥经 env 注入
poc-gateway:
	cd uwork-client/backend && uv run --with pymysql pytest tests/poc -q --override-ini="norecursedirs="

# 跨端 Python E2E 全量门（tests/e2e/）：需 MySQL＋Maven＋Java，默认收集已排除（norecursedirs）。
# 显式路径运行不受 norecursedirs 影响（同 poc-gateway 口径）；单门见 e2e-l1/e2e-foundation。
e2e-python:
	cd uwork-client/backend && uv run pytest tests/e2e -q

# T14 底座真实链路复验门：官方执行链完整复验（复验-3）＋重启再读/停止轮不复活（复验-5）。
# 该门负责测试进程/临时数据根的启动回收与证据汇总，不增加产品调度平台
e2e-foundation:
	cd uwork-client/backend && uv run pytest tests/e2e/test_e2e_foundation.py -q

# 全量 IT 门（A-7 裁定 2026-11-23）：前置清空测试库（默认 uwork_cloud_it，白名单内）防跨类残留变量。
# -Dtest='*IT' 防单独 -Dgroups=it 0 选中假绿（surefire 3.5.6 既有教训）
full-it: cloud-db-reset
	cd uwork-server && mvn -q test -Dtest='*IT' -Dgroups=it -Dsurefire.exclude.it=

# T14 汇总门：默认门＋全量 IT＋LedgerIT 单跑＋L1/L5/L7＋e2e-foundation＋console 构建＋双冒烟。
# 各段串行、失败即停（make 语义）；全量 IT 经 full-it（含前置清库，A-7）
foundation-check: check
	$(MAKE) full-it
	cd uwork-server && mvn -q test -Dtest=LedgerIT -Dgroups=it -Dsurefire.exclude.it=
	$(MAKE) e2e-l1
	$(MAKE) e2e-l5
	$(MAKE) e2e-l7
	$(MAKE) e2e-foundation
	cd uwork-console && pnpm build
	cd uwork-client/frontend && pnpm smoke:kernel
	# 身份冒烟经 T03 驱动器：隔离库 uwork_e2e_foundation＋真实 server（18085）＋env 注入
	cd uwork-client/frontend && node --experimental-strip-types tests/identity-smoke.ts

client-retirement:
	node scripts/client-retirement-check.mjs

client-ui-audit:
	node scripts/dom-audit.js

# 运营端浏览器审计（T17）：显式凭证命令，不进默认 check（无凭证环境假红/假绿防护）。
# 前置：单独启动 uwork-console（pnpm dev，默认 5180）并由调用方提供 CONSOLE_OPS_TOKEN。
console-ui-audit:
	node scripts/console-dom-audit.js

guardrails: terms doc-links doc-boundary dep-direction kernel-budget kernel-test-map client-retirement log-policy

terms:
	python3 scripts/guardrails/terms.py

doc-links:
	python3 scripts/guardrails/doc-links.py

doc-boundary:
	python3 scripts/guardrails/doc-boundary.py

dep-direction:
	python3 scripts/guardrails/dep-direction.py

kernel-budget:
	python3 scripts/guardrails/kernel_budget.py

# 源文件含 3.12 语法，系统 python3 无法解析：须在内核环境运行
kernel-test-map:
	cd uwork-client/backend && uv run python ../../scripts/guardrails/kernel_test_map.py

# 日志零正文、生成点边界、安全边界与控制台无产静态门（GUARDRAIL-LOG-01，§12.9/§12.11）
log-policy:
	python3 scripts/guardrails/log_policy.py

kernel-test:
	cd uwork-client/backend && uv run pytest -q

kernel-lint:
	cd uwork-client/backend && uv run ruff check . && uv run mypy

# 客户端两门（Q-4）：类型＋组件测试；形制沿 console-check（vitest 基建对齐 uwork-console 先例）
client-check:
	cd uwork-client/frontend && pnpm typecheck && pnpm test

# console 三门（P-7）：类型＋组件测试；构建门在提交前以 pnpm build 复核（防产物入库）
console-check:
	cd uwork-console && pnpm typecheck && pnpm test

cloud-test:
	cd uwork-server && mvn -q test

# 云端库迁移与重建（Flyway 迁移链为唯一结构真源，软件设计 §2.7.1；底层走 scripts/dev/mysql.sh 的白名单校验）。
# CLOUD_DB 默认测试库 uwork_cloud_it；dev 库禁止普通 reset，只允许专用商业化域重置：
#   UWORK_DEV_DB_CONFIRM=uwork UWORK_COMMERCIAL_RESET_CONFIRM=uwork \
#     make cloud-commercial-reset CLOUD_DB=uwork
# 存量库首次切换到 Flyway（无 flyway_schema_history）须先重建，否则迁移被拒（不开 baseline）。
CLOUD_DB ?= uwork_cloud_it
export CLOUD_DB

cloud-migrate:
	scripts/dev/mysql.sh schema "$$CLOUD_DB"

cloud-db-reset:
	scripts/dev/mysql.sh reset "$$CLOUD_DB"

cloud-commercial-reset:
	@test "$${UWORK_COMMERCIAL_RESET_CONFIRM:-}" = "$$CLOUD_DB" || { echo "须由调用者设置 UWORK_COMMERCIAL_RESET_CONFIRM=$$CLOUD_DB"; exit 2; }
	UWORK_COMMERCIAL_RESET_CONFIRM="$$CLOUD_DB" scripts/dev/mysql.sh commercial-reset "$$CLOUD_DB"

check: guardrails paths-check kernel-test kernel-lint client-check console-check cloud-test
