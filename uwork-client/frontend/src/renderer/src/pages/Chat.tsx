import { useEffect, useMemo, useRef, useState } from "react";
import { Typography, Button } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate } from "react-router";
import { Prompts, Welcome, XProvider } from "@ant-design/x";
import { ThunderboltOutlined } from "@ant-design/icons";
import { appendUserMessage, initialChatState, reduce, type ChatState } from "./chat/reduce";
import { fromHistory } from "./chat/fromHistory";
import { ChatView } from "./chat/ChatView";
import type { StreamEvent } from "../../../shared/chat-events";
import { ChatComposer, type ComposerSpace } from "../components/ChatComposer";
import { useDraftSend } from "./chat/useDraftSend";
import type { PickerSpace } from "../components/WorkspacePicker";
import { invalidateSidebar } from "../components/SessionTree";
import { ModelManagementModal } from "../components/models/ModelManagementModal";
import { ModelIcon } from "../components/models/ModelIcon";
import { chatSendMessage, errorMessage } from "../copy/errors";
import { DEFAULT_SPACE_LABEL } from "../copy/labels";
import {
  applySpaceModelPolicy, modelSwitchPresentation, resolveComposerModel,
} from "../components/ModelPicker";
import { useLastModel, useModelCatalog } from "../queries/settings";
import { useByokProviders } from "../queries/customModels";
import { useOrgMe, useSidebarSessions } from "../queries/identity";
import { useWorkspaceFolderQueries, useWorkspaces } from "../queries/workspace";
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

export function Chat({ sessionId, agentId }: { sessionId: string | null; agentId: string | null }) {
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  const [stream, setStream] = useState<ChatState>(initialChatState);
  const [value, setValue] = useState("");
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
  const [draftModel, setDraftModel] = useState<string | null>(null);
  const [historyModel, setHistoryModel] = useState<string | null>(null);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [modelManageOpen, setModelManageOpen] = useState(false);
  const draftSend = useDraftSend();
  const [modelNotice, setModelNotice] = useState<{ kind: "success" | "warning" | "error"; text: string } | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const draftIdRef = useRef("");
  const streamCursorRef = useRef<string | null>(null);
  const olderBeforeRef = useRef<string | null>(null);

  const modelsQuery = useModelCatalog();
  const spacesQuery = useWorkspaces();
  const folderQueries = useWorkspaceFolderQueries(spacesQuery.data ?? []);
  const orgQuery = useOrgMe();
  const lastModelQuery = useLastModel();

  const org = orgQuery.data?.body as { organization?: { id?: string } | null; allowed_model_ids?: string[] | null } | undefined;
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
  const sidebarSession = useSidebarSessions().data;
  const currentSessionSpaceId = sidebarSession?.status === 200
    ? sidebarSession.spaces.find((space) => space.sessions.some((session) => session.session_id === sessionId))?.space_id
    : undefined;
  const effectiveSpaceId = sessionId === null ? spaceId : currentSessionSpaceId ?? spaceId;
  const selectedSpace = spaces.find((space) => space.id === effectiveSpaceId);
  const currentSession = sidebarSession?.status === 200
    ? [...sidebarSession.by_session, ...sidebarSession.spaces.flatMap((space) => space.sessions)]
      .find((session) => session.session_id === sessionId)
    : undefined;
  const catalogUnavailable = modelsQuery.isError || modelsQuery.data?.overlay_available === false;
  const visibleModels = useMemo(
    () => catalogUnavailable ? [] : applySpaceModelPolicy(modelsQuery.data?.models ?? [], selectedSpace),
    [modelsQuery.data, selectedSpace, catalogUnavailable],
  );
  const headerModelId = currentSession?.model || modelId;
  const headerModel = visibleModels.find((model) => model.model_id === headerModelId);
  const providers = useByokProviders(headerModel?.source === "custom");
  const headerIconUrl = headerModel?.icon_url
    ?? providers.data?.find((item) => item.provider === headerModel?.provider)?.icon_url;

  useEffect(() => {
    if (sessionId !== null) return;
    const draft = (location.state ?? {}) as DraftContext;
    setSpaceId(typeof draft.spaceId === "string" ? draft.spaceId : null);
    setDraftModel(typeof draft.modelId === "string" ? draft.modelId : null);
    setValue("");
    setStream(initialChatState);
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
    setStream(initialChatState);
    streamCursorRef.current = null;
    olderBeforeRef.current = null;
    setHasMore(false);
    setHistoryModel(null);
    if (sessionId === null || agentId === null) return;
    const chat = window.uwork.chat;
    void chat.history({ sessionId, agentId }).then(async (result) => {
      if (result.status !== 200) {
        setStream((previous) => reduce(previous, {
          type: "TRANSPORT_ERROR", message: errorMessage(result),
        }));
        await chat.open(sessionId, agentId, null);
        return;
      }
      const body = result.body as {
        messages?: unknown[]; event_cursor?: string | null; is_running?: boolean;
        has_more?: boolean; model_id?: string;
      };
      const messages = body.messages ?? [];
      const history = fromHistory(messages);
      setStream((previous) => ({
        ...previous, items: history, running: body.is_running === true,
        awaitingConfirmation: history.some((item) => item.blocks.some((block) => block.type === "tool" && block.state === "pending")),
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

  useEffect(() => window.uwork.chat.onEvent((sessionIdOfEvent, event) => {
    if (sessionIdOfEvent !== sessionId) return;
    if (event.type === "REPLY_START" || event.type === "REPLY_END") invalidateSidebar(queryClient);
    setStream((previous) => reduce(previous, event as StreamEvent));
  }), [sessionId, queryClient]);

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
        ...previous, items: [...fromHistory(messages).map((item, index) => ({ ...item, key: `older:${before}:${index}` })), ...previous.items],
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
    if (!text.trim() || stream.running || switchingModel || draftSend.state.status === "creating") return;
    if (modelsQuery.isPending) {
      setModelNotice({ kind: "warning", text: "模型加载中，请稍候" });
      return;
    }
    if (catalogUnavailable) {
      setModelNotice({ kind: "warning", text: "模型目录暂不可达，请检查网络后重试" });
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
    const result = sessionId === null
      ? await draftSend.send({ draftId: draftIdRef.current, text, spaceId: spaceId ?? undefined, modelId })
      : await window.uwork.chat.send({ sessionId, text });
    if (result === null || result.status !== 200) {
      if (sessionId !== null) {
        const message = result?.code === "CHAT_RESULT_UNKNOWN"
          ? "发送结果未知，可能已创建会话；请刷新会话列表确认，不要重复发送。"
          : result === null ? "消息发送失败，请重试。" : chatSendMessage(result);
        setStream((previous) => reduce(previous, { type: "TRANSPORT_ERROR", message }));
      }
      return;
    }
    setValue("");
    setStream((previous) => appendUserMessage(previous, text));
    if (sessionId === null && typeof result.session_id === "string" && typeof result.agent_id === "string") {
      navigate(`/chat/${encodeURIComponent(result.session_id)}/${encodeURIComponent(result.agent_id)}`);
    }
  };

  return (
    <XProvider>
      <div className="uw-chat">
        <div className="uw-chat-head uw-drag">
          <span className={`uw-chat-dot${stream.running ? "" : " uw-chat-dot-idle"}`} aria-hidden="true" />
          <span className="uw-chat-title">{sessionId === null ? "新会话" : currentSession?.name || "新会话"}</span>
          {sessionId !== null && (
            <span className="uw-chat-head-meta">
              {headerModel && (
                <ModelIcon
                  iconUrl={headerIconUrl}
                  custom={headerModel.source === "custom"}
                  size={16}
                />
              )}
              {headerModelId || "模型未知"} · {selectedSpace?.name ?? DEFAULT_SPACE_LABEL} · {stream.running ? "运行中" : stream.awaitingConfirmation ? "等待工具确认" : "空闲"}
            </span>
          )}
        </div>
        <div className={`uw-chat-body${sessionId === null ? " uw-chat-body-draft" : ""}`}>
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
              <ChatView items={stream.items} running={stream.running} />
            )}
            {sessionId !== null && stream.replyId !== null && <Link className="uw-round-cost" to="/billing?tab=usage">消耗明细</Link>}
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
          spaces={pickerSpaces} spaceId={effectiveSpaceId} onSpaceChange={setSpaceId}
          onSpacesChanged={() => {
            void spacesQuery.refetch();
            invalidateSidebar(queryClient);
          }}
          spacesLoading={spacesQuery.isPending} spacesLoadError={spacesQuery.isError}
          onSpacesRetry={() => void spacesQuery.refetch()}
          spaceLocked={sessionId !== null} running={stream.running}
          awaitingConfirmation={stream.awaitingConfirmation} modelSwitching={switchingModel}
          catalogUnavailable={catalogUnavailable} loading={modelsQuery.isPending}
          policySpace={selectedSpace} onManageModels={() => setModelManageOpen(true)}
        />
        <ModelManagementModal open={modelManageOpen} onClose={() => setModelManageOpen(false)} />
        {modelNotice !== null && (
          <Typography.Text className="uw-chat-model-notice" type={modelNotice.kind === "error" ? "danger" : "secondary"}>
            {modelNotice.text}
          </Typography.Text>
        )}
        {draftSend.state.status === "create_failed" && (
          <div className="uw-chat-send-retry" role="alert">
            <Typography.Text type="danger">{draftSend.state.result === null ? "会话创建失败，请重试。" : chatSendMessage(draftSend.state.result)}</Typography.Text>
            <Button size="small" onClick={() => void draftSend.retry()}>重试</Button>
          </div>
        )}
        {draftSend.state.status === "create_unknown" && (
          <Typography.Text type="warning" role="alert">发送结果未知，可能已创建会话；请刷新会话列表确认，不要重复发送。</Typography.Text>
        )}
      </div>
    </XProvider>
  );
}
