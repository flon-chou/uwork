import type { ReactNode } from "react";

export interface PageHeaderProps {
  title: ReactNode;
  sub?: ReactNode;
  actions?: ReactNode;
}

export function PageHeader({ title, sub, actions }: PageHeaderProps) {
  return (
    <div className="uw-page-head uw-drag">
      <div>
        <h1 className="uw-page-title">{title}</h1>
        {sub !== undefined && <p className="uw-page-sub">{sub}</p>}
      </div>
      {actions !== undefined && <div className="uw-page-actions">{actions}</div>}
    </div>
  );
}
