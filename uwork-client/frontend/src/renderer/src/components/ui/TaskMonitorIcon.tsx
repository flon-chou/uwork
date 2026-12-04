import type { SVGProps } from "react";

type TaskMonitorProps = SVGProps<SVGSVGElement> & { size?: number };

/** 任务监控：清单细线图标（与 ChevronIcon 同一套细线风格，stroke 1.5）。 */
export function IconTaskMonitor({ size = 15, ...props }: TaskMonitorProps) {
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
      <rect
        x="4" y="3.75" width="16" height="16.5" rx="3"
        stroke="currentColor" strokeWidth="1.5"
      />
      <path
        d="M8.25 9h7.5M8.25 12.5h7.5M8.25 16h4.5"
        stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"
      />
    </svg>
  );
}