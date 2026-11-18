.PHONY: bootstrap guardrails terms doc-links dep-direction kernel-test kernel-lint client-check cloud-test check

bootstrap:
	git config core.hooksPath scripts/hooks

guardrails: terms doc-links dep-direction

terms:
	python3 scripts/guardrails/terms.py

doc-links:
	python3 scripts/guardrails/doc-links.py

dep-direction:
	python3 scripts/guardrails/dep-direction.py

kernel-test:
	cd kernel && uv run pytest -q

kernel-lint:
	cd kernel && uv run ruff check . && uv run mypy

client-check:
	cd client && pnpm typecheck

cloud-test:
	cd cloud && mvn -q test

check: guardrails kernel-test kernel-lint client-check cloud-test
