import os

import pytest
from pymysql.err import MySQLError

from tests.support import cloud_stack
from tests.support.cloud_stack import mysql_exec, mysql_query, reset_database, run_schema


def test_reset_database_rejects_dev_before_any_table_or_data_change(monkeypatch):
    calls = []

    def forbidden(*args):
        calls.append(args)
        raise AssertionError("dev 库在专用重置守卫前不得连接或改表")

    monkeypatch.setattr(cloud_stack, "ensure_database", forbidden)
    monkeypatch.setattr(cloud_stack, "_connect", forbidden)

    for confirmed in (False, True):
        if confirmed:
            monkeypatch.setenv("UWORK_DEV_DB_CONFIRM", "uwork")
        else:
            monkeypatch.delenv("UWORK_DEV_DB_CONFIRM", raising=False)
        with pytest.raises(ValueError, match="cloud-commercial-reset"):
            cloud_stack.reset_database("uwork")

    assert calls == []


def seed_identity_and_commercial_rows(name: str) -> None:
    mysql_exec(
        name,
        "INSERT INTO business_account"
        " (id, primary_email, email_verified_at, display_name, status)"
        " VALUES (%s, %s, NOW(6), %s, 'active')",
        ("acctrst00001", "commercial-reset@example.com", "商业化重置测试"),
    )
    mysql_exec(
        name,
        "INSERT INTO business_organization (id, name, owner_account_id, status)"
        " VALUES (%s, %s, %s, 'active')",
        ("orgrst000001", "商业化重置测试组织", "acctrst00001"),
    )
    mysql_exec(
        name,
        "INSERT INTO business_organization_policy"
        " (organization_id, allowed_model_ids, max_concurrent_runs)"
        " VALUES (%s, JSON_ARRAY('legacy-model'), 3)",
        ("orgrst000001",),
    )
    mysql_exec(
        name,
        "INSERT INTO business_membership"
        " (id, organization_id, account_id, role, status, joined_at)"
        " VALUES (%s, %s, %s, 'owner', 'active', NOW(6))",
        ("mbrrst000001", "orgrst000001", "acctrst00001"),
    )
    mysql_exec(
        name,
        "INSERT INTO business_organization_member_quota"
        " (id, organization_id, account_id, period, quota_credits, used_credits)"
        " VALUES (%s, %s, %s, '2026-11', 100, 25)",
        ("qotrst000001", "orgrst000001", "acctrst00001"),
    )
    mysql_exec(
        name,
        "INSERT INTO business_plan (id, code, audience, status)"
        " VALUES (%s, %s, 'personal', 'published')",
        ("plnrst000001", "legacy-plan"),
    )
    mysql_exec(
        name,
        "INSERT INTO business_plan_version"
        " (id, plan_id, version, price, currency, billing_cycle, credits_included, status)"
        " VALUES (%s, %s, 1, 29.90, 'CNY', 'monthly', 1000, 'published')",
        ("pvrst000001", "plnrst000001"),
    )
    mysql_exec(
        name,
        "INSERT INTO business_plan_version_limit (id, plan_version_id, limit_key, limit_value)"
        " VALUES (%s, %s, 'concurrency', 2)",
        ("lmtrst000001", "pvrst000001"),
    )
    mysql_exec(
        name,
        "INSERT INTO business_subscription"
        " (id, owner_type, owner_id, plan_version_id, status)"
        " VALUES (%s, 'account', %s, %s, 'active')",
        ("subrst000001", "acctrst00001", "pvrst000001"),
    )
    mysql_exec(
        name,
        "INSERT INTO business_credit_lot"
        " (id, owner_type, owner_id, source, amount, remaining, rate_snapshot)"
        " VALUES (%s, 'account', %s, 'purchase', 1000, 1000, JSON_OBJECT())",
        ("lotrst000001", "acctrst00001"),
    )
    mysql_exec(
        name,
        "INSERT INTO business_model_channel"
        " (id, name, provider, base_url, api_key_cipher, retry_policy, param_mapping,"
        " model_catalog, status)"
        " VALUES (%s, %s, 'deepseek', 'https://example.invalid/v1', X'00', JSON_OBJECT(),"
        " JSON_OBJECT(), JSON_ARRAY('legacy-model'), 'active')",
        ("chnrst000001", "旧渠道"),
    )
    mysql_exec(
        name,
        "INSERT INTO business_model_overlay"
        " (model_id, is_available, default_level, default_window_ratio, level_map)"
        " VALUES ('legacy-model', 1, 'medium', 0.50, JSON_OBJECT())",
    )
    mysql_exec(
        name,
        "INSERT INTO business_order"
        " (id, owner_type, owner_id, plan_version_id, out_trade_no, amount, currency,"
        " status, business_key, purchase_context)"
        " VALUES (%s, 'account', %s, %s, %s, 29.90, 'CNY', 'created', %s, JSON_OBJECT())",
        (
            "ordrst000001",
            "acctrst00001",
            "pvrst000001",
            "reset-order-0001",
            "commercial-reset-order-0001",
        ),
    )
    mysql_exec(
        name,
        "INSERT INTO business_credit_ledger_entry"
        " (owner_type, owner_id, entry_type, delta, balance_after, ref_type, ref_id,"
        " rate_version, idempotency_key)"
        " VALUES ('account', %s, 'grant', 1000, 1000, 'seed', %s, 1, %s)",
        ("acctrst00001", "reset-ledger-0001", "commercial-reset-ledger-0001"),
    )


def test_v5_requires_explicit_authorization():
    name = os.environ.get("CLOUD_DB", "uwork_e2e_commercial_reset")
    reset_database(name, target="4")
    seed_identity_and_commercial_rows(name)

    with pytest.raises(RuntimeError, match="commercial_reset_authorized"):
        run_schema(name, commercial_reset_authorized=False, model_level_reset_authorized=False)

    assert mysql_query(name, "SELECT COUNT(*) FROM business_order") == 1
    assert mysql_query(name, "SELECT COUNT(*) FROM business_credit_ledger_entry") == 1
    assert mysql_query(name, "SELECT COUNT(*) FROM business_plan_version") == 1
    assert mysql_query(
        name,
        "SELECT COUNT(*) FROM business_account WHERE primary_email = %s",
        ("commercial-reset@example.com",),
    ) == 1
    assert mysql_query(
        name,
        "SELECT COUNT(*) FROM flyway_schema_history WHERE version = '5' AND success = FALSE",
    ) == 1

    run_schema(
        name, commercial_reset_authorized=True, repair_failed=True,
        model_level_reset_authorized=False,
    )

    for table in (
        "business_order",
        "business_subscription",
        "business_credit_lot",
        "business_credit_ledger_entry",
        "business_plan",
        "business_model_channel",
        "business_model_overlay",
    ):
        assert mysql_query(name, f"SELECT COUNT(*) FROM {table}") == 0
    assert mysql_query(
        name,
        "SELECT COUNT(*) FROM information_schema.tables"
        " WHERE table_schema = DATABASE() AND table_name IN"
        " ('business_plan_version', 'business_plan_version_limit')",
    ) == 0
    assert mysql_query(
        name,
        "SELECT COUNT(*) FROM information_schema.tables"
        " WHERE table_schema = DATABASE() AND table_name = 'business_plan_snapshot'",
    ) == 1
    for table in ("business_order", "business_subscription", "business_credit_lot"):
        assert mysql_query(
            name,
            "SELECT COUNT(*) FROM information_schema.columns"
            " WHERE table_schema = DATABASE() AND table_name = %s"
            " AND column_name = 'plan_snapshot_id'",
            (table,),
        ) == 1
        assert mysql_query(
            name,
            "SELECT COUNT(*) FROM information_schema.columns"
            " WHERE table_schema = DATABASE() AND table_name = %s"
            " AND column_name = 'plan_version_id'",
            (table,),
        ) == 0
    migration_dir = (
        cloud_stack.REPO / "uwork-server/src/main/resources/db/migration"
    )
    expected_versions = ",".join(
        sorted(
            (path.name.split("__", 1)[0][1:] for path in migration_dir.glob("V*__*.sql")),
            key=int,
        )
    )
    assert mysql_query(
        name,
        "SELECT GROUP_CONCAT(version ORDER BY installed_rank SEPARATOR ',')"
        " FROM flyway_schema_history WHERE success = TRUE",
    ) == expected_versions
    assert mysql_query(
        name,
        "SELECT COUNT(*) FROM business_account WHERE primary_email = %s",
        ("commercial-reset@example.com",),
    ) == 1
    assert mysql_query(name, "SELECT COUNT(*) FROM business_organization") == 1
    assert mysql_query(name, "SELECT COUNT(*) FROM business_membership") == 1
    assert mysql_query(
        name,
        "SELECT allowed_model_ids IS NULL FROM business_organization_policy"
        " WHERE organization_id = %s",
        ("orgrst000001",),
    ) == 1
    assert mysql_query(
        name,
        "SELECT max_concurrent_runs FROM business_organization_policy"
        " WHERE organization_id = %s",
        ("orgrst000001",),
    ) == 3
    assert mysql_query(
        name,
        "SELECT used_credits FROM business_organization_member_quota WHERE id = %s",
        ("qotrst000001",),
    ) == 0
    assert mysql_query(
        name,
        "SELECT COUNT(*) FROM system_audit_event WHERE action = 'operator.bootstrap'",
    ) == 1
    assert mysql_query(
        name,
        "SELECT COUNT(*) FROM system_audit_event WHERE action = 'commercial.domain.reset'",
    ) == 1
    assert mysql_query(
        name,
        "SELECT COUNT(*) FROM information_schema.triggers WHERE trigger_schema = DATABASE()",
    ) == 4

    mysql_exec(
        name,
        "INSERT INTO business_credit_ledger_entry"
        " (owner_type, owner_id, entry_type, delta, balance_after, ref_type, ref_id,"
        " rate_version, idempotency_key)"
        " VALUES ('account', %s, 'grant', 1, 1, 'test', %s, 1, %s)",
        ("acctrst00001", "trigger-ledger", "trigger-ledger-key"),
    )
    ledger_id = mysql_query(
        name,
        "SELECT id FROM business_credit_ledger_entry WHERE idempotency_key = %s",
        ("trigger-ledger-key",),
    )
    with pytest.raises(MySQLError, match="append-only"):
        mysql_exec(
            name,
            "UPDATE business_credit_ledger_entry SET delta = 2 WHERE id = %s",
            (ledger_id,),
        )
    with pytest.raises(MySQLError, match="append-only"):
        mysql_exec(
            name,
            "DELETE FROM business_credit_ledger_entry WHERE id = %s",
            (ledger_id,),
        )

    mysql_exec(
        name,
        "INSERT INTO business_plan_snapshot"
        " (id, plan_id, code, config_version, name, audience, price, currency, billing_cycle,"
        " credits_included, bonus_credits, validity_days, seat_count)"
        " VALUES (%s, %s, %s, 1, %s, 'personal', 29.90, 'CNY', 'monthly', 1000, 0, 365, NULL)",
        ("snprst000001", "plnrst000001", "snapshot-plan-code", "快照套餐"),
    )
    with pytest.raises(MySQLError, match="immutable"):
        mysql_exec(
            name,
            "UPDATE business_plan_snapshot SET name = '篡改' WHERE id = %s",
            ("snprst000001",),
        )
    with pytest.raises(MySQLError, match="immutable"):
        mysql_exec(
            name,
            "DELETE FROM business_plan_snapshot WHERE id = %s",
            ("snprst000001",),
        )

    mysql_exec(
        name,
        "INSERT INTO business_plan"
        " (id, code, name, audience, status, price, currency, billing_cycle,"
        " credits_included, bonus_credits, validity_days, seat_count)"
        " VALUES (%s, %s, %s, 'trial', 'active', 0, 'CNY', 'one_time', 100, 0, 30, NULL)",
        ("plntrial0001", "trial-one", "体验套餐一"),
    )
    with pytest.raises(MySQLError, match="uq_plan_active_trial"):
        mysql_exec(
            name,
            "INSERT INTO business_plan"
            " (id, code, name, audience, status, price, currency, billing_cycle,"
            " credits_included, bonus_credits, validity_days, seat_count)"
            " VALUES (%s, %s, %s, 'trial', 'active', 0, 'CNY', 'one_time', 100, 0, 30, NULL)",
            ("plntrial0002", "trial-two", "体验套餐二"),
        )
