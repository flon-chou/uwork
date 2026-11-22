// 组织工作台（console-ui §5.2 工作台组；US-ENT-15）：组织信息/席位三数/额度水位/快捷入口；
// 无归属空态＝开通向导（两步：选套餐版本与席位→组织信息→支付；中途退出不残留订单——
// 订单仅在支付步提交创建，退出即放弃）。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Col, Input, Modal, Progress, Row, Select, Space, Steps, Tag} from 'antd';
import {useEffect, useState} from 'react';
import {
  createOrder,
  fetchMyOrganization,
  fetchOrganization,
  fetchOrganizationPlans,
  fetchOrder,
  fetchQuotas,
  MyOrganization,
} from '@/api/organization';
import {useRunOp} from '@/api/runOp';
import MetricCard from '@/components/MetricCard';
import PageHeader from '@/components/PageHeader';

export function useMyOrganization() {
  return useQuery({queryKey: ['me-organization'], queryFn: fetchMyOrganization});
}

/** 空态开通向导（US-ENT-15 建团首购）。 */
export function OnboardingWizard({onDone}: {onDone: () => void}) {
  const {message} = App.useApp();
  const runOp = useRunOp();
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const [planVersionId, setPlanVersionId] = useState<string | null>(null);
  const [seats, setSeats] = useState<number | null>(null);
  const [orgName, setOrgName] = useState('');
  const [creditCode, setCreditCode] = useState('');
  const [orderId, setOrderId] = useState<string | null>(null);
  const plans = useQuery({queryKey: ['public-org-plans'], queryFn: fetchOrganizationPlans});
  const versions = (plans.data?.plans ?? []).flatMap(p => p.versions);

  const submit = () =>
    runOp(async () => {
      if (!orgName.trim()) {
        message.warning('组织名称必填');
        return;
      }
      const order = await createOrder({
        plan_version_id: planVersionId!,
        seats: seats ?? undefined,
        organization_name: orgName.trim(),
        credit_code: creditCode.trim() || undefined,
      });
      setOrderId(order.id);
    }, '订单创建失败，请稍后重试');

  // 订单状态轮询（P-12）：react-query refetchInterval 承载（2s）
  const poll = useQuery({
    queryKey: ['order-poll', orderId],
    queryFn: () => fetchOrder(orderId!),
    enabled: !!orderId,
    refetchInterval: query => (query.state.data?.status === 'created' ? 2000 : false),
  });
  useEffect(() => {
    if (!orderId) {
      return;
    }
    if (poll.data?.status === 'paid') {
      message.success('建团完成，已进入组织工作台');
      queryClient.invalidateQueries({queryKey: ['me-organization']});
      setOrderId(null);
      onDone();
    } else if (poll.data?.status === 'closed' || poll.data?.status === 'payment_conflict') {
      message.error(`订单未完成（${poll.data.status}），可重新发起开通`);
      setOrderId(null);
    }
  }, [poll.data, orderId, message, queryClient, onDone]);
  return (
    <Card>
      <Steps
        current={step}
        items={[{title: '选择套餐版本与席位'}, {title: '组织信息'}, {title: '支付'}]}
      />
      <Space direction="vertical" style={{width: '100%', marginTop: 16}} size="large">
        {step === 0 && (
          <Space wrap>
            <Select
              placeholder="选择组织套餐版本"
              style={{minWidth: 280}}
              value={planVersionId}
              onChange={value => setPlanVersionId(value)}
              options={versions.map(v => ({
                value: v.plan_version_id,
                label: `¥${v.price}/${v.billing_cycle === 'monthly' ? '月' : '年'} · ${
                  v.credits_included
                } 积分 · ${v.seat_count ?? '-'} 席位`,
              }))}
            />
            <Select
              placeholder="席位"
              style={{minWidth: 120}}
              value={seats}
              onChange={setSeats}
              options={[1, 2, 3, 5, 10, 20].map(n => ({value: n, label: `${n} 席`}))}
            />
            <Button type="primary" disabled={!planVersionId} onClick={() => setStep(1)}>
              下一步
            </Button>
          </Space>
        )}
        {step === 1 && (
          <Space direction="vertical" style={{width: 360}}>
            <Input
              placeholder="组织名称（必填）"
              value={orgName}
              onChange={e => setOrgName(e.target.value)}
            />
            <Input
              placeholder="统一社会信用代码（可选登记）"
              value={creditCode}
              onChange={e => setCreditCode(e.target.value)}
            />
            <Space>
              <Button onClick={() => setStep(0)}>上一步</Button>
              <Button type="primary" disabled={!orgName.trim()} onClick={() => setStep(2)}>
                去支付
              </Button>
            </Space>
          </Space>
        )}
        {step === 2 && (
          <Space direction="vertical">
            <Alert
              type="info"
              message="提交后生成支付订单；完成支付即建团。中途退出不保留订单（未支付订单不产生任何扣款）。"
            />
            <Space>
              <Button onClick={() => setStep(1)}>上一步</Button>
              <Button type="primary" loading={!!orderId} onClick={submit}>
                {orderId ? '等待支付确认…' : '生成订单并支付'}
              </Button>
            </Space>
          </Space>
        )}
      </Space>
    </Card>
  );
}

export default function WorkspacePage() {
  const me = useMyOrganization();
  const org = me.data as MyOrganization | undefined;
  const orgId = org?.organization?.id ?? null;
  const detail = useQuery({
    queryKey: ['organization', orgId],
    queryFn: () => fetchOrganization(orgId!),
    enabled: !!orgId,
  });
  const quotas = useQuery({
    queryKey: ['org-quotas', orgId],
    queryFn: () => fetchQuotas(orgId!),
    enabled: !!orgId,
  });
  if (me.isLoading) {
    return null;
  }
  if (!org?.organization) {
    // 空态＝开通入口（一个入口＋一句解释＋一个动作，console-ui §6）
    return (
      <>
        <PageHeader title="组织工作台" description="尚未加入组织" />
        <Alert
          type="info"
          showIcon
          message="开通组织，与团队共享席位与积分"
          description="选择组织套餐并完成支付即可创建组织（建团首购）。"
          style={{marginBottom: 16}}
        />
        <OnboardingWizard onDone={() => me.refetch()} />
      </>
    );
  }
  const seats = detail.data?.seats;
  const quotaRows = quotas.data?.members ?? [];
  return (
    <>
      <PageHeader
        title={org.organization!.name}
        description={`组织状态：${org.organization!.status} · 我的角色：${org.role}`}
      />
      <Row gutter={[16, 16]}>
        <Col span={8}>
          <MetricCard label="席位总量" value={seats?.total ?? '-'} />
        </Col>
        <Col span={8}>
          <MetricCard label="已用席位（active 成员）" value={seats?.active_used ?? '-'} />
        </Col>
        <Col span={8}>
          <MetricCard label="待接受邀请" value={seats?.pending_invitations ?? '-'} />
        </Col>
      </Row>
      <Card title="成员额度水位（当期）" style={{marginTop: 16}}>
        {quotaRows.length === 0 && <Alert type="info" message="暂未配置成员月度额度" />}
        {quotaRows.map(row => {
          const percent = Number(row.quota_credits)
            ? Math.round((Number(row.used_credits) / Number(row.quota_credits)) * 100)
            : 0;
          return (
            <div key={row.account_id} style={{marginBottom: 12}}>
              <Space style={{width: '100%', justifyContent: 'space-between'}}>
                <span>{row.email}</span>
                <Tag>
                  {row.used_credits} / {row.quota_credits}
                </Tag>
              </Space>
              <Progress percent={percent} status={percent >= 100 ? 'exception' : 'normal'} />
            </div>
          );
        })}
      </Card>
      <Card title="快捷入口">
        <Space wrap>
          {org.role !== 'member' && (
            <>
              <Button href="#/ent/members">成员与邀请</Button>
              <Button href="#/ent/quota">额度管理</Button>
              <Button href="#/ent/policy">组织策略</Button>
              <Button href="#/ent/plan">组织套餐</Button>
            </>
          )}
          <Button href="#/ent/spaces">组织空间</Button>
        </Space>
      </Card>
    </>
  );
}
