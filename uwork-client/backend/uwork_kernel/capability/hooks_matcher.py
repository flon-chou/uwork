"""hooks matcher 三档归一与匹配（§3.20.8；Claude Code 语义）。"""

from __future__ import annotations

import re
from dataclasses import dataclass

TOOL_MATCH_EVENTS = frozenset({
    "PreToolUse", "PostToolUse", "PermissionRequest", "PostToolUseFailure",
})
_EXACT_CHARS = frozenset(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_- ,|"
)


@dataclass(frozen=True)
class Matcher:
    kind: str
    exact: tuple[str, ...] = ()
    pattern: re.Pattern[str] | None = None


def normalize_matcher(raw: object) -> Matcher:
    if not isinstance(raw, str) or raw in ("", "*"):
        return Matcher("all")
    if set(raw) <= _EXACT_CHARS:
        parts = tuple(p.strip() for p in re.split(r"[|,]", raw) if p.strip())
        return Matcher("exact", exact=parts)
    return Matcher("regex", pattern=re.compile(raw))


def matcher_matches(m: Matcher, name: str) -> bool:
    if m.kind == "all":
        return True
    if m.kind == "exact":
        return name in m.exact
    return m.pattern is not None and m.pattern.search(name) is not None