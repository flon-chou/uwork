import { Modal } from "antd";

export function AddCustomModelModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <Modal open={open} title="添加模型" footer={null} onCancel={onClose} destroyOnHidden />;
}
