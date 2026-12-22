"""PoC-2 样本采集与比对脚本（§6.7：七天样本窗口，非 pytest 断言）。

用法（样本窗口内每日执行）：
    cd uwork-client/backend && uv run python tests/poc/poc2_sample_collect.py --day 1 \
        --providers dashscope deepseek

每次对每家发起若干经网关的真实调用，网关侧 usage 落库即样本；上游账单数值由运营
从各家控制台导出 CSV 后用 --compare 汇总偏差（输入/输出/缓存 token，缓存口径归一后
偏差 ≤0.5% 判据）。窗口跨验收日的处理与样本量在验证报告写明。

密钥经 env UWORK_POC_<PROVIDER>_API_KEY 注入；缺失即登记未执行·待密钥。"""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import sys
import time
from pathlib import Path

from tests.support.paths import BACKEND

sys.path.insert(0, str(Path(__file__).parent))

BASE_URLS = {
    "dashscope": "https://dashscope.aliyuncs.com/compatible-mode/v1",
    "deepseek": "https://api.deepseek.com/v1",
    "zhipu": "https://open.bigmodel.cn/api/paas/v4",
    "moonshot": "https://api.moonshot.cn/v1",
    "minimax": "https://api.minimax.chat/v1",
    "openai": "https://api.openai.com/v1",
}
UPSTREAM_MODELS = {
    "dashscope": "qwen3-turbo",
    "deepseek": "deepseek-chat",
    "zhipu": "glm-4-flash",
    "moonshot": "moonshot-v1-8k",
    "minimax": "MiniMax-Text-01",
    "openai": "gpt-4o-mini",
}
CALLS_PER_DAY = 10
SAMPLE_DIR = BACKEND / "poc2_samples"


def collect(day: int, providers: list[str]) -> None:
    missing = [
        p for p in providers if not os.environ.get(f"UWORK_POC_{p.upper()}_API_KEY")
    ]
    if missing:
        print(f"未执行·待密钥：{missing}（UWORK_POC_<P>_API_KEY 未注入）")
        return
    from tests.poc.conftest import SERVER_BASE, GatewaySession, _mysql_query
    from tests.support.mail_inbox import SmtpInbox, configure_smtp_mail

    SAMPLE_DIR.mkdir(exist_ok=True)
    stamp = int(time.time())
    inbox = SmtpInbox()
    try:
        configure_smtp_mail(SERVER_BASE, inbox)
        session = GatewaySession(inbox, f"poc2-day{day}-{stamp}@example.com")
        for provider in providers:
            model_id = session.seed_channel(
                f"poc2-{provider}",
                BASE_URLS[provider],
                os.environ[f"UWORK_POC_{provider.upper()}_API_KEY"],
                UPSTREAM_MODELS[provider],
            )
            session.seed_lot("5000")
            session.seed_price(model_id)
            reply_id = session.unique_reply(f"reply-poc2-d{day}-{provider}")
            session.precheck(reply_id, model_id)
            for i in range(CALLS_PER_DAY):
                _run_one(session, provider, model_id, reply_id, day, i)
            rows = _mysql_query(
                "SELECT input_tokens, output_tokens, cache_read_tokens FROM"
                f" business_gateway_call_record WHERE reply_id = '{reply_id}'"
            )
            (SAMPLE_DIR / f"day{day}-{provider}-gateway.txt").write_text(rows, encoding="utf-8")
            print(f"day{day}/{provider}: {len(rows.splitlines())} 条网关样本已落 {SAMPLE_DIR}")
    finally:
        inbox.close()


def _run_one(session, provider: str, model_id: str, reply_id: str, day: int, i: int) -> None:
    from tests.poc.conftest import official_model, user_msg

    model = official_model(
        provider,
        model_id,
        session.gateway_token,
        reply_id,
        f"req-poc2-d{day}-{provider}-{i}",
        stream=True,
    )

    async def run() -> None:
        async for _event in model(messages=[user_msg(f"第{i}次：介绍你自己")]):
            pass

    asyncio.run(run())


def compare(day: int, providers: list[str]) -> None:
    """上游账单 CSV（列：provider,input_tokens,output_tokens,cached_tokens）与网关样本比对。"""
    import csv

    upstream_csv = SAMPLE_DIR / f"day{day}-upstream.csv"
    if not upstream_csv.exists():
        print(f"缺 {upstream_csv}：从各家控制台导出后重跑 --compare")
        return
    gateway: dict[str, list[int]] = {}
    for provider in providers:
        path = SAMPLE_DIR / f"day{day}-{provider}-gateway.txt"
        if not path.exists():
            continue
        totals = [0, 0, 0]
        for line in path.read_text(encoding="utf-8").splitlines():
            parts = line.split("\t")
            for idx in range(3):
                value = parts[idx] if idx < len(parts) and parts[idx] != "NULL" else "0"
                totals[idx] += int(value)
        gateway[provider] = totals
    report = {}
    with open(upstream_csv, encoding="utf-8") as handle:
        for row in csv.DictReader(handle):
            provider = row["provider"]
            if provider not in gateway:
                continue
            gw_in, gw_out, gw_cache = gateway[provider]
            up_in = int(row["input_tokens"])
            up_out = int(row["output_tokens"])
            up_cache = int(row.get("cached_tokens", 0))
            # 缓存口径归一（§5.4.2：cache_in_prompt_tokens 归一后比较）
            gw_billable_in = max(0, gw_in - gw_cache)
            up_billable_in = max(0, up_in - up_cache)
            def dev(a: int, b: int) -> float:
                return abs(a - b) / max(a, 1)  # noqa: E306
            report[provider] = {
                "input_dev": round(dev(up_billable_in, gw_billable_in), 6),
                "output_dev": round(dev(up_out, gw_out), 6),
                "cache_dev": round(dev(up_cache, gw_cache), 6),
                "pass_0_5pct": dev(up_billable_in, gw_billable_in) <= 0.005
                and dev(up_out, gw_out) <= 0.005,
            }
    print(json.dumps(report, ensure_ascii=False, indent=2))
    (SAMPLE_DIR / f"day{day}-compare.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="PoC-2 七天样本采集与比对")
    parser.add_argument("--day", type=int, required=True)
    parser.add_argument("--providers", nargs="+", default=sorted(BASE_URLS))
    parser.add_argument("--compare", action="store_true")
    args = parser.parse_args()
    if args.compare:
        compare(args.day, args.providers)
    else:
        collect(args.day, args.providers)


if __name__ == "__main__":
    main()
