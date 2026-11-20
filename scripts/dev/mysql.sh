#!/usr/bin/env bash
# 开发 MySQL 容器管理（阶段 1 Task 1；容器参数依据 docs/plans/phase-1-data-identity-2026-11.md）
# 用法：mysql.sh up | down | clean
set -euo pipefail

CONTAINER=uwork-dev-mysql
PORT=13306

up() {
  if docker ps --format '{{.Names}}' | grep -qx "$CONTAINER"; then
    echo "容器 $CONTAINER 已在运行"
  else
    docker run -d --name "$CONTAINER" \
      -p "$PORT:3306" \
      -e MYSQL_ROOT_PASSWORD=uwork \
      -e MYSQL_DATABASE=uwork_cloud \
      -e MYSQL_USER=uwork \
      -e MYSQL_PASSWORD=uwork \
      mysql:8 \
      --character-set-server=utf8mb4 \
      --collation-server=utf8mb4_0900_ai_ci \
      --default-time-zone=+00:00
  fi
  echo "等待 MySQL 就绪…"
  local deadline=$((SECONDS + 120))
  until docker exec "$CONTAINER" mysqladmin ping -h localhost -uuwork -puwork --silent 2>/dev/null; do
    if (( SECONDS > deadline )); then
      echo "MySQL 120s 内未就绪" >&2
      exit 1
    fi
    sleep 2
  done
  echo "MySQL 就绪。连接串：jdbc:mysql://127.0.0.1:$PORT/uwork_cloud（用户 uwork/uwork）"

  local script_dir table_count
  script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  table_count=$(docker exec "$CONTAINER" mysql -uuwork -puwork -N -e \
    "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='uwork_cloud'" 2>/dev/null || echo 0)
  if [ "${table_count:-0}" -eq 0 ]; then
    # 用 root 装载：mysql:8 默认开 binlog，非 SUPER 用户建触发器被拒（2026-11-20 重建容器实测）
    docker exec -i "$CONTAINER" mysql -uroot -puwork uwork_cloud \
      < "$script_dir/../../uwork-server/src/main/resources/db/cloud_schema.sql"
    echo "已初始化 uwork_cloud schema（45 表）"
  fi
}

clean() {
  docker rm -f "$CONTAINER" 2>/dev/null || true
  echo "容器 $CONTAINER 已销毁"
}

case "${1:-up}" in
  up) up ;;
  down|clean) clean ;;
  *) echo "用法：$0 up|down" >&2; exit 2 ;;
esac
