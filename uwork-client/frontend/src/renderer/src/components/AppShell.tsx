import {
  SettingOutlined, TeamOutlined,
} from "@ant-design/icons";
import { App } from "antd";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { NavLink, useLocation, useNavigate } from "react-router";
import { useAuthStore } from "../authStore";
import { useOrgMe } from "../queries/identity";
import { useSidebarCollapsed } from "../queries/settings";
import { shortcutBindings, useShortcuts } from "../queries/basicSettings";
import { createShortcutDispatcher, emitShortcut, isCommandAvailable, registerCommandAvailability } from "../shortcuts";
import { SHORTCUT_COMMANDS, commandDefaultKeys } from "../../../shared/basic-settings";
import { useAttachmentPanel } from "./attachmentPanelStore";
import { navigationItems, type RouteIcon } from "../routes";
import { AccountMenu } from "./AccountMenu";
import { AppErrorBoundary } from "./AppErrorBoundary";
import { AppDock } from "./DockLayout";
import { BrandMark } from "./BrandMark";
import { OfflineBanner } from "./OfflineBanner";
import { SessionTree } from "./SessionTree";
import { SessionStatusBridge } from "./SessionStatusBridge";
import { SettingsNav } from "./SettingsNav";
import { shortcutHintText } from "./settings/SettingsLayout";
import { UsagePopover } from "./UsagePopover";
import { IconSidebarPanelFilled, IconSidebarPanelOutline } from "./ui/SidebarPanelIcon";
import { IconCapability } from "./ui/CapabilityIcon";
import { IconClock } from "./ui/ClockIcon";
import { IconKnowledge } from "./ui/KnowledgeIcon";
import { IconNewTask } from "./ui/NewTaskIcon";
import "./shell.css";

export function isMacPlatform(): boolean {
  return typeof navigator !== "undefined" && navigator.userAgent.includes("Macintosh");
}

const ICONS: Record<RouteIcon, ReactNode> = {
  knowledge: <IconKnowledge />, capability: <IconCapability />, team: <TeamOutlined />,
};

const BOTTOM_NAV_ITEMS = navigationItems("bottom");

/** 切换钮左缘锚点：mac 非全屏与红绿灯末点（68px）留 16px；全屏红绿灯隐藏，落到原红点位置（16px）；非 mac 落窗口左上 */
export function sidebarToggleLeft(isMac: boolean, isFullscreen: boolean): number {
  if (!isMac) return 12;
  return isFullscreen ? 16 : 84;
}

export function AppShell({ children }: { children: ReactNode }) {
  const { message } = App.useApp();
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
  const email = useAuthStore((session) => session?.email ?? "");
  const displayName = useAuthStore((session) => session?.displayName ?? "");
  const memoryOnly = useAuthStore((session) => session?.sessionPersistence === "memory_only");
  const { setDockHidden, dockHidden, fullscreen, setFullscreen, openHome, openBrowserPage, browserOpen, activateTab } = useAttachmentPanel();
  const location = useLocation();
  const navigate = useNavigate();
  // 新会话＝导航到聊天工作台草稿视图；pending 守卫与草稿收起由 ChatWorkspace/useActiveChat 处理（§6.2）
  const startDraft = useCallback(() => {
    // 显式新任务命令（不靠 activeSession 反向推断用户意图）
    navigate("/chat", { state: { newDraft: true } });
  }, [navigate]);
  const lastAppRoute = useRef("/");
  const inSettings = location.pathname.startsWith("/settings");
  const inTask = /^\/chat\/[^/]+\/[^/]+/.test(location.pathname);
  const { data: persistedCollapsed } = useSidebarCollapsed();
  useEffect(() => {
    if (persistedCollapsed !== undefined) {
      setCollapsed(persistedCollapsed);
      // 持久值确认后才启用宽度过渡（data-ready 门控，CSS 侧禁用）
      setPersistReady(true);
    }
  }, [persistedCollapsed]);
  // 全屏判定走官方事件桥（isFullScreen 查询＋enter/leave-full-screen 推送）；
  // outerWidth/availWidth 启发式在 macOS 全屏下误判（Chromium 工作区口径不稳），已废除
  useEffect(() => {
    void window.uwork.window?.isFullScreen?.().then((value) => setIsFullscreen(value));
    const off = window.uwork.window?.onFullscreenChanged?.((value) => setIsFullscreen(value));
    return () => off?.();
  }, []);
  // 外壳动作（US-CLI-55；§11.2）：托盘「新建任务」「打开设置」与后台关闭提示
  useEffect(() => {
    const shell = window.uwork.shell;
    if (shell === undefined) return;
    const offNewTask = shell.onNewTask(() => startDraft());
    const offOpenSettings = shell.onOpenSettings(() => navigate("/settings/general"));
    const offCloseHint = shell.onCloseHint((payload) => {
      message.info(payload.message);
    });
    return () => {
      offNewTask();
      offOpenSettings();
      offCloseHint();
    };
  }, [navigate, startDraft]);
  useEffect(() => {
    if (!inSettings) lastAppRoute.current = `${location.pathname}${location.search}`;
  }, [inSettings, location.pathname, location.search]);
  const { data: shortcutView } = useShortcuts();
  const bindings = useMemo(() => shortcutBindings(shortcutView), [shortcutView]);
  const taskNewBinding = Object.prototype.hasOwnProperty.call(bindings, "task.new")
    ? bindings["task.new"]
    : undefined;
  const taskNewCommand = SHORTCUT_COMMANDS.find((command) => command.id === "task.new");
  const taskNewKeys = taskNewBinding === undefined
    ? (taskNewCommand === undefined
      ? null
      : commandDefaultKeys(taskNewCommand, isMac ? "darwin" : "win32"))
    : taskNewBinding;
  const taskNewHint = shortcutHintText(taskNewKeys);
  // 编辑器作用域的 file.save 由 Monaco 公开 addAction 消费；主文档分发只接全局作用域命令
  const globalBindings = useMemo(() => {
    const out: Record<string, string | null> = {};
    for (const command of SHORTCUT_COMMANDS) {
      if (command.scope !== "global") continue;
      const keys = bindings[command.id];
      if (keys !== undefined) out[command.id] = keys;
    }
    return out;
  }, [bindings]);

  const { data: orgMe } = useOrgMe();
  const hasOrg = orgMe?.status === 200
    && Boolean((orgMe.body as { organization?: unknown }).organization);
  const inChat = location.pathname === "/" || location.pathname === "/chat";
  // 聊天子树在草稿首轮 replace 导航间必须保持挂载；非聊天页按路径重置边界
  const inChatRoute = location.pathname === "/" || location.pathname.startsWith("/chat");
  const toggle = (next: boolean) => {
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
      setCollapsed(!next);
      message.error("侧栏状态保存失败，请稍后重试");
    });
  };
  useEffect(() => {
    const releases = [
      registerCommandAvailability("workspace.toggle", () => inTask),
      registerCommandAvailability("workspace.home", () => inTask),
      registerCommandAvailability("workspace.browser", () => inTask),
      registerCommandAvailability("workspace.fullscreen", () => inTask),
      registerCommandAvailability("composer.focus", () => inChatRoute),
      registerCommandAvailability("model.picker", () => inChatRoute),
      ...Array.from({ length: 9 }, (_, index) =>
        registerCommandAvailability(`task.select.${index + 1}`, () => !inSettings)),
    ];
    return () => {
      for (const release of releases) release();
    };
  }, [inTask, inChatRoute, inSettings]);
  // 快捷键命令唯一分发（US-CLI-202；§11.18.3）：键位来自主进程最终生效表，
  // 不保留旧硬编码监听；外壳拥有的命令就地执行，其他命令经同一命令总线路由到归属组件。
  useEffect(() => {
    const dispatcher = createShortcutDispatcher(globalBindings, (commandId) => {
      const gotoMatch = /^navigation\.goto\.([1-9]\d*)$/.exec(commandId);
      if (gotoMatch !== null) {
        const target = BOTTOM_NAV_ITEMS[Number(gotoMatch[1]) - 1];
        if (target !== undefined) navigate(target.path);
        return;
      }
      switch (commandId) {
        case "task.new":
          startDraft();
          return;
        case "settings.open":
          navigate("/settings/general");
          return;
        case "sidebar.toggle":
          toggle(!collapsed);
          return;
        case "navigation.back":
          window.history.back();
          return;
        case "navigation.forward":
          window.history.forward();
          return;
        case "navigation.next": {
          const index = BOTTOM_NAV_ITEMS.findIndex((item) => item.path === location.pathname);
          const next = BOTTOM_NAV_ITEMS[(index + 1) % BOTTOM_NAV_ITEMS.length];
          if (next !== undefined) navigate(next.path);
          return;
        }
        case "workspace.toggle":
          setDockHidden(!dockHidden);
          return;
        case "workspace.home":
          openHome();
          return;
        case "workspace.browser":
          if (browserOpen) activateTab("browser");
          else openBrowserPage();
          return;
        case "workspace.fullscreen":
          if (dockHidden) {
            setDockHidden(false);
            setFullscreen(true);
          } else {
            setFullscreen(!fullscreen);
          }
          return;
        default:
          emitShortcut(commandId);
      }
    }, { canExecute: isCommandAvailable });
    window.addEventListener("keydown", dispatcher);
    return () => window.removeEventListener("keydown", dispatcher);
  }, [globalBindings, collapsed, dockHidden, fullscreen, location.pathname, navigate, openBrowserPage, openHome, setDockHidden, setFullscreen, startDraft, browserOpen, activateTab]);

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
      data-style-dynamic="切换钮位置随平台与全屏状态变化"
      style={{ "--uw-toggle-left": `${sidebarToggleLeft(isMac, isFullscreen)}px` } as CSSProperties}>
      <aside className="uw-sidebar uw-recipe-nav" aria-label="侧栏"
        data-ready={persistReady}
        data-collapsed={collapsed} aria-hidden={collapsed} inert={collapsed}>
        <div className="uw-side-top uw-drag" />
        {inSettings ? (
          <SettingsNav onBack={() => navigate(lastAppRoute.current)} />
        ) : (
          <>
            <div className="uw-brand">
              <span className="uw-brand-slot" aria-hidden="true">
                <BrandMark size={16} tight />
              </span>
              <span className="uw-brand-name">UWork</span>
            </div>
            <button type="button" className="uw-newchat"
              onClick={() => void startDraft()} title="新建任务">
              <IconNewTask />
              {!collapsed && <span className="uw-newchat-label">新建任务</span>}
              {!collapsed && taskNewHint !== null && (
                <span className="uw-newchat-key" aria-hidden="true">{taskNewHint}</span>
              )}
            </button>
            {/* 定时任务＝路由入口（三页签共用），命中时呈常驻选中态；「新建任务」保持动作钮（client-ui §21） */}
            <NavLink
              to="/automations"
              className={({ isActive }) => `uw-automations${isActive ? " uw-nav-item-active" : ""}`}
              title="定时任务"
            >
              <IconClock />
              {!collapsed && <span className="uw-automations-label">定时任务</span>}
            </NavLink>
            <SessionTree collapsed={collapsed} />
            <nav className="uw-nav" aria-label="主导航">
              {BOTTOM_NAV_ITEMS.map(renderItem)}
            </nav>
          </>
        )}
        {!inSettings && (
          <div className="uw-side-foot">
            <AccountMenu email={email} displayName={displayName} hasOrg={hasOrg} memoryOnly={memoryOnly} />
            <UsagePopover />
            <NavLink to="/settings" aria-label="设置" title="设置"
              className={({ isActive }) => `uw-foot-settings${isActive ? " uw-foot-settings-active" : ""}`}>
              <SettingOutlined />
            </NavLink>
          </div>
        )}
      </aside>
      <AppDock>
        <div className={`uw-main uw-recipe-canvas${inChat ? "" : " uw-main-nonchat"}`}>
          <OfflineBanner />
          <SessionStatusBridge />
          {/* 仅设置路由与非聊天页路径变化重置错误边界；聊天草稿首轮 replace 导航不得 remount 子树 */}
          <AppErrorBoundary
            key={inSettings || !inChatRoute ? location.pathname : "chat"}
            level="card"
            scope={inSettings ? "settings" : inChatRoute ? "chat" : "page"}>
            {children}
          </AppErrorBoundary>
        </div>
      </AppDock>
      {/* 常驻切换钮：两态同位锚定红绿灯旁，同一 DOM 节点持续存在，切换后焦点自然保留 */}
      <button type="button" className="uw-sidebar-toggle" aria-label={collapsed ? "展开侧栏" : "折叠侧栏"}
        aria-expanded={!collapsed} onClick={() => toggle(!collapsed)}>
        {collapsed ? <IconSidebarPanelOutline /> : <IconSidebarPanelFilled />}
      </button>
    </div>
  );
}
