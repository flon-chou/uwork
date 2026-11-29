// MetricGrid（console-ui.md §4.1）：指标卡固定等宽栅格——4 列 lg=6、3 列 lg=8，窄屏降两级，不随容器自然宽度漂移。

import {Col, Row, theme} from 'antd';
import {Children, type ReactNode} from 'react';

export function MetricGrid({children, columns = 4}: {children: ReactNode; columns?: 3 | 4}) {
  const {token} = theme.useToken();
  const span = columns === 3 ? 8 : 6;
  return (
    <Row gutter={[token.marginMD, token.marginMD]}>
      {Children.map(children, child => <Col xs={24} sm={12} lg={span}>{child}</Col>)}
    </Row>
  );
}
