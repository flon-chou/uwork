// 组织套餐（console-ui §5.2 套餐与用量组；US-ENT-16）：当前订阅卡/席位变更占用对照/续费/
// 自动续费开关（到期前 7/1 天提醒口径）/支付（共享 PaymentModal：二维码＋订单轮询＋可关闭）。
// 组织用量与审计菜单不展示（US-ENT-12 P1）。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Descriptions, Popconfirm, Space, Switch, Tag, theme} from 'antd';
import {useState} from 'react';
import {
  cancelSubscription,
  createOrder,
  fetchOrganization,
  fetchOrganizationPlans,
  fetchSubscription,
  setAutoRenew,
} from '@/api/organization';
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
  const plans = useQuery({queryKey: ['public-org-plans'], queryFn: fetchOrganizationPlans});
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
  const startPay = (planVersionId: string, seats?: number) =>
    runOp(async () => {
      const order = await createOrder({plan_version_id: planVersionId, seats});
      if (!order.code_url) {
        message.error('未获取支付凭据');
        return;
      }
      setPaying({orderId: order.id, codeUrl: order.code_url, amount: String(order.amount)});
    });
  const versions = (plans.data?.plans ?? []).flatMap(p => p.versions);
  const sub = subscription.data;
  const seats = detail.data?.seats;
  return (
    <>
      <PageHeader title="组织套餐" description="订阅卡/席位变更/续费与自动续费" />
      {subscription.isError && (
        <Alert
          type="warning"
          showIcon
          message="组织当前无在期订阅（到期 0 席位存续态）"
          description="已购积分批次按自身有效期独立有效；重新购买按在售版本首购恢复席位（组织与成员关系保留）。"
        />
      )}
      {sub && (
        <Card title="当前订阅" size="small">
          <Descriptions
            column={3}
            size="small"
            items={[
              {key: 'status', label: '状态', children: <Tag>{sub.status}</Tag>},
              {key: 'cycle', label: '周期', children: `${sub.billing_cycle} · ¥${sub.price}`},
              {key: 'period', label: '有效期', children: `${sub.period_start} ~ ${sub.period_end}`},
              {
                key: 'seats',
                label: '席位（占用对照）',
                children: `${sub.seats} 席 · 已用 ${seats?.active_used ?? '-'} · 待接受 ${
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
      <Card title="变更与续费（在售组织套餐版本）" size="small" style={{marginTop: token.margin}}>
        <Space direction="vertical">
          {versions.map(v => (
            <Space key={v.plan_version_id}>
              <Tag color="blue">
                v{v.version} · ¥{v.price}/{v.billing_cycle === 'monthly' ? '月' : '年'} ·{' '}
                {v.credits_included} 积分 · {v.seat_count ?? '-'} 席
              </Tag>
              <Button size="small" onClick={() => startPay(v.plan_version_id)}>
                {sub && sub.plan_version_id === v.plan_version_id ? '续费' : '升级/购买'}
              </Button>
            </Space>
          ))}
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
