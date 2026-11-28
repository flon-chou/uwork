import { Modal } from "antd";

export function ModelManagementModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  return <Modal open={open} title="模型管理" footer={null} onCancel={onClose} destroyOnHidden />;
}
