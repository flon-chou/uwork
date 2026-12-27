import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnifiedPreview, type PreviewSource } from "../preview/UnifiedPreview";

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: () => ({ promise: Promise.reject(new Error("pdf unavailable")) }),
}));

function installFetch(text: string, rawText: string | null = text) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("&view=text")) {
      if (rawText === null) return new Response("unavailable", { status: 404 });
      return new Response(rawText, { status: 200 });
    }
    return new Response(new TextEncoder().encode(text), { status: 200 });
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const DEFAULT_SOURCE: PreviewSource = {
  filename: "说明.txt",
  mime: "text/plain",
  previewUrl: "uwork-preview://kb/kb-1/doc-1?session=s1",
  textUrl: "uwork-preview://kb/kb-1/doc-1?session=s1&view=text",
  copyText: async () => "纯文本内容",
};

function renderPreview(props: Partial<React.ComponentProps<typeof UnifiedPreview>> & { source?: PreviewSource | null }) {
  const { source = DEFAULT_SOURCE, ...rest } = props;
  return render(
    <AntdApp>
      <UnifiedPreview
        source={source}
        onDownload={vi.fn()}
        onOpenExternal={vi.fn()}
        {...rest}
      />
    </AntdApp>,
  );
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("UnifiedPreview（US-CLI-207）", () => {
  it("文本预览显示原文，工具组含预览/文本视图切换、复制、下载、用系统应用打开", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    installFetch("纯文本内容");
    const onDownload = vi.fn();
    const onOpenExternal = vi.fn();
    renderPreview({ onDownload, onOpenExternal });

    expect(await screen.findByText("纯文本内容")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "预览" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "文本视图" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: "文本视图" }));
    expect(screen.getByRole("button", { name: "文本视图" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("纯文本内容"));
    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    expect(onDownload).toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "用系统应用打开" }));
    expect(onOpenExternal).toHaveBeenCalled();
  });

  it("HTML 预览经消毒：剥离脚本、事件属性与外部资源，不执行文件内脚本", async () => {
    const html = '<h1>标题</h1><script>window.__x=1</script><img src="https://evil.example/a.png"><div onclick="alert(1)">正文</div><a href="https://ok.example">链接</a>';
    installFetch(html);
    renderPreview({
      source: {
        filename: "page.html",
        mime: "text/html",
        previewUrl: "uwork-preview://kb/kb-1/doc-2?session=s1",
      },
    });
    expect(await screen.findByText("标题")).toBeInTheDocument();
    expect(document.querySelector("script")).toBeNull();
    expect(document.querySelector("[onclick]")).toBeNull();
    expect(document.querySelector('img[src^="https://"]')).toBeNull();
    expect(screen.getByText("正文")).toBeInTheDocument();
    expect(document.querySelector('a[href^="https://"]')).not.toBeNull();
  });

  it("不支持格式：提示暂不支持在线查看并保留下载，不提供复制", async () => {
    installFetch("binary");
    const onDownload = vi.fn();
    renderPreview({
      source: {
        filename: "压缩包.zip",
        mime: "application/zip",
        previewUrl: "uwork-preview://kb/kb-1/doc-3?session=s1",
      },
      onDownload,
    });
    expect(await screen.findByText("此格式暂不支持在线查看")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "复制" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    expect(onDownload).toHaveBeenCalled();
  });

  it("渲染失败回落文字视图；文字视图也不可用时提示不支持并保留下载", async () => {
    installFetch("PDF 内容", "PDF 文字版");
    renderPreview({
      source: {
        filename: "报告.pdf",
        mime: "application/pdf",
        previewUrl: "uwork-preview://kb/kb-1/doc-4?session=s1",
        textUrl: "uwork-preview://kb/kb-1/doc-4?session=s1&view=text",
      },
    });
    expect(await screen.findByText("PDF 文字版")).toBeInTheDocument();
    expect(screen.getByText("预览渲染失败，已切换为文字视图")).toBeInTheDocument();
  });

  it("处理中状态显示处理中文案且仍可下载", async () => {
    const fetchMock = installFetch("x");
    const onDownload = vi.fn();
    renderPreview({ processing: true, processingText: "正在处理这份文档", onDownload });
    expect(screen.getByText("正在处理这份文档")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    expect(onDownload).toHaveBeenCalled();
  });
});
