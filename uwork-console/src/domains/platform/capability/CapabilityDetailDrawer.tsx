import {
  Alert,
  Button,
  Descriptions,
  Empty,
  Flex,
  Select,
  Skeleton,
  Space,
  Table,
  Tag,
  Tooltip,
  Typography,
  theme,
} from 'antd';
import type {TableColumnsType} from 'antd';
import {useQuery} from '@tanstack/react-query';
import {useEffect, useState, type CSSProperties, type ReactNode} from 'react';
import {useNavigate} from 'react-router';
import {ApiRequestError} from '@/api/http';
import {
  capabilityErrorText,
  readVersionContent,
  type Capability,
  type CapabilityKind,
} from '@/api/catalog';
import CapabilityIcon from '@/components/CapabilityIcon';
import DetailDrawer from '@/components/DetailDrawer';
import StatusTag from '@/components/StatusTag';
import {useThemeMode} from '@/theme/ThemeProvider';
import {
  CapabilityActions,
  CapabilityDeleteAction,
  VersionActions,
} from '../catalog/VersionActions';
import {capabilityMeta} from './capabilityMeta';
import {skillEditorPath} from './CapabilityCreateChooser';
import ConnectorEditModal from './ConnectorEditModal';
import EditInfoModal from './EditInfoModal';
import MarketMarkdown from './MarketMarkdown';
import '@/theme/market.css';

/** 来源中文名（§3.17；manual=手动创建，其余为第三方来源）。 */
const SOURCE_LABELS: Record<string, string> = {
  manual: '手动创建',
  skillhub: 'SkillHub',
  modelscope: '魔搭',
  mcp: '手动 MCP',
  openapi: 'OpenAPI',
};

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

interface PluginComponentRow {
  type: string;
  capabilityId: string;
  version: string;
  path: string;
  compatRange: string;
}

/** 插件清单（plugin.json）：组件绑定清单（skills[]/connectors[]）。 */
function PluginManifestView({manifest}: {manifest: Record<string, unknown>}) {
  const rows: PluginComponentRow[] = [];
  const groups: Array<[string, string]> = [['skills', '技能'], ['connectors', '连接器']];
  for (const [group, label] of groups) {
    const list = Array.isArray(manifest[group]) ? (manifest[group] as unknown[]) : [];
    for (const item of list) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) {
        continue;
      }
      const record = item as Record<string, unknown>;
      rows.push({
        type: label,
        capabilityId: textOf(record['capability_id']),
        version: textOf(record['version']),
        path: textOf(record['path']),
        compatRange: textOf(record['compat_range']),
      });
    }
  }
  return (
    <Table<PluginComponentRow>
      rowKey={row => `${row.type}:${row.capabilityId}:${row.path}`}
      size="small"
      pagination={false}
      dataSource={rows}
      locale={{emptyText: 'plugin.json 未声明组件'}}
      columns={[
        {title: '类型', dataIndex: 'type', key: 'type'},
        {
          title: '能力 ID',
          dataIndex: 'capabilityId',
          key: 'capabilityId',
          render: (value: string) => <Typography.Text code>{value}</Typography.Text>,
        },
        {title: '版本', dataIndex: 'version', key: 'version'},
        {title: '路径', dataIndex: 'path', key: 'path'},
        {title: '兼容范围', dataIndex: 'compatRange', key: 'compatRange'},
      ]}
    />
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
  const navigate = useNavigate();
  // 编辑信息弹窗（三类共用；hooks 须在 capability 判空前调用，保持顺序稳定）
  const [editOpen, setEditOpen] = useState(false);
  // 连接器「编辑连接」弹窗（与卡片同口径，T0-1）
  const [connectorEditOpen, setConnectorEditOpen] = useState(false);
  // 内容预览所选版本（null＝默认当前发布版本；切换能力时复位）
  const [previewVersion, setPreviewVersion] = useState<string | null>(null);
  useEffect(() => {
    setPreviewVersion(null);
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
  const sourceType = capability.source_type ?? 'manual';
  return (
    <DetailDrawer
      open={open}
      title={(
        <Flex align="center" gap={token.marginSM}>
          <CapabilityIcon
            iconKey={capability.icon_key ?? null}
            versionIconKey={capability.versions?.[0]?.capability_json?.icon_key ?? null}
            sourceType={capability.source_type}
            kind={capability.kind}
            size={28}
          />
          <span>{`${meta.label}详情 · ${capability.display_name}`}</span>
        </Flex>
      )}
      onClose={onClose}
      width={720}
      footer={
        <Space>
          {capability.status === 'retired' ? (
            <Tooltip title={`该${meta.label}已下架，不能上传新版本`}>
              <span>
                <Button disabled>上传新版本</Button>
              </span>
            </Tooltip>
          ) : (
            <Button onClick={() => onUpload(capability)}>上传新版本</Button>
          )}
          {capability.kind === 'skill' && (
            capability.status === 'retired' ? (
              <Tooltip title="该技能已下架，不能编辑或发布草稿">
                <span>
                  <Button disabled>编辑</Button>
                </span>
              </Tooltip>
            ) : (
              <Button onClick={() => navigate(skillEditorPath(capability.capability_id))}>
                编辑
              </Button>
            )
          )}
          {capability.kind === 'connector' && (
            capability.status === 'retired' ? (
              <Tooltip title="该连接器已下架，不能编辑连接">
                <span>
                  <Button disabled>编辑连接</Button>
                </span>
              </Tooltip>
            ) : (
              <Button onClick={() => setConnectorEditOpen(true)}>编辑连接</Button>
            )
          )}
          <Button onClick={() => setEditOpen(true)}>编辑信息</Button>
          <CapabilityActions capability={capability} onChanged={onChanged} />
          {capability.status !== 'published' ? (
            <CapabilityDeleteAction capability={capability} onChanged={onChanged} />
          ) : null}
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
              <Tag color={sourceType === 'manual' ? 'default' : 'blue'}>
                {SOURCE_LABELS[sourceType] ?? sourceType}
              </Tag>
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
                <Tag color="warning" style={{marginInlineEnd: 0}}>已截断</Tag>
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
          {
            title: '操作',
            key: 'actions',
            render: (_, version) => <VersionActions capability={capability} version={version} onChanged={onChanged} />,
          },
        ]}
      />
    </DetailDrawer>
  );
}
