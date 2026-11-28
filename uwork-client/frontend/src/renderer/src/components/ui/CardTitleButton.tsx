import type { ReactNode } from "react";

export interface CardTitleButtonProps {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}

export function CardTitleButton({ children, onClick, disabled }: CardTitleButtonProps) {
  return (
    <button
      type="button"
      className="uw-card-title-button"
      data-testid="card-title-button"
      disabled={disabled}
      onClick={onClick}>
      {children}
    </button>
  );
}
