/** 工作面停靠区面板（附件整改 R5；设计 §13.7；2026-12-05 Qoder 同款顶层 tab 裁定）。

- 头行 tab 栏＝工作区 home（「工作区文件」＋文件树）／已开文件 tab／内置浏览器顶层 tab，
  各 tab 悬停显关闭钮；右侧「+」菜单重开 home/浏览器＋全屏/收起图标；
- 关最后一个文件 tab 回 home；关尽顶层 tab 为空态提示；home/浏览器/文件三体常驻挂载、
  只切可见性（保留预览会话与 webview 状态）；
- 附件与空间文件同面板打开：附件经 preload 附件桥签预览授权，沙箱 iframe 加载
  uwork-preview；空间文件先由 store 经附件桥登记，再以同一预览通道呈现；
- 源码视图经 edit 内容通道取全文、Monaco 直接编辑（不再有独立编辑态）；有改动
  时工具行出现「保存」，写回冲突（409）保留内容并可重新加载；
- 本组件不读文件、不持有路径。
*/

import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { App, Button, Dropdown, Tooltip, Typography } from "antd";
import {
  CloseOutlined, CodeOutlined, ExportOutlined, EyeOutlined, FolderOpenOutlined,
  GlobalOutlined, MoreOutlined, PlusOutlined, ProfileOutlined, TeamOutlined,
} from "@ant-design/icons";
import { AttachmentTree } from "./AttachmentTree";
import { BrowserPanel } from "./BrowserPanel";
import { SubAgentPanel } from "./SubAgentPanel";
import { DockWindowActions } from "./DockLauncher";
import { useAttachmentPanel, EMPTY_FILE_EDIT_STATE, type WorkspaceFileEditState, type WorkspaceFileTab } from "./attachmentPanelStore";
import { monacoKeybindingOf, onShortcut, registerCommandAvailability, type MonacoKeyApi } from "../shortcuts";
import { SHORTCUT_COMMANDS } from "../../../shared/basic-settings";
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
  saveContent?: (attachmentId: string, content: string, baseIdentity: string) => Promise<{
    status: number;
    body?: { ok?: boolean; file_identity?: string; code?: string; detail?: unknown };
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

export function WorkspacePanel() {
  const {
    homeOpen, browserOpen, subAgentTabs, workspace, activeKey, spaceId,
    closeTab, activateTab, openHome, openBrowserPage, setDockHidden, dockHidden,
  } = useAttachmentPanel();
  useEffect(() => {
    const offAvailability = registerCommandAvailability("workspace.toggle", () => true);
    const offCommand = onShortcut((commandId) => {
      if (commandId === "workspace.toggle") setDockHidden(!dockHidden);
    });
    return () => {
      offAvailability();
      offCommand();
    };
  }, [dockHidden, setDockHidden]);
  const [treeVisible, setTreeVisible] = useState(false);
  const activeFile = workspace.openFiles.find((file) => file.key === activeKey);
  const activeSubAgentTab = subAgentTabs.find((tab) => tab.key === activeKey) ?? null;
  const fileActive = activeKey !== null && activeKey !== "home"
    && activeKey !== "browser" && activeSubAgentTab === null;

  const newTabMenu = {
    items: [
      { key: "home", label: "打开工作区文件", icon: <FolderOpenOutlined /> },
      { key: "browser", label: "打开内置浏览器", icon: <GlobalOutlined /> },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === "home") openHome();
      if (key === "browser") openBrowserPage();
    },
  };

  const tabBar = (
    <div className="uw-doc-tabbar">
      <div className="uw-doc-tab-list" role="tablist" aria-label="已打开标签">
        {homeOpen && (
          <div className={`uw-doc-tab${activeKey === "home" ? " is-active" : ""}`}>
            <button
              type="button"
              role="tab"
              aria-selected={activeKey === "home"}
              className="uw-doc-tab-label"
              onClick={() => activateTab("home")}
            >
              <span aria-hidden="true"><FolderOpenOutlined className="uw-doc-tab-icon" /></span>
              工作区文件
            </button>
            <button
              type="button"
              className="uw-doc-tab-close"
              aria-label="关闭工作区文件"
              onClick={() => closeTab("home")}
            >
              <CloseOutlined />
            </button>
          </div>
        )}
        {workspace.openFiles.map((file) => (
          <div key={file.key} className={`uw-doc-tab${file.key === activeKey ? " is-active" : ""}`}>
            <button
              type="button"
              role="tab"
              aria-selected={file.key === activeKey}
              className="uw-doc-tab-label"
              title={file.name}
              onClick={() => activateTab(file.key)}
            >
              {file.name}
            </button>
            <button
              type="button"
              className="uw-doc-tab-close"
              aria-label={`关闭${file.name}`}
              onClick={() => closeTab(file.key)}
            >
              <CloseOutlined />
            </button>
          </div>
        ))}
        {browserOpen && (
          <div className={`uw-doc-tab${activeKey === "browser" ? " is-active" : ""}`}>
            <button
              type="button"
              role="tab"
              aria-selected={activeKey === "browser"}
              className="uw-doc-tab-label"
              onClick={() => activateTab("browser")}
            >
              <span aria-hidden="true"><GlobalOutlined className="uw-doc-tab-icon" /></span>
              内置浏览器
            </button>
            <button
              type="button"
              className="uw-doc-tab-close"
              aria-label="关闭内置浏览器"
              onClick={() => closeTab("browser")}
            >
              <CloseOutlined />
            </button>
          </div>
        )}
        {subAgentTabs.map((tab) => (
          <div key={tab.key} className={`uw-doc-tab${tab.key === activeKey ? " is-active" : ""}`}>
            <button
              type="button"
              role="tab"
              aria-selected={tab.key === activeKey}
              className="uw-doc-tab-label"
              title={tab.name}
              onClick={() => activateTab(tab.key)}
            >
              <span aria-hidden="true"><TeamOutlined className="uw-doc-tab-icon" /></span>
              {tab.name !== "" ? tab.name : "子 Agent"}
            </button>
            <button
              type="button"
              className="uw-doc-tab-close"
              aria-label={`关闭${tab.name !== "" ? tab.name : "子 Agent"}`}
              onClick={() => closeTab(tab.key)}
            >
              <CloseOutlined />
            </button>
          </div>
        ))}
      </div>
      <div className="uw-doc-tab-actions">
        <Dropdown trigger={["click"]} placement="bottomRight" menu={newTabMenu}>
          <Button type="text" size="small" aria-label="新建标签" title="新建标签">
            <PlusOutlined />
          </Button>
        </Dropdown>
        <DockWindowActions onCollapse={() => setDockHidden(true)} />
      </div>
    </div>
  );

  return (
    <section className="uw-workspace-panel" aria-label="工作面">
      {tabBar}
      {activeKey === null && (
        // 关尽顶层 tab 的缺省页：保留两快捷入口（2026-12-05 裁定），与「+」菜单同动作
        <div className="uw-dock-empty">
          <button type="button" className="uw-dock-empty-card" onClick={openHome}>
            <span className="uw-dock-empty-icon" aria-hidden="true"><FolderOpenOutlined /></span>
            <span className="uw-dock-empty-title">打开工作区文件</span>
          </button>
          <button type="button" className="uw-dock-empty-card" onClick={() => openBrowserPage()}>
            <span className="uw-dock-empty-icon" aria-hidden="true"><GlobalOutlined /></span>
            <span className="uw-dock-empty-title">打开内置浏览器</span>
          </button>
        </div>
      )}
      {activeKey === "home" && (
        <div className="uw-doc-body">
          <div className="uw-doc-empty-hint" role="status">
            <span className="uw-doc-empty-title">选择一个文件</span>
            <span>从右侧文件树列表选择文件，在这里预览。</span>
          </div>
          <AttachmentTree spaceId={spaceId} activeKey={null} />
        </div>
      )}
      <div className="uw-doc-browser" hidden={activeKey !== "browser"}>
        <BrowserPanel />
      </div>
      {activeSubAgentTab !== null && (
        <div className="uw-doc-body">
          <SubAgentPanel tab={activeSubAgentTab} />
        </div>
      )}
      <div className="uw-doc-body" hidden={!fileActive}>
        <div className="uw-doc-panes">
          {workspace.openFiles.map((file) => (
            <div key={file.key} className="uw-doc-pane"
              hidden={file.key !== activeKey}>
              <WorkspaceFilePane
                file={file}
                active={file.key === activeKey}
                treeVisible={treeVisible}
                onToggleTree={() => setTreeVisible((visible) => !visible)}
              />
            </div>
          ))}
        </div>
        {treeVisible && <AttachmentTree spaceId={spaceId} activeKey={activeFile?.key ?? null} />}
      </div>
    </section>
  );
}

interface WorkspaceFilePaneProps {
  file: WorkspaceFileTab;
  /** 激活 tab：保存动作仅由激活 pane 的 Monaco addAction 执行（隐藏 pane 不抢快捷键）。 */
  active: boolean;
  treeVisible: boolean;
  onToggleTree: () => void;
}

interface MonacoActionHandle {
  dispose(): void;
}

interface MonacoEditorHandle {
  addAction(action: {
    id: string;
    label: string;
    keybindings?: number[];
    run: () => void;
  }): MonacoActionHandle;
}

function defaultFileSaveKeys(): string | null {
  return SHORTCUT_COMMANDS.find((command) => command.id === "file.save")?.defaultKeys ?? null;
}

/** 读取主进程最终生效表中的 file.save 键（桥接缺失时回落同一注册表默认值）。 */
function useFileSaveKeys(): string | null {
  const [keys, setKeys] = useState<string | null>(defaultFileSaveKeys);
  useEffect(() => {
    let alive = true;
    const bridge = window.uwork?.basic;
    if (bridge === undefined) return undefined;
    void bridge.getShortcuts().then((view) => {
      if (!alive) return;
      const entry = view.commands.find((command) => command.id === "file.save");
      setKeys(entry === undefined ? null : entry.keys);
    }).catch(() => {});
    return () => { alive = false; };
  }, []);
  return keys;
}

function WorkspaceFilePane({ file, active, treeVisible, onToggleTree }: WorkspaceFilePaneProps) {
  const { message } = App.useApp();
  const { editStates, setFileEdit } = useAttachmentPanel();
  const edit = editStates[file.key] ?? EMPTY_FILE_EDIT_STATE;
  const { view, sourceText, sourceIdentity, dirty: sourceDirty, saving, conflict, sourceError } = edit;
  const editRef = useRef(edit);
  editRef.current = edit;
  const setEdit = useCallback((patch: Partial<WorkspaceFileEditState>) => {
    setFileEdit(file.key, patch);
  }, [file.key, setFileEdit]);
  const [session, setSession] = useState<PreviewSession | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  /** 保存写回/刷新预览后重建加载（预览始终呈现盘上内容）。 */
  const [reloadTick, setReloadTick] = useState(0);
  const sessionRef = useRef<PreviewSession | null>(null);
  const attachmentId = file.attachmentId;
  const textLike = file.mime.startsWith("text/");
  const fileSaveKeys = useFileSaveKeys();
  const activeRef = useRef(active);
  activeRef.current = active;
  const editorRef = useRef<MonacoEditorHandle | null>(null);
  const monacoRef = useRef<MonacoKeyApi | null>(null);
  const actionRef = useRef<MonacoActionHandle | null>(null);
  const saveRef = useRef<() => void>(() => {});

  useEffect(() => {
    let disposed = false;
    sessionRef.current = null;
    setSession(null);
    setError(null);
    if (attachmentId === undefined) {
      setError("文件尚未登记，无法预览");
      return undefined;
    }
    void (async () => {
      const result = await attachmentBridge()?.preview?.(attachmentId);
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
          // tab 已关闭或切换文件：撤销这次迟到的预览会话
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
  }, [attachmentId, reloadTick]);

  // 源码视图：经 edit 内容通道取全文（main 唯一文本开口），Monaco 直接编辑；
  // 已有缓冲区（含未保存改动）时不在视图往返/离页返回间重取，避免丢失编辑内容
  useEffect(() => {
    if (view !== "source" || attachmentId === undefined || sourceText !== null) return undefined;
    let disposed = false;
    setEdit({ sourceError: null, dirty: false, conflict: false });
    void (async () => {
      const result = await attachmentBridge()?.editContent?.(attachmentId);
      if (disposed) return;
      if (result !== undefined && result.status === 200 && typeof result.body?.content === "string") {
        setEdit({
          sourceText: result.body.content,
          sourceIdentity: result.body.file_identity ?? null,
        });
        return;
      }
      setEdit({ sourceError: result === undefined ? "源码通道不可用" : errorTextOf(result.body) });
    })();
    return () => { disposed = true; };
  }, [view, attachmentId, sourceText, setEdit]);

  const saveSource = useCallback(async (): Promise<void> => {
    const current = editRef.current;
    if (attachmentId === undefined || current.sourceText === null || current.saving || reloading) return;
    setEdit({ saving: true, sourceError: null, conflict: false });
    const result = await attachmentBridge()?.saveContent?.(
      attachmentId, current.sourceText, current.sourceIdentity ?? "",
    );
    if (result === undefined) {
      setEdit({ saving: false, sourceError: "编辑通道不可用" });
      return;
    }
    if (result.status === 200) {
      const stillSameText = editRef.current.sourceText === current.sourceText;
      const nextIdentity = typeof result.body?.file_identity === "string" && result.body.file_identity !== ""
        ? result.body.file_identity
        : current.sourceIdentity;
      setEdit({
        saving: false,
        dirty: !stillSameText,
        sourceIdentity: nextIdentity,
        sourceError: null,
        conflict: false,
      });
      // 预览 iframe 呈现盘上内容：写回成功后重建以加载最新文本
      setReloadTick((tick) => tick + 1);
      void message.success("已保存");
      // 写回即消耗本次 edit 授权：后台静默重签，源码态可继续编辑并再次保存；
      // 不回写正文——用户可能在响应间隙继续输入，身份只取盘上新基线
      void attachmentBridge()?.editContent?.(attachmentId).then((renewed) => {
        if (renewed !== undefined && renewed.status === 200
          && typeof renewed.body?.file_identity === "string" && renewed.body.file_identity !== "") {
          setEdit({ sourceIdentity: renewed.body.file_identity });
        }
      });
      return;
    }
    if (result.status === 409) {
      setEdit({
        saving: false,
        conflict: true,
        sourceError: result.body?.code === "ATTACHMENT_EDIT_CONFLICT"
          ? "文件已被外部改动，未覆盖保存；可复制编辑内容或重新加载"
          : errorTextOf(result.body),
      });
      return;
    }
    setEdit({ saving: false, sourceError: errorTextOf(result.body) });
  }, [attachmentId, reloading, setEdit]);
  saveRef.current = () => { void saveSource(); };

  const reloadSource = useCallback(async (): Promise<void> => {
    if (attachmentId === undefined || reloading) return;
    setReloading(true);
    const result = await attachmentBridge()?.editContent?.(attachmentId);
    setReloading(false);
    if (result !== undefined && result.status === 200 && typeof result.body?.content === "string") {
      setEdit({
        sourceText: result.body.content,
        sourceIdentity: result.body.file_identity ?? null,
        dirty: false,
        sourceError: null,
        conflict: false,
      });
      return;
    }
    setEdit({ sourceError: result === undefined ? "编辑通道不可用" : errorTextOf(result.body) });
  }, [attachmentId, reloading, setEdit]);

  const registerMonacoAction = useCallback((
    editor: MonacoEditorHandle,
    monaco: MonacoKeyApi,
  ): void => {
    actionRef.current?.dispose();
    actionRef.current = null;
    const binding = monacoKeybindingOf(monaco, fileSaveKeys);
    actionRef.current = editor.addAction({
      id: "uwork.file.save",
      label: "保存文件",
      ...(binding === null ? {} : { keybindings: [binding] }),
      run: () => {
        if (!activeRef.current) return;
        saveRef.current();
      },
    });
  }, [fileSaveKeys]);

  const onEditorMount = useCallback((editor: unknown, monaco: unknown): void => {
    editorRef.current = editor as MonacoEditorHandle;
    monacoRef.current = monaco as MonacoKeyApi;
    registerMonacoAction(editorRef.current, monacoRef.current);
  }, [registerMonacoAction]);

  // 键位异步读取晚于 Monaco 挂载（或改键后）时重注册保存动作，避免停留在旧键位
  useEffect(() => {
    if (editorRef.current === null || monacoRef.current === null) return;
    registerMonacoAction(editorRef.current, monacoRef.current);
  }, [fileSaveKeys, registerMonacoAction]);

  useEffect(() => {
    if (view === "source") return undefined;
    actionRef.current?.dispose();
    actionRef.current = null;
    editorRef.current = null;
    monacoRef.current = null;
    return undefined;
  }, [view]);

  useEffect(() => () => {
    actionRef.current?.dispose();
    actionRef.current = null;
  }, []);

  const openSystem = (): void => {
    if (attachmentId === undefined) return;
    void attachmentBridge()?.openSystem?.(attachmentId).then((result) => {
      if (result !== undefined && result.status !== 200) {
        void message.error(errorTextOf(result.body));
      }
    });
  };

  const showInFolder = (): void => {
    if (attachmentId === undefined) return;
    void attachmentBridge()?.showInFolder?.(attachmentId).then((result) => {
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
      void navigator.clipboard.writeText(file.name).then(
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

  const contentNode = ((): ReactNode => {
    if (view === "source") {
      if (sourceText === null) {
        return <div className="uw-attachment-panel-status" role="status">{sourceError ?? "正在载入源码…"}</div>;
      }
      return (
        <div className="uw-source-view">
          {sourceError !== null && (
            <div className="uw-source-notice" role="alert">
              <Typography.Text type="danger">{sourceError}</Typography.Text>
              {conflict && (
                <Button size="small" onClick={() => void reloadSource()} loading={reloading}>
                  重新加载
                </Button>
              )}
            </div>
          )}
          <Suspense fallback={<div className="uw-attachment-panel-status">源码加载中…</div>}>
            <MonacoEditor
              language={sourceLanguageOf(file.mime)}
              value={sourceText}
              onMount={onEditorMount}
              onChange={(next) => {
                setEdit({ sourceText: next ?? "", dirty: true });
              }}
              theme={monacoTheme()}
              height="100%"
              options={{
                minimap: { enabled: false },
                fontSize: 12,
                wordWrap: "off",
                scrollBeyondLastLine: false,
                automaticLayout: true,
              }}
            />
          </Suspense>
        </div>
      );
    }
    if (error !== null) {
      return <div className="uw-attachment-panel-status" role="status">{error}</div>;
    }
    if (session === null) {
      return <div className="uw-attachment-panel-status" role="status">正在打开预览…</div>;
    }
    // PDF 不能进沙箱 iframe：Chromium 会屏蔽沙箱帧里的内置 PDF 查看器（实测 ERR_BLOCKED_BY_CLIENT，
    // 画面空白）；预览协议对 PDF 只回原件字节并带 nosniff，故只对 PDF 去掉沙箱。
    const sandboxProps = file.mime === "application/pdf" ? {} : { sandbox: "" };
    return (
      <iframe
        key={session.sessionId}
        className="uw-attachment-panel-frame"
        {...sandboxProps}
        src={session.url}
        title={file.name}
      />
    );
  })();

  const trail = file.source === "space" && file.relPath !== undefined
    ? file.relPath.split("/")
    : [file.name];
  const sourceLabel = file.source === "space" ? "工作区文件" : "本会话附件";

  return (
    <div className="uw-attachment-pane">
      <div className="uw-attachment-panel-head">
        <div className="uw-attachment-panel-head-row is-tools">
          <div className="uw-attachment-panel-crumbs" title={trail.join(" / ")}>
            <span className="uw-attachment-panel-crumb">{sourceLabel}</span>
            {trail.map((segment, index) => (
              <span key={`${segment}-${index}`} className="uw-attachment-panel-crumb-group">
                <IconChevronRight className="uw-attachment-panel-crumb-sep" />
                <span className={`uw-attachment-panel-crumb${index === trail.length - 1 ? " is-current" : ""}`}>
                  {segment}
                </span>
              </span>
            ))}
          </div>
          <div className="uw-attachment-panel-tools">
            {textLike && (
              <>
                <Tooltip title="预览">
                  <Button type="text" size="small" aria-label="预览"
                    className={view === "preview" ? "is-active" : undefined}
                    onClick={() => setEdit({ view: "preview" })}>
                    <EyeOutlined />
                  </Button>
                </Tooltip>
                <Tooltip title="源码（可编辑）">
                  <Button type="text" size="small" aria-label="源码"
                    className={view === "source" ? "is-active" : undefined}
                    disabled={attachmentId === undefined}
                    onClick={() => setEdit({ view: "source" })}>
                    <CodeOutlined />
                  </Button>
                </Tooltip>
                {view === "source" && sourceDirty && (
                  <Button size="small" type="primary" className="uw-source-save"
                    loading={saving} onClick={() => void saveSource()}>
                    保存
                  </Button>
                )}
              </>
            )}
              <Dropdown trigger={["click"]} placement="bottomRight" menu={moreMenu}>
              <Button type="text" size="small" aria-label="更多" title="更多">
                <MoreOutlined />
              </Button>
            </Dropdown>
            <Tooltip title="文件列表">
              <Button type="text" size="small" aria-label="文件列表"
                className={treeVisible ? "is-active" : undefined}
                onClick={onToggleTree}>
                <ProfileOutlined />
              </Button>
            </Tooltip>
            <Dropdown trigger={["click"]} placement="bottomRight" menu={systemMenu}>
              <Button type="text" size="small" aria-label="系统打开" title="系统打开"
                disabled={attachmentId === undefined}>
                <ExportOutlined />
              </Button>
            </Dropdown>
          </div>
        </div>
      </div>
      <div className="uw-attachment-panel-body">
        <div className="uw-attachment-panel-content">{contentNode}</div>
      </div>
    </div>
  );
}