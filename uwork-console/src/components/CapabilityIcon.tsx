import {theme} from 'antd';
import {useEffect, useState} from 'react';
import {useThemeMode} from '@/theme/ThemeProvider';
import {brandIconKey, loadCapabilityIcon, loadExternalIcon} from './capabilityIconRegistry';
import CapabilityDefaultIcon, {
  capabilityDisplayType,
} from './capability/CapabilityDefaultIcon';

export type CapabilityKind = 'plugin' | 'skill' | 'connector';

export interface CapabilityIconProps {
  /** 能力级 icon_key（V15 展示字段；解析第一层） */
  iconKey?: string | null;
  /** 版本级 icon_key（capability_json.icon_key；能力级缺省时回退） */
  versionIconKey?: string | null;
  /** 能力级来源（品牌图标层；openapi 同时决定连接器默认图标，2026-12-04 D3） */
  sourceType?: string | null;
  /** 外部目录浏览代理取图（§3.17 2026-12-05 裁定；键层全缺省时消费） */
  externalRef?: {source: string; externalId: string} | null;
  kind: CapabilityKind;
  size?: number;
  className?: string;
}

/**
 * 能力图标单源组件（console-ui §6 / §7.4 / UI-15，2026-12-02 D1/D5；2026-12-04 D3/F2）：
 * 解析顺序＝能力级 icon_key → 版本 icon_key → 品牌图标 → 外部浏览代理 → 类型默认图标。
 * 两态渲染（2026-12-04 F2）：解析到资产/品牌图标→`<img>` 直渲、占满图标位、无背景/无内边距/
 * 不强制圆角裁切；回退四类默认 SVG→保留主题软底图标砖（单色字形需衬托，暗色前景机制不变）。
 * 资产经图标资产读取面（GET /api/v1/capability-icons/{key}）三端同源消费，
 * 加载失败或缺失自动回退类型默认，禁文字图标、无破图。
 */
export default function CapabilityIcon({
  iconKey,
  versionIconKey,
  sourceType,
  externalRef,
  kind,
  size = 40,
  className = '',
}: CapabilityIconProps) {
  const {token} = theme.useToken();
  const {resolved} = useThemeMode();
  const [src, setSrc] = useState<string | null>(null);
  const candidates = [iconKey, versionIconKey, brandIconKey(sourceType)].filter(
    (key, index, all): key is string => Boolean(key) && all.indexOf(key) === index,
  );
  const candidateKey = candidates.join('|');
  const externalKey = externalRef ? `${externalRef.source}|${externalRef.externalId}` : '';
  const displayType = capabilityDisplayType(kind, sourceType);

  useEffect(() => {
    if (!candidateKey && !externalKey) {
      setSrc(null);
      return;
    }
    let cancelled = false;
    setSrc(null);
    void (async () => {
      for (const key of candidateKey.split('|')) {
        if (!key) continue;
        const url = await loadCapabilityIcon(key);
        if (cancelled) return;
        if (url) {
          setSrc(url);
          return;
        }
      }
      if (externalKey) {
        const [source, externalId] = externalKey.split('|');
        const url = await loadExternalIcon(source, externalId);
        if (cancelled) return;
        if (url) {
          setSrc(url);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [candidateKey, externalKey]);

  const asset = src !== null;
  return (
    <span
      className={`capability-icon capability-icon--${asset ? 'asset' : 'default'}${className ? ` ${className}` : ''}`}
      aria-hidden="true"
      style={{
        display: 'inline-flex',
        width: size,
        height: size,
        flex: 'none',
        alignItems: 'center',
        justifyContent: 'center',
        // 资产图标直渲：无底、无边距、不裁切不强制圆角；默认 SVG 保留软底砖
        overflow: asset ? 'visible' : 'hidden',
        borderRadius: asset ? 0 : token.borderRadiusLG,
        background: asset ? 'transparent' : token.colorPrimaryBg,
        // O-2：暗色默认字形取浅色文本 token（与 Tab/客户端同档），浅色保持品牌前景
        color: resolved === 'dark' ? token.colorText : token.colorPrimary,
        fontSize: Math.round(size / 2),
      }}>
      {asset ? (
        <img
          src={src}
          alt=""
          aria-hidden="true"
          draggable={false}
          onError={() => setSrc(null)}
          style={{
            width: '100%',
            height: '100%',
            objectFit: 'contain',
            padding: 0,
            borderRadius: 0,
          }}
        />
      ) : (
        <CapabilityDefaultIcon type={displayType} size={Math.round(size * 0.66)} />
      )}
    </span>
  );
}