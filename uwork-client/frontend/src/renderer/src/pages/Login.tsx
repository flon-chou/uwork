import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Card, Form, Input, Tabs } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import { authStore } from "../authStore";
import { authApi, detailOf, type AuthConfig } from "../api";

const METHOD_LABELS: Record<string, string> = {
  email_password: "邮箱密码登录",
  phone_password: "手机号登录",
  wechat: "微信登录",
};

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

/** 登录页（US-CLI-02/05：按公开配置渲染，默认方式与顺序按 login_page，缓存 ≤60s）。 */
export function Login() {
  const navigate = useNavigate();
  const { data, isLoading, isError } = useQuery<AuthConfig>({
    queryKey: ["auth-config"],
    staleTime: 60_000,
    queryFn: async () => {
      const result = await authApi().getAuthConfig();
      if (result.status !== 200) throw new Error(detailOf(result));
      return result.body as unknown as AuthConfig;
    },
  });

  let body: React.ReactNode;
  if (isLoading) {
    body = <Card loading style={{ width: 360 }} />;
  } else if (isError || !data) {
    body = (
      <Card style={{ width: 360 }}>
        <Alert type="error" message="配置加载失败" description="网络异常，请稍后重试" />
      </Card>
    );
  } else {
    body = <ConfiguredLoginCard config={data} navigate={navigate} />;
  }
  return <Center>{body}</Center>;
}

function ConfiguredLoginCard({
  config,
  navigate,
}: {
  config: AuthConfig;
  navigate: ReturnType<typeof useNavigate>;
}) {
  const flags = config.login_methods as unknown as Record<string, boolean>;
  const order = config.login_page.method_order;
  const enabled = order.filter((m) => flags[m] === true);
  const disabled = order.filter((m) => flags[m] !== true);
  const items = enabled.map((method) => ({
    key: method,
    label: METHOD_LABELS[method] ?? method,
    children: method === "email_password" ? <EmailPasswordForm navigate={navigate} /> : null,
  }));
  return (
    <Card title="登录 UWork" style={{ width: 360 }}>
      {enabled.length === 0 ? (
        <Alert
          type="warning"
          message="当前没有可用的登录方式"
          description="请联系管理员确认平台登录配置"
        />
      ) : (
        <Tabs defaultActiveKey={config.login_page.default_method} items={items} />
      )}
      {disabled.map((method) => (
        <Alert
          key={method}
          style={{ marginTop: 8 }}
          type="info"
          showIcon
          message={`${METHOD_LABELS[method] ?? method}暂未开放`}
        />
      ))}
      <div style={{ marginTop: 16, display: "flex", justifyContent: "space-between" }}>
        <Button type="link" size="small" onClick={() => navigate("/register")}>
          注册新账号
        </Button>
        <Button type="link" size="small" onClick={() => navigate("/forgot")}>
          忘记密码
        </Button>
      </div>
    </Card>
  );
}

/** 错误文案直接展示后端 detail（服务端已做防枚举统一，前端不区分账号/密码错）。 */
function EmailPasswordForm({ navigate }: { navigate: ReturnType<typeof useNavigate> }) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const onFinish = async (values: { email: string; password: string }) => {
    setSubmitting(true);
    setError(null);
    const result = await authApi().login({ email: values.email, password: values.password });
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
    <Form layout="vertical" onFinish={onFinish}>
      <Form.Item
        label="邮箱"
        name="email"
        rules={[
          { required: true, message: "请输入邮箱" },
          { pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/, message: "邮箱格式不正确" },
        ]}
      >
        <Input placeholder="you@example.com" autoComplete="email" />
      </Form.Item>
      <Form.Item label="密码" name="password" rules={[{ required: true, message: "请输入密码" }]}>
        <Input.Password autoComplete="current-password" />
      </Form.Item>
      {error && (
        <Form.Item>
          <Alert type="error" showIcon message={error} />
        </Form.Item>
      )}
      <Button type="primary" htmlType="submit" block loading={submitting}>
        登录
      </Button>
    </Form>
  );
}
