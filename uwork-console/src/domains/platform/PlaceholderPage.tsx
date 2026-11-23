// 占位页（console-ui.md §7.2）：PageHeader + 精简空态（必要说明 + 动作），随对应阶段落地替换实现。

import {Button, Card, Empty, Flex} from 'antd';
import {useNavigate} from 'react-router';
import PageHeader from '@/components/PageHeader';

export default function PlaceholderPage({title, note}: {title: string; note?: string}) {
  const navigate = useNavigate();
  return (
    <>
      <PageHeader title={title} />
      <Card>
        <Empty description={note ?? '本页面对应能力随后续阶段落地。'}>
          <Button type="primary" onClick={() => navigate('/ops/overview')}>
            返回概览
          </Button>
        </Empty>
      </Card>
    </>
  );
}
