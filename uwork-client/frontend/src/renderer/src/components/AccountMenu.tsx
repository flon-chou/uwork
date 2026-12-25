import {
  BarChartOutlined, BankOutlined, BgColorsOutlined, CheckOutlined,
  FileTextOutlined, LogoutOutlined, RocketOutlined, SettingOutlined, UserOutlined,
} from "@ant-design/icons";
import { App, Dropdown, Modal, Tooltip, Typography, type MenuProps } from "antd";
import { useRef, useState } from "react";
import { useNavigate } from "react-router";
import { authStore } from "../authStore";
import { appearanceStore, useAppearanceFontSize, useAppearanceSelection } from "../appearanceStore";
import { themeById } from "../theme/registry";
import { AppearanceGallery } from "./AppearanceGallery";
import type { AppearanceFontSize, AppearanceSelection } from "../../../shared/appearance";

/** 账户浮窗（2026-11-30 参考旧仓 workdeck 整改）：身份块＝头像＋姓名/邮箱进菜单头块，
    与触发钮同一身份口径；退出登录以分割线独立成段。
    中部顺序按语义分组：应用偏好（设置/外观——外观为二级子菜单三行：语言置灰占位、
    主题开画廊弹窗、字体大小三级档位）→
    计费（套餐升级/使用统计，走设置中心计费页页签深链 ?tab=plans / ?tab=usage）→
    账号（我的组织）→ 信息占位（更新日志置灰、沉底）。 */
export interface AccountMenuProps {
  email: string;
  displayName?: string;
  hasOrg: boolean;
  memoryOnly?: boolean;
}

/** 字号三档（对话区基准 13/14/16px；仅对话区缩放，界面其余字号不动）。 */
const FONT_SIZE_OPTIONS: Array<{ key: AppearanceFontSize; label: string; px: string }> = [
  { key: "small", label: "小", px: "13px" },
  { key: "standard", label: "标准", px: "14px" },
  { key: "large", label: "大", px: "16px" },
];

/** 菜单维度行：左维度名（弱化）＋右当前值（正文），外观子菜单三行共用。 */
function MenuDimensionRow({ label, value }: { label: string; value: string }) {
  return (
    <span className="uw-menu-dim-row">
      <span className="uw-menu-dim-label">{label}</span>
      <span className="uw-menu-dim-value">{value}</span>
    </span>
  );
}

/** 语言行：多语言架构未建，置灰占位（未知态展示纪律：置灰不隐藏）＋Tooltip 说明。 */
function LanguageRow() {
  return (
    <Tooltip title="即将上线">
      <span className="uw-menu-dim-row uw-menu-dim-row-disabled">
        <span className="uw-menu-dim-label">语言</span>
        <span className="uw-menu-dim-value">简体中文</span>
      </span>
    </Tooltip>
  );
}

/** 当前字号档名（标准档为缺省值域外的兜底）。 */
function fontSizeLabelOf(size: AppearanceFontSize): string {
  return FONT_SIZE_OPTIONS.find((option) => option.key === size)?.label ?? "标准";
}

/** 当前主题展示名（跟随系统不进注册表，单独给名）。 */
function themeNameOf(selection: AppearanceSelection): string {
  return selection === "system" ? "跟随系统" : themeById(selection).name;
}

export function AccountMenu({ email, displayName, hasOrg, memoryOnly = false }: AccountMenuProps) {
  const { message } = App.useApp();
  const navigate = useNavigate();
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const [themeOpen, setThemeOpen] = useState(false);
  const loggingOutRef = useRef(false);
  const selection = useAppearanceSelection();
  const fontSize = useAppearanceFontSize();
  const name = displayName || email;

  const logout = async () => {
    // 状态更新是异步的；用 ref 兜住同一帧内的重复点击，避免并行清理与重复跳转。
    if (loggingOutRef.current) return;
    loggingOutRef.current = true;
    setLoggingOut(true);
    try {
      const result = await window.uwork.auth.logout();
      if (!result.logged_out) throw new Error("本地登出未完成");
      setLogoutOpen(false);
      // authStore 通知会同步取消/移除账号级查询缓存；跳转前不留上一账号数据。
      authStore.set(null);
      authStore.setRestoreStatus("logged_out");
      navigate("/login", {replace: true});
      if (!result.remote_confirmed) {
        message.warning("已退出登录，服务端会话撤销暂未确认");
      }
    } catch {
      // 仅失败时解锁重试；成功路径随即卸载账户菜单，不在跳转后重置状态。
      loggingOutRef.current = false;
      setLoggingOut(false);
      message.error("退出失败，请稍后重试");
    }
  };

  /** 字号切换：即时生效并持久化，保存失败回滚到原档并提示（与外观选择同机制）。 */
  const chooseFontSize = (next: AppearanceFontSize) => {
    if (next === fontSize) return;
    const previous = fontSize;
    appearanceStore.setFontSize(next);
    const save = window.uwork.settings.setFontSize;
    if (save === undefined) return;
    void save(next).catch(() => {
      appearanceStore.setFontSize(previous);
      message.error("字体大小保存失败，请稍后重试");
    });
  };

  const items: MenuProps["items"] = [
    {
      key: "identity",
      type: "group" as const,
      label: (
        <div className="uw-account-identity">
          <span className="uw-account-identity-avatar" aria-hidden="true"><UserOutlined /></span>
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
      popupClassName: "uw-account-appearance",
      children: [
        { key: "appearance-language", disabled: true, label: <LanguageRow /> },
        {
          key: "appearance-theme",
          label: <MenuDimensionRow label="主题" value={themeNameOf(selection)} />,
          onClick: () => setThemeOpen(true),
        },
        {
          key: "appearance-font-size",
          label: <MenuDimensionRow label="字体大小" value={fontSizeLabelOf(fontSize)} />,
          popupClassName: "uw-account-font-size",
          children: FONT_SIZE_OPTIONS.map((option) => ({
            key: `font-size-${option.key}`,
            label: (
              <span className="uw-menu-font-option">
                <span>{option.label}</span>
                <span className="uw-menu-font-px">{option.px}</span>
              </span>
            ),
            // 当前档勾选占图标槽，未选中档隐藏保位（不靠内联样式，走 class 开关）
            icon: (
              <CheckOutlined aria-hidden className={`uw-menu-check${option.key === fontSize ? "" : " uw-menu-check-off"}`} />
            ),
            "data-uw-current": option.key === fontSize ? "on" : undefined,
            onClick: () => chooseFontSize(option.key),
          })),
        },
      ],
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
          <span className="uw-avatar" aria-hidden="true"><UserOutlined /></span>
          <span className="uw-account-name">{name}</span>
        </button>
      </Dropdown>
      <Modal
        open={logoutOpen}
        title="确认退出登录"
        okText="退出"
        cancelText="取消"
        confirmLoading={loggingOut}
        closable={!loggingOut}
        keyboard={!loggingOut}
        mask={{closable: !loggingOut}}
        okButtonProps={{danger: true}}
        cancelButtonProps={{disabled: loggingOut, autoFocus: true}}
        onOk={() => void logout()}
        onCancel={() => { if (!loggingOutRef.current) setLogoutOpen(false); }}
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
