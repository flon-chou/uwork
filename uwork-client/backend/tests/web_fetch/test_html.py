"""WebFetch HTML→Markdown 转换（stdlib 解析、噪音剔除与标题提取）。"""

from __future__ import annotations

from uwork_kernel.web_fetch.html import extract_title, html_to_markdown, html_to_text


def test_extract_title_collapses_whitespace_and_unescapes() -> None:
    markup = "<html><head><title>  A &amp; B\n Page </title></head><body></body></html>"
    assert extract_title(markup) == "A & B Page"
    assert extract_title("<html><body>no title</body></html>") == ""


def test_html_to_text_prepends_title_heading_and_keeps_body_markdown() -> None:
    markup = (
        "<html><head><title>示例页</title></head><body>"
        "<nav>导航不应出现</nav>"
        "<h1>一级标题</h1>"
        '<p>第一段 <strong>重点</strong> 与 <a href="https://example.com/a">链接</a>。</p>'
        "<ul><li>甲</li><li>乙</li></ul>"
        '<ol start="3"><li>第三</li><li>第四</li></ol>'
        "<blockquote>引用行</blockquote>"
        "<pre><code>line1\n  line2</code></pre>"
        "<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr></table>"
        "<script>var secret = 1;</script><style>.x{}</style>"
        "<footer>页脚不应出现</footer>"
        "</body></html>"
    )
    text = html_to_text(markup)

    assert text.startswith("# 示例页\n\n")
    assert "# 一级标题" in text
    assert "第一段 **重点** 与 [链接](https://example.com/a)。" in text
    assert "- 甲" in text and "- 乙" in text
    assert "3. 第三" in text and "4. 第四" in text
    assert "> 引用行" in text
    assert "```\nline1\n  line2\n```" in text
    assert "| A | B |" in text and "| 1 | 2 |" in text
    for noise in ("导航不应出现", "页脚不应出现", "var secret", ".x{}"):
        assert noise not in text


def test_noise_blocks_comments_and_iframe_are_dropped() -> None:
    markup = (
        "<html><body>"
        "<header>H</header><aside>A</aside><form>F</form>"
        "<noscript>N</noscript><iframe>I</iframe><!-- 注释 --><p>正文</p>"
        "</body></html>"
    )
    assert html_to_markdown(markup) == "正文"


def test_links_keep_safe_href_and_drop_fake_schemes() -> None:
    safe = html_to_markdown('<p><a href="https://example.com/x">文本</a></p>')
    assert safe == "[文本](https://example.com/x)"

    fake = html_to_markdown('<p><a href="javascript:alert(1)">点我</a></p>')
    assert fake == "点我"
    assert "javascript" not in fake


def test_entities_are_decoded_once() -> None:
    assert html_to_markdown("<p>A &amp; B &lt;tag&gt;</p>") == "A & B <tag>"


def test_nested_skip_tags_do_not_leak_content() -> None:
    assert html_to_markdown("<nav><nav>x</nav>leak</nav><p>正文</p>") == "正文"


def test_title_ignores_script_text_and_captures_first_title() -> None:
    markup = (
        '<html><head><script>var s = "<title>fake</title>";</script>'
        "<title>真实标题</title></head><body><p>正文</p></body></html>"
    )
    assert extract_title(markup) == "真实标题"


def test_deeply_nested_inline_marks_are_capped() -> None:
    text = html_to_markdown("<b>" * 500 + "x" + "</b>" * 500)
    assert "x" in text
    assert text.count("**") <= 128
