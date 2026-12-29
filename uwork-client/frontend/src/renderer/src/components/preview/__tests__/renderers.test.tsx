import { App as AntdApp } from "antd";
import { render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DocxPreview, ExcelPreview, ImagePreview, MarkdownPreview, docxFitScale, pdfFitScale, PptxPreview } from "../renderers";

const pptxState = vi.hoisted(() => ({
  init: vi.fn(),
}));
const docxState = vi.hoisted(() => ({
  renderAsync: vi.fn(),
}));

vi.mock("pptx-preview", () => ({ init: pptxState.init }));
vi.mock("docx-preview", () => ({ renderAsync: docxState.renderAsync }));

vi.mock("xlsx", () => ({
  read: () => ({ SheetNames: [], Sheets: {} }),
  utils: {},
}));

afterEach(() => {
  pptxState.init.mockReset();
  docxState.renderAsync.mockReset();
  window.ResizeObserver = ORIGINAL_RESIZE_OBSERVER;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const ORIGINAL_RESIZE_OBSERVER = window.ResizeObserver;

describe("预览渲染器边界（client-infra §11.7）", () => {
  it("空工作簿给出无内容出口，不再永久显示正在解析", async () => {
    render(
      <AntdApp>
        <ExcelPreview
          bytes={new Uint8Array([1])}
          filename="empty.xlsx"
          kind="xlsx"
          onText={vi.fn()}
          onError={vi.fn()}
        />
      </AntdApp>,
    );
    expect(await screen.findByText("此表格没有可显示的内容")).toBeInTheDocument();
    expect(screen.queryByText("正在解析表格…")).toBeNull();
  });


  it("DOCX 适配比例仅缩小不放大并保底；预览按容器宽度缩放纸张页", async () => {
    expect(docxFitScale(800, 600)).toBe(1);
    expect(docxFitScale(400, 800)).toBe(0.5);
    expect(docxFitScale(100, 1000)).toBe(0.4);
    expect(docxFitScale(0, 600)).toBe(1);
    expect(docxFitScale(800, 0)).toBe(1);
    expect(docxFitScale(Number.NaN, 600)).toBe(1);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(400);
    docxState.renderAsync.mockImplementation(async (_blob: unknown, host: HTMLElement) => {
      const wrapper = document.createElement("div");
      wrapper.className = "docx-wrapper";
      const section = document.createElement("section");
      section.className = "docx";
      Object.defineProperty(section, "offsetWidth", { configurable: true, get: () => 800 });
      wrapper.appendChild(section);
      host.appendChild(wrapper);
    });
    render(
      <AntdApp>
        <DocxPreview bytes={new Uint8Array([1])} filename="a.docx" kind="docx" onText={vi.fn()} onError={vi.fn()} />
      </AntdApp>,
    );
    await waitFor(() => expect(docxState.renderAsync).toHaveBeenCalled());
    await waitFor(() => {
      const style = document.querySelector("section.docx")?.getAttribute("style") ?? "";
      expect(style).toContain("zoom: 0.5");
    });
  });

  it("PDF 适配比例按容器宽度计算并受上下限约束，非法输入回落 1", () => {
    expect(pdfFitScale(800, 600)).toBeCloseTo(800 / 600);
    expect(pdfFitScale(200, 600)).toBe(0.5);
    expect(pdfFitScale(3000, 600)).toBe(1.6);
    expect(pdfFitScale(0, 600)).toBe(1);
    expect(pdfFitScale(800, 0)).toBe(1);
    expect(pdfFitScale(Number.NaN, 600)).toBe(1);
    expect(pdfFitScale(800, Number.POSITIVE_INFINITY)).toBe(1);
  });

  it("PPTX 按容器宽度渲染（不传 height），清掉库黑底与固定高度滚动并卡片化间距", async () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(675);
    pptxState.init.mockImplementation((host: HTMLElement) => {
      const wrapper = document.createElement("div");
      wrapper.className = "pptx-preview-wrapper";
      wrapper.style.background = "rgb(0, 0, 0)";
      wrapper.style.height = "540px";
      wrapper.style.overflowY = "auto";
      const slide = document.createElement("div");
      slide.className = "pptx-preview-slide-wrapper";
      slide.style.margin = "0px auto 10px";
      wrapper.appendChild(slide);
      host.appendChild(wrapper);
      return { preview: vi.fn(async () => undefined), destroy: vi.fn() };
    });
    render(
      <AntdApp>
        <PptxPreview
          bytes={new Uint8Array([1])}
          filename="a.pptx"
          kind="pptx"
          onText={vi.fn()}
          onError={vi.fn()}
        />
      </AntdApp>,
    );
    await waitFor(() => expect(pptxState.init).toHaveBeenCalled());
    expect(pptxState.init).toHaveBeenCalledWith(expect.any(HTMLElement), { width: 675, mode: "list" });
    const wrapper = document.querySelector(".pptx-preview-wrapper") as HTMLElement;
    expect(wrapper.style.backgroundColor).toBe("transparent");
    expect(wrapper.style.height).toBe("");
    expect(wrapper.style.overflowY).toBe("");
    const slide = document.querySelector(".pptx-preview-slide-wrapper") as HTMLElement;
    expect(slide.style.marginBottom).toBe("var(--uw-space-4)");
  });

  it("PPTX 容器宽度变化后按新宽度重新渲染", async () => {
    let width = 675;
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => width);
    const resizeCallbacks: ResizeObserverCallback[] = [];
    let disconnected = 0;
    window.ResizeObserver = class {
      constructor(cb: ResizeObserverCallback) {
        resizeCallbacks.push(cb);
      }
      observe() {}
      unobserve() {}
      disconnect() {
        disconnected += 1;
      }
    } as unknown as typeof ResizeObserver;
    const created: Array<{ preview: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> }> = [];
    pptxState.init.mockImplementation(() => {
      const previewer = { preview: vi.fn(async () => undefined), destroy: vi.fn() };
      created.push(previewer);
      return previewer;
    });
    const { unmount } = render(
      <AntdApp>
        <PptxPreview
          bytes={new Uint8Array([1])}
          filename="a.pptx"
          kind="pptx"
          onText={vi.fn()}
          onError={vi.fn()}
        />
      </AntdApp>,
    );
    await waitFor(() => expect(pptxState.init).toHaveBeenCalledWith(expect.any(HTMLElement), { width: 675, mode: "list" }));
    await waitFor(() => expect(created).toHaveLength(1));
    expect(resizeCallbacks.length).toBeGreaterThan(0);
    width = 520;
    for (const cb of resizeCallbacks) cb([], {} as ResizeObserver);
    await waitFor(() => expect(pptxState.init).toHaveBeenCalledWith(expect.any(HTMLElement), { width: 520, mode: "list" }));
    await waitFor(() => expect(created).toHaveLength(2));
    expect(created[0].destroy).toHaveBeenCalled();
    unmount();
    expect(created[1].destroy).toHaveBeenCalled();
    expect(disconnected).toBe(1);
  });

  it("Markdown 预览把顶部 frontmatter 渲染为元信息块，正文不再被 --- 解析为 setext 标题", () => {
    const source = [
      "---",
      "name: 跟进清单",
      "description: 从回访汇总里提取待跟进事项",
      "tags:",
      "  - 回访",
      "  - 跟进",
      "---",
      "",
      "# 跟进清单",
      "",
      "正文段落",
    ].join("\n");
    const { container } = render(
      <AntdApp>
        <MarkdownPreview bytes={new TextEncoder().encode(source)} onText={vi.fn()} onError={vi.fn()} />
      </AntdApp>,
    );
    const meta = container.querySelector(".uw-preview-frontmatter");
    expect(meta).not.toBeNull();
    expect(meta?.textContent).toContain("元信息");
    expect(meta?.textContent).toContain("name");
    expect(meta?.textContent).toContain("跟进清单");
    expect(meta?.textContent).toContain("description");
    expect(meta?.textContent).toContain("从回访汇总里提取待跟进事项");
    expect(meta?.textContent).toContain("回访");
    expect(meta?.textContent).toContain("跟进");
    expect(container.querySelector("h2")).toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe("跟进清单");
    expect(container.textContent).toContain("正文段落");
  });

  it("无 frontmatter 的 Markdown 预览不渲染元信息块", () => {
    const source = "# 标题\n\n正文段落";
    const { container } = render(
      <AntdApp>
        <MarkdownPreview bytes={new TextEncoder().encode(source)} onText={vi.fn()} onError={vi.fn()} />
      </AntdApp>,
    );
    expect(container.querySelector(".uw-preview-frontmatter")).toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe("标题");
    expect(container.textContent).toContain("正文段落");
  });

  it("首尾 --- 之间无 YAML 键值时保留正文，不误判为 frontmatter", () => {
    const source = "---\n\n# 标题\n\n---\n\n正文段落";
    const { container } = render(
      <MarkdownPreview bytes={new TextEncoder().encode(source)} onText={vi.fn()} onError={vi.fn()} />,
    );
    expect(container.querySelector(".uw-preview-frontmatter")).toBeNull();
    expect(container.querySelector("h1")?.textContent).toBe("标题");
    expect(container.textContent).toContain("正文段落");
  });

  it("图片预览按文件名推断合法 MIME，不传非法 image/*", async () => {
    const blobs: Blob[] = [];
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn((blob: Blob) => {
        blobs.push(blob);
        return "blob:preview";
      }),
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", { value: vi.fn(), configurable: true });
    render(
      <AntdApp>
        <ImagePreview
          bytes={new Uint8Array([1, 2])}
          filename="图片.png"
          mime=""
          kind="image"
          onText={vi.fn()}
          onError={vi.fn()}
        />
      </AntdApp>,
    );
    await waitFor(() => expect(blobs.length).toBeGreaterThan(0));
    expect(blobs[0].type).toBe("image/png");
    expect(blobs[0].type).not.toBe("image/*");
  });
});
