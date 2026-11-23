import { useQueryClient } from "@tanstack/react-query";
import { message } from "antd";
import { useNavigate } from "react-router";
import { invalidateSidebar } from "./components/SessionTree";

/**
 * 进入会话后进参数路由；失败如实提示（侧栏「新会话」、Home 与工作空间入口共用）。
 * - fresh=true：新建会话（「新会话」「开始新会话」）；
 * - 不带 options：复用最近会话（工作空间页头入口，H-4）；
 * - spaceId：进入该空间的会话（复用该空间最近会话，没有则新建并绑定）。
 * 进入成功后刷新侧栏列表（新会话落位、归属变化）。
 */
export function useChatDraft() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  return async (options?: { spaceId?: string; modelId?: string }) => {
    const result = await window.uwork.chat.prepareDraft(options);
    if (result.status !== 200) {
      message.error("无法进入新会话草稿，请稍后重试");
      return null;
    }
    navigate("/chat");
    return result;
  };
}
