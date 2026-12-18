/** 右栏子 Agent 成员标签面板（US-CLI-200；§8.18）：按成员 session_id 展示单个成员详情
 *  （头部、任务原文引用块、过程流与最终汇报）；成员过程复用主会话消息模型与渲染。
 *  标签以官方成员 session_id 为身份；未解析临时标签如实提示未找到，不用名称匹配其他成员。
 */

import { useMemo } from "react";
import type { MessageInfo } from "@ant-design/x-sdk";
import type { ChatMessage } from "../pages/chat/UWorkChatProvider";
import type { SubAgentMemberView } from "../pages/chat/subAgentModel";
import { subAgentMemberViews } from "../pages/chat/subAgentModel";
import { useSubAgentState } from "../pages/chat/subAgentStore";
import { toChatItem } from "../pages/chat/pendingTerminal";
import { AssistantMessageView, ItemBlocks, UserMessageView } from "../pages/chat/blocks/Blocks";
import type { SubAgentTab } from "./attachmentPanelStore";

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

function SubAgentDetail({ member }: { member: SubAgentMemberView }) {
  return (
    <article className="uw-subagent-detail" aria-label={`子 Agent ${member.name}`}>
      <header className="uw-subagent-detail-head">
        <h2 className="uw-subagent-detail-name">{member.name !== "" ? member.name : "子 Agent"}</h2>
        <span className="uw-subagent-role">{member.roleLabel}</span>
        <span className="uw-subagent-status">{member.statusLabel}</span>
      </header>
      {member.task !== "" && (
        <div className="uw-subagent-task">
          <div className="uw-subagent-task-label">任务原文</div>
          <blockquote className="uw-subagent-task-body">{member.task}</blockquote>
        </div>
      )}
      <div className="uw-subagent-flow">
        {member.unavailable && (
          <div className="uw-subagent-unavailable" role="status">子 Agent 详情暂不可用</div>
        )}
        {member.messages.length === 0 && !member.unavailable && (
          <div className="uw-subagent-pending" role="status">等待子 Agent 输出…</div>
        )}
        {member.messages.map((info) => (
          <SubAgentMessage key={String(info.id)} info={info} />
        ))}
      </div>
    </article>
  );
}

export function SubAgentPanel({ tab }: { tab: SubAgentTab }) {
  const state = useSubAgentState();
  const members = useMemo(() => subAgentMemberViews(state), [state]);
  // 已解析标签固定按官方成员 session_id 匹配；未解析临时标签不按名称回退到其他成员
  const selected = tab.sessionId !== null
    ? members.find((member) => member.session_id === tab.sessionId) ?? null
    : null;
  return (
    <section className="uw-subagent-panel" aria-label="子 Agent 详情">
      {selected === null ? (
        <div className="uw-subagent-notice" role="status">
          未找到子 Agent「{tab.name}」
        </div>
      ) : (
        <SubAgentDetail member={selected} />
      )}
    </section>
  );
}
