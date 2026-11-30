import {render, screen} from '@/test/render';
import type {ComponentProps} from 'react';
import {describe, expect, it} from 'vitest';
import DetailDrawer from '../DetailDrawer';

describe('DetailDrawer 全宽尺寸', () => {
  it('宽度契约包含 100%', () => {
    const widths: ComponentProps<typeof DetailDrawer>['width'][] = ['100%'];
    expect(widths).toContain('100%');
  });

  it('size="100%" 时抽屉占满视口宽度', () => {
    render(
      <DetailDrawer open title="窄屏详情" width="100%" onClose={() => undefined}>
        <div>详情内容</div>
      </DetailDrawer>,
    );

    expect(screen.getByText('详情内容')).toBeInTheDocument();
    const drawer = document.querySelector('.ant-drawer-content-wrapper') as HTMLElement;
    expect(drawer.style.width).toBe('100%');
  });
});
