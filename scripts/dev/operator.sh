#!/usr/bin/env bash
# dev 播种：将指定账号提为 operator 并写 actor_type='system' 审计（§7.10 P-1 bootstrap 位；
# 形制对齐 scripts/dev/mysql.sh——连接 dev 容器 uwork-dev-mysql）。
# 用法: operator.sh promote <email>
set -euo pipefail

CONTAINER=uwork-dev-mysql
DB=${UWORK_DB:-uwork_cloud}

promote() {
  local email
  email="$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')"
  if [ -z "$email" ]; then
    echo "用法: $0 promote <email>" >&2
    exit 2
  fi
  local found
  found=$(docker exec "$CONTAINER" mysql -uuwork -puwork -N -e \
    "SELECT COUNT(*) FROM $DB.business_account WHERE primary_email='$email'" 2>/dev/null)
  if [ "${found:-0}" -eq 0 ]; then
    echo "账号不存在（先完成邮箱注册）：$email" >&2
    exit 1
  fi
  docker exec "$CONTAINER" mysql -uuwork -puwork "$DB" -e "
    UPDATE business_account SET platform_role='operator' WHERE primary_email='$email';
    INSERT INTO system_audit_event (id, actor_type, actor_id, action, subject_type, subject_id, outcome, metadata)
    SELECT UPPER(SUBSTRING(MD5(CONCAT('$email', NOW(6))), 1, 12)), 'system', 'bootstrap',
           'operator.bootstrap', 'account', id, 'success',
           JSON_OBJECT('platform_role', 'operator')
    FROM business_account WHERE primary_email='$email';"
  echo "已将 $email 提为 operator（bootstrap 审计已写）"
}

case "${1:-promote}" in
  promote) promote "${2:-}" ;;
  *) echo "用法: $0 promote <email>" >&2; exit 2 ;;
esac
