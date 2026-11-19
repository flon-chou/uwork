// 密钥类字段展示标签（US-PLT-05/19 红线：永不回显明文，仅「已配置」＋更新时间）。

import {Tag, Tooltip} from 'antd';

export default function SecretConfiguredTag({
  configured,
  updatedAt,
  updatedAtLabel = '更新时间',
}: {
  configured: boolean;
  updatedAt?: string | null;
  updatedAtLabel?: string;
}) {
  if (!configured) {
    return <Tag>未配置</Tag>;
  }
  return (
    <Tooltip title={updatedAt ? `${updatedAtLabel}：${updatedAt}` : undefined}>
      <Tag color="green">已配置</Tag>
    </Tooltip>
  );
}
