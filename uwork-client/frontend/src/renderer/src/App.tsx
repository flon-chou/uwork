import { useEffect, useState } from "react";
import { Navigate, Route, Routes, useNavigate } from "react-router";
import { Home } from "./pages/Home";
import { Login } from "./pages/Login";
import { Forgot } from "./pages/Forgot";
import { Register } from "./pages/Register";
import InvitedRegister from "./pages/InvitedRegister";
import Organization from "./pages/Organization";
import Capabilities from "./pages/Capabilities";
import Experts from "./pages/Experts";
import MigrationWizard from "./pages/MigrationWizard";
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
    <Routes>
      <Route path="/" element={<Navigate to={loggedIn ? "/home" : "/login"} replace />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot" element={<Forgot />} />
      <Route path="/invite" element={inviteToken ? <InvitedRegister token={inviteToken} /> : <Navigate to="/" replace />} />
      <Route path="/home" element={loggedIn ? <Home /> : <Navigate to="/login" replace />} />
      <Route path="/organization" element={loggedIn ? <Organization /> : <Navigate to="/login" replace />} />
      <Route path="/capabilities" element={loggedIn ? <Capabilities /> : <Navigate to="/login" replace />} />
      <Route path="/experts" element={loggedIn ? <Experts /> : <Navigate to="/login" replace />} />
      <Route path="/migration" element={loggedIn ? <MigrationWizard /> : <Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
