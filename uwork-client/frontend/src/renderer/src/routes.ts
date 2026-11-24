export type RouteIcon = "folder" | "book" | "appstore" | "team" | "wallet";
export type NavPlacement = "top" | "bottom";

export interface RouteItem {
  path: string;
  label: string;
  icon?: RouteIcon;
  placement?: NavPlacement;
}

export const routeItems: RouteItem[] = [
  { path: "/", label: "新会话" },
  { path: "/workspace", label: "工作空间", icon: "folder", placement: "top" },
  { path: "/experts", label: "专家", icon: "team", placement: "bottom" },
  { path: "/capabilities", label: "能力市场", icon: "appstore", placement: "bottom" },
  { path: "/knowledge", label: "知识库", icon: "book", placement: "bottom" },
  { path: "/billing", label: "计费与套餐", icon: "wallet", placement: "bottom" },
  { path: "/organization", label: "我的组织" },
  { path: "/settings", label: "设置" },
  { path: "/migration", label: "导入旧能力" },
  { path: "/chat", label: "新会话" },
  { path: "/chat/:sessionId/:agentId", label: "会话" },
  { path: "/login", label: "登录" },
  { path: "/register", label: "注册" },
  { path: "/forgot", label: "找回密码" },
  { path: "/invite", label: "邀请注册" },
  { path: "*", label: "页面不存在" },
];

export function navigationItems(placement: NavPlacement): RouteItem[] {
  return routeItems.filter((item) => item.placement === placement);
}
