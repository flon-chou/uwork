// 登录与注册配置页（US-PLT-11）：九项配置、版本号与最近变更操作人、影响预览、二次确认；
// 常量项（邮箱密码登录/邮箱注册）界面禁用（服务端同为强制——AUTH_CONSTANT_REQUIRED）。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {
  Alert,
  App,
  Card,
  Col,
  Flex,
  Form,
  Row,
  Select,
  Space,
  Switch,
  Tag,
  Typography,
  theme,
} from 'antd';
import {useEffect, useState} from 'react';
import {ApiRequestError, request} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import MetricCard from '@/components/MetricCard';
import {SaveBar} from '@/domains/platform/settings/SaveBar';

interface AuthConfigBody {
  version: number;
  login_methods: {email_password: boolean; phone_password: boolean; wechat: boolean};
  registration: {
    email: boolean;
    open_registration: boolean;
    email_domain_allowlist: string[];
    human_verification: string;
  };
  login_page: {default_method: string; method_order: string[]};
  updated_by?: string;
}

interface ImpactPreview {
  [key: string]: {description: string; accounts: number};
}

const LOGIN_METHOD_FIELDS: Array<{
  key: [string, string];
  label: string;
  disabled?: boolean;
}> = [
  {key: ['login_methods', 'email_password'], label: '邮箱+密码登录（常量，恒开）', disabled: true},
  {key: ['login_methods', 'phone_password'], label: '手机号+密码登录'},
  {key: ['login_methods', 'wechat'], label: '微信登录'},
];

function useAuthConfigForm() {
  const {message} = App.useApp();
  const queryClient = useQueryClient();
  const [form] = Form.useForm<AuthConfigBody>();
  const config = useQuery({
    queryKey: ['auth-config'],
    queryFn: () => request<AuthConfigBody>('/api/v1/admin/auth-config'),
  });
  const [baseline, setBaseline] = useState<AuthConfigBody | null>(null);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [impact, setImpact] = useState<ImpactPreview | null>(null);
  const [pending, setPending] = useState(false);
  const [pendingBody, setPendingBody] = useState<AuthConfigBody | null>(null);
  const [forceLogout, setForceLogout] = useState(false);

  useEffect(() => {
    if (!config.data) {
      return;
    }
    const values = normalize(config.data);
    setBaseline(values);
    form.setFieldsValue(values);
    setDirty(false);
  }, [config.data, form]);

  const preview = async (body: AuthConfigBody) => {
    try {
      const result = await request<ImpactPreview>('/api/v1/admin/auth-config/impact-preview', {
        method: 'POST',
        body,
      });
      setImpact(result);
      setPendingBody(body);
      setPending(true);
    } catch (error) {
      message.error(error instanceof ApiRequestError ? error.problem.detail ?? '预览失败' : '预览失败');
    }
  };

  const save = async () => {
    if (!pendingBody) {
      return;
    }
    setSaving(true);
    try {
      await request('/api/v1/admin/auth-config', {
        method: 'PUT',
        body: {...pendingBody, force_logout_affected: forceLogout},
      });
      const values = normalize(pendingBody);
      setBaseline(values);
      form.setFieldsValue(values);
      setDirty(false);
      setPending(false);
      setImpact(null);
      setPendingBody(null);
      setForceLogout(false);
      message.success('配置已发布（公开接口 ≤60s 生效）');
      queryClient.invalidateQueries({queryKey: ['auth-config']});
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    if (baseline) {
      form.setFieldsValue(baseline);
    }
    setDirty(false);
    setPending(false);
    setImpact(null);
    setPendingBody(null);
    setForceLogout(false);
  };

  const cancelPreview = () => {
    setPending(false);
    setImpact(null);
    setPendingBody(null);
  };

  const methods = config.data?.login_methods;
  const summary = {
    enabledMethods: methods ? Object.values(methods).filter(Boolean).length : 0,
    totalMethods: 3,
    registrationOpen: config.data?.registration.open_registration ?? false,
    forceLogout,
    version: config.data?.version ?? 0,
    updatedBy: config.data?.updated_by,
  };

  return {
    form,
    baseline,
    summary,
    loading: config.isLoading,
    ready: Boolean(config.data),
    dirty,
    saving,
    save,
    reset,
    preview,
    cancelPreview,
    impact,
    pending,
    forceLogout,
    setForceLogout,
    markDirty: () => setDirty(true),
  };
}

export default function AuthConfigPage() {
  const {token} = theme.useToken();
  const {
    form,
    baseline,
    summary,
    loading,
    ready,
    dirty,
    saving,
    save,
    reset,
    preview,
    cancelPreview,
    impact,
    pending,
    forceLogout,
    setForceLogout,
    markDirty,
  } = useAuthConfigForm();

  return (
    <>
      <Form
        aria-label="登录与注册配置"
        form={form}
        layout="vertical"
        initialValues={baseline ?? undefined}
        onValuesChange={markDirty}
        onFinish={preview}
        disabled={saving}>
        <Row gutter={[token.marginMD, token.marginMD]}>
          <Col xs={24} sm={8}>
            <MetricCard
              label="已开启登录方式"
              value={summary.enabledMethods}
              suffix={`/ ${summary.totalMethods}`}
              loading={loading}
            />
          </Col>
          <Col xs={24} sm={8}>
            <MetricCard
              label="注册"
              value={summary.registrationOpen ? '开放' : '关闭'}
              loading={loading}
            />
          </Col>
          <Col xs={24} sm={8}>
            <MetricCard
              label="强制下线"
              value={summary.forceLogout ? '已配置' : '未启用'}
              loading={loading}
            />
          </Col>
        </Row>
        {ready && (
          <>
            <Alert
              type="info"
              showIcon
              title={`当前版本 v${summary.version}；最近变更操作人：${summary.updatedBy ?? 'system'}。常量项（邮箱/密码登录、邮箱注册）不可关闭。`}
              style={{marginTop: token.marginLG}}
            />
            <Space
              orientation="vertical"
              size={token.marginLG}
              style={{display: 'flex', width: '100%', marginTop: token.marginLG}}>
              <Card
                title={<SectionTitle title="登录方式" description="用户可用的登录方式；关闭后立即对未登录用户生效" />}
                style={{width: '100%'}}>
                <Row gutter={[token.marginLG, token.marginSM]}>
                  {LOGIN_METHOD_FIELDS.map(field => (
                    <Col xs={24} md={12} key={field.key[1]}>
                      <Form.Item
                        name={field.key}
                        label={field.label}
                        valuePropName="checked"
                        style={{marginBottom: 0, maxWidth: 480}}>
                        <Switch disabled={field.disabled} />
                      </Form.Item>
                    </Col>
                  ))}
                </Row>
              </Card>

              <Card
                title={<SectionTitle title="注册规则" description="谁可以注册、以何种方式加入" />}
                style={{width: '100%'}}>
                <Row gutter={[token.marginLG, token.marginSM]}>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name={['registration', 'email']}
                      label="邮箱注册（常量，恒开）"
                      valuePropName="checked"
                      style={{marginBottom: 0, maxWidth: 480}}>
                      <Switch disabled />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name={['registration', 'open_registration']}
                      label="开放注册总开关"
                      valuePropName="checked"
                      style={{marginBottom: 0, maxWidth: 480}}>
                      <Switch />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name={['registration', 'email_domain_allowlist']}
                      label="邮箱域名白名单（空＝不限）"
                      normalize={value =>
                        typeof value === 'string'
                          ? value.split(',').map(domain => domain.trim()).filter(Boolean)
                          : value
                      }
                      style={{marginBottom: 0, maxWidth: 480}}>
                      <Select
                        mode="tags"
                        tokenSeparators={[',']}
                        open={false}
                        placeholder="输入后回车（如 example.com、gov.cn）"
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name={['registration', 'human_verification']}
                      label="人机验证"
                      style={{marginBottom: 0, maxWidth: 480}}>
                      <Select
                        style={{width: '100%', maxWidth: 200}}
                        options={[
                          {value: 'off', label: '关闭'},
                          {value: 'turnstile', label: 'Turnstile'},
                        ]}
                      />
                    </Form.Item>
                  </Col>
                </Row>
              </Card>

              <Card
                title={<SectionTitle title="登录页" description="登录页展示与强制下线" />}
                style={{width: '100%'}}>
                <Row gutter={[token.marginLG, token.marginSM]}>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name={['login_page', 'default_method']}
                      label="登录页默认方式"
                      style={{marginBottom: 0, maxWidth: 480}}>
                      <Select
                        style={{width: '100%', maxWidth: 240}}
                        options={[
                          {value: 'email_password', label: '邮箱+密码'},
                          {value: 'phone_password', label: '手机号+密码'},
                          {value: 'wechat', label: '微信'},
                        ]}
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24} md={12}>
                    <Form.Item
                      name={['login_page', 'method_order']}
                      label="展示顺序"
                      normalize={value =>
                        typeof value === 'string'
                          ? value.split(',').map(method => method.trim()).filter(Boolean)
                          : value
                      }
                      style={{marginBottom: 0, maxWidth: 480}}>
                      <Select
                        mode="tags"
                        tokenSeparators={[',']}
                        open={false}
                        placeholder="输入后回车（如 email_password、wechat）"
                      />
                    </Form.Item>
                  </Col>
                  <Col xs={24}>
                    <Flex align="center" gap={token.margin} wrap="wrap">
                      <Typography.Text>同时强制下线受影响会话：</Typography.Text>
                      <Switch
                        aria-label="同时强制下线受影响会话"
                        checked={forceLogout}
                        onChange={setForceLogout}
                      />
                      <Tag>默认不强制（会话保留至自然过期）</Tag>
                    </Flex>
                  </Col>
                </Row>
              </Card>
            </Space>
            <SaveBar dirty={dirty} saving={saving} onSave={() => form.submit()} onReset={reset} />
          </>
        )}
      </Form>
      <ConfirmChange
        open={pending}
        title="发布登录配置"
        diffRows={
          impact
            ? Object.entries(impact).map(([key, value]) => ({
                field: key,
                before: undefined,
                after: value.description,
              }))
            : []
        }
        impact={
          impact
            ? Object.values(impact).map(item => `${item.description}：${item.accounts} 个账号`)
            : []
        }
        onConfirm={save}
        onCancel={cancelPreview}
      />
    </>
  );
}

function SectionTitle({title, description}: {title: string; description: string}) {
  const {token} = theme.useToken();
  return (
    <div>
      <Typography.Title
        level={3}
        style={{fontSize: token.fontSizeLG, lineHeight: 1.4, margin: 0}}>
        {title}
      </Typography.Title>
      <Typography.Text type="secondary" style={{fontSize: token.fontSizeSM}}>
        {description}
      </Typography.Text>
    </div>
  );
}

function normalize(data: AuthConfigBody): AuthConfigBody {
  return {
    ...data,
    registration: {
      ...data.registration,
      email_domain_allowlist: data.registration.email_domain_allowlist ?? [],
    },
    login_page: {
      ...data.login_page,
      method_order: data.login_page.method_order ?? [],
    },
  };
}
