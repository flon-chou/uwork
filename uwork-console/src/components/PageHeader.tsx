// PageHeader（console-ui.md §5.4/§6）：页标题 + 描述 + 右侧主操作；AntD 6 无 PageHeader，
// 本组件为 Typography + Flex 薄装配（禁引 pro-components）。标题单行省略、语义 h1。

import {Flex, Space, Typography, theme} from 'antd';
import type {ReactNode} from 'react';

export default function PageHeader({
  title,
  description,
  actions,
  align = 'center',
}: {
  title: string;
  description?: string;
  actions?: ReactNode;
  align?: 'center' | 'start';
}) {
  const {token} = theme.useToken();
  return (
    <Flex vertical gap={token.marginXS} style={{marginBottom: token.marginLG}}>
      <Flex justify="space-between" align={align} gap={token.margin}>
        <Typography.Title
          level={1}
          ellipsis
          style={{fontSize: token.fontSizeHeading4, lineHeight: 1.4, marginTop: 0, marginBottom: 0}}>
          {title}
        </Typography.Title>
        {actions && <Space>{actions}</Space>}
      </Flex>
      {description && <Typography.Text type="secondary">{description}</Typography.Text>}
    </Flex>
  );
}
