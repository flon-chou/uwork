import {
  AppstoreOutlined, BankOutlined, LogoutOutlined, SettingOutlined,
} from "@ant-design/icons";
import { Button, Dropdown, Modal, Typography, message } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import { authStore } from "../authStore";
import { useDataRoot } from "../queries/identity";

export interface AccountMenuProps {
  email: string;
  accountId: string;
  hasOrg: boolean;
  memoryOnly?: boolean;
}

export function AccountMenu({ email, accountId, hasOrg, memoryOnly = false }: AccountMenuProps) {
  const navigate = useNavigate();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const { data: dataRoot } = useDataRoot();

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
      key: "account", type: "group" as const, label: (
        <div className="uw-account-info">
          <Typography.Text strong>{email}</Typography.Text>
          <Typography.Text type="secondary">账号 ID：{accountId}</Typography.Text>
          <Typography.Text type="secondary" ellipsis={{ tooltip: dataRoot ?? "…" }}>数据根：{dataRoot ?? "…"}</Typography.Text>
          {memoryOnly && <Typography.Text type="warning">仅本次登录有效，退出后需重新登录。</Typography.Text>}
        </div>
      ),
    },
    ...(hasOrg ? [{ key: "org", icon: <BankOutlined />, label: "我的组织", onClick: () => navigate("/organization") }] : []),
    { key: "library", icon: <AppstoreOutlined />, label: "我的能力", onClick: () => navigate("/library") },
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
    </>
  );
}
