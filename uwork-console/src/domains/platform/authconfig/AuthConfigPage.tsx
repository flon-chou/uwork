// 登录与注册配置页（US-PLT-11）：九项配置、版本号与最近变更操作人、影响预览、二次确认；
// 常量项（邮箱密码登录/邮箱注册）界面禁用（服务端同为强制——AUTH_CONSTANT_REQUIRED）。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {
  Alert,
  App,
  Button,
  Divider,
  Flex,
  Form,
  Select,
  Switch,
  Tag,
  Typography,
  theme,
} from 'antd';
import {useId, useState, type ReactNode} from 'react';
import {ApiRequestError, request} from '@/api/http';
import ConfirmChange from '@/components/ConfirmChange';
import PageHeader from '@/components/PageHeader';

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

export default function AuthConfigPage() {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const {token} = theme.useToken();
  const queryClient = useQueryClient();
  const config = useQuery({
    queryKey: ['auth-config'],
    queryFn: () => request<AuthConfigBody>('/api/v1/admin/auth-config'),
  });
  const [impact, setImpact] = useState<ImpactPreview | null>(null);
  const [pending, setPending] = useState(false);
  const [pendingBody, setPendingBody] = useState<AuthConfigBody | null>(null);
  const [forceLogout, setForceLogout] = useState(false);

  const preview = async (body: AuthConfigBody) => {
    try {
      const result = await request<ImpactPreview>('/api/v1/admin/auth-config/impact-preview', {
        method: 'POST',
        body,
      });
      setImpact(result);
      setPendingBody(body);
      setPending(true);
    } catch (e) {
      message.error(e instanceof ApiRequestError ? e.problem.detail ?? '预览失败' : '预览失败');
    }
  };

  const save = async () => {
    if (!pendingBody) {
      return;
    }
    await request('/api/v1/admin/auth-config', {
      method: 'PUT',
      body: {...pendingBody, force_logout_affected: forceLogout},
    });
    message.success('配置已发布（公开接口 ≤60s 生效）');
    setPending(false);
    setImpact(null);
    queryClient.invalidateQueries({queryKey: ['auth-config']});
  };

  return (
    <>
      <PageHeader
        title="登录注册配置"
        description="登录方式与注册规则（服务端为准；保存前先影响预览并二次确认）"
      />
      <ConfigSection
        title="状态摘要"
        description="配置版本与最近变更操作人；常量项由服务端强制。">
        <Alert
          type="info"
          showIcon
          title={`当前版本 v${config.data?.version ?? 0}；最近变更操作人：${config.data?.updated_by ?? 'system'}。常量项（邮箱/密码登录、邮箱注册）不可关闭——服务端同口径强制。`}
        />
      </ConfigSection>
      {config.data && (
        <Form
          layout="vertical"
          onFinish={preview}
          initialValues={normalize(config.data)}
          key={config.data.version}>
          <ConfigSection
            title="登录方式"
            description="邮箱密码登录为服务端强制项；其余方式按实际启用情况配置。">
            <Flex vertical gap={token.marginLG}>
              <Form.Item
                name={['login_methods', 'email_password']}
                label="邮箱+密码登录（常量，恒开）"
                valuePropName="checked"
                style={{marginBottom: 0}}>
                <Switch disabled />
              </Form.Item>
              <Form.Item
                name={['login_methods', 'phone_password']}
                label="手机号+密码登录"
                valuePropName="checked"
                style={{marginBottom: 0}}>
                <Switch />
              </Form.Item>
              <Form.Item
                name={['login_methods', 'wechat']}
                label="微信登录"
                valuePropName="checked"
                style={{marginBottom: 0}}>
                <Switch />
              </Form.Item>
            </Flex>
          </ConfigSection>

          <ConfigSection
            title="注册规则"
            description="控制开放注册、域名范围与人机验证；邮箱注册为服务端强制项。">
            <Flex vertical gap={token.marginLG}>
              <Form.Item
                name={['registration', 'email']}
                label="邮箱注册（常量，恒开）"
                valuePropName="checked"
                style={{marginBottom: 0}}>
                <Switch disabled />
              </Form.Item>
              <Form.Item
                name={['registration', 'open_registration']}
                label="开放注册总开关"
                valuePropName="checked"
                style={{marginBottom: 0}}>
                <Switch />
              </Form.Item>
              <Form.Item
                name={['registration', 'email_domain_allowlist']}
                label="邮箱域名白名单（空＝不限）"
                normalize={value =>
                  typeof value === 'string'
                    ? value.split(',').map(s => s.trim()).filter(Boolean)
                    : value
                }
                style={{marginBottom: 0}}>
                <Select
                  mode="tags"
                  tokenSeparators={[',']}
                  open={false}
                  placeholder="输入后回车（如 example.com、gov.cn）"
                />
              </Form.Item>
              <Form.Item
                name={['registration', 'human_verification']}
                label="人机验证"
                style={{marginBottom: 0}}>
                <Select
                  style={{width: '100%', maxWidth: 200}}
                  options={[
                    {value: 'off', label: '关闭'},
                    {value: 'turnstile', label: 'Turnstile'},
                  ]}
                />
              </Form.Item>
            </Flex>
          </ConfigSection>

          <ConfigSection
            title="登录页"
            description="设置默认登录方式与展示顺序；发布前统一进行影响预览。"
            divider={false}>
            <Flex vertical gap={token.marginLG}>
              <Form.Item
                name={['login_page', 'default_method']}
                label="登录页默认方式"
                style={{marginBottom: 0}}>
                <Select
                  style={{width: '100%', maxWidth: 240}}
                  options={[
                    {value: 'email_password', label: '邮箱+密码'},
                    {value: 'phone_password', label: '手机号+密码'},
                    {value: 'wechat', label: '微信'},
                  ]}
                />
              </Form.Item>
              <Form.Item
                name={['login_page', 'method_order']}
                label="展示顺序"
                normalize={value =>
                  typeof value === 'string'
                    ? value.split(',').map(s => s.trim()).filter(Boolean)
                    : value
                }
                style={{marginBottom: 0}}>
                <Select
                  mode="tags"
                  tokenSeparators={[',']}
                  open={false}
                  placeholder="输入后回车（如 email_password、wechat）"
                />
              </Form.Item>
              <Flex align="center" gap={token.margin} wrap="wrap">
                <Button type="primary" htmlType="submit">
                  影响预览并发布（二次确认）
                </Button>
                <Flex align="center" gap={token.marginXS} wrap="wrap">
                  <Typography.Text>同时强制下线受影响会话：</Typography.Text>
                  <Switch
                    aria-label="同时强制下线受影响会话"
                    checked={forceLogout}
                    onChange={setForceLogout}
                  />
                  <Tag>默认不强制（会话保留至自然过期）</Tag>
                </Flex>
              </Flex>
            </Flex>
          </ConfigSection>
        </Form>
      )}
      <ConfirmChange
        open={pending}
        title="发布登录配置"
        diffRows={impact ? Object.entries(impact).map(([key, value]) => ({
          field: key,
          before: undefined,
          after: value.description,
        })) : []}
        impact={impact ? Object.values(impact).map(item => `${item.description}：${item.accounts} 个账号`) : []}
        onConfirm={save}
        onCancel={() => setPending(false)}
      />
    </>
  );
}

function ConfigSection({
  title,
  description,
  children,
  divider = true,
}: {
  title: string;
  description?: string;
  children: ReactNode;
  divider?: boolean;
}) {
  const {token} = theme.useToken();
  const titleId = useId();
  return (
    <section aria-labelledby={titleId}>
      <Typography.Title
        id={titleId}
        level={2}
        style={{
          fontSize: token.fontSizeLG,
          lineHeight: 1.4,
          marginTop: 0,
          marginBottom: token.marginXS,
        }}>
        {title}
      </Typography.Title>
      {description && <Typography.Text type="secondary">{description}</Typography.Text>}
      <div style={{marginTop: token.marginLG}}>{children}</div>
      {divider && <Divider style={{margin: `${token.marginLG} 0`}} />}
    </section>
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