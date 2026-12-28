"""知识库文档操作判据（US-CLI-205；§8.13／§8.19.4）。

覆盖真实官方栈：单文档删除、原件字节一致性、文本视图与官方解析器一致、
支持类型与解析器清单一致、失败重试后新标识可检索与源文件不可用显式拒绝。
"""

from __future__ import annotations

import zlib
from pathlib import Path

import httpx
import pytest
from agentscope.message import TextBlock
from agentscope.rag import WordParser
from fastapi import FastAPI

from tests.support.knowledge_fake_cloud import FakeCloud
from tests.support.knowledge_stack import (
    official_kb_stack,
    wait_docs,
    write_import_file,
)
from uwork_kernel.api.kb import build_kb_router
from uwork_kernel.knowledge.documents import (
    KB_DOC_NOT_FOUND,
    KB_DOC_RETRY_UNSUPPORTED,
    KB_DOC_TEXT_UNAVAILABLE,
)
from uwork_kernel.knowledge.importer import (
    LOCAL_PARSERS,
    ImportFile,
    OfficialKbApi,
    OfficialKbError,
)
from uwork_kernel.knowledge.service import KbError
from uwork_kernel.platform.runtime_auth import RuntimeAuthState


@pytest.fixture(autouse=True)
def _gateway_auth(monkeypatch: pytest.MonkeyPatch) -> None:
    from uwork_kernel.platform import runtime_auth as auth

    monkeypatch.setattr(
        auth, "current", RuntimeAuthState("login-token", "gateway-token")
    )


@pytest.fixture()
def cloud() -> FakeCloud:
    server = FakeCloud().start()
    try:
        yield server
    finally:
        server.stop()


def _write_png(path: Path) -> None:
    from PIL import Image

    Image.new("RGB", (4, 4), (200, 30, 30)).save(str(path))


def _write_docx(path: Path, paragraphs: list[str], *, image: Path | None = None) -> None:
    from docx import Document

    document = Document()
    for text in paragraphs:
        document.add_paragraph(text)
    if image is not None:
        document.add_picture(str(image))
    document.save(str(path))


def _write_pptx(path: Path, texts: list[str], *, image: Path | None = None) -> None:
    from pptx import Presentation
    from pptx.util import Inches

    presentation = Presentation()
    slide = presentation.slides.add_slide(presentation.slide_layouts[5])
    if slide.shapes.title is not None and texts:
        slide.shapes.title.text = texts[0]
    for index, text in enumerate(texts[1:]):
        box = slide.shapes.add_textbox(Inches(1), Inches(2 + index), Inches(6), Inches(1))
        box.text_frame.text = text
    if image is not None:
        slide.shapes.add_picture(
            str(image), Inches(1), Inches(4), width=Inches(2)
        )
    presentation.save(str(path))


def _write_pdf(path: Path, text: str) -> None:
    content = f"BT /F1 12 Tf 72 720 Td ({text}) Tj ET".encode("latin-1")
    stream = zlib.compress(content)
    objects = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]"
        b" /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
        (
            b"<< /Length " + str(len(stream)).encode() + b" /Filter /FlateDecode >>\nstream\n"
            + stream + b"\nendstream"
        ),
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out = bytearray(b"%PDF-1.4\n")
    offsets = [0]
    for index, body in enumerate(objects, start=1):
        offsets.append(len(out))
        out += f"{index} 0 obj\n".encode() + body + b"\nendobj\n"
    xref_at = len(out)
    out += b"xref\n0 " + str(len(objects) + 1).encode() + b"\n"
    out += b"0000000000 65535 f \n"
    for offset in offsets[1:]:
        out += f"{offset:010d} 00000 n \n".encode()
    out += (
        b"trailer\n<< /Size " + str(len(objects) + 1).encode() + b" /Root 1 0 R >>\n"
        b"startxref\n" + str(xref_at).encode() + b"\n%%EOF\n"
    )
    path.write_bytes(bytes(out))


def _client_for(service: object) -> httpx.AsyncClient:
    app = FastAPI()
    app.include_router(build_kb_router(service))  # type: ignore[arg-type]
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app),
        base_url="http://kernel",
        trust_env=False,
    )


async def test_supported_content_types_matches_registered_parsers(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        body = await stack.service.documents.supported_content_types()
    expected_media = sorted(
        {mime for parser in LOCAL_PARSERS for mime in parser.supported_media_types}
    )
    expected_ext = sorted(
        {ext for parser in LOCAL_PARSERS for ext in parser.supported_extensions()}
    )
    assert body == {"media_types": expected_media, "extensions": expected_ext}


@pytest.mark.parametrize(
    ("filename", "marker"),
    [("含图报告.docx", "Word 正文 Alpha"), ("含图演示.pptx", "PPT 正文 Beta")],
)
async def test_office_parsers_ignore_embedded_images(
    tmp_path: Path, filename: str, marker: str
) -> None:
    """混合型 Office 文档只索引文字：内嵌图片不得产出图片块拖垮整篇文档。"""
    png = tmp_path / "pixel.png"
    _write_png(png)
    path = tmp_path / filename
    if filename.endswith(".docx"):
        _write_docx(path, [marker], image=png)
    else:
        _write_pptx(path, [marker], image=png)
    extensions = Path(filename).suffix
    parser = next(
        item for item in LOCAL_PARSERS if extensions in item.supported_extensions()
    )
    sections = await parser.parse(str(path), filename)
    assert all(isinstance(section.content, TextBlock) for section in sections)
    texts = "\n".join(
        section.content.text
        for section in sections
        if isinstance(section.content, TextBlock)
    )
    assert marker in texts


async def test_delete_document_removes_list_storage_and_raw(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb = await stack.service.create_kb("删文档")
        source = write_import_file(tmp_path, "note.md", "删除测试素材。" * 50)
        runs = await stack.service.import_docs(
            kb.kb_id, [source]
        )
        doc_id = runs[0]["doc_id"]
        await wait_docs(stack.service, kb.kb_id, [doc_id])

        async with _client_for(stack.service) as client:
            deleted = await client.delete(f"/v1/kb/{kb.kb_id}/docs/{doc_id}")
            assert deleted.status_code == 200, deleted.text
            assert deleted.json() == {"doc_id": doc_id}
            missing = await client.delete(f"/v1/kb/{kb.kb_id}/docs/{doc_id}")
            assert missing.status_code == 404
            assert missing.json()["detail"]["code"] == KB_DOC_NOT_FOUND

        assert await stack.service.list_docs(kb.kb_id) == []
        assert (
            await stack.storage.get_knowledge_document(
                stack.account, kb.kb_id, doc_id
            )
            is None
        )
        raw_dir = stack.account_dir / "knowledge_bases" / kb.kb_id / "raw"
        assert not (raw_dir / doc_id).exists()
        with pytest.raises(KbError) as exc:
            await stack.service.documents.delete_document(kb.kb_id, doc_id)
        assert exc.value.code == KB_DOC_NOT_FOUND


async def test_document_content_matches_uploaded_bytes(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    content = "原件字节一致性 Alpha\n".encode() * 20
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb = await stack.service.create_kb("原件")
        source = write_import_file(tmp_path, "content.md", content)
        runs = await stack.service.import_docs(
            kb.kb_id, [source]
        )
        doc_id = runs[0]["doc_id"]

        raw, media_type, disposition = (
            await stack.service.documents.document_content(kb.kb_id, doc_id)
        )
        assert raw == content
        assert media_type.startswith("text/markdown")
        assert "content.md" in disposition

        async with _client_for(stack.service) as client:
            response = await client.get(
                f"/v1/kb/{kb.kb_id}/docs/{doc_id}/content"
            )
            assert response.status_code == 200, response.text
            assert response.content == content
            assert response.headers["content-type"].startswith("text/markdown")
            assert "content.md" in response.headers["content-disposition"]
            assert response.headers["x-content-type-options"] == "nosniff"
            missing = await client.get(
                f"/v1/kb/{kb.kb_id}/docs/missing/content"
            )
            assert missing.status_code == 404
            assert missing.json()["detail"]["code"] == KB_DOC_NOT_FOUND


async def test_document_text_view_matches_official_parser(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    docx_path = tmp_path / "报告.docx"
    _write_docx(docx_path, ["第一段正文 AlphaMark", "第二段正文 BetaMark"])
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb = await stack.service.create_kb("文本视图")
        source = ImportFile(path=docx_path, filename="报告.docx")
        runs = await stack.service.import_docs(
            kb.kb_id, [source]
        )
        doc_id = runs[0]["doc_id"]
        settled = (await wait_docs(stack.service, kb.kb_id, [doc_id]))[0]
        assert settled["state"] == "ready", settled["error_detail"]

        body = await stack.service.documents.document_text(kb.kb_id, doc_id)
        sections = await WordParser(include_image=False).parse(
            str(docx_path), "报告.docx"
        )
        expected = "\n\n".join(
            section.content.text
            for section in sections
            if isinstance(section.content, TextBlock)
        )
        assert body["text"] == expected
        assert body["text_size"] == len(expected.encode("utf-8"))
        assert "第一段正文 AlphaMark" in body["text"]


async def test_document_text_plain_utf8_and_unsupported(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb = await stack.service.create_kb("文本")
        text = "# 标题\n正文内容"
        plain = write_import_file(tmp_path, "说明.md", text)
        runs = await stack.service.import_docs(
            kb.kb_id, [plain]
        )
        body = await stack.service.documents.document_text(
            kb.kb_id, runs[0]["doc_id"]
        )
        assert body == {"text": text, "text_size": len(text.encode("utf-8"))}

        binary = write_import_file(tmp_path, "data.bin", b"\x00\x01\x02")
        runs = await stack.service.import_docs(
            kb.kb_id, [binary]
        )
        async with _client_for(stack.service) as client:
            response = await client.get(
                f"/v1/kb/{kb.kb_id}/docs/{runs[0]['doc_id']}/text"
            )
            assert response.status_code == 404
            assert response.json()["detail"]["code"] == KB_DOC_TEXT_UNAVAILABLE


async def test_retry_failed_document_creates_new_id_searchable(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb = await stack.service.create_kb("重试")
        broken = write_import_file(tmp_path, "broken.pdf", b"\x00\x01 not a pdf")
        runs = await stack.service.import_docs(
            kb.kb_id, [broken]
        )
        old_id = runs[0]["doc_id"]
        failed = (await wait_docs(stack.service, kb.kb_id, [old_id]))[0]
        assert failed["state"] == "failed"
        assert failed["error_code"] == "unreadable"

        raw = stack.account_dir / "knowledge_bases" / kb.kb_id / "raw" / old_id
        assert raw.is_file()
        _write_pdf(raw, "RetryMark retry material " * 80)

        result = await stack.service.documents.retry_document(kb.kb_id, old_id)
        new_id = str(result["doc_id"])
        assert new_id and new_id != old_id
        assert result["state"] == "processing"
        settled = (await wait_docs(stack.service, kb.kb_id, [new_id]))[0]
        assert settled["state"] == "ready", settled["error_detail"]
        hits = await stack.service.search(kb.kb_id, "RetryMark")
        assert hits and all(hit["document_id"] == new_id for hit in hits)
        raw_dir = stack.account_dir / "knowledge_bases" / kb.kb_id / "raw"
        assert not (raw_dir / old_id).exists()
        assert (raw_dir / new_id).is_file()
        listed = await stack.service.list_docs(kb.kb_id)
        assert [row["doc_id"] for row in listed] == [new_id]


async def test_retry_rejects_missing_source_file(
    tmp_path: Path, cloud: FakeCloud
) -> None:
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb = await stack.service.create_kb("重试拒绝")
        broken = write_import_file(tmp_path, "broken.pdf", b"\x00\x01 not a pdf")
        runs = await stack.service.import_docs(
            kb.kb_id, [broken]
        )
        old_id = runs[0]["doc_id"]
        await wait_docs(stack.service, kb.kb_id, [old_id])
        raw = stack.account_dir / "knowledge_bases" / kb.kb_id / "raw" / old_id
        raw.unlink()
        with pytest.raises(KbError) as exc:
            await stack.service.documents.retry_document(kb.kb_id, old_id)
        assert exc.value.code == KB_DOC_RETRY_UNSUPPORTED
        assert await stack.service.list_docs(kb.kb_id)


async def test_retry_keeps_original_when_reupload_fails(
    tmp_path: Path, cloud: FakeCloud, monkeypatch: pytest.MonkeyPatch
) -> None:
    """重传失败时旧文档、向量与源文件必须保留（不得先删后传）。"""
    async with official_kb_stack(tmp_path, cloud) as stack:
        kb = await stack.service.create_kb("重试保留")
        broken = write_import_file(tmp_path, "broken.pdf", b"\x00\x01 not a pdf")
        runs = await stack.service.import_docs(
            kb.kb_id, [broken]
        )
        old_id = runs[0]["doc_id"]
        await wait_docs(stack.service, kb.kb_id, [old_id])

        async def _fail_upload(*args: object, **kwargs: object) -> dict[str, object]:
            raise OfficialKbError(503, "官方知识库调用失败")

        monkeypatch.setattr(OfficialKbApi, "upload_document", _fail_upload)

        with pytest.raises(KbError):
            await stack.service.documents.retry_document(kb.kb_id, old_id)

        listed = await stack.service.list_docs(kb.kb_id)
        assert [row["doc_id"] for row in listed] == [old_id]
        raw = stack.account_dir / "knowledge_bases" / kb.kb_id / "raw" / old_id
        assert raw.is_file()
