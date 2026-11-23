/**
 * 应用外壳（登录态）：锚色侧栏＋环露主卡。
 * 分区靠表面色阶差承担；导航选中＝品牌淡染底＋字重＋左缘指示条（双通道）。
 * macOS 红绿灯内嵌侧栏顶部拖拽区（主进程 trafficLightPosition 16,18）。
 * 侧栏结构（US-CLI-16）：新会话 → 会话/空间两组列表（SessionTree）→ 分组导航 → 底部账户行（含设置入口，2026-11-23 用户裁定）。
 */

import {
  AppstoreOutlined,
  BankOutlined,
  BookOutlined,
  LeftOutlined,
  PlusOutlined,
  RightOutlined,
  SettingOutlined,
  TeamOutlined,
  WalletOutlined,
} from "@ant-design/icons";
import { useQuery } from "@tanstack/react-query";
import { Tooltip } from "antd";
import { useEffect, useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router";
import { useAuthStore } from "../authStore";
import { useChatDraft } from "../useChatDraft";
import { BrandSeal } from "./BrandSeal";
import { OfflineBanner } from "./OfflineBanner";
import { MigrationHint } from "./MigrationHint";
import { SessionTree } from "./SessionTree";
import "./shell.css";

const IS_MAC = typeof navigator !== "undefined" && navigator.userAgent.includes("Macintosh");

interface NavItem {
  to: string;
  label: string;
  icon: ReactNode;
}

const NAV_GROUPS: Array<{ label: string; items: NavItem[] }> = [
  {
    label: "工作台",
    items: [
      { to: "/knowledge", label: "知识库", icon: <BookOutlined /> },
    ],
  },
  {
    label: "能力",
    items: [
      { to: "/capabilities", label: "能力市场", icon: <AppstoreOutlined /> },
      { to: "/experts", label: "专家", icon: <TeamOutlined /> },
    ],
  },
];

// 设置入口在底部个人信息行（2026-11-23 用户裁定）；账号组只留计费与组织
const ACCOUNT_ITEMS: NavItem[] = [
  { to: "/billing", label: "计费与套餐", icon: <WalletOutlined /> },
];

export function AppShell({ children }: { children: ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const email = useAuthStore((s) => s?.email ?? "");
  const startDraft = useChatDraft();
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "n") {
        event.preventDefault();
        void startDraft();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [startDraft]);
  const location = useLocation();
  const { data: orgMe } = useQuery({
    queryKey: ["org-me"],
    queryFn: () => window.uwork.org.me(),
  });
  const hasOrg =
    orgMe !== undefined &&
    orgMe.status === 200 &&
    Boolean((orgMe.body as { organization?: unknown }).organization);
  const accountItems = hasOrg
    ? [...ACCOUNT_ITEMS, { to: "/organization", label: "我的组织", icon: <BankOutlined /> }]
    : ACCOUNT_ITEMS;
  const inChat = location.pathname.startsWith("/chat");

  const renderItem = (item: NavItem) => (
    <NavLink
      key={item.to}
      to={item.to}
      className={({ isActive }) => `uw-nav-item${isActive ? " uw-nav-item-active" : ""}`}
      title={collapsed ? item.label : undefined}
    >
      <span className="uw-nav-icon">{item.icon}</span>
      {!collapsed && <span className="uw-nav-label">{item.label}</span>}
    </NavLink>
  );

  return (
    <div className="uw-shell uw-recipe-shell">
      <aside className={`uw-sidebar uw-recipe-nav${collapsed ? " uw-sidebar-collapsed" : ""}`}>
        <div className={`uw-side-top uw-drag${IS_MAC ? " uw-side-top-mac" : ""}`}>
          <button
            type="button"
            className="uw-collapse-btn"
            aria-label={collapsed ? "展开侧栏" : "折叠侧栏"}
            onClick={() => setCollapsed((v) => !v)}
          >
            {collapsed ? <RightOutlined /> : <LeftOutlined />}
          </button>
        </div>
        <div className="uw-brand">
          <BrandSeal size={collapsed ? 26 : 30} />
          {!collapsed && (
            <div className="uw-brand-text">
              <span className="uw-brand-name">UWork</span>
              <span className="uw-brand-sub">政务文档工作台</span>
            </div>
          )}
        </div>
        <button
          type="button"
          className={`uw-newchat${inChat ? " uw-newchat-current" : ""}`}
          // 「新会话」＝每次新建会话（fresh；各落按会话默认空间，US-CLI-16）——
          // 此前复用最近会话，实机上永远只有一条会话（2026-11-23 审核轮复核修复）
          onClick={() => void startDraft()}
          title="新会话"
        >
          <PlusOutlined />
          {!collapsed && <span>新会话</span>}
        </button>
        <SessionTree collapsed={collapsed} />
        <nav className="uw-nav" aria-label="主导航">
          {NAV_GROUPS.map((group) => (
            <div key={group.label} className="uw-nav-group">
              {!collapsed && <div className="uw-nav-group-label">{group.label}</div>}
              {group.items.map(renderItem)}
            </div>
          ))}
          <div className="uw-nav-group">
            {!collapsed && <div className="uw-nav-group-label">账号</div>}
            {accountItems.map(renderItem)}
          </div>
        </nav>
        <div className="uw-side-foot">
          <span className="uw-avatar" aria-hidden="true">
            {email.slice(0, 1).toUpperCase() || "U"}
          </span>
          {!collapsed && (
            <Tooltip title={email} placement="top">
              <span className="uw-account-email">{email}</span>
            </Tooltip>
          )}
          <NavLink
            to="/settings"
            aria-label="设置"
            title={collapsed ? "设置" : undefined}
            className={({ isActive }) =>
              `uw-foot-settings${isActive ? " uw-foot-settings-active" : ""}`
            }
          >
            <SettingOutlined />
          </NavLink>
        </div>
      </aside>
      <div className="uw-main uw-recipe-canvas">
        <OfflineBanner />
        <MigrationHint />
        {children}
      </div>
    </div>
  );
}
