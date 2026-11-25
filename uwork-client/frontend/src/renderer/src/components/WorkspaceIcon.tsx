import {
  BellOutlined,
  ExperimentOutlined,
  FileTextOutlined,
  FolderOutlined,
  PieChartOutlined,
  RobotOutlined,
  SolutionOutlined,
  TableOutlined,
} from "@ant-design/icons";

export const WORKSPACE_ICON_IDS = [
  "folder", "doc", "table", "chart", "seal", "robot", "bell", "experiment",
] as const;

export const WORKSPACE_COLOR_IDS = [
  "teal", "blue", "amber", "seal", "violet", "cyan", "rose", "slate",
] as const;

export const WORKSPACE_ICON_LABELS: Record<(typeof WORKSPACE_ICON_IDS)[number], string> = {
  folder: "文件夹",
  doc: "文档",
  table: "表格",
  chart: "图表",
  seal: "印章",
  robot: "机器人",
  bell: "铃铛",
  experiment: "实验",
};

export const WORKSPACE_COLOR_LABELS: Record<(typeof WORKSPACE_COLOR_IDS)[number], string> = {
  teal: "青绿",
  blue: "蓝色",
  amber: "琥珀",
  seal: "印章红",
  violet: "紫色",
  cyan: "青色",
  rose: "玫红",
  slate: "灰蓝",
};

const ICONS = {
  folder: FolderOutlined,
  doc: FileTextOutlined,
  table: TableOutlined,
  chart: PieChartOutlined,
  seal: SolutionOutlined,
  robot: RobotOutlined,
  bell: BellOutlined,
  experiment: ExperimentOutlined,
};

export interface WorkspaceIconProps {
  icon?: string | null;
  color?: string | null;
  className?: string;
}

export function WorkspaceIcon({ icon, color, className }: WorkspaceIconProps) {
  const Glyph = ICONS[icon as keyof typeof ICONS] ?? FolderOutlined;
  const tone = WORKSPACE_COLOR_IDS.includes(color as (typeof WORKSPACE_COLOR_IDS)[number])
    ? color
    : "teal";
  return (
    <span aria-hidden="true" className={["uw-ws-icon", `uw-ws-color-${tone}`, className].filter(Boolean).join(" ")}>
      <Glyph />
    </span>
  );
}
