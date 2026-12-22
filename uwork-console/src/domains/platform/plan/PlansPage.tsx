import {useQuery, useQueryClient} from '@tanstack/react-query';
import {
  Alert,
  App,
  Button,
  Col,
  Empty,
  Flex,
  Row,
  Segmented,
  Spin,
  Space,
  Typography,
  theme,
} from 'antd';
import {useState} from 'react';
import {getExchangeRatio} from '@/api/model';
import {
  getTrialMetrics,
  listPlans,
  updatePlan,
  type Plan,
  type PlanAudience,
  type PlanStatus,
} from '@/api/plan';
import {ApiRequestError} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import MetricCard from '@/components/MetricCard';
import PageHeader from '@/components/PageHeader';
import PlanCard from './PlanCard';
import PlanDrawer from './PlanDrawer';

const AUDIENCE_OPTIONS = [
  {value: 'personal', label: '个人'},
  {value: 'organization', label: '组织'},
  {value: 'trial', label: '体验'},
];

export default function PlansPage() {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const queryClient = useQueryClient();
  const [audience, setAudience] = useState<PlanAudience>('personal');
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState<string | null>(null);
  const [pending, setPending] = useState<Plan | null>(null);
  const list = useQuery({queryKey: ['plans'], queryFn: () => listPlans()});
  const exchangeRatio = useQuery({queryKey: ['exchange-ratio'], queryFn: getExchangeRatio});
  const platformRatio = exchangeRatio.data?.ratio ?? null;
  const ratioUnset = exchangeRatio.isSuccess && platformRatio === null;
  const nonTrialBlocked = ratioUnset && audience !== 'trial';
  const trialMetrics = useQuery({
    queryKey: ['trial-metrics'],
    queryFn: getTrialMetrics,
    enabled: audience === 'trial',
  });
  const plans = (list.data ?? []).filter(plan => plan.audience === audience);
  const selectedPlan = list.data?.find(plan => plan.plan_id === selectedPlanId) ?? null;

  const saveToCache = (saved: Plan) => {
    queryClient.setQueryData<Plan[]>(['plans'], current => {
      const exists = current?.some(plan => plan.plan_id === saved.plan_id);
      if (!exists) {
        return [...(current ?? []), saved];
      }
      return current?.map(plan => (plan.plan_id === saved.plan_id ? saved : plan));
    });
  };

  const handleSaved = async (saved?: Plan) => {
    if (!saved) {
      await queryClient.invalidateQueries({queryKey: ['plans']});
      return;
    }
    saveToCache(saved);
    setAudience(saved.audience);
    setDrawerOpen(false);
    setSelectedPlanId(null);
    if (saved.audience === 'trial') {
      await queryClient.invalidateQueries({queryKey: ['trial-metrics']});
    }
  };

  const executeStatusChange = async () => {
    if (!pending) {
      return;
    }
    const status: PlanStatus = pending.status === 'active' ? 'disabled' : 'active';
    try {
      const updated = await updatePlan(pending.plan_id, {
        expected_config_version: pending.config_version,
        status,
        // 状态切换不改写包含积分：携带现有值使派生态/手工优惠来源判定保持原状
        credits_included: pending.credits_included,
      });
      saveToCache(updated);
      message.success(status === 'active' ? '套餐已上架' : '套餐已下架，当前已付费周期不变');
      setPending(null);
      if (audience === 'trial') {
        await queryClient.invalidateQueries({queryKey: ['trial-metrics']});
      }
    } catch (cause) {
      if (cause instanceof ApiRequestError && cause.problem.code === 'PLAN_CONFIG_CHANGED') {
        await queryClient.invalidateQueries({queryKey: ['plans']});
        message.warning('套餐配置已变化，已刷新，请重新确认');
        setPending(null);
        return;
      }
      throw cause;
    }
  };

  return (
    <Space orientation="vertical" size={16} style={{width: '100%'}}>
      <PageHeader
        title="套餐管理"
        description="维护当前套餐商品要素；编辑只影响新订单与后续续费。"
        actions={
          <Button
            type="primary"
            onClick={() => setDrawerOpen(true)}
            disabled={nonTrialBlocked}>
            新建套餐
          </Button>
        }
      />
      <Segmented value={audience} onChange={value => setAudience(value as PlanAudience)} options={AUDIENCE_OPTIONS} />
      {nonTrialBlocked && (
        <Alert
          type="warning"
          showIcon
          title="平台兑换比例未设置：暂不能创建或编辑非体验套餐"
          description={
            <Flex align="center" gap={token.marginXS} wrap>
              <Typography.Text>请先到系统设置「计费设置」维护平台兑换比例。</Typography.Text>
              <Button type="link" href="/ops/settings/billing" style={{padding: 0}}>
                前往计费设置
              </Button>
            </Flex>
          }
        />
      )}
      {list.isError && <Alert type="error" showIcon title="套餐列表读取失败，请稍后重试" />}
      {audience === 'trial' && (
        <Row gutter={[token.margin, token.margin]}>
          <Col xs={24} sm={8}>
            <MetricCard label="发放中批次" value={trialMetrics.data?.active_lots ?? '—'} loading={trialMetrics.isLoading} />
          </Col>
          <Col xs={24} sm={8}>
            <MetricCard label="累计发放积分" value={trialMetrics.data?.granted_credits ?? '—'} loading={trialMetrics.isLoading} />
          </Col>
          <Col xs={24} sm={8}>
            <MetricCard label="获发账号数" value={trialMetrics.data?.granted_accounts ?? '—'} loading={trialMetrics.isLoading} />
          </Col>
        </Row>
      )}
      <Spin spinning={list.isLoading}>
        {plans.length === 0 ? (
          <Empty description="当前分类暂无套餐" />
        ) : (
          <Row gutter={[token.margin, token.margin]}>
            {plans.map(plan => (
              <Col key={plan.plan_id} xs={24} sm={12} xl={8}>
                <PlanCard
                  plan={plan}
                  editDisabled={nonTrialBlocked}
                  onEdit={() => {
                    setSelectedPlanId(plan.plan_id);
                    setDrawerOpen(true);
                  }}
                  onToggleStatus={() => setPending(plan)}
                />
              </Col>
            ))}
          </Row>
        )}
      </Spin>
      <PlanDrawer
        plan={selectedPlan}
        audience={audience}
        platformRatio={platformRatio}
        open={drawerOpen}
        onClose={() => {
          setDrawerOpen(false);
          setSelectedPlanId(null);
        }}
        onSaved={handleSaved}
      />
      <ConfirmChange
        open={pending !== null}
        title={`${pending?.status === 'active' ? '下架' : '上架'}套餐 ${pending?.name ?? ''}`}
        diffRows={pending ? [{
          field: '套餐状态',
          before: pending.status === 'active' ? '在售' : '已下架',
          after: pending.status === 'active' ? '已下架' : '在售',
        }] : []}
        impact={
          pending?.status === 'active'
            ? ['下架后阻止新首购、升级与手动/自动续费', '当前已付费周期、积分批次与账单不变']
            : ['上架后公开套餐卡可见，可接受新订单', '已有周期、积分批次与账单不变']
        }
        onConfirm={executeStatusChange}
        onCancel={() => setPending(null)}
      />
    </Space>
  );
}
