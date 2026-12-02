import CapabilityIcon, {type CapabilityKind} from '@/components/CapabilityIcon';

/**
 * @deprecated 图标砖已收敛至 CapabilityIcon 单源（A-3；D1/UI-15）：本组件仅作过渡别名，
 * 渲染委托 CapabilityIcon（无并行兜底、无文字图标）。`name` 仅为兼容既有调用保留（不再使用）；
 * 消费方（市场卡/第三方目录/魔搭 MCP 导入）随 B-2 改为直接使用 CapabilityIcon 后删除本文件。
 */
export default function MarketIconTile({
  iconKey,
  kind = 'plugin',
}: {
  iconKey?: string | null;
  /** 仅兼容旧调用（首字符兜底已按 UI-15 移除）。 */
  name?: string;
  kind?: CapabilityKind;
}) {
  return <CapabilityIcon iconKey={iconKey} kind={kind} size={36} className="mk-icon-tile" />;
}