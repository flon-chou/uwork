/** 右栏「子 Agent」面板（US-CLI-100；§8.18）：成员列表/切换＋选中成员详情
 *  （头部、任务原文引用块、过程流与最终汇报）；成员过程复用主会话消息模型与渲染。
 */

import { useMemo } from "react";
import type { MessageInfo } from "@ant-design/x-sdk";
import type { ChatMessage } from "../pages/chat/UWorkChatProvider";
import type { SubAgentMemberView } from "../pages/chat/subAgentModel";
import { subAgentMemberViews } from "../pages/chat/subAgentModel";
import { useSubAgentState } from "../pages/chat/subAgentStore";
import { toChatItem } from "../pages/chat/pendingTerminal";
import { AssistantMessageView, ItemBlocks, UserMessageView } from "../pages/chat/blocks/Blocks";
import { useAttachmentPanel } from "./attachmentPanelStore";

export interface SubAgentPanelViewProps {
  members: SubAgentMemberView[];
  selectedSessionId: string | null;
  onSelect: (sessionId: string) => void;
  /** 卡片点击但团队中没有同名成员时的如实提示。 */
  missingName?: string | null;
}

function SubAgentMessage({ info }: { info: MessageInfo<ChatMessage> }) {
  const item = toChatItem(info);
  if (item.blocks.length === 0) return null;
  if (item.role === "assistant") {
    return (
      <div className="uw-subagent-message" data-role="assistant">
        <AssistantMessageView item={item} extras={{ lifecycle: item.lifecycle }} embedded />
      </div>
    );
  }
  if (item.role === "user") {
    return (
      <div className="uw-subagent-message" data-role="user">
        <UserMessageView item={item} />
      </div>
    );
  }
  return (
    <div className="uw-subagent-message" data-role="system">
      <ItemBlocks blocks={item.blocks} />
    </div>
  );
}

export function SubAgentPanelView({
  members, selectedSessionId, onSelect, missingName = null,
}: SubAgentPanelViewProps) {
  const selected = members.find((member) => member.session_id === selectedSessionId)
    ?? members[0]
    ?? null;
  const missing = missingName !== null && !members.some((member) => member.name === missingName)
    ? missingName
    : null;
  return (
    <section className="uw-subagent-panel" aria-label="子 Agent">
      {missing !== null && (
        <div className="uw-subagent-notice" role="status">
          未找到子 Agent「{missing}」，可能尚未创建成功。
        </div>
      )}
      {members.length === 0 ? (
        <div className="uw-subagent-empty" role="status">当前会话没有子 Agent</div>
      ) : (
        <>
          {members.length > 1 && (
            <div className="uw-subagent-list" role="group" aria-label="子 Agent 成员">
              {members.map((member) => {
                const active = selected?.session_id === member.session_id;
                return (
                  <button
                    key={member.session_id}
                    type="button"
                    className={`uw-subagent-member${active ? " is-selected" : ""}`}
                    aria-pressed={active}
                    onClick={() => onSelect(member.session_id)}
                  >
                    <span className="uw-subagent-member-top">
                      <span className={`uw-subagent-status-dot is-${member.statusTone}`} aria-hidden="true" />
                      <span className="uw-subagent-member-name">{member.name !== "" ? member.name : "子 Agent"}</span>
                      <span className="uw-subagent-role">{member.roleLabel}</span>
                      <span className="uw-subagent-status">{member.statusLabel}</span>
                    </span>
                    <span className="uw-subagent-member-report">
                      {member.report !== "" ? member.report : "暂无汇报"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {selected !== null && (
            <article className="uw-subagent-detail" aria-label={`子 Agent ${selected.name}`}>
              <header className="uw-subagent-detail-head">
                <h2 className="uw-subagent-detail-name">{selected.name !== "" ? selected.name : "子 Agent"}</h2>
                <span className="uw-subagent-role">{selected.roleLabel}</span>
                <span className="uw-subagent-status">{selected.statusLabel}</span>
              </header>
              {selected.task !== "" && (
                <div className="uw-subagent-task">
                  <div className="uw-subagent-task-label">任务原文</div>
                  <blockquote className="uw-subagent-task-body">{selected.task}</blockquote>
                </div>
              )}
              <div className="uw-subagent-flow">
                {selected.unavailable && (
                  <div className="uw-subagent-unavailable" role="status">子 Agent 详情暂不可用</div>
                )}
                {selected.messages.length === 0 && !selected.unavailable && (
                  <div className="uw-subagent-pending" role="status">等待子 Agent 输出…</div>
                )}
                {selected.messages.map((info) => (
                  <SubAgentMessage key={String(info.id)} info={info} />
                ))}
              </div>
            </article>
          )}
        </>
      )}
    </section>
  );
}

export function SubAgentPanel() {
  const state = useSubAgentState();
  const { subAgentSelected, selectSubAgent } = useAttachmentPanel();
  const members = useMemo(() => subAgentMemberViews(state), [state]);
  const selectedSessionId = members.some((member) => member.session_id === subAgentSelected)
    ? subAgentSelected
    : members[0]?.session_id ?? null;
  return (
    <SubAgentPanelView
      members={members}
      selectedSessionId={selectedSessionId}
      onSelect={selectSubAgent}
      missingName={state.missingName}
    />
  );
}
