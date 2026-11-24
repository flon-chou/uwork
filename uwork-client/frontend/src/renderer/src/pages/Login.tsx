import { useQuery } from "@tanstack/react-query";
import { Alert, Button, Form, Input, Skeleton, Tabs } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import { authStore } from "../authStore";
import { authApi, detailOf, type AuthConfig } from "../api";
import { AuthLayout } from "../components/AuthLayout";

const METHOD_LABELS: Record<string, string> = {
  email_password: "邮箱密码登录",
  phone_password: "手机号登录",
  wechat: "微信登录",
};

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

  const { data: lastAccount, isLoading: lastAccountLoading } = useQuery({
    queryKey: ["last-account"],
    staleTime: Infinity,
    queryFn: () => authApi().getLastAccount(),
  });

  let body: React.ReactNode;
  if (isLoading || lastAccountLoading) {
    body = <Skeleton active paragraph={{ rows: 4 }} />;
  } else if (isError || !data) {
    body = <Alert type="error" message="配置加载失败" description="网络异常，请稍后重试" />;
  } else {
    body = <ConfiguredLogin config={data} navigate={navigate} defaultEmail={lastAccount?.email ?? ""} />;
  }
  return (
    <AuthLayout
      title={isLoading ? "" : "登录 UWork"}
      subtitle={isLoading ? undefined : "欢迎回来，继续整理你的政务文档。"}
    >
      {body}
    </AuthLayout>
  );
}

function ConfiguredLogin({
  config,
  navigate,
  defaultEmail,
}: {
  config: AuthConfig;
  navigate: ReturnType<typeof useNavigate>;
  defaultEmail: string;
}) {
  const flags = config.login_methods as unknown as Record<string, boolean>;
  const order = config.login_page.method_order;
  const enabled = order.filter((m) => flags[m] === true);
  const disabled = order.filter((m) => flags[m] !== true);
  const items = enabled.map((method) => ({
    key: method,
    label: METHOD_LABELS[method] ?? method,
    children: method === "email_password"
      ? <EmailPasswordForm navigate={navigate} defaultEmail={defaultEmail} />
      : null,
  }));
  return (
    <>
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
      <div className="uw-auth-links">
        <Button type="link" size="small" onClick={() => navigate("/register")}>
          注册新账号
        </Button>
        <Button type="link" size="small" onClick={() => navigate("/forgot")}>
          忘记密码
        </Button>
      </div>
    </>
  );
}

/** 错误文案直接展示后端 detail（服务端已做防枚举统一，前端不区分账号/密码错）。 */
function EmailPasswordForm({ navigate, defaultEmail }: {
  navigate: ReturnType<typeof useNavigate>; defaultEmail: string;
}) {
  const [error, setError] = useState<string | null>(null);
  const [memoryOnly, setMemoryOnly] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const onFinish = async (values: { email: string; password: string }) => {
    setSubmitting(true);
    setError(null);
    const result = await authApi().login({ email: values.email, password: values.password });
    setSubmitting(false);
    if (result.status === 200) {
      setMemoryOnly(result.body.session_persistence === "memory_only");
      authStore.set({
        accountId: String(result.body.account_id ?? ""),
        email: typeof result.body.email === "string" && result.body.email
          ? result.body.email : values.email,
      });
      authStore.setRestoreStatus("restored");
      navigate("/");
      return;
    }
    setError(detailOf(result));
  };
  return (
    <Form layout="vertical" onFinish={onFinish} initialValues={{ email: defaultEmail }}>
      {memoryOnly && <Alert type="warning" showIcon message="仅本次登录有效" description="安全存储不可用，退出后需重新登录。" />}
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