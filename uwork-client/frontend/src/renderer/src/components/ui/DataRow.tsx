import type { ReactNode } from "react";

export interface DataRowProps {
  leading?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
}

export function DataRow({ leading, title, description, actions }: DataRowProps) {
  return (
    <div className="uw-data-row">
      {leading !== undefined && <div className="uw-data-row-leading">{leading}</div>}
      <div className="uw-data-row-main">
        <div className="uw-data-row-title">{title}</div>
        {description !== undefined && <div className="uw-data-row-description">{description}</div>}
      </div>
      {actions !== undefined && <div className="uw-data-row-actions">{actions}</div>}
    </div>
  );
}
