// 管理端登录（US-PLT-01 console 半边）：邮箱密码登录＋operator 资格服务端校验。

import {Alert, App, Button, Card, Flex, Form, Input, Typography, theme} from 'antd';
import {useState} from 'react';
import {ApiRequestError} from '@/api/http';
import {login} from '@/api/session';

interface LoginFormData {
  email: string;
  password: string;
}

export default function Login({onSuccess}: {onSuccess: () => void}) {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (data: LoginFormData) => {
    setSubmitting(true);
    setError(null);
    try {
      await login(data.email, data.password);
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
    <div style={{display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: '100vh'}}>
      <Card style={{width: 380}}>
        <Flex vertical gap={token.margin} align="center" style={{marginBottom: token.marginLG}}>
          <span
            style={{
              width: 40,
              height: 40,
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
          <Typography.Title level={4} style={{margin: 0}}>
            UWork 控制台
          </Typography.Title>
          <Typography.Text type="secondary">平台运营与企业管理工作台</Typography.Text>
        </Flex>
        {error && <Alert type="error" showIcon title={error} style={{marginBottom: 16}} />}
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
