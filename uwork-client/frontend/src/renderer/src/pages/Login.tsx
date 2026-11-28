import { Alert, Button, Form, Input, Skeleton } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import { authStore } from "../authStore";
import { detailOf, type AuthConfig } from "../api";
import { AuthLayout } from "../components/AuthLayout";
import { useAuthConfig, useLastAccount } from "../queries/identity";

export function Login() {
  const navigate = useNavigate();
  const config = useAuthConfig();
  const lastAccount = useLastAccount();
  if (config.isPending || lastAccount.isPending) return <AuthLayout title=""><Skeleton active paragraph={{ rows: 4 }} /></AuthLayout>;
  if (config.isError || config.data === undefined) return <AuthLayout title="登录 UWork"><Alert type="error" title="配置加载失败" description="网络异常，请稍后重试" action={<Button onClick={() => void config.refetch()}>重试</Button>} /></AuthLayout>;
  return <AuthLayout title="登录 UWork" subtitle="欢迎回来，继续整理你的政务文档。"><ConfiguredLogin config={config.data} navigate={navigate} defaultEmail={lastAccount.data?.email ?? ""} /></AuthLayout>;
}

function ConfiguredLogin({ config, navigate, defaultEmail }: { config: AuthConfig; navigate: ReturnType<typeof useNavigate>; defaultEmail: string }) {
  const flags = config.login_methods as unknown as Record<string, boolean>;
  const enabled = config.login_page.method_order.filter((method) => flags[method] === true);
  if (enabled.length === 0) return <Alert type="warning" title="当前没有可用的登录方式" description="请联系管理员确认平台登录配置" />;
  return <><EmailPasswordForm navigate={navigate} defaultEmail={defaultEmail} /><div className="uw-auth-links"><Button type="link" size="small" onClick={() => navigate("/register")}>注册新账号</Button><Button type="link" size="small" onClick={() => navigate("/forgot")}>忘记密码</Button></div></>;
}

function EmailPasswordForm({ navigate, defaultEmail }: { navigate: ReturnType<typeof useNavigate>; defaultEmail: string }) {
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const onFinish = async (values: { email: string; password: string }) => {
    setSubmitting(true); setError(null);
    try {
      const result = await window.uwork.auth.login(values);
      if (result.status === 200) {
        authStore.set({
          accountId: String(result.body.account_id ?? ""),
          email: typeof result.body.email === "string" && result.body.email ? result.body.email : values.email,
          displayName: typeof result.body.display_name === "string" ? result.body.display_name : undefined,
          sessionPersistence: result.body.session_persistence === "memory_only" ? "memory_only" : "encrypted",
        });
        authStore.setRestoreStatus("restored"); navigate("/"); return;
      }
      setError(detailOf(result));
    } catch { setError("登录失败，请检查网络后重试"); }
    finally { setSubmitting(false); }
  };
  return <Form layout="vertical" onFinish={onFinish} initialValues={{ email: defaultEmail }}>
    <Form.Item label="邮箱" name="email" rules={[{ required: true, message: "请输入邮箱" }, { pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/, message: "邮箱格式不正确" }]}><Input placeholder="you@example.com" autoComplete="email" /></Form.Item>
    <Form.Item label="密码" name="password" rules={[{ required: true, message: "请输入密码" }]}><Input.Password autoComplete="current-password" /></Form.Item>
    {error && <Alert type="error" title={error} />}
    <Button type="primary" htmlType="submit" block loading={submitting}>登录</Button>
  </Form>;
}
