#!/usr/bin/env bash
# dev 播种：将指定账号提为 operator 并写 actor_type='system' 审计（§7.10 P-1 bootstrap 位；
# 经 pymysql 直连本机 MySQL 3306，凭据沿用仓库约定 uwork/uwork）。
# 用法: operator.sh promote <email>
set -euo pipefail

DB=${UWORK_DB:-uwork_cloud}

python3 - "$1" "$DB" <<'PY'
import sys

import pymysql

email = sys.argv[1].strip().lower()
db = sys.argv[2]
if not email:
    print("用法: operator.sh promote <email>", file=sys.stderr)
    sys.exit(2)

conn = pymysql.connect(host="127.0.0.1", port=3306, user="uwork", password="uwork", database=db)
try:
    with conn.cursor() as cur:
        cur.execute(
            "SELECT COUNT(*) FROM business_account WHERE primary_email = %s", (email,))
        if cur.fetchone()[0] == 0:
            print(f"账号不存在（先完成邮箱注册）：{email}", file=sys.stderr)
            sys.exit(1)
        cur.execute(
            "UPDATE business_account SET platform_role = 'operator'"
            " WHERE primary_email = %s", (email,))
        cur.execute(
            "INSERT INTO system_audit_event"
            " (id, actor_type, actor_id, action, subject_type, subject_id, outcome, metadata)"
            " SELECT UPPER(SUBSTRING(MD5(CONCAT(%s, NOW(6))), 1, 12)), 'system', 'bootstrap',"
            " 'operator.bootstrap', 'account', id, 'success',"
            " JSON_OBJECT('platform_role', 'operator')"
            " FROM business_account WHERE primary_email = %s", (email, email))
    conn.commit()
finally:
    conn.close()
print(f"已将 {email} 提为 operator（bootstrap 审计已写）")
PY
