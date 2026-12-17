/** 子 Agent 团队与附属订阅同步（US-CLI-100；§8.18/§11.17.12）：
 *  跟随当前焦点 Leader 会话读取团队详情、订阅成员信封（按 leader_session_id 过滤）、
 *  把 Leader 消息里的 AgentCreate 元数据同步到展示状态；切会话/退出清空，不串旧会话。
 */

import { useEffect, useRef } from "react";
import type { StreamEvent } from "../../../../shared/chat-events";
import { useAttachmentPanel } from "../../components/attachmentPanelStore";
import type { UseActiveChatApi } from "./useActiveChat";
import { parseTeamView, subAgentMetaOf } from "./subAgentModel";
import {
  applySubAgentEnvelope, beginSubAgentSession, getSubAgentState, resetSubAgents,
  setSubAgentMeta, setSubAgentMissingName, setSubAgentTeam,
} from "./subAgentStore";

interface SubAgentBridge {
  team?: (sessionId: string) => Promise<{ status: number; body: Record<string, unknown> }>;
  onSubagentEvent?: (listener: (payload: {
    leader_session_id: string; session_id: string; event: StreamEvent;
  }) => void) => () => void;
}

function chatBridge(): SubAgentBridge | undefined {
  return window.uwork?.chat as unknown as SubAgentBridge | undefined;
}

export function useSubAgentSync(chat: UseActiveChatApi): void {
  const sessionId = chat.activeSession?.session_id ?? null;
  const panel = useAttachmentPanel();
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const hadTeamRef = useRef(false);
  const seqRef = useRef(0);
  const connected = chat.transport === "connected";

  useEffect(() => {
    beginSubAgentSession(sessionId);
    panelRef.current.setSubAgentOpen(false);
    panelRef.current.selectSubAgent(null);
    hadTeamRef.current = false;
    if (sessionId === null) {
      return () => { resetSubAgents(); };
    }
    const face = chatBridge();
    const off = face?.onSubagentEvent?.((payload) => {
      if (payload.leader_session_id !== sessionId) return;
      applySubAgentEnvelope(payload);
    });
    return () => {
      off?.();
      resetSubAgents();
    };
  }, [sessionId]);

  useEffect(() => {
    if (sessionId === null || !connected) return undefined;
    const face = chatBridge();
    if (typeof face?.team !== "function") return undefined;
    const seq = seqRef.current + 1;
    seqRef.current = seq;
    let cancelled = false;
    void face.team(sessionId).then((result) => {
      if (cancelled || seq !== seqRef.current) return;
      if (getSubAgentState().leaderSessionId !== sessionId) return;
      if (result.status !== 200) return;
      const team = parseTeamView((result.body as Record<string, unknown> | undefined)?.team);
      setSubAgentTeam(team);
      const hadTeam = hadTeamRef.current;
      if (team !== null && !hadTeam) panelRef.current.setSubAgentOpen(true);
      if (team === null && hadTeam) panelRef.current.setSubAgentOpen(false);
      hadTeamRef.current = team !== null;
      // 卡片点击早于团队详情返回：成员到位后补选，清掉临时「未找到」提示
      const missing = getSubAgentState().missingName;
      if (team !== null && missing !== null) {
        const matched = team.members.find((member) => member.name === missing);
        if (matched !== undefined) {
          setSubAgentMissingName(null);
          panelRef.current.selectSubAgent(matched.session_id);
        }
      }
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [sessionId, chat.teamRevision, connected]);

  useEffect(() => {
    if (sessionId === null) return;
    setSubAgentMeta(subAgentMetaOf(chat.messages));
  }, [sessionId, chat.messages]);
}
