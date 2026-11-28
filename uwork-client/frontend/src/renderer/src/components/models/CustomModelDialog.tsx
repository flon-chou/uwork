import { useEffect, useState } from "react";
import { Form, Input, InputNumber, Modal, Switch, message } from "antd";
import type { CustomModelRow } from "../../api";
import { describeError } from "../../copy/errors";

interface CustomModelForm {
  label: string;
  context_size: number;
  supports_thinking: boolean;
}

export function CustomModelDialog({ open, row, onClose, onSaved }: {
  open: boolean;
  row: CustomModelRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [form] = Form.useForm<CustomModelForm>();
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && row !== null) {
      form.setFieldsValue({
        label: row.label,
        context_size: row.context_size,
        supports_thinking: row.supports_thinking,
      });
    }
  }, [form, open, row]);

  const save = async (values: CustomModelForm) => {
    if (row === null) return;
    setSaving(true);
    try {
      const result = await window.uwork.customModels.update({
        id: row.id,
        patch: {
          label: values.label.trim(),
          context_size: values.context_size,
          supports_thinking: values.supports_thinking,
        },
      });
      if (result.status === 200) {
        message.success("已保存");
        onSaved();
        onClose();
      } else {
        const error = describeError(result);
        message.error(error.technicalDetail ?? error.message);
      }
    } catch {
      message.error("保存失败，请重试");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open={open}
      title="编辑自定义模型"
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      mask={{ closable: !saving }}
      onOk={() => form.submit()}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form form={form} layout="vertical" onFinish={save} preserve={false}>
        <Form.Item
          label="显示名称"
          name="label"
          htmlFor="custom-model-label"
          rules={[{ required: true, whitespace: true, message: "请输入显示名称" }]}
        >
          <Input id="custom-model-label" maxLength={60} />
        </Form.Item>
        <Form.Item label="上下文窗口（tokens）" name="context_size" htmlFor="custom-model-context-size">
          <InputNumber id="custom-model-context-size" min={1024} max={10_000_000} step={1024} />
        </Form.Item>
        <Form.Item label="支持思考" name="supports_thinking" htmlFor="custom-model-thinking">
          <Switch id="custom-model-thinking" aria-label="支持思考" />
        </Form.Item>
      </Form>
    </Modal>
  );
}
