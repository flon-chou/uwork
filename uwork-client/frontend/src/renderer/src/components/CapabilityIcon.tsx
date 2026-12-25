// 能力图标统一解析与渲染（2026-12-25 版式整改轮）：
// 资产图标经主进程桥读取（能力级 icon_key → 版本 capability_json.icon_key → 类型默认 SVG）；
// 换键时旧图标不残留（状态携带键），取图失败回退类型默认（禁文字图标）。
// 市场发现页、详情整页与「我的能力」页共用本模块，避免三处各持一份取数与缓存。

import { useEffect, useRef, useState } from "react";
import { CapabilityDefaultIcon, capabilityDisplayType } from "./CapabilityDefaultIcon";
import type { CapabilityMarketItem } from "../queries/capabilities";

/** 资产图标键解析（能力级 icon_key → 版本 capability_json.icon_key）。 */
export function capabilityIconKey(item: CapabilityMarketItem): string | null {
  if (typeof item.icon_key === "string" && item.icon_key !== "") return item.icon_key;
  const manifest = item.versions[0]?.capability_json;
  const versionKey = manifest?.["icon_key"];
  return typeof versionKey === "string" && versionKey !== "" ? versionKey : null;
}

/** 图标资产缓存（渲染层内存；键 → 数据 URL），同键不重复取数。 */
const iconDataUrlCache = new Map<string, string>();
/** 渲染层缓存上限（超限淘汰最早条目，避免长会话无限增长）。 */
const ICON_CACHE_LIMIT = 64;

function cacheIconDataUrl(iconKey: string, dataUrl: string): void {
  if (iconDataUrlCache.size >= ICON_CACHE_LIMIT) {
    const oldest = iconDataUrlCache.keys().next().value;
    if (oldest !== undefined) iconDataUrlCache.delete(oldest);
  }
  iconDataUrlCache.set(iconKey, dataUrl);
}

/** 取资产图标数据 URL（主进程桥 capabilities:iconDataUrl）；无键/失败＝null。 */
export function useIconDataUrl(iconKey: string | null): string | null {
  // 状态携带键——URL 与所属键同存，换键后首个渲染期即回退类型默认（消除残留一帧）
  const [state, setState] = useState<{key: string; url: string} | null>(() => {
    if (iconKey === null) return null;
    const cached = iconDataUrlCache.get(iconKey);
    return cached === undefined ? null : {key: iconKey, url: cached};
  });
  // 请求代际——旧键的迟到响应不得覆盖新键状态
  const requestedKey = useRef<string | null>(iconKey);
  useEffect(() => {
    requestedKey.current = iconKey;
    if (iconKey === null) {
      setState(null);
      return;
    }
    const cached = iconDataUrlCache.get(iconKey);
    if (cached !== undefined) {
      setState({key: iconKey, url: cached});
      return;
    }
    // 换到未缓存的新键时先清空——不残留上一枚图标，等待新资产（期间回退类型默认）
    setState(null);
    let alive = true;
    void (async () => {
      try {
        const url = await window.uwork.capabilities.iconDataUrl(iconKey);
        if (typeof url !== "string" || !url.startsWith("data:image/")) return;
        cacheIconDataUrl(iconKey, url);
        if (alive && requestedKey.current === iconKey) setState({key: iconKey, url});
      } catch {
        // 取图失败（桥不可用/网络异常）：回退类型默认图标，不静默破图
      }
    })();
    return () => {
      alive = false;
    };
  }, [iconKey]);
  return state !== null && state.key === iconKey ? state.url : null;
}

/** 能力图标位（资产直渲／类型默认兜底；资产态无底色、无内边距、不裁切）。 */
export function CapabilityAssetIcon({
  iconKey,
  kind,
  sourceType,
  glyphSize = 24,
  className,
}: {
  iconKey: string | null;
  kind: string;
  sourceType?: string | null;
  glyphSize?: number;
  className?: string;
}) {
  const dataUrl = useIconDataUrl(iconKey);
  const asset = dataUrl !== null;
  return (
    <span
      className={`${className ?? ""} uw-capability-icon--${asset ? "asset" : "default"}`}
      aria-hidden="true"
    >
      {asset
        ? <img src={dataUrl} alt="" draggable={false}
          /* style-dynamic：资产图标铺满图标位 */
          style={{width: "100%", height: "100%", objectFit: "contain"}} />
        : <CapabilityDefaultIcon
            type={capabilityDisplayType(kind, sourceType)}
            size={glyphSize}
          />}
    </span>
  );
}