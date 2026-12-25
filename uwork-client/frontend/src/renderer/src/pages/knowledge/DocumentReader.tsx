import {
  CodeOutlined,
  CopyOutlined,
  DownloadOutlined,
  ExclamationCircleOutlined,
  ExportOutlined,
  EyeOutlined,
  FileExcelOutlined,
  FileImageOutlined,
  FileMarkdownOutlined,
  FilePdfOutlined,
  FilePptOutlined,
  FileTextOutlined,
  FileUnknownOutlined,
  FileWordOutlined,
} from "@ant-design/icons";
import { Button, Collapse, Popover, Skeleton, Tag, Typography } from "antd";
import type { ReactNode } from "react";
import { useState } from "react";
import type { KbDocRun } from "../../api";
import {
  DOC_ACTION_LABELS,
  KB_COPY,
  docErrorPresentation,
  docKindOf,
  docTypeLabel,
  isCopyableKind,
  isOfficeKind,
  type DocKind,
} from "../../copy/knowledge";
import { formatDateTime } from "../../format/datetime";
import { DangerButton } from "../../components/ui/DangerButton";
import { useKbDocPreview, useKbDocText } from "../../queries/kb";

export interface DocumentReaderProps {
  kbId: string;
  doc: KbDocRun;
  copying: boolean;
  downloading: boolean;
  retrying: boolean;
  onCopy: () => void;
  onDownload: () => void;
  onDelete: () => void;
  onRetry: () => void;
  onViewCredits: () => void;
  onOpenExternally: () => void;
}

export function docIconOf(kind: DocKind): ReactNode {
  switch (kind) {
    case "pdf":
      return <FilePdfOutlined />;
    case "image":
      return <FileImageOutlined />;
    case "markdown":
      return <FileMarkdownOutlined />;
    case "word":
      return <FileWordOutlined />;
    case "excel":
      return <FileExcelOutlined />;
    case "ppt":
      return <FilePptOutlined />;
    case "text":
      return <FileTextOutlined />;
    default:
      return <FileUnknownOutlined />;
  }
}

function QueryBlock({
  pending,
  failed,
  onRetry,
  children,
}: {
  pending: boolean;
  failed: boolean;
  onRetry: () => void;
  children: ReactNode;
}) {
  if (pending) return <Skeleton active paragraph={{ rows: 4 }} />;
  if (failed) {
    return (
      <div className="uw-kb-reader-status" role="alert">
        <Typography.Text type="secondary">{KB_COPY.readFail}</Typography.Text>
        <Button size="small" onClick={onRetry}>{KB_COPY.retry}</Button>
      </div>
    );
  }
  return <>{children}</>;
}

export function DocumentReader({
  kbId,
  doc,
  copying,
  downloading,
  retrying,
  onCopy,
  onDownload,
  onDelete,
  onRetry,
  onViewCredits,
  onOpenExternally,
}: DocumentReaderProps) {
  const kind = docKindOf(doc);
  const [markdownView, setMarkdownView] = useState<"preview" | "raw">("preview");
  const ready = doc.state === "ready";
  // 失败文档的原件仍在本机：预览、文本视图、复制与下载与可用文档同权（US-CLI-205，2026-12-25）
  const usable = ready || doc.state === "failed";
  // PDF 不内嵌渲染：Chromium 的内置阅读器在本应用窗口内只出空壳（实测），改为文字视图＋独立阅读器窗口。
  const isPdf = kind === "pdf";
  const needText =
    usable &&
    (isPdf ||
      kind === "text" ||
      isOfficeKind(kind) ||
      (kind === "markdown" && markdownView === "raw"));
  const needPreview =
    usable &&
    !isPdf &&
    ((kind === "markdown" && markdownView === "preview") || kind === "image");
  const textQuery = useKbDocText(kbId, doc.doc_id, needText);
  const previewQuery = useKbDocPreview(kbId, doc.doc_id, needPreview);

  // PDF 不能进沙箱 iframe：Chromium 会屏蔽沙箱帧里的内置 PDF 查看器（实测 ERR_BLOCKED_BY_CLIENT，
  // 画面空白）；该协议对 PDF 只回原件字节并带 nosniff，不回可执行内容，故只对 PDF 去掉沙箱。
  const frame = (url: string) => (
    <iframe
      className={kind === "pdf" ? "uw-kb-reader-frame uw-kb-reader-frame-pdf" : "uw-kb-reader-frame"}
      {...(kind === "pdf" ? {} : { sandbox: "" })}
      src={url}
      title={doc.filename}
    />
  );

  const textBlock = (text: string) => (
    <pre className="uw-kb-reader-text">{text}</pre>
  );

  const renderText = () => (
    <QueryBlock
      pending={textQuery.isPending}
      failed={textQuery.isError}
      onRetry={() => void textQuery.refetch()}
    >
      {textBlock(textQuery.data?.text ?? "")}
    </QueryBlock>
  );

  const renderPreview = () => (
    <QueryBlock
      pending={previewQuery.isPending}
      failed={previewQuery.isError}
      onRetry={() => void previewQuery.refetch()}
    >
      {kind === "image" ? (
        <img className="uw-kb-reader-image" src={previewQuery.data?.url ?? ""} alt={doc.filename} />
      ) : (
        frame(previewQuery.data?.url ?? "")
      )}
    </QueryBlock>
  );

  const copyable = isCopyableKind(kind);
  const errorCopy = docErrorPresentation(doc.error_code);

  // 失败原因收进标题栏提示图标：错误提示不占据文档原文位置（US-CLI-205，2026-12-25）
  const failureDetail = (
    <div className="uw-kb-reader-failure">
      <Typography.Text type="secondary">{errorCopy.reason}</Typography.Text>
      <div className="uw-kb-reader-actions">
        {errorCopy.actions.map((action) => {
          if (action === "retry") {
            return (
              <Button key={action} size="small" type="primary" loading={retrying} onClick={onRetry}>
                {DOC_ACTION_LABELS[action]}
              </Button>
            );
          }
          if (action === "download") {
            return (
              <Button key={action} size="small" loading={downloading} onClick={onDownload}>
                {DOC_ACTION_LABELS[action]}
              </Button>
            );
          }
          if (action === "delete") {
            return (
              <DangerButton
                key={action}
                size="small"
                confirmTitle={KB_COPY.deleteDocTitle(doc.filename)}
                confirmDescription={KB_COPY.deleteDocDescription}
                okText={KB_COPY.confirmDelete}
                onConfirm={onDelete}
              >
                {DOC_ACTION_LABELS[action]}
              </DangerButton>
            );
          }
          return (
            <Button key={action} size="small" onClick={onViewCredits}>
              {DOC_ACTION_LABELS[action]}
            </Button>
          );
        })}
      </div>
      {doc.error_detail !== null && doc.error_detail.length > 0 && (
        <Collapse
          size="small"
          className="uw-kb-reader-detail"
          items={[
            {
              key: "detail",
              label: KB_COPY.technicalDetail,
              children: <Typography.Text type="secondary" code>{doc.error_detail}</Typography.Text>,
            },
          ]}
        />
      )}
    </div>
  );

  return (
    <div className="uw-kb-reader">
      <div className="uw-kb-reader-head">
        <div className="uw-kb-reader-title">
          <span className="uw-kb-reader-name" title={doc.filename}>{doc.filename}</span>
          <Tag>{docTypeLabel(kind)}</Tag>
          <Typography.Text type="secondary" className="uw-kb-reader-time">
            {KB_COPY.addedAt(formatDateTime(doc.created_at))}
          </Typography.Text>
          {doc.state === "failed" && (
            <Popover
              trigger="click"
              placement="bottomLeft"
              title={KB_COPY.failedDocTitle}
              content={failureDetail}
            >
              <Button
                size="small"
                type="text"
                className="uw-kb-reader-failure-trigger"
                icon={<ExclamationCircleOutlined />}
                aria-label={KB_COPY.failureReason}
                title={KB_COPY.failedDocTitle}
              />
            </Popover>
          )}
        </div>
        {usable && (
          <div className="uw-kb-reader-tools">
            {kind === "markdown" && (
              <>
                <Button
                  size="small"
                  type={markdownView === "preview" ? "primary" : "default"}
                  icon={<EyeOutlined />}
                  aria-label={KB_COPY.preview}
                  aria-pressed={markdownView === "preview"}
                  title={KB_COPY.preview}
                  onClick={() => setMarkdownView("preview")}
                />
                <Button
                  size="small"
                  type={markdownView === "raw" ? "primary" : "default"}
                  icon={<CodeOutlined />}
                  aria-label={KB_COPY.rawView}
                  aria-pressed={markdownView === "raw"}
                  title={KB_COPY.rawView}
                  onClick={() => setMarkdownView("raw")}
                />
              </>
            )}
            {isPdf && (
              <Button
                size="small"
                icon={<ExportOutlined />}
                aria-label={KB_COPY.openExternal}
                title={KB_COPY.openExternal}
                onClick={onOpenExternally}
              />
            )}
            {copyable && (
              <Button
                size="small"
                icon={<CopyOutlined />}
                aria-label={KB_COPY.copy}
                title={KB_COPY.copy}
                loading={copying}
                onClick={onCopy}
              />
            )}
            <Button
              size="small"
              icon={<DownloadOutlined />}
              aria-label={KB_COPY.download}
              title={KB_COPY.download}
              loading={downloading}
              onClick={onDownload}
            />
          </div>
        )}
      </div>
      <div className="uw-kb-reader-body">
        {doc.state === "processing" && (
          <div className="uw-kb-reader-status" role="status">
            <Typography.Text type="secondary">{KB_COPY.processingDoc}</Typography.Text>
            <Button size="small" loading={downloading} onClick={onDownload}>
              {KB_COPY.processingDownload}
            </Button>
          </div>
        )}
        {usable && kind === "markdown" && (markdownView === "preview" ? renderPreview() : renderText())}
        {usable && kind === "text" && renderText()}
        {usable && isPdf && (
          <>
            <Typography.Text type="secondary" className="uw-kb-reader-hint">
              {KB_COPY.pdfTextHint}
            </Typography.Text>
            {renderText()}
          </>
        )}
        {usable && kind === "image" && renderPreview()}
        {usable && isOfficeKind(kind) && (
          <>
            <Typography.Text type="secondary" className="uw-kb-reader-hint">
              {KB_COPY.officeHint}
            </Typography.Text>
            {renderText()}
          </>
        )}
        {usable && kind === "other" && (
          <div className="uw-kb-reader-status" role="status">
            <Typography.Text type="secondary">{KB_COPY.unsupportedPreview}</Typography.Text>
          </div>
        )}
      </div>
    </div>
  );
}
