/** text/* 附件编辑器（设计 §13.8）：Monaco 懒加载；正文经 edit 内容通道取全文。

- 挂载经 main 附件桥 editContent 取全文与 file_identity，编辑基线优先取通道返回值，
  缺省回退调用方传入的 baseIdentity；
- 保存经 saveContent 写回（内核校验已消费 edit grant＋身份基线），409 冲突不覆盖、
  保留当前编辑内容并给出「重新加载」动作（经 editContent 刷新内容与身份基线）；
- Markdown 支持源码/预览切换，预览复用面板的 uwork-preview 沙箱 iframe（呈现盘上
  已保存内容，未保存内容不写盘）。
*/

import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { Button, Typography } from "antd";

const MonacoEditor = lazy(() => import("@monaco-editor/react"));

/** edit 内容通道结果体（{status,body}；main 为真源，api.ts 桥类型未经此通道）。 */
export interface AttachmentEditContentResult {
  status: number;
  body?: {
    content?: string;
    mime?: string;
    size?: number;
    file_identity?: string;
    detail?: unknown;
  };
}

export interface AttachmentSaveResult {
  status: number;
  body?: {
    ok?: boolean;
    size?: number;
    file_identity?: string;
    code?: string;
    detail?: unknown;
  };
}

export interface AttachmentEditorBridge {
  editContent: (attachmentId: string) => Promise<AttachmentEditContentResult>;
  saveContent: (attachmentId: string, content: string, baseIdentity: string) =>
    Promise<AttachmentSaveResult>;
}

export interface AttachmentEditorProps {
  attachmentId: string;
  mime: string;
  name?: string;
  /** 外部文件身份基线（编辑通道未回传 file_identity 时回退使用）。 */
  baseIdentity?: string;
  bridge?: AttachmentEditorBridge;
  /** Markdown 预览复用面板已签发的沙箱 URL。 */
  previewUrl?: string | null;
  onSaved?: () => void;
  onCancel: () => void;
}

function defaultBridge(): AttachmentEditorBridge | undefined {
  return window.uwork?.attachments as unknown as AttachmentEditorBridge | undefined;
}

/** 错误文案：detail 可能是纯文本或嵌套对象；冲突错误码单独判读。 */
function errorTextOf(body: unknown, fallback: string): string {
  if (typeof body !== "object" || body === null) return fallback;
  const detail = (body as Record<string, unknown>).detail;
  if (typeof detail === "string" && detail !== "") return detail;
  if (typeof detail === "object" && detail !== null) {
    const message = (detail as Record<string, unknown>).message;
    if (typeof message === "string" && message !== "") return message;
  }
  return fallback;
}

function isMarkdown(mime: string, name: string): boolean {
  return mime === "text/markdown" || mime === "text/x-markdown"
    || /\.(md|markdown)$/i.test(name);
}

const EXT_LANGUAGES: Record<string, string> = {
  md: "markdown", markdown: "markdown", json: "json", py: "python", js: "javascript",
  ts: "typescript", tsx: "typescript", yml: "yaml", yaml: "yaml", html: "html",
  css: "css", xml: "xml", sql: "sql", sh: "shell", toml: "ini", ini: "ini",
};

function languageOf(mime: string, name: string): string {
  if (mime === "text/markdown" || mime === "text/x-markdown") return "markdown";
  if (mime === "text/html") return "html";
  if (mime === "text/css") return "css";
  const dot = name.lastIndexOf(".");
  const ext = dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
  return EXT_LANGUAGES[ext] ?? "plaintext";
}

function monacoTheme(): string {
  return document.documentElement.dataset.uwBrightness === "dark" ? "vs-dark" : "light";
}

export function AttachmentEditor({
  attachmentId, mime, name = "", baseIdentity, bridge, previewUrl = null, onSaved, onCancel,
}: AttachmentEditorProps) {
  const [content, setContent] = useState<string | null>(null);
  const [identity, setIdentity] = useState<string | null>(baseIdentity ?? null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  /** 409 冲突/授权失效：保留编辑内容，开放「重新加载」以刷新基线。 */
  const [needsReload, setNeedsReload] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [markdownMode, setMarkdownMode] = useState<"source" | "preview">("source");
  // 桥在挂载时定格：面板传 window 桥或测试桩，二者生命周期都长于本次编辑
  const bridgeRef = useRef<AttachmentEditorBridge | undefined>(bridge ?? defaultBridge());
  const markdown = isMarkdown(mime, name);

  useEffect(() => {
    let disposed = false;
    setContent(null);
    setLoadError(null);
    setSaveError(null);
    setMarkdownMode("source");
    void (async () => {
      const result = await bridgeRef.current?.editContent?.(attachmentId);
      if (disposed) return;
      if (result !== undefined && result.status === 200 && typeof result.body?.content === "string") {
        setContent(result.body.content);
        if (typeof result.body.file_identity === "string" && result.body.file_identity !== "") {
          setIdentity(result.body.file_identity);
        }
        return;
      }
      setLoadError(result === undefined
        ? "编辑通道不可用"
        : errorTextOf(result.body, "取正文失败，无法编辑此附件"));
    })();
    return () => { disposed = true; };
  }, [attachmentId]);

  const save = async (): Promise<void> => {
    if (content === null || saving || reloading) return;
    setSaving(true);
    setSaveError(null);
    setNeedsReload(false);
    const result = await bridgeRef.current?.saveContent?.(attachmentId, content, identity ?? "");
    setSaving(false);
    if (result === undefined) {
      setSaveError("编辑通道不可用");
      return;
    }
    if (result.status === 200) {
      onSaved?.();
      return;
    }
    if (result.status === 409) {
      // 冲突不清空编辑内容：显式文案＋重新加载动作（刷新盘上内容与身份基线）
      setNeedsReload(true);
      setSaveError(result.body?.code === "ATTACHMENT_EDIT_CONFLICT"
        ? "文件已被外部改动，未覆盖保存；可复制编辑内容或重新加载"
        : errorTextOf(result.body, "保存冲突，请重新进入编辑后再保存"));
      return;
    }
    setSaveError(errorTextOf(result.body, "保存失败"));
  };

  const reloadContent = async (): Promise<void> => {
    if (reloading) return;
    setReloading(true);
    const result = await bridgeRef.current?.editContent?.(attachmentId);
    setReloading(false);
    if (result !== undefined && result.status === 200 && typeof result.body?.content === "string") {
      setContent(result.body.content);
      if (typeof result.body.file_identity === "string" && result.body.file_identity !== "") {
        setIdentity(result.body.file_identity);
      }
      setSaveError(null);
      setNeedsReload(false);
      return;
    }
    setSaveError(result === undefined ? "编辑通道不可用" : errorTextOf(result.body, "重新加载失败"));
  };

  const stateText = loadError ?? saveError ?? (content === null ? "正在载入正文…" : "");
  return (
    <div className="uw-attachment-editor">
      <div className="uw-attachment-editor-head">
        {markdown && (
          <>
            <Button size="small" type={markdownMode === "source" ? "default" : "text"}
              onClick={() => setMarkdownMode("source")}>源码</Button>
            <Button size="small" type={markdownMode === "preview" ? "default" : "text"}
              onClick={() => setMarkdownMode("preview")}>预览</Button>
          </>
        )}
        <Typography.Text
          className="uw-attachment-editor-state"
          type={loadError !== null || saveError !== null ? "danger" : "secondary"}
          role={stateText === "" ? undefined : "status"}
          data-tone={loadError !== null || saveError !== null ? "error" : undefined}
        >
          {stateText}
        </Typography.Text>
        {needsReload && (
          <Button size="small" onClick={() => void reloadContent()} loading={reloading}>重新加载</Button>
        )}
        <Button size="small" onClick={onCancel} disabled={saving || reloading}>取消</Button>
        <Button size="small" type="primary" onClick={() => void save()}
          disabled={content === null || reloading} loading={saving}>保存</Button>
      </div>
      <div className="uw-attachment-editor-body">
        {markdown && markdownMode === "preview" ? (
          previewUrl !== null && previewUrl !== "" ? (
            <iframe className="uw-attachment-panel-frame" sandbox="" src={previewUrl}
              title="Markdown 预览" />
          ) : (
            <div className="uw-attachment-panel-status" role="status">预览不可用</div>
          )
        ) : content !== null ? (
          <Suspense fallback={<div className="uw-attachment-panel-status">编辑器加载中…</div>}>
            <MonacoEditor
              language={languageOf(mime, name)}
              value={content}
              onChange={(next?: string) => setContent(next ?? "")}
              theme={monacoTheme()}
              height="100%"
              options={{
                minimap: { enabled: false },
                fontSize: 13,
                wordWrap: "on",
                scrollBeyondLastLine: false,
                automaticLayout: true,
              }}
            />
          </Suspense>
        ) : null}
      </div>
    </div>
  );
}