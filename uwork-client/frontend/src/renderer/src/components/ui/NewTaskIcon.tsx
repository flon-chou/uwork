import type { SVGProps } from "react";

type NewTaskProps = SVGProps<SVGSVGElement> & { size?: number };

/** 新建任务：对话气泡＋加号（与 ChevronIcon 同一套细线风格，stroke 1.5） */
export function IconNewTask({ size = 16, ...props }: NewTaskProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="1.9 2.2 20.2 20.2"
      fill="none"
      focusable="false"
      aria-hidden="true"
      {...props}
    >
      <path
        d="M7 4h10a3 3 0 0 1 3 3v7a3 3 0 0 1-3 3h-6l-4 3.5V17H7a3 3 0 0 1-3-3V7a3 3 0 0 1 3-3z"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M12 7.5v5M9.5 10h5"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
    </svg>
  );
}
