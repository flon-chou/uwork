"""审计链字节协议跨语言一致性（T04；§2.6.1 链协议段）。

Python 侧用 hashlib 实现同公式对 golden 向量重算，断言与提交的
uwork-server/src/test/resources/audit_golden_vectors.json 完全一致；
Java IT（AuditIngestionIT#auditPayloadGoldenVectorsMatch）读同一文件
验证服务端 validator 输出一致——两端共享同一真源即跨语言一致实证。
本测试只验证字节编码与公式本身，不承担端侧完整上送功能（阶段 5）。
"""

import hashlib
import json
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
GOLDEN = REPO / "uwork-server" / "src" / "test" / "resources" / "audit_golden_vectors.json"

GENESIS = "0" * 64


def entry_hash(prev_hash: str, chain_index: int, payload_json: str) -> str:
    """SHA-256(hex_decode(prev_hash) || uint64_be(chain_index) || UTF8(payload_json))。"""
    head = bytes.fromhex(prev_hash) + chain_index.to_bytes(8, "big")
    return hashlib.sha256(head + payload_json.encode("utf-8")).hexdigest()


def test_golden_vectors_exist_and_match_formula():
    assert GOLDEN.exists(), "golden 向量文件须存在（由本测试同源生成、随仓库提交）"
    data = json.loads(GOLDEN.read_text(encoding="utf-8"))
    assert data["algorithm"] == (
        "SHA-256(hex_decode(prev_hash) || uint64_be(chain_index) || UTF8(payload_json))"
    )
    vectors = data["vectors"]
    assert len(vectors) >= 3
    for v in vectors:
        assert entry_hash(v["prev_hash"], v["chain_index"], v["payload_json"]) == (
            v["expected_entry_hash"]
        )


def test_genesis_and_continuity_chain():
    """创世前哈希为 64 零；相邻链位用前条 entry_hash 续接（端侧生成口径）。"""
    data = json.loads(GOLDEN.read_text(encoding="utf-8"))
    first, second = data["vectors"][0], data["vectors"][1]
    assert first["prev_hash"] == GENESIS
    assert second["prev_hash"] == first["expected_entry_hash"]
    # 中文/引号/换行混合 payload 的 UTF8 编码一致性（第二向量即含混合字符）
    assert "中文" in second["payload_json"]
