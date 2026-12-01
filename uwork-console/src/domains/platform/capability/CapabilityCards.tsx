import {Button, Card, Flex, Tag, Typography, theme} from 'antd';
import type {Capability, CapabilityKind, CapabilityVersion} from '@/api/catalog';
import CapabilityIcon from '@/components/CapabilityIcon';
import StatusTag from '@/components/StatusTag';
import {capabilityMeta} from './capabilityMeta';

export function latestCapabilityVersion(capability: Capability): CapabilityVersion | undefined {
  const versions = capability.versions ?? [];
  return versions.find(version => version.status === 'published')
    ?? versions.find(version => version.status === 'draft')
    ?? versions[0];
}

export function CapabilityCard({
  capability,
  onOpen,
  onUpload,
}: {
  capability: Capability;
  onOpen: (capability: Capability) => void;
  onUpload: (capability: Capability) => void;
}) {
  const {token} = theme.useToken();
  const meta = capabilityMeta(capability.kind);
  const latest = latestCapabilityVersion(capability);
  return (
    <article style={{minWidth: 0, height: '100%'}}>
      <Card
        hoverable
        style={{height: '100%'}}
        styles={{body: {display: 'flex', flexDirection: 'column', gap: token.marginSM}}}>
        <Flex align="flex-start" justify="space-between" gap={token.marginSM}>
          <Flex vertical gap={token.marginXS} style={{minWidth: 0}}>
            <Flex align="center" gap={token.marginXS}>
              <Tag color={meta.color}>{meta.label}</Tag>
              <StatusTag status={capability.status} />
            </Flex>
            {/* 图标解析顺序（§3.17）：icon_key → 已知发布者品牌图标 → 类型默认图标（组件内回退） */}
            <Flex align="center" gap={token.marginSM}>
              <CapabilityIcon
                iconKey={latest?.capability_json?.icon_key ?? null}
                kind={capability.kind}
                size={40}
              />
              {/* 标题与详情按钮进入同一 Drawer */}
              <Typography.Title
                level={2}
                ellipsis
                onClick={() => onOpen(capability)}
                style={{
                  fontSize: token.fontSizeLG,
                  lineHeight: 1.4,
                  margin: 0,
                  cursor: 'pointer',
                  minWidth: 0}}>
                {capability.display_name}
              </Typography.Title>
            </Flex>
            <Typography.Text type="secondary">发布者：{capability.publisher}</Typography.Text>
          </Flex>
          {latest && <Tag style={{marginInlineEnd: 0}}>v{latest.version}</Tag>}
        </Flex>
        <Typography.Paragraph
          type="secondary"
          ellipsis={{rows: 2, tooltip: capability.summary ?? undefined}}
          style={{margin: 0, minHeight: 44}}>
          {capability.summary ?? '暂无摘要'}
        </Typography.Paragraph>
        <Flex justify="space-between" align="center" gap={token.marginSM} style={{marginTop: 'auto'}}>
          <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
            {latest ? `当前版本 ${latest.version}` : '尚未上传版本'}
          </Typography.Text>
          <Flex gap={token.marginXS}>
            <Button type="link" size="small" onClick={() => onOpen(capability)}>详情</Button>
            <Button type="link" size="small" onClick={() => onUpload(capability)}>上传新版本</Button>
          </Flex>
        </Flex>
      </Card>
    </article>
  );
}

export function CapabilityNewCard({kind, onClick}: {kind: CapabilityKind; onClick: () => void}) {
  const {token} = theme.useToken();
  const meta = capabilityMeta(kind);
  return (
    <Button
      block
      type="dashed"
      onClick={onClick}
      style={{
        height: 'auto',
        aspectRatio: '16 / 9',
        borderRadius: token.borderRadiusLG,
        borderStyle: 'dashed',
      }}>
      <Flex vertical align="center" justify="center" gap={token.marginSM}>
        <Typography.Text style={{fontSize: token.fontSizeHeading3, lineHeight: token.lineHeight}}>+</Typography.Text>
        <Typography.Text strong>{meta.createLabel}</Typography.Text>
        <Typography.Text type="secondary">创建草稿后上传 zip 版本</Typography.Text>
      </Flex>
    </Button>
  );
}
