import { useEffect, useMemo, useRef, useState } from "react";
import { Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { Bubble, Prompts, Welcome, XProvider } from "@ant-design/x";
import { ThunderboltOutlined } from "@ant-design/icons";
import {
  applyStreamEvent, initialChatStreamState, appendUserMessage, type StreamEvent,
} from "./chatStreamReducer";
import { ChatComposer, type ComposerSpace } from "../components/ChatComposer";
import {
  applySpaceModelPolicy, modelSwitchPresentation, resolveComposerModel,
} from "../components/ModelPicker";
import { useAuthStore } from "../authStore";
import type { AuthCallResult, ModelRow, SpaceRowView } from "../api";
import "./chat.css";

const PRESET_QUESTIONS = [
  { key: "preset-1", label: "帮我整理这份会议纪要的待办事项" },
  { key: "preset-2", label: "把这份通知改写为正式公文口径" },
  { key: "preset-3", label: "总结当前空间内文档的核心结论" },
];

function greeting(): string {
  const hour = new Date().getHours();
  if (hour < 6) return "夜深了，需要我帮你整理什么？";
  if (hour < 12) return "早上好，今天从哪份材料开始？";
  if (hour < 18) return "下午好，需要我帮你处理什么？";
  return "晚上好，需要我帮你整理什么？";
}

function parseSpaces(result: AuthCallResult): SpaceRowView[] {
  if (result.status !== 200 || !Array.isArray(result.body.spaces)) return [];
  return result.body.spaces
    .filter((row): row is Record<string, unknown> => typeof row === "object" && row !== null)
    .map((row): SpaceRowView => ({
      id: String(row.id ?? ""), name: String(row.name ?? ""),
      kind: row.kind === "default" ? "default" : "normal", status: String(row.status ?? "active"),
      default_session_id: typeof row.default_session_id === "string" ? row.default_session_id : null,
      owner_type: row.owner_type === "organization" ? "organization" : "account",
      owner_id: typeof row.owner_id === "string" ? row.owner_id : undefined,
    }))
    .filter((row) => row.id !== "" && row.status === "active");
}

export function Chat({ sessionId, agentId }: { sessionId: string | null; agentId: string | null }) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const navigate = useNavigate();
  const [stream, setStream] = useState(initialChatStreamState);
  const [value, setValue] = useState("");
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
  const [historyModel, setHistoryModel] = useState<string | null>(null);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [modelNotice, setModelNotice] = useState<{ kind: "success" | "warning" | "error"; text: string } | null>(null);
  const [streamCursor, setStreamCursor] = useState<string | null>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const draftIdRef = useRef("");

  const modelsQuery = useQuery({
    queryKey: ["composer-models", accountId],
    queryFn: async (): Promise<ModelRow[]> => {
      const result = await window.uwork.settings.models?.();
      return result?.models ?? [];
    },
  });
  const spacesQuery = useQuery({
    queryKey: ["composer-spaces", accountId],
    queryFn: async (): Promise<SpaceRowView[]> => {
      const result = await window.uwork.workspace?.list();
      return result === undefined ? [] : parseSpaces(result);
    },
  });
  const orgQuery = useQuery({
    queryKey: ["composer-org-policy", accountId],
    queryFn: async () => {
      const result = await window.uwork.org?.me();
      return result?.status === 200 ? result.body : {};
    },
  });
  const lastModelQuery = useQuery({
    queryKey: ["composer-last-model", accountId],
    queryFn: async () => {
      const result = await window.uwork.settings.getLastModel?.();
      return result?.model_id ?? null;
    },
  });

  const org = orgQuery.data as { organization?: { id?: string } | null; allowed_model_ids?: string[] | null } | undefined;
  const spaces = useMemo<ComposerSpace[]>(() => (spacesQuery.data ?? []).map((space) => ({
    id: space.id, name: space.name, owner_type: space.owner_type, owner_id: space.owner_id,
    allowed_model_ids: space.owner_type === "organization"
      && space.owner_id === org?.organization?.id ? org?.allowed_model_ids : undefined,
  })), [spacesQuery.data, org]);
  const selectedSpace = spaces.find((space) => space.id === spaceId);
  const visibleModels = useMemo(
    () => applySpaceModelPolicy(modelsQuery.data ?? [], selectedSpace),
    [modelsQuery.data, selectedSpace],
  );

  useEffect(() => {
    if (modelsQuery.data === undefined || lastModelQuery.data === undefined) return;
    if (sessionId !== null && historyModel !== null) {
      setModelId(historyModel);
      return;
    }
    setModelId(resolveComposerModel(visibleModels, lastModelQuery.data, selectedSpace));
  }, [modelsQuery.data, lastModelQuery.data, visibleModels, selectedSpace, sessionId, historyModel]);

  useEffect(() => {
    setStream(initialChatStreamState);
    setStreamCursor(null);
    setHistoryModel(null);
    if (sessionId === null || agentId === null) return;
    const chat = window.uwork.chat;
    void chat.history({ sessionId, agentId }).then((result) => {
      if (result.status !== 200) return;
      const body = result.body as {
        messages?: unknown[]; event_cursor?: string | null; is_running?: boolean; model_id?: string;
      };
      const items = (body.messages ?? []).map((message, index) => {
        const row = message as { role?: string; content?: unknown };
        const content = typeof row.content === "string" ? row.content : JSON.stringify(row.content ?? "");
        return {
          key: `history:${index}`, role: row.role === "user" ? "user" as const : "assistant" as const,
          content,
        };
      });
      setStream((previous) => ({ ...previous, items, running: body.is_running === true }));
      setStreamCursor(body.event_cursor ?? null);
      if (typeof body.model_id === "string") setHistoryModel(body.model_id);
    });
    void chat.open(sessionId, agentId, null);
    return () => { void chat.close(sessionId); };
  }, [sessionId, agentId]);

  useEffect(() => window.uwork.chat.onEvent((sessionIdOfEvent, raw) => {
    if (sessionIdOfEvent !== sessionId) return;
    const normalized = raw.type === "CUSTOM"
      ? { ...raw, type: `CUSTOM:${String(raw.name ?? "")}` } as unknown as StreamEvent
      : raw as unknown as StreamEvent;
    setStream((previous) => applyStreamEvent(previous, normalized));
  }), [sessionId]);

  const bubbleItems = useMemo(() => stream.items.map((item) => ({
    key: item.key, role: item.role, content: item.content,
    variant: item.variant === "terminal" ? "borderless" as const
      : item.variant === "tool" || item.variant === "thinking" ? "outlined" as const
      : item.role === "user" ? "filled" as const : "borderless" as const,
  })), [stream.items]);

  useEffect(() => {
    if (bodyRef.current !== null) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [stream.items]);

  const rememberModel = (nextModelId: string) => {
    setModelId(nextModelId);
    void window.uwork.settings.setLastModel?.(nextModelId);
  };

  const changeModel = async (nextModelId: string) => {
    if (switchingModel || nextModelId === modelId) return;
    setSwitchingModel(true);
    setModelNotice(null);
    try {
      if (sessionId === null) {
        rememberModel(nextModelId);
        return;
      }
      const configResult = await window.uwork.chat.modelConfig(nextModelId);
      if (configResult.status !== 200 || typeof configResult.body.config !== "object") {
        setModelNotice({ kind: "error", text: "切换未生效：无法读取模型配置" });
        return;
      }
      const result = await window.uwork.chat.setModel({
        sessionId, config: configResult.body.config as Record<string, unknown>,
      });
      const presentation = modelSwitchPresentation(result);
      setModelNotice({
        kind: presentation.kind === "success" ? "success"
          : presentation.kind === "conflict" ? "warning" : "error",
        text: presentation.message,
      });
      if (presentation.kind === "success") {
        const effective = result.body.effective as { model?: unknown } | undefined;
        rememberModel(typeof effective?.model === "string" ? effective.model : nextModelId);
      }
    } finally {
      setSwitchingModel(false);
    }
  };

  const send = async (text: string) => {
    if (!text.trim() || stream.running || switchingModel || modelId === null) return;
    if (draftIdRef.current === "") draftIdRef.current = crypto.randomUUID();
    setValue("");
    setStream((previous) => appendUserMessage(previous, text));
    const result = await window.uwork.chat.send(sessionId === null ? {
      draftId: draftIdRef.current, text, spaceId: spaceId ?? undefined, modelId,
    } : { sessionId, text });
    if (result.status !== 200) {
      setStream((previous) => applyStreamEvent(previous, {
        type: "TRANSPORT_ERROR", message: String(result.body.detail ?? "发送失败"), raw: {},
      }));
      return;
    }
    if (sessionId === null && typeof result.body.session_id === "string"
        && typeof result.body.agent_id === "string") {
      navigate(`/chat/${encodeURIComponent(result.body.session_id)}/${encodeURIComponent(result.body.agent_id)}`);
    }
  };

  return (
    <XProvider>
      <div className="uw-chat">
        <div className="uw-chat-head uw-drag">
          <span className={`uw-chat-dot${stream.running ? "" : " uw-chat-dot-idle"}`} aria-hidden="true" />
          <span className="uw-chat-title">{sessionId === null ? "新会话" : "会话工作台"}</span>
        </div>
        <div className="uw-chat-body" ref={bodyRef}>
          <div className="uw-chat-col">
            {stream.items.length === 0 ? (
              <div aria-label="新会话空态" className="uw-chat-empty">
                <Welcome variant="borderless" icon={<ThunderboltOutlined />}
                  title={greeting()} description="输入内容，或从下面的问题开始。" />
                <Prompts title="预置问题" items={PRESET_QUESTIONS} vertical
                  onItemClick={(info: { data: { label?: unknown } }) => {
                    const label = info.data.label;
                    if (typeof label === "string") setValue(label);
                  }} />
              </div>
            ) : (
              <Bubble.List items={bubbleItems} role={{
                user: { placement: "end" },
                assistant: { placement: "start", avatar: <span className="uw-chat-ai-avatar"><ThunderboltOutlined /></span> },
                system: { placement: "start" },
              }} />
            )}
          </div>
        </div>
        <ChatComposer
          value={value} onChange={setValue} onSubmit={(text) => void send(text)}
          onInterrupt={() => {
            if (sessionId !== null && agentId !== null) {
              void window.uwork.chat.interrupt(sessionId, agentId);
            }
          }}
          models={visibleModels} modelId={modelId} onModelChange={(next) => void changeModel(next)}
          spaces={spaces} spaceId={spaceId} onSpaceChange={(next) => setSpaceId(next || null)}
          spaceLocked={sessionId !== null} running={stream.running}
          awaitingConfirmation={stream.awaitingConfirmation} modelSwitching={switchingModel}
        />
        {modelNotice !== null && (
          <Typography.Text className="uw-chat-model-notice" type={modelNotice.kind === "error" ? "danger" : "secondary"}>
            {modelNotice.text}
          </Typography.Text>
        )}
      </div>
    </XProvider>
  );
}
