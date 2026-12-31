import {
  ArrowLeftOutlined,
  BellOutlined,
  FolderOutlined,
  ImportOutlined,
  InboxOutlined,
  InfoCircleOutlined,
  SettingOutlined,
  SkinOutlined,
  TeamOutlined,
  UserOutlined,
  WalletOutlined,
} from "@ant-design/icons";
import { NavLink } from "react-router";
import { IconCapability } from "./ui/CapabilityIcon";
import { IconHook } from "./ui/HookIcon";
import { IconMemory } from "./ui/MemoryIcon";
import { IconModel } from "./ui/ModelIcon";
import { IconShortcut } from "./ui/ShortcutIcon";

export type SettingsIcon =
  | "general" | "wallet" | "skin" | "shortcut" | "bell" | "model" | "memory"
  | "capability" | "hook" | "team" | "user" | "storage" | "inbox" | "cloud" | "info";
export type SettingsGroup = "通用" | "模型与能力" | "数据与安全" | "账单";
export interface SettingsSectionMeta {
  readonly id: SettingsSectionId;
  readonly label: string;
  /** 完整名（页面 H1 用；菜单保持短称） */
  readonly title?: string;
  readonly icon: SettingsIcon;
  /** 缺省＝末位独立项（关于） */
  readonly group?: SettingsGroup;
  readonly description: string;
}

export type SettingsSectionId =
  | "general" | "billing" | "appearance" | "shortcuts" | "notifications" | "models"
  | "capabilities" | "hooks" | "experts" | "personal-preference" | "memory" | "storage" | "archive" | "data" | "about";

export const settingsSections: readonly SettingsSectionMeta[] = [
  { id: "general", label: "通用", title: "通用", icon: "general", group: "通用", description: "关闭行为、开机启动与对话展示" },
  { id: "appearance", label: "外观", icon: "skin", group: "通用", description: "主题库与明度：默认浅色/深色、跟随系统与壁纸主题，仅对本设备生效" },
  { id: "shortcuts", label: "快捷键", icon: "shortcut", group: "通用", description: "命令键位、冲突检查与发送方式，仅在应用内生效" },
  { id: "notifications", label: "通知", icon: "bell", group: "通用", description: "通知类型、免打扰时段与测试通知" },
  { id: "models", label: "模型", icon: "model", group: "模型与能力", description: "自定义模型" },
  { id: "capabilities", label: "我的能力", icon: "capability", group: "模型与能力", description: "管理本机已安装的插件、技能与连接器" },
  { id: "hooks", label: "Hooks", title: "Hooks", icon: "hook", group: "模型与能力", description: "查看与管理用户级与插件的钩子" },
  { id: "experts", label: "专家", icon: "team", group: "模型与能力", description: "管理本机已安装的专家" },
  { id: "personal-preference", label: "个人偏好", icon: "user", group: "模型与能力", description: "设置所有对话默认遵循的回答风格与个人背景" },
  { id: "memory", label: "记忆", icon: "memory", group: "模型与能力", description: "查看、编辑、新建、整理与清空长期记忆" },
  { id: "storage", label: "存储", icon: "storage", group: "数据与安全", description: "应用数据目录与新任务的默认文件位置" },
  { id: "data", label: "本地数据", title: "本地数据", icon: "cloud", group: "数据与安全", description: "缓存、临时文件、历史日志与当前账号本地数据" },
  { id: "archive", label: "归档", icon: "inbox", group: "数据与安全", description: "查看与恢复已归档的工作空间和任务" },
  { id: "billing", label: "套餐明细", title: "计费与套餐", icon: "wallet", group: "账单", description: "额度资源、积分记录与个人套餐" },
  { id: "about", label: "关于", title: "关于与更新", icon: "info", description: "版本与更新通道" },
] as const;

export const settingsPath = (id: SettingsSectionId) => `/settings/${id}`;
export const SETTINGS_HOME = "/settings/general";

const ICONS = {
  general: <SettingOutlined />,
  wallet: <WalletOutlined />,
  skin: <SkinOutlined />,
  shortcut: <IconShortcut />,
  bell: <BellOutlined />,
  model: <IconModel />,
  memory: <IconMemory />,
  inbox: <InboxOutlined />,
  capability: <IconCapability />,
  hook: <IconHook />,
  team: <TeamOutlined />,
  user: <UserOutlined />,
  storage: <FolderOutlined />,
  cloud: <ImportOutlined />,
  info: <InfoCircleOutlined />,
};

export function SettingsNav({ onBack }: { onBack: () => void }) {
  const groups: SettingsGroup[] = ["通用", "模型与能力", "数据与安全", "账单"];
  const renderItem = (section: SettingsSectionMeta) => (
    <NavLink key={section.id} to={settingsPath(section.id)} aria-label={section.label}
      className={({ isActive }) => `uw-nav-item${isActive ? " uw-nav-item-active" : ""}`}>
      <span className="uw-nav-icon">{ICONS[section.icon]}</span>
      <span className="uw-nav-label">{section.label}</span>
    </NavLink>
  );
  return (
    <nav className="uw-settings-nav" aria-label="设置导航">
      <button type="button" className="uw-settings-back" aria-label="返回应用" onClick={onBack}>
        <ArrowLeftOutlined />
        <span>返回应用</span>
      </button>
      {groups.map((group) => (
        <div key={group} className="uw-settings-nav-group">
          <div className="uw-settings-nav-group-label" data-testid="settings-group-label">{group}</div>
          {settingsSections.filter((section) => section.group === group).map(renderItem)}
        </div>
      ))}
      <div className="uw-settings-nav-tail">
        {settingsSections.filter((section) => section.group === undefined).map(renderItem)}
      </div>
    </nav>
  );
}
