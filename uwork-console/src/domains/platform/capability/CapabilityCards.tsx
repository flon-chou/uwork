import {App, Button, Card, Flex, Tag, Tooltip, Typography, theme} from 'antd';
import {useState} from 'react';
import {publishVersion, type Capability, type CapabilityKind, type CapabilityVersion} from '@/api/catalog';
import CapabilityIcon from '@/components/CapabilityIcon';
import ConfirmChange from '@/components/ConfirmChange';
import StatusTag from '@/components/StatusTag';
import {CapabilityActions} from '../catalog/VersionActions';
import {capabilityMeta} from './capabilityMeta';
import ConnectorEditModal from './ConnectorEditModal';

/** 来源中文名（§3.17；manual=手动创建，其余为第三方来源）。 */
const SOURCE_LABELS: Record<string, string> = {
  manual: '手动',
  skillhub: 'SkillHub',
  modelscope: '魔搭',
  mcp: 'MCP',
  openapi: 'OpenAPI',
};

export function latestCapabilityVersion(capability: Capability): CapabilityVersion | undefined {
  const versions = capability.versions ?? [];
  return versions.find(version => version.status === 'published')
    ?? versions.find(version => version.status === 'draft')
    ?? versions[0];
}

/**
 * 能力卡（§7.4 固定四段）：head＝40px 图标＋名称＋标签行（类型/来源/状态/vX/需授权）→
 * desc＝两行摘要 → foot＝制品摘要 Tooltip＋「发布」（草稿态）「编辑连接」（仅连接器）「上传新版」「下架」
 * （下架复用 CapabilityActions；编辑连接由 ConnectorEditModal 承载；发布走 ConfirmChange）。
 */
export function CapabilityCard({
  capability,
  onOpen,
  onUpload,
  onChanged,
}: {
  capability: Capability;
  onOpen: (capability: Capability) => void;
  onUpload: (capability: Capability) => void;
  onChanged: () => void;
}) {
  const {token} = theme.useToken();
  const meta = capabilityMeta(capability.kind);
  const latest = latestCapabilityVersion(capability);
  const sourceLabel = SOURCE_LABELS[capability.source_type ?? 'manual'] ?? capability.source_type;
  const requiresCredential =
    capability.kind === 'connector' && capability.requires_credential === true;
  const [editOpen, setEditOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const {message} = App.useApp();
  const draftVersion = (capability.versions ?? []).find(v => v.status === 'draft');
  const publishDraft = async () => {
    if (!draftVersion) return;
    setPublishing(true);
    try {
      await publishVersion(capability.capability_id, draftVersion.version);
      message.success(`版本 ${draftVersion.version} 已发布`);
      setPublishOpen(false);
      onChanged();
    } finally {
      setPublishing(false);
    }
  };
  return (
    <article style={{minWidth: 0, height: '100%'}}>
      <Card
        hoverable
        style={{height: '100%'}}
        styles={{body: {display: 'flex', flexDirection: 'column', gap: token.marginSM}}}>
        <Flex align="flex-start" gap={token.marginSM} style={{minWidth: 0}}>
          {/* 图标解析顺序（§3.17）：icon_key → 已知发布者品牌图标 → 类型默认图标（组件内回退） */}
          <CapabilityIcon
            iconKey={latest?.capability_json?.icon_key ?? null}
            kind={capability.kind}
            size={40}
          />
          <Flex vertical gap={token.marginXS} style={{minWidth: 0, flex: 1}}>
            {/* 标题点击进入详情 Drawer；卡片本体不做整卡点击按钮 */}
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
            <Flex wrap gap={token.marginXXS} align="center">
              <Tag color={meta.color} style={{marginInlineEnd: 0}}>{meta.label}</Tag>
              {capability.source_type && (
                <Tag style={{marginInlineEnd: 0}}>{sourceLabel}</Tag>
              )}
              <StatusTag status={capability.status} />
              {latest && <Tag style={{marginInlineEnd: 0}}>v{latest.version}</Tag>}
              {requiresCredential && (
                <Tooltip title="该连接器安装后需在客户端授权密钥">
                  <Tag color="gold" style={{marginInlineEnd: 0}}>需授权</Tag>
                </Tooltip>
              )}
            </Flex>
          </Flex>
        </Flex>
        <Typography.Paragraph
          type="secondary"
          ellipsis={{rows: 2, tooltip: capability.summary ?? undefined}}
          style={{margin: 0, minHeight: 44}}>
          {capability.summary ?? '暂无摘要'}
        </Typography.Paragraph>
        <Flex justify="space-between" align="center" gap={token.marginSM} style={{marginTop: 'auto'}}>
          <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
            {latest ? (
              <Tooltip title={`制品 SHA-256：${latest.archive_sha256}`}>
                制品 {latest.archive_sha256.slice(0, 8)}…
              </Tooltip>
            ) : '未上传制品'}
          </Typography.Text>
          <Flex gap={token.marginXS} align="center">
            {draftVersion && (
              <Button type="link" size="small" onClick={() => setPublishOpen(true)}>发布</Button>
            )}
            {capability.kind === 'connector' && (
              <Button type="link" size="small" onClick={() => setEditOpen(true)}>编辑连接</Button>
            )}
            <Button type="link" size="small" onClick={() => onUpload(capability)}>上传新版</Button>
            <CapabilityActions capability={capability} onChanged={onChanged} />
            {publishing && <Typography.Text type="secondary">处理中…</Typography.Text>}
          </Flex>
        </Flex>
      </Card>
      {capability.kind === 'connector' && editOpen && (
        <ConnectorEditModal
          capability={capability}
          open={editOpen}
          onClose={() => setEditOpen(false)}
          onChanged={onChanged}
        />
      )}
      <ConfirmChange
        open={publishOpen}
        title={`发布版本 ${draftVersion?.version ?? ''}`}
        diffRows={[{field: '版本状态', before: 'draft', after: 'published'}]}
        impact={[
          '发布后市场可见、客户端可安装该版本',
          '同版本重复发布将被拒绝（版本不可变）',
        ]}
        onConfirm={publishDraft}
        onCancel={() => setPublishOpen(false)}
      />
    </article>
  );
}

export function CapabilityNewCard({kind, onClick}: {kind: CapabilityKind; onClick: () => void}) {
  const {token} = theme.useToken();
  const meta = capabilityMeta(kind);
  const hint = kind === 'connector'
    ? '导入 OpenAPI、注册 MCP 或从魔搭导入'
    : '上传 zip 制品或选择目录，解析校验后存为草稿';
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
        <Typography.Text type="secondary">{hint}</Typography.Text>
      </Flex>
    </Button>
  );
}