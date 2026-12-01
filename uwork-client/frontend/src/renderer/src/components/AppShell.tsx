import {
  AppstoreOutlined, BookOutlined, LeftOutlined, PlusOutlined,
  RightOutlined, SettingOutlined, TeamOutlined,
} from "@ant-design/icons";
import { message } from "antd";
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router";
import { useAuthStore } from "../authStore";
import { useOrgMe } from "../queries/identity";
import { useSidebarCollapsed } from "../queries/settings";
import { navigationItems, type RouteIcon } from "../routes";
import { AccountMenu } from "./AccountMenu";
import { AppErrorBoundary } from "./AppErrorBoundary";
import { OfflineBanner } from "./OfflineBanner";
import { SessionTree } from "./SessionTree";
import { SettingsNav } from "./SettingsNav";
import { UsagePopover } from "./UsagePopover";
import "./shell.css";

export function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent.includes("Macintosh");
}

const ICONS: Record<RouteIcon, ReactNode> = {
  book: <BookOutlined />, appstore: <AppstoreOutlined />, team: <TeamOutlined />,
};

export function sidebarExpandLeft(isMac: boolean, isFullscreen: boolean): number {
  if (!isMac) return 12;
  return isFullscreen ? 48 : 116;
}

export function AppShell({ children }: { children: ReactNode }) {
  const isMac = isMacPlatform();
  // 首帧读本地缓存（C2）：避免 IPC 异步返回前侧栏位移跳动
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return window.localStorage.getItem("uw-sidebar-collapsed") === "true";
    } catch {
      return false;
    }
  });
  const [persistReady, setPersistReady] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const collapseButtonRef = useRef<HTMLButtonElement>(null);
  const expandButtonRef = useRef<HTMLButtonElement>(null);
  const focusAfterToggle = useRef(false);
  const email = useAuthStore((session) => session?.email ?? "");
  const displayName = useAuthStore((session) => session?.displayName ?? "");
  const memoryOnly = useAuthStore((session) => session?.sessionPersistence === "memory_only");
  const location = useLocation();
  const navigate = useNavigate();
  // 新会话＝导航到聊天工作台草稿视图；pending 守卫与草稿收起由 ChatWorkspace/useActiveChat 处理（§6.2）
  const startDraft = useCallback(() => {
    navigate("/chat");
  }, [navigate]);
  const lastAppRoute = useRef("/");
  const inSettings = location.pathname.startsWith("/settings");
  const { data: persistedCollapsed } = useSidebarCollapsed();
  useEffect(() => {
    if (persistedCollapsed !== undefined) {
      setCollapsed(persistedCollapsed);
      // 持久值确认后才启用宽度过渡（data-ready 门控，CSS 侧禁用）
      setPersistReady(true);
    }
  }, [persistedCollapsed]);
  useEffect(() => {
    if (!focusAfterToggle.current) return;
    focusAfterToggle.current = false;
    (collapsed ? expandButtonRef : collapseButtonRef).current?.focus();
  }, [collapsed]);
  useEffect(() => {
    const update = () => setIsFullscreen(
      window.outerWidth === window.screen.availWidth && window.outerHeight === window.screen.availHeight,
    );
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, []);
  useEffect(() => {
    if (!inSettings) lastAppRoute.current = `${location.pathname}${location.search}`;
  }, [inSettings, location.pathname, location.search]);
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "n") {
        event.preventDefault();
        startDraft();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [startDraft]);

  const { data: orgMe } = useOrgMe();
  const hasOrg = orgMe?.status === 200
    && Boolean((orgMe.body as { organization?: unknown }).organization);
  const inChat = location.pathname === "/" || location.pathname === "/chat";
  const toggle = (next: boolean) => {
    focusAfterToggle.current = true;
    setCollapsed(next);
    // 折叠状态同步写本地缓存，重启首帧即得
    try {
      window.localStorage.setItem("uw-sidebar-collapsed", String(next));
    } catch {
      // 本地存储不可用时仍走 IPC 持久化
    }
    void window.uwork.settings.setSidebarCollapsed?.(next).then((result) => {
      if (result?.collapsed !== next) throw new Error("折叠状态未保存");
    }).catch(() => {
      focusAfterToggle.current = true;
      setCollapsed(!next);
      message.error("侧栏状态保存失败，请稍后重试");
    });
  };
  const renderItem = (item: ReturnType<typeof navigationItems>[number]) => (
    <NavLink key={item.path} to={item.path}
      className={({ isActive }) => `uw-nav-item${isActive ? " uw-nav-item-active" : ""}`}
      title={collapsed ? item.label : undefined}>
      <span className="uw-nav-icon">{item.icon ? ICONS[item.icon] : null}</span>
      {!collapsed && <span className="uw-nav-label">{item.label}</span>}
    </NavLink>
  );

  return (
    <div className="uw-shell uw-recipe-shell"
      data-mac={isMac ? "true" : undefined}
      data-collapsed={collapsed}
      data-style-dynamic="交通灯位置随平台与全屏状态变化"
      style={{ "--uw-traffic-left": `${sidebarExpandLeft(isMac, isFullscreen)}px` } as CSSProperties}>
      <aside className="uw-sidebar uw-recipe-nav" aria-label="侧栏"
        data-ready={persistReady}
        data-collapsed={collapsed} aria-hidden={collapsed} inert={collapsed}>
        <div className={`uw-side-top uw-drag${isMac ? " uw-side-top-mac" : ""}`}>
          <button ref={collapseButtonRef} type="button" className="uw-collapse-btn" aria-label="折叠侧栏"
            onClick={() => toggle(true)}><LeftOutlined /></button>
        </div>
        {inSettings ? (
          <SettingsNav onBack={() => navigate(lastAppRoute.current)} />
        ) : (
          <>
            <div className="uw-brand">
              <span className="uw-brand-mark" aria-hidden="true">U</span>
              <span className="uw-brand-name">UWork</span>
            </div>
            <button type="button" className={`uw-newchat${inChat ? " uw-newchat-current" : ""}`}
              onClick={startDraft} title="新会话">
              <PlusOutlined />
              {!collapsed && <span className="uw-newchat-label">新会话</span>}
              {!collapsed && <span className="uw-newchat-key" aria-hidden="true">{isMac ? "⌘N" : "Ctrl N"}</span>}
            </button>
            <SessionTree collapsed={collapsed} />
            <nav className="uw-nav" aria-label="主导航">
              {navigationItems("bottom").map(renderItem)}
            </nav>
          </>
        )}
        <div className="uw-side-foot">
          <AccountMenu email={email} displayName={displayName} hasOrg={hasOrg} memoryOnly={memoryOnly} />
          <UsagePopover />
          <NavLink to="/settings" aria-label="设置" title="设置"
            className={({ isActive }) => `uw-foot-settings${isActive ? " uw-foot-settings-active" : ""}`}>
            <SettingOutlined />
          </NavLink>
        </div>
      </aside>
      <div className={`uw-main uw-recipe-canvas${inChat ? "" : " uw-main-nonchat"}`}>
        <OfflineBanner />
        <AppErrorBoundary level="card">{children}</AppErrorBoundary>
      </div>
      {collapsed && (
        <button ref={expandButtonRef} type="button" className="uw-sidebar-expand" aria-label="展开侧栏"
          data-style-dynamic="折叠按钮位置随平台与全屏状态变化"
          style={{ "--uw-expand-left": `${sidebarExpandLeft(isMac, isFullscreen)}px` } as CSSProperties}
          onClick={() => toggle(false)}><RightOutlined /></button>
      )}
    </div>
  );
}
