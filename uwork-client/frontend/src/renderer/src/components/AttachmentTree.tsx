/** 附件清单内栏（设计 §13.7，形态参照「工作区文件」树侧栏）：本会话附件平铺＋筛选。

- 数据经附件桥 list 拉取并监听变更广播刷新，过滤 removed；
- 点击行切换预览目标（只传安全元数据视图，不持路径）；
- 挂在面板内容区右缘，宽约 260，左侧分隔线。
*/

import { useEffect, useMemo, useState } from "react";
import { Input } from "antd";
import {
  FileImageOutlined, FileOutlined, FilePdfOutlined, FileTextOutlined, SearchOutlined,
} from "@ant-design/icons";
import type { AttachmentView } from "../api";

/** 清单所需的最小桥面（main 为真源；api.ts 未列 onChanged 之外的新面）。 */
interface TreeBridge {
  list?: () => Promise<{ status: number; body?: { attachments?: AttachmentView[] } }>;
  onChanged?: (listener: () => void) => () => void;
}

function treeBridge(): TreeBridge | undefined {
  return window.uwork?.attachments as unknown as TreeBridge | undefined;
}

function iconOf(mime: string): React.ReactNode {
  if (mime.startsWith("image/")) return <FileImageOutlined />;
  if (mime === "application/pdf") return <FilePdfOutlined />;
  if (mime.startsWith("text/")) return <FileTextOutlined />;
  return <FileOutlined />;
}

export interface AttachmentTreeProps {
  activeId: string;
  onSelect: (attachment: AttachmentView) => void;
}

export function AttachmentTree({ activeId, onSelect }: AttachmentTreeProps) {
  const [attachments, setAttachments] = useState<AttachmentView[]>([]);
  const [filter, setFilter] = useState("");

  useEffect(() => {
    const bridge = treeBridge();
    const refresh = () => {
      void bridge?.list?.().then((result) => {
        if (result?.status !== 200 || !Array.isArray(result.body?.attachments)) return;
        setAttachments(result.body.attachments.filter((item) => item.status !== "removed"));
      });
    };
    refresh();
    return bridge?.onChanged?.(refresh) ?? undefined;
  }, []);

  const visible = useMemo(() => {
    const keyword = filter.trim().toLowerCase();
    if (keyword === "") return attachments;
    return attachments.filter((item) => item.name.toLowerCase().includes(keyword));
  }, [attachments, filter]);

  return (
    <aside className="uw-attachment-tree" aria-label="附件清单">
      <div className="uw-attachment-tree-search">
        <Input size="small" allowClear prefix={<SearchOutlined />} placeholder="筛选文件…"
          value={filter} onChange={(event) => setFilter(event.target.value)} />
      </div>
      <div className="uw-attachment-tree-list">
        {visible.length === 0 ? (
          <div className="uw-attachment-tree-empty">无匹配附件</div>
        ) : visible.map((item) => (
          <button key={item.attachment_id} type="button"
            className={`uw-attachment-tree-row${item.attachment_id === activeId ? " is-active" : ""}`}
            title={item.name} onClick={() => onSelect(item)}>
            <span className="uw-attachment-tree-icon">{iconOf(item.mime)}</span>
            <span className="uw-attachment-tree-name">{item.name}</span>
          </button>
        ))}
      </div>
    </aside>
  );
}