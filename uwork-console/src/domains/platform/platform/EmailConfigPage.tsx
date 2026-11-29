// 邮件服务配置页（US-PLT-19）：预设与 V4 非密钥配置预填，凭证永不回显，连接诊断与测试发送分离。

import SectionTitle from '@/components/SectionTitle';
import {CONTROLS} from '@/theme/controls';
import {
  Alert,
  App,
  Button,
  Card,
  Checkbox,
  Col,
  Descriptions,
  Divider,
  Flex,
  Form,
  type FormInstance,
  Input,
  InputNumber,
  Row,
  Select,
  Space,
  Typography,
  theme,
} from 'antd';
import {useEffect, useMemo, useRef, useState} from 'react';
import {
  getEmailConfigSummary,
  listEmailPresets,
  saveEmailConfig,
  sendTestEmail,
  testEmailConnection,
  type EmailConfigBody,
  type EmailConfigSummary,
  type EmailConnection,
  type EmailPreset,
  type EmailProvider,
  type EmailSecurityMode,
  type MailTestResult,
  type MailTestStage,
} from '@/api/email';
import {ApiRequestError} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import MetricCard from '@/components/MetricCard';
import {SaveBar, SaveBarSpacer} from '@/domains/platform/settings/SaveBar';
import HelpDrawer from '@/components/HelpDrawer';

interface EmailConfigFormValues {
  provider: EmailProvider;
  host: string;
  port: number;
  security_mode: EmailSecurityMode;
  username: string;
  from_email: string;
  from_display?: string;
  credential?: string;
  accept_plaintext?: boolean;
}

interface DiagnosticFailure {
  detail: string;
  traceId?: string;
  stage?: string;
  retryable?: boolean;
}

interface SendResult extends DiagnosticFailure {
  ok: boolean;
}

const INITIAL_VALUES: Partial<EmailConfigFormValues> = {
  provider: 'custom',
  from_display: 'UWork',
};

const CONNECTION_FIELDS = [
  'provider',
  'host',
  'port',
  'security_mode',
  'username',
  'credential',
  'accept_plaintext',
] as const;
const CONNECTION_FIELD_NAMES: ReadonlySet<string> = new Set(CONNECTION_FIELDS);

const SECURITY_OPTIONS: Array<{value: EmailSecurityMode; label: string}> = [
  {value: 'ssl', label: 'SSL（隐式 TLS）'},
  {value: 'starttls', label: 'STARTTLS（升级 TLS）'},
  {value: 'none', label: 'none（明文传输）'},
];

const STAGE_LABELS: Record<MailTestStage, string> = {
  dns: 'DNS 解析',
  tcp: 'TCP 连接',
  tls: 'TLS 协商',
  auth: '认证',
  smtp: 'SMTP 会话',
  config: '配置校验',
};

const MISSING_FIELD_LABELS: Record<string, string> = {
  username: 'SMTP 用户名',
  connection: '连接参数',
};

export default function EmailConfigPage() {
  const {message} = App.useApp(); // 反馈走 hook 版，确保主题与上下文一致。
  const {token} = theme.useToken();
  const [form] = Form.useForm<EmailConfigFormValues>();
  const [testForm] = Form.useForm<{to: string}>();
  const [summary, setSummary] = useState<EmailConfigSummary | null>(null);
  const [presets, setPresets] = useState<EmailPreset[]>([]);
  const [loadedVersion, setLoadedVersion] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [summaryError, setSummaryError] = useState(false);
  const [presetError, setPresetError] = useState(false);
  const [pending, setPending] = useState<EmailConfigFormValues | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [connectionTesting, setConnectionTesting] = useState(false);
  const [connectionResult, setConnectionResult] = useState<MailTestResult | null>(null);
  const [connectionFailure, setConnectionFailure] = useState<DiagnosticFailure | null>(null);
  const [sending, setSending] = useState(false);
  const [sendResult, setSendResult] = useState<SendResult | null>(null);
  const [dirty, setDirty] = useState(false);
  const loadedValues = useRef<Partial<EmailConfigFormValues>>({...INITIAL_VALUES});

  const selectedProvider = Form.useWatch('provider', form) as EmailProvider | undefined;
  const selectedSecurityMode = Form.useWatch('security_mode', form) as EmailSecurityMode | undefined;
  const plaintextSelected = selectedProvider === 'custom' && selectedSecurityMode === 'none';

  useEffect(() => {
    let active = true;
    setLoading(true);
    void Promise.allSettled([listEmailPresets(), getEmailConfigSummary()]).then(
      ([presetResult, summaryResult]) => {
        if (!active) {
          return;
        }
        if (presetResult.status === 'fulfilled') {
          setPresets(presetResult.value);
          setPresetError(false);
        } else {
          setPresetError(true);
        }
        if (summaryResult.status === 'fulfilled') {
          const result = summaryResult.value;
          setSummary(result);
          setLoadedVersion(result.version ?? null);
          loadedValues.current = applySummary(form, result);
          setDirty(false);
          setSummaryError(false);
        } else {
          setSummaryError(true);
        }
        setLoading(false);
      },
    );
    return () => {
      active = false;
    };
  }, [form]);

  const securityOptions = useMemo(
    () =>
      SECURITY_OPTIONS.map(option =>
        option.value === 'none' && selectedProvider !== 'custom'
          ? {...option, disabled: true}
          : option,
      ),
    [selectedProvider],
  );

  const applyPreset = (provider: EmailProvider) => {
    const preset = presets.find(item => item.provider === provider);
    form.setFieldsValue({
      host: preset?.host ?? undefined,
      port: preset?.port ?? undefined,
      security_mode: preset?.security_mode ?? undefined,
      accept_plaintext: false,
    });
    setConnectionResult(null);
    setConnectionFailure(null);
    setDirty(true);
  };

  const clearConnectionDiagnosis = (changed: Partial<EmailConfigFormValues>) => {
    setDirty(true);
    if (Object.keys(changed).some(field => CONNECTION_FIELD_NAMES.has(field))) {
      setConnectionResult(null);
      setConnectionFailure(null);
    }
  };

  const save = async () => {
    if (!pending) {
      return;
    }
    setSaving(true);
    try {
      const result = await saveEmailConfig(toConfigBody(pending, loadedVersion));
      setSummary(result);
      setLoadedVersion(result.version ?? null);
      loadedValues.current = applySummary(form, result);
      setDirty(false);
      setPending(null);
      setConnectionResult(null);
      setConnectionFailure(null);
      setSendResult(null);
      message.success('邮件配置已保存（后续邮件立即按新配置发送）');
    } catch (error) {
      // 保存错误在页面层脱敏后反馈；5xx 不信任问题体 detail，避免运行时原文进入界面。
      const fallback = '邮件配置保存失败，请检查填写内容后重试';
      const failure = toDiagnosticFailure(error, fallback);
      const detail =
        error instanceof ApiRequestError && error.problem.status >= 500 ? fallback : failure.detail;
      message.error(detail);
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    form.setFieldsValue(loadedValues.current);
    setDirty(false);
    setConnectionResult(null);
    setConnectionFailure(null);
    setSendResult(null);
  };

  const runConnectionTest = async () => {
    setConnectionTesting(true);
    setConnectionResult(null);
    setConnectionFailure(null);
    try {
      await form.validateFields([...CONNECTION_FIELDS]);
      const values = form.getFieldsValue([...CONNECTION_FIELDS]) as EmailConfigFormValues;
      if (!values.credential) {
        message.error('连接测试需重新填写凭证；留空沿用仅适用于保存配置');
        return;
      }
      const result = await testEmailConnection({
        connection: toConnection(values),
        credential: values.credential,
      });
      setConnectionResult(result);
    } catch (error) {
      // 字段校验错误已由 Form 就地展示；请求错误只呈现服务端脱敏摘要与 trace_id。
      if (error instanceof ApiRequestError) {
        setConnectionFailure(toDiagnosticFailure(error, '连接测试失败，请稍后重试'));
      } else if (!hasFieldErrors(error)) {
        setConnectionFailure({detail: '连接测试失败，请检查填写内容后重试'});
      }
    } finally {
      setConnectionTesting(false);
    }
  };

  const runSendTest = async ({to}: {to: string}) => {
    if (!summary?.configured) {
      message.warning('邮件配置尚未就绪，请补全并保存后再发送测试邮件');
      return;
    }
    setSending(true);
    setSendResult(null);
    try {
      const result = await sendTestEmail(to.trim());
      setSendResult({ok: result.ok, detail: result.detail});
    } catch (error) {
      setSendResult({
        ok: false,
        ...toDiagnosticFailure(error, '测试邮件发送失败，请稍后重试'),
      });
    } finally {
      setSending(false);
    }
  };

  const providerLabel = (provider?: EmailProvider) =>
    presets.find(item => item.provider === provider)?.label ?? provider ?? '—';
  const securityLabel = (mode?: EmailSecurityMode) =>
    SECURITY_OPTIONS.find(item => item.value === mode)?.label ?? mode ?? '—';
  const missingText = summary?.missing_fields?.length
    ? `缺少字段：${summary.missing_fields
        .map(field => `${field}（${MISSING_FIELD_LABELS[field] ?? field}）`)
        .join('、')}`
    : null;

  return (
    <>
      <Flex justify="flex-end" style={{marginBottom: token.marginXS}}>
        <Button onClick={() => setHelpOpen(true)}>帮助</Button>
      </Flex>
      <HelpDrawer open={helpOpen} onClose={() => setHelpOpen(false)} title="邮件服务帮助">
        前置条件：持有服务商 SMTP 凭证（主机、端口、安全模式、用户名与凭证）；密钥永不回显。
        操作顺序：①选择服务商预设（只回填主机、端口与安全模式）；②补全用户名与凭证；③保存；
        ④「连接测试」建立 SMTP 认证会话（不发送邮件）；⑤「发送测试邮件」验证收件链路。
        失败恢复：按分级诊断提示修正对应阶段（DNS/TCP/TLS/认证/发件人）后重试；凭证错误只需
        重新填写凭证字段。影响面：保存对后续邮件立即生效；测试邮件与服务商「已受理」不代表
        收件箱送达，送达以回执或 webhook 为准。
      </HelpDrawer>
      {loading && (
        <Alert
          type="info"
          showIcon
          title="正在读取邮件配置与服务商预设…"
          style={{marginBottom: token.marginLG}}
        />
      )}
      {presetError && (
        <Alert
          type="error"
          showIcon
          title="服务商预设读取失败"
          description="请刷新页面后重试；界面不会用本地猜测值替代后端预设。"
          style={{marginBottom: token.margin}}
        />
      )}
      {summaryError && (
        <Alert
          type="error"
          showIcon
          title="邮件配置摘要读取失败"
          description="保存与测试发送已停用，请刷新页面后重试。"
          style={{marginBottom: token.margin}}
        />
      )}
      {!loading && summary && !summary.configured && (
        <Alert
          type="warning"
          showIcon
          title={missingText ? '邮件配置不完整，测试发送已停用' : '邮件服务尚未配置'}
          description={
            <Flex vertical gap={token.marginXS}>
              {missingText && <Typography.Text>{missingText}</Typography.Text>}
              <Typography.Text>
                {summary.detail ?? '请选择服务商并补全配置，保存后再发送测试邮件。'}
              </Typography.Text>
            </Flex>
          }
          style={{marginBottom: token.marginLG}}
        />
      )}
      {/* 摘要指标骨架先渲染，避免 summary 返回后整组下移（O13）；凭证仅已配置/未配置，不回显明文 */}
      <Row gutter={[token.marginMD, token.marginMD]} style={{marginBottom: token.marginLG}}>
        <Col xs={24} sm={12} xl={6}>
          <MetricCard
            label="当前服务商"
            value={summary ? providerLabel(summary.connection?.provider) : '—'}
            loading={loading}
          />
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <MetricCard label="发件邮箱" value={summary?.from_email ?? '—'} loading={loading} />
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <MetricCard
            label="凭证状态"
            value={summary?.credential_configured ? '已配置' : '未配置'}
            loading={loading}
          />
        </Col>
        <Col xs={24} sm={12} xl={6}>
          <MetricCard
            label="最近变更"
            value={
              <Flex vertical>
                <span>{summary?.updated_by ?? '—'}</span>
                <Typography.Text type="secondary">{formatShortTime(summary?.updated_at)}</Typography.Text>
              </Flex>
            }
            loading={loading}
          />
        </Col>
      </Row>

      <Space
        orientation="vertical"
        size={token.marginLG}
        style={{display: 'flex', width: '100%', marginTop: token.marginLG}}>
        <Form<EmailConfigFormValues>
          aria-label="邮件服务配置"
          form={form}
          layout="vertical"
          initialValues={INITIAL_VALUES}
          disabled={loading || summaryError || saving}
          onValuesChange={clearConnectionDiagnosis}
          onFinish={values => setPending(values)}
          style={{width: '100%'}}>
          <Card
            title={
              <SectionTitle
                title="服务商与连接"
                description="选择服务商仅回填主机、端口与安全模式；用户名需按实际账号填写。"
              />
            }
            style={{width: '100%'}}>
            <Row gutter={[token.marginLG, token.marginSM]}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="provider"
                  label="服务商"
                  rules={[{required: true}]}
                  style={{maxWidth: CONTROLS.measure}}>
                  <Select
                    loading={loading}
                    disabled={presetError}
                    onChange={applyPreset}
                    options={presets.map(preset => ({
                      value: preset.provider,
                      label: preset.label,
                    }))}
                  />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="host"
                  label="SMTP 主机"
                  rules={[
                    {required: true, whitespace: true, message: '请输入 SMTP 主机'},
                    {
                      pattern: /^[A-Za-z0-9.-]+$/,
                      message: '主机只能是 DNS 主机名或 IPv4 地址，不能包含协议、端口或凭证',
                    },
                  ]}
                  style={{maxWidth: CONTROLS.measure}}>
                  <Input placeholder="smtp.example.com" autoComplete="off" />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="port"
                  label="端口"
                  dependencies={['security_mode']}
                  rules={[
                    {required: true, message: '请输入端口'},
                    {type: 'number', min: 1, max: 65535, message: '端口必须在 1-65535 之间'},
                  ]}
                  style={{maxWidth: CONTROLS.measure}}>
                  <InputNumber min={1} max={65535} precision={0} style={{width: '100%'}} />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="security_mode"
                  label="安全模式"
                  dependencies={['provider', 'port']}
                  rules={[{required: true, message: '请选择安全模式'}]}
                  style={{maxWidth: CONTROLS.measure}}>
                  <Select placeholder="请选择安全模式" options={securityOptions} />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="username"
                  label="SMTP 用户名"
                  rules={[
                    {required: true, whitespace: true, message: '请输入 SMTP 用户名'},
                    {
                      pattern: /^[^\u0000-\u001F\u007F]+$/,
                      message: 'SMTP 用户名不能包含控制字符',
                    },
                  ]}
                  style={{maxWidth: CONTROLS.measure}}>
                  <Input placeholder="name@example.com" autoComplete="off" />
                </Form.Item>
              </Col>
            </Row>
            {plaintextSelected && (
              <Alert
                type="warning"
                showIcon
                title="明文传输风险"
                description="none 会跳过 TLS 加密；保存与连接测试前均须显式确认。"
                style={{marginBottom: token.marginLG}}
              />
            )}
            {plaintextSelected && (
              <Form.Item
                name="accept_plaintext"
                valuePropName="checked"
                rules={[
                  {
                    validator: async (_rule, checked) => {
                      if (!checked) {
                        throw new Error('请确认了解明文传输风险');
                      }
                    },
                  },
                ]}
                style={{maxWidth: CONTROLS.measure}}>
                <Checkbox>我了解 none 会通过明文网络传输 SMTP 凭证</Checkbox>
              </Form.Item>
            )}
          </Card>

          <Card
            title={
              <SectionTitle
                title="发件身份"
                description="填写完整发件邮箱；不再用域名拼接固定发件地址。"
              />
            }
            style={{width: '100%'}}>
            <Row gutter={[token.marginLG, token.marginSM]}>
              <Col xs={24} md={12}>
                <Form.Item
                  name="from_email"
                  label="发件邮箱"
                  rules={[
                    {required: true, whitespace: true, message: '请输入完整发件邮箱（如 name@qq.com）'},
                    {type: 'email', max: 320, message: '请输入完整发件邮箱（如 name@qq.com）'},
                  ]}
                  style={{maxWidth: CONTROLS.measure}}>
                  <Input placeholder="name@qq.com" autoComplete="email" />
                </Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item
                  name="from_display"
                  label="发件人显示名"
                  style={{maxWidth: CONTROLS.measure}}>
                  <Input placeholder="UWork" />
                </Form.Item>
              </Col>
            </Row>
          </Card>

          <Card
            title={
              <SectionTitle
                title="凭证"
                description="密码或授权码只通过独立字段提交；摘要、预设、确认 diff 与诊断结果均不回显。"
              />
            }
            style={{width: '100%'}}>
            <Form.Item
              name="credential"
              label={summary?.credential_configured ? '凭证（留空则不变更）' : '凭证（密码/密钥）'}
              rules={
                summary?.credential_configured
                  ? []
                  : [{required: true, whitespace: true, message: '请输入凭证'}]
              }
              extra="连接测试必须重新填写凭证；保存时留空可沿用既有密文。"
              style={{maxWidth: CONTROLS.measure}}>
              <Input.Password
                autoComplete="new-password"
                placeholder={summary?.credential_configured ? '已配置——留空保持不变' : ''}
              />
            </Form.Item>
            <Typography.Text type="secondary">
              配置变更对后续邮件立即生效；在途重试按旧配置完成。
            </Typography.Text>
          </Card>
        </Form>

        <Card
          title={
            <SectionTitle
              title="诊断"
              description="连接测试只建立 SMTP 认证会话；测试邮件才实际发送，两者结果独立展示。"
            />
          }
          style={{width: '100%'}}>
          <Flex vertical gap={token.marginLG}>
            <Flex align="center" gap={token.margin} wrap="wrap">
              <Button
                onClick={runConnectionTest}
                loading={connectionTesting}
                disabled={loading || presetError}>
                测试连接
              </Button>
              <Typography.Text type="secondary">
                只建立 SMTP 认证会话，不发送邮件。
              </Typography.Text>
            </Flex>
            {connectionResult && (
              <>
                <Alert
                  type={connectionResult.ok ? 'success' : 'error'}
                  showIcon
                  title={connectionResult.ok ? '服务商已受理连接请求' : '连接测试未通过'}
                  description={connectionResult.detail}
                />
                <Descriptions
                  size="small"
                  column={2}
                  items={[
                    {
                      key: 'stage',
                      label: '阶段',
                      children: `${connectionResult.stage}（${STAGE_LABELS[connectionResult.stage] ?? connectionResult.stage}）`,
                    },
                    {
                      key: 'latency',
                      label: '耗时',
                      children: `${connectionResult.latency_ms} ms`,
                    },
                    {
                      key: 'trace',
                      label: 'trace_id',
                      children: <Typography.Text code>{connectionResult.trace_id}</Typography.Text>,
                    },
                    {
                      key: 'retryable',
                      label: '可重试',
                      children: connectionResult.retryable ? '是' : '否',
                    },
                  ]}
                />
              </>
            )}
            {connectionFailure && (
              <DiagnosticAlert
                type="error"
                title="连接测试失败"
                failure={connectionFailure}
              />
            )}

            <Divider titlePlacement="left" style={{margin: 0}}>
              测试邮件
            </Divider>
            <Form<{to: string}>
              aria-label="测试邮件"
              form={testForm}
              layout="vertical"
              onFinish={runSendTest}
              disabled={sending}>
              <Form.Item
                name="to"
                label="目标邮箱"
                rules={[{required: true, type: 'email', message: '请输入有效目标邮箱'}]}>
                <Input style={{maxWidth: CONTROLS.measure}} autoComplete="off" placeholder="ops@example.com" />
              </Form.Item>
              <Space orientation="vertical" size={token.marginXS}>
                <Button
                  htmlType="submit"
                  loading={sending}
                  disabled={!summary?.configured || sending}>
                  发送测试邮件
                </Button>
                <Typography.Text type="secondary">
                  {summary?.configured
                    ? '仅使用已保存配置；当前未保存修改不会影响测试邮件。成功只表示服务商已受理，不代表收件箱送达。'
                    : '配置尚未就绪；补全并保存后方可发送测试邮件。'}
                </Typography.Text>
              </Space>
            </Form>
            {sendResult && (
              <DiagnosticAlert
                type={sendResult.ok ? 'success' : 'error'}
                title={sendResult.ok ? '服务商已受理测试邮件' : '测试邮件发送失败'}
                failure={sendResult}
              />
            )}
          </Flex>
        </Card>
      </Space>

      <SaveBar
        dirty={dirty && !summaryError}
        saving={saving}
        onSave={() => form.submit()}
        onReset={reset}
      />
      <SaveBarSpacer />

      <ConfirmChange
        open={pending !== null}
        title="保存邮件配置"
        diffRows={
          pending
            ? [
                {
                  field: '服务商',
                  before: providerLabel(summary?.connection?.provider),
                  after: providerLabel(pending.provider),
                },
                {
                  field: 'SMTP 主机',
                  before: summary?.connection?.host,
                  after: pending.host,
                },
                {field: '端口', before: summary?.connection?.port, after: pending.port},
                {
                  field: '安全模式',
                  before: securityLabel(summary?.connection?.security_mode),
                  after: securityLabel(pending.security_mode),
                },
                {
                  field: 'SMTP 用户名',
                  before: summary?.connection?.username,
                  after: pending.username,
                },
                {field: '发件邮箱', before: summary?.from_email, after: pending.from_email},
                {
                  field: '发件人显示名',
                  before: summary?.from_display,
                  after: pending.from_display || 'UWork',
                },
                {
                  field: '凭证',
                  after: pending.credential ? '更新为新凭证（不回显）' : '不变',
                },
              ]
            : []
        }
        impact={[
          '配置变更对后续邮件立即生效（在途重试按旧配置完成）',
          '凭证信封加密落库，任何界面与日志不回显明文',
          ...(pending?.security_mode === 'none'
            ? ['当前为 none 明文模式，SMTP 凭证将通过网络明文传输']
            : []),
        ]}
        onConfirm={save}
        onCancel={() => setPending(null)}
      />
    </>
  );
}


function DiagnosticAlert({
  type,
  title,
  failure,
}: {
  type: 'error' | 'success';
  title: string;
  failure: DiagnosticFailure;
}) {
  const {token} = theme.useToken();
  return (
    <Alert
      type={type}
      showIcon
      title={title}
      description={
        <Flex vertical gap={token.marginXS}>
          <Typography.Text>{failure.detail}</Typography.Text>
          {failure.stage && (
            <Space size={token.marginXS}>
              <Typography.Text type="secondary">阶段</Typography.Text>
              <Typography.Text code>
                {`${failure.stage}（${STAGE_LABELS[failure.stage as MailTestStage] ?? failure.stage}）`}
              </Typography.Text>
            </Space>
          )}
          {failure.retryable !== undefined && (
            <Space size={token.marginXS}>
              <Typography.Text type="secondary">可重试</Typography.Text>
              <Typography.Text>{failure.retryable ? '是' : '否'}</Typography.Text>
            </Space>
          )}
          {failure.traceId && (
            <Space size={token.marginXS}>
              <Typography.Text type="secondary">trace_id</Typography.Text>
              <Typography.Text code>{failure.traceId}</Typography.Text>
            </Space>
          )}
        </Flex>
      }
    />
  );
}

function applySummary(
  form: FormInstance<EmailConfigFormValues>,
  result: EmailConfigSummary,
): Partial<EmailConfigFormValues> {
  const values: Partial<EmailConfigFormValues> = {
    provider: result.connection?.provider ?? 'custom',
    host: result.connection?.host,
    port: result.connection?.port,
    security_mode: result.connection?.security_mode,
    username: result.connection?.username,
    from_email: result.from_email,
    from_display: result.from_display ?? 'UWork',
    credential: undefined,
    accept_plaintext: false,
  };
  form.setFieldsValue(values);
  return values;
}

/** 本地短格式 YYYY-MM-DD HH:mm（O5：摘要时间不回显原始 ISO 串）。 */
function formatShortTime(value?: string | null): string {
  if (!value) {
    return '—';
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return value;
  }
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}` +
    ` ${pad(date.getHours())}:${pad(date.getMinutes())}`
  );
}

function toConnection(values: EmailConfigFormValues): EmailConnection {
  return {
    provider: values.provider,
    host: values.host.trim(),
    port: Number(values.port),
    security_mode: values.security_mode,
    username: values.username.trim(),
  };
}

function toConfigBody(
  values: EmailConfigFormValues,
  expectedVersion: number | null,
): EmailConfigBody {
  return {
    provider_type: 'smtp',
    expected_version: expectedVersion ?? undefined,
    connection: toConnection(values),
    from_email: values.from_email.trim(),
    from_display: values.from_display?.trim() || 'UWork',
    credential: values.credential || undefined,
  };
}

function toDiagnosticFailure(error: unknown, fallback: string): DiagnosticFailure {
  if (!(error instanceof ApiRequestError)) {
    return {detail: fallback};
  }
  const problem = error.problem;
  // 网络错误与未登记的 5xx 可能携带运行时原文；仅展示固定提示，避免异常栈或敏感片段进入界面。
  const canShowDetail = problem.status > 0 && (problem.status < 500 || problem.code === 'EMAIL_SEND_FAILED');
  return {
    detail: canShowDetail ? problem.detail ?? problem.title ?? fallback : fallback,
    traceId: problem.trace_id,
    stage: problem.stage,
    retryable: problem.retryable,
  };
}

function hasFieldErrors(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'errorFields' in error;
}
