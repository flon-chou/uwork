import {MoreOutlined, PlusOutlined} from '@ant-design/icons';
import {App, Button, Dropdown, Tooltip} from 'antd';
import {useState} from 'react';
import {useNavigate} from 'react-router';
import {
  importExternalMcp,
  publishVersion,
  syncExternalSkills,
  type Capability,
  type CapabilityKind,
  type CapabilityVersion,
  type ExternalSource,
} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import MarketChip from '@/components/market/MarketChip';
import CapabilityIcon from '@/components/CapabilityIcon';
import StatusTag from '@/components/StatusTag';
import {CapabilityActions, CapabilityDeleteDialog} from '../catalog/VersionActions';
import {capabilityMeta} from './capabilityMeta';
import {skillEditorPath} from './CapabilityCreateChooser';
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

function metaLine(capability: Capability, latest: CapabilityVersion | undefined) {
  if (!latest) {
    return `${capability.publisher} · 未上传制品`;
  }
  return `${capability.publisher} · 制品 ${latest.archive_sha256.slice(0, 8)} · v${latest.version}`;
}

/** 幂等键：单次刷新一个键（RFC 4122；旧浏览器回落时间基）。 */
function newIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** 上游刷新目标：技能走第三方目录重同步（可产出新草稿版本）；魔搭 MCP 走元数据刷新；其余来源无上游。 */
type UpstreamTarget =
  | {resource: 'skill'; source: ExternalSource; externalId: string}
  | {resource: 'mcp'; publisher: string};

function upstreamTargetOf(capability: Capability): UpstreamTarget | null {
  const externalId = capability.source_external_id ?? '';
  if (externalId === '') {
    return null;
  }
  if (
    capability.kind === 'skill'
    && (capability.source_type === 'skillhub' || capability.source_type === 'modelscope')
  ) {
    return {resource: 'skill', source: capability.source_type, externalId};
  }
  if (
    capability.kind === 'connector'
    && capability.source_type === 'modelscope'
    && externalId.startsWith('mcp/')
  ) {
    const publisher = externalId.slice('mcp/'.length);
    if (publisher !== '') {
      return {resource: 'mcp', publisher};
    }
  }
  return null;
}

/**
 * 能力卡（§7.4 五段）：图标砖（36×36 品牌淡底＋首字/资产）→ 标题（13.5px 单行省略）
 * → 标签行（类型/来源/状态/vX/需授权）→ 两行摘要 → 底部元信息（发布者·sha·版本）
 * 与操作（草稿「发布」走 ConfirmChange；技能「编辑」进在线编辑器；连接器「编辑连接」；
 * 「上传新版」；published「下架」；「···」内「从上游刷新」——第三方来源才显示，上游新版本
 * 弹发布确认、无新版本刷新元信息）。
 * 健康度、算子数与 URL 无后端数据不虚构，省略。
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
  const meta = capabilityMeta(capability.kind);
  const latest = latestCapabilityVersion(capability);
  const sourceLabel = SOURCE_LABELS[capability.source_type ?? 'manual'] ?? capability.source_type;
  const requiresCredential =
    capability.kind === 'connector' && capability.requires_credential === true;
  const navigate = useNavigate();
  const [editOpen, setEditOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const {message} = App.useApp();
  const draftVersion = (capability.versions ?? []).find(v => v.status === 'draft');
  const upstreamTarget = upstreamTargetOf(capability);
  const [refreshing, setRefreshing] = useState(false);
  const [upstreamPublish, setUpstreamPublish] = useState<string | null>(null);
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
  const refreshUpstream = async () => {
    if (upstreamTarget === null) return;
    setRefreshing(true);
    try {
      const outcome = upstreamTarget.resource === 'skill'
        ? await syncExternalSkills(
            upstreamTarget.source,
            [{external_id: upstreamTarget.externalId}],
            newIdempotencyKey(),
          )
        : await importExternalMcp([{publisher: upstreamTarget.publisher}], newIdempotencyKey());
      const item = outcome.items[0];
      if (item === undefined || item.status !== 'succeeded') {
        const reason = [item?.error ?? '刷新失败，请稍后重试', item?.error_code]
          .filter(Boolean)
          .join('，');
        message.error(reason);
        return;
      }
      if (item.result === 'version_added') {
        message.success(
          item.version ? `已同步上游新版本 v${item.version}` : '已同步上游新版本',
        );
        if (item.version) {
          setUpstreamPublish(item.version);
        }
      } else if (item.result === 'refreshed') {
        message.success(
          upstreamTarget.resource === 'mcp' ? '已刷新元信息' : '上游无新版本，已刷新元信息',
        );
      } else if (item.result === 'unchanged') {
        message.info('已是最新，无变化');
      }
      onChanged();
    } catch (cause) {
      const failure = formatApiError(cause, '刷新失败，请稍后重试');
      message.error(`${failure.detail}${failure.code ? `（${failure.code}）` : ''}`);
    } finally {
      setRefreshing(false);
    }
  };
  const publishUpstream = async () => {
    if (upstreamPublish === null) return;
    setPublishing(true);
    try {
      await publishVersion(capability.capability_id, upstreamPublish);
      message.success(`版本 ${upstreamPublish} 已发布`);
      setUpstreamPublish(null);
      onChanged();
    } finally {
      setPublishing(false);
    }
  };
  return (
    <article className="mk-card" data-kind={capability.kind}>
      <div className="mk-card-head">
        {/* 图标单源（§3.17/UI-15）：能力级 icon_key → 版本 icon_key → 品牌 → 类型默认 */}
        <CapabilityIcon
          iconKey={capability.icon_key ?? null}
          versionIconKey={latest?.capability_json?.icon_key ?? null}
          sourceType={capability.source_type}
          kind={capability.kind}
          size={36}
          className="mk-icon-tile"
        />
        <div className="mk-card-headmain">
          {/* 标题点击进入详情 Drawer；卡片本体不做整卡点击按钮 */}
          <button
            type="button"
            className="mk-card-title"
            title={capability.display_name}
            onClick={() => onOpen(capability)}>
            {capability.display_name}
          </button>
          <div className="mk-card-chips">
            <MarketChip tone="primary">{meta.label}</MarketChip>
            <MarketChip tone="neutral">{sourceLabel}</MarketChip>
            <StatusTag status={capability.status} />
            {latest && <MarketChip tone="muted">v{latest.version}</MarketChip>}
            {requiresCredential && (
              <Tooltip title="该连接器安装后需在客户端授权密钥">
                <MarketChip tone="warning">需授权</MarketChip>
              </Tooltip>
            )}
          </div>
        </div>
      </div>
      <p className="mk-card-desc" title={capability.summary ?? undefined}>
        {capability.summary ?? '暂无摘要'}
      </p>
      <div className="mk-card-foot">
        <span className="mk-card-meta">
          {latest ? (
            <Tooltip title={`制品 SHA-256：${latest.archive_sha256}`}>
              {metaLine(capability, latest)}
            </Tooltip>
          ) : metaLine(capability, latest)}
        </span>
        <div className="mk-card-actions">
          {draftVersion && (
            capability.status === 'retired' ? (
              <Tooltip title={`该${meta.label}已下架，不能发布草稿`}>
                <span>
                  <Button type="text" size="small" disabled>发布</Button>
                </span>
              </Tooltip>
            ) : (
              <Button type="text" size="small" onClick={() => setPublishOpen(true)}>发布</Button>
            )
          )}
          {capability.kind === 'skill' && (
            capability.status === 'retired' ? (
              <Tooltip title="该技能已下架，不能编辑或发布草稿">
                <span>
                  <Button type="text" size="small" disabled>编辑</Button>
                </span>
              </Tooltip>
            ) : (
              <Button
                type="text"
                size="small"
                onClick={() => navigate(skillEditorPath(capability.capability_id))}>
                编辑
              </Button>
            )
          )}
          {capability.kind === 'connector' && (
            capability.status === 'retired' ? (
              <Tooltip title="该连接器已下架，不能编辑连接">
                <span>
                  <Button type="text" size="small" disabled>编辑连接</Button>
                </span>
              </Tooltip>
            ) : (
              <Button type="text" size="small" onClick={() => setEditOpen(true)}>编辑连接</Button>
            )
          )}
          {capability.status === 'retired' ? (
            <Tooltip title={`该${meta.label}已下架，不能上传新版本`}>
              <span>
                <Button type="text" size="small" disabled>上传新版</Button>
              </span>
            </Tooltip>
          ) : (
            <Button type="text" size="small" onClick={() => onUpload(capability)}>上传新版</Button>
          )}
          <CapabilityActions capability={capability} onChanged={onChanged} />
          {/* 「···」：第三方来源「从上游刷新」；删除入口（D3，含已发布版本须先下架） */}
          <Dropdown
            trigger={['click']}
            menu={{
              items: [
                ...(upstreamTarget === null ? [] : [{
                  key: 'refresh-upstream',
                  disabled: capability.status === 'retired',
                  label: capability.status === 'retired' ? (
                    <Tooltip title="该能力已下架，不能从上游刷新">
                      <span>从上游刷新</span>
                    </Tooltip>
                  ) : '从上游刷新',
                  onClick: () => void refreshUpstream(),
                }]),
                {
                  key: 'delete',
                  danger: true,
                  disabled: capability.status === 'published',
                  label: capability.status === 'published' ? (
                    <Tooltip title="含已发布版本，须先下架再删除">
                      <span>删除能力</span>
                    </Tooltip>
                  ) : '删除能力',
                  onClick: () => setDeleteOpen(true),
                },
              ],
            }}>
            <Button
              type="text"
              size="small"
              icon={<MoreOutlined />}
              aria-label="更多操作"
            />
          </Dropdown>
          {(publishing || refreshing) && <span className="mk-card-meta">处理中…</span>}
        </div>
      </div>
      {capability.kind === 'connector' && editOpen && (
        <ConnectorEditModal
          capability={capability}
          open={editOpen}
          onClose={() => setEditOpen(false)}
          onChanged={onChanged}
        />
      )}
      <CapabilityDeleteDialog
        capability={capability}
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onChanged={onChanged}
      />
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
      <ConfirmChange
        open={upstreamPublish !== null}
        title={`发布上游新版本 ${upstreamPublish ?? ''}`}
        diffRows={[{field: '版本状态', before: 'draft', after: 'published'}]}
        impact={[
          '发布后市场可见、客户端可安装该版本',
          '同版本重复发布将被拒绝（版本不可变）',
        ]}
        onConfirm={publishUpstream}
        onCancel={() => setUpstreamPublish(null)}
      />
    </article>
  );
}

/** 新建入口：虚线卡占一格（居中图标＋标题＋说明），三 Tab 同规范。 */
export function CapabilityNewCard({kind, onClick}: {kind: CapabilityKind; onClick: () => void}) {
  const meta = capabilityMeta(kind);
  const hint = kind === 'connector'
    ? '导入 OpenAPI、注册 MCP 或从魔搭导入'
    : '上传 zip 制品或选择目录，解析校验后存为草稿';
  return (
    <button
      type="button"
      className="mk-new-card"
      onClick={onClick}
      aria-label={`${meta.createLabel}：${hint}`}>
      <span className="mk-new-card-icon" aria-hidden="true"><PlusOutlined /></span>
      <span className="mk-new-card-title">{meta.createLabel}</span>
      <span className="mk-new-card-hint">{hint}</span>
    </button>
  );
}