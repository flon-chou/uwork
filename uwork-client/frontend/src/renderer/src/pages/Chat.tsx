/** 聊天工作台页面（聊天窗口重设计 Task 12；计划 §14 Step5；设计 §5/§12.4/§17/§18）。

只消费 useActiveChat 的唯一 store（ChatWorkspace 持 hook 单实例，本页不重复归并）：
- Bubble.List/ChatView 渲染块编排；新会话空态＝hero＋输入卡＋预置网格同簇（不渲染标题行）；
- 发送走 chat.send（草稿首轮由 hook 内部迁移 owner/session 并 replace 导航，不清 store）；
- 停止＝chat.stop 一次收口；模型切换＝chat.setModel({sessionId, model_id})，不取凭据配置；
- 历史分页滚动触顶自动加载（chat.history＋fromHistory 前插 store＋scrollHeight 锚定校正，U-1）；
- 权限卡逐卡决定即独立 chat.resume（恒 HTTP 200，body.status 按认证/传输/权限/生命周期
  四域分流文案与动作）；「已派发」按本轮已成功提交的 permission_request_id 集合派生，
  失败回退只作用本次决定的请求；waiting_admission 重试复用同一组决定；
- useRoundPolling 仅当前可见轮，轮读仅用于净执行时长与结束时间回填；
- 不渲染「消耗明细」链接；完成且有正文的助手回复 footer 提供复制与分支任务入口（US-CLI-215）。
*/

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { BubbleListRef } from "@ant-design/x/es/bubble/interface";
import { App, Button, Tooltip, Typography } from "antd";
import { useQueryClient } from "@tanstack/react-query";
import { Prompts } from "@ant-design/x";
import { ArrowUpOutlined, ClockCircleOutlined, HourglassOutlined, LoadingOutlined } from "@ant-design/icons";
import { useLocation, useNavigate } from "react-router";
import { fromHistory, branchOriginOf } from "./chat/fromHistory";
import type { BranchOriginView, SafeHistorySnapshot } from "./chat/fromHistory";
import { ChatView } from "./chat/ChatView";
import { UserMessageAnchors, userAnchorEntriesOf } from "./chat/UserMessageAnchors";
import { pendingTerminalOf } from "./chat/pendingTerminal";
import { TerminalNoticeBar } from "./chat/TerminalNoticeBar";
import { EditGateContext } from "./chat/blocks/Blocks";
import { PermissionCard, permissionTargetKey, permissionTargetOf } from "./chat/PermissionCard";
import type { PermissionCardEntry, PermissionCardTarget, PermissionDecision } from "./chat/PermissionCard";
import { ChecklistCapsule } from "./chat/ChecklistCapsule";
import { normalizeRoundSummary, useRoundPolling } from "./chat/useRoundPolling";
import {
  chatBodyClassOf,
  chatLayoutClassOf,
  chatLayoutStateOf,
  horizontalOverflowOf,
} from "./chat/layoutState";
import type { UseActiveChatApi } from "./chat/useActiveChat";
import { useSubAgentSync } from "./chat/useSubAgentSync";
import type { AskBlock, ChatMessage, PermissionMode, PermissionBlock, SubAgentSource } from "./chat/UWorkChatProvider";
import { AskUserCard } from "./chat/AskUserCard";
import { isPermissionMode } from "./chat/UWorkChatProvider";
import { isTerminalLifecycle } from "./chat/blocks/Blocks";
import type { ChatItem, RoundSummary } from "./chat/model";
import { errorMessage } from "../copy/errors";
import { ChatComposer, type ComposerSpace } from "../components/ChatComposer";
import { TaskMonitorPanel } from "./chat/TaskMonitorPanel";
import { contentText, trimContentParts, type CapabilityReference, type ContentPart, type MonitorResource, type MonitorRound, type SlashCommand } from "../../../shared/chat-capabilities";
import { useAttachmentPanel } from "../components/attachmentPanelStore";
import { IconDockPanel } from "../components/DockLauncher";
import { IconTaskMonitor } from "../components/ui/TaskMonitorIcon";
import type { PickerSpace } from "../components/WorkspacePicker";
import { invalidateSidebar } from "../components/SessionTree";
import { RenameSessionModal } from "../components/RenameSessionModal";
import { ModelManagementModal } from "../components/models/ModelManagementModal";
import { WorkspaceIcon } from "../components/WorkspaceIcon";
import {
  applySpaceModelPolicy, hiddenModelIdsOf, modelSwitchPresentation, resolveComposerModel,
} from "../components/ModelPicker";
import type { AttachmentView } from "../api";
import { useLastModel, useLastPermissionMode, useModelCatalog, useModelPreferences } from "../queries/settings";
import { useShortcuts } from "../queries/basicSettings";
import { authStore, useAuthStore } from "../authStore";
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
  if (hour < 6) return "夜深了";
  if (hour < 12) return "早上好";
  if (hour < 18) return "下午好";
  return "晚上好呀";
}

/** 选中附件合并：按 attachment_id 去重，新登记的追加在后。 */
function mergeAttachments(prev: AttachmentView[], incoming: AttachmentView[]): AttachmentView[] {
  const byId = new Map(prev.map((item) => [item.attachment_id, item]));
  for (const item of incoming) byId.set(item.attachment_id, item);
  return [...byId.values()];
}

interface DraftContext {
  spaceId?: string;
  modelId?: string;
  /** 草稿预填文本（只填入不发送；如「在对话中创建」的引导语）。 */
  draftText?: string;
}

/** 等待名额的决定保存：完整卡片身份＋发起会话/代际（切会话或终态后迟到结果与重试作废）。 */
interface AdmissionRetry {
  target: PermissionCardTarget;
  decisions: PermissionDecision[];
  sessionId: string;
  epoch: number;
}

const ACTIVE_RUN_STATES = new Set(["running", "awaiting_permission", "awaiting_external_result", "waiting_admission"]);

/** 内核 resume 结果的 UI 分支（HTTP 恒 200，结果在 body.status 按四域表达；
 * 见 space-chat §10 登记与内核 chat_hitl.py HitlResumeResult）。 */
type AnswerOutcome =
  | { kind: "delivered" }
  | { kind: "reported_failed" }
  | { kind: "delivery_unknown" }
  | { kind: "waiting_admission" }
  | { kind: "admission_unknown" }
  | { kind: "credential_invalid" }
  | { kind: "permission_conflict" }
  | { kind: "round_terminal" }
  | { kind: "interrupted" }
  | { kind: "http_error"; status: number };

type ResumeOutcome =
  | { kind: "accepted" }
  | { kind: "waiting_admission" }
  | { kind: "admission_unknown" }
  | { kind: "credential_invalid" }
  | { kind: "permission_conflict" }
  | { kind: "round_terminal" }
  | { kind: "interrupted" }
  | { kind: "http_error"; status: number };

/** answer 响应 → 送达/未送达域（dispatched=投递受理；success 结果另由 live/快照收口）。 */
function answerOutcomeOf(result: { status: number; body?: Record<string, unknown> }): AnswerOutcome {
  if (result.status !== 200) return { kind: "http_error", status: result.status };
  switch (result.body?.status) {
    case "dispatched":
    case "already_applied":
      return { kind: "delivered" };
    case "reported_failed":
      return { kind: "reported_failed" };
    case "delivery_unknown":
      return { kind: "delivery_unknown" };
    case "waiting_admission":
      return { kind: "waiting_admission" };
    case "admission_unknown":
      return { kind: "admission_unknown" };
    case "credential_invalid":
      return { kind: "credential_invalid" };
    case "permission_conflict":
      return { kind: "permission_conflict" };
    case "round_terminal":
      return { kind: "round_terminal" };
    case "interrupted":
      return { kind: "interrupted" };
    default:
      return { kind: "http_error", status: result.status };
  }
}

/** resume 响应 → UI 域分支（保留 dispatched_pending_validation 既有 resume 分类）。 */
function resumeOutcomeOf(result: { status: number; body?: Record<string, unknown> }): ResumeOutcome {
  if (result.status !== 200) return { kind: "http_error", status: result.status };
  const body = result.body ?? {};
  switch (body.status) {
    case "dispatched":
    case "dispatched_pending_validation":
    case "already_applied":
      return { kind: "accepted" };
    case "waiting_admission":
      return { kind: "waiting_admission" };
    case "admission_unknown":
      return { kind: "admission_unknown" };
    case "credential_invalid":
      return { kind: "credential_invalid" };
    case "permission_conflict":
      return { kind: "permission_conflict" };
    case "round_terminal":
      return { kind: "round_terminal" };
    case "interrupted":
      return { kind: "interrupted" };
    default:
      return { kind: "http_error", status: result.status };
  }
}

/** U-1 历史触顶自动分页：距顶 gap 小于该阈值即触发（px）。 */
const LOAD_TOP_GAP_PX = 80;

// D7：账号运行期内跨页保留草稿（模块级内存，不落盘）；退出/切账号才清。
const draftMemory = new Map<string, { parts: ContentPart[]; attachments: AttachmentView[] }>();

/** 测试隔离用：清空运行期草稿内存（生产不调用）。 */
export function resetDraftMemory(): void {
  draftMemory.clear();
}

export function Chat({ chat }: { chat: UseActiveChatApi }) {
  const { message } = App.useApp();
  const queryClient = useQueryClient();
  const location = useLocation();
  const navigate = useNavigate();
  // 子 Agent 团队详情/附属订阅随当前焦点会话同步（数据写入子 Agent 状态，供右栏与卡片行消费）
  useSubAgentSync(chat);
  const [parts, setParts] = useState<ContentPart[]>(() => {
    const acc = authStore.get()?.accountId ?? null;
    return (acc !== null ? draftMemory.get(`account:${acc}`)?.parts : undefined)
      ?? [{ type: "text", text: "" }];
  });
  const partsRef = useRef(parts);
  partsRef.current = parts;
  const attachmentsRef = useRef<AttachmentView[]>([]);
  const [resetKey, setResetKey] = useState(0);
  const value = contentText(parts);
  const setValue = (text: string): void => { setParts([{ type: "text", text }]); setResetKey((key) => key + 1); };
  const [references, setReferences] = useState<CapabilityReference[]>([]);
  const [commands, setCommands] = useState<SlashCommand[]>([]);
  const [historyRefs, setHistoryRefs] = useState<CapabilityReference[]>([]);
  const [referencesState, setReferencesState] = useState<"loading" | "error" | "ready">("loading");
  const [monitorOpen, setMonitorOpen] = useState(true);
  const [spaceId, setSpaceId] = useState<string | null>(null);
  const [modelId, setModelId] = useState<string | null>(null);
  const [draftModel, setDraftModel] = useState<string | null>(null);
  const [switchingModel, setSwitchingModel] = useState(false);
  const [modelManageOpen, setModelManageOpen] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  // 同步镜像：首批消息落地与 hasMore 置位可能同批提交，触顶探测必须读 ref 才能看到新值。
  const hasMoreRef = useRef(false);
  const transportRef = useRef<typeof chat.transport>("connected");
  const [loadingEarlier, setLoadingEarlier] = useState(false);
  const [historyModelId, setHistoryModelId] = useState<string | null>(null);
  const [snapshotTitle, setSnapshotTitle] = useState<string | null>(null);
  const [branchOrigin, setBranchOrigin] = useState<BranchOriginView | null>(null);
  const [branchingKey, setBranchingKey] = useState<string | null>(null);
  const [renamingSession, setRenamingSession] = useState(false);
  const [draftContextModel, setDraftContextModel] = useState<string | null>(null);
  /** 当前权限档（发送框选择器；新建会话缺省 accept_edits，会话内以快照回显为准）。 */
  const [permissionMode, setPermissionMode] = useState<PermissionMode | null>("accept_edits");
  /** 编辑模式目标（重新编辑进入；message_id＝截断目标；attachmentIds＝原消息附件）。 */
  const [editTarget, setEditTarget] = useState<{
    messageId: string; text: string; parts: ContentPart[]; attachmentIds: string[];
  } | null>(null);
  /** 进入编辑前的选中附件（取消编辑时恢复）。 */
  const preEditAttachmentsRef = useRef<AttachmentView[] | null>(null);
  const prevOwnerKeyRef = useRef<string | null>(null);
  /** 最近一次应用路由草稿上下文（draftText 等）的 location.key。 */
  const routeDraftAppliedRef = useRef<string | null>(null);
  const prevAccountRef = useRef<string | null | undefined>(undefined);
  /** 编辑重发受理中（横幅「正在恢复编辑」立即可见；请求期间不乐观截断）。 */
  const [editBusy, setEditBusy] = useState(false);
  const [admissionRetries, setAdmissionRetries] = useState<Record<string, AdmissionRetry>>({});
  const [retryingAdmission, setRetryingAdmission] = useState<ReadonlySet<string>>(new Set());
  const [submittedByReply, setSubmittedByReply] = useState<Record<string, string[]>>({});
  /** 焦点代际：切会话递增；await 后的写入/提示/刷新必须仍属同代际。 */
  const focusEpochRef = useRef(0);
  const [attachments, setAttachments] = useState<AttachmentView[]>(() => {
    const acc = authStore.get()?.accountId ?? null;
    return (acc !== null ? draftMemory.get(`account:${acc}`)?.attachments : undefined) ?? [];
  });
  attachmentsRef.current = attachments;
  // —— U-1 历史触顶自动分页：滚动容器引用／在途守卫／锚定基准（前插后视口不跳） ——
  const listRef = useRef<HTMLDivElement | null>(null);
  const chatListRef = useRef<BubbleListRef | null>(null);
  const loadingEarlierRef = useRef(false);
  const anchorRef = useRef<{ scrollTop: number; height: number } | null>(null);
  const probedSessionRef = useRef<string | null>(null);

  const modelsQuery = useModelCatalog();
  const preferencesQuery = useModelPreferences();
  const spacesQuery = useWorkspaces();
  const folderQueries = useWorkspaceFolderQueries(spacesQuery.data ?? []);
  const orgQuery = useOrgMe();
  const lastModelQuery = useLastModel();
  const lastPermissionModeQuery = useLastPermissionMode();

  // 编辑锁（编辑流在途或快照 active_edit 恢复中）：禁发送/删除/再编辑并显示恢复态横幅（§9.1）。
  // unknown 只显示「正在核对」，不自动重发，收口由 hook 周期重读 snapshot（T15 P2-4）。
  const editLockStatus = chat.editRecovery?.status ?? null;
  const editLocked = editBusy || chat.editRecovery !== null;
  const editLockLabel = editLockStatus === "unknown" ? "正在核对" : "正在恢复编辑";

  const org = orgQuery.data?.body as { organization?: { id?: string } | null; allowed_model_ids?: string[] | null } | undefined;
  const spaces = useMemo<ComposerSpace[]>(() => (spacesQuery.data ?? []).map((space) => ({
    id: space.id, name: space.name, owner_type: space.owner_type, owner_id: space.owner_id,
    allowed_model_ids: space.owner_type === "organization"
      && space.owner_id === org?.organization?.id ? org?.allowed_model_ids : undefined,
  })), [spacesQuery.data, org]);
  // 工作空间选择器只列自定义空间（kind=normal）；按会话默认空间（kind=default）不出现在列表中
  const pickerSpaces = useMemo<PickerSpace[]>(() => (spacesQuery.data ?? []).flatMap((space, index) => {
    if (space.kind !== "normal") return [];
    const query = folderQueries[index];
    const folders = query?.data ?? [];
    const primary = folders.find((folder) => folder.is_primary) ?? folders[0];
    return [{
      id: space.id,
      name: space.name,
      icon: space.icon,
      color: space.color,
      updated_at: space.updated_at,
      folderPath: primary?.real_path ?? null,
      folderAvailable: query?.isPending || query?.isError
        ? null
        : primary ? primary.available : true,
    }];
  }), [spacesQuery.data, folderQueries]);

  const sidebarSession = useSidebarSessions().data;
  const sessionId = chat.activeSession?.session_id ?? null;
  const agentId = chat.activeSession?.agent_id ?? null;
  const currentSessionSpaceId = sidebarSession?.status === 200
    ? sidebarSession.spaces.find((space) => space.sessions.some((session) => session.session_id === sessionId))?.space_id
    : undefined;
  const effectiveSpaceId = sessionId === null ? spaceId : currentSessionSpaceId ?? spaceId;
  const selectedSpace = spaces.find((space) => space.id === effectiveSpaceId);
  // 顶栏工作空间图标（2026-12-01 整改轮）：取选择器的完整空间元数据（含 icon/color）
  const headerSpace = pickerSpaces.find((space) => space.id === effectiveSpaceId) ?? null;
  const currentSession = sidebarSession?.status === 200
    ? [...sidebarSession.by_session, ...sidebarSession.spaces.flatMap((space) => space.sessions)]
      .find((session) => session.session_id === sessionId)
    : undefined;
  const displayTitle = sessionId === null
    ? "新会话"
    : currentSession?.name || snapshotTitle || "未命名会话";
  // 重连后重读侧栏，收敛标题与其他列表投影。
  useEffect(() => {
    const previous = transportRef.current;
    transportRef.current = chat.transport;
    if (previous !== "connected" && chat.transport === "connected") {
      invalidateSidebar(queryClient);
    }
  }, [chat.transport, queryClient]);
  // 快照标题领先侧栏种子时按读路径兜底重读（阶段 5 实时标题由状态推送承担）。
  useEffect(() => {
    if (sessionId === null || snapshotTitle === null) return;
    if (currentSession?.name === snapshotTitle) return;
    invalidateSidebar(queryClient);
  }, [sessionId, snapshotTitle, currentSession?.name, queryClient]);
  const catalogUnavailable = modelsQuery.isError || modelsQuery.data?.overlay_available === false;
  const visibleModels = useMemo(
    () => catalogUnavailable ? [] : applySpaceModelPolicy(modelsQuery.data?.models ?? [], selectedSpace),
    [modelsQuery.data, selectedSpace, catalogUnavailable],
  );
  const hiddenModelIds = useMemo(
    () => hiddenModelIdsOf(preferencesQuery.data?.overrides),
    [preferencesQuery.data],
  );
  const chooserModels = useMemo(
    () => visibleModels.filter((model) => !hiddenModelIds.has(model.model_id)),
    [visibleModels, hiddenModelIds],
  );

  // 草稿上下文（工作空间入口经 router state 带入 space/model；§6.2 草稿直达）
  useEffect(() => {
    if (sessionId !== null) return;
    const draft = (location.state ?? {}) as DraftContext;
    setSpaceId(typeof draft.spaceId === "string" ? draft.spaceId : null);
    setDraftContextModel(typeof draft.modelId === "string" ? draft.modelId : null);
    routeDraftAppliedRef.current = location.key;
    setValue(typeof draft.draftText === "string" ? draft.draftText : "");
    setEditTarget(null);
  }, [location.key, sessionId]);

  useEffect(() => {
    if (modelsQuery.data === undefined || lastModelQuery.data === undefined) return;
    if (sessionId !== null) {
      // 会话内模型跟随快照/侧栏权威值
      setModelId((current) => historyModelId ?? currentSession?.model ?? current);
      return;
    }
    setModelId(resolveComposerModel(chooserModels, draftContextModel ?? draftModel ?? lastModelQuery.data, selectedSpace));
  }, [modelsQuery.data, lastModelQuery.data, chooserModels, selectedSpace, sessionId, historyModelId, draftModel, draftContextModel, currentSession?.model]);

  // 新会话权限档：沿用上次选择（settings last_permission_mode），缺省自动审批（§8.4 档位登记）
  useEffect(() => {
    if (sessionId !== null) return;
    setPermissionMode(isPermissionMode(lastPermissionModeQuery.data) ? lastPermissionModeQuery.data : "accept_edits");
  }, [sessionId, lastPermissionModeQuery.data]);

  // 快照元数据探测（会话模型回填/分页提示）；editing 恢复态由 useActiveChat 统一重读收口（P2-4）
  useEffect(() => {
    if (sessionId === null) {
      setHistoryModelId(null);
      setSnapshotTitle(null);
      setBranchOrigin(null);
      hasMoreRef.current = false;
      setHasMore(false);
      return;
    }
    let cancelled = false;
    setSnapshotTitle(null);
    setBranchOrigin(null);
    hasMoreRef.current = true;
    setHasMore(true);
    if (window.uwork === undefined) return;
    void window.uwork.chat.snapshot(sessionId).then((result) => {
      if (cancelled || result.status !== 200) return;
      const page = fromHistory(result.body as SafeHistorySnapshot);
      if (cancelled) return;
      if (page.modelId !== null) setHistoryModelId(page.modelId);
      const snapshotBody = result.body as SafeHistorySnapshot;
      const title = snapshotBody.title;
      if (typeof title === "string" && title !== "") setSnapshotTitle(title);
      setBranchOrigin(branchOriginOf(snapshotBody.branch_origin));
      const mode = snapshotBody.permission_mode;
      setPermissionMode(isPermissionMode(mode) ? mode : null);
    });
    return () => { cancelled = true; };
  }, [sessionId]);

  // 附件 owner（Task 9 桥）：owner 跟随草稿/会话
  const activeOwner = chat.activeOwner;
  useEffect(() => {
    if (activeOwner === null || window.uwork === undefined) return;
    void window.uwork.attachments?.setOwner?.({ owner_type: activeOwner.owner_type, owner_id: activeOwner.owner_id });
  }, [activeOwner]);
  // 选中附件：登记成功即加入（广播带本次登记结果，覆盖按钮与限定区 drop/paste 两条入口）
  useEffect(() => {
    const bridge = window.uwork?.attachments;
    if (bridge === undefined) return undefined;
    return bridge.onChanged?.((payload) => {
      const registered = payload?.attachments;
      if (Array.isArray(registered) && registered.length > 0) {
        setAttachments((prev) => mergeAttachments(prev, registered));
      }
    }) ?? (() => {});
  }, []);

  // owner 级内存草稿（US-CLI-98）：切换保存/恢复，账号退出清空；不落盘。
  const accountId = useAuthStore((session) => session?.accountId ?? null);
  const ownerKey = activeOwner === null || accountId === null ? null : `${accountId}:${activeOwner.owner_type}:${activeOwner.owner_id}`;
  useEffect(() => {
    if (accountId === null) { draftMemory.clear(); prevOwnerKeyRef.current = null; return; }
    if (prevAccountRef.current !== undefined && prevAccountRef.current !== accountId) draftMemory.clear();
    prevAccountRef.current = accountId;
    const previous = prevOwnerKeyRef.current;
    if (previous !== null && previous !== ownerKey) {
      draftMemory.set(previous, { parts, attachments });
    }
    prevOwnerKeyRef.current = ownerKey;
    if (ownerKey === null) return;
    const routeDraft = (location.state ?? {}) as DraftContext;
    const routeDraftText = routeDraftAppliedRef.current === location.key
      && typeof routeDraft.draftText === "string"
      ? routeDraft.draftText
      : null;
    if (routeDraftText !== null) {
      // 路由带入的预填引导语（如「在会话中创建」）优先于草稿记忆，挂载时不被空草稿覆盖
      setParts([{ type: "text", text: routeDraftText }]);
      setAttachments([]);
      setResetKey((key) => key + 1);
      return;
    }
    const accountSlot = accountId === null ? undefined : draftMemory.get(`account:${accountId}`);
    const saved = draftMemory.get(ownerKey)
      ?? (activeOwner?.owner_type === "draft" ? accountSlot : undefined);
    setParts(saved?.parts ?? [{ type: "text", text: "" }]);
    setAttachments(saved?.attachments ?? []);
    setResetKey((key) => key + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerKey, accountId]);
  // D7：卸载（跨页导航）时保存当前 owner 草稿，回页恢复。
  useEffect(() => () => {
    const snapshot = { parts: partsRef.current, attachments: attachmentsRef.current };
    if (prevOwnerKeyRef.current !== null) draftMemory.set(prevOwnerKeyRef.current, snapshot);
    if (prevAccountRef.current !== null && prevAccountRef.current !== undefined) {
      draftMemory.set(`account:${prevAccountRef.current}`, snapshot);
    }
  }, []);
  // 能力引用目录（只读；不触发启停）：owner/空间变化重读，失败可重试。
  const loadReferences = useCallback(() => {
    if (activeOwner === null) return;
    setReferencesState("loading");
    const face = window.uwork?.capabilities;
    if (face?.references === undefined) { setReferencesState("error"); return; }
    void face.references({
      owner_type: activeOwner.owner_type, owner_id: activeOwner.owner_id,
      ...(effectiveSpaceId !== null ? { space_id: effectiveSpaceId } : {}),
    }).then((result) => {
      if (result.status !== 200 || !Array.isArray(result.body.capabilities)) { setReferencesState("error"); return; }
      setReferences(result.body.capabilities);
      setCommands(Array.isArray(result.body.commands) ? result.body.commands : []);
      setReferencesState("ready");
    }).catch(() => { setReferencesState("error"); });
  }, [activeOwner, effectiveSpaceId]);
  useEffect(() => { loadReferences(); }, [loadReferences]);

  // —— 最新可见轮派生（轮询/停止/权限卡数据源）——
  const messages = chat.messages;
  const userAnchors = useMemo(() => userAnchorEntriesOf(messages), [messages]);
  const latestAssistant = useMemo(
    () => [...messages].reverse().find((info) => info.message.role === "assistant"),
    [messages],
  );
  const latestLifecycle = latestAssistant?.message.lifecycle ?? "completed";
  // 待处理终态提示条（2026-12-15）：最新待处理终态由发送框上方承接；关闭或切会话复位
  const pendingTerminal = useMemo(() => pendingTerminalOf(messages), [messages]);
  const [dismissedTerminalKey, setDismissedTerminalKey] = useState<string | null>(null);
  useEffect(() => { setDismissedTerminalKey(null); }, [sessionId]);
  const noticePending = pendingTerminal !== null && dismissedTerminalKey !== pendingTerminal.key
    ? pendingTerminal
    : null;
  const visibleReplyId = latestAssistant?.message.reply_id ?? null;
  const roundRunning = ACTIVE_RUN_STATES.has(latestLifecycle);
  const awaitingPermission = latestLifecycle === "awaiting_permission";
  const waitingAdmission = latestLifecycle === "waiting_admission";
  // 发送即时反馈（2026-12-01 整改轮）：草稿占位（lifecycle=draft）纳入 composer 状态派生，
  // 发送即显「正在生成回复」——此前空窗由内核 dispatch_started 被计费门控造成（T1 已修根因）
  const generating = roundRunning || latestLifecycle === "draft";  // 顶栏运行状态动画图标（2026-12-01 整改轮）：空闲不渲染；颜色/动效走 token（chat.css）
  const statusIcon = awaitingPermission
    ? { tone: "warning", label: "等待工具确认", icon: <ClockCircleOutlined /> }
    : waitingAdmission
      ? { tone: "muted", label: "等待可用名额", icon: <HourglassOutlined /> }
      : generating
        ? { tone: "running", label: "运行中", icon: <LoadingOutlined /> }
        : null;
  // 轮次轮询（§12.2）：轮读仅用于净执行时长与结束时间回填。
  // 终态后若结束时间仍缺也要拉：轮询与 footer 的时间窗口必须重叠（W7）——
  // 内核 REPLY_END 先于封账，收口那一刻若还没拿到 terminal_at，只能靠继续读补齐。
  const needTerminalTime = isTerminalLifecycle(latestLifecycle)
    && latestLifecycle !== "admission_rejected"
    && (chat.monitors.find((item) => item.reply_id === visibleReplyId)?.terminal_at ?? null) === null;
  const pollEnabled = sessionId !== null && visibleReplyId !== null
    && (roundRunning || needTerminalTime);

  // 净执行时长单一来源＝轮记录（chat.monitors，§8.17.1）：轮读摘要归并回同一 store。
  const applyRoundSummary = (summary: RoundSummary): void => {
    chat.mergeMonitor({
      session_id: sessionId ?? "",
      reply_id: summary.reply_id,
      local_version: summary.local_version ?? 0,
      run_state: summary.run_state
        || summary.execution_state
        || (summary.status === "closed" ? "terminal" : "running"),
      finished_reason: summary.finished_reason ?? "",
      stop_reason: summary.stop_reason ?? null,
      worked_ms: summary.worked_ms ?? 0,
      segment_started_at: summary.segment_started_at ?? null,
      terminal_at: summary.terminal_at ?? null,
      monitor: summary.monitor ?? null,
    });
  };
  useRoundPolling({
    sessionId,
    replyId: visibleReplyId,
    enabled: pollEnabled,
    onSummary: applyRoundSummary,
  });

  // 当前可见轮已提交的请求 ID 集合（B 修：「已派发」按请求派生，不依赖 lifecycle 变化复位）
  const submittedRequestIds = useMemo(
    () => new Set(visibleReplyId === null ? [] : submittedByReply[visibleReplyId] ?? []),
    [submittedByReply, visibleReplyId],
  );

  // 待决权限卡（2026-12-01 三轮反馈）：渲染在发送框上方；已提交（resume 已受理）的请求立即隐藏。
  // 轮已终态则卡必然失效（pending/submitting 块为滞留投影，收口证据缺失也不得再等）——
  // 四轮反馈：不依赖结果事件送达，终态即隐藏（真机实测轮完成后卡滞留「决定已派发」）
  const visibleMainPermissions = useMemo(() => {
    const assistant = latestAssistant?.message;
    if (assistant === undefined || visibleReplyId === null || assistant.reply_id !== visibleReplyId) {
      return [];
    }
    if (isTerminalLifecycle(assistant.lifecycle)) return [];
    return assistant.blocks.filter((block): block is PermissionBlock => (
      block.type === "permission"
      && (block.state === "pending" || block.state === "submitting" || block.state === "denied")
      && !submittedRequestIds.has(block.permission_request_id)
    ));
  }, [latestAssistant, visibleReplyId, submittedRequestIds]);

  // 子 Agent 权限卡：独立待决集合（不写入 Leader 消息过程区）；决定经 worker 身份回投、清除事件移卡。
  // 已提交键与准入重试键按完整卡片身份区分（worker session/agent + reply + permission_request_id）。
  const [submittedSubagentPermissions, setSubmittedSubagentPermissions] = useState<ReadonlySet<string>>(new Set());
  const visibleSubagentPermissionEntries = useMemo<PermissionCardEntry[]>(() => chat.subagentHitl.permissions
    .filter((entry) => {
      const block = entry.block;
      const active = block.state === "pending" || block.state === "submitting" || block.state === "denied";
      if (!active) return false;
      const key = permissionTargetKey(permissionTargetOf({ replyId: entry.reply_id, block }));
      return !submittedSubagentPermissions.has(key);
    })
    .map((entry) => ({ replyId: entry.reply_id, block: entry.block })),
  [chat.subagentHitl.permissions, submittedSubagentPermissions]);
  const visiblePermissionEntries = useMemo<PermissionCardEntry[]>(() => [
    ...(visibleReplyId === null
      ? []
      : visibleMainPermissions.map((block) => ({ replyId: visibleReplyId, block }))),
    ...visibleSubagentPermissionEntries,
  ], [visibleMainPermissions, visibleSubagentPermissionEntries, visibleReplyId]);
  const hasMainPermissionCards = visibleMainPermissions.length > 0;
  const waitingAdmissionKeys = useMemo<ReadonlySet<string>>(() => new Set(
    Object.entries(admissionRetries)
      .filter(([, entry]) => entry.target.worker !== undefined)
      .map(([key]) => key),
  ), [admissionRetries]);
  const mainAdmissionKeys = useMemo(() => {
    if (visibleReplyId === null) return [];
    return Object.entries(admissionRetries)
      .filter(([, entry]) => entry.target.worker === undefined && entry.target.replyId === visibleReplyId)
      .map(([key]) => key);
  }, [admissionRetries, visibleReplyId]);

  const [askSubmitting, setAskSubmitting] = useState(false);
  const [submittedAskByReply, setSubmittedAskByReply] = useState<Record<string, string[]>>({});
  const [submittedSubagentAsks, setSubmittedSubagentAsks] = useState<ReadonlySet<string>>(new Set());
  const [subagentAskSubmitting, setSubagentAskSubmitting] = useState<Record<string, boolean>>({});

  // 待答问答卡（2026-12-01 五轮反馈）：占据发送框位置（同权限卡形制；设计 §10.5/§17）。
  // answered 凭官方结果收口入执行链；已投递受理的调用不再出卡；轮终态后卡失效。
  const visibleAsks = useMemo(() => {
    const assistant = latestAssistant?.message;
    if (assistant === undefined || visibleReplyId === null || assistant.reply_id !== visibleReplyId) {
      return [];
    }
    if (isTerminalLifecycle(assistant.lifecycle)) return [];
    const submitted = new Set(
      visibleReplyId === null ? [] : submittedAskByReply[visibleReplyId] ?? [],
    );
    return assistant.blocks.filter((block): block is AskBlock => (
      block.type === "ask" && block.state === "pending"
      && !submitted.has(block.tool_call_id)
    ));
  }, [latestAssistant, submittedAskByReply, visibleReplyId]);

  // 子 Agent 问答卡：按 worker 会话 + reply 分组（同组一次一题整包提交，跨组不混投）
  interface SubAgentAskGroup {
    key: string;
    source: SubAgentSource;
    replyId: string;
    asks: AskBlock[];
  }
  const subagentAskGroups = useMemo(() => {
    const groups: SubAgentAskGroup[] = [];
    for (const entry of chat.subagentHitl.asks) {
      const block = entry.block;
      if (block.state !== "pending") continue;
      if (submittedSubagentAsks.has(`${entry.reply_id}:${block.tool_call_id}`)) continue;
      const source = block.source_subagent;
      if (source === undefined) continue;
      const key = `${source.session_id}:${entry.reply_id}`;
      let group = groups.find((item) => item.key === key);
      if (group === undefined) {
        group = { key, source, replyId: entry.reply_id, asks: [] };
        groups.push(group);
      }
      group.asks.push(block);
    }
    return groups;
  }, [chat.subagentHitl.asks, submittedSubagentAsks]);

  // 切会话清空子 Agent 卡片的本地提交/在途标记并递增焦点代际：在途结果不得写入新会话
  useEffect(() => {
    focusEpochRef.current += 1;
    setSubmittedSubagentPermissions(new Set());
    setSubmittedSubagentAsks(new Set());
    setSubagentAskSubmitting({});
    setAskSubmitting(false);
    setAdmissionRetries({});
    setRetryingAdmission(new Set());
  }, [sessionId]);

  /** 凭证失效的重登入口：先本地登出清态再回登录页（不做静默刷新重试链，轮换由主进程单一事务保证）。 */
  const relogin = (): void => {
    void Promise.resolve(window.uwork.auth?.logout?.()).catch(() => undefined).finally(() => {
      authStore.set(null);
      authStore.setRestoreStatus("logged_out");
      navigate("/login", { replace: true });
    });
  };

  /** 快照刷新（权限域/生命周期域的收口动作）：重读权威快照重建消息与权限卡；
   * 不重建订阅、不清空视图（幂等订阅契约，§11.17.2）。 */
  const refreshSession = async (): Promise<void> => {
    if (sessionId === null || agentId === null) return;
    await chat.refreshSnapshot();
  };

  /** resume/answer 非成功域按域分流文案与动作：认证/传输/权限/生命周期各域独立，
   * 不得把非权限域显示为「权限校验冲突」。 */
  const reportResumeFailure = (
    outcome: Exclude<ResumeOutcome, { kind: "accepted" } | { kind: "waiting_admission" }>,
    options: { conflictText: string; fallbackText: string },
  ): void => {
    switch (outcome.kind) {
      case "credential_invalid":
        message.error(
          <span>
            登录态已失效，请重新登录
            <Button size="small" type="link" className="uw-chat-relogin" onClick={relogin}>
              重新登录
            </Button>
          </span>,
        );
        return;
      case "admission_unknown":
        // 传输域：决定未下发、不占容量，保持卡可重试；不做静默自动重发
        message.warning("云端暂不可达，请稍后重试");
        return;
      case "permission_conflict":
        message.warning(options.conflictText);
        void refreshSession();
        return;
      case "round_terminal":
        message.info("本轮已结束");
        void refreshSession();
        return;
      case "interrupted":
        message.error("本轮已打断");
        return;
      default:
        message.error(options.fallbackText);
    }
  };

  /** answer 非成功域分流（主会话与子 Agent 问答共用，返回态沿用 answerOutcomeOf 分支）。 */
  const reportAnswerOutcome = (outcome: AnswerOutcome): void => {
    if (outcome.kind === "reported_failed") {
      // 已向官方回报工具失败：轮继续、LLM 自行决定是否重新提问；卡片不锁，原答可改可重提
      message.warning("答案未送达，已告知模型本次回答失败；可修改后重新提交");
      void refreshSession();
      return;
    }
    if (outcome.kind === "delivery_unknown") {
      // 无法核对官方状态（不能排除已送达）：不自动补发，卡片不锁，原答保留
      message.warning("暂时无法核对官方结果，未自动重投；可稍后重新提交");
      return;
    }
    if (outcome.kind === "waiting_admission") {
      message.warning("等待可用名额，答案未送达；请稍后重试");
      return;
    }
    if (outcome.kind === "admission_unknown") {
      message.warning("暂时无法确认准入，答案未送达；请核对后重试");
      return;
    }
    if (outcome.kind === "credential_invalid") {
      message.error(
        <span>
          登录态已失效，请重新登录
          <Button size="small" type="link" className="uw-chat-relogin" onClick={relogin}>
            重新登录
          </Button>
        </span>,
      );
      return;
    }
    if (outcome.kind === "round_terminal") {
      message.info("本轮已结束");
      void refreshSession();
      return;
    }
    if (outcome.kind === "interrupted") {
      message.error("本轮已打断");
      void refreshSession();
      return;
    }
    if (outcome.kind === "permission_conflict") {
      message.warning("问答内容已变化，请按最新问题重新作答");
      void refreshSession();
      return;
    }
    if (outcome.kind === "delivered") return;
    message.error("回答提交失败，请重试或打断本轮");
  };

  /** AskUser 按调用回投：dispatched 才临时收卡；未送达/未知保留原答与卡。 */
  const submitAnswers = async (payload: Array<{
    tool_call_id: string;
    answers: Array<{ question: string; selected: string[]; other: string | null }>;
  }>): Promise<void> => {
    if (sessionId === null || agentId === null || visibleReplyId === null || askSubmitting) return;
    const epoch = focusEpochRef.current;
    const replyId = visibleReplyId;
    setAskSubmitting(true);
    let outcome: AnswerOutcome;
    try {
      outcome = answerOutcomeOf(await chat.answer({
        session_id: sessionId, agent_id: agentId, reply_id: replyId, results: payload,
      }));
    } catch {
      outcome = { kind: "http_error", status: 0 };
    }
    if (focusEpochRef.current !== epoch) return;
    setAskSubmitting(false);
    if (outcome.kind === "delivered") {
      setSubmittedAskByReply((prev) => ({
        ...prev,
        [replyId]: [...new Set([...(prev[replyId] ?? []), ...payload.map((item) => item.tool_call_id)])],
      }));
      void refreshSession(); // already_applied 的结果从权威快照落回执
      return;
    }
    reportAnswerOutcome(outcome);
  };

  /** 子 Agent 问答按 worker 身份原子回投（一次一题、整包提交）；清除事件到达前由提交标记隐藏。 */
  const submitSubagentAnswers = async (group: SubAgentAskGroup, payload: Array<{
    tool_call_id: string;
    answers: Array<{ question: string; selected: string[]; other: string | null }>;
  }>): Promise<void> => {
    if (group.source.session_id === "" || group.source.agent_id === "" || group.replyId === ""
        || subagentAskSubmitting[group.key] === true) return;
    const epoch = focusEpochRef.current;
    setSubagentAskSubmitting((prev) => ({ ...prev, [group.key]: true }));
    let outcome: AnswerOutcome;
    try {
      outcome = answerOutcomeOf(await chat.answer({
        session_id: group.source.session_id,
        agent_id: group.source.agent_id,
        reply_id: group.replyId,
        results: payload,
      }));
    } catch {
      outcome = { kind: "http_error", status: 0 };
    }
    if (focusEpochRef.current !== epoch) return;
    setSubagentAskSubmitting((prev) => {
      const next = { ...prev };
      delete next[group.key];
      return next;
    });
    if (outcome.kind === "delivered") {
      setSubmittedSubagentAsks((prev) => new Set([
        ...prev,
        ...payload.map((item) => `${group.replyId}:${item.tool_call_id}`),
      ]));
      void refreshSession();
      return;
    }
    reportAnswerOutcome(outcome);
  };

  // 终态/会话切换收口：清准入重试与主会话已提交集合（B 修；卸载随组件状态消亡）
  useEffect(() => {
    if (sessionId === null || isTerminalLifecycle(latestLifecycle)) {
      setAdmissionRetries({});
      setRetryingAdmission(new Set());
      setSubmittedByReply({});
      setSubmittedAskByReply({});
    }
    invalidateSidebar(queryClient);
  }, [latestLifecycle, sessionId, queryClient]);

  const rememberModel = (nextModelId: string) => {
    setModelId(nextModelId);
    if (sessionId === null) setDraftModel(nextModelId);
    void window.uwork.settings.setLastModel?.(nextModelId);
  };

  const changeModel = async (nextModelId: string) => {
    if (switchingModel || nextModelId === modelId) return;
    setSwitchingModel(true);
    try {
      if (sessionId === null) {
        rememberModel(nextModelId);
        return;
      }
      // 只传 {model_id}；凭据配置留在内核（§4 chat:setModel）
      const result = await window.uwork.chat.setModel({ sessionId, model_id: nextModelId });
      const presentation = modelSwitchPresentation(result);
      if (presentation.kind === "success") {
        // effective.model 是上游模型名；自定义模型的本地身份始终保留 byok: 前缀，
        // 否则下一轮发送校验无法在自定义目录中找到当前模型。
        rememberModel(nextModelId);
        return;
      }
      if (presentation.kind === "conflict") message.warning(presentation.message);
      else message.error(presentation.message);
    } finally {
      setSwitchingModel(false);
    }
  };

  const rememberPermissionMode = (next: PermissionMode) => {
    setPermissionMode(next);
    void window.uwork.settings.setLastPermissionMode?.(next);
  };

  const changePermissionMode = async (next: PermissionMode) => {
    if (next === permissionMode) return;
    if (sessionId === null) {
      rememberPermissionMode(next); // 新会话：随首发送出，无请求
      return;
    }
    const result = await window.uwork.chat.setPermissionMode({ sessionId, permission_mode: next });
    if (result.status === 200) {
      const applied = (result.body as { permission_mode?: unknown }).permission_mode;
      rememberPermissionMode(isPermissionMode(applied) ? applied : next);
      return;
    }
    const detail = (result.body as { detail?: { message?: unknown } }).detail;
    const text = typeof detail?.message === "string" ? detail.message : "权限模式切换失败，请重试";
    if (result.status === 409) message.warning(text);
    else message.error(text);
  };

  /** 本条消息的能力引用展示快照：当前目录优先，历史/编辑载入的快照兜底。 */
  const referencesFor = (sentParts: ContentPart[]): CapabilityReference[] => {
    const wanted = new Set(sentParts.flatMap((part) => (part.type === "capability" ? [part.capability_id] : [])));
    const byId = new Map<string, CapabilityReference>();
    for (const ref of [...historyRefs, ...references]) {
      if (wanted.has(ref.capability_id)) byId.set(ref.capability_id, ref);
    }
    return [...byId.values()];
  };

  const send = (_text: string) => {
    const sentParts = trimContentParts(parts);
    const trimmed = contentText(sentParts);
    if (trimmed === "" || chat.isRequesting || roundRunning || editLocked) return;
    if (modelsQuery.isPending) {
      message.warning("模型加载中，请稍候");
      return;
    }
    if (catalogUnavailable) {
      message.warning("模型目录暂不可达，请检查网络后重试");
      return;
    }
    if (modelId === null || !visibleModels.some((model) => model.model_id === modelId && model.is_available)) {
      message.error("暂无可用模型，暂时无法发送");
      return;
    }
    setEditTarget(null);
    const sentAttachments = attachments;
    const cmid = chat.send({
      text: trimmed,
      content_parts: sentParts,
      capabilityReferences: referencesFor(sentParts),
      modelId,
      attachmentIds: sentAttachments.map((attachment) => attachment.attachment_id),
      ...(sentAttachments.length > 0 ? { attachments: sentAttachments } : {}),
      ...(effectiveSpaceId !== null ? { spaceId: effectiveSpaceId } : {}),
      // 权限档随新会话首发送出（内核仅对新会话落档；既有会话经选择器显式切换）
      ...(sessionId === null && permissionMode !== null
        ? { permission_mode: permissionMode } : {}),
    });
    if (cmid === "") return;
    // 发送即清空（含附件）：不等受理回执，失败不保留草稿；失败原因与「重试 / 编辑后重发」
    // 由发送框上方提示条承接（2026-12-24 裁定，取代「受理即清 / 失败释放」双机制）。
    if (ownerKey !== null) draftMemory.delete(ownerKey);
    if (accountId !== null && activeOwner?.owner_type === "draft") {
      draftMemory.delete(`account:${accountId}`);
    }
    setParts([{ type: "text", text: "" }]);
    setAttachments([]);
    setResetKey((key) => key + 1);
  };

  /** 从完成助手回复创建分支任务：成功切到新任务并刷新侧栏；失败保持当前视图并提示。 */
  const branchFromReply = (item: ChatItem) => {
    if (sessionId === null || branchingKey !== null) return;
    const branchRequestId = crypto.randomUUID();
    setBranchingKey(item.key);
    void window.uwork.chat.branch({ sessionId, messageId: item.message_id, branchRequestId })
      .then((result) => {
        if (result.status === 200) {
          const body = result.body as { session_id?: unknown; agent_id?: unknown };
          const newSessionId = typeof body.session_id === "string" ? body.session_id : "";
          const newAgentId = typeof body.agent_id === "string" && body.agent_id !== ""
            ? body.agent_id
            : agentId ?? "";
          if (newSessionId === "") {
            message.error("创建分支任务失败，请重试");
            return;
          }
          message.success("已创建分支任务");
          invalidateSidebar(queryClient);
          navigate(`/chat/${encodeURIComponent(newSessionId)}/${encodeURIComponent(newAgentId)}`);
          return;
        }
        if (result.status === 503) {
          message.error("创建分支任务失败，请重试");
          return;
        }
        message.error(errorMessage(result));
      })
      .catch(() => { message.error("创建分支任务失败，请重试"); })
      .finally(() => { setBranchingKey(null); });
  };

  /** 失败轮「重试」：新幂等键重发原用户消息（文本/内容片段/附件/模型/空间一致）。 */
  const retryFailedTurn = (item: ChatItem) => {    if (chat.isRequesting || roundRunning || editLocked) return;
    const sourceAttachments = item.blocks.flatMap((block) => (
      block.type === "attachment"
        ? [{
            attachment_id: block.attachment_id, name: block.name,
            size: block.size, mime: block.mime, status: block.status,
          }]
        : []
    ));
    const fallback = () => {
      const text = item.blocks.filter((block) => block.type === "text")
        .map((block) => (block.type === "text" ? block.markdown : "")).join("\n");
      const sentParts = item.content_parts;
      const retryModel = modelId ?? currentSession?.model ?? "";
      if (retryModel === "") {
        message.error("暂无可用模型，暂时无法重试");
        return;
      }
      chat.send({
        text: text !== "" ? text : (sentParts === undefined ? "" : contentText(sentParts)),
        ...(sentParts !== undefined ? { content_parts: sentParts } : {}),
        capabilityReferences: referencesFor(sentParts ?? []),
        modelId: retryModel,
        attachmentIds: sourceAttachments.map((attachment) => attachment.attachment_id),
        ...(sourceAttachments.length > 0 ? { attachments: sourceAttachments } : {}),
        ...(effectiveSpaceId !== null ? { spaceId: effectiveSpaceId } : {}),
        ...(sessionId === null && permissionMode !== null
        ? { permission_mode: permissionMode } : {}),
      });
    };
    const cmid = item.client_message_id;
    if (cmid === undefined) {
      fallback();
      return;
    }
    void window.uwork.chat.getDispatch(cmid).then((result) => {
      if (result.status !== 200) {
        fallback();
        return;
      }
      const raw = (result.body as { payload_json?: unknown }).payload_json;
      if (typeof raw !== "string") {
        fallback();
        return;
      }
      try {
        const payload = JSON.parse(raw) as Record<string, unknown>;
        const model = typeof payload.model_id === "string" ? payload.model_id : "";
        if (model === "") {
          fallback();
          return;
        }
        const parts = Array.isArray(payload.content_parts)
          ? payload.content_parts as ContentPart[] : undefined;
        const attachmentIds = Array.isArray(payload.attachment_ids)
          ? payload.attachment_ids.filter((id): id is string => typeof id === "string") : [];
        chat.send({
          text: typeof payload.text === "string" ? payload.text : "",
          ...(parts !== undefined ? { content_parts: parts } : {}),
          capabilityReferences: referencesFor(parts ?? []),
          modelId: model,
          attachmentIds,
          ...(sourceAttachments.length > 0 ? { attachments: sourceAttachments } : {}),
          ...(typeof payload.space_id === "string" ? { spaceId: payload.space_id } : {}),
          ...(typeof payload.permission_mode === "string"
            ? { permission_mode: payload.permission_mode as PermissionMode } : {}),
        });
      } catch {
        fallback();
      }
    }).catch(() => fallback());
  };

  /** unknown 发送「核对」（§11.17.8）：确认受理切会话收口；确认失败落孤儿码后露出重试/编辑。 */
  const reconcileFailedSend = (item: ChatItem) => {
    const cmid = item.client_message_id;
    if (cmid === undefined) return;
    void chat.reconcileUnknown(cmid).then((result) => {
      if (result.outcome === "unknown") {
        message.warning("暂时仍无法确认发送结果，请稍后再核对");
        return;
      }
      if (result.outcome === "error") {
        message.error("核对暂不可用，请稍后重试");
        return;
      }
      invalidateSidebar(queryClient);
    });
  };

  /** 准入 unknown「重新核对」（§11.17.8）：只重查云端轮状态并刷新权威快照，不重发决定。 */
  const recheckAdmission = (item: ChatItem) => {
    const replyId = item.reply_id;
    if (sessionId === null || replyId === undefined) {
      message.warning("暂无法定位本轮，请刷新后重试");
      return;
    }
    void window.uwork.chat.getRound(sessionId, replyId).then((result) => {
      if (result.status === 200) {
        const body = (typeof result.body === "object" && result.body !== null
          ? result.body : {}) as Record<string, unknown>;
        const summary = normalizeRoundSummary(replyId, body);
        if (summary !== null) applyRoundSummary(summary);
      } else {
        message.warning("暂时无法确认准入状态，请稍后重试");
      }
      void chat.refreshSnapshot(); // 真实状态以权威快照收口；不重发决定、不自动重试
    }).catch(() => {
      message.warning("暂时无法确认准入状态，请稍后重试");
    });
  };

  /** 编辑截断重发确认（§9.1）：生成新发送幂等键走独立桥成员；提交即由 hook 乐观截断并补本地
   * 用户行，失败不回退、错误落在新消息。 */
  const submitEdit = () => {
    const editParts = trimContentParts(parts);
    const text = contentText(editParts);
    if (editTarget === null || sessionId === null || text === "" || editLocked || roundRunning) return;
    if (modelsQuery.isPending) {
      message.warning("模型加载中，请稍候");
      return;
    }
    if (catalogUnavailable) {
      message.warning("模型目录暂不可达，请检查网络后重试");
      return;
    }
    if (modelId === null || !visibleModels.some((model) => model.model_id === modelId && model.is_available)) {
      message.error("暂无可用模型，暂时无法发送");
      return;
    }
    const sentAttachments = attachments;
    setEditBusy(true);
    void chat.editAndResend({
      sessionId,
      targetMessageId: editTarget.messageId,
      text,
      content_parts: editParts,
      capabilityReferences: referencesFor(editParts),
      modelId,
      attachmentIds: sentAttachments.map((attachment) => attachment.attachment_id),
      ...(sentAttachments.length > 0 ? { attachments: sentAttachments } : {}),
    }).then((outcome) => {
      setEditBusy(false);
      if (outcome === "error") {
        // 失败保留编辑模式与正文/引用/附件供用户调整，不自动重发（§9.1）
        message.error("编辑截断重发失败，请重试或取消编辑");
        return;
      }
      setValue("");
      setAttachments([]);
      preEditAttachmentsRef.current = null;
      setEditTarget(null);
    });
  };

  /** 滚动触顶探测：Bubble autoScroll 为列反向滚动容器（scrollTop 负坐标），距顶 gap 按方向换算；
   * 在途守卫用 ref 同步置位，防同一批滚动事件重复发起（U-1）。 */
  const maybeLoadEarlier = () => {
    if (sessionId === null || !hasMoreRef.current || editLocked || loadingEarlierRef.current) return;
    if (chat.messages.length === 0) return;
    const scrollBox = listRef.current?.querySelector<HTMLElement>(".ant-bubble-list-scroll-box") ?? null;
    if (scrollBox === null) return;
    const { scrollHeight, clientHeight, scrollTop } = scrollBox;
    const reversed = getComputedStyle(scrollBox).flexDirection === "column-reverse";
    const topGap = reversed ? scrollHeight - clientHeight + scrollTop : scrollTop;
    if (topGap > LOAD_TOP_GAP_PX) return;
    loadingEarlierRef.current = true;
    anchorRef.current = { scrollTop, height: scrollHeight };
    setLoadingEarlier(true);
    void loadEarlier();
  };

  const loadEarlier = async () => {
    if (sessionId === null || chat.messages.length === 0) return;
    const firstOfficial = chat.messages.find((info) => (
      !info.message.message_id.startsWith("local_") && !info.message.message_id.startsWith("placeholder_")
    ));
    if (firstOfficial === undefined) {
      loadingEarlierRef.current = false;
      setLoadingEarlier(false);
      return;
    }
    try {
      const historyFace = window.uwork?.chat;
      if (historyFace === undefined) return;
      const result = await historyFace.history({ sessionId, before: firstOfficial.message.message_id });
      if (result.status !== 200) {
        message.error("更早历史加载失败，请重试");
        return;
      }
      const page = fromHistory(result.body as SafeHistorySnapshot);
      const pageRounds = (result.body as { rounds?: MonitorRound[] }).rounds;
      if (Array.isArray(pageRounds)) chat.mergeMonitors(pageRounds);
      hasMoreRef.current = page.hasMore;
      setHasMore(page.hasMore);
      if (page.messages.length > 0) {
        // 幂等前插＋同轴归一：本地乐观行（local_/placeholder_ 前缀）与官方行 ID 不同轴，
        // 同 role+client_message_id 的官方行只回填官方 message_id（不新增气泡、不换本地块——
        // 历史页不带附件登记元数据，整体替换会丢附件条），游标随之推进到官方 ID；
        // 其余更早消息按 message_id 去重前插
        chat.setMessages((prev) => {
          const optimisticIndex = new Map<string, number>();
          prev.forEach((info, index) => {
            const id = info.message.message_id;
            const cmid = info.message.client_message_id;
            if (cmid === undefined) return;
            if (!id.startsWith("local_") && !id.startsWith("placeholder_")) return;
            optimisticIndex.set(`${info.message.role}:${cmid}`, index);
          });
          const known = new Set(prev.map((info) => info.message.message_id));
          const next = [...prev];
          const fresh: typeof page.messages = [];
          for (const info of page.messages) {
            const cmid = info.message.client_message_id;
            const twin = cmid === undefined ? undefined : optimisticIndex.get(`${info.message.role}:${cmid}`);
            if (twin !== undefined) {
              const local = next[twin];
              next[twin] = {
                ...local,
                id: info.message.message_id,
                message: { ...local.message, message_id: info.message.message_id },
              };
              continue;
            }
            if (!known.has(info.message.message_id)) fresh.push(info);
          }
          return [...fresh, ...next];
        });
      } else {
        anchorRef.current = null; // 空页放弃锚定，防陈旧基准误校正
      }
    } finally {
      loadingEarlierRef.current = false;
      setLoadingEarlier(false);
    }
  };

  // 进入会话且首批消息落地后做一次触顶探测：内容不足一屏或已处顶部时自动补齐更早历史（IM 式，每会话一次）
  useEffect(() => {
    if (sessionId === null || probedSessionRef.current === sessionId) return;
    if (chat.messages.length === 0) return;
    probedSessionRef.current = sessionId;
    maybeLoadEarlier();
  }, [sessionId, chat.messages]);

  // 前插锚定校正（浏览器实测口径）：列反向容器（Bubble autoScroll）scrollTop 为距底坐标，
  // 顶部前插不改变既有内容的距底位置，视口天然稳定，无需也不得回拨（回拨会把视口拖向顶）；
  // 常规坐标容器才按 scrollHeight 差值回补 scrollTop。用户在加载窗口内已手动滚动则放弃校正。
  useEffect(() => {
    const anchor = anchorRef.current;
    if (anchor === null) return;
    anchorRef.current = null;
    const scrollBox = listRef.current?.querySelector<HTMLElement>(".ant-bubble-list-scroll-box") ?? null;
    if (scrollBox === null) return;
    if (scrollBox.scrollTop !== anchor.scrollTop) return;
    const delta = scrollBox.scrollHeight - anchor.height;
    if (delta === 0) return;
    const reversed = getComputedStyle(scrollBox).flexDirection === "column-reverse";
    if (!reversed) scrollBox.scrollTop = scrollBox.scrollTop + delta;
    else maybeLoadEarlier(); // 前插后仍在顶部则续读下一页（topGap 自增长，链式自终止）
  }, [chat.messages]);

  const markSubmitted = (replyId: string, requestIds: string[]): void => {
    if (replyId === "" || requestIds.length === 0) return;
    setSubmittedByReply((prev) => {
      const merged = new Set([...(prev[replyId] ?? []), ...requestIds]);
      return { ...prev, [replyId]: [...merged] };
    });
  };
  const markSubagentSubmitted = (keys: string[]): void => {
    if (keys.length === 0) return;
    setSubmittedSubagentPermissions((prev) => new Set([...prev, ...keys]));
  };
  const unmarkSubagentSubmitted = (keys: string[]): void => {
    if (keys.length === 0) return;
    setSubmittedSubagentPermissions((prev) => {
      const next = new Set(prev);
      for (const key of keys) next.delete(key);
      return next;
    });
  };
  /** 撤回指定请求的已提交标记：只作用于本次决定，不清空整轮已提交集合
   * （整轮清空会让此前已受理的卡以「决定已派发」幽灵形态复活）。 */
  const unmarkSubmitted = (replyId: string, requestIds: string[]): void => {
    if (replyId === "" || requestIds.length === 0) return;
    const drop = new Set(requestIds);
    setSubmittedByReply((prev) => {
      const current = prev[replyId];
      if (current === undefined) return prev;
      const remaining = current.filter((id) => !drop.has(id));
      const next = { ...prev };
      if (remaining.length === 0) delete next[replyId];
      else next[replyId] = remaining;
      return next;
    });
  };
  /** resume 失败收尾：submitting 回退 pending，卡片恢复可交互（四轮反馈：不滞留「已派发」）。 */
  const revertSubmittedToPending = (replyId: string, requestIds: string[]): void => {
    const ids = new Set(requestIds);
    if (replyId === "" || ids.size === 0) return;
    chat.setMessages((prev) => prev.map((info) => {
      if (info.message.reply_id !== replyId) return info;
      const blocks = info.message.blocks.map((block) => (
        block.type === "permission" && block.state === "submitting"
          && ids.has(block.permission_request_id)
          ? { ...block, state: "pending" }
          : block
      ));
      return { ...info, message: { ...info.message, blocks } };
    }));
  };

  // C-1：内核 resume 恒 HTTP 200，按 body.status 体态分支；失败只回退本次决定的请求
  // 与工具块（复审 P2-2 口径延续到体态层），不滞留「已派发」也不复活此前已受理的卡。
  // 路由按被点卡片完整身份（worker session/agent、reply、permission_request_id），切会话后迟到结果作废。
  const submitDecisions = async (
    decisions: PermissionDecision[], target: PermissionCardTarget,
  ): Promise<void> => {
    if (sessionId === null || agentId === null || target.permissionRequestId === "") return;
    const epoch = focusEpochRef.current;
    const worker = target.worker;
    const isSubagent = worker !== undefined;
    const replyId = target.replyId !== "" ? target.replyId : visibleReplyId;
    if (replyId === null) return;
    const key = permissionTargetKey(target);
    const targetSessionId = worker !== undefined ? worker.session_id : sessionId;
    const targetAgentId = worker !== undefined ? worker.agent_id : agentId;
    let outcome: ResumeOutcome;
    try {
      outcome = resumeOutcomeOf(await chat.resume({
        session_id: targetSessionId, agent_id: targetAgentId, reply_id: replyId, decisions,
      }));
    } catch {
      outcome = { kind: "http_error", status: 0 };
    }
    if (focusEpochRef.current !== epoch) return; // 切会话后的迟到结果不写入新会话
    if (outcome.kind === "accepted") {
      if (isSubagent) markSubagentSubmitted([key]);
      else markSubmitted(replyId, [target.permissionRequestId]);
      return;
    }
    if (outcome.kind === "waiting_admission") {
      const saved: AdmissionRetry = { target, decisions, sessionId, epoch };
      if (isSubagent) {
        // worker 卡保留按该请求的重试入口（复用同一组决定），不隐藏卡
        setAdmissionRetries((prev) => ({ ...prev, [key]: saved }));
      } else {
        markSubmitted(replyId, [target.permissionRequestId]);
        setAdmissionRetries((prev) => ({ ...prev, [key]: saved }));
      }
      return;
    }
    if (isSubagent) {
      unmarkSubagentSubmitted([key]);
    } else {
      unmarkSubmitted(replyId, [target.permissionRequestId]);
      revertSubmittedToPending(replyId, [target.permissionRequestId]);
    }
    reportResumeFailure(outcome, {
      conflictText: "权限请求已变化，正在刷新确认信息",
      fallbackText: "决定提交失败，请重试或打断本轮",
    });
  };

  const retryAdmission = async (key: string): Promise<void> => {
    const saved = admissionRetries[key];
    if (saved === undefined || sessionId === null || agentId === null) return;
    if (saved.sessionId !== sessionId || saved.epoch !== focusEpochRef.current) return;
    if (retryingAdmission.has(key)) return;
    const epoch = focusEpochRef.current;
    const worker = saved.target.worker;
    setRetryingAdmission((prev) => new Set(prev).add(key));
    let outcome: ResumeOutcome;
    try {
      outcome = resumeOutcomeOf(await chat.resume({
        session_id: worker !== undefined ? worker.session_id : sessionId,
        agent_id: worker !== undefined ? worker.agent_id : agentId,
        reply_id: saved.target.replyId, decisions: saved.decisions,
      }));
    } catch {
      outcome = { kind: "http_error", status: 0 };
    }
    if (focusEpochRef.current !== epoch) return;
    if (outcome.kind === "accepted") {
      setAdmissionRetries((prev) => {
        if (!(key in prev)) return prev;
        const next = { ...prev };
        delete next[key];
        return next;
      });
      if (worker !== undefined) markSubagentSubmitted([key]);
      else markSubmitted(saved.target.replyId, [saved.target.permissionRequestId]);
    }
    if (outcome.kind === "accepted" || outcome.kind === "waiting_admission") {
      // waiting_admission 保持保存决定，准入恢复后可再重试
      setRetryingAdmission((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
      return;
    }
    // 重试失败只回退本次决定，与 submitDecisions 失败路径对齐（复审 P2-2）
    setAdmissionRetries((prev) => {
      if (!(key in prev)) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setRetryingAdmission((prev) => {
      const next = new Set(prev);
      next.delete(key);
      return next;
    });
    if (worker !== undefined) {
      unmarkSubagentSubmitted([key]);
    } else {
      unmarkSubmitted(saved.target.replyId, [saved.target.permissionRequestId]);
      revertSubmittedToPending(saved.target.replyId, [saved.target.permissionRequestId]);
    }
    reportResumeFailure(outcome, {
      conflictText: "权限请求已变化，正在刷新确认信息",
      fallbackText: "准入重试失败，请稍后重试或打断本轮",
    });
  };

  // 重新编辑：目标正文/能力引用/附件载入输入区进入编辑模式＋覆盖提示；取消恢复旧视图与原选中附件，不调后端（§9.1）
  const startEdit = (
    text: string, targetMessageId: string, sourceParts?: ContentPart[],
    sourceRefs?: CapabilityReference[], sourceAttachments?: AttachmentView[],
  ) => {
    const restored = sourceParts ?? [{ type: "text", text }];
    const restoredAttachments = sourceAttachments ?? [];
    preEditAttachmentsRef.current = attachmentsRef.current;
    setEditTarget({
      messageId: targetMessageId,
      text,
      parts: restored,
      attachmentIds: restoredAttachments.map((attachment) => attachment.attachment_id),
    });
    if (sourceRefs !== undefined) setHistoryRefs(sourceRefs);
    setParts(restored);
    setAttachments(restoredAttachments);
    setResetKey((key) => key + 1);
  };
  const cancelEdit = () => {
    if (editTarget !== null) {
      setValue("");
      setAttachments(preEditAttachmentsRef.current ?? []);
    }
    preEditAttachmentsRef.current = null;
    setEditTarget(null);
  };
  /** 编辑入口：用户消息行「重新编辑」与提示条「编辑后重发」共用，回填输入区进入编辑流（§9.1）。 */
  const editUserMessage = (item: ChatItem) => {
    if (editLocked) return;
    const text = item.blocks.filter((block) => block.type === "text")
      .map((block) => (block.type === "text" ? block.markdown : "")).join("\n");
    const sourceAttachments = item.blocks.flatMap((block) => (
      block.type === "attachment"
        ? [{
            attachment_id: block.attachment_id, name: block.name,
            size: block.size, mime: block.mime, status: block.status,
          }]
        : []
    ));
    if (sessionId === null) {
      // 草稿未开轮失败：没有可截断的会话历史，回填输入框后按普通发送提交
      preEditAttachmentsRef.current = null;
      setEditTarget(null);
      if (item.capability_references !== undefined) setHistoryRefs(item.capability_references);
      setParts(item.content_parts ?? [{ type: "text", text }]);
      setAttachments(sourceAttachments);
      setResetKey((key) => key + 1);
      return;
    }
    startEdit(text, item.message_id, item.content_parts, item.capability_references, sourceAttachments);
  };
  /** 移除选中附件：编辑还原的（已随消息发送）只从本次载荷剔除、不动登记行，
   * 避免破坏尚未被截断的历史消息；本次新加的未发送附件调内核移除。 */
  const removeAttachment = (attachmentId: string): void => {
    setAttachments((prev) => prev.filter((item) => item.attachment_id !== attachmentId));
    if (editTarget?.attachmentIds.includes(attachmentId) === true) return;
    void window.uwork.attachments?.remove?.(attachmentId);
  };
  const {
    openAttachmentTab, openKbDocTab, openBrowserPage, dockHidden, fullscreen, setDockHidden,
    setSpaceId: setDockSpaceId, setDockSession,
  } = useAttachmentPanel();

  /** 产物/来源的打开动作：文件只带附件 ID，经内核校验取回安全元数据后开文档 tab；
   * 知识库来源按文档标识开停靠区文档 tab（统一预览，不弹窗）；
   * 网页来源在停靠区内置浏览器打开。 */
  const openResource = (resource: MonitorResource): void => {
    if (resource.origin === "knowledge_base") {
      if (resource.kb_id !== undefined && resource.document_id !== undefined) {
        openKbDocTab({
          kbId: resource.kb_id,
          documentId: resource.document_id,
          filename: resource.title,
        });
      }
      return;
    }
    if (resource.entry_kind === "website") {
      if (resource.url !== undefined) openBrowserPage(resource.url);
      return;
    }
    if (resource.attachment_id === undefined) return;
    const bridge = window.uwork.attachments;
    if (resource.entry_kind === "directory") {
      void bridge?.openSystem?.(resource.attachment_id);
      return;
    }
    void bridge?.validate?.(resource.attachment_id).then((result) => {
      const attachment = result.status === 200 ? result.body.attachment : undefined;
      if (attachment !== undefined && attachment.status !== "stale" && attachment.status !== "denied") {
        openAttachmentTab(attachment, resource.origin === "upload" ? "attachment" : "workspace");
        return;
      }
      message.error(attachment?.status === "denied" ? "附件被策略拒绝" : "文件无法打开，可能已被移动或删除");
    });
  };

  // 停靠区工作区文件面板跟随当前会话已绑定的空间（含首页新建会话的默认空间——
  // 这类空间不进侧栏自定义空间组，effectiveSpaceId 取不到）；离开聊天页清空
  const boundSpaceId = currentSession?.space_id ?? null;
  useEffect(() => {
    setDockSpaceId(boundSpaceId ?? effectiveSpaceId);
    return () => setDockSpaceId(null);
  }, [boundSpaceId, effectiveSpaceId, setDockSpaceId]);

  // 停靠区展开即自动收起任务监控（横向让位，WorkDeck 口径）；收起后解除钉住回默认展开。
  // 只在开合跳变时生效，用户显式开合优先于该默认。
  const dockHiddenRef = useRef(dockHidden);
  useEffect(() => {
    if (dockHiddenRef.current === dockHidden) return;
    dockHiddenRef.current = dockHidden;
    setMonitorOpen(dockHidden);
  }, [dockHidden]);

  // 停靠区开合跟随任务记录：上报当前任务，切换恢复各自开合（store 缺省收起）
  useEffect(() => {
    setDockSession(sessionId);
    return () => setDockSession(null);
  }, [sessionId, setDockSession]);

  // 顶栏 dock 开关：收起整个工作面（聊天占全宽），展开恢复上次内容面板
  const dockToggleNode = (
    <Tooltip title={dockHidden ? "展开工作面" : "收起工作面"}>
      <Button
        type="text"
        size="small"
        className="uw-chat-dock-toggle"
        aria-label={dockHidden ? "展开工作面" : "收起工作面"}
        onClick={() => setDockHidden(!dockHidden)}
      >
        <IconDockPanel />
      </Button>
    </Tooltip>
  );

  const attachmentActions = {
    // 卡点击只回传 attachment_id：从消息块还原安全元数据快照交给窗口级面板（正文不经此处）
    onOpenPanel: (attachmentId: string) => {
      const block = messages.flatMap((info) => info.message.blocks)
        .find((candidate) => candidate.type === "attachment" && candidate.attachment_id === attachmentId);
      if (block === undefined || block.type !== "attachment") return;
      openAttachmentTab({
        attachment_id: block.attachment_id, name: block.name, size: block.size,
        mime: block.mime, status: block.status,
      });
    },
  };

  const assistantExtras = (message: ChatMessage) => {
    const round = message.reply_id !== undefined
      ? chat.monitors.find((item) => item.reply_id === message.reply_id)
      : undefined;
    return {
      lifecycle: message.lifecycle,
      ...(chat.acceptedSend !== null && message.client_message_id === chat.acceptedSend.cmid
        && chat.sendStage !== null ? { pendingStage: chat.sendStage } : {}),
      ...(round !== undefined
        ? {
            ...(round.terminal_at !== null || round.run_state === "terminal"
              || round.run_state === "admission_rejected"
              ? { workedMs: round.worked_ms }
              : {}),
            terminalAt: round.terminal_at,
          }
        : {}),
    };
  };

  // 任务监控数据源固定为聚焦会话轮次；切换焦点只改来源，不混入其他会话。
  const monitorRounds = useMemo(
    () => sessionId === null ? [] : chat.monitors.filter((round) => round.session_id === sessionId),
    [chat.monitors, sessionId],
  );
  const layoutState = chatLayoutStateOf(sessionId, messages.length);
  const emptyLayout = layoutState === "empty";
  // 开发态断言：body 不得横向溢出（生产 DEV=false 直接返回，不装监听）。
  useEffect(() => {
    if (!import.meta.env.DEV) return undefined;
    let frame = 0;
    const check = (): void => {
      frame = 0;
      const overflow = horizontalOverflowOf(document.body);
      console.assert(overflow === 0, `[UWork][layout] body 横向溢出 ${overflow}px`, {
        layout: layoutState, monitorOpen, dockHidden, fullscreen,
      });
    };
    const schedule = (): void => {
      if (frame === 0) frame = window.requestAnimationFrame(check);
    };
    schedule();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(document.body);
    return () => {
      if (frame !== 0) window.cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [layoutState, monitorOpen, dockHidden, fullscreen]);
  const accountName = useAuthStore((session) => session?.displayName ?? session?.email ?? "");
  const promptsNode = (
    <Prompts title="试试这样开始" wrap
      items={PRESET_QUESTIONS.map((question) => ({
        key: question.key,
        label: (
          <span className="uw-chat-preset-label">
            {question.label}
            <ArrowUpOutlined rotate={45} className="uw-chat-preset-arrow" />
          </span>
        ),
      }))}
      onItemClick={(info: { data: { key?: unknown } }) => {
        const question = PRESET_QUESTIONS.find((item) => item.key === info.data.key);
        if (question !== undefined) setValue(question.label);
      }} />
  );
  const { data: shortcutView } = useShortcuts();
  const composerNode = (
    <ChatComposer
      sendMode={shortcutView?.send_mode ?? "enter"}
      parts={parts}
      onPartsChange={setParts}
      resetKey={resetKey}
      references={references}
      commands={commands}
      snapshots={historyRefs}
      referencesState={referencesState}
      onReferencesRetry={loadReferences}
      onSubmit={(text) => (editTarget !== null ? submitEdit() : send(text))}
      onInterrupt={() => void chat.stop()}
      models={visibleModels} modelId={modelId} onModelChange={(next) => void changeModel(next)}
      hiddenModelIds={hiddenModelIds}
      spaces={pickerSpaces} spaceId={effectiveSpaceId} onSpaceChange={setSpaceId}
      onSpacesChanged={() => {
        void spacesQuery.refetch();
        invalidateSidebar(queryClient);
      }}
      spacesLoading={spacesQuery.isPending} spacesLoadError={spacesQuery.isError}
      onSpacesRetry={() => void spacesQuery.refetch()}
      spaceLocked={sessionId !== null}
      // 编辑流/恢复态期间不切成打断（发送按钮保持可访问名且置灰）
      running={generating && !editLocked && !awaitingPermission && !waitingAdmission}
      awaitingConfirmation={awaitingPermission}
      waitingAdmission={waitingAdmission}
      // 编辑流/恢复态禁发送（loading 复用：发送按钮保持可访问名且置灰，不换成打断）
      loading={modelsQuery.isPending || editBusy || editLocked}
      editingHint={editTarget !== null ? "重新发送将覆盖此消息之后的回复。" : null}
      onCancelEdit={cancelEdit}
      // 选中附件＝本次要随消息发送的集合（登记成功即加入、编辑还原即加入、移除即剔除）
      attachments={attachments}
      onAttachmentPick={() => {
        void window.uwork.attachments?.pick?.().then((result) => {
          if (result.status === 200 && result.attachments.length > 0) {
            setAttachments((prev) => mergeAttachments(prev, result.attachments));
          }
        });
      }}
      onAttachmentRemove={removeAttachment}
      modelSwitching={switchingModel}
      catalogUnavailable={catalogUnavailable}
      permissionMode={permissionMode}
      onPermissionModeChange={(next) => void changePermissionMode(next)}
      policySpace={selectedSpace} onManageModels={() => setModelManageOpen(true)}
    />
  );
  const noticeBarNode = (() => {
    const pending = noticePending;
    if (pending === null) return null;
    const userItem = pending.userItem;
    return (
      <div className="uw-chat-notice-slot">
        <TerminalNoticeBar
          pending={pending}
          editLocked={editLocked}
          {...(userItem !== null ? {
            onRetry: () => retryFailedTurn(userItem),
            onEdit: () => editUserMessage(userItem),
            onReconcile: () => reconcileFailedSend(userItem),
          } : {})}
          onRecheck={() => recheckAdmission(pending.item)}
          onOpenBilling={() => navigate("/settings/billing?tab=usage")}
          onDismiss={() => setDismissedTerminalKey(pending.key)}
        />
      </div>
    );
  })();
  const askSlotNode = visibleAsks.length > 0 || subagentAskGroups.length > 0 ? (
    <div className="uw-chat-hitl-slot">
      {visibleAsks.length > 0 && (
        <AskUserCard
          asks={visibleAsks}
          submitting={askSubmitting}
          hidden={askSubmitting}
          onSubmit={(payload) => { void submitAnswers(payload); }}
        />
      )}
      {subagentAskGroups.map((group) => (
        <AskUserCard
          key={group.key}
          asks={group.asks}
          submitting={subagentAskSubmitting[group.key] === true}
          hidden={subagentAskSubmitting[group.key] === true}
          onSubmit={(payload) => { void submitSubagentAnswers(group, payload); }}
        />
      ))}
    </div>
  ) : null;

  return (
    <div className={chatLayoutClassOf(layoutState)}>
      {emptyLayout ? (
        // 空态不渲染会话标题行（七轮反馈 R7）：窗口拖拽改由顶缘透明条承担；无停靠区开关
        <div className="uw-chat-empty-head uw-drag">
          <div className="uw-chat-empty-drag uw-drag" aria-hidden />
        </div>
      ) : (
        <div className="uw-chat-head uw-drag">
          <WorkspaceIcon icon={headerSpace?.icon ?? null} color={headerSpace?.color ?? null} />
          {sessionId === null ? (
            <span className="uw-chat-title">新会话</span>
          ) : (
            <Tooltip title={`重命名会话：${displayTitle}`} mouseEnterDelay={0.4}>
              <button
                type="button"
                className="uw-chat-title uw-chat-title-button"
                aria-label={`重命名会话 ${displayTitle}`}
                onClick={() => setRenamingSession(true)}
              >
                {displayTitle}
              </button>
            </Tooltip>
          )}
          {editLocked && (
            <Typography.Text type="warning" role="status" className="uw-chat-editing-banner">
              {editLockLabel}
            </Typography.Text>
          )}
          {statusIcon !== null && (
            <span
              className={`uw-chat-status is-${statusIcon.tone}`}
              role="img"
              aria-label={statusIcon.label}
            >
              {statusIcon.icon}
            </span>
          )}
          {waitingAdmission && mainAdmissionKeys.map((key) => (
            <Button key={key} size="small" disabled={retryingAdmission.has(key)}
              onClick={() => { void retryAdmission(key); }}>
              重试
            </Button>
          ))}
<Button
            size="small" type="text"
            className={`uw-monitor-toggle${monitorOpen ? " is-active" : ""}`}
            aria-label={monitorOpen ? "收起任务监控" : "展开任务监控"}
            aria-pressed={monitorOpen}
            icon={<IconTaskMonitor />}
            onClick={() => setMonitorOpen((open) => !open)}
          />
          {sessionId !== null && dockHidden && dockToggleNode}
        </div>
      )}
      <div className={chatBodyClassOf(layoutState)}>
        <div className="uw-chat-main">
        <div className="uw-chat-col" ref={listRef}>
          {!emptyLayout && branchOrigin !== null && (
            <div
              className="uw-chat-branch-origin"
              role="note"
              aria-label={`分支自 ${branchOrigin.source_title || "未命名任务"}`}
            >
              <span className="uw-chat-branch-origin-label">分支自</span>
              <button
                type="button"
                className="uw-chat-branch-origin-source"
                title={branchOrigin.source_title || "未命名任务"}
                onClick={() => navigate(
                  `/chat/${encodeURIComponent(branchOrigin.source_session_id)}/${encodeURIComponent(branchOrigin.source_agent_id || agentId || "")}`,
                )}
              >
                {branchOrigin.source_title || "未命名任务"}
              </button>
            </div>
          )}
          {loadingEarlier && (
            <div className="uw-chat-earlier-status" role="status">正在加载更早消息…</div>
          )}
          {emptyLayout ? (
            // 空态同簇：hero 紧贴输入卡上方，预置网格随列下沿（七轮反馈 R7）
            <div aria-label="新会话空态" className="uw-chat-empty">
              <div className="uw-chat-empty-stack">
                <div className="uw-chat-empty-hero">
                  <p className="uw-chat-empty-hello">
                    {accountName !== "" ? `${greeting()}，${accountName}` : greeting()}
                  </p>
                  <h1 className="uw-chat-empty-title">今天还有什么想推进的？</h1>
                </div>
                <div className="uw-chat-empty-composer">
                  <ChecklistCapsule items={chat.checklist} />
                  {askSlotNode ?? composerNode}
                </div>
                <div className="uw-chat-empty-prompts">{promptsNode}</div>
              </div>
            </div>
          ) : (
            <EditGateContext.Provider value={editLocked}>
              <ChatView
                messages={messages}
                sessionKey={sessionId ?? "draft"}
                listRef={chatListRef}
                assistantExtras={assistantExtras}
                attachmentActions={attachmentActions}
                onListScroll={() => maybeLoadEarlier()}
                onTerminalRetry={retryFailedTurn}
                onTerminalReconcile={reconcileFailedSend}
                onTerminalRecheck={recheckAdmission}
                noticeOwnerKey={noticePending?.key ?? null}
                inlineOwnerKey={noticePending === null && pendingTerminal !== null ? pendingTerminal.key : null}
                onBranch={branchFromReply}
                branchingKey={branchingKey}
                onUserAction={(action, item) => {
                  if (action === "copy") return; // 复制在 UserMessageView 内处理
                  editUserMessage(item);
                }}
              />
            </EditGateContext.Provider>
          )}
        </div>
        {visiblePermissionEntries.length > 0 && (
          <div className="uw-chat-hitl-slot">
            <PermissionCard
              entries={visiblePermissionEntries}
              onSubmit={(decisions, target) => submitDecisions(decisions, target)}
              onInterrupt={hasMainPermissionCards ? () => void chat.stop() : undefined}
              waitingAdmission={waitingAdmissionKeys}
              retryingAdmission={retryingAdmission}
              onRetryAdmission={(target) => { void retryAdmission(permissionTargetKey(target)); }}
            />
          </div>
        )}
        {!emptyLayout && chat.transport !== "connected" && (
          <div className={`uw-chat-connection is-${chat.transport}`} role="status">
            <span>{chat.transport === "offline" ? "连接已断开" : "连接中断，正在重连…"}</span>
            {chat.transport === "offline" && (
              <Button size="small" type="link" onClick={() => void chat.reconnectNow()}>
                重连
              </Button>
            )}
          </div>
        )}
        {!emptyLayout && noticeBarNode}
        {!emptyLayout && <ChecklistCapsule items={chat.checklist} />}
        {!emptyLayout && (askSlotNode ?? composerNode)}
        {!emptyLayout && userAnchors.length > 1 && (
          <UserMessageAnchors entries={userAnchors} listRef={chatListRef} />
        )}
        </div>
        {monitorOpen && !emptyLayout && (
          <TaskMonitorPanel
            rounds={monitorRounds}
            checklist={chat.checklist}
            loading={chat.transport === "reconnecting"}
            error={chat.transport === "offline"}
            onRetry={() => {
              if (sessionId === null) return;
              // 离线态＝无活跃订阅：走状态机手动重连；其余域只重读快照。
              if (chat.transport === "offline") void chat.reconnectNow();
              else void chat.refreshSnapshot();
            }}
            onOpen={openResource}
          />
        )}
      </div>
      <RenameSessionModal
        open={renamingSession}
        sessionId={sessionId}
        initialName={displayTitle}
        onClose={() => setRenamingSession(false)}
        onRenamed={(title) => {
          setRenamingSession(false);
          setSnapshotTitle(title);
          invalidateSidebar(queryClient);
        }}
      />
      <ModelManagementModal open={modelManageOpen} onClose={() => setModelManageOpen(false)} />
    </div>
  );
}
