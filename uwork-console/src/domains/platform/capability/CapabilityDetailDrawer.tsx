import {
  Alert,
  App,
  Button,
  Descriptions,
  Empty,
  Flex,
  Select,
  Skeleton,
  Space,
  Table,
  Typography,
  theme,
} from 'antd';
import type {TableColumnsType} from 'antd';
import {useQuery} from '@tanstack/react-query';
import {useEffect, useState, type CSSProperties, type ReactNode} from 'react';
import {useNavigate} from 'react-router';
import {ApiRequestError, formatApiError} from '@/api/http';
import {
  capabilityErrorText,
  importExternalMcp,
  publishVersion,
  readVersionContent,
  syncExternalSkills,
  type Capability,
  type CapabilityKind,
  type ExternalSource,
} from '@/api/catalog';
import CapabilityIcon from '@/components/CapabilityIcon';
import ConfirmChange from '@/components/ConfirmChange';
import DetailDrawer from '@/components/DetailDrawer';
import MarketChip from '@/components/market/MarketChip';
import StatusTag from '@/components/StatusTag';
import {useThemeMode} from '@/theme/ThemeProvider';
import {CapabilityActions, CapabilityDeleteDialog} from '../catalog/CapabilityActions';
import {
  canDelete,
  canEditContent,
  canEditInfo,
  canPublish,
  canRefreshUpstream,
  canUploadVersion,
  capabilityIconBinding,
  capabilityMeta,
  capabilitySourceLabel,
} from './capabilityMeta';
import {skillEditorPath} from './CapabilityCreateChooser';
import ConnectorEditModal from './ConnectorEditModal';
import EditInfoModal from './EditInfoModal';
import GatedButton from './GatedButton';
import MarketMarkdown from './MarketMarkdown';
import '@/theme/market.css';

/** 版本状态下拉文案（版本表状态仍由 StatusTag 呈现）。 */
const VERSION_STATUS_LABELS: Record<string, string> = {
  draft: '草稿',
  published: '已发布',
  retired: '已下架',
};

/** 连接器认证方式文案（connector.json auth_type，§3.17 D9）。 */
const AUTH_TYPE_LABELS: Record<string, string> = {
  none: '无认证',
  bearer: 'Bearer 令牌',
  'custom-header': '自定义请求头',
};

/** 内容区外壳：样式走 market token，暗色由 AntD cssVar 自动切换。 */
const CONTENT_SHELL: CSSProperties = {
  maxHeight: 360,
  overflow: 'auto',
  padding: 'var(--ant-padding-sm) var(--ant-padding)',
  border: '1px solid var(--mk-border-subtle)',
  borderRadius: 'var(--mk-radius-card)',
  background: 'var(--mk-bg-subtle)',
};

const SECTION_LABEL: CSSProperties = {
  marginBottom: 'var(--ant-margin-xs)',
  color: 'var(--mk-text-tertiary)',
  fontSize: 'var(--ant-font-size-sm)',
};

/** 清单 JSON 解析失败时的原文降级样式（清单本身不含凭证值）。 */
const RAW_PRE: CSSProperties = {
  margin: 0,
  color: 'var(--mk-text-secondary)',
  fontSize: 'var(--ant-font-size-sm)',
  lineHeight: 1.6,
  whiteSpace: 'pre-wrap',
  overflowWrap: 'anywhere',
};

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiRequestError
    ? capabilityErrorText(cause.problem.code, cause.problem.detail)
    : fallback;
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

function formatBytes(size: number): string {
  if (size < 1024) {
    return `${size} B`;
  }
  if (size < 1024 * 1024) {
    return `${(size / 1024).toFixed(1)} KB`;
  }
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

function parseJsonObject(content: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(content);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function asStringMap(value: unknown): Record<string, string> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return {};
  }
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string') {
      result[key] = item;
    }
  }
  return result;
}

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : '—';
}

/** 内容按 kind 呈现：技能走 Markdown（与编辑器共用 MarketMarkdown）；连接器/插件解析 JSON 结构化展示。 */
function VersionContentView({kind, content}: {kind: CapabilityKind; content: string}) {
  if (kind === 'skill') {
    return <MarketMarkdown source={content} />;
  }
  const manifest = parseJsonObject(content);
  if (!manifest) {
    return <pre style={RAW_PRE}>{content || '（空内容）'}</pre>;
  }
  return kind === 'connector'
    ? <ConnectorManifestView manifest={manifest} />
    : <PluginManifestView manifest={manifest} />;
}

interface CredentialKeyRow {
  name: string;
  description: string;
  required: boolean;
  secret: boolean;
  keyRef?: string;
}

/** 连接器清单（connector.json）：连接配置＋凭证键清单；只呈现键名与 key_ref 元数据，零凭证值。 */
function ConnectorManifestView({manifest}: {manifest: Record<string, unknown>}) {
  const envRefs = asStringMap(manifest['env_key_refs']);
  const headerRefs = asStringMap(manifest['headers_key_refs']);
  const rawKeys = Array.isArray(manifest['credential_keys']) ? manifest['credential_keys'] : [];
  const credentialKeys: CredentialKeyRow[] = rawKeys
    .filter((item): item is Record<string, unknown> =>
      item !== null && typeof item === 'object' && !Array.isArray(item))
    .map(item => {
      const name = textOf(item['name'] ?? item['key']);
      return {
        name,
        description: textOf(item['description']),
        required: item['isRequired'] === true,
        secret: item['isSecret'] === true,
        keyRef: envRefs[name] ?? headerRefs[name],
      };
    });
  const hasRefs = credentialKeys.some(row => row.keyRef !== undefined);
  const configRows: Array<{key: string; label: string; children: ReactNode}> = [];
  if (typeof manifest['mcp_type'] === 'string') {
    configRows.push({key: 'mcp_type', label: '传输方式', children: manifest['mcp_type']});
  }
  if (typeof manifest['transport'] === 'string') {
    configRows.push({key: 'transport', label: '传输类型', children: manifest['transport']});
  }
  if (typeof manifest['command'] === 'string') {
    const args = Array.isArray(manifest['args']) ? manifest['args'].map(String).join(' ') : '';
    configRows.push({
      key: 'command',
      label: '命令',
      children: (
        <Typography.Text code>
          {args ? `${manifest['command']} ${args}` : manifest['command']}
        </Typography.Text>
      ),
    });
  }
  if (typeof manifest['url'] === 'string') {
    configRows.push({
      key: 'url',
      label: '地址',
      children: <Typography.Text code>{manifest['url']}</Typography.Text>,
    });
  }
  if (typeof manifest['auth_type'] === 'string') {
    configRows.push({
      key: 'auth_type',
      label: '认证方式',
      children: AUTH_TYPE_LABELS[manifest['auth_type']] ?? manifest['auth_type'],
    });
  }
  const credentialColumns: TableColumnsType<CredentialKeyRow> = [
    {
      title: '键名',
      dataIndex: 'name',
      key: 'name',
      render: (value: string) => <Typography.Text code>{value}</Typography.Text>,
    },
    {title: '用途', dataIndex: 'description', key: 'description'},
    {title: '必填', dataIndex: 'required', key: 'required', render: (value: boolean) => (value ? '是' : '否')},
    {title: '密钥', dataIndex: 'secret', key: 'secret', render: (value: boolean) => (value ? '是' : '否')},
    ...(hasRefs
      ? [{
        title: 'key_ref',
        dataIndex: 'keyRef' as const,
        key: 'keyRef',
        render: (value?: string) => (
          value ? <Typography.Text code>{value}</Typography.Text> : '—'
        ),
      }]
      : []),
  ];
  return (
    <div>
      <div style={SECTION_LABEL}>连接配置</div>
      {configRows.length > 0 ? (
        <Descriptions size="small" column={1} items={configRows} />
      ) : (
        <Typography.Text type="secondary">未声明连接配置</Typography.Text>
      )}
      <div style={{...SECTION_LABEL, marginTop: 'var(--ant-margin)'}}>凭证键清单</div>
      <Table<CredentialKeyRow>
        rowKey="name"
        size="small"
        pagination={false}
        dataSource={credentialKeys}
        locale={{emptyText: '未声明凭证键'}}
        columns={credentialColumns}
      />
    </div>
  );
}

/** 插件标准清单元信息（plugin.json 1.1.0 闭包）：展示标准字段；组件位于固定位 skills/ 与 mcp.json。 */
function PluginManifestView({manifest}: {manifest: Record<string, unknown>}) {
  const rows: Array<{key: string; label: string; children: ReactNode}> = [];
  const addText = (key: string, label: string) => {
    const value = manifest[key];
    if (typeof value === 'string' && value !== '') {
      rows.push({key, label, children: value});
    }
  };
  addText('$schema', '清单规范');
  addText('name', '名称');
  addText('version', '版本');
  addText('displayName', '展示名称');
  addText('description', '描述');
  addText('homepage', '主页');
  addText('repository', '仓库');
  addText('license', '许可');
  addText('privacyPolicyUrl', '隐私政策');
  addText('termsOfServiceUrl', '服务条款');
  if (Array.isArray(manifest['keywords']) && manifest['keywords'].length > 0) {
    rows.push({
      key: 'keywords',
      label: '关键词',
      children: manifest['keywords'].map(String).join('、'),
    });
  }
  const author = manifest['author'];
  if (author !== null && typeof author === 'object' && !Array.isArray(author)) {
    const parts = Object.entries(author as Record<string, unknown>)
      .filter(([, value]) => typeof value === 'string' && value !== '')
      .map(([field, value]) => `${field}: ${String(value)}`);
    if (parts.length > 0) {
      rows.push({key: 'author', label: '作者', children: parts.join('；')});
    }
  }
  const extensions = manifest['extensions'];
  if (extensions !== null && typeof extensions === 'object' && !Array.isArray(extensions)) {
    rows.push({
      key: 'extensions',
      label: '扩展',
      children: <Typography.Text code>{JSON.stringify(extensions)}</Typography.Text>,
    });
  }
  return (
    <div>
      <div style={SECTION_LABEL}>插件清单（plugin.json）</div>
      {rows.length > 0 ? (
        <Descriptions size="small" column={1} items={rows} />
      ) : (
        <Typography.Text type="secondary">未声明标准清单字段</Typography.Text>
      )}
      <Typography.Text type="secondary" style={{display: 'block', marginTop: 'var(--ant-margin-xs)'}}>
        标准容器组件按固定位发现：skills/ 与 mcp.json。
      </Typography.Text>
    </div>
  );
}

export default function CapabilityDetailDrawer({
  capability,
  open,
  onClose,
  onChanged,
  onUpload,
}: {
  capability: Capability | null;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
  onUpload: (capability: Capability) => void;
}) {
  const {token} = theme.useToken();
  const {resolved} = useThemeMode();
  const {message} = App.useApp();
  const navigate = useNavigate();
  // 编辑信息弹窗（三类共用；hooks 须在 capability 判空前调用，保持顺序稳定）
  const [editOpen, setEditOpen] = useState(false);
  // 连接器「编辑连接」弹窗（唯一内容声明编辑入口）
  const [connectorEditOpen, setConnectorEditOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [upstreamPublish, setUpstreamPublish] = useState<string | null>(null);
  // 内容预览所选版本（null＝默认当前发布版本；切换能力时复位）
  const [previewVersion, setPreviewVersion] = useState<string | null>(null);
  useEffect(() => {
    setPreviewVersion(null);
    setDeleteOpen(false);
    setPublishOpen(false);
    setUpstreamPublish(null);
  }, [capability?.capability_id]);
  const capabilityId = capability?.capability_id;
  const versions = capability?.versions ?? [];
  const defaultVersion =
    versions.find(item => item.status === 'published')?.version
    ?? versions[0]?.version
    ?? null;
  const activeVersion =
    previewVersion !== null && versions.some(item => item.version === previewVersion)
      ? previewVersion
      : defaultVersion;
  const contentQuery = useQuery({
    queryKey: ['capability-version-content', capabilityId, activeVersion],
    queryFn: () => readVersionContent(capabilityId ?? '', activeVersion ?? ''),
    enabled: open && capabilityId !== undefined && activeVersion !== null,
    retry: false,
  });
  if (!capability) return null;
  const meta = capabilityMeta(capability.kind);
  const draftVersion = versions.find(item => item.status === 'draft');
  const hasDraft = draftVersion !== undefined;
  const editContentGate = canEditContent(capability.status, capability.kind, hasDraft);
  const editInfoGate = canEditInfo(capability.status, capability.kind, hasDraft);
  const uploadGate = canUploadVersion(capability.status, capability.kind, hasDraft);
  const publishGate = canPublish(capability.status, capability.kind, hasDraft);
  const deleteGate = canDelete(capability.status, capability.kind, hasDraft);
  const refreshGate = canRefreshUpstream(capability.status, capability.kind, hasDraft);
  const upstreamTarget = upstreamTargetOf(capability);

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

  return (
    <DetailDrawer
      open={open}
      title={(
        <Flex align="center" gap={token.marginSM}>
          <CapabilityIcon {...capabilityIconBinding(capability)} size={28} />
          <span>{`${meta.label}详情 · ${capability.display_name}`}</span>
        </Flex>
      )}
      onClose={onClose}
      width={720}
      footer={
        <Space wrap>
          {capability.kind === 'skill' && (
            <GatedButton
              gate={editContentGate}
              onClick={() => navigate(skillEditorPath(capability.capability_id))}>
              编辑
            </GatedButton>
          )}
          {capability.kind === 'connector' && (
            <GatedButton gate={editContentGate} onClick={() => setConnectorEditOpen(true)}>
              编辑连接
            </GatedButton>
          )}
          <GatedButton gate={editInfoGate} onClick={() => setEditOpen(true)}>
            编辑信息
          </GatedButton>
          <GatedButton gate={uploadGate} onClick={() => onUpload(capability)}>
            上传新版
          </GatedButton>
          {draftVersion && (
            <GatedButton
              gate={publishGate}
              loading={publishing}
              onClick={() => setPublishOpen(true)}>
              发布
            </GatedButton>
          )}
          <CapabilityActions capability={capability} onChanged={onChanged} />
          {upstreamTarget !== null && (
            <GatedButton
              gate={refreshGate}
              loading={refreshing}
              onClick={() => void refreshUpstream()}>
              从上游刷新
            </GatedButton>
          )}
          <GatedButton gate={deleteGate} danger onClick={() => setDeleteOpen(true)}>
            删除
          </GatedButton>
        </Space>
      }>
      <EditInfoModal
        capability={capability}
        open={editOpen}
        onClose={() => setEditOpen(false)}
        onSaved={onChanged}
      />
      {capability.kind === 'connector' && connectorEditOpen && (
        <ConnectorEditModal
          capability={capability}
          open={connectorEditOpen}
          onClose={() => setConnectorEditOpen(false)}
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
        open={publishOpen && draftVersion !== undefined}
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
      <Descriptions column={2} size="small" items={[
        {key: 'name', label: '名称', children: capability.name || '—'},
        {key: 'display_name', label: '展示名称', children: capability.display_name},
        {key: 'kind', label: '类型', children: meta.label},
        {key: 'publisher', label: '发布者', children: capability.publisher},
        {key: 'status', label: '状态', children: <StatusTag status={capability.status} />},
        {key: 'id', label: '能力 ID', children: <Typography.Text code>{capability.capability_id}</Typography.Text>},
        {key: 'summary', label: '描述', children: capability.summary ?? '—', span: 2},
        {
          key: 'source',
          label: '来源',
          children: (
            <Space size={4} wrap>
              <MarketChip tone="neutral">{capabilitySourceLabel(capability.source_type)}</MarketChip>
              {capability.source_external_id && (
                <Typography.Text code style={{fontSize: token.fontSizeSM}}>
                  {capability.source_external_id}
                </Typography.Text>
              )}
              {capability.source_license && (
                <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                  许可：{capability.source_license}
                </Typography.Text>
              )}
              {capability.upstream_version && (
                <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                  上游版本：{capability.upstream_version}
                </Typography.Text>
              )}
            </Space>
          ),
          span: 2,
        },
      ]} />
      <Typography.Title level={2} style={{marginTop: token.marginLG}}>内容预览</Typography.Title>
      {versions.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="尚无版本，发布后即可预览内容" />
      ) : (
        <>
          <Flex align="center" gap={token.marginSM} wrap style={{marginBottom: token.marginSM}}>
            <Select
              size="small"
              aria-label="预览版本"
              style={{minWidth: token.controlHeight * 5}}
              value={activeVersion ?? undefined}
              onChange={value => setPreviewVersion(value)}
              options={versions.map(item => ({
                value: item.version,
                label: `${item.version}（${VERSION_STATUS_LABELS[item.status] ?? item.status}）`,
              }))}
            />
            {contentQuery.data && (
              <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                {contentQuery.data.entry_file} · {formatBytes(contentQuery.data.size)}
              </Typography.Text>
            )}
            {contentQuery.data?.truncated && (
              <>
                <MarketChip tone="warning">已截断</MarketChip>
                <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
                  仅显示前 256KB
                </Typography.Text>
              </>
            )}
          </Flex>
          <div data-mk-theme={resolved} style={CONTENT_SHELL} aria-label="版本内容">
            {contentQuery.isPending ? (
              <Skeleton active paragraph={{rows: 6}} />
            ) : contentQuery.isError ? (
              <Alert
                type="error"
                showIcon
                title={errorText(contentQuery.error, '内容读取失败')}
                action={<Button size="small" onClick={() => void contentQuery.refetch()}>重试</Button>}
              />
            ) : contentQuery.data ? (
              <VersionContentView
                kind={contentQuery.data.kind}
                content={contentQuery.data.content}
              />
            ) : null}
          </div>
        </>
      )}
      <Typography.Title level={2} style={{marginTop: token.marginLG}}>版本历史</Typography.Title>
      <Table
        rowKey="version"
        size="small"
        pagination={false}
        dataSource={capability.versions ?? []}
        locale={{emptyText: '尚未上传版本'}}
        columns={[
          {title: '版本', dataIndex: 'version', key: 'version'},
          {title: '状态', dataIndex: 'status', key: 'status', render: (value: string) => <StatusTag status={value} />},
          {
            title: 'sha256',
            dataIndex: 'archive_sha256',
            key: 'sha256',
            render: (value: string) => <Typography.Text code>{value?.slice(0, 16)}…</Typography.Text>,
          },
          {
            title: '发布时间',
            dataIndex: 'published_at',
            key: 'published_at',
            render: (value?: string | null) => value ?? '—',
          },
        ]}
      />
    </DetailDrawer>
  );
}
