import { BankOutlined, LogoutOutlined } from "@ant-design/icons";
import { Button, Dropdown, Modal, Segmented, Typography, message } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import { authStore } from "../authStore";
import { appearanceStore, useAppearanceMode, type AppearanceMode } from "../appearanceStore";

export interface AccountMenuProps {
  email: string;
  displayName?: string;
  hasOrg: boolean;
  memoryOnly?: boolean;
}

export function AccountMenu({ email, displayName, hasOrg, memoryOnly = false }: AccountMenuProps) {
  const navigate = useNavigate();
  const appearance = useAppearanceMode();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const name = displayName || email;

  const changeAppearance = (next: AppearanceMode) => {
    const previous = appearance;
    appearanceStore.set(next);
    const save = window.uwork.settings.setAppearance;
    if (save === undefined) return;
    void save(next).catch(() => {
      appearanceStore.set(previous);
      message.error("外观保存失败，请重试");
    });
  };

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

  const items = [
    {
      key: "account",
      type: "group" as const,
      label: (
        <div className="uw-account-info">
          <Typography.Text strong>{name}</Typography.Text>
          {displayName && <Typography.Text type="secondary">{email}</Typography.Text>}
          <Segmented
            size="small"
            block
            aria-label="外观"
            value={appearance}
            onChange={(value) => changeAppearance(value as AppearanceMode)}
            options={[
              { label: "浅色", value: "light" },
              { label: "深色", value: "dark" },
              { label: "跟随系统", value: "system" },
            ]}
          />
          {memoryOnly && <Typography.Text type="warning">仅本次登录有效，退出后需重新登录。</Typography.Text>}
        </div>
      ),
    },
    ...(hasOrg ? [{
      key: "org",
      icon: <BankOutlined aria-hidden />,
      label: "我的组织",
      onClick: () => navigate("/organization"),
    }] : []),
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
      <Dropdown menu={{ items }} trigger={["click"]} placement="topLeft">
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
    </>
  );
}
