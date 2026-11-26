import type { ReactNode } from "react";

export interface CardGridProps {
  minItemWidth?: number;
  children: ReactNode;
  className?: string;
}

export function CardGrid({ minItemWidth = 280, children, className = "" }: CardGridProps) {
  return (
    <div className={`uw-card-grid ${className}`} data-style-dynamic="卡片最小宽度由调用方按内容密度指定"
      style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${minItemWidth}px, 1fr))` }}>
      {children}
    </div>
  );
}
