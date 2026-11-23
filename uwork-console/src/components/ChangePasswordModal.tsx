// 修改密码弹层（US-PLT-18；console-ui.md §5.3/§5.6 短表单 Modal）：旧密码／新密码／确认新密码
// 三字段 → PUT /api/v1/admin/me/password。修改即时生效；服务端为最小闭环（当前会话不强制失效），
// 前端成功后引导重新登录（清运营域令牌并回运营入口登录页）。失败不静默：RFC 9457 detail 经 hook 版
// 反馈呈现，弹层保持可重试。
// 置于共享层：布局壳（layout）挂入口，禁反向导入 domains（依赖方向 GUARDRAIL-14）。

import {App, Form, Input, Modal, Typography} from 'antd';
import {useState} from 'react';
import {changeMyPassword} from '../api/accounts';
import {ApiRequestError} from '../api/http';
import {logout} from '../api/session';

interface ChangePasswordFormData {
  old_password: string;
  new_password: string;
  confirm_password: string;
}

export default function ChangePasswordModal({
  open,
  onCancel,
}: {
  open: boolean;
  onCancel: () => void;
}) {
  const {message} = App.useApp(); // 反馈走 hook 版（禁静态 message，吃主题 context，UI-13）
  const [form] = Form.useForm<ChangePasswordFormData>();
  const [submitting, setSubmitting] = useState(false);

  const submit = async (data: ChangePasswordFormData) => {
    setSubmitting(true);
    try {
      await changeMyPassword(data.old_password, data.new_password);
      message.success('密码已修改（即时生效），请重新登录');
      onCancel();
      logout('ops');
    } catch (e) {
      // UI-9：失败不静默——旧密码错误（401）、强度不足（400 WEAK_PASSWORD）等服务端文案原样呈现
      message.error(
        e instanceof ApiRequestError ? (e.problem.detail ?? '修改失败，请稍后重试') : '修改失败，请重试',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title="修改密码"
      okText="确认修改"
      cancelText="取消"
      okButtonProps={{loading: submitting}}
      onOk={() => form.submit()}
      onCancel={onCancel}
      destroyOnHidden>
      <Form<ChangePasswordFormData> form={form} layout="vertical" onFinish={submit} disabled={submitting}>
        <Form.Item
          name="old_password"
          label="旧密码"
          rules={[{required: true, message: '请输入旧密码'}]}>
          <Input.Password autoComplete="current-password" />
        </Form.Item>
        <Form.Item
          name="new_password"
          label="新密码"
          rules={[
            {required: true, message: '请输入新密码'},
            {min: 10, message: '至少 10 个字符（完整强度规则由服务端判定）'},
          ]}>
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Form.Item
          name="confirm_password"
          label="确认新密码"
          dependencies={['new_password']}
          rules={[
            {required: true, message: '请再次输入新密码'},
            ({getFieldValue}) => ({
              validator: (_rule, value: string | undefined) =>
                !value || getFieldValue('new_password') === value
                  ? Promise.resolve()
                  : Promise.reject(new Error('两次输入的新密码不一致')),
            }),
          ]}>
          <Input.Password autoComplete="new-password" />
        </Form.Item>
        <Typography.Text type="secondary">
          修改后即时生效；为保障账号安全，请使用新密码重新登录运营入口。
        </Typography.Text>
      </Form>
    </Modal>
  );
}
