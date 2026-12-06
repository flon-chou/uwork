"""测试路径锚点（tests/ 按域归位后，各测试不再各自 parents[N] 推算层级）。"""

from __future__ import annotations

from pathlib import Path

BACKEND = Path(__file__).resolve().parents[2]  # uwork-client/backend
CLIENT = BACKEND.parent  # uwork-client
REPO = CLIENT.parent  # 仓库根
