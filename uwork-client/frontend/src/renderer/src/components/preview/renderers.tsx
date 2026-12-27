/** 统一文件预览渲染器（client-infra §11.7）：PDF／docx／xlsx／xls／csv／pptx／
 * Markdown／HTML／文本／图片按类型渲染；所有库按需惰性加载，渲染后消毒禁外链。 */

import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Select, Typography } from "antd";
import { renderAsync as renderDocx } from "docx-preview";
import hljs from "highlight.js/lib/common";
import MarkdownIt from "markdown-it";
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
export function SanitizedHtml({ html }: { html: string }) {
  const safe = useMemo(() => sanitizeHtmlFragment(html), [html]);
  return (
    <div
      className="uw-preview-richtext"
      onClick={openLinkSafely}
      // 消毒在 sanitizeHtmlFragment 内完成（DOMPurify + 外链资源剥离）
      dangerouslySetInnerHTML={{ __html: safe }}
    />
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

export function MarkdownPreview({
  bytes,
  onText,
  onError,
}: Pick<RendererProps, "bytes" | "onText" | "onError">) {
  const text = useMemo(() => new TextDecoder("utf-8").decode(bytes), [bytes]);
  useEffect(() => { onText?.(text); }, [text, onText]);
  const html = useMemo(() => {
    try {
      markdownRenderer ??= new MarkdownIt({ html: false, linkify: true });
      return markdownRenderer.render(text);
    } catch (error) {
      onError(error);
      return "";
    }
  }, [text, onError]);
  return <SanitizedHtml html={html} />;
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
    render: (params: unknown) => { promise: Promise<void> };
  }>;
}

export function PdfPreview({ bytes, onError }: RendererProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pageCount, setPageCount] = useState(0);
  const [pageNo, setPageNo] = useState(1);
  const pdfRef = useRef<PdfDocumentLike | null>(null);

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
    if (pageCount === 0) return undefined;
    let cancelled = false;
    void (async () => {
      try {
        const pdf = pdfRef.current;
        if (pdf === null) return;
        const page = await pdf.getPage(pageNo);
        if (cancelled) return;
        const viewport = page.getViewport({ scale: 1.25 });
        const canvas = canvasRef.current;
        const context = canvas?.getContext("2d");
        if (canvas === null || context === null || context === undefined) return;
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        await page.render({ canvasContext: context, viewport, canvas }).promise;
      } catch (error) {
        if (!cancelled) onError(error);
      }
    })();
    return () => { cancelled = true; };
  }, [pageCount, pageNo, onError]);

  return (
    <div className="uw-preview-pdf">
      {pageCount > 1 && (
        <div className="uw-preview-pager" role="group" aria-label="PDF 分页">
          <Button size="small" disabled={pageNo <= 1} onClick={() => setPageNo((n) => Math.max(1, n - 1))}>
            上一页
          </Button>
          <span className="uw-preview-page-indicator">{`第 ${pageNo} / ${pageCount} 页`}</span>
          <Button size="small" disabled={pageNo >= pageCount} onClick={() => setPageNo((n) => Math.min(pageCount, n + 1))}>
            下一页
          </Button>
        </div>
      )}
      <div className="uw-preview-pdf-scroll">
        <canvas ref={canvasRef} className="uw-preview-pdf-canvas" aria-label="PDF 预览" />
      </div>
    </div>
  );
}

// —— Word (.docx) ——

export function DocxPreview({ bytes, onText, onError }: RendererProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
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

export function PptxPreview({ bytes, onText, onError }: RendererProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    let disposed = false;
    let previewer: { destroy?: () => void; preview: (file: ArrayBuffer) => Promise<unknown> } | null = null;
    const host = hostRef.current;
    if (host === null) return undefined;
    host.innerHTML = "";
    void (async () => {
      try {
        const { init } = await import("pptx-preview");
        if (disposed) return;
        previewer = init(host, { width: 960, height: 540, mode: "list" });
        const buffer = bytes.slice().buffer;
        await previewer.preview(buffer);
        if (disposed) return;
        sanitizeRenderedDom(host);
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
  }, [bytes, onText, onError]);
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
