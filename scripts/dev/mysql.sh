#!/usr/bin/env bash
# 本机 MySQL 库管理（T01；替代已删除的容器版 mysql.sh）。
# 结构一律经云端 Flyway 迁移链建立（软件设计 §2.7.1，迁移目录为唯一真源）。
# 白名单：uwork_cloud_it、uwork_e2e_*（可建可重置）、uwork_poc_*（PoC 窗口库全窗保留，仅可创建）。
# dev 库 uwork 禁止普通 reset；仅 cloud-commercial-reset 双要素确认通道可达。
# 禁止操作 agentcore 及一切非白名单库名。
set -euo pipefail

cd "$(dirname "$0")/../.."

PY="uv run --project uwork-client/backend python"

usage() {
  cat <<'EOF'
用法：mysql.sh <命令> [参数]
  ensure <库名>   创建库（已存在则不动）
  reset  <库名>   清空库内全部表并重放 Flyway 迁移链（拒绝 dev 与 uwork_poc_*）
  schema <库名>   对已存在库重放 Flyway 迁移链（幂等：已应用迁移的校验和须一致）
  commercial-reset <库名>
                  显式清空商业化域并重建（确认值须与库名一致，拒绝 uwork_poc_*）
  list            列出本机 MySQL 中的测试库
连接参数：UWORK_TEST_MYSQL_HOST/PORT/USER/PASSWORD（默认 127.0.0.1:3306 uwork/uwork）
dev 库 uwork：普通 reset 一律拒绝；仅专用商业化域重置可显式确认，例如
  UWORK_DEV_DB_CONFIRM=uwork UWORK_COMMERCIAL_RESET_CONFIRM=uwork \
    make cloud-commercial-reset CLOUD_DB=uwork
商业化域重置还须由调用者设置 UWORK_COMMERCIAL_RESET_CONFIRM=<库名>，例如
  UWORK_COMMERCIAL_RESET_CONFIRM=uwork_e2e_commercial_reset make cloud-commercial-reset CLOUD_DB=uwork_e2e_commercial_reset
V22（遗留默认思考档改写为 NULL，破坏性数据操作）默认拒绝：schema / commercial-reset 遇遗留值且未授权时
在任何数据改写前失败；显式授权须另设 UWORK_MODEL_LEVEL_RESET_CONFIRM=<库名>。V24（清空存量价格并退役
旧价格表/死表，破坏性数据与结构操作）同样默认拒绝，显式授权须另设 UWORK_PRICE_LEGACY_RESET_CONFIRM=<库名>。
V25（移除忙闲时段 holiday_as_idle 列，表内有行时）须另设 UWORK_PRICE_TIME_BAND_HOLIDAY_DROP_CONFIRM=<库名>；
V26（清理运行态旧格式定价快照）须另设 UWORK_LEGACY_SNAPSHOT_CLEANUP_CONFIRM=<库名>。
前次因守卫失败留下失败迁移记录时，重试需加 UWORK_FLYWAY_REPAIR=1 先 repair 再 migrate（reset 为空库重建，
无需授权与 repair）。
EOF
}

case "${1:-}" in
  ensure|reset|schema|commercial-reset)
    [ $# -eq 2 ] || { usage >&2; exit 2; }
    exec $PY - "$1" "$2" <<'PYEOF'
import os
import sys

sys.path.insert(0, "uwork-client/backend")
from tests.support import cloud_stack

action, name = sys.argv[1], sys.argv[2]
if action == "ensure":
    cloud_stack.ensure_database(name)
    print(f"已确保库存在：{name}")
elif action == "reset":
    cloud_stack.reset_database(name)
    print(f"已清空并重放 Flyway 迁移链：{name}")
elif action == "commercial-reset":
    if name.startswith("uwork_poc_"):
        raise ValueError(f"PoC 窗口库 {name!r} 全窗保留，不允许商业化域重置")
    if os.environ.get("UWORK_COMMERCIAL_RESET_CONFIRM") != name:
        raise ValueError(
            f"商业化域重置须显式确认：UWORK_COMMERCIAL_RESET_CONFIRM={name}"
        )
    cloud_stack.run_schema(
        name,
        commercial_reset_authorized=True,
        repair_failed=True,
        model_level_reset_authorized=os.environ.get("UWORK_MODEL_LEVEL_RESET_CONFIRM") == name,
        price_legacy_reset_authorized=os.environ.get("UWORK_PRICE_LEGACY_RESET_CONFIRM") == name,
        price_time_band_holiday_drop_authorized=os.environ.get("UWORK_PRICE_TIME_BAND_HOLIDAY_DROP_CONFIRM") == name,
        legacy_pricing_snapshot_cleanup_authorized=(
            os.environ.get("UWORK_LEGACY_SNAPSHOT_CLEANUP_CONFIRM") == name
        ),
        per_ktok_pricing_snapshot_cleanup_authorized=(
            os.environ.get("UWORK_PER_KTOK_SNAPSHOT_CLEANUP_CONFIRM") == name
        ),
        concurrency_limit_drop_authorized=(
            os.environ.get("UWORK_CONCURRENCY_LIMIT_DROP_CONFIRM") == name
        ),
    )
    print(f"已显式重置商业化域并重放 Flyway 迁移链：{name}")
else:
    try:
        cloud_stack.run_schema(
            name,
            repair_failed=os.environ.get("UWORK_FLYWAY_REPAIR") == "1",
            model_level_reset_authorized=os.environ.get("UWORK_MODEL_LEVEL_RESET_CONFIRM") == name,
            price_legacy_reset_authorized=os.environ.get("UWORK_PRICE_LEGACY_RESET_CONFIRM") == name,
            price_time_band_holiday_drop_authorized=(
                os.environ.get("UWORK_PRICE_TIME_BAND_HOLIDAY_DROP_CONFIRM") == name
            ),
            legacy_pricing_snapshot_cleanup_authorized=(
                os.environ.get("UWORK_LEGACY_SNAPSHOT_CLEANUP_CONFIRM") == name
            ),
            per_ktok_pricing_snapshot_cleanup_authorized=(
                os.environ.get("UWORK_PER_KTOK_SNAPSHOT_CLEANUP_CONFIRM") == name
            ),
            concurrency_limit_drop_authorized=(
                os.environ.get("UWORK_CONCURRENCY_LIMIT_DROP_CONFIRM") == name
            ),
        )
    except RuntimeError as exc:
        print(
            "提示：若被 V22/V24/V25/V26 守卫拒绝，须分别另行设置 "
            "UWORK_MODEL_LEVEL_RESET_CONFIRM / UWORK_PRICE_LEGACY_RESET_CONFIRM / "
            "UWORK_PRICE_TIME_BAND_HOLIDAY_DROP_CONFIRM / UWORK_LEGACY_SNAPSHOT_CLEANUP_CONFIRM / UWORK_CONCURRENCY_LIMIT_DROP_CONFIRM"
            "=<库名> 显式授权；若前次失败留下失败迁移记录，"
            "重试时同时设置 UWORK_FLYWAY_REPAIR=1 先 repair。原始错误：",
            file=sys.stderr,
        )
        print(exc, file=sys.stderr)
        raise SystemExit(1)
    print(f"已对 {name} 重放 Flyway 迁移链")
PYEOF
    ;;
  list)
    exec $PY - <<'PYEOF'
import sys

sys.path.insert(0, "uwork-client/backend")
from tests.support import cloud_stack

with cloud_stack._connect() as conn:
    with conn.cursor() as cur:
        cur.execute("SHOW DATABASES")
        names = [r[0] for r in cur.fetchall()]
test_dbs = [
    n for n in names
    if n == "uwork_cloud_it" or n.startswith(("uwork_e2e_", "uwork_poc_"))
]
print("\n".join(test_dbs) if test_dbs else "（无测试库）")
PYEOF
    ;;
  *)
    usage >&2
    exit 2
    ;;
esac
