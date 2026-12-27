/** 工作面停靠区面板（附件整改 R5；设计 §13.7；2026-12-05 Qoder 同款顶层 tab 裁定）。

- 头行 tab 栏＝工作区 home（「工作区文件」＋文件树）／已开文件 tab／内置浏览器顶层 tab，
  各 tab 悬停显关闭钮；右侧「+」菜单重开 home/浏览器＋全屏/收起图标；
- 关最后一个文件 tab 回 home；关尽顶层 tab 为空态提示；home/浏览器/文件三体常驻挂载、
  只切可见性（保留预览会话与 webview 状态）；
- 附件与空间文件同面板打开：附件经 preload 附件桥签预览授权，统一 uwork-preview 通道
  交渲染层统一预览组件（US-CLI-207）呈现；空间文件先由 store 经附件桥登记，再以同一通道呈现；
- 源码视图经 edit 内容通道取全文、Monaco 直接编辑（不再有独立编辑态）；有改动
  时工具行出现「保存」，写回冲突（409）保留内容并可重新加载；
- 本组件不读文件、不持有路径。
*/

import { Suspense, lazy, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { App, Button, Dropdown, Tooltip, Typography } from "antd";
import {
  CheckOutlined, CloseOutlined, CodeOutlined, CopyOutlined, EyeOutlined, FileTextOutlined,
  FolderOpenOutlined, FolderOutlined, GlobalOutlined, MenuUnfoldOutlined, MoreOutlined,
  PlusOutlined, TeamOutlined,
} from "@ant-design/icons";
import { AttachmentTree } from "./AttachmentTree";
import { BrowserPanel } from "./BrowserPanel";
import { SubAgentPanel } from "./SubAgentPanel";
import { DockWindowActions } from "./DockLauncher";
import { useAttachmentPanel, EMPTY_FILE_EDIT_STATE, type WorkspaceFileEditState, type WorkspaceFileTab } from "./attachmentPanelStore";
import { monacoKeybindingOf, onShortcut, registerCommandAvailability, type MonacoKeyApi } from "../shortcuts";
import { SHORTCUT_COMMANDS } from "../../../shared/basic-settings";
import { IconChevronDown, IconChevronRight } from "./ui/ChevronIcon";
import { IconFileTree } from "./ui/FileTreeIcon";
import { UnifiedPreview, type PreviewSource } from "./preview/UnifiedPreview";
import { issueKbDocPreview, kbPreviewErrorMessage } from "./preview/kbDocPreview";
import { codeLanguageOf, previewKindOf } from "./preview/previewKind";
import { KB_COPY, kbErrorMessage } from "../copy/knowledge";

const MonacoEditor = lazy(() => import("@monaco-editor/react"));

interface PreviewSession {
  previewUrl: string;
  sessionId?: string;
  textUrl?: string;
  copyText?: () => Promise<string | null>;
}

function attachmentBridge() {
  return window.uwork?.attachments;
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
  const tabListRef = useRef<HTMLDivElement | null>(null);
  const activeFile = workspace.openFiles.find((file) => file.key === activeKey);
  const activeSubAgentTab = subAgentTabs.find((tab) => tab.key === activeKey) ?? null;
  const fileActive = activeKey !== null && activeKey !== "home"
    && activeKey !== "browser" && activeSubAgentTab === null;

  // 多标签溢出时横向滚动并保持当前标签可见
  useEffect(() => {
    const list = tabListRef.current;
    if (list === null) return;
    const tab = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]');
    if (tab === null) return;
    const item = tab.closest<HTMLElement>(".uw-doc-tab") ?? tab;
    const listRect = list.getBoundingClientRect();
    const itemRect = item.getBoundingClientRect();
    if (itemRect.width === 0) return;
    if (itemRect.left < listRect.left) list.scrollLeft -= listRect.left - itemRect.left;
    else if (itemRect.right > listRect.right) list.scrollLeft += itemRect.right - listRect.right;
  }, [activeKey, homeOpen, browserOpen, workspace.openFiles.length, subAgentTabs.length]);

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
      <div
        ref={tabListRef}
        className="uw-doc-tab-list"
        role="tablist"
        aria-label="已打开标签"
        onWheel={(event) => {
          const list = event.currentTarget;
          if (list.scrollWidth <= list.clientWidth) return;
          if (Math.abs(event.deltaY) > Math.abs(event.deltaX)) list.scrollLeft += event.deltaY;
        }}
      >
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
      <div className={`uw-doc-body${treeVisible ? " is-tree-visible" : ""}`} hidden={!fileActive}>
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

function IconOpenWith({ size = 15 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 18 18" fill="none" focusable="false" aria-hidden="true">
      <rect x="2.25" y="3.25" width="13.5" height="11.5" rx="2" stroke="currentColor" strokeWidth="1.4" />
      <path d="M2.5 6.5h13" stroke="currentColor" strokeWidth="1.4" />
      <rect x="4.4" y="4.4" width="2" height="1.1" rx="0.4" fill="currentColor" />
    </svg>
  );
}

function WorkspaceFilePane({ file, active, treeVisible, onToggleTree }: WorkspaceFilePaneProps) {
  const { message } = App.useApp();
  const { editStates, setFileEdit } = useAttachmentPanel();
  const workspaceFile = file.source !== "kb";
  const textLike = file.mime.startsWith("text/");
  const previewKind = previewKindOf(file.name, file.mime);
  // 代码文件在工作区走源码编辑器（语法高亮/行号），不再提供文本卡片预览；其余文本仍预览/源码可切
  const codeFile = workspaceFile && textLike && previewKind === "text" && codeLanguageOf(file.name) !== null;
  const edit = editStates[file.key]
    ?? { ...EMPTY_FILE_EDIT_STATE, view: codeFile ? "source" as const : "preview" as const };
  const { view, sourceText, sourceIdentity, dirty: sourceDirty, saving, conflict, sourceError } = edit;
  const effectiveView = codeFile ? "source" : view;
  const viewSwitchable = workspaceFile && textLike && !codeFile;
  const workspaceDocPreview = workspaceFile && (previewKind === "markdown" || previewKind === "html" || previewKind === "text");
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
  const [wordWrap, setWordWrap] = useState(false);
  const [kbToolsHost, setKbToolsHost] = useState<HTMLDivElement | null>(null);
  const sessionRef = useRef<PreviewSession | null>(null);
  const attachmentId = file.attachmentId;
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
    if (file.source === "kb") {
      const kbId = file.kbId;
      const documentId = file.documentId;
      if (kbId === undefined || documentId === undefined) {
        setError("文件尚未登记，无法预览");
        return undefined;
      }
      void (async () => {
        try {
          const next = await issueKbDocPreview({
            kb_id: kbId,
            document_id: documentId,
            filename: file.name,
          });
          if (!disposed) {
            setSession({
              previewUrl: next.previewUrl,
              ...(next.textUrl !== undefined ? { textUrl: next.textUrl } : {}),
              ...(next.copyText !== undefined ? { copyText: next.copyText } : {}),
            });
          }
        } catch (error) {
          if (!disposed) setError(kbPreviewErrorMessage(error));
        }
      })();
      return () => { disposed = true; };
    }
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
        const next: PreviewSession = {
          previewUrl: body.preview_url,
          sessionId: body.preview_session_id,
        };
        if (disposed) {
          // tab 已关闭或切换文件：撤销这次迟到的预览会话
          void attachmentBridge()?.closePreview?.(body.preview_session_id);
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
        if (current.sessionId !== undefined) {
          void attachmentBridge()?.closePreview?.(current.sessionId);
        }
      }
    };
  }, [file.source, file.name, file.kbId, file.documentId, attachmentId, reloadTick]);

  // 源码视图：经 edit 内容通道取全文（main 唯一文本开口），Monaco 直接编辑；
  // 已有缓冲区（含未保存改动）时不在视图往返/离页返回间重取，避免丢失编辑内容
  useEffect(() => {
    if (effectiveView !== "source" || attachmentId === undefined || sourceText !== null) return undefined;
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
  }, [effectiveView, attachmentId, sourceText, setEdit]);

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
      // 预览呈现盘上内容：写回成功后重建以加载最新文本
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
    if (effectiveView === "source") return undefined;
    actionRef.current?.dispose();
    actionRef.current = null;
    editorRef.current = null;
    monacoRef.current = null;
    return undefined;
  }, [effectiveView]);

  useEffect(() => () => {
    actionRef.current?.dispose();
    actionRef.current = null;
  }, []);

  const openSystem = (): void => {
    if (file.source === "kb") {
      if (file.kbId === undefined || file.documentId === undefined) return;
      const bridge = window.uwork.kb;
      if (bridge?.openDocExternally === undefined) {
        void message.error(KB_COPY.openExternalFailed);
        return;
      }
      void bridge.openDocExternally({ kb_id: file.kbId, doc_id: file.documentId }).then((result) => {
        if (result.status !== 200) void message.error(kbErrorMessage(result));
      });
      return;
    }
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

  const copyPath = (): void => {
    if (attachmentId === undefined) return;
    const bridge = attachmentBridge();
    if (bridge?.copyPath === undefined) {
      void message.error("复制失败");
      return;
    }
    void bridge.copyPath(attachmentId).then((result) => {
      if (result.status === 200) {
        void message.success("已复制路径");
        return;
      }
      void message.error(errorTextOf(result.body));
    });
  };

  const copyContent = async (): Promise<void> => {
    if (attachmentId === undefined) return;
    let content = sourceText;
    if (content === null) {
      const result = await attachmentBridge()?.editContent?.(attachmentId);
      if (result?.status === 200 && typeof result.body?.content === "string") content = result.body.content;
    }
    if (content === null) {
      void message.error("复制失败，请重试");
      return;
    }
    if (typeof navigator === "undefined" || navigator.clipboard === undefined) {
      void message.error("复制失败");
      return;
    }
    try {
      await navigator.clipboard.writeText(content);
      void message.success("已复制文件内容");
    } catch {
      void message.error("复制失败");
    }
  };

  const openInTerminal = (): void => {
    if (attachmentId === undefined) return;
    const bridge = attachmentBridge();
    if (bridge?.openInTerminal === undefined) {
      void message.error("无法在终端中打开");
      return;
    }
    void bridge.openInTerminal(attachmentId).then((result) => {
      if (result.status !== 200) void message.error(errorTextOf(result.body));
    });
  };

  const downloadFile = (): void => {
    if (file.source === "kb") {
      if (file.kbId === undefined || file.documentId === undefined) return;
      const bridge = window.uwork.kb;
      if (bridge?.download === undefined) {
        void message.error("保存失败，请重试");
        return;
      }
      void bridge.download({ kb_id: file.kbId, doc_id: file.documentId }).then((result) => {
        if (result.canceled) return;
        if (result.saved) {
          void message.success(KB_COPY.saveSuccess);
          return;
        }
        void message.error(result.detail ?? "保存失败，请重试");
      });
      return;
    }
    if (attachmentId === undefined) return;
    void attachmentBridge()?.download?.(attachmentId).then((result) => {
      if (result === undefined) {
        void message.error("下载失败，请稍后重试");
        return;
      }
      if (result.canceled === true) return;
      if (result.saved === true) {
        void message.success("已保存");
        return;
      }
      const detail = result.detail;
      void message.error(typeof detail === "string" && detail !== "" ? detail : "保存失败，请重试");
    });
  };

  const moreMenu = {
    items: [
      ...(attachmentId === undefined
        ? []
        : [{ key: "copy-path", label: "复制路径", icon: <CopyOutlined /> }]),
      ...(textLike && attachmentId !== undefined
        ? [{ key: "copy-content", label: "复制文件内容", icon: <FileTextOutlined /> }]
        : []),
      ...(textLike && effectiveView === "source"
        ? [{
            key: "toggle-wrap",
            label: wordWrap ? "关闭自动换行" : "启用自动换行",
            icon: <MenuUnfoldOutlined />,
          }]
        : []),
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === "copy-path") copyPath();
      if (key === "copy-content") void copyContent();
      if (key === "toggle-wrap") setWordWrap((prev) => !prev);
    },
  };

  const openWithMenu = {
    items: [
      {
        key: "system-default",
        icon: <IconOpenWith size={14} />,
        label: (
          <span className="uw-pane-openwith-item">
            <span>系统默认应用</span>
            <CheckOutlined className="uw-pane-openwith-check" aria-hidden="true" />
          </span>
        ),
      },
      { type: "divider" as const },
      { key: "show-in-folder", label: "在访达中显示", icon: <FolderOutlined /> },
      { key: "open-in-terminal", label: "在终端中打开目录", icon: <CodeOutlined /> },
    ],
    onClick: ({ key }: { key: string }) => {
      if (key === "system-default") openSystem();
      if (key === "show-in-folder") showInFolder();
      if (key === "open-in-terminal") openInTerminal();
    },
  };

  const contentNode = ((): ReactNode => {
    if (effectiveView === "source") {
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
              language={codeLanguageOf(file.name) ?? sourceLanguageOf(file.mime)}
              value={sourceText}
              onMount={onEditorMount}
              onChange={(next) => {
                setEdit({ sourceText: next ?? "", dirty: true });
              }}
              theme={monacoTheme()}
              height="100%"
              options={{
                minimap: { enabled: false },
                fontSize: 13,
                wordWrap: wordWrap ? "on" : "off",
                scrollBeyondLastLine: false,
                automaticLayout: true,
                padding: { top: 12, bottom: 12 },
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
    const source: PreviewSource = {
      filename: file.name,
      mime: file.mime,
      previewUrl: session.previewUrl,
      ...(session.textUrl === undefined ? {} : { textUrl: session.textUrl }),
      ...(session.copyText === undefined ? {} : { copyText: session.copyText }),
    };
    return (
      <UnifiedPreview
        key={session.sessionId ?? session.previewUrl}
        source={source}
        reloadToken={reloadTick}
        showToolbar={!workspaceFile}
        toolbarContainer={workspaceFile ? null : kbToolsHost}
        className={workspaceDocPreview ? "uw-preview-workspace-doc" : undefined}
        onDownload={downloadFile}
        onOpenExternal={openSystem}
        onRetry={() => setReloadTick((tick) => tick + 1)}
      />
    );
  })();

  const trail = file.source === "space" && file.relPath !== undefined
    ? file.relPath.split("/")
    : [file.name];
  const sourceLabel = file.source === "space" || file.source === "workspace"
    ? "工作区文件"
    : file.source === "kb"
      ? "知识库文档"
      : "本会话附件";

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
            {!workspaceFile && <div ref={setKbToolsHost} className="uw-pane-kb-tools" />}
            {viewSwitchable && (
              <div className="uw-pane-segments" role="group" aria-label="视图切换">
                <Tooltip title="源码（可编辑）">
                  <Button
                    type="text"
                    size="small"
                    aria-label="源码"
                    aria-pressed={effectiveView === "source"}
                    className={effectiveView === "source" ? "is-active" : undefined}
                    disabled={attachmentId === undefined}
                    onClick={() => setEdit({ view: "source" })}
                  >
                    <CodeOutlined />
                  </Button>
                </Tooltip>
                <Tooltip title="预览">
                  <Button
                    type="text"
                    size="small"
                    aria-label="预览"
                    aria-pressed={effectiveView === "preview"}
                    className={effectiveView === "preview" ? "is-active" : undefined}
                    disabled={attachmentId === undefined}
                    onClick={() => setEdit({ view: "preview" })}
                  >
                    <EyeOutlined />
                  </Button>
                </Tooltip>
              </div>
            )}
            {effectiveView === "source" && sourceDirty && (
              <Button size="small" type="primary" className="uw-source-save"
                loading={saving} onClick={() => void saveSource()}>
                保存
              </Button>
            )}
            {workspaceFile && (
              <Dropdown trigger={["click"]} placement="bottomRight" menu={moreMenu}>
                <Button type="text" size="small" aria-label="更多" title="更多">
                  <MoreOutlined />
                </Button>
              </Dropdown>
            )}
            <Tooltip title={treeVisible ? "隐藏文件树" : "显示文件树"}>
              <Button type="text" size="small"
                aria-label={treeVisible ? "隐藏文件树" : "显示文件树"}
                className={treeVisible ? "is-active" : undefined}
                onClick={onToggleTree}>
                <IconFileTree size={15} />
              </Button>
            </Tooltip>
            {workspaceFile && (
              <Dropdown trigger={["click"]} placement="bottomRight" menu={openWithMenu}>
                <Button type="text" size="small" className="uw-pane-open-with"
                  aria-label="打开方式" title="打开方式">
                  <IconOpenWith />
                  <span className="uw-pane-open-with-divider" aria-hidden="true" />
                  <IconChevronDown size={12} />
                </Button>
              </Dropdown>
            )}
          </div>
        </div>
      </div>
      <div className="uw-attachment-panel-body">
        <div className="uw-attachment-panel-content">{contentNode}</div>
      </div>
    </div>
  );
}