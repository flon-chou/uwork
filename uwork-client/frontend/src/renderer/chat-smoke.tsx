import { XProvider } from "@ant-design/x";
// X 的 zhCN 文案（与 main.tsx 根唯一 XProvider 同源；XProvider 内部同时下发 antd locale/theme；复审 P2-1）
import zhCN from "@ant-design/x/es/locale/zh_CN";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import ChatWorkspace from "./src/pages/chat/ChatWorkspace";
import { authStore } from "./src/authStore";
import { resolveAppearance, themeForAppearance } from "./src/theme";
import "./src/index.css";
import "./src/theme/tokens.css";
import "./src/theme/recipes.css";
import "./src/components/ui/ui.css";

const sessionId = new URLSearchParams(location.search).get("sessionId");
const agentId = new URLSearchParams(location.search).get("agentId");
authStore.set({ accountId: "smokeacctabc", email: "smoke@example.com", sessionPersistence: "memory_only" });
const smokeWindow = window as unknown as { __chatSmokeEvents: unknown[] };
smokeWindow.__chatSmokeEvents = [];
window.uwork.chat.onStream((envelope) => {
  const event = envelope.event as {
    type?: string; delta?: unknown; tool_call_name?: unknown; finished_reason?: unknown;
  };
  smokeWindow.__chatSmokeEvents.push({
    session_id: envelope.session_id,
    stream_id: envelope.stream_id,
    type: event.type,
    delta: typeof event.delta === "string" ? event.delta : "",
    tool_call_name: event.tool_call_name,
    finished_reason: event.finished_reason,
  });
});
const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });

createRoot(document.getElementById("root")!).render(
    <XProvider locale={zhCN} theme={themeForAppearance(resolveAppearance("light", false))}>
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[sessionId === null ? "/chat" : `/chat/${sessionId}/${agentId}`]}>
        <Routes>
          <Route path="/chat/*" element={<ChatWorkspace />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  </XProvider>,
);
