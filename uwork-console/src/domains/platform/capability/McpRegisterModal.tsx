import {App, Button, Flex, Form, Input, Modal, theme, type GlobalToken} from 'antd';
import {useState, type CSSProperties, type ReactNode} from 'react';
import {
  capabilityErrorText,
  importManualMcp,
  listCapabilities,
  updateCapabilityInfo,
} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import CapabilityIconPicker from '@/components/capability/CapabilityIconPicker';
import CategorySelect from '@/components/capability/CategorySelect';
import CredentialKeyEditor, {
  type AuthType,
  type CredentialKeyDraft,
  emptyCredentialKey,
  toCredentialKeys,
  validateCredentialKeys,
} from '@/components/capability/CredentialKeyEditor';
import MarketSegmented from '@/components/market/MarketSegmented';
import {useThemeMode} from '@/theme/ThemeProvider';
import '@/theme/market.css';

/**
 * 注册 MCP（§3.17 import/mcp；AC McpRegisterModal 移植）：
 * 表单填写 / JSON 粘贴双模式；transport 使用 uwork 内核口径 stdio/http（不引入 streamable_http/sse）。
 * 认证声明（D9；B-4）：auth_type=none/bearer/custom-header（oauth2 置灰预留）＋键元数据
 * （header/env 名、description、isRequired、isSecret）；key_ref 由服务端按 C1 契约生成映射。
 * 只登记命令、URL、参数与密钥键名/元数据——粘贴 JSON 里出现的密钥值一律丢弃，平台不收集、不存储、不回显。
 * 图标（D4）：可选上传，创建成功后经编辑信息端点写入 icon_key。
 * 版式（2026-12-02 L-B）：市场 recipe 弹窗表面＋分区卡＋底部操作条右对齐。
 */

/** 幂等键：同一次提交一个键（RFC 4122；旧浏览器回落时间基）。 */
function newIdempotencyKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `idem-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

/** JSON 粘贴解析结果（transport 已归一到 uwork 内核口径 stdio/http；密钥值不保留）。 */
export interface ParsedMcpJson {
  transport: 'stdio' | 'http';
  command?: string;
  args: string[];
  envKeys: string[];
  url?: string;
  headerKeys: string[];
  /** mcpServers 包裹格式的 server 键名（名称留空时回填）。 */
  serverName?: string;
  warnings: string[];
}

function requirePlainObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`${label} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

/**
 * 解析粘贴的 MCP 连接定义：
 * - 标准 mcp.json 包裹 {"mcpServers":{"名称":{…}}}（取第一个 server，键名回填名称）；
 * - stdio 结构 {"command":…,"args":[…],"env":{…}}；
 * - 远端结构 {"url":…,"headers":{…}}（含社区 type 字段时同样归一为 http）。
 * env/headers 只取键名集合，值丢弃。解析失败抛 Error（表单校验器与模式回填复用）。
 */
export function parseMcpJson(text: string): ParsedMcpJson {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  let raw = requirePlainObject(parsed, 'JSON 顶层');
  let serverName: string | undefined;
  if (raw.mcpServers !== undefined) {
    const servers = requirePlainObject(raw.mcpServers, 'mcpServers');
    const entries = Object.entries(servers);
    if (entries.length === 0) {
      throw new Error('mcpServers 为空，至少需要一个 server 定义');
    }
    const [name, server] = entries[0];
    raw = requirePlainObject(server, `mcpServers.${name}`);
    serverName = name;
  }
  const hasUrl = typeof raw.url === 'string' && raw.url.trim() !== '';
  const hasCommand = typeof raw.command === 'string' && raw.command.trim() !== '';
  const warnings: string[] = [];
  if (hasUrl) {
    if (hasCommand) {
      warnings.push('同时包含 url 与 command，已按 http（url）优先解析，command 被忽略');
    }
    const headerKeys = raw.headers === undefined
      ? []
      : Object.keys(requirePlainObject(raw.headers, 'headers'));
    return {
      transport: 'http',
      url: String(raw.url).trim(),
      headerKeys,
      args: [],
      envKeys: [],
      serverName,
      warnings,
    };
  }
  if (hasCommand) {
    let args: string[] = [];
    if (raw.args !== undefined) {
      if (!Array.isArray(raw.args) || raw.args.some(arg => typeof arg !== 'string')) {
        throw new Error('args 必须是字符串数组');
      }
      args = raw.args as string[];
    }
    const envKeys = raw.env === undefined ? [] : Object.keys(requirePlainObject(raw.env, 'env'));
    return {
      transport: 'stdio',
      command: String(raw.command).trim(),
      args,
      envKeys,
      headerKeys: [],
      serverName,
      warnings,
    };
  }
  throw new Error('需包含 command（stdio）或 url（http）字段，或使用 {"mcpServers":{…}} 包裹格式');
}

/** 键名输入：逗号/空白分隔 → 键名数组（只收键名，值不在平台侧收集）。 */
function splitKeys(raw?: string): string[] {
  return (raw ?? '')
    .split(/[\s,，]+/)
    .map(key => key.trim())
    .filter(Boolean);
}

/** 请求头名 → 合法凭证键（F-03 净化：大写、非 [A-Z0-9_] 换下划线、必要前缀）。 */
export function credentialKeyOfHeader(headerName: string): string {
  const sanitized = headerName.trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_')
    .replace(/^_+/, '');
  if (sanitized === '') return 'API_KEY';
  const withPrefix = /^[A-Z]/.test(sanitized) ? sanitized : `K_${sanitized}`;
  return withPrefix.slice(0, 64);
}

export interface ParsedCredentials {
  authType: AuthType;
  drafts: CredentialKeyDraft[];
}

/**
 * JSON 解析结果 → 认证声明（F-03）：常见 {"headers":{"Authorization":"Bearer …"}} 识别为
 * bearer（固定 header 名 Authorization，凭证键净化为 API_TOKEN，值丢弃）；其余请求头按
 * 头名净化成合法凭证键走 custom-header；stdio 环境变量键原样。
 */
export function credentialsFromParsed(parsed: ParsedMcpJson): ParsedCredentials {
  if (parsed.transport === 'stdio') {
    return {
      authType: 'none',
      drafts: parsed.envKeys.map(key => ({...emptyCredentialKey(), key, name: key})),
    };
  }
  const isAuthorization = (name: string) => name.trim().toLowerCase() === 'authorization';
  if (parsed.headerKeys.length === 0) {
    return {authType: 'none', drafts: []};
  }
  const drafts: CredentialKeyDraft[] = parsed.headerKeys.map(name => (
    isAuthorization(name)
      ? {...emptyCredentialKey(), key: 'API_TOKEN', name: 'Authorization'}
      : {...emptyCredentialKey(), key: credentialKeyOfHeader(name), name: name.trim()}
  ));
  const bearerOnly = parsed.headerKeys.length === 1 && isAuthorization(parsed.headerKeys[0]);
  return {authType: bearerOnly ? 'bearer' : 'custom-header', drafts};
}

interface FormValues {
  display_name?: string;
  command?: string;
  args?: string;
  url?: string;
  category_code?: string;
  jsonConfig?: string;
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

export default function McpRegisterModal({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const {token} = theme.useToken();
  const {resolved} = useThemeMode();
  const {message} = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [inputMode, setInputMode] = useState<'form' | 'json'>('form');
  const [transport, setTransport] = useState<'stdio' | 'http'>('stdio');
  const [authType, setAuthType] = useState<AuthType>('none');
  const [credentialKeys, setCredentialKeys] = useState<CredentialKeyDraft[]>([]);
  const [iconKey, setIconKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reset = () => {
    form.resetFields();
    setInputMode('form');
    setTransport('stdio');
    setAuthType('none');
    setCredentialKeys([]);
    setIconKey(null);
  };

  const closeAndReset = () => {
    reset();
    onClose();
  };

  const submitDeclaration = async (
    declaration: {
      transport: 'stdio' | 'http';
      display_name: string;
      command?: string;
      args?: string[];
      url?: string;
      auth_type: AuthType;
      credential_keys: Array<{
        key: string;
        name: string;
        prefix?: string;
        description: string;
        isRequired: boolean;
        isSecret: boolean;
      }>;
    },
    categoryCode?: string,
  ) => {
    setBusy(true);
    try {
      const outcome = await importManualMcp(
        {
          ...declaration,
          // 分类单选（§3.17；空＝未分类由服务端落 null）
          categories: categoryCode ? [categoryCode] : [],
        },
        newIdempotencyKey(),
      );
      const row = outcome.items?.[0];
      if (row && row.status === 'failed') {
        message.error(capabilityErrorText(row.error_code, row.error));
        return;
      }
      // 图标（D4）：创建成功后经编辑信息端点写入（失败不吞掉已成功的草稿）
      if (iconKey && row?.capability_id) {
        try {
          // m2：回传**当前**展示字段——新建 MCP 的摘要由服务端生成（MCP 连接器（…）），
          // 不能以空串覆盖；分类以创建参数兜底
          const current = await currentDisplayFields(
            row.capability_id, declaration.display_name);
          if (current === null) {
            // m2：现值查询失败/未命中——跳过图标更新（绝不传空摘要覆盖服务端生成值），
            // 明确告警由用户稍后在能力编辑中补设图标
            message.warning(
              '连接器草稿已创建，但图标未写入：未能读取当前展示信息（摘要/分类），'
              + '请稍后在能力编辑中重新设置图标');
          } else {
            await updateCapabilityInfo(row.capability_id, {
              display_name: declaration.display_name,
              summary: current.summary ?? '',
              category_code: current.category_code ?? categoryCode ?? '',
              icon_key: iconKey,
            });
          }
        } catch (cause) {
          const failure = formatApiError(cause, '图标写入失败');
          message.warning(`连接器草稿已创建，但图标写入失败：${failure.detail}`);
        }
      }
      message.success('MCP 连接器草稿已创建（只登记键名；密钥值走客户端钥匙串）');
      closeAndReset();
    } catch (cause) {
      const failure = formatApiError(cause, '注册失败，请重试');
      message.error(`${failure.detail}${failure.code ? `（${failure.code}）` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  /** 新建后的当前展示字段（m2：图标写入需回传现值，避免清空服务端生成的摘要/分类）。 */
async function currentDisplayFields(
  capabilityId: string,
  displayName: string,
): Promise<{summary?: string | null; category_code?: string | null} | null> {
  try {
    const list = await listCapabilities('connector', undefined, 0, 50, {
      keyword: displayName.trim(),
    });
    return list.items.find(item => item.capability_id === capabilityId) ?? null;
  } catch {
    return null;
  }
}

/** 当前键集校验（stdio=env 且 auth none；http 按认证方式）。 */
  const currentKeysError = () => validateCredentialKeys(
    credentialKeys,
    transport === 'stdio' ? 'env' : 'header',
    transport === 'stdio' ? 'none' : authType,
  );

  const submitForm = async (values: FormValues) => {
    const displayName = values.display_name?.trim();
    if (!displayName) {
      return;
    }
    const keyError = currentKeysError();
    if (keyError) {
      message.warning(keyError);
      return;
    }
    const resolvedAuth: AuthType = transport === 'stdio' ? 'none' : authType;
    await submitDeclaration(
      {
        transport,
        display_name: displayName,
        ...(transport === 'stdio'
          ? {
              command: values.command?.trim(),
              args: splitKeys(values.args),
            }
          : {
              url: values.url?.trim(),
            }),
        auth_type: resolvedAuth,
        credential_keys: toCredentialKeys(
          credentialKeys, transport === 'stdio' ? 'env' : 'header', resolvedAuth),
      },
      values.category_code,
    );
  };

  const submitJson = async () => {
    const text = form.getFieldValue('jsonConfig') ?? '';
    let parsed: ParsedMcpJson;
    try {
      parsed = parseMcpJson(text);
    } catch (error) {
      message.error(error instanceof Error ? error.message : String(error));
      return;
    }
    parsed.warnings.forEach(warning => message.warning(warning));
    // mcpServers 包裹格式：名称未填时用 server 键名回填
    const displayName = form.getFieldValue('display_name')?.trim()
      || parsed.serverName?.trim();
    if (!displayName) {
      message.error('请输入名称（mcpServers 包裹格式可用键名自动回填）');
      return;
    }
    const {authType: parsedAuth, drafts} = credentialsFromParsed(parsed);
    setTransport(parsed.transport);
    setAuthType(parsedAuth);
    setCredentialKeys(drafts);
    const keyError = validateCredentialKeys(
      drafts, parsed.transport === 'stdio' ? 'env' : 'header', parsedAuth);
    if (keyError) {
      message.error(keyError);
      return;
    }
    await submitDeclaration(
      {
        transport: parsed.transport,
        display_name: displayName,
        ...(parsed.transport === 'stdio'
          ? {command: parsed.command, args: parsed.args}
          : {url: parsed.url}),
        auth_type: parsedAuth,
        credential_keys: toCredentialKeys(
          drafts, parsed.transport === 'stdio' ? 'env' : 'header', parsedAuth),
      },
      form.getFieldValue('category_code'),
    );
  };

  /** JSON → 表单：解析回填（失败停留并提示；表单已填值不受影响）。 */
  const switchToForm = () => {
    const text = form.getFieldValue('jsonConfig') ?? '';
    if (!text.trim()) {
      setInputMode('form');
      return;
    }
    try {
      const parsed = parseMcpJson(text);
      const {authType: parsedAuth, drafts} = credentialsFromParsed(parsed);
      setTransport(parsed.transport);
      setAuthType(parsedAuth);
      setCredentialKeys(drafts);
      form.setFieldsValue({
        command: parsed.command,
        args: parsed.args.join(' '),
        url: parsed.url,
        ...(form.getFieldValue('display_name')?.trim() || !parsed.serverName
          ? {}
          : {display_name: parsed.serverName}),
      });
      setInputMode('form');
    } catch (error) {
      message.error(`JSON 解析失败，已保留表单原值：${error instanceof Error ? error.message : String(error)}`);
    }
  };

  const handleModeChange = (mode: 'form' | 'json') => {
    if (mode === inputMode || busy) {
      return;
    }
    if (mode === 'json') {
      setInputMode('json');
    } else {
      switchToForm();
    }
  };

  const footer: ReactNode = (
    <Flex justify="flex-end" gap={token.marginSM}>
      <Button onClick={closeAndReset} disabled={busy}>取消</Button>
      <Button
        type="primary"
        loading={busy}
        onClick={() => {
          if (inputMode === 'json') {
            void submitJson();
          } else {
            form.submit();
          }
        }}>
        注册为草稿
      </Button>
    </Flex>
  );

  return (
    <Modal
      open={open}
      title="注册 MCP（草稿）"
      footer={footer}
      onCancel={closeAndReset}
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
      <Form form={form} layout="vertical" onFinish={submitForm} disabled={busy}>
        <section style={sectionCard(token)}>
          <SectionTitle>录入方式</SectionTitle>
          <div style={{marginTop: token.marginSM}}>
            <MarketSegmented
              ariaLabel="录入方式"
              value={inputMode}
              onChange={value => handleModeChange(value as 'form' | 'json')}
              options={[
                {label: '表单填写', value: 'form'},
                {label: 'JSON 粘贴', value: 'json'},
              ]}
            />
          </div>
        </section>

        {inputMode === 'json' ? (
          <section style={sectionCard(token)}>
            <SectionTitle>JSON 配置</SectionTitle>
            <Form.Item
              name="jsonConfig"
              style={{marginTop: token.marginSM, marginBottom: token.marginSM}}
              rules={[{
                validator: (_, value?: string) => {
                  if (!value?.trim()) {
                    return Promise.resolve();
                  }
                  try {
                    parseMcpJson(value);
                    return Promise.resolve();
                  } catch (error) {
                    return Promise.reject(
                      error instanceof Error ? error : new Error(String(error)));
                  }
                },
              }]}>
              <Input.TextArea
                aria-label="JSON 配置"
                rows={9}
                placeholder={'支持 mcpServers 包裹（取第一个 server，键名回填名称）或单条连接定义：\n{"mcpServers":{"名称":{"command":"npx","args":["-y","pkg"]}}}\n{"command":"npx","args":[],"env":{"API_KEY":"…"}}\n{"url":"https://mcp.example.com/mcp","headers":{"AUTH_TOKEN":"…"}}\n粘贴内容中的密钥值会被丢弃，平台只登记键名，值走客户端钥匙串。'}
                style={{fontFamily: 'monospace'}}
              />
            </Form.Item>
            <Form.Item name="display_name" label="名称（留空取 mcpServers 键名）" style={{marginBottom: 0}}>
              <Input />
            </Form.Item>
          </section>
        ) : (
          <section style={sectionCard(token)}>
            <SectionTitle>连接信息</SectionTitle>
            <div style={{marginTop: token.marginSM, marginBottom: token.marginSM}}>
              <MarketSegmented
                ariaLabel="传输形态"
                value={transport}
                onChange={value => {
                  if (busy) return;
                  const next = value as 'stdio' | 'http';
                  setTransport(next);
                  // m2：键落点随 transport 变化——清空残留键并复位认证，保证可提交
                  setCredentialKeys([]);
                  setAuthType('none');
                }}
                options={[{label: 'stdio', value: 'stdio'}, {label: 'http', value: 'http'}]}
              />
            </div>
            <Form.Item
              name="display_name"
              label="名称"
              rules={[{required: true, message: '请输入名称'}]}>
              <Input />
            </Form.Item>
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
                      if (busy) return;
                      const next = value as AuthType;
                      setAuthType(next);
                      // m2：切换认证方式过滤键集（none 清空；bearer 取一键并固定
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
          </section>
        )}

        <section style={sectionCard(token)}>
          <SectionTitle>图标（可选）</SectionTitle>
          <div style={{marginTop: token.marginSM}}>
            <CapabilityIconPicker
              value={iconKey}
              kind="connector"
              onChange={setIconKey}
              disabled={busy}
            />
          </div>
        </section>

        <section style={{...sectionCard(token), marginBottom: 0}}>
          <SectionTitle>分类</SectionTitle>
          <Form.Item
            name="category_code"
            label="能力类别"
            style={{marginTop: token.marginSM, marginBottom: 0}}>
            <CategorySelect kind="connector" />
          </Form.Item>
        </section>
      </Form>
    </Modal>
  );
}