"""PoC 载体（软件设计 §6.7；P-11：tests/poc 不入默认测试集，make poc-gateway 显式运行）。

链路＝官方模型类 → 本地网关 → 真实上游（密钥经 env UWORK_POC_<PROVIDER>_API_KEY 注入，
不落盘不入库）。复用 test_e2e_l1 的 server 拉起形制；网关令牌与预检封装在此提供。

上游密钥缺失的家：对应判据 pytest.skip（未执行·待密钥），不得静默跳过、不得宣称全过。
"""

from __future__ import annotations

import json
import os
import re
import time
from pathlib import Path

import httpx
import pytest
from cloud_stack import (
    database_exists,
    ensure_database,
    mysql_exec,
    mysql_query,
    run_schema,
    start_server,
    stop_server,
)

REPO = Path(__file__).resolve().parents[4]  # tests/poc/ → 仓库根
SERVER_PORT = 18090
GATEWAY_BASE = f"http://127.0.0.1:{SERVER_PORT}/api/v1/model-gateway/v1"
# Anthropic 出口（§6.9 2026-11-22）：官方 Anthropic 协议类（如 MiniMaxChatModel）直指此基址
# （SDK 自动拼 /v1/messages；网关令牌经鉴权双头——钉版 SDK 实发 Authorization Bearer）
ANTHROPIC_GATEWAY_BASE = f"http://127.0.0.1:{SERVER_PORT}/api/v1/model-gateway/anthropic"
SERVER_BASE = f"http://127.0.0.1:{SERVER_PORT}"


def _poc_database() -> str:
    """PoC 窗口库：uwork_poc_<window_id>（T01；全窗保留，不默认重置）。"""
    window_id = os.environ.get("UWORK_POC_WINDOW_ID", "dev")
    return f"uwork_poc_{window_id}"


# 六家全清单（DECISION-27 2026-11-19 口径；§9.9 映射表）
PROVIDERS = {
    "dashscope": {"label": "百炼", "key_env": "UWORK_POC_DASHSCOPE_API_KEY"},
    "deepseek": {"label": "DeepSeek", "key_env": "UWORK_POC_DEEPSEEK_API_KEY"},
    "zhipu": {"label": "智谱（兼容端点）", "key_env": "UWORK_POC_ZHIPU_API_KEY"},
    "moonshot": {"label": "Kimi", "key_env": "UWORK_POC_MOONSHOT_API_KEY"},
    "minimax": {"label": "MiniMax", "key_env": "UWORK_POC_MINIMAX_API_KEY"},
    "openai": {"label": "OpenAI", "key_env": "UWORK_POC_OPENAI_API_KEY"},
}


def _mysql_query(sql: str) -> str:
    """PoC 窗口库多行行集文本（列 tab 分隔、行 \n 分隔；poc2 采集器与 poc5 判据共用）。"""
    from cloud_stack import _connect

    with _connect(_poc_database()) as conn:
        with conn.cursor() as cur:
            cur.execute("SELECT DATABASE()")
            actual = cur.fetchone()[0]
            if actual != _poc_database():
                raise AssertionError(f"串库防护：期望 {_poc_database()}，实际 {actual}")
            cur.execute(sql)
            rows = cur.fetchall()
    return "\n".join("\t".join(str(v) for v in row) for row in rows)


def wait_http(url: str, timeout_s: int) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            if httpx.get(url, trust_env=False, timeout=2).status_code < 500:
                return
        except Exception:
            pass
        time.sleep(1)
    raise AssertionError(f"服务 {timeout_s}s 内未就绪：{url}")


def user_msg(text: str):
    """官方 Msg 构造（2.0.12：content 为块列表）。"""
    from agentscope.message import Msg, TextBlock

    return Msg(name="user", content=[TextBlock(type="text", text=text)], role="user")


def provider_key(provider: str) -> str:
    """取上游密钥；缺失即登记「未执行·待密钥」（不静默跳过：skip reason 固定口径）。"""
    import os

    value = os.environ.get(PROVIDERS[provider]["key_env"])
    if not value:
        pytest.skip(
            f"未执行·待密钥：{PROVIDERS[provider]['key_env']}"
            f" 未注入（{PROVIDERS[provider]['label']}）"
        )
    blocked = os.environ.get(f"UWORK_POC_{provider.upper()}_UNAVAILABLE")
    if blocked:
        pytest.skip(
            f"未执行·待供应商侧条件：{PROVIDERS[provider]['label']} {blocked}"
        )
    return value


@pytest.fixture(scope="session")
def stack(tmp_path_factory):
    root = tmp_path_factory.mktemp("poc-gateway")
    server_log = root / "server.log"
    database = _poc_database()
    if not database_exists(database):
        # 首建窗口库：建库＋整脚本建 schema；已存在则全窗保留不重置（T01）
        ensure_database(database)
        run_schema(database)
    server = start_server(
        database,
        SERVER_PORT,
        server_log,
        # T08 closing 终结由恢复扫描驱动；默认 60s 在短命 server 内不触发，调快至 1s
        extra_args=["--uwork.recovery.interval-ms=1000"],
    )
    yield {"server_log": server_log, "root": root, "database": database}
    stop_server(server)


def mail_code(server_log: Path) -> str:
    for _ in range(30):
        text = server_log.read_text(encoding="utf-8", errors="ignore")
        matches = re.findall(r"您的验证码是 (\d{6})", text)
        if matches:
            return matches[-1]
        time.sleep(1)
    raise AssertionError("server 日志未出现验证码")


_OPERATOR_TOKEN: str | None = None
_OPERATOR_EMAIL = "poc-operator@example.com"


def operator_bearer(server_log: Path) -> str:
    """operator 会话（阶段 3 鉴权收口后 admin 面必需；幂等：在册则直登）。"""
    global _OPERATOR_TOKEN
    if _OPERATOR_TOKEN:
        return _OPERATOR_TOKEN
    with httpx.Client(base_url=SERVER_BASE, trust_env=False, timeout=30) as http:
        http.post("/api/v1/auth/register/email/request-code", json={"email": _OPERATOR_EMAIL})
        code = mail_code(server_log)
        login = http.post(
            "/api/v1/auth/register/email",
            json={"email": _OPERATOR_EMAIL, "code": code, "password": "poc-pass-phrase"},
        )
        if login.status_code == 409:
            login = http.post(
                "/api/v1/auth/login/email",
                json={"email": _OPERATOR_EMAIL, "password": "poc-pass-phrase"},
            )
        login.raise_for_status()
        mysql_exec(
            _poc_database(),
            "UPDATE business_account SET platform_role = 'operator' WHERE primary_email = %s",
            (_OPERATOR_EMAIL,),
        )
        _OPERATOR_TOKEN = login.json()["access_token"]
    return _OPERATOR_TOKEN


class GatewaySession:
    """一个账号的网关链路封装：设备→令牌→批次→渠道→预检→官方模型类构造。"""

    def __init__(self, server_log: Path, email: str) -> None:
        import hashlib
        import secrets

        self.server_log = server_log
        self.http = httpx.Client(base_url=SERVER_BASE, trust_env=False, timeout=30)
        # 注册＋登录（直调真实接口，ADR-022）
        self.http.post("/api/v1/auth/register/email/request-code", json={"email": email})
        code = mail_code(server_log)
        login = self.http.post(
            "/api/v1/auth/register/email",
            json={"email": email, "code": code, "password": "poc-pass-phrase"},
        )
        login.raise_for_status()
        self.access_token = login.json()["access_token"]
        self.account_id = login.json()["account_id"]

        # 设备注册（Ed25519；§7.14）＋网关令牌
        import cryptography.hazmat.primitives.asymmetric.ed25519 as ed25519
        import cryptography.hazmat.primitives.serialization as serialization

        private = ed25519.Ed25519PrivateKey.generate()
        der = private.public_key().public_bytes(
            encoding=serialization.Encoding.Raw,
            format=serialization.PublicFormat.Raw,
        )
        fingerprint = hashlib.sha256(der).hexdigest()
        import base64

        device = self.http.post(
            "/api/v1/devices",
            headers=self.auth(),
            json={
                "name": "poc-device",
                "platform": "darwin",
                "public_key": base64.b64encode(der).decode(),
                "public_key_fingerprint": fingerprint,
            },
        )
        device.raise_for_status()
        token = self.http.post(
            "/api/v1/gateway-tokens",
            headers=self.auth(),
            json={"device_id": device.json()["device_id"]},
        )
        token.raise_for_status()
        self.gateway_token = token.json()["token"]
        self.password = secrets.token_urlsafe(8)

    def auth(self) -> dict:
        return {"Authorization": f"Bearer {self.access_token}"}

    def seed_lot(self, amount: str = "1000") -> None:
        lot_id = f"lot{int(time.time() * 1000) % 10**9:09d}"
        mysql_exec(
            _poc_database(),
            "INSERT INTO business_credit_lot (id, owner_type, owner_id, source,"
            " amount, remaining, rate_snapshot) VALUES ("
            f"'{lot_id}', 'account', '{self.account_id}', 'purchase',"
            f" {amount}, {amount}, '{{}}')",
        )

    def seed_price(self, model_id: str, rate_version: int = 1) -> None:
        price_id = f"prc{abs(hash(model_id)) % 10**8:08d}"
        mysql_exec(
            _poc_database(),
            "INSERT INTO business_model_price (id, model_id, provider,"
            " cache_in_prompt_tokens, rate_version, input_credits_per_ktok,"
            " output_credits_per_ktok, cache_read_credits_per_ktok,"
            " cache_write_credits_per_ktok, min_charge_credits, effective_from)"
            f" VALUES ('{price_id}', '{model_id}', 'poc', 0, {rate_version},"
            " 0.01, 0.01, 0, 0, 0, '2026-01-01 00:00:00')"
            " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)",
        )
        # T05 链：网关准入要求该渠道供应商的生效成本价（缺失 409 GATEWAY_MODEL_NOT_FOUND）
        cost_id = f"cpp{abs(hash(model_id + 'poc')) % 10**8:08d}"
        mysql_exec(
            _poc_database(),
            "INSERT INTO business_provider_price (id, provider, model_id, currency,"
            " input_per_mtok, output_per_mtok, cache_read_per_mtok, cache_write_per_mtok,"
            " effective_from)"
            f" VALUES ('{cost_id}', 'poc', '{model_id}', 'CNY',"
            " 0.5, 2.0, 0, 0, '2026-01-01 00:00:00')"
            " ON DUPLICATE KEY UPDATE effective_from = VALUES(effective_from)",
        )

    def seed_channel(
        self,
        name: str,
        base_url: str,
        api_key: str,
        model_id: str,
        upstream_model_id: str,
        priority: int = 10,
        passthrough: list[str] | None = None,
        protocol: str | None = None,
    ) -> str:
        fields = passthrough or [
            "model",
            "messages",
            "stream",
            "stream_options",
            "temperature",
            "top_p",
            "max_tokens",
            "enable_thinking",
            "thinking_budget",
            "reasoning_effort",
            "thinking_enable",
            "thinking",
        ]
        mapping = {"passthrough_fields": fields}
        if protocol:
            # §6.9：param_mapping.protocol 选择上游转发路径（anthropic→{base_url}/v1/messages）
            mapping["protocol"] = protocol
        created = self.http.post(
            "/api/v1/admin/channels",
            headers={"Authorization": f"Bearer {operator_bearer(self.server_log)}"},
            json={
                "name": name,
                "provider": "poc",
                "base_url": base_url,
                "api_key": api_key,
                "priority": priority,
                "retry_policy": {"max_retries": 0},
                "param_mapping": mapping,
                "model_catalog": [{"model_id": model_id, "upstream_model_id": upstream_model_id}],
            },
        )
        created.raise_for_status()
        return created.json()["id"]

    def unique_request(self, prefix: str) -> str:
        """跨运行唯一 request id（同上：窗口库持久，账号限定）。"""
        return f"{prefix}-{self.account_id}"

    def unique_reply(self, prefix: str) -> str:
        """跨运行唯一 reply id（窗口库持久，账号限定避免旧批次归属冲突）。"""
        return f"{prefix}-{self.account_id}"

    def precheck(self, reply_id: str, model_id: str, space_id: str = "pocspace0001") -> None:
        resp = self.http.post(
            "/api/v1/billing/rounds",
            headers=self.auth(),
            json={"reply_id": reply_id, "space_id": space_id, "model_id": model_id},
        )
        assert resp.status_code == 200, f"预检失败 {resp.status_code}：{resp.text}"

    def close_round(self, reply_id: str) -> None:
        """关闭轮并等待终结（T06 顶层并发上限的占用含 closing——不等到 closed 会挤占后续用例；
        终结由恢复扫描驱动，扫描间隔经启动参数调快至 1s）。"""
        resp = self.http.post(
            f"/api/v1/billing/rounds/{reply_id}/close",
            headers=self.auth(),
            json={"finished_reason": "completed"},
        )
        assert resp.status_code == 200, f"关轮失败 {resp.status_code}：{resp.text}"
        import time as _time

        deadline = _time.time() + 15
        while _time.time() < deadline:
            status = mysql_query(
                _poc_database(),
                "SELECT status FROM business_settle_batch WHERE reply_id = %s",
                (reply_id,),
            )
            if status == "closed":
                return
            _time.sleep(0.3)
        raise AssertionError(f"轮 {reply_id} 15s 内未终结为 closed（恢复扫描未收尾）")

    def close_round_safe(self, reply_id: str) -> None:
        """尽力关轮：用例中途失败时也回收并发名额，防未关轮级联污染后续用例；
        轮不存在或终结超时则吞掉（不影响原失败信息）。"""
        try:
            self.close_round(reply_id)
        except Exception:  # 尽力语义：吞因不复抛
            pass

    def gateway_headers(self, reply_id: str, request_id: str) -> dict:
        return {
            "X-UWork-Reply-Id": reply_id,
            "X-UWork-Request-Id": request_id,
        }

    def call_record(self, request_id: str) -> dict | None:
        sql = (
            "SELECT JSON_OBJECT('reply_id', reply_id, 'request_id', request_id,"
            " 'status', status, 'usage_precision', usage_precision,"
            " 'input_tokens', input_tokens, 'output_tokens', output_tokens,"
            " 'is_billable', is_billable, 'retry_seq', retry_seq)"
            " FROM business_gateway_call_record WHERE request_id = %s"
            " ORDER BY retry_seq DESC LIMIT 1"
        )
        out = mysql_query(_poc_database(), sql, (request_id,))
        return json.loads(out) if out else None


@pytest.fixture(scope="session")
def session(stack):
    return GatewaySession(stack["server_log"], f"poc-user-{int(time.time())}@example.com")


def official_model(
    provider: str,
    model_id: str,
    api_key: str,
    reply_id: str,
    request_id: str,
    thinking=None,
    stream: bool = True,
):
    """构造指向本地网关的官方模型类（credential 经 agentscope.credential 公开包构造；
    header 经 client_kwargs.default_headers 公开面传入）。

    类选择按 §6.9（网关＝OpenAI 编解码单端点）：百炼用官方 DashScopeChatModel
    （OpenAI 兼容实现，直指网关；思考参数经官方 Parameters 写
    enable_thinking/thinking_budget 扩展体，§9.9）；MiniMax 官方类 MiniMaxChatModel
    为 Anthropic 协议（SDK 拼 {base_url}/v1/messages），在 §6.9 登记的网关上不可达
    ——经网关按 OpenAI 兼容上游走 OpenAIChatModel，偏差登记见计划 T15。
    """
    from agentscope.model import DashScopeChatModel

    cls = provider_model_class(provider)
    if cls is DashScopeChatModel:
        from agentscope.credential import DashScopeCredential

        credential = DashScopeCredential(api_key=api_key, base_url=GATEWAY_BASE)
    else:
        from agentscope.credential import OpenAICredential

        credential = OpenAICredential(api_key=api_key, base_url=GATEWAY_BASE)
    parameters = cls.Parameters()
    if thinking:
        for key, value in thinking.items():
            setattr(parameters, key, value)
    return cls(
        credential=credential,
        model=model_id,
        parameters=parameters,
        stream=stream,
        client_kwargs={
            "default_headers": {
                "X-UWork-Reply-Id": reply_id,
                "X-UWork-Request-Id": request_id,
            }
        },
    )


def provider_model_class(provider: str):
    """各家经网关的客户端官方模型类（§6.9 网关＝OpenAI 编解码）。

    百炼：官方 DashScopeChatModel（OpenAI 兼容实现，直指网关，§9.9 字段族）。
    MiniMax：官方 MiniMaxChatModel 为 Anthropic 协议（/v1/messages），在 §6.9 登记
    的网关上不可达——经网关走 OpenAIChatModel＋OpenAI 兼容上游，偏差登记见计划 T15。
    其余家无专用官方类（智谱）或同为 OpenAI 协议（§9.9），统一 OpenAIChatModel。
    """
    if provider == "dashscope":
        from agentscope.model import DashScopeChatModel

        return DashScopeChatModel
    from agentscope.model import OpenAIChatModel

    return OpenAIChatModel
