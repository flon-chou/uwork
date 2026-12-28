import type {ReactNode} from 'react';
import {capabilityDefaultIconNode} from '@/components/capability/CapabilityDefaultIcon';
import type {
  Capability,
  CapabilityKind,
  CapabilityStatus,
  CapabilityVersion,
} from '@/api/catalog';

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

/** 操作门禁结论：禁用必须带原因，供按钮 Tooltip 展示。 */
export interface CapabilityGate {
  allowed: boolean;
  reason: string | null;
}

function allow(): CapabilityGate {
  return {allowed: true, reason: null};
}

function deny(reason: string): CapabilityGate {
  return {allowed: false, reason};
}

/** 操作 gating 单源（卡片/抽屉/编辑器/版本弹窗共用；状态规则只在此维护）。 */
export function canEditContent(
  status: CapabilityStatus,
  kind: CapabilityKind,
  _hasDraft = false,
): CapabilityGate {
  if (status === 'retired') {
    if (kind === 'skill') return deny('该技能已下架，不能编辑或发布草稿');
    if (kind === 'connector') return deny('该连接器已下架，不能编辑连接');
    return deny('该插件已下架，不能上传新版');
  }
  return allow();
}

export function canEditInfo(
  _status: CapabilityStatus,
  _kind: CapabilityKind,
  _hasDraft = false,
): CapabilityGate {
  return allow();
}

export function canUploadVersion(
  status: CapabilityStatus,
  kind: CapabilityKind,
  _hasDraft = false,
): CapabilityGate {
  return status === 'retired'
    ? deny(`该${capabilityMeta(kind).label}已下架，不能上传新版`)
    : allow();
}

export function canPublish(
  status: CapabilityStatus,
  kind: CapabilityKind,
  hasDraft: boolean,
): CapabilityGate {
  if (status === 'retired') {
    return deny(`该${capabilityMeta(kind).label}已下架，不能发布草稿`);
  }
  if (!hasDraft) {
    return deny('暂无可发布的草稿版本');
  }
  return allow();
}

export function canRetire(
  status: CapabilityStatus,
  kind: CapabilityKind,
  _hasDraft = false,
): CapabilityGate {
  const label = capabilityMeta(kind).label;
  if (status === 'published') return allow();
  if (status === 'retired') return deny(`该${label}已下架，无需重复下架`);
  return deny(`该${label}尚未发布，无法下架`);
}

export function canDelete(
  status: CapabilityStatus,
  _kind: CapabilityKind,
  _hasDraft = false,
): CapabilityGate {
  return status === 'published' ? deny('含已发布版本，须先下架再删除') : allow();
}

export function canRefreshUpstream(
  status: CapabilityStatus,
  _kind: CapabilityKind,
  _hasDraft = false,
): CapabilityGate {
  return status === 'retired' ? deny('该能力已下架，不能从上游刷新') : allow();
}
