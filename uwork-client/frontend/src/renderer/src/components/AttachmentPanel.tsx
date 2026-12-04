/** 附件预览面板（设计 §13.7）：窗口级右停靠区的独立表面，最小 420px。

- 由 App 右槽按 attachmentPanelStore 状态渲染；标题工具栏＝文件名＋系统打开＋关闭；
- 打开经 preload 附件桥签预览授权，沙箱 iframe 加载 uwork-preview 协议 URL；
- 关闭或切换附件即撤销预览会话；宽度受控（store 收口），拖拽手柄只报增量；
- 文件正文只经 uwork-preview 协议进 renderer，本组件不读文件、不持有路径。
*/

import { useEffect, useRef, useState } from "react";
import { Button, message } from "antd";
import { CloseOutlined, EditOutlined, ExportOutlined } from "@ant-design/icons";
import type { AttachmentView } from "../api";
import { AttachmentEditor } from "./AttachmentEditor";

interface PreviewSession {
  url: string;
  sessionId: string;
}

/** 附件桥的真实 IPC 体（{status,body}）：api.ts 类型声明滞后于 main 实现，以 main 为真源收窄。 */
interface PanelBridge {
  preview?: (attachmentId: string) => Promise<{
    status: number;
    body?: { ok?: boolean; preview_url?: string; preview_session_id?: string; detail?: unknown };
  }>;
  closePreview?: (previewSessionId: string) => Promise<{ status: number }>;
  openSystem?: (attachmentId: string) => Promise<{
    status: number;
    body?: { ok?: boolean; detail?: unknown };
  }>;
}

function attachmentBridge(): PanelBridge | undefined {
  return window.uwork?.attachments as unknown as PanelBridge | undefined;
}

/** 预览失败文案：detail 可能是纯文本或 {code,message} 嵌套（main/内核两种错误体）。 */
function errorTextOf(body: unknown): string {
  if (typeof body !== "object" || body === null) return "打开预览失败";
  const record = body as Record<string, unknown>;
  const detail = record.detail;
  if (typeof detail === "string" && detail !== "") return detail;
  if (typeof detail === "object" && detail !== null) {
    const nested = detail as Record<string, unknown>;
    if (typeof nested.message === "string" && nested.message !== "") return nested.message;
  }
  return "打开预览失败";
}

export interface AttachmentPanelProps {
  attachment: AttachmentView;
  onClose: () => void;
  /** 面板宽度（store 受控；拖拽只上报期望值，下限由 store 收口）。 */
  width: number;
  onWidthChange: (width: number) => void;
}

export function AttachmentPanel({ attachment, onClose, width, onWidthChange }: AttachmentPanelProps) {
  const [session, setSession] = useState<PreviewSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  /** 保存后重建 iframe（预览呈现盘上内容，写回后需重新加载）。 */
  const [reloadTick, setReloadTick] = useState(0);
  const sessionRef = useRef<PreviewSession | null>(null);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);

  useEffect(() => {
    let disposed = false;
    sessionRef.current = null;
    setSession(null);
    setError(null);
    setEditing(false);
    setReloadTick(0);
    void (async () => {
      const result = await attachmentBridge()?.preview?.(attachment.attachment_id);
      if (result === undefined) {
        if (!disposed) setError("预览通道不可用");
        return;
      }
      const body = result.body;
      if (
        result.status === 200
        && typeof body?.preview_url === "string"
        && typeof body?.preview_session_id === "string"
      ) {
        const next = { url: body.preview_url, sessionId: body.preview_session_id };
        if (disposed) {
          // 面板已关闭或已切换附件：撤销这次迟到的预览会话
          void attachmentBridge()?.closePreview?.(next.sessionId);
          return;
        }
        sessionRef.current = next;
        setSession(next);
        return;
      }
      if (!disposed) setError(errorTextOf(body));
    })();
    return () => {
      disposed = true;
      const current = sessionRef.current;
      if (current !== null) {
        sessionRef.current = null;
        void attachmentBridge()?.closePreview?.(current.sessionId);
      }
    };
  }, [attachment.attachment_id]);

  const closePanel = (): void => {
    const current = sessionRef.current;
    if (current !== null) {
      sessionRef.current = null;
      void attachmentBridge()?.closePreview?.(current.sessionId);
    }
    onClose();
  };

  const openSystem = (): void => {
    void attachmentBridge()?.openSystem?.(attachment.attachment_id).then((result) => {
      if (result !== undefined && result.status !== 200) {
        void message.error(errorTextOf(result.body));
      }
    });
  };

  const beginDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    dragRef.current = { startX: event.clientX, startWidth: width };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const moveDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    const drag = dragRef.current;
    if (drag === null) return;
    onWidthChange(drag.startWidth + drag.startX - event.clientX);
  };
  const endDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (dragRef.current === null) return;
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  };

  return (
    // style-dynamic：面板宽度由拖拽手柄实时驱动
    <aside className="uw-attachment-panel" style={{ width }} aria-label="附件预览">
      <div
        className="uw-attachment-panel-drag"
        role="separator"
        aria-orientation="vertical"
        aria-label="调整预览宽度"
        onPointerDown={beginDrag}
        onPointerMove={moveDrag}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      />
      <div className="uw-attachment-panel-head">
        <span className="uw-attachment-panel-title" title={attachment.name}>{attachment.name}</span>
        {attachment.mime.startsWith("text/") && (
          <Button type="text" size="small" aria-label="编辑" title="编辑"
            disabled={editing || session === null || error !== null}
            onClick={() => setEditing(true)}>
            <EditOutlined />
          </Button>
        )}
        <Button type="text" size="small" aria-label="系统打开" title="系统打开" onClick={openSystem}>
          <ExportOutlined />
        </Button>
        <Button type="text" size="small" aria-label="关闭预览" title="关闭预览" onClick={closePanel}>
          <CloseOutlined />
        </Button>
      </div>
      {editing && session !== null ? (
        <AttachmentEditor
          attachmentId={attachment.attachment_id}
          mime={attachment.mime}
          name={attachment.name}
          previewUrl={session.url}
          onCancel={() => setEditing(false)}
          onSaved={() => {
            setEditing(false);
            // 预览 iframe 呈现盘上内容：写回成功后重建以加载最新文本
            setReloadTick((tick) => tick + 1);
          }}
        />
      ) : error !== null ? (
        <div className="uw-attachment-panel-status" role="status">{error}</div>
      ) : session === null ? (
        <div className="uw-attachment-panel-status" role="status">正在打开预览…</div>
      ) : (
        <iframe
          key={`${session.sessionId}-${reloadTick}`}
          className="uw-attachment-panel-frame"
          sandbox=""
          src={session.url}
          title={attachment.name}
        />
      )}
    </aside>
  );
}