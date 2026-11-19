// 版本列表与 diff（US-PLT-09 界面要点）：任选两版本字段级对照；已发布版本只读（只能新建版本）。

import {Button, Card, Select, Space, Table} from 'antd';
import {useState} from 'react';
import {Plan, PlanVersion} from '../../api/plan';

const STATUS_TAG: Record<string, string> = {draft: '草稿', published: '已发布', retired: '已退役'};

export default function PlanVersionDiff({plan}: {plan: Plan}) {
  const [baseId, setBaseId] = useState<number | null>(null);
  const [targetId, setTargetId] = useState<number | null>(null);
  const base = plan.versions.find(v => v.version === baseId);
  const target = plan.versions.find(v => v.version === targetId);

  return (
    <Card size="small" title={`版本列表 · ${plan.code}（差异轴由限额与组织策略配置驱动，界面不写死组织判断）`}>
      <Table<PlanVersion>
        rowKey="version"
        size="small"
        dataSource={plan.versions}
        pagination={false}
        columns={[
          {title: '版本', dataIndex: 'version', key: 'version'},
          {title: '状态', key: 'status', render: (_, v) => STATUS_TAG[v.status] ?? v.status},
          {title: '价格', dataIndex: 'price', key: 'price'},
          {title: '积分', dataIndex: 'credits_included', key: 'credits'},
          {title: '赠送', dataIndex: 'bonus_credits', key: 'bonus'},
          {title: '周期', dataIndex: 'billing_cycle', key: 'cycle'},
          {title: '有效期(天)', dataIndex: 'validity_days', key: 'validity'},
          {title: '席位', dataIndex: 'seat_count', key: 'seats'},
          {
            title: '限额行',
            key: 'limits',
            render: (_, v) =>
              v.limits.length === 0 ? '—' : v.limits.map(l => `${l.limit_key}=${l.limit_value}`).join('；'),
          },
        ]}
      />
      {plan.versions.length >= 2 && (
        <Space style={{marginTop: 12}}>
          <Select
            placeholder="基准版本"
            style={{width: 140}}
            value={baseId}
            onChange={setBaseId}
            options={plan.versions.map(v => ({value: v.version, label: `v${v.version}`}))}
          />
          <span>→</span>
          <Select
            placeholder="目标版本"
            style={{width: 140}}
            value={targetId}
            onChange={setTargetId}
            options={plan.versions.map(v => ({value: v.version, label: `v${v.version}`}))}
          />
        </Space>
      )}
      {base && target && (
        <Table
          style={{marginTop: 12}}
          size="small"
          rowKey="field"
          pagination={false}
          dataSource={diffRows(base, target)}
          columns={[
            {title: '字段', dataIndex: 'field', key: 'field'},
            {title: '旧值', dataIndex: 'before', key: 'before'},
            {title: '新值', dataIndex: 'after', key: 'after'},
          ]}
        />
      )}
    </Card>
  );
}

function diffRows(base: PlanVersion, target: PlanVersion) {
  const fields: Array<[string, unknown, unknown]> = [
    ['price', base.price, target.price],
    ['credits_included', base.credits_included, target.credits_included],
    ['bonus_credits', base.bonus_credits, target.bonus_credits],
    ['billing_cycle', base.billing_cycle, target.billing_cycle],
    ['validity_days', base.validity_days, target.validity_days],
    ['seat_count', base.seat_count, target.seat_count],
    [
      'limits',
      base.limits.map(l => `${l.limit_key}=${l.limit_value}`).join(';'),
      target.limits.map(l => `${l.limit_key}=${l.limit_value}`).join(';'),
    ],
  ];
  return fields
    .filter(([, before, after]) => String(before) !== String(after))
    .map(([field, before, after]) => ({
      field,
      before: before == null ? '—' : String(before),
      after: after == null ? '—' : String(after),
    }));
}
