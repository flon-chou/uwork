import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ConfigProvider } from "antd";
import zhCN from "antd/locale/zh_CN";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useParams } from "react-router";
import { Chat } from "./src/pages/Chat";
import { authStore } from "./src/authStore";
import { themeForAppearance } from "./src/theme";
import "./src/index.css";
import "./src/theme/tokens.css";
import "./src/theme/recipes.css";
import "./src/components/ui/ui.css";

const sessionId = new URLSearchParams(location.search).get("sessionId");
const agentId = new URLSearchParams(location.search).get("agentId");
authStore.set({ accountId: "smokeacctabc", email: "smoke@example.com", sessionPersistence: "memory_only" });
const smokeWindow = window as unknown as { __chatSmokeEvents: unknown[] };
smokeWindow.__chatSmokeEvents = [];
window.uwork.chat.onEvent((sessionKey, event) => {
  smokeWindow.__chatSmokeEvents.push({ sessionKey, type: event.type, tool_call_name: event.tool_call_name, finished_reason: event.finished_reason });
});
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

createRoot(document.getElementById("root")!).render(
  <ConfigProvider locale={zhCN} theme={themeForAppearance("light")}>
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[sessionId === null ? "/chat" : `/chat/${sessionId}/${agentId}`]}>
        <Routes>
          <Route path="/chat" element={<Chat sessionId={null} agentId={null} />} />
          <Route path="/chat/:sessionId/:agentId" element={<ChatRoute />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  </ConfigProvider>,
);

function ChatRoute() {
  const { sessionId, agentId } = useParams();
  return <Chat sessionId={sessionId ?? null} agentId={agentId ?? null} />;
}
