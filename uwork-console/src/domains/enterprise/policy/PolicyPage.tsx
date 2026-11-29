// 组织策略（console-ui §5.2 治理组；US-ENT-09/10/11）：模型白名单编辑器（Select tags）/
// 自定义能力开关/并发上限；影响面提示；未启用字段不展示；
// 保存反馈带「下一轮生效」时机说明。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, InputNumber, Select, Space, Switch, theme} from 'antd';
import {useEffect, useState} from 'react';
import {fetchOrganization, fetchPolicy, updatePolicy} from '@/api/organization';
import {useRunOp} from '@/api/runOp';
import {FormGrid} from '@/components/FormGrid';
import PageHeader from '@/components/PageHeader';
import {useMyOrganization} from '../workspace/WorkspacePage';

export default function PolicyPage() {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const runOp = useRunOp();
  const queryClient = useQueryClient();
  const me = useMyOrganization();
  const org = me.data;
  const orgId = org?.organization?.id;
  const manager = org?.role === 'owner' || org?.role === 'admin';
  const policy = useQuery({queryKey: ['org-policy', orgId], queryFn: () => fetchPolicy(orgId!), enabled: !!orgId});
  const orgDetail = useQuery({
    queryKey: ['organization', orgId],
    queryFn: () => fetchOrganization(orgId!),
    enabled: !!orgId,
  });
  const [models, setModels] = useState<string[]>([]);
  const [capabilitiesDisabled, setCapabilitiesDisabled] = useState(false);
  const [concurrency, setConcurrency] = useState<number | null>(null);
  const [dirty, setDirty] = useState(false);
  useEffect(() => {
    if (policy.data) {
      setModels(policy.data.allowed_model_ids ?? []);
      setCapabilitiesDisabled(policy.data.custom_capability_disabled);
      setConcurrency(policy.data.max_concurrent_runs);
      setDirty(false);
    }
  }, [policy.data]);
  if (!orgId) {
    return (
      <>
        <PageHeader title="组织策略" />
        <Alert type="info" title="尚未加入组织" />
      </>
    );
  }
  if (!manager) {
    return (
      <>
        <PageHeader title="组织策略" />
        <Alert type="info" title="策略配置需要组织 owner/admin 权限（授权模型集经工作台摘要可见）" />
      </>
    );
  }
  const memberCount = orgDetail.data?.seats.active_used ?? 0;
  return (
    <>
      <PageHeader
        title="组织策略"
        description="模型白名单/自定义能力开关/并发上限；变更下一轮生效（在途轮保持快照）"
      />
      <Space orientation="vertical" style={{width: '100%'}} size="middle">
        <Card title="模型白名单（allowed_model_ids）" size="small">
          <Select
            mode="tags"
            style={{width: '100%'}}
            placeholder="留空＝不收窄（全部公开模型）；输入模型 ID 回车添加"
            value={models}
            onChange={v => {
              setModels(v);
              setDirty(true);
            }}
          />
          <Alert
            style={{marginTop: token.marginXS}}
            type="info"
            showIcon
            title={`影响面：白名单外模型将对全部 ${memberCount} 名成员三层拒绝（网关 403＋预检拒＋客户端置灰）`}
          />
        </Card>
        <FormGrid>
          <Card title="自定义能力" size="small">
            <Space>
              <Switch
                checked={capabilitiesDisabled}
                onChange={v => {
                  setCapabilitiesDisabled(v);
                  setDirty(true);
                }}
              />
              <span>禁用自定义能力（三种创建方式全部关闭）</span>
            </Space>
          </Card>
          <Card title="并发上限（max_concurrent_runs）" size="small">
            <Space>
              <InputNumber
                min={1}
                value={concurrency}
                placeholder={`默认＝有效席位（当前 ${orgDetail.data?.seats.total ?? '-'}）`}
                onChange={v => {
                  setConcurrency(v);
                  setDirty(true);
                }}
              />
              <span>留空＝按席位；显式配置只能收窄</span>
            </Space>
          </Card>
        </FormGrid>
        {/* 保存动作固定底部（随滚动可见，不遮挡字段） */}
        <div
          style={{
            position: 'sticky',
            bottom: 0,
            background: token.colorBgContainer,
            borderTop: `1px solid ${token.colorBorderSecondary}`,
            paddingTop: token.paddingSM,
            paddingBottom: token.padding,
            display: 'flex',
            justifyContent: 'flex-end',
          }}>
          <Button
            type="primary"
            disabled={!dirty}
            onClick={() =>
              runOp(async () => {
                await updatePolicy(orgId, {
                  allowed_model_ids: models,
                  custom_capability_disabled: capabilitiesDisabled,
                  max_concurrent_runs: concurrency,
                });
                message.success('已保存，下一轮生效');
                setDirty(false);
                queryClient.invalidateQueries({queryKey: ['org-policy', orgId]});
              })
            }
          >
            保存策略
          </Button>
        </div>
      </Space>
    </>
  );
}
