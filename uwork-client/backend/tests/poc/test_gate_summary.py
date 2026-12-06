"""供应商门汇总红验（T15；2026-11-21 用户裁定口径）。

各功能判据（供应商-1/3/4/5/6）密钥缺失时按「未执行·待密钥」skip 登记——但不得以
skip 返回全门成功：六家全部待密钥时本用例显式失败（阻断登记），阶段 4 解禁门不放行。
"""

import os

import pytest

from tests.poc.conftest import PROVIDERS

REQUIRED_ENVS = {provider: spec["key_env"] for provider, spec in PROVIDERS.items()}


def test_六家不允许全部待密钥假绿() -> None:
    missing = {provider: env for provider, env in REQUIRED_ENVS.items() if not os.environ.get(env)}
    if not missing:
        return
    if len(missing) == len(REQUIRED_ENVS):
        pytest.fail(
            "六家供应商全部「未执行·待密钥」——"
            + "；".join(f"{provider}→{env}" for provider, env in sorted(missing.items()))
            + "。供应商功能判据零执行，阶段 4 解禁门不放行（阻断登记，不以 skip 返回全门成功）"
        )
    # 部分待密钥：其余家已实际执行；缺项已在各自用例以固定口径 skip 登记
