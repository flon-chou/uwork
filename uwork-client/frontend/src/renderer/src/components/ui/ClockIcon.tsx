import type { SVGProps } from "react";

type ClockProps = SVGProps<SVGSVGElement> & { size?: number };

/** 定时任务：时钟线性图标（与 NewTaskIcon 同一套细线风格，stroke 1.5） */
export function IconClock({ size = 16, ...props }: ClockProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      focusable="false"
      aria-hidden="true"
      {...props}
    >
      <circle cx="12" cy="12" r="8.25" stroke="currentColor" strokeWidth="1.5" />
      <path
        d="M12 7.5V12l3 1.75"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
