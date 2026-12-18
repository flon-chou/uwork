/** 子 Agent 团队与附属订阅同步（US-CLI-100；§8.18/§11.17.12）：
 *  跟随当前焦点 Leader 会话读取团队详情、订阅成员信封（按 leader_session_id 过滤）、
 *  把 Leader 消息里的 AgentCreate 元数据同步到展示状态；切会话/退出清空，不串旧会话。
 */

import { useEffect, useRef } from "react";
import type { StreamEvent } from "../../../../shared/chat-events";
import { useAttachmentPanel } from "../../components/attachmentPanelStore";
import type { UseActiveChatApi } from "./useActiveChat";
import { parseTeamView, subAgentCardsOf, subAgentMetaOf } from "./subAgentModel";
import type { SubAgentTeamView } from "./subAgentModel";
import {
  applySubAgentEnvelope, beginSubAgentSession, getSubAgentState, resetSubAgents,
  setSubAgentCards, setSubAgentMeta, setSubAgentTeam,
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

function teamIdentityOf(team: SubAgentTeamView): {
  id: string;
  members: Array<{ session_id: string; name: string; role: "created" | "invited" | "" }>;
} {
  return {
    id: team.id,
    members: team.members.map((member) => ({
      session_id: member.session_id,
      name: member.name,
      role: member.role,
    })),
  };
}

export function useSubAgentSync(chat: UseActiveChatApi): void {
  const sessionId = chat.activeSession?.session_id ?? null;
  const panel = useAttachmentPanel();
  const panelRef = useRef(panel);
  panelRef.current = panel;
  const seqRef = useRef(0);
  const connected = chat.transport === "connected";

  useEffect(() => {
    beginSubAgentSession(sessionId);
    // 切 Leader 会话清空全部子 Agent 成员标签；未点击成员不建标签
    panelRef.current.clearSubAgentTabs();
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
      panelRef.current.clearSubAgentTabs();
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
      // 团队消失清空全部标签；团队刷新按 team id＋活跃代际证据解析，移除不在团队的成员标签
      panelRef.current.reconcileSubAgentTabs(
        team === null ? null : teamIdentityOf(team),
        getSubAgentState().activeGeneration,
      );
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [sessionId, chat.teamRevision, connected]);

  useEffect(() => {
    if (sessionId === null) return;
    const facts = subAgentCardsOf(chat.messages);
    setSubAgentMeta(subAgentMetaOf(chat.messages));
    setSubAgentCards(facts.cards, facts.activeGeneration);
    const team = getSubAgentState().team;
    if (team !== null) {
      panelRef.current.reconcileSubAgentTabs(teamIdentityOf(team), facts.activeGeneration);
    }
  }, [sessionId, chat.messages]);
}
