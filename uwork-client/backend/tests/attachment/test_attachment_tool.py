"""官方 Toolkit read_attachment 判据（Task 8；设计 §13.3/§13.5）。

计划 Step 1 红测形状保留（caps_output_and_requires_range）；另覆盖：action 仅
metadata/text/data（非法 action 拒绝）、range 为字节 [start,end) 且
end≤start+上限（超出明确要求缩小）、encoding 仅 utf-8（含非 UTF-8 字节拒绝）、
metadata 不含路径、hard deny 优先于一切（.pem 不可读）、stale 身份拒绝、
跨 session owner 拒绝、data 返回官方 DataBlock、附件域不注入规则（中间件仅余
系统提示段；官方只读快路径全档放行）、跨会话附件不可见。

策略面用真实 ``PathPolicy``（单源）或版本可控测试桩注入；权限判定全部经官方
``PermissionEngine.check_permission`` 真实评估，不自研判定。
"""

from __future__ import annotations

import base64
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

from agentscope.message import DataBlock, TextBlock, ToolResultState
from agentscope.permission import (
    AdditionalWorkingDirectory,
    PermissionBehavior,
    PermissionContext,
    PermissionEngine,
    PermissionMode,
)
from agentscope.rag import PDFParser
from agentscope.tool import ToolChunk

from tests.support.schema import create_platform_schema
from uwork_kernel.attachment.policy import (
    AttachmentPolicyMiddleware,
    build_attachment_assembly,
)
from uwork_kernel.attachment.service import AttachmentService, PathPolicy
from uwork_kernel.attachment.store import AttachmentStore
from uwork_kernel.attachment.tool import (
    ATTACHMENT_OUTPUT_LIMIT_BYTES,
    ReadAttachmentTool,
    build_attachment_tool_factory,
)

ACCOUNT = "qz4m2xk7ab3c"


def _service(tmp_path: Path, **kwargs: Any) -> AttachmentService:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    return AttachmentService(db_path=db, account_id=ACCOUNT, **kwargs)


def _inside_file(tmp_path: Path, name: str = "large.txt", size: int = 0) -> Path:
    root = tmp_path / "space"
    root.mkdir(exist_ok=True)
    path = root / name
    path.write_bytes(b"a" * size if size else b"hello attachment")
    return path


def _state(session_id: str = "s-1") -> SimpleNamespace:
    return SimpleNamespace(session_id=session_id)


def _text_of(chunk: ToolChunk) -> str:
    text = chunk.content[0].text
    assert isinstance(text, str)
    return text


def _read_args(attachment_id: str, start: int = 0, end: int = 4) -> dict[str, Any]:
    return {
        "attachment_id": attachment_id, "action": "text",
        "range": {"start": start, "end": end}, "encoding": "utf-8",
    }


# ---------------------------------------------------------------------------
# 计划 Step 1 红测形状（保留）
# ---------------------------------------------------------------------------


async def test_read_attachment_caps_output_and_requires_range(tmp_path: Path) -> None:
    root = tmp_path / "space"
    root.mkdir()
    path = root / "large.txt"
    path.write_bytes(b"a" * (1024 * 1024 + 1))
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    service = AttachmentService(
        db_path=db, account_id=ACCOUNT, execution_root=root,
    )
    attachment = await service.register(("session", "s-1"), str(path), "device")
    tool = ReadAttachmentTool(service=service)
    state = SimpleNamespace(session_id="s-1")

    too_large = await tool.call(
        attachment_id=attachment.attachment_id, action="text",
        range=None, encoding="utf-8", _agent_state=state,
    )
    assert too_large.state == ToolResultState.ERROR
    assert "range" in too_large.content[0].text

    page = await tool.call(
        attachment_id=attachment.attachment_id, action="text",
        range={"start": 0, "end": 1024 * 1024},
        encoding="utf-8", _agent_state=state,
    )
    assert page.state == ToolResultState.SUCCESS
    assert len(page.content[0].text.encode("utf-8")) <= 1024 * 1024


# ---------------------------------------------------------------------------
# 输入面：action / range / encoding
# ---------------------------------------------------------------------------


async def test_action_is_limited_to_metadata_text_data(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path / "space")
    added = await service.register(
        ("session", "s-1"), str(_inside_file(tmp_path)), "device"
    )
    tool = ReadAttachmentTool(service=service)

    ocr = await tool.call(
        attachment_id=added.attachment_id, action="ocr",
        range={"start": 0, "end": 4}, encoding="utf-8", _agent_state=_state(),
    )
    assert ocr.state == ToolResultState.ERROR
    assert "action" in ocr.content[0].text


async def test_range_is_byte_interval_capped_by_limit(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path / "space")
    path = _inside_file(tmp_path, "page.txt", size=4096)
    added = await service.register(("session", "s-1"), str(path), "device")
    tool = ReadAttachmentTool(service=service)
    state = _state()

    oversized = await tool.call(
        attachment_id=added.attachment_id, action="text",
        range={"start": 0, "end": ATTACHMENT_OUTPUT_LIMIT_BYTES + 1},
        encoding="utf-8", _agent_state=state,
    )
    assert oversized.state == ToolResultState.ERROR
    assert "range" in oversized.content[0].text

    slice_read = await tool.call(
        attachment_id=added.attachment_id, action="text",
        range={"start": 2, "end": 7}, encoding="utf-8", _agent_state=state,
    )
    assert slice_read.state == ToolResultState.SUCCESS
    assert _text_of(slice_read) == path.read_bytes()[2:7].decode("utf-8")


async def test_encoding_only_utf8(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path / "space")
    added = await service.register(
        ("session", "s-1"), str(_inside_file(tmp_path)), "device"
    )
    tool = ReadAttachmentTool(service=service)

    latin = await tool.call(
        attachment_id=added.attachment_id, action="text",
        range={"start": 0, "end": 4}, encoding="latin-1", _agent_state=_state(),
    )
    assert latin.state == ToolResultState.ERROR
    assert "utf-8" in latin.content[0].text

    non_utf8 = tmp_path / "space" / "binary.txt"
    non_utf8.write_bytes(b"\xff\xfe\x00bad")
    binary = await service.register(("session", "s-1"), str(non_utf8), "device")
    decoded = await tool.call(
        attachment_id=binary.attachment_id, action="text",
        range={"start": 0, "end": 4}, encoding="utf-8", _agent_state=_state(),
    )
    assert decoded.state == ToolResultState.ERROR
    assert "utf-8" in decoded.content[0].text


async def test_metadata_omits_path(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path / "space")
    path = _inside_file(tmp_path)
    added = await service.register(("session", "s-1"), str(path), "device")
    tool = ReadAttachmentTool(service=service)

    meta = await tool.call(
        attachment_id=added.attachment_id, action="metadata",
        range=None, encoding=None, _agent_state=_state(),
    )
    assert meta.state == ToolResultState.SUCCESS
    rendered = _text_of(meta)
    view = json.loads(rendered)
    assert view["attachment_id"] == added.attachment_id
    assert view["name"] == path.name
    assert str(path) not in rendered
    assert "real_path" not in view


async def test_data_action_returns_official_data_block(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path / "space")
    space = tmp_path / "space"
    space.mkdir(exist_ok=True)
    path = space / "blob.bin"
    path.write_bytes(bytes(range(64)) * 4)
    added = await service.register(("session", "s-1"), str(path), "device")
    tool = ReadAttachmentTool(service=service)

    chunk = await tool.call(
        attachment_id=added.attachment_id, action="data",
        range={"start": 0, "end": 64}, encoding=None, _agent_state=_state(),
    )
    assert chunk.state == ToolResultState.SUCCESS
    block = chunk.content[0]
    assert isinstance(block, DataBlock)
    assert base64.b64decode(block.source.data) == path.read_bytes()[:64]


# ---------------------------------------------------------------------------
# 每次调用重验：account / session owner / 身份 / 策略（hard deny 优先）
# ---------------------------------------------------------------------------


async def test_hard_deny_takes_precedence_pem_unreadable(tmp_path: Path) -> None:
    root = tmp_path / "space"
    root.mkdir()
    pem = root / "server.pem"
    pem.write_bytes(b"PRIVATE KEY")
    service = _service(tmp_path, execution_root=root)
    added = await service.register(("session", "s-1"), str(pem), "device")
    assert added.status == "denied"
    tool = ReadAttachmentTool(service=service)

    chunk = await tool.call(**_read_args(added.attachment_id), _agent_state=_state())
    assert chunk.state == ToolResultState.DENIED
    assert _text_of(chunk) != "PRIVATE KEY"


async def test_stale_identity_rejected_on_every_call(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path / "space")
    path = _inside_file(tmp_path)
    added = await service.register(("session", "s-1"), str(path), "device")
    tool = ReadAttachmentTool(service=service)

    path.write_bytes(b"totally different content")
    chunk = await tool.call(**_read_args(added.attachment_id), _agent_state=_state())
    assert chunk.state == ToolResultState.ERROR
    assert service.get(added.attachment_id).status == "stale"


async def test_cross_session_owner_rejected(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path / "space")
    added = await service.register(
        ("session", "s-1"), str(_inside_file(tmp_path)), "device"
    )
    tool = ReadAttachmentTool(service=service)

    chunk = await tool.call(**_read_args(added.attachment_id), _agent_state=_state("s-2"))
    assert chunk.state == ToolResultState.DENIED
    assert service.get(added.attachment_id).status != "stale"


async def test_unknown_account_scoped_id_rejected(tmp_path: Path) -> None:
    service = _service(tmp_path, execution_root=tmp_path / "space")
    tool = ReadAttachmentTool(service=service)
    chunk = await tool.call(**_read_args("missing"), _agent_state=_state())
    assert chunk.state == ToolResultState.ERROR


# ---------------------------------------------------------------------------
# 权限面减法：附件域不注入规则（官方只读快路径）
# ---------------------------------------------------------------------------


def _context(execution_root: Path) -> PermissionContext:
    context = PermissionContext(mode=PermissionMode.ACCEPT_EDITS)
    context.working_directories[str(execution_root)] = AdditionalWorkingDirectory(
        path=str(execution_root), source="session"
    )
    return context


async def test_middleware_no_longer_injects_rules(tmp_path: Path) -> None:
    """附件域退出 PermissionEngine：中间件仅余系统提示段，无规则注入覆写。"""
    middleware = AttachmentPolicyMiddleware(
        store=AttachmentStore(tmp_path / "a.db"),
        policy=PathPolicy(execution_root=None),
        account_id=ACCOUNT,
        session_id="s-1",
    )
    # 官方 MiddlewareBase 自带 on_reply 默认实现：断言本类不再覆写注入面。
    assert "on_reply" not in type(middleware).__dict__
    assert "_apply" not in type(middleware).__dict__
    assert not hasattr(middleware, "_apply")
    prompt = await middleware.on_system_prompt(agent=None, current_prompt="base")
    assert prompt.startswith("base") and "附件使用" in prompt


async def test_official_engine_allows_read_attachment_without_rules(
    tmp_path: Path,
) -> None:
    """根外附件（上传即同意）：无规则注入时官方引擎只读快路径直接放行。"""
    root = tmp_path / "space"
    root.mkdir()
    service = _service(tmp_path, execution_root=root)
    outside = tmp_path / "outside.txt"
    outside.write_text("secret?", encoding="utf-8")
    added = await service.register(("session", "s-1"), str(outside), "device")
    assert added.status == "ready"
    tool = ReadAttachmentTool(service=service)
    tool_input = {
        "attachment_id": added.attachment_id, "action": "text",
        "range": {"start": 0, "end": 4}, "encoding": "utf-8",
    }
    decision = await PermissionEngine(_context(root)).check_permission(tool, tool_input)
    assert decision.behavior == PermissionBehavior.ALLOW


# ---------------------------------------------------------------------------
# 装配工厂形状
# ---------------------------------------------------------------------------


async def test_build_attachment_tool_factory_resolves_per_session(
    tmp_path: Path,
) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    built: list[str] = []

    async def resolver(
        user_id: str, agent_id: str, session_id: str
    ) -> AttachmentService:
        built.append(session_id)
        return AttachmentService(
            db_path=db, account_id=ACCOUNT, execution_root=tmp_path / "space"
        )

    factory = build_attachment_tool_factory(resolver)
    tools = await factory("user", "agent", "s-1")
    assert built == ["s-1"]
    assert len(tools) == 1
    tool = tools[0]
    assert isinstance(tool, ReadAttachmentTool)
    assert tool.name == "read_attachment"
    assert tool.is_read_only is True
    assert tool.is_state_injected is True


async def test_build_attachment_assembly_wires_policy_and_tools(
    tmp_path: Path,
) -> None:
    db = tmp_path / "platform.db"
    create_platform_schema(db)
    spaces = SimpleNamespace(policy_inputs=lambda workspace_id: None)

    async def _workspace_id_of(
        _user_id: str, _agent_id: str, _session_id: str
    ) -> str | None:
        return "uwdraft-x"

    assembly = build_attachment_assembly(ACCOUNT, db, spaces, _workspace_id_of)
    middlewares = await assembly.policy(
        "user", "agent", "s-1", SimpleNamespace(workspace_id="uwdraft-x")
    )
    tools = await assembly.tools("user", "agent", "s-1")
    assert len(middlewares) == 1
    assert isinstance(middlewares[0], AttachmentPolicyMiddleware)
    assert len(tools) == 1 and tools[0].name == "read_attachment"


# ---------------------------------------------------------------------------
# 五轮反馈：裸 id 契约与文本视图（attachment_extract 官方解析器桥接）
# ---------------------------------------------------------------------------


async def test_prefixed_attachment_id_rejected_with_bare_id_guidance(
    tmp_path: Path,
) -> None:
    """带 attref_ 前缀入参＝边界错误＋裸 ID 指引（不做前缀剥离兼容）。"""
    service = _service(tmp_path, execution_root=tmp_path / "space")
    path = _inside_file(tmp_path)
    added = await service.register(("session", "s-1"), str(path), "device")
    tool = ReadAttachmentTool(service=service)

    chunk = await tool.call(
        attachment_id=f"attref_{added.attachment_id}", action="metadata",
        range=None, encoding=None, _agent_state=_state(),
    )
    assert chunk.state == ToolResultState.ERROR
    assert "裸 ID" in _text_of(chunk)
    assert added.attachment_id in _text_of(chunk)


def _docx_bytes(path: Path, paragraphs: list[str]) -> None:
    """测试内现造 docx 样本（python-docx 已随官方解析器依赖安装）。"""
    from docx import Document

    document = Document()
    for text in paragraphs:
        document.add_paragraph(text)
    document.save(str(path))


def _pdf_bytes(path: Path, text: str) -> None:
    """测试内现造 pdf 样本（pypdf 已随官方解析器依赖安装）。"""
    from pypdf import PdfWriter

    writer = PdfWriter()
    writer.add_blank_page(width=612, height=792)
    writer.write(str(path))
    # pypdf 写文本用注释对象不便；用官方 PDFParser 可解析的最小样本：
    # 直接以原始内容流写一行文本（ParserBase 只抽文本层）。
    import zlib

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


async def test_office_text_view_returns_parsed_text(tmp_path: Path) -> None:
    """docx/pdf 样本 action=text 返回官方解析器文本视图（裸 id 入参）。"""
    from pypdf import PdfReader

    space = tmp_path / "space"
    space.mkdir()
    docx_path = space / "报告.docx"
    _docx_bytes(docx_path, ["第一段正文", "第二段正文"])
    pdf_path = space / "sample.pdf"
    _pdf_bytes(pdf_path, "hello from pdf")

    service = _service(tmp_path, execution_root=space)
    docx_att = await service.register(("session", "s-1"), str(docx_path), "device")
    pdf_att = await service.register(("session", "s-1"), str(pdf_path), "device")
    tool = ReadAttachmentTool(service=service)

    docx_view = await tool.call(
        attachment_id=docx_att.attachment_id, action="text",
        range={"start": 0, "end": 4096}, encoding=None, _agent_state=_state(),
    )
    assert docx_view.state == ToolResultState.SUCCESS
    assert "第一段正文" in _text_of(docx_view)
    assert "第二段正文" in _text_of(docx_view)

    pdf_view = await tool.call(
        attachment_id=pdf_att.attachment_id, action="text",
        range={"start": 0, "end": 4096}, encoding=None, _agent_state=_state(),
    )
    assert pdf_view.state == ToolResultState.SUCCESS
    assert "hello from pdf" in _text_of(pdf_view)
    # 解析视图与官方解析器直读一致（同款实例，非自研管线）
    direct = await PDFParser().parse(str(pdf_path), "sample.pdf")
    assert _text_of(pdf_view) in "\n\n".join(
        section.content.text for section in direct if isinstance(section.content, TextBlock)
    ) or _text_of(pdf_view) == "\n\n".join(
        section.content.text for section in direct if isinstance(section.content, TextBlock)
    )
    assert len(PdfReader(str(pdf_path)).pages) == 1


async def test_metadata_includes_text_size(tmp_path: Path) -> None:
    """metadata 增 text_size：office＝解析文本字节数；纯文本＝原文字节数。"""
    space = tmp_path / "space"
    space.mkdir()
    docx_path = space / "m.docx"
    _docx_bytes(docx_path, ["元数据视图"])
    plain_path = space / "p.txt"
    plain_path.write_bytes("纯文本字节".encode())

    service = _service(tmp_path, execution_root=space)
    docx_att = await service.register(("session", "s-1"), str(docx_path), "device")
    plain_att = await service.register(("session", "s-1"), str(plain_path), "device")
    tool = ReadAttachmentTool(service=service)

    docx_meta = json.loads(_text_of(await tool.call(
        attachment_id=docx_att.attachment_id, action="metadata",
        range=None, encoding=None, _agent_state=_state(),
    )))
    assert isinstance(docx_meta["text_size"], int) and docx_meta["text_size"] > 0
    plain_meta = json.loads(_text_of(await tool.call(
        attachment_id=plain_att.attachment_id, action="metadata",
        range=None, encoding=None, _agent_state=_state(),
    )))
    assert plain_meta["text_size"] == plain_path.stat().st_size


async def test_text_view_range_paginates_and_caps(tmp_path: Path) -> None:
    """range 作用于文本视图字节：分页切片正确；超 1 MiB 拒绝要求缩小。"""
    space = tmp_path / "space"
    space.mkdir()
    docx_path = space / "paged.docx"
    _docx_bytes(docx_path, ["甲乙丙丁戊己庚辛"])
    service = _service(tmp_path, execution_root=space)
    added = await service.register(("session", "s-1"), str(docx_path), "device")
    tool = ReadAttachmentTool(service=service)

    meta = json.loads(_text_of(await tool.call(
        attachment_id=added.attachment_id, action="metadata",
        range=None, encoding=None, _agent_state=_state(),
    )))
    total = int(meta["text_size"])
    head = _text_of(await tool.call(
        attachment_id=added.attachment_id, action="text",
        range={"start": 0, "end": 6}, encoding=None, _agent_state=_state(),
    ))
    tail = _text_of(await tool.call(
        attachment_id=added.attachment_id, action="text",
        range={"start": 6, "end": total}, encoding=None, _agent_state=_state(),
    ))
    full = _text_of(await tool.call(
        attachment_id=added.attachment_id, action="text",
        range={"start": 0, "end": total}, encoding=None, _agent_state=_state(),
    ))
    assert head.encode("utf-8") == full.encode("utf-8")[:6]
    assert (head + tail).encode("utf-8") == full.encode("utf-8")
    too_large = await tool.call(
        attachment_id=added.attachment_id, action="text",
        range={"start": 0, "end": ATTACHMENT_OUTPUT_LIMIT_BYTES + 1},
        encoding=None, _agent_state=_state(),
    )
    assert too_large.state == ToolResultState.ERROR
    assert "缩小 range" in _text_of(too_large)
