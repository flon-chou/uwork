// 能力引用标签：复用真实能力图标资产（主进程取数）与类型默认图标，浅色品牌淡染、无背景砖。
import { useEffect, useState } from "react";
import { CapabilityDefaultIcon, capabilityDisplayType } from "./CapabilityDefaultIcon";
import type { CapabilityKind } from "../../../shared/chat-capabilities";

export function CapabilityChip({ kind, iconKey, name, title }: {
  kind: CapabilityKind;
  iconKey?: string;
  name: string;
  title?: string;
}) {
  const [asset, setAsset] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    if (!iconKey) return;
    void window.uwork?.capabilities?.iconDataUrl?.(iconKey).then((url) => {
      if (!cancelled) setAsset(url);
    });
    return () => { cancelled = true; };
  }, [iconKey]);
  return (
    <span className="uw-cap-chip" data-cap-kind={kind} title={title ?? name} tabIndex={0}>
      {asset !== null
        ? <img className="uw-cap-chip-icon" src={asset} alt="" aria-hidden="true" draggable={false} />
        : (
          <span className="uw-cap-chip-brick" aria-hidden="true">
            <CapabilityDefaultIcon type={capabilityDisplayType(kind)} size={14} />
          </span>
        )}
      <span className="uw-cap-chip-name">{name}</span>
    </span>
  );
}
