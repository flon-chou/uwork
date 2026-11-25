import { useEffect, useMemo, useRef, useState } from "react";
import { Typography, Button } from "antd";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "react-router";
import { Bubble, Prompts, Welcome, XProvider } from "@ant-design/x";
import { ThunderboltOutlined } from "@ant-design/icons";
import {
  applyStreamEvent, initialChatStreamState, appendUserMessage, type StreamEvent,
} from "./chatStreamReducer";
import { ChatComposer, type ComposerSpace } from "../components/ChatComposer";
import type { PickerSpace } from "../components/WorkspacePicker";
import { invalidateSidebar } from "../components/SessionTree";
import { RoundCostTail } from "../components/LedgerTable";
import {
  applySpaceModelPolicy, modelSwitchPresentation, resolveComposerModel,
} from "../components/ModelPicker";
import { useAuthStore } from "../authStore";
import { detailOf, type AuthCallResult, type ModelRow, type ModelsCatalogResult, type SpaceRowView } from "../api";
import { parseFolders, parseSpaces } from "../workspaceSpaces";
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

interface DraftContext {
  spaceId?: string;
  modelId?: string;
}

function historyItems(messages: unknown[], prefix: string) {
  return messages.map((message, index) => {
    const row = message as { role?: string; content?: unknown };
    const content = typeof row.content === "string" ? row.content : JSON.stringify(row.content ?? "");
    return {
      key: `${prefix}:${index}`, role: row.role === "user" ? "user" as const : "assistant" as const,
      content,
    };
  });
}

export function Chat({ sessionId, agentId }: { sessionId: string | null; agentId: string | null }) {
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [stream, setStream] = useState(initialChatStreamState);
  const [value, setValue] = useState("");
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
  const [draftModel, setDraftModel] = useState<string | null>(null);
  const [historyModel, setHistoryModel] = useState<string | null>(null);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [modelNotice, setModelNotice] = useState<{ kind: "success" | "warning" | "error"; text: string } | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const draftIdRef = useRef("");
  const streamCursorRef = useRef<string | null>(null);
  const olderBeforeRef = useRef<string | null>(null);

  const modelsQuery = useQuery({
    queryKey: ["composer-models", accountId],
    queryFn: async (): Promise<ModelsCatalogResult> =>
      (await window.uwork.settings.models?.()) ?? { overlay_available: false, models: [] },
  });
  const spacesQuery = useQuery({
    queryKey: ["composer-spaces", accountId],
    queryFn: async (): Promise<SpaceRowView[]> => {
      const result = await window.uwork.workspace?.list();
      if (result === undefined) throw new Error("工作空间桥不可用");
      if (result.status !== 200) throw new Error(detailOf(result));
      return parseSpaces(result);
    },
  });
  const folderQueries = useQueries({
    queries: (spacesQuery.data ?? []).map((space) => ({
      queryKey: ["composer-space-folders", accountId, space.id],
      queryFn: async () => {
        const result = await window.uwork.workspace.folders(space.id);
        if (result.status !== 200) throw new Error(detailOf(result));
        return parseFolders(result);
      },
    })),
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
  const pickerSpaces = useMemo<PickerSpace[]>(() => (spacesQuery.data ?? []).map((space, index) => {
    const query = folderQueries[index];
    const folders = query?.data ?? [];
    const primary = folders.find((folder) => folder.is_primary) ?? folders[0];
    return {
      id: space.id,
      name: space.name,
      icon: space.icon,
      color: space.color,
      updated_at: space.updated_at,
      folderPath: primary?.real_path ?? null,
      folderAvailable: query?.isPending || query?.isError
        ? null
        : primary ? primary.available : true,
    };
  }), [spacesQuery.data, folderQueries]);
  const selectedSpace = spaces.find((space) => space.id === spaceId);
  const catalogUnavailable = modelsQuery.data?.overlay_available === false;
  const visibleModels = useMemo(
    () => applySpaceModelPolicy(modelsQuery.data?.models ?? [], selectedSpace),
    [modelsQuery.data, selectedSpace],
  );

  useEffect(() => {
    if (sessionId !== null) return;
    const draft = (location.state ?? {}) as DraftContext;
    setSpaceId(typeof draft.spaceId === "string" ? draft.spaceId : null);
    setDraftModel(typeof draft.modelId === "string" ? draft.modelId : null);
    setValue("");
    setStream(initialChatStreamState);
    draftIdRef.current = "";
  }, [location.key, sessionId]);

  useEffect(() => {
    if (modelsQuery.data === undefined || lastModelQuery.data === undefined) return;
    if (sessionId !== null && historyModel !== null) {
      setModelId(historyModel);
      return;
    }
    setModelId(resolveComposerModel(visibleModels, draftModel ?? lastModelQuery.data, selectedSpace));
  }, [modelsQuery.data, lastModelQuery.data, visibleModels, selectedSpace, sessionId, historyModel, draftModel]);

  useEffect(() => {
    setStream(initialChatStreamState);
    streamCursorRef.current = null;
    olderBeforeRef.current = null;
    setHasMore(false);
    setHistoryModel(null);
    if (sessionId === null || agentId === null) return;
    const chat = window.uwork.chat;
    void chat.history({ sessionId, agentId }).then(async (result) => {
      if (result.status !== 200) {
        setStream((previous) => applyStreamEvent(previous, {
          type: "TRANSPORT_ERROR", message: String(result.body.detail ?? "历史加载失败"), raw: {},
        }));
        await chat.open(sessionId, agentId, null);
        return;
      }
      const body = result.body as {
        messages?: unknown[]; event_cursor?: string | null; is_running?: boolean;
        has_more?: boolean; model_id?: string;
      };
      const messages = body.messages ?? [];
      setStream((previous) => ({
        ...previous, items: historyItems(messages, "history"), running: body.is_running === true,
      }));
      streamCursorRef.current = body.event_cursor ?? null;
      const first = messages[0] as { id?: unknown; message_id?: unknown } | undefined;
      const before = first?.id ?? first?.message_id;
      olderBeforeRef.current = typeof before === "string" ? before : null;
      setHasMore(body.has_more === true && olderBeforeRef.current !== null);
      if (typeof body.model_id === "string") setHistoryModel(body.model_id);
      await chat.open(sessionId, agentId, streamCursorRef.current);
    });
    return () => { void chat.close(sessionId); };
  }, [sessionId, agentId]);

  useEffect(() => window.uwork.chat.onEvent((sessionIdOfEvent, raw) => {
    if (sessionIdOfEvent !== sessionId) return;
    if (raw.type === "REPLY_START" || raw.type === "REPLY_END") invalidateSidebar(queryClient);
    const normalized = raw.type === "CUSTOM"
      ? { ...raw, type: `CUSTOM:${String(raw.name ?? "")}` } as unknown as StreamEvent
      : raw as unknown as StreamEvent;
    setStream((previous) => applyStreamEvent(previous, normalized));
  }), [sessionId, queryClient]);

  const bubbleItems = useMemo(() => stream.items.map((item) => ({
    key: item.key, role: item.role, content: item.content,
    variant: item.variant === "terminal" ? "borderless" as const
      : item.variant === "tool" || item.variant === "thinking" ? "outlined" as const
      : item.role === "user" ? "filled" as const : "borderless" as const,
  })), [stream.items]);

  useEffect(() => {
    if (bodyRef.current !== null) bodyRef.current.scrollTop = bodyRef.current.scrollHeight;
  }, [stream.items]);

  const loadEarlier = async () => {
    if (sessionId === null || agentId === null || olderBeforeRef.current === null || loadingEarlier) return;
    const before = olderBeforeRef.current;
    setLoadingEarlier(true);
    try {
      const result = await window.uwork.chat.history({ sessionId, agentId, before });
      if (result.status !== 200) {
        setModelNotice({ kind: "error", text: "更早历史加载失败，请重试" });
        return;
      }
      const body = result.body as { messages?: unknown[]; has_more?: boolean };
      const messages = body.messages ?? [];
      setStream((previous) => ({
        ...previous, items: [...historyItems(messages, `older:${before}`), ...previous.items],
      }));
      const first = messages[0] as { id?: unknown; message_id?: unknown } | undefined;
      const next = first?.id ?? first?.message_id;
      olderBeforeRef.current = typeof next === "string" ? next : null;
      setHasMore(body.has_more === true && olderBeforeRef.current !== null);
    } finally {
      setLoadingEarlier(false);
    }
  };

  const rememberModel = (nextModelId: string) => {
    setModelId(nextModelId);
    if (sessionId === null) setDraftModel(nextModelId);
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
    if (!text.trim() || stream.running || switchingModel) return;
    if (modelsQuery.isPending) {
      setModelNotice({ kind: "warning", text: "模型加载中，请稍候" });
      return;
    }
    if (modelId === null || !visibleModels.some(
      (model) => model.model_id === modelId && model.is_available,
    )) {
      setModelNotice({ kind: "error", text: "暂无可用模型，暂时无法发送" });
      return;
    }
    setModelNotice(null);
    if (draftIdRef.current === "") draftIdRef.current = crypto.randomUUID();
    setValue("");
    setStream((previous) => appendUserMessage(previous, text));
    const result = await window.uwork.chat.send(sessionId === null ? {
      draftId: draftIdRef.current, text, spaceId: spaceId ?? undefined, modelId,
    } : { sessionId, text });
    if (result.status !== 200) {
      const message = result.body.code === "CHAT_RESULT_UNKNOWN"
        ? "发送结果未知，可能已创建会话；请刷新会话列表确认，不要重复发送。"
        : String(result.body.detail ?? "发送失败");
      setStream((previous) => applyStreamEvent(previous, {
        type: "TRANSPORT_ERROR", message, raw: {},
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
            {hasMore && (
              <Button size="small" loading={loadingEarlier} onClick={() => void loadEarlier()}>
                加载更早消息
              </Button>
            )}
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
            {sessionId !== null && stream.replyId !== null && <RoundCostTail replyId={stream.replyId} />}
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
          spaces={pickerSpaces} spaceId={spaceId} onSpaceChange={setSpaceId}
          onSpacesChanged={() => {
            void spacesQuery.refetch();
            invalidateSidebar(queryClient);
          }}
          spacesLoading={spacesQuery.isPending} spacesLoadError={spacesQuery.isError}
          onSpacesRetry={() => void spacesQuery.refetch()}
          spaceLocked={sessionId !== null} running={stream.running}
          awaitingConfirmation={stream.awaitingConfirmation} modelSwitching={switchingModel}
          catalogUnavailable={catalogUnavailable} loading={modelsQuery.isPending}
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
