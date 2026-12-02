/**
 * 品牌标识：U 形主体（承托与聚合）＋ 中心菱形（智能核心与工作成果）。
 * 颜色全走 token：--uw-brand-mark 主体、--uw-brand-core 菱形焦点。
 * 小尺寸收口：≤32px 加粗笔画；≤12px 隐去菱形，只留 U 单形防糊。
 * tight：收紧视框到图形实际边界（240 视框内留白约 25%），用于侧栏 16px 图标槽等
 * 需要与文字视觉等重的位置；不影响布局占位宽度。
 */
export function BrandMark({
  size = 28,
  tight = false,
}: {
  size?: number;
  tight?: boolean;
}) {
  const strokeWidth = size <= 32 ? 40 : 34;
  const showCore = size > 12;

  return (
    <svg
      width={size}
      height={size}
      viewBox={tight ? "21 22 198 198" : "0 0 240 240"}
      aria-hidden="true"
      className="uw-brand-logo"
    >
      <path
        d="M50 46V132C50 169 77 196 114 196H126C163 196 190 169 190 132V46"
        fill="none"
        stroke="var(--uw-brand-mark)"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
      />
      {showCore && <path d="M120 76L146 102L120 128L94 102Z" fill="var(--uw-brand-core)" />}
    </svg>
  );
}
