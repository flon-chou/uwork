// 组织套餐（console-ui §5.2 套餐与用量组；US-ENT-16）：当前订阅卡/席位变更占用对照/续费/
// 自动续费开关（到期前 7/1 天提醒口径）/支付跳转与回跳（下单→二维码＋订单轮询→成功刷新订阅）。
// 组织用量与审计菜单不展示（US-ENT-12 P1）。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Descriptions, Modal, Popconfirm, QRCode, Space, Switch, Tag} from 'antd';
import {useEffect, useState} from 'react';
import {
  cancelSubscription,
  createOrder,
  fetchOrder,
  fetchOrganization,
  fetchOrganizationPlans,
  fetchSubscription,
  setAutoRenew,
} from '@/api/organization';
import {useRunOp} from '@/api/runOp';
import PageHeader from '@/components/PageHeader';
import {useMyOrganization} from '../workspace/WorkspacePage';

export default function OrgPlanPage() {
  const {message} = App.useApp();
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
  const [paying, setPaying] = useState<{orderId: string; codeUrl: string; amount: string} | null>(
    null,
  );
  // 订单状态轮询（P-12）：react-query refetchInterval 承载（2s），paid/conflict 收敛
  // ——全部 hooks 先于早退 return（React 钩子次序纪律）
  const poll = useQuery({
    queryKey: ['order-poll', paying?.orderId],
    queryFn: () => fetchOrder(paying!.orderId),
    enabled: !!paying,
    refetchInterval: query => (query.state.data?.status === 'created' ? 2000 : false),
  });
  const pollStatus = poll.data?.status;
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    if (!paying) {
      setSettled(false);
      return;
    }
    if (pollStatus === 'paid' && !settled) {
      setSettled(true);
      setPaying(null);
      message.success('支付成功，订阅已更新（席位即时生效）');
      queryClient.invalidateQueries({queryKey: ['org-subscription', orgId]});
      queryClient.invalidateQueries({queryKey: ['organization', orgId]});
    } else if (pollStatus === 'payment_conflict' && !settled) {
      setSettled(true);
      setPaying(null);
      message.error('订单进入人工处置（payment_conflict），请联系运营');
    }
  }, [pollStatus, paying, settled, message, orgId, queryClient]);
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
      <Card title="变更与续费（在售组织套餐版本）" size="small" style={{marginTop: 16}}>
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
      <Modal
        open={!!paying}
        title={`支付（¥${paying?.amount ?? ''}）`}
        footer={null}
        onCancel={() => {
          /* 支付跳转回跳：关闭弹窗后可经订单状态轮询继续确认；未支付订单不产生扣款 */
        }}
      >
        <Space direction="vertical" align="center" style={{width: '100%'}}>
          {paying?.codeUrl && <QRCode value={paying.codeUrl} size={200} />}
          <Tag color={paying ? 'processing' : 'default'}>
            {paying ? '等待支付确认（订单轮询中）…' : '已停止轮询（可重新发起支付）'}
          </Tag>
        </Space>
      </Modal>
    </>
  );
}
