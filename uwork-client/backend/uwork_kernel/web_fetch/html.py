"""HTML → 可读 Markdown（stdlib ``html.parser``，零第三方依赖）。

参考 QwenPaw ``web_fetch`` 的轻量转换口径：保留标题、段落、链接、列表、
代码块、引用与表格；剔除脚本/样式/导航/页脚/表单等噪音区块与注释，图片丢弃。
不做浏览器级 DOM 修复，畸形 HTML 由 HTMLParser 容错吸收。
"""

from __future__ import annotations

import re
from html.parser import HTMLParser

_WHITESPACE = re.compile(r"\s+")
_LINK_ESCAPES = str.maketrans({"(": "\\(", ")": "\\)", " ": "%20"})
_MAX_MARK_DEPTH = 64

_SKIP_TAGS = frozenset({
    "script", "style", "iframe", "nav", "footer", "aside", "header",
    "form", "noscript",
})
_BLOCK_TAGS = frozenset({
    "p", "div", "section", "article", "main", "figure", "figcaption", "details",
    "summary", "dl", "dt", "dd", "table", "caption", "pre", "blockquote",
})
_INLINE_MARKS = {
    "strong": "**", "b": "**", "em": "*", "i": "*",
    "del": "~~", "s": "~~", "strike": "~~", "code": "`",
}
_FAKE_LINK_PREFIXES = ("#", "javascript:", "vbscript:", "data:")


class _MarkdownParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._out: list[str] = []
        self._skip: str | None = None
        self._skip_depth = 0
        self._in_title = False
        self._title_done = False
        self._title_parts: list[str] = []
        self._title = ""
        self._pre = 0
        self._tables: list[bool] = []
        self._lists: list[int | None] = []
        self._pending_newlines = 0
        self._item_pending = False
        self._marks: list[tuple[str, int, str | None]] = []
        self._mark_counts: dict[str, int] = {}

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if self._skip is not None:
            if tag == self._skip:
                self._skip_depth += 1
            return
        if self._in_title:
            return
        if tag == "title":
            if not self._title_done:
                self._in_title = True
                self._title_parts = []
            else:
                self._skip = tag
                self._skip_depth = 1
            return
        if tag in _SKIP_TAGS:
            self._skip = tag
            self._skip_depth = 1
            return
        if tag == "table":
            self._tables.append(False)
            self._newline(2)
        elif tag in _BLOCK_TAGS:
            self._newline(2)
        elif tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
            self._newline(2)
            self._write("#" * int(tag[1]) + " ")
        elif tag == "hr":
            self._newline(2)
            self._write("---")
            self._newline(2)
        elif tag in ("ul", "ol"):
            self._newline(2)
            self._lists.append(_ordered_start(attrs) if tag == "ol" else None)
        elif tag == "li":
            self._newline(1)
            self._item_pending = True
        elif tag == "br":
            self._pending_newlines = min(self._pending_newlines + 1, 2)
        elif tag == "tr":
            self._end_cell()
            self._newline(1)
            self._write("|")
        elif tag in ("td", "th"):
            self._end_cell()
            if self._tables:
                self._tables[-1] = True
            self._write(" ")
        if tag in ("a", "pre", "blockquote", *_INLINE_MARKS):
            if len(self._marks) < _MAX_MARK_DEPTH:
                if tag == "pre":
                    self._pre += 1
                self._marks.append((tag, len(self._out), dict(attrs).get("href")))
                self._mark_counts[tag] = self._mark_counts.get(tag, 0) + 1

    def handle_endtag(self, tag: str) -> None:
        if self._skip is not None:
            if tag == self._skip:
                self._skip_depth -= 1
                if self._skip_depth <= 0:
                    self._skip = None
                    self._skip_depth = 0
            return
        if self._in_title:
            if tag == "title":
                self._finish_title()
            return
        if self._mark_counts.get(tag, 0) > 0:
            while self._close_mark() != tag:
                pass
        if tag in ("tr", "td", "th", "table"):
            self._end_cell()
        if tag == "table" and self._tables:
            self._tables.pop()
        if tag in _BLOCK_TAGS:
            self._newline(2)
        elif tag in ("h1", "h2", "h3", "h4", "h5", "h6"):
            self._newline(2)
        elif tag in ("ul", "ol") and self._lists:
            self._lists.pop()
            self._newline(2 if not self._lists else 1)
        elif tag == "li":
            self._item_pending = False
            self._newline(1)

    def handle_data(self, data: str) -> None:
        if self._skip is not None:
            return
        if self._in_title:
            self._title_parts.append(data)
            return
        if self._pre:
            self._write(data)
            return
        data = _WHITESPACE.sub(" ", data)
        at_line_start = (
            self._pending_newlines > 0
            or self._item_pending
            or not self._out
            or self._out[-1].endswith((" ", "\n"))
        )
        if at_line_start:
            data = data.lstrip()
        self._write(data)

    def result(self) -> str:
        if self._in_title:
            self._finish_title()
        while self._marks:
            self._close_mark()
        return "".join(self._out).strip()

    @property
    def title(self) -> str:
        if self._in_title:
            self._finish_title()
        return self._title

    def _finish_title(self) -> None:
        if not self._title_done:
            self._title = _WHITESPACE.sub(" ", "".join(self._title_parts)).strip()[:200]
        self._in_title = False
        self._title_done = True

    def _newline(self, count: int) -> None:
        self._pending_newlines = max(self._pending_newlines, count)

    def _write(self, text: str) -> None:
        if not text:
            return
        prefix = ""
        if self._pending_newlines and self._out:
            self._out[-1] = self._out[-1].rstrip(" ")
            if not self._in_cell():
                prefix = "\n" * self._pending_newlines
            elif not text[0].isspace():
                prefix = " "
        if self._item_pending:
            prefix += self._list_marker()
        self._pending_newlines = 0
        self._item_pending = False
        if prefix:
            n = len(self._out)
            self._marks = [
                (tag, start + int(start == n), href)
                for tag, start, href in self._marks
            ]
            self._out.append(prefix)
        self._out.append(text)

    def _in_cell(self) -> bool:
        return bool(self._tables) and self._tables[-1]

    def _end_cell(self) -> None:
        if self._in_cell():
            self._write(" |")
            self._tables[-1] = False

    def _list_marker(self) -> str:
        indent = "  " * (len(self._lists) - 1)
        if self._lists:
            last = self._lists[-1]
            if last is not None:
                self._lists[-1] = last + 1
                return f"{indent}{self._lists[-1]}. "
        return f"{indent}- "

    def _close_mark(self) -> str:
        tag, start, href = self._marks.pop()
        remaining = self._mark_counts.get(tag, 0) - 1
        if remaining > 0:
            self._mark_counts[tag] = remaining
        else:
            self._mark_counts.pop(tag, None)
        text = "".join(self._out[start:])
        del self._out[start:]
        if tag == "pre":
            self._pre -= 1
            code = text.strip("\n")
            fence = _code_fence(code, 3)
            text = f"{fence}\n{code}\n{fence}" if code else ""
        elif not self._pre:
            text = _wrap(tag, href, text)
        self._out.append(text)
        return tag


def _wrap(tag: str, href: str | None, text: str) -> str:
    core = text.strip()
    if not core:
        return text
    lead = text[: len(text) - len(text.lstrip())]
    trail = text[len(text.rstrip()):]
    if tag == "blockquote":
        core = "\n".join(f"> {line}".rstrip() for line in core.split("\n"))
    elif "```" in core:
        pass
    elif tag in _INLINE_MARKS:
        mark = _INLINE_MARKS[tag]
        if tag == "code":
            mark = _code_fence(core, 1)
            if len(mark) > 1:
                core = f" {core} "
        core = f"{mark}{core}{mark}"
    elif (
        tag == "a"
        and href
        and not href.strip().lower().startswith(_FAKE_LINK_PREFIXES)
    ):
        label = re.sub(r"(?m)^#{1,6} ", "", core)
        label = _WHITESPACE.sub(" ", label)
        target = href.strip().translate(_LINK_ESCAPES)
        core = f"[{label}]({target})"
    return lead + core + trail


def _code_fence(code: str, minimum: int) -> str:
    longest = max((len(run) for run in re.findall("`+", code)), default=0)
    return "`" * max(minimum, longest + 1)


def _ordered_start(attrs: list[tuple[str, str | None]]) -> int:
    try:
        return int(dict(attrs).get("start") or 1) - 1
    except ValueError:
        return 0


def _parse(markup: str) -> tuple[str, str]:
    parser = _MarkdownParser()
    parser.feed(markup)
    parser.close()
    body = parser.result()
    return parser.title, body


def _join_title(title: str, body: str) -> str:
    if title and body:
        return f"# {title}\n\n{body}"
    if title:
        return f"# {title}"
    return body


def extract_title(markup: str) -> str:
    """提取首个 ``<title>`` 文本并归一空白；缺失返回空串（截断 200 字符）。"""
    return _parse(markup)[0]


def html_to_markdown(markup: str) -> str:
    """HTML → 可读 Markdown（链接保留、图片与噪音区块丢弃）。"""
    return _parse(markup)[1]


def html_to_content(markup: str) -> tuple[str, str]:
    """单次解析返回（标题, 带标题的可读正文）。"""
    title, body = _parse(markup)
    return title, _join_title(title, body)


def html_to_text(markup: str) -> str:
    """HTML → 带标题的可读正文：有 ``<title>`` 时前置 ``# 标题``。"""
    return html_to_content(markup)[1]
