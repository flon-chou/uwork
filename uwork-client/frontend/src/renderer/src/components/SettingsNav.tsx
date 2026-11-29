import {
  AppstoreOutlined,
  ArrowLeftOutlined,
  DatabaseOutlined,
  ImportOutlined,
  InboxOutlined,
  InfoCircleOutlined,
  RobotOutlined,
  SkinOutlined,
  TeamOutlined,
} from "@ant-design/icons";
import { NavLink } from "react-router";

export type SettingsIcon = "skin" | "robot" | "database" | "inbox" | "appstore" | "team" | "cloud" | "info";
export type SettingsGroup = "偏好" | "集成" | "工作空间" | "应用";
export interface SettingsSectionMeta {
  readonly id: SettingsSectionId;
  readonly label: string;
  /** 完整名（页面 H1 用；菜单保持短称） */
  readonly title?: string;
  readonly icon: SettingsIcon;
  readonly group: SettingsGroup;
  readonly description: string;
}

export type SettingsSectionId =
  | "appearance" | "models" | "capabilities" | "experts" | "memory" | "archive" | "data" | "about";

export const settingsSections: readonly SettingsSectionMeta[] = [
  { id: "appearance", label: "外观", icon: "skin", group: "偏好", description: "明度与界面外观，仅对本设备生效" },
  { id: "models", label: "模型", icon: "robot", group: "偏好", description: "平台模型与自定义模型；偏好在模型管理里调整" },
  { id: "capabilities", label: "我的能力", icon: "appstore", group: "集成", description: "管理本机已安装的插件、技能与连接器" },
  { id: "experts", label: "专家", icon: "team", group: "集成", description: "管理本机已安装的专家" },
  { id: "memory", label: "记忆", icon: "database", group: "工作空间", description: "按空间查看、删除与整理记忆" },
  { id: "archive", label: "归档", icon: "inbox", group: "工作空间", description: "查看与恢复已归档的工作空间和任务" },
  { id: "data", label: "数据与迁移", icon: "cloud", group: "应用", description: "导入旧版本能力" },
  { id: "about", label: "关于", title: "关于与更新", icon: "info", group: "应用", description: "版本与更新通道" },
] as const;

export const settingsPath = (id: SettingsSectionId) => `/settings/${id}`;
export const SETTINGS_HOME = "/settings/models";

const ICONS = {
  skin: <SkinOutlined />,
  robot: <RobotOutlined />,
  database: <DatabaseOutlined />,
  inbox: <InboxOutlined />,
  appstore: <AppstoreOutlined />,
  team: <TeamOutlined />,
  cloud: <ImportOutlined />,
  info: <InfoCircleOutlined />,
};

export function SettingsNav({ onBack }: { onBack: () => void }) {
  const groups: SettingsGroup[] = ["偏好", "集成", "工作空间", "应用"];
  return (
    <nav className="uw-settings-nav" aria-label="设置导航">
      <button type="button" className="uw-settings-back" aria-label="返回应用" onClick={onBack}>
        <ArrowLeftOutlined />
        <span>返回应用</span>
      </button>
      {groups.map((group) => (
        <div key={group} className="uw-settings-nav-group">
          <div className="uw-settings-nav-group-label" data-testid="settings-group-label">{group}</div>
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
