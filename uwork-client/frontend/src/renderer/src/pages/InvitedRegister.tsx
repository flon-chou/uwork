// 被邀注册页（阶段 4 T13；US-CLI-04 客户-1/2）：落地页 uwork://invite?token=… 唤起
// →未注册被邀者设密码一步建号（邮箱以邀请为准锁定展示，免验证码、不受开放注册开关限制）；
// 已登录账号则为接受路径（邮箱不一致给 INVITATION_EMAIL_MISMATCH 提示与换号引导）。
// 渲染层零 electron 导入（GUARDRAIL-14），全部经 preload 白名单 IPC。

import {Alert, App, Button, Form, Input, Typography} from "antd";
import {useEffect, useState} from "react";
import {useNavigate} from "react-router";
import {AuthLayout} from "../components/AuthLayout";
import {RESTORE_UNAVAILABLE_TITLE} from "../components/RestoreRecovery";
import {useAuthStore, useRestoreStatus} from "../authStore";
import {PASSWORD_RULE_TEXT, passwordProblems} from "../auth/passwordRule";
import {detailOf} from "../api";


export default function InvitedRegister({token}: {token: string}) {
  const { message } = App.useApp();
  const [submitting, setSubmitting] = useState(false);
  const [emailMismatch, setEmailMismatch] = useState(false);
  const [acceptError, setAcceptError] = useState<string | null>(null);
  const navigate = useNavigate();
  const restoreStatus = useRestoreStatus();
  const accountId = useAuthStore((session) => session?.accountId ?? null);

  useEffect(() => {
    if (restoreStatus !== "restored" || accountId === null) return;
    void (async () => {
      const result = await window.uwork.invite.accept(token);
      if (result.status === 200) {
        message.success("已接受邀请，进入组织页");
        navigate("/organization");
        return;
      }
      if (result.body.code === "INVITATION_EMAIL_MISMATCH") setEmailMismatch(true);
      else setAcceptError(detailOf(result));
    })();
  }, [token, navigate, restoreStatus, accountId]);

  // 整改 T12（F-16）：密码改 antd 表单接管（onFinish 值直传）——原受控 value/onChange
  // 与 Form.Item name 并存时 antd 注入 onChange 覆盖 setPassword，submit 读 state 恒空密码。
  const submit = async (values: {password: string}) => {
    setSubmitting(true);
    try {
      const result = await window.uwork.invite.registerInvited({token, password: values.password});
      if (result.status === 200) {
        message.success("建号完成，已加入组织");
        // 整改 T13（F-20）：invitedJustRegistered 无人消费——删死状态
        navigate("/login");
        return;
      }
      message.error(`建号失败：${detailOf(result)}，可重试`);
    } finally {
      setSubmitting(false);
    }
  };

  if (restoreStatus === "restoring" || restoreStatus === "idle") {
    return <AuthLayout title="接受组织邀请"><Typography.Text>正在恢复登录状态…</Typography.Text></AuthLayout>;
  }
  if (restoreStatus === "unavailable") {
    return (
      <AuthLayout title="接受组织邀请">
        <Alert type="warning" showIcon title={RESTORE_UNAVAILABLE_TITLE}
          description="登录信息仍保存在这台电脑上，请稍后重试。" />
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title="接受组织邀请" subtitle="设置密码后一步建号并加入组织。">
      {acceptError !== null && <Alert type="error" title={acceptError} />}
      {emailMismatch ? (
        <>
          <Typography.Paragraph type="warning">
            邀请邮箱与当前登录账号不一致（INVITATION_EMAIL_MISMATCH）。
          </Typography.Paragraph>
          <Typography.Paragraph>请先用被邀邮箱对应的账号登录后再次点击邀请链接。</Typography.Paragraph>
          <Button onClick={() => navigate("/login")}>切换账号</Button>
        </>
      ) : (
        <Form
          layout="vertical"
          onFinish={(values: {password: string}) => {
            void submit(values);
          }}
        >
          <Form.Item label="被邀邮箱（以邀请为准，注册后即为该邮箱）">
            <Input disabled value="——— 由邀请令牌锁定 ———" />
          </Form.Item>
          <Form.Item
            label="设置密码"
            name="password"
            rules={[
              {required: true, message: "请输入密码"},
              {validator: (_rule, value: string) => {
                const problems = passwordProblems(value ?? "");
                return problems.length === 0 ? Promise.resolve() : Promise.reject(new Error(problems.join("；")));
              }},
            ]}
          >
            <Input.Password placeholder={PASSWORD_RULE_TEXT} />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={submitting} block>
            完成建号并加入
          </Button>
        </Form>
      )}
    </AuthLayout>
  );
}
