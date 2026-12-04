/** 工作区文件面板（附件整改 W 泳道；设计 §13.7/§13.9）：绑定空间根内逐层目录树＋筛选。

- 清单与登记都经 main 附件桥：renderer 只持相对路径与安全元数据，绝对路径不出内核/main；
- 展开目录按需加载一层（逐层列目录）；点击文件登记为当前 owner 附件，行交调用方
  打开窗口级预览停靠区；
- 空态/错误态显式呈现，不静默失败。
*/

import { useEffect, useMemo, useRef, useState } from "react";
import { Button, Input, Tree } from "antd";
import type { TreeDataNode, TreeProps } from "antd";
import { FileTextOutlined, FolderOpenOutlined } from "@ant-design/icons";
import type { AttachmentView } from "../api";

export interface SpaceFileEntry {
  name: string;
  rel_path: string;
  is_dir: boolean;
  size: number;
  mime: string;
}

/** 附件桥的空间文件面（{status,body}；main 为真源收窄，api.ts 桥声明未经本通道）。 */
export interface SpaceFilesBridge {
  listSpaceFiles: (spaceId: string, relPath: string) => Promise<{
    status: number;
    body?: { path?: string; entries?: SpaceFileEntry[]; detail?: unknown };
  }>;
  openSpaceFile: (spaceId: string, relPath: string) => Promise<{
    status: number;
    body?: { attachment?: AttachmentView; detail?: unknown };
  }>;
}

function defaultBridge(): SpaceFilesBridge | undefined {
  return window.uwork?.attachments as unknown as SpaceFilesBridge | undefined;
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

type RootState = "idle" | "loading" | "unavailable" | "ready" | { error: string };

export interface WorkspaceFilesPanelProps {
  /** 当前会话绑定空间；null＝未选择空间（显式空态）。 */
  spaceId: string | null;
  onOpenAttachment: (attachment: AttachmentView) => void;
  bridge?: SpaceFilesBridge;
}

export function WorkspaceFilesPanel({
  spaceId,
  onOpenAttachment,
  bridge,
}: WorkspaceFilesPanelProps) {
  // 桥在挂载时定格：宿主传 window 桥或测试桩，二者生命周期都长于本面板
  const bridgeRef = useRef<SpaceFilesBridge | undefined>(bridge ?? defaultBridge());
  const generationRef = useRef(0);
  const [rootState, setRootState] = useState<RootState>("idle");
  const [childrenByPath, setChildrenByPath] = useState<Record<string, SpaceFileEntry[]>>({});
  const [loadedDirs, setLoadedDirs] = useState<string[]>([]);
  const [filter, setFilter] = useState("");
  const [openingPath, setOpeningPath] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadRoot = async (generation: number): Promise<void> => {
    const bridgeNow = bridgeRef.current;
    if (spaceId === null) return;
    if (bridgeNow === undefined) {
      setRootState("unavailable");
      return;
    }
    setRootState("loading");
    let result: Awaited<ReturnType<SpaceFilesBridge["listSpaceFiles"]>>;
    try {
      result = await bridgeNow.listSpaceFiles(spaceId, "");
    } catch {
      if (generationRef.current === generation) {
        setRootState({ error: "读取空间文件失败" });
      }
      return;
    }
    if (generationRef.current !== generation) return;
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
    generationRef.current += 1;
    const generation = generationRef.current;
    setChildrenByPath({});
    setLoadedDirs([]);
    setFilter("");
    setOpeningPath(null);
    setActionError(null);
    if (spaceId === null) {
      setRootState("idle");
      return;
    }
    void loadRoot(generation);
  }, [spaceId]);

  const fetchChildren = async (parent: string): Promise<void> => {
    const bridgeNow = bridgeRef.current;
    if (bridgeNow === undefined || spaceId === null) return;
    const generation = generationRef.current;
    const result = await bridgeNow.listSpaceFiles(spaceId, parent);
    if (generationRef.current !== generation) return;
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

  const openFile = async (entry: SpaceFileEntry): Promise<void> => {
    const bridgeNow = bridgeRef.current;
    if (bridgeNow === undefined || spaceId === null || openingPath !== null) return;
    setOpeningPath(entry.rel_path);
    setActionError(null);
    let result: Awaited<ReturnType<SpaceFilesBridge["openSpaceFile"]>>;
    try {
      result = await bridgeNow.openSpaceFile(spaceId, entry.rel_path);
    } catch {
      setOpeningPath(null);
      setActionError("打开文件失败");
      return;
    }
    setOpeningPath(null);
    if (result.status === 200 && result.body?.attachment !== undefined) {
      onOpenAttachment(result.body.attachment);
      return;
    }
    setActionError(errorTextOf(result.body, "打开文件失败"));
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

  const onSelect: NonNullable<TreeProps["onSelect"]> = (_keys, info) => {
    const entry = entryIndex.get(String(info.node.key));
    if (entry === undefined || entry.is_dir) return;
    void openFile(entry);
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

  const query = filter.trim().toLowerCase();
  const filtering = query.length > 0;
  const matches = useMemo(() => {
    if (!filtering) return [];
    return [...entryIndex.values()]
      .filter((entry) => entry.name.toLowerCase().includes(query))
      .sort((left, right) => {
        if (left.is_dir !== right.is_dir) return left.is_dir ? -1 : 1;
        return left.name.localeCompare(right.name);
      });
  }, [entryIndex, filtering, query]);

  // style-dynamic：面板尚未接入宿主布局，先自持最小纵向排布（接线时由停靠区样式收口）
  const sectionStyle = {
    display: "flex",
    flexDirection: "column" as const,
    gap: "var(--uw-space-2)",
    padding: "var(--uw-space-3)",
    minHeight: 0,
    height: "100%",
    boxSizing: "border-box" as const,
  };

  if (spaceId === null) {
    return (
      <section aria-label="工作区文件" style={sectionStyle}>
        <div className="uw-attachment-panel-status" role="status">未选择空间</div>
      </section>
    );
  }
  if (rootState === "unavailable") {
    return (
      <section aria-label="工作区文件" style={sectionStyle}>
        <div className="uw-attachment-panel-status" role="status">文件通道不可用</div>
      </section>
    );
  }
  if (rootState === "idle" || rootState === "loading") {
    return (
      <section aria-label="工作区文件" style={sectionStyle}>
        <div className="uw-attachment-panel-status" role="status">正在载入文件…</div>
      </section>
    );
  }
  if (typeof rootState === "object") {
    return (
      <section aria-label="工作区文件" style={sectionStyle}>
        <div className="uw-attachment-panel-status" role="status" data-tone="error">
          {rootState.error}
        </div>
        <Button size="small" onClick={() => void loadRoot(generationRef.current)}>重试</Button>
      </section>
    );
  }

  const rootEntries = childrenByPath[""] ?? [];
  return (
    <section aria-label="工作区文件" style={sectionStyle}>
      <Input
        size="small"
        allowClear
        placeholder="筛选文件…"
        aria-label="筛选文件"
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />
      {filtering ? (
        matches.length === 0 ? (
          <div className="uw-attachment-panel-status" role="status">无匹配项</div>
        ) : (
          <Tree
            blockNode
            showIcon
            selectable
            treeData={matches.map((entry) => ({
              key: entry.rel_path,
              title: entry.name,
              isLeaf: true,
              icon: entry.is_dir ? <FolderOpenOutlined /> : <FileTextOutlined />,
            }))}
            onSelect={onSelect}
          />
        )
      ) : rootEntries.length === 0 ? (
        <div className="uw-attachment-panel-status" role="status">空间内暂无文件</div>
      ) : (
        <Tree
          blockNode
          showIcon
          selectable
          treeData={buildNodes("")}
          loadData={onLoadData}
          onSelect={onSelect}
        />
      )}
      {openingPath !== null && (
        <div className="uw-attachment-panel-status" role="status">正在打开文件…</div>
      )}
      {actionError !== null && (
        <div className="uw-attachment-panel-status" role="status" data-tone="error">
          {actionError}
        </div>
      )}
    </section>
  );
}