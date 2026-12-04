import {Button, Flex, Form, Input, Modal, theme, type GlobalToken} from 'antd';
import {App} from 'antd';
import {useState, type CSSProperties, type ReactNode} from 'react';
import {
  capabilityErrorText,
  updateCapabilityInfo,
  uploadVersion,
  type Capability,
} from '@/api/catalog';
import {ApiRequestError, formatApiError} from '@/api/http';
import CapabilityIconPicker, {
  EMPTY_ICON_SELECTION,
  resolveIconSelection,
  type CapabilityIconSelection,
} from '@/components/capability/CapabilityIconPicker';
import CategorySelect from '@/components/capability/CategorySelect';
import CredentialKeyEditor, {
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
 * 经既有版本上传端点落草稿（复用扫描/签名链路），发布仍走既有版本发布面；
 * 能力类别经 CategorySelect 补录（走 §3.17 编辑信息端点）。
 * 认证声明（D9；B-4）：auth_type=none/bearer/custom-header（oauth2 置灰预留）＋键元数据；
 * key_ref 为 name→key_ref 映射（§3.10 纠错，与 C1 服务端/内核同锚）。
 * 平台零密钥值：表单只收命令/URL/参数/键名与元数据，值走客户端钥匙串。
 * 版式（2026-12-02 L-B）：市场 recipe 弹窗表面＋分区卡＋底部操作条右对齐。
 */

type Transport = 'stdio' | 'http';

/** 连接声明表单值（提交前组装为 connector.json）。 */
export interface ConnectorDeclarationValues {
  transport: Transport;
  command?: string;
  args: string[];
  url?: string;
  /** 认证方式（stdio 恒 none；http none/bearer/custom-header）。 */
  authType: AuthType;
  credentialKeys: CredentialKeyDraft[];
}

/**
 * 组装 connector.json（§3.10 纠错后同锚形态）：
 * stdio→command/args/auth_type=none/env_key_refs（name→key_ref）；
 * http→url/auth_type/headers_key_refs（name→key_ref；bearer 固定 Authorization）；
 * 两分支均写 credential_keys 元数据（只含键名与用途，零凭证值）。
 */
export function composeConnectorJson(
  capabilityId: string,
  values: ConnectorDeclarationValues,
): Record<string, unknown> {
  const target = values.transport === 'stdio' ? 'env' : 'header';
  const authType: AuthType = values.transport === 'stdio' ? 'none' : values.authType;
  const connector: Record<string, unknown> = {mcp_type: values.transport};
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
  category_code?: string;
}

/** 分区卡（market recipe：实色内容面＋弱描边＋r14＋padding16）。 */
function sectionCard(token: GlobalToken): CSSProperties {
  return {
    background: 'var(--mk-bg-container)',
    border: '1px solid var(--mk-border-subtle)',
    borderRadius: 14,
    padding: token.padding,
    marginBottom: token.marginMD,
  };
}

/** 分区标题（小字次要）。 */
function SectionTitle({children}: {children: ReactNode}) {
  const {token} = theme.useToken();
  return (
    <div style={{color: 'var(--mk-text-tertiary)', fontSize: token.fontSizeSM}}>{children}</div>
  );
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
  const [authType, setAuthType] = useState<AuthType>('none');
  const [credentialKeys, setCredentialKeys] = useState<CredentialKeyDraft[]>([]);
  const [iconSelection, setIconSelection] =
    useState<CapabilityIconSelection>(EMPTY_ICON_SELECTION);
  const [busy, setBusy] = useState(false);

  const versions = capability.versions ?? [];
  const latest = versions[0];

  const submit = async (values: FormValues) => {
    const version = values.version.trim();
    setBusy(true);
    try {
      const declaration: ConnectorDeclarationValues = {
        transport,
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
      // R4：图标保存时才注册；先于版本入库执行，失败不产生半成品版本
      const iconKey = await resolveIconSelection(
        capability.icon_key ?? null, iconSelection);
      const manifest = composeCapabilityJson(
        capability,
        latest?.capability_json as Record<string, unknown> | undefined,
        version,
      );
      const connector = composeConnectorJson(capability.capability_id, declaration);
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

      // 分类/图标补录（§3.17 编辑信息端点）；失败不吞掉已成功的版本入库
      const nextCategory = values.category_code || null;
      const categoryChanged = (capability.category_code ?? null) !== nextCategory;
      const iconChanged = (capability.icon_key ?? null) !== iconKey;
      if (categoryChanged || iconChanged) {
        try {
          // 服务端 PUT info 要求 display_name；摘要随当前值回传（不误清）
          await updateCapabilityInfo(capability.capability_id, {
            display_name: capability.display_name,
            summary: capability.summary ?? '',
            category_code: nextCategory ?? '',
            icon_key: iconKey ?? '',
          });
        } catch (cause) {
          const failure = formatApiError(cause, '分类/图标更新失败');
          message.warning(`声明版本已入库，但分类或图标更新失败：${failure.detail}`);
        }
      }
      message.success(`连接声明已保存为草稿版本 v${version}；可在版本历史中发布`);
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
      <Button type="primary" loading={busy} onClick={() => form.submit()}>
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
        连接声明随版本制品落库（版本不可变）：保存后生成新草稿版本，发布仍走版本历史。
        平台不收集任何密钥值——只登记键名，值由客户端 OS 钥匙串授权。
      </div>
      <Form
        form={form}
        layout="vertical"
        onFinish={submit}
        disabled={busy}
        initialValues={{
          version: nextPatchVersion(latest?.version),
          category_code: capability.category_code ?? undefined,
        }}>
        <section style={sectionCard(token)}>
          <SectionTitle>基本信息</SectionTitle>
          <Flex align="flex-start" gap={token.marginMD} style={{marginTop: token.marginSM}}>
            <CapabilityIconPicker
              value={capability.icon_key ?? null}
              kind="connector"
              sourceType={capability.source_type}
              onChange={setIconSelection}
              disabled={busy}
              busy={busy}
              label="图标"
            />
            <Flex vertical gap={token.marginSM} style={{flex: 1, minWidth: 0}}>
              <Form.Item label="名称" style={{marginBottom: 0}}>
                <Input value={capability.capability_id} disabled
                  aria-label="名称（身份，不可修改）" />
              </Form.Item>
              <Form.Item label="展示名称" style={{marginBottom: 0}}>
                <Input value={capability.display_name} disabled />
              </Form.Item>
            </Flex>
          </Flex>
        </section>
        <section style={sectionCard(token)}>
          <SectionTitle>版本与传输形态</SectionTitle>
          <Form.Item
            name="version"
            label="新版本号"
            style={{marginTop: token.marginSM, marginBottom: token.marginSM}}
            rules={[
              {required: true, message: '请输入版本号'},
              {pattern: /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/, message: '须为语义化版本（如 1.0.1）'},
            ]}>
            <Input placeholder={nextPatchVersion(latest?.version)} />
          </Form.Item>
          <Form.Item label="传输形态" style={{marginBottom: 0}}>
            <MarketSegmented
              ariaLabel="传输形态"
              value={transport}
              onChange={value => {
                if (!busy) setTransport(value as Transport);
              }}
              options={[{label: 'stdio', value: 'stdio'}, {label: 'http', value: 'http'}]}
            />
          </Form.Item>
        </section>
        <section style={sectionCard(token)}>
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
                <Form.Item label="认证方式" style={{marginBottom: token.marginSM}}>
                  <MarketSegmented
                    ariaLabel="认证方式"
                    value={authType}
                    onChange={value => {
                      if (!busy) setAuthType(value as AuthType);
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
        <section style={{...sectionCard(token), marginBottom: 0}}>
          <SectionTitle>分类</SectionTitle>
          <Form.Item label="能力类别" style={{marginTop: token.marginSM, marginBottom: 0}}>
            <CategorySelect kind="connector" />
          </Form.Item>
        </section>
      </Form>
    </Modal>
  );
}