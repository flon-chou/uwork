// 市场内容滚动区：覆盖式滚动条（默认隐、滚动显、停 800ms 隐），
// 滚动能力始终保留；滚动条显隐只由 is-scrolling 类控制。

import {useEffect, useRef, type ReactNode} from 'react';

/** 停止滚动后隐藏滚动条的空闲时长（ms）。 */
const HIDE_DELAY = 800;

export default function MarketScroll({
  children,
  label,
}: {
  children: ReactNode;
  label?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const timer = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const handleScroll = () => {
    const element = ref.current;
    if (!element) {
      return;
    }
    element.classList.add('is-scrolling');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      element.classList.remove('is-scrolling');
    }, HIDE_DELAY);
  };

  return (
    <div ref={ref} className="mk-content mk-scroll" aria-label={label} onScroll={handleScroll}>
      {children}
    </div>
  );
}