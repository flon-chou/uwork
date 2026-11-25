import { useState } from "react";
import { FolderOutlined } from "@ant-design/icons";
import { Button, Checkbox, Input, Modal, Typography, message } from "antd";
import { codeOf, detailOf } from "../api";
import { WorkspaceMetaFields } from "./WorkspaceMetaFields";
import "./workspace.css";

export interface CreateWorkspaceModalProps {
  open: boolean;
  onCancel: () => void;
  onCreated: (spaceId: string) => void;
}

export function CreateWorkspaceModal({
  open,
  onCancel,
  onCreated,
}: CreateWorkspaceModalProps) {
  const [folderPath, setFolderPath] = useState<string | null>(null);
  const [baseName, setBaseName] = useState("");
  const [name, setName] = useState("");
  const [icon, setIcon] = useState("folder");
  const [color, setColor] = useState("teal");
  const [needConfirm, setNeedConfirm] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const effectiveName = name.trim() || baseName;
  const canCreate = folderPath !== null && effectiveName !== ""
    && (!needConfirm || confirmed) && !submitting;

  const reset = () => {
    setFolderPath(null);
    setBaseName("");
    setName("");
    setIcon("folder");
    setColor("teal");
    setNeedConfirm(false);
    setConfirmed(false);
    setError(null);
    setSubmitting(false);
  };

  const close = () => {
    reset();
    onCancel();
  };

  const chooseFolder = async () => {
    try {
      const result = await window.uwork.workspace.pickFolder();
      if (result.canceled || result.path === null) return;
      const trimmed = result.path.replace(/[\\/]+$/, "");
      setFolderPath(result.path);
      setBaseName(trimmed.split(/[\\/]/).pop() ?? "");
      setName("");
      setNeedConfirm(false);
      setConfirmed(false);
      setError(null);
    } catch {
      setError("文件夹选择失败，请重试");
    }
  };

  const submit = async () => {
    if (!canCreate || folderPath === null) return;
    setSubmitting(true);
    setError(null);
    try {
      const outcome = await window.uwork.workspace.create(effectiveName, {
        icon,
        color,
        folder: { real_path: folderPath, confirmed },
      });
      if (outcome.status === 200 && typeof outcome.body.id === "string") {
        message.success("工作空间已创建");
        reset();
        onCreated(outcome.body.id);
        return;
      }
      if (codeOf(outcome) === "SPACE_FOLDER_CONFIRM_REQUIRED") {
        setNeedConfirm(true);
        setConfirmed(false);
        return;
      }
      setError(detailOf(outcome));
    } catch {
      setError("工作空间创建失败，请重试");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open={open}
      title="新建工作空间"
      width={560}
      okText="创建"
      cancelText="取消"
      onCancel={close}
      onOk={() => void submit()}
      okButtonProps={{ disabled: !canCreate, loading: submitting }}
      cancelButtonProps={{ disabled: submitting }}
    >
      <div className="uw-ws-create-form">
        <div className="uw-ws-meta-field">
          <span className="uw-ws-meta-label">源文件夹</span>
          <button type="button" className="uw-ws-drop" onClick={() => void chooseFolder()}>
            <FolderOutlined />
            <span>{folderPath ?? "点击添加可读写文件夹"}</span>
          </button>
        </div>
        <div className="uw-ws-meta-field">
          <label className="uw-ws-meta-label" htmlFor="uw-ws-name">名称</label>
          <Input
            id="uw-ws-name"
            maxLength={60}
            value={name || baseName}
            onChange={(event) => setName(event.target.value)}
          />
        </div>
        <WorkspaceMetaFields
          icon={icon}
          color={color}
          onIconChange={setIcon}
          onColorChange={setColor}
        />
        {needConfirm && (
          <Checkbox checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)}>
            我确认该目录位于网络盘或可移动盘，路径可能失效
          </Checkbox>
        )}
        {error !== null && (
          <Typography.Text type="danger" role="alert">{error}</Typography.Text>
        )}
      </div>
    </Modal>
  );
}
