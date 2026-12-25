import { useEffect, useState } from "react";
import { App, Form, Input, Modal } from "antd";
import { WorkspaceMetaFields } from "./WorkspaceMetaFields";

export interface SpaceMetaDialogProps {
  open: boolean;
  space: {
    space_id: string;
    name: string;
    icon: string | null;
    color: string | null;
  } | null;
  onClose: () => void;
  onSaved: () => void;
}

export function SpaceMetaDialog({ open, space, onClose, onSaved }: SpaceMetaDialogProps) {
  const { message } = App.useApp();
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("folder");
  const [color, setColor] = useState("teal");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open && space !== null) {
      setName(space.name);
      setIcon(space.icon ?? "folder");
      setColor(space.color ?? "teal");
    }
  }, [open, space]);

  const save = async () => {
    if (space === null || name.trim() === "") return;
    setSaving(true);
    try {
      const outcome = await window.uwork.workspace.update(space.space_id, {
        name: name.trim(), icon, color,
      });
      if (outcome.status === 200) {
        message.success("工作空间已保存");
        onSaved();
        onClose();
      } else {
        message.error("保存失败，请重试");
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
      title="图标与颜色"
      okText="保存"
      cancelText="取消"
      confirmLoading={saving}
      onOk={() => void save()}
      onCancel={onClose}
      destroyOnHidden
    >
      <Form layout="vertical">
        <Form.Item label="空间名称" htmlFor="space-meta-name">
          <Input
            id="space-meta-name"
            aria-label="空间名称"
            maxLength={60}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Form.Item>
        <WorkspaceMetaFields icon={icon} color={color} onIconChange={setIcon} onColorChange={setColor} />
      </Form>
    </Modal>
  );
}
