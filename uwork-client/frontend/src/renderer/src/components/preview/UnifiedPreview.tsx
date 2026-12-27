/** 统一文件预览组件（US-CLI-207；client-infra §11.7）：知识库文档阅读区与工作区文件
 * 面板共用同一组件、同一工具组（预览／文字视图切换、复制、下载、用系统应用打开）与
 * 四态（加载／失败／不支持／处理中）；渲染失败回落文字视图，再失败提示不支持并保留下载。 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { App, Button, Typography } from "antd";
import {
  CodeOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExportOutlined,
  EyeOutlined,
} from "@ant-design/icons";
import { KB_COPY } from "../../copy/knowledge";
import {
  DocxPreview,
  ExcelPreview,
  HtmlPreview,
  ImagePreview,
  MarkdownPreview,
  PdfPreview,
  PptxPreview,
  TextPreview,
  extractExcelText,
  extractPdfText,
} from "./renderers";
import { isLegacyOfficeKind, isVisualPreviewKind, previewKindOf, type PreviewKind } from "./previewKind";
import "./preview.css";

const PREVIEW_RENDER_MAX_BYTES = 10 * 1024 * 1024;
const LARGE_RENDER_KINDS = new Set<PreviewKind>(["docx", "pptx", "xlsx", "xls", "csv"]);

export interface PreviewSource {
  filename: string;
  mime: string;
  /** 受限预览协议 URL（uwork-preview://...，主进程签发与校验） */
  previewUrl: string;
  /** 文字视图 URL（主进程 host kb &view=text；缺省时由渲染层按类型提取） */
  textUrl?: string;
  /** 宿主注入的当前视图全文读取（复制用；缺省用渲染层提取文本） */
  copyText?: () => Promise<string | null>;
}

export interface UnifiedPreviewProps {
  source: PreviewSource | null;
  /** 处理中：不加载预览，显示处理中文案（仍可下载原件） */
  processing?: boolean;
  processingText?: string;
  /** 外部刷新预览（如源码保存写回后重建） */
  reloadToken?: number;
  onDownload?: () => void | Promise<void>;
  onOpenExternal?: () => void | Promise<void>;
  /** 预览会话过期等失败时重新签发（宿主提供；缺省仅重试当前通道） */
  onRetry?: () => void | Promise<void>;
  initialView?: "preview" | "text";
  onViewChange?: (view: "preview" | "text") => void;
  className?: string;
}

function defaultViewOf(kind: PreviewKind): "preview" | "text" {
  if (isLegacyOfficeKind(kind) || kind === "unsupported") return "text";
  return "preview";
}

export function UnifiedPreview({
  source,
  processing = false,
  processingText = "正在加载预览…",
  reloadToken = 0,
  onDownload,
  onOpenExternal,
  onRetry,
  initialView,
  onViewChange,
  className,
}: UnifiedPreviewProps) {
  const { message } = App.useApp();
  const filename = source?.filename ?? "";
  const mime = source?.mime ?? "";
  const previewUrl = source?.previewUrl ?? "";
  const textUrl = source?.textUrl ?? null;
  const kind = useMemo(() => previewKindOf(filename, mime), [filename, mime]);

  const [view, setView] = useState<"preview" | "text">(initialView ?? defaultViewOf(kind));
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [loadState, setLoadState] = useState<"idle" | "loading" | "error">("idle");
  const [retryTick, setRetryTick] = useState(0);
  const [extractedText, setExtractedText] = useState<string | null>(null);
  const [textValue, setTextValue] = useState<string | null>(null);
  const [textState, setTextState] = useState<"idle" | "loading" | "ready" | "unavailable">("idle");
  const [renderFailed, setRenderFailed] = useState(false);
  const [largeSkipped, setLargeSkipped] = useState(false);
  const [copying, setCopying] = useState(false);
  const bytesRef = useRef<Uint8Array | null>(null);
  bytesRef.current = bytes;

  const changeView = useCallback((next: "preview" | "text") => {
    setView(next);
    onViewChange?.(next);
  }, [onViewChange]);

  // 来源切换 / 重试：重置全部状态；不支持可视化预览的类型默认落文字视图
  useEffect(() => {
    setView(initialView ?? defaultViewOf(kind));
    setBytes(null);
    setLoadState("idle");
    setExtractedText(null);
    setTextValue(null);
    setTextState("idle");
    setRenderFailed(false);
    setLargeSkipped(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewUrl, filename, mime, reloadToken]);

  // 拉取原件字节（统一通道）；处理中不拉取
  useEffect(() => {
    if (processing || previewUrl === "") return undefined;
    let cancelled = false;
    setLoadState("loading");
    void (async () => {
      try {
        const response = await fetch(previewUrl, { cache: "no-store" });
        if (!response.ok) throw new Error(`preview ${response.status}`);
        const buffer = await response.arrayBuffer();
        if (cancelled) return;
        const next = new Uint8Array(buffer);
        setBytes(next);
        setLoadState("idle");
        if (LARGE_RENDER_KINDS.has(kind) && next.byteLength > PREVIEW_RENDER_MAX_BYTES) {
          setLargeSkipped(true);
          setView("text");
          onViewChange?.("text");
        }
      } catch {
        if (!cancelled) setLoadState("error");
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [processing, previewUrl, kind, reloadToken, retryTick]);

  // 文字视图内容：优先主进程 textUrl，否则按类型在渲染层提取
  useEffect(() => {
    if (processing || view !== "text") return undefined;
    if (textValue !== null) return undefined;
    if (textUrl !== null) {
      let cancelled = false;
      setTextState("loading");
      void (async () => {
        try {
          const response = await fetch(textUrl, { cache: "no-store" });
          if (!response.ok) throw new Error(`text ${response.status}`);
          const value = await response.text();
          if (cancelled) return;
          setTextValue(value);
          setTextState("ready");
        } catch {
          if (!cancelled) setTextState("unavailable");
        }
      })();
      return () => { cancelled = true; };
    }
    if (bytes === null) return undefined;
    if (kind === "markdown" || kind === "html" || kind === "text") {
      setTextValue(new TextDecoder("utf-8", { fatal: false }).decode(bytes));
      setTextState("ready");
      return undefined;
    }
    if (kind === "docx" || kind === "pptx") {
      if (extractedText !== null && extractedText.trim() !== "") {
        setTextValue(extractedText);
        setTextState("ready");
      } else if (renderFailed || largeSkipped) {
        setTextState("unavailable");
      } else {
        setTextState("loading");
      }
      return undefined;
    }
    if (kind === "pdf" || kind === "xlsx" || kind === "xls" || kind === "csv") {
      let cancelled = false;
      setTextState("loading");
      void (async () => {
        try {
          const value = kind === "pdf"
            ? await extractPdfText(bytes)
            : await extractExcelText(bytes, filename);
          if (cancelled) return;
          if (value.trim() === "") {
            setTextState("unavailable");
            return;
          }
          setTextValue(value);
          setTextState("ready");
        } catch {
          if (!cancelled) setTextState("unavailable");
        }
      })();
      return () => { cancelled = true; };
    }
    setTextState("unavailable");
    return undefined;
  }, [processing, view, textValue, textUrl, bytes, kind, filename, extractedText, renderFailed, largeSkipped]);

  const onRendererText = useCallback((text: string) => {
    setExtractedText(text);
  }, []);

  // 渲染失败回落文字视图（再失败由文字视图 effect 标 unavailable）
  const onRenderError = useCallback(() => {
    setRenderFailed(true);
    setView("text");
    onViewChange?.("text");
  }, [onViewChange]);

  const canPreview = isVisualPreviewKind(kind) && !largeSkipped;
  const textAvailable = textValue !== null || kind === "markdown" || kind === "html" || kind === "text";
  const allowTextToggle = canPreview && (kind !== "image");
  const copyAllowed = !processing && kind !== "image" && kind !== "unsupported" && (
    isLegacyOfficeKind(kind)
      ? textValue !== null || extractedText !== null
      : source?.copyText !== undefined || textAvailable || extractedText !== null
  );

  const copyCurrent = async () => {
    setCopying(true);
    try {
      let value: string | null = null;
      if (source?.copyText !== undefined) {
        value = await source.copyText();
      } else if (view === "text") {
        value = textValue;
      } else if (extractedText !== null) {
        value = extractedText;
      } else if (bytes !== null && (kind === "markdown" || kind === "html" || kind === "text")) {
        value = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      }
      if (value === null || value === "") {
        message.error(KB_COPY.copiedFail);
        return;
      }
      await navigator.clipboard.writeText(value);
      message.success(KB_COPY.copiedSuccess);
    } catch {
      message.error(KB_COPY.copiedFail);
    } finally {
      setCopying(false);
    }
  };

  const showUnsupported = !processing && loadState !== "error" && (
    kind === "unsupported"
    || isLegacyOfficeKind(kind)
    || renderFailed
    || (view === "text" && textState === "unavailable" && !canPreview)
  );

  const rendererProps = bytes === null
    ? null
    : { bytes, filename, kind, onText: onRendererText, onError: onRenderError };

  const body = (() => {
    if (processing) {
      return (
        <div className="uw-preview-status" role="status">
          <Typography.Text type="secondary">{processingText}</Typography.Text>
        </div>
      );
    }
    if (loadState === "error") {
      return (
        <div className="uw-preview-status" role="alert">
          <Typography.Text type="secondary">{KB_COPY.readFail}</Typography.Text>
          <Button
            size="small"
            onClick={() => {
              if (onRetry !== undefined) void onRetry();
              else setRetryTick((tick) => tick + 1);
            }}
          >
            {KB_COPY.retry}
          </Button>
        </div>
      );
    }
    if (view === "text") {
      if (renderFailed || largeSkipped || isLegacyOfficeKind(kind) || kind === "unsupported") {
        const note = renderFailed
          ? "预览渲染失败，已切换为文字视图"
          : largeSkipped
            ? "文件较大，仅显示文字视图，下载可查看完整内容"
            : undefined;
        if (textState === "ready" && textValue !== null) {
          return (
            <>
              {note !== undefined && (
                <Typography.Text type="secondary" className="uw-preview-hint" role="status">
                  {note}
                </Typography.Text>
              )}
              <pre className="uw-preview-text-view">{textValue}</pre>
            </>
          );
        }
        if (textState === "loading" || textState === "idle") {
          return <div className="uw-preview-status" role="status">正在加载文字视图…</div>;
        }
        return (
          <div className="uw-preview-status" role="status">
            {note !== undefined && (
              <Typography.Text type="secondary" className="uw-preview-hint">{note}</Typography.Text>
            )}
            <Typography.Text type="secondary">{KB_COPY.unsupportedPreview}</Typography.Text>
            {onDownload !== undefined && (
              <Button size="small" onClick={() => void onDownload()}>{KB_COPY.download}</Button>
            )}
          </div>
        );
      }
      if (textState === "loading" || textState === "idle" || textValue === null) {
        return <div className="uw-preview-status" role="status">正在加载文字视图…</div>;
      }
      return <pre className="uw-preview-text-view">{textValue}</pre>;
    }
    if (bytes === null || rendererProps === null) {
      return <div className="uw-preview-status" role="status">正在加载预览…</div>;
    }
    if (showUnsupported) {
      return (
        <div className="uw-preview-status" role="status">
          <Typography.Text type="secondary">{KB_COPY.unsupportedPreview}</Typography.Text>
          {onDownload !== undefined && (
            <Button size="small" onClick={() => void onDownload()}>{KB_COPY.download}</Button>
          )}
        </div>
      );
    }
    switch (kind) {
      case "pdf":
        return <PdfPreview {...rendererProps} />;
      case "docx":
        return <DocxPreview {...rendererProps} />;
      case "pptx":
        return <PptxPreview {...rendererProps} />;
      case "xlsx":
      case "xls":
      case "csv":
        return <ExcelPreview {...rendererProps} />;
      case "image":
        return <ImagePreview {...rendererProps} />;
      case "markdown":
        return <MarkdownPreview {...rendererProps} />;
      case "html":
        return <HtmlPreview {...rendererProps} />;
      case "text":
        return (
          <TextPreview
            bytes={rendererProps.bytes}
            filename={rendererProps.filename}
            onText={rendererProps.onText}
            onError={rendererProps.onError}
          />
        );
      default:
        return (
          <div className="uw-preview-status" role="status">
            <Typography.Text type="secondary">{KB_COPY.unsupportedPreview}</Typography.Text>
            {onDownload !== undefined && (
              <Button size="small" onClick={() => void onDownload()}>{KB_COPY.download}</Button>
            )}
          </div>
        );
    }
  })();

  return (
    <div className={`uw-preview${className !== undefined ? ` ${className}` : ""}`}>
      <div className="uw-preview-toolbar" role="toolbar" aria-label="预览工具">
        {allowTextToggle && (
          <>
            <Button
              size="small"
              type={view === "preview" ? "primary" : "default"}
              icon={<EyeOutlined />}
              aria-label={KB_COPY.preview}
              aria-pressed={view === "preview"}
              title={KB_COPY.preview}
              disabled={processing}
              onClick={() => changeView("preview")}
            />
            <Button
              size="small"
              type={view === "text" ? "primary" : "default"}
              icon={<CodeOutlined />}
              aria-label={KB_COPY.textView}
              aria-pressed={view === "text"}
              title={KB_COPY.textView}
              disabled={processing}
              onClick={() => changeView("text")}
            />
          </>
        )}
        {copyAllowed && (
          <Button
            size="small"
            icon={<CopyOutlined />}
            aria-label={KB_COPY.copy}
            title={KB_COPY.copy}
            loading={copying}
            onClick={() => void copyCurrent()}
          />
        )}
        {onDownload !== undefined && (
          <Button
            size="small"
            icon={<DownloadOutlined />}
            aria-label={KB_COPY.download}
            title={KB_COPY.download}
            onClick={() => void onDownload()}
          />
        )}
        {onOpenExternal !== undefined && (
          <Button
            size="small"
            icon={<ExportOutlined />}
            aria-label={KB_COPY.openExternal}
            title={KB_COPY.openExternal}
            onClick={() => void onOpenExternal()}
          />
        )}
      </div>
      <div className="uw-preview-body">{body}</div>
    </div>
  );
}
