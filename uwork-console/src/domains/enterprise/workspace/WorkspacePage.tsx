// 组织工作台（console-ui §5.2 工作台组；US-ENT-15）：组织信息/席位三数/额度水位/快捷入口；
// 无归属空态＝开通向导（选择固定席位套餐→组织信息→支付；订单仅在支付步提交创建）。

import {CONTROLS} from '@/theme/controls';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Col, Flex, Input, Progress, Row, Select, Space, Steps, Tag, theme} from 'antd';
import {useState} from 'react';
import {useNavigate} from 'react-router';
import {
  createOrder,
  fetchMyOrganization,
  fetchOrganization,
  fetchQuotas,
  listPublicPlans,
  MyOrganization,
} from '@/api/organization';
import {ApiRequestError} from '@/api/http';
import {useRunOp} from '@/api/runOp';
import MetricCard from '@/components/MetricCard';
import {MetricGrid} from '@/components/MetricGrid';
import PageHeader from '@/components/PageHeader';
import PaymentModal, {type PaymentOrder} from '../payment/PaymentModal';

export function useMyOrganization() {
  return useQuery({queryKey: ['me-organization'], queryFn: fetchMyOrganization});
}

/** 空态开通向导（US-ENT-15 建团首购）。 */
export function OnboardingWizard({onDone}: {onDone: () => void}) {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const runOp = useRunOp();
  const queryClient = useQueryClient();
  const [step, setStep] = useState(0);
  const [planId, setPlanId] = useState<string | null>(null);
  const [orgName, setOrgName] = useState('');
  const [creditCode, setCreditCode] = useState('');
  // 订单轮询/二维码统一走共享 PaymentModal（P-R5；删向导内平行轮询实现）
  const [order, setOrder] = useState<PaymentOrder | null>(null);
  const plans = useQuery({queryKey: ['public-org-plans'], queryFn: () => listPublicPlans('organization')});
  const selectedPlan = plans.data?.find(plan => plan.plan_id === planId);

  const submit = () =>
    runOp(async () => {
      if (!orgName.trim()) {
        message.warning('组织名称必填');
        return;
      }
      if (!selectedPlan) {
        message.warning('请选择组织套餐');
        return;
      }
      try {
        const created = await createOrder({
          plan_id: selectedPlan.plan_id,
          config_version: selectedPlan.config_version,
          organization_name: orgName.trim(),
          credit_code: creditCode.trim() || undefined,
        });
        if (!created.code_url) {
          message.error('未获取支付凭据');
          return;
        }
        setOrder({orderId: created.id, codeUrl: created.code_url, amount: String(created.amount)});
      } catch (cause) {
        if (cause instanceof ApiRequestError && cause.problem.code === 'PLAN_CONFIG_CHANGED') {
          await plans.refetch();
          setPlanId(null);
          setStep(0);
          message.warning('套餐配置已变化，已刷新，请重新选择');
          return;
        }
        throw cause;
      }
    }, '订单创建失败，请稍后重试');

  return (
    <Card>
      <Steps
        current={step}
        items={[{title: '选择组织套餐'}, {title: '组织信息'}, {title: '支付'}]}
      />
      <Space orientation="vertical" style={{width: '100%', marginTop: token.margin}} size="large">
        {step === 0 && (
          <Space wrap>
            <Select
              placeholder="选择组织套餐"
              style={{minWidth: CONTROLS.wizardField}}
              value={planId}
              onChange={setPlanId}
              options={(plans.data ?? []).map(plan => ({
                value: plan.plan_id,
                label: `${plan.name} · ¥${plan.price}/${
                  plan.billing_cycle === 'monthly' ? '月' : plan.billing_cycle === 'yearly' ? '年' : '次'
                } · ${plan.credits_included} 积分 · ${plan.seat_count} 席`,
              }))}
            />
            <Button type="primary" disabled={!planId} onClick={() => setStep(1)}>
              下一步
            </Button>
          </Space>
        )}
        {step === 1 && (
          <Space orientation="vertical" style={{width: CONTROLS.wizardColumn}}>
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
          <Space orientation="vertical">
            <Alert
              type="info"
              title="提交后生成支付订单；完成支付即建团。中途退出不保留订单（未支付订单不产生任何扣款）。"
            />
            <Space>
              <Button onClick={() => setStep(1)}>上一步</Button>
              <Button type="primary" loading={!!order} onClick={submit}>
                {order ? '等待支付确认…' : '生成订单并支付'}
              </Button>
            </Space>
          </Space>
        )}
      </Space>
      <PaymentModal
        order={order}
        onClose={() => setOrder(null)}
        cancelHint="订单保留，可重新发起支付（未支付订单不产生扣款）"
        onPaid={() => {
          setOrder(null);
          message.success('建团完成，已进入组织工作台');
          queryClient.invalidateQueries({queryKey: ['me-organization']});
          onDone();
        }}
        onAborted={status => {
          setOrder(null);
          message.error(`订单未完成（${status}），可重新发起开通`);
        }}
      />
    </Card>
  );
}

export default function WorkspacePage() {
  const me = useMyOrganization();
  const navigate = useNavigate();
  const {token} = theme.useToken();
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
          title="开通组织，与团队共享席位与积分"
          description="选择组织套餐并完成支付即可创建组织（建团首购）。"
          style={{marginBottom: token.margin}}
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
      <MetricGrid columns={3}>
        <MetricCard label="席位总量" value={seats?.total ?? '-'} />
        <MetricCard label="已用席位（active 成员）" value={seats?.active_used ?? '-'} />
        <MetricCard label="待接受邀请" value={seats?.pending_invitations ?? '-'} />
      </MetricGrid>
      <Row gutter={[token.margin, token.margin]} style={{marginTop: token.margin}}>
        <Col xs={24} lg={16}>
          <Card title="成员额度水位（当期）">
            {quotaRows.length === 0 && <Alert type="info" title="暂未配置成员月度额度" />}
            {quotaRows.map(row => {
              const percent = Number(row.quota_credits)
                ? Math.round((Number(row.used_credits) / Number(row.quota_credits)) * 100)
                : 0;
              return (
                <div key={row.account_id} style={{marginBottom: token.marginSM}}>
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
        </Col>
        <Col xs={24} lg={8}>
          <Card title="快捷入口">
            <Flex vertical gap={token.marginXS} align="stretch">
              {org.role !== 'member' && (
                <>
                  <Button block onClick={() => navigate('/ent/members')}>成员与邀请</Button>
                  <Button block onClick={() => navigate('/ent/quota')}>额度管理</Button>
                  <Button block onClick={() => navigate('/ent/policy')}>组织策略</Button>
                  <Button block onClick={() => navigate('/ent/plan')}>组织套餐</Button>
                </>
              )}
              <Button block onClick={() => navigate('/ent/spaces')}>组织空间</Button>
            </Flex>
          </Card>
        </Col>
      </Row>
    </>
  );
}
