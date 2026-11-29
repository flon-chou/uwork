// FormGrid（console-ui.md §4.1）：表单两列薄装配——桌面（≥768）两列、窄屏单列；FormGridFull 承载长字段与说明通栏。
// 间距只取间距 token，不写裸数值；表格、迁移向导、登录页不套本栅格。

import {Col, Row, theme} from 'antd';
import {Children, isValidElement, type ReactNode} from 'react';

export function FormGrid({children}: {children: ReactNode}) {
  const {token} = theme.useToken();
  return (
    <Row gutter={[token.marginMD, token.marginMD]}>
      {Children.map(children, child =>
        isValidElement(child) && child.type === FormGridFull
          ? child
          : <Col xs={24} md={12}>{child}</Col>,
      )}
    </Row>
  );
}

export function FormGridFull({children}: {children: ReactNode}) {
  return <Col xs={24} md={24}>{children}</Col>;
}
