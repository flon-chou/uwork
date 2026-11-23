#!/usr/bin/env bash
# 本机 MySQL 库管理（T01；替代已删除的容器版 mysql.sh）。
# 结构一律经云端 Flyway 迁移链建立（软件设计 §2.7.1，迁移目录为唯一真源）。
# 白名单：uwork_cloud_it、uwork_e2e_*（可建可重置）、uwork_poc_*（PoC 窗口库全窗保留，仅可创建）。
# dev 库 uwork_cloud 仅经显式确认通道可达：UWORK_DEV_DB_CONFIRM=uwork_cloud（销毁性重建）。
# 禁止操作 agentcore 及一切非白名单库名。
set -euo pipefail

cd "$(dirname "$0")/../.."

PY="uv run --project uwork-client/backend python"

usage() {
  cat <<'EOF'
用法：mysql.sh <命令> [参数]
  ensure <库名>   创建库（已存在则不动）
  reset  <库名>   清空库内全部表并重放 Flyway 迁移链（拒绝 uwork_poc_*）
  schema <库名>   对已存在库重放 Flyway 迁移链（幂等：已应用迁移的校验和须一致）
  list            列出本机 MySQL 中的测试库
连接参数：UWORK_TEST_MYSQL_HOST/PORT/USER/PASSWORD（默认 127.0.0.1:3306 uwork/uwork）
dev 库 uwork_cloud：须另设 UWORK_DEV_DB_CONFIRM=uwork_cloud，例如
  UWORK_DEV_DB_CONFIRM=uwork_cloud make cloud-db-reset CLOUD_DB=uwork_cloud
EOF
}

case "${1:-}" in
  ensure|reset|schema)
    [ $# -eq 2 ] || { usage >&2; exit 2; }
    exec $PY - "$1" "$2" <<'PYEOF'
import sys

sys.path.insert(0, "uwork-client/backend/tests")
import cloud_stack

action, name = sys.argv[1], sys.argv[2]
if action == "ensure":
    cloud_stack.ensure_database(name)
    print(f"已确保库存在：{name}")
elif action == "reset":
    cloud_stack.reset_database(name)
    print(f"已清空并重放 Flyway 迁移链：{name}")
else:
    cloud_stack.run_schema(name)
    print(f"已对 {name} 重放 Flyway 迁移链")
PYEOF
    ;;
  list)
    exec $PY - <<'PYEOF'
import sys

sys.path.insert(0, "uwork-client/backend/tests")
import cloud_stack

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
