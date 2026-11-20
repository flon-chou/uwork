import { Alert, Button, Card, Form, Input } from "antd";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { authStore } from "../authStore";
import { authApi, detailOf } from "../api";

const EMAIL_PATTERN = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** 注册页（US-CLI-01：非法邮箱即时报错不发请求；验证码 60s 倒计时；强度即时提示）。 */
export function Register() {
  const navigate = useNavigate();
  const [form] = Form.useForm<{ email: string; code: string; password: string }>();
  const [countdown, setCountdown] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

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
      authStore.set({
        accountId: String(result.body.account_id ?? ""),
        email: values.email,
      });
      navigate("/home");
      return;
    }
    setError(detailOf(result));
  };

  return (
    <Center>
      <Card title="注册 UWork 账号" style={{ width: 360 }}>
        <Form layout="vertical" form={form} onFinish={onFinish}>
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
      </Card>
    </Center>
  );
}

function Center({ children }: { children: React.ReactNode }) {
  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      {children}
    </div>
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
