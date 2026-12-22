"""模型能力标签透出判据（§9.2/§9.11）。"""

from __future__ import annotations

from uwork_kernel.model.catalog import custom_model_capabilities, merged_models


def test_platform_capabilities_passthrough_including_null() -> None:
    views = merged_models(
        [
            {"model_id": "p/embed", "capabilities": ["embedding"]},
            {"model_id": "p/unknown", "capabilities": None},
            {"model_id": "p/missing"},
            {"model_id": "p/bad", "capabilities": "embedding"},
        ],
        [],
    )
    by_id = {view.model_id: view for view in views}
    assert by_id["p/embed"].capabilities == ["embedding"]
    assert by_id["p/unknown"].capabilities is None
    assert by_id["p/missing"].capabilities is None
    assert by_id["p/bad"].capabilities is None


def test_custom_model_capabilities_follow_local_purpose() -> None:
    assert custom_model_capabilities("chat") == ["text"]
    assert custom_model_capabilities(None) == ["text"]
    assert custom_model_capabilities("embedding") == ["embedding"]
