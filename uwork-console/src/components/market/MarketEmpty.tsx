// 市场空态：虚线 zone + 简洁插图 + 文案 + 行动钮（栅格整行铺满）。

import type {ReactNode} from 'react';

export default function MarketEmpty({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="mk-empty" role="status">
      <svg className="mk-empty-art" viewBox="0 0 64 64" fill="none" aria-hidden="true">
        <rect
          x="10"
          y="14"
          width="36"
          height="30"
          rx="6"
          fill="var(--mk-primary-soft)"
          stroke="currentColor"
          strokeOpacity="0.35"
        />
        <rect
          x="18"
          y="20"
          width="36"
          height="30"
          rx="6"
          fill="var(--mk-bg-container)"
          stroke="currentColor"
          strokeOpacity="0.55"
        />
        <path d="M26 30h20M26 36h14" stroke="currentColor" strokeOpacity="0.55" strokeLinecap="round" />
        <path
          d="M50 14v8M46 18h8"
          stroke="var(--mk-primary-text)"
          strokeWidth="2"
          strokeLinecap="round"
        />
      </svg>
      <p className="mk-empty-title">{title}</p>
      {description && <p className="mk-empty-desc">{description}</p>}
      {action}
    </div>
  );
}