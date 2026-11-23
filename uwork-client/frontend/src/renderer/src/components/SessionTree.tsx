/**
 * 侧栏会话/空间两组列表（US-CLI-16；软件设计 §8.6 界面分组）：
 * 上组「按会话」＝未选空间的默认会话（平铺，不支持分组）；下组「自定义空间」＝
 * 用户所建空间及其会话（可展开）。两组头部均可收起；行点击进入对应会话。
 * 数据＝主进程聚合（官方会话列表×内核空间/绑定），渲染层自持类型（ADR-022）。
 */

import {
  DownOutlined,
  FolderOutlined,
  MessageOutlined,
  MoreOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useLocation, useNavigate } from "react-router";
import type { SidebarSessionView, SidebarSpaceView } from "../api";

const EMPTY_VIEW: { by_session: SidebarSessionView[]; spaces: SidebarSpaceView[] } = {
  by_session: [],
  spaces: [],
};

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
  // 折叠态（64px）不渲染会话树：两组列表是展开态侧栏的内容面
  const { data } = useQuery({
    queryKey: ["chat", "sidebar"],
    queryFn: () => window.uwork.chat.listSessions(),
  });
  const location = useLocation();
  const navigate = useNavigate();
  const [byOpen, setByOpen] = useState(true);
  const [spacesOpen, setSpacesOpen] = useState(true);
  const [openSpaces, setOpenSpaces] = useState<Record<string, boolean>>({});
  if (collapsed) return null;

  const view = data ?? EMPTY_VIEW;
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
    <div className="uw-tree" aria-label="会话与空间列表">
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
    </div>
  );
}
