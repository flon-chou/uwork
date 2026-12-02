// 市场加载骨架：4 枚骨架卡与真实卡同栅格；shimmer 1.2s，reduced-motion 下停用动画。

export default function MarketSkeleton({count = 4}: {count?: number}) {
  return (
    <div className="mk-grid" aria-busy="true" aria-label="加载中">
      {Array.from({length: count}, (_, index) => (
        <div className="mk-skeleton-card" key={index}>
          <div className="mk-skeleton-head">
            <span className="mk-skeleton-block mk-skeleton-icon" />
            <span className="mk-skeleton-block mk-skeleton-line mk-skeleton-line--title" />
          </div>
          <span className="mk-skeleton-block mk-skeleton-line" />
          <span className="mk-skeleton-block mk-skeleton-line mk-skeleton-line--short" />
          <span className="mk-skeleton-block mk-skeleton-foot" />
        </div>
      ))}
    </div>
  );
}