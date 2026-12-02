// 市场图标砖（36×36 / r10 / 品牌淡底）：已登记 icon_key 渲染本地资产，
// 否则回退名称首字符（中文取首字、英文取首字母大写）——不虚构品牌图形。

import {useState} from 'react';
import {capabilityIconRegistry} from '@/components/capabilityIconRegistry';

export default function MarketIconTile({
  iconKey,
  name,
}: {
  iconKey?: string | null;
  name: string;
}) {
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const src = iconKey ? capabilityIconRegistry[iconKey] : undefined;
  const letter = (name.trim().slice(0, 1) || '·').toUpperCase();

  return (
    <span className="mk-icon-tile" aria-hidden="true">
      {src && failedKey !== iconKey ? (
        <img
          src={src}
          alt=""
          draggable={false}
          onError={() => setFailedKey(iconKey ?? null)}
        />
      ) : (
        letter
      )}
    </span>
  );
}