import type { SVGProps } from "react";

type HookProps = SVGProps<SVGSVGElement> & { size?: number };

/** 钩子：吊钩（2026-12-31 用户指定，path 原样保留，仅填色改 currentColor 随明暗轴） */
export function IconHook({ size = 16, ...props }: HookProps) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="38.9 38.9 946.2 946.2"
      fill="currentColor"
      focusable="false"
      aria-hidden="true"
      {...props}
    >
      <path d="M89.6 512a38.4 38.4 0 0 1 76.8 0 345.6 345.6 0 0 0 691.2 0 38.4 38.4 0 0 1 76.8 0 422.4 422.4 0 0 1-844.8 0z" />
      <path d="M473.6 895.9488V298.5984a38.4 38.4 0 0 1 76.8 0v597.3504a38.4 38.4 0 0 1-76.8 0zM256 473.6l3.9424 0.2048a38.4 38.4 0 0 1 0 76.3904L256 550.4H128a38.4 38.4 0 0 1 0-76.8H256zM896 473.6l3.9424 0.2048a38.4 38.4 0 0 1 0 76.3904l-3.9424 0.2048H768a38.4 38.4 0 0 1 0-76.8h128z" />
      <path d="M558.8992 213.3504a46.9504 46.9504 0 1 0-93.8496 0 46.9504 46.9504 0 0 0 93.8496 0z m76.8 0a123.6992 123.6992 0 1 1-247.3984 0 123.6992 123.6992 0 0 1 247.3984 0z" />
    </svg>
  );
}
