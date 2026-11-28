import { Button, Modal, type ButtonProps } from "antd";
import { useState, type ReactNode } from "react";

export interface DangerButtonProps extends Omit<ButtonProps, "danger" | "onClick"> {
  danger?: boolean;
  confirmTitle: string;
  confirmDescription: ReactNode;
  okText?: string;
  onConfirm: () => void | Promise<void>;
  children: ReactNode;
}

export function DangerButton({ danger = true, confirmTitle, confirmDescription, okText = "确认", onConfirm, children, ...props }: DangerButtonProps) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const confirm = async () => {
    setLoading(true);
    try {
      await onConfirm();
      setOpen(false);
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      <Button {...props} danger={danger} onClick={() => setOpen(true)}>{children}</Button>
      <Modal open={open} title={confirmTitle} onCancel={() => setOpen(false)} onOk={() => void confirm()}
        okText={okText} cancelText="取消" okButtonProps={{ danger: true }} cancelButtonProps={{ autoFocus: true }} confirmLoading={loading}>
        {confirmDescription}
      </Modal>
    </>
  );
}
