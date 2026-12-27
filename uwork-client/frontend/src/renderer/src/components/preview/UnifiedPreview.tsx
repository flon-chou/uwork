/** 统一文件预览组件（US-CLI-207；client-infra §11.7）：知识库文档阅读区与工作区文件
 * 面板共用同一组件、同一工具组（预览／文字视图切换、复制、下载、用系统应用打开）与
 * 四态（加载／失败／不支持／处理中）；渲染失败回落文字视图，再失败提示不支持并保留下载。 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { App, Button, Typography } from "antd";
import {
  CodeOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExportOutlined,
  EyeOutlined,
  FileUnknownOutlined,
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
import {
  isLegacyOfficeKind,
  isTextOnlyKind,
  isVisualPreviewKind,
  previewKindOf,
  type PreviewKind,
} from "./previewKind";
import "./preview.css";

const PREVIEW_RENDER_MAX_BYTES = 10 * 1024 * 1024;
const LARGE_RENDER_KINDS = new Set<PreviewKind>(["docx", "pptx", "xlsx", "xls", "csv"]);
const TEXT_RENDER_MAX_BYTES = 256 * 1024;
const TEXT_RENDER_MAX_CHARS = 256 * 1024;
const LARGE_TEXT_NOTICE = "文件较大，仅显示前部分内容，下载可查看完整内容";
const LARGE_OFFICE_TEXT_NOTICE = "文件较大，仅显示文字视图，下载可查看完整内容";
const RENDER_FAILED_NOTICE = "预览渲染失败，已切换为文字视图";

function clipDisplayText(value: string, truncated: boolean): { text: string; clipped: boolean } {
  if (value.length > TEXT_RENDER_MAX_CHARS) {
    return { text: value.slice(0, TEXT_RENDER_MAX_CHARS), clipped: true };
  }
  return { text: value, clipped: truncated };
}

function decodeTextLimited(bytes: Uint8Array): { text: string; truncated: boolean } {
  const truncated = bytes.byteLength > TEXT_RENDER_MAX_BYTES;
  const slice = truncated ? bytes.subarray(0, TEXT_RENDER_MAX_BYTES) : bytes;
  return { text: new TextDecoder("utf-8", { fatal: false }).decode(slice), truncated };
}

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
  /** 工具栏挂载容器（如阅读区标题行）；提供时工具栏 Portal 到容器内，不再占用预览区顶部一行 */
  toolbarContainer?: HTMLElement | null;
  /** 是否渲染工具栏（工作区文件预览使用自身工具栏，不显示知识库预览工具组） */
  showToolbar?: boolean;
  className?: string;
}

function defaultViewOf(kind: PreviewKind): "preview" | "text" {
  if (isLegacyOfficeKind(kind) || kind === "unsupported") return "text";
  return "preview";
}

function UnsupportedState({ onDownload, notice }: {
  onDownload?: () => void | Promise<void>;
  notice?: string | null;
}) {
  return (
    <div className="uw-preview-empty" role="status">
      <FileUnknownOutlined className="uw-preview-empty-icon" aria-hidden="true" />
      {notice !== undefined && notice !== null && (
        <Typography.Text type="secondary" className="uw-preview-hint">{notice}</Typography.Text>
      )}
      <Typography.Text type="secondary" className="uw-preview-empty-text">
        {KB_COPY.unsupportedPreview}
      </Typography.Text>
      {onDownload !== undefined && (
        <Button size="small" onClick={() => void onDownload()}>{KB_COPY.download}</Button>
      )}
    </div>
  );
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
  toolbarContainer = null,
  showToolbar = true,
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
  const [textClipped, setTextClipped] = useState(false);
  const [textState, setTextState] = useState<"idle" | "loading" | "ready" | "unavailable">("idle");
  const [renderFailed, setRenderFailed] = useState(false);
  const [largeSkipped, setLargeSkipped] = useState(false);
  const [copying, setCopying] = useState(false);

  const changeView = useCallback((next: "preview" | "text") => {
    // 从文字视图切回预览视为重试渲染
    if (next === "preview") setRenderFailed(false);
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
    setTextClipped(false);
    setTextState("idle");
    setRenderFailed(false);
    setLargeSkipped(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previewUrl, filename, mime, reloadToken, retryTick]);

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

  // 文字视图内容：优先主进程 textUrl，失败回落渲染层本地提取（预览 minor ②）
  useEffect(() => {
    if (processing || view !== "text") return undefined;
    if (textValue !== null) return undefined;
    let cancelled = false;
    const setReady = (value: string, truncated: boolean) => {
      if (cancelled) return;
      if (value.trim() === "") {
        setTextState("unavailable");
        return;
      }
      const clipped = clipDisplayText(value, truncated);
      setTextValue(clipped.text);
      setTextClipped(clipped.clipped);
      setTextState("ready");
    };
    const extractLocal = async (): Promise<void> => {
      if (bytes === null) {
        if (!cancelled) setTextState("idle");
        return;
      }
      if (kind === "markdown" || kind === "html" || kind === "text") {
        const decoded = decodeTextLimited(bytes);
        setReady(decoded.text, decoded.truncated);
        return;
      }
      if (kind === "docx" || kind === "pptx") {
        if (extractedText !== null) {
          setReady(extractedText, false);
          return;
        }
        if (renderFailed || largeSkipped) {
          if (!cancelled) setTextState("unavailable");
          return;
        }
        if (!cancelled) setTextState("loading");
        return;
      }
      if (kind === "pdf" || kind === "xlsx" || kind === "xls" || kind === "csv") {
        setTextState("loading");
        try {
          const value = kind === "pdf"
            ? await extractPdfText(bytes)
            : await extractExcelText(bytes, filename);
          if (cancelled) return;
          setReady(value, false);
        } catch {
          if (!cancelled) setTextState("unavailable");
        }
        return;
      }
      if (!cancelled) setTextState("unavailable");
    };
    void (async () => {
      if (textUrl !== null) {
        setTextState("loading");
        try {
          const response = await fetch(textUrl, { cache: "no-store" });
          if (!response.ok) throw new Error(`text ${response.status}`);
          const value = await response.text();
          if (cancelled) return;
          setReady(value, false);
          return;
        } catch {
          if (cancelled) return;
          // 文字端点失败（如 /text 404）时回落本地提取
        }
      }
      await extractLocal();
    })();
    return () => { cancelled = true; };
  }, [processing, view, textValue, textUrl, bytes, kind, filename, extractedText, renderFailed, largeSkipped]);

  const onRendererText = useCallback((text: string) => {
    setExtractedText(text);
  }, []);

  // 渲染失败回落文字视图（再失败由文字视图标 unavailable）
  const onRenderError = useCallback(() => {
    setRenderFailed(true);
    setView("text");
    onViewChange?.("text");
  }, [onViewChange]);

  const largeTextBytes = bytes !== null && isTextOnlyKind(kind) && bytes.byteLength > TEXT_RENDER_MAX_BYTES;
  const displayBytes = bytes === null
    ? null
    : largeTextBytes
      ? bytes.subarray(0, TEXT_RENDER_MAX_BYTES)
      : bytes;
  const canPreview = isVisualPreviewKind(kind) && !largeSkipped;
  const textAvailable = textValue !== null || kind === "markdown" || kind === "html" || kind === "text";
  const allowTextToggle = canPreview && kind !== "image";
  const copyAllowed = !processing && kind !== "image" && kind !== "unsupported" && (
    isLegacyOfficeKind(kind)
      ? textValue !== null || extractedText !== null
      : source?.copyText !== undefined
        || textAvailable
        || extractedText !== null
        || (kind === "pdf" && bytes !== null)
  );

  const resolveCopyText = async (): Promise<string | null> => {
    if (source?.copyText !== undefined) {
      try {
        const fromHost = await source.copyText();
        if (fromHost !== null && fromHost !== "") return fromHost;
      } catch {
        // 宿主读取失败回落本地提取
      }
    }
    if (bytes !== null) {
      if (kind === "markdown" || kind === "html" || kind === "text") {
        return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
      }
      if (kind === "docx" || kind === "pptx") {
        if (extractedText !== null && extractedText.trim() !== "") return extractedText;
      }
      if (kind === "pdf") {
        try {
          const extracted = await extractPdfText(bytes);
          setExtractedText(extracted);
          return extracted;
        } catch {
          return null;
        }
      }
      if (kind === "xlsx" || kind === "xls" || kind === "csv") {
        try {
          return await extractExcelText(bytes, filename);
        } catch {
          return null;
        }
      }
    }
    if (view === "text" && textValue !== null && !textClipped) return textValue;
    if (extractedText !== null && extractedText.trim() !== "") return extractedText;
    return null;
  };

  const copyCurrent = async () => {
    setCopying(true);
    try {
      const value = await resolveCopyText();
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

  const textNotice = renderFailed
    ? RENDER_FAILED_NOTICE
    : largeSkipped
      ? LARGE_OFFICE_TEXT_NOTICE
      : (view === "text" ? textClipped : largeTextBytes)
        ? LARGE_TEXT_NOTICE
        : null;

  const rendererProps = displayBytes === null
    ? null
    : {
        bytes: displayBytes,
        filename,
        mime,
        kind,
        truncated: largeTextBytes,
        onText: onRendererText,
        onError: onRenderError,
      };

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
      if (textState === "ready" && textValue !== null) {
        return (
          <>
            {textNotice !== null && (
              <Typography.Text type="secondary" className="uw-preview-hint" role="status">
                {textNotice}
              </Typography.Text>
            )}
            <pre className="uw-preview-text-view">{textValue}</pre>
          </>
        );
      }
      if (textState === "loading" || textState === "idle") {
        return <div className="uw-preview-status" role="status">正在加载文字视图…</div>;
      }
      return <UnsupportedState onDownload={onDownload} notice={textNotice} />;
    }
    if (bytes === null || rendererProps === null) {
      return <div className="uw-preview-status" role="status">正在加载预览…</div>;
    }
    if (showUnsupported) {
      return <UnsupportedState onDownload={onDownload} />;
    }
    const largeTextHint = largeTextBytes ? (
      <Typography.Text type="secondary" className="uw-preview-hint" role="status">
        {LARGE_TEXT_NOTICE}
      </Typography.Text>
    ) : null;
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
        return (
          <>
            {largeTextHint}
            <MarkdownPreview {...rendererProps} />
          </>
        );
      case "html":
        return (
          <>
            {largeTextHint}
            <HtmlPreview {...rendererProps} />
          </>
        );
      case "text":
        return (
          <>
            {largeTextHint}
            <TextPreview
              bytes={rendererProps.bytes}
              filename={rendererProps.filename}
              truncated={rendererProps.truncated}
              onText={rendererProps.onText}
              onError={rendererProps.onError}
            />
          </>
        );
      default:
        return <UnsupportedState onDownload={onDownload} />;
    }
  })();

  const toolbar = showToolbar ? (
    <div className="uw-preview-toolbar" role="toolbar" aria-label="预览工具">
      {allowTextToggle && (
        <>
          <Button
            size="small"
            type="text"
            className={view === "preview" ? "is-active" : undefined}
            icon={<EyeOutlined />}
            aria-label={KB_COPY.preview}
            aria-pressed={view === "preview"}
            title={KB_COPY.preview}
            disabled={processing}
            onClick={() => changeView("preview")}
          />
          <Button
            size="small"
            type="text"
            className={view === "text" ? "is-active" : undefined}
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
          type="text"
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
          type="text"
          icon={<DownloadOutlined />}
          aria-label={KB_COPY.download}
          title={KB_COPY.download}
          onClick={() => void onDownload()}
        />
      )}
      {onOpenExternal !== undefined && (
        <Button
          size="small"
          type="text"
          icon={<ExportOutlined />}
          aria-label={KB_COPY.openExternal}
          title={KB_COPY.openExternal}
          onClick={() => void onOpenExternal()}
        />
      )}
    </div>
  ) : null;

  return (
    <div className={`uw-preview${className !== undefined ? ` ${className}` : ""}`}>
      {toolbar !== null && (toolbarContainer !== null ? createPortal(toolbar, toolbarContainer) : toolbar)}
      <div className="uw-preview-body">{body}</div>
    </div>
  );
}
