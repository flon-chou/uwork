/** 统一文件预览渲染器（client-infra §11.7）：PDF／docx／xlsx／xls／csv／pptx／
 * Markdown／HTML／文本／图片按类型渲染；所有库按需惰性加载，渲染后消毒禁外链。 */

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Button, Select, Typography } from "antd";
import { renderAsync as renderDocx } from "docx-preview";
import hljs from "highlight.js/lib/common";
import MarkdownIt from "markdown-it";
import { parseFrontmatter } from "../../format/frontmatter";
import { sanitizeHtmlFragment, sanitizeRenderedDom, textOfRenderedDom } from "./previewSafety";
import { codeLanguageOf, type PreviewKind } from "./previewKind";

export interface RendererProps {
  bytes: Uint8Array;
  filename: string;
  mime?: string;
  kind: PreviewKind;
  truncated?: boolean;
  onText?: (text: string) => void;
  onError: (error: unknown) => void;
}

const EXCEL_MAX_ROWS = 300;
const EXCEL_MAX_COLS = 40;

function escapeText(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function openLinkSafely(event: React.MouseEvent<HTMLElement>): void {
  const target = event.target as HTMLElement | null;
  const anchor = target?.closest("a");
  if (anchor === null || anchor === undefined) return;
  const href = anchor.getAttribute("href") ?? "";
  event.preventDefault();
  if (/^(https?:|mailto:)/i.test(href)) {
    void window.uwork?.chat?.openExternal?.(href);
  }
}

/** HTML 片段安全渲染（Markdown/HTML 共用）：消毒后不执行脚本、不加载外链资源。 */
export function SanitizedHtml({ html, prefix }: { html: string; prefix?: ReactNode }) {
  const safe = useMemo(() => sanitizeHtmlFragment(html), [html]);
  return (
    <div className="uw-preview-richtext" onClick={openLinkSafely}>
      {prefix}
      {/* 消毒在 sanitizeHtmlFragment 内完成（DOMPurify + 外链资源剥离） */}
      <div className="uw-preview-richtext-body" dangerouslySetInnerHTML={{ __html: safe }} />
    </div>
  );
}

function useObjectUrl(bytes: Uint8Array, mime: string): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    const blob = new Blob([bytes.slice().buffer], { type: mime || "application/octet-stream" });
    const next = URL.createObjectURL(blob);
    setUrl(next);
    return () => { URL.revokeObjectURL(next); };
  }, [bytes, mime]);
  return url;
}

// —— 图片 ——

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  svg: "image/svg+xml",
};

function imageMimeOf(mime: string | undefined, filename: string): string {
  const base = (mime ?? "").split(";")[0].trim().toLowerCase();
  if (base.startsWith("image/")) return base;
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  return IMAGE_MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export function ImagePreview({ bytes, filename, mime, onText, onError }: RendererProps) {
  const url = useObjectUrl(bytes, imageMimeOf(mime, filename));
  useEffect(() => { onText?.(filename); }, [filename, onText]);
  if (url === null) return null;
  return (
    <div className="uw-preview-image-wrap">
      <img
        className="uw-preview-image"
        src={url}
        alt={filename}
        onError={() => onError(new Error("图片渲染失败"))}
      />
    </div>
  );
}

// —— 文本与代码 ——

export function TextPreview({
  bytes,
  filename,
  truncated = false,
  onText,
  onError,
}: Pick<RendererProps, "bytes" | "filename" | "truncated" | "onText" | "onError">) {
  const decoded = useMemo(
    () => ({ text: new TextDecoder("utf-8", { fatal: false }).decode(bytes) }),
    [bytes],
  );
  useEffect(() => { onText?.(decoded.text); }, [decoded, onText]);
  const language = codeLanguageOf(filename);
  const html = useMemo(() => {
    if (!truncated && language !== null && hljs.getLanguage(language) !== undefined) {
      try {
        return hljs.highlight(decoded.text, { language, ignoreIllegals: true }).value;
      } catch {
        // 高亮失败回落纯文本转义
      }
    }
    return escapeText(decoded.text);
  }, [decoded.text, language, truncated]);
  return (
    <pre className="uw-preview-text">
      <code dangerouslySetInnerHTML={{ __html: html }} />
    </pre>
  );
}

// —— Markdown / HTML ——

let markdownRenderer: InstanceType<typeof MarkdownIt> | null = null;

function highlightFencedCode(code: string, lang: string): string {
  const language = lang.trim().toLowerCase();
  if (language !== "" && hljs.getLanguage(language) !== undefined) {
    try {
      return hljs.highlight(code, { language, ignoreIllegals: true }).value;
    } catch {
      // 高亮失败回落纯文本转义
    }
  }
  return escapeText(code);
}

function markdownRendererOf(): InstanceType<typeof MarkdownIt> {
  markdownRenderer ??= new MarkdownIt({
    html: false,
    linkify: true,
    highlight: highlightFencedCode,
  });
  return markdownRenderer;
}

export function MarkdownPreview({
  bytes,
  onText,
  onError,
}: Pick<RendererProps, "bytes" | "onText" | "onError">) {
  const text = useMemo(() => new TextDecoder("utf-8").decode(bytes), [bytes]);
  useEffect(() => { onText?.(text); }, [text, onText]);
  const parsed = useMemo(() => parseFrontmatter(text), [text]);
  const html = useMemo(() => {
    try {
      return markdownRendererOf().render(parsed.body);
    } catch (error) {
      onError(error);
      return "";
    }
  }, [parsed.body, onError]);
  const meta = parsed.entries.length === 0 ? null : (
    <section className="uw-preview-frontmatter" aria-label="元信息">
      <div className="uw-preview-frontmatter-title">元信息</div>
      <dl className="uw-preview-frontmatter-list">
        {parsed.entries.map((entry, index) => (
          <div className="uw-preview-frontmatter-row" key={`${entry.key}-${index}`}>
            <dt>{entry.key}</dt>
            <dd>{entry.value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
  return <SanitizedHtml html={html} prefix={meta} />;
}

export function HtmlPreview({
  bytes,
  onText,
  onError,
}: Pick<RendererProps, "bytes" | "onText" | "onError">) {
  const text = useMemo(() => new TextDecoder("utf-8").decode(bytes), [bytes]);
  const safe = useMemo(() => {
    try {
      return sanitizeHtmlFragment(text);
    } catch (error) {
      onError(error);
      return "";
    }
  }, [text, onError]);
  useEffect(() => {
    try {
      const doc = new DOMParser().parseFromString(safe, "text/html");
      onText?.(textOfRenderedDom(doc.body) || text);
    } catch (error) {
      onError(error);
    }
  }, [safe, text, onText, onError]);
  return <SanitizedHtml html={safe} />;
}

// —— PDF（pdf.js 自渲染＋分页） ——

export async function extractPdfText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import("pdfjs-dist");
  const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const base = new URL("pdfjs/", window.location.href).toString();
  const pdf = await pdfjs.getDocument({
    data: bytes.slice(),
    cMapUrl: `${base}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${base}standard_fonts/`,
  }).promise;
  try {
    const parts: string[] = [];
    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo += 1) {
      const page = await pdf.getPage(pageNo);
      const content = await page.getTextContent();
      const lines = content.items
        .map((item) => ("str" in item ? item.str : ""))
        .filter((value) => value !== "");
      parts.push(lines.join(" "));
    }
    return parts.join("\n\n").trim();
  } finally {
    await (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.();
  }
}

interface PdfDocumentLike {
  numPages: number;
  destroy?: () => Promise<void>;
  getPage: (pageNo: number) => Promise<{
    getViewport: (params: { scale: number }) => { width: number; height: number };
    render: (params: unknown) => { promise: Promise<void>; cancel?: () => void };
  }>;
}

export const PDF_FIT_MIN_SCALE = 0.5;
export const PDF_FIT_MAX_SCALE = 1.6;
/** 纸张卡片左右各 1px 边框：适配宽度需扣除，避免页面恒宽出滚动区 1-2px。 */
const PDF_PAGE_BORDER_TOTAL = 2;

/** PDF 适配容器宽度的缩放比例：宽栏封顶避免过大、窄栏保底并允许横向滚动。 */
export function pdfFitScale(containerWidth: number, pageWidth: number): number {
  if (!Number.isFinite(containerWidth) || !Number.isFinite(pageWidth) || containerWidth <= 0 || pageWidth <= 0) {
    return 1;
  }
  return Math.min(PDF_FIT_MAX_SCALE, Math.max(PDF_FIT_MIN_SCALE, containerWidth / pageWidth));
}

export function PdfPreview({ bytes, onError }: RendererProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [pageNo, setPageNo] = useState(1);
  const [containerWidth, setContainerWidth] = useState(0);
  const pdfRef = useRef<PdfDocumentLike | null>(null);
  const renderTaskRef = useRef<{ cancel?: () => void } | null>(null);
  const renderChainRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const pdfjs = await import("pdfjs-dist");
        const worker = await import("pdfjs-dist/build/pdf.worker.min.mjs?url");
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
        const base = new URL("pdfjs/", window.location.href).toString();
        const task = pdfjs.getDocument({
          data: bytes.slice(),
          cMapUrl: `${base}cmaps/`,
          cMapPacked: true,
          standardFontDataUrl: `${base}standard_fonts/`,
        });
        const pdf = await task.promise;
        if (cancelled) {
          void (pdf as unknown as { destroy?: () => Promise<void> }).destroy?.();
          return;
        }
        pdfRef.current = pdf as unknown as PdfDocumentLike;
        setPageCount(pdf.numPages);
        setPageNo(1);
      } catch (error) {
        if (!cancelled) onError(error);
      }
    })();
    return () => {
      cancelled = true;
      const pdf = pdfRef.current;
      pdfRef.current = null;
      void pdf?.destroy?.();
    };
  }, [bytes, onError]);

  useEffect(() => {
    const scroll = scrollRef.current;
    if (scroll === null) return undefined;
    const measure = () => {
      const next = Math.floor(scroll.clientWidth);
      if (next > 0) setContainerWidth((prev) => (prev === next ? prev : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(measure, 120);
    });
    observer.observe(scroll);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (pageCount === 0) return undefined;
    const pdf = pdfRef.current;
    if (pdf === null) return undefined;
    let cancelled = false;
    const run = async (): Promise<void> => {
      if (cancelled) return;
      try {
        const page = await pdf.getPage(pageNo);
        if (cancelled) return;
        const base = page.getViewport({ scale: 1 });
        const measured = containerWidth > 0 ? containerWidth : (scrollRef.current?.clientWidth ?? 0);
        const available = measured > 0 ? Math.max(1, measured - PDF_PAGE_BORDER_TOTAL) : 0;
        const scale = pdfFitScale(available, base.width);
        const dpr = Math.max(1, window.devicePixelRatio || 1);
        const cssViewport = page.getViewport({ scale });
        const pixelViewport = page.getViewport({ scale: scale * dpr });
        const canvas = canvasRef.current;
        const context = canvas?.getContext("2d");
        if (canvas === null || context === null || context === undefined) return;
        canvas.width = Math.floor(pixelViewport.width);
        canvas.height = Math.floor(pixelViewport.height);
        canvas.style.width = `${Math.floor(cssViewport.width)}px`;
        canvas.style.height = `${Math.floor(cssViewport.height)}px`;
        const task = page.render({ canvasContext: context, viewport: pixelViewport, canvas });
        renderTaskRef.current = task;
        try {
          await task.promise;
        } catch (error) {
          if (!cancelled) onError(error);
        } finally {
          if (renderTaskRef.current === task) renderTaskRef.current = null;
        }
      } catch (error) {
        if (!cancelled) onError(error);
      }
    };
    // 同一 canvas 的渲染串行化：翻页/resize 先取消旧任务，再等其落定后渲染新任务
    const chained = renderChainRef.current.then(run);
    renderChainRef.current = chained.catch(() => undefined);
    return () => {
      cancelled = true;
      renderTaskRef.current?.cancel?.();
      renderTaskRef.current = null;
    };
  }, [pageCount, pageNo, containerWidth, onError]);

  const paged = pageCount > 1;
  return (
    <div className="uw-preview-pdf">
      {paged && (
        <div className="uw-preview-pager" role="group" aria-label="PDF 分页">
          <Button
            size="small"
            type="text"
            disabled={pageNo <= 1}
            onClick={() => setPageNo((n) => Math.max(1, n - 1))}
          >
            上一页
          </Button>
          <span className="uw-preview-page-indicator">{`第 ${pageNo} / ${pageCount} 页`}</span>
          <Button
            size="small"
            type="text"
            disabled={pageNo >= pageCount}
            onClick={() => setPageNo((n) => Math.min(pageCount, n + 1))}
          >
            下一页
          </Button>
        </div>
      )}
      <div ref={scrollRef} className={`uw-preview-pdf-scroll${paged ? " has-pager" : ""}`}>
        <div className="uw-preview-pdf-page">
          <canvas ref={canvasRef} className="uw-preview-pdf-canvas" aria-label="PDF 预览" />
        </div>
      </div>
    </div>
  );
}

// —— Word (.docx) ——

export const DOCX_FIT_MIN_SCALE = 0.4;

/** DOCX 纸张适配容器宽度：仅缩小不放大，窄栏保底并允许横向滚动。 */
export function docxFitScale(containerWidth: number, pageWidth: number): number {
  if (!Number.isFinite(containerWidth) || !Number.isFinite(pageWidth) || containerWidth <= 0 || pageWidth <= 0) {
    return 1;
  }
  return Math.min(1, Math.max(DOCX_FIT_MIN_SCALE, containerWidth / pageWidth));
}

/** 按容器宽度缩放 docx-preview 的纸张页（原库按文档页宽固定像素渲染）。 */
function fitDocxSections(host: HTMLElement): void {
  const sections = [...host.querySelectorAll<HTMLElement>(".docx-wrapper > section")];
  if (sections.length === 0) return;
  const available = Math.max(1, Math.floor(host.clientWidth));
  for (const section of sections) {
    const cached = Number(section.dataset.uwBaseWidth ?? "");
    let baseWidth = Number.isFinite(cached) && cached > 0 ? cached : 0;
    if (baseWidth <= 0) {
      section.style.removeProperty("zoom");
      baseWidth = section.offsetWidth || Math.floor(section.getBoundingClientRect().width);
      if (baseWidth > 0) section.dataset.uwBaseWidth = String(baseWidth);
    }
    if (baseWidth <= 0) continue;
    const scale = docxFitScale(available, baseWidth);
    if (scale >= 0.999) section.style.removeProperty("zoom");
    else section.style.setProperty("zoom", scale.toFixed(4));
  }
}

export function DocxPreview({ bytes, onText, onError }: RendererProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const host = hostRef.current;
    if (host === null || typeof ResizeObserver === "undefined") return undefined;
    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const current = hostRef.current;
        if (current !== null) fitDocxSections(current);
      }, 120);
    });
    observer.observe(host);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);
  useEffect(() => {
    let disposed = false;
    const host = hostRef.current;
    if (host === null) return undefined;
    host.innerHTML = "";
    void (async () => {
      try {
        const blob = new Blob([bytes.slice().buffer], {
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        });
        await renderDocx(blob, host, undefined, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          breakPages: true,
          renderHeaders: true,
          renderFooters: true,
          useBase64URL: true,
        });
        if (disposed) return;
        sanitizeRenderedDom(host);
        fitDocxSections(host);
        onText?.(textOfRenderedDom(host));
      } catch (error) {
        if (!disposed) onError(error);
      }
    })();
    return () => {
      disposed = true;
      host.innerHTML = "";
    };
  }, [bytes, onText, onError]);
  return <div ref={hostRef} className="uw-preview-docx" />;
}

// —— PPT (.pptx) ——

const PPTX_FALLBACK_WIDTH = 960;

/** 清掉预览库自带的黑底等包装内联样式（防御性清理高度/滚动），幻灯片间距收归统一纸面节奏。 */
function decoratePptxHost(host: HTMLElement): void {
  const wrapper = host.querySelector<HTMLElement>(".pptx-preview-wrapper");
  if (wrapper !== null) {
    wrapper.style.backgroundColor = "transparent";
    wrapper.style.removeProperty("height");
    wrapper.style.removeProperty("overflow-y");
    wrapper.style.margin = "0 auto";
  }
  host.querySelectorAll<HTMLElement>(".pptx-preview-slide-wrapper").forEach((slide) => {
    slide.style.marginBottom = "var(--uw-space-4)";
  });
}

export function PptxPreview({ bytes, onText, onError }: RendererProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const lastWidthRef = useRef(0);
  const [widthTick, setWidthTick] = useState(0);

  useEffect(() => {
    const host = hostRef.current;
    if (host === null) return undefined;
    lastWidthRef.current = Math.floor(host.clientWidth);
    if (typeof ResizeObserver === "undefined") return undefined;
    let timer: number | undefined;
    const observer = new ResizeObserver(() => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        const current = hostRef.current;
        if (current === null) return;
        const next = Math.floor(current.clientWidth);
        if (next > 0 && next !== lastWidthRef.current) {
          lastWidthRef.current = next;
          setWidthTick((tick) => tick + 1);
        }
      }, 150);
    });
    observer.observe(host);
    return () => {
      window.clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    let disposed = false;
    let previewer: { destroy?: () => void; preview: (file: ArrayBuffer) => Promise<unknown> } | null = null;
    const host = hostRef.current;
    if (host === null) return undefined;
    host.innerHTML = "";
    const measured = Math.floor(host.clientWidth);
    if (measured > 0) lastWidthRef.current = measured;
    const width = measured > 0 ? measured : PPTX_FALLBACK_WIDTH;
    void (async () => {
      try {
        const { init } = await import("pptx-preview");
        if (disposed) return;
        previewer = init(host, { width, mode: "list" });
        const buffer = bytes.slice().buffer;
        await previewer.preview(buffer);
        if (disposed) return;
        sanitizeRenderedDom(host);
        decoratePptxHost(host);
        onText?.(textOfRenderedDom(host));
      } catch (error) {
        if (!disposed) onError(error);
      }
    })();
    return () => {
      disposed = true;
      previewer?.destroy?.();
      host.innerHTML = "";
    };
  }, [bytes, widthTick, onText, onError]);
  return <div ref={hostRef} className="uw-preview-pptx" />;
}

// —— Excel (.xlsx/.xls/.csv) ——

async function readWorkbook(bytes: Uint8Array, filename: string): Promise<import("xlsx").WorkBook> {
  const XLSX = await import("xlsx");
  if (filename.toLowerCase().endsWith(".csv")) {
    const text = new TextDecoder("utf-8").decode(bytes);
    return XLSX.read(text, { type: "string" });
  }
  return XLSX.read(bytes.slice(), { type: "array" });
}

export async function extractExcelText(bytes: Uint8Array, filename: string): Promise<string> {
  const XLSX = await import("xlsx");
  const book = await readWorkbook(bytes, filename);
  return book.SheetNames.map((name) => {
    const sheet = book.Sheets[name];
    return sheet === undefined ? "" : XLSX.utils.sheet_to_csv(sheet);
  }).filter((part) => part !== "").join("\n\n").trim();
}

export function ExcelPreview({ bytes, filename, onText, onError }: RendererProps) {
  const [sheets, setSheets] = useState<Array<{ name: string; rows: string[][]; truncated: boolean }>>([]);
  const [active, setActive] = useState(0);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    let disposed = false;
    setLoaded(false);
    void (async () => {
      try {
        const XLSX = await import("xlsx");
        const book = await readWorkbook(bytes, filename);
        const parsed = book.SheetNames.map((name) => {
          const sheet = book.Sheets[name];
          const raw = sheet === undefined
            ? []
            : (XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: false }) as unknown[][]);
          const rows = raw.slice(0, EXCEL_MAX_ROWS).map((row) =>
            row.slice(0, EXCEL_MAX_COLS).map((cell) => (cell === null || cell === undefined ? "" : String(cell))));
          const truncated = raw.length > EXCEL_MAX_ROWS
            || raw.some((row) => row.length > EXCEL_MAX_COLS);
          return { name, rows, truncated };
        });
        if (disposed) return;
        setSheets(parsed);
        setActive(0);
        setLoaded(true);
        const text = book.SheetNames.map((name) => {
          const sheet = book.Sheets[name];
          return sheet === undefined ? "" : XLSX.utils.sheet_to_csv(sheet);
        }).filter((part) => part !== "").join("\n\n").trim();
        onText?.(text);
      } catch (error) {
        if (!disposed) {
          setLoaded(true);
          onError(error);
        }
      }
    })();
    return () => { disposed = true; };
  }, [bytes, filename, onText, onError]);

  if (!loaded) {
    return <div className="uw-preview-status" role="status">正在解析表格…</div>;
  }
  const current = sheets[active];
  if (current === undefined) {
    return <div className="uw-preview-status" role="status">此表格没有可显示的内容</div>;
  }
  return (
    <div className="uw-preview-excel">
      {sheets.length > 1 && (
        <Select
          size="small"
          className="uw-preview-sheet-select"
          aria-label="切换工作表"
          value={active}
          onChange={(value: number) => setActive(value)}
          options={sheets.map((sheet, index) => ({ value: index, label: sheet.name }))}
        />
      )}
      {current.truncated && (
        <Typography.Text type="secondary" className="uw-preview-hint">
          {`表格较大，仅显示前 ${EXCEL_MAX_ROWS} 行／${EXCEL_MAX_COLS} 列，下载可查看完整内容`}
        </Typography.Text>
      )}
      <div className="uw-preview-table-wrap">
        <table className="uw-preview-table" role="table" aria-label="表格预览">
          <tbody>
            {current.rows.map((row, rowIndex) => (
              <tr key={`row-${rowIndex}`}>
                {row.map((cell, cellIndex) => (
                  <td key={`cell-${rowIndex}-${cellIndex}`}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
