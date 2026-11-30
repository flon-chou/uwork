import {
  ApiOutlined,
  EditOutlined,
  EllipsisOutlined,
  PlayCircleOutlined,
  StopOutlined,
} from '@ant-design/icons';
import {useQuery, useQueryClient} from '@tanstack/react-query';
import {App, Button, Card, Col, Dropdown, Empty, Flex, Row, Space, Typography, theme} from 'antd';
import {useState, type ReactNode} from 'react';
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

function ChannelMeta({label, children}: {label: string; children: ReactNode}) {
  const {token} = theme.useToken();
  return (
    <Flex vertical gap={token.marginXXS}>
      <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
        {label}
      </Typography.Text>
      {children}
    </Flex>
  );
}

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
        description="管理上游供应商连接、凭证与渠道模型。"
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
            const modelCount = channel.model_count ?? channel.model_catalog.length;
            const providerLabel = providerSuffix(channel);
            return (
              <Col key={channel.id} xs={24} sm={12} xl={8}>
                <Card
                  title={(
                    <Flex align="center" gap={token.marginSM} style={{minWidth: 0, width: '100%'}}>
                      <ModelIcon iconUrl={channel.icon_url} size={40} />
                      <Flex align="center" gap={token.marginXXS} style={{minWidth: 0}}>
                        <Typography.Text strong ellipsis style={{fontSize: token.fontSizeLG}}>
                          {channel.name}
                        </Typography.Text>
                        {providerLabel && (
                          <Flex align="center" gap={token.marginXXS} style={{minWidth: 0}}>
                            <Typography.Text type="secondary">·</Typography.Text>
                            <Typography.Text type="secondary" ellipsis style={{fontSize: token.fontSizeSM}}>
                              {providerLabel}
                            </Typography.Text>
                          </Flex>
                        )}
                      </Flex>
                    </Flex>
                  )}
                  extra={(
                    <Flex align="center" gap={token.marginXS}>
                      <Button
                        type="text"
                        size="small"
                        aria-label="编辑渠道"
                        icon={<EditOutlined />}
                        onClick={() => openChannel(channel)}
                      />
                      <Dropdown
                        trigger={['click']}
                        placement="bottomRight"
                        menu={{
                          items: [
                            {
                              key: 'probe',
                              label: '检测连接',
                              icon: <ApiOutlined />,
                              disabled: probing === channel.id,
                            },
                            {type: 'divider'},
                            {
                              key: 'toggle',
                              label: channel.status === 'active' ? '停用' : '启用',
                              icon: channel.status === 'active' ? <StopOutlined /> : <PlayCircleOutlined />,
                              danger: channel.status === 'active',
                              disabled: statusPending === channel.id,
                            },
                          ],
                          onClick: ({key}) => {
                            if (key === 'probe') {
                              void probe(channel.id);
                            } else if (key === 'toggle') {
                              void toggleStatus(channel);
                            }
                          },
                        }}>
                        <Button
                          type="text"
                          size="small"
                          aria-label="更多操作"
                          icon={<EllipsisOutlined />}
                        />
                      </Dropdown>
                    </Flex>
                  )}>
                  <Flex vertical gap={token.marginMD}>
                    <Flex gap={token.marginLG} wrap="wrap">
                      <ChannelMeta label="凭证">
                        <SecretConfiguredTag
                          configured={channel.api_key_configured}
                          updatedAt={channel.updated_at}
                        />
                      </ChannelMeta>
                      <ChannelMeta label="模型">
                        <Space size={token.marginXS}>
                          <Typography.Text strong>{modelCount} 个</Typography.Text>
                          {modelCount === 0 && <StatusTag status="pending" label="待完善" />}
                        </Space>
                      </ChannelMeta>
                      <ChannelMeta label="连接">
                        <StatusTag
                          status={probeOk == null ? 'draft' : probeOk ? 'published' : 'failed'}
                          label={probeStatusLabel(probeOk)}
                        />
                      </ChannelMeta>
                    </Flex>
                    <Flex
                      justify="space-between"
                      align="center"
                      style={{
                        paddingTop: token.paddingSM,
                        borderTop: `1px solid ${token.colorBorderSecondary}`,
                      }}>
                      <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                        最近检查 {probeAt ? formatDateTime(probeAt) : '—'}
                      </Typography.Text>
                      <StatusTag
                        status={channel.status}
                        label={channel.status === 'active' ? '已启用' : '已停用'}
                      />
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

function providerDisplayName(channel: Channel) {
  const label = channel.provider_label || channel.provider;
  return label.replace(/[（(][^）)]*[）)]/g, '').trim() || label;
}

function providerSuffix(channel: Channel) {
  const label = providerDisplayName(channel);
  return channel.name.includes(label) ? null : label;
}

function probeStatusLabel(ok: boolean | null) {
  return ok == null ? '未检查' : ok ? '连接正常' : '连接异常';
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
