// 套餐管理页（US-PLT-09/10 界面）：套餐列表、建版本全要素表单（含限额键值编辑）、上下架（二次确认）。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {
  Alert,
  Button,
  Card,
  Form,
  Input,
  InputNumber,
  Modal,
  Select,
  Space,
  Table,
  Tag,
  message,
} from 'antd';
import {useState} from 'react';
import {
  Plan,
  PlanLimit,
  PlanVersion,
  createPlan,
  createPlanVersion,
  listPlans,
  publishPlanVersion,
  retirePlan,
  retirePlanVersion,
} from '../../api/plan';
import ConfirmChange from '../../components/ConfirmChange';
import PlanVersionDiff from './PlanVersionDiff';

const STATUS_TAG: Record<string, {color: string; label: string}> = {
  draft: {color: 'default', label: '草稿'},
  published: {color: 'green', label: '已发布'},
  retired: {color: 'red', label: '已退役'},
};

const AUDIENCE_LABEL: Record<string, string> = {
  personal: '个人',
  organization: '组织',
  trial: '体验',
};

interface VersionFormValues {
  version: number;
  price: number;
  billing_cycle: string;
  credits_included: number;
  bonus_credits?: number;
  validity_days?: number;
  seat_count?: number;
  limits: PlanLimit[];
}

export default function PlansPage() {
  const queryClient = useQueryClient();
  const [creating, setCreating] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newAudience, setNewAudience] = useState('personal');
  const [versionFor, setVersionFor] = useState<Plan | null>(null);
  const [pending, setPending] = useState<null | {kind: 'publish' | 'retire-version' | 'retire-plan'; plan: Plan; version?: PlanVersion}>(null);
  const list = useQuery({queryKey: ['plans'], queryFn: () => listPlans()});
  const refresh = () => queryClient.invalidateQueries({queryKey: ['plans']});

  const submitVersion = async (values: VersionFormValues) => {
    if (!versionFor) {
      return;
    }
    await createPlanVersion(versionFor.plan_id, values);
    message.success('新版本草稿已创建（发布前可核对全要素与限额行）');
    setVersionFor(null);
    refresh();
  };

  const execute = async () => {
    if (!pending) {
      return;
    }
    if (pending.kind === 'publish') {
      await publishPlanVersion(pending.plan.plan_id, pending.version!.version);
      message.success('版本已发布（已发布/已售版本不可原地修改）');
    } else if (pending.kind === 'retire-version') {
      await retirePlanVersion(pending.plan.plan_id, pending.version!.version);
      message.success('版本已退役');
    } else {
      await retirePlan(pending.plan.plan_id);
      message.success('套餐已下架（全部版本退役）');
    }
    setPending(null);
    refresh();
  };

  return (
    <Space direction="vertical" size={16} style={{width: '100%'}}>
      <Card
        title="套餐与版本"
        extra={
          <Button type="primary" onClick={() => setCreating(true)}>
            新建套餐
          </Button>
        }>
        <Alert
          type="info"
          showIcon
          style={{marginBottom: 12}}
          title="已发布/已售版本不可原地修改，只能新建版本；个人/组织差异由限额与组织策略配置驱动（禁止代码写组织判断分支）。"
        />
        <Table<Plan>
          rowKey="plan_id"
          loading={list.isLoading}
          dataSource={list.data ?? []}
          pagination={false}
          expandable={{
            expandedRowRender: plan => (
              <PlanVersionDiff
                plan={plan}
                onAction={(kind, version) => setPending({kind, plan, version})}
              />
            ),
          }}
          columns={[
            {title: 'code', dataIndex: 'code', key: 'code'},
            {
              title: '适用对象',
              dataIndex: 'audience',
              key: 'audience',
              render: (value: string) => AUDIENCE_LABEL[value] ?? value,
            },
            {
              title: '状态',
              dataIndex: 'status',
              key: 'status',
              render: (value: string) => (
                <Tag color={STATUS_TAG[value]?.color}>{STATUS_TAG[value]?.label ?? value}</Tag>
              ),
            },
            {title: '版本数', key: 'versions', render: (_, p) => p.versions.length},
            {
              title: '操作',
              key: 'actions',
              render: (_, plan) => (
                <Space>
                  <a onClick={() => setVersionFor(plan)}>建新版本</a>
                  {plan.status !== 'retired' && (
                    <a onClick={() => setPending({kind: 'retire-plan', plan})}>下架</a>
                  )}
                </Space>
              ),
            },
          ]}
        />
      </Card>
      <Modal
        open={creating}
        title="新建套餐"
        onCancel={() => setCreating(false)}
        onOk={async () => {
          await createPlan(newCode, newAudience);
          message.success('套餐草稿已创建');
          setCreating(false);
          refresh();
        }}>
        <Space direction="vertical">
          <Input
            placeholder="code（唯一）"
            value={newCode}
            onChange={e => setNewCode(e.target.value)}
          />
          <Select
            style={{width: 200}}
            value={newAudience}
            onChange={setNewAudience}
            options={[
              {value: 'personal', label: '个人'},
              {value: 'organization', label: '组织'},
              {value: 'trial', label: '体验'},
            ]}
          />
        </Space>
      </Modal>
      <Modal
        open={versionFor !== null}
        title={`建新版本 · ${versionFor?.code ?? ''}（全要素＋限额键值）`}
        footer={null}
        onCancel={() => setVersionFor(null)}
        width={720}>
        {versionFor && (
          <Form
            layout="vertical"
            onFinish={submitVersion}
            initialValues={{
              version: Math.max(0, ...versionFor.versions.map(v => v.version)) + 1,
              billing_cycle: 'one_time',
              bonus_credits: 0,
              limits: [],
            }}>
            <Space wrap>
              <Form.Item name="version" label="版本号" rules={[{required: true}]}>
                <InputNumber min={1} precision={0} />
              </Form.Item>
              <Form.Item name="price" label="价格" rules={[{required: true}]}>
                <InputNumber min={0} step={0.01} />
              </Form.Item>
              <Form.Item name="billing_cycle" label="计费周期">
                <Select
                  style={{width: 140}}
                  options={[
                    {value: 'one_time', label: '一次性'},
                    {value: 'monthly', label: '月付'},
                    {value: 'yearly', label: '年付'},
                  ]}
                />
              </Form.Item>
              <Form.Item name="credits_included" label="含积分" rules={[{required: true}]}>
                <InputNumber min={1} precision={0} />
              </Form.Item>
              <Form.Item name="bonus_credits" label="赠送积分">
                <InputNumber min={0} precision={0} />
              </Form.Item>
              <Form.Item name="validity_days" label="有效期(天)">
                <InputNumber min={1} precision={0} />
              </Form.Item>
              <Form.Item name="seat_count" label="席位（组织）">
                <InputNumber min={0} precision={0} />
              </Form.Item>
            </Space>
            <Form.Item
              name="limits"
              label="限额键值行（如 max_concurrent_runs=2；模型集用 allowed_model:<model_id>=1 每模型一行）">
              <LimitEditor />
            </Form.Item>
            <Button type="primary" htmlType="submit">
              创建版本草稿
            </Button>
          </Form>
        )}
      </Modal>
      <ConfirmChange
        open={pending !== null}
        title={
          pending?.kind === 'publish'
            ? `发布版本 ${pending.version?.version}`
            : pending?.kind === 'retire-version'
              ? `退役版本 ${pending.version?.version}`
              : `下架套餐 ${pending?.plan.code}`
        }
        diffRows={
          pending?.kind === 'publish'
            ? [{field: '版本状态', before: pending.version?.status, after: 'published'}]
            : pending?.kind === 'retire-version'
              ? [{field: '版本状态', before: pending.version?.status, after: 'retired'}]
              : [{field: '套餐状态', before: pending?.plan.status, after: 'retired'}]
        }
        impact={
          pending?.kind === 'publish'
            ? ['发布后公开套餐卡可见', '版本不可原地修改（只能新建版本）', '体验套餐发布后新注册自动发放']
            : pending?.kind === 'retire-version'
              ? ['公开套餐卡不再返回该版本', '已购权益不受影响（按批次自身有效期）']
              : ['公开套餐卡不再返回该套餐', '全部版本退役；已购权益不受影响']
        }
        onConfirm={execute}
        onCancel={() => setPending(null)}
      />
    </Space>
  );
}

function LimitEditor({value = [], onChange}: {value?: PlanLimit[]; onChange?: (v: PlanLimit[]) => void}) {
  const limits = value ?? [];
  const update = (index: number, patch: Partial<PlanLimit>) => {
    const next = limits.map((limit, i) => (i === index ? {...limit, ...patch} : limit));
    onChange?.(next);
  };
  return (
    <Space direction="vertical" style={{width: '100%'}}>
      {limits.map((limit, index) => (
        <Space key={index}>
          <Input
            placeholder="limit_key"
            value={limit.limit_key}
            onChange={e => update(index, {limit_key: e.target.value})}
          />
          <InputNumber
            placeholder="limit_value"
            value={limit.limit_value}
            onChange={v => update(index, {limit_value: v ?? 0})}
          />
          <Button
            onClick={() => onChange?.(limits.filter((_, i) => i !== index))}>
            移除
          </Button>
        </Space>
      ))}
      <Button onClick={() => onChange?.([...limits, {limit_key: '', limit_value: 0}])}>
        添加限额行
      </Button>
    </Space>
  );
}
