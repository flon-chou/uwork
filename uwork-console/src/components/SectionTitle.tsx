// SectionTitle（A1 债务收敛）：设置页分区标题薄装配——语义 h3（卡片内分区），说明用次要文字。
// 单源承载 Auth/Email 原重复实现；页面只保留一个 h1（PageHeader 承担）。

import {Typography, theme} from 'antd';

export default function SectionTitle({title, description}: {title: string; description: string}) {
  const {token} = theme.useToken();
  return (
    <div>
      <Typography.Title
        level={3}
        style={{fontSize: token.fontSizeLG, lineHeight: 1.4, margin: 0}}>
        {title}
      </Typography.Title>
      <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
        {description}
      </Typography.Text>
    </div>
  );
}
