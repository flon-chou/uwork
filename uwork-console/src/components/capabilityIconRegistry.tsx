// 能力图标解析注册面（A-3，D1/D4/UI-15）：icon_key 只拼本地资产读取面（禁远程 URL）。
// 解析顺序＝能力级 icon_key → 版本 icon_key → 已知发布者品牌图标 → 类型默认图标；
// 本模块只负责「键→资产 URL」的取回与缓存，失败返回 null 由 CapabilityIcon 回退类型默认。

import {fetchCapabilityIconObjectUrl} from '@/api/catalog';

/** 已知发布者品牌键（服务端注册表品牌键同源；品牌资产未入库时读取面 404 → 类型默认）。 */
const BRAND_BY_SOURCE: Readonly<Record<string, string>> = {
  skillhub: 'skillhub',
  modelscope: 'modelscope',
};

/** 来源→品牌图标键（未知来源返回 null，直接落类型默认）。 */
export function brandIconKey(sourceType?: string | null): string | null {
  if (!sourceType) return null;
  return BRAND_BY_SOURCE[sourceType] ?? null;
}

/** 同键只取一次（object URL 复用）；失败缓存 null，避免重复请求风暴。 */
const iconCache = new Map<string, Promise<string | null>>();

/** 取回图标资产 object URL；未注册/无权限/网络失败均解析为 null（调用方回退）。 */
export function loadCapabilityIcon(iconKey: string): Promise<string | null> {
  const cached = iconCache.get(iconKey);
  if (cached !== undefined) return cached;
  const pending = fetchCapabilityIconObjectUrl(iconKey).catch(() => null);
  iconCache.set(iconKey, pending);
  return pending;
}

/** 测试复位缓存（组件测试隔离用）。 */
export function resetCapabilityIconCache(): void {
  iconCache.clear();
}