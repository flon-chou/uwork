// 入口登录页（US-PLT-01 console 半边；console-ui.md §2/§7.2 双入口）：同一形态按入口域参数化——
// 企业入口 `/login`（公共登录方式，落企业域令牌）与运营入口 `/ops/login`（运营登录端点，仅邮箱密码，
// 落运营域令牌）。登录只验凭据，角色与会话域由服务端判定（非 operator 登运营入口 403 原样呈现）。

import {CONTROLS} from '@/theme/controls';
import {Alert, App, Button, Card, Flex, Form, Input, Typography, theme} from 'antd';
import {useState} from 'react';
import {ApiRequestError} from '@/api/http';
import {loginOps, loginUser} from '@/api/session';

interface LoginFormData {
  email: string;
  password: string;
}

/** 入口域：enterprise=企业入口，ops=运营入口。 */
export type LoginVariant = 'enterprise' | 'ops';

const VARIANTS = {
  enterprise: {
    title: 'UWork 企业管理',
    subtitle: '组织成员、额度、策略与套餐管理',
    login: loginUser,
  },
  ops: {
    title: 'UWork 平台运营',
    subtitle: '平台运营管理工作台（仅平台运营账号）',
    login: loginOps,
  },
} as const;

export default function Login({
  variant = 'enterprise',
  onSuccess,
}: {
  variant?: LoginVariant;
  onSuccess: () => void;
}) {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const profile = VARIANTS[variant];

  const submit = async (data: LoginFormData) => {
    setSubmitting(true);
    setError(null);
    try {
      await profile.login(data.email, data.password);
      message.success('登录成功');
      onSuccess();
    } catch (e) {
      if (e instanceof ApiRequestError) {
        setError(e.problem.detail || e.problem.title || `登录失败（HTTP ${e.problem.status}）`);
      } else {
        setError('登录失败，请重试');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const {token} = theme.useToken();
  return (
    // 登录画布随主题（O16）：深色下不再残留浅灰；语义 H1 提供页面主标题
    <div
      style={{
        display: 'flex',
        justifyContent: 'center',
        alignItems: 'center',
        minHeight: '100vh',
        background: token.colorBgLayout,
      }}>
      <Card style={{width: CONTROLS.loginCard}}>
        <Flex vertical gap={token.margin} align="center" style={{marginBottom: token.marginLG}}>
          <span
            style={{
              width: token.controlHeightLG,
              height: token.controlHeightLG,
              borderRadius: token.borderRadiusLG,
              background: token.colorPrimary,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: token.colorTextLightSolid,
              fontWeight: token.fontWeightStrong,
              fontSize: token.fontSizeLG,
            }}>
            U
          </span>
          <Typography.Title level={1} style={{margin: 0, fontSize: token.fontSizeXL}}>
            {profile.title}
          </Typography.Title>
          <Typography.Text type="secondary">{profile.subtitle}</Typography.Text>
        </Flex>
        {error && <Alert type="error" showIcon title={error} style={{marginBottom: token.margin}} />}
        <Form<LoginFormData> layout="vertical" onFinish={submit} disabled={submitting}>
          <Form.Item
            name="email"
            label="邮箱"
            rules={[
              {required: true, message: '请输入邮箱'},
              {type: 'email', message: '邮箱格式不正确'},
            ]}>
            <Input autoComplete="username" />
          </Form.Item>
          <Form.Item name="password" label="密码" rules={[{required: true, message: '请输入密码'}]}>
            <Input.Password autoComplete="current-password" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={submitting}>
            登录
          </Button>
        </Form>
      </Card>
    </div>
  );
}
