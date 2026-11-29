"""模型显示名自动规则（设计 §4.1：分段首字母大写，保留分隔符）。"""

from __future__ import annotations

from typing import overload


@overload
def display_name_of(model_id: str) -> str: ...


@overload
def display_name_of(model_id: None) -> None: ...


def display_name_of(model_id: str | None) -> str | None:
    if model_id is None:
        return None
    value = model_id.strip()
    if not value:
        return model_id
    out: list[str] = []
    segment_start = True
    for ch in value:
        if ch in "-_" or ch.isspace():
            out.append(ch)
            segment_start = True
        elif segment_start:
            out.append(ch.upper())
            segment_start = False
        else:
            out.append(ch.lower())
    return "".join(out)
