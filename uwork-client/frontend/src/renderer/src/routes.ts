export type RouteIcon = "knowledge" | "capability" | "team";
export type NavPlacement = "top" | "bottom";

export interface RouteItem {
  path: string;
  label: string;
  icon?: RouteIcon;
  placement?: NavPlacement;
}

export const routeItems: RouteItem[] = [
  { path: "/", label: "新会话" },
  { path: "/experts", label: "专家", icon: "team", placement: "bottom" },
  { path: "/capabilities", label: "扩展能力", icon: "capability", placement: "bottom" },
  { path: "/capabilities/:kind/:id", label: "能力详情" },
  { path: "/automations", label: "定时任务" },
  { path: "/automations/templates", label: "定时任务模板" },
  { path: "/automations/runs", label: "执行记录" },
  { path: "/knowledge", label: "知识库", icon: "knowledge", placement: "bottom" },
  { path: "/knowledge/:kbId", label: "知识库详情" },
  // 计费与套餐为设置中心子页（2026-12-01 裁定）：入口＝账户区用量浮窗与账户菜单快捷项
  { path: "/organization", label: "我的组织" },
  { path: "/settings", label: "设置" },
  { path: "/settings/general", label: "通用" },
  { path: "/settings/appearance", label: "外观" },
  { path: "/settings/billing", label: "计费与套餐" },
  { path: "/settings/shortcuts", label: "快捷键" },
  { path: "/settings/notifications", label: "通知" },
  { path: "/settings/models", label: "模型" },
  { path: "/settings/capabilities", label: "我的能力" },
  { path: "/settings/hooks", label: "Hooks" },
  { path: "/settings/experts", label: "专家" },
  { path: "/settings/personal-preference", label: "个人偏好" },
  { path: "/settings/memory", label: "记忆" },
  { path: "/settings/storage", label: "存储" },
  { path: "/settings/archive", label: "归档" },
  { path: "/settings/data", label: "本地数据" },
  { path: "/settings/about", label: "关于与更新" },
  // 聊天窗口重设计 Task 12 路由归一：唯一聊天路由元素（/chat/*），session/agent 段由
  // ChatWorkspace 从 location.pathname 解析（§6.2：草稿首轮导航不 remount）
  { path: "/chat/*", label: "新会话" },
  { path: "/login", label: "登录" },
  { path: "/register", label: "注册" },
  { path: "/forgot", label: "找回密码" },
  { path: "/invite", label: "邀请注册" },
  { path: "*", label: "页面不存在" },
];

export function navigationItems(placement: NavPlacement): RouteItem[] {
  return routeItems.filter((item) => item.placement === placement);
}
