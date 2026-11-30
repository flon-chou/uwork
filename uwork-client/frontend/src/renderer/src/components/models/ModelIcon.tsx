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
  const showFallback = !iconUrl || failedUrl === iconUrl;
  const FallbackIcon = custom ? ApiOutlined : RobotOutlined;

  return (
    <span
      className={`uw-model-icon${className ? ` ${className}` : ""}`}
      data-size={size}
      aria-hidden="true"
    >
      {showFallback ? (
        <FallbackIcon />
      ) : (
        <img
          src={iconUrl}
          alt=""
          aria-hidden="true"
          width={size}
          height={size}
          draggable={false}
          onError={() => setFailedUrl(iconUrl)}
        />
      )}
    </span>
  );
}
