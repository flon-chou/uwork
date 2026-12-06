"""权限档内部放行密钥（2026-12-01 聊天整改轮；software-design §8.5 L4）。

进程内单例随机密钥：官方 ``PATCH /sessions/`` 携 ``permission_mode=bypass``
仅当请求头带本密钥才放行（签发方只有内核自有
``PATCH /v1/chat/{session_id}/permission-mode`` 路由，经 ``OfficialClient``
同进程 ASGI 调用时附加）。外部 HTTP 入口拿不到进程内存值，伪造不可行；
``/schedule`` 无人值守入口任何情况下不放行（``space_policy`` 过滤器强校验，
与密钥无关）。
"""

from __future__ import annotations

import secrets

MODE_INTERNAL_HEADER = "x-uwork-mode-internal"

# 进程内单例：每次内核进程启动重新生成，仅同进程调用方可见。
INTERNAL_MODE_KEY = secrets.token_hex(32)
