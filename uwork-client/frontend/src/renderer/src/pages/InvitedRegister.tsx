// 被邀注册页（阶段 4 T13；US-CLI-04 客户-1/2）：落地页 uwork://invite?token=… 唤起
// →未注册被邀者设密码一步建号（邮箱以邀请为准锁定展示，免验证码、不受开放注册开关限制）；
// 已登录账号则为接受路径（邮箱不一致给 INVITATION_EMAIL_MISMATCH 提示与换号引导）。
// 渲染层零 electron 导入（GUARDRAIL-14），全部经 preload 白名单 IPC。

import {Button, Card, Form, Input, Typography, message} from "antd";
import {useEffect, useState} from "react";
import {useNavigate} from "react-router";


export default function InvitedRegister({token}: {token: string}) {
  const [submitting, setSubmitting] = useState(false);
  const [emailMismatch, setEmailMismatch] = useState(false);
  const navigate = useNavigate();

  useEffect(() => {
    // 已登录会话：链接默认走接受路径；INVITATION_EMAIL_MISMATCH 提示换号
    void (async () => {
      const restore = await window.uwork.auth.restore();
      if (restore.account !== null) {
        const result = await window.uwork.invite.accept(token);
        if (result.status === 200) {
          message.success("已接受邀请，进入组织页");
          navigate("/organization");
          return;
        }
        if (result.body.code === "INVITATION_EMAIL_MISMATCH") {
          setEmailMismatch(true);
          return;
        }
      }
    })();
  }, [token, navigate]);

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
      message.error(`建号失败：${String(result.body.detail ?? result.body.code ?? result.status)}（失败整体回滚，可重试）`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Card style={{maxWidth: 420, margin: "48px auto"}}>
      <Typography.Title level={4}>接受组织邀请</Typography.Title>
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
              {min: 10, message: "至少 10 个字符"},
            ]}
          >
            <Input.Password placeholder="≥10 字符，非纯数字/纯字母" />
          </Form.Item>
          <Button type="primary" htmlType="submit" loading={submitting} block>
            完成建号并加入
          </Button>
        </Form>
      )}
    </Card>
  );
}
