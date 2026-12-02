// 市场分段控件（pill 轨道 + 凸起白丸选中）：来源/状态/排序筛选共用。
// 单选组语义走 radiogroup / radio + aria-checked；键盘同 ARIA radio 范式
// （仅选中项可 Tab 到达，左右方向键在项间移动，禁用项不落焦）。

import {useId, type KeyboardEvent, type ReactNode} from 'react';

export interface MarketSegmentedOption {
  label: ReactNode;
  value: string;
  /** 置灰项：不落焦、不响应点击（如预留未开放的认证方式）。 */
  disabled?: boolean;
}

export default function MarketSegmented({
  options,
  value,
  onChange,
  ariaLabel,
  className,
}: {
  options: MarketSegmentedOption[];
  value: string;
  onChange: (value: string) => void;
  ariaLabel: string;
  className?: string;
}) {
  const baseId = useId();

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    if (delta === 0) {
      return;
    }
    event.preventDefault();
    const enabled = options.filter(option => !option.disabled);
    if (enabled.length === 0) {
      return;
    }
    const index = enabled.findIndex(option => option.value === value);
    const next = enabled[(index + delta + enabled.length) % enabled.length];
    if (!next) {
      return;
    }
    onChange(next.value);
    requestAnimationFrame(() => {
      document.getElementById(`${baseId}-${next.value}`)?.focus();
    });
  };

  return (
    <div
      className={`mk-seg${className ? ` ${className}` : ''}`}
      role="radiogroup"
      aria-label={ariaLabel}>
      {options.map(option => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            id={`${baseId}-${option.value}`}
            type="button"
            role="radio"
            aria-checked={active}
            aria-disabled={option.disabled ? true : undefined}
            disabled={option.disabled}
            tabIndex={active && !option.disabled ? 0 : -1}
            className={`mk-seg-item${option.disabled ? ' mk-seg-item-disabled' : ''}`}
            onClick={() => {
              if (!option.disabled) onChange(option.value);
            }}
            onKeyDown={handleKeyDown}>
            {option.label}
          </button>
        );
      })}
    </div>
  );
}