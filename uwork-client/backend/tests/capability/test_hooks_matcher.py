"""hooks matcher 三档归一与匹配判据（§3.20.8；Claude Code 语义）。"""

from uwork_kernel.capability.hooks_matcher import (
    TOOL_MATCH_EVENTS,
    matcher_matches,
    normalize_matcher,
)


def test_all() -> None:
    for raw in (None, "", "*"):
        assert matcher_matches(normalize_matcher(raw), "Bash")


def test_exact_single() -> None:
    m = normalize_matcher("Bash")
    assert m.kind == "exact"
    assert matcher_matches(m, "Bash")
    assert not matcher_matches(m, "PowerShell")


def test_exact_list() -> None:
    m = normalize_matcher("Edit|Write")
    assert matcher_matches(m, "Edit") and matcher_matches(m, "Write")
    assert not matcher_matches(m, "NotebookEdit")


def test_exact_comma_list() -> None:
    m = normalize_matcher("Edit, Write")
    assert matcher_matches(m, "Edit") and matcher_matches(m, "Write")
    assert not matcher_matches(m, "Bash")


def test_regex_unanchored() -> None:
    m = normalize_matcher("mcp__memory__.*")
    assert m.kind == "regex"
    assert matcher_matches(m, "mcp__memory__create")
    assert not matcher_matches(m, "Bash")


def test_tool_match_events() -> None:
    assert TOOL_MATCH_EVENTS == frozenset({
        "PreToolUse", "PostToolUse", "PermissionRequest", "PostToolUseFailure",
    })


def test_permission_request_matches_by_tool_name() -> None:
    assert "PermissionRequest" in TOOL_MATCH_EVENTS
    m = normalize_matcher("Bash")
    assert matcher_matches(m, "Bash")
    assert not matcher_matches(m, "Read")