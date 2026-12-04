/** 附件预览面板（设计 §13.7）：窗口级右停靠区的独立表面，头部严格对齐「工作区文件」形态。

- 双行头部：第一行＝面板名＋全屏/关闭；第二行＝面包屑（本会话附件 › 文件名）＋
  视图切换（源码/预览）/编辑/更多/附件清单/系统打开下拉；
- 打开经 preload 附件桥签预览授权，沙箱 iframe 加载 uwork-preview 协议 URL；
- 源码视图经 edit 内容通道取全文、Monaco 只读承载（正文进 renderer 仅预览与编辑两开口）；
- 内容区右侧可收起附件清单内栏（筛选＋点击切换预览目标）；
- 宽度受控（store 收口），全屏占满窗口宽；关闭或切换附件即撤销预览会话；
- 本组件不读文件、不持有路径。
*/

import { Suspense, lazy, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Dropdown, Tooltip, message } from "antd";
import {
  CloseOutlined, CodeOutlined, EditOutlined, ExportOutlined, EyeOutlined, FolderOpenOutlined,
  FullscreenExitOutlined, FullscreenOutlined, MoreOutlined, ProfileOutlined,
} from "@ant-design/icons";
import type { AttachmentView } from "../api";
import { AttachmentEditor } from "./AttachmentEditor";
import { AttachmentTree } from "./AttachmentTree";
import { useAttachmentPanel } from "./attachmentPanelStore";
import { IconChevronRight } from "./ui/ChevronIcon";

const MonacoEditor = lazy(() => import("@monaco-editor/react"));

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
  showInFolder?: (attachmentId: string) => Promise<{
    status: number;
    body?: { ok?: boolean; code?: string; detail?: unknown };
  }>;
  editContent?: (attachmentId: string) => Promise<{
    status: number;
    body?: { content?: string; file_identity?: string; detail?: unknown };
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

function sourceLanguageOf(mime: string): string {
  if (mime === "text/markdown" || mime === "text/x-markdown") return "markdown";
  if (mime === "text/html") return "html";
  return "plaintext";
}

function monacoTheme(): string {
  return document.documentElement.dataset.uwBrightness === "dark" ? "vs-dark" : "light";
}

export interface AttachmentPanelProps {
  attachment: AttachmentView;
  onClose: () => void;
  /** 面板宽度（store 受控；拖拽只上报期望值，下限由 store 收口）。 */
  width: number;
  onWidthChange: (width: number) => void;
}

export function AttachmentPanel({ attachment, onClose, width, onWidthChange }: AttachmentPanelProps) {
  const { fullscreen, setFullscreen, openAttachment } = useAttachmentPanel();
  const [session, setSession] = useState<PreviewSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [view, setView] = useState<"preview" | "source">("preview");
  const [sourceText, setSourceText] = useState<string | null>(null);
  const [sourceError, setSourceError] = useState<string | null>(null);
  const [treeVisible, setTreeVisible] = useState(false);
  /** 保存写回/刷新预览后重建加载（预览始终呈现盘上内容）。 */
  const [reloadTick, setReloadTick] = useState(0);
  const sessionRef = useRef<PreviewSession | null>(null);
  const dragRef = useRef<{ startX: number; startWidth: number } | null>(null);
  const textLike = attachment.mime.startsWith("text/");
  const effectiveWidth = fullscreen ? "100%" : width;

  useEffect(() => {
    let disposed = false;
    sessionRef.current = null;
    setSession(null);
    setError(null);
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
  }, [attachment.attachment_id, reloadTick]);

  // 切换附件：回到预览态并清空源码/编辑态
  useEffect(() => {
    setEditing(false);
    setView("preview");
    setSourceText(null);
    setSourceError(null);
  }, [attachment.attachment_id]);

  // 源码视图：经 edit 内容通道取全文（main 唯一文本开口），Monaco 只读承载
  useEffect(() => {
    if (view !== "source") return undefined;
    let disposed = false;
    setSourceText(null);
    setSourceError(null);
    void (async () => {
      const result = await attachmentBridge()?.editContent?.(attachment.attachment_id);
      if (disposed) return;
      if (result !== undefined && result.status === 200 && typeof result.body?.content === "string") {
        setSourceText(result.body.content);
        return;
      }
      setSourceError(result === undefined ? "源码通道不可用" : errorTextOf(result.body));
    })();
    return () => { disposed = true; };
  }, [view, attachment.attachment_id, reloadTick]);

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

  const showInFolder = (): void => {
    void attachmentBridge()?.showInFolder?.(attachment.attachment_id).then((result) => {
      if (result === undefined) {
        void message.error("在访达中显示不可用");
        return;
      }
      if (result.status !== 200) {
        void message.error(errorTextOf(result.body));
      }
    });
  };

  const copyFileName = (): void => {
    if (typeof navigator !== "undefined" && navigator.clipboard !== undefined) {
      void navigator.clipboard.writeText(attachment.name).then(
        () => void message.success("已复制文件名"),
        () => void message.error("复制失败"),
      );
      return;
    }
    void message.error("复制失败");
  };

  const moreMenu = {
    items: [
      { key: "copy-name", label: "复制文件名" },
      { key: "refresh", label: "刷新预览" },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === "copy-name") copyFileName();
      if (key === "refresh") setReloadTick((tick) => tick + 1);
    },
  };

  // 打开方式下拉（参考图4 形态）：系统默认应用＋在访达中显示（复用 system_open 授权）
  const systemMenu = {
    items: [
      { key: "system-default", label: "系统默认应用", icon: <ExportOutlined /> },
      { key: "show-in-folder", label: "在访达中显示", icon: <FolderOpenOutlined /> },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === "system-default") openSystem();
      if (key === "show-in-folder") showInFolder();
    },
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

  const contentNode = ((): ReactNode => {
    if (editing && session !== null) {
      return (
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
      );
    }
    if (view === "source") {
      if (sourceError !== null) {
        return <div className="uw-attachment-panel-status" role="status">{sourceError}</div>;
      }
      if (sourceText === null) {
        return <div className="uw-attachment-panel-status" role="status">正在载入源码…</div>;
      }
      return (
        <Suspense fallback={<div className="uw-attachment-panel-status">源码加载中…</div>}>
          <MonacoEditor
            language={sourceLanguageOf(attachment.mime)}
            value={sourceText}
            theme={monacoTheme()}
            height="100%"
            options={{
              readOnly: true,
              minimap: { enabled: false },
              fontSize: 12,
              wordWrap: "off",
              scrollBeyondLastLine: false,
              automaticLayout: true,
            }}
          />
        </Suspense>
      );
    }
    if (error !== null) {
      return <div className="uw-attachment-panel-status" role="status">{error}</div>;
    }
    if (session === null) {
      return <div className="uw-attachment-panel-status" role="status">正在打开预览…</div>;
    }
    return (
      <iframe
        key={session.sessionId}
        className="uw-attachment-panel-frame"
        sandbox=""
        src={session.url}
        title={attachment.name}
      />
    );
  })();

  const panelClassName = `uw-attachment-panel${fullscreen ? " is-fullscreen" : ""}`;
  return (
    // style-dynamic：宽度由拖拽与全屏切换驱动
    <aside className={panelClassName} style={{ width: effectiveWidth }} aria-label="附件预览">
      {!fullscreen && (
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
      )}
      <div className="uw-attachment-panel-head">
        <div className="uw-attachment-panel-head-row is-title">
          <span className="uw-attachment-panel-name">附件预览</span>
          <Tooltip title={fullscreen ? "退出全屏" : "全屏"}>
            <Button type="text" size="small" aria-label={fullscreen ? "退出全屏" : "全屏"}
              onClick={() => setFullscreen(!fullscreen)}>
              {fullscreen ? <FullscreenExitOutlined /> : <FullscreenOutlined />}
            </Button>
          </Tooltip>
          <Tooltip title="关闭">
            <Button type="text" size="small" aria-label="关闭预览" onClick={closePanel}>
              <CloseOutlined />
            </Button>
          </Tooltip>
        </div>
        <div className="uw-attachment-panel-head-row is-tools">
          <div className="uw-attachment-panel-crumbs" title={attachment.name}>
            <span className="uw-attachment-panel-crumb">本会话附件</span>
            <IconChevronRight className="uw-attachment-panel-crumb-sep" />
            <span className="uw-attachment-panel-crumb is-current">{attachment.name}</span>
          </div>
          {!editing && (
            <div className="uw-attachment-panel-tools">
              {textLike && (
                <>
                  <Tooltip title="源码视图">
                    <Button type="text" size="small" aria-label="源码视图"
                      className={view === "source" ? "is-active" : undefined}
                      onClick={() => setView("source")}>
                      <CodeOutlined />
                    </Button>
                  </Tooltip>
                  <Tooltip title="预览视图">
                    <Button type="text" size="small" aria-label="预览视图"
                      className={view === "preview" ? "is-active" : undefined}
                      onClick={() => setView("preview")}>
                      <EyeOutlined />
                    </Button>
                  </Tooltip>
                  <Tooltip title="编辑">
                    <Button type="text" size="small" aria-label="编辑"
                      disabled={session === null || error !== null}
                      onClick={() => setEditing(true)}>
                      <EditOutlined />
                    </Button>
                  </Tooltip>
                </>
              )}
              <Dropdown trigger={["click"]} placement="bottomRight" menu={moreMenu}>
                <Button type="text" size="small" aria-label="更多" title="更多">
                  <MoreOutlined />
                </Button>
              </Dropdown>
              <Tooltip title="附件清单">
                <Button type="text" size="small" aria-label="附件清单"
                  className={treeVisible ? "is-active" : undefined}
                  onClick={() => setTreeVisible((visibleNow) => !visibleNow)}>
                  <ProfileOutlined />
                </Button>
              </Tooltip>
              <Dropdown trigger={["click"]} placement="bottomRight" menu={systemMenu}>
                <Button type="text" size="small" aria-label="系统打开" title="系统打开">
                  <ExportOutlined />
                </Button>
              </Dropdown>
            </div>
          )}
        </div>
      </div>
      <div className="uw-attachment-panel-body">
        <div className="uw-attachment-panel-content">{contentNode}</div>
        {treeVisible && !editing && (
          <AttachmentTree activeId={attachment.attachment_id} onSelect={openAttachment} />
        )}
      </div>
    </aside>
  );
}