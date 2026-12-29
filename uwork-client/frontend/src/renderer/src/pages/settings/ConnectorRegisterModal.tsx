/**
 * 连接器手动 MCP 注册弹窗（§3.12.1 界面创建；§3.18 custom form）：
 * 表单填写 / JSON 粘贴双模式；transport 使用内核口径 stdio/http。
 * 只登记展示名、命令/参数或 URL 与凭证键名（stdio 环境变量 / http 请求头；key_ref 末段）；
 * 凭证值不收集、不落盘（授权时经我的能力页写入系统安全存储，永不回显）。
 * JSON 粘贴中的 env/headers 值一律丢弃，只登记键名；http 认证方式由内核按
 * Authorization 请求头键名推导（bearer 运行时自动补 Bearer 前缀）。
 */

import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { App, Button, Flex, Form, Input, Modal, Segmented, Typography, theme } from "antd";
import { useState } from "react";
import { registerConnector, type ConnectorRegisterInput } from "../../queries/capabilities";

const CREDENTIAL_KEY_PATTERN = /^[A-Z][A-Z0-9_]{0,63}$/;
const CREDENTIAL_KEY_MESSAGE = "凭证键须匹配 ^[A-Z][A-Z0-9_]{0,63}$";
/** 请求头名约束（RFC 7230 token；与主进程/内核提取面同锚）。 */
const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/;

/** JSON 粘贴解析结果（归一到内核 stdio/http 口径；env/headers 值不保留）。 */
export interface ParsedConnectorJson {
  mcp_type: "stdio" | "http";
  command?: string;
  args: string[];
  url?: string;
  env_keys: string[];
  header_keys: string[];
  /** mcpServers 包裹格式的 server 键名（展示名留空时回填）。 */
  display_name?: string;
  warnings: string[];
}

function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

/**
 * 解析粘贴的 MCP 连接定义：
 * - 标准 mcp.json 包裹 {"mcpServers":{"名称":{…}}}（取第一个 server，键名回填展示名）；
 * - stdio 结构 {"command":…,"args":[…],"env":{…}}；
 * - 远端结构 {"url":…,"headers":{…}}（归一为 http）。
 * env/headers 只取键名集合，值丢弃；解析失败抛 Error。
 */
export function parseConnectorJson(text: string): ParsedConnectorJson {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`不是合法 JSON：${error instanceof Error ? error.message : String(error)}`);
  }
  let raw = requireObject(parsed, "JSON 顶层");
  let displayName: string | undefined;
  if (raw.mcpServers !== undefined) {
    const servers = requireObject(raw.mcpServers, "mcpServers");
    const entries = Object.entries(servers);
    if (entries.length === 0) {
      throw new Error("mcpServers 为空，至少需要一个 server 定义");
    }
    const [name, server] = entries[0];
    raw = requireObject(server, `mcpServers.${name}`);
    displayName = name;
  }
  const hasUrl = typeof raw.url === "string" && raw.url.trim() !== "";
  const hasCommand = typeof raw.command === "string" && raw.command.trim() !== "";
  const warnings: string[] = [];
  if (hasUrl) {
    if (hasCommand) {
      warnings.push("同时包含 url 与 command，已按 http（url）优先解析，command 被忽略");
    }
    const headerKeys = raw.headers === undefined
      ? []
      : Object.keys(requireObject(raw.headers, "headers"));
    const url = String(raw.url).trim();
    try {
      const target = new URL(url);
      if (target.protocol !== "http:" && target.protocol !== "https:") {
        throw new Error("protocol");
      }
    } catch {
      throw new Error("url 须为合法 http/https 地址");
    }
    return {
      mcp_type: "http",
      url,
      args: [],
      env_keys: [],
      header_keys: headerKeys,
      ...(displayName !== undefined ? { display_name: displayName } : {}),
      warnings,
    };
  }
  if (hasCommand) {
    let args: string[] = [];
    if (raw.args !== undefined) {
      if (!Array.isArray(raw.args) || raw.args.some((arg) => typeof arg !== "string")) {
        throw new Error("args 必须是字符串数组");
      }
      args = (raw.args as string[]).map((arg) => String(arg));
    }
    const envKeys = raw.env === undefined ? [] : Object.keys(requireObject(raw.env, "env"));
    return {
      mcp_type: "stdio",
      command: String(raw.command).trim(),
      args,
      env_keys: envKeys,
      header_keys: [],
      ...(displayName !== undefined ? { display_name: displayName } : {}),
      warnings,
    };
  }
  throw new Error('需包含 command（stdio）或 url（http）字段，或使用 {"mcpServers":{…}} 包裹格式');
}

function normalizeEnvKeys(keys: string[]): string[] | string {
  const cleaned = keys.map((key) => key.trim()).filter((key) => key !== "");
  const seen = new Set<string>();
  for (const key of cleaned) {
    if (!CREDENTIAL_KEY_PATTERN.test(key)) return `${CREDENTIAL_KEY_MESSAGE}：${key}`;
    if (seen.has(key)) return `凭证键重复：${key}`;
    seen.add(key);
  }
  return cleaned;
}

function normalizeHeaderKeys(keys: string[]): string[] | string {
  const cleaned = keys.map((key) => key.trim()).filter((key) => key !== "");
  const seen = new Set<string>();
  for (const key of cleaned) {
    if (!HEADER_NAME_PATTERN.test(key)) return `请求头名非法：${key}`;
    const normalized = key.toLowerCase(); // 请求头名大小写不敏感，重复会静默覆盖
    if (seen.has(normalized)) return `请求头名重复：${key}`;
    seen.add(normalized);
  }
  return cleaned;
}

interface FormValues {
  display_name?: string;
  command?: string;
  args?: string;
  url?: string;
  env_keys?: string[];
  header_keys?: string[];
  jsonConfig?: string;
}

type InputMode = "form" | "json";
type Transport = "stdio" | "http";

export default function ConnectorRegisterModal({
  open,
  onClose,
  onRegistered,
}: {
  open: boolean;
  onClose: () => void;
  onRegistered: () => void;
}) {
  const { token } = theme.useToken();
  const { message } = App.useApp();
  const [form] = Form.useForm<FormValues>();
  const [inputMode, setInputMode] = useState<InputMode>("form");
  const [transport, setTransport] = useState<Transport>("stdio");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    form.resetFields();
    form.setFieldsValue({ env_keys: [], header_keys: [] });
    setInputMode("form");
    setTransport("stdio");
    setError(null);
  };

  const closeAndReset = () => {
    reset();
    onClose();
  };

  const submit = async (input: ConnectorRegisterInput) => {
    setBusy(true);
    setError(null);
    try {
      await registerConnector(input);
      message.success("已注册连接器");
      onRegistered();
      closeAndReset();
    } catch (reason) {
      setError(`注册失败：${reason instanceof Error && reason.message !== "" ? reason.message : "请稍后重试"}`);
    } finally {
      setBusy(false);
    }
  };

  const submitForm = async (values: FormValues) => {
    setError(null);
    const displayName = values.display_name?.trim() ?? "";
    if (transport === "stdio") {
      const keys = normalizeEnvKeys(values.env_keys ?? []);
      if (typeof keys === "string") {
        setError(keys);
        return;
      }
      const args = (values.args ?? "").split(/\s+/).map((item) => item.trim()).filter((item) => item !== "");
      await submit({
        display_name: displayName,
        mcp_type: "stdio",
        command: values.command?.trim() ?? "",
        ...(args.length > 0 ? { args } : {}),
        ...(keys.length > 0 ? { env_keys: keys } : {}),
      });
      return;
    }
    const headerKeys = normalizeHeaderKeys(values.header_keys ?? []);
    if (typeof headerKeys === "string") {
      setError(headerKeys);
      return;
    }
    await submit({
      display_name: displayName,
      mcp_type: "http",
      url: values.url?.trim() ?? "",
      ...(headerKeys.length > 0 ? { header_keys: headerKeys } : {}),
    });
  };

  const submitJson = async () => {
    setError(null);
    const text = String(form.getFieldValue("jsonConfig") ?? "");
    if (text.trim() === "") {
      setError("请输入 JSON 配置");
      return;
    }
    let parsed: ParsedConnectorJson;
    try {
      parsed = parseConnectorJson(text);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
      return;
    }
    parsed.warnings.forEach((warning) => message.warning(warning));
    const typedName = String(form.getFieldValue("display_name") ?? "").trim();
    const displayName = typedName !== "" ? typedName : (parsed.display_name?.trim() ?? "");
    if (displayName === "") {
      setError("请输入展示名称");
      return;
    }
    if ([...displayName].length > 100) {
      setError("展示名称须为 1~100 字符");
      return;
    }
    if (parsed.mcp_type === "stdio") {
      const keys = normalizeEnvKeys(parsed.env_keys);
      if (typeof keys === "string") {
        setError(keys);
        return;
      }
      await submit({
        display_name: displayName,
        mcp_type: "stdio",
        command: parsed.command ?? "",
        ...(parsed.args.length > 0 ? { args: parsed.args } : {}),
        ...(keys.length > 0 ? { env_keys: keys } : {}),
      });
      return;
    }
    const headerKeys = normalizeHeaderKeys(parsed.header_keys);
    if (typeof headerKeys === "string") {
      setError(headerKeys);
      return;
    }
    await submit({
      display_name: displayName,
      mcp_type: "http",
      url: parsed.url ?? "",
      ...(headerKeys.length > 0 ? { header_keys: headerKeys } : {}),
    });
  };

  const switchToForm = () => {
    const text = String(form.getFieldValue("jsonConfig") ?? "");
    if (text.trim() === "") {
      setInputMode("form");
      return;
    }
    try {
      const parsed = parseConnectorJson(text);
      setTransport(parsed.mcp_type);
      const currentName = String(form.getFieldValue("display_name") ?? "").trim();
      form.setFieldsValue({
        ...(parsed.command !== undefined ? { command: parsed.command } : {}),
        ...(parsed.args.length > 0 ? { args: parsed.args.join(" ") } : {}),
        ...(parsed.url !== undefined ? { url: parsed.url } : {}),
        ...(currentName === "" && parsed.display_name !== undefined
          ? { display_name: parsed.display_name }
          : {}),
        env_keys: parsed.env_keys,
        header_keys: parsed.header_keys,
      });
      setInputMode("form");
    } catch (reason) {
      message.error(`JSON 解析失败，已保留表单原值：${reason instanceof Error ? reason.message : String(reason)}`);
    }
  };

  const handleModeChange = (mode: InputMode) => {
    if (mode === inputMode || busy) return;
    if (mode === "json") {
      setError(null);
      setInputMode("json");
    } else {
      switchToForm();
    }
  };

  const switchTransport = (next: Transport) => {
    if (busy || next === transport) return;
    setTransport(next);
    // 凭证键落点随 transport 变化：清空另一形态残留的键名
    form.setFieldsValue({ env_keys: [], header_keys: [] });
  };

  return (
    <Modal
      title="注册连接器"
      open={open}
      onCancel={closeAndReset}
      centered
      width={640}
      destroyOnHidden
      footer={(
        <Flex justify="end" gap={token.marginSM}>
          <Button key="cancel" onClick={closeAndReset} disabled={busy}>取消</Button>
          <Button
            key="submit"
            type="primary"
            loading={busy}
            onClick={() => {
              if (inputMode === "json") {
                void submitJson();
              } else {
                form.submit();
              }
            }}
          >
            注册连接器
          </Button>
        </Flex>
      )}
    >
      {error !== null && (
        <Typography.Paragraph type="danger" role="alert">{error}</Typography.Paragraph>
      )}
      <Form
        form={form}
        layout="vertical"
        onFinish={submitForm}
        disabled={busy}
        initialValues={{ env_keys: [], header_keys: [] }}
      >
        <section className="uw-form-section">
          <Typography.Text type="secondary">录入方式</Typography.Text>
          <div className="uw-form-section-body">
            <Segmented<InputMode>
              aria-label="录入方式"
              value={inputMode}
              onChange={handleModeChange}
              options={[
                { label: "表单填写", value: "form" },
                { label: "JSON 粘贴", value: "json" },
              ]}
            />
          </div>
        </section>

        <Form.Item
          name="display_name"
          label="展示名称"
          rules={[{ required: true, whitespace: true, message: "请输入展示名称" }]}
        >
          <Input aria-label="展示名称" placeholder="连接器显示名称" maxLength={100} />
        </Form.Item>

        {inputMode === "json" ? (
          <Form.Item
            name="jsonConfig"
            label="JSON 配置"
            extra="支持 mcpServers 包裹（取第一个 server，键名回填展示名）或单条连接定义；粘贴内容中的密钥值会被丢弃，只登记键名。"
          >
            <Input.TextArea
              aria-label="JSON 配置"
              rows={9}
              className="uw-mono-input"
              placeholder={'例如：\n{"mcpServers":{"名称":{"command":"npx","args":["-y","pkg"],"env":{"API_KEY":"…"}}}}\n{"url":"https://mcp.example.com/mcp","headers":{"Authorization":"Bearer …"}}'}
            />
          </Form.Item>
        ) : (
          <>
            <section className="uw-form-section">
              <Typography.Text type="secondary">传输形态</Typography.Text>
              <div className="uw-form-section-body">
                <Segmented<Transport>
                  aria-label="传输形态"
                  value={transport}
                  onChange={switchTransport}
                  options={[
                    { label: "stdio", value: "stdio" },
                    { label: "http", value: "http" },
                  ]}
                />
              </div>
            </section>
            {transport === "stdio" ? (
              <>
                <Form.Item
                  name="command"
                  label="启动命令"
                  rules={[{ required: true, whitespace: true, message: "请输入启动命令" }]}
                >
                  <Input aria-label="启动命令" placeholder="如 npx" />
                </Form.Item>
                <Form.Item name="args" label="参数">
                  <Input aria-label="参数" placeholder="空格分隔多个参数，如 -y @scope/pkg" />
                </Form.Item>
                <Form.Item
                  className="uw-form-item-flush"
                  label="环境变量凭证键（只登记键名，值在我的能力页授权时写入系统安全存储）"
                >
                  <Form.List name="env_keys">
                    {(fields, { add, remove }) => (
                      <Flex vertical gap={token.marginXS}>
                        {fields.map((field, index) => (
                          <Flex key={field.key} gap={token.marginXS} align="center">
                            <Form.Item
                              className="uw-form-item-grow"
                              name={field.name}
                              rules={[{
                                validator: (_, value?: string) => {
                                  const key = (value ?? "").trim();
                                  if (key !== "" && !CREDENTIAL_KEY_PATTERN.test(key)) {
                                    return Promise.reject(new Error(CREDENTIAL_KEY_MESSAGE));
                                  }
                                  return Promise.resolve();
                                },
                              }]}
                            >
                              <Input
                                aria-label={`环境变量凭证键 ${index + 1}`}
                                placeholder="环境变量键名（如 API_KEY）"
                              />
                            </Form.Item>
                            <Button
                              type="text"
                              size="small"
                              icon={<DeleteOutlined aria-hidden />}
                              aria-label={`删除凭证键 ${index + 1}`}
                              onClick={() => remove(field.name)}
                            />
                          </Flex>
                        ))}
                        <div>
                          <Button
                            type="text"
                            size="small"
                            icon={<PlusOutlined aria-hidden />}
                            onClick={() => add("")}
                          >
                            添加凭证键
                          </Button>
                        </div>
                      </Flex>
                    )}
                  </Form.List>
                </Form.Item>
              </>
            ) : (
              <>
                <Form.Item
                  name="url"
                  label="服务 URL"
                  rules={[
                    { required: true, whitespace: true, message: "请输入 http/https URL" },
                    {
                      validator: (_, value?: string) => {
                        const raw = (value ?? "").trim();
                        if (raw === "") return Promise.resolve();
                        try {
                          const parsed = new URL(raw);
                          if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
                            return Promise.reject(new Error("请输入 http/https URL"));
                          }
                          return Promise.resolve();
                        } catch {
                          return Promise.reject(new Error("请输入 http/https URL"));
                        }
                      },
                    },
                  ]}
                >
                  <Input aria-label="服务 URL" placeholder="https://mcp.example.com/mcp" />
                </Form.Item>
                <Form.Item
                  className="uw-form-item-flush"
                  label="请求头凭证键（只登记键名，值在我的能力页授权时写入系统安全存储）"
                  extra="Authorization 键名按 Bearer 认证注入（值自动补 Bearer 前缀）；其余键名按自定义请求头注入。"
                >
                  <Form.List name="header_keys">
                    {(fields, { add, remove }) => (
                      <Flex vertical gap={token.marginXS}>
                        {fields.map((field, index) => (
                          <Flex key={field.key} gap={token.marginXS} align="center">
                            <Form.Item
                              className="uw-form-item-grow"
                              name={field.name}
                              rules={[{
                                validator: (_, value?: string) => {
                                  const key = (value ?? "").trim();
                                  if (key !== "" && !HEADER_NAME_PATTERN.test(key)) {
                                    return Promise.reject(new Error(`请求头名非法：${key}`));
                                  }
                                  return Promise.resolve();
                                },
                              }]}
                            >
                              <Input
                                aria-label={`请求头凭证键 ${index + 1}`}
                                placeholder="请求头名（如 Authorization）"
                              />
                            </Form.Item>
                            <Button
                              type="text"
                              size="small"
                              icon={<DeleteOutlined aria-hidden />}
                              aria-label={`删除请求头凭证键 ${index + 1}`}
                              onClick={() => remove(field.name)}
                            />
                          </Flex>
                        ))}
                        <div>
                          <Button
                            type="text"
                            size="small"
                            icon={<PlusOutlined aria-hidden />}
                            onClick={() => add("")}
                          >
                            添加请求头凭证键
                          </Button>
                        </div>
                      </Flex>
                    )}
                  </Form.List>
                </Form.Item>
              </>
            )}
          </>
        )}
      </Form>
    </Modal>
  );
}
