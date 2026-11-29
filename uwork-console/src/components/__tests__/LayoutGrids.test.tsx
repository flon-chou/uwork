// T1 共享栅格薄装配：FormGrid 桌面两列/通栏、MetricGrid 固定等宽（console-ui.md §4.1）。
import {render} from '@testing-library/react';
import {describe, expect, it} from 'vitest';
import {FormGrid, FormGridFull} from '../FormGrid';
import {MetricGrid} from '../MetricGrid';

describe('LayoutGrids', () => {
  it('FormGrid 桌面两列、通栏项跨两列', () => {
    const {container} = render(
      <FormGrid>
        <div>左</div>
        <div>右</div>
        <FormGridFull><div>通栏</div></FormGridFull>
      </FormGrid>,
    );
    expect(container.querySelectorAll('.ant-col-md-12')).toHaveLength(2);
    expect(container.querySelectorAll('.ant-col-md-24')).toHaveLength(1);
  });

  it('MetricGrid 四列使用 lg=6、三列使用 lg=8', () => {
    const {container, rerender} = render(
      <MetricGrid>{[1, 2, 3, 4].map(value => <div key={value}>{value}</div>)}</MetricGrid>,
    );
    expect(container.querySelectorAll('.ant-col-lg-6')).toHaveLength(4);
    rerender(<MetricGrid columns={3}>{[1, 2, 3].map(value => <div key={value}>{value}</div>)}</MetricGrid>);
    expect(container.querySelectorAll('.ant-col-lg-8')).toHaveLength(3);
  });
});
