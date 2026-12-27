/** 对话内检索命中来源列表（US-CLI-76/207；client-ui 检索来源展示，2026-12-25）：
 * 展示知识库名、文档名与命中片段；点击用统一文件预览打开该文档；未命中与失败不显示。 */

import { App, Modal, Typography } from "antd";
import { useState } from "react";
import { UnifiedPreview, type PreviewSource } from "../../../components/preview/UnifiedPreview";
import { KB_COPY, kbErrorMessage } from "../../../copy/knowledge";
import type { RetrievalHit } from "../UWorkChatProvider";
import "../../../components/preview/preview.css";

function hitKeyOf(hit: RetrievalHit): string {
  return `${hit.kb_id}:${hit.document_id}:${hit.chunk_index}`;
}

export function SourcesBlockView({ hits }: { hits: RetrievalHit[] }) {
  const { message } = App.useApp();
  const [openHit, setOpenHit] = useState<RetrievalHit | null>(null);
  const [source, setSource] = useState<PreviewSource | null>(null);
  const [open, setOpen] = useState(false);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);

  const close = () => {
    setOpen(false);
    setSource(null);
    setOpenHit(null);
  };

  const issueSource = async (hit: RetrievalHit): Promise<PreviewSource> => {
    const bridge = window.uwork.kb;
    if (bridge?.previewDoc === undefined) throw new Error("preview unavailable");
    const result = await bridge.previewDoc({ kb_id: hit.kb_id, doc_id: hit.document_id });
    const url = result.url;
    if (typeof url !== "string" || url === "") throw new Error("preview unavailable");
    return {
      filename: hit.filename,
      mime: "",
      previewUrl: url,
      textUrl: `${url}&view=text`,
      copyText: async () => {
        const text = await bridge.docText({ kb_id: hit.kb_id, doc_id: hit.document_id });
        return text.status === 200 && typeof text.body.text === "string" ? text.body.text : null;
      },
    };
  };

  const showIssueError = (error: unknown) => {
    const failure = error as { body?: Record<string, unknown> };
    if (failure.body !== undefined) {
      message.error(kbErrorMessage({ status: 0, body: failure.body }));
    } else {
      message.error(KB_COPY.readFail);
    }
  };

  const openPreview = async (hit: RetrievalHit) => {
    const key = hitKeyOf(hit);
    setLoadingKey(key);
    try {
      const next = await issueSource(hit);
      setOpenHit(hit);
      setSource(next);
      setOpen(true);
    } catch (error) {
      showIssueError(error);
    } finally {
      setLoadingKey(null);
    }
  };

  const retryPreview = async () => {
    if (openHit === null) return;
    try {
      setSource(await issueSource(openHit));
    } catch (error) {
      showIssueError(error);
    }
  };

  const download = async () => {
    if (openHit === null) return;
    const result = await window.uwork.kb?.download({
      kb_id: openHit.kb_id,
      doc_id: openHit.document_id,
    });
    if (result === undefined) {
      message.error("保存失败，请重试");
      return;
    }
    if (result.canceled) return;
    if (result.saved) message.success(KB_COPY.saveSuccess);
    else message.error(result.detail ?? "保存失败，请重试");
  };

  const openExternal = async () => {
    if (openHit === null) return;
    const bridge = window.uwork.kb;
    if (bridge?.openDocExternally === undefined) {
      message.error(KB_COPY.openExternalFailed);
      return;
    }
    const result = await bridge.openDocExternally({
      kb_id: openHit.kb_id,
      doc_id: openHit.document_id,
    });
    if (result.status !== 200) message.error(kbErrorMessage(result));
  };

  return (
    <>
      <div className="uw-chat-sources" role="list" aria-label="检索来源">
        <div className="uw-chat-sources-head">来源</div>
        {hits.map((hit) => (
          <button
            key={hitKeyOf(hit)}
            type="button"
            role="listitem"
            className="uw-chat-source"
            disabled={loadingKey === hitKeyOf(hit)}
            onClick={() => void openPreview(hit)}
          >
            <span className="uw-chat-source-meta">
              <span className="uw-chat-source-kb">{hit.kb_name}</span>
              <span className="uw-chat-source-doc" title={hit.filename}>{hit.filename}</span>
            </span>
            {hit.snippet !== "" && (
              <span className="uw-chat-source-snippet">{hit.snippet}</span>
            )}
          </button>
        ))}
      </div>
      <Modal
        open={open}
        title={openHit === null ? "" : `${openHit.kb_name} · ${openHit.filename}`}
        width={960}
        footer={null}
        onCancel={close}
        destroyOnHidden
      >
        {source !== null && (
          <UnifiedPreview
            source={source}
            className="uw-chat-preview-modal"
            onDownload={() => void download()}
            onOpenExternal={() => void openExternal()}
            onRetry={() => retryPreview()}
          />
        )}
      </Modal>
    </>
  );
}
