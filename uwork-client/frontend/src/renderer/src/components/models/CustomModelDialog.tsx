import { useEffect, useState } from "react";
import { Alert, App, Collapse, Form, Input, InputNumber, Modal, Switch, Typography } from "antd";
import type { CustomModelRow } from "../../api";
import { describeError, type DescribedError } from "../../copy/errors";

interface CustomModelForm {
  label: string;
  context_size: number;
  supports_thinking: boolean;
  dimensions: number | null;
}

export function CustomModelDialog({ open, row, onClose, onSaved }: {
  open: boolean;
  row: CustomModelRow | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const { message } = App.useApp();
  const [form] = Form.useForm<CustomModelForm>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<DescribedError | null>(null);
  const embedding = row?.purpose === "embedding";
  const decision = row?.purpose === "decision";

  useEffect(() => {
    if (open && row !== null) {
      setError(null);
      form.setFieldsValue({
        label: row.label,
        context_size: row.context_size,
        supports_thinking: row.supports_thinking,
        dimensions: row.dimensions,
      });
    }
  }, [form, open, row]);

  const save = async (values: CustomModelForm) => {
    if (row === null) return;
    setSaving(true);
    setError(null);
    try {
      const base = { label: values.label.trim() };
      const patch = embedding
        ? { ...base, dimensions: values.dimensions }
        : decision
          ? base
          : { ...base, context_size: values.context_size, supports_thinking: values.supports_thinking };
      const result = await window.uwork.customModels.update({ id: row.id, patch });
      if (result.status === 200) {
        message.success("已保存");
        onSaved();
        onClose();
      } else {
        const failure = describeError(result);
        setError(failure);
        message.error(failure.message);
      }
    } catch {
      setError({ message: "保存失败，请重试" });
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
      {error !== null && (
        <Alert
          type="error"
          showIcon
          title={error.message}
          description={error.technicalDetail !== undefined ? (
            <Collapse
              size="small"
              items={[{
                key: "detail",
                label: "技术详情",
                children: <Typography.Text type="secondary" code>{error.technicalDetail}</Typography.Text>,
              }]}
            />
          ) : undefined}
        />
      )}
      <Form form={form} layout="vertical" onFinish={save} preserve={false}>
        <Form.Item label="显示名称" name="label" htmlFor="custom-model-label">
          <Input id="custom-model-label" maxLength={60} />
        </Form.Item>
        {embedding ? (
          <Form.Item
            label="向量维度"
            name="dimensions"
            htmlFor="custom-model-dimensions"
            rules={[{ required: true, message: "向量维度必须为正整数" }]}
          >
            <InputNumber id="custom-model-dimensions" min={1} max={10_000_000} step={1} precision={0} />
          </Form.Item>
        ) : decision ? null : (
          <>
            <Form.Item label="上下文窗口（tokens）" name="context_size" htmlFor="custom-model-context-size">
              <InputNumber id="custom-model-context-size" min={1024} max={10_000_000} step={1024} />
            </Form.Item>
            <Form.Item label="支持思考" name="supports_thinking" htmlFor="custom-model-thinking">
              <Switch id="custom-model-thinking" aria-label="支持思考" />
            </Form.Item>
          </>
        )}
      </Form>
    </Modal>
  );
}
