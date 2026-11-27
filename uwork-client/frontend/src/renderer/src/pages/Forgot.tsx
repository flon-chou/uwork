import { Alert, Button, Form, Input, Typography } from "antd";
import { useState } from "react";
import { useNavigate } from "react-router";
import { detailOf } from "../api";
import { AuthLayout } from "../components/AuthLayout";
import { PASSWORD_RULE_TEXT, passwordProblems } from "../auth/passwordRule";

export function Forgot() {
  const navigate = useNavigate();
  const [requested, setRequested] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const requestReset = async (values: { email: string }) => {
    setSubmitting(true); setError(null);
    try { await window.uwork.auth.reset(values.email); setRequested(true); }
    catch { setError("重置邮件发送失败，请稍后重试"); }
    finally { setSubmitting(false); }
  };
  const confirmReset = async (values: { token: string; new_password: string }) => {
    setSubmitting(true); setError(null);
    try {
      const result = await window.uwork.auth.resetConfirm({ token: values.token, new_password: values.new_password });
      if (result.status === 200) setDone(true);
      else setError(detailOf(result));
    } catch { setError("密码重置失败，请稍后重试"); }
    finally { setSubmitting(false); }
  };
  if (done) return <AuthLayout title="找回密码"><Alert type="success" title="密码已重置" description="请使用新密码登录。" action={<Button type="primary" onClick={() => navigate("/login")}>返回登录</Button>} /></AuthLayout>;
  return <AuthLayout title="找回密码" subtitle="通过注册邮箱收取一次性重置令牌。">
    {!requested ? <Form layout="vertical" onFinish={requestReset}><Form.Item label="注册邮箱" name="email" rules={[{ required: true, message: "请输入邮箱" }, { pattern: /^[^@\s]+@[^@\s]+\.[^@\s]+$/, message: "邮箱格式不正确" }]}><Input placeholder="you@example.com" /></Form.Item><Button type="primary" htmlType="submit" block loading={submitting}>发送重置邮件</Button></Form> : <>
      <Typography.Paragraph type="secondary">若该邮箱已注册，将收到一封包含一次性重置令牌的邮件（30 分钟内有效）。</Typography.Paragraph>
      <Form layout="vertical" onFinish={confirmReset}><Form.Item label="邮件中的重置令牌" name="token" rules={[{ required: true, message: "请输入重置令牌" }]}><Input.TextArea placeholder="粘贴邮件中的令牌" autoSize /></Form.Item><Form.Item label="新密码" name="new_password" rules={[{ required: true, message: "请设置新密码" }, { validator: (_rule, value: string) => { const problems = passwordProblems(value ?? ""); return problems.length === 0 ? Promise.resolve() : Promise.reject(new Error(problems.join("；"))); } }]}><Input.Password placeholder={PASSWORD_RULE_TEXT} autoComplete="new-password" /></Form.Item>{error && <Alert type="error" title={error} />}<Button type="primary" htmlType="submit" block loading={submitting}>设置新密码</Button></Form>
    </>}
    {error && !requested && <Alert type="error" title={error} />}
    <Button type="link" size="small" block onClick={() => navigate("/login")}>返回登录</Button>
  </AuthLayout>;
}
