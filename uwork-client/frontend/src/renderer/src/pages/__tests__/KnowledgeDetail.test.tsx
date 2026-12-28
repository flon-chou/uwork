// 知识库详情页与阅读区判据（US-CLI-205）：左列表右阅读区、六类文档分派、
// 预览/原文切换、复制/下载/删除、处理中与失败文案、添加文档直接导入与上限。

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AuthCallResult, KbCard, KbDocRun, KbListResult } from "../../api";
import { KB_COPY, KB_MAX_BATCH_FILES, KB_MAX_FILE_BYTES, docErrorPresentation, docKindOf, docTypeLabel, isCopyableKind } from "../../copy/knowledge";
import { KB_DOCS_POLL_INTERVAL_MS, kbDocsPollInterval } from "../../queries/kb";
import KnowledgeDetailPage from "../knowledge/KnowledgeDetailPage";

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: () => ({ promise: Promise.reject(new Error("pdf render unavailable in test")) }),
}));
vi.mock("docx-preview", () => ({
  renderAsync: () => Promise.reject(new Error("docx render unavailable in test")),
}));
vi.mock("pptx-preview", () => ({
  init: () => { throw new Error("pptx render unavailable in test"); },
}));

const KB_ID = "kb0000000001";
const card: KbCard = {
  kb_id: KB_ID,
  name: "政务档案库",
  description: "整理政务资料",
  doc_count: 4,
  created_at: "2026-12-20T00:00:00Z",
  updated_at: "2026-12-24T00:00:00Z",
  state: "idle",
};

const doc = (overrides: Partial<KbDocRun> = {}): KbDocRun => ({
  doc_id: "doc1",
  filename: "档案A.md",
  size: 2048,
  content_type: "text/markdown",
  state: "ready",
  error_code: null,
  error_detail: null,
  summary: "",
  created_at: "2026-12-24T10:00:00Z",
  updated_at: "2026-12-24T10:00:00Z",
  ...overrides,
});

function ok(body: object = {}): AuthCallResult {
  return { status: 200, body: body as Record<string, unknown> };
}

function stubBridge(options: {
  docs?: KbDocRun[];
  files?: { status?: number; body?: object }[];
  docText?: (docId: string) => AuthCallResult;
  spaces?: { space_id: string; name: string }[];
  allSpaces?: Record<string, unknown>[];
  preview?: (docId: string) => Promise<{ url: string; expires_at: string }>;
  download?: () => Promise<Record<string, unknown>>;
  retry?: () => Promise<AuthCallResult>;
  removeDoc?: () => Promise<AuthCallResult>;
  remove?: () => Promise<AuthCallResult>;
} = {}) {
  const calls = {
    list: vi.fn(async (): Promise<AuthCallResult> => ok({ kbs: [card] })),
    docs: vi.fn(async (): Promise<AuthCallResult> => ok({ docs: options.docs ?? [doc()] })),
    supportedTypes: vi.fn(async (): Promise<AuthCallResult> =>
      ok({ media_types: ["text/markdown", "text/plain", "application/pdf"], extensions: [".md", ".txt", ".pdf"] }),
    ),
    previewDoc: vi.fn(options.preview ?? (async (payload: { doc_id: string }) => ({
      url: `uwork-preview://kb/${KB_ID}/${payload.doc_id}?session=test`,
      expires_at: "2030-01-01T00:00:00Z",
    }))),
    listSpaces: vi.fn(async () => ok({ spaces: options.spaces ?? [] })),
    openDocExternally: vi.fn(async () => ok({ ok: true })),
    docText: vi.fn(async (payload: { doc_id: string }) =>
      options.docText?.(payload.doc_id) ?? ok({ text: `# 档案内容 ${payload.doc_id}`, text_size: 20 }),
    ),
    download: vi.fn(options.download ?? (async () => ({ saved: true, path: "/tmp/a.md", canceled: false }))),
    retryDoc: vi.fn(options.retry ?? (async () => ok({ doc_id: "doc-retry", state: "processing" }))),
    removeDoc: vi.fn(options.removeDoc ?? (async () => ok({ doc_id: "doc1" }))),
    remove: vi.fn(options.remove ?? (async () => ok({ kb_id: KB_ID, removed_docs: 0 }))),
    update: vi.fn(async () => ok({ kb_id: KB_ID, name: "政务档案库", description: "整理政务资料", created_at: "2026-12-20T00:00:00Z" })),
    importDocs: vi.fn(async () => ok({ runs: [{ doc_id: "new1" }] })),
  };
  const workspace = {
    list: vi.fn(async () => ok({ spaces: options.allSpaces ?? [] })),
    listKbs: vi.fn(async () => ok({ kbs: [] })),
    bindKb: vi.fn(async () => ok({ space_id: "sp2", kb_id: KB_ID })),
    unbindKb: vi.fn(async () => ok({ space_id: "sp1", kb_id: KB_ID })),
  };
  vi.stubGlobal("uwork", { kb: calls, workspace });
  Object.defineProperty(URL, "createObjectURL", {
    value: vi.fn(() => "blob:preview"),
    configurable: true,
  });
  Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const match = /uwork-preview:\/\/kb\/[^/]+\/([^?]+)/.exec(url);
    const docId = match ? decodeURIComponent(match[1]) : "";
    const textResult = options.docText?.(docId) ?? ok({ text: `# 档案内容 ${docId}`, text_size: 20 });
    if (url.includes("&view=text")) {
      if (textResult.status !== 200) return new Response("unavailable", { status: 404 });
      return new Response(String(textResult.body.text ?? ""), { status: 200, headers: { "content-type": "text/plain" } });
    }
    if (textResult.status !== 200) {
      return new Response(new TextEncoder().encode("binary"), { status: 200 });
    }
    return new Response(new TextEncoder().encode(String(textResult.body.text ?? "")), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, workspace };
}

function renderDetail(kbId = KB_ID) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <AntdApp>
        <MemoryRouter initialEntries={[`/knowledge/${kbId}`]}>
          <Routes>
            <Route path="/knowledge" element={<div>知识库列表占位</div>} />
            <Route path="/knowledge/:kbId" element={<KnowledgeDetailPage />} />
            <Route path="/settings/billing" element={<div>计费页占位</div>} />
          </Routes>
        </MemoryRouter>
      </AntdApp>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("详情页布局与状态提示", () => {
  it("左文档列表右阅读区；未选文档提示选择", async () => {
    stubBridge({
      docs: [
        doc({ doc_id: "d1", filename: "档案A.md", state: "ready" }),
        doc({ doc_id: "d2", filename: "报告B.pdf", state: "processing", content_type: "application/pdf" }),
        doc({ doc_id: "d3", filename: "坏文件.pdf", state: "failed", error_code: "unreadable", content_type: "application/pdf" }),
      ],
    });
    renderDetail();
    expect(await screen.findByText("政务档案库")).toBeInTheDocument();
    expect(screen.getByText("选择一个文档查看内容")).toBeInTheDocument();
    expect(screen.getByText("档案A.md")).toBeInTheDocument();
    expect(document.querySelector(".uw-kb-doc-sub")).toBeNull();
    expect(screen.queryByText(/2 KB/)).toBeNull();
    expect(screen.getByLabelText("处理中")).toBeInTheDocument();
    expect(screen.getByLabelText("处理失败")).toBeInTheDocument();
    expect(screen.getByPlaceholderText("搜索文档")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "添加文档" })).toBeInTheDocument();
  });

  it("详情页展示只读简介、已绑定工作空间数与文档摘要（文档行只留名称，摘要收进标题栏提示图标）", async () => {
    stubBridge({
      docs: [doc({ doc_id: "d1", filename: "档案A.md", summary: "这份文档介绍了办理流程" })],
      spaces: [{ space_id: "s1", name: "空间甲" }, { space_id: "s2", name: "空间乙" }],
    });
    renderDetail();
    expect(await screen.findByText("整理政务资料")).toBeInTheDocument();
    expect(await screen.findByText("已绑定到 2 个工作空间")).toBeInTheDocument();
    // 左侧文档行只显示名称，不展示摘要与大小/时间
    expect(screen.queryByText("这份文档介绍了办理流程")).toBeNull();
    fireEvent.click(await screen.findByRole("button", { name: "查看文档 档案A.md" }));
    await waitFor(() => {
      expect(document.querySelector(".uw-kb-reader")).not.toBeNull();
    });
    // 摘要不占文档内容显示位置，点击标题栏信息图标查看
    expect(document.querySelector(".uw-kb-reader-body")?.textContent ?? "").not.toContain("这份文档介绍了办理流程");
    fireEvent.click(screen.getByRole("button", { name: "文档摘要" }));
    expect(await screen.findByText("这份文档介绍了办理流程")).toBeInTheDocument();
  });

  it("无简介显示「暂无简介」，不提供简介编辑入口", async () => {
    const original = card;
    vi.stubGlobal("uwork", {
      kb: {
        list: vi.fn(async () => ok({ kbs: [{ ...original, description: "" }] })),
        docs: vi.fn(async () => ok({ docs: [] })),
        supportedTypes: vi.fn(async () => ok({ media_types: [], extensions: [] })),
        listSpaces: vi.fn(async () => ok({ spaces: [] })),
      },
    });
    renderDetail();
    expect(await screen.findByText("暂无简介")).toBeInTheDocument();
    expect(screen.queryByText("编辑简介")).toBeNull();
  });

  it("空文档列表只保留一个「添加文档」入口", async () => {
    stubBridge({ docs: [] });
    renderDetail();
    await screen.findByText("还没有文档");
    expect(screen.getAllByRole("button", { name: "添加文档" })).toHaveLength(1);
  });

  it("文档名搜索本地过滤", async () => {
    stubBridge({ docs: [doc({ doc_id: "d1", filename: "档案A.md" }), doc({ doc_id: "d2", filename: "报告B.pdf", content_type: "application/pdf" })] });
    renderDetail();
    await screen.findByText("档案A.md");
    fireEvent.change(screen.getByPlaceholderText("搜索文档"), { target: { value: "报告" } });
    expect(screen.getByText("报告B.pdf")).toBeInTheDocument();
    expect(screen.queryByText("档案A.md")).toBeNull();
  });
});

describe("文档阅读区六类分派", () => {
  it("Markdown 默认渲染预览，可切原文并复制下载", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { calls } = stubBridge({
      docs: [doc({ doc_id: "d1", filename: "brief.md" })],
      docText: () => ok({ text: "# 原文标题", text_size: 15 }),
    });
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "查看文档 brief.md" }));
    await waitFor(() => expect(document.querySelector(".uw-preview")).not.toBeNull());
    expect(document.querySelector("iframe")).toBeNull();
    expect(screen.getByText("Markdown")).toBeInTheDocument();
    expect(screen.getByText(/2 KB · 添加于 2026-12-24/)).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "复制" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下载" })).toBeInTheDocument();

    const rawButton = screen.getByRole("button", { name: "文本视图" });
    fireEvent.click(rawButton);
    expect(await screen.findByText("# 原文标题")).toBeInTheDocument();
    expect(rawButton).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("# 原文标题"));
    expect(await screen.findByText("已复制")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(calls.download).toHaveBeenCalledWith({ kb_id: KB_ID, doc_id: "d1" }));
    expect(await screen.findByText("已保存")).toBeInTheDocument();
  });

  it("阅读区工具栏挂在标题行右侧，不再单独占用预览上方一行", async () => {
    stubBridge({ docs: [doc({ doc_id: "d1", filename: "brief.md" })] });
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "查看文档 brief.md" }));
    await waitFor(() => {
      expect(document.querySelector(".uw-kb-reader-head .uw-preview-toolbar")).not.toBeNull();
    });
    expect(document.querySelector(".uw-kb-reader-body .uw-preview-toolbar")).toBeNull();
    const head = document.querySelector(".uw-kb-reader-head") as HTMLElement;
    expect(within(head).getByRole("toolbar", { name: "预览工具" })).toBeInTheDocument();
    await waitFor(() => expect(within(head).getByRole("button", { name: "预览" })).toBeInTheDocument());
    for (const name of ["预览", "文本视图", "复制", "下载", "用系统应用打开"]) {
      expect(within(head).getByRole("button", { name })).toBeInTheDocument();
    }
  });

  it("文本显示原文等宽内容并支持复制", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    stubBridge({
      docs: [doc({ doc_id: "d2", filename: "说明.txt", content_type: "text/plain" })],
      docText: () => ok({ text: "纯文本内容", text_size: 15 }),
    });
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "查看文档 说明.txt" }));
    expect(await screen.findByText("纯文本内容")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "原文" })).toBeNull();
    expect(screen.getByRole("button", { name: "复制" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("纯文本内容"));
  });

  it("PDF 走统一预览（pdf.js 自渲染，不再用 iframe）；渲染失败回落文字视图，可系统打开与复制", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const { calls } = stubBridge({
      docs: [doc({ doc_id: "d3", filename: "报告.pdf", content_type: "application/pdf" })],
      docText: () => ok({ text: "PDF 文本视图", text_size: 15 }),
    });
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "查看文档 报告.pdf" }));
    expect(await screen.findByText("PDF 文本视图")).toBeInTheDocument();
    expect(screen.getByText("预览渲染失败，已切换为文字视图")).toBeInTheDocument();
    expect(screen.getByText("PDF")).toBeInTheDocument();
    expect(document.querySelector("iframe")).toBeNull();
    expect(document.querySelector(".uw-preview")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "用系统应用打开" }));
    await waitFor(() =>
      expect(calls.openDocExternally).toHaveBeenCalledWith({ kb_id: KB_ID, doc_id: "d3" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(calls.docText).toHaveBeenCalledWith({ kb_id: KB_ID, doc_id: "d3" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("PDF 文本视图"));
  });

  it("图片直接显示预览且不提供复制", async () => {
    stubBridge({
      docs: [doc({ doc_id: "d4", filename: "照片.png", content_type: "image/png" })],
    });
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "查看文档 照片.png" }));
    const image = await screen.findByAltText("照片.png");
    expect(image.getAttribute("src")).toContain("blob:");
    expect(screen.queryByRole("button", { name: "复制" })).toBeNull();
    expect(screen.getByRole("button", { name: "下载" })).toBeInTheDocument();
  });

  it.each([
    ["方案.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Word"],
    ["表格.xlsx", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "Excel"],
    ["汇报.pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation", "PPT"],
  ])("办公文档 %s 由统一预览渲染并可切文字视图", async (filename, contentType, label) => {
    stubBridge({
      docs: [doc({ doc_id: "d5", filename, content_type: contentType })],
      docText: () => ok({ text: "办公文本内容", text_size: 18 }),
    });
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: `查看文档 ${filename}` }));
    fireEvent.click(await screen.findByRole("button", { name: "文本视图" }));
    expect(await screen.findByText("办公文本内容")).toBeInTheDocument();
    expect(screen.getByText(label)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "复制" })).toBeInTheDocument();
  });

  it("其他格式提示暂不支持在线查看，仅提供下载", async () => {
    stubBridge({
      docs: [doc({ doc_id: "d6", filename: "压缩包.zip", content_type: "application/zip" })],
      docText: () => ({ status: 404, body: { detail: { code: "KB_DOC_TEXT_UNAVAILABLE", message: "此格式暂不支持在线查看" } } }),
    });
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "查看文档 压缩包.zip" }));
    expect(await screen.findByText("此格式暂不支持在线查看")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "复制" })).toBeNull();
    expect(screen.getByRole("button", { name: "下载" })).toBeInTheDocument();
  });
});

describe("处理中、失败与文档操作", () => {
  it("处理中显示提示与下载原件，并可下载", async () => {
    const { calls } = stubBridge({
      docs: [doc({ doc_id: "d7", filename: "处理中.pdf", content_type: "application/pdf", state: "processing" })],
    });
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "查看文档 处理中.pdf" }));
    expect(await screen.findByText("正在处理这份文档，完成后即可查看内容")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    await waitFor(() => expect(calls.download).toHaveBeenCalledWith({ kb_id: KB_ID, doc_id: "d7" }));
  });

  it("失败文档原件照常预览，原因收进提示图标", async () => {
    const { calls } = stubBridge({
      docs: [doc({
        doc_id: "d8",
        filename: "超时.pdf",
        content_type: "application/pdf",
        state: "failed",
        error_code: "timeout",
        error_detail: "TimeoutError: worker timed out",
      })],
      retry: async () => ok({ doc_id: "doc-new", state: "processing" }),
    });
    renderDetail();
    fireEvent.click(await screen.findByRole("button", { name: "查看文档 超时.pdf" }));
    // 错误提示不占据文档原文位置：阅读区照常显示原件内容（PDF 以文字视图呈现）
    expect(await screen.findByText(/档案内容 d8/)).toBeInTheDocument();
    expect(screen.queryByText("这份文档没能处理成功")).toBeNull();
    expect(screen.getByRole("button", { name: "下载" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "处理失败原因" }));
    expect(await screen.findByText("这份文档没能处理成功")).toBeInTheDocument();
    expect(screen.getByText("处理超时，请重试")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /重\s*试/ })).toBeInTheDocument();
    fireEvent.click(screen.getByText("技术详情"));
    expect(await screen.findByText("TimeoutError: worker timed out")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /重\s*试/ }));
    await waitFor(() => expect(calls.retryDoc).toHaveBeenCalledWith({ kb_id: KB_ID, doc_id: "d8" }));
  });

  it("单文档删除走二次确认并调用删除", async () => {
    const { calls } = stubBridge({ docs: [doc({ doc_id: "d9", filename: "待删.md" })] });
    renderDetail();
    await screen.findByText("待删.md");
    fireEvent.click(screen.getByRole("button", { name: "文档操作 待删.md" }));
    fireEvent.click(await screen.findByText("删除"));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("删除「待删.md」？")).toBeInTheDocument();
    expect(within(dialog).getByText("删除后文档和内容一并删除，无法恢复")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(calls.removeDoc).toHaveBeenCalledWith({ kb_id: KB_ID, doc_id: "d9" }));
    expect(await screen.findByText("文档已删除")).toBeInTheDocument();
  });
});

describe("添加文档与上限", () => {
  it("选择文件后直接导入（无外发告知确认门），费用提示收在添加按钮悬停提示", async () => {
    const { calls } = stubBridge();
    renderDetail();
    await screen.findByText("政务档案库");
    const addButton = screen.getByRole("button", { name: "添加文档" });
    // 费用提示不常驻占位，悬停/聚焦添加按钮时以 Tooltip 给出
    expect(screen.queryByText(KB_COPY.addCostNotice)).toBeNull();
    await userEvent.hover(addButton);
    await waitFor(() => expect(screen.getByText(KB_COPY.addCostNotice)).toBeInTheDocument());
    await userEvent.unhover(addButton);
    const input = screen.getByLabelText("选择文档");
    fireEvent.change(input, {
      target: { files: [new File(["hello"], "note.md", { type: "text/markdown" })] },
    });
    await waitFor(() =>
      expect(calls.importDocs).toHaveBeenCalledWith(
        KB_ID,
        [{ filename: "note.md", content: btoa("hello") }],
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByText("添加前请确认")).toBeNull();
    expect(await screen.findByText("已添加 1 份文档，正在处理")).toBeInTheDocument();
  });

  it("超出单文件上限提示文件过大且不进入导入", async () => {
    const { calls } = stubBridge();
    renderDetail();
    await screen.findByText("政务档案库");
    const big = new File(["x"], "big.pdf", { type: "application/pdf" });
    Object.defineProperty(big, "size", { value: KB_MAX_FILE_BYTES + 1 });
    fireEvent.change(screen.getByLabelText("选择文档"), { target: { files: [big] } });
    expect(await screen.findByText("文件过大，请拆分后再添加")).toBeInTheDocument();
    expect(calls.importDocs).not.toHaveBeenCalled();
  });

  it("超出单次数量上限提示分批添加", async () => {
    const { calls } = stubBridge();
    renderDetail();
    await screen.findByText("政务档案库");
    const files = Array.from({ length: KB_MAX_BATCH_FILES + 1 }, (_, index) =>
      new File(["x"], `file-${index}.md`, { type: "text/markdown" }),
    );
    fireEvent.change(screen.getByLabelText("选择文档"), { target: { files } });
    expect(await screen.findByText(`一次最多添加 ${KB_MAX_BATCH_FILES} 份文档，请分批添加`)).toBeInTheDocument();
    expect(calls.importDocs).not.toHaveBeenCalled();
  });

  it("拖入文件同样走添加流程", async () => {
    const { calls } = stubBridge();
    renderDetail();
    await screen.findByText("政务档案库");
    const dropzone = screen.getByTestId("kb-dropzone");
    fireEvent.dragOver(dropzone);
    fireEvent.drop(dropzone, {
      dataTransfer: { files: [new File(["drop"], "drop.md", { type: "text/markdown" })] },
    });
    await waitFor(() =>
      expect(calls.importDocs).toHaveBeenCalledWith(
        KB_ID,
        [{ filename: "drop.md", content: btoa("drop") }],
      ),
    );
  });

  it("选择旧版 .doc / .ppt 时提示不支持并给出另存为指引", async () => {
    const { calls } = stubBridge();
    renderDetail();
    await screen.findByText("政务档案库");
    fireEvent.change(screen.getByLabelText("选择文档"), {
      target: {
        files: [
          new File(["x"], "旧稿.ppt", { type: "application/vnd.ms-powerpoint" }),
          new File(["x"], "方案.doc", { type: "application/msword" }),
        ],
      },
    });
    expect(
      await screen.findByText(
        "暂不支持 旧稿.ppt、方案.doc；旧版 .doc / .ppt 请另存为 .docx / .pptx 后上传",
      ),
    ).toBeInTheDocument();
    expect(calls.importDocs).not.toHaveBeenCalled();
  });
});

describe("类型分派与轮询规则", () => {
  it("六类文档识别与文案表覆盖", () => {
    expect(docKindOf({ filename: "a.md", content_type: "text/markdown" })).toBe("markdown");
    expect(docKindOf({ filename: "a.txt", content_type: "text/plain" })).toBe("text");
    expect(docKindOf({ filename: "a.pdf", content_type: "application/pdf" })).toBe("pdf");
    expect(docKindOf({ filename: "a.png", content_type: "image/png" })).toBe("image");
    expect(docKindOf({ filename: "a.docx", content_type: null })).toBe("word");
    expect(docKindOf({ filename: "a.xlsx", content_type: null })).toBe("excel");
    expect(docKindOf({ filename: "a.pptx", content_type: null })).toBe("ppt");
    expect(docKindOf({ filename: "a.zip", content_type: "application/zip" })).toBe("other");
    expect(docTypeLabel("markdown")).toBe("Markdown");
    expect(isCopyableKind("image")).toBe(false);
    expect(docErrorPresentation("quota")).toEqual({ reason: "积分不足，处理已停止", actions: ["credits"] });
    expect(docErrorPresentation("unknown").actions).toEqual(["retry", "download"]);
  });

  it("存在处理中文档时按 2 秒轮询，全部终态后停止", () => {
    expect(kbDocsPollInterval({ docs: [doc({ state: "processing" })] })).toBe(KB_DOCS_POLL_INTERVAL_MS);
    expect(kbDocsPollInterval({ docs: [doc({ state: "ready" }), doc({ state: "failed" })] })).toBe(false);
    expect(kbDocsPollInterval(undefined)).toBe(false);
  });
});


describe("知识库详情页绑定工作空间入口（US-CLI-206）", () => {
  it("顶栏「绑定工作空间」按钮打开多选弹窗，已绑空间回显并可差异提交", async () => {
    const { workspace } = stubBridge({
      spaces: [{ space_id: "sp1", name: "政务空间" }],
      allSpaces: [
        { id: "sp1", name: "政务空间", kind: "normal", status: "active", owner_type: "account", icon: "doc", color: "seal" },
        { id: "sp2", name: "项目空间", kind: "normal", status: "active", owner_type: "account", icon: "folder", color: "blue" },
        { id: "def", name: "默认空间", kind: "default", status: "active", owner_type: "account" },
      ],
    });
    renderDetail();
    await screen.findByText("政务档案库");
    fireEvent.click(screen.getByRole("button", { name: /绑定工作空间/ }));
    const dialog = await screen.findByRole("dialog", { name: "绑定工作空间 · 政务档案库" });
    const first = await within(dialog).findByRole("checkbox", { name: /政务空间/ });
    expect(first).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: /项目空间/ })).not.toBeChecked();
    expect(within(dialog).queryByText("默认空间")).toBeNull();
    fireEvent.click(within(dialog).getByRole("checkbox", { name: /项目空间/ }));
    fireEvent.click(within(dialog).getByRole("button", { name: /确\s*定/ }));
    await waitFor(() => expect(workspace.bindKb).toHaveBeenCalledWith("sp2", KB_ID));
    expect(workspace.unbindKb).not.toHaveBeenCalled();
  });
});
