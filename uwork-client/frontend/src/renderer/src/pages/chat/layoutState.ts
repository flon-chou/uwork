/** 聊天页布局状态（阶段 6；client-ui「聊天页布局状态」）。 */

export type ChatLayoutState = "empty" | "session";

/** 布局与「是否已建会话」解耦：只有既无会话又无消息才是空态；草稿有消息按会话态。 */
export function chatLayoutStateOf(
  sessionId: string | null,
  messageCount: number,
): ChatLayoutState {
  return sessionId === null && messageCount === 0 ? "empty" : "session";
}

export function chatLayoutClassOf(state: ChatLayoutState): string {
  return state === "empty"
    ? "uw-chat uw-chat-layout-empty uw-chat-empty-page"
    : "uw-chat uw-chat-layout-session";
}

export function chatBodyClassOf(state: ChatLayoutState): string {
  return state === "empty"
    ? "uw-chat-body uw-chat-body-empty"
    : "uw-chat-body uw-chat-body-session";
}

/** body 横向溢出口径（开发态运行期断言与单测共用）。 */
export function horizontalOverflowOf(target: {
  scrollWidth: number;
  clientWidth: number;
}): number {
  return Math.max(0, target.scrollWidth - target.clientWidth);
}