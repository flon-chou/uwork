// m4：我的能力行图标换键——未缓存新键先清空（不残留旧图）、旧响应不得覆盖新键状态、
// 取图失败回退类型默认（hook 返回 null，组件层回退类型图标）。

import {render, screen, waitFor} from '@testing-library/react';
import {afterEach, describe, expect, it, vi} from 'vitest';
import {useIconDataUrl} from '../CapabilitiesPage';

function Harness({iconKey}: {iconKey: string | null}) {
  const src = useIconDataUrl(iconKey);
  return <span data-testid="src">{src ?? 'none'}</span>;
}

function deferred(): {promise: Promise<string | null>; resolve: (value: string | null) => void} {
  let resolve!: (value: string | null) => void;
  const promise = new Promise<string | null>(done => {
    resolve = done;
  });
  return {promise, resolve};
}

function stubBridge(handler: (key: string) => Promise<string | null>): void {
  vi.stubGlobal('uwork', {
    capabilities: {iconDataUrl: vi.fn(handler)},
  });
}

const png = (tag: string) => `data:image/png;base64,${tag}`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('useIconDataUrl 换键（m4）', () => {
  it('切到未缓存键先清空；旧键迟到响应不覆盖新键', async () => {
    const slow = deferred();
    stubBridge(async (key: string) => {
      if (key === 'k-first') return png('FIRST');
      if (key === 'k-slow') return slow.promise;
      if (key === 'k-second') return png('SECOND');
      return null;
    });

    const {rerender} = render(<Harness iconKey="k-first" />);
    await waitFor(() => expect(screen.getByTestId('src')).toHaveTextContent(png('FIRST')));

    // 换到未缓存慢键：立即清空旧图（回退类型默认），不显示上一枚图标
    rerender(<Harness iconKey="k-slow" />);
    await waitFor(() => expect(screen.getByTestId('src')).toHaveTextContent('none'));

    // 再换到新键并解析：显示新图
    rerender(<Harness iconKey="k-second" />);
    await waitFor(() => expect(screen.getByTestId('src')).toHaveTextContent(png('SECOND')));

    // 慢键旧响应迟到：不得覆盖当前新键
    slow.resolve(png('SLOW'));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(screen.getByTestId('src')).toHaveTextContent(png('SECOND'));
  });

  it('换键取图失败回退 null（组件层回退类型默认）；换回缓存键直接命中', async () => {
    stubBridge(async (key: string) => (
      key === 'k-cache' ? png('CACHE') : null
    ));
    const {rerender} = render(<Harness iconKey="k-cache" />);
    await waitFor(() => expect(screen.getByTestId('src')).toHaveTextContent(png('CACHE')));

    rerender(<Harness iconKey="k-broken" />);
    await waitFor(() => expect(screen.getByTestId('src')).toHaveTextContent('none'));

    rerender(<Harness iconKey="k-cache" />);
    await waitFor(() => expect(screen.getByTestId('src')).toHaveTextContent(png('CACHE')));

    rerender(<Harness iconKey={null} />);
    await waitFor(() => expect(screen.getByTestId('src')).toHaveTextContent('none'));
  });
});