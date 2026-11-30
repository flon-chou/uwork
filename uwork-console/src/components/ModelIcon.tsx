import {RobotOutlined} from '@ant-design/icons';
import {useState} from 'react';

export interface ModelIconProps {
  iconUrl?: string | null;
  size?: number;
  className?: string;
}

export default function ModelIcon({
  iconUrl,
  size = 20,
  className = '',
}: ModelIconProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const showFallback = !iconUrl || failedUrl === iconUrl;

  return (
    <span
      className={`model-icon${className ? ` ${className}` : ''}`}
      data-size={size}
      aria-hidden="true">
      {showFallback ? (
        <RobotOutlined />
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
