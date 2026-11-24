import { Alert, Button, Form, Input, Skeleton } from "antd";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { authStore } from "../authStore";
import { authApi, detailOf } from "../api";
import { AuthLayout } from "../components/AuthLayout";

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** 注册页（US-CLI-01：非法邮箱即时报错不发请求；验证码 60s 倒计时；强度即时提示）。 */
export function Register() {
  const navigate = useNavigate();
  const [form] = Form.useForm<{ email: string; code: string; password: string }>();
  const [countdown, setCountdown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [memoryOnly, setMemoryOnly] = useState(false);
  const { data: lastAccount, isLoading: lastAccountLoading } = useQuery({
    queryKey: ["last-account"], staleTime: Infinity, queryFn: () => authApi().getLastAccount(),
  });

  useEffect(() => {
    if (countdown <= 0) return;
    const timer = setTimeout(() => setCountdown((n) => n - 1), 1000);
    return () => clearTimeout(timer);
  }, [countdown]);

  const requestCode = async () => {
    const email = form.getFieldValue("email") as string | undefined;
    if (!email || !EMAIL_PATTERN.test(email)) {
      form.validateFields(["email"]);
      return;
    }
    const result = await authApi().requestCode(email);
    if (result.status !== 200) {
      setError(detailOf(result));
      return;
    }
    setError(null);
    setCountdown(60);
  };

  const onFinish = async (values: { email: string; code: string; password: string }) => {
    setSubmitting(true);
    setError(null);
    const result = await authApi().register(values);
    setSubmitting(false);
    if (result.status === 200) {
      setMemoryOnly(result.body.session_persistence === "memory_only");
      authStore.set({
        accountId: String(result.body.account_id ?? ""),
        email: values.email,
      });
      authStore.setRestoreStatus("restored");
      navigate("/");
      return;
    }
    setError(detailOf(result));
  };

  if (lastAccountLoading) {
    return <AuthLayout title="注册 UWork 账号"><Skeleton active /></AuthLayout>;
  }

  return (
    <AuthLayout title="注册 UWork 账号" subtitle="邮箱验证后即可开始使用本地工作台。">
      <Form layout="vertical" form={form} onFinish={onFinish} initialValues={{ email: lastAccount?.email ?? "" }}>
        {memoryOnly && <Alert type="warning" showIcon title="仅本次登录有效" description="安全存储不可用，退出后需重新登录。" />}
          <Form.Item
            label="邮箱"
            name="email"
            rules={[
              { required: true, message: "请输入邮箱" },
              { pattern: EMAIL_PATTERN, message: "邮箱格式不正确" },
            ]}
            validateTrigger={["onChange", "onBlur"]}
          >
            <Input placeholder="you@example.com" autoComplete="email" />
          </Form.Item>
          <Form.Item
            label="验证码"
            name="code"
            rules={[
              { required: true, message: "请输入验证码" },
              { pattern: /^\d{6}$/, message: "验证码为 6 位数字" },
            ]}
          >
            <Input
              placeholder="6 位数字"
              maxLength={6}
              suffix={
                <Button size="small" type="link" disabled={countdown > 0} onClick={requestCode}>
                  {countdown > 0 ? `${countdown}s 后重发` : "获取验证码"}
                </Button>
              }
            />
          </Form.Item>
          <Form.Item
            label="设置密码"
            name="password"
            validateTrigger={["onChange", "onBlur"]}
            rules={[
              { required: true, message: "请设置密码" },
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
            <Input.Password
              placeholder="至少 10 个字符"
              autoComplete="new-password"
            />
          </Form.Item>
          {error && (
            <Form.Item>
              <Alert type="error" showIcon message={error} />
            </Form.Item>
          )}
          <Button type="primary" htmlType="submit" block loading={submitting}>
            注册并登录
          </Button>
          <Button type="link" size="small" block onClick={() => navigate("/login")}>
            已有账号，去登录
          </Button>
      </Form>
    </AuthLayout>
  );
}

/** 与服务端同规则（§7.5）：≥10 字符、禁纯数字/纯字母。弱口令表服务端校验为准。 */
function passwordStrength(value: string): string[] {
  const problems: string[] = [];
  if (value.length < 10) problems.push("至少 10 个字符");
  if (/^[0-9]+$/.test(value)) problems.push("不能是纯数字");
  if (/^[a-zA-Z]+$/.test(value)) problems.push("不能是纯字母");
  return problems;
}
