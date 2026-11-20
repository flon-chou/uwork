.PHONY: bootstrap guardrails terms doc-links dep-direction kernel-test kernel-lint client-check console-check cloud-test check dev-mysql dev-mysql-clean paths-check e2e-l1 e2e-l5 e2e-l7 poc-gateway

bootstrap:
	git config core.hooksPath scripts/hooks

dev-mysql:
	bash scripts/dev/mysql.sh up

dev-mysql-clean:
	bash scripts/dev/mysql.sh clean

paths-check:
	python3 tools/gen_runtime_paths.py --check

# IT 过滤必须带 -Dtest=：surefire 3.5.6 下单独 -Dgroups=it 会选中 0 例且仍 BUILD SUCCESS（假绿）
e2e-l1:
	bash scripts/dev/mysql.sh up
	cd uwork-server && mvn -q test -Dtest=L1FirstHalfIT -Dgroups=it -Dsurefire.exclude.it=
	cd uwork-client/backend && uv run pytest tests/test_e2e_l1.py -q

# 阶段 2 验收门：L5 云端层＋§5.11 自动化（Q-3 子集）＋REQ-BILLING-04 并发（形制对齐 e2e-l1）
# IT 过滤必须带 -Dtest=：surefire 3.5.6 下单独 -Dgroups=it 会选中 0 例且仍 BUILD SUCCESS（假绿）
e2e-l5:
	bash scripts/dev/mysql.sh up
	cd uwork-server && mvn -q test -Dtest='L5CloudIT,ConcurrencyIT,BillingAcceptanceIT' -Dgroups=it -Dsurefire.exclude.it=

# 阶段 3 验收门：L7 后端半边（Q-3 子集：发布→同源同值→新轮新 rate_version 不追溯＋重叠拦截＋upcoming）
# ＋平台运营权限负例（Q-10 三点清单）。IT 过滤必须带 -Dtest=（同上）
e2e-l7:
	bash scripts/dev/mysql.sh up
	cd uwork-server && mvn -q test -Dtest='L7PricingIT,AdminPermissionIT' -Dgroups=it -Dsurefire.exclude.it=

# PoC 判据（§6.7；P-11）：显式路径运行不受 norecursedirs 排除影响；上游密钥经 env 注入
poc-gateway:
	bash scripts/dev/mysql.sh up
	cd uwork-client/backend && uv run pytest tests/poc -q --override-ini="norecursedirs="

guardrails: terms doc-links dep-direction

terms:
	python3 scripts/guardrails/terms.py

doc-links:
	python3 scripts/guardrails/doc-links.py

dep-direction:
	python3 scripts/guardrails/dep-direction.py

kernel-test:
	cd uwork-client/backend && uv run pytest -q

kernel-lint:
	cd uwork-client/backend && uv run ruff check . && uv run mypy

client-check:
	cd uwork-client/frontend && pnpm typecheck

# console 三门（P-7）：类型＋组件测试；构建门在提交前以 pnpm build 复核（防产物入库）
console-check:
	cd uwork-console && pnpm typecheck && pnpm test

cloud-test:
	cd uwork-server && mvn -q test

check: guardrails paths-check kernel-test kernel-lint client-check console-check cloud-test
