// 组织套餐（console-ui §5.2 套餐与用量组；US-ENT-16）：订阅快照权益、固定席位套餐变更、
// 续费与自动续费开关；支付统一走共享 PaymentModal。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Col, Descriptions, Popconfirm, Row, Space, Switch, Tag, theme} from 'antd';
import {useState} from 'react';
import {
  cancelSubscription,
  createOrder,
  fetchOrganization,
  fetchSubscription,
  listPublicPlans,
  type PublicPlan,
  setAutoRenew,
} from '@/api/organization';
import {ApiRequestError} from '@/api/http';
import {useRunOp} from '@/api/runOp';
import PageHeader from '@/components/PageHeader';
import PaymentModal, {type PaymentOrder} from '../payment/PaymentModal';
import {useMyOrganization} from '../workspace/WorkspacePage';

export default function OrgPlanPage() {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const runOp = useRunOp();
  const queryClient = useQueryClient();
  const me = useMyOrganization();
  const org = me.data;
  const orgId = org?.organization?.id;
  const manager = org?.role === 'owner' || org?.role === 'admin';
  const subscription = useQuery({
    queryKey: ['org-subscription', orgId],
    queryFn: () => fetchSubscription(orgId!),
    enabled: !!orgId,
    retry: false,
  });
  const detail = useQuery({
    queryKey: ['organization', orgId],
    queryFn: () => fetchOrganization(orgId!),
    enabled: !!orgId,
  });
  const plans = useQuery({queryKey: ['public-org-plans'], queryFn: () => listPublicPlans('organization')});
  // 订单状态收敛在共享 PaymentModal 内轮询（P-R5 一能力一组件）；本页只做业务反馈与订阅刷新
  const [paying, setPaying] = useState<PaymentOrder | null>(null);
  if (!orgId) {
    return (
      <>
        <PageHeader title="组织套餐" />
        <Alert type="info" message="尚未加入组织" />
      </>
    );
  }
  if (!manager) {
    return (
      <>
        <PageHeader title="组织套餐" />
        <Alert type="info" message="套餐管理需要组织 owner/admin 权限" />
      </>
    );
  }
  const startPay = (plan: PublicPlan) =>
    runOp(async () => {
      try {
        const order = await createOrder({plan_id: plan.plan_id, config_version: plan.config_version});
        if (!order.code_url) {
          message.error('未获取支付凭据');
          return;
        }
        setPaying({orderId: order.id, codeUrl: order.code_url, amount: String(order.amount)});
      } catch (cause) {
        if (cause instanceof ApiRequestError && cause.problem.code === 'PLAN_CONFIG_CHANGED') {
          await plans.refetch();
          message.warning('套餐配置已变化，已刷新，请重新确认');
          return;
        }
        throw cause;
      }
    });
  const sub = subscription.data;
  const seats = detail.data?.seats;
  return (
    <>
      <PageHeader title="组织套餐" description="订阅快照权益、固定席位套餐变更与续费" />
      {subscription.isError && (
        <Alert
          type="warning"
          showIcon
          message="组织当前无在期订阅（到期 0 席位存续态）"
          description="已购积分批次按自身有效期独立有效；重新购买在售套餐可恢复席位（组织与成员关系保留）。"
        />
      )}
      {sub && (
        <Card title="当前订阅" size="small">
          <Descriptions
            column={3}
            size="small"
            items={[
              {key: 'status', label: '状态', children: <Tag>{sub.status}</Tag>},
              {key: 'plan', label: '套餐', children: `${sub.name}（${sub.code}）`},
              {key: 'snapshot', label: '套餐快照', children: sub.plan_snapshot_id},
              {key: 'cycle', label: '周期', children: `${sub.billing_cycle} · ${sub.currency} ${sub.price}`},
              {key: 'credits', label: '快照积分', children: `${sub.credits_included}（赠送 ${sub.bonus_credits}）`},
              {key: 'validity', label: '积分有效期', children: sub.validity_days == null ? '长期有效' : `${sub.validity_days} 天`},
              {key: 'period', label: '订阅周期', children: `${sub.period_start} ~ ${sub.period_end}`},
              {
                key: 'seats',
                label: '席位（占用对照）',
                children: `${sub.seat_count} 席 · 已用 ${seats?.active_used ?? '-'} · 待接受 ${
                  seats?.pending_invitations ?? '-'
                }`,
              },
              {
                key: 'auto',
                label: '自动续费',
                children: (
                  <Switch
                    checked={sub.auto_renew}
                    onChange={enabled =>
                      runOp(async () => {
                        await setAutoRenew(orgId, enabled);
                        message.success(
                          enabled
                            ? '已开启（到期前 3 天窗口自动扣款，至多 3 次；到期前 7/1 天各一封提醒）'
                            : '已关闭（权益保留至本期结束）',
                        );
                        queryClient.invalidateQueries({queryKey: ['org-subscription', orgId]});
                      })
                    }
                  />
                ),
              },
              {
                key: 'cancel',
                label: '退订',
                children: (
                  <Popconfirm
                    title="退订（关闭自动续费）？"
                    description="不触发退款；权益保留至当前周期结束，到期后 0 席位存续。"
                    onConfirm={() =>
                      runOp(async () => {
                        await cancelSubscription(orgId);
                        message.success('已退订（权益保留至 period_end）');
                        queryClient.invalidateQueries({queryKey: ['org-subscription', orgId]});
                      })
                    }
                  >
                    <Button size="small" danger>
                      退订
                    </Button>
                  </Popconfirm>
                ),
              },
            ]}
          />
        </Card>
      )}
      <Card title="变更与续费（在售组织套餐）" size="small" style={{marginTop: token.margin}}>
        <Space orientation="vertical" style={{width: '100%'}}>
          <Row gutter={[token.margin, token.margin]}>
            {(plans.data ?? []).map(plan => (
              <Col key={plan.plan_id} xs={24} sm={12} xl={8}>
                <Card size="small" title={plan.name} styles={{body: {display: 'flex', flexDirection: 'column', gap: token.marginSM}}}>
                  <Space orientation="vertical" size={4}>
                    <Tag color="blue">固定 {plan.seat_count} 席</Tag>
                    <span>¥{plan.price} / {plan.billing_cycle === 'monthly' ? '月' : plan.billing_cycle === 'yearly' ? '年' : '次'}</span>
                    <span>{plan.credits_included} 积分 · 赠送 {plan.bonus_credits}</span>
                    <Button type="primary" style={{marginTop: 'auto'}} onClick={() => startPay(plan)}>
                      {sub && ['active', 'past_due'].includes(sub.status) ? '续费/升级' : '购买'}
                    </Button>
                  </Space>
                </Card>
              </Col>
            ))}
          </Row>
          <Alert
            type="info"
            showIcon
            message={`席位变更占用对照：当前 active 成员＋待接受邀请 = ${
              (seats?.active_used ?? 0) + (seats?.pending_invitations ?? 0)
            }；缩减低于占用将被拒绝并说明`}
          />
        </Space>
      </Card>
      <PaymentModal
        order={paying}
        onClose={() => setPaying(null)}
        onPaid={() => {
          setPaying(null);
          message.success('支付成功，订阅已更新（席位即时生效）');
          queryClient.invalidateQueries({queryKey: ['org-subscription', orgId]});
          queryClient.invalidateQueries({queryKey: ['organization', orgId]});
        }}
        onAborted={status => {
          setPaying(null);
          if (status === 'payment_conflict') {
            message.error('订单进入人工处置（payment_conflict），请联系运营');
          } else {
            message.error(`订单未完成（${status}），可重新发起支付`);
          }
        }}
      />
    </>
  );
}
