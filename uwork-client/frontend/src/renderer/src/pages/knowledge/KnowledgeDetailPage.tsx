import {
  ArrowLeftOutlined,
  EllipsisOutlined,
  ExclamationCircleOutlined,
  LinkOutlined,
  MenuFoldOutlined,
  MenuUnfoldOutlined,
} from "@ant-design/icons";
import {
  App,
  Button,
  Dropdown,
  Input,
  Modal,
  Skeleton,
  Spin,
  Typography,
  type MenuProps,
} from "antd";
import { useRef, useState, type DragEvent } from "react";
import { useNavigate, useParams } from "react-router";
import type { KbCard, KbDocRun } from "../../api";
import { QueryState } from "../../components/QueryState";
import {
  KB_COPY,
  docKindOf,
  formatFileSize,
  isCopyableKind,
  kbErrorMessage,
} from "../../copy/knowledge";
import { formatDateTime } from "../../format/datetime";
import {
  useKbDocs,
  useKbSpaces,
  useKbSupportedTypes,
  useKnowledgeBases,
  useRemoveDoc,
  useRemoveKb,
  useRetryDoc,
} from "../../queries/kb";
import { AddDocumentDialog } from "./AddDocumentDialog";
import { DocumentReader, docIconOf } from "./DocumentReader";
import { KbMetaDialog } from "./KbMetaDialog";
import { KbSpaceBindingDialog } from "./KbSpaceBindingDialog";
import "./knowledge.css";

type EditDialogState = KbCard | null;

function DocRow({
  doc,
  selected,
  copying,
  downloading,
  onSelect,
  onCopy,
  onDownload,
  onDelete,
}: {
  doc: KbDocRun;
  selected: boolean;
  copying: boolean;
  downloading: boolean;
  onSelect: () => void;
  onCopy: () => void;
  onDownload: () => void;
  onDelete: () => void;
}) {
  const kind = docKindOf(doc);
  const copyable = isCopyableKind(kind);
  const menuItems: MenuProps["items"] = [
    ...(copyable ? [{ key: "copy", label: KB_COPY.copy }] : []),
    { key: "download", label: KB_COPY.download },
    { type: "divider" as const },
    { key: "delete", label: KB_COPY.delete, danger: true },
  ];
  const onMenuClick: MenuProps["onClick"] = ({ key, domEvent }) => {
    domEvent.stopPropagation();
    if (key === "copy") onCopy();
    else if (key === "download") onDownload();
    else if (key === "delete") onDelete();
  };
  return (
    <div className={`uw-kb-doc-row${selected ? " is-selected" : ""}`} data-testid="kb-doc-row">
      <button
        type="button"
        className="uw-kb-doc-row-main"
        onClick={onSelect}
        aria-label={`查看文档 ${doc.filename}`}
      >
        <span className="uw-kb-doc-icon" aria-hidden="true">{docIconOf(kind)}</span>
        <span className="uw-kb-doc-text">
          <span className="uw-kb-doc-name" title={doc.filename}>{doc.filename}</span>
          <span className="uw-kb-doc-sub">
            {`${formatFileSize(doc.size)} · ${formatDateTime(doc.created_at)}`}
          </span>
          {doc.summary.trim() !== "" && (
            <span className="uw-kb-doc-summary" title={doc.summary}>{doc.summary}</span>
          )}
        </span>
        {doc.state === "processing" && <Spin size="small" aria-label="处理中" />}
        {doc.state === "failed" && (
          <ExclamationCircleOutlined
            className="uw-kb-doc-failed-icon"
            aria-label="处理失败"
            title="处理失败"
          />
        )}
      </button>
      <div className="uw-kb-doc-row-menu">
        <Dropdown
          trigger={["click"]}
          placement="bottomRight"
          menu={{ items: menuItems, onClick: onMenuClick }}
        >
          <Button
            size="small"
            type="text"
            icon={<EllipsisOutlined />}
            loading={copying || downloading}
            aria-label={`文档操作 ${doc.filename}`}
          />
        </Dropdown>
      </div>
    </div>
  );
}

export default function KnowledgeDetailPage() {
  const { message } = App.useApp();
  const params = useParams<{ kbId: string }>();
  const kbId = params.kbId ?? "";
  const navigate = useNavigate();
  const list = useKnowledgeBases();
  const docs = useKbDocs(kbId.length > 0 ? kbId : null);
  const spaces = useKbSpaces(kbId.length > 0 ? kbId : null);
  const supported = useKbSupportedTypes();
  const removeKb = useRemoveKb();
  const removeDoc = useRemoveDoc(kbId);
  const retryDoc = useRetryDoc(kbId);

  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [docKeyword, setDocKeyword] = useState("");
  const [selectedDocId, setSelectedDocId] = useState<string | null>(null);
  const [editDialog, setEditDialog] = useState<EditDialogState>(null);
  const [deleteKbTarget, setDeleteKbTarget] = useState<KbCard | null>(null);
  const [deleteDocTarget, setDeleteDocTarget] = useState<KbDocRun | null>(null);
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [copyingId, setCopyingId] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [retryingId, setRetryingId] = useState<string | null>(null);
  const [removingKb, setRemovingKb] = useState(false);
  const [removingDoc, setRemovingDoc] = useState(false);
  const [bindDialogOpen, setBindDialogOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const copyDoc = async (doc: KbDocRun) => {
    const kind = docKindOf(doc);
    if (!isCopyableKind(kind)) return;
    setCopyingId(doc.doc_id);
    try {
      const bridge = window.uwork.kb;
      if (bridge === undefined) {
        message.error(KB_COPY.copiedFail);
        return;
      }
      const result = await bridge.docText({ kb_id: kbId, doc_id: doc.doc_id });
      if (result.status !== 200) {
        message.error(KB_COPY.copiedFail);
        return;
      }
      const text = typeof result.body.text === "string" ? result.body.text : "";
      await navigator.clipboard.writeText(text);
      message.success(KB_COPY.copiedSuccess);
    } catch {
      message.error(KB_COPY.copiedFail);
    } finally {
      setCopyingId(null);
    }
  };

  const downloadDoc = async (doc: KbDocRun) => {
    setDownloadingId(doc.doc_id);
    try {
      const result = await window.uwork.kb?.download({ kb_id: kbId, doc_id: doc.doc_id });
      if (result === undefined) {
        message.error("保存失败，请重试");
        return;
      }
      if (result.canceled) return;
      if (result.saved) message.success(KB_COPY.saveSuccess);
      else message.error(result.detail ?? "保存失败，请重试");
    } catch {
      message.error("保存失败，请重试");
    } finally {
      setDownloadingId(null);
    }
  };

  const openExternally = async (doc: KbDocRun) => {
    const bridge = window.uwork.kb;
    if (bridge?.openDocExternally === undefined) {
      message.error(KB_COPY.openExternalFailed);
      return;
    }
    const result = await bridge.openDocExternally({ kb_id: kbId, doc_id: doc.doc_id });
    if (result.status !== 200) message.error(kbErrorMessage(result));
  };

  const retryDocument = async (doc: KbDocRun) => {
    setRetryingId(doc.doc_id);
    try {
      const result = await retryDoc.mutateAsync(doc.doc_id);
      if (result.status === 200) {
        const newId = typeof result.body.doc_id === "string" ? result.body.doc_id : "";
        if (newId.length > 0 && selectedDocId === doc.doc_id) setSelectedDocId(newId);
        message.success("已重新提交处理");
      } else {
        message.error(kbErrorMessage(result));
      }
    } finally {
      setRetryingId(null);
    }
  };

  const deleteDocNow = async (target: KbDocRun) => {
    setRemovingDoc(true);
    try {
      const result = await removeDoc.mutateAsync(target.doc_id);
      if (result.status === 200) {
        message.success(KB_COPY.docDeleteSuccess);
        if (selectedDocId === target.doc_id) setSelectedDocId(null);
        setDeleteDocTarget(null);
      } else {
        message.error(kbErrorMessage(result));
      }
    } finally {
      setRemovingDoc(false);
    }
  };

  const confirmDeleteDoc = async () => {
    if (deleteDocTarget === null) return;
    await deleteDocNow(deleteDocTarget);
  };

  const confirmDeleteKb = async () => {
    if (deleteKbTarget === null) return;
    setRemovingKb(true);
    try {
      const result = await removeKb.mutateAsync(deleteKbTarget.kb_id);
      if (result.status === 200) {
        message.success(KB_COPY.deleteSuccess);
        navigate("/knowledge");
      } else {
        message.error(kbErrorMessage(result));
      }
    } finally {
      setRemovingKb(false);
    }
  };

  const openPicker = () => {
    if (supported.isError) {
      message.error(KB_COPY.addUnavailable);
      return;
    }
    fileInputRef.current?.click();
  };

  const onDropFiles = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    const files = Array.from(event.dataTransfer.files);
    if (files.length === 0) return;
    if (supported.isError) {
      message.error(KB_COPY.addUnavailable);
      return;
    }
    setPendingFiles(files);
  };

  const accept = (supported.data?.extensions ?? []).join(",");

  return (
    <div className="uw-page uw-kb-detail-page">
      <div className="uw-page-inner uw-kb-detail-inner">
        <QueryState query={list}>
          {(data) => {
            const kb = data.kbs.find((item) => item.kb_id === kbId);
            if (kb === undefined) {
              return (
                <div className="uw-kb-detail-missing">
                  <Typography.Text type="secondary">知识库不存在或已删除</Typography.Text>
                  <Button onClick={() => navigate("/knowledge")}>返回知识库</Button>
                </div>
              );
            }
            const allDocs = docs.data?.docs ?? [];
            const needle = docKeyword.trim().toLowerCase();
            const visibleDocs = needle.length === 0
              ? allDocs
              : allDocs.filter((doc) => doc.filename.toLowerCase().includes(needle));
            const selectedDoc =
              allDocs.find((doc) => doc.doc_id === selectedDocId) ?? null;
            const kbMenuItems: MenuProps["items"] = [
              { key: "rename", label: KB_COPY.rename },
              { type: "divider" },
              { key: "delete", label: KB_COPY.delete, danger: true },
            ];
            const onKbMenuClick: MenuProps["onClick"] = ({ key }) => {
              if (key === "rename") setEditDialog(kb);
              else if (key === "delete") setDeleteKbTarget(kb);
            };
            const spaceCount = spaces.data?.length ?? 0;
            return (
              <div className="uw-kb-detail">
                <header className="uw-kb-detail-top">
                  <div className="uw-kb-detail-top-left">
                    <Button
                      type="text"
                      size="small"
                      icon={<ArrowLeftOutlined />}
                      aria-label="返回知识库"
                      onClick={() => navigate("/knowledge")}
                    />
                    <Button
                      type="text"
                      size="small"
                      icon={leftCollapsed ? <MenuUnfoldOutlined /> : <MenuFoldOutlined />}
                      aria-label={leftCollapsed ? "展开文档列表" : "收起文档列表"}
                      onClick={() => setLeftCollapsed((value) => !value)}
                    />
                    <h1 className="uw-kb-detail-title" title={kb.name}>{kb.name}</h1>
                  </div>
                  <div className="uw-kb-detail-top-right">
                    <Button
                      type="text"
                      size="small"
                      icon={<LinkOutlined />}
                      onClick={() => setBindDialogOpen(true)}
                    >
                      {KB_COPY.bindSpaceEntry}
                    </Button>
                    <Dropdown
                      trigger={["click"]}
                      placement="bottomRight"
                      menu={{ items: kbMenuItems, onClick: onKbMenuClick }}
                    >
                      <Button type="text" size="small" icon={<EllipsisOutlined />} aria-label="更多操作" />
                    </Dropdown>
                  </div>
                </header>
                <div className="uw-kb-detail-meta">
                  <span className="uw-kb-detail-desc" title={kb.description}>
                    {kb.description.trim().length > 0 ? kb.description : KB_COPY.noDescription}
                  </span>
                  <span className="uw-kb-detail-spaces">
                    {KB_COPY.boundSpaces(spaceCount)}
                  </span>
                </div>
                <div
                  className="uw-kb-detail-body"
                  data-testid="kb-dropzone"
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={onDropFiles}
                >
                  {!leftCollapsed && (
                    <aside className="uw-kb-detail-left">
                      <Input
                        allowClear
                        value={docKeyword}
                        onChange={(event) => setDocKeyword(event.target.value)}
                        placeholder={KB_COPY.searchDoc}
                        aria-label={KB_COPY.searchDoc}
                      />
                      <input
                        ref={fileInputRef}
                        type="file"
                        multiple
                        hidden
                        aria-label="选择文档"
                        accept={accept.length > 0 ? accept : undefined}
                        onChange={(event) => {
                          const files = Array.from(event.target.files ?? []);
                          event.target.value = "";
                          if (files.length > 0) setPendingFiles(files);
                        }}
                      />
                      <Button type="primary" block onClick={openPicker}>
                        {KB_COPY.addDoc}
                      </Button>
                      <Typography.Text type="secondary" className="uw-kb-add-cost-note">
                        {KB_COPY.addCostNotice}
                      </Typography.Text>
                      <div className="uw-kb-doc-list">
                        {docs.isPending ? (
                          <Skeleton active paragraph={{ rows: 3 }} />
                        ) : docs.isError ? (
                          <div className="uw-kb-reader-status" role="alert">
                            <Typography.Text type="secondary">{KB_COPY.readFail}</Typography.Text>
                            <Button size="small" onClick={() => void docs.refetch()}>{KB_COPY.retry}</Button>
                          </div>
                        ) : allDocs.length === 0 ? (
                          <div className="uw-kb-docs-empty">
                            <Typography.Text type="secondary">{KB_COPY.emptyDocs}</Typography.Text>
                            <Typography.Text type="secondary">{KB_COPY.emptyDocsHint}</Typography.Text>
                          </div>
                        ) : visibleDocs.length === 0 ? (
                          <div className="uw-kb-docs-empty">
                            <Typography.Text type="secondary">{KB_COPY.emptySearchDocs}</Typography.Text>
                          </div>
                        ) : (
                          visibleDocs.map((doc) => (
                            <DocRow
                              key={doc.doc_id}
                              doc={doc}
                              selected={doc.doc_id === selectedDocId}
                              copying={copyingId === doc.doc_id}
                              downloading={downloadingId === doc.doc_id}
                              onSelect={() => setSelectedDocId(doc.doc_id)}
                              onCopy={() => void copyDoc(doc)}
                              onDownload={() => void downloadDoc(doc)}
                              onDelete={() => setDeleteDocTarget(doc)}
                            />
                          ))
                        )}
                      </div>
                    </aside>
                  )}
                  <section className="uw-kb-detail-right">
                    {selectedDoc === null ? (
                      <div className="uw-kb-reader-empty">
                        <Typography.Text type="secondary">{KB_COPY.chooseDoc}</Typography.Text>
                      </div>
                    ) : (
                      <DocumentReader
                        key={selectedDoc.doc_id}
                        kbId={kbId}
                        doc={selectedDoc}
                        downloading={downloadingId === selectedDoc.doc_id}
                        retrying={retryingId === selectedDoc.doc_id}
                        onDownload={() => void downloadDoc(selectedDoc)}
                        onDelete={() => deleteDocNow(selectedDoc)}
                        onRetry={() => void retryDocument(selectedDoc)}
                        onViewCredits={() => navigate("/settings/billing")}
                        onOpenExternally={() => void openExternally(selectedDoc)}
                      />
                    )}
                  </section>
                </div>
                <AddDocumentDialog
                  kbId={kbId}
                  files={pendingFiles}
                  supported={supported.data}
                  onClose={() => setPendingFiles([])}
                />
                <KbMetaDialog
                  open={editDialog !== null}
                  mode="edit"
                  kbId={editDialog?.kb_id}
                  initialName={editDialog?.name}
                  onCancel={() => setEditDialog(null)}
                  onSaved={() => setEditDialog(null)}
                />
                <KbSpaceBindingDialog
                  open={bindDialogOpen}
                  kbId={kbId}
                  kbName={kb.name}
                  onClose={() => setBindDialogOpen(false)}
                />
                <Modal
                  open={deleteKbTarget !== null}
                  title={deleteKbTarget === null ? "" : KB_COPY.deleteKbTitle(deleteKbTarget.name)}
                  onOk={() => void confirmDeleteKb()}
                  onCancel={() => setDeleteKbTarget(null)}
                  okText={KB_COPY.confirmDelete}
                  cancelText={KB_COPY.cancel}
                  okButtonProps={{ danger: true }}
                  cancelButtonProps={{ autoFocus: true }}
                  confirmLoading={removingKb}
                >
                  <Typography.Text type="secondary">{KB_COPY.deleteKbDescription}</Typography.Text>
                </Modal>
                <Modal
                  open={deleteDocTarget !== null}
                  title={deleteDocTarget === null ? "" : KB_COPY.deleteDocTitle(deleteDocTarget.filename)}
                  onOk={() => void confirmDeleteDoc()}
                  onCancel={() => setDeleteDocTarget(null)}
                  okText={KB_COPY.confirmDelete}
                  cancelText={KB_COPY.cancel}
                  okButtonProps={{ danger: true }}
                  cancelButtonProps={{ autoFocus: true }}
                  confirmLoading={removingDoc}
                >
                  <Typography.Text type="secondary">{KB_COPY.deleteDocDescription}</Typography.Text>
                </Modal>
              </div>
            );
          }}
        </QueryState>
      </div>
    </div>
  );
}
