import { App as AntdApp } from "antd";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnifiedPreview, type PreviewSource } from "../preview/UnifiedPreview";

const pdfState = vi.hoisted(() => ({
  mode: "reject" as "reject" | "pages",
  pages: 1,
  activeRender: false,
  holdFirstRender: false,
  cancels: 0,
}));

vi.mock("pdfjs-dist", () => ({
  GlobalWorkerOptions: { workerSrc: "" },
  getDocument: () => {
    if (pdfState.mode === "reject") {
      return { promise: Promise.reject(new Error("pdf unavailable")) };
    }
    const page = {
      getViewport: ({ scale }: { scale: number }) => ({ width: 100 * scale, height: 120 * scale }),
      render: () => {
        if (pdfState.activeRender) {
          throw new Error("Cannot use the same canvas during multiple render() operations");
        }
        pdfState.activeRender = true;
        if (pdfState.holdFirstRender) {
          pdfState.holdFirstRender = false;
          let rejectTask: (error: Error) => void = () => {};
          const promise = new Promise<void>((_resolve, reject) => {
            rejectTask = reject;
          }).finally(() => {
            pdfState.activeRender = false;
          });
          let cancelled = false;
          return {
            promise,
            cancel: () => {
              if (cancelled) return;
              cancelled = true;
              pdfState.cancels += 1;
              rejectTask(new Error("RenderingCancelledException"));
            },
          };
        }
        const promise = Promise.resolve().finally(() => {
          pdfState.activeRender = false;
        });
        return { promise, cancel: () => {} };
      },
      getTextContent: async () => ({ items: [{ str: "PDF 提取文本" }] }),
    };
    return {
      promise: Promise.resolve({
        numPages: pdfState.pages,
        getPage: async () => page,
        destroy: async () => {},
      }),
    };
  },
}));

vi.mock("docx-preview", () => ({
  renderAsync: async (_blob: unknown, host: HTMLElement) => {
    const image = document.createElement("img");
    host.appendChild(image);
  },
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
  pdfState.mode = "reject";
  pdfState.pages = 1;
  pdfState.activeRender = false;
  pdfState.holdFirstRender = false;
  pdfState.cancels = 0;
  Object.defineProperty(window, "devicePixelRatio", { value: 1, configurable: true });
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

  it("提供 toolbarContainer 时工具栏 Portal 到宿主容器，预览区内不再渲染工具栏", async () => {
    installFetch("纯文本内容");
    const host = document.createElement("div");
    document.body.appendChild(host);
    renderPreview({ toolbarContainer: host });
    expect(await screen.findByText("纯文本内容")).toBeInTheDocument();
    expect(host.querySelector('.uw-preview-toolbar[role="toolbar"]')).not.toBeNull();
    expect(document.querySelector(".uw-preview .uw-preview-toolbar")).toBeNull();
    expect(host.querySelector("button")).not.toBeNull();
    host.remove();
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

  it("图片型 docx 提取文字为空：文字视图不再死转圈，提示不支持并保留下载", async () => {
    installFetch("docx-binary");
    const onDownload = vi.fn();
    renderPreview({
      source: {
        filename: "扫描件.docx",
        mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        previewUrl: "uwork-preview://kb/kb-1/doc-5?session=s1",
      },
      onDownload,
    });
    await screen.findByRole("button", { name: "文本视图" });
    await waitFor(() => {
      expect(document.querySelector(".uw-preview-docx img")).not.toBeNull();
    });
    fireEvent.click(screen.getByRole("button", { name: "文本视图" }));
    expect(await screen.findByText("此格式暂不支持在线查看")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下载" })).toBeInTheDocument();
    expect(screen.queryByText("正在加载文字视图…")).toBeNull();
  });

  it("旧版 .doc/.ppt 回落文字视图并提示不支持在线查看，保留下载", async () => {
    installFetch("legacy-binary");
    const onDownload = vi.fn();
    renderPreview({
      source: {
        filename: "旧文档.doc",
        mime: "application/msword",
        previewUrl: "uwork-preview://kb/kb-1/doc-6?session=s1",
      },
      onDownload,
    });
    expect(await screen.findByText("此格式暂不支持在线查看")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "复制" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    expect(onDownload).toHaveBeenCalled();
  });

  it("渲染失败且文字视图也不可用时：提示不支持并保留下载", async () => {
    installFetch("pdf-bytes", null);
    const onDownload = vi.fn();
    renderPreview({
      source: {
        filename: "报告.pdf",
        mime: "application/pdf",
        previewUrl: "uwork-preview://kb/kb-1/doc-7?session=s1",
        textUrl: "uwork-preview://kb/kb-1/doc-7?session=s1&view=text",
      },
      onDownload,
    });
    expect(await screen.findByText("此格式暂不支持在线查看")).toBeInTheDocument();
    expect(screen.getByText("预览渲染失败，已切换为文字视图")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "下载" }));
    expect(onDownload).toHaveBeenCalled();
  });

  it("文字视图端点失败时回落本地提取文本", async () => {
    installFetch("本地兜底文本", null);
    renderPreview({
      source: {
        filename: "说明.txt",
        mime: "text/plain",
        previewUrl: "uwork-preview://kb/kb-1/doc-8?session=s1",
        textUrl: "uwork-preview://kb/kb-1/doc-8?session=s1&view=text",
      },
    });
    await screen.findByRole("button", { name: "文本视图" });
    fireEvent.click(screen.getByRole("button", { name: "文本视图" }));
    await waitFor(() => {
      expect(document.querySelector(".uw-preview-text-view")?.textContent).toContain("本地兜底文本");
    });
    expect(screen.queryByText("此格式暂不支持在线查看")).toBeNull();
  });

  it("宿主 copyText 失败时回落本地提取文本复制", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    installFetch("本地正文");
    renderPreview({
      source: {
        ...DEFAULT_SOURCE,
        copyText: async () => { throw new Error("host copy failed"); },
      },
    });
    await screen.findByText("本地正文");
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("本地正文"));
  });

  it("PDF 多页：页面套纸张容器，分页条可翻页", async () => {
    pdfState.mode = "pages";
    pdfState.pages = 3;
    installFetch("pdf-bytes");
    renderPreview({
      source: {
        filename: "报告.pdf",
        mime: "application/pdf",
        previewUrl: "uwork-preview://kb/kb-1/doc-11?session=s1",
      },
    });
    expect(await screen.findByText("第 1 / 3 页")).toBeInTheDocument();
    expect(document.querySelector(".uw-preview-pdf-page canvas")).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(await screen.findByText("第 2 / 3 页")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "上一页" }));
    expect(await screen.findByText("第 1 / 3 页")).toBeInTheDocument();
  });

  it("PDF 渲染中翻页会取消旧渲染并串行执行，不因同画布并发渲染回落失败界面", async () => {
    pdfState.mode = "pages";
    pdfState.pages = 2;
    pdfState.holdFirstRender = true;
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
    installFetch("pdf-bytes");
    renderPreview({
      source: {
        filename: "报告.pdf",
        mime: "application/pdf",
        previewUrl: "uwork-preview://kb/kb-1/doc-12?session=s1",
      },
    });
    expect(await screen.findByText("第 1 / 2 页")).toBeInTheDocument();
    await waitFor(() => expect(pdfState.activeRender).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(await screen.findByText("第 2 / 2 页")).toBeInTheDocument();
    await waitFor(() => expect(pdfState.cancels).toBe(1));
    await waitFor(() => expect(pdfState.activeRender).toBe(false));
    expect(screen.queryByText("预览渲染失败，已切换为文字视图")).toBeNull();
  });

  it("PDF 按容器宽度（扣除纸张边框）与设备像素比渲染画布", async () => {
    pdfState.mode = "pages";
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({} as CanvasRenderingContext2D);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(152);
    Object.defineProperty(window, "devicePixelRatio", { value: 2, configurable: true });
    installFetch("pdf-bytes");
    renderPreview({
      source: {
        filename: "报告.pdf",
        mime: "application/pdf",
        previewUrl: "uwork-preview://kb/kb-1/doc-13?session=s1",
      },
    });
    await waitFor(() => {
      const canvas = document.querySelector(".uw-preview-pdf-page canvas") as HTMLCanvasElement | null;
      expect(canvas?.style.width).toBe("150px");
      expect(canvas?.style.height).toBe("180px");
      expect(canvas?.width).toBe(300);
      expect(canvas?.height).toBe(360);
    });
  });

  it("PDF 预览态（工作区无 copyText）也可复制：按需提取文本", async () => {
    pdfState.mode = "pages";
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    installFetch("pdf-bytes");
    renderPreview({
      source: {
        filename: "报告.pdf",
        mime: "application/pdf",
        previewUrl: "uwork-preview://attachment/att-1?session=s2",
      },
    });
    expect(await screen.findByRole("button", { name: "复制" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("PDF 提取文本"));
  });

  it("超长文本按上限截断渲染并提示下载查看完整内容", async () => {
    const big = "甲".repeat(90_000);
    installFetch(big);
    const { container } = renderPreview({
      source: {
        filename: "长文.txt",
        mime: "text/plain",
        previewUrl: "uwork-preview://kb/kb-1/doc-9?session=s1",
      },
    });
    expect(await screen.findByText("文件较大，仅显示前部分内容，下载可查看完整内容")).toBeInTheDocument();
    const rendered = container.querySelector(".uw-preview-text code")?.textContent ?? "";
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThan(big.length);
  });

  it("HTML 内 <style> 整体剥离，不存活外链样式", async () => {
    const html = '<style>@import url(https://evil.example/x.css); body{background:url(https://evil.example/a.png)}</style><h1>标题</h1>';
    installFetch(html);
    renderPreview({
      source: {
        filename: "page.html",
        mime: "text/html",
        previewUrl: "uwork-preview://kb/kb-1/doc-10?session=s1",
      },
    });
    expect(await screen.findByText("标题")).toBeInTheDocument();
    const preview = document.querySelector(".uw-preview");
    expect(preview?.querySelector("style")).toBeNull();
    expect(preview?.querySelector(".uw-preview-richtext")?.innerHTML ?? "").not.toContain("@import");
  });
});
