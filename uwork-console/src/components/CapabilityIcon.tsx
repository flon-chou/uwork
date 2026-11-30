import {ApiOutlined, AppstoreOutlined, ThunderboltOutlined} from '@ant-design/icons';
import {theme} from 'antd';
import {useState} from 'react';
import {capabilityIconRegistry} from './capabilityIconRegistry';

export type CapabilityKind = 'plugin' | 'skill' | 'connector';

export interface CapabilityIconProps {
  iconKey?: string | null;
  kind: CapabilityKind;
  size?: number;
  className?: string;
}

const fallbackIcons = {
  plugin: AppstoreOutlined,
  skill: ThunderboltOutlined,
  connector: ApiOutlined,
} as const;

export default function CapabilityIcon({
  iconKey,
  kind,
  size = 40,
  className = '',
}: CapabilityIconProps) {
  const {token} = theme.useToken();
  const [failedIconKey, setFailedIconKey] = useState<string | null>(null);
  const iconSrc = iconKey ? capabilityIconRegistry[iconKey] : undefined;
  const FallbackIcon = fallbackIcons[kind];

  return (
    <span
      className={`capability-icon${className ? ` ${className}` : ''}`}
      aria-hidden="true"
      style={{
        display: 'inline-flex',
        width: size,
        height: size,
        flex: 'none',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        borderRadius: token.borderRadiusLG,
        background: token.colorPrimaryBg,
        color: token.colorPrimary,
        fontSize: Math.round(size / 2),
      }}>
      {iconSrc && failedIconKey !== iconKey ? (
        <img
          src={iconSrc}
          alt=""
          aria-hidden="true"
          draggable={false}
          onError={() => setFailedIconKey(iconKey ?? null)}
          style={{width: '100%', height: '100%', objectFit: 'contain'}}
        />
      ) : (
        <FallbackIcon />
      )}
    </span>
  );
}
