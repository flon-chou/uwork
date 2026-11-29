#!/usr/bin/env bash
# T-d09（US-CLI-51）冷启动计时：本机实测口径——进程起点→首帧可显示（--cold-start-bench
# 在 ready-to-show 点输出 COLD_START_MS，T16 起）。跑 3 次取各次值与中位数，最大值 >3000ms
# 判门禁失败退出 1；真机分布（Windows 双端等）按 Q-6 记阻断。
# 用法：cd uwork-client/frontend && ./scripts/cold-start.sh（需先 pnpm install 与 electron 二进制就位）

set -euo pipefail
cd "$(dirname "$0")/.."

pnpm exec electron-vite build >/dev/null

runs=()
for i in 1 2 3; do
  line=$(pnpm exec electron out/main/index.js --cold-start-bench 2>/dev/null | grep "COLD_START_MS=" | tail -1)
  ms="${line#COLD_START_MS=}"
  runs+=("$ms")
  echo "run$i: ${ms}ms"
done

printf '%s\n' "${runs[@]}" | sort -n | awk 'NR==2 {printf "median: %dms\n", $1}'

# 门禁（T16）：三次最大值 ≤3000ms，否则失败退出；不改阈值掩盖环境噪音
max_ms=0
for ms in "${runs[@]}"; do
  if (( ms > max_ms )); then max_ms=$ms; fi
done
if (( max_ms > 3000 )); then
  echo "cold-start gate failed: max=${max_ms}ms > 3000ms" >&2
  exit 1
fi
echo "cold-start gate passed: max=${max_ms}ms ≤ 3000ms"
