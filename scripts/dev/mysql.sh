#!/usr/bin/env bash
# 本机 MySQL 测试库管理（T01；替代已删除的容器版 mysql.sh）。
# 白名单：uwork_cloud_it、uwork_e2e_*、uwork_poc_*（PoC 窗口库全窗保留，仅可创建）。
# 禁止操作 agentcore/uwork_cloud 及一切非测试库名。
set -euo pipefail

cd "$(dirname "$0")/../.."

PY="uv run --project uwork-client/backend python"

usage() {
  cat <<'EOF'
用法：mysql.sh <命令> [参数]
  ensure <库名>   创建测试库（已存在则不动）
  reset  <库名>   重建测试库并整脚本建 schema（拒绝 uwork_poc_*）
  schema <库名>   对已存在测试库执行 cloud_schema.sql
  list            列出本机 MySQL 中的测试库
连接参数：UWORK_TEST_MYSQL_HOST/PORT/USER/PASSWORD（默认 127.0.0.1:3306 uwork/uwork）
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
    print(f"已确保测试库存在：{name}")
elif action == "reset":
    cloud_stack.reset_database(name)
    print(f"已重建测试库并执行 schema：{name}")
else:
    cloud_stack.run_schema(name)
    print(f"已对 {name} 执行 cloud_schema.sql")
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
