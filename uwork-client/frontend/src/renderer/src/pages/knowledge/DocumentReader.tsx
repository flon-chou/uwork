import {
  ExclamationCircleOutlined,
  FileExcelOutlined,
  FileImageOutlined,
  FileMarkdownOutlined,
  FilePdfOutlined,
  FilePptOutlined,
  FileTextOutlined,
  FileUnknownOutlined,
  FileWordOutlined,
  InfoCircleOutlined,
} from "@ant-design/icons";
import { Button, Collapse, Popover, Tag, Typography } from "antd";
import { useState, type ReactNode } from "react";
import type { KbDocRun } from "../../api";
import { UnifiedPreview, type PreviewSource } from "../../components/preview/UnifiedPreview";
import {
  DOC_ACTION_LABELS,
  KB_COPY,
  docErrorPresentation,
  docKindOf,
  docTypeLabel,
  formatFileSize,
  type DocKind,
} from "../../copy/knowledge";
import { formatDateTime } from "../../format/datetime";
import { DangerButton } from "../../components/ui/DangerButton";
import { useKbDocPreview } from "../../queries/kb";

export interface DocumentReaderProps {
  kbId: string;
  doc: KbDocRun;
  downloading: boolean;
  retrying: boolean;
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

/** 文档阅读区（US-CLI-205/207/208）：统一文件预览承载按类型渲染；失败文档原件同权可读。 */
export function DocumentReader({
  kbId,
  doc,
  downloading,
  retrying,
  onDownload,
  onDelete,
  onRetry,
  onViewCredits,
  onOpenExternally,
}: DocumentReaderProps) {
  const [toolsHost, setToolsHost] = useState<HTMLDivElement | null>(null);
  const kind = docKindOf(doc);
  const ready = doc.state === "ready";
  // 失败文档的原件仍在本机：预览、文字视图、复制与下载与可用文档同权（US-CLI-205，2026-12-25）
  const usable = ready || doc.state === "failed";
  const previewQuery = useKbDocPreview(kbId, doc.doc_id, usable);
  const errorCopy = docErrorPresentation(doc.error_code);

  const previewUrl = previewQuery.data?.url ?? "";
  const source: PreviewSource | null = usable && previewUrl !== ""
    ? {
        filename: doc.filename,
        mime: doc.content_type ?? "",
        previewUrl,
        textUrl: `${previewUrl}&view=text`,
        copyText: async () => {
          const bridge = window.uwork.kb;
          if (bridge === undefined) return null;
          const result = await bridge.docText({ kb_id: kbId, doc_id: doc.doc_id });
          return result.status === 200 && typeof result.body.text === "string"
            ? result.body.text
            : null;
        },
      }
    : null;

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
            {`${formatFileSize(doc.size)} · ${KB_COPY.addedAt(formatDateTime(doc.created_at))}`}
          </Typography.Text>
          {doc.summary.trim() !== "" && (
            <Popover
              trigger="click"
              placement="bottomLeft"
              title={KB_COPY.docSummary}
              content={<div className="uw-kb-reader-summary-pop">{doc.summary}</div>}
            >
              <Button
                size="small"
                type="text"
                className="uw-kb-reader-summary-trigger"
                icon={<InfoCircleOutlined />}
                aria-label={KB_COPY.docSummary}
                title={KB_COPY.docSummary}
              />
            </Popover>
          )}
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
        <div ref={setToolsHost} className="uw-kb-reader-tools" />
      </div>
      <div className="uw-kb-reader-body">
        {usable && previewQuery.isError ? (
          <div className="uw-kb-reader-status" role="alert">
            <Typography.Text type="secondary">{KB_COPY.readFail}</Typography.Text>
            <Button size="small" onClick={() => void previewQuery.refetch()}>{KB_COPY.retry}</Button>
          </div>
        ) : (
          <UnifiedPreview
            source={source}
            processing={doc.state === "processing"}
            processingText={KB_COPY.processingDoc}
            toolbarContainer={toolsHost}
            onDownload={onDownload}
            onOpenExternal={onOpenExternally}
            onRetry={async () => { await previewQuery.refetch(); }}
          />
        )}
      </div>
    </div>
  );
}
