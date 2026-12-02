import { ApiOutlined, RobotOutlined } from "@ant-design/icons";
import { useState } from "react";
import "./model-icon.css";

export interface ModelIconProps {
  iconUrl?: string | null;
  size?: number;
  custom?: boolean;
  className?: string;
}

export function ModelIcon({
  iconUrl,
  size = 20,
  custom = false,
  className = "",
}: ModelIconProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
  const hasImage = iconUrl != null && failedUrl !== iconUrl;
  const showFallback = !hasImage || loadedUrl !== iconUrl;
  const FallbackIcon = custom ? ApiOutlined : RobotOutlined;

  return (
    <span
      className={`uw-model-icon${className ? ` ${className}` : ""}`}
      data-size={size}
      data-state={!hasImage ? "fallback" : loadedUrl === iconUrl ? "loaded" : "loading"}
      aria-hidden="true"
    >
      {showFallback && <FallbackIcon className="uw-model-icon-fallback" />}
      {hasImage && (
        <img
          key={iconUrl}
          src={iconUrl}
          alt=""
          aria-hidden="true"
          width={size}
          height={size}
          draggable={false}
          className={loadedUrl === iconUrl ? "is-loaded" : ""}
          onLoad={() => setLoadedUrl(iconUrl)}
          onError={() => setFailedUrl(iconUrl)}
        />
      )}
    </span>
  );
}
