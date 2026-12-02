import {ApiOutlined, AppstoreOutlined, ThunderboltOutlined} from '@ant-design/icons';
import {theme} from 'antd';
import {useEffect, useState} from 'react';
import {brandIconKey, loadCapabilityIcon} from './capabilityIconRegistry';

export type CapabilityKind = 'plugin' | 'skill' | 'connector';

export interface CapabilityIconProps {
  /** 能力级 icon_key（V15 展示字段；解析第一层） */
  iconKey?: string | null;
  /** 版本级 icon_key（capability_json.icon_key；能力级缺省时回退） */
  versionIconKey?: string | null;
  /** 能力级来源（品牌图标层；仅已知来源映射品牌键） */
  sourceType?: string | null;
  kind: CapabilityKind;
  size?: number;
  className?: string;
}

const fallbackIcons = {
  plugin: AppstoreOutlined,
  skill: ThunderboltOutlined,
  connector: ApiOutlined,
} as const;

/**
 * 能力图标单源组件（console-ui §6 / §7.4 / UI-15，2026-12-02 D1/D5）：
 * 解析顺序＝能力级 icon_key → 版本 icon_key → 品牌图标 → 类型默认图标；
 * 资产经图标资产读取面（GET /api/v1/capability-icons/{key}）三端同源消费，
 * 加载失败或缺失自动回退类型默认，禁文字图标、无破图。
 */
export default function CapabilityIcon({
  iconKey,
  versionIconKey,
  sourceType,
  kind,
  size = 40,
  className = '',
}: CapabilityIconProps) {
  const {token} = theme.useToken();
  const [src, setSrc] = useState<string | null>(null);
  const candidates = [iconKey, versionIconKey, brandIconKey(sourceType)].filter(
    (key, index, all): key is string => Boolean(key) && all.indexOf(key) === index,
  );
  const candidateKey = candidates.join('|');
  const FallbackIcon = fallbackIcons[kind];

  useEffect(() => {
    if (!candidateKey) {
      setSrc(null);
      return;
    }
    let cancelled = false;
    setSrc(null);
    void (async () => {
      for (const key of candidateKey.split('|')) {
        const url = await loadCapabilityIcon(key);
        if (cancelled) return;
        if (url) {
          setSrc(url);
          return;
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [candidateKey]);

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
      {src ? (
        <img
          src={src}
          alt=""
          aria-hidden="true"
          draggable={false}
          onError={() => setSrc(null)}
          style={{width: '100%', height: '100%', objectFit: 'contain'}}
        />
      ) : (
        <FallbackIcon />
      )}
    </span>
  );
}