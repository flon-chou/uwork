/** 聊天工作台（聊天窗口重设计 Task 12；计划 §14 Step5；设计 §6.2）。

位于路由参数层之上：App.tsx 只保留一个 `/chat/*` 路由元素渲染本组件，session/agent 段从
location.pathname 解析（草稿首轮 replace 导航不 remount、不重建 store/Provider）。useActiveChat
只在本组件调用一次（P1-1）；路由解析到会话段且非当前会话才执行 switchTo 外部切换屏障；解析到
/chat（无会话段）且已有活动会话＝侧栏「新会话」收起到草稿（pending 守卫在 hook 内，拦截时保持
现状）。页面渲染归 Chat.tsx（WorkspaceDemo 已由正式视图取代）。
*/

import { useEffect, useRef } from "react";
import { App as AntdApp } from "antd";
import { useLocation, useNavigate } from "react-router";
import { useActiveChat } from "./useActiveChat";
import type { UseActiveChatApi } from "./useActiveChat";
import { Chat } from "../Chat";

/** /chat/:sessionId/:agentId? 段解析（无会话段返回 null＝当前草稿/收起视图）。 */
export function parseChatPath(pathname: string): { sessionId: string; agentId: string } | null {
  const match = /^\/chat\/([^/]+)(?:\/([^/]+))?/.exec(pathname);
  if (match === null) return null;
  try {
    return { sessionId: decodeURIComponent(match[1]), agentId: decodeURIComponent(match[2] ?? "") };
  } catch {
    return { sessionId: match[1], agentId: match[2] ?? "" };
  }
}

export default function ChatWorkspace(): React.ReactNode {
  const chat = useActiveChat(); // 唯一实例（P1-1：单槽不变量）
  const location = useLocation();
  const navigate = useNavigate();
  const parsed = parseChatPath(location.pathname);
  const appliedRef = useRef<string | null>(null);
  const draftResetRef = useRef(false);
  // 删除善后只执行一次的标记（state 在下一次导航前持续存在，防重复触发）
  const releaseHandledRef = useRef<string | null>(null);
  const sessionId = parsed?.sessionId;
  const agentId = parsed?.agentId;
  const activeSessionId = chat.activeSession?.session_id ?? null;
  const switchTo = chat.switchTo;
  const resetToDraft = chat.resetToDraft;
  const releaseAfterDelete = chat.releaseAfterDelete;
  // SessionTree 永久删除成功后的善后通道（T18 §14.6）：携 state 导航到 /chat，这里走同一套清场
  const releaseState = location.state as
    | { releaseSessionId?: unknown; releaseSpaceId?: unknown }
    | null;
  const releaseSessionId = typeof releaseState?.releaseSessionId === "string"
    ? releaseState.releaseSessionId : null;
  const releaseSpaceId = typeof releaseState?.releaseSpaceId === "string"
    ? releaseState.releaseSpaceId : null;

  useEffect(() => {
    if (sessionId === undefined || sessionId === "") {
      // 删除当前打开任务：清场（abort/关 relay/清 store/释放 owner）后停在草稿，并剥掉 state
      if (releaseSessionId !== null) {
        if (releaseHandledRef.current !== releaseSessionId) {
          releaseHandledRef.current = releaseSessionId;
          void releaseAfterDelete(releaseSessionId).then(() => {
            navigate("/chat", { replace: true });
          });
        }
        return;
      }
      // 删除草稿所在空间：清空草稿 owner 与附件（pending 守卫在 hook 内），同样剥掉 state
      if (releaseSpaceId !== null) {
        if (releaseHandledRef.current !== releaseSpaceId) {
          releaseHandledRef.current = releaseSpaceId;
          void resetToDraft().then(() => {
            navigate("/chat", { replace: true });
          });
        }
        return;
      }
      // /chat：只有显式「新建任务」路由命令才收起当前会话；
      // activeSession 变化本身不反推用户意图（受理内部导航不得触发 reset）。
      const draftIntent = (location.state as { newDraft?: unknown } | null)?.newDraft === true;
      if (draftIntent && activeSessionId !== null && !draftResetRef.current) {
        draftResetRef.current = true;
        void resetToDraft().then((ok) => {
          if (!ok) draftResetRef.current = false; // 有待核对发送：保持现状，不强行清理
          else appliedRef.current = null; // 收起后允许再次进入同一会话（store 已清空须重挂）
        });
      }
      return;
    }
    draftResetRef.current = false;
    if (appliedRef.current === sessionId) return; // 已应用（含草稿迁移后的 replace 导航回环）
    if (activeSessionId === sessionId) {
      appliedRef.current = sessionId; // 草稿迁移导航命中的同会话：不重复切换
      return;
    }
    appliedRef.current = sessionId;
    void switchTo(sessionId, agentId !== undefined && agentId !== "" ? agentId : "");
  }, [activeSessionId, agentId, location.state, navigate, releaseAfterDelete, releaseSessionId, releaseSpaceId, resetToDraft, sessionId, switchTo]);

  // antd App 容器提供主题化反馈（静态 message 不吃主题 context；同能力市场页口径）
  return (
    <AntdApp component={false}>
      <Chat chat={chat} />
    </AntdApp>
  );
}
