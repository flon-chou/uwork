// 占位页：信息架构登记的各页路由骨架（Task 4~15 逐页替换实现）。

import {Card, Typography} from 'antd';

export default function PlaceholderPage({title, note}: {title: string; note?: string}) {
  return (
    <Card title={title}>
      <Typography.Text type="secondary">
        {note ?? '本页面随对应任务落地（见 docs/plans/phase-3-platform-console-2026-11.md）。'}
      </Typography.Text>
    </Card>
  );
}
