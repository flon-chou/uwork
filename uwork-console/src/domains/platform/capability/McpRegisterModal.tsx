import {App, Button, Flex, Form, Input, Modal, theme, type GlobalToken} from 'antd';
import {useState, type CSSProperties, type ReactNode} from 'react';
import {
  capabilityErrorText,
  importManualMcp,
} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import CategorySelect from '@/components/capability/CategorySelect';
import MarketSegmented from '@/components/market/MarketSegmented';
import {useThemeMode} from '@/theme/ThemeProvider';
import '@/theme/market.css';

/**
 * 注册 MCP（§3.17 import/mcp；AC McpRegisterModal 移植）：
 * 表单填写 / JSON 粘贴双模式；transport 使用 uwork 内核口径 stdio/http（不引入 streamable_http/sse）。
 * 只登记命令、URL、参数与密钥键名——粘贴 JSON 里出现的密钥值一律丢弃，平台不收集、不存储、不回显凭证值。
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

interface FormValues {
  display_name?: string;
  command?: string;
  args?: string;
  env_keys?: string;
  url?: string;
  header_keys?: string;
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
  const [busy, setBusy] = useState(false);

  const reset = () => {
    form.resetFields();
    setInputMode('form');
    setTransport('stdio');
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
      env_keys?: string[];
      url?: string;
      header_keys?: string[];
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
      message.success('MCP 连接器草稿已创建（只登记键名；密钥值走客户端钥匙串）');
      closeAndReset();
    } catch (cause) {
      const failure = formatApiError(cause, '注册失败，请重试');
      message.error(`${failure.detail}${failure.code ? `（${failure.code}）` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  const submitForm = async (values: FormValues) => {
    const displayName = values.display_name?.trim();
    if (!displayName) {
      return;
    }
    await submitDeclaration(
      {
        transport,
        display_name: displayName,
        ...(transport === 'stdio'
          ? {
              command: values.command?.trim(),
              args: splitKeys(values.args),
              env_keys: splitKeys(values.env_keys),
            }
          : {
              url: values.url?.trim(),
              header_keys: splitKeys(values.header_keys),
            }),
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
    await submitDeclaration(
      {
        transport: parsed.transport,
        display_name: displayName,
        ...(parsed.transport === 'stdio'
          ? {command: parsed.command, args: parsed.args, env_keys: parsed.envKeys}
          : {url: parsed.url, header_keys: parsed.headerKeys}),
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
      setTransport(parsed.transport);
      form.setFieldsValue({
        command: parsed.command,
        args: parsed.args.join(' '),
        env_keys: parsed.envKeys.join(', '),
        url: parsed.url,
        header_keys: parsed.headerKeys.join(', '),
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
                  if (!busy) setTransport(value as 'stdio' | 'http');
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
                  name="env_keys"
                  label="环境变量键名（逗号分隔；只登记键名，值走客户端钥匙串）"
                  style={{marginBottom: 0}}>
                  <Input placeholder="API_KEY, OTHER_KEY" />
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
                <Form.Item
                  name="header_keys"
                  label="请求头键名（逗号分隔；只登记键名，值走客户端钥匙串）"
                  style={{marginBottom: 0}}>
                  <Input placeholder="AUTH_TOKEN" />
                </Form.Item>
              </>
            )}
          </section>
        )}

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