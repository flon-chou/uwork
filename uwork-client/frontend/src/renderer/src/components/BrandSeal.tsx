/**
 * 品牌印章标识：朱砂印面＋白文「U」，微旋转模拟钤印手感。
 * 印面取 --uw-accent-seal（皮肤覆盖白名单外，两皮肤恒朱砂＝品牌锚）。
 */
export function BrandSeal({ size = 28 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 32 32"
      aria-hidden="true"
      style={{ display: "block", flex: "none", transform: "rotate(-3deg)" }}
    >
      <rect x="1.5" y="1.5" width="29" height="29" rx="7" fill="var(--uw-accent-seal)" />
      <rect
        x="4"
        y="4"
        width="24"
        height="24"
        rx="5"
        fill="none"
        stroke="var(--uw-text-on-primary)"
        strokeOpacity="0.55"
        strokeWidth="1"
      />
      <path
        d="M11 9v9.2c0 3.2 2.2 5.3 5 5.3s5-2.1 5-5.3V9h-3.1v9c0 1.6-.8 2.6-1.9 2.6s-1.9-1-1.9-2.6V9Z"
        fill="var(--uw-text-on-primary)"
      />
    </svg>
  );
}