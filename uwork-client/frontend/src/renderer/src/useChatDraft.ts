import { useCallback } from "react";
import { message } from "antd";
import { useNavigate } from "react-router";

/** 新会话与工作空间入口共用：只准备草稿，不创建官方会话。 */
export function useChatDraft() {
  const navigate = useNavigate();
  return useCallback(async (options?: { spaceId?: string; modelId?: string }) => {
    try {
      const result = await window.uwork.chat.prepareDraft(options);
      if (result.status !== 200) {
        message.error("无法进入新会话草稿，请稍后重试");
        return null;
      }
      navigate("/chat", { state: result });
      return result;
    } catch {
      message.error("无法进入新会话草稿，请稍后重试");
      return null;
    }
  }, [navigate]);
}
