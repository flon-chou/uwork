import { useEffect, useState } from "react";
import { Navigate, Route, Routes } from "react-router";
import { Home } from "./pages/Home";
import { Login } from "./pages/Login";
import { Forgot } from "./pages/Forgot";
import { Register } from "./pages/Register";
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
  if (restoring) return null;
  return (
    <Routes>
      <Route path="/" element={<Navigate to={loggedIn ? "/home" : "/login"} replace />} />
      <Route path="/login" element={<Login />} />
      <Route path="/register" element={<Register />} />
      <Route path="/forgot" element={<Forgot />} />
      <Route path="/home" element={loggedIn ? <Home /> : <Navigate to="/login" replace />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
