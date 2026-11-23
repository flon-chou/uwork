/**
 * 侧栏会话/空间两组列表（US-CLI-16；软件设计 §8.6 界面分组）：
 * 上组「按会话」＝未选空间的默认会话（平铺，不支持分组）；下组「自定义空间」＝
 * 用户所建空间及其会话（可展开）。两组头部均可收起；行点击进入对应会话。
 * 数据＝主进程聚合（官方会话列表×内核空间/绑定），渲染层自持类型（ADR-022）。
 * 加载中与不可用如实呈现：status≠200（未登录/内核不可达）按不可用处理并可重试，
 * 不把「拿不到数据」伪装成「暂无会话」。
 */

import {
  DownOutlined,
  FolderOutlined,
  MessageOutlined,
  MoreOutlined,
} from "@ant-design/icons";
import { useQuery, type QueryClient } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import type { SidebarSessionView, SidebarSpaceView } from "../api";

type SidebarView = { by_session: SidebarSessionView[]; spaces: SidebarSpaceView[] };

const EMPTY_VIEW: SidebarView = { by_session: [], spaces: [] };

/** 侧栏列表查询键；进入会话、空间变更后经 invalidateSidebar 刷新。 */
export const SIDEBAR_QUERY_KEY = ["chat", "sidebar"] as const;

export function invalidateSidebar(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: SIDEBAR_QUERY_KEY });
}

function sessionLabel(session: SidebarSessionView): string {
  return session.name === "" ? "未命名会话" : session.name;
}

function GroupHead({
  label,
  open,
  onToggle,
}: {
  label: string;
  open: boolean;
  onToggle: () => void;
}) {
  return (
    <button type="button" className="uw-tree-head" aria-expanded={open} onClick={onToggle}>
      <span className="uw-chev">
        <DownOutlined />
      </span>
      <span>{label}</span>
    </button>
  );
}

export function SessionTree({ collapsed }: { collapsed: boolean }) {
  // 折叠到 0 宽时不渲染会话树，避免不可见内容继续参与键盘顺序。
  const { data, isPending, error, refetch } = useQuery({
    queryKey: SIDEBAR_QUERY_KEY,
    queryFn: async () => {
      const result = await window.uwork.chat.listSessions();
      if (result.status !== 200) {
        throw new Error(result.detail ?? "本地内核未就绪");
      }
      return result;
    },
  });
  const location = useLocation();
  const navigate = useNavigate();
  const [byOpen, setByOpen] = useState(true);
  const [spacesOpen, setSpacesOpen] = useState(true);
  const [openSpaces, setOpenSpaces] = useState<Record<string, boolean>>({});
  if (collapsed) return null;

  let body: ReactNode;
  if (isPending) {
    body = <div className="uw-tree-empty">会话列表加载中…</div>;
  } else if (error !== null) {
    body = (
      <div className="uw-tree-error" role="status">
        <span>会话列表暂不可用</span>
        <button type="button" className="uw-tree-retry" onClick={() => void refetch()}>
          重试
        </button>
      </div>
    );
  } else {
    body = renderGroups(data ?? EMPTY_VIEW);
  }

  return (
    <div
      className="uw-tree"
      aria-label="会话与空间列表"
      aria-busy={isPending || undefined}
    >
      {body}
    </div>
  );

  function renderGroups(view: SidebarView): ReactNode {
    const currentSession =
      /^\/chat\/([^/]+)\/([^/]+)/.exec(location.pathname)?.[1] ?? null;

    const sessionRow = (session: SidebarSessionView, indented: boolean) => {
      const active = session.session_id === currentSession;
      return (
        <button
          key={`${indented ? "sp" : "by"}-${session.session_id}`}
          type="button"
          className={`uw-srow${indented ? " uw-srow-indent" : ""}${active ? " uw-srow-active" : ""}`}
          aria-current={active ? "true" : undefined}
          title={sessionLabel(session)}
          onClick={() => navigate(`/chat/${session.session_id}/${session.agent_id}`)}
        >
          <span className="uw-sicon">
            <MessageOutlined />
          </span>
          <span className="uw-sname">{sessionLabel(session)}</span>
        </button>
      );
    };

    return (
      <>
        <div className="uw-tree-group">
          <GroupHead label="按会话" open={byOpen} onToggle={() => setByOpen((v) => !v)} />
          {byOpen &&
            (view.by_session.length > 0 ? (
              <div className="uw-tree-body">
                {view.by_session.map((s) => sessionRow(s, false))}
              </div>
            ) : (
              <div className="uw-tree-empty">暂无会话，点「新会话」开始</div>
            ))}
        </div>
        <div className="uw-tree-group">
          <GroupHead
            label="自定义空间"
            open={spacesOpen}
            onToggle={() => setSpacesOpen((v) => !v)}
          />
          {spacesOpen &&
            (view.spaces.length > 0 ? (
              <div className="uw-tree-body">
                {view.spaces.map((space) => {
                  const open = openSpaces[space.space_id] === true;
                  return (
                    <div key={space.space_id} className="uw-space-node">
                      <div className="uw-space-row">
                        <button
                          type="button"
                          className={`uw-srow uw-space-toggle${open ? " uw-space-open" : ""}`}
                          aria-expanded={open}
                          onClick={() =>
                            setOpenSpaces((v) => ({ ...v, [space.space_id]: !open }))
                          }
                          title={space.name}
                        >
                          <span className="uw-chev uw-chev-sm">
                            <DownOutlined />
                          </span>
                          <span className="uw-sicon">
                            <FolderOutlined />
                          </span>
                          <span className="uw-sname">{space.name}</span>
                          <span className="uw-space-count">{space.sessions.length}</span>
                        </button>
                        <button
                          type="button"
                          className="uw-space-manage"
                          aria-label={`管理空间 ${space.name}`}
                          title="空间管理（文件夹/记忆/归档）"
                          onClick={() => navigate(`/workspace?space=${space.space_id}`)}
                        >
                          <MoreOutlined />
                        </button>
                      </div>
                      {open && (
                        <div className="uw-space-children">
                          {space.sessions.length > 0 ? (
                            space.sessions.map((s) => sessionRow(s, true))
                          ) : (
                            <div className="uw-tree-empty">空间内暂无会话</div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="uw-tree-empty">暂无自定义空间</div>
            ))}
        </div>
      </>
    );
  }
}
