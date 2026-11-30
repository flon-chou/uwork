import {App, Button, Form, Input, Modal} from 'antd';
import {useState} from 'react';
import {createCapability, type Capability, type CapabilityKind} from '@/api/catalog';
import {formatApiError} from '@/api/http';
import {FormGrid, FormGridFull} from '@/components/FormGrid';
import {capabilityMeta} from './capabilityMeta';

export default function CapabilityCreateModal({
  kind,
  open,
  onClose,
  onCreated,
}: {
  kind: CapabilityKind;
  open: boolean;
  onClose: () => void;
  onCreated: (capability: Capability) => void | Promise<void>;
}) {
  const {message} = App.useApp();
  const [busy, setBusy] = useState(false);
  const meta = capabilityMeta(kind);

  const submit = async (values: {publisher: string; display_name: string; summary?: string}) => {
    setBusy(true);
    try {
      const created = await createCapability({kind, ...values});
      message.success(`${meta.label}草稿已创建`);
      onClose();
      await onCreated(created);
    } catch (cause) {
      const failure = formatApiError(cause, '创建失败，请重试');
      message.error(`${failure.detail}${failure.code ? `（${failure.code}）` : ''}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      open={open}
      title={`${meta.createLabel}（草稿）`}
      footer={null}
      onCancel={onClose}
      destroyOnHidden>
      <Form layout="vertical" onFinish={submit} disabled={busy}>
        <FormGrid>
          <Form.Item name="display_name" label="名称" rules={[{required: true, message: '请输入名称'}]}>
            <Input />
          </Form.Item>
          <Form.Item name="publisher" label="发布者" rules={[{required: true, message: '请输入发布者'}]}>
            <Input />
          </Form.Item>
        </FormGrid>
        <FormGrid>
          <FormGridFull>
            <Form.Item name="summary" label="摘要">
              <Input.TextArea rows={2} />
            </Form.Item>
          </FormGridFull>
        </FormGrid>
        <Button type="primary" htmlType="submit" loading={busy}>创建</Button>
      </Form>
    </Modal>
  );
}
