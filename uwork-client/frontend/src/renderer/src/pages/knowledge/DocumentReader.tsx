import {
  FileExcelOutlined,
  FileImageOutlined,
  FileMarkdownOutlined,
  FilePdfOutlined,
  FilePptOutlined,
  FileTextOutlined,
  FileUnknownOutlined,
  FileWordOutlined,
} from "@ant-design/icons";
import { Button, Collapse, Skeleton, Tag, Typography } from "antd";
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
}: DocumentReaderProps) {
  const kind = docKindOf(doc);
  const [markdownView, setMarkdownView] = useState<"preview" | "raw">("preview");
  const [pdfView, setPdfView] = useState<"reader" | "text">("reader");
  const ready = doc.state === "ready";
  const needText =
    ready &&
    (kind === "text" ||
      isOfficeKind(kind) ||
      (kind === "markdown" && markdownView === "raw") ||
      (kind === "pdf" && pdfView === "text"));
  const needPreview =
    ready &&
    ((kind === "markdown" && markdownView === "preview") ||
      (kind === "pdf" && pdfView === "reader") ||
      kind === "image");
  const textQuery = useKbDocText(kbId, doc.doc_id, needText);
  const previewQuery = useKbDocPreview(kbId, doc.doc_id, needPreview);

  const frame = (url: string) => (
    <iframe
      className="uw-kb-reader-frame"
      sandbox=""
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

  return (
    <div className="uw-kb-reader">
      <div className="uw-kb-reader-head">
        <div className="uw-kb-reader-title">
          <span className="uw-kb-reader-name" title={doc.filename}>{doc.filename}</span>
          <Tag>{docTypeLabel(kind)}</Tag>
          <Typography.Text type="secondary" className="uw-kb-reader-time">
            {KB_COPY.addedAt(formatDateTime(doc.created_at))}
          </Typography.Text>
        </div>
        {ready && (
          <div className="uw-kb-reader-tools">
            {kind === "markdown" && (
              <>
                <Button
                  size="small"
                  type={markdownView === "preview" ? "primary" : "default"}
                  aria-pressed={markdownView === "preview"}
                  onClick={() => setMarkdownView("preview")}
                >
                  {KB_COPY.preview}
                </Button>
                <Button
                  size="small"
                  type={markdownView === "raw" ? "primary" : "default"}
                  aria-pressed={markdownView === "raw"}
                  onClick={() => setMarkdownView("raw")}
                >
                  {KB_COPY.rawView}
                </Button>
              </>
            )}
            {kind === "pdf" && (
              <>
                <Button
                  size="small"
                  type={pdfView === "reader" ? "primary" : "default"}
                  aria-pressed={pdfView === "reader"}
                  onClick={() => setPdfView("reader")}
                >
                  阅读器
                </Button>
                <Button
                  size="small"
                  type={pdfView === "text" ? "primary" : "default"}
                  aria-pressed={pdfView === "text"}
                  onClick={() => setPdfView("text")}
                >
                  文本视图
                </Button>
              </>
            )}
            {copyable && (
              <Button size="small" loading={copying} onClick={onCopy}>
                {KB_COPY.copy}
              </Button>
            )}
            <Button size="small" loading={downloading} onClick={onDownload}>
              {KB_COPY.download}
            </Button>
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
        {doc.state === "failed" && (
          <div className="uw-kb-reader-failed" role="alert">
            <Typography.Text strong>{KB_COPY.failedDocTitle}</Typography.Text>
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
        )}
        {ready && kind === "markdown" && (markdownView === "preview" ? renderPreview() : renderText())}
        {ready && kind === "text" && renderText()}
        {ready && kind === "pdf" && (pdfView === "reader" ? renderPreview() : renderText())}
        {ready && kind === "image" && renderPreview()}
        {ready && isOfficeKind(kind) && (
          <>
            <Typography.Text type="secondary" className="uw-kb-reader-hint">
              {KB_COPY.officeHint}
            </Typography.Text>
            {renderText()}
          </>
        )}
        {ready && kind === "other" && (
          <div className="uw-kb-reader-status" role="status">
            <Typography.Text type="secondary">{KB_COPY.unsupportedPreview}</Typography.Text>
          </div>
        )}
      </div>
    </div>
  );
}
