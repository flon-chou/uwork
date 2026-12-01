import {ApiOutlined, AppstoreOutlined, ThunderboltOutlined} from '@ant-design/icons';
import type {CapabilityKind} from '@/api/catalog';

export type CapabilityTab = 'plugins' | 'skills' | 'connectors';

export const CAPABILITY_TABS: ReadonlyArray<{
  tab: CapabilityTab;
  kind: CapabilityKind;
  label: string;
  createLabel: string;
  color: 'orange' | 'blue' | 'cyan';
  /** Tab 图标（与能力卡默认回退图标同源，T10） */
  icon: typeof AppstoreOutlined;
}> = [
  {tab: 'plugins', kind: 'plugin', label: '插件', createLabel: '新建插件', color: 'orange', icon: AppstoreOutlined},
  {tab: 'skills', kind: 'skill', label: '技能', createLabel: '新建技能', color: 'blue', icon: ThunderboltOutlined},
  {tab: 'connectors', kind: 'connector', label: '连接器', createLabel: '新建连接器', color: 'cyan', icon: ApiOutlined},
];

export function isCapabilityTab(value: string | null): value is CapabilityTab {
  return CAPABILITY_TABS.some(item => item.tab === value);
}

export function capabilityTab(kind: CapabilityKind): CapabilityTab {
  return CAPABILITY_TABS.find(item => item.kind === kind)!.tab;
}

export function capabilityMeta(kind: CapabilityKind) {
  return CAPABILITY_TABS.find(item => item.kind === kind)!;
}
