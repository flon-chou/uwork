"""跨端 E2E 前置栈快速失败（tests/e2e/）。

E2E 需真实云端栈（MySQL＋Maven＋JDK）。前置缺失时默认行为是逐用例等超时
（单次 mvn 启动＋healthz 轮询上限 150s），整目录可达数分钟；此处会话级先探一次，
2 秒内给出明确结论再退出。
"""

from __future__ import annotations

import shutil
import socket

import pytest

from tests.support.cloud_stack import REPO, _mysql_params
from tests.support.mail_inbox import SmtpInbox


@pytest.fixture(scope="session")
def mail_inbox():
    inbox = SmtpInbox()
    yield inbox
    inbox.close()


def _mysql_reachable(host: str, port: int, timeout: float = 2.0) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


@pytest.fixture(scope="session", autouse=True)
def _require_external_stack() -> None:
    params = _mysql_params()
    if not _mysql_reachable(params["host"], params["port"]):
        pytest.exit(
            "跨端 E2E 前置缺失：MySQL 不可达"
            f"（{params['host']}:{params['port']}，可用 UWORK_TEST_MYSQL_* 覆盖）；"
            "本目录默认不收集，先起栈再跑 make e2e-python",
            returncode=3,
        )
    missing = [tool for tool in ("mvn", "java") if shutil.which(tool) is None]
    if not (REPO / "uwork-server" / "mvnw").exists():
        missing.append("uwork-server/mvnw")
    if missing:
        pytest.exit(f"跨端 E2E 前置缺失：{'、'.join(missing)}", returncode=3)
