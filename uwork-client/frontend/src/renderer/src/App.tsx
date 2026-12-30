import { useCallback, useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router";
import { Login } from "./pages/Login";
import { Forgot } from "./pages/Forgot";
import { Register } from "./pages/Register";
import InvitedRegister from "./pages/InvitedRegister";
import Organization from "./pages/Organization";
// 阶段 5 T-d07：设置页（外观三选一＋皮肤）；计费与套餐为设置中心子页
import { Settings } from "./pages/Settings";
// 阶段 5 T-a07 → 聊天窗口重设计 Task 12：聊天工作台唯一路由元素（/chat/*）
import ChatWorkspace from "./pages/chat/ChatWorkspace";
import AutomationListPage from "./pages/automation/AutomationListPage";
import AutomationTemplatePage from "./pages/automation/AutomationTemplatePage";
import AutomationRunsPage from "./pages/automation/AutomationRunsPage";
import KnowledgeListPage from "./pages/knowledge/KnowledgeListPage";
import KnowledgeDetailPage from "./pages/knowledge/KnowledgeDetailPage";
import Capabilities from "./pages/Capabilities";
import CapabilityDetailPage from "./pages/CapabilityDetailPage";
import Experts from "./pages/Experts";
import { NotFound } from "./pages/NotFound";
import { routeItems } from "./routes";
import { AppShell } from "./components/AppShell";
import { AttachmentPanelProvider, useAttachmentPanel } from "./components/attachmentPanelStore";
import { RestoreRecovery, type RestoreFailure } from "./components/RestoreRecovery";
import { LocalDataRecovery } from "./components/LocalDataRecovery";
import { authStore, useAuthStore, useRestoreStatus } from "./authStore";
import { appearanceStore } from "./appearanceStore";
import { chatDisplayStore } from "./chatDisplayStore";
import { isAppearanceFontSize, isAppearanceSelection } from "../../shared/appearance";
import { SETTINGS_HOME, settingsPath, settingsSections } from "./components/SettingsNav";
import { dismissStartupScreen } from "./startup";
import { errorMessage } from "./copy/errors";

/** 退出检查回送（§11.18.2）：挂根级（登录页/恢复面同样响应），回送所有已打开文件
 *  （含隐藏页/离页）的未保存与保存中摘要；清单归工作区状态所有者（attachmentPanelStore）。 */
function ExitCheckResponder(): null {
  const { workspace, editStates } = useAttachmentPanel();
  useEffect(() => {
    const bridge = window.uwork.exitCheck;
    if (bridge === undefined) return;
    return bridge.onRequest((request) => {
      const files = workspace.openFiles
        .filter((file) => {
          const edit = editStates[file.key];
          return edit !== undefined && (edit.dirty || edit.saving);
        })
        .map((file) => ({ name: file.name, path: file.relPath ?? file.name }));
      void bridge.respond({
        request_id: request.request_id,
        window_id: request.window_id,
        account_id: request.account_id,
        unsaved_files: files,
        unsaved_unknown: false,
        task_state: "unknown",
        blockers: [],
      });
    });
  }, [workspace.openFiles, editStates]);
  return null;
}

export function App() {
  const loggedIn = useAuthStore((s) => s !== null);
  const restoreStatus = useRestoreStatus();
  const [restoreFailure, setRestoreFailure] = useState<RestoreFailure | null>(null);
  const runRestore = useCallback(async () => {
    authStore.setRestoreStatus("restoring");
    try {
      const [result, appearance, chatDisplay] = await Promise.all([
        window.uwork.auth.restore(),
        Promise.resolve(window.uwork.settings.getAppearance?.() ?? null).catch(() => null),
        Promise.resolve(window.uwork.settings.getChatDisplay?.() ?? null).catch(() => null),
      ]);
      // schema v2：恢复设备外观 selection（共享契约值域守卫拒绝非法值）
      if (appearance !== null && isAppearanceSelection(appearance.selection)) {
        appearanceStore.set(appearance.selection);
      }
      if (appearance !== null && isAppearanceFontSize(appearance.font_size)) {
        appearanceStore.setFontSize(appearance.font_size);
      }
      if (chatDisplay !== null && typeof chatDisplay.expand_running_detail === "boolean") {
        chatDisplayStore.setExpandRunningDetail(chatDisplay.expand_running_detail);
      }
      if (result.restore_status === "unavailable") {
        if (result.code === "LOCAL_DATA_CLEAR_PENDING") {
          // 本地数据清除未完成：不进入恢复失败页，登录前恢复面（LocalDataRecovery）负责继续/停止
          authStore.set(null);
          authStore.setRestoreStatus("logged_out");
          setRestoreFailure(null);
          return;
        }
        setRestoreFailure({
          ...(typeof result.code === "string" ? { code: result.code } : {}),
          ...(typeof result.detail === "string" ? { detail: result.detail } : {}),
        });
        authStore.setRestoreStatus("unavailable");
        return;
      }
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
      authStore.setRestoreStatus(result.restore_status);
      setRestoreFailure(null);
    } catch {
      setRestoreFailure({ detail: "恢复请求未能完成" });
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
  // 恢复失败后重试期间保留恢复页并呈忙碌态，不回落空白页（启动层已退场）
  if (restoreStatus === "unavailable" || (restoreStatus === "restoring" && restoreFailure !== null)) {
    const failureMessage = restoreFailure?.code === undefined
      ? null
      : errorMessage({ status: 0, body: { code: restoreFailure.code } });
    return (
      <RestoreRecovery
        reason={failureMessage}
        detail={restoreFailure?.detail}
        busy={restoreStatus === "restoring"}
        onRetry={() => void runRestore()}
      />
    );
  }
  if (restoreStatus === "restoring" || restoreStatus === "idle") return null;

  const guarded = (page: React.ReactNode) =>
    loggedIn ? <AppShell>{page}</AppShell> : <Navigate to="/login" replace />;

  // 本地数据清除恢复面在登录守卫之前（US-CLI-52；§11.18.6）：
  // 有待完成的清除操作时先呈现恢复面，不要求重新登录被阻断的账号。
  const recovery = <LocalDataRecovery />;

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
      case "/automations": return guarded(<AutomationListPage />);
      case "/automations/templates": return guarded(<AutomationTemplatePage />);
      case "/automations/runs": return guarded(<AutomationRunsPage />);
      case "/knowledge": return guarded(<KnowledgeListPage />);
      case "/knowledge/:kbId": return guarded(<KnowledgeDetailPage />);
      case "/capabilities": return guarded(<Capabilities />);
      case "/capabilities/:kind/:id": return guarded(<CapabilityDetailPage />);
      case "/experts": return guarded(<Experts />);
      default: return <NotFound />;
    }
  };

  return (
    <AttachmentPanelProvider>
      <ExitCheckResponder />
      <Routes>
        {routeItems.map((item) => (
          <Route key={item.path} path={item.path} element={elementFor(item.path)} />
        ))}
      </Routes>
      {recovery}
    </AttachmentPanelProvider>
  );
}
