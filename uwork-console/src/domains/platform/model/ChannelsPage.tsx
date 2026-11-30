import {useQuery, useQueryClient} from '@tanstack/react-query';
import {App, Button, Card, Col, Empty, Flex, Row, Space, Typography, theme} from 'antd';
import {useState} from 'react';
import {
  listChannels,
  patchChannel,
  probeChannel,
  type Channel,
  type ProbeResult,
} from '@/api/model';
import {formatApiError} from '@/api/http';
import PageHeader from '@/components/PageHeader';
import ModelIcon from '@/components/ModelIcon';
import SecretConfiguredTag from '@/components/SecretConfiguredTag';
import StatusTag from '@/components/StatusTag';
import ChannelSetupDrawer from './ChannelSetupDrawer';

export default function ChannelsPage() {
  const {message} = App.useApp();
  const {token} = theme.useToken();
  const queryClient = useQueryClient();
  const list = useQuery({queryKey: ['channels'], queryFn: listChannels});
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerChannel, setDrawerChannel] = useState<Channel | null>(null);
  const [probes, setProbes] = useState<Record<string, ProbeResult>>({});
  const [probing, setProbing] = useState<string | null>(null);
  const [statusPending, setStatusPending] = useState<string | null>(null);

  const openCreate = () => {
    setDrawerChannel(null);
    setDrawerOpen(true);
  };

  const openChannel = (channel: Channel) => {
    setDrawerChannel(channel);
    setDrawerOpen(true);
  };

  const probe = async (id: string) => {
    setProbing(id);
    try {
      const result = await probeChannel(id);
      setProbes(previous => ({...previous, [id]: result}));
      void queryClient.invalidateQueries({queryKey: ['channels']});
    } catch (cause) {
      message.error(formatFailure(cause, '渠道探活失败，请稍后重试'));
    } finally {
      setProbing(null);
    }
  };

  const toggleStatus = async (channel: Channel) => {
    const status = channel.status === 'active' ? 'disabled' : 'active';
    setStatusPending(channel.id);
    try {
      await patchChannel(channel.id, {status});
      message.success(status === 'active' ? '渠道已启用' : '渠道已停用');
      void queryClient.invalidateQueries({queryKey: ['channels']});
    } catch (cause) {
      message.error(formatFailure(cause, '渠道状态更新失败，请稍后重试'));
    } finally {
      setStatusPending(null);
    }
  };

  const channelItems = list.data ?? [];
  const isEmpty = !list.isLoading && !list.isError && channelItems.length === 0;

  return (
    <>
      <PageHeader
        title="模型渠道"
        description="管理上游供应商连接、密钥与渠道模型；探活仅检查上游连通性，不发用户流量。"
        actions={isEmpty ? undefined : (
          <Button type="primary" onClick={openCreate}>
            新建模型渠道
          </Button>
        )}
      />
      {list.isError && (
        <Card style={{marginBottom: token.marginLG}}>
          <Typography.Text type="danger">
            {formatFailure(list.error, '渠道列表加载失败，请稍后重试')}
          </Typography.Text>
        </Card>
      )}
      {isEmpty ? (
        <Empty
          description={(
            <Flex vertical align="center" gap={token.marginMD}>
              <Typography.Text type="secondary">暂无模型渠道</Typography.Text>
              <Button type="primary" onClick={openCreate}>新建模型渠道</Button>
            </Flex>
          )}
        />
      ) : (
        <Row gutter={[token.marginLG, token.marginLG]}>
          {channelItems.map(channel => {
            const latestProbe = probes[channel.id];
            const probeAt = latestProbe?.checked_at ?? channel.last_probe_at;
            const probeOk = latestProbe ? latestProbe.ok : channel.last_probe_ok;
            const httpStatus = latestProbe ? latestProbe.http_status : channel.last_probe_http_status;
            const latency = latestProbe ? latestProbe.latency_ms : channel.last_probe_latency_ms;
            const modelCount = channel.model_count ?? channel.model_catalog.length;
            return (
              <Col key={channel.id} xs={24} sm={12} xl={8}>
                <Card
                  title={(
                    <Flex align="center" gap={token.marginSM} style={{minWidth: 0, width: '100%'}}>
                      <ModelIcon iconUrl={channel.icon_url} size={40} />
                      <Flex vertical gap={token.marginXS} style={{minWidth: 0}}>
                        <Typography.Text strong ellipsis style={{fontSize: token.fontSizeLG}}>
                          {channel.name}
                        </Typography.Text>
                        <Typography.Text type="secondary" ellipsis>
                          {channel.provider_label || channel.provider}
                        </Typography.Text>
                      </Flex>
                    </Flex>
                  )}
                  extra={(
                    <StatusTag
                      status={channel.status}
                      label={channel.status === 'active' ? '已启用' : '已停用'}
                    />
                  )}
                  actions={[
                    <Button key="manage" type="primary" onClick={() => openChannel(channel)}>
                      管理
                    </Button>,
                    <Button
                      key="probe"
                      type="link"
                      loading={probing === channel.id}
                      onClick={() => probe(channel.id)}>
                      探活
                    </Button>,
                    <Button
                      key="status"
                      type="link"
                      danger={channel.status === 'active'}
                      loading={statusPending === channel.id}
                      onClick={() => toggleStatus(channel)}>
                      {channel.status === 'active' ? '停用' : '启用'}
                    </Button>,
                  ]}>
                  <Flex vertical gap={token.marginMD}>
                    <Flex justify="space-between" align="center">
                      <Typography.Text type="secondary">API 密钥</Typography.Text>
                      <SecretConfiguredTag
                        configured={channel.api_key_configured}
                        updatedAt={channel.updated_at}
                      />
                    </Flex>
                    <Flex justify="space-between" align="center">
                      <Typography.Text type="secondary">模型数量</Typography.Text>
                      <Space size={token.marginXS}>
                        <Typography.Text>{modelCount} 个模型</Typography.Text>
                        {modelCount === 0 && <StatusTag status="pending" label="待完善" />}
                      </Space>
                    </Flex>
                    <Flex vertical gap={token.marginXS}>
                      <Typography.Text type="secondary">
                        最近探活：{probeAt ? formatDateTime(probeAt) : '未探活'}
                      </Typography.Text>
                      <Flex align="center" gap={token.marginXS}>
                        <Typography.Text type="secondary">结果</Typography.Text>
                        <StatusTag
                          status={probeOk == null ? 'draft' : probeOk ? 'published' : 'failed'}
                          label={probeOk == null ? '未探活' : probeOk ? '成功' : '失败'}
                        />
                        <Typography.Text type="secondary">
                          HTTP {httpStatus ?? '—'}
                          {latency !== null && latency !== undefined ? ` · ${latency} ms` : ''}
                        </Typography.Text>
                      </Flex>
                    </Flex>
                  </Flex>
                </Card>
              </Col>
            );
          })}
        </Row>
      )}
      <ChannelSetupDrawer
        open={drawerOpen}
        channel={drawerChannel}
        onClose={() => setDrawerOpen(false)}
        onSaved={updated => {
          setDrawerChannel(updated);
          void queryClient.invalidateQueries({queryKey: ['channels']});
        }}
      />
    </>
  );
}

function formatDateTime(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('zh-CN', {hour12: false});
}

function formatFailure(cause: unknown, fallback: string) {
  const failure = formatApiError(cause, fallback);
  const metadata = [
    failure.code,
    failure.traceId ? `trace_id: ${failure.traceId}` : undefined,
  ].filter(Boolean);
  return `${failure.detail}${metadata.length > 0 ? `（${metadata.join('，')}）` : ''}`;
}
