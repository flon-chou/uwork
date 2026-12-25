import { App, Form, Input, Modal, Typography } from "antd";
import { useEffect, useState } from "react";
import { KB_COPY, kbCreateErrorMessage, kbErrorMessage } from "../../copy/knowledge";
import { useCreateKb, useKbCreateReadiness, useUpdateKb } from "../../queries/kb";

export interface KbMetaDialogProps {
  open: boolean;
  mode: "create" | "edit";
  kbId?: string;
  initialName?: string;
  initialDescription?: string;
  focusField?: "name" | "description";
  onCancel: () => void;
  onSaved: () => void;
}

interface KbMetaForm {
  name: string;
  description?: string;
}

/** 新建与编辑复用同一弹窗：只有库名与简介，不展示任何模型信息。 */
export function KbMetaDialog({
  open,
  mode,
  kbId,
  initialName,
  initialDescription,
  focusField,
  onCancel,
  onSaved,
}: KbMetaDialogProps) {
  const { message } = App.useApp();
  const [form] = Form.useForm<KbMetaForm>();
  const [submitting, setSubmitting] = useState(false);
  const createKb = useCreateKb();
  const updateKb = useUpdateKb();
  const readiness = useKbCreateReadiness(open && mode === "create");

  useEffect(() => {
    if (!open) return;
    setSubmitting(false);
    if (mode === "create") {
      form.resetFields();
    } else {
      form.setFieldsValue({
        name: initialName ?? "",
        description: initialDescription ?? "",
      });
    }
  }, [open, mode, kbId, initialName, initialDescription, form]);

  // 只有明确「未就绪」才禁用并提示管理员配置；读取失败不阻断创建（提交时按内核错误码提示）。
  const showUnavailable = mode === "create" && readiness.data?.ready === false;
  const showReadFail = mode === "create" && readiness.isError;
  const createBlocked =
    mode === "create" && !readiness.isError && readiness.data?.ready !== true;

  const submit = async () => {
    let values: KbMetaForm;
    try {
      values = await form.validateFields();
    } catch {
      return;
    }
    const name = values.name.trim();
    const description = (values.description ?? "").trim();
    setSubmitting(true);
    try {
      if (mode === "create") {
        const result = await createKb.mutateAsync({
          name,
          ...(description.length > 0 ? { description } : {}),
        });
        if (result.status !== 200) {
          message.error(kbCreateErrorMessage(result));
          return;
        }
        message.success(KB_COPY.createSuccess);
      } else {
        if (kbId === undefined) return;
        const result = await updateKb.mutateAsync({
          kb_id: kbId,
          name,
          description,
        });
        if (result.status !== 200) {
          message.error(kbErrorMessage(result));
          return;
        }
        message.success(KB_COPY.saveSuccess);
      }
      onSaved();
    } finally {
      setSubmitting(false);
    }
  };

  const editingDescription = mode === "edit" && focusField === "description";
  const title = mode === "create"
    ? KB_COPY.createDialogTitle
    : editingDescription
      ? KB_COPY.editDescriptionDialogTitle
      : KB_COPY.renameDialogTitle;

  return (
    <Modal
      title={title}
      open={open}
      onOk={() => void submit()}
      onCancel={onCancel}
      okText={mode === "create" ? KB_COPY.createOk : KB_COPY.saveOk}
      cancelText={KB_COPY.cancel}
      confirmLoading={submitting}
      okButtonProps={{ disabled: submitting || createBlocked }}
      cancelButtonProps={{ disabled: submitting, autoFocus: true }}
      destroyOnHidden={false}
    >
      <Form form={form} layout="vertical" autoComplete="off">
        <Form.Item
          name="name"
          label={KB_COPY.nameLabel}
          rules={[
            { required: true, whitespace: true, message: KB_COPY.nameRequired },
            { max: 60, message: "库名不能超过 60 字" },
          ]}
        >
          <Input
            placeholder={KB_COPY.namePlaceholder}
            maxLength={60}
            autoFocus={mode === "create" || focusField === "name"}
          />
        </Form.Item>
        <Form.Item
          name="description"
          label={KB_COPY.descriptionLabel}
          rules={[{ max: 200, message: "简介不能超过 200 字" }]}
        >
          <Input.TextArea
            placeholder={KB_COPY.descriptionPlaceholder}
            maxLength={200}
            rows={3}
            autoFocus={mode === "edit" && focusField === "description"}
          />
        </Form.Item>
      </Form>
      {showUnavailable && (
        <Typography.Text type="secondary" className="uw-kb-dialog-hint">
          {KB_COPY.createUnavailable}
        </Typography.Text>
      )}
      {showReadFail && (
        <Typography.Text type="secondary" className="uw-kb-dialog-hint">
          {KB_COPY.readFail}
        </Typography.Text>
      )}
    </Modal>
  );
}
