import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate, useParams } from "react-router";
import { Button } from "antd";
import { Home } from "./pages/Home";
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
import { BrandSeal } from "./components/BrandSeal";
import { authStore, useAuthStore } from "./authStore";
import { appearanceStore } from "./appearanceStore";
import { themeStore } from "./themeStore";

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
        <BrandSeal size={24} />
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
  // T03：启动时经命名 restore IPC 恢复持久会话（加密载体；失败＝重新登录，§3.2）
  // 外观/皮肤同批恢复（首帧种子见 index.html；此处落 store 驱动 antd 轴）
  const [restoring, setRestoring] = useState(true);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const [result, appearance] = await Promise.all([
        window.uwork.auth.restore(),
        // 防御式读取：桩桥可无外观成员
        Promise.resolve(window.uwork.settings.getAppearance?.() ?? null).catch(() => null),
      ]);
      if (cancelled) return;
      if (appearance !== null) {
        if (appearance.mode === "light" || appearance.mode === "dark" || appearance.mode === "system") {
          appearanceStore.set(appearance.mode);
        }
        if (typeof appearance.theme === "string") themeStore.set(appearance.theme);
      }
      if (result.account !== null) {
        authStore.set({
          accountId: result.account.account_id,
          email: result.account.email,
        });
      }
      setRestoring(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);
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
  if (restoring) return null;

  const guarded = (page: React.ReactNode) =>
    loggedIn ? <AppShell>{page}</AppShell> : <Navigate to="/login" replace />;

  return (
    <Routes>
      <Route path="/" element={<Navigate to={loggedIn ? "/home" : "/login"} replace />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot" element={<Forgot />} />
      <Route path="/invite" element={inviteToken ? <InvitedRegister token={inviteToken} /> : <Navigate to="/" replace />} />
      <Route path="/home" element={guarded(<Home />)} />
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