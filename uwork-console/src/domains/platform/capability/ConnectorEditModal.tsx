import {Alert, App, Button, Flex, Form, Input, Modal, Skeleton, Typography, theme} from 'antd';
import {useEffect, useMemo, useState, type ReactNode} from 'react';
import {useQuery} from '@tanstack/react-query';
import {
  capabilityErrorText,
  readVersionContent,
  uploadVersion,
  type Capability,
} from '@/api/catalog';
import {ApiRequestError, formatApiError} from '@/api/http';
import CredentialKeyEditor, {
  emptyCredentialKey,
  type AuthType,
  type CredentialKeyDraft,
  toCredentialKeys,
  toKeyRefMap,
  validateCredentialKeys,
} from '@/components/capability/CredentialKeyEditor';
import MarketSegmented from '@/components/market/MarketSegmented';
import {useThemeMode} from '@/theme/ThemeProvider';
import '@/theme/market.css';

/**
 * 编辑连接（AC ToolConnectionModal MCP 分支的 uwork 翻译；§3.17/§7.4）：
 * 连接声明内嵌于版本制品（connector.json），版本不可变——本弹窗把修订后的声明组装为新版本制品，
 * 经既有版本上传端点落草稿（复用扫描/签名链路），发布走详情抽屉操作条；
 * 能力元信息（图标/展示名/描述/分类）统一走 EditInfoModal，本弹窗不再承载。
 * 认证声明（D9；B-4）：auth_type=none/bearer/custom-header（oauth2 置灰预留）＋键元数据；
 * key_ref 为 name→key_ref 映射（§3.10 纠错，与 C1 服务端/内核同锚）。
 * 平台零密钥值：表单只收命令/URL/参数/键名与元数据，值走客户端钥匙串。
 * 版式（2026-12-04 T3-3）：市场 recipe 弹窗表面＋组标题＋间距（无内层分区卡）＋底部操作条右对齐。
 */

type Transport = 'stdio' | 'http';
type HttpTransport = 'streamable-http' | 'sse';

/** 连接声明表单值（提交前组装为 connector.json）。 */
export interface ConnectorDeclarationValues {
  transport: Transport;
  /** HTTP 连接的显式 transport（stdio 恒写 stdio；缺省 streamable-http）。 */
  httpTransport?: HttpTransport;
  command?: string;
  args: string[];
  url?: string;
  /** 认证方式（stdio 恒 none；http none/bearer/custom-header）。 */
  authType: AuthType;
  credentialKeys: CredentialKeyDraft[];
}

/** connector.json 显式 transport（§3.2.2：http 须与官方 URL 路径判定一致）。 */
function connectorTransportOf(values: ConnectorDeclarationValues): string {
  if (values.transport === 'stdio') {
    return 'stdio';
  }
  return values.httpTransport === 'sse' ? 'sse' : 'streamable-http';
}

/** 官方 URL 路径启发式：仅 path 以 /sse 或 /messages/ 结尾走 SSE。 */
function urlPathLooksSse(url: unknown): boolean {
  if (typeof url !== 'string') return false;
  const withoutQuery = url.split('#')[0]?.split('?')[0] ?? '';
  return withoutQuery.endsWith('/sse') || withoutQuery.endsWith('/messages/');
}

/**
 * 组装 connector.json（§3.10 纠错后同锚形态）：
 * stdio→command/args/auth_type=none/env_key_refs（name→key_ref）；
 * http→url/auth_type/headers_key_refs（name→key_ref；bearer 固定 Authorization）；
 * 两分支均写 credential_keys 元数据（只含键名与用途，零凭证值）与显式 transport。
 */
export function composeConnectorJson(
  capabilityId: string,
  values: ConnectorDeclarationValues,
  name?: string,
): Record<string, unknown> {
  const target = values.transport === 'stdio' ? 'env' : 'header';
  const authType: AuthType = values.transport === 'stdio' ? 'none' : values.authType;
  const connector: Record<string, unknown> = {
    mcp_type: values.transport,
    transport: connectorTransportOf(values),
  };
  // 入口清单声明名（V38）：缺省不写，服务端按缺失回退展示名
  const declaredName = name?.trim();
  if (declaredName) {
    connector.name = declaredName;
  }
  if (values.transport === 'stdio') {
    connector.command = values.command ?? '';
    connector.args = values.args;
  } else {
    connector.url = values.url ?? '';
  }
  connector.auth_type = authType;
  connector[target === 'env' ? 'env_key_refs' : 'headers_key_refs'] =
    toKeyRefMap(capabilityId, values.credentialKeys, target, authType);
  connector.credential_keys =
    toCredentialKeys(values.credentialKeys, target, authType);
  return connector;
}

/**
 * 组装 capability.json：沿用最近版本清单的 icon_key/source/permissions（保持制品身份与来源不变），
 * 剥掉服务端扫描结论 uwork_scan，替换为新版本号。
 */
export function composeCapabilityJson(
  capability: Capability,
  latestManifest: Record<string, unknown> | undefined,
  version: string,
): Record<string, unknown> {
  const base = latestManifest ?? {};
  const manifest: Record<string, unknown> = {
    capability_id: capability.capability_id,
    kind: 'connector',
    version,
    display_name: capability.display_name,
  };
  if (typeof base.icon_key === 'string' && base.icon_key) {
    manifest.icon_key = base.icon_key;
  }
  // 派生摘要随清单保留：缺失会被上传扫描写成 NULL 清空能力级派生摘要
  if (typeof base.summary === 'string' && base.summary.trim()) {
    manifest.summary = base.summary;
  }
  const source = base.source as Record<string, unknown> | undefined;
  if (source && typeof source.type === 'string' && source.type
      && typeof source.external_id === 'string' && source.external_id) {
    manifest.source = source;
  }
  manifest.permissions = Array.isArray(base.permissions) ? base.permissions : [];
  return manifest;
}

/** CRC-32（IEEE 802.3，zip 校验用；小文件直算无需查表）。 */
export function crc32(data: Uint8Array): number {
  let crc = 0xFFFFFFFF;
  for (let i = 0; i < data.length; i += 1) {
    crc ^= data[i];
    for (let bit = 0; bit < 8; bit += 1) {
      crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1));
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0;
}

/**
 * 组装 store（不压缩）zip 字节：服务端 ArtifactScanner 按 JDK ZipInputStream 读取，
 * 仅需本地文件头＋中央目录＋EOCD 三段；UTF-8 标志 0x0800 保证中文文件名/内容正确。
 */
export function buildStoreZip(entries: Array<{name: string; content: string}>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  const items: Array<{name: Uint8Array; data: Uint8Array; crc: number; offset: number}> = [];
  let offset = 0;
  for (const entry of entries) {
    const name = encoder.encode(entry.name);
    const data = encoder.encode(entry.content);
    const crc = crc32(data);
    const header = new Uint8Array(30 + name.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true); // 解压所需版本
    view.setUint16(6, 0x0800, true); // UTF-8 文件名
    view.setUint16(8, 0, true); // 存储方式：不压缩
    view.setUint16(10, 0, true); // 时间（置零，不参与校验）
    view.setUint16(12, 0x21, true); // 日期 1980-01-01
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, name.length, true);
    view.setUint16(28, 0, true);
    header.set(name, 30);
    localParts.push(header, data);
    items.push({name, data, crc, offset});
    offset += header.length + data.length;
  }
  let centralSize = 0;
  for (const item of items) {
    const record = new Uint8Array(46 + item.name.length);
    const view = new DataView(record.buffer);
    view.setUint32(0, 0x02014b50, true);
    view.setUint16(4, 20, true); // 生成版本
    view.setUint16(6, 20, true);
    view.setUint16(8, 0x0800, true);
    view.setUint16(10, 0, true);
    view.setUint16(12, 0, true);
    view.setUint16(14, 0x21, true);
    view.setUint32(16, item.crc, true);
    view.setUint32(20, item.data.length, true);
    view.setUint32(24, item.data.length, true);
    view.setUint16(28, item.name.length, true);
    view.setUint16(30, 0, true); // 扩展字段
    view.setUint16(32, 0, true); // 注释
    view.setUint16(34, 0, true); // 磁盘号
    view.setUint16(36, 0, true); // 内部属性
    view.setUint32(38, 0, true); // 外部属性（0＝非符号链接）
    view.setUint32(42, item.offset, true);
    record.set(item.name, 46);
    centralParts.push(record);
    centralSize += record.length;
  }
  const eocd = new Uint8Array(22);
  const view = new DataView(eocd.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(8, items.length, true);
  view.setUint16(10, items.length, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, offset, true);
  const total = localParts.reduce((sum, part) => sum + part.length, 0)
    + centralSize + eocd.length;
  const zip = new Uint8Array(total);
  let cursor = 0;
  for (const part of [...localParts, ...centralParts, eocd]) {
    zip.set(part, cursor);
    cursor += part.length;
  }
  return zip;
}

/** 建议下一补丁版本（如 1.0.0 → 1.0.1；无版本回落 1.0.0）。 */
export function nextPatchVersion(current?: string | null): string {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(current ?? '');
  if (!match) {
    return '1.0.0';
  }
  return `${match[1]}.${match[2]}.${Number(match[3]) + 1}`;
}

/** 键名输入：逗号/空白分隔 → 键名数组（只收键名）。 */
function splitKeys(raw?: string): string[] {
  return (raw ?? '')
    .split(/[\s,，]+/)
    .map(key => key.trim())
    .filter(Boolean);
}

interface FormValues {
  version: string;
  command?: string;
  args?: string;
  url?: string;
}

/** 最新版本 connector.json 解析结果（用于打开编辑弹窗时回填表单）。 */
export interface ConnectorDeclarationInit extends ConnectorDeclarationValues {}

const CREDENTIAL_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;

function parseCredentialKeysInit(
  raw: Record<string, unknown>,
  transport: Transport,
  authType: AuthType,
): CredentialKeyDraft[] {
  if (Array.isArray(raw.credential_keys)) {
    return raw.credential_keys
      .filter((item): item is Record<string, unknown> =>
        typeof item === 'object' && item !== null && !Array.isArray(item))
      .map(item => ({
        key: typeof item.key === 'string' ? item.key : '',
        name: typeof item.name === 'string' ? item.name : '',
        prefix: typeof item.prefix === 'string' ? item.prefix : '',
        description: typeof item.description === 'string' ? item.description : '',
        isRequired: typeof item.isRequired === 'boolean' ? item.isRequired : true,
        isSecret: typeof item.isSecret === 'boolean' ? item.isSecret : true,
      }));
  }
  // 旧制品缺 credential_keys：从 key_ref 映射反推键名（不读/不存凭证值）
  const refs = raw[transport === 'stdio' ? 'env_key_refs' : 'headers_key_refs'];
  if (typeof refs !== 'object' || refs === null || Array.isArray(refs)) {
    return [];
  }
  return Object.entries(refs as Record<string, unknown>).map(([name, ref]) => {
    const refKey = typeof ref === 'string' ? (ref.split(':').pop() ?? '') : '';
    let key = CREDENTIAL_KEY_PATTERN.test(refKey) ? refKey : name;
    if (transport === 'http' && authType === 'bearer') {
      key = CREDENTIAL_KEY_PATTERN.test(refKey) ? refKey : 'API_TOKEN';
    }
    return {
      key,
      name: transport === 'http' && authType === 'bearer' ? 'Authorization' : name,
      prefix: '',
      description: '',
      isRequired: true,
      isSecret: true,
    };
  });
}

/** 解析最新版本 connector.json 文本为编辑表单初始值；非法内容抛 Error 由界面展示错误态。 */
export function parseConnectorJsonContent(content: string): ConnectorDeclarationInit {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (error) {
    throw new Error(`不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new Error('connector.json 必须是 JSON 对象');
  }
  const raw = parsed as Record<string, unknown>;
  const rawMcpType = raw.mcp_type;
  const rawTransport = raw.transport;
  let transport: Transport;
  if (rawMcpType === 'stdio' || rawMcpType === 'http') {
    transport = rawMcpType;
  } else if (rawMcpType === undefined || rawMcpType === null || rawMcpType === '') {
    if (rawTransport === 'stdio') {
      transport = 'stdio';
    } else if (rawTransport === 'http' || rawTransport === 'streamable-http'
      || rawTransport === 'sse') {
      transport = 'http';
    } else if (rawTransport !== undefined && rawTransport !== null && rawTransport !== '') {
      throw new Error(`传输形态非法：${String(rawTransport)}`);
    } else {
      transport = typeof raw.url === 'string' && raw.url.trim() ? 'http' : 'stdio';
    }
  } else {
    throw new Error(`传输形态非法：${String(rawMcpType)}`);
  }
  let httpTransport: HttpTransport = 'streamable-http';
  if (transport === 'http') {
    if (rawTransport === 'sse') {
      httpTransport = 'sse';
    } else if (rawTransport === 'streamable-http' || rawTransport === 'http'
      || rawTransport === undefined || rawTransport === null || rawTransport === '') {
      const looksSse = urlPathLooksSse(raw.url);
      httpTransport = rawTransport === 'streamable-http' || rawTransport === 'http'
        ? 'streamable-http'
        : (looksSse ? 'sse' : 'streamable-http');
    } else {
      throw new Error(`传输形态非法：${String(rawTransport)}`);
    }
  } else if (rawTransport !== undefined && rawTransport !== null && rawTransport !== ''
    && rawTransport !== 'stdio') {
    throw new Error(`传输形态非法：${String(rawTransport)}`);
  }
  let authType: AuthType = 'none';
  if (transport === 'http') {
    const rawAuth = raw.auth_type;
    if (rawAuth === undefined || rawAuth === null || rawAuth === '' || rawAuth === 'none') {
      authType = 'none';
    } else if (rawAuth === 'bearer' || rawAuth === 'custom-header') {
      authType = rawAuth;
    } else {
      throw new Error(`认证方式非法：${String(rawAuth)}`);
    }
  }
  const args = Array.isArray(raw.args)
    ? raw.args.filter((item): item is string => typeof item === 'string')
    : [];
  return {
    transport,
    httpTransport,
    command: typeof raw.command === 'string' ? raw.command : undefined,
    args,
    url: typeof raw.url === 'string' ? raw.url : undefined,
    authType,
    credentialKeys: parseCredentialKeysInit(raw, transport, authType),
  };
}

/** 分区标题（小字次要）。 */
function SectionTitle({children}: {children: ReactNode}) {
  const {token} = theme.useToken();
  return (
    <div style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>{children}</div>
  );
}

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof ApiRequestError
    ? capabilityErrorText(cause.problem.code, cause.problem.detail)
    : fallback;
}

export default function ConnectorEditModal({
  capability,
  open,
  onClose,
  onChanged,
}: {
  capability: Capability;
  open: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const {token} = theme.useToken();
  const {resolved} = useThemeMode();
  const {message} = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [transport, setTransport] = useState<Transport>('stdio');
  const [httpTransport, setHttpTransport] = useState<HttpTransport>('streamable-http');
  const [authType, setAuthType] = useState<AuthType>('none');
  const [credentialKeys, setCredentialKeys] = useState<CredentialKeyDraft[]>([]);
  const [busy, setBusy] = useState(false);

  const versions = capability.versions ?? [];
  const latest = versions[0];

  const contentQuery = useQuery({
    queryKey: ['connector-version-content', capability.capability_id, latest?.version],
    queryFn: () => readVersionContent(capability.capability_id, latest!.version),
    enabled: open && Boolean(latest?.version),
    retry: false,
  });
  const parsedDeclaration = useMemo<{
    declaration?: ConnectorDeclarationInit;
    error?: string;
  } | null>(() => {
    if (!contentQuery.data) return null;
    try {
      return {declaration: parseConnectorJsonContent(String(contentQuery.data.content ?? ''))};
    } catch (cause) {
      return {error: cause instanceof Error ? cause.message : 'connector.json 解析失败'};
    }
  }, [contentQuery.data]);
  const declarationReady = Boolean(latest && parsedDeclaration?.declaration);

  useEffect(() => {
    if (!open) return;
    const declaration = parsedDeclaration?.declaration;
    if (!declaration) return;
    setTransport(declaration.transport);
    setHttpTransport(declaration.httpTransport ?? 'streamable-http');
    setAuthType(declaration.authType);
    setCredentialKeys(declaration.credentialKeys);
    form.setFieldsValue({
      version: nextPatchVersion(latest?.version),
      command: declaration.command ?? '',
      args: declaration.args.join(' '),
      url: declaration.url ?? '',
    });
  }, [
    open,
    parsedDeclaration,
    latest?.version,
    capability.capability_id,
    form,
  ]);

  const submit = async (values: FormValues) => {
    if (!declarationReady) return;
    const version = values.version.trim();
    setBusy(true);
    try {
      const declaration: ConnectorDeclarationValues = {
        transport,
        httpTransport,
        command: values.command?.trim(),
        args: splitKeys(values.args),
        url: values.url?.trim(),
        authType,
        credentialKeys,
      };
      const target = transport === 'stdio' ? 'env' : 'header';
      const keyError = validateCredentialKeys(credentialKeys, target,
        transport === 'stdio' ? 'none' : authType);
      if (keyError) {
        message.warning(keyError);
        setBusy(false);
        return;
      }
      // R4：元信息统一走 EditInfoModal；本弹窗只上传连接声明版本
      const manifest = composeCapabilityJson(
        capability,
        latest?.capability_json as Record<string, unknown> | undefined,
        version,
      );
      const connector = composeConnectorJson(
        capability.capability_id, declaration, capability.name);
      const bytes = buildStoreZip([
        {name: 'capability.json', content: JSON.stringify(manifest, null, 2)},
        {name: 'connector.json', content: JSON.stringify(connector, null, 2)},
      ]);
      const file = new File(
        [bytes as BlobPart],
        `connector-${capability.capability_id}-${version}.zip`,
        {type: 'application/zip'},
      );
      await uploadVersion(capability.capability_id, version, file);
      message.success(`连接声明已保存为草稿版本 v${version}；可在详情抽屉中发布`);
      onClose();
      onChanged();
    } catch (cause) {
      const failure = formatApiError(cause, '保存失败，请重试');
      const detail = cause instanceof ApiRequestError
        ? capabilityErrorText(cause.problem.code, failure.detail)
        : failure.detail;
      message.error(`${detail}${failure.code ? `（${failure.code}）` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  const footer: ReactNode = (
    <Flex justify="flex-end" gap={token.marginSM}>
      <Button onClick={onClose} disabled={busy}>取消</Button>
      <Button
        type="primary"
        loading={busy}
        disabled={!declarationReady}
        onClick={() => form.submit()}>
        保存为草稿版本
      </Button>
    </Flex>
  );

  return (
    <Modal
      open={open}
      title={`编辑连接 · ${capability.display_name}`}
      footer={footer}
      onCancel={onClose}
      width={640}
      destroyOnHidden
      centered
      modalRender={node => <div data-mk-theme={resolved}>{node}</div>}
      styles={{
        container: {
          background: 'var(--mk-bg-elevated)',
          border: '1px solid var(--mk-border-default)',
          boxShadow: token.boxShadowSecondary,
        },
      }}>
      <div style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM, marginBottom: token.marginMD}}>
        连接声明随版本制品落库（版本不可变）：保存后生成新草稿版本，发布走详情抽屉操作条。
        平台不收集任何密钥值——只登记键名，值由客户端 OS 钥匙串授权。
      </div>
      {!latest ? (
        <Alert
          type="error"
          showIcon
          title="该连接器尚无版本，无法回填连接声明"
          description="请先在详情抽屉中上传连接器制品后再编辑连接。"
        />
      ) : contentQuery.isLoading ? (
        <Skeleton active paragraph={{rows: 8}} />
      ) : contentQuery.isError ? (
        <Alert
          type="error"
          showIcon
          title={errorText(contentQuery.error, '连接声明读取失败，请稍后重试')}
          action={<Button onClick={() => void contentQuery.refetch()}>重试</Button>}
        />
      ) : parsedDeclaration?.error ? (
        <Alert
          type="error"
          showIcon
          title={`连接声明解析失败：${parsedDeclaration.error}`}
          action={<Button onClick={() => void contentQuery.refetch()}>重试</Button>}
        />
      ) : (
        <Form
          form={form}
          layout="vertical"
          onFinish={submit}
          disabled={busy}
          initialValues={{version: nextPatchVersion(latest?.version)}}>
          <section style={{marginBottom: token.marginMD}}>
            <SectionTitle>版本与传输形态</SectionTitle>
            <Form.Item
              name="version"
              label="新版本号"
              style={{marginTop: token.marginSM, marginBottom: token.marginSM}}
              rules={[
                {required: true, message: '请输入版本号'},
                {
                  pattern: /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/,
                  message: '须为语义化版本（如 1.0.1）',
                },
              ]}>
              <Input placeholder={nextPatchVersion(latest?.version)} />
            </Form.Item>
            <Form.Item label="传输形态" style={{marginBottom: 0}}>
              <MarketSegmented
                ariaLabel="传输形态"
                value={transport}
                onChange={value => {
                  if (busy) return;
                  const next = value as Transport;
                  if (next === transport) return;
                  setTransport(next);
                  setHttpTransport('streamable-http');
                  // 键落点随 transport 变化：清空残留键并复位认证，保证可提交
                  setAuthType('none');
                  if (credentialKeys.some(item => item.key.trim())) {
                    message.info('已切换传输形态，原有凭证键已清空，请重新登记');
                  }
                  setCredentialKeys([]);
                }}
                options={[{label: 'stdio', value: 'stdio'}, {label: 'http', value: 'http'}]}
              />
            </Form.Item>
          </section>
          <section style={{marginBottom: token.marginMD}}>
            <SectionTitle>连接声明（只登记键名，值走客户端钥匙串）</SectionTitle>
            <div style={{marginTop: token.marginSM}}>
              {transport === 'stdio' ? (
                <>
                  <Form.Item
                    name="command"
                    label="启动命令"
                    rules={[{required: true, message: '请输入启动命令'}]}>
                    <Input placeholder="如 npx" />
                  </Form.Item>
                  <Form.Item name="args" label="参数（空格分隔）">
                    <Input placeholder="-y @scope/pkg" />
                  </Form.Item>
                  <Form.Item
                    label="环境变量凭证键（只登记键名与用途，值走客户端钥匙串）"
                    style={{marginBottom: 0}}>
                    <CredentialKeyEditor
                      value={credentialKeys}
                      onChange={setCredentialKeys}
                      target="env"
                      authType="none"
                      disabled={busy}
                    />
                  </Form.Item>
                </>
              ) : (
                <>
                  <Form.Item
                    name="url"
                    label="服务 URL"
                    rules={[{required: true, message: '请输入 http/https URL'}]}>
                    <Input placeholder="https://mcp.example.com/mcp" />
                  </Form.Item>
                  <Form.Item label="HTTP 传输" style={{marginBottom: token.marginSM}}>
                    <MarketSegmented
                      ariaLabel="HTTP 传输"
                      value={httpTransport}
                      onChange={value => {
                        if (busy) return;
                        setHttpTransport(value as HttpTransport);
                      }}
                      options={[
                        {label: 'Streamable HTTP', value: 'streamable-http'},
                        {label: 'SSE', value: 'sse'},
                      ]}
                    />
                    {httpTransport === 'sse' && (
                      <Typography.Text
                        type="secondary"
                        style={{display: 'block', marginTop: token.marginXS, fontSize: token.fontSizeSM}}>
                        SSE 地址须以 /sse 或 /messages/ 结尾（服务端按 URL 路径判定 SSE 传输）。
                      </Typography.Text>
                    )}
                  </Form.Item>
                  <Form.Item label="认证方式" style={{marginBottom: token.marginSM}}>
                    <MarketSegmented
                      ariaLabel="认证方式"
                      value={authType}
                      onChange={value => {
                        if (busy) return;
                        const next = value as AuthType;
                        setAuthType(next);
                        // 切换认证方式过滤键集（none 清空；bearer 取一键并固定
                        // Authorization；custom-header 至少留一行可填）
                        setCredentialKeys(previous => {
                          if (next === 'none') return [];
                          if (next === 'bearer') {
                            const first = previous.find(item => item.key.trim())
                              ?? {...emptyCredentialKey(), key: 'API_TOKEN'};
                            return [{...first, name: 'Authorization'}];
                          }
                          return previous.length > 0
                            ? previous.map(item => ({...item}))
                            : [{...emptyCredentialKey()}];
                        });
                      }}
                      options={[
                        {label: '无认证', value: 'none'},
                        {label: 'Bearer', value: 'bearer'},
                        {label: '自定义头', value: 'custom-header'},
                        {label: 'OAuth2（另期）', value: 'oauth2', disabled: true},
                      ]}
                    />
                  </Form.Item>
                  {authType !== 'none' && (
                    <Form.Item
                      label="请求头凭证键（只登记键名与用途，值走客户端钥匙串）"
                      style={{marginBottom: 0}}>
                      <CredentialKeyEditor
                        value={credentialKeys}
                        onChange={setCredentialKeys}
                        target="header"
                        authType={authType}
                        disabled={busy}
                      />
                    </Form.Item>
                  )}
                </>
              )}
            </div>
          </section>
        </Form>
      )}
    </Modal>
  );
}