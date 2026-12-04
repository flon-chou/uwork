import { useCallback, useEffect, useState } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router";
import { Alert, Button } from "antd";
import { Login } from "./pages/Login";
import { Forgot } from "./pages/Forgot";
import { Register } from "./pages/Register";
import InvitedRegister from "./pages/InvitedRegister";
import Organization from "./pages/Organization";
// 阶段 5 T-d07：设置页（外观三选一＋皮肤）；计费与套餐为设置中心子页
import { Settings } from "./pages/Settings";
// 阶段 5 T-a07 → 聊天窗口重设计 Task 12：聊天工作台唯一路由元素（/chat/*）
import ChatWorkspace from "./pages/chat/ChatWorkspace";
import Knowledge from "./pages/Knowledge";
import Capabilities from "./pages/Capabilities";
import Experts from "./pages/Experts";
import MigrationWizard from "./pages/MigrationWizard";
import { NotFound } from "./pages/NotFound";
import { routeItems } from "./routes";
import { AppShell } from "./components/AppShell";
import { AttachmentPanel } from "./components/AttachmentPanel";
import { AttachmentPanelProvider, useAttachmentPanel } from "./components/attachmentPanelStore";
import { authStore, useAuthStore, useRestoreStatus } from "./authStore";
import { appearanceStore } from "./appearanceStore";
import { isAppearanceFontSize, isAppearanceSelection } from "../../shared/appearance";
import { SETTINGS_HOME, settingsPath, settingsSections } from "./components/SettingsNav";
import { dismissStartupScreen } from "./startup";

/** 窗口级右停靠槽：附件预览面板与路由内容平级，占窗口右侧并挤压主区宽度。 */
function AttachmentDockSlot(): React.ReactNode {
  const { attachment, close, width, setWidth } = useAttachmentPanel();
  const { pathname } = useLocation();
  // 路由变化即收起（切会话/离开聊天页后旧附件不属于当前工作面；面板卸载撤销预览会话）
  useEffect(() => { close(); }, [pathname, close]);
  if (attachment === null) return null;
  return (
    <AttachmentPanel attachment={attachment} onClose={close} width={width} onWidthChange={setWidth} />
  );
}

export function App() {
  const loggedIn = useAuthStore((s) => s !== null);
  const restoreStatus = useRestoreStatus();
  const runRestore = useCallback(async () => {
    authStore.setRestoreStatus("restoring");
    try {
      const [result, appearance] = await Promise.all([
        window.uwork.auth.restore(),
        Promise.resolve(window.uwork.settings.getAppearance?.() ?? null).catch(() => null),
      ]);
      // schema v2：恢复设备外观 selection（共享契约值域守卫拒绝非法值）
      if (appearance !== null && isAppearanceSelection(appearance.selection)) {
        appearanceStore.set(appearance.selection);
      }
      if (appearance !== null && isAppearanceFontSize(appearance.font_size)) {
        appearanceStore.setFontSize(appearance.font_size);
      }
      authStore.setRestoreStatus(result.restore_status);
      if (result.account !== null && result.restore_status === "restored") {
        authStore.set({
          accountId: result.account.account_id,
          email: result.account.email,
          displayName: result.account.display_name,
          sessionPersistence: result.session_persistence,
        });
      } else if (result.restore_status === "logged_out") {
        authStore.set(null);
      }
    } catch {
      authStore.setRestoreStatus("unavailable");
    }
  }, []);
  useEffect(() => { void runRestore(); }, [runRestore]);
  useEffect(() => {
    // 登录态恢复（含失败回退）完成后关闭启动层；idle/restoring 期间继续展示，
    // 覆盖 bundle 加载与异步初始化，不改变既有恢复流程。
    if (restoreStatus !== "idle" && restoreStatus !== "restoring") dismissStartupScreen();
  }, [restoreStatus]);
  // 阶段 4 T13：uwork://invite?token=… 唤起导航（仅 token；无凭证）＋组织页路由
  const [inviteToken, setInviteToken] = useState<string | null>(null);
  const navigate = useNavigate();
  useEffect(() => {
    const off = window.uwork.invite.onToken(token => {
      setInviteToken(token);
      navigate("/invite");
    });
    return off;
  }, [navigate]);
  if (restoreStatus === "restoring" || restoreStatus === "idle") return null;
  if (restoreStatus === "unavailable") {
    return (
      <div className="uw-page">
        <div className="uw-page-inner-narrow">
          <Alert type="warning" showIcon title="登录状态暂时无法恢复"
            description="持久会话已保留。请检查网络或本地内核后重试。" />
          <Button className="uw-create-space" onClick={() => void runRestore()}>重试恢复</Button>
        </div>
      </div>
    );
  }

  const guarded = (page: React.ReactNode) =>
    loggedIn ? <AppShell>{page}</AppShell> : <Navigate to="/login" replace />;

  const elementFor = (path: string): React.ReactNode => {
    if (path === "/settings") return <Navigate to={SETTINGS_HOME} replace />;
    const settingsSection = settingsSections.find((section) => settingsPath(section.id) === path);
    if (settingsSection !== undefined) return guarded(<Settings section={settingsSection.id} />);
    switch (path) {
      // 登录态 `/` 重定向到聊天工作台（§6.2：草稿首轮 replace 导航不 remount，路由归一）
      case "/": return loggedIn ? <Navigate to="/chat" replace /> : <Navigate to="/login" replace />;
      case "/login": return <Login />;
      case "/register": return <Register />;
      case "/forgot": return <Forgot />;
      case "/invite": return inviteToken ? <InvitedRegister token={inviteToken} /> : <Navigate to="/chat" replace />;
      case "/organization": return guarded(<Organization />);
      case "/chat/*": return guarded(<ChatWorkspace />);
      case "/knowledge": return guarded(<Knowledge />);
      case "/capabilities": return guarded(<Capabilities />);
      case "/experts": return guarded(<Experts />);
      case "/migration": return guarded(<MigrationWizard />);
      default: return <NotFound />;
    }
  };

  return (
    <AttachmentPanelProvider>
      <div className="uw-app-dock">
        <div className="uw-app-dock-main">
          <Routes>
            {routeItems.map((item) => (
              <Route key={item.path} path={item.path} element={elementFor(item.path)} />
            ))}
          </Routes>
        </div>
        <AttachmentDockSlot />
      </div>
    </AttachmentPanelProvider>
  );
}