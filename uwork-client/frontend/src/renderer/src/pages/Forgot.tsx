import { Alert, Button, Form, Input, Skeleton, Typography } from "antd";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { useNavigate } from "react-router";
import { authApi, detailOf } from "../api";
import { AuthLayout } from "../components/AuthLayout";

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** 找回密码（US-CLI-03：统一文案防枚举；一次性令牌 30 分钟；重置后旧会话全失效）。 */
export function Forgot() {
  const navigate = useNavigate();
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resetError, setResetError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const { data: lastAccount, isLoading: lastAccountLoading } = useQuery({
    queryKey: ["last-account"], staleTime: Infinity, queryFn: () => authApi().getLastAccount(),
  });

  if (lastAccountLoading) {
    return <AuthLayout title="找回密码"><Skeleton active /></AuthLayout>;
  }

  const requestReset = async (values: { email: string }) => {
    setSubmitting(true);
    setError(null);
    await authApi().reset(values.email);
    setSubmitting(false);
    // 统一文案防枚举：无论邮箱是否存在，展示同一提示（US-CLI-03）
    setRequested(true);
  };

  const confirmReset = async (values: { token: string; new_password: string }) => {
    setSubmitting(true);
    setResetError(null);
    const result = await authApi().resetConfirm({
      token: values.token,
      new_password: values.new_password,
    });
    setSubmitting(false);
    if (result.status === 200) {
      navigate("/login");
      return;
    }
    setResetError(detailOf(result));
  };

  return (
    <AuthLayout title="找回密码" subtitle="通过注册邮箱收取一次性重置令牌。">
      <Form layout="vertical" onFinish={requestReset} initialValues={{ email: lastAccount?.email ?? "" }}>
          <Form.Item
            label="注册邮箱"
            name="email"
            rules={[
              { required: true, message: "请输入邮箱" },
              { pattern: EMAIL_PATTERN, message: "邮箱格式不正确" },
            ]}
          >
            <Input placeholder="you@example.com" />
          </Form.Item>
          <Button type="primary" htmlType="submit" block loading={submitting}>
            发送重置邮件
          </Button>
        </Form>
        {requested && (
          <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>
            若该邮箱已注册，将收到一封包含一次性重置令牌的邮件（30 分钟内有效）。
          </Typography.Paragraph>
        )}
        {requested && (
          <Form layout="vertical" onFinish={confirmReset} style={{ marginTop: 16 }}>
            <Form.Item label="邮件中的重置令牌" name="token" rules={[{ required: true, message: "请输入重置令牌" }]}>
              <Input.TextArea placeholder="粘贴邮件中的令牌" autoSize />
            </Form.Item>
            <Form.Item
              label="新密码"
              name="new_password"
              rules={[
                { required: true, message: "请设置新密码" },
                {
                  validator: (_rule, value: string) => {
                    if (!value) return Promise.resolve();
                    const problems = passwordStrength(value);
                    return problems.length === 0
                      ? Promise.resolve()
                      : Promise.reject(new Error(problems.join("；")));
                  },
                },
              ]}
            >
              <Input.Password placeholder="至少 10 个字符" autoComplete="new-password" />
            </Form.Item>
            {resetError && (
              <Form.Item>
                <Alert type="error" showIcon message={resetError} />
              </Form.Item>
            )}
            <Button type="primary" htmlType="submit" block loading={submitting}>
              设置新密码
            </Button>
          </Form>
        )}
        <Button type="link" size="small" block onClick={() => navigate("/login")}>
          返回登录
        </Button>
    </AuthLayout>
  );
}

function passwordStrength(value: string): string[] {
  const problems: string[] = [];
  if (value.length < 10) problems.push("至少 10 个字符");
  if (/^[0-9]+$/.test(value)) problems.push("不能是纯数字");
  if (/^[a-zA-Z]+$/.test(value)) problems.push("不能是纯字母");
  return problems;
}
