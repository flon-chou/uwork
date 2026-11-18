.PHONY: bootstrap guardrails terms doc-links dep-direction kernel-test kernel-lint client-check cloud-test check dev-mysql dev-mysql-clean

bootstrap:
	git config core.hooksPath scripts/hooks

dev-mysql:
	bash scripts/dev/mysql.sh up

dev-mysql-clean:
	bash scripts/dev/mysql.sh clean

guardrails: terms doc-links dep-direction

terms:
	python3 scripts/guardrails/terms.py

doc-links:
	python3 scripts/guardrails/doc-links.py

dep-direction:
	python3 scripts/guardrails/dep-direction.py

kernel-test:
	cd client/backend && uv run pytest -q

kernel-lint:
	cd client/backend && uv run ruff check . && uv run mypy

client-check:
	cd client/frontend && pnpm typecheck

cloud-test:
	cd server && mvn -q test

check: guardrails kernel-test kernel-lint client-check cloud-test
