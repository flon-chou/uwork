// 能力行式条目（2026-12-25 版式整改轮）：市场发现页与「我的能力」页共用同形制行式条目
// （图标＋名称＋一行截断说明＋右侧动作槽），三页版式一致。

import type { ReactNode } from "react";

export function CapabilityRow({
  icon,
  title,
  description,
  actions,
  testId,
  className,
}: {
  icon: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  testId?: string;
  className?: string;
}) {
  return (
    <article
      className={`uw-cap-row${className === undefined ? "" : ` ${className}`}`}
      {...(testId === undefined ? {} : { "data-testid": testId })}
    >
      <span className="uw-cap-row-icon" aria-hidden="true">{icon}</span>
      <div className="uw-cap-row-main">
        <div className="uw-cap-row-head">{title}</div>
        {description !== undefined && <p className="uw-cap-row-desc">{description}</p>}
      </div>
      {actions !== undefined && <div className="uw-cap-row-actions">{actions}</div>}
    </article>
  );
}