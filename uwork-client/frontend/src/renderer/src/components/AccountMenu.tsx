import {
  BarChartOutlined, BankOutlined, BgColorsOutlined,
  FileTextOutlined, LogoutOutlined, RocketOutlined, SettingOutlined,
} from "@ant-design/icons";
import { Dropdown, Modal, Typography, message, type MenuProps } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import { authStore } from "../authStore";
import { AppearanceGallery } from "./AppearanceGallery";

/** 账户浮窗（2026-11-30 参考旧仓 workdeck 整改）：身份块＝头像＋姓名/邮箱进菜单头块，
    与触发钮同一身份口径；退出登录以分割线独立成段。
    中部顺序按语义分组：应用偏好（设置/外观——外观直开主题弹窗，明度与壁纸都在弹窗内选，
    2026-12-02 六轮反馈删子菜单快捷项）→
    计费（套餐升级/使用统计，走设置中心计费页页签深链 ?tab=plans / ?tab=usage）→
    账号（我的组织）→ 信息占位（更新日志置灰、沉底）。 */
export interface AccountMenuProps {
  email: string;
  displayName?: string;
  hasOrg: boolean;
  memoryOnly?: boolean;
}

export function AccountMenu({ email, displayName, hasOrg, memoryOnly = false }: AccountMenuProps) {
  const navigate = useNavigate();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const name = displayName || email;

  const logout = async () => {
    try {
      const result = await window.uwork.auth.logout();
      authStore.set(null);
      authStore.setRestoreStatus("logged_out");
      navigate("/login");
      if (!result.remote_confirmed) {
        message.warning("本地已退出，服务端会话撤销尚未确认");
      }
    } catch {
      message.error("退出失败，请稍后重试");
    }
  };

  const items: MenuProps["items"] = [
    {
      key: "identity",
      type: "group" as const,
      label: (
        <div className="uw-account-identity">
          <span className="uw-account-identity-avatar" aria-hidden="true">{name.slice(0, 1).toUpperCase() || "U"}</span>
          <div className="uw-account-identity-text">
            <div className="uw-account-identity-name">{name}</div>
            <div className="uw-account-identity-mail">{email}</div>
            {memoryOnly && <Typography.Text type="warning">仅本次登录有效，退出后需重新登录。</Typography.Text>}
          </div>
        </div>
      ),
    },
    { type: "divider" },
    // 顺序按语义分组（2026-11-30 用户裁定注意顺序合理性）：
    // 应用偏好（设置/外观）→ 计费（套餐升级/使用统计，同为设置中心计费页页签深链）→ 账号（我的组织）→ 信息占位（更新日志沉底）
    {
      key: "settings",
      icon: <SettingOutlined aria-hidden />,
      label: "设置",
      onClick: () => navigate("/settings"),
    },
    {
      key: "appearance",
      icon: <BgColorsOutlined aria-hidden />,
      label: "外观",
      onClick: () => setThemeOpen(true),
    },
    {
      key: "plans",
      icon: <RocketOutlined aria-hidden />,
      label: "套餐升级",
      // 设置中心计费页套餐页签深链（BillingPage ?tab=plans）
      onClick: () => navigate("/settings/billing?tab=plans"),
    },
    {
      key: "usage",
      icon: <BarChartOutlined aria-hidden />,
      label: "使用统计",
      // 设置中心计费页用量页签深链（BillingPage ?tab=usage）
      onClick: () => navigate("/settings/billing?tab=usage"),
    },
    ...(hasOrg ? [{
      key: "org",
      icon: <BankOutlined aria-hidden />,
      label: "我的组织",
      onClick: () => navigate("/organization"),
    }] : []),
    {
      key: "changelog",
      icon: <FileTextOutlined aria-hidden />,
      // 占位项：置灰不可点击（2026-11-30 用户裁定，更新日志链路未建）
      disabled: true,
      label: <span title="即将上线">更新日志</span>,
    },
    { type: "divider" },
    {
      key: "logout",
      icon: <LogoutOutlined aria-hidden />,
      danger: true,
      label: "退出登录",
      onClick: () => setLogoutOpen(true),
    },
  ];

  return (
    <>
      <Dropdown menu={{ items, selectable: false }} trigger={["click"]} placement="topLeft">
        <button type="button" className="uw-account-trigger" aria-label="账户菜单">
          <span className="uw-avatar" aria-hidden="true">{name.slice(0, 1).toUpperCase() || "U"}</span>
          <span className="uw-account-name">{name}</span>
        </button>
      </Dropdown>
      <Modal
        open={logoutOpen}
        title="确认退出登录"
        okText="退出"
        cancelText="取消"
        onOk={() => void logout()}
        onCancel={() => setLogoutOpen(false)}
      >
        退出后将清除本地凭据，需重新登录。
      </Modal>
      <Modal
        open={themeOpen}
        title="主题"
        footer={null}
        width={720}
        onCancel={() => setThemeOpen(false)}
      >
        <AppearanceGallery />
      </Modal>
    </>
  );
}
