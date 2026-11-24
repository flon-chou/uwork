import { useCallback, useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate, useParams } from "react-router";
import { Alert, Button } from "antd";
import { Login } from "./pages/Login";
import { Forgot } from "./pages/Forgot";
import { Register } from "./pages/Register";
import InvitedRegister from "./pages/InvitedRegister";
import Organization from "./pages/Organization";
// 阶段 5 T-d03：计费页（余额/批次卡与转化引导）
import { Billing } from "./pages/Billing";
// 阶段 5 T-d07：设置页（外观三选一＋皮肤）
import { Settings } from "./pages/Settings";
// 阶段 5 T-d09：离线横幅（断网边界提示；登录态在外壳主卡内常挂）
import { OfflineBanner } from "./components/OfflineBanner";
// 阶段 5 T-a02：工作空间页（左侧两组数据面）
import { Workspace } from "./pages/Workspace";
// 阶段 5 T-a07：会话工作台（AntD X 消息流＋打断）
import { Chat } from "./pages/Chat";
import Knowledge from "./pages/Knowledge";
import Capabilities from "./pages/Capabilities";
import Experts from "./pages/Experts";
import MigrationWizard from "./pages/MigrationWizard";
import { AppShell } from "./components/AppShell";
import { authStore, useAuthStore, useRestoreStatus } from "./authStore";
import { appearanceStore } from "./appearanceStore";

/** T-a07：路由参数→Chat props 适配（sessionId/agentId 由导航态携带）。 */
function ChatRouteWithParams() {
  const params = useParams();
  return (
    <Chat
      sessionId={params.sessionId ?? null}
      agentId={params.agentId ?? null}
    />
  );
}

/** 游客框（计费页公开浏览）：slim 顶栏＋页面容器，无侧栏。 */
function GuestFrame({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate();
  return (
    <div className="uw-shell uw-recipe-shell" style={{ flexDirection: "column" }}>
      <OfflineBanner />
      <div
        className="uw-drag"
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          padding: "10px 20px",
          flex: "none",
        }}
      >
        <span style={{ fontSize: 15, fontWeight: 700 }}>UWork</span>
        <span style={{ flex: 1 }} />
        <Button type="primary" size="small" onClick={() => navigate("/login")}>
          登录
        </Button>
      </div>
      <div className="uw-main uw-recipe-canvas" style={{ margin: "0 6px 6px" }}>
        {children}
      </div>
    </div>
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
      if (appearance !== null && (appearance.mode === "light" || appearance.mode === "dark" || appearance.mode === "system")) {
        appearanceStore.set(appearance.mode);
      }
      authStore.setRestoreStatus(result.restore_status);
      if (result.account !== null && result.restore_status === "restored") {
        authStore.set({ accountId: result.account.account_id, email: result.account.email });
      } else if (result.restore_status === "logged_out") {
        authStore.set(null);
      }
    } catch {
      authStore.setRestoreStatus("unavailable");
    }
  }, []);
  useEffect(() => { void runRestore(); }, [runRestore]);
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
          <Button style={{ marginTop: 12 }} onClick={() => void runRestore()}>重试恢复</Button>
        </div>
      </div>
    );
  }

  const guarded = (page: React.ReactNode) =>
    loggedIn ? <AppShell>{page}</AppShell> : <Navigate to="/login" replace />;

  return (
    <Routes>
      <Route path="/" element={loggedIn ? <AppShell><Chat sessionId={null} agentId={null} /></AppShell> : <Navigate to="/login" replace />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot" element={<Forgot />} />
      <Route path="/invite" element={inviteToken ? <InvitedRegister token={inviteToken} /> : <Navigate to="/" replace />} />
      <Route path="/organization" element={guarded(<Organization />)} />
      {/* 阶段 5 T-d03：计费页路由（T-d01：游客可浏览套餐与价格表——购买引导登录） */}
      <Route
        path="/billing"
        element={loggedIn ? <AppShell><Billing /></AppShell> : <GuestFrame><Billing /></GuestFrame>}
      />
      <Route path="/settings" element={guarded(<Settings />)} />
      <Route path="/workspace" element={guarded(<Workspace />)} />
      <Route path="/chat" element={guarded(<Chat sessionId={null} agentId={null} />)} />
      <Route path="/chat/:sessionId/:agentId" element={guarded(<ChatRouteWithParams />)} />
      <Route path="/knowledge" element={guarded(<Knowledge />)} />
      <Route path="/capabilities" element={guarded(<Capabilities />)} />
      <Route path="/experts" element={guarded(<Experts />)} />
      <Route path="/migration" element={guarded(<MigrationWizard />)} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}