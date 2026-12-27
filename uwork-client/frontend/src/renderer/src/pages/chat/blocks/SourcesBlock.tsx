/** 对话内检索命中来源列表（US-CLI-76/207；client-ui 检索来源展示，2026-12-25）：
 * 展示知识库名、文档名与命中片段；点击用统一文件预览打开该文档；未命中与失败不显示。 */

import { App } from "antd";
import { useState } from "react";
import type { PreviewSource } from "../../../components/preview/UnifiedPreview";
import {
  issueKbDocPreview,
  KbDocPreviewModal,
  showKbDocPreviewError,
  type KbDocRef,
} from "./KbDocPreviewModal";
import type { RetrievalHit } from "../UWorkChatProvider";

function hitKeyOf(hit: RetrievalHit): string {
  return `${hit.kb_id}:${hit.document_id}:${hit.chunk_index}`;
}

function docOf(hit: RetrievalHit): KbDocRef {
  return {
    kb_id: hit.kb_id,
    document_id: hit.document_id,
    filename: hit.filename,
    kb_name: hit.kb_name,
  };
}

export function SourcesBlockView({ hits }: { hits: RetrievalHit[] }) {
  const { message } = App.useApp();
  const [openHit, setOpenHit] = useState<RetrievalHit | null>(null);
  const [source, setSource] = useState<PreviewSource | null>(null);
  const [loadingKey, setLoadingKey] = useState<string | null>(null);

  const close = () => {
    setSource(null);
    setOpenHit(null);
  };

  const notify = (text: string) => message.error(text);

  const openPreview = async (hit: RetrievalHit) => {
    const key = hitKeyOf(hit);
    setLoadingKey(key);
    try {
      const next = await issueKbDocPreview(docOf(hit));
      setOpenHit(hit);
      setSource(next);
    } catch (error) {
      showKbDocPreviewError(error, notify);
    } finally {
      setLoadingKey(null);
    }
  };

  const retryPreview = async () => {
    if (openHit === null) return;
    try {
      setSource(await issueKbDocPreview(docOf(openHit)));
    } catch (error) {
      showKbDocPreviewError(error, notify);
    }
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
      <KbDocPreviewModal
        doc={openHit === null ? null : docOf(openHit)}
        source={source}
        onClose={close}
        onRetry={() => void retryPreview()}
      />
    </>
  );
}
