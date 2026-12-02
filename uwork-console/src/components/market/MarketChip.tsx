// 市场标签 chip（22px 胶囊 / 11px）：类型/来源/版本/需授权等非状态语义共用；
// 状态语义仍走 StatusTag 注册表，避免两套状态口径。

import type {ReactNode} from 'react';

export type MarketChipTone = 'primary' | 'neutral' | 'muted' | 'success' | 'warning' | 'error';

export default function MarketChip({
  tone = 'neutral',
  children,
}: {
  tone?: MarketChipTone;
  children: ReactNode;
}) {
  return <span className={`mk-chip mk-chip--${tone}`}>{children}</span>;
}