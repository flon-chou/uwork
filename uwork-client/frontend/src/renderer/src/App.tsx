import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router";
import { Home } from "./pages/Home";
import { Login } from "./pages/Login";
import { Forgot } from "./pages/Forgot";
import { Register } from "./pages/Register";
import InvitedRegister from "./pages/InvitedRegister";
import Organization from "./pages/Organization";
// 阶段 5 T-d03：计费页（余额/批次卡与转化引导）
import { Billing } from "./pages/Billing";
// 阶段 5 T-d07：设置页（外观三选一）
import { Settings } from "./pages/Settings";
// 阶段 5 T-d09：离线横幅（断网边界提示，全路由常挂）
import { OfflineBanner } from "./components/OfflineBanner";
import { authStore, useAuthStore } from "./authStore";

export function App() {
  const loggedIn = useAuthStore((s) => s !== null);
  // T03：启动时经命名 restore IPC 恢复持久会话（加密载体；失败＝重新登录，§3.2）
  const [restoring, setRestoring] = useState(true);
  useEffect(() => {
    let cancelled = false;
    void window.uwork.auth.restore().then((result) => {
      if (cancelled) return;
      if (result.account !== null) {
        authStore.set({
          accountId: result.account.account_id,
          email: result.account.email,
        });
      }
      setRestoring(false);
    });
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
  return (
    <div>
      {/* 阶段 5 T-d09：离线横幅（在线时不渲染） */}
      <OfflineBanner />
      <Routes>
      <Route path="/" element={<Navigate to={loggedIn ? "/home" : "/login"} replace />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot" element={<Forgot />} />
      <Route path="/invite" element={inviteToken ? <InvitedRegister token={inviteToken} /> : <Navigate to="/" replace />} />
      <Route path="/home" element={loggedIn ? <Home /> : <Navigate to="/login" replace />} />
      <Route path="/organization" element={loggedIn ? <Organization /> : <Navigate to="/login" replace />} />
      {/* 阶段 5 T-d03：计费页路由 */}
      <Route path="/billing" element={loggedIn ? <Billing /> : <Navigate to="/login" replace />} />
      {/* 阶段 5 T-d07：设置页路由（外观段；泳道 c 偏好页签后续并入） */}
      <Route path="/settings" element={loggedIn ? <Settings /> : <Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </div>
  );
}
