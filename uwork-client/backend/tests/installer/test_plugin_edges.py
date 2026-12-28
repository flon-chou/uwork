"""插件引用边派生纯函数直测（冲突不写边＋版本区间门＋既有边替换去重）。"""

from __future__ import annotations

from uwork_kernel.installer.plugin_edges import (
    ComponentClaim,
    InstalledComponentRow,
    conflict_items,
    derive_plugin_reference_edges,
)


def test_derive_edges_conflict_skips_and_version_range_gates() -> None:
    claims = [
        ComponentClaim("conflict0001", "1.0.0"),
        ComponentClaim("mismatch0002", ">=2.0 <3.0"),
        ComponentClaim("eligible0003", "1.0.0"),
        ComponentClaim("missing00004", "1.0.0"),
    ]
    installed = {
        "conflict0001": InstalledComponentRow("1.0.0", []),
        "mismatch0002": InstalledComponentRow("1.0.0", []),
        "eligible0003": InstalledComponentRow(
            "1.0.0", [{"kind": "expert", "ref_id": "expert000001"}]),
    }
    updates = derive_plugin_reference_edges(
        plugin_id="plugin000001",
        account_id="acct00000001",
        claims=claims,
        installed=installed,
        conflicts=[{"capability_id": "conflict0001", "required": "1.0.0"}],
    )
    assert [u.capability_id for u in updates] == ["eligible0003"]
    update = updates[0]
    assert update.added is True
    assert update.references == [
        {"kind": "expert", "ref_id": "expert000001"},
        {"kind": "plugin", "ref_id": "plugin000001",
         "account_id": "acct00000001", "compat_range": "1.0.0"},
    ]


def test_derive_edges_replaces_same_plugin_edge_without_duplication() -> None:
    existing = {"kind": "plugin", "ref_id": "plugin000001",
                "account_id": "acct00000001", "compat_range": "0.9.0"}
    row = InstalledComponentRow("1.0.0", [existing])
    (update,) = derive_plugin_reference_edges(
        plugin_id="plugin000001", account_id="acct00000001",
        claims=[ComponentClaim("component001", "1.0.0")],
        installed={"component001": row},
    )
    assert update.added is False
    assert update.references == [{
        "kind": "plugin", "ref_id": "plugin000001",
        "account_id": "acct00000001", "compat_range": "1.0.0",
    }]


def test_conflict_items_handles_missing_and_corrupt() -> None:
    assert conflict_items(None) == []
    assert conflict_items("not-json") == []
    assert conflict_items("{}") == []
    assert conflict_items('[{"capability_id":"c1","required":"1.0.0"}]') == [
        {"capability_id": "c1", "required": "1.0.0"}]
