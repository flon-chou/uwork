import {
  BookOutlined,
  CalendarOutlined,
  ClockCircleOutlined,
  CloudOutlined,
  FileTextOutlined,
  FolderOutlined,
  HistoryOutlined,
  MedicineBoxOutlined,
  MoonOutlined,
  NotificationOutlined,
  PhoneOutlined,
  PictureOutlined,
  QuestionCircleOutlined,
  RadarChartOutlined,
  ReconciliationOutlined,
  SolutionOutlined,
  SunOutlined,
  TableOutlined,
  VideoCameraOutlined,
} from "@ant-design/icons";
import type { ReactNode } from "react";

/** 内置模板图标键 → 线性图标（键集以内核模板目录为准）。 */
const TEMPLATE_ICONS: Record<string, ReactNode> = {
  news: <NotificationOutlined />,
  book: <BookOutlined />,
  moon: <MoonOutlined />,
  doc: <FileTextOutlined />,
  film: <VideoCameraOutlined />,
  history: <HistoryOutlined />,
  question: <QuestionCircleOutlined />,
  phone: <PhoneOutlined />,
  hospital: <MedicineBoxOutlined />,
  briefcase: <SolutionOutlined />,
  calendar: <CalendarOutlined />,
  image: <PictureOutlined />,
  cloud: <CloudOutlined />,
  radar: <RadarChartOutlined />,
  folder: <FolderOutlined />,
  sun: <SunOutlined />,
  table: <TableOutlined />,
  receipt: <ReconciliationOutlined />,
};

export function templateIcon(key: string): ReactNode {
  return TEMPLATE_ICONS[key] ?? <ClockCircleOutlined />;
}
