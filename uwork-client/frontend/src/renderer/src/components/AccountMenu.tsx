import { useQuery } from "@tanstack/react-query";
import {
  BankOutlined, LogoutOutlined, SettingOutlined, SkinOutlined,
} from "@ant-design/icons";
import { Button, Dropdown, Modal, Segmented, Typography, message } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import { authStore } from "../authStore";
import { appearanceStore } from "../appearanceStore";
import type { AppearanceMode } from "../theme";

export interface AccountMenuProps {
  email: string;
  accountId: string;
  hasOrg: boolean;
}

export function AccountMenu({ email, accountId, hasOrg }: AccountMenuProps) {
  const navigate = useNavigate();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [mode, setMode] = useState<AppearanceMode>("system");
  const { data: dataRoot } = useQuery({
    queryKey: ["data-root"], staleTime: Infinity, queryFn: () => window.uwork.app.dataRoot(),
  });

  const openAppearance = async () => {
    const result = await window.uwork.settings.getAppearance?.();
    if (result?.mode === "light" || result?.mode === "dark" || result?.mode === "system") {
      setMode(result.mode);
    }
    setAppearanceOpen(true);
  };
  const changeAppearance = (next: AppearanceMode) => {
    setMode(next);
    appearanceStore.set(next);
    void window.uwork.settings.setAppearance(next);
  };
  const logout = async () => {
    try {
      const result = await window.uwork.auth.logout();
      authStore.set(null);
      navigate("/login");
      if (!result.remote_confirmed) {
        message.warning("本地已退出，服务端会话撤销尚未确认");
      }
    } catch {
      message.error("退出失败，请稍后重试");
    }
  };

  const items = [
    {
      key: "account", type: "group" as const, label: (
        <div className="uw-account-info">
          <Typography.Text strong>{email}</Typography.Text>
          <Typography.Text type="secondary">账号 ID：{accountId}</Typography.Text>
          <Typography.Text type="secondary">数据根：{dataRoot ?? "…"}</Typography.Text>
        </div>
      ),
    },
    ...(hasOrg ? [{ key: "org", icon: <BankOutlined />, label: "我的组织", onClick: () => navigate("/organization") }] : []),
    { key: "appearance", icon: <SkinOutlined />, label: "外观", onClick: () => void openAppearance() },
    { key: "settings", icon: <SettingOutlined />, label: "设置", onClick: () => navigate("/settings") },
    { key: "logout", icon: <LogoutOutlined />, danger: true, label: "退出登录", onClick: () => setLogoutOpen(true) },
  ];

  return (
    <>
      <Dropdown menu={{ items }} trigger={["click"]} placement="topLeft">
        <button type="button" className="uw-account-trigger" aria-label="账户菜单">
          <span className="uw-avatar" aria-hidden="true">{email.slice(0, 1).toUpperCase() || "U"}</span>
          <span className="uw-account-email">{email}</span>
        </button>
      </Dropdown>
      <Modal open={logoutOpen} title="确认退出登录" okText="退出" cancelText="取消"
        onOk={() => void logout()} onCancel={() => setLogoutOpen(false)}>
        退出后将清除本地凭据，需重新登录。
      </Modal>
      <Modal open={appearanceOpen} title="外观" footer={null} onCancel={() => setAppearanceOpen(false)}>
        <Segmented aria-label="外观模式" value={mode} onChange={(value) => changeAppearance(value as AppearanceMode)}
          options={[{ label: "浅色", value: "light" }, { label: "深色", value: "dark" }, { label: "跟随系统", value: "system" }]} />
      </Modal>
    </>
  );
}
