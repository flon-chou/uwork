import type { ReactNode } from "react";

export interface EmptyStateProps {
  icon?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
}

export function EmptyState({ icon, title, description, action }: EmptyStateProps) {
  return (
    <div className="uw-empty-state">
      {icon !== undefined && <div className="uw-empty-state-icon" aria-hidden="true">{icon}</div>}
      <p className="uw-empty-state-title">{title}</p>
      {description !== undefined && <p className="uw-empty-state-desc">{description}</p>}
      {action !== undefined && <div className="uw-empty-state-action">{action}</div>}
    </div>
  );
}
