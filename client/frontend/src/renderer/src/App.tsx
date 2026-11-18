import { Navigate, Route, Routes } from "react-router";
import { Home } from "./pages/Home";
import { Login } from "./pages/Login";
import { Forgot } from "./pages/Forgot";
import { Register } from "./pages/Register";
import { useAuthStore } from "./authStore";

export function App() {
  const loggedIn = useAuthStore((s) => s !== null);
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
