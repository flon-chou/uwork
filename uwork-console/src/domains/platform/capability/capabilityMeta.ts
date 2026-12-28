import type {ReactNode} from 'react';
import {capabilityDefaultIconNode} from '@/components/capability/CapabilityDefaultIcon';
import type {Capability, CapabilityKind, CapabilityVersion} from '@/api/catalog';

export type CapabilityTab = 'plugins' | 'skills' | 'connectors';

export const CAPABILITY_TABS: ReadonlyArray<{
  tab: CapabilityTab;
  kind: CapabilityKind;
  label: string;
  createLabel: string;
  color: 'orange' | 'blue' | 'cyan';
  /** Tab 图标（四类内置 SVG 同源；连接器 Tab 固定 MCP，2026-12-04 Q3 裁定） */
  icon: ReactNode;
}> = [
  {tab: 'plugins', kind: 'plugin', label: '插件', createLabel: '新建插件', color: 'orange', icon: capabilityDefaultIconNode('plugin')},
  {tab: 'skills', kind: 'skill', label: '技能', createLabel: '新建技能', color: 'blue', icon: capabilityDefaultIconNode('skill')},
  {tab: 'connectors', kind: 'connector', label: '连接器', createLabel: '新建连接器', color: 'cyan', icon: capabilityDefaultIconNode('connector')},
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

/** 来源中文名（卡片与详情抽屉共用；manual=手动创建，其余为第三方来源）。 */
export const CAPABILITY_SOURCE_LABELS: Record<string, string> = {
  manual: '手动',
  skillhub: 'SkillHub',
  modelscope: '魔搭',
  mcp: 'MCP',
  openapi: 'OpenAPI',
};

export function capabilitySourceLabel(sourceType?: string | null): string {
  const key = sourceType ?? 'manual';
  return CAPABILITY_SOURCE_LABELS[key] ?? key;
}

/** 最新版本判定（卡片与详情抽屉共用）：已发布 → 草稿 → 首个版本。 */
export function latestCapabilityVersion(capability: Capability): CapabilityVersion | undefined {
  const versions = capability.versions ?? [];
  return versions.find(version => version.status === 'published')
    ?? versions.find(version => version.status === 'draft')
    ?? versions[0];
}

/** 图标解析入参共享：能力级 icon_key → 最新版本 icon_key → 品牌/上游 → 类型默认。 */
export function capabilityIconBinding(capability: Capability) {
  return {
    iconKey: capability.icon_key ?? null,
    versionIconKey: latestCapabilityVersion(capability)?.capability_json?.icon_key ?? null,
    sourceType: capability.source_type,
    kind: capability.kind,
  };
}
