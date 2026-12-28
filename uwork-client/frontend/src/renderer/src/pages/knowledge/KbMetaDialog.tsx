import { App, Form, Input, Modal, Typography } from "antd";
import { useEffect, useState } from "react";
import { KB_COPY, kbCreateErrorMessage, kbErrorMessage } from "../../copy/knowledge";
import { useCreateKb, useKbCreateReadiness, useUpdateKb } from "../../queries/kb";

export interface KbMetaDialogProps {
  open: boolean;
  mode: "create" | "edit";
  kbId?: string;
  initialName?: string;
  onCancel: () => void;
  onSaved: () => void;
}

interface KbMetaForm {
  name: string;
}

/** 新建与编辑复用同一弹窗：只有库名（简介由系统自动维护、不提供输入，US-CLI-208）。 */
export function KbMetaDialog({
  open,
  mode,
  kbId,
  initialName,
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
      form.setFieldsValue({ name: initialName ?? "" });
    }
  }, [open, mode, kbId, initialName, form]);

  // 只有明确「未就绪」才禁用并提示管理员配置；读取失败不阻断创建（提交时按内核错误码提示）。
  const showUnavailable = mode === "create" && readiness.data?.ready === false;
  const showReadFail = mode === "create" && readiness.isError;
  const showCostHint = mode === "create" && !showUnavailable;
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
    setSubmitting(true);
    try {
      if (mode === "create") {
        const result = await createKb.mutateAsync({ name });
        if (result.status !== 200) {
          message.error(kbCreateErrorMessage(result));
          return;
        }
        message.success(KB_COPY.createSuccess);
      } else {
        if (kbId === undefined) return;
        const result = await updateKb.mutateAsync({ kb_id: kbId, name });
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

  const title = mode === "create"
    ? KB_COPY.createDialogTitle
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
            autoFocus
          />
        </Form.Item>
      </Form>
      {showCostHint && (
        <Typography.Text type="secondary" className="uw-kb-dialog-hint">
          {KB_COPY.addCostNotice}
        </Typography.Text>
      )}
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
