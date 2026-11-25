import {
  ArrowLeftOutlined,
  InfoCircleOutlined,
  ImportOutlined,
  RobotOutlined,
  SkinOutlined,
} from "@ant-design/icons";
import { NavLink } from "react-router";

export type SettingsIcon = "skin" | "robot" | "cloud" | "info";
export type SettingsGroup = "偏好" | "应用";
export type SettingsSectionId = "appearance" | "models" | "data" | "about";

export const settingsSections = [
  { id: "appearance", label: "外观", icon: "skin", group: "偏好", description: "明度与界面外观，仅对本设备生效" },
  { id: "models", label: "模型", icon: "robot", group: "偏好", description: "逐模型的思考、显示与上下文窗口偏好" },
  { id: "data", label: "数据与迁移", icon: "cloud", group: "应用", description: "导入旧版本能力" },
  { id: "about", label: "关于与更新", icon: "info", group: "应用", description: "版本与更新通道" },
] as const;

export const settingsPath = (id: SettingsSectionId) => `/settings/${id}`;
export const SETTINGS_HOME = "/settings/models";

const ICONS = {
  skin: <SkinOutlined />,
  robot: <RobotOutlined />,
  cloud: <ImportOutlined />,
  info: <InfoCircleOutlined />,
};

export function SettingsNav({ onBack }: { onBack: () => void }) {
  const groups: SettingsGroup[] = ["偏好", "应用"];
  return (
    <nav className="uw-settings-nav" aria-label="设置导航">
      <button type="button" className="uw-settings-back" aria-label="返回应用" onClick={onBack}>
        <ArrowLeftOutlined />
        <span>返回应用</span>
      </button>
      {groups.map((group) => (
        <div key={group} className="uw-settings-nav-group">
          <div className="uw-settings-nav-group-label">{group}</div>
          {settingsSections.filter((section) => section.group === group).map((section) => (
            <NavLink key={section.id} to={settingsPath(section.id)} aria-label={section.label}
              className={({ isActive }) => `uw-nav-item${isActive ? " uw-nav-item-active" : ""}`}>
              <span className="uw-nav-icon">{ICONS[section.icon]}</span>
              <span className="uw-nav-label">{section.label}</span>
            </NavLink>
          ))}
        </div>
      ))}
    </nav>
  );
}
