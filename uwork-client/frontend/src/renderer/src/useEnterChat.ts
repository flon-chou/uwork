import { message } from "antd";
import { useNavigate } from "react-router";

/** 创建（或复用最近）会话后进参数路由；失败如实提示（Home 与工作空间入口共用）。 */
export function useEnterChat() {
  const navigate = useNavigate();
  return async (options?: { fresh?: boolean; spaceId?: string }) => {
    const result = await window.uwork.chat.enter(options);
    if (result.status === 200 && result.session_id && result.agent_id) {
      navigate(`/chat/${encodeURIComponent(result.session_id)}/${encodeURIComponent(result.agent_id)}`);
      return;
    }
    message.error(`进入会话失败：${result.detail ?? "本地内核未就绪，请稍后重试"}`);
  };
}