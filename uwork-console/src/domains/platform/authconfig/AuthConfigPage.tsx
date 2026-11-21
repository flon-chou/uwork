// 登录与注册配置页（US-PLT-11）：九项配置、版本号与最近变更操作人、影响预览、二次确认；
// 常量项（邮箱密码登录/邮箱注册）界面禁用（服务端同为强制——AUTH_CONSTANT_REQUIRED）。

import {useQuery, useQueryClient} from '@tanstack/react-query';
import {Alert, App, Button, Card, Form, Input, Select, Space, Switch, Tag} from 'antd';
import {useState} from 'react';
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
    <Card>
      <Alert
        type="info"
        showIcon
        style={{marginBottom: 16}}
        title={`当前版本 v${config.data?.version ?? 0}；最近变更操作人：${config.data?.updated_by ?? 'system'}。常量项（邮箱/密码登录、邮箱注册）不可关闭——服务端同口径强制。`}
      />
      {config.data && (
        <Form
          layout="vertical"
          onFinish={preview}
          initialValues={normalize(config.data)}
          key={config.data.version}>
          <Space direction="vertical" size={4}>
            <Form.Item name={['login_methods', 'email_password']} label="邮箱+密码登录（常量，恒开）" valuePropName="checked">
              <Switch disabled />
            </Form.Item>
            <Form.Item name={['login_methods', 'phone_password']} label="手机号+密码登录" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name={['login_methods', 'wechat']} label="微信登录" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item name={['registration', 'email']} label="邮箱注册（常量，恒开）" valuePropName="checked">
              <Switch disabled />
            </Form.Item>
            <Form.Item name={['registration', 'open_registration']} label="开放注册总开关" valuePropName="checked">
              <Switch />
            </Form.Item>
            <Form.Item
              name={['registration', 'email_domain_allowlist']}
              label="邮箱域名白名单（空＝不限）"
              normalize={value =>
                typeof value === 'string'
                  ? value.split(',').map(s => s.trim()).filter(Boolean)
                  : value
              }>
              <Select
                mode="tags"
                tokenSeparators={[',']}
                open={false}
                placeholder="输入后回车（如 example.com、gov.cn）"
              />
            </Form.Item>
            <Form.Item name={['registration', 'human_verification']} label="人机验证">
              <Select
                style={{width: 200}}
                options={[
                  {value: 'off', label: '关闭'},
                  {value: 'turnstile', label: 'Turnstile'},
                ]}
              />
            </Form.Item>
            <Form.Item name={['login_page', 'default_method']} label="登录页默认方式">
              <Select
                style={{width: 240}}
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
              }>
              <Select
                mode="tags"
                tokenSeparators={[',']}
                open={false}
                placeholder="输入后回车（如 email_password、wechat）"
              />
            </Form.Item>
          </Space>
          <Space>
            <Button type="primary" htmlType="submit">
              影响预览并发布（二次确认）
            </Button>
            <span>
              同时强制下线受影响会话：
              <Switch style={{marginLeft: 8}} checked={forceLogout} onChange={setForceLogout} />
              <Tag style={{marginLeft: 8}}>默认不强制（会话保留至自然过期）</Tag>
            </span>
          </Space>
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
    </Card>
    </>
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