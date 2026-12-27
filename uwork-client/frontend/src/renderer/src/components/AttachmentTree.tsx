/** 工作区面板文件树（两来源）：本会话附件＋当前绑定空间文件，共用筛选框。

- 本会话附件经附件桥 list 拉取并监听变更广播刷新；空间文件按需逐层列目录，
  只持相对路径与安全元数据，绝对路径不出 main；
- 行点击经 store 开/激活文档 tab：附件开 attachment tab，空间文件经附件桥登记
  后开 space tab；登记失败显式呈现（不静默）；
- 树挂在面板内容区右缘（无已开文件时占满内容区），行高亮当前激活文档。
*/

import { useEffect, useMemo, useState } from "react";
import { Input, Tree } from "antd";
import type { TreeDataNode, TreeProps } from "antd";
import {
  FileImageOutlined, FileOutlined, FilePdfOutlined, FileTextOutlined, FolderOpenOutlined,
  SearchOutlined,
} from "@ant-design/icons";
import type { AttachmentView } from "../api";
import { useAttachmentPanel } from "./attachmentPanelStore";

export interface SpaceFileEntry {
  name: string;
  rel_path: string;
  is_dir: boolean;
  size: number;
  mime: string;
}

/** 树所需的最小桥面（main 为真源；api.ts 未列空间清单之外的新面）。 */
interface TreeBridge {
  list?: () => Promise<{ status: number; body?: { attachments?: AttachmentView[] } }>;
  onChanged?: (listener: () => void) => () => void;
  listSpaceFiles?: (spaceId: string, relPath: string) => Promise<{
    status: number;
    body?: { path?: string; entries?: SpaceFileEntry[]; detail?: unknown };
  }>;
}

function treeBridge(): TreeBridge | undefined {
  return window.uwork?.attachments as unknown as TreeBridge | undefined;
}

/** 错误文案：detail 可能是纯文本或 {code,message} 嵌套（main/内核两种错误体）。 */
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

function iconOf(mime: string): React.ReactNode {
  if (mime.startsWith("image/")) return <FileImageOutlined />;
  if (mime === "application/pdf") return <FilePdfOutlined />;
  if (mime.startsWith("text/")) return <FileTextOutlined />;
  return <FileOutlined />;
}

type RootState = "idle" | "loading" | "unavailable" | "ready" | { error: string };

export interface AttachmentTreeProps {
  spaceId: string | null;
  /** 当前激活文档 key（`attachment:`／`space:` 前缀），用于行高亮。 */
  activeKey: string | null;
}

export function AttachmentTree({ spaceId, activeKey }: AttachmentTreeProps) {
  const { openAttachmentTab, openSpaceFileTab } = useAttachmentPanel();
  const [attachments, setAttachments] = useState<AttachmentView[]>([]);
  const [filter, setFilter] = useState("");
  const [rootState, setRootState] = useState<RootState>("idle");
  const [childrenByPath, setChildrenByPath] = useState<Record<string, SpaceFileEntry[]>>({});
  const [loadedDirs, setLoadedDirs] = useState<string[]>([]);
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    const bridge = treeBridge();
    const refresh = (): void => {
      void bridge?.list?.().then((result) => {
        if (result?.status !== 200 || !Array.isArray(result.body?.attachments)) return;
        setAttachments(result.body.attachments.filter((item) => item.status !== "removed"));
      });
    };
    refresh();
    return bridge?.onChanged?.(refresh) ?? undefined;
  }, []);

  const loadRoot = async (): Promise<void> => {
    const bridge = treeBridge();
    if (spaceId === null) return;
    if (bridge?.listSpaceFiles === undefined) {
      setRootState("unavailable");
      return;
    }
    setRootState("loading");
    let result: Awaited<ReturnType<NonNullable<TreeBridge["listSpaceFiles"]>>>;
    try {
      result = await bridge.listSpaceFiles(spaceId, "");
    } catch {
      setRootState({ error: "读取空间文件失败" });
      return;
    }
    if (result.status !== 200) {
      setRootState({ error: errorTextOf(result.body, "读取空间文件失败") });
      return;
    }
    const entries = Array.isArray(result.body?.entries) ? result.body.entries : [];
    setChildrenByPath({ "": entries });
    setLoadedDirs([""]);
    setRootState("ready");
  };

  useEffect(() => {
    setChildrenByPath({});
    setLoadedDirs([]);
    setOpeningPath(null);
    setActionError(null);
    if (spaceId === null) {
      setRootState("idle");
      return;
    }
    void loadRoot();
  }, [spaceId]);

  const fetchChildren = async (parent: string): Promise<void> => {
    const bridge = treeBridge();
    if (bridge?.listSpaceFiles === undefined || spaceId === null) return;
    const result = await bridge.listSpaceFiles(spaceId, parent);
    if (result.status !== 200) {
      throw new Error(errorTextOf(result.body, "目录读取失败"));
    }
    const entries = Array.isArray(result.body?.entries) ? result.body.entries : [];
    setChildrenByPath((previous) => ({ ...previous, [parent]: entries }));
    setLoadedDirs((previous) => (previous.includes(parent) ? previous : [...previous, parent]));
  };

  const entryIndex = useMemo(() => {
    const index = new Map<string, SpaceFileEntry>();
    for (const entries of Object.values(childrenByPath)) {
      for (const entry of entries) index.set(entry.rel_path, entry);
    }
    return index;
  }, [childrenByPath]);

  const openSpaceFile = async (relPath: string): Promise<void> => {
    if (openingPath !== null) return;
    setOpeningPath(relPath);
    setActionError(null);
    try {
      await openSpaceFileTab(relPath);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "打开文件失败");
    } finally {
      setOpeningPath(null);
    }
  };

  const buildNodes = (parent: string): TreeDataNode[] =>
    (childrenByPath[parent] ?? []).map((entry) => {
      if (!entry.is_dir) {
        return {
          key: entry.rel_path,
          title: entry.name,
          icon: <FileTextOutlined />,
          isLeaf: true,
        };
      }
      const loaded = loadedDirs.includes(entry.rel_path);
      return {
        key: entry.rel_path,
        title: entry.name,
        icon: <FolderOpenOutlined />,
        isLeaf: loaded && (childrenByPath[entry.rel_path]?.length ?? 0) === 0,
        ...(loaded ? { children: buildNodes(entry.rel_path) } : {}),
      };
    });

  const onSpaceSelect: NonNullable<TreeProps["onSelect"]> = (_keys, info) => {
    const entry = entryIndex.get(String(info.node.key));
    if (entry === undefined || entry.is_dir) return;
    void openSpaceFile(entry.rel_path);
  };

  const onLoadData: NonNullable<TreeProps["loadData"]> = async (node) => {
    const parent = String(node.key);
    if (loadedDirs.includes(parent)) return;
    try {
      await fetchChildren(parent);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : "目录读取失败");
    }
  };

  const keyword = filter.trim().toLowerCase();
  const filtering = keyword !== "";
  // 历史空间文件预览曾以 upload 来源登记；工作区文件分组已列出同名同大小条目时，
  // 本会话附件不再重复展示（新登记已改用非上传来源，不进入 owner 附件清单）。
  const workspaceFileKeys = useMemo(() => new Set(
    [...entryIndex.values()].filter((entry) => !entry.is_dir)
      .map((entry) => `${entry.name}:${entry.size}`),
  ), [entryIndex]);
  const visibleAttachments = useMemo(() => {
    const candidates = attachments.filter(
      (item) => !workspaceFileKeys.has(`${item.name}:${item.size}`),
    );
    if (!filtering) return candidates;
    return candidates.filter((item) => item.name.toLowerCase().includes(keyword));
  }, [attachments, filtering, keyword, workspaceFileKeys]);
  const matchedSpaceFiles = useMemo(() => {
    if (!filtering) return [];
    return [...entryIndex.values()]
      .filter((entry) => !entry.is_dir && entry.name.toLowerCase().includes(keyword))
      .sort((left, right) => left.name.localeCompare(right.name));
  }, [entryIndex, filtering, keyword]);

  const spaceRootEntries = childrenByPath[""] ?? [];
  const activeRelPath = activeKey?.startsWith("space:") === true ? [activeKey.slice(6)] : [];

  const spaceSection = ((): React.ReactNode => {
    if (spaceId === null) {
      return <div className="uw-attachment-tree-empty">未选择空间</div>;
    }
    if (rootState === "unavailable") {
      return <div className="uw-attachment-tree-empty">文件通道不可用</div>;
    }
    if (rootState === "idle" || rootState === "loading") {
      return <div className="uw-attachment-tree-empty">正在载入文件…</div>;
    }
    if (typeof rootState === "object") {
      return (
        <div className="uw-attachment-tree-error">
          <span role="status">{rootState.error}</span>
          <button type="button" className="uw-attachment-tree-retry" onClick={() => void loadRoot()}>
            重试
          </button>
        </div>
      );
    }
    if (filtering) {
      if (matchedSpaceFiles.length === 0) {
        return <div className="uw-attachment-tree-empty">无匹配文件</div>;
      }
      return (
        <Tree
          blockNode
          showIcon
          selectable
          treeData={matchedSpaceFiles.map((entry) => ({
            key: entry.rel_path,
            title: entry.name,
            isLeaf: true,
            icon: <FileTextOutlined />,
          }))}
          onSelect={onSpaceSelect}
        />
      );
    }
    if (spaceRootEntries.length === 0) {
      return <div className="uw-attachment-tree-empty">空间内暂无文件</div>;
    }
    return (
      <Tree
        blockNode
        showIcon
        selectable
        selectedKeys={activeRelPath}
        treeData={buildNodes("")}
        loadData={onLoadData}
        onSelect={onSpaceSelect}
      />
    );
  })();

  return (
    <aside className="uw-attachment-tree" aria-label="文件列表">
      <div className="uw-attachment-tree-search">
        <Input size="small" allowClear prefix={<SearchOutlined />} placeholder="筛选文件…"
          aria-label="筛选文件" value={filter}
          onChange={(event) => setFilter(event.target.value)} />
      </div>
      <div className="uw-attachment-tree-list">
        <section className="uw-attachment-tree-section" aria-label="本会话附件">
          <div className="uw-attachment-tree-section-title">本会话附件</div>
          {visibleAttachments.length === 0 ? (
            <div className="uw-attachment-tree-empty">
              {filtering ? "无匹配附件" : "暂无附件"}
            </div>
          ) : visibleAttachments.map((item) => (
            <button key={item.attachment_id} type="button"
              className={`uw-attachment-tree-row${`attachment:${item.attachment_id}` === activeKey ? " is-active" : ""}`}
              title={item.name} onClick={() => openAttachmentTab(item)}>
              <span className="uw-attachment-tree-icon">{iconOf(item.mime)}</span>
              <span className="uw-attachment-tree-name">{item.name}</span>
            </button>
          ))}
        </section>
        <section className="uw-attachment-tree-section" aria-label="工作区文件">
          <div className="uw-attachment-tree-section-title">工作区文件</div>
          {spaceSection}
        </section>
        {openingPath !== null && (
          <div className="uw-attachment-tree-empty" role="status">正在打开文件…</div>
        )}
        {actionError !== null && (
          <div className="uw-attachment-tree-error" role="status" data-tone="error">
            {actionError}
          </div>
        )}
      </div>
    </aside>
  );
}